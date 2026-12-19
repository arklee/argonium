using System.Diagnostics;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Argonium;

sealed partial class MainWindow : Form
{
    static readonly bool Development = Environment.GetEnvironmentVariable("ARGONIUM_NATIVE_DEV") == "1";
    static readonly string WindowTitle = Development ? "Argonium Native Dev" : "Argonium Native";
    const string Host = "argonium.localhost";
    const string Entry = "http://" + Host + "/index.html";
    readonly WebView2 page = new() { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.Transparent };
    readonly Gateway gateway = new();
    readonly NotifyIcon tray = new();
    readonly ContextMenuStrip menu = new();
    readonly bool smoke;
    readonly string profile;
    string? fragment = Environment.GetEnvironmentVariable("ARGONIUM_OPEN_FRAGMENT");
    string? notification;
    bool local, keep, quitting, ready;
    int generation;

    [STAThread]
    static int Main(string[] args)
    {
        bool smoke = args.Contains("--smoke");
        if (smoke && string.IsNullOrEmpty(Environment.GetEnvironmentVariable("ARGONIUM_HOME"))) return 2;
        using var mutex = new Mutex(true, smoke ? null : Development ? @"Local\ArgoniumNativeDev" : @"Local\ArgoniumNative", out var first);
        if (!first) { ActivateExisting(); return 0; }
        ApplicationConfiguration.Initialize();
        using var form = new MainWindow(smoke);
        Application.Run(form);
        return Environment.ExitCode;
    }

    MainWindow(bool smoke)
    {
        this.smoke = smoke;
        profile = smoke ? Path.Combine(gateway.Home, Guid.NewGuid().ToString("N")) :
            Development ? Path.Combine(gateway.Home, "webview2") :
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Argonium", "Native");
        Text = WindowTitle;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = LogicalToDeviceUnits(new Size(500, 480));
        var area = Screen.PrimaryScreen!.WorkingArea;
        var requested = LogicalToDeviceUnits(new Size(1280, 840));
        Size = new Size(Math.Min(requested.Width, area.Width), Math.Min(requested.Height, area.Height));
        Controls.Add(page);
        if (smoke) { ShowInTaskbar = false; Opacity = 0; }
        else SetupMenu();
        Shown += async (_, _) =>
        {
            try { await LoadPage(); }
            catch (Exception ex) { Fail(ex.ToString()); }
        };
    }

    static bool Trusted(string url) => Uri.TryCreate(url, UriKind.Absolute, out var uri) &&
        uri.GetLeftPart(UriPartial.Path) == Entry && uri.UserInfo == "" && uri.Query == "";

