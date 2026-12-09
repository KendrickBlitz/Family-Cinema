using System;
using System.Diagnostics;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;

internal class VoiceForeground {
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] private static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);

    private static bool IsForeground(Process process) {
        uint pid;
        GetWindowThreadProcessId(GetForegroundWindow(), out pid);
        return pid == process.Id;
    }

    private static int Main(string[] args) {
        try {
            string name = args[0];
            Process game = Array.Find(Process.GetProcessesByName(name), p => p.MainWindowHandle != IntPtr.Zero);
            if (game == null) throw new InvalidOperationException(name + " has no interactive window");
            if (!IsForeground(game)) {
                ShowWindowAsync(game.MainWindowHandle, 9);
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                if (shellType != null) {
                    object shell = Activator.CreateInstance(shellType);
                    try {
                        shellType.InvokeMember("AppActivate", BindingFlags.InvokeMethod, null, shell, new object[] { game.Id });
                    } finally {
                        Marshal.FinalReleaseComObject(shell);
                    }
                }
                SetForegroundWindow(game.MainWindowHandle);
                Thread.Sleep(300);
            }
            if (!IsForeground(game)) {
                // Ask Windows to allow a focus switch after a real input
                // transition. Always release Alt before the test key.
                keybd_event(0x12, 0, 0, UIntPtr.Zero);
                keybd_event(0x12, 0, 2, UIntPtr.Zero);
                SetForegroundWindow(game.MainWindowHandle);
                Thread.Sleep(300);
            }
            if (!IsForeground(game)) throw new InvalidOperationException("Could not focus " + name);
            // F8 is the configured test binding. Send system key transitions
            // while the other application's window owns foreground focus.
            try {
                keybd_event(0x77, 0, 0, UIntPtr.Zero);
                Thread.Sleep(2000);
                if (!IsForeground(game)) throw new InvalidOperationException(name + " lost focus before key-up");
            } finally {
                keybd_event(0x77, 0, 2, UIntPtr.Zero);
            }
            Console.WriteLine(name + " owned the foreground from F8 down through F8 up");
            return 0;
        } catch (Exception error) {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
