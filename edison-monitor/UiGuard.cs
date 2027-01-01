using System;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Windows;

namespace EdisonMonitor;

internal static class UiGuard
{
    public static async Task RunAsync(Func<Task> action, string context, Action<string>? onError = null)
    {
        try
        {
            await action();
        }
        catch (OperationCanceledException)
        {
            // Normal cancellation on window close or superseded request.
        }
        catch (Exception ex)
        {
            var msg = $"⚠ {context}失敗：{ex.Message}";
            try
            {
                var logPath = App.GetSafeLogPath("EdisonMonitor-error.log");
                File.AppendAllText(logPath, $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] [UiGuard:{context}] {ex.GetType().Name}: {App.RedactSecrets(ex.Message)}\n", Encoding.UTF8);
            }
            catch { }

            if (onError != null)
            {
                try { onError(msg); } catch { }
            }
            else
            {
                try { MessageBox.Show(msg, "操作失敗", MessageBoxButton.OK, MessageBoxImage.Warning); } catch { }
            }
        }
    }
}
