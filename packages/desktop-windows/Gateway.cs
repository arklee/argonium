using System.Diagnostics;
using System.Net.Http.Json;

namespace Argonium;

sealed class Gateway : IDisposable
{
    static readonly HttpClient Client = new(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })
    { Timeout = TimeSpan.FromSeconds(1) };
    static string? Env(string key) => Environment.GetEnvironmentVariable(key);
    public readonly string Home = Path.GetFullPath(Env("ARGONIUM_HOME") ??
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".argonium"));
    readonly int port = ushort.TryParse(Env("ARGONIUM_PORT"), out var p) && p > 0 ? p : 7979;
    public string Address => $"ws://127.0.0.1:{port}";
    public bool Owned => child is { HasExited: false };
    public bool Shared { get; private set; }
    public bool CanRestart => Owned && !disposed && gate.CurrentCount == 1;
    readonly SemaphoreSlim gate = new(1);
    Process? child;
    bool disposed;

    async Task<bool> Healthy()
    {
        try
        {
            var health = await Client.GetFromJsonAsync<Health>($"http://127.0.0.1:{port}/healthz");
            return health?.Ok == true;
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or System.Text.Json.JsonException)
        { return false; }
    }
    record Health(bool Ok);

    public async Task<string> Ensure()
    {
        await gate.WaitAsync();
        try { return await Start(); }
        finally { gate.Release(); }
    }

    async Task<string> Start()
    {
        if (!await Healthy())
        {
            ObjectDisposedException.ThrowIf(disposed, this);
            if (Owned) throw new IOException("Gateway is not responding.");
            var runtime = Path.Combine(AppContext.BaseDirectory, "runtime");
            var info = new ProcessStartInfo(Path.Combine(runtime, "bun.exe"))
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardError = true,
                RedirectStandardOutput = true,
                WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                ArgumentList = { "--no-env-file", "--no-install", "--config=" + Path.Combine(runtime, "bunfig.toml"),
                                 Path.Combine(runtime, "gateway", "gateway.mjs"), "serve" }
            };
            info.Environment.Remove("ARGONIUM_OPEN_FRAGMENT");
            info.Environment["ARGONIUM_BUNDLED_TOOLS"] = Path.Combine(runtime, "tools");
            info.Environment["ARGONIUM_DESKTOP_STDIN"] = "1";
            info.Environment["ARGONIUM_HOME"] = Home;
            info.Environment["ARGONIUM_PORT"] = port.ToString();
            info.Environment["ARGONIUM_HOST"] = Shared && !Environment.GetCommandLineArgs().Contains("--smoke") ? "0.0.0.0" : "127.0.0.1";
            info.Environment["ARGONIUM_WEB_ROOT"] = Path.Combine(runtime, "web", "dist");
            child?.Dispose();
            child = Process.Start(info) ?? throw new IOException("Cannot launch gateway.");
            // Gateway startup logs contain a local token. Never forward them to the parent console.
            child.BeginErrorReadLine();
            child.BeginOutputReadLine();
            var timer = Stopwatch.StartNew();
            while (!await Healthy())
            {
                if (!Owned) throw new IOException($"Gateway exited. Check port {port}.");
                if (timer.Elapsed.TotalSeconds > 20)
                {
                    Stop();
                    throw new TimeoutException("Gateway startup timed out.");
                }
                await Task.Delay(120);
            }
            if (!Owned) throw new IOException("Gateway failed to start.");
        }
        var token = (Env("ARGONIUM_TOKEN") ?? File.ReadAllText(Path.Combine(Home, "token"))).Trim();
        if (token.Length == 0) throw new IOException("Missing gateway token.");
        return token;
    }

    public async Task ToggleSharing()
    {
        if (!CanRestart) return;
        await gate.WaitAsync();
        try
        {
            Stop();
            Shared = !Shared;
            try
            {
                await Start();
                if (!Owned) throw new IOException("Gateway port is occupied.");
            }
            catch
            {
                Stop();
                Shared = false;
                if (!disposed) await Start();
                throw;
            }
        }
        finally { gate.Release(); }
    }

    void Stop()
    {
        if (child is not { } process) return;
        child = null;
        using (process)
        {
            if (process.HasExited) return;
            try { process.StandardInput.Close(); } catch (IOException) { }
            if (!process.WaitForExit(3000))
            {
                process.Kill(entireProcessTree: true);
                process.WaitForExit(3000);
            }
        }
    }

    public void Dispose() { disposed = true; Stop(); }
}
