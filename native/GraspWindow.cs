using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

// Observe focus and tab-title changes, never keyboard events. Only a boolean
// crosses the pipe. A matching title can only yield a shortcut, never send it.
internal static class GraspWindow
{
    private const uint Foreground = 3, NameChanged = 0x800C;
    private delegate void WinEvent(IntPtr hook, uint kind, IntPtr window, int obj, int child, uint thread, uint time);
    [DllImport("user32.dll")] private static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WinEvent callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] private static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int capacity);

    private static readonly WinEvent callback = OnChange;
    private static bool? last;
    private static readonly Regex title = new Regex(
        @"(?:^|[\u00b7|]\s+)GraspMemoEdu(?:$|\s+[-\u2013\u2014]\s+.*(?:Chrome|Chromium|Edge|Firefox|Brave|Vivaldi)\b)",
        RegexOptions.CultureInvariant);

    internal static bool IsBrowser(string process)
    {
        switch (process.ToLowerInvariant())
        {
            case "chrome": case "msedge": case "firefox": case "brave": case "vivaldi":
                return true;
            default: return false;
        }
    }

    internal static bool IsSiteTitle(string caption) { return title.IsMatch(caption); }

    private static bool IsSite(IntPtr window)
    {
        uint id;
        if (window == IntPtr.Zero || GetWindowThreadProcessId(window, out id) == 0) return false;
        try
        {
            using (var process = Process.GetProcessById((int)id))
            {
                string name = process.ProcessName;
                if (!IsBrowser(name)) return false;
                if (name.Equals("chrome", StringComparison.OrdinalIgnoreCase) ||
                    name.Equals("msedge", StringComparison.OrdinalIgnoreCase)) return true;
                var caption = new StringBuilder(2048);
                return GetWindowText(window, caption, caption.Capacity) > 0 && IsSiteTitle(caption.ToString());
            }
        }
        catch (ArgumentException) { return false; }
        catch (InvalidOperationException) { return false; }
        catch (System.ComponentModel.Win32Exception) { return false; }
    }

    private static void OnChange(IntPtr hook, uint kind, IntPtr window, int obj, int child, uint thread, uint time)
    {
        if (kind == NameChanged && (obj != 0 || child != 0 || window != GetForegroundWindow())) return;
        bool active = IsSite(GetForegroundWindow());
        if (last == active) return;
        last = active;
        Console.WriteLine(active ? "1" : "0");
    }

    internal static int Watch()
    {
        var focus = SetWinEventHook(Foreground, Foreground, IntPtr.Zero, callback, 0, 0, 0);
        var name = SetWinEventHook(NameChanged, NameChanged, IntPtr.Zero, callback, 0, 0, 0);
        try
        {
            if (focus == IntPtr.Zero || name == IntPtr.Zero) return 1;
            // End with the parent even if the desktop app crashes.
            new Thread(() => { Console.ReadLine(); Environment.Exit(0); }) { IsBackground = true }.Start();
            OnChange(IntPtr.Zero, Foreground, IntPtr.Zero, 0, 0, 0, 0);
            Application.Run();
            return 0;
        }
        finally
        {
            if (focus != IntPtr.Zero) UnhookWinEvent(focus);
            if (name != IntPtr.Zero) UnhookWinEvent(name);
        }
    }
}