    async Task LoadPage()
    {
        var env = await CoreWebView2Environment.CreateAsync(null, profile);
        await page.EnsureCoreWebView2Async(env);
        var core = page.CoreWebView2;
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.IsZoomControlEnabled = false;
        core.Settings.IsPinchZoomEnabled = false;
        core.Settings.IsNonClientRegionSupportEnabled = true;
        core.SetVirtualHostNameToFolderMapping(Host, Path.Combine(AppContext.BaseDirectory, "ui"),
            CoreWebView2HostResourceAccessKind.Deny);
        core.NavigationStarting += (_, e) =>
        {
            if (!Trusted(e.Uri))
            {
                e.Cancel = true;
                if (e.IsUserInitiated) OpenLink(e.Uri);
                return;
            }
            local = false;
            generation++;
        };
        core.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
            if (e.IsUserInitiated) OpenLink(e.Uri);
        };
        core.FrameNavigationStarting += (_, e) => e.Cancel = e.Uri is not ("about:blank" or "about:srcdoc");
        core.WebMessageReceived += OnMessage;
        core.NavigationCompleted += (_, e) =>
        {
            if (!e.IsSuccess && e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
                Fail(e.WebErrorStatus.ToString());
        };
        core.ProcessFailed += (_, e) =>
        {
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited) core.Reload();
        };
        core.Navigate(Entry);
        await Task.Delay(35000);
        if (!IsDisposed && (!ready || smoke)) Fail("Startup timed out.");
    }

    static void OpenLink(string url)
    {
        if (Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme is "https" or "http" or "mailto")
            Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
    }

    void Fail(string message)
    {
        if (smoke)
        {
            File.WriteAllText(Path.Combine(gateway.Home, "failure.txt"), message);
            Environment.ExitCode = 1;
        }
        else MessageBox.Show(this, message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
        quitting = true;
        Close();
    }

    void Send(string name, string value)
    {
        if (ready && Trusted(page.CoreWebView2.Source))
            page.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { @event = name, value }));
    }

    static string? Field(JsonElement data, string name) =>
        data.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    async void OnMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!Trusted(e.Source) || !Trusted(page.CoreWebView2.Source)) return;
        using var doc = JsonDocument.Parse(e.WebMessageAsJson);
        var data = doc.RootElement;
        if (data.ValueKind != JsonValueKind.Object || !data.TryGetProperty("seq", out var id) ||
            id.ValueKind != JsonValueKind.Number || !id.TryGetInt32(out int seq)) return;
        int version = generation;
        object? result = null;
        string? error = null;
        try
        {
            // Defer modal dialogs until WebView2 has returned from its callback.
            await Task.Yield();
            if (IsDisposed || generation != version) return;
            result = await HandleRequest(data, version);
        }
        catch (Exception ex) { error = ex.Message; }
        if (!IsDisposed && generation == version && Trusted(page.CoreWebView2.Source))
            page.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { seq, result, error }));
    }

    async Task<object?> HandleRequest(JsonElement data, int version)
    {
        switch (Field(data, "action"))
        {
            case "bootstrap":
                local = false;
                string? token = null, warning = null;
                var pairing = fragment;
                fragment = null;
                if (pairing == null && data.GetProperty("remote").ValueKind == JsonValueKind.False &&
                    (Field(data, "active") ?? gateway.Address) == gateway.Address)
                {
                    try { token = await gateway.Ensure(); local = version == generation; }
                    catch (Exception ex) { warning = ex.Message; }
                }
                return new
                {
                    token,
                    local = gateway.Address,
                    error = warning,
                    fragment = pairing,
                    material = mica ? "mica" : "solid",
                    smoke,
                    preview = Environment.GetCommandLineArgs().Contains("--preview-zh")
                };
            case "theme": ApplyTheme(Field(data, "theme") == "dark"); break;
            case "ready": ready = true; page.Focus(); break;
            case "warning" when !smoke:
                MessageBox.Show(this, Field(data, "message"), "本机网关连接失败", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                break;
            case "warning": case "failed": Fail(Field(data, "message") ?? "Startup failed."); break;
            case "menu" when !smoke: menu.Show(this, new Point(ClientSize.Width - menu.PreferredSize.Width, LogicalToDeviceUnits(32))); break;
            case "files":
                if (!local) throw new UnauthorizedAccessException("Local gateway required");
                return Files(Field(data, "op"), Field(data, "path"));
            case "notify":
                if (smoke || Field(data, "id") is not string key) return false;
                notification = key;
                tray.ShowBalloonTip(5000, Field(data, "title") ?? Text, Field(data, "body") ?? " ", ToolTipIcon.Info);
                break;
            case "dismiss":
                if (notification == Field(data, "id")) notification = null;
                break;
            case "smokeClick" when smoke: Send("notification", "smoke"); break;
            case "smoke" when smoke:
                if (gateway.Owned)
                {
                    await gateway.ToggleSharing();
                    await gateway.ToggleSharing();
                }
                File.WriteAllText(Path.Combine(gateway.Home, "result.json"), JsonSerializer.Serialize(new
                {
                    result = data.GetProperty("result"),
                    owned = gateway.Owned,
                    mica,
                    dpi = DeviceDpi
                }));
                Close();
                break;
            default: throw new InvalidOperationException("Unsupported desktop request");
        }
        return true;
    }

    void ShowMain()
    {
        Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        page.Focus();
    }

    void SetupMenu()
    {
        tray.Icon = Icon;
        tray.Text = Text;
        tray.ContextMenuStrip = menu;
        tray.Visible = true;
        tray.DoubleClick += (_, _) => ShowMain();
        tray.BalloonTipClicked += (_, _) =>
        {
            ShowMain();
            if (notification != null) Send("notification", notification);
            notification = null;
        };
        menu.Items.Add("显示 Argonium", null, (_, _) => ShowMain());
        menu.Items.Add("使用本机网关", null, (_, _) => { ShowMain(); Send("gateway", "local"); });
        menu.Items.Add("连接其他网关…", null, (_, _) => { ShowMain(); Send("gateway", "remote"); });
        var share = new ToolStripMenuItem("允许局域网连接…");
        share.Click += async (_, _) =>
        {
            ShowMain();
            var msg = gateway.Shared ? "停止共享？" : "允许所有 IPv4 接口连接？请仅在可信网络中使用。";
            if (MessageBox.Show(this, msg + "\n重启将中断任务和终端。", Text, MessageBoxButtons.OKCancel,
                MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
            try { await gateway.ToggleSharing(); }
            catch (Exception ex) { MessageBox.Show(this, ex.Message, Text); }
        };
        menu.Opening += (_, _) =>
        {
            share.Checked = gateway.Shared && gateway.Owned;
            share.Enabled = gateway.CanRestart && (local || gateway.Shared);
        };
        menu.Items.Add(share);
        var preference = Path.Combine(profile, "keep-running");
        keep = File.Exists(preference);
        var background = new ToolStripMenuItem("关窗后保持自启网关运行") { CheckOnClick = true, Checked = keep };
        background.Click += (_, _) =>
        {
            try
            {
                Directory.CreateDirectory(profile);
                if (background.Checked) File.WriteAllText(preference, "1");
                else File.Delete(preference);
                keep = background.Checked;
            }
            catch (Exception ex)
            {
                background.Checked = keep;
                MessageBox.Show(this, ex.Message, Text);
            }
        };
        menu.Items.Add(background);
        menu.Items.Add("退出", null, (_, _) => { quitting = true; Close(); });
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!quitting && keep && gateway.Owned && e.CloseReason == CloseReason.UserClosing)
        {
            e.Cancel = true;
            Hide();
        }
        base.OnFormClosing(e);
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        tray.Dispose();
        menu.Dispose();
        gateway.Dispose();
        base.OnFormClosed(e);
    }
}
