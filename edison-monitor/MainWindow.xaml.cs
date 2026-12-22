using System.Collections.ObjectModel;
using System.Diagnostics;
using System.IO;
using System.Media;
using System.Net.Http;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Win32;

namespace EdisonMonitor;

public partial class MainWindow : Window
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNameCaseInsensitive = true
    };

    private readonly ObservableCollection<CharacterRowViewModel> _rows = new();
    private readonly ObservableCollection<CharacterRowViewModel> _readinessRows = new();
    private readonly ObservableCollection<CharacterRowViewModel> _profitRows = new();
    private readonly ObservableCollection<SquadTraceRowViewModel> _traceRows = new();
    private readonly ObservableCollection<AlertEventItem> _alertRows = new();
    private readonly ObservableCollection<ChromiumTabRow> _browserTabRows = new();

    private readonly Dictionary<string, CharacterRowViewModel> _rowByKey = new(StringComparer.Ordinal);
    private readonly HashSet<string> _checkedKeys = new(StringComparer.Ordinal);
    private readonly Dictionary<string, SquadTraceRowViewModel> _traceRowById = new(StringComparer.Ordinal);
    private readonly HashSet<string> _loggedRejectKeys = new(StringComparer.Ordinal);
    private readonly Dictionary<string, (bool dead, bool pk, bool stale, bool lowHp)> _prevAlertState = new(StringComparer.Ordinal);
    private readonly Dictionary<string, DateTime> _lastSoundAt = new(StringComparer.Ordinal);
    private readonly Dictionary<string, DateTime> _lastRescueAt = new(StringComparer.Ordinal);
    private readonly List<SquadCmdTrace> _traces = new();
    private List<HuntBookmarkItem> _huntBookmarks = new();
    private List<HuntTeleportItem> _huntTeleports = new();
    private List<GroupAutoPresetItem> _groupAutoPresets = new();
    private Dictionary<string, object?>? _savedGroupNativeAutoPatch;
    private string _humanProfile = "natural";
    private bool _syncingHumanCombo;
    private MonitorAutoPartyState _autoParty = new();
    private bool _syncingAutoPartyUi;
    private string _apLeaderSig = "";
    private FindSpottedEvent? _latestFindSpotted;
    private long _lastFindSpottedAtShown;
    private int _findSightingCount;
    private string _ghPresetSig = "";
    private bool _updatingHeaderCheck;

    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(9) };
    private readonly CancellationTokenSource _cts = new();

    private const string DefaultReadyToast = "✅ 就緒 · 雙擊任一角色列可切換至對應 Chrome / Chromium 分頁，右鍵可執行單人遠端控制。";

    private ClientWebSocket? _ws;
    private readonly SemaphoreSlim _wsSendLock = new(1, 1);
    private readonly SemaphoreSlim _osActionLock = new(1, 1);

    private List<CharacterTelemetry> _rawLatestChars = new();
    private List<CharacterTelemetry> _latestChars = new();
    private AccountFilterConfig _accountFilter = new();
    private MonitorSnapshot? _latestSnapshot;
    private DateTime _lastJsonErrLogAt = DateTime.MinValue;

    private void ReportJsonError(string source, Exception ex)
    {
        var now = DateTime.UtcNow;
        if ((now - _lastJsonErrLogAt).TotalSeconds < 15) return;
        _lastJsonErrLogAt = now;
        var msg = ex.Message.Length > 180 ? ex.Message[..180] : ex.Message;
        _ = Dispatcher.BeginInvoke(() => AddAlertEvent("warn", "資料解析", source, msg));
    }
    private string _selectedKey = "";
    private string _selectedLeaderKey = "";
    private string _token = "";
    private int _port = 38945;
    private string _syncDir = "";
    private bool _wsConnected;
    private DispatcherTimer? _toastTimer;
    private DispatcherTimer? _rescueTimer;

    public MainWindow()
    {
        InitializeComponent();
        CharGrid.ItemsSource = _rows;
        ReadinessGrid.ItemsSource = _readinessRows;
        ProfitGrid.ItemsSource = _profitRows;
        TraceGrid.ItemsSource = _traceRows;
        AlertsGrid.ItemsSource = _alertRows;
        BrowserTabsGrid.ItemsSource = _browserTabRows;

        Loaded += MainWindow_Loaded;
        Closing += MainWindow_Closing;
        RefreshGroupHuntPresets();
        UpdateSelectionScopeUi();
    }

    private void MainWindow_Loaded(object sender, RoutedEventArgs e)
    {
        LoadSyncConfig();
        _rescueTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(5) };
        _rescueTimer.Tick += (_, _) => _ = CheckAutoRescueFrozenTabsAsync();
        _rescueTimer.Start();

        _ = RunConnectionLoopAsync(_cts.Token);
        _ = RunKeepalivePingLoopAsync(_cts.Token);
    }

    private void MainWindow_Closing(object? sender, System.ComponentModel.CancelEventArgs e)
    {
        _rescueTimer?.Stop();
        _toastTimer?.Stop();
        _cts.Cancel();
        try { _ws?.Dispose(); } catch { }
        try { _http.Dispose(); } catch { }
    }

    private bool LoadSyncConfig()
    {
        var baseDir = AppContext.BaseDirectory;
        var parentDir = Directory.GetParent(baseDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar))?.FullName ?? "";
        var grandParentDir = string.IsNullOrEmpty(parentDir) ? "" : (Directory.GetParent(parentDir)?.FullName ?? "");

        var candidates = new[]
        {
            Path.Combine(baseDir, "edison-local-sync"),
            string.IsNullOrEmpty(parentDir) ? "" : Path.Combine(parentDir, "edison-local-sync"),
            string.IsNullOrEmpty(grandParentDir) ? "" : Path.Combine(grandParentDir, "edison-local-sync"),
            @"E:\edisonProject\edison-local-sync"
        };

        foreach (var dir in candidates)
        {
            if (string.IsNullOrEmpty(dir)) continue;
            var keyFile = Path.Combine(dir, "data", "sync-key.json");
            if (File.Exists(keyFile))
            {
                try
                {
                    var cfg = JsonSerializer.Deserialize<SyncKeyConfig>(File.ReadAllText(keyFile, Encoding.UTF8), JsonOpts);
                    if (cfg != null && !string.IsNullOrWhiteSpace(cfg.Token))
                    {
                        _token = cfg.Token.Trim();
                        _port = cfg.Port > 1024 && cfg.Port <= 65535 ? cfg.Port : 38945;
                        _syncDir = dir;
                        return true;
                    }
                }
                catch { }
            }
            else if (File.Exists(Path.Combine(dir, "server.js")) && string.IsNullOrEmpty(_syncDir))
            {
                _syncDir = dir;
            }
        }
        return false;
    }

    // =========================================================================
    // Real-Time WebSocket & HTTP Connection Engine
    // =========================================================================

    private async Task RunConnectionLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            if (string.IsNullOrEmpty(_token))
            {
                LoadSyncConfig();
                if (string.IsNullOrEmpty(_token))
                {
                    SetConnectionState(false, "🔴 找不到 sync-key.json（請先啟動本機同步服務）", showStartServer: true);
                    await SafeDelay(2000, ct);
                    continue;
                }
            }

            ClientWebSocket? ws = null;
            try
            {
                ws = new ClientWebSocket();
                ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(15);
                var uri = new Uri($"ws://127.0.0.1:{_port}/api/monitor/ws?tk={Uri.EscapeDataString(_token)}");
                using var connCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                connCts.CancelAfter(TimeSpan.FromSeconds(4));
                await ws.ConnectAsync(uri, connCts.Token);

                _ws = ws;
                _wsConnected = true;
                SetConnectionState(true, $"⚡ WebSocket 即時連線 (127.0.0.1:{_port})", showStartServer: false);

                var buffer = new byte[16384];
                using var ms = new MemoryStream();
                while (!ct.IsCancellationRequested && ws.State == WebSocketState.Open)
                {
                    ms.SetLength(0);
                    WebSocketReceiveResult result;
                    do
                    {
                        result = await ws.ReceiveAsync(new ArraySegment<byte>(buffer), ct);
                        if (result.MessageType == WebSocketMessageType.Close) goto Disconnected;
                        if (result.Count > 0) ms.Write(buffer, 0, result.Count);
                    } while (!result.EndOfMessage);

                    if (result.MessageType == WebSocketMessageType.Text && ms.Length > 0)
                    {
                        var json = Encoding.UTF8.GetString(ms.GetBuffer(), 0, (int)ms.Length);
                        HandleIncomingMessage(json);
                    }
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { break; }
            catch { }

        Disconnected:
            _wsConnected = false;
            if (ReferenceEquals(_ws, ws)) _ws = null;
            try { ws?.Dispose(); } catch { }
            if (ct.IsCancellationRequested) break;

            LoadSyncConfig();
            var httpOk = await TryHttpSnapshotAsync(ct);
            if (!httpOk)
                SetConnectionState(false, $"🔴 本機服務未啟動 (127.0.0.1:{_port}) — 自動重連中...", showStartServer: true);
            else
                SetConnectionState(false, $"🟠 HTTP 輪詢中 (127.0.0.1:{_port}) — 等待 WS 恢復...", showStartServer: false);

            await SafeDelay(1500, ct);
        }
    }

    private async Task RunKeepalivePingLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            await SafeDelay(15000, ct);
            if (_wsConnected) await SendWsJsonAsync("{\"type\":\"ping\"}", ct);
        }
    }

    private async Task<bool> SendWsJsonAsync(string json, CancellationToken ct)
    {
        var ws = _ws;
        if (ws == null || ws.State != WebSocketState.Open) return false;
        bool acquired = false;
        try
        {
            await _wsSendLock.WaitAsync(ct);
            acquired = true;
            if (ws.State != WebSocketState.Open) return false;
            var bytes = Encoding.UTF8.GetBytes(json);
            await ws.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, ct);
            return true;
        }
        catch { return false; }
        finally { if (acquired) _wsSendLock.Release(); }
    }

    private async Task<bool> TryHttpSnapshotAsync(CancellationToken ct)
    {
        if (string.IsNullOrEmpty(_token)) return false;
        try
        {
            var url = $"http://127.0.0.1:{_port}/api/monitor/snapshot?tk={Uri.EscapeDataString(_token)}";
            using var resp = await _http.GetAsync(url, ct);
            if (!resp.IsSuccessStatusCode) return false;
            var json = await resp.Content.ReadAsStringAsync(ct);
            var snap = JsonSerializer.Deserialize<MonitorSnapshot>(json, JsonOpts);
            if (snap != null && snap.Ok)
            {
                _ = Dispatcher.BeginInvoke(() => ApplySnapshot(snap));
                return true;
            }
        }
        catch (JsonException jex) { ReportJsonError("HTTP Snapshot", jex); }
        catch { }
        return false;
    }

    private async Task<MonitorControlResult?> SendServerControlAsync(
        string action,
        object targets,
        bool skipPk = true,
        int staggerMs = 400,
        object? payload = null)
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) return null;
        try
        {
            var url = $"http://127.0.0.1:{_port}/api/monitor/control?tk={Uri.EscapeDataString(_token)}";
            var reqBody = JsonSerializer.Serialize(new
            {
                action,
                targets,
                skipPk,
                staggerMs,
                payload = payload ?? new { }
            });
            using var content = new StringContent(reqBody, Encoding.UTF8, "text/plain");
            using var resp = await _http.PostAsync(url, content, _cts.Token);
            var txt = await resp.Content.ReadAsStringAsync(_cts.Token);
            return JsonSerializer.Deserialize<MonitorControlResult>(txt, JsonOpts);
        }
        catch { return null; }
    }

    private void HandleIncomingMessage(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.TryGetProperty("type", out var tProp))
            {
                var t = tProp.GetString();
                if (t == "pong" || t == "control-result") return;
                if (t == "control-ack")
                {
                    var ack = JsonSerializer.Deserialize<MonitorControlAck>(json, JsonOpts);
                    if (ack != null)
                    {
                        var prefix = ack.Ok ? "✅" : "⚠";
                        var who = string.IsNullOrWhiteSpace(ack.CharName) ? ack.TabId : ack.CharName;
                        _ = Dispatcher.BeginInvoke(() =>
                        {
                            ShowToast($"{prefix} [{who}] {ack.Detail}");
                            AddAlertEvent(ack.Ok ? "ok" : "warn", "遠端回執", who, ack.Detail);
                        });
                    }
                    return;
                }
                if (t == "cmd-trace")
                {
                    var ev = JsonSerializer.Deserialize<SquadCmdTraceEvent>(json, JsonOpts);
                    if (ev?.Trace != null)
                        _ = Dispatcher.BeginInvoke(() => UpsertSquadTrace(ev.Trace));
                    return;
                }
                if (t == "find-spotted")
                {
                    var ev = JsonSerializer.Deserialize<FindSpottedEvent>(json, JsonOpts);
                    if (ev != null)
                        _ = Dispatcher.BeginInvoke(() => HandleFindSpottedUi(ev, isLive: true));
                    return;
                }
                if (t != "snapshot") return;
            }
            var snap = JsonSerializer.Deserialize<MonitorSnapshot>(json, JsonOpts);
            if (snap != null && (snap.Ok || snap.Characters != null))
                _ = Dispatcher.BeginInvoke(() => ApplySnapshot(snap));
        }
        catch (JsonException jex) { ReportJsonError("WS Message", jex); }
        catch { }
    }

    private void SetConnectionState(bool connected, string message, bool showStartServer)
    {
        _ = Dispatcher.BeginInvoke(() =>
        {
            ConnText.Text = message;
            ConnText.Foreground = connected ? Fmt.BrushOf("#34D399") : (showStartServer ? Fmt.BrushOf("#FF6B7A") : Fmt.BrushOf("#FB923C"));
            ConnBadge.Background = connected ? Fmt.BrushOf("#11342E") : (showStartServer ? Fmt.BrushOf("#381520") : Fmt.BrushOf("#332312"));
            StartServerBtn.Visibility = showStartServer ? Visibility.Visible : Visibility.Collapsed;
        });
    }

    // =========================================================================
    // Snapshot & Multi-Tab State Synchronization
    // =========================================================================

    private List<CharacterTelemetry> FilterVisibleChars(List<CharacterTelemetry> list)
    {
        if (!_accountFilter.Enabled) return list;
        var allow = new HashSet<string>(_accountFilter.Keys ?? new List<string>(), StringComparer.Ordinal);
        return list.Where(c => allow.Contains(KeyOf(c))).ToList();
    }

    private void UpdateAccountSettingsBtnUi()
    {
        if (AccountSettingsBtn == null) return;
        if (_accountFilter.Enabled)
        {
            AccountSettingsBtn.Content = $"👤 帳號設定 ({_latestChars.Count}/{_rawLatestChars.Count})";
            AccountSettingsBtn.BorderBrush = Fmt.BrushOf("#3EE0CF");
        }
        else
        {
            AccountSettingsBtn.Content = _rawLatestChars.Count > 0 ? $"👤 帳號設定 ({_rawLatestChars.Count})" : "👤 帳號設定";
            AccountSettingsBtn.BorderBrush = Fmt.BrushOf("#D6A432");
        }
    }

    private void ApplySnapshot(MonitorSnapshot snap)
    {
        _latestSnapshot = snap;
        _rawLatestChars = snap.Characters ?? new List<CharacterTelemetry>();
        if (snap.AccountFilter != null) _accountFilter = snap.AccountFilter;
        _latestChars = FilterVisibleChars(_rawLatestChars);
        UpdateAccountSettingsBtnUi();

        var s = _accountFilter.Enabled
            ? new MonitorSummary
            {
                TotalCount = _latestChars.Count,
                OnlineCount = _latestChars.Count(c => c.Online),
                InWorldCount = _latestChars.Count(c => c.InWorld),
                AutoEdisonCount = _latestChars.Count(c => c.EdisonAutoOn),
                AutoGameCount = _latestChars.Count(c => c.GameAutoOn),
                AutoTotalCount = _latestChars.Count(c => c.EdisonAutoOn || c.GameAutoOn),
                PkCount = _latestChars.Count(c => c.PkEnabled),
                DeadCount = _latestChars.Count(c => c.Dead),
                AlertCount = _latestChars.Count(c =>
                    c.Dead || c.Reconnecting || c.Stale ||
                    (c.HpPct.HasValue && c.HpPct.Value < 35) ||
                    c.WeightWarn == "over" || c.WeightWarn == "no-attack"),
                TotalGold = _latestChars.Sum(c => c.Gold ?? 0),
                TotalGold10m = _latestChars.Sum(c => c.Gold10m),
                TotalGoldPerHour = _latestChars.Sum(c => c.GoldPerHour),
                TotalExp10m = _latestChars.Sum(c => c.Exp10m),
                TotalKills10m = _latestChars.Sum(c => c.Kills10m)
            }
            : (snap.Summary ?? new MonitorSummary());
        var ver = string.IsNullOrWhiteSpace(snap.ServerVersion) ? "—" : snap.ServerVersion;
        var wsInfo = snap.ServerStats != null ? $" · WS {snap.ServerStats.WsSquadTotal}頁" : "";
        MetaText.Text = $"腳本 {ver}{wsInfo} · 更新 {DateTime.Now:HH:mm:ss}";

        var rNodes = snap.ServerStats?.RemoteNodes;
        if (rNodes != null && rNodes.Count > 0)
        {
            var pills = rNodes.Select(n => $"{(n.Connected ? "🟢" : "🔴")} ☁ {n.Label}({(n.Connected ? n.CharCount + "隻" : "離線")})");
            RemoteNodesText.Text = string.Join("  ·  ", pills);
            RemoteNodesBadge.Visibility = Visibility.Visible;
        }
        else
        {
            RemoteNodesBadge.Visibility = Visibility.Collapsed;
        }

        // Tab 1 KPI Cards
        var pathCnt = _latestChars.Count(c => !string.IsNullOrWhiteSpace(c.PathHuntStage) && c.PathHuntStage != "idle");
        KpiOnlineVal.Text = $"{s.OnlineCount} / {s.TotalCount}";
        KpiOnlineSub.Text = $"世界內 {s.InWorldCount} · 死亡 {s.DeadCount} · 警示 {s.AlertCount}";
        KpiGoldVal.Text = Fmt.Exact(s.TotalGold);
        KpiGoldSub.Text = $"簡寫 {Fmt.Compact(s.TotalGold)}";
        KpiGold10mVal.Text = $"+{s.TotalGold10m:N0}";
        KpiGold10mSub.Text = $"預估 {Fmt.Compact(s.TotalGoldPerHour)} / 時";
        KpiExp10mVal.Text = $"+{Fmt.Compact(s.TotalExp10m)}";
        KpiExp10mSub.Text = $"10分擊殺 {s.TotalKills10m:N0} 隻";
        KpiAutoVal.Text = $"AUTO {s.AutoTotalCount}";
        KpiAutoSub.Text = $"遊戲 {s.AutoGameCount} · 修改器 {s.AutoEdisonCount} · 路徑 {pathCnt} · PK {s.PkCount}";

        var autoCnt = _latestChars.Count(c => c.EdisonAutoOn || c.GameAutoOn);
        var pkCnt = _latestChars.Count(c => c.PkEnabled);
        var alertCnt = _latestChars.Count(c =>
            c.Dead || c.Reconnecting || c.Stale ||
            (c.HpPct.HasValue && c.HpPct.Value < 35) ||
            c.WeightWarn == "over" || c.WeightWarn == "no-attack");
        FilterAll.Content = $"全部 ({_latestChars.Count})";
        FilterAuto.Content = $"掛機中 ({autoCnt})";
        FilterPk.Content = $"PK 中 ({pkCnt})";
        FilterPath.Content = $"路徑掛機 ({pathCnt})";
        FilterAlert.Content = $"異常警示 ({alertCnt})";

        // Alert transition detection (Death / PK / Low HP / Stale)
        DetectAndRecordStateAlerts(_latestChars);

        // Sync Tab 1 Grid + Shared ViewModels
        _huntBookmarks = snap.HuntBookmarks ?? new List<HuntBookmarkItem>();
        _huntTeleports = snap.HuntTeleports ?? new List<HuntTeleportItem>();
        _groupAutoPresets = snap.GroupAutoPresets ?? new List<GroupAutoPresetItem>();
        if (snap.HumanProfile != null && !string.IsNullOrWhiteSpace(snap.HumanProfile.Profile))
        {
            _humanProfile = snap.HumanProfile.Profile;
            SyncHumanProfileComboUi(_humanProfile);
        }
        if (snap.AutoParty != null)
        {
            _autoParty = snap.AutoParty;
        }
        SyncAutoPartyUi();
        if (_savedGroupNativeAutoPatch == null && snap.GroupAutoActive.HasValue && snap.GroupAutoActive.Value.ValueKind == JsonValueKind.Object)
        {
            try
            {
                _savedGroupNativeAutoPatch = JsonSerializer.Deserialize<Dictionary<string, object?>>(snap.GroupAutoActive.Value.GetRawText(), JsonOpts);
                UpdateGhApplyNaUi();
            }
            catch { }
        }
        RefreshGroupHuntPresets();
        RefreshGridView();
        UpdateSelectionScopeUi();

        if (snap.FindSightings != null && snap.FindSightings.Count > 0)
        {
            _findSightingCount = snap.FindSightings.Count;
            var top = snap.FindSightings[0];
            if (top.At > _lastFindSpottedAtShown && (DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - top.At) < 1_800_000)
                HandleFindSpottedUi(top, isLive: false);
        }

        // Sync Tab 2: Leader Channel Selector, Readiness Matrix, & Command Traces
        RefreshLeaderDeckAndReadiness();
        if (snap.SquadTraces != null)
        {
            _traces.Clear();
            _traces.AddRange(snap.SquadTraces);
            RebuildTraceGrid();
        }

        // Sync Tab 4: Profit Leaderboard
        RefreshProfitLeaderboard(s.TotalGold10m);

        // Sync Tab 5: Server Diagnostics
        RefreshDiagnosticsTab(snap);
    }

    private void DetectAndRecordStateAlerts(List<CharacterTelemetry> chars)
    {
        foreach (var c in chars)
        {
            var key = string.IsNullOrEmpty(c.CharKey) ? c.TabId : c.CharKey;
            var lowHp = c.HpPct.HasValue && c.HpPct.Value < 30 && !c.Dead;
            var cur = (c.Dead, c.PkEnabled, c.Stale, lowHp);
            if (_prevAlertState.TryGetValue(key, out var prev))
            {
                if (cur.Dead && !prev.dead)
                {
                    AddAlertEvent("danger", "角色死亡", c.CharName, $"在 {c.MapName} 陣亡！");
                    MaybePlayAlertSound("death", key);
                }
                if (cur.PkEnabled && !prev.pk)
                {
                    AddAlertEvent("danger", "PK 開戰", c.CharName, string.IsNullOrWhiteSpace(c.PkTargetName) ? "進入 PK 戰鬥" : $"鎖定目標：{c.PkTargetName}");
                    MaybePlayAlertSound("pk", key);
                }
                else if (!cur.PkEnabled && prev.pk)
                {
                    AddAlertEvent("info", "PK 結束", c.CharName, "已離開 PK 戰鬥狀態");
                }
                if (cur.lowHp && !prev.lowHp)
                {
                    AddAlertEvent("warn", "低血警示", c.CharName, $"血量偏低：{c.HpPct}% ({c.Hp}/{c.MaxHp})");
                    MaybePlayAlertSound("lowhp", key);
                }
                if (cur.Stale && !prev.stale)
                {
                    AddAlertEvent("warn", "訊號中斷", c.CharName, $"分頁無回應超過 {Math.Round(c.AgeMs / 1000.0)} 秒");
                    MaybePlayAlertSound("stale", key);
                }
            }
            _prevAlertState[key] = cur;
        }
    }

    private void MaybePlayAlertSound(string kind, string charKey)
    {
        if (SoundAlertToggle.IsChecked != true) return;
        var allowed = kind switch
        {
            "death" => AlertSoundDeath.IsChecked == true,
            "pk" => AlertSoundPk.IsChecked == true,
            "lowhp" => AlertSoundLowHp.IsChecked == true,
            "stale" => AlertSoundStale.IsChecked == true,
            _ => false
        };
        if (!allowed) return;
        var coolKey = kind + ":" + charKey;
        var now = DateTime.UtcNow;
        if (_lastSoundAt.TryGetValue(coolKey, out var last) && (now - last).TotalSeconds < 15) return;
        _lastSoundAt[coolKey] = now;
        try
        {
            if (kind == "death") SystemSounds.Hand.Play();
            else SystemSounds.Exclamation.Play();
        }
        catch { }
    }

    private void AddAlertEvent(string level, string category, string charName, string message)
    {
        var (icon, brush) = level switch
        {
            "danger" => ("🚨", Fmt.BrushOf("#FF5D6C")),
            "warn" => ("⚠", Fmt.BrushOf("#FB923C")),
            "ok" => ("✅", Fmt.BrushOf("#34D399")),
            _ => ("ℹ", Fmt.BrushOf("#38BDF8"))
        };
        _alertRows.Insert(0, new AlertEventItem
        {
            TimeText = DateTime.Now.ToString("HH:mm:ss"),
            LevelIcon = icon,
            LevelBrush = brush,
            Category = category,
            CharName = string.IsNullOrWhiteSpace(charName) ? "系統" : charName,
            Message = message
        });
        while (_alertRows.Count > 250) _alertRows.RemoveAt(_alertRows.Count - 1);
    }

    private void UpsertSquadTrace(SquadCmdTrace tr)
    {
        var idx = _traces.FindIndex(x => x.CmdId == tr.CmdId);
        if (idx >= 0) _traces[idx] = tr;
        else _traces.Insert(0, tr);
        while (_traces.Count > 50) _traces.RemoveAt(_traces.Count - 1);
        RebuildTraceGrid();

        // Log rejected leader commands directly into Alert Feed (deduplicated per cmdId+tabId+reason!)
        if (tr.Responses != null)
        {
            foreach (var r in tr.Responses.Where(x => x.Status == "rejected"))
            {
                var rKey = $"{tr.CmdId}:{r.TabId}:{r.Reason}";
                if (_loggedRejectKeys.Add(rKey))
                {
                    if (_loggedRejectKeys.Count > 500) _loggedRejectKeys.Clear();
                    AddAlertEvent("warn", "指令拒收", r.CharName, $"拒收 {Fmt.CmdLabel(tr.Cmd)} → {r.Reason}：{r.Detail}");
                }
            }
        }
    }

    private static void SyncCollectionInPlace<T>(ObservableCollection<T> target, IList<T> desired) where T : class
    {
        var desiredSet = new HashSet<T>(desired);
        for (var i = target.Count - 1; i >= 0; i--)
        {
            if (!desiredSet.Contains(target[i]))
                target.RemoveAt(i);
        }
        for (var idx = 0; idx < desired.Count; idx++)
        {
            var item = desired[idx];
            var curIdx = target.IndexOf(item);
            if (curIdx < 0) target.Insert(idx, item);
            else if (curIdx != idx) target.Move(curIdx, idx);
        }
    }

    private void RebuildTraceGrid()
    {
        var desired = new List<SquadTraceRowViewModel>(_traces.Count);
        var activeIds = new HashSet<string>(StringComparer.Ordinal);
        foreach (var t in _traces)
        {
            var cid = string.IsNullOrEmpty(t.CmdId) ? $"{t.Ts}:{t.Seq}:{t.Cmd}" : t.CmdId;
            if (!activeIds.Add(cid)) continue;
            if (_traceRowById.TryGetValue(cid, out var vm))
            {
                vm.Apply(t);
            }
            else
            {
                vm = new SquadTraceRowViewModel(t);
                _traceRowById[cid] = vm;
            }
            desired.Add(vm);
        }
        foreach (var staleId in _traceRowById.Keys.Where(k => !activeIds.Contains(k)).ToList())
            _traceRowById.Remove(staleId);

        SyncCollectionInPlace(_traceRows, desired);
        TraceCountText.Text = $"共 {_traceRows.Count} 筆指令追蹤";
    }

    private void LeaderChannelCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (LeaderChannelCombo.SelectedItem is LeaderChannelOption opt)
            _selectedLeaderKey = opt.Key;
    }

    private void RefreshLeaderDeckAndReadiness()
    {
        // Populate LeaderChannelCombo
        var leaders = _latestChars
            .Where(c => c.SquadRole == "leader")
            .OrderBy(c => c.Server, StringComparer.Ordinal)
            .ThenBy(c => c.SquadChannel)
            .Select(c => new LeaderChannelOption
            {
                Key = $"{c.Server}:{c.SquadChannel}:{c.TabId}",
                Server = c.Server,
                Channel = c.SquadChannel,
                LeaderTabId = c.TabId,
                LeaderName = c.CharName,
                LeaderCapable = c.ControlCapable,
                Display = $"[{c.Server.ToUpperInvariant()} Ch{c.SquadChannel}] 👑 {c.CharName} ({(c.ControlCapable ? "⚡可遙控" : "🖥舊版")})"
            })
            .ToList();

        var curItems = LeaderChannelCombo.Items.OfType<LeaderChannelOption>().ToList();
        var same = curItems.Count == leaders.Count && !curItems.Zip(leaders).Any(p => p.First.Key != p.Second.Key || p.First.Display != p.Second.Display);
        if (!same)
        {
            LeaderChannelCombo.ItemsSource = leaders;
            var match = leaders.FirstOrDefault(x => x.Key == _selectedLeaderKey)
                        ?? leaders.FirstOrDefault(x => !string.IsNullOrEmpty(_selectedLeaderKey) && _selectedLeaderKey.StartsWith($"{x.Server}:{x.Channel}:", StringComparison.Ordinal))
                        ?? leaders.FirstOrDefault();
            if (match != null)
            {
                LeaderChannelCombo.SelectedItem = match;
                _selectedLeaderKey = match.Key;
            }
        }

        // Update Readiness Matrix in-place (zero flicker, preserves selection & context menu!)
        var desiredReadiness = new List<CharacterRowViewModel>(_latestChars.Count);
        int okReady = 0, blocked = 0;
        foreach (var c in _latestChars)
        {
            var key = string.IsNullOrEmpty(c.CharKey) ? c.TabId : c.CharKey;
            if (_rowByKey.TryGetValue(key, out var vm))
            {
                desiredReadiness.Add(vm);
                if (vm.SquadBlockerText.StartsWith("⛔")) blocked++;
                else if (vm.SquadBlockerText.StartsWith("✅") || vm.SquadBlockerText.StartsWith("👑")) okReady++;
            }
        }
        SyncCollectionInPlace(_readinessRows, desiredReadiness);
        ReadinessSummaryText.Text = $"正常就緒 {okReady} 隻 · 存在阻斷/舊版 {blocked} 隻";
    }

    private void RefreshProfitLeaderboard(long totalGold10m)
    {
        var ranked = _rowByKey.Values
            .OrderByDescending(v => v.Raw.Gold10m)
            .ThenByDescending(v => v.Raw.Exp10m)
            .ThenBy(v => v.CharName, StringComparer.Ordinal)
            .ToList();

        var denom = totalGold10m > 0 ? totalGold10m : Math.Max(1L, ranked.FirstOrDefault()?.Raw.Gold10m ?? 1L);
        for (var i = 0; i < ranked.Count; i++)
        {
            ranked[i].RankIndex = i + 1;
            ranked[i].Gold10mSharePct = totalGold10m > 0 ? Math.Min(100.0, 100.0 * ranked[i].Raw.Gold10m / denom) : 0;
            ranked[i].RefreshRankBindings();
        }
        SyncCollectionInPlace(_profitRows, ranked);
    }

    private void RefreshDiagnosticsTab(MonitorSnapshot snap)
    {
        DiagEndpointVal.Text = $"127.0.0.1:{_port}";
        var ver = string.IsNullOrWhiteSpace(snap.ServerVersion) ? "—" : snap.ServerVersion;
        DiagVerVal.Text = ver;
        if (snap.ServerStats != null)
        {
            var st = snap.ServerStats;
            var ts = TimeSpan.FromSeconds(st.UptimeSec);
            DiagUptimeSub.Text = $"運行時間：{(int)ts.TotalHours}時 {ts.Minutes}分 {ts.Seconds}秒";
            DiagWsVal.Text = $"{st.WsSquadTotal} 遊戲 / {st.WsMonitorTotal} 監控";
            DiagChanSub.Text = $"活躍組隊頻道：{st.ChannelCount}";
            DiagProfVal.Text = $"{st.ProfileCount} 組";
            DiagRevSub.Text = $"同步修訂版：rev #{st.Rev}";
        }

        var outdated = _latestChars.Where(c => c.BasicOnly || !c.ControlCapable || (!string.IsNullOrEmpty(snap.ServerVersion) && c.Ver != snap.ServerVersion)).ToList();
        var upToDate = _latestChars.Count - outdated.Count;
        DiagVerParitySub.Text = _latestChars.Count > 0 ? $"最新一致：{upToDate}/{_latestChars.Count} 隻" : "尚無連線角色";
        if (outdated.Count == 0)
        {
            DiagOutdatedDetail.Text = _latestChars.Count > 0
                ? $"✅ 全部 {_latestChars.Count} 隻連線角色皆已運行最新版 {ver}，支援 100% 背景遙控與指令追蹤！"
                : "尚無連線中的遊戲分頁。";
            DiagOutdatedDetail.Foreground = Fmt.BrushOf("#34D399");
        }
        else
        {
            var names = string.Join("、", outdated.Select(c => $"{c.CharName}({Fmt.ShortVer(c.Ver)})"));
            DiagOutdatedDetail.Text = $"⚠ 偵測到 {outdated.Count} 隻舊版分頁尚未更新至 {ver}：{names}";
            DiagOutdatedDetail.Foreground = Fmt.BrushOf("#FB923C");
        }
    }

    private void RefreshGridView()
    {
        var query = (SearchBox.Text ?? "").Trim();
        var filtered = new List<CharacterTelemetry>(_latestChars.Count);

        foreach (var c in _latestChars)
        {
            if (FilterAuto.IsChecked == true && !(c.EdisonAutoOn || c.GameAutoOn)) continue;
            if (FilterPk.IsChecked == true && !c.PkEnabled) continue;
            if (FilterPath.IsChecked == true && (string.IsNullOrWhiteSpace(c.PathHuntStage) || c.PathHuntStage == "idle")) continue;
            if (FilterAlert.IsChecked == true)
            {
                var isAlert = c.Dead || c.Reconnecting || c.Stale ||
                              (c.HpPct.HasValue && c.HpPct.Value < 35) ||
                              c.WeightWarn == "over" || c.WeightWarn == "no-attack";
                if (!isAlert) continue;
            }
            if (!string.IsNullOrEmpty(query))
            {
                var hit = ContainsCI(c.CharName, query) || ContainsCI(c.ClassName, query) || ContainsCI(c.MapName, query) ||
                          ContainsCI(c.Server, query) || ContainsCI(c.ProfileName, query) || ContainsCI($"Ch{c.SquadChannel}", query) ||
                          ContainsCI(c.StateSummary, query) || ContainsCI(c.AutoMessage, query) || ContainsCI(c.RemoteNodeLabel, query) ||
                          ContainsCI(c.PathHuntStage, query);
                if (!hit) continue;
            }
            filtered.Add(c);
        }

        var sorted = SortCombo.SelectedIndex switch
        {
            1 => filtered.OrderByDescending(c => c.Gold10m).ThenBy(c => c.CharName, StringComparer.Ordinal).ToList(),
            2 => filtered.OrderByDescending(c => c.Gold ?? -1).ThenBy(c => c.CharName, StringComparer.Ordinal).ToList(),
            3 => filtered.OrderByDescending(c => c.Exp10m).ThenBy(c => c.CharName, StringComparer.Ordinal).ToList(),
            4 => filtered.OrderByDescending(c => c.Level).ThenByDescending(c => c.ExpPct ?? -1).ToList(),
            5 => filtered.OrderBy(c => c.HpPct ?? 999).ThenBy(c => c.CharName, StringComparer.Ordinal).ToList(),
            _ => filtered
        };

        var desiredOrder = new List<CharacterRowViewModel>(sorted.Count);
        var activeKeys = new HashSet<string>(StringComparer.Ordinal);
        foreach (var item in sorted)
        {
            var key = string.IsNullOrEmpty(item.CharKey) ? item.TabId : item.CharKey;
            activeKeys.Add(key);
            if (_rowByKey.TryGetValue(key, out var existing))
            {
                existing.Apply(item);
                desiredOrder.Add(existing);
            }
            else
            {
                var vm = new CharacterRowViewModel(item);
                vm.SetCheckedSilent(_checkedKeys.Contains(key));
                vm.CheckedChanged += OnRowCheckedChanged;
                _rowByKey[key] = vm;
                desiredOrder.Add(vm);
            }
        }

        // Also ensure all _latestChars exist in _rowByKey even if filtered out in Tab 1 (for Tab 2 & Tab 4!)
        foreach (var item in _latestChars)
        {
            var key = string.IsNullOrEmpty(item.CharKey) ? item.TabId : item.CharKey;
            if (!_rowByKey.ContainsKey(key))
            {
                var vm = new CharacterRowViewModel(item);
                vm.SetCheckedSilent(_checkedKeys.Contains(key));
                vm.CheckedChanged += OnRowCheckedChanged;
                _rowByKey[key] = vm;
            }
            else if (!activeKeys.Contains(key)) _rowByKey[key].Apply(item);
        }

        for (var i = _rows.Count - 1; i >= 0; i--)
            if (!activeKeys.Contains(_rows[i].Key)) _rows.RemoveAt(i);

        var allLiveKeys = new HashSet<string>(_latestChars.Select(c => string.IsNullOrEmpty(c.CharKey) ? c.TabId : c.CharKey), StringComparer.Ordinal);
        foreach (var staleKey in _rowByKey.Keys.Where(k => !allLiveKeys.Contains(k)).ToList())
            _rowByKey.Remove(staleKey);

        for (var targetIdx = 0; targetIdx < desiredOrder.Count; targetIdx++)
        {
            var vm = desiredOrder[targetIdx];
            var curIdx = _rows.IndexOf(vm);
            if (curIdx < 0) _rows.Insert(targetIdx, vm);
            else if (curIdx != targetIdx) _rows.Move(curIdx, targetIdx);
        }

        if (!string.IsNullOrEmpty(_selectedKey) && _rowByKey.TryGetValue(_selectedKey, out var selVm) && _rows.Contains(selVm))
        {
            if (!ReferenceEquals(CharGrid.SelectedItem, selVm)) CharGrid.SelectedItem = selVm;
            UpdateDetailDrawer(selVm);
        }
        else if (CharGrid.SelectedItem is CharacterRowViewModel curSel) UpdateDetailDrawer(curSel);
        else UpdateDetailDrawer(null);

        EmptyOverlay.Visibility = _rows.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        if (_rows.Count == 0 && _latestChars.Count > 0)
        {
            EmptyTitle.Text = "沒有符合篩選條件的角色";
            EmptyHint.Text = "請清除搜尋關鍵字或切換上方篩選分頁。";
        }
        else if (_rows.Count == 0)
        {
            EmptyTitle.Text = "目前尚無連線中的角色回報";
            EmptyHint.Text = "開啟遊戲分頁後將自動回報；舊版分頁可直接按上方「🖥 強刷 Chromium」一次升級。";
        }
        UpdateSelectionScopeUi();
    }

    // =========================================================================
    // Account Multi-Selection & Group Auto-Hunt Tactical Dispatch
    // =========================================================================

    private static string KeyOf(CharacterTelemetry c) => string.IsNullOrEmpty(c.CharKey) ? c.TabId : c.CharKey;

    private List<CharacterTelemetry> GetCheckedLiveChars() =>
        _checkedKeys.Count == 0 ? new List<CharacterTelemetry>() : _latestChars.Where(c => _checkedKeys.Contains(KeyOf(c))).ToList();

    private void OnRowCheckedChanged(CharacterRowViewModel vm)
    {
        if (vm.IsChecked) _checkedKeys.Add(vm.Key);
        else _checkedKeys.Remove(vm.Key);
        UpdateSelectionScopeUi();
    }

    private void UpdateSelectionScopeUi()
    {
        if (!IsLoaded && SelectionScopeText == null) return;
        var checkedChars = GetCheckedLiveChars();
        var total = _latestChars.Count;
        var onlyOn = OnlyCheckedToggle?.IsChecked == true;

        if (SelectionScopeText != null && SelectionScopeBadge != null)
        {
            if (checkedChars.Count > 0)
            {
                SelectionScopeText.Text = $"🎯 僅對已勾選 {checkedChars.Count} / {total} 帳號做動";
                SelectionScopeText.Foreground = Fmt.BrushOf("#7FF7EA");
                SelectionScopeBadge.Background = Fmt.BrushOf("#0F3A3A");
                SelectionScopeBadge.BorderBrush = Fmt.BrushOf("#3EE0CF");
            }
            else if (onlyOn)
            {
                SelectionScopeText.Text = $"🔒 僅勾選模式：尚未勾選 (0 / {total})";
                SelectionScopeText.Foreground = Fmt.BrushOf("#FFD59A");
                SelectionScopeBadge.Background = Fmt.BrushOf("#382210");
                SelectionScopeBadge.BorderBrush = Fmt.BrushOf("#FB923C");
            }
            else
            {
                SelectionScopeText.Text = $"🌐 作用範圍：全部 ({total} 隻)";
                SelectionScopeText.Foreground = Fmt.BrushOf("#BDD3F0");
                SelectionScopeBadge.Background = Fmt.BrushOf("#13233D");
                SelectionScopeBadge.BorderBrush = Fmt.BrushOf("#2D4A75");
            }
        }

        if (GhStartBtn != null)
            GhStartBtn.Content = checkedChars.Count > 0 ? $"⚔ 群體掛機 ({checkedChars.Count}隻)" : (onlyOn ? "⚔ 群體掛機 (未選)" : $"⚔ 群體出發掛機 ({total}隻)");
        if (GfStartBtn != null)
            GfStartBtn.Content = checkedChars.Count > 0 ? $"🔎 全隊尋人 ({checkedChars.Count}隻)" : (onlyOn ? "🔎 全隊尋人 (未選)" : $"🔎 全隊出發尋人 ({total}隻)");
        if (ReloadAllBtn != null)
            ReloadAllBtn.Content = checkedChars.Count > 0 ? $"🔄 勾選 F5 ({checkedChars.Count})" : "🔄 全部 F5";
        if (BulkControlBtn != null)
            BulkControlBtn.Content = checkedChars.Count > 0 ? $"⚡ 群控 ({checkedChars.Count}隻) ▾" : "⚡ 群控 ▾";

        if (HeaderCheckAll != null)
        {
            _updatingHeaderCheck = true;
            try
            {
                if (_rows.Count == 0) HeaderCheckAll.IsChecked = false;
                else if (_rows.All(r => r.IsChecked)) HeaderCheckAll.IsChecked = true;
                else if (_rows.Any(r => r.IsChecked)) HeaderCheckAll.IsChecked = null;
                else HeaderCheckAll.IsChecked = false;
            }
            finally { _updatingHeaderCheck = false; }
        }
    }

    private bool ResolveBulkTargets(out object targets, out List<CharacterTelemetry> matchedChars, out bool isCheckedScope, out string scopeLabel)
    {
        var checkedChars = GetCheckedLiveChars();
        if (checkedChars.Count > 0)
        {
            targets = checkedChars.Select(c => c.TabId).ToArray();
            matchedChars = checkedChars;
            isCheckedScope = true;
            scopeLabel = $"已勾選 {checkedChars.Count} 隻";
            return true;
        }
        if (OnlyCheckedToggle?.IsChecked == true)
        {
            ShowToast("⚠ 已啟用「僅對勾選做動」，請先勾選至少 1 個要操作的帳號！", 4.5);
            targets = Array.Empty<string>();
            matchedChars = new List<CharacterTelemetry>();
            isCheckedScope = true;
            scopeLabel = "未勾選";
            return false;
        }
        if (_accountFilter.Enabled)
        {
            if (_latestChars.Count == 0)
            {
                ShowToast("⚠ 目前沒有已勾選顯示的帳號，請先點擊右上角「👤 帳號設定」勾選要顯示的帳號！", 4.5);
                targets = Array.Empty<string>();
                matchedChars = new List<CharacterTelemetry>();
                isCheckedScope = true;
                scopeLabel = "未顯示任何帳號";
                return false;
            }
            targets = _latestChars.Select(c => c.TabId).ToArray();
            matchedChars = _latestChars.ToList();
            isCheckedScope = true;
            scopeLabel = $"已顯示 {_latestChars.Count} 隻";
            return true;
        }
        targets = "all";
        matchedChars = _latestChars.ToList();
        isCheckedScope = false;
        scopeLabel = $"全部 {_latestChars.Count} 隻";
        return true;
    }

    private void HeaderCheckAll_Click(object sender, RoutedEventArgs e)
    {
        if (_updatingHeaderCheck) return;
        var want = HeaderCheckAll.IsChecked == true;
        foreach (var r in _rows)
        {
            r.SetCheckedSilent(want);
            if (want) _checkedKeys.Add(r.Key);
            else _checkedKeys.Remove(r.Key);
        }
        UpdateSelectionScopeUi();
        ShowToast(want ? $"☑ 已全選目前顯示的 {_rows.Count} 個帳號" : "☐ 已取消目前顯示帳號的勾選", 3);
    }

    private void SelAllBtn_Click(object sender, RoutedEventArgs e)
    {
        foreach (var r in _rows) { r.SetCheckedSilent(true); _checkedKeys.Add(r.Key); }
        UpdateSelectionScopeUi();
        ShowToast($"☑ 已勾選目前顯示的 {_rows.Count} 個帳號（共已選 {GetCheckedLiveChars().Count} 隻）", 3.5);
    }

    private void SelOnlineBtn_Click(object sender, RoutedEventArgs e)
    {
        _checkedKeys.Clear();
        int cnt = 0;
        foreach (var vm in _rowByKey.Values) vm.SetCheckedSilent(false);
        foreach (var r in _rows)
        {
            var ok = r.Raw.Online && !r.Raw.Stale && r.Raw.InWorld && !r.Raw.Dead;
            r.SetCheckedSilent(ok);
            if (ok) { _checkedKeys.Add(r.Key); cnt++; }
        }
        UpdateSelectionScopeUi();
        ShowToast($"⚡ 已勾選在線健康帳號 {cnt} 隻", 3.5);
    }

    private void SelInvertBtn_Click(object sender, RoutedEventArgs e)
    {
        foreach (var r in _rows)
        {
            var next = !r.IsChecked;
            r.SetCheckedSilent(next);
            if (next) _checkedKeys.Add(r.Key);
            else _checkedKeys.Remove(r.Key);
        }
        UpdateSelectionScopeUi();
        ShowToast($"🔄 已反轉勾選（目前共已選 {GetCheckedLiveChars().Count} 隻）", 3.5);
    }

    private void SelClearBtn_Click(object sender, RoutedEventArgs e)
    {
        _checkedKeys.Clear();
        foreach (var vm in _rowByKey.Values) vm.SetCheckedSilent(false);
        UpdateSelectionScopeUi();
        ShowToast("☐ 已清空所有帳號勾選", 3);
    }

    private void OnlyCheckedToggle_Changed(object sender, RoutedEventArgs e)
    {
        UpdateSelectionScopeUi();
        if (IsLoaded)
            ShowToast(OnlyCheckedToggle.IsChecked == true ? "🔒 已開啟「僅對勾選帳號做動」（未勾選時禁止誤操作全體）" : "🔓 已關閉僅勾選鎖定（未勾選時預設操作全體）", 4);
    }

    private void RowToggleCheck_Click(object sender, RoutedEventArgs e)
    {
        var vm = GetSelectedRow();
        if (vm == null) return;
        vm.IsChecked = !vm.IsChecked;
    }

    private void FillGroupHuntFromChar(CharacterTelemetry c)
    {
        if (!c.MapId.HasValue)
        {
            ShowToast($"⚠ 「{c.CharName}」目前沒有有效的地圖與座標");
            return;
        }
        if (GhPresetCombo.Items.Count > 0) GhPresetCombo.SelectedIndex = 0;
        GhMapBox.Text = c.MapId.Value.ToString();
        GhXBox.Text = c.X.HasValue ? c.X.Value.ToString() : "";
        GhYBox.Text = c.Y.HasValue ? c.Y.Value.ToString() : "";
        var mapLbl = string.IsNullOrWhiteSpace(c.MapName) ? $"地圖 {c.MapId.Value}" : c.MapName;
        var xyLbl = (c.X.HasValue && c.Y.HasValue) ? $" ({c.X.Value},{c.Y.Value})" : "";
        ShowToast($"📍 已帶入「{c.CharName}」目前位置：{mapLbl}{xyLbl}", 4);
    }

    private void RowPickPosForGh_Click(object sender, RoutedEventArgs e)
    {
        var vm = GetSelectedRow();
        if (vm != null) FillGroupHuntFromChar(vm.Raw);
    }

    private void RowPickPosForGf_Click(object sender, RoutedEventArgs e)
    {
        var vm = GetSelectedRow();
        if (vm?.Raw == null || !vm.Raw.MapId.HasValue)
        {
            ShowToast("⚠ 該角色目前尚無有效的地圖座標", 3.5);
            return;
        }
        var c = vm.Raw;
        if (GfPresetCombo != null && GfPresetCombo.Items.Count > 0) GfPresetCombo.SelectedIndex = 0;
        GfMapBox.Text = c.MapId.Value.ToString();
        GfXBox.Text = c.X.HasValue ? c.X.Value.ToString() : "";
        GfYBox.Text = c.Y.HasValue ? c.Y.Value.ToString() : "";
        ShowToast($"🔎 已帶入「{c.CharName}」位置至尋人欄：地圖 {c.MapId.Value}" + (c.X.HasValue && c.Y.HasValue ? $" ({c.X.Value},{c.Y.Value})" : ""), 3.5);
    }

    private void GhPickCharBtn_Click(object sender, RoutedEventArgs e)
    {
        var sel = GetSelectedRow();
        if (sel != null && sel.Raw.MapId.HasValue) { FillGroupHuntFromChar(sel.Raw); return; }
        var firstChecked = GetCheckedLiveChars().FirstOrDefault(c => c.MapId.HasValue);
        if (firstChecked != null) { FillGroupHuntFromChar(firstChecked); return; }
        var anyLive = _latestChars.FirstOrDefault(c => c.MapId.HasValue);
        if (anyLive != null) { FillGroupHuntFromChar(anyLive); return; }
        ShowToast("⚠ 請先點選或勾選一個已進入地圖的角色");
    }

    private void RefreshGroupHuntPresets()
    {
        if (GhPresetCombo == null) return;
        var sb = new StringBuilder();
        foreach (var b in _huntBookmarks) sb.Append(b.Name).Append('@').Append(b.Map).Append(',').Append(b.X).Append(',').Append(b.Y).Append('|');
        sb.Append("||");
        foreach (var t in _huntTeleports) sb.Append(t.Id).Append(':').Append(t.Map).Append(':').Append(t.Name).Append('|');
        var sig = sb.ToString();
        if (sig == _ghPresetSig && GhPresetCombo.Items.Count > 0) return;
        _ghPresetSig = sig;

        var prevKey = (GhPresetCombo.SelectedItem as GroupHuntPresetOption)?.Key ?? "manual";
        var opts = new List<GroupHuntPresetOption>
        {
            new() { Key = "manual", Kind = "manual", Display = "📍 手動輸入地圖＋座標" }
        };
        for (var i = 0; i < _huntBookmarks.Count; i++)
        {
            var b = _huntBookmarks[i];
            opts.Add(new GroupHuntPresetOption
            {
                Key = $"bm:{i}",
                Kind = "bookmark",
                MapId = b.Map,
                X = b.X,
                Y = b.Y,
                SpotName = b.Name,
                Display = $"⭐ {b.Name} [圖{b.Map} {b.X},{b.Y}]"
            });
        }
        var toiList = _huntTeleports.Where(t => t.ToiFloor > 0 || (t.Id > 91000 && t.Id <= 91100)).ToList();
        var normList = _huntTeleports.Where(t => !(t.ToiFloor > 0 || (t.Id > 91000 && t.Id <= 91100))).ToList();
        foreach (var t in toiList)
        {
            var fl = t.ToiFloor > 0 ? t.ToiFloor : (t.Id - 91000);
            opts.Add(new GroupHuntPresetOption
            {
                Key = $"tp:{t.Id}",
                Kind = "teleport",
                TeleportId = t.Id,
                ToiFloor = fl,
                MapId = t.Map,
                SpotName = string.IsNullOrWhiteSpace(t.Name) ? $"傲慢之塔 {fl}樓" : t.Name,
                Display = $"🧗 {(string.IsNullOrWhiteSpace(t.Name) ? $"傲慢之塔 {fl}樓" : t.Name)} [圖{t.Map}]"
            });
        }
        foreach (var t in normList)
        {
            var xy = (t.X.HasValue && t.Y.HasValue) ? $" {t.X.Value},{t.Y.Value}" : "";
            var kindPfx = string.IsNullOrWhiteSpace(t.Kind) ? "" : $"[{t.Kind}] ";
            var nm = string.IsNullOrWhiteSpace(t.Name) ? $"地圖 {t.Map}" : t.Name;
            opts.Add(new GroupHuntPresetOption
            {
                Key = $"tp:{t.Id}",
                Kind = "teleport",
                TeleportId = t.Id,
                MapId = t.Map,
                X = t.X,
                Y = t.Y,
                SpotName = nm,
                Display = $"🗺 {kindPfx}{nm} (圖{t.Map}{xy})"
            });
        }

        var prevGfKey = (GfPresetCombo?.SelectedItem as GroupHuntPresetOption)?.Key ?? "manual";
        GhPresetCombo.ItemsSource = opts;
        var match = opts.FirstOrDefault(o => o.Key == prevKey) ?? opts[0];
        GhPresetCombo.SelectedItem = match;
        if (GfPresetCombo != null)
        {
            GfPresetCombo.ItemsSource = opts;
            GfPresetCombo.SelectedItem = opts.FirstOrDefault(o => o.Key == prevGfKey) ?? opts[0];
        }
    }

    private void GhPresetCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!IsLoaded) return;
        if (GhPresetCombo.SelectedItem is not GroupHuntPresetOption opt || opt.Kind == "manual") return;
        GhMapBox.Text = opt.MapId.HasValue ? opt.MapId.Value.ToString() : "";
        if (opt.ToiFloor > 0)
        {
            GhXBox.Text = "";
            GhYBox.Text = "";
        }
        else
        {
            GhXBox.Text = opt.X.HasValue ? opt.X.Value.ToString() : "";
            GhYBox.Text = opt.Y.HasValue ? opt.Y.Value.ToString() : "";
        }
    }

    private static bool IsDescendantOfCheckBox(DependencyObject? d)
    {
        while (d != null)
        {
            if (d is CheckBox) return true;
            d = VisualTreeHelper.GetParent(d);
        }
        return false;
    }

    private void UpdateDetailDrawer(CharacterRowViewModel? vm)
    {
        if (vm == null)
        {
            DetailLine1Text.Text = "點選角色可操作單獨 F5／遠端開關 AUTO／回城；雙擊角色列可直接切換到對應 Chromium 分頁。";
            DetailLine2Text.Text = "";
            DetailLine3Text.Text = "";
            SelActionPanel.IsEnabled = false;
            SelActionPanel.Opacity = 0.45;
            return;
        }
        DetailLine1Text.Text = vm.DetailLine1;
        DetailLine2Text.Text = vm.DetailLine2;
        DetailLine3Text.Text = vm.DetailLine3;
        SelActionPanel.IsEnabled = true;
        SelActionPanel.Opacity = 1.0;
    }

    private CharacterRowViewModel? GetSelectedRow() =>
        CharGrid.SelectedItem as CharacterRowViewModel
        ?? (!string.IsNullOrEmpty(_selectedKey) && _rowByKey.TryGetValue(_selectedKey, out var vm) ? vm : null);

    private static bool ContainsCI(string? src, string query) =>
        !string.IsNullOrEmpty(src) && src.Contains(query, StringComparison.OrdinalIgnoreCase);

    private void ShowToast(string msg, double seconds = 4.5)
    {
        ToastText.Text = msg;
        if (_toastTimer == null)
        {
            _toastTimer = new DispatcherTimer();
            _toastTimer.Tick += (_, _) =>
            {
                _toastTimer.Stop();
                ToastText.Text = DefaultReadyToast;
            };
        }
        _toastTimer.Stop();
        _toastTimer.Interval = TimeSpan.FromSeconds(Math.Max(1.0, seconds));
        _toastTimer.Start();
    }

    private static async Task SafeDelay(int ms, CancellationToken ct)
    {
        try { await Task.Delay(ms, ct); } catch (OperationCanceledException) { }
    }

    // =========================================================================
    // Auto-Rescue Frozen Tabs (>60s Stale)
    // =========================================================================

    private async Task CheckAutoRescueFrozenTabsAsync()
    {
        if (AutoRescueToggle.IsChecked != true || _latestChars.Count == 0) return;
        var nowUtc = DateTime.UtcNow;
        foreach (var c in _latestChars.Where(c =>
            c.Stale && c.AgeMs >= 60_000 && !string.IsNullOrWhiteSpace(c.CharName) &&
            string.IsNullOrWhiteSpace(c.RemoteNodeId) &&
            !(c.TabId ?? "").StartsWith("remote:", StringComparison.OrdinalIgnoreCase)))
        {
            var key = string.IsNullOrEmpty(c.CharKey) ? c.TabId : c.CharKey;
            if (_lastRescueAt.TryGetValue(key, out var lastAt) && (nowUtc - lastAt).TotalSeconds < 180) continue;
            if (SkipPkToggle.IsChecked == true && c.PkEnabled) continue;

            if (!await _osActionLock.WaitAsync(0)) return;
            try
            {
                _lastRescueAt[key] = nowUtc;
                var msg = $"訊號中斷 {Math.Round(c.AgeMs / 1000.0)}s，自動嘗試 F5 救援";
                ShowToast($"🚑 [{c.CharName}] {msg}...", 5);
                AddAlertEvent("warn", "自動救援", c.CharName, msg);

                var osRes = await ChromiumController.ReloadSingleGameTabAsync(c.CharName, c.TabTitle, c.Server, _cts.Token);
                ShowToast(osRes.Ok ? $"🚑 已自動 F5 救援「{c.CharName}」({osRes.Via})" : osRes.Message, 5);
                AddAlertEvent(osRes.Ok ? "ok" : "warn", "自動救援", c.CharName, osRes.Message);
            }
            catch (OperationCanceledException) { }
            catch (Exception ex) { ShowToast($"⚠ 自動救援異常：{ex.Message}", 4.5); }
            finally { _osActionLock.Release(); }
            break;
        }
    }

    private async Task SafeUiAsync(Func<Task> action, string label)
    {
        try
        {
            await action();
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            ShowToast($"⚠ {label}異常：{ex.Message}", 5);
        }
    }

    private static string FormatRemoteErrorsSuffix(MonitorControlResult? res)
    {
        if (res?.RemoteErrors == null || res.RemoteErrors.Count == 0) return "";
        return "（遠端異常：" + string.Join(", ", res.RemoteErrors.Select(e => $"{(string.IsNullOrEmpty(e.Label) ? e.NodeId : e.Label)}={e.Error}")) + "）";
    }

    // =========================================================================
    // Tab 1 & Global Remote Control Handlers
    // =========================================================================

    private async void ReloadAllBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out var matchedChars, out var isCheckedScope, out var scopeLabel)) return;
        var skipPk = SkipPkToggle.IsChecked == true;
        ShowToast($"🔄 正在派發【{scopeLabel}】錯峰 F5 指令...");
        var res = await SendServerControlAsync("reload", targets, skipPk, staggerMs: 400);
        if (res == null || !res.Ok)
        {
            if (!isCheckedScope) await RunOsForceReloadAllAsync(skipPk, quietStart: false);
            else ShowToast($"⚠ [{scopeLabel}] F5 失敗：{res?.Error ?? "本機服務未連線"}", 5);
            return;
        }

        var parts = new List<string>();
        var localFallbacks = (res.NeedsOsFallback ?? new List<MonitorControlFallbackItem>())
            .Where(x => !(x.TabId ?? "").StartsWith("remote:", StringComparison.OrdinalIgnoreCase))
            .ToList();
        var remoteFallbackCount = Math.Max(0, res.FallbackCount - localFallbacks.Count);
        var alreadyDispatchedNames = new List<string>();
        if (isCheckedScope)
        {
            var pickedSet = new HashSet<string>(matchedChars.Select(c => c.TabId ?? ""), StringComparer.Ordinal);
            alreadyDispatchedNames.AddRange(_latestChars
                .Where(c => string.IsNullOrWhiteSpace(c.RemoteNodeId) && !(c.TabId ?? "").StartsWith("remote:", StringComparison.OrdinalIgnoreCase) && !pickedSet.Contains(c.TabId ?? "") && !string.IsNullOrWhiteSpace(c.CharName))
                .Select(c => c.CharName));
        }
        if (res.DispatchedCount > 0)
        {
            parts.Add($"背景 WS/HTTP 送出 {res.DispatchedCount} 隻");
            var fbIds = new HashSet<string>(localFallbacks.Select(x => x.TabId), StringComparer.Ordinal);
            alreadyDispatchedNames.AddRange(matchedChars
                .Where(c => string.IsNullOrWhiteSpace(c.RemoteNodeId) && !(c.TabId ?? "").StartsWith("remote:", StringComparison.OrdinalIgnoreCase) && !fbIds.Contains(c.TabId ?? "") && !string.IsNullOrWhiteSpace(c.CharName))
                .Select(c => c.CharName));
        }
        if (res.SkippedPkCount > 0) parts.Add($"跳過 PK {res.SkippedPkCount} 隻");
        if (remoteFallbackCount > 0) parts.Add($"遠端舊版 {remoteFallbackCount} 隻需在該機升級");

        if (localFallbacks.Count > 0 || (!isCheckedScope && res.TotalMatched == 0))
        {
            var osRes = await RunOsForceReloadAllAsync(skipPk, quietStart: true, extraSkipNames: alreadyDispatchedNames);
            if (osRes.Ok) parts.Add($"{osRes.Via} 補刷 {osRes.ReloadedCount} 頁");
            else if (res.DispatchedCount == 0) parts.Add(osRes.Message);
            else parts.Add($"另有本機 {localFallbacks.Count} 隻舊版：{osRes.Message}");
        }
        var summary = $"🔄 [{scopeLabel}] " + (parts.Count > 0 ? string.Join(" · ", parts) : "無可重整分頁") + FormatRemoteErrorsSuffix(res);
        ShowToast(summary, 5.5);
        AddAlertEvent("info", "批次 F5", scopeLabel, summary);
    }, "批次 F5");

    private async void ForceUiaReloadBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => RunOsForceReloadAllAsync(SkipPkToggle.IsChecked == true, quietStart: false), "強刷瀏覽器");

    private async Task<OsControlResult> RunOsForceReloadAllAsync(bool skipPk, bool quietStart = false, IEnumerable<string>? extraSkipNames = null)
    {
        if (!await _osActionLock.WaitAsync(0))
        {
            var busy = new OsControlResult { Ok = false, Message = "⏳ Chromium 分頁控制執行中，請稍候..." };
            if (!quietStart) ShowToast(busy.Message);
            return busy;
        }
        try
        {
            if (!quietStart) ShowToast("🖥 正在掃描 Chrome / Chromium 遊戲分頁並執行重整...", 5);
            var localChars = _latestChars.Where(c => string.IsNullOrWhiteSpace(c.RemoteNodeId) && !(c.TabId ?? "").StartsWith("remote:", StringComparison.OrdinalIgnoreCase)).ToList();
            var knownNames = localChars.Select(c => c.CharName).Where(n => !string.IsNullOrWhiteSpace(n)).Distinct().ToList();
            var skipNames = skipPk
                ? localChars.Where(c => c.PkEnabled).Select(c => c.CharName).Where(n => !string.IsNullOrWhiteSpace(n)).ToList()
                : new List<string>();
            if (extraSkipNames != null) skipNames.AddRange(extraSkipNames);
            var osRes = await ChromiumController.ReloadAllGameTabsAsync(knownNames, skipNames, staggerMs: 350, _cts.Token);
            if (!quietStart) ShowToast(osRes.Message, 6.0);
            AddAlertEvent(osRes.Ok ? "ok" : "warn", "強刷瀏覽器", "Chromium", osRes.Message);
            return osRes;
        }
        finally { _osActionLock.Release(); }
    }

    private async void CharRow_MouseDoubleClick(object sender, MouseButtonEventArgs e) => await SafeUiAsync(async () =>
    {
        if (IsDescendantOfCheckBox(e.OriginalSource as DependencyObject)) return;
        if (sender is DataGridRow row && row.Item is CharacterRowViewModel vm)
            await FocusCharacterTabAsync(vm);
    }, "切換分頁");

    private async void RowFocusTab_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow();
        if (vm != null) await FocusCharacterTabAsync(vm);
    }, "切換分頁");

    private async Task FocusCharacterTabAsync(CharacterRowViewModel vm)
    {
        if (vm.IsRemote)
        {
            ShowToast($"☁ 「{vm.CharName}」位於遠端節點 {vm.RemoteNodeTag}，無法切換本機瀏覽器分頁（仍可透過本控制台背景遙控）", 5);
            return;
        }
        if (!await _osActionLock.WaitAsync(0)) { ShowToast("⏳ 分頁操作進行中，請稍候..."); return; }
        try
        {
            ShowToast($"👁 正在搜尋「{vm.CharName}」的 Chromium 分頁...");
            var r = await ChromiumController.FocusGameTabAsync(vm.Raw.CharName, vm.Raw.TabTitle, vm.Raw.Server, _cts.Token);
            ShowToast(r.Message, 4.5);
        }
        catch (Exception ex) { ShowToast($"⚠ 切換分頁異常：{ex.Message}"); }
        finally { _osActionLock.Release(); }
    }

    private async Task ReloadSingleCharacterAsync(CharacterRowViewModel vm)
    {
        var c = vm.Raw;
        ShowToast($"🔄 正在重整「{c.CharName}」...");
        var res = await SendServerControlAsync("reload", new[] { c.TabId }, skipPk: false, staggerMs: 0);
        if (res != null && res.Ok && res.DispatchedCount > 0)
        {
            ShowToast($"🔄 已背景送出「{c.CharName}」F5 重整指令！");
            return;
        }
        if (vm.IsRemote)
        {
            ShowToast($"⚠ 遠端角色「{c.CharName}」無法背景送出 F5（請確認遠端節點連線與腳本版本）", 5);
            return;
        }
        if (!await _osActionLock.WaitAsync(0)) return;
        try
        {
            var osRes = await ChromiumController.ReloadSingleGameTabAsync(c.CharName, c.TabTitle, c.Server, _cts.Token);
            ShowToast(osRes.Message, 5);
        }
        catch (Exception ex) { ShowToast($"⚠ 重整異常：{ex.Message}"); }
        finally { _osActionLock.Release(); }
    }

    private async void RowReload_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () => { var vm = GetSelectedRow(); if (vm != null) await ReloadSingleCharacterAsync(vm); }, "單人重整");

    private async void RowToggleGameAuto_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        ReportSingleControlResult(vm.CharName, "切換遊戲 AUTO", await SendServerControlAsync("game-auto", new[] { vm.Raw.TabId }, false, 0, new { on = "toggle" }));
    }, "切換遊戲 AUTO");

    private async void RowToggleEdisonAuto_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        ReportSingleControlResult(vm.CharName, "切換修改器 AUTO", await SendServerControlAsync("edison-auto", new[] { vm.Raw.TabId }, false, 0, new { on = "toggle" }));
    }, "切換修改器 AUTO");

    private async void RowPathHuntStart_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        ReportSingleControlResult(vm.CharName, "啟動路徑掛機", await SendServerControlAsync("path-hunt-start", new[] { vm.Raw.TabId }, false, 0, new { smart = true }));
    }, "啟動路徑掛機");

    private async void RowPathHuntStop_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        ReportSingleControlResult(vm.CharName, "停止路徑掛機", await SendServerControlAsync("path-hunt-stop", new[] { vm.Raw.TabId }, false, 0));
    }, "停止路徑掛機");

    private async void RowPathHuntSkipRest_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        ReportSingleControlResult(vm.CharName, "跳過城鎮休息出發", await SendServerControlAsync("path-hunt-skip-rest", new[] { vm.Raw.TabId }, false, 0));
    }, "跳過城鎮休息");

    private async void RowPathHuntToggle_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        var ph = vm.Raw.PathHuntStage ?? "";
        var stop = !string.IsNullOrEmpty(ph) && ph != "idle" && ph != "paused";
        var act = stop ? "path-hunt-stop" : "path-hunt-start";
        ReportSingleControlResult(vm.CharName, stop ? "停止路徑掛機" : "啟動路徑掛機", await SendServerControlAsync(act, new[] { vm.Raw.TabId }, false, 0, stop ? new { } : new { smart = true }));
    }, "切換路徑掛機");

    private async void RowTownRecall_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        ReportSingleControlResult(vm.CharName, "緊急回城", await SendServerControlAsync("town-recall", new[] { vm.Raw.TabId }, false, 0));
    }, "緊急回城");

    private async void RowToggleDuty_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        ReportSingleControlResult(vm.CharName, "切換組隊執勤", await SendServerControlAsync("squad-duty", new[] { vm.Raw.TabId }, false, 0, new { on = "toggle" }));
    }, "切換組隊執勤");

    private async void RowSquadHeal_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        ReportSingleControlResult(vm.CharName, "重置卡點狀態", await SendServerControlAsync("squad-heal", new[] { vm.Raw.TabId }, false, 0));
    }, "重置卡點狀態");

    private void ReportSingleControlResult(string charName, string label, MonitorControlResult? res)
    {
        var rErr = FormatRemoteErrorsSuffix(res);
        if (res == null || !res.Ok) ShowToast($"⚠ [{charName}] {label}失敗：{res?.Error ?? "本機服務未連線"}{rErr}", 5);
        else if (res.DispatchedCount > 0) ShowToast($"⚡ 已向「{charName}」送出【{label}】指令{rErr}");
        else ShowToast($"⚠ 「{charName}」尚未升級 7.0.165（請先按「🖥 強刷 Chromium」升級）{rErr}", 5);
    }

    // =========================================================================
    // Tab 2: Leader Command Deck & Squad Readiness Debugger Handlers
    // =========================================================================

    private async void LeaderCmd_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not Button btn || btn.Tag is not string cmd) return;
        var opt = LeaderChannelCombo.SelectedItem as LeaderChannelOption;
        if (opt == null)
        {
            ShowToast("⚠ 目前沒有連線中的「👑 隊長」角色可發號施令！");
            return;
        }
        _selectedLeaderKey = opt.Key;
        var lbl = Fmt.CmdLabel(cmd);
        ShowToast($"👑 正在透過隊長「{opt.LeaderName}」下達【{lbl}】...");
        var res = await SendServerControlAsync("squad-leader-cmd", new[] { opt.LeaderTabId }, false, 0, new { cmd });
        var rErr = FormatRemoteErrorsSuffix(res);
        if (res != null && res.Ok && res.DispatchedCount > 0)
        {
            ShowToast($"👑 已送出隊長指令【{lbl}】，請查看下方流水帳追蹤每位隊員回執！");
            AddAlertEvent("info", "隊長指令", opt.LeaderName, $"下達 {lbl}");
        }
        else if (res != null && !res.Ok)
        {
            ShowToast($"⚠ 隊長指令失敗：{res.Error ?? "遠端未連線"}{rErr}", 5.5);
        }
        else
        {
            ShowToast($"⚠ 隊長「{opt.LeaderName}」尚未升級 7.0.165（請先按「🖥 強刷 Chromium」升級後即可從控制台下令！）{rErr}", 5.5);
        }
    }, "隊長指令");

    private async void SquadPingAll_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLabel)) return;
        var sentAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var res = await SendServerControlAsync("squad-ping", targets, false, 0, new { sentAt });
        if (res == null || !res.Ok) ShowToast($"⚠ 無法連線本機服務{FormatRemoteErrorsSuffix(res)}");
        else ShowToast($"📡 [{scopeLabel}] 已對 {res.DispatchedCount} 隻已升級角色送出延遲壓測 Ping（另有 {res.FallbackCount} 隻舊版）{FormatRemoteErrorsSuffix(res)}", 5);
    }, "延遲壓測");

    private async void SquadDutyAllOn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => RunBulkActionAsync("squad-duty", "全體開啟組隊執勤", new { on = true }), "全體執勤");

    private async void SquadHealAll_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => RunBulkActionAsync("squad-heal", "重置全隊卡住的跟隨／傳送狀態", new { }), "全體解卡");

    private async void SquadFixLeaderNameAll_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => RunBulkActionAsync("squad-fix-leader-name", "清空隊員隊長名限制 & 解鎖跟隨開關", new { leaderName = "", clearOnlyChecked = true, enableFollowAll = true }), "同步隊長名");

    private CharacterRowViewModel? GetSelectedReadinessRow() => ReadinessGrid.SelectedItem as CharacterRowViewModel;

    private async void ReadinessFocus_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () => { var vm = GetSelectedReadinessRow(); if (vm != null) await FocusCharacterTabAsync(vm); }, "切換分頁");
    private async void ReadinessReload_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () => { var vm = GetSelectedReadinessRow(); if (vm != null) await ReloadSingleCharacterAsync(vm); }, "重整分頁");
    private async void ReadinessDutyOn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedReadinessRow(); if (vm == null) return;
        ReportSingleControlResult(vm.CharName, "強制開啟執勤", await SendServerControlAsync("squad-duty", new[] { vm.Raw.TabId }, false, 0, new { on = true }));
    }, "強制開啟執勤");
    private async void ReadinessHeal_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedReadinessRow(); if (vm == null) return;
        ReportSingleControlResult(vm.CharName, "重置跟隨暫存", await SendServerControlAsync("squad-heal", new[] { vm.Raw.TabId }, false, 0));
    }, "重置跟隨暫存");
    private async void ReadinessFixLeader_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedReadinessRow(); if (vm == null) return;
        ReportSingleControlResult(vm.CharName, "解鎖隊長名與跟隨開關", await SendServerControlAsync("squad-fix-leader-name", new[] { vm.Raw.TabId }, false, 0, new { leaderName = "", clearOnlyChecked = true, enableFollowAll = true }));
    }, "解鎖隊長名");

    // =========================================================================
    // Tab 3: Chromium Browser & Tab Inspector Handlers
    // =========================================================================

    private async void MainTabs_SelectionChanged(object sender, SelectionChangedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!IsLoaded) return;
        if (ReferenceEquals(e.Source, MainTabs) && MainTabs.SelectedIndex == 2 && _browserTabRows.Count == 0)
            await ScanChromiumTabsAsync();
    }, "掃描分頁");

    private async void ScanTabsBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(ScanChromiumTabsAsync, "掃描分頁");

    private async Task ScanChromiumTabsAsync()
    {
        if (!await _osActionLock.WaitAsync(0)) { ShowToast("⏳ 分頁掃描進行中..."); return; }
        try
        {
            TabScanSummaryText.Text = "🔍 正在掃描所有 Chrome / Chromium 視窗與 CDP 埠...";
            var known = _latestChars.Select(c => c.CharName).Where(n => !string.IsNullOrWhiteSpace(n)).Distinct().ToList();
            var list = await ChromiumController.InspectAllChromiumTabsAsync(known, _cts.Token);
            _browserTabRows.Clear();
            foreach (var r in list) _browserTabRows.Add(r);
            var cdpCnt = list.Count(x => x.Via == "CDP");
            var gameCnt = list.Count(x => x.IsGameTab);
            TabScanSummaryText.Text = $"共掃描 {list.Count} 個分頁 · 遊戲分頁 {gameCnt} 個 · CDP {cdpCnt} 個";
            ShowToast($"🔍 掃描完成：發現 {list.Count} 個開啟分頁（其中 {gameCnt} 個為遊戲分頁）");
        }
        finally { _osActionLock.Release(); }
    }

    private void SelectGameTabsBtn_Click(object sender, RoutedEventArgs e)
    {
        foreach (var r in _browserTabRows) r.IsSelected = r.IsGameTab;
    }

    private void UnselectAllTabsBtn_Click(object sender, RoutedEventArgs e)
    {
        foreach (var r in _browserTabRows) r.IsSelected = false;
    }

    private async void ReloadCheckedTabsBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var picked = _browserTabRows.Where(r => r.IsSelected).ToList();
        if (picked.Count == 0) { ShowToast("⚠ 請先勾選至少 1 個分頁"); return; }
        if (!await _osActionLock.WaitAsync(0)) { ShowToast("⏳ 操作進行中，請稍候..."); return; }
        try
        {
            ShowToast($"🔄 正在重整已勾選的 {picked.Count} 個分頁...");
            var res = await ChromiumController.ReloadInspectorTabsAsync(picked, staggerMs: 350, _cts.Token);
            ShowToast(res.Message, 5);
        }
        finally { _osActionLock.Release(); }
    }, "重整勾選分頁");

    private async void FocusSelectedInspectorTab_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (BrowserTabsGrid.SelectedItem is not ChromiumTabRow row) { ShowToast("⚠ 請先點選一個分頁列"); return; }
        if (!await _osActionLock.WaitAsync(0)) return;
        try
        {
            var res = await ChromiumController.FocusInspectorTabAsync(row, _cts.Token);
            ShowToast(res.Message);
        }
        finally { _osActionLock.Release(); }
    }, "切換勾選分頁");

    private void CopyCdpFlagBtn_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            Clipboard.SetText("--remote-debugging-port=9222");
            ShowToast("📋 已複製 --remote-debugging-port=9222");
        }
        catch { }
    }

    // =========================================================================
    // Tab 4 & 5: Bulk Actions, Diagnostics Bundle, Reports & Exports
    // =========================================================================

    private void BulkControlBtn_Click(object sender, RoutedEventArgs e)
    {
        if (BulkControlBtn.ContextMenu != null)
        {
            BulkControlBtn.ContextMenu.PlacementTarget = BulkControlBtn;
            BulkControlBtn.ContextMenu.IsOpen = true;
        }
    }

    private async void BulkReloadOutdated_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out _, out var matchedChars, out var isCheckedScope, out var scopeLabel)) return;
        var skipPk = SkipPkToggle.IsChecked == true;
        var sv = _latestSnapshot?.ServerVersion ?? "";
        object targets = isCheckedScope
            ? matchedChars.Where(c => c.BasicOnly || !c.ControlCapable || (!string.IsNullOrEmpty(sv) && c.Ver != sv)).Select(c => c.TabId).ToArray()
            : "outdated";
        if (targets is string[] arr && arr.Length == 0) { ShowToast($"✅ [{scopeLabel}] 內所有連線角色皆已是最新版本！"); return; }
        var res = await SendServerControlAsync("reload", targets, skipPk, staggerMs: 400);
        if (res == null || !res.Ok)
        {
            ShowToast($"⚠ 僅重整舊版失敗：{res?.Error ?? "本機服務未連線"}{FormatRemoteErrorsSuffix(res)}", 5);
            return;
        }
        if (res.TotalMatched == 0) { ShowToast("✅ 所有連線角色皆已是最新版本！"); return; }

        var localFallbacks = (res.NeedsOsFallback ?? new List<MonitorControlFallbackItem>())
            .Where(x => !(x.TabId ?? "").StartsWith("remote:", StringComparison.OrdinalIgnoreCase))
            .ToList();
        var remoteFb = Math.Max(0, res.FallbackCount - localFallbacks.Count);

        if (localFallbacks.Count == 0)
        {
            var msg = $"🔄 已背景重整 {res.DispatchedCount} 個舊版分頁" + (remoteFb > 0 ? $"（遠端另有 {remoteFb} 隻舊版需於該機升級）" : "") + FormatRemoteErrorsSuffix(res);
            ShowToast(msg, 5);
            return;
        }

        // Exempt ALL healthy/already-dispatched OR hidden local tabs so OS fallback ONLY touches visible outdated local fallback tabs!
        var localFbIds = new HashSet<string>(localFallbacks.Select(x => x.TabId), StringComparer.Ordinal);
        var exemptNames = _rawLatestChars
            .Where(c => string.IsNullOrWhiteSpace(c.RemoteNodeId) && !(c.TabId ?? "").StartsWith("remote:", StringComparison.OrdinalIgnoreCase) && !localFbIds.Contains(c.TabId ?? "") && !string.IsNullOrWhiteSpace(c.CharName))
            .Select(c => c.CharName)
            .ToList();
        var osRes = await RunOsForceReloadAllAsync(skipPk, quietStart: false, extraSkipNames: exemptNames);
        if (res.DispatchedCount > 0 || remoteFb > 0)
        {
            ShowToast($"🔄 舊版重整：背景 {res.DispatchedCount} 隻 · 本機補刷 {osRes.ReloadedCount} 頁" + (remoteFb > 0 ? $" · 遠端待升 {remoteFb} 隻" : "") + FormatRemoteErrorsSuffix(res), 5.5);
        }
    }, "僅重整舊版");

    private async void BulkGameAutoOn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunBulkActionAsync("game-auto", "全體開啟遊戲 AUTO", new { on = true }), "全體開啟遊戲 AUTO");
    private async void BulkGameAutoOff_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunBulkActionAsync("game-auto", "全體關閉遊戲 AUTO", new { on = false }), "全體關閉遊戲 AUTO");
    private async void BulkEdisonAutoOn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunBulkActionAsync("edison-auto", "全體開啟修改器 AUTO", new { on = true }), "全體開啟修改器 AUTO");
    private async void BulkEdisonAutoOff_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunBulkActionAsync("edison-auto", "全體關閉修改器 AUTO", new { on = false }), "全體關閉修改器 AUTO");
    private async void BulkPathHuntStart_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunBulkActionAsync("path-hunt-start", "全體啟動路徑掛機", new { smart = true }), "全體啟動路徑掛機");
    private async void BulkPathHuntStop_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunBulkActionAsync("path-hunt-stop", "全體停止路徑掛機", new { }), "全體停止路徑掛機");
    private async void BulkPathHuntSkipRest_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunBulkActionAsync("path-hunt-skip-rest", "全體跳過城鎮休息出發", new { }), "全體跳過休息");
    private async void BulkTownRecall_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunBulkActionAsync("town-recall", "全體緊急回城", new { }), "全體緊急回城");

    private async void GhStartBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLabel)) return;
        var rawMap = (GhMapBox.Text ?? "").Trim();
        var rawX = (GhXBox.Text ?? "").Trim();
        var rawY = (GhYBox.Text ?? "").Trim();
        int? mapId = int.TryParse(rawMap, out var mv) && mv >= 0 ? mv : null;
        int? x = int.TryParse(rawX, out var xv) && xv > 0 ? xv : null;
        int? y = int.TryParse(rawY, out var yv) && yv > 0 ? yv : null;

        int teleportId = 0, toiFloor = 0;
        var spotName = "";
        if (GhPresetCombo.SelectedItem is GroupHuntPresetOption opt && opt.Kind != "manual")
        {
            if (opt.Kind == "bookmark") spotName = opt.SpotName;
            else if (opt.Kind == "teleport" && (!mapId.HasValue || mapId == opt.MapId))
            {
                teleportId = opt.TeleportId;
                toiFloor = opt.ToiFloor;
                spotName = opt.SpotName;
                if (!mapId.HasValue) mapId = opt.MapId;
            }
        }

        if (!mapId.HasValue && teleportId <= 0)
        {
            ShowToast("⚠ 請先選擇目標狩獵場／書籤，或輸入有效的「地圖 ID」", 4.5);
            return;
        }
        if ((rawX.Length > 0 && rawY.Length == 0) || (rawX.Length == 0 && rawY.Length > 0))
        {
            ShowToast("⚠ X 與 Y 座標須同時填寫（或同時留空代表傳送至該地圖預設點）", 4.5);
            return;
        }

        var autoMode = (GhAutoModeCombo.SelectedItem as ComboBoxItem)?.Tag as string ?? "edison";
        var rawRad = (GhRadiusBox.Text ?? "").Trim();
        var patrolRadius = int.TryParse(rawRad, out var rv) ? Math.Clamp(rv, 2, 60) : 0;
        var staggerMs = int.TryParse((GhStaggerBox.Text ?? "").Trim(), out var sv) ? Math.Clamp(sv, 0, 5000) : 650;
        var skipPk = SkipPkToggle.IsChecked == true;

        var destDesc = (string.IsNullOrWhiteSpace(spotName) ? $"地圖 {mapId}" : spotName) + (x.HasValue && y.HasValue ? $" ({x.Value},{y.Value})" : "");
        var includeNa = GhApplyNativeAutoCheck?.IsChecked == true && _savedGroupNativeAutoPatch != null;
        if (GhApplyNativeAutoCheck?.IsChecked == true && _savedGroupNativeAutoPatch == null)
        {
            ShowToast("⚠ 已勾選「出發同步內建AUTO」，但尚未設定配置（請先按「⚙ 內建AUTO設置」）", 4.5);
        }
        ShowToast($"🧭 正在派發【{scopeLabel}】前往 {destDesc}{(includeNa ? "（同步套用內建AUTO）" : "")}...");
        var payload = new Dictionary<string, object?>
        {
            ["mapId"] = mapId,
            ["x"] = x,
            ["y"] = y,
            ["teleportId"] = teleportId,
            ["toiFloor"] = toiFloor,
            ["spotName"] = spotName,
            ["autoMode"] = autoMode,
            ["patrolRadius"] = patrolRadius
        };
        if (includeNa) payload["nativeAutoPatch"] = _savedGroupNativeAutoPatch;
        var res = await SendServerControlAsync("group-hunt", targets, skipPk, staggerMs, payload);
        var rErr = FormatRemoteErrorsSuffix(res);
        if (res == null || !res.Ok)
            ShowToast($"⚠ 群體掛機派發失敗：{res?.Error ?? "本機服務未連線"}{rErr}", 5);
        else if (res.DispatchedCount > 0)
        {
            var pkSkipTxt = res.SkippedPkCount > 0 ? $" · 跳過PK {res.SkippedPkCount} 隻" : "";
            var fbTxt = res.FallbackCount > 0 ? $" · 舊版未援 {res.FallbackCount} 隻" : "";
            var spanTxt = FormatHumanSpanSuffix(res);
            var summary = $"🧭 群體掛機 [{scopeLabel} → {destDesc}]：已派發 {res.DispatchedCount} 隻{spanTxt}{pkSkipTxt}{fbTxt}{rErr}";
            ShowToast(summary, 5.5);
            AddAlertEvent("info", "群體掛機", scopeLabel, $"前往 {destDesc}（派發 {res.DispatchedCount} 隻）");
        }
        else
            ShowToast($"⚠ [{scopeLabel}] 沒有可遙控的目標分頁（請確認版本或是否全在 PK 中）{rErr}", 5);
    }, "群體掛機");

    private async void GhStopBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => RunBulkActionAsync("group-hunt-stop", "停止群體掛機移動", new { }), "停止群體移動");

    private void HandleFindSpottedUi(FindSpottedEvent ev, bool isLive)
    {
        _latestFindSpotted = ev;
        if (isLive) _findSightingCount = Math.Min(99, _findSightingCount + 1);
        if (ev.At > _lastFindSpottedAtShown) _lastFindSpottedAtShown = ev.At;
        var who = string.IsNullOrWhiteSpace(ev.FinderName) ? ev.FinderTabId : ev.FinderName;
        var tName = !string.IsNullOrWhiteSpace(ev.TargetName) ? ev.TargetName : (!string.IsNullOrWhiteSpace(ev.RawName) ? ev.RawName : ev.TargetQuery);
        var idSeg = ev.TargetId > 0 ? $" (ID:{ev.TargetId})" : "";
        var clanSeg = !string.IsNullOrWhiteSpace(ev.Clan) ? $" [{ev.Clan}]" : "";
        var hpSeg = ev.HpPct.HasValue ? $" · HP {ev.HpPct.Value}%" : "";
        var distSeg = ev.Dist.HasValue ? $" · 距{ev.Dist.Value}格" : "";
        var secSeg = !string.IsNullOrWhiteSpace(ev.SectorLabel) ? $" [{ev.SectorLabel}]" : "";
        var posSeg = $"地圖 {(ev.MapId?.ToString() ?? "?")}" + (ev.X.HasValue && ev.Y.HasValue ? $" ({ev.X.Value},{ev.Y.Value})" : "");
        var flags = (ev.Safe ? " [安全區]" : "") + (ev.Dead ? " [死亡]" : "");
        var cntSeg = _findSightingCount > 1 ? $" · 共{_findSightingCount}筆目擊" : "";
        var tmStr = ev.At > 0
            ? DateTimeOffset.FromUnixTimeMilliseconds(ev.At).ToLocalTime().ToString("HH:mm:ss")
            : DateTime.Now.ToString("HH:mm:ss");
        if (GfSpottedText != null)
            GfSpottedText.Text = $"🎯 尋獲「{tName}」{idSeg}{clanSeg}{hpSeg} — 由「{who}」{secSeg} 於 {posSeg}{distSeg}{flags} · {tmStr}{cntSeg}";
        if (GfSpottedBanner != null)
            GfSpottedBanner.Visibility = Visibility.Visible;
        if (isLive)
        {
            ShowToast($"🎯 [{who}] 於 {posSeg} 找到「{tName}」{idSeg}{hpSeg}！全隊自動集結中", 6.5);
            AddAlertEvent("ok", "尋人發現", who, $"於 {posSeg} 發現「{tName}」{idSeg}{hpSeg}{flags}");
            MaybePlayAlertSound("pk", $"find:{ev.MissionId}:{ev.TargetId}");
        }
    }

    private void GfPresetCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!IsLoaded) return;
        if (GfPresetCombo.SelectedItem is not GroupHuntPresetOption opt || opt.Kind == "manual") return;
        if (opt.MapId.HasValue) GfMapBox.Text = opt.MapId.Value.ToString();
        if (opt.ToiFloor > 0)
        {
            GfXBox.Text = "";
            GfYBox.Text = "";
        }
        else
        {
            GfXBox.Text = opt.X.HasValue ? opt.X.Value.ToString() : "";
            GfYBox.Text = opt.Y.HasValue ? opt.Y.Value.ToString() : "";
        }
    }

    private void GfCopyGhBtn_Click(object sender, RoutedEventArgs e)
    {
        var m = (GhMapBox.Text ?? "").Trim();
        if (string.IsNullOrEmpty(m))
        {
            ShowToast("⚠ 上方「群體掛機」尚未填寫地圖 ID", 3.5);
            return;
        }
        if (GfPresetCombo != null && GhPresetCombo.SelectedItem != null)
            GfPresetCombo.SelectedItem = GhPresetCombo.SelectedItem;
        GfMapBox.Text = m;
        GfXBox.Text = (GhXBox.Text ?? "").Trim();
        GfYBox.Text = (GhYBox.Text ?? "").Trim();
        ShowToast($"⬇ 已複製掛機目標至尋人欄：地圖 {m}" + (!string.IsNullOrWhiteSpace(GfXBox.Text) && !string.IsNullOrWhiteSpace(GfYBox.Text) ? $" ({GfXBox.Text},{GfYBox.Text})" : ""), 3.5);
    }

    private void GfPickCharBtn_Click(object sender, RoutedEventArgs e)
    {
        var src = GetSelectedRow()?.Raw
            ?? GetCheckedLiveChars().FirstOrDefault(c => c.MapId.HasValue)
            ?? _latestChars.FirstOrDefault(c => c.MapId.HasValue);
        if (src == null || !src.MapId.HasValue)
        {
            ShowToast("⚠ 目前沒有可讀取座標的在線角色", 3.5);
            return;
        }
        if (GfPresetCombo != null && GfPresetCombo.Items.Count > 0) GfPresetCombo.SelectedIndex = 0;
        GfMapBox.Text = src.MapId.Value.ToString();
        GfXBox.Text = src.X.HasValue ? src.X.Value.ToString() : "";
        GfYBox.Text = src.Y.HasValue ? src.Y.Value.ToString() : "";
        ShowToast($"📍 已帶入「{src.CharName}」位置至尋人欄：地圖 {src.MapId.Value}" + (src.X.HasValue && src.Y.HasValue ? $" ({src.X.Value},{src.Y.Value})" : ""), 3.5);
    }

    private async void GfPkSpottedBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (_latestFindSpotted == null || !_latestFindSpotted.MapId.HasValue)
        {
            ShowToast("⚠ 尚未收到有效的尋獲目標座標", 3.5);
            return;
        }
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLabel)) return;
        var q = _latestFindSpotted.TargetId > 0
            ? _latestFindSpotted.TargetId.ToString()
            : (!string.IsNullOrWhiteSpace(_latestFindSpotted.TargetName) ? _latestFindSpotted.TargetName : _latestFindSpotted.TargetQuery);
        if (string.IsNullOrWhiteSpace(q))
        {
            ShowToast("⚠ 尋獲紀錄缺少目標資訊", 3.5);
            return;
        }
        var mp = _latestFindSpotted.MapId.Value;
        var timeoutSecs = int.TryParse((GfTimeoutBox?.Text ?? "").Trim(), out var tv) ? Math.Clamp(tv, 30, 600) : 180;
        var payload = new Dictionary<string, object?>
        {
            ["targetQuery"] = q,
            ["exactMatch"] = true,
            ["mapId"] = mp,
            ["x"] = _latestFindSpotted.X,
            ["y"] = _latestFindSpotted.Y,
            ["toiFloor"] = (mp >= 101 && mp <= 200) ? (mp - 100) : 0,
            ["searchRadius"] = 20,
            ["timeoutSecs"] = timeoutSecs,
            ["onFound"] = "pk",
            ["useRandomTp"] = false
        };
        var lbl = $"{(!string.IsNullOrWhiteSpace(_latestFindSpotted.TargetName) ? _latestFindSpotted.TargetName : q)} @ 圖{mp}" +
                  (_latestFindSpotted.X.HasValue && _latestFindSpotted.Y.HasValue ? $" ({_latestFindSpotted.X.Value},{_latestFindSpotted.Y.Value})" : "");
        ShowToast($"⚔ 正在派發【{scopeLabel}】全速集結 PK「{lbl}」...", 4.5);
        var res = await SendServerControlAsync("group-find", targets, skipPk: false, staggerMs: 250, payload: payload);
        var rErr = FormatRemoteErrorsSuffix(res);
        if (res == null || !res.Ok)
            ShowToast($"⚠ 一鍵集結 PK 失敗：{res?.Error ?? "本機服務未連線"}{rErr}", 5);
        else if (res.DispatchedCount > 0)
        {
            ShowToast($"⚔ 一鍵集結 PK [{scopeLabel} → {lbl}]：已派發 {res.DispatchedCount} 隻{rErr}", 5.5);
            AddAlertEvent("danger", "集結 PK", scopeLabel, $"集結前往 {lbl}（派發 {res.DispatchedCount} 隻）");
        }
        else
            ShowToast($"⚠ [{scopeLabel}] 沒有可遙控的目標分頁{rErr}", 5);
    }, "一鍵集結PK");

    private void GfUseSpottedPosBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_latestFindSpotted == null) return;
        if (GfPresetCombo != null && GfPresetCombo.Items.Count > 0) GfPresetCombo.SelectedIndex = 0;
        if (_latestFindSpotted.MapId.HasValue) GfMapBox.Text = _latestFindSpotted.MapId.Value.ToString();
        if (_latestFindSpotted.X.HasValue) GfXBox.Text = _latestFindSpotted.X.Value.ToString();
        if (_latestFindSpotted.Y.HasValue) GfYBox.Text = _latestFindSpotted.Y.Value.ToString();
        if (string.IsNullOrWhiteSpace(GfTargetBox.Text))
            GfTargetBox.Text = !string.IsNullOrWhiteSpace(_latestFindSpotted.TargetName) ? _latestFindSpotted.TargetName : _latestFindSpotted.TargetQuery;
        ShowToast("📍 已將最新尋獲座標帶入尋人欄位", 3.0);
    }

    private void GfHideSpottedBtn_Click(object sender, RoutedEventArgs e)
    {
        if (GfSpottedBanner != null) GfSpottedBanner.Visibility = Visibility.Collapsed;
    }

    private async void GfStartBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLabel)) return;
        var targetQuery = (GfTargetBox.Text ?? "").Trim();
        if (string.IsNullOrEmpty(targetQuery))
        {
            GfTargetBox.Focus();
            ShowToast("⚠ 請先輸入要尋找的「角色名稱、數字 ID、逗號多目標或 clan:血盟」", 4.5);
            return;
        }
        var rawMap = (GfMapBox.Text ?? "").Trim();
        var rawX = (GfXBox.Text ?? "").Trim();
        var rawY = (GfYBox.Text ?? "").Trim();
        int? mapId = int.TryParse(rawMap, out var mv) && mv >= 0 ? mv : null;
        if (!mapId.HasValue)
        {
            GfMapBox.Focus();
            ShowToast("⚠ 請先選擇快選地點或輸入「地圖 ID」（可按「⬇ 同掛機」或「📍 帶入選中」）", 4.5);
            return;
        }
        if ((rawX.Length > 0 && rawY.Length == 0) || (rawX.Length == 0 && rawY.Length > 0))
        {
            ShowToast("⚠ X 與 Y 座標須同時填寫（或同時留空代表傳送至該地圖預設點展開搜尋）", 4.5);
            return;
        }
        int? x = int.TryParse(rawX, out var xv) && xv > 0 ? xv : null;
        int? y = int.TryParse(rawY, out var yv) && yv > 0 ? yv : null;

        int teleportId = 0, toiFloor = 0;
        var spotName = "";
        var chosenOpt = (GfPresetCombo?.SelectedItem as GroupHuntPresetOption is { Kind: not "manual" } gfo)
            ? gfo
            : (GhPresetCombo.SelectedItem as GroupHuntPresetOption);
        if (chosenOpt != null && chosenOpt.Kind != "manual" && chosenOpt.MapId == mapId)
        {
            spotName = chosenOpt.SpotName;
            if (chosenOpt.Kind == "teleport")
            {
                teleportId = chosenOpt.TeleportId;
                toiFloor = chosenOpt.ToiFloor;
            }
        }
        if (toiFloor <= 0 && mapId.Value >= 101 && mapId.Value <= 200) toiFloor = mapId.Value - 100;

        var searchRadius = int.TryParse((GfRadiusBox.Text ?? "").Trim(), out var rv) ? Math.Clamp(rv, 6, 60) : 24;
        var timeoutSecs = int.TryParse((GfTimeoutBox?.Text ?? "").Trim(), out var tv) ? Math.Clamp(tv, 30, 600) : 180;
        var exactMatch = GfExactCheck?.IsChecked == true;
        var onFound = (GfOnFoundCombo.SelectedItem as ComboBoxItem)?.Tag as string ?? "notify-approach";
        var useRandomTp = GfRandTpCheck?.IsChecked == true;
        var staggerMs = int.TryParse((GhStaggerBox.Text ?? "").Trim(), out var sv) ? Math.Clamp(sv, 0, 5000) : 450;

        var destDesc = (string.IsNullOrWhiteSpace(spotName) ? $"地圖 {mapId.Value}" : spotName) + (x.HasValue && y.HasValue ? $" ({x.Value},{y.Value})" : "");
        ShowToast($"🔎 正在派發【{scopeLabel}】分區前往 {destDesc} 尋找「{targetQuery}」...");
        var payload = new Dictionary<string, object?>
        {
            ["targetQuery"] = targetQuery,
            ["exactMatch"] = exactMatch,
            ["mapId"] = mapId,
            ["x"] = x,
            ["y"] = y,
            ["teleportId"] = teleportId,
            ["toiFloor"] = toiFloor,
            ["spotName"] = spotName,
            ["searchRadius"] = searchRadius,
            ["timeoutSecs"] = timeoutSecs,
            ["onFound"] = onFound,
            ["useRandomTp"] = useRandomTp
        };
        var res = await SendServerControlAsync("group-find", targets, skipPk: false, staggerMs: staggerMs, payload: payload);
        var rErr = FormatRemoteErrorsSuffix(res);
        if (res == null || !res.Ok)
            ShowToast($"⚠ 全隊尋人派發失敗：{res?.Error ?? "本機服務未連線"}{rErr}", 5);
        else if (res.DispatchedCount > 0)
        {
            var fbTxt = res.FallbackCount > 0 ? $" · 舊版未援 {res.FallbackCount} 隻" : "";
            var summary = $"🔎 全隊尋人 [{scopeLabel} → {targetQuery} @ {destDesc}]：已派發 {res.DispatchedCount} 隻分區搜尋{fbTxt}{rErr}";
            ShowToast(summary, 5.5);
            AddAlertEvent("info", "全隊尋人", scopeLabel, $"分區前往 {destDesc} 尋找「{targetQuery}」（派發 {res.DispatchedCount} 隻）");
        }
        else
            ShowToast($"⚠ [{scopeLabel}] 沒有可遙控的目標分頁（請先升級腳本版本）{rErr}", 5);
    }, "全隊尋人");

    private async void GfStopBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => RunBulkActionAsync("group-find-stop", "停止全隊尋人任務", new { }), "停止全隊尋人");

    private void AccountSettingsBtn_Click(object sender, RoutedEventArgs e)
    {
        var dlg = new AccountVisibilityWindow(_rawLatestChars.ToList(), _accountFilter, SaveAccountVisibilityAsync)
        {
            Owner = this
        };
        if (dlg.ShowDialog() == true && dlg.ResultFilter != null)
        {
            _accountFilter = dlg.ResultFilter;
            if (_latestSnapshot != null)
            {
                _latestSnapshot.AccountFilter = _accountFilter;
                ApplySnapshot(_latestSnapshot);
            }
            ShowToast(_accountFilter.Enabled
                ? $"👤 已套用帳號設定：主控台僅顯示已勾選的 {_latestChars.Count} 隻（共勾選 {_accountFilter.Keys?.Count ?? 0} 筆）"
                : $"🌐 已關閉帳號過濾：主控台恢復顯示全部 {_latestChars.Count} 隻帳號", 4.5);
        }
    }

    private async Task<AccountFilterConfig?> SaveAccountVisibilityAsync(bool enabled, List<string> keys, string? action)
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) return null;
        try
        {
            var url = $"http://127.0.0.1:{_port}/api/monitor/visible-accounts?tk={Uri.EscapeDataString(_token)}";
            var json = JsonSerializer.Serialize(new { enabled, keys, action });
            using var content = new StringContent(json, Encoding.UTF8, "application/json");
            using var req = new HttpRequestMessage(HttpMethod.Post, url) { Content = content };
            req.Headers.Add("X-Edison-Token", _token);
            using var resp = await _http.SendAsync(req, _cts.Token);
            var txt = await resp.Content.ReadAsStringAsync(_cts.Token);
            using var doc = JsonDocument.Parse(txt);
            if (!doc.RootElement.TryGetProperty("ok", out var okEl) || !okEl.GetBoolean()) return null;
            if (!doc.RootElement.TryGetProperty("accountFilter", out var afEl)) return null;
            return JsonSerializer.Deserialize<AccountFilterConfig>(afEl.GetRawText(), JsonOpts);
        }
        catch { return null; }
    }

    private void UpdateGhApplyNaUi()
    {
        if (GhApplyNativeAutoCheck == null) return;
        GhApplyNativeAutoCheck.ToolTip = _savedGroupNativeAutoPatch != null
            ? "已載入群體內建 AUTO 配置（出發移動時將一併同步給目標帳號）"
            : "尚未設定群體內建 AUTO 配置（請先點擊「⚙ 內建AUTO設置」儲存配置）";
    }

    private void OpenGroupAutoSettingsBtn_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var checkedChars = GetCheckedLiveChars();
            var targetList = checkedChars.Count > 0
                ? checkedChars
                : (OnlyCheckedToggle.IsChecked == true ? new List<CharacterTelemetry>() : _latestChars.ToList());
            var scopeTxt = checkedChars.Count > 0
                ? $"🎯 將套用至：已勾選 {checkedChars.Count} / {_latestChars.Count} 隻帳號"
                : (OnlyCheckedToggle.IsChecked == true
                    ? $"🔒 僅勾選模式：尚未勾選帳號 (0 / {_latestChars.Count})"
                    : $"🌐 將套用至：全部 {_latestChars.Count} 隻帳號");

            var dlg = new GroupAutoSettingsWindow(
                scopeTxt,
                _latestChars.ToList(),
                _groupAutoPresets,
                _savedGroupNativeAutoPatch,
                async (patch, staggerMs, alsoStartGameAuto) =>
                {
                    _savedGroupNativeAutoPatch = patch;
                    UpdateGhApplyNaUi();
                    if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLabel))
                        return "⚠ 已啟用「僅對勾選做動」，請先勾選至少 1 個帳號！";
                    if (patch.TryGetValue("sections", out var secsObj) && secsObj is List<string> sList && sList.Count == 0)
                        return "⚠ 請至少勾選 1 個要套用的設定分區！";

                    var sendPayload = new Dictionary<string, object?>(patch) { ["startGameAuto"] = alsoStartGameAuto };
                    var res = await SendServerControlAsync("native-auto-settings", targets, skipPk: false, staggerMs: staggerMs, payload: sendPayload);
                    var rErr = FormatRemoteErrorsSuffix(res);
                    if (res == null || !res.Ok)
                    {
                        var errMsg = $"⚠ [{scopeLabel}] 同步內建 AUTO 失敗：{res?.Error ?? "本機服務未連線"}{rErr}";
                        ShowToast(errMsg, 5);
                        return errMsg;
                    }
                    if (res.DispatchedCount <= 0)
                    {
                        var zMsg = $"⚠ [{scopeLabel}] 沒有已升級的可遙控分頁{rErr}";
                        ShowToast(zMsg, 5);
                        return zMsg;
                    }
                    var okMsg = $"⚙ [{scopeLabel}] 已派發完整內建 AUTO 設置" + (alsoStartGameAuto ? "並開啟遊戲 AUTO" : "") + $"（{res.DispatchedCount} 隻）" + (res.FallbackCount > 0 ? $"（另有 {res.FallbackCount} 隻舊版）" : "") + rErr;
                    ShowToast(okMsg, 5.5);
                    AddAlertEvent("info", "內建AUTO設置", scopeLabel, $"批次套用內建 AUTO{(alsoStartGameAuto ? "並開掛" : "")}（{res.DispatchedCount} 隻）");
                    return okMsg;
                },
                SaveOrDeleteAutoPresetAsync,
                targetList)
            {
                Owner = this
            };

            if (dlg.ShowDialog() == true)
            {
                _savedGroupNativeAutoPatch = dlg.CurrentPatch;
                UpdateGhApplyNaUi();
                _ = SaveOrDeleteAutoPresetAsync("set-active", "", _savedGroupNativeAutoPatch);
                ShowToast("✓ 已儲存群體內建 AUTO 配置（桌面／網頁共享，勾選「出發同步內建AUTO」即可於出發時一併套用）", 4.5);
            }
            else
            {
                _savedGroupNativeAutoPatch = dlg.CurrentPatch;
                UpdateGhApplyNaUi();
            }
        }
        catch (Exception ex)
        {
            ShowToast($"⚠ 開啟內建 AUTO 設置視窗失敗：{ex.Message}", 6);
        }
    }

    private async Task<List<GroupAutoPresetItem>?> SaveOrDeleteAutoPresetAsync(string action, string name, Dictionary<string, object?>? settings)
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) return null;
        try
        {
            var url = $"http://127.0.0.1:{_port}/api/monitor/auto-presets?tk={Uri.EscapeDataString(_token)}";
            var json = JsonSerializer.Serialize(new { action, name, settings });
            using var content = new StringContent(json, Encoding.UTF8, "application/json");
            using var resp = await _http.PostAsync(url, content, _cts.Token);
            var txt = await resp.Content.ReadAsStringAsync(_cts.Token);
            using var doc = JsonDocument.Parse(txt);
            if (!doc.RootElement.TryGetProperty("ok", out var okEl) || okEl.ValueKind != JsonValueKind.True) return null;
            if (doc.RootElement.TryGetProperty("presets", out var prEl))
            {
                var list = JsonSerializer.Deserialize<List<GroupAutoPresetItem>>(prEl.GetRawText(), JsonOpts) ?? new List<GroupAutoPresetItem>();
                _groupAutoPresets = list;
                return list;
            }
            return new List<GroupAutoPresetItem>();
        }
        catch { return null; }
    }

    private static string FormatHumanSpanSuffix(MonitorControlResult? res)
    {
        if (res == null || res.StaggerSpanMs <= 0 || string.IsNullOrEmpty(res.HumanProfile) || res.HumanProfile == "off") return "";
        var lbl = res.HumanProfile switch
        {
            "fast" => "⚡緊急快速",
            "stealth" => "🥷深度防偵測",
            "natural" => "🧑標準擬人",
            _ => res.HumanProfile
        };
        var span = res.StaggerSpanMs >= 1000 ? $"{res.StaggerSpanMs / 1000.0:0.0}s" : $"{res.StaggerSpanMs}ms";
        return $" · {lbl} 跨距 {span}";
    }

    private void SyncHumanProfileComboUi(string profile)
    {
        if (HumanProfileCombo == null) return;
        _syncingHumanCombo = true;
        try
        {
            foreach (var item in HumanProfileCombo.Items)
            {
                if (item is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), profile, StringComparison.Ordinal))
                {
                    if (HumanProfileCombo.SelectedItem != cbi) HumanProfileCombo.SelectedItem = cbi;
                    break;
                }
            }
        }
        finally { _syncingHumanCombo = false; }
    }

    private async Task RunBulkActionAsync(string action, string label, object payload)
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLabel)) return;
        var res = await SendServerControlAsync(action, targets, false, 0, payload);
        var rErr = FormatRemoteErrorsSuffix(res);
        var spanTxt = FormatHumanSpanSuffix(res);
        if (res == null || !res.Ok) ShowToast($"⚠ [{scopeLabel}] {label}失敗：{res?.Error ?? "本機服務未連線"}{rErr}", 5);
        else if (res.DispatchedCount > 0) ShowToast($"⚡ [{scopeLabel}] {label}：已送出 {res.DispatchedCount} 隻{spanTxt}" + (res.FallbackCount > 0 ? $"（另有 {res.FallbackCount} 隻舊版需升級）" : "") + rErr, 5);
        else ShowToast($"⚠ [{scopeLabel}] 目前沒有已升級 7.0.165 的可遙控分頁（請先按「🖥 強刷 Chromium」升級）{rErr}", 5);
    }

    private async void HumanProfileCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_syncingHumanCombo || !IsLoaded) return;
        var p = (HumanProfileCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "natural";
        if (string.Equals(p, _humanProfile, StringComparison.Ordinal)) return;
        await SafeUiAsync(async () =>
        {
            if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
            if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return; }
            var url = $"http://127.0.0.1:{_port}/api/monitor/human-profile?tk={Uri.EscapeDataString(_token)}";
            var json = JsonSerializer.Serialize(new { profile = p });
            using var content = new StringContent(json, Encoding.UTF8, "application/json");
            using var resp = await _http.PostAsync(url, content, _cts.Token);
            var txt = await resp.Content.ReadAsStringAsync(_cts.Token);
            using var doc = JsonDocument.Parse(txt);
            if (doc.RootElement.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True)
            {
                _humanProfile = p;
                var lbl = p switch { "fast" => "⚡ 緊急快速", "stealth" => "🥷 深度防偵測", "off" => "🔓 關閉錯峰", _ => "🧑 標準擬人" };
                ShowToast($"🧠 全域跨機擬人節奏已切換為：{lbl}（桌面／網頁主控台共享）", 4.5);
            }
            else ShowToast("⚠ 切換全域擬人節奏失敗", 4.5);
        }, "切換擬人節奏");
    }

    private async void SyncSquadHumanBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var p = (HumanProfileCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? _humanProfile;
        var lbl = p switch { "fast" => "⚡緊急快速", "stealth" => "🥷深度防偵測", "off" => "🔓關閉錯峰", _ => "🧑標準擬人" };
        await RunBulkActionAsync("squad-human-profile", $"同步組隊擬人節奏 [{lbl}]", new { profile = p });
    }, "同步組隊擬人");

    private void SyncAutoPartyUi()
    {
        if (ApLeaderCombo == null || ApEnabledToggle == null) return;
        _syncingAutoPartyUi = true;
        try
        {
            var opts = new List<AutoPartyLeaderOption>
            {
                new() { Key = "auto", Display = "👑 自動偵測組隊隊長" }
            };
            var sorted = _latestChars
                .OrderBy(c => c.SquadRole == "leader" ? 0 : (c.PartyIsLeader ? 1 : 2))
                .ThenBy(c => c.Server, StringComparer.OrdinalIgnoreCase)
                .ThenBy(c => c.CharName, StringComparer.OrdinalIgnoreCase)
                .ToList();
            var seen = new HashSet<string>(StringComparer.Ordinal) { "auto" };
            foreach (var c in sorted)
            {
                var key = string.IsNullOrWhiteSpace(c.CharKey) ? c.TabId : c.CharKey;
                if (string.IsNullOrWhiteSpace(key) || !seen.Add(key)) continue;
                var srv = string.IsNullOrWhiteSpace(c.Server) ? "S2" : c.Server.ToUpperInvariant();
                var ptStr = c.InParty ? $"隊伍 {Math.Max(1, c.PartyCount)}/8" : (c.Online ? "單人" : "離線");
                var roleIco = c.SquadRole == "leader" ? "👑 " : "";
                opts.Add(new AutoPartyLeaderOption { Key = key, Display = $"[{srv}] {roleIco}{c.CharName} ({ptStr})" });
            }
            var curKey = string.IsNullOrWhiteSpace(_autoParty.LeaderCharKey) ? "auto" : _autoParty.LeaderCharKey;
            if (!seen.Contains(curKey))
            {
                var fallbackName = !string.IsNullOrWhiteSpace(_autoParty.ResolvedLeaderDisplay) ? _autoParty.ResolvedLeaderDisplay : curKey;
                opts.Add(new AutoPartyLeaderOption { Key = curKey, Display = $"👑 {fallbackName} (離線)" });
            }
            var sig = string.Join("|", opts.Select(o => o.Key + "=" + o.Display));
            if (!ApLeaderCombo.IsDropDownOpen)
            {
                if (sig != _apLeaderSig)
                {
                    _apLeaderSig = sig;
                    ApLeaderCombo.ItemsSource = opts;
                }
                var match = opts.FirstOrDefault(o => string.Equals(o.Key, curKey, StringComparison.Ordinal)) ?? opts[0];
                if (!Equals(ApLeaderCombo.SelectedItem, match)) ApLeaderCombo.SelectedItem = match;
            }

            if (ApEnabledToggle.IsChecked != _autoParty.Enabled) ApEnabledToggle.IsChecked = _autoParty.Enabled;
            ApEnabledToggle.Content = _autoParty.Enabled ? "🟢 自動找隊長組隊：開" : "🤝 沒組隊自動找隊長";
            if (ApPreferRecruitCheck != null && ApPreferRecruitCheck.IsChecked != _autoParty.PreferRecruit)
                ApPreferRecruitCheck.IsChecked = _autoParty.PreferRecruit;
            if (ApResumeAutoCheck != null && ApResumeAutoCheck.IsChecked != _autoParty.ResumeAutoAfterJoin)
                ApResumeAutoCheck.IsChecked = _autoParty.ResumeAutoAfterJoin;

            if (ApStatusText != null)
            {
                var stTxt = string.IsNullOrWhiteSpace(_autoParty.StatusText) ? (_autoParty.Enabled ? "🟢 監控中" : "⏸ 未啟用") : _autoParty.StatusText;
                ApStatusText.Text = stTxt;
                if (ApStatusBadge != null)
                {
                    if (_autoParty.Enabled && _autoParty.LeaderReady)
                    {
                        ApStatusBadge.Background = Fmt.BrushOf("#113128");
                        ApStatusBadge.BorderBrush = Fmt.BrushOf("#34D399");
                        ApStatusText.Foreground = Fmt.BrushOf("#A7F3D0");
                    }
                    else if (_autoParty.Enabled)
                    {
                        ApStatusBadge.Background = Fmt.BrushOf("#32230E");
                        ApStatusBadge.BorderBrush = Fmt.BrushOf("#F59E0B");
                        ApStatusText.Foreground = Fmt.BrushOf("#FDE68A");
                    }
                    else
                    {
                        ApStatusBadge.Background = Fmt.BrushOf("#152236");
                        ApStatusBadge.BorderBrush = Fmt.BrushOf("#2D4A75");
                        ApStatusText.Foreground = Fmt.BrushOf("#94A9C7");
                    }
                }
            }
        }
        finally
        {
            _syncingAutoPartyUi = false;
        }
    }

    private async Task<JsonDocument?> PostAutoPartyAsync(object payload)
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return null; }
        var url = $"http://127.0.0.1:{_port}/api/monitor/auto-party?tk={Uri.EscapeDataString(_token)}";
        var json = JsonSerializer.Serialize(payload);
        using var content = new StringContent(json, Encoding.UTF8, "application/json");
        using var resp = await _http.PostAsync(url, content, _cts.Token);
        var txt = await resp.Content.ReadAsStringAsync(_cts.Token);
        var doc = JsonDocument.Parse(txt);
        if (doc.RootElement.TryGetProperty("autoParty", out var apEl) && apEl.ValueKind == JsonValueKind.Object)
        {
            var parsed = JsonSerializer.Deserialize<MonitorAutoPartyState>(apEl.GetRawText(), JsonOpts);
            if (parsed != null)
            {
                _autoParty = parsed;
                SyncAutoPartyUi();
            }
        }
        return doc;
    }

    private object BuildAutoPartySavePayload(string action, List<string>? targets = null)
    {
        var leaderKey = (ApLeaderCombo?.SelectedItem as AutoPartyLeaderOption)?.Key ?? _autoParty.LeaderCharKey ?? "auto";
        var enabled = ApEnabledToggle?.IsChecked == true;
        var preferRecruit = ApPreferRecruitCheck?.IsChecked != false;
        var resumeAuto = ApResumeAutoCheck?.IsChecked != false;
        if (targets != null && targets.Count > 0)
            return new { action, enabled, leaderCharKey = leaderKey, preferRecruit, resumeAutoAfterJoin = resumeAuto, targets };
        return new { action, enabled, leaderCharKey = leaderKey, preferRecruit, resumeAutoAfterJoin = resumeAuto };
    }

    private async void ApLeaderCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_syncingAutoPartyUi || !IsLoaded || ApLeaderCombo?.SelectedItem == null) return;
        await SafeUiAsync(async () =>
        {
            using var doc = await PostAutoPartyAsync(BuildAutoPartySavePayload("save"));
            if (doc != null && doc.RootElement.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True)
            {
                var lbl = (ApLeaderCombo?.SelectedItem as AutoPartyLeaderOption)?.Display ?? "自動偵測";
                ShowToast($"👑 已設定自動組隊隊長：{lbl}", 3.5);
            }
        }, "設定自動組隊隊長");
    }

    private async void ApEnabledToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (_syncingAutoPartyUi || !IsLoaded) return;
        await SafeUiAsync(async () =>
        {
            var on = ApEnabledToggle?.IsChecked == true;
            using var doc = await PostAutoPartyAsync(BuildAutoPartySavePayload("save"));
            if (doc != null && doc.RootElement.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True)
                ShowToast(on ? $"🤝 已開啟「沒組隊自動找隊長」：{_autoParty.StatusText}" : "⏸ 已關閉自動找隊長組隊", 4.2);
            else
                ShowToast("⚠ 更新自動找隊開關失敗", 4);
        }, "切換自動組隊開關");
    }

    private async void ApOption_Changed(object sender, RoutedEventArgs e)
    {
        if (_syncingAutoPartyUi || !IsLoaded) return;
        await SafeUiAsync(async () =>
        {
            using var doc = await PostAutoPartyAsync(BuildAutoPartySavePayload("save"));
            if (doc != null && doc.RootElement.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True)
                ShowToast("⚙ 已儲存自動組隊選項", 2.5);
        }, "更新自動組隊選項");
    }

    private async void ApRunNowBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        List<string>? targetIds = null;
        var checkedChars = GetCheckedLiveChars();
        if (OnlyCheckedToggle?.IsChecked == true && checkedChars.Count == 0)
        {
            ShowToast("🔒 已開啟「僅對勾選做動」，請先勾選至少 1 個帳號（或取消此鎖定）", 4.5);
            return;
        }
        if (checkedChars.Count > 0)
        {
            targetIds = checkedChars.Select(c => c.TabId).Where(t => !string.IsNullOrWhiteSpace(t)).ToList();
        }
        using var doc = await PostAutoPartyAsync(BuildAutoPartySavePayload("run-now", targetIds));
        if (doc == null) return;
        var msg = "";
        if (doc.RootElement.TryGetProperty("run", out var runEl) && runEl.ValueKind == JsonValueKind.Object && runEl.TryGetProperty("msg", out var mEl))
            msg = mEl.GetString() ?? "";
        ShowToast(string.IsNullOrWhiteSpace(msg) ? $"🤝 已觸發立即找隊長組隊（{_autoParty.StatusText}）" : $"🤝 {msg}", 4.5);
    }, "立即找隊長組隊");

    private async void ApStopBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        using var doc = await PostAutoPartyAsync(new { action = "stop", disableAuto = true });
        if (doc != null && doc.RootElement.TryGetProperty("msg", out var mEl))
            ShowToast($"⏹ {mEl.GetString()}", 4);
        else
            ShowToast("⏹ 已停止所有自動找隊任務", 3.5);
    }, "停止自動找隊");

    private async Task<string?> FetchDebugBundleJsonAsync()
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) return null;
        try
        {
            var url = $"http://127.0.0.1:{_port}/api/monitor/debug-bundle?tk={Uri.EscapeDataString(_token)}";
            using var resp = await _http.GetAsync(url, _cts.Token);
            if (!resp.IsSuccessStatusCode) return null;
            return await resp.Content.ReadAsStringAsync(_cts.Token);
        }
        catch { return null; }
    }

    private async void CopyDebugBundleBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var json = await FetchDebugBundleJsonAsync();
        if (string.IsNullOrEmpty(json)) { ShowToast("⚠ 無法取得中樞除錯診斷包"); return; }
        try
        {
            Clipboard.SetText(json);
            ShowToast($"📋 已複製完整除錯診斷包（{Math.Round(json.Length / 1024.0, 1)} KB），可直接貼上分析！", 5);
        }
        catch (Exception ex) { ShowToast($"⚠ 複製失敗：{ex.Message}"); }
    }, "複製診斷包");

    private async void ExportDebugBundleBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var json = await FetchDebugBundleJsonAsync();
        if (string.IsNullOrEmpty(json)) { ShowToast("⚠ 無法取得中樞除錯診斷包"); return; }
        var dlg = new SaveFileDialog
        {
            Filter = "JSON 診斷包 (*.json)|*.json",
            FileName = $"EdisonDebugBundle_{DateTime.Now:yyyyMMdd_HHmmss}.json",
            Title = "匯出完整除錯診斷包"
        };
        if (dlg.ShowDialog() != true) return;
        try
        {
            File.WriteAllText(dlg.FileName, json, Encoding.UTF8);
            ShowToast($"💾 已匯出除錯包至 {Path.GetFileName(dlg.FileName)}");
        }
        catch (Exception ex) { ShowToast($"⚠ 匯出失敗：{ex.Message}"); }
    }, "匯出診斷包");

    private void OpenProjectDirBtn_Click(object sender, RoutedEventArgs e)
    {
        var dir = @"E:\edisonProject";
        if (Directory.Exists(dir)) Process.Start(new ProcessStartInfo("explorer.exe", dir) { UseShellExecute = true });
    }

    private void OpenBackupDirBtn_Click(object sender, RoutedEventArgs e)
    {
        var dir = Path.Combine(string.IsNullOrEmpty(_syncDir) ? @"E:\edisonProject\edison-local-sync" : _syncDir, "data", "backups");
        if (Directory.Exists(dir)) Process.Start(new ProcessStartInfo("explorer.exe", dir) { UseShellExecute = true });
        else ShowToast($"⚠ 找不到備份資料夾：{dir}");
    }

    private void CopyAlertsBtn_Click(object sender, RoutedEventArgs e)
    {
        var sb = new StringBuilder();
        foreach (var a in _alertRows) sb.AppendLine($"[{a.TimeText}] {a.LevelIcon} [{a.Category}] {a.CharName}：{a.Message}");
        try { Clipboard.SetText(sb.ToString()); ShowToast($"📋 已複製 {_alertRows.Count} 筆警報紀錄"); }
        catch { }
    }

    private void ClearAlertsBtn_Click(object sender, RoutedEventArgs e)
    {
        _alertRows.Clear();
        ShowToast("🧹 已清空事件與警報流水帳");
    }

    private void AutoRescueToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (IsLoaded) ShowToast(AutoRescueToggle.IsChecked == true ? "🚑 已開啟：分頁訊號中斷 > 60 秒自動 F5 救援" : "已關閉 60 秒斷線自動救援");
    }

    private void SoundAlertToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (IsLoaded) ShowToast(SoundAlertToggle.IsChecked == true ? "🔔 已開啟音效警報（死亡／PK／低血／斷線）" : "已關閉音效警報");
    }

    private void SearchBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        SearchPlaceholder.Visibility = string.IsNullOrEmpty(SearchBox.Text) ? Visibility.Visible : Visibility.Collapsed;
        RefreshGridView();
    }

    private void Filter_Changed(object sender, RoutedEventArgs e) { if (IsLoaded) RefreshGridView(); }
    private void SortCombo_SelectionChanged(object sender, SelectionChangedEventArgs e) { if (IsLoaded) RefreshGridView(); }

    private void CharGrid_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (CharGrid.SelectedItem is CharacterRowViewModel vm) { _selectedKey = vm.Key; UpdateDetailDrawer(vm); }
    }

    private void TopmostToggle_Changed(object sender, RoutedEventArgs e)
    {
        Topmost = TopmostToggle.IsChecked == true;
        ShowToast(Topmost ? "📌 已開啟視窗置頂" : "已取消視窗置頂");
    }

    private async void RefreshBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (_wsConnected && await SendWsJsonAsync("{\"type\":\"refresh\"}", _cts.Token)) { ShowToast("↻ 已即時重新整理"); return; }
        LoadSyncConfig();
        ShowToast(await TryHttpSnapshotAsync(_cts.Token) ? "↻ 已透過 HTTP 更新快照" : "⚠ 無法連線本機同步服務");
    }, "手動更新");

    private async void PruneOfflineBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (_wsConnected && await SendWsJsonAsync("{\"type\":\"prune-offline\"}", _cts.Token)) ShowToast("🧹 已清除離線／逾時角色");
        else ShowToast("⚠ 尚未連線至 WebSocket");
    }, "清除離線角色");

    private void StartServerBtn_Click(object sender, RoutedEventArgs e)
    {
        LoadSyncConfig();
        var syncDir = string.IsNullOrEmpty(_syncDir) ? @"E:\edisonProject\edison-local-sync" : _syncDir;
        var serverJs = Path.Combine(syncDir, "server.js");
        if (!File.Exists(serverJs)) { ShowToast($"⚠ 找不到 {serverJs}"); return; }
        try
        {
            Process.Start(new ProcessStartInfo { FileName = "node", Arguments = $"\"{serverJs}\"", WorkingDirectory = syncDir, UseShellExecute = false, CreateNoWindow = true });
            ShowToast("▶ 已於背景啟動本機同步服務，正在自動連線...");
        }
        catch (Exception ex) { ShowToast($"⚠ 啟動失敗：{ex.Message}"); }
    }

    private void CopyReportBtn_Click(object sender, RoutedEventArgs e)
    {
        var s = _latestSnapshot?.Summary ?? new MonitorSummary();
        var sb = new StringBuilder();
        sb.AppendLine($"【Edison 連線角色監控報表】{DateTime.Now:yyyy-MM-dd HH:mm:ss}");
        sb.AppendLine($"在線：{s.OnlineCount}/{s.TotalCount} ｜ 總金幣：{s.TotalGold:N0} ｜ 10分鐘獲取金幣：+{s.TotalGold10m:N0} (預估 {Fmt.Compact(s.TotalGoldPerHour)}/時) ｜ 10分經驗：+{Fmt.Compact(s.TotalExp10m)} ｜ AUTO：{s.AutoTotalCount} ｜ PK：{s.PkCount}");
        sb.AppendLine(new string('-', 96));
        foreach (var vm in _rows)
            sb.AppendLine($"[{vm.ServerBadge}] {vm.CharName} ({vm.ClassLevelText}) | {vm.StateBadge} | {vm.HpText} {vm.MpText} | 經驗 {vm.ExpPctText} ({vm.Exp10mText}) | 金幣 {vm.GoldExactText} | 10分金幣 {vm.Gold10mText} ({vm.GoldPerHourText}) | {vm.SquadRoleText} ({vm.SquadDetailText}) | {vm.AutoBadge}");
        try { Clipboard.SetText(sb.ToString()); ShowToast($"📋 已複製 {_rows.Count} 筆角色報表到剪貼簿"); }
        catch (Exception ex) { ShowToast($"⚠ 複製失敗：{ex.Message}"); }
    }

    private void ExportCsvBtn_Click(object sender, RoutedEventArgs e)
    {
        var dlg = new SaveFileDialog { Filter = "CSV 檔案 (*.csv)|*.csv", FileName = $"EdisonMonitor_{DateTime.Now:yyyyMMdd_HHmmss}.csv", Title = "匯出連線角色監控資料" };
        if (dlg.ShowDialog() != true) return;

        var sb = new StringBuilder();
        sb.AppendLine("時間,伺服器,角色名稱,職業,等級,狀態,地圖,X,Y,HP,MaxHP,HP%,MP,MaxMP,MP%,經驗%,10分經驗,持有金幣,10分鐘獲取金幣,預估時薪金幣,10分淨金幣,組隊角色,組隊頻道,組隊明細,阻斷診斷,AUTO狀態,AUTO明細,PK中,PK目標,負重%,腳本版本");
        var ts = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss");
        foreach (var vm in _rows)
        {
            var c = vm.Raw;
            sb.AppendLine(string.Join(",", new[]
            {
                Csv(ts), Csv(vm.ServerBadge), Csv(vm.CharName), Csv(c.ClassName), c.Level.ToString(),
                Csv(vm.StateBadge), Csv(c.MapName), c.X?.ToString() ?? "", c.Y?.ToString() ?? "",
                c.Hp?.ToString() ?? "", c.MaxHp?.ToString() ?? "", c.HpPct?.ToString() ?? "",
                c.Mp?.ToString() ?? "", c.MaxMp?.ToString() ?? "", c.MpPct?.ToString() ?? "",
                c.ExpPct.HasValue ? c.ExpPct.Value.ToString("0.000") : "", c.Exp10m.ToString(),
                c.Gold?.ToString() ?? "", c.Gold10m.ToString(), c.GoldPerHour.ToString(), c.GoldNet10m.ToString(),
                Csv(vm.SquadRoleText), c.SquadChannel.ToString(), Csv(vm.SquadDetailText), Csv(vm.SquadBlockerText),
                Csv(vm.AutoBadge), Csv(vm.AutoDetailText), c.PkEnabled ? "Y" : "N", Csv(c.PkTargetName),
                c.WeightPct.HasValue ? c.WeightPct.Value.ToString("0.0") : "", Csv(c.Ver)
            }));
        }
        try { File.WriteAllText(dlg.FileName, sb.ToString(), new UTF8Encoding(true)); ShowToast($"💾 已匯出 {_rows.Count} 筆至 {Path.GetFileName(dlg.FileName)}"); }
        catch (Exception ex) { ShowToast($"⚠ 匯出失敗：{ex.Message}"); }
    }

    private static string Csv(string? val)
    {
        if (string.IsNullOrEmpty(val)) return "";
        var safe = val;
        var first = safe[0];
        if (first == '=' || first == '+' || first == '-' || first == '@' || first == '\t' || first == '\r')
            safe = "'" + safe;
        if (safe.Contains(',') || safe.Contains('"') || safe.Contains('\n') || safe.Contains('\r'))
            return "\"" + safe.Replace("\"", "\"\"") + "\"";
        return safe;
    }
}
