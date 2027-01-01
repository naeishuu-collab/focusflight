# Where a process's windows really are, asked of Windows: page coordinates can be stale. One line per visible window.
param([int]$Id)
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class Where {
  public struct R { public int L, T, Rr, B; }
  delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
  public static List<string> Of(uint id) {
    SetProcessDpiAwarenessContext((IntPtr)(-4));
    var o = new List<string>();
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); R r; if (p == id && IsWindowVisible(h) && GetWindowRect(h, out r)) o.Add(r.L + " " + r.T + " " + r.Rr + " " + r.B + " " + (h == GetForegroundWindow() ? "front" : "back")); return true; }, IntPtr.Zero);
    return o;
  }
}
'@
[Where]::Of($Id)
