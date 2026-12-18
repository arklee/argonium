using System.Runtime.InteropServices;

namespace Argonium;

sealed partial class MainWindow
{
    const int WM_NCCALCSIZE = 0x83, WM_NCHITTEST = 0x84, WM_NCACTIVATE = 0x86;
    const int HTMINBUTTON = 8, HTMAXBUTTON = 9, HTCLOSE = 20;
    const int HTTOP = 12, HTTOPLEFT = 13, HTTOPRIGHT = 14;
    const int DWMWA_SYSTEMBACKDROP_TYPE = 38, DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct Margins { public int Left, Right, Top, Bottom; }

    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(nint hwnd, int key, in int value, int size);
    [DllImport("dwmapi.dll")] static extern int DwmExtendFrameIntoClientArea(nint hwnd, in Margins margins);
    [DllImport("dwmapi.dll")] static extern bool DwmDefWindowProc(nint hwnd, int msg, nint wParam, nint lParam, out nint result);
    [DllImport("user32.dll")] static extern bool IsZoomed(nint hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern nint FindWindow(string? cls, string title);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(nint hwnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(nint hwnd, int command);

    static void ActivateExisting()
    {
        var hwnd = FindWindow(null, "Argonium Native");
        if (hwnd == 0) return;
        ShowWindow(hwnd, 9);
        SetForegroundWindow(hwnd);
    }

    bool mica;
    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        mica = OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22621) && !SystemInformation.HighContrast &&
            DwmSetWindowAttribute(Handle, DWMWA_SYSTEMBACKDROP_TYPE, 2, sizeof(int)) == 0;
        DwmExtendFrameIntoClientArea(Handle, new Margins { Left = -1, Right = -1, Top = -1, Bottom = -1 });
        ApplyTheme(false);
    }

    void ApplyTheme(bool dark)
    {
        DwmSetWindowAttribute(Handle, DWMWA_USE_IMMERSIVE_DARK_MODE, dark ? 1 : 0, sizeof(int));
        BackColor = mica || dark ? Color.Black : Color.White;
    }

    // Keep the real caption buttons accessible to DWM, above the WebView2 child HWND.
    protected override void OnLayout(LayoutEventArgs levent)
    {
        base.OnLayout(levent);
        if (page == null || !IsHandleCreated || ClientSize.Width < 1) return;
        int width = LogicalToDeviceUnits(138);
        var region = new Region(page.ClientRectangle);
        region.Exclude(new Rectangle(page.Width - width, 0, width, LogicalToDeviceUnits(32)));
        if (!IsZoomed(Handle)) region.Exclude(new Rectangle(0, 0, page.Width, LogicalToDeviceUnits(4)));
        page.Region = region;
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_NCCALCSIZE && m.WParam != 0)
        {
            // Retain standard side and bottom resize borders. Replace only the title strip.
            var before = Marshal.PtrToStructure<Rect>(m.LParam);
            base.WndProc(ref m);
            var after = Marshal.PtrToStructure<Rect>(m.LParam);
            after.Top = before.Top + (IsZoomed(m.HWnd) ? after.Left - before.Left : 0);
            Marshal.StructureToPtr(after, m.LParam, false);
            m.Result = 0;
            return;
        }
        if (m.Msg == WM_NCHITTEST || m.Msg == WM_NCACTIVATE || m.Msg is >= 0xa0 and <= 0xad or 0x2a2)
        {
            if (DwmDefWindowProc(m.HWnd, m.Msg, m.WParam, m.LParam, out var result))
            {
                m.Result = result;
                return;
            }
            if (m.Msg == WM_NCHITTEST)
            {
                var point = PointToClient(new Point((short)m.LParam, (short)(m.LParam >> 16)));
                int right = ClientSize.Width - point.X;
                if (point.Y >= 0 && point.Y < LogicalToDeviceUnits(32) && right > 0 && right <= LogicalToDeviceUnits(138))
                {
                    m.Result = right <= LogicalToDeviceUnits(46) ? HTCLOSE :
                        right <= LogicalToDeviceUnits(92) ? HTMAXBUTTON : HTMINBUTTON;
                    return;
                }
                if (!IsZoomed(m.HWnd) && point.Y < LogicalToDeviceUnits(4))
                {
                    var edge = LogicalToDeviceUnits(8);
                    m.Result = point.X < edge ? HTTOPLEFT : point.X >= ClientSize.Width - edge ? HTTOPRIGHT : HTTOP;
                    return;
                }
            }
        }
        base.WndProc(ref m);
    }
}
