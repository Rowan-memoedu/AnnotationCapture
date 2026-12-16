using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

internal static class ScreenFrame
{
    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    private static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] private static extern bool OpenClipboard(IntPtr owner);
    [DllImport("user32.dll")] private static extern bool CloseClipboard();
    [DllImport("user32.dll")] private static extern bool IsClipboardFormatAvailable(uint format);
    [DllImport("user32.dll")] private static extern IntPtr GetClipboardData(uint format);
    [DllImport("kernel32.dll")] private static extern IntPtr GlobalLock(IntPtr memory);
    [DllImport("kernel32.dll")] private static extern bool GlobalUnlock(IntPtr memory);
    [DllImport("kernel32.dll")] private static extern UIntPtr GlobalSize(IntPtr memory);

    private static int ClipboardSnapshot()
    {
        const uint UnicodeText = 13;
        if (!OpenClipboard(IntPtr.Zero)) return 1;
        try
        {
            string text = "";
            if (IsClipboardFormatAvailable(UnicodeText))
            {
                IntPtr data = GetClipboardData(UnicodeText);
                if (data == IntPtr.Zero) return 1;
                ulong size = GlobalSize(data).ToUInt64();
                if (size < 2) return 1;
                if (size > 2097152)
                {
                    uint largeTextSequence = GetClipboardSequenceNumber();
                    Console.WriteLine(largeTextSequence.ToString(System.Globalization.CultureInfo.InvariantCulture) + " -");
                    return 0;
                }
                IntPtr address = GlobalLock(data);
                if (address == IntPtr.Zero) return 1;
                try
                {
                    text = Marshal.PtrToStringUni(address, (int)(size / 2));
                    int terminator = text.IndexOf('\0');
                    if (terminator < 0) return 1;
                    text = text.Substring(0, terminator);
                }
                finally { GlobalUnlock(data); }
            }
            uint sequence = GetClipboardSequenceNumber();
            using (var hash = SHA256.Create())
            {
                byte[] bytes = Encoding.UTF8.GetBytes(text.Replace("\r\n", "\n"));
                var digest = BitConverter.ToString(hash.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
                Console.WriteLine(sequence.ToString(System.Globalization.CultureInfo.InvariantCulture) + " " + digest);
            }
            return 0;
        }
        finally { CloseClipboard(); }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BitmapInfo
    {
        public uint Size;
        public int Width, Height;
        public ushort Planes, Bits;
        public uint Compression, ImageSize;
        public int XResolution, YResolution;
        public uint ColorsUsed, ImportantColors;
    }

    [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr window);
    [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr window, IntPtr dc);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateDIBSection(
        IntPtr dc, ref BitmapInfo info, uint usage, out IntPtr bits, IntPtr section, uint offset);
    [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc, IntPtr value);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr value);
    [DllImport("gdi32.dll")] private static extern bool BitBlt(
        IntPtr target, int x, int y, int width, int height, IntPtr source, int left, int top, uint operation);
    [DllImport("gdi32.dll")] private static extern bool GdiFlush();

    // GDI desktop pixels are opaque. Keep ordinary RGBA for single pixels,
    // and store the number of extra copies (1..254) in the alpha byte of runs.
    internal static unsafe int PackPixels(uint* source, uint* target, int count)
    {
        int written = 0;
        for (int i = 0; i < count;)
        {
            uint bgra = source[i++];
            int start = i;
            while (i < count && source[i] == bgra && i - start < 254) i++;
            uint alpha = i == start ? 255u : (uint)(i - start);
            target[written++] = (alpha << 24) | ((bgra & 0x0000ff) << 16)
                | (bgra & 0x00ff00) | ((bgra & 0xff0000) >> 16);
        }
        return written * 4;
    }

    private static IntPtr bitmap, bits;
    private static Rectangle surface;

    private static unsafe void WriteFrame(Rectangle bounds, Stream output, byte[] frame)
    {
        var screen = GetDC(IntPtr.Zero);
        if (screen == IntPtr.Zero) throw new IOException("Cannot open the screen");
        var target = IntPtr.Zero;
        var previous = IntPtr.Zero;
        int length;
        try
        {
            target = CreateCompatibleDC(screen);
            if (bitmap == IntPtr.Zero || surface != bounds)
            {
                if (bitmap != IntPtr.Zero) DeleteObject(bitmap);
                var info = new BitmapInfo {
                    Size = (uint)Marshal.SizeOf(typeof(BitmapInfo)),
                    Width = bounds.Width,
                    Height = -bounds.Height, // Top-down rows match ImageData.
                    Planes = 1,
                    Bits = 32,
                };
                bitmap = CreateDIBSection(screen, ref info, 0, out bits, IntPtr.Zero, 0);
                surface = bounds;
            }
            if (target == IntPtr.Zero || bitmap == IntPtr.Zero || bits == IntPtr.Zero)
                throw new IOException("Cannot allocate the screen frame");
            previous = SelectObject(target, bitmap);
            const uint SourceCopy = 0x00cc0020;
            if (previous == IntPtr.Zero || previous == new IntPtr(-1)
                || !BitBlt(target, 0, 0, bounds.Width, bounds.Height, screen, bounds.Left, bounds.Top, SourceCopy)
                || !GdiFlush())
                throw new IOException("Cannot read the screen frame");
            fixed (byte* pixels = frame)
                length = PackPixels((uint*)bits, (uint*)pixels, frame.Length / 4);
        }
        finally
        {
            if (previous != IntPtr.Zero && previous != new IntPtr(-1)) SelectObject(target, previous);
            if (target != IntPtr.Zero) DeleteDC(target);
            ReleaseDC(IntPtr.Zero, screen);
        }
        output.Write(BitConverter.GetBytes(length), 0, 4);
        output.Write(frame, 0, length);
        output.Flush();
    }

    private static int Main(string[] options)
    {
        try
        {
            if (options.Length == 1 && options[0] == "--watch-grasp")
                return GraspWindow.Watch();
            if (options.Length == 1 && options[0] == "--clipboard-snapshot")
                return ClipboardSnapshot();
            if (options.Length == 1 && options[0] == "--clipboard-sequence")
            {
                uint sequence = GetClipboardSequenceNumber();
                if (sequence == 0) return 1;
                Console.WriteLine(sequence.ToString(System.Globalization.CultureInfo.InvariantCulture));
                return 0;
            }
            SetProcessDpiAwarenessContext(new IntPtr(-4)); // Per-monitor v2, physical desktop coordinates.
            using (var stream = Console.OpenStandardOutput())
            {
                var frame = new byte[0];
                string request;
                while ((request = Console.ReadLine()) != null)
                {
                    var args = request.Split(' ');
                    var bounds = new Rectangle(int.Parse(args[0]), int.Parse(args[1]), int.Parse(args[2]), int.Parse(args[3]));
                    int size = checked(bounds.Width * bounds.Height * 4);
                    if (frame.Length != size) frame = new byte[size];
                    WriteFrame(bounds, stream, frame);
                }
            }
            return 0;
        }
        catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
        finally { if (bitmap != IntPtr.Zero) DeleteObject(bitmap); }
    }
}
