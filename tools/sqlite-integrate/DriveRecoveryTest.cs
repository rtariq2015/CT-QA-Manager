// Compile alongside NetworkLogin.cs in the isolated Windows runner. No real device calls.
using System;
class DriveRecoveryTest {
    const string Folder = @"\\synthetic\QA\Reports";
    class Fake : NetworkLogin.Drives {
        public int calls, releases, checks, first, busy, state = 1201;
        public bool duplicate, changed, live, wrong, missing, unnamed;
        public bool switched;
        public override string[] LogicalDrives() {
            return new string[] { @"J:\" };
        }
        public override string ConnectedUser(string name) {
            return name == "J:" ? @"LAB\qa" : null;
        }
        public override string Remembered(string drive) {
            if (switched && checks >= 2) return null;
            if (missing) return null;
            if (changed && calls > 0) return @"\\other\QA";
            if (drive == "J:" || (duplicate && drive == "M:")) return Folder;
            return drive == "K:" ? @"\\synthetic\QA\Reports-old" : null;
        }
        public override int State(string drive, out string path) {
            if (drive != "J:") throw new Exception("Unrelated letter");
            checks++;
            path = unnamed ? "" : wrong || (switched && checks >= 2) ? @"\\other\QA" : Folder;
            return live && calls > 0 ? 0 : state;
        }
        public override int Connect(string drive, string remote, string user, string password) {
            if (drive != "J:" || remote != Folder) throw new Exception("Wrong mapping");
            calls++;
            if (calls == 1 && first != 0) return first;
            unnamed = false;
            state = 0;
            return 0;
        }
        public override int Release(string drive) {
            if (drive != "J:" || state != 1201) throw new Exception("Unsafe disconnect");
            releases++;
            return busy;
        }
    }
    static void Check(Fake fake, int? code, int calls, int releases, string folder = Folder) {
        int? actual = NetworkLogin.Restore(fake, folder, null, null);
        if (actual != code || fake.calls != calls || fake.releases != releases)
            throw new Exception("Recovery contract failed");
    }
    static void Main() {
        var offline = new Fake { unnamed = true };
        if (NetworkLogin.Lookup(offline, "J:") != Folder || offline.calls != 0 || offline.releases != 0 ||
            NetworkLogin.Lookup(new Fake { state = 0, missing = true }, "J:") != Folder ||
            NetworkLogin.Lookup(new Fake { state = 2250 }, "J:") != null ||
            NetworkLogin.Lookup(new Fake { missing = true }, "J:") != null ||
            NetworkLogin.Lookup(new Fake { wrong = true }, "J:") != null ||
            NetworkLogin.Lookup(new Fake { switched = true }, "J:") != null ||
            NetworkLogin.Lookup(offline, @"J:\path") != null)
            throw new Exception("Drive lookup contract failed");
        Check(new Fake(), 0, 1, 1);
        Check(new Fake(), 0, 1, 1, @"J:\Incoming");
        Check(new Fake(), null, 0, 0, @"E:\USB");
        Check(new Fake { first = 85, unnamed = true }, null, 1, 0, @"J:\Incoming");
        Check(new Fake { missing = true }, null, 0, 0);
        Check(new Fake { state = 0 }, null, 0, 0);
        Check(new Fake { state = 2250 }, null, 0, 0);
        Check(new Fake { duplicate = true }, null, 0, 0);
        Check(new Fake { wrong = true }, null, 0, 0);
        Check(new Fake { first = 85, unnamed = true, changed = true }, null, 1, 0);
        Check(new Fake { first = 85, unnamed = true, live = true }, null, 1, 0);
        Check(new Fake { busy = 2401 }, 2401, 0, 1);
        Check(new Fake { first = 1202, unnamed = true }, 0, 2, 1);
        foreach (int error in new int[] { 5, 53, 86, 1219, 1272, 1326, 1909 })
            Check(new Fake { first = error, unnamed = true }, error, 1, 0);
        Check(new Fake { switched = true }, null, 0, 0);
        Check(new Fake { first = 86 }, 86, 1, 1);
        var connected = new Fake { state = 0 };
        const string root = @"\\synthetic\QA";
        if (!NetworkLogin.Active(connected, root, Folder, @"lab\QA") ||
            !NetworkLogin.Active(new Fake { state = 0, missing = true }, root, Folder, @"LAB\qa") ||
            !NetworkLogin.Active(connected, root, Folder + @"\Incoming", @"LAB\qa") ||
            NetworkLogin.Active(connected, root, Folder + "-old", @"LAB\qa") ||
            NetworkLogin.Active(new Fake { state = 0, missing = true, switched = true }, root, Folder, @"LAB\qa") ||
            NetworkLogin.Active(connected, root, Folder, @"OTHER\qa") ||
            NetworkLogin.Active(connected, root, Folder, "qa") ||
            NetworkLogin.Active(connected, root + "2", Folder, @"LAB\qa") ||
            NetworkLogin.Active(new Fake(), root, Folder, @"LAB\qa") ||
            NetworkLogin.Active(new Fake { state = 0, wrong = true }, root, Folder, @"LAB\qa") ||
            connected.calls != 0 || connected.releases != 0)
            throw new Exception("Existing Windows session check failed");
        Console.WriteLine("PASS isolated drive recovery safeguards");
    }
}
