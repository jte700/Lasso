using System;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;

namespace Lasso.Windows;

internal sealed class App : Application
{
    [STAThread]
    public static int Main(string[] args)
    {
        HostPaths.Initialize();
        bool Asked(string option) => Array.IndexOf(args, option) >= 0;
        if (Asked("--smoke-test")) return SmokeTestAsync().GetAwaiter().GetResult();
        if (Asked("--remove-integration")) return Launcher.RemoveIntegration();
        if (Asked("--stop-launcher")) return Launcher.StopHelper();
        if (Asked("--launcher")) return Launcher.RunHelper();
        using var instance = new SingleInstance();
        // Files sent to Lasso from Explorer, or dropped on its shortcut, are checked by the copy already running.
        var sent = Asked("--check") || args is [var only, ..] && !only.StartsWith("--", StringComparison.Ordinal) ? args.Where(path => Path.IsPathFullyQualified(path) && Path.Exists(path)).ToArray() : [];
        if (sent.Length > 0) SentFiles.Leave(sent);
        if (!instance.IsFirst) { instance.Wake(); return 0; }
        var application = new App { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        System.Windows.Forms.Application.EnableVisualStyles();
        LassoHost? host = null;
        application.Startup += (_, _) =>
        {
            host = new LassoHost();
            // Opening Lasso again, from Start for example, shows the panel of the one already running.
            instance.OnActivation(() => application.Dispatcher.BeginInvoke(() => { if (SentFiles.Take() is { } files) host.CheckWhenReady(files); else host.ShowPanel(); }));
            Launcher.Register();
            TerminalCommand.PlaceAtLaunch();
            if (SentFiles.Take() is { } first) host.CheckWhenReady(first);
            _ = host.StartAsync();
        };
        application.SessionEnding += (_, _) => host?.Dispose();
        application.Exit += (_, _) => host?.Dispose();
        application.DispatcherUnhandledException += (_, eventArgs) =>
        {
            HostPaths.Log(eventArgs.Exception.ToString());
            MessageBox.Show("Lasso encountered an unexpected error. Details were saved in " + HostPaths.Logs, "Lasso", MessageBoxButton.OK, MessageBoxImage.Error);
            eventArgs.Handled = true;
            host?.Dispose();
            application.Shutdown(1);
        };
        return application.Run();
    }

    private static async Task<int> SmokeTestAsync()
    {
        // Packaging validation uses temporary data, never the user's workspace.
        var data = Path.Combine(Path.GetTempPath(), "Lasso-smoke-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(data);
        try
        {
            using var server = await ServerProcess.StartAsync(data);
            return server.BaseUri != null ? 0 : 1;
        }
        catch (Exception error) { HostPaths.Log("Smoke test: " + error); return 1; }
        finally { try { Directory.Delete(data, true); } catch (IOException) { } }
    }
}
