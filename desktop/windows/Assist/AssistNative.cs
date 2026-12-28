using System;
using System.Runtime.InteropServices;
using System.Text;

namespace Lasso.Windows.Assist;

internal static class AssistNative
{
    internal const int WhKeyboardLl = 13;
    internal const int WmKeyDown = 0x100, WmKeyUp = 0x101, WmSysKeyDown = 0x104, WmSysKeyUp = 0x105;
        internal const int VkTab = 9, VkReturn = 13, VkEscape = 27, VkUp = 38, VkDown = 40;
    internal const int VkShift = 0x10, VkControl = 0x11, VkAlt = 0x12, VkLWin = 0x5B, VkRWin = 0x5C;
    internal delegate IntPtr KeyboardProcedure(int code, IntPtr wParam, IntPtr lParam);
    internal delegate void WinEventProcedure(IntPtr hook, uint eventType, IntPtr hwnd, int objectId, int childId, uint threadId, uint time);

    [StructLayout(LayoutKind.Sequential)]
    internal struct KeyboardEvent { public uint VirtualKey, ScanCode, Flags, Time; public UIntPtr ExtraInfo; }

    [DllImport("user32.dll", SetLastError = true)]
    internal static extern IntPtr SetWindowsHookExW(int hookId, KeyboardProcedure callback, IntPtr module, uint threadId);
    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")]
    internal static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    internal static extern IntPtr GetModuleHandleW(string? moduleName);
    [DllImport("user32.dll")]
    internal static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    internal static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")]
    internal static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll")]
    internal static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")]
    internal static extern IntPtr SetWinEventHook(uint eventMin, uint eventMax, IntPtr module, WinEventProcedure callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern bool UnhookWinEvent(IntPtr hook);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowTextW(IntPtr hwnd, StringBuilder text, int capacity);
    internal static string WindowTitle(IntPtr hwnd)
    {
        var text = new StringBuilder(512);
        GetWindowTextW(hwnd, text, text.Capacity);
        return text.ToString();
    }

    internal static bool Down(int key) => (GetAsyncKeyState(key) & 0x8000) != 0;
    internal static bool AnyModifierDown => Down(VkControl) || Down(VkAlt) || Down(VkShift) || Down(VkLWin) || Down(VkRWin);
    internal static bool IsOwnWindow(IntPtr hwnd)
    {
        GetWindowThreadProcessId(hwnd, out var pid);
        return pid == Environment.ProcessId;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct NativeRect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MonitorInfo { public uint Size; public NativeRect Monitor, Work; public uint Flags; }
    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromRect(ref NativeRect rect, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetMonitorInfoW(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")]
    internal static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
    internal static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
    internal static extern IntPtr SetWindowLongPtr(IntPtr hwnd, int index, IntPtr value);
    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int width, int height, uint flags);

    internal static NativeRect WorkArea(NativeRect anchor)
    {
        var monitor = MonitorFromRect(ref anchor, 2);
        var info = new MonitorInfo { Size = (uint)Marshal.SizeOf<MonitorInfo>() };
        return GetMonitorInfoW(monitor, ref info) ? info.Work : anchor;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Input { public uint Type; public InputUnion Data; }
    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion
    {
        [FieldOffset(0)] public KeyboardInput Keyboard;
        // INPUT's size includes MOUSEINPUT, even for keyboard-only SendInput calls.
        [FieldOffset(0)] public MouseInput Mouse;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct KeyboardInput { public ushort Key, Scan; public uint Flags, Time; public UIntPtr ExtraInfo; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MouseInput { public int X, Y; public uint MouseData, Flags, Time; public UIntPtr ExtraInfo; }
    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint count, [In] Input[] inputs, int size);

    /// <summary>Marks the keys Lasso types, so its hook passes them. Other apps' synthetic keys, such as the on-screen keyboard's, are typing.</summary>
    internal static readonly UIntPtr OwnKeys = new(0x4C41_5353);

    [StructLayout(LayoutKind.Sequential)]
    internal struct Message { public IntPtr Window; public uint Id; public IntPtr WParam, LParam; public uint Time; public int X, Y; public uint Private; }
    [DllImport("user32.dll", SetLastError = true)]
    internal static extern int GetMessageW(out Message message, IntPtr window, uint first, uint last);
    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern bool PostThreadMessageW(uint thread, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll")]
    internal static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")]
    private static extern short GetKeyState(int key);
    [DllImport("user32.dll")]
    private static extern IntPtr GetKeyboardLayout(uint thread);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int ToUnicodeEx(uint key, uint scan, byte[] state, StringBuilder text, int capacity, uint flags, IntPtr layout);
    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern bool IsIconic(IntPtr window);
    [DllImport("dwmapi.dll")]
    internal static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, uint process);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool QueryFullProcessImageNameW(IntPtr process, uint flags, StringBuilder name, ref int size);

    /// <summary>What a key types in the layout of the app being typed in, without disturbing a dead key it is composing.</summary>
    internal static string? Characters(uint key, uint scan, bool shift, bool altGr)
    {
        if (key == 0xE7) return scan == 0 ? null : ((char)scan).ToString(); // VK_PACKET carries its character
        var state = new byte[256];
        if (shift) state[VkShift] = 0x80;
        if (altGr) state[VkControl] = state[VkAlt] = 0x80;
        if ((GetKeyState(0x14) & 1) != 0) state[0x14] = 1;
        var text = new StringBuilder(8);
        var layout = GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), out _));
        // Flag 4: leave the keyboard state alone (Windows 10 1607 and later).
        var length = ToUnicodeEx(key, scan, state, text, text.Capacity, 4, layout);
        return length > 0 ? text.ToString(0, length) : null;
    }

    /// <summary>The path of the program a window belongs to, or null when Windows does not say.</summary>
    internal static string? ProgramPath(IntPtr window)
    {
        GetWindowThreadProcessId(window, out var pid);
        var process = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (process == IntPtr.Zero) return null;
        try
        {
            var name = new StringBuilder(1024);
            var size = name.Capacity;
            return QueryFullProcessImageNameW(process, 0, name, ref size) ? name.ToString() : null;
        }
        finally { CloseHandle(process); }
    }

    private static Input Key(ushort key, bool up) => new() { Type = 1, Data = new InputUnion {
        Keyboard = new KeyboardInput { Key = key, Flags = up ? 2u : 0u, ExtraInfo = OwnKeys } } };
    private static bool Send(Input[] inputs) => SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<Input>()) == inputs.Length;

    /// <summary>A key no app uses, pressed so that letting go of Alt after a chord Lasso took does not open the app's menu.</summary>
    internal static void MaskAltRelease() => Send([Key(0xE8, false), Key(0xE8, true)]);

    /// <summary>Backspaces, for editors that will not select the words an insertion replaces.</summary>
    internal static bool SendBackspaces(int count, IntPtr expectedForeground)
    {
        if (GetForegroundWindow() != expectedForeground || AnyModifierDown || count is < 0 or > 400) return false;
        var inputs = new Input[count * 2];
        for (var i = 0; i < inputs.Length; i++) inputs[i] = Key(0x08, i % 2 == 1);
        return count == 0 || Send(inputs);
    }

    internal static bool Paste(IntPtr expectedForeground)
    {
        if (GetForegroundWindow() != expectedForeground || AnyModifierDown) return false;
        return Send([Key(VkControl, false), Key(0x56, false), Key(0x56, true), Key(VkControl, true)]);
    }

    /// <summary>The app's own undo, for a Ctrl+Z Lasso took and had nothing to take back for. Ctrl may still be held.</summary>
    internal static void SendUndo()
    {
        if (Down(VkControl)) Send([Key(0x5A, false), Key(0x5A, true)]);
        else Send([Key(VkControl, false), Key(0x5A, false), Key(0x5A, true), Key(VkControl, true)]);
    }

    internal static bool SendUnicode(string text, IntPtr expectedForeground)
    {
        if (GetForegroundWindow() != expectedForeground || AnyModifierDown || string.IsNullOrEmpty(text)) return false;
        var inputs = new Input[text.Length * 2];
        for (var i = 0; i < text.Length; i++)
        {
            inputs[i * 2] = new Input { Type = 1, Data = new InputUnion { Keyboard = new KeyboardInput { Scan = text[i], Flags = 4, ExtraInfo = OwnKeys } } };
            inputs[i * 2 + 1] = new Input { Type = 1, Data = new InputUnion { Keyboard = new KeyboardInput { Scan = text[i], Flags = 4 | 2, ExtraInfo = OwnKeys } } };
        }
        // One array is inserted serially by Windows. Never clear or replace the clipboard.
        return Send(inputs);
    }
}
