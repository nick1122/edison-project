using System.IO;
using System.Net.Http.Json;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Unicode;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using Microsoft.Win32;

namespace EdisonMonitor;

public partial class MainWindow
{
    private sealed record LogEntry(long Id, long Ts, string Level, string Category, string Code,
        string CharKey, string CharName, string Message, JsonElement? Details)
    {
        [JsonIgnore] public string LocalTime => Fmt.UnixMsLocal(Ts, "MM-dd HH:mm:ss.fff", "—");
        [JsonIgnore] public string CharacterLabel => !string.IsNullOrEmpty(CharName) ? CharName : !string.IsNullOrEmpty(CharKey) ? CharKey : "系統";
        [JsonIgnore] public string LevelName => Level switch { "error" => "錯誤", "warn" => "警告", "debug" => "除錯", _ => "資訊" };
        [JsonIgnore] public string Color => Level switch { "error" => "#FDA4AF", "warn" => "#FCD34D", "debug" => "#A6BADA", _ => "#7EF7D4" };
        [JsonIgnore] public string CommandId => Detail("cmdId");
        public string Detail(string key) =>
            Details is { ValueKind: JsonValueKind.Object } details && details.TryGetProperty(key, out var value)
                && value.ValueKind is JsonValueKind.String or JsonValueKind.Number ? value.ToString().Trim() : "";
    }

    private sealed record LogPage(bool Ok, List<LogEntry> Events, int Total, bool HasMore,
        Dictionary<string, int> Counts, List<string> Categories, string? WriteError);

