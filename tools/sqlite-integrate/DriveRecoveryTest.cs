// Compile alongside NetworkLogin.cs in the isolated Windows runner. No real device calls.
using System;
class DriveRecoveryTest {
    const string Folder = @"\\synthetic\QA\Reports";
    class Fake : NetworkLogin.Drives {
        public int calls, releases, checks, first, busy, state = 1201;
        public bool duplicate, changed, live, wrong, missing, unnamed;
        public override string Remembered(string drive) {
            if (missing) return null;
            if (changed && calls > 0) return @"\\other\QA";
            if (drive == "J:" || (duplicate && drive == "M:")) return Folder;
            return drive == "K:" ? @"\\synthetic\QA\Reports-old" : null;
        }
        public override int State(string drive, out string path) {
            if (drive != "J:") throw new Exception("Unrelated letter");
            checks++;
            path = unnamed ? "" : wrong ? @"\\other\QA" : Folder;
            return live && calls > 0 ? 0 : state;
        }
        public override int Connect(string drive, string remote, string user, string password) {
            if (drive != "J:" || remote != Folder) throw new Exception("Wrong mapping");
            calls++;
            if (calls == 1 && first != 0) return first;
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
        Check(new Fake(), 0, 1, 0);
        Check(new Fake(), 0, 1, 0, @"J:\Incoming");
        Check(new Fake(), null, 0, 0, @"E:\USB");
        Check(new Fake { first = 85, unnamed = true }, null, 1, 0, @"J:\Incoming");
        Check(new Fake { missing = true }, null, 0, 0);
        Check(new Fake { state = 0 }, null, 0, 0);
        Check(new Fake { state = 2250 }, null, 0, 0);
        Check(new Fake { duplicate = true }, null, 0, 0);
        Check(new Fake { wrong = true }, null, 0, 0);
        Check(new Fake { first = 85, changed = true }, null, 1, 0);
        Check(new Fake { first = 85, live = true }, null, 1, 0);
        Check(new Fake { first = 85, busy = 2401 }, 2401, 1, 1);
        Check(new Fake { first = 1202 }, 0, 2, 1);
        foreach (int error in new int[] { 5, 53, 1219, 1272, 1326, 1909 })
            Check(new Fake { first = error }, error, 1, 0);
        Console.WriteLine("PASS isolated drive recovery safeguards");
    }
}
