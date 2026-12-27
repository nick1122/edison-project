using System.Reflection;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using EdisonMonitor;

internal static class Program
{
    // A hidden window keeps the live polling timer and HTTP client dormant.
    [STAThread]
    public static void Main()
    {
        var app = new App();
        app.InitializeComponent();
        var window = new MainWindow();
        const BindingFlags flags = BindingFlags.Instance | BindingFlags.NonPublic;
        var type = typeof(MainWindow);
        object Run(string name, params object[] args) => type.GetMethod(name, flags).Invoke(window, args);
        T Field<T>(string name) => (T)window.FindName(name);
        string Text(string name) => Field<TextBlock>(name).Text;
        string Query() => Uri.UnescapeDataString((string)Run("BuildSpotLogQuery"));
        void Click(string name) => Field<Button>(name).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        void Check(bool ok, string name)
        {
            if (!ok) throw new Exception(name);
            Console.WriteLine("PASS  " + name);
        }
        const string command = "mc_21_1798353680580";
        var actor = new CharacterTelemetry { CharKey = "s1:sample", CharName = "範例角色" };
        type.GetField("_latestChars", flags).SetValue(window, new List<CharacterTelemetry> { actor });
        object Event(long id, string code, string client = "", string reason = "", string stats = "",
            string key = "s1:sample", string cmd = command, string stage = "") => new
        {
            id, ts = 1798353680580 + id, level = code == "route-failed" ? "warn" : "debug",
            category = "control", code, charKey = key, charName = "範例角色",
            message = code + stats, details = new { cmdId = cmd, action = "group-hunt", clientCode = client,
                reason, stage, mapId = 450, x = 123, y = 456 }
        };
        object Model(params object[] events)
        {
            var payload = new { ok = true, events, total = events.Length, hasMore = false,
                counts = new { debug = events.Length }, categories = new[] { "control" } };
            var model = JsonSerializer.Deserialize(JsonSerializer.Serialize(payload),
                type.GetNestedType("LogPage", BindingFlags.NonPublic), new JsonSerializerOptions(JsonSerializerDefaults.Web));
            return model;
        }
        void Page(params object[] events) => Run("ApplySpotLogPage", Model(events));
        object Trace(string cmd, string level, long before, params object[] events) =>
            type.GetMethod("ExactSpotLogTrace", BindingFlags.Static | BindingFlags.NonPublic)
                .Invoke(null, new object[] { Model(events), cmd, level, before });
        Run("OpenSpotLogs", actor, command);
        Check(!window.IsVisible && Query().Contains("&charKey=s1:sample") &&
            Query().Contains("&q=\"cmdId\":\"" + command + "\""), "role and exact command search");
        Click("SpotLogEndTrace");
        Check(Query().Contains("&charKey=s1:sample") && !Query().Contains("&q="), "clear command only");
        const string stats = " · 尋路統計 · 首段 23 · 計畫 4 · 轉向 11 · 擴圈 1 · 遇阻 7 · 讓行 2 · 待招 3 · 失步 0 · 卡點 1 · 占用 6 · 直距 8 · 牆長 14 · 緩轉 2";
        Page(Event(4, "ack"), Event(3, "route-failed", "walk-stuck", "受阻", stats),
            Event(2, "route-arrived", key: "s2:sample"), Event(1, "route-arrived", cmd: command + "1"));
        var info = Text("SpotLogRouteText");
        Check(Text("SpotLogRouteTitle") == "行程失敗" && info.Contains("同指令 2 筆") && info.Contains("walk-stuck"),
            "one command, one role, linked terminal and ack");
        Check(info.Contains("首段規劃 23 步") && info.Contains("直距 8 格") && info.Contains("牆長取樣 14 格")
            && info.Contains("占用 6 次") && info.Contains("動作等待 3") && info.Contains("單看等待"), "path and wait counters");
        Check(info.Contains("緩轉 2"), "recent turn counters are visible");
        foreach (var size in new[] { new Size(1160, 640), new Size(1440, 820) })
        {
            var root = (FrameworkElement)window.Content;
            for (int i = 0; i < 3; i++)
            {
                window.Dispatcher.Invoke(() => {}, DispatcherPriority.ContextIdle);
                root.Measure(size);
                root.Arrange(new Rect(size));
                root.UpdateLayout();
            }
            var panel = Field<Grid>("SpotLogPanel");
            bool InBounds(Button button)
            {
                var p = button.TranslatePoint(new Point(), panel);
                return button.ActualWidth > 0 && p.X >= 0 && p.X + button.ActualWidth <= panel.ActualWidth + 1 &&
                    p.Y >= 0 && p.Y + button.ActualHeight <= panel.ActualHeight + 1;
            }
            Check(InBounds(Field<Button>("SpotLogCopy")) && InBounds(Field<Button>("SpotLogTrace"))
                && Field<ScrollViewer>("SpotLogSummaryScroll").ActualHeight >= 72
                && Field<TextBox>("SpotLogDetails").ActualHeight >= 56,
                $"summary, trace and JSON visible at {size.Width} by {size.Height}");
        }
        var json = Field<TextBox>("SpotLogDetails").Text;
        Check(JsonDocument.Parse(json).RootElement.GetProperty("code").GetString() == "ack" &&
            !json.Contains("\"commandId\"") && Field<Button>("SpotLogExport").IsEnabled, "original JSON preserved");
        Field<ComboBox>("SpotLogLevel").SelectedValue = "warn";
        Field<ComboBox>("SpotLogRange").SelectedValue = "15";
        Field<ComboBox>("SpotLogCategory").SelectedValue = "control";
        Click("SpotLogTrace");
        Check(Query().Contains("&charKey=s1:sample") && Query().Contains(command) && !Query().Contains("&level=")
            && !Query().Contains("&since=") && !Query().Contains("&category="), "trace includes other levels and times");
        Field<TextBox>("SpotLogSearch").Text = "其他關鍵詞";
        Check(Query().Contains("&q=其他關鍵詞") && Field<Button>("SpotLogEndTrace").Visibility == Visibility.Collapsed, "free search");
        Page(Event(5, "route-cancelled", "panel-trigger", "面板按鈕"));
        Check(Text("SpotLogRouteText").Contains("未確認手動") && Text("SpotLogRouteText").Contains("面板按鈕"), "cancel source");
        Page(Event(6, "route-cancelled", "ai-timeout"));
        Check(Text("SpotLogRouteText").Contains("AI 移動逾時"), "AI timeout not a manual stop");
        Page(Event(7, "route-arrived", stats: " · 尋路統計 · 首段 8 · 遇阻 0 · 待招 2"));
        Check(Text("SpotLogRouteText").Contains("占用 —") && Text("SpotLogRouteText").Contains("牆長取樣 —"), "old clients");
        Check(Text("SpotLogRouteText").Contains("緩轉 —"), "missing turn counter is not zero");
        Page(Event(8, "ack"));
        Check(Text("SpotLogRouteText").Contains("未見行程結果"), "ack alone is not arrival");
        Page(Event(9, "ack", cmd: ""));
        Check(!Field<Button>("SpotLogTrace").IsEnabled, "missing id");
        Page(Event(15, "ack", stage: "las-walk"));
        Check(Text("SpotLogRouteText").Contains("拉斯塔巴德跨圖步行階段") && !Text("SpotLogRouteText").Contains("受阻"),
            "Las portal walking alone does not indicate a failure");
        Page(Event(16, "route-failed", "las-stuck", "距傳點 12 格"));
        var las = Text("SpotLogRouteText");
        Check(las.Contains("拉斯塔巴德跨圖路線受阻") && las.Contains("las-stuck") && las.Contains("距傳點 12 格")
            && las.Contains("圖 450（123, 456）") && las.Contains("通道占用") && las.Contains("切圖"),
            "Las route failure shows original reason, reported location and portal checks");
        foreach (var (id, code, source) in new[] { (10, "panel-stop", "面板手動停止"), (11, "console-stop", "主控台停止"),
            (12, "spot-stop", "練功點停止"), (13, "ai-stop", "AI 全停"), (14, "cancelled", "來源未提供") })
        {
            Page(Event(id, "route-cancelled", code));
            Check(Text("SpotLogRouteText").Contains(source), "cancel " + code);
        }
        Run("OpenSpotLogs", new CharacterTelemetry { CharKey = "s1:acct:sample", CharName = "範例" }, command);
        Check(!Query().Contains("acct:") && Query().Contains(command), "account keys excluded");
        Run("SpotLogClear_Click", null, null);
        Check(!Query().Contains("&q=") && !Query().Contains("&charKey="), "clear all filters");
        var grid = Field<DataGrid>("SpotLogGrid");
        var trace = Trace(command, "warn", long.MaxValue,
            Event(20, "ack", cmd: command.ToUpperInvariant()), Event(19, "route-failed", cmd: command + "1"),
            Event(18, "ack"), Event(17, "route-failed"));
        Run("ApplySpotLogPage", trace);
        Check(grid.Items.Count == 1 && Field<Button>("SpotLogWarnings").Content.ToString().EndsWith("1")
            && Field<Button>("SpotLogDebug").Content.ToString().EndsWith("1"),
            "trace validates exact case and full id before level counts");
        var longCommand = new string('a', 159);
        Run("OpenSpotLogs", actor, longCommand);
        Check(Query().Contains("&q=" + longCommand), "long command avoids truncated JSON fragment");
        var many = Enumerable.Range(1, 501).Reverse().Select(i => Event(i, "ack", cmd: longCommand)).ToArray();
        Run("ApplySpotLogPage", Trace(longCommand, "", long.MaxValue, many));
        Check(grid.Items.Count == 500 && Field<Button>("SpotLogOlder").IsEnabled,
            "exact trace pages only retained matches");
        Run("ApplySpotLogPage", Trace(longCommand, "", 2, many));
        Check(grid.Items.Count == 1 && !Field<Button>("SpotLogOlder").IsEnabled, "trace cursor is exclusive");
        Run("SpotLogClear_Click", null, null);
        Field<ComboBox>("SpotLogRange").SelectedValue = "15";
        const long cutoff = 1798353681000;
        type.GetField("_logWindowEnd", flags).SetValue(window, cutoff);
        Run("ApplySpotLogPage", Trace(longCommand, "", long.MaxValue, many));
        _ = Query();
        Check((long)type.GetField("_logWindowEnd", flags).GetValue(window) == cutoff,
            "pending live query cannot shift visible snapshot");
        Click("SpotLogOlder");
        var historical = Query();
        Check(historical.Contains("&before=2") && historical.Contains("&until=" + cutoff)
            && historical.Contains("&since=" + (cutoff - 900000)), "history shares both snapshot boundaries");
        Click("SpotLogPrevious");
        Check(Query().Contains("&until=" + cutoff) && !Query().Contains("&before=")
            && Field<Button>("SpotLogNewest").IsEnabled && !Field<Button>("SpotLogPrevious").IsEnabled,
            "previous page stays frozen on first page");
        Click("SpotLogNewest");
        Check(!Field<Button>("SpotLogNewest").IsEnabled && Field<Button>("SpotLogPause").IsEnabled,
            "newest explicitly exits history");
        app.Shutdown();
    }
}
