using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;

namespace EdisonMonitor;

public partial class App : Application
{
    private Mutex? _singleInstanceMutex;

    protected override void OnStartup(StartupEventArgs e)
    {
        bool createdNew = false;
        try
        {
            _singleInstanceMutex = new Mutex(true, @"Local\EdisonMonitor_SingleInstance_v1", out createdNew);
        }
        catch
        {
            createdNew = true;
        }
        if (!createdNew)
        {
            try
            {
                MessageBox.Show(
                    "Edison 監控中心已經在執行中，請直接切換至既有視窗（避免多開互搶瀏覽器控制權）。",
                    "Edison 監控中心",
                    MessageBoxButton.OK,
                    MessageBoxImage.Information);
            }
            catch { }
            Shutdown(0);
            return;
        }

        DispatcherUnhandledException += (_, args) =>
        {
            if (args.Exception is OperationCanceledException)
            {
                args.Handled = true;
                return;
            }
            LogCrash("DispatcherUnhandledException", args.Exception);
        };
        AppDomain.CurrentDomain.UnhandledException += (_, args) =>
        {
            if (args.ExceptionObject is Exception ex) LogCrash("UnhandledException", ex);
        };
        TaskScheduler.UnobservedTaskException += (_, args) =>
        {
            LogCrash("UnobservedTaskException", args.Exception);
            args.SetObserved();
        };
        base.OnStartup(e);
    }

    protected override void OnExit(ExitEventArgs e)
    {
        try
        {
            _singleInstanceMutex?.ReleaseMutex();
            _singleInstanceMutex?.Dispose();
            _singleInstanceMutex = null;
        }
        catch { }
        base.OnExit(e);
    }

    private static void LogCrash(string kind, Exception ex)
    {
        try
        {
            var path = Path.Combine(Path.GetTempPath(), "EdisonMonitor-error.log");
            File.AppendAllText(path, $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] {kind}:\n{ex}\n\n");
        }
        catch { }
    }
}
