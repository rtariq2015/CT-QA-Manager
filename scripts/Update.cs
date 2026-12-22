// Offline updater for the unpacked Windows application. No elevation, downloads,
// credentials or database access. Only install files named by the build.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class Update {
    const string Launcher = "CT QA Manager.exe";
    const string App = @"resources\app";
    static readonly string Source = AppDomain.CurrentDomain.BaseDirectory;
    static readonly Dictionary<string,string> Hashes = new Dictionary<string,string>();

    static void CheckPath(string path) {
        for (var current = Path.GetFullPath(path); current != null; current = Path.GetDirectoryName(current)) {
            if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("Linked files or folders cannot be updated. Select the original folder.");
        }
    }

    // Stream large files so slow removable media still show useful progress.
    static void Stage(string file, string target, int number) {
        if (new FileInfo(file).Length < 8388608) { File.Copy(file, target); return; }
        using (var input = File.OpenRead(file))
        using (var output = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
            var buffer = new byte[1024 * 1024];
            var size = input.Length;
            long copied = 0;
            int last = -1, count;
            while ((count = input.Read(buffer, 0, buffer.Length)) > 0) {
                output.Write(buffer, 0, count);
                copied += count;
                if (size < 8388608) continue;
                int percent = (int)(copied * 100 / size);
                if (percent >= last + 5 || percent == 100) {
                    Console.WriteLine("Copying file {0} of {1} - {2}% of this file ({3} MB copied)", number, Hashes.Count, percent, copied / 1048576);
                    last = percent;
                }
            }
            if (size >= 8388608) Console.WriteLine("Verifying the copied file. Keep the drive connected.");
        }
    }

    static void Verify(string file, string expected) {
        CheckPath(file);
        using (var stream = File.OpenRead(file))
        using (var hash = SHA256.Create()) {
            var actual = BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "");
            if (!actual.Equals(expected, StringComparison.OrdinalIgnoreCase))
                throw new IOException("File verification failed: " + file + ". Check the extracted ZIP and installed runtime.");
        }
    }

    static Version ReadVersion(string folder) {
        var file = Path.Combine(folder, App, "package.json");
        CheckPath(file);
        var meta = new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(file));
        if ((string)meta["productName"] != "CT QA Manager" || (string)meta["main"] != "electron/main.cjs")
            throw new IOException("Choose an unpacked CT QA Manager installation.");
        return new Version((string)meta["version"]);
    }

    static void RequireClosed() {
        foreach (var process in Process.GetProcessesByName("CT QA Manager"))
            using (process) {
                if (!process.HasExited) throw new IOException("Close all CT QA Manager windows and wait for exit first.");
            }
    }

    static void Install(string root, bool interactive) {
        CheckPath(root);
        var drive = new DriveInfo(Path.GetPathRoot(root));
        if (drive.DriveType != DriveType.Fixed && drive.DriveType != DriveType.Removable)
            throw new IOException("Choose a local or USB installation.");
        if (Source.StartsWith(root + @"\", StringComparison.OrdinalIgnoreCase) ||
            (root + @"\").StartsWith(Source, StringComparison.OrdinalIgnoreCase))
            throw new IOException("Extract the update separately, outside the installed folder.");
        var exe = Path.Combine(root, Launcher);
        var app = Path.Combine(root, App);
        CheckPath(exe);
        CheckPath(Path.Combine(app, "electron", "main.cjs"));
        var old = ReadVersion(root);
        var next = ReadVersion(Source);
        if (old.Major != 6 || old.Minor > 6 || old.Build < 0 || old.Revision != -1 || old >= next)
            throw new IOException("Choose an earlier 6.0.x through 6.6.x release. Installed version: " + old);
        RequireClosed();
        if (interactive && MessageBox.Show("Update " + old + " to " + next + " here?\n\n" + root +
            "\n\nKeep the drive connected. Old program files will be backed up. Reports and settings stay in place.",
            "CT QA Manager", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;

        using (var reader = new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream("manifest"))) {
            string line;
            while ((line = reader.ReadLine()) != null) Hashes.Add(line.Substring(65), line.Substring(0,64));
        }
        foreach (var required in new [] { Launcher, @"resources\app\package.json", @"resources\app\electron\main.cjs",
                @"resources\app\electron\preload.cjs", @"resources\app\electron\NetworkLogin.exe", @"resources\app\dist\client\index.html" })
            if (!Hashes.ContainsKey(required)) throw new IOException("Incomplete update manifest.");
        var backup = Path.Combine(root, "Program backup " + old + " " + Guid.NewGuid().ToString("N").Substring(0,12));
        var stage = Path.Combine(backup, "staged");
        if (Directory.Exists(backup)) throw new IOException("Backup folder already exists.");
        Console.WriteLine("Step 1 of 3 - Checking program files. Keep the drive connected.");
        Console.WriteLine("Backup location: " + backup);
        Directory.CreateDirectory(stage);
        var stagedExe = Path.Combine(stage, "launcher.bin");
        var stagedApp = Path.Combine(stage, App);
        int checkedFiles = 0;
        Console.WriteLine("Step 2 of 3 - Copying and checking files. Large files can take several minutes.");
        foreach (var pair in Hashes) {
            if (checkedFiles % 10 == 0 || pair.Key == Launcher)
                Console.WriteLine("{0}% of files checked - Checking file {1} of {2}{3}", checkedFiles * 100 / Hashes.Count,
                    checkedFiles + 1, Hashes.Count, pair.Key == Launcher ? " (large program file)" : "");
            if (pair.Key == Launcher || pair.Key.StartsWith(App + @"\", StringComparison.Ordinal)) {
                var name = pair.Key == Launcher ? "launcher.bin" : pair.Key;
                var file = Path.Combine(Source, name);
                CheckPath(file);
                var target = Path.Combine(stage, name);
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                Stage(file, target, checkedFiles + 1);
                Verify(target, pair.Value);
            } else Verify(Path.Combine(root, pair.Key), pair.Value);
            checkedFiles++;
        }
        if (ReadVersion(stage) != next || ReadVersion(root) != old) throw new IOException("Version changed during update.");
        RequireClosed();
        Console.WriteLine("Step 3 of 3 - All files verified. Saving the old program and installing the update...");
        var previous = Path.Combine(backup, "launcher.bin");
        var previousApp = Path.Combine(backup, "app");
        // Take the launcher out of service first. Never overwrite an existing path.
        File.Move(exe, previous);
        try {
            RequireClosed();
            Directory.Move(app, previousApp);
            try {
                Directory.Move(stagedApp, app);
                try { File.Move(stagedExe, exe); }
                catch { Directory.Move(app, stagedApp); throw; }
            } catch { Directory.Move(previousApp, app); throw; }
        } catch {
            if (Directory.Exists(app) && !Directory.Exists(previousApp)) File.Move(previous, exe);
            throw;
        }
        Console.WriteLine("100% - Updated to " + next + ". Open your usual shortcut or " + exe);
    }

    [STAThread]
    static int Main(string[] args) {
        try {
            if (args.Length == 1) Install(Path.GetFullPath(args[0]).TrimEnd('\\'), false);
            else using (var picker = new OpenFileDialog()) {
                picker.Title = "Select your existing CT QA Manager.exe on this PC or USB";
                picker.Filter = "CT QA Manager|CT QA Manager.exe";
                picker.RestoreDirectory = true;
                if (picker.ShowDialog() != DialogResult.OK) return 0;
                if (!Path.GetFileName(picker.FileName).Equals(Launcher, StringComparison.OrdinalIgnoreCase))
                    throw new IOException("Choose CT QA Manager.exe.");
                Install(Path.GetDirectoryName(picker.FileName), true);
            }
            return 0;
        } catch (Exception error) {
            Console.Error.WriteLine(error.Message);
            if (error is UnauthorizedAccessException)
                Console.Error.WriteLine("Check that you can write to the program folder and the drive is not read-only.");
            if ((error.HResult & 0xffff) == 112)
                Console.Error.WriteLine("The drive is full. Free space outside the program folder before trying again.");
            Console.Error.WriteLine("Keep the installation and any backup folder intact. Do not delete QA State or QA Library.");
            return 1;
        }
    }
}