    private static readonly JsonSerializerOptions LogOutput = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
        Encoder = JavaScriptEncoder.Create(UnicodeRanges.All)
    };
    private readonly DispatcherTimer _logTimer = new() { Interval = TimeSpan.FromSeconds(3) };
    private readonly Stack<long> _logCursors = new();
    private CancellationTokenSource? _logRequest;
    private List<LogEntry> _logRows = new();
    private bool _logPaused, _settingLogFilters, _logHistory;
    private long _logWindowEnd;
    private string _logTraceCommand = "";

    private void SpotLogPanel_IsVisibleChanged(object sender, DependencyPropertyChangedEventArgs e)
    {
        _logTimer.Stop();
        _logTimer.Tick -= SpotLogTimer_Tick;
        _logRequest?.Cancel();
        if (e.NewValue is not true || _isClosing) return;
        _logTimer.Tick += SpotLogTimer_Tick;
        _logTimer.Start();
        if ((!_logPaused && !_logHistory) || _logRows.Count == 0)
            _ = ReadSpotLogsAsync();
    }

    private void SpotLogTimer_Tick(object? sender, EventArgs e)
    {
        if (_logRequest == null && !_logPaused && !_logHistory && !_isClosing && WindowState != WindowState.Minimized)
            _ = ReadSpotLogsAsync();
    }

    private void OpenSpotLogs_Click(object sender, RoutedEventArgs e) => OpenSpotLogs();

    private void RowSpotLogs_Click(object sender, RoutedEventArgs e)
    {
        if (GetSelectedRow() is { } vm) OpenSpotLogs(vm.Raw);
    }

    private void OpenSpotLogs(CharacterTelemetry? character = null, string? commandId = null)
    {
        var key = character == null ? "" : KeyOf(character);
        var privateKey = key.Contains(":acct:", StringComparison.OrdinalIgnoreCase);
        OpenSpotLogFilters(privateKey ? "" : key, commandId,
            privateKey ? Fmt.CleanCharName(character!.CharName) : "");
    }

    private void OpenSpotLogFilters(string key, string? commandId, string fallback = "")
    {
        _settingLogFilters = true;
        try
        {
            SetSpotLogTrace(commandId);
            SpotLogSearch.Text = _logTraceCommand.Length > 0 ? _logTraceCommand : fallback;
            SpotLogLevel.SelectedIndex = 0;
            SpotLogRange.SelectedIndex = 0;
            SpotLogCategory.SelectedIndex = 0;
            PopulateSpotLogCharacters(key.Contains(":acct:", StringComparison.OrdinalIgnoreCase) ? "" : key);
        }
        finally { _settingLogFilters = false; }
        ReturnToLatestSpotLogs();
        if (!SpotLogPanel.IsVisible) MainTabs.SelectedItem = SpotLogsTab;
    }

    private void SetSpotLogTrace(string? commandId)
    {
        _logTraceCommand = commandId?.Trim() ?? "";
        SpotLogEndTrace.Visibility = _logTraceCommand.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private void SpotLogTrace_Click(object sender, RoutedEventArgs e)
    {
        if (SpotLogGrid.SelectedItem is LogEntry row && row.CommandId.Length > 0)
            OpenSpotLogFilters(row.CharKey, row.CommandId);
    }

    private void SpotLogEndTrace_Click(object sender, RoutedEventArgs e)
    {
        SetSpotLogTrace(null);
        SpotLogSearch.Clear();
    }

    private void PopulateSpotLogCharacters(string selected)
    {
        var names = new Dictionary<string, string>(StringComparer.Ordinal);
        void Include(string key, string name)
        {
            if (string.IsNullOrWhiteSpace(key) || key.Contains(":acct:", StringComparison.OrdinalIgnoreCase)) return;
            var display = Fmt.CleanCharName(name);
            names[key] = string.IsNullOrWhiteSpace(display) ? key : display;
        }
        foreach (var row in _logRows) Include(row.CharKey, row.CharName);
        if (_charSpots.Spots != null)
            foreach (var (key, spot) in _charSpots.Spots) Include(key, spot.CharName);
        foreach (var c in _latestChars) Include(KeyOf(c), c.CharName);
        if (selected != "" && !names.ContainsKey(selected)) names[selected] = selected;
        var duplicates = names.Values.GroupBy(x => x).Where(g => g.Count() > 1).Select(g => g.Key).ToHashSet();
        FillLogCombo(SpotLogCharacter, "全部角色", names.OrderBy(x => x.Value)
            .Select(x => (x.Key, duplicates.Contains(x.Value) ? $"{x.Value} · {x.Key}" : x.Value)), selected);
    }

    private static void FillLogCombo(ComboBox combo, string label, IEnumerable<(string Key, string Text)> choices, string selected)
    {
        if (combo.IsDropDownOpen) return;
        var items = choices.Prepend(("", label)).ToList();
        if (!combo.Items.Cast<ComboBoxItem>().Select(item => ((string)item.Tag, (string)item.Content)).SequenceEqual(items))
        {
            combo.Items.Clear();
            foreach (var (key, text) in items)
                combo.Items.Add(new ComboBoxItem { Tag = key, Content = text, ToolTip = key == "" ? text : key });
        }
        combo.SelectedValue = selected;
        if (combo.SelectedIndex < 0) combo.SelectedIndex = 0;
    }

    private static string LogValue(ComboBox combo) => combo.SelectedValue as string ?? "";

    private const int LogPageSize = 500;

    // Offline UI probes inspect the generated URL without making a request.
    private string BuildSpotLogQuery() => CaptureSpotLogQuery().Url;

    private (string Url, long Through) CaptureSpotLogQuery()
    {
        var through = _logHistory ? _logWindowEnd : DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var query = new StringBuilder($"http://127.0.0.1:{_port}/api/monitor/char-spots/logs?limit={LogPageSize}");
        void Filter(string name, string value)
        {
            if (value.Length > 0) query.Append('&').Append(name).Append('=').Append(Uri.EscapeDataString(value));
        }
        // During a trace, narrow candidates on the service and apply the exact
        // match before counting, filtering by level and paginating locally.
        if (_logTraceCommand.Length == 0)
        {
            Filter("level", LogValue(SpotLogLevel));
            if (_logCursors.TryPeek(out var cursor)) Filter("before", cursor.ToString());
        }
        Filter("category", LogValue(SpotLogCategory));
        Filter("charKey", LogValue(SpotLogCharacter));
        // q is a case-insensitive substring of serialized JSON, capped at 160
        // characters. Avoid an exact JSON fragment for numbers, long strings
        // or characters escaped differently by System.Text.Json and Node.
        var search = SpotLogSearch.Text.Trim();
        if (_logTraceCommand.Length > 0)
        {
            var field = "\"cmdId\":" + JsonSerializer.Serialize(_logTraceCommand, LogOutput);
            search = field.Contains("\\u", StringComparison.Ordinal) ? "\"cmdId\":"
                : field.Length > 160 || long.TryParse(_logTraceCommand, out _) ? _logTraceCommand : field;
        }
        Filter("q", search);
        Filter("until", through.ToString());
        if (int.TryParse(LogValue(SpotLogRange), out var minutes) && minutes > 0)
            Filter("since", (through - minutes * 60_000L).ToString());
        return (query.ToString(), through);
    }

    private void SetSpotLogMode()
    {
        var history = _logHistory;
        SpotLogLiveText.Text = history ? "歷史頁 · 已凍結" : _logPaused ? "已暫停更新" : "● 每 3 秒更新";
        SpotLogLiveText.Foreground = Fmt.BrushOf(history || _logPaused ? "#FCD34D" : "#7EF7D4");
        SpotLogPause.Content = _logPaused ? "繼續更新" : "暫停更新";
        SpotLogPause.IsEnabled = !history;
        SpotLogNewest.IsEnabled = history;
        SpotLogPrevious.IsEnabled = _logCursors.Count > 0;
    }

    private async Task ReadSpotLogsAsync(bool debounce = false)
    {
        if (_isClosing || !SpotLogPanel.IsVisible) return;
        _logRequest?.Cancel();
        using var request = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
        _logRequest = request;
        SetSpotLogMode();
        try
        {
            if (debounce) await Task.Delay(280, request.Token);
            if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
            if (string.IsNullOrEmpty(_token)) throw new InvalidOperationException("本機服務尚未連線");
            var (query, through) = CaptureSpotLogQuery();
            var page = await FetchSpotLogPageAsync(query, _logTraceCommand,
                LogValue(SpotLogLevel), _logCursors.TryPeek(out var cursor) ? cursor : long.MaxValue, request.Token);
            request.Token.ThrowIfCancellationRequested();
            ApplySpotLogPage(page);
            // A cancelled or failed poll must not change the visible page's cutoff.
            _logWindowEnd = through;
        }
        catch (OperationCanceledException) when (request.IsCancellationRequested) { }
        catch (Exception ex)
        {
            if (request.IsCancellationRequested) return;
            SpotLogStatus.Text = $"日誌讀取失敗{(_logRows.Count > 0 ? " · 保留上次結果" : "")} · {ex.Message}";
            SpotLogStatus.Foreground = Fmt.BrushOf("#FDA4AF");
            SpotLogEmpty.Text = "無法載入事件，請確認同步服務已啟動";
        }
        finally
        {
            if (ReferenceEquals(request, _logRequest)) _logRequest = null;
        }
    }

    private async Task<LogPage> FetchSpotLogPageAsync(string query, string command, string level, long before, CancellationToken token)
    {
        // No access to WPF state beyond this point. The response (up to 500
        // events) may already be buffered when JSON parsing starts.
        async Task<LogPage> ReadAsync(string url)
        {
            using var response = await _http.GetAsync(url, token).ConfigureAwait(false);
            if (!response.IsSuccessStatusCode) throw new InvalidDataException($"HTTP {(int)response.StatusCode}，請確認同步服務版本與連線");
            var result = await response.Content.ReadFromJsonAsync<LogPage>(cancellationToken: token).ConfigureAwait(false);
            if (result is not { Ok: true, Events: not null, Counts: not null, Categories: not null })
                throw new InvalidDataException("日誌格式不符");
            return result;
        }

        var first = await ReadAsync(query).ConfigureAwait(false);
        if (command.Length == 0) return first;
        var page = first;
        var cursor = long.MaxValue;
        const int MaxTracePages = 20;
        int fetchedPages = 1;
        // A narrow command search normally returns a single page. When the
        // index also matches unrelated rows, a match can lie on a later page.
        while (page.HasMore && fetchedPages < MaxTracePages)
        {
            fetchedPages++;
            token.ThrowIfCancellationRequested();
            if (page.Events.Count == 0 || page.Events[^1].Id >= cursor)
                throw new InvalidDataException("日誌分頁游標未前進");
            cursor = page.Events[^1].Id;
            page = await ReadAsync(query + "&before=" + cursor).ConfigureAwait(false);
            first.Events.AddRange(page.Events);
        }
        return ExactSpotLogTrace(first, command, level, before);
    }

    private static LogPage ExactSpotLogTrace(LogPage source, string command, string level, long before)
    {
        var counts = new Dictionary<string, int>(StringComparer.Ordinal);
        var rows = new List<LogEntry>();
        int total = 0;
        bool hasMore = false;
        foreach (var row in source.Events)
        {
            if (row.CommandId != command) continue;
            counts[row.Level] = counts.GetValueOrDefault(row.Level) + 1;
            if (level.Length > 0 && row.Level != level) continue;
            total++;
            if (row.Id >= before) continue;
            if (rows.Count < LogPageSize) rows.Add(row);
            else hasMore = true;
        }
        return source with { Events = rows, Counts = counts, Total = total, HasMore = hasMore };
    }

    private void ApplySpotLogPage(LogPage page)
    {
        if (!_logRows.Select(x => x.Id).SequenceEqual(page.Events.Select(x => x.Id)))
        {
            var selected = (SpotLogGrid.SelectedItem as LogEntry)?.Id;
            _logRows = page.Events;
            SpotLogGrid.ItemsSource = _logRows;
            SpotLogGrid.SelectedItem = _logRows.Find(x => x.Id == selected) ?? _logRows.FirstOrDefault();
        }
        _settingLogFilters = true;
        try
        {
            var category = LogValue(SpotLogCategory);
            FillLogCombo(SpotLogCategory, "全部分類", page.Categories.Append(category).Where(c => c.Length > 0)
                .Distinct().OrderBy(c => c).Select(c => (c, c)), category);
            PopulateSpotLogCharacters(LogValue(SpotLogCharacter));
        }
        finally { _settingLogFilters = false; }
        SpotLogErrors.Content = $"錯誤  {page.Counts.GetValueOrDefault("error"):N0}";
        SpotLogWarnings.Content = $"警告  {page.Counts.GetValueOrDefault("warn"):N0}";
        SpotLogInfos.Content = $"資訊  {page.Counts.GetValueOrDefault("info"):N0}";
        SpotLogDebug.Content = $"除錯  {page.Counts.GetValueOrDefault("debug"):N0}";
        SpotLogEmpty.Visibility = _logRows.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        SpotLogEmpty.Text = "找不到相符事件，請調整時間或清除篩選";
        SpotLogOlder.IsEnabled = page.HasMore && _logRows.Count > 0;
        SpotLogExport.IsEnabled = _logRows.Count > 0;
        var warning = string.IsNullOrEmpty(page.WriteError) ? "" : $"  ·  ⚠ 本機日誌讀寫異常 {page.WriteError}";
        SpotLogStatus.Text = $"第 {_logCursors.Count + 1} 頁  ·  本頁 {_logRows.Count:N0} 筆  ·  共符合 {page.Total:N0} 筆  ·  更新於 {DateTime.Now:HH:mm:ss}{warning}";
        SpotLogStatus.Foreground = Fmt.BrushOf(warning.Length == 0 ? "#AABCD9" : "#FCD34D");
    }

    private void ResetSpotLogPage(bool debounce = false)
    {
        SetSpotLogMode();
        _logRows = new();
        SpotLogGrid.ItemsSource = _logRows;
        SpotLogErrors.Content = "錯誤  —";
        SpotLogWarnings.Content = "警告  —";
        SpotLogInfos.Content = "資訊  —";
        SpotLogDebug.Content = "除錯  —";
        SpotLogEmpty.Text = SpotLogStatus.Text = "正在讀取事件…";
        SpotLogEmpty.Visibility = Visibility.Visible;
        SpotLogOlder.IsEnabled = SpotLogExport.IsEnabled = SpotLogCopy.IsEnabled = false;
        _ = ReadSpotLogsAsync(debounce);
    }

    private void SpotLogFilter_Changed(object sender, RoutedEventArgs e)
    {
        if (_settingLogFilters) return;
        if (sender == SpotLogSearch && _logTraceCommand.Length > 0) SetSpotLogTrace(null);
        if (!IsLoaded || !SpotLogPanel.IsVisible) return;
        ReturnToLatestSpotLogs(sender == SpotLogSearch);
    }

    private void SpotLogCount_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { Tag: string level }) SpotLogLevel.SelectedValue = LogValue(SpotLogLevel) == level ? "" : level;
    }

    private void SpotLogPause_Click(object sender, RoutedEventArgs e)
    {
        _logPaused = !_logPaused;
        SetSpotLogMode();
        if (!_logPaused) _ = ReadSpotLogsAsync();
        else if (_logRows.Count > 0) _logRequest?.Cancel();
    }

    private void SpotLogClear_Click(object sender, RoutedEventArgs e) => OpenSpotLogs();
    private void SpotLogRefresh_Click(object sender, RoutedEventArgs e) => _ = ReadSpotLogsAsync();

    private void SpotLogOlder_Click(object sender, RoutedEventArgs e)
    {
        if (!SpotLogOlder.IsEnabled || _logRows.Count == 0) return;
        _logHistory = true;
        _logCursors.Push(_logRows[^1].Id);
        ResetSpotLogPage();
    }

    private void SpotLogPrevious_Click(object sender, RoutedEventArgs e)
    {
        if (_logCursors.TryPop(out _)) ResetSpotLogPage();
    }

    private void SpotLogNewest_Click(object sender, RoutedEventArgs e) => ReturnToLatestSpotLogs();

    private void ReturnToLatestSpotLogs(bool debounce = false)
    {
        _logHistory = false;
        _logCursors.Clear();
        ResetSpotLogPage(debounce);
    }

    private void SpotLogGrid_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        var row = SpotLogGrid.SelectedItem as LogEntry;
        SpotLogCopy.IsEnabled = row != null;
        SpotLogTrace.IsEnabled = row?.CommandId.Length > 0;
        SpotLogHeadline.Text = row?.Message ?? "選取一筆事件查看紀錄";
        SpotLogHeadline.ToolTip = row?.Message;
        SpotLogHeadline.Foreground = Fmt.BrushOf(row?.Color ?? "#A6B8D3");
        SpotLogMeta.Text = row == null ? "" : $"{row.LocalTime}  ·  {row.LevelName}  ·  {row.CharacterLabel}\n{row.Category}  /  {row.Code}";
        ShowSpotLogDiagnosis(row);
        SpotLogSummaryScroll.ScrollToHome();
        SpotLogDetails.Text = row == null ? "" : JsonSerializer.Serialize(row, LogOutput);
        SpotLogDetails.ScrollToHome();
    }

    private static string SpotLogCause(string clientCode) => clientCode switch
    {
        "panel-stop" => "遊戲面板手動停止",
        "panel-trigger" => "面板觸發停止，未確認手動操作",
        "console-stop" => "主控台停止移動",
        "spot-stop" => "練功點停止",
        "ai-stop" => "AI 全停",
        "ai-timeout" => "AI 移動逾時，請查看後續重試",
        "stop-all" => "隊長緊急停止",
        "town-stone" => "隊長緊急回城",
        "pk-interrupt" => "PK 戰鬥中斷",
        "las-stuck" => "拉斯塔巴德跨圖路線受阻",
        "las-walk-timeout" => "拉斯塔巴德跨圖步行逾時",
        "walk-stuck" => "步行受阻卡點",
        "walk-timeout" => "步行或載入逾時",
        "reconnect-timeout" => "連線恢復逾時",
        "cc-locked" => "受控狀態逾時",
        "cancelled" or "failed" or "" => "來源未提供",
        _ => clientCode
    };

    private static string SpotLogPathStats(string message)
    {
        // The journal carries the counters in the terminal message. Keep older
        // rows readable without treating omitted fields as reported zeros.
        int start = message.IndexOf("尋路統計", StringComparison.Ordinal);
        if (start < 0) return "";
        var fields = new Dictionary<string, int>();
        foreach (var part in message[start..].Split('·', StringSplitOptions.TrimEntries))
        {
            var pair = part.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (pair.Length == 2 && int.TryParse(pair[1], out int value) && value >= 0)
                fields[pair[0]] = value;
        }
        if (fields.Count == 0) return "";
        string N(string name) => fields.TryGetValue(name, out int n) ? n.ToString("N0") : "—";
        var text = new StringBuilder()
            .AppendLine($"首段規劃 {N("首段")} 步 · 直距 {N("直距")} 格 · 牆長取樣 {N("牆長")} 格")
            .AppendLine($"計畫 {N("計畫")} · 轉向 {N("轉向")} · 緩轉 {N("緩轉")} · 擴圈 {N("擴圈")}")
            .AppendLine($"遇阻 {N("遇阻")} 次，含角色或怪物占用 {N("占用")} 次")
            .AppendLine($"讓行 {N("讓行")} · 動作等待 {N("待招")} · 失步 {N("失步")} · 卡點重查 {N("卡點")}");
        if (fields.GetValueOrDefault("待招") > 0)
            text.AppendLine("待招是等技能或動作結束，單看等待次數無法判定卡住。");
        if (fields.GetValueOrDefault("占用") > 0)
            text.AppendLine("同一格可重複遇阻，占用次數已含在遇阻總數內。");
        if (fields.GetValueOrDefault("卡點") > 0)
            text.AppendLine("卡點重查可能已恢復，請核對行程結果。");
        return text.ToString().TrimEnd();
    }

    private void ShowSpotLogDiagnosis(LogEntry? row)
    {
        SpotLogRouteCard.Visibility = Visibility.Collapsed;
        SpotLogRouteTitle.Text = SpotLogRouteText.Text = "";
        if (row == null) return;
        var command = row.CommandId;
        // Never merge anonymous entries merely because their command ids match.
        var related = command.Length == 0 || string.IsNullOrWhiteSpace(row.CharKey)
            ? new List<LogEntry> { row }
            : _logRows.Where(r => r.CharKey == row.CharKey && r.CommandId == command).ToList();
        var terminal = related.FirstOrDefault(r => r.Code is "route-arrived" or "route-cancelled" or "route-failed");
        var selected = terminal ?? row;
        bool route = terminal != null || row.Detail("action") == "group-hunt" || row.Category == "spot";
        var text = new StringBuilder();
        if (command.Length > 0)
        {
            text.AppendLine($"指令 {command}");
            if (!string.IsNullOrWhiteSpace(row.CharKey))
                text.AppendLine($"本頁同指令 {related.Count} 筆 · 回執 {related.Count(r => r.Code == "ack")} 筆");
        }
        var clientCode = selected.Detail("clientCode");
        var reason = selected.Detail("reason");
        if (selected.Code is "route-cancelled" or "route-failed" || clientCode.Length > 0 && selected.Code != "route-arrived")
        {
            var cause = SpotLogCause(clientCode);
            var code = clientCode.Length > 0 && cause != clientCode ? $"（{clientCode}）" : "";
            text.AppendLine((selected.Code == "route-cancelled" ? "取消來源　" : "原因　") + cause + code);
        }
        if (reason.Length > 0) text.AppendLine(reason);
        if (clientCode is "las-stuck" or "las-walk-timeout")
        {
            var map = selected.Detail("mapId");
            var x = selected.Detail("x");
            var y = selected.Detail("y");
            if (map.Length > 0 && x.Length > 0 && y.Length > 0)
                text.AppendLine($"回報位置　圖 {map}（{x}, {y}）");
            text.AppendLine("比對前後座標和距傳點格數。原地不動時請檢查轉角與通道占用，已到傳點則查看後續有無切圖。");
        }
        else if (terminal == null && selected.Detail("stage") == "las-walk")
            text.AppendLine("拉斯塔巴德跨圖步行階段。請比對前後座標或地圖編號，確認行程進度。");
        if (selected.Detail("action") == "hot-update" && reason == "熱更新進行中")
            text.AppendLine("分頁正在處理先前的更新，這次重複請求未執行。請先查看角色清單的版本與最近熱更新時間。");
        if (terminal == null && route && command.Length > 0)
            text.AppendLine("本頁未見行程結果。回執可能只代表已排程，請查同行程。");
        var stats = SpotLogPathStats(selected.Message);
        if (stats.Length > 0)
        {
            text.AppendLine(stats);
            var separator = row.Message.IndexOf(" · 尋路統計", StringComparison.Ordinal);
            if (separator > 0) SpotLogHeadline.Text = row.Message[..separator];
        }
        if (text.Length == 0) return;
        SpotLogRouteTitle.Text = terminal?.Code switch
        {
            "route-arrived" => "行程已抵達",
            "route-cancelled" => "行程已取消",
            "route-failed" => "行程失敗",
            _ => route ? "行程判讀" : "指令明細"
        };
        SpotLogRouteTitle.Foreground = Fmt.BrushOf(terminal?.Code switch
        {
            "route-arrived" => "#7EF7D4", "route-cancelled" => "#FCD34D", "route-failed" => "#FDA4AF", _ => "#82D6FF"
        });
        SpotLogRouteText.Text = text.ToString().TrimEnd();
        SpotLogRouteCard.Visibility = Visibility.Visible;
    }

    private async void SpotLogCopy_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() =>
    {
        Clipboard.SetText(SpotLogDetails.Text);
        ShowToast("已複製事件 JSON");
        return Task.CompletedTask;
    }, "複製事件");

    private async void SpotLogExport_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var rows = _logRows;
        if (rows.Count == 0) return;
        var dialog = new SaveFileDialog
        {
            FileName = $"edison-events-{DateTime.Now:yyyyMMdd-HHmmss}.json",
            Filter = "JSON 日誌 (*.json)|*.json", DefaultExt = ".json", AddExtension = true
        };
        if (dialog.ShowDialog(this) != true) return;
        await File.WriteAllTextAsync(dialog.FileName, JsonSerializer.Serialize(rows, LogOutput), _cts.Token);
        ShowToast($"已匯出本頁 {rows.Count} 筆事件");
    }, "匯出事件紀錄");
}
