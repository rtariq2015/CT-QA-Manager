// Build with the Windows .NET Framework compiler. No command-line credentials.
using System;
using System.Text;
using System.Runtime.InteropServices;

[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32)]

class NetworkLogin {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Resource {
        public uint scope, type, display, usage;
        public string local, remote, comment, provider;
    }

    [DllImport("mpr.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int WNetAddConnection2W(ref Resource resource, string password, string user, uint flags);

    static string Field() {
        string value = Encoding.UTF8.GetString(Convert.FromBase64String(Console.ReadLine()));
        if (value.Contains("\0")) throw new FormatException();
        return value;
    }

    [DllImport("mpr.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int WNetGetConnectionW(string drive, StringBuilder target, ref int length);
    [DllImport("mpr.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int WNetCancelConnection2W(string drive, uint flags, bool force);

    [DllImport("mpr.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int WNetGetUserW(string name, StringBuilder user, ref int length);

    // A drive letter, never a server or UNC path. No profile deletion or forced disconnect.
    internal class Drives {
        public virtual string[] LogicalDrives() {
            return Environment.GetLogicalDrives();
        }
        public virtual string Remembered(string letter) {
            using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Network\" + letter.Substring(0,1))) {
                if (key == null || !Same(key.GetValue("ProviderName") as string, "Microsoft Windows Network"))
                    return null;
                return key.GetValue("RemotePath", null, Microsoft.Win32.RegistryValueOptions.DoNotExpandEnvironmentNames) as string;
            }
        }
        public virtual int State(string letter, out string target) {
            int length = 32768;
            var buffer = new StringBuilder(length);
            int code = WNetGetConnectionW(letter, buffer, ref length);
            target = buffer.ToString();
            return code;
        }
        public virtual string ConnectedUser(string name) {
            int length = 1024;
            var user = new StringBuilder(length);
            return WNetGetUserW(name, user, ref length) == 0 ? user.ToString() : null;
        }
        public virtual int Connect(string letter, string remote, string user, string password) {
            var resource = new Resource { type = 1, local = letter, remote = remote };
            return WNetAddConnection2W(ref resource, password, user, 0);
        }
        public virtual int Release(string letter) {
            return WNetCancelConnection2W(letter, 0, false);
        }
    }

    static bool Same(string a, string b) {
        return String.Equals(a, b, StringComparison.OrdinalIgnoreCase);
    }

    static bool ValidShare(string path) {
        if (String.IsNullOrEmpty(path) || !path.StartsWith(@"\\") ||
            path.IndexOfAny(new char[]{'/', ':', '*', '?', '"', '<', '>', '|'}) >= 0) return false;
        var parts = path.Substring(2).Split('\\');
        if (parts.Length < 2 || parts[0].Contains("@")) return false;
        foreach (var part in parts)
            if (part.Length == 0 || part.EndsWith(".") || part.Trim() != part) return false;
        return true;
    }

    // Query existing sessions only. Never authenticate or infer an account from
    // a drive label, a partial path, or a username without its printed domain.
    internal static bool Active(Drives drives, string root, string folder, string user) {
        if (!ValidShare(root) || root.Split('\\').Length != 4 || !ValidShare(folder) ||
            !(Same(root, folder) || folder.StartsWith(root + @"\", StringComparison.OrdinalIgnoreCase)) ||
            String.IsNullOrWhiteSpace(user)) return false;
        if (Same(drives.ConnectedUser(root), user)) return true;
        // A script can map a drive just for this Windows session. A live
        // mapping may therefore have no saved profile at all. Only query the
        // account after Windows confirms the exact share and folder boundary.
        foreach (string drive in drives.LogicalDrives()) {
            if (drive.Length != 3 || drive[1] != ':' || drive[2] != '\\') continue;
            string letter = drive.Substring(0, 2), actual, checkedAgain;
            if (drives.State(letter, out actual) != 0 || !ValidShare(actual) ||
                !(Same(actual, folder) || folder.StartsWith(actual + @"\", StringComparison.OrdinalIgnoreCase)))
                continue;
            string saved = drives.Remembered(letter);
            if (saved != null && !Same(saved, actual)) continue;
            if (Same(drives.ConnectedUser(letter), user) &&
                drives.State(letter, out checkedAgain) == 0 && Same(checkedAgain, actual)) return true;
        }
        return false;
    }

    const int Unavailable = 1201;
    // Read only. A live, non-persistent script mapping may have no profile.
    // For an offline letter require a stable remembered SMB mapping. Reject
    // mismatched, unassigned, inaccessible and changed targets.
    internal static string Lookup(Drives drives, string drive) {
        if (drive == null || drive.Length != 2 || drive[1] != ':' ||
            Char.ToUpperInvariant(drive[0]) < 'A' || Char.ToUpperInvariant(drive[0]) > 'Z') return null;
        string first = null;
        for (int i = 0; i < 2; i++) {
            string path;
            int code = drives.State(drive, out path);
            string saved = drives.Remembered(drive);
            if (code == Unavailable && String.IsNullOrEmpty(path)) path = saved;
            if ((code != 0 && code != Unavailable) || !ValidShare(path) ||
                ((code == Unavailable || saved != null) && !Same(path, saved)) ||
                (i > 0 && !Same(path, first))) return null;
            first = path;
        }
        return first;
    }

    static bool Stale(Drives drives, string drive, string remote, bool requireTarget) {
        string target;
        return drives.State(drive, out target) == Unavailable &&
            ((!requireTarget && String.IsNullOrEmpty(target)) || Same(target, remote)) &&
            Same(drives.Remembered(drive), remote);
    }

    // Return null to keep normal share login and folder checks. Only a remembered,
    // disconnected SMB mapping is eligible. Never guess a drive from a scanner name.
    internal static int? Restore(Drives drives, string folder, string user, string password) {
        bool mapped = folder.Length >= 3 && folder[1] == ':' && folder[2] == '\\';
        if (mapped && (password != null || user != null)) return null;
        if (!mapped && !ValidShare(folder)) return null;
        string drive = null, remote = null;
        for (char c = 'A'; c <= 'Z'; c++) {
            string letter = c + ":";
            if (mapped && !Same(letter, folder.Substring(0,2))) continue;
            string path = drives.Remembered(letter);
            if (!ValidShare(path) || (!mapped && !Same(path, folder))) continue;
            if (drive != null) return null; // ambiguous alias
            drive = letter;
            remote = path;
        }
        if (drive == null || !Stale(drives, drive, remote, false)) return null;
        // For an identified stale letter, release before attempting sign-in.
        // Windows can otherwise try obsolete session credentials first (86).
        bool identified = Stale(drives, drive, remote, true);
        int result;
        if (identified) {
            result = drives.Release(drive);
            if (result != 0) return result;
            if (!Same(drives.Remembered(drive), remote)) return Unavailable;
        } else if (!Stale(drives, drive, remote, false)) return null;
        result = drives.Connect(drive, remote, user, password);
        if (!identified && (result == 85 || result == 1202)) {
            // A remembered letter can be reserved. Check again in case Explorer
            // restored it while we waited. Never clear a live or changed mapping.
            // A letter-only source has no separate UNC identity. In that case
            // Windows must also return the matching target before any release.
            if (!Stale(drives, drive, remote, mapped)) return null;
            result = drives.Release(drive);
            if (result != 0) return result;
            if (!Same(drives.Remembered(drive), remote)) return Unavailable;
            result = drives.Connect(drive, remote, user, password);
        }
        if (result != 0) return result;
        string actual;
        if (drives.State(drive, out actual) != 0 || !Same(actual, remote)) return Unavailable;
        Console.WriteLine("restored");
        return 0;
    }

    static int Main(string[] args) {
        try {
            if (args.Length == 1 && args[0] == "--lookup") {
                string path = Lookup(new Drives(), Field());
                if (path == null) return 2250;
                Console.WriteLine(Convert.ToBase64String(Encoding.UTF8.GetBytes(path)));
                return 0;
            }
            string root = Field(), user = Field(), password = Field();
            // Empty root is reserved for an offline packaging check. Never request a share.
            if (root == "" && user == "fixture" && password == "synthetic") {
                var method = typeof(NetworkLogin).GetMethod("WNetAddConnection2W",
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic);
                IntPtr library = LoadLibrary(System.IO.Path.Combine(Environment.SystemDirectory, "mpr.dll"));
                return library != IntPtr.Zero && GetProcAddress(library, method.Name) != IntPtr.Zero ? 0 : 1;
            }
            if (args.Length == 1 && args[0] == "--active") {
                if (password != "" || !Active(new Drives(), root, Field(), user)) return 2250;
                Console.WriteLine("active");
                return 0;
            }
            if (args.Length == 1 && args[0] == "--restore") {
                string folder = Field();
                if (password != "" && (!ValidShare(root) ||
                    !(Same(folder, root) || folder.StartsWith(root + @"\", StringComparison.OrdinalIgnoreCase))))
                    return 87;
                var drives = new Drives();
                if (password != "" && Active(drives, root, folder, user)) return 0;
                int? result = Restore(drives, folder, user == "" ? null : user, password == "" ? null : password);
                if (result.HasValue) return result.Value;
                if (password == "") return 0;
            }
            if (!root.StartsWith(@"\\") || root.Split('\\').Length != 4 || password.Length == 0) return 87;
            var resource = new Resource { type = 1, remote = root };
            return WNetAddConnection2W(ref resource, password, user == "" ? null : user, 0);
        } catch { return 1; }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr LoadLibrary(string name);
    [DllImport("kernel32.dll", ExactSpelling = true)]
    static extern IntPtr GetProcAddress(IntPtr library, string name);
}
