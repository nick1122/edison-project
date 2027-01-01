using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Interop;

namespace EdisonMonitor;

public partial class App : Application
{
    private Mutex? _singleInstanceMutex;
    private bool _ownsMutex;
    private static readonly Queue<long> RecentUiErrorTicks = new();
    private static int _recoveredUiErrorCount;
    public static int RecoveredUiErrorCount => Volatile.Read(ref _recoveredUiErrorCount);

    [DllImport("dwmapi.dll", PreserveSig = true)]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    [DllImport("dwmapi.dll", PreserveSig = true)]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref uint attrValue, int attrSize);

    public static void ApplyDarkTitleBar(Window? win)
    {
        if (win == null) return;
        try
        {
            var hwnd = new WindowInteropHelper(win).EnsureHandle();
            if (hwnd == IntPtr.Zero) return;
            int dark = 1;
            _ = DwmSetWindowAttribute(hwnd, 20, ref dark, sizeof(int)); // DWMWA_USE_IMMERSIVE_DARK_MODE
            _ = DwmSetWindowAttribute(hwnd, 19, ref dark, sizeof(int)); // Win10 1903 fallback
            uint caption = 0x000F0907; // #07090F (BBGGRR) Carbon Noir title bar
            uint text = 0x00E1D5CB;    // #CBD5E1 soft platinum caption text
            uint border = 0x0034241D;  // #1D2434 subtle hairline window border
            _ = DwmSetWindowAttribute(hwnd, 35, ref caption, sizeof(uint)); // DWMWA_CAPTION_COLOR
            _ = DwmSetWindowAttribute(hwnd, 36, ref text, sizeof(uint));    // DWMWA_TEXT_COLOR
            _ = DwmSetWindowAttribute(hwnd, 34, ref border, sizeof(uint));  // DWMWA_BORDER_COLOR
        }
        catch { }
    }

    protected override void OnStartup(StartupEventArgs e)
    {
        EventManager.RegisterClassHandler(typeof(Window), Window.LoadedEvent,
            new RoutedEventHandler((sender, _) => { if (sender is Window w) ApplyDarkTitleBar(w); }));

        bool createdNew = false;
        var allowMulti = string.Equals(Environment.GetEnvironmentVariable("EDISON_ALLOW_MULTI_INSTANCE"), "1", StringComparison.Ordinal);
        if (allowMulti)
        {
            createdNew = true;
            _ownsMutex = false;
        }
        else
        {
            try
            {
                _singleInstanceMutex = new Mutex(true, @"Local\EdisonMonitor_SingleInstance_v1", out createdNew);
                _ownsMutex = createdNew;
            }
            catch
            {
                createdNew = true;
                _ownsMutex = false;
            }
        }
        if (!createdNew)
        {
            try { _singleInstanceMutex?.Dispose(); } catch { }
            _singleInstanceMutex = null;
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
            var ex = args.Exception;
            if (ex is OperationCanceledException)
            {
                args.Handled = true;
                return;
            }
            LogCrash("DispatcherUnhandledException", ex);

            var isFatal = ex is OutOfMemoryException or StackOverflowException or AccessViolationException
                          || (ex is System.Windows.Markup.XamlParseException && (MainWindow == null || !MainWindow.IsLoaded));
            if (isFatal) return;

            var nowTick = Environment.TickCount64;
            while (RecentUiErrorTicks.Count > 0 && (nowTick - RecentUiErrorTicks.Peek()) > 30_000)
                RecentUiErrorTicks.Dequeue();
            RecentUiErrorTicks.Enqueue(nowTick);

            if (RecentUiErrorTicks.Count <= 8)
            {
                Interlocked.Increment(ref _recoveredUiErrorCount);
                args.Handled = true;
                try
                {
                    if (MainWindow is MainWindow mw && mw.IsLoaded)
                        mw.NotifyRecoveredUiError(ex);
                }
                catch { }
            }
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
            if (_ownsMutex)
            {
                _singleInstanceMutex?.ReleaseMutex();
                _ownsMutex = false;
            }
            _singleInstanceMutex?.Dispose();
            _singleInstanceMutex = null;
        }
        catch { }
        base.OnExit(e);
    }

    internal static string GetSafeLogPath(string fileName)
    {
        var dir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "EdisonMonitor", "logs");
        Directory.CreateDirectory(dir);
        return Path.Combine(dir, fileName);
    }

    internal static string RedactSecrets(string text)
    {
        if (string.IsNullOrEmpty(text)) return text;
        var s = System.Text.RegularExpressions.Regex.Replace(
            text,
            @"([?&](?:tk|token|key|api_key|password|pwd)=)[^&\s""'<>]+",
            "$1[REDACTED]",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        s = System.Text.RegularExpressions.Regex.Replace(
            s,
            @"(Bearer\s+)[A-Za-z0-9._\-+/=]{8,}",
            "$1[REDACTED]",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        return s;
    }

    private static void LogCrash(string kind, Exception ex)
    {
        try
        {
            var path = GetSafeLogPath("EdisonMonitor-error.log");
            if (File.Exists(path) && new FileInfo(path).Length > 2 * 1024 * 1024)
            {
                var bak = path + ".1";
                try { if (File.Exists(bak)) File.Delete(bak); } catch { }
                try { File.Move(path, bak); } catch { }
            }
            File.AppendAllText(path, $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] {kind}:\n{RedactSecrets(ex.ToString())}\n\n");
        }
        catch { }
    }
}
