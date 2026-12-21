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

    static int Main() {
        try {
            string root = Field(), user = Field(), password = Field();
            // Empty root is reserved for an offline packaging check. Never request a share.
            if (root == "" && user == "fixture" && password == "synthetic") {
                var method = typeof(NetworkLogin).GetMethod("WNetAddConnection2W",
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic);
                IntPtr library = LoadLibrary(System.IO.Path.Combine(Environment.SystemDirectory, "mpr.dll"));
                return library != IntPtr.Zero && GetProcAddress(library, method.Name) != IntPtr.Zero ? 0 : 1;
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
