using System.Collections.Concurrent;
using System.Collections.ObjectModel;
using System.Diagnostics;
using System.IO;
using System.Media;
using System.Net;
using System.Net.Http;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Win32;
using Shapes = System.Windows.Shapes;

namespace EdisonMonitor;

public partial class MainWindow : Window
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new FlexibleBoolConverter() }
    };

    private readonly ObservableCollection<CharacterRowViewModel> _rows = new();
    private readonly ObservableCollection<CharacterRowViewModel> _readinessRows = new();
    private readonly ObservableCollection<CharacterRowViewModel> _profitRows = new();
    private readonly ObservableCollection<SquadTraceRowViewModel> _traceRows = new();
    private readonly ObservableCollection<AlertEventItem> _alertRows = new();
    private readonly ObservableCollection<ChromiumTabRow> _browserTabRows = new();
    private readonly ObservableCollection<AutoLootDisplayRow> _lootRows = new();
    private readonly ObservableCollection<LoginAccountRowVm> _loginAccountRows = new();
    private readonly ObservableCollection<LoginEventRowVm> _loginEventRows = new();
    private LoginAccountsResponse? _loginMgrData;
    private string _loginEditingId = "";
    private bool _syncingLoginUi;
    private int _loginFetchInFlight;
    private long _loginDataGen;
    private int _loginFetchQueued;
    private DateTime _lastLoginAutoRefreshAt = DateTime.MinValue;
    private string _lastLoginRenderSig = "";
    private string _lastLoginEventsSig = "";
    private int _lastSavedLoginStaggerMs = 2500;
    private bool _loginTabDirty;
    private string _lastPetRenderSig = "";

    private string _lootScopeKey = "all";
    private bool _syncingLootUi;
    private string _lootLastSig = "";
    private string _lootLastScopeSig = "";
    private static readonly System.Text.RegularExpressions.Regex LootRareRegex = new(
        "魔法書|精靈水晶|技術書|黑暗精靈水晶|龍騎士書板|記憶水晶|對武器施法|對盔甲施法|防武卷|武器強化|盔甲強化|封印|頭盔|盔甲|斗篷|手套|長靴|靴子|盾牌|臂甲|戒指|項鍊|耳環|腰帶|徽章|符石|劍|匕首|弓|魔杖|斧|矛|爪|雙刀|鎖鏈劍|奇古獸|寶箱|傲慢|傳送符|古代|祝順|祝福",
        System.Text.RegularExpressions.RegexOptions.Compiled);

    private readonly Dictionary<string, CharacterRowViewModel> _rowByKey = new(StringComparer.Ordinal);
    private readonly HashSet<string> _checkedKeys = new(StringComparer.Ordinal);
    private readonly Dictionary<string, SquadTraceRowViewModel> _traceRowById = new(StringComparer.Ordinal);
    private readonly HashSet<string> _loggedRejectKeys = new(StringComparer.Ordinal);
    private readonly Dictionary<string, (bool dead, bool pk, bool stale, bool lowHp, bool lowGold)> _prevAlertState = new(StringComparer.Ordinal);
    private readonly Dictionary<string, DateTime> _lastSoundAt = new(StringComparer.Ordinal);
    private readonly Dictionary<string, DateTime> _lastRescueAt = new(StringComparer.Ordinal);
    private readonly List<SquadCmdTrace> _traces = new();
    private List<HuntBookmarkItem> _huntBookmarks = new();
    private List<HuntTeleportItem> _huntTeleports = new();
    private List<CustomLocationItem> _customLocations = new();
    private List<CustomLocationItem> _recentLocations = new();
    private List<GroupAutoPresetItem> _groupAutoPresets = new();
    private string _maDestSig = "";
    private string _maCustomSig = "";
    private string _maQuickSig = "";
    private string _maRecentSig = "";
    private string _maLastPickedMapName = "";
    private bool _syncingMaUi;
    private MonitorMoveAllState _moveAll = new();
    private MonitorHitReturnState _hitReturn = new();
    private bool _syncingHitReturnUi;
    private MonitorSustainedModeState _sustainedMode = new();
    private MonitorCharSpotsState _charSpots = new();
    private CharSpotManagerWindow? _spotManager;
    private bool _syncingCharSpotUi;
    private string _charSpotPlanSig = "";
    private string _spotTacCatalogSig = "";
    private string _spotTacChipsSig = "";
    private int? _spotTacSelectedMapId;
    private int _spotTacSelectedTpId;
    private int _spotTacSelectedToiFloor;
    private string _spotTacSelectedName = "";
    private JsonElement? _spotTacAutoCfg;
    private bool _syncingSustainedUi;
    private bool _maDiagOpen;
    private string _maDiagAutoOpenedMission = "";
    private string _maDiagSig = "";
    private MonitorFollowCharState _followChar = new();
    private string _fcTargetSig = "";
    private bool _fcDiagOpen;
    private string _fcDiagSig = "";
    private MonitorTreasureAlertsState _treasureAlerts = new();
    private bool _treasureHydrated;
    private bool _treasureListOpen;
    private string _lastTreasureTopId = "";
    private string _treasureBarSig = "";
    private DateTime _lastTreasureChimeUtc = DateTime.MinValue;
    private TreasureAlertItem? _topTreasureItem;
    private static readonly System.Text.RegularExpressions.Regex TownNameRegex = new(
        "說話之島|古魯丁|肯特|風木|妖精森林|銀騎士|奇岩|海音|亞丁|歐瑞|威頓|象牙塔村|沉默洞穴|村莊|主城|市集|安全",
        System.Text.RegularExpressions.RegexOptions.Compiled);
    private static readonly System.Text.RegularExpressions.Regex DungeonNameRegex = new(
        "地監|洞穴|墳場|地牢|地下|二樓|三樓|四樓|五樓|六樓|七樓|[0-9]+樓|[0-9]+F",
        System.Text.RegularExpressions.RegexOptions.Compiled);
    private Dictionary<string, object?>? _savedGroupNativeAutoPatch;
    private string _humanProfile = "natural";
    private MonitorHumanProfileState? _humanProfileState;
    private bool _syncingHumanCombo;
    private MonitorAutoPartyState _autoParty = new();
    private bool _syncingAutoPartyUi;
    private string _apLeaderSig = "";
    private FindSpottedEvent? _latestFindSpotted;
    private long _lastFindSpottedAtShown;
    private int _findSightingCount;
    private string _ghPresetSig = "";
    private bool _ghAutoModeUserPicked;
    private bool _syncingGhAutoMode;
    private bool _updatingHeaderCheck;

    private sealed class EdisonAuthHandler : DelegatingHandler
    {
        private readonly Func<string> _getToken;
        private readonly Func<bool> _reloadToken;
        public EdisonAuthHandler(HttpMessageHandler inner, Func<string> getToken, Func<bool> reloadToken) : base(inner)
        {
            _getToken = getToken;
            _reloadToken = reloadToken;
        }
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var tk = _getToken();
            if (string.IsNullOrEmpty(tk))
            {
                try { _reloadToken(); } catch { }
                tk = _getToken();
            }
            if (!string.IsNullOrEmpty(tk))
            {
                request.Headers.Remove("X-Edison-Token");
                request.Headers.TryAddWithoutValidation("X-Edison-Token", tk);
            }
            return base.SendAsync(request, cancellationToken);
        }
    }

    private HttpClient CreateLocalHttpClient(TimeSpan timeout) => new(new EdisonAuthHandler(new SocketsHttpHandler
    {
        UseProxy = false,
        AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate,
        ConnectTimeout = TimeSpan.FromSeconds(4),
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),
        PooledConnectionIdleTimeout = TimeSpan.FromSeconds(50),
        KeepAlivePingDelay = TimeSpan.FromSeconds(20),
        KeepAlivePingTimeout = TimeSpan.FromSeconds(5),
        KeepAlivePingPolicy = HttpKeepAlivePingPolicy.Always
    }, () => _token, LoadSyncConfig)) { Timeout = timeout };

    private readonly HttpClient _http;
    private readonly HttpClient _aiHttp;
    private readonly CancellationTokenSource _cts = new();
    private CancellationTokenSource? _activeAiReqCts;
    private int _aiStatusInFlight;
    private long _aiStateGen;
    private int _aiStatusPendingForceHydrate;
    private DateTime _aiStatusFailUntil = DateTime.MinValue;

    private MonitorAiStatusResponse? _aiState;
    private MonitorAiControlBrief? _aiSnapBrief;
    private bool _aiBusy;
    private string _aiSelectedRunId = "";
    private bool _aiConfigHydrated;
    private bool _syncingAiUi;
    private string _aiLastLiveSig = "";

    private const string DefaultReadyToast = "✅ 就緒 · 雙擊任一角色列可切換至對應 Chrome / Chromium 分頁，右鍵可執行單人遠端控制。";

    private volatile bool _isClosing;
    private volatile WebSocket? _ws;
    private readonly SemaphoreSlim _wsSendLock = new(1, 1);
    private readonly SemaphoreSlim _osActionLock = new(1, 1);

    private List<CharacterTelemetry> _rawLatestChars = new();
    private List<CharacterTelemetry> _latestChars = new();
    private AccountFilterConfig _accountFilter = new();
    private MonitorSnapshot? _latestSnapshot;
    private MonitorSummary _lastSummary = new();
    private int _lastAutoCnt, _lastIdleCnt, _lastTakeoverCnt, _lastPkCnt, _lastPathCnt, _lastDupCnt, _lastAlertCnt;
    private int _lastOpTotalCnt, _lastOpNormalCnt, _lastOpAbnormalCnt, _lastOpAutoStopCnt, _lastOpWrongMapCnt, _lastOpOfflineDeadCnt, _lastOpSpotAttentionCnt, _lastOpStandbyCnt;
    private HashSet<string> _lastOpAbnormalKeys = new(StringComparer.Ordinal);
    private List<string> _lastOpAbnormalDetails = new();
    private DeviceIpAuditState _latestDevIpAudit = new();
    private string _dismissedDevIpWarnSig = "";
    private string _lastDevIpAlertSig = "";
    private string _lastDevIpBannerRenderSig = "";
    private static readonly string[] VirtualProfileKeys =
    {
        "gtx1660", "rtx3060", "rtx4060", "rtx4070", "rtx3050m",
        "uhd770", "irisxe", "rx6600", "rx7600", "gtx1650",
        "rtx2060s", "rtx3060ti", "rtx3070", "rtx3080", "rtx4060ti",
        "rtx4070s", "rtx4070ti", "rtx4080", "rtx5060", "rtx5070",
        "rtx4050m", "rx6600xt", "rx6700xt", "rx7700xt", "rx7800xt",
        "arca750"
    };
    private bool _minimizedDirty;
    private bool _overviewTabDirty = true;
    private bool _aiTabDirty = true;
    private bool _lootTabDirty = true;
    private bool _bagTabDirty = true;
    private bool _petTabDirty = true;
    private bool _leaderTabDirty = true;
    private readonly ObservableCollection<BagCatalogRowVm> _bagRows = new();
    private readonly ObservableCollection<PetCatalogRowVm> _petRows = new();
    private readonly HashSet<int> _bagCheckedTids = new();
    private string _bagScopeTag = "all";
    private bool _bagScopeUpdating;
    private string _lastBagRenderSig = "";
    private string _hostFilterTag = "all";
    private bool _hostFilterUpdating;
    private bool _traceGridDirty = true;
    private bool _profitTabDirty = true;
    private bool _diagTabDirty = true;
    private bool _rowVmsDirty = true;
    private DateTime _lastCachePruneAt = DateTime.UtcNow;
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
    private string _lastCheckedAnchorKey = "";
    private bool _pendingShiftCheck;
    private string _activeTacTab = "spot";
    private string _activeMaSubTab = "custom";
    private string _selectedLeaderKey = "";
    private volatile string _token = "";
    private volatile int _port = 38945;
    private volatile string _syncDir = "";
    private volatile bool _wsConnected;
    private DispatcherTimer? _toastTimer;
    private DispatcherTimer? _rescueTimer;
    private DispatcherTimer? _radarTimer;
    private DispatcherTimer? _healthWatchdogTimer;
    private DateTime _lastUiErrNoticeAt = DateTime.MinValue;
    private readonly ObservableCollection<CmdKItemVm> _cmdKItems = new();
    private readonly ObservableCollection<AttackerBlacklistRowVm> _attackerBlRows = new();
    private MonitorAttackerBlacklistState _attackerBlacklist = new();
    private bool _attackerBlHydrated;
    private long _lastAttackerBlMaxAt;
    private string _radarMode = "3d"; // "3d" | "2d" | "hosts"
    private string _radarMapFilter = "all";
    private double _radarYaw = 0.62;
    private double _radarPitch = 0.68;
    private double _radarZoom = 1.0;
    private double _radarPhase;
    private bool _radarDragging;
    private bool _radarLasso;
    private bool _radarDragMoved;
    private Point _radarDrag0;
    private Point _radarDrag1;
    private bool _syncingRadarCombo;
    private string _lastRadarMapComboSig = "";
    private string _hoveredRadarTabId = "";
    private readonly List<(CharacterTelemetry Char, double Sx, double Sy, double R)> _radarProjectedNodes = new();

    public MainWindow()
    {
        _http = CreateLocalHttpClient(TimeSpan.FromSeconds(9));
        _aiHttp = CreateLocalHttpClient(Timeout.InfiniteTimeSpan);
        InitializeComponent();
        CharGrid.ItemsSource = _rows;
        ReadinessGrid.ItemsSource = _readinessRows;
        ProfitGrid.ItemsSource = _profitRows;
        TraceGrid.ItemsSource = _traceRows;
        AlertsGrid.ItemsSource = _alertRows;
        BrowserTabsGrid.ItemsSource = _browserTabRows;
        LootGrid.ItemsSource = _lootRows;
        LoginAccountsGrid.ItemsSource = _loginAccountRows;
        LoginEventsList.ItemsSource = _loginEventRows;
        CmdKListBox.ItemsSource = _cmdKItems;
        if (AttackerBlacklistGrid != null) AttackerBlacklistGrid.ItemsSource = _attackerBlRows;

        Loaded += MainWindow_Loaded;
        Closing += MainWindow_Closing;
        StateChanged += MainWindow_StateChanged;
        RefreshGroupHuntPresets();
        UpdateTacWorkbenchUi();
        SetMaSubTab("custom");
        UpdateSelectionScopeUi();
        var asmVer = typeof(MainWindow).Assembly.GetName().Version;
        if (FooterRightText != null && asmVer != null)
            FooterRightText.Text = $"Edison Tactical Command Console v{asmVer.Major}.{asmVer.Minor}.{asmVer.Build} · F1 快捷鍵 · Ctrl+K 指令 · Ctrl+1~9 選組 · Alt+N 內建AUTO · Alt+G 練功總控";
    }

    private void MainWindow_Loaded(object sender, RoutedEventArgs e)
    {
        RestoreRoster();
        LoadSelectionGroups();
        LoadSyncConfig();
        _rescueTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(5) };
        _rescueTimer.Tick += (_, _) => _ = CheckAutoRescueFrozenTabsAsync();
        _rescueTimer.Start();

        _healthWatchdogTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(5) };
        _healthWatchdogTimer.Tick += (_, _) => RunHealthWatchdogTick();
        _healthWatchdogTimer.Start();

        _ = Task.Run(() => RunConnectionLoopAsync(_cts.Token), _cts.Token);
        _ = LoadAiStatusAsync(forceHydrate: true);
    }

    private void RunHealthWatchdogTick()
    {
        if (_isClosing || !RosterExpired || _latestSnapshot == null) return;
        UpdateSelectionScopeUi();
        RefreshHostPillsBar(_latestSnapshot);
        RenderDiagClusterMatrix(_latestSnapshot);
    }

    public void NotifyRecoveredUiError(Exception ex)
    {
        if (_isClosing) return;
        var now = DateTime.UtcNow;
        if ((now - _lastUiErrNoticeAt).TotalSeconds < 12) return;
        _lastUiErrNoticeAt = now;
        var brief = ex.Message.Length > 120 ? ex.Message[..120] : ex.Message;
        try
        {
            ShowToast($"🛡 已攔截並自動復原 UI 例外（{ex.GetType().Name}）：{brief}", 5);
            AddAlertEvent("warn", "UI 容錯復原", ex.GetType().Name, brief);
            AppendSysOpsLog($"🛡 已攔截非致命 UI 例外並維持主控台運行：{ex.GetType().Name} - {brief}");
        }
        catch { }
    }

    private static bool TrySetClipboardText(string text)
    {
        for (int attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                Clipboard.SetDataObject(text, true);
                return true;
            }
            catch (System.Runtime.InteropServices.COMException) when (attempt < 2)
            {
                Thread.Sleep(35);
            }
            catch
            {
                return false;
            }
        }
        return false;
    }

    private void MainWindow_Closing(object? sender, System.ComponentModel.CancelEventArgs e)
    {
        _isClosing = true;
        _healthWatchdogTimer?.Stop();
        _rescueTimer?.Stop();
        _radarTimer?.Stop();
        _aiLivePollTimer?.Stop();
        _logTimer.Stop();
        _toastTimer?.Stop();
        var aiCts = Interlocked.Exchange(ref _activeAiReqCts, null);
        try { aiCts?.Cancel(); } catch { }
        try { _naPatchDebounceTimer?.Stop(); } catch { }
        try { _cts.Cancel(); } catch { }
        try { _ws?.Abort(); } catch { }
        try { _http.Dispose(); } catch { }
        try { _aiHttp.Dispose(); } catch { }
    }

    private bool _syncKeyCorrupt;

    private bool LoadSyncConfig()
    {
        _syncKeyCorrupt = false;
        var baseDir = AppContext.BaseDirectory;
        var parentDir = Directory.GetParent(baseDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar))?.FullName ?? "";
        var grandParentDir = string.IsNullOrEmpty(parentDir) ? "" : (Directory.GetParent(parentDir)?.FullName ?? "");

        var envDataDir = (Environment.GetEnvironmentVariable("EDISON_SYNC_DATA_DIR") ?? "").Trim();
        var candidates = new List<(string SyncDir, string KeyFile)>();
        if (!string.IsNullOrEmpty(envDataDir))
        {
            var envParent = Directory.GetParent(envDataDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar))?.FullName ?? envDataDir;
            candidates.Add((envParent, Path.Combine(envDataDir, "sync-key.json")));
        }
        foreach (var dir in new[]
        {
            Path.Combine(baseDir, "edison-local-sync"),
            string.IsNullOrEmpty(parentDir) ? "" : Path.Combine(parentDir, "edison-local-sync"),
            string.IsNullOrEmpty(grandParentDir) ? "" : Path.Combine(grandParentDir, "edison-local-sync"),
            @"E:\edisonProject\edison-local-sync"
        })
        {
            if (!string.IsNullOrEmpty(dir)) candidates.Add((dir, Path.Combine(dir, "data", "sync-key.json")));
        }

        foreach (var (dir, keyFile) in candidates)
        {
            if (File.Exists(Path.Combine(dir, "server.js")) && string.IsNullOrEmpty(_syncDir))
                _syncDir = dir;

            if (File.Exists(keyFile))
            {
                try
                {
                    var cfg = JsonSerializer.Deserialize<SyncKeyConfig>(File.ReadAllText(keyFile, Encoding.UTF8), JsonOpts);
                    if (cfg != null && !string.IsNullOrWhiteSpace(cfg.Token))
                    {
                        _token = cfg.Token.Trim();
                        _port = cfg.Port >= 1024 && cfg.Port <= 65535 ? cfg.Port : 38945;
                        _syncDir = dir;
                        _syncKeyCorrupt = false;
                        return true;
                    }
                    _syncKeyCorrupt = true;
                }
                catch
                {
                    _syncKeyCorrupt = true;
                }
                if (File.Exists(Path.Combine(dir, "server.js")))
                {
                    _syncDir = dir;
                    return false;
                }
            }
        }
        return false;
    }

    // =========================================================================
    // Real-Time WebSocket & HTTP Connection Engine
    // =========================================================================

    private const int MaxWsFrameBytes = 8 * 1024 * 1024;
    private double _lastWsFrameKb;
    private double _lastFullFrameKb;
    private bool _lastFrameWasDelta;
    private string _hostPillsSig = "";
    private long _wsPingSentTick;
    private int _wsRttMs;

    private async Task RunConnectionLoopAsync(CancellationToken ct)
    {
        int reconnectStreak = 0;
        var backoffMs = new[] { 350, 800, 1400, 2200, 3200 };
        while (!ct.IsCancellationRequested)
        {
            if (string.IsNullOrEmpty(_token) && !LoadSyncConfig())
            {
                SetConnectionState(false, _syncKeyCorrupt
                    ? "🔴 sync-key.json 損毀或格式錯誤（請檢查 data/backups 備份檔）"
                    : "🔴 找不到 sync-key.json（請先啟動本機同步服務）", showStartServer: !_syncKeyCorrupt);
                await SafeDelay(2000, ct).ConfigureAwait(false);
                continue;
            }

            var ws = new ClientWebSocket();
            using var session = CancellationTokenSource.CreateLinkedTokenSource(ct);
            try
            {
                var token = _token;
                ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(12);
                ws.Options.SetRequestHeader("X-Edison-Token", token);
                var uri = new Uri($"ws://127.0.0.1:{_port}/api/monitor/ws?delta=2");
                session.CancelAfter(TimeSpan.FromSeconds(5));
                await ws.ConnectAsync(uri, session.Token).ConfigureAwait(false);
                _ws = ws;
                _wsRttMs = 0;
                Interlocked.Exchange(ref _wsPingSentTick, 0);
                _inbox.BeginStream();
                await ReceiveMonitorFramesAsync(ws, session).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { break; }
            catch (Exception ex) when (ex is WebSocketException or OperationCanceledException or IOException
                or InvalidDataException or InvalidOperationException or HttpRequestException or JsonException)
            {
                // A fresh connection requests a full baseline after interrupted or invalid deltas.
            }
            finally
            {
                if (_wsConnected) reconnectStreak = 0;
                _wsConnected = false;
                _ws = null;
                session.Cancel();
                try { ws.Abort(); } catch { }
                await _wsSendLock.WaitAsync().ConfigureAwait(false);
                try { ws.Dispose(); } finally { _wsSendLock.Release(); }
            }
            if (ct.IsCancellationRequested) break;

            reconnectStreak = Math.Min(backoffMs.Length, reconnectStreak + 1);
            LoadSyncConfig();
            if (reconnectStreak == 1)
                SetConnectionState(false, $"🟠 本機服務重連中 (127.0.0.1:{_port})...", showStartServer: false);
            // A stalled snapshot download must not delay the next socket handshake.
            if (Volatile.Read(ref _httpSnapshotRunning) == 0)
                _ = PollFallbackAsync(reconnectStreak, ct);
            await SafeDelay(backoffMs[reconnectStreak - 1] + Random.Shared.Next(0, 260), ct).ConfigureAwait(false);
        }
    }

    private async Task ReceiveMonitorFramesAsync(WebSocket ws, CancellationTokenSource session)
    {
        // Pong and control events prove transport activity, but only a valid
        // roster can renew the deadline for operations on live characters.
        session.CancelAfter(TimeSpan.FromSeconds(8));
        var ct = session.Token;
        var buffer = new byte[32768];
        using var ms = new MemoryStream(131072);
        while (!ct.IsCancellationRequested && ws.State == WebSocketState.Open)
        {
            ms.SetLength(0);
            WebSocketReceiveResult result;
            do
            {
                result = await ws.ReceiveAsync(new ArraySegment<byte>(buffer), ct).ConfigureAwait(false);
                if (result.MessageType == WebSocketMessageType.Close) return;
                if (ms.Length + result.Count > MaxWsFrameBytes) return;
                ms.Write(buffer, 0, result.Count);
            } while (!result.EndOfMessage);

            if (result.MessageType != WebSocketMessageType.Text || ms.Length == 0) continue;
            if (!HandleIncomingMessage(new ReadOnlyMemory<byte>(ms.GetBuffer(), 0, (int)ms.Length))) continue;
            session.CancelAfter(TimeSpan.FromSeconds(24));
            if (_wsConnected) continue;
            _wsConnected = true;
            SetConnectionState(true, $"⚡ WebSocket 即時連線 (127.0.0.1:{_port})", showStartServer: false);
            _ = RunKeepalivePingLoopAsync(ws, ct);
        }
    }

    private async Task RunKeepalivePingLoopAsync(WebSocket ws, CancellationToken ct)
    {
        await SafeDelay(900, ct).ConfigureAwait(false);
        while (!ct.IsCancellationRequested && ReferenceEquals(ws, _ws))
        {
            if (!await SendWsJsonAsync("{\"type\":\"ping\"}", ct, ws).ConfigureAwait(false)) return;
            await SafeDelay(10000, ct).ConfigureAwait(false);
        }
    }

    private async Task<bool> SendWsJsonAsync(string json, CancellationToken ct, WebSocket? pingSocket = null)
    {
        var ws = pingSocket ?? _ws;
        if (!_wsConnected || ws == null) return false;
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromSeconds(4));
        bool acquired = false;
        try
        {
            await _wsSendLock.WaitAsync(deadline.Token).ConfigureAwait(false);
            acquired = true;
            if (!ReferenceEquals(ws, _ws) || ws.State != WebSocketState.Open) return false;
            if (pingSocket != null) Interlocked.Exchange(ref _wsPingSentTick, Environment.TickCount64);
            var bytes = Encoding.UTF8.GetBytes(json);
            await ws.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, deadline.Token).ConfigureAwait(false);
            return true;
        }
        catch
        {
            // A delayed sender can only tear down the connection it started on.
            try { ws.Abort(); } catch { }
            return false;
        }
        finally { if (acquired) _wsSendLock.Release(); }
    }

    private async Task PollFallbackAsync(int reconnectStreak, CancellationToken ct)
    {
        var version = _inbox.StreamVersion;
        var ok = await TryHttpSnapshotAsync(ct).ConfigureAwait(false);
        if (ct.IsCancellationRequested || _wsConnected || version != _inbox.StreamVersion) return;
        if (ok)
            SetConnectionState(false, $"🟠 HTTP 備援輪詢中 (127.0.0.1:{_port}) — 自動恢復 WS...", showStartServer: false);
        else if (reconnectStreak > 1)
            SetConnectionState(false, $"🔴 本機服務未回應 (127.0.0.1:{_port}) — 自動重連中...", showStartServer: true);
    }

    private async Task<HttpResponseMessage> AuthedGetAsync(string path, CancellationToken ct, HttpCompletionOption opt = HttpCompletionOption.ResponseContentRead, string? tokenOverride = null, int? portOverride = null)
    {
        var tk = tokenOverride ?? _token;
        var pt = portOverride ?? _port;
        using var req = new HttpRequestMessage(HttpMethod.Get, $"http://127.0.0.1:{pt}{path}");
        if (!string.IsNullOrEmpty(tk)) req.Headers.TryAddWithoutValidation("X-Edison-Token", tk);
        return await _http.SendAsync(req, opt, ct).ConfigureAwait(false);
    }

    private async Task<HttpResponseMessage> AuthedPostAsync(HttpClient client, string path, string jsonBody, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, $"http://127.0.0.1:{_port}{path}")
        {
            Content = new StringContent(jsonBody, Encoding.UTF8, "application/json")
        };
        if (!string.IsNullOrEmpty(_token)) req.Headers.TryAddWithoutValidation("X-Edison-Token", _token);
        return await client.SendAsync(req, ct).ConfigureAwait(false);
    }

    private async Task<bool> TryHttpSnapshotAsync(CancellationToken ct)
    {
        var version = _inbox.StreamVersion;
        var token = _token;
        var port = _port;
        if (_wsConnected || string.IsNullOrEmpty(token) || Interlocked.Exchange(ref _httpSnapshotRunning, 1) != 0) return false;
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(_http.Timeout);
        ct = deadline.Token;
        try
        {
            using var resp = await AuthedGetAsync("/api/monitor/snapshot", ct, HttpCompletionOption.ResponseHeadersRead, token, port).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode) return false;
            await using var stream = await resp.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
            var snap = await JsonSerializer.DeserializeAsync<MonitorSnapshot>(stream, JsonOpts, ct).ConfigureAwait(false);
            if (snap != null && port == _port && token == _token && !_wsConnected && _inbox.OfferHttp(snap, version))
            {
                QueueApplySnapshot();
                return true;
            }
        }
        catch (JsonException jex) { ReportJsonError("HTTP Snapshot", jex); }
        catch { }
        finally { Interlocked.Exchange(ref _httpSnapshotRunning, 0); }
        return false;
    }

    private async Task<MonitorControlResult?> SendServerControlAsync(
        string action,
        object targets,
        bool skipPk = true,
        int staggerMs = 400,
        object? payload = null)
    {
        if (RosterExpired) return ControlError("角色回報已逾時，請等候重新連線");
        if (targets is IEnumerable<string> ids)
        {
            var valid = ids.Where(t => !string.IsNullOrWhiteSpace(t)).Distinct(StringComparer.Ordinal).ToArray();
            if (valid.Length == 0) return ControlError("沒有可派送的分頁");
            targets = valid;
        }
        if (targets is null || targets is string tag && string.IsNullOrWhiteSpace(tag))
            return ControlError("未指定操作範圍");
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) return null;
        var reqBody = JsonSerializer.Serialize(new
        {
            action,
            targets,
            skipPk,
            staggerMs,
            payload = payload ?? new { }
        });
        return await SendControlRequestAsync(_http, () =>
        {
            var address = $"http://127.0.0.1:{_port}/api/monitor/control";
            var request = new HttpRequestMessage(HttpMethod.Post, address)
            {
                Content = new StringContent(reqBody, Encoding.UTF8, "application/json")
            };
            request.Headers.TryAddWithoutValidation("X-Edison-Token", _token);
            return request;
        }, () => LoadSyncConfig(), _cts.Token);
    }

    private int _snapshotDispatchQueued;
    private readonly ConcurrentQueue<MonitorControlAck> _pendingControlAcks = new();
    private readonly ConcurrentQueue<SquadCmdTrace> _pendingCmdTraces = new();
    private int _wsEventsDispatchQueued;

    private void QueueWsUiEventDrain()
    {
        if (_isClosing) return;
        if (Interlocked.CompareExchange(ref _wsEventsDispatchQueued, 1, 0) == 0)
        {
            _ = Dispatcher.BeginInvoke(System.Windows.Threading.DispatcherPriority.Background, () =>
            {
                Interlocked.Exchange(ref _wsEventsDispatchQueued, 0);
                if (_isClosing) return;
                try
                {
                    int ackCount = 0;
                    MonitorControlAck? lastAck = null;
                    while (ackCount < 80 && _pendingControlAcks.TryDequeue(out var ack))
                    {
                        ackCount++;
                        lastAck = ack;
                        if (ack.Action == "hot-update" && !string.IsNullOrWhiteSpace(ack.TabId) &&
                            !(ack.Detail ?? "").Contains("熱更新進行中", StringComparison.Ordinal))
                            _hotUpdatePending.Remove(ack.TabId);
                        var who = string.IsNullOrWhiteSpace(ack.CharName) ? (ack.TabId ?? "") : ack.CharName;
                        AddAlertEvent(ack.Ok ? "ok" : "warn", "遠端回執", who, ack.Detail ?? "");
                        if (ack.Action == "ai-exec" || ack.Action == "ai-exec-stop")
                            OnAiControlAck(ack);
                    }
                    if (lastAck != null)
                    {
                        var prefix = lastAck.Ok ? "✅" : "⚠";
                        var who = string.IsNullOrWhiteSpace(lastAck.CharName) ? (lastAck.TabId ?? "") : lastAck.CharName;
                        ShowToast(ackCount > 2
                            ? $"{prefix} 已收到 {ackCount} 筆回執（最新 [{who}] {lastAck.Detail}）"
                            : $"{prefix} [{who}] {lastAck.Detail}");
                    }
                    int traceCount = 0;
                    while (traceCount < 60 && _pendingCmdTraces.TryDequeue(out var tr))
                    {
                        traceCount++;
                        UpsertSquadTrace(tr);
                    }
                    if (!_pendingControlAcks.IsEmpty || !_pendingCmdTraces.IsEmpty)
                        QueueWsUiEventDrain();
                }
                catch (Exception ex)
                {
                    NotifyRecoveredUiError(ex);
                }
            });
        }
    }

    private void QueueApplySnapshot()
    {
        if (_isClosing) return;
        if (Interlocked.CompareExchange(ref _snapshotDispatchQueued, 1, 0) == 0)
        {
            _ = Dispatcher.BeginInvoke(System.Windows.Threading.DispatcherPriority.Background, () =>
            {
                Interlocked.Exchange(ref _snapshotDispatchQueued, 0);
                if (_isClosing) return;
                var latest = _inbox.Take();
                if (latest == null) return;
                try
                {
                    ApplySnapshot(latest);
                }
                catch (Exception ex)
                {
                    NotifyRecoveredUiError(ex);
                }
            });
        }
    }

    private static string? ExtractJsonTypeField(ReadOnlySpan<byte> utf8)
    {
        var reader = new Utf8JsonReader(utf8);
        if (!reader.Read() || reader.TokenType != JsonTokenType.StartObject) return null;
        while (reader.Read())
        {
            if (reader.TokenType == JsonTokenType.EndObject) return null;
            if (reader.TokenType == JsonTokenType.PropertyName)
            {
                var isType = reader.ValueTextEquals("type"u8);
                if (!reader.Read()) return null;
                if (isType) return reader.TokenType == JsonTokenType.String ? reader.GetString() : null;
                if (reader.TokenType is JsonTokenType.StartObject or JsonTokenType.StartArray)
                    reader.Skip();
            }
        }
        return null;
    }

    private bool HandleIncomingMessage(ReadOnlyMemory<byte> utf8Bytes)
    {
        try
        {
            var span = utf8Bytes.Span;
            var t = ExtractJsonTypeField(span);
            if (t != null)
            {
                if (t == "pong")
                {
                    var sentAt = Interlocked.Exchange(ref _wsPingSentTick, 0);
                    if (sentAt > 0)
                    {
                        var rtt = (int)Math.Clamp(Environment.TickCount64 - sentAt, 1, 9999);
                        _wsRttMs = rtt;
                        if (_wsConnected)
                            SetConnectionState(true, $"⚡ WebSocket 即時連線 (127.0.0.1:{_port} · {rtt}ms)", showStartServer: false);
                    }
                    return false;
                }
                if (t == "control-result") return false;
                if (t == "control-ack")
                {
                    var ack = JsonSerializer.Deserialize<MonitorControlAck>(span, JsonOpts);
                    if (ack != null)
                    {
                        _pendingControlAcks.Enqueue(ack);
                        QueueWsUiEventDrain();
                    }
                    return false;
                }
                if (t == "cmd-trace")
                {
                    var ev = JsonSerializer.Deserialize<SquadCmdTraceEvent>(span, JsonOpts);
                    if (ev?.Trace != null)
                    {
                        _pendingCmdTraces.Enqueue(ev.Trace);
                        QueueWsUiEventDrain();
                    }
                    return false;
                }
                if (t == "find-spotted")
                {
                    var ev = JsonSerializer.Deserialize<FindSpottedEvent>(span, JsonOpts);
                    if (ev != null)
                        _ = Dispatcher.BeginInvoke(() => HandleFindSpottedUi(ev, isLive: true));
                    return false;
                }
                if (t == "treasure-drop")
                {
                    var ev = JsonSerializer.Deserialize<TreasureDropWsEvent>(span, JsonOpts);
                    if (ev?.Drop != null)
                        _ = Dispatcher.BeginInvoke(() => HandleTreasureDropLive(ev.Drop));
                    return false;
                }
                if (t != "snapshot") return false;
            }
            var snap = JsonSerializer.Deserialize<MonitorSnapshot>(span, JsonOpts);
            if (snap == null || !snap.Ok || !_inbox.Offer(snap))
                throw new InvalidDataException("Invalid monitor snapshot or missing delta baseline.");
            var kb = Math.Round(span.Length / 1024.0, 1);
            _lastWsFrameKb = kb;
            _lastFrameWasDelta = snap.Delta;
            if (!snap.Delta && kb > 0) _lastFullFrameKb = kb;
            QueueApplySnapshot();
            return true;
        }
        catch (JsonException jex) { ReportJsonError("WS Message", jex); throw; }
    }

    private void SetConnectionState(bool connected, string message, bool showStartServer)
    {
        if (_isClosing) return;
        _ = Dispatcher.BeginInvoke(() =>
        {
            if (_isClosing || connected != _wsConnected) return;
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

    private void MainWindow_StateChanged(object? sender, EventArgs e)
    {
        if (WindowState == WindowState.Minimized)
        {
            _radarTimer?.Stop();
            return;
        }
        SyncRadarTimerState();
        if (!_minimizedDirty || _latestSnapshot == null) return;
        _minimizedDirty = false;
        RefreshGlobalHeader(_latestSnapshot);
        FlushActiveTabUi();
    }

    private void PruneTransientCachesIfNeeded()
    {
        var now = DateTime.UtcNow;
        if ((now - _lastCachePruneAt).TotalSeconds < 60 && _prevAlertState.Count <= 200 && _lastSoundAt.Count <= 200 && _lastRescueAt.Count <= 200)
            return;
        _lastCachePruneAt = now;
        var liveKeys = new HashSet<string>(_rawLatestChars.Select(KeyOf).Where(k => !string.IsNullOrEmpty(k)), StringComparer.Ordinal);
        foreach (var k in _prevAlertState.Keys.Where(k => !liveKeys.Contains(k)).ToList())
            _prevAlertState.Remove(k);
        foreach (var kv in _lastSoundAt.Where(kv => (now - kv.Value).TotalMinutes > 10).ToList())
            _lastSoundAt.Remove(kv.Key);
        foreach (var kv in _lastRescueAt.Where(kv => (now - kv.Value).TotalMinutes > 15).ToList())
            _lastRescueAt.Remove(kv.Key);
    }

    private void RefreshGlobalHeader(MonitorSnapshot snap)
    {
        UpdateAccountSettingsBtnUi();
        var ver = string.IsNullOrWhiteSpace(snap.ServerVersion) ? "—" : snap.ServerVersion;
        var wsInfo = snap.ServerStats != null ? $" · WS {snap.ServerStats.WsSquadTotal}頁" : "";
        var ipInfo = !string.IsNullOrWhiteSpace(snap.ServerStats?.NodePublicIp) ? $" · IP {snap.ServerStats.NodePublicIp}" : "";
        MetaText.Text = $"腳本 {ver}{wsInfo}{ipInfo} · 更新 {DateTime.Now:HH:mm:ss}";

        if (DeltaPerfBadge != null && DeltaPerfText != null && _lastWsFrameKb > 0)
        {
            var elLag = snap.ServerStats?.Stability?.ElLagMs ?? 0;
            var saveSeg = (_lastFrameWasDelta && _lastFullFrameKb > _lastWsFrameKb && _lastFullFrameKb > 20)
                ? $" · {Math.Max(0, Math.Min(99, (int)Math.Round(100.0 * (1.0 - _lastWsFrameKb / _lastFullFrameKb))))}%↓"
                : "";
            DeltaPerfText.Text = $"{(_lastFrameWasDelta ? "⚡ Delta" : "📦 Full")} {_lastWsFrameKb:0.0}KB{saveSeg} · EL {elLag}ms";
            DeltaPerfBadge.ToolTip = $"增量快照引擎運行中\n目前封包：{_lastWsFrameKb:0.1} KB（完整基準：{_lastFullFrameKb:0.1} KB）\n中樞事件迴圈延遲：{elLag} ms · RSS：{snap.ServerStats?.RssMb:0.1} MB";
            DeltaPerfBadge.Visibility = Visibility.Visible;
        }

        RefreshHostPillsBar(snap);
        SyncHumanProfileComboUi(_humanProfile);
        SyncHumanHealthBadgeUi(_humanProfileState);
        if (_paceWindow is { IsVisible: true } && Environment.TickCount64 >= _nextPaceRefresh)
        {
            _nextPaceRefresh = Environment.TickCount64 + 1800;
            _paceWindow.ApplyState(_humanProfileState, false);
        }
        SyncCharSpotsUi();
        RefreshSpotTacUi();
        SyncAutoReviveUi(snap.AutoRevive);
        RefreshTreasureBar();

        if (QuickReviveHeaderBtn != null)
        {
            var deadCnt = _latestChars.Count(c => c.InWorld && (c.Dead || (c.Hp.HasValue && c.MaxHp.HasValue && c.MaxHp.Value > 0 && c.Hp.Value <= 0)));
            QuickReviveHeaderBtn.Content = deadCnt > 0 ? $"💫 復活 ({deadCnt})" : "💫 復活";
        }

        var allLootTotal = _latestChars.Sum(c => Math.Max(0, c.AutoLootCount));
        if (LootTabItem != null)
        {
            var hdr = allLootTotal > 0 ? $"📦 戰利品 ({allLootTotal:N0})" : "📦 戰利品";
            if (!Equals(LootTabItem.Header, hdr)) LootTabItem.Header = hdr;
        }
    }

    private static string DescribeRemoteHost(RemoteNodeSummary n)
    {
        var rtt = n.RttAvgMs > 0 ? n.RttAvgMs : n.RttMs;
        var ip = !string.IsNullOrWhiteSpace(n.PublicIp) ? n.PublicIp : n.Host;
        return $"☁ {n.Label} | {(n.Connected ? "在線" : (n.Reconnecting ? "重連中" : "離線"))} ({n.Transport})\n" +
               $"角色：{n.CharCount} 隻 · 延遲：{(rtt > 0 ? rtt + "ms" : "—")} · 橋接快照：{n.LastSnapKb:0.0} KB\n" +
               $"重連次數 WS:{n.WsReconnects} / SSH:{n.SshReconnects} · IP：{ip}\n" +
               (string.IsNullOrWhiteSpace(n.LastError) ? "" : $"最近訊息：{n.LastError}\n") +
               "👉 左鍵篩選此主機 · 右鍵可測速／重連 WS／重啟 SSH 通道";
    }

    private void RefreshHostPillsBar(MonitorSnapshot snap)
    {
        if (HostPillsPanel == null) return;
        var rNodes = snap.ServerStats?.RemoteNodes ?? new List<RemoteNodeSummary>();
        var localCnt = _latestChars.Count(c => string.IsNullOrWhiteSpace(c.RemoteNodeId));
        var expired = RosterExpired;
        var anyUnhealthy = !expired && rNodes.Any(n => !n.Connected || n.Quality == "degraded");
        var sig = $"L:{localCnt}:{expired}:{snap.ServerStats?.NodePublicIp}|H:{_hostFilterTag}|" +
                  string.Join("|", rNodes.Select(n =>
                  {
                      var rtt = n.RttAvgMs > 0 ? n.RttAvgMs : n.RttMs;
                      var rttBucket = rtt > 0 ? (rtt + 7) / 15 : 0;
                      return $"{n.Id}:{n.Label}:{(n.Connected ? 2 : (n.Reconnecting ? 1 : 0))}:{n.Quality}:{n.Transport}:{n.CharCount}:{rttBucket}";
                  }));
        if (sig == _hostPillsSig) return;
        _hostPillsSig = sig;

        HostPillsPanel.Children.Clear();

        void AddHostPill(string tag, string label, string sub, string dotColor, string bgHex, string bdHex, string fgHex, string tip, string? remoteNodeId)
        {
            var isSelected = string.Equals(_hostFilterTag, tag, StringComparison.OrdinalIgnoreCase);
            var pill = new Border
            {
                Background = Fmt.BrushOf(isSelected ? "#102C32" : bgHex),
                BorderBrush = Fmt.BrushOf(isSelected ? "#2DD4BF" : bdHex),
                BorderThickness = new Thickness(isSelected ? 1.3 : 1),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(7, 1.5, 7, 1.5),
                Margin = new Thickness(0, 0, 4, 0),
                Cursor = Cursors.Hand,
                ToolTip = tip
            };
            var sp = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            sp.Children.Add(new Border
            {
                Width = 6, Height = 6, CornerRadius = new CornerRadius(3),
                Background = Fmt.BrushOf(dotColor), Margin = new Thickness(0, 0, 4, 0), VerticalAlignment = VerticalAlignment.Center
            });
            sp.Children.Add(new TextBlock
            {
                Text = label, FontSize = 10.5, FontWeight = FontWeights.SemiBold,
                Foreground = Fmt.BrushOf(isSelected ? "#F8FAFC" : fgHex), VerticalAlignment = VerticalAlignment.Center
            });
            if (!string.IsNullOrEmpty(sub))
            {
                sp.Children.Add(new TextBlock
                {
                    Text = " " + sub, FontSize = 9.8, Foreground = Fmt.BrushOf(isSelected ? "#99F6E4" : "#8E9DB5"),
                    VerticalAlignment = VerticalAlignment.Center
                });
            }
            pill.Child = sp;
            pill.MouseLeftButtonUp += (_, _) =>
            {
                _hostFilterTag = string.Equals(_hostFilterTag, tag, StringComparison.OrdinalIgnoreCase) ? "all" : tag;
                if (MainTabs != null && OverviewTabItem != null && !ReferenceEquals(MainTabs.SelectedItem, OverviewTabItem))
                    MainTabs.SelectedItem = OverviewTabItem;
                _hostPillsSig = "";
                RefreshHostPillsBar(_latestSnapshot ?? snap);
                RefreshGridView();
                ShowToast(_hostFilterTag == "all" ? "🌐 已恢復顯示全部主機" : $"🛰 已篩選主機：{label}", 2.5);
            };
            if (!string.IsNullOrWhiteSpace(remoteNodeId))
            {
                var nid = remoteNodeId;
                // Snapshot size and diagnostics vary on most frames. Refresh
                // these on demand without recreating every host's context menu.
                pill.ToolTipOpening += (_, _) =>
                {
                    var live = _latestSnapshot?.ServerStats?.RemoteNodes?.FirstOrDefault(n => n.Id == nid);
                    if (!RosterExpired && live != null) pill.ToolTip = DescribeRemoteHost(live);
                };
                var cm = new ContextMenu { Style = (Style)FindResource("DarkMenu") };
                var mFilter = new MenuItem { Header = $"🔍 篩選「{label}」帳號", Style = (Style)FindResource("DarkMenuItem") };
                mFilter.Click += (_, _) =>
                {
                    _hostFilterTag = tag;
                    _hostPillsSig = "";
                    RefreshHostPillsBar(_latestSnapshot ?? snap);
                    RefreshGridView();
                };
                var mPing = new MenuItem { Header = $"📡 立即測速探測「{label}」", Style = (Style)FindResource("DarkMenuItem") };
                mPing.Click += async (_, _) => await SafeUiAsync(() => RunSystemActionAsync("ping-nodes", nid), "探測主機延遲");
                var mWs = new MenuItem { Header = $"🔄 重連「{label}」WebSocket", Style = (Style)FindResource("DarkMenuItem") };
                mWs.Click += async (_, _) => await SafeUiAsync(() => RunSystemActionAsync("reconnect-node", nid, restartSsh: false), "重連主機 WS");
                var mSsh = new MenuItem { Header = $"🔌 重啟「{label}」SSH 通道＋WS", Style = (Style)FindResource("DarkMenuItem") };
                mSsh.Click += async (_, _) => await SafeUiAsync(() => RunSystemActionAsync("reconnect-node", nid, restartSsh: true), "重啟主機 SSH 通道");
                cm.Items.Add(mFilter);
                cm.Items.Add(new Separator { Style = (Style)FindResource("DarkMenuSep") });
                cm.Items.Add(mPing);
                cm.Items.Add(mWs);
                cm.Items.Add(mSsh);
                pill.ContextMenu = cm;
            }
            HostPillsPanel.Children.Add(pill);
        }

        var localIp = snap.ServerStats?.NodePublicIp ?? "";
        const string staleTip = "本機主控超過 30 秒未收到角色快照，主機及角色狀態待確認。";
        if (expired)
            AddHostPill("local", "本機", "逾時", "#FB923C", "#21150B", "#693E16", "#FED7AA", staleTip, null);
        else
            AddHostPill("local", "本機", $"{localCnt}", "#10B981", "#0D1A17", "#1C4538", "#A7F3D0",
                $"本機主控節點 · {localCnt} 隻角色" + (string.IsNullOrWhiteSpace(localIp) ? "" : $" · 出口IP {localIp}") + "\n左鍵點擊可篩選僅看本機角色", null);

        foreach (var n in rNodes)
        {
            var shortLabel = n.Label.Length > 7 ? n.Label[..7] : n.Label;
            if (expired)
            {
                AddHostPill("node:" + n.Id, shortLabel, "待確認", "#FB923C", "#21150B", "#693E16", "#FED7AA", staleTip, n.Id);
                continue;
            }
            var rtt = n.RttAvgMs > 0 ? n.RttAvgMs : n.RttMs;
            var rttTxt = n.Connected && rtt > 0 ? $"·{rtt}ms" : "";
            var trTxt = n.Connected && n.Transport == "http" ? " H" : "";
            var sub = n.Connected ? $"{n.CharCount}隻{rttTxt}{trTxt}" : (n.Reconnecting ? $"重連·{n.CharCount}" : "離線");
            var (dot, bg, bd, fg) = n.Connected
                ? (n.Quality == "degraded" ? ("#F59E0B", "#1F170B", "#5C4016", "#FDE68A") : ("#2DD4BF", "#0D171F", "#1D3849", "#CBD5E1"))
                : (n.Reconnecting ? ("#FB923C", "#21150B", "#693E16", "#FED7AA") : ("#FB7185", "#220F15", "#61202F", "#FECDD3"));
            AddHostPill("node:" + n.Id, shortLabel, sub, dot, bg, bd, fg, DescribeRemoteHost(n), n.Id);
        }

        if (HeaderHealHostsBtn != null)
        {
            HeaderHealHostsBtn.Style = (Style)FindResource(anyUnhealthy ? "GoldBtn" : "DarkBtn");
            HeaderHealHostsBtn.Content = anyUnhealthy ? "🔄 修復(!)" : "🔄 修復";
            HeaderHealHostsBtn.ToolTip = anyUnhealthy ? "偵測到異常遠端主機，點擊立即重啟 SSH 通道＋WS" : "一鍵重啟異常遠端主機 SSH 通道＋WS";
        }
    }

    private async void HeaderPingHostsBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => RunSystemActionAsync("ping-nodes"), "探測全主機延遲");

    private async void HeaderHealHostsBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => RunSystemActionAsync("reconnect-node", null, restartSsh: true, onlyUnhealthy: true), "修復異常遠端主機");

    private async void QuickStopAllAutoBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(async () =>
        {
            await RunBulkActionAsync("game-auto", "停遊戲 AUTO", new { on = false });
            await RunBulkActionAsync("edison-auto", "停修改器 AUTO", new { on = false });
        }, "全停 AUTO");

    private void RefreshOverviewTab()
    {
        _overviewTabDirty = false;
        var s = _lastSummary;
        KpiOnlineVal.Text = $"{s.OnlineCount} / {s.TotalCount}";
        KpiOnlineSub.Text = $"世界內 {s.InWorldCount} · 死亡 {s.DeadCount} · 警示 {s.AlertCount}";
        KpiGoldVal.Text = Fmt.Exact(s.TotalGold);
        KpiGoldSub.Text = $"簡寫 {Fmt.Compact(s.TotalGold)}";
        KpiGold10mVal.Text = $"+{s.TotalGold10m:N0}";
        KpiGold10mSub.Text = $"預估 {Fmt.Compact(s.TotalGoldPerHour)} / 時";
        var net10 = s.TotalGoldNet10m;
        var netHr = s.TotalGoldNetPerHour != 0 || net10 == 0 ? s.TotalGoldNetPerHour : net10 * 6;
        if (KpiGoldNet10mVal != null)
        {
            KpiGoldNet10mVal.Text = Fmt.Exact(net10, signed: true);
            KpiGoldNet10mVal.Foreground = Fmt.BrushOf(net10 > 0 ? "#34D399" : (net10 < 0 ? "#FF6B7A" : "#94A9C7"));
        }
        if (KpiGoldNetHrSub != null)
        {
            KpiGoldNetHrSub.Text = $"預估 {Fmt.Compact(netHr, signed: true)} / 時";
            KpiGoldNetHrSub.Foreground = Fmt.BrushOf(netHr > 0 ? "#6EE7B7" : (netHr < 0 ? "#FDA4AF" : "#94A9C7"));
        }
        if (KpiGoldNetTrendPill != null)
        {
            KpiGoldNetTrendPill.Text = net10 > 0 ? "▲ 淨賺" : (net10 < 0 ? "▼ 淨虧" : "● 持平");
            KpiGoldNetTrendPill.Foreground = Fmt.BrushOf(net10 > 0 ? "#34D399" : (net10 < 0 ? "#FF6B7A" : "#8DA2C0"));
        }
        if (KpiGoldNetAccent != null)
            KpiGoldNetAccent.Background = Fmt.BrushOf(net10 < 0 ? "#F43F5E" : "#34D399");
        if (KpiCardGoldNet != null)
            KpiCardGoldNet.Background = Fmt.BrushOf(net10 < 0 ? "#1C0F14" : "#0D1815");
        KpiExp10mVal.Text = $"+{Fmt.Compact(s.TotalExp10m)}";
        KpiExp10mSub.Text = $"10分擊殺 {s.TotalKills10m:N0} 隻";
        KpiAutoVal.Text = $"AUTO {s.AutoTotalCount}";
        KpiAutoSub.Text = $"遊戲 {s.AutoGameCount} · 修改器 {s.AutoEdisonCount} · 路徑 {_lastPathCnt} · PK {s.PkCount}";

        FilterAll.Content = $"全部 ({_latestChars.Count})";
        FilterAuto.Content = $"掛機 ({_lastAutoCnt})";
        if (FilterIdle != null)
        {
            FilterIdle.Content = $"未掛 ({_lastIdleCnt})";
            FilterIdle.Foreground = _lastIdleCnt > 0 ? Fmt.BrushOf("#FCD34D") : Fmt.BrushOf("#B8C4D8");
        }
        if (FilterTakeover != null)
        {
            FilterTakeover.Content = $"🖐 接管 ({_lastTakeoverCnt})";
            FilterTakeover.Foreground = _lastTakeoverCnt > 0 ? Fmt.BrushOf("#FBBF24") : Fmt.BrushOf("#B8C4D8");
        }
        RefreshOperationalStatusUi();
        FilterPk.Content = $"PK ({_lastPkCnt})";
        FilterPath.Content = $"路徑 ({_lastPathCnt})";
        if (FilterDup != null)
        {
            FilterDup.Content = $"超標 ({_lastDupCnt})";
            FilterDup.Foreground = _lastDupCnt > 0 ? Fmt.BrushOf("#FB7185") : Fmt.BrushOf("#B8C4D8");
        }
        FilterAlert.Content = $"警示 ({_lastAlertCnt})";

        RefreshDevIpWarnBanner();
        SyncAutoPartyUi();
        RefreshFollowCharUi();
        RefreshGroupHuntPresets();
        RefreshMoveAllUi();
        RefreshMoveAllDiagUi();
        SyncHitReturnUi();
        SyncSustainedModeUi();
        RefreshTacTabIndicators();
        RefreshKpiCardHighlights();
        RenderKpiSparklines();
        RefreshGridView();
    }

    private void FlushActiveTabUi()
    {
        if (_isClosing || WindowState == WindowState.Minimized) return;
        try
        {
            FlushActiveTabUiCore();
        }
        catch (Exception ex)
        {
            NotifyRecoveredUiError(ex);
        }
    }

    private void FlushActiveTabUiCore()
    {
        if (WindowState == WindowState.Minimized) return;
        var sel = MainTabs?.SelectedItem;
        if (ReferenceEquals(sel, OverviewTabItem))
        {
            if (_overviewTabDirty) RefreshOverviewTab();
        }
        else if (ReferenceEquals(sel, AnalyticsTabItem))
        {
            if (_analyticsTabDirty) RenderAnalyticsDashboard(force: false);
        }
        else if (ReferenceEquals(sel, TacticalRadarTabItem))
        {
            SyncRadarMapFilterCombo();
            RenderTacticalRadar();
        }
        else if (ReferenceEquals(sel, AiControlTabItem))
        {
            if (_aiTabDirty)
            {
                _aiTabDirty = false;
                UpdateAiStatusBadge();
                RefreshAiLiveLog();
                UpdateSelectionScopeUi();
            }
            if ((DateTime.UtcNow - _lastAiAutoRefreshAt).TotalSeconds >= 5.5)
            {
                _lastAiAutoRefreshAt = DateTime.UtcNow;
                _ = LoadAiStatusAsync(forceHydrate: false, bypassCooldown: false);
            }
        }
        else if (ReferenceEquals(sel, AutoLoginTabItem))
        {
            if (_loginTabDirty && (DateTime.UtcNow - _lastLoginAutoRefreshAt).TotalSeconds >= 2.4)
            {
                _loginTabDirty = false;
                _lastLoginAutoRefreshAt = DateTime.UtcNow;
                _ = LoadLoginAccountsAsync(silent: true);
            }
        }
        else if (ReferenceEquals(sel, LootTabItem))
        {
            if (_lootTabDirty)
            {
                _lootTabDirty = false;
                RefreshAutoLootTab();
            }
        }
        else if (ReferenceEquals(sel, NativeAutoTabItem))
        {
            if (_nativeAutoTabDirty)
            {
                _nativeAutoTabDirty = false;
                RefreshNativeAutoTab();
            }
        }
        else if (ReferenceEquals(sel, BagSettingsTabItem))
        {
            if (_bagTabDirty)
            {
                _bagTabDirty = false;
                RefreshBagSettingsTab(forceRebuild: false);
            }
        }
        else if (ReferenceEquals(sel, PetSettingsTabItem))
        {
            if (_petTabDirty)
            {
                _petTabDirty = false;
                RefreshPetSettingsTab();
            }
        }
        else if (ReferenceEquals(sel, LeaderDeckTabItem))
        {
            if (_leaderTabDirty)
            {
                _leaderTabDirty = false;
                RefreshLeaderDeckAndReadiness();
            }
            if (_traceGridDirty)
            {
                _traceGridDirty = false;
                RebuildTraceGrid();
            }
        }
        else if (ReferenceEquals(sel, ProfitAlertsTabItem))
        {
            if (_profitTabDirty)
            {
                _profitTabDirty = false;
                RefreshProfitLeaderboard(_lastSummary.TotalGold10m);
                RenderProfitMiniBarChart();
            }
        }
        else if (ReferenceEquals(sel, DiagnosticsTabItem))
        {
            if (_diagTabDirty && _latestSnapshot != null)
            {
                _diagTabDirty = false;
                RefreshDiagnosticsTab(_latestSnapshot);
            }
        }
    }

    private void ApplySnapshot(MonitorSnapshot snap)
    {
        _latestSnapshot = snap;
        _lastRosterTick = snap.ReceivedTick;
        // An authoritative empty roster clears control targets, including during HTTP fallback.
        _rawLatestChars = snap.Characters ?? new List<CharacterTelemetry>();
        if (snap.AccountFilter != null) _accountFilter = snap.AccountFilter;
        _latestChars = FilterVisibleChars(_rawLatestChars);
        _latestDevIpAudit = BuildClientDeviceIpAudit(_latestChars, snap.DeviceIpAudit);

        // Single-pass aggregation across visible characters
        int onlineCnt = 0, inWorldCnt = 0, autoEdisonCnt = 0, autoGameCnt = 0, autoCnt = 0, idleCnt = 0, takeoverCnt = 0, pkCnt = 0, deadCnt = 0, dupCnt = 0, alertCnt = 0, pathCnt = 0;
        long sumGold = 0, sumGold10m = 0, sumGoldHr = 0, sumGoldNet10m = 0, sumGoldNetHr = 0, sumGoldNetSess = 0, sumExp10m = 0, sumKills10m = 0;
        foreach (var c in _latestChars)
        {
            var connected = c.Online && !c.Stale && !c.Reconnecting;
            if (connected) onlineCnt++;
            if (connected && c.InWorld) inWorldCnt++;
            if (c.HasLiveState && c.EdisonAutoOn) autoEdisonCnt++;
            if (c.HasLiveState && c.GameAutoOn) autoGameCnt++;
            if (c.HasLiveState && (c.EdisonAutoOn || c.GameAutoOn)) autoCnt++;
            if (IsCharOnlineIdle(c)) idleCnt++;
            if (c.HasLiveState && c.ManualTakeover) takeoverCnt++;
            if (c.HasLiveState && c.PkEnabled) pkCnt++;
            if (connected && c.IsEffectivelyDead) deadCnt++;
            if (IsCharDupWarn(c)) dupCnt++;
            if (c.HasRosterAlert) alertCnt++;
            if (c.HasLiveState && !string.IsNullOrWhiteSpace(c.PathHuntStage) && c.PathHuntStage != "idle")
                pathCnt++;
            if (_accountFilter.Enabled)
            {
                sumGold += c.Gold ?? 0;
                sumGold10m += c.Gold10m;
                sumGoldHr += c.GoldPerHour;
                sumGoldNet10m += c.GoldNet10m;
                sumGoldNetHr += c.EffectiveGoldNetPerHour;
                sumGoldNetSess += c.GoldNetSession;
                sumExp10m += c.Exp10m;
                sumKills10m += c.Kills10m;
            }
        }
        _lastSummary = _accountFilter.Enabled
            ? new MonitorSummary
            {
                TotalGold = sumGold,
                TotalGold10m = sumGold10m,
                TotalGoldPerHour = sumGoldHr,
                TotalGoldNet10m = sumGoldNet10m,
                TotalGoldNetPerHour = sumGoldNetHr,
                TotalGoldNetSession = sumGoldNetSess,
                TotalExp10m = sumExp10m,
                TotalKills10m = sumKills10m
            }
            : (snap.Summary ?? new MonitorSummary());
        _lastSummary.TotalCount = _latestChars.Count;
        _lastSummary.OnlineCount = onlineCnt;
        _lastSummary.InWorldCount = inWorldCnt;
        _lastSummary.AutoEdisonCount = autoEdisonCnt;
        _lastSummary.AutoGameCount = autoGameCnt;
        _lastSummary.AutoTotalCount = autoCnt;
        _lastSummary.PkCount = pkCnt;
        _lastSummary.DeadCount = deadCnt;
        _lastSummary.AlertCount = alertCnt;
        _lastAutoCnt = autoCnt;
        _lastIdleCnt = idleCnt;
        _lastTakeoverCnt = takeoverCnt;
        _lastPkCnt = pkCnt;
        _lastPathCnt = pathCnt;
        _lastDupCnt = dupCnt;
        _lastAlertCnt = alertCnt;
        ComputeOperationalStatus(_latestChars);

        // Alert transition detection (always runs even when minimized so sound/log alerts work!)
        DetectAndRecordStateAlerts(_latestChars);
        DetectAndRecordDeviceIpAlert(_latestDevIpAudit);
        PruneTransientCachesIfNeeded();

        if (snap.LoginSummary != null)
        {
            var ls = snap.LoginSummary;
            var iss = ls.Blocked + ls.Kicked;
            var needLogin = Math.Max(0, ls.Enabled - ls.InWorld);
            var hdr = iss > 0
                ? $"🔐 登入 ⚠{iss}"
                : (ls.Total > 0 ? $"🔐 登入 ({ls.InWorld}/{ls.Total})" : "🔐 登入");
            if (!Equals(AutoLoginTabItem.Header, hdr)) AutoLoginTabItem.Header = hdr;
            if (QuickLoginHeaderBtn != null)
            {
                if (iss > 0 || needLogin > 0)
                {
                    QuickLoginHeaderBtn.Content = iss > 0 ? $"⚠ 補登 ({iss}異/{needLogin}缺)" : $"⚡ 補登 ({needLogin}帳)";
                    QuickLoginHeaderBtn.Visibility = Visibility.Visible;
                }
                else
                {
                    QuickLoginHeaderBtn.Visibility = Visibility.Collapsed;
                }
            }
            _loginTabDirty = true;
        }
        _huntBookmarks = snap.HuntBookmarks ?? new List<HuntBookmarkItem>();
        _huntTeleports = snap.HuntTeleports ?? new List<HuntTeleportItem>();
        _customLocations = snap.CustomLocations ?? new List<CustomLocationItem>();
        _recentLocations = snap.RecentLocations ?? new List<CustomLocationItem>();
        if (snap.HitReturn != null) _hitReturn = snap.HitReturn;
        if (snap.SustainedMode != null) _sustainedMode = snap.SustainedMode;
        if (snap.CharSpots != null) _charSpots = snap.CharSpots;
        _spotManager?.RefreshLive(_charSpots);
        _groupAutoPresets = snap.GroupAutoPresets ?? new List<GroupAutoPresetItem>();
        if (snap.HumanProfile != null && !string.IsNullOrWhiteSpace(snap.HumanProfile.Profile))
        {
            _humanProfile = snap.HumanProfile.Profile;
            _humanProfileState = snap.HumanProfile;
        }
        if (snap.AutoParty != null) _autoParty = snap.AutoParty;
        if (snap.FollowChar != null) _followChar = snap.FollowChar;
        _moveAll = snap.MoveAll ?? new MonitorMoveAllState();
        if (snap.TreasureAlerts != null)
        {
            _treasureAlerts = snap.TreasureAlerts;
            var topUnacked = (_treasureAlerts.Items ?? new List<TreasureAlertItem>()).FirstOrDefault(x => x != null && !x.Acked);
            if (!_treasureHydrated)
            {
                _treasureHydrated = true;
                if (topUnacked != null && !string.IsNullOrEmpty(topUnacked.Id))
                    _lastTreasureTopId = topUnacked.Id;
            }
            else if (topUnacked != null && !string.IsNullOrEmpty(topUnacked.Id) && topUnacked.Id != _lastTreasureTopId)
            {
                _lastTreasureTopId = topUnacked.Id;
                var ageMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - topUnacked.At;
                if (ageMs < 45_000) NotifyNewTreasureDrop(topUnacked);
            }
        }
        if (snap.AttackerBlacklist != null)
        {
            _attackerBlacklist = snap.AttackerBlacklist;
            var topAtk = (_attackerBlacklist.Items ?? new List<AttackerBlacklistItem>()).FirstOrDefault(x => x != null);
            if (!_attackerBlHydrated)
            {
                _attackerBlHydrated = true;
                if (topAtk != null) _lastAttackerBlMaxAt = topAtk.LastAt;
            }
            else if (topAtk != null && topAtk.LastAt > _lastAttackerBlMaxAt)
            {
                _lastAttackerBlMaxAt = topAtk.LastAt;
                var ageMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - topAtk.LastAt;
                if (!topAtk.Manual && ageMs < 45_000)
                {
                    var mapSeg = !string.IsNullOrWhiteSpace(topAtk.LastMapName) ? $" @ {topAtk.LastMapName}" : (topAtk.LastMapId.HasValue ? $" @ 圖{topAtk.LastMapId}" : "");
                    var vSeg = !string.IsNullOrWhiteSpace(topAtk.LastVictim) ? $"（受害：{topAtk.LastVictim}{mapSeg}）" : "";
                    ShowToast($"☠ 遭玩家「{topAtk.Name}」攻擊{vSeg}，已自動記入攻擊黑名單！", 6.5);
                }
            }
            RefreshAttackerBlacklistUi();
        }
        if (snap.AiControl != null)
        {
            _aiSnapBrief = snap.AiControl;
            UpdateHeaderAiPill(snap.AiControl);
        }
        if (_aiState == null && !string.IsNullOrEmpty(_token))
            _ = LoadAiStatusAsync(forceHydrate: true);

        if (_savedGroupNativeAutoPatch == null && snap.GroupAutoActive.HasValue && snap.GroupAutoActive.Value.ValueKind == JsonValueKind.Object)
        {
            try
            {
                _savedGroupNativeAutoPatch = JsonSerializer.Deserialize<Dictionary<string, object?>>(snap.GroupAutoActive.Value.GetRawText(), JsonOpts);
                if (_savedGroupNativeAutoPatch != null && _nativeAutoEditorReady)
                    NativeAutoTabEditor?.HydrateFromPatch(_savedGroupNativeAutoPatch, "伺服器同步配置");
                UpdateGhApplyNaUi();
            }
            catch { }
        }

        if (snap.FindSightings != null && snap.FindSightings.Count > 0)
        {
            _findSightingCount = snap.FindSightings.Count;
            var top = snap.FindSightings[0];
            if (top.At > _lastFindSpottedAtShown && (DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - top.At) < 1_800_000)
                HandleFindSpottedUi(top, isLive: false);
        }

        if (snap.SquadTraces != null)
        {
            _traces.Clear();
            _traces.AddRange(snap.SquadTraces);
            _traceGridDirty = true;
        }

        RecordAnalyticsTelemetrySample();
        RecordSystemMemSample(snap.ServerStats);
        _rowVmsDirty = true;
        _overviewTabDirty = true;
        _analyticsTabDirty = true;
        _aiTabDirty = true;
        _lootTabDirty = true;
        _nativeAutoTabDirty = true;
        _bagTabDirty = true;
        _petTabDirty = true;
        _leaderTabDirty = true;
        _profitTabDirty = true;
        _diagTabDirty = true;

        if (WindowState == WindowState.Minimized)
        {
            _minimizedDirty = true;
            return;
        }

        RefreshGlobalHeader(snap);
        FlushActiveTabUi();
    }

    private void DetectAndRecordStateAlerts(List<CharacterTelemetry> chars)
    {
        foreach (var c in chars)
        {
            var key = string.IsNullOrEmpty(c.CharKey) ? c.TabId : c.CharKey;
            var lowHp = c.HpPct.HasValue && c.HpPct.Value < 30 && !c.Dead;
            var lowGold = CharacterRowViewModel.IsCharLowGold(c);
            var cur = (c.Dead, c.PkEnabled, c.Stale, lowHp, lowGold);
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
                if (cur.lowGold && !prev.lowGold)
                {
                    AddAlertEvent("warn", "金幣過低", c.CharName, $"身上金幣僅剩 {c.Gold:N0}（低於 {CharacterRowViewModel.LowGoldWarnThreshold:N0}）");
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
        var cid = string.IsNullOrEmpty(tr.CmdId) ? $"{tr.Ts}:{tr.Seq}:{tr.Cmd}" : tr.CmdId;
        var idx = _traces.FindIndex(x => (string.IsNullOrEmpty(x.CmdId) ? $"{x.Ts}:{x.Seq}:{x.Cmd}" : x.CmdId) == cid);
        if (idx >= 0) _traces[idx] = tr;
        else _traces.Insert(0, tr);
        while (_traces.Count > 50) _traces.RemoveAt(_traces.Count - 1);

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

        if (WindowState == WindowState.Minimized || !ReferenceEquals(MainTabs?.SelectedItem, LeaderDeckTabItem))
        {
            _traceGridDirty = true;
            return;
        }

        if (_traceGridDirty)
        {
            _traceGridDirty = false;
            RebuildTraceGrid();
            return;
        }

        // O(1) single-row update instead of rebuilding all 50 trace view models
        if (_traceRowById.TryGetValue(cid, out var vm))
        {
            vm.Apply(tr);
        }
        else
        {
            vm = new SquadTraceRowViewModel(tr);
            _traceRowById[cid] = vm;
            _traceRows.Insert(0, vm);
            while (_traceRows.Count > 50)
            {
                var tail = _traceRows[_traceRows.Count - 1];
                _traceRows.RemoveAt(_traceRows.Count - 1);
                var tailKey = _traceRowById.FirstOrDefault(kv => ReferenceEquals(kv.Value, tail)).Key;
                if (tailKey != null) _traceRowById.Remove(tailKey);
            }
        }
        TraceCountText.Text = $"共 {_traceRows.Count} 筆指令追蹤";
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

    private void EnsureRowViewModelsSynced()
    {
        if (!_rowVmsDirty) return;
        _rowVmsDirty = false;
        var allLiveKeys = new HashSet<string>(StringComparer.Ordinal);
        var srvVer = _latestSnapshot?.ServerVersion;
        foreach (var item in _latestChars)
        {
            var key = KeyOf(item);
            if (string.IsNullOrEmpty(key) || !allLiveKeys.Add(key)) continue;
            if (_rowByKey.TryGetValue(key, out var existing))
            {
                existing.Apply(item, srvVer);
            }
            else
            {
                var vm = new CharacterRowViewModel(item, srvVer);
                vm.SetCheckedSilent(_checkedKeys.Contains(key));
                vm.CheckedChanged += OnRowCheckedChanged;
                _rowByKey[key] = vm;
            }
        }
        foreach (var staleKey in _rowByKey.Keys.Where(k => !allLiveKeys.Contains(k)).ToList())
        {
            if (_rowByKey.TryGetValue(staleKey, out var staleVm))
                staleVm.CheckedChanged -= OnRowCheckedChanged;
            _rowByKey.Remove(staleKey);
        }
    }

    private void RefreshLeaderDeckAndReadiness()
    {
        EnsureRowViewModelsSynced();

        // Populate LeaderChannelCombo
        var leaders = _latestChars
            .Where(c => c.SquadRole == "leader")
            .OrderBy(c => c.Server ?? "s2", StringComparer.Ordinal)
            .ThenBy(c => c.SquadChannel)
            .Select(c =>
            {
                var srv = string.IsNullOrWhiteSpace(c.Server) ? "s2" : c.Server;
                var nm = string.IsNullOrWhiteSpace(c.CharName) ? "(未命名)" : c.CharName;
                return new LeaderChannelOption
                {
                    Key = $"{srv}:{c.SquadChannel}:{c.TabId}",
                    Server = srv,
                    Channel = c.SquadChannel,
                    LeaderTabId = c.TabId ?? "",
                    LeaderName = nm,
                    LeaderCapable = c.ControlCapable,
                    Display = $"[{srv.ToUpperInvariant()} Ch{c.SquadChannel}] 👑 {nm} ({(c.ControlCapable ? "⚡可遙控" : "🖥舊版")})"
                };
            })
            .ToList();

        var curItems = LeaderChannelCombo.Items.OfType<LeaderChannelOption>().ToList();
        var same = curItems.Count == leaders.Count && !curItems.Zip(leaders).Any(p => p.First.Key != p.Second.Key || p.First.Display != p.Second.Display);
        if (!same && !LeaderChannelCombo.IsDropDownOpen)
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
        var seenReady = new HashSet<string>(StringComparer.Ordinal);
        int okReady = 0, blocked = 0;
        foreach (var c in _latestChars)
        {
            var key = KeyOf(c);
            if (string.IsNullOrEmpty(key) || !seenReady.Add(key)) continue;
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
        EnsureRowViewModelsSynced();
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
        }
        SyncCollectionInPlace(_profitRows, ranked);
    }

    private void RefreshDiagnosticsTab(MonitorSnapshot snap) => RefreshDiagnosticsTabEnhanced(snap);

    private void SyncHostFilterCombo()
    {
        if (HostFilterCombo == null) return;
        var hostMap = new Dictionary<string, (string Label, int Count)>(StringComparer.OrdinalIgnoreCase);
        int localCnt = 0;
        foreach (var c in _latestChars)
        {
            var rid = (c.RemoteNodeId ?? "").Trim();
            if (string.IsNullOrEmpty(rid)) localCnt++;
            else
            {
                var lbl = string.IsNullOrWhiteSpace(c.RemoteNodeLabel) ? rid : c.RemoteNodeLabel;
                hostMap[rid] = hostMap.TryGetValue(rid, out var prev) ? (prev.Label, prev.Count + 1) : (lbl, 1);
            }
        }
        var opts = new List<(string Tag, string Text)> { ("all", $"🌐 全部主機 ({_latestChars.Count})") };
        if (localCnt > 0) opts.Add(("local", $"💻 本機 ({localCnt})"));
        foreach (var kv in hostMap.OrderBy(k => k.Value.Label, StringComparer.OrdinalIgnoreCase))
            opts.Add(("node:" + kv.Key, $"☁ {kv.Value.Label} ({kv.Value.Count})"));
        var sig = string.Join("|", opts.Select(o => o.Tag + "=" + o.Text));
        if (Equals(HostFilterCombo.Tag as string, sig)) return;
        _hostFilterUpdating = true;
        try
        {
            HostFilterCombo.Tag = sig;
            HostFilterCombo.Items.Clear();
            int selIdx = 0;
            for (int i = 0; i < opts.Count; i++)
            {
                HostFilterCombo.Items.Add(new ComboBoxItem { Content = opts[i].Text, Tag = opts[i].Tag });
                if (string.Equals(opts[i].Tag, _hostFilterTag, StringComparison.Ordinal)) selIdx = i;
            }
            if (selIdx == 0 && !string.Equals(_hostFilterTag, "all", StringComparison.Ordinal)
                && !opts.Any(o => string.Equals(o.Tag, _hostFilterTag, StringComparison.Ordinal)))
                _hostFilterTag = "all";
            HostFilterCombo.SelectedIndex = selIdx;
        }
        finally { _hostFilterUpdating = false; }
    }

    private void HostFilterCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!IsLoaded || _hostFilterUpdating) return;
        if (HostFilterCombo?.SelectedItem is ComboBoxItem { Tag: string tag })
        {
            _hostFilterTag = tag;
            RefreshGridView();
        }
    }

    private void RefreshGridView()
    {
        SyncHostFilterCombo();
        SyncCohortFilterCombo();
        var query = (SearchBox.Text ?? "").Trim();
        var filtered = new List<CharacterTelemetry>(_latestChars.Count);

        foreach (var c in _latestChars)
        {
            if (_hostFilterTag == "local" && !string.IsNullOrWhiteSpace(c.RemoteNodeId)) continue;
            if (_hostFilterTag.StartsWith("node:", StringComparison.Ordinal) &&
                !string.Equals(c.RemoteNodeId ?? "", _hostFilterTag[5..], StringComparison.OrdinalIgnoreCase)) continue;
            if (!MatchesCohortFilter(c)) continue;
            if (FilterAuto.IsChecked == true && !(c.HasLiveState && (c.EdisonAutoOn || c.GameAutoOn))) continue;
            if (FilterIdle?.IsChecked == true && !IsCharOnlineIdle(c)) continue;
            if (FilterTakeover?.IsChecked == true && !(c.HasLiveState && c.ManualTakeover)) continue;
            if (FilterOpAbn?.IsChecked == true && !_lastOpAbnormalKeys.Contains(KeyOf(c))) continue;
            if (FilterPk.IsChecked == true && !(c.HasLiveState && c.PkEnabled)) continue;
            if (FilterPath.IsChecked == true && (!c.HasLiveState || string.IsNullOrWhiteSpace(c.PathHuntStage) || c.PathHuntStage == "idle")) continue;
            if (FilterDup?.IsChecked == true && !IsCharDupWarn(c)) continue;
            if (FilterAlert.IsChecked == true && !c.HasRosterAlert) continue;
            if (!string.IsNullOrEmpty(query))
            {
                var hit = ContainsCI(c.CharName, query) || ContainsCI(c.ClassName, query) || ContainsCI(c.MapName, query) ||
                          ContainsCI(c.Server, query) || ContainsCI(c.ProfileName, query) || ContainsCI($"Ch{c.SquadChannel}", query) ||
                          ContainsCI(c.StateSummary, query) || ContainsCI(c.AutoMessage, query) || ContainsCI(c.RemoteNodeLabel, query) ||
                          ContainsCI(c.CharSpot?.SpotLabel, query) || ContainsCI(c.CharSpot?.StageLabel, query) || ContainsCI(c.CharSpot?.Diagnosis, query) ||
                          ContainsCI(c.PathHuntStage, query) || ContainsCI(c.DevSpec, query) || ContainsCI(c.DevDetail, query) ||
                          ContainsCI(c.DevFp, query) || ContainsCI(c.PublicIp, query) || ContainsCI(GetCharGroupTag(c), query);
                if (!hit) continue;
            }
            filtered.Add(c);
        }

        var sorted = SortRoster(filtered, SortCombo.SelectedIndex, _rosterReverse);
        if (SortCombo.SelectedIndex == 16)
        {
            _rosterChecked.Clear();
            _rosterChecked.UnionWith(_checkedKeys);
        }
        var viewport = RosterScroll();
        int top = (int)(viewport?.VerticalOffset ?? 0);
        var anchor = top > 0 && top < _rows.Count ? _rows[top] : null;

        EnsureRowViewModelsSynced();

        var desiredOrder = new List<CharacterRowViewModel>(sorted.Count);
        var activeKeys = new HashSet<string>(StringComparer.Ordinal);
        foreach (var item in sorted)
        {
            var key = KeyOf(item);
            if (string.IsNullOrEmpty(key) || !activeKeys.Add(key)) continue;
            if (_rowByKey.TryGetValue(key, out var existing))
            {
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

        for (var i = _rows.Count - 1; i >= 0; i--)
            if (!activeKeys.Contains(_rows[i].Key)) _rows.RemoveAt(i);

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

        if (anchor != null && viewport != null && _rows.IndexOf(anchor) is int index && index >= 0 && index != top)
            viewport.ScrollToVerticalOffset(index);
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

    private static string KeyOf(CharacterTelemetry c) => !string.IsNullOrEmpty(c.CharKey) ? c.CharKey : (c.TabId ?? "");

    private List<CharacterTelemetry> GetCheckedLiveChars() =>
        _checkedKeys.Count == 0 ? new List<CharacterTelemetry>() : _latestChars.Where(c => _checkedKeys.Contains(KeyOf(c))).ToList();

    private void OnRowCheckedChanged(CharacterRowViewModel vm)
    {
        var want = vm.IsChecked;
        if (_pendingShiftCheck && !string.IsNullOrEmpty(_lastCheckedAnchorKey) && !string.Equals(_lastCheckedAnchorKey, vm.Key, StringComparison.Ordinal))
        {
            _pendingShiftCheck = false;
            var i1 = -1;
            var i2 = -1;
            for (var i = 0; i < _rows.Count; i++)
            {
                if (string.Equals(_rows[i].Key, _lastCheckedAnchorKey, StringComparison.Ordinal)) i1 = i;
                if (string.Equals(_rows[i].Key, vm.Key, StringComparison.Ordinal)) i2 = i;
            }
            if (i1 >= 0 && i2 >= 0)
            {
                var lo = Math.Min(i1, i2);
                var hi = Math.Max(i1, i2);
                for (var idx = lo; idx <= hi; idx++)
                {
                    var r = _rows[idx];
                    r.SetCheckedSilent(want);
                    if (want) _checkedKeys.Add(r.Key);
                    else _checkedKeys.Remove(r.Key);
                }
                _lastCheckedAnchorKey = vm.Key;
                UpdateSelectionScopeUi();
                return;
            }
        }
        _pendingShiftCheck = false;
        _lastCheckedAnchorKey = vm.Key;
        if (want) _checkedKeys.Add(vm.Key);
        else _checkedKeys.Remove(vm.Key);
        UpdateSelectionScopeUi();
    }

    private void CharGrid_PreviewMouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        var src = e.OriginalSource as DependencyObject;
        if (IsDescendantOfCheckBox(src))
        {
            _pendingShiftCheck = Keyboard.Modifiers.HasFlag(ModifierKeys.Shift);
            return;
        }
        _pendingShiftCheck = false;
        // Support Ctrl+Click anywhere on a row to toggle check, and Shift+Click on a row to range-check
        var mods = Keyboard.Modifiers;
        if (mods is not (ModifierKeys.Control or ModifierKeys.Shift)) return;
        if (FindVisualAncestor<System.Windows.Controls.Primitives.ButtonBase>(src) != null) return;
        var rowEl = FindVisualAncestor<DataGridRow>(src);
        if (rowEl?.Item is not CharacterRowViewModel vm) return;
        e.Handled = true;
        CharGrid.SelectedItem = vm;
        if (mods == ModifierKeys.Shift && !string.IsNullOrEmpty(_lastCheckedAnchorKey))
        {
            _pendingShiftCheck = true;
            vm.IsChecked = true;
            OnRowCheckedChanged(vm);
        }
        else
        {
            vm.IsChecked = !vm.IsChecked;
            OnRowCheckedChanged(vm);
        }
    }

    private void UpdateSelectionScopeUi()
    {
        QueueCheckedRosterSort();
        if (!IsLoaded && SelectionScopeText == null) return;
        RefreshSavedGroupsChipBar();
        UpdatePetScopeCountBadge();
        UpdateManualTakeoverBanner();
        var checkedChars = GetCheckedLiveChars();
        var total = _latestChars.Count;
        var missing = Math.Max(0, _checkedKeys.Count - checkedChars.Select(KeyOf).Distinct().Count());
        var onlyOn = OnlyCheckedToggle?.IsChecked == true || _checkedKeys.Count > 0;

        if (SelectionScopeText != null && SelectionScopeBadge != null)
        {
            SelectionScopeBadge.ToolTip = missing > 0
                ? $"有 {missing} 個勾選已離線或不在帳號範圍。未能匹配的勾選不會擴大成全體，按「清空」可解除。"
                : "搜尋及列表篩選只改變顯示。勾選可限制派送對象，勾選會跨篩選保留。";
            if (RosterExpired)
            {
                SelectionScopeText.Text = "⚠ 回報逾時";
                SelectionScopeText.Foreground = Fmt.BrushOf("#FCD34D");
                SelectionScopeBadge.Background = Fmt.BrushOf("#24170B");
                SelectionScopeBadge.BorderBrush = Fmt.BrushOf("#D97706");
                SelectionScopeBadge.ToolTip = "角色資料超過 30 秒未更新，已暫停角色指令派送。";
            }
            else if (checkedChars.Count > 0)
            {
                SelectionScopeText.Text = $"🎯 已選 {checkedChars.Count}/{total}" + (missing > 0 ? $" · 缺 {missing}" : "");
                SelectionScopeText.Foreground = Fmt.BrushOf("#5EEAD4");
                SelectionScopeBadge.Background = Fmt.BrushOf("#0C2626");
                SelectionScopeBadge.BorderBrush = Fmt.BrushOf("#2DD4BF");
            }
            else if (onlyOn)
            {
                SelectionScopeText.Text = missing > 0 ? $"🔒 勾選失效 {missing}" : $"🔒 僅勾選 0/{total}";
                SelectionScopeText.Foreground = Fmt.BrushOf("#FCD34D");
                SelectionScopeBadge.Background = Fmt.BrushOf("#24170B");
                SelectionScopeBadge.BorderBrush = Fmt.BrushOf("#D97706");
            }
            else
            {
                SelectionScopeText.Text = $"🌐 全部 ({total}隻)";
                SelectionScopeText.Foreground = Fmt.BrushOf("#CBD5E1");
                SelectionScopeBadge.Background = Fmt.BrushOf("#111724");
                SelectionScopeBadge.BorderBrush = Fmt.BrushOf("#253046");
            }
        }

        if (MaGoBtn != null)
            MaGoBtn.Content = checkedChars.Count > 0 ? $"🚀 前往 ({checkedChars.Count}選)" : (onlyOn ? "🚀 前往 (未選)" : $"🚀 全體前往 ({total})");
        if (GhStartBtn != null)
            GhStartBtn.Content = checkedChars.Count > 0 ? $"⚔ 群體掛機 ({checkedChars.Count}隻)" : (onlyOn ? "⚔ 群體掛機 (未選)" : $"⚔ 群體出發掛機 ({total}隻)");
        if (GhToLeaderBtn != null)
            GhToLeaderBtn.Content = checkedChars.Count > 0 ? $"👑 隊員至隊長開AUTO ({checkedChars.Count}隻)" : (onlyOn ? "👑 隊員至隊長開AUTO (未選)" : "👑 隊員至隊長開AUTO");
        if (GfStartBtn != null)
            GfStartBtn.Content = checkedChars.Count > 0 ? $"🔎 全隊尋人 ({checkedChars.Count}隻)" : (onlyOn ? "🔎 全隊尋人 (未選)" : $"🔎 全隊出發尋人 ({total}隻)");
        if (FloatingMultiSelBar != null)
        {
            var showBar = checkedChars.Count > 0;
            FloatingMultiSelBar.Visibility = showBar ? Visibility.Visible : Visibility.Collapsed;
            if (showBar)
            {
                FloatSelCountText.Text = $"🎯 已勾選 {checkedChars.Count} 隻";
                if (FloatSelRallyBtn != null)
                {
                    FloatSelRallyBtn.IsEnabled = checkedChars.Count >= 2;
                    var nm = StripCloudPrefix(checkedChars[0].CharName);
                    FloatSelRallyBtn.Content = checkedChars.Count >= 2
                        ? $"📍 集結至「{(nm.Length > 8 ? nm[..8] : nm)}」"
                        : "📍 集結首選角";
                }
            }
        }
        if (ReloadAllBtn != null)
            ReloadAllBtn.Content = checkedChars.Count > 0 ? $"🔄 勾選 F5 ({checkedChars.Count})" : onlyOn ? "🔒 F5 未選" : "🔄 全部 F5";
        if (BulkControlBtn != null)
            BulkControlBtn.Content = checkedChars.Count > 0 ? $"⚡ 群控 ({checkedChars.Count}隻) ▾" : "⚡ 群控 ▾";
        if (SelRallyFirstBtn != null)
        {
            SelRallyFirstBtn.Visibility = checkedChars.Count >= 2 ? Visibility.Visible : Visibility.Collapsed;
            if (checkedChars.Count >= 2)
                SelRallyFirstBtn.Content = $"📍 勾選集結至「{checkedChars[0].CharName}」";
        }

        if (AiScopeText != null && AiScopeBadge != null)
        {
            if (checkedChars.Count > 0)
            {
                AiScopeText.Text = $"🎯 AI 目標：已勾選 {checkedChars.Count} 隻";
                AiScopeText.Foreground = Fmt.BrushOf("#7FF7EA");
                AiScopeBadge.Background = Fmt.BrushOf("#0F3A3A");
                AiScopeBadge.BorderBrush = Fmt.BrushOf("#3EE0CF");
            }
            else if (onlyOn)
            {
                AiScopeText.Text = "🔒 AI 目標：尚未勾選";
                AiScopeText.Foreground = Fmt.BrushOf("#FFD59A");
                AiScopeBadge.Background = Fmt.BrushOf("#382210");
                AiScopeBadge.BorderBrush = Fmt.BrushOf("#FB923C");
            }
            else
            {
                AiScopeText.Text = $"🌐 AI 目標：全部 ({total} 隻)";
                AiScopeText.Foreground = Fmt.BrushOf("#BDD3F0");
                AiScopeBadge.Background = Fmt.BrushOf("#13233D");
                AiScopeBadge.BorderBrush = Fmt.BrushOf("#2D4A75");
            }
        }
        if (AiSendBtn != null && !_aiBusy)
            AiSendBtn.Content = checkedChars.Count > 0 ? $"🚀 AI 執行 ({checkedChars.Count}隻)" : (onlyOn ? "🚀 AI 執行 (未選)" : $"🚀 AI 智慧執行 ({total}隻)");
        if (_lootScopeKey == "checked")
        {
            _lootLastSig = "";
            if (ReferenceEquals(MainTabs?.SelectedItem, LootTabItem))
                RefreshAutoLootTab();
            else
                _lootTabDirty = true;
        }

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
        var selected = _checkedKeys.Count > 0;
        isCheckedScope = selected || OnlyCheckedToggle?.IsChecked == true || _accountFilter.Enabled;
        matchedChars = selected ? GetCheckedLiveChars() : _latestChars.ToList();
        var tabs = TargetTabs(matchedChars);
        var error = RosterExpired ? "角色回報已逾時，請等候重新連線"
            : selected && matchedChars.Count == 0 ? "勾選角色已離線或不在顯示範圍，請重新勾選或清空勾選"
            : !selected && OnlyCheckedToggle?.IsChecked == true ? "僅勾選模式下，請先勾選至少一個角色"
            : tabs.Length == 0 ? "目前範圍沒有可操作的分頁"
            : "";
        if (error.Length > 0)
        {
            targets = Array.Empty<string>();
            matchedChars.Clear();
            scopeLabel = "未派送";
            ShowToast($"⚠ {error}，未派送。", 4.5);
            return false;
        }

        targets = isCheckedScope ? tabs : "all";
        var label = selected ? "已勾選" : _accountFilter.Enabled ? "已顯示" : "全部";
        scopeLabel = $"{label} {tabs.Length} 隻";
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
            var ok = r.Raw.HasLiveState;
            r.SetCheckedSilent(ok);
            if (ok) { _checkedKeys.Add(r.Key); cnt++; }
        }
        UpdateSelectionScopeUi();
        ShowToast($"⚡ 已勾選在線健康帳號 {cnt} 隻", 3.5);
    }

    private static bool IsCharOnlineIdle(CharacterTelemetry c) =>
        c.HasLiveState && !c.EdisonAutoOn && !c.GameAutoOn && !c.PkEnabled && !c.ManualTakeover;

    private void SelectSameMapOfChar(CharacterTelemetry? anchor)
    {
        if (anchor == null || !anchor.MapId.HasValue)
        {
            anchor = GetSelectedRow()?.Raw;
            if (anchor == null || !anchor.MapId.HasValue)
                anchor = GetCheckedLiveChars().FirstOrDefault(c => c.MapId.HasValue);
            if (anchor == null || !anchor.MapId.HasValue)
                anchor = _rows.Select(r => r.Raw).FirstOrDefault(c => c.MapId.HasValue);
        }
        if (anchor == null || !anchor.MapId.HasValue)
        {
            ShowToast("⚠ 請先點選或勾選一位已進入地圖的角色", 3.5);
            return;
        }
        var mapId = anchor.MapId.Value;
        var srv = anchor.Server ?? "";
        _checkedKeys.Clear();
        int cnt = 0;
        foreach (var vm in _rowByKey.Values) vm.SetCheckedSilent(false);
        foreach (var r in _rows)
        {
            var ok = r.Raw.MapId.HasValue && r.Raw.MapId.Value == mapId
                && (string.IsNullOrEmpty(srv) || string.Equals(r.Raw.Server, srv, StringComparison.OrdinalIgnoreCase));
            r.SetCheckedSilent(ok);
            if (ok) { _checkedKeys.Add(r.Key); cnt++; }
        }
        UpdateSelectionScopeUi();
        var mapLbl = string.IsNullOrWhiteSpace(anchor.MapName) ? $"圖{mapId}" : anchor.MapName;
        ShowToast($"🗺 已勾選「{mapLbl}」同圖帳號 {cnt} 隻", 3.5);
    }

    private void SelSameMapBtn_Click(object sender, RoutedEventArgs e) => SelectSameMapOfChar(null);

    private void SelIdleBtn_Click(object sender, RoutedEventArgs e)
    {
        _checkedKeys.Clear();
        int cnt = 0;
        foreach (var vm in _rowByKey.Values) vm.SetCheckedSilent(false);
        foreach (var r in _rows)
        {
            var ok = IsCharOnlineIdle(r.Raw);
            r.SetCheckedSilent(ok);
            if (ok) { _checkedKeys.Add(r.Key); cnt++; }
        }
        UpdateSelectionScopeUi();
        ShowToast(cnt > 0 ? $"⏸ 已勾選在線未掛機角色 {cnt} 隻" : "✨ 目前顯示的在線角色全數皆在掛機／PK 中", 3.5);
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

    private void RowSelectSameMap_Click(object sender, RoutedEventArgs e)
    {
        var vm = GetSelectedRow();
        if (vm != null) SelectSameMapOfChar(vm.Raw);
    }

    private async void RowSaveCustomSpot_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow();
        if (vm?.Raw != null) await SaveCharCurrentSpotAsync(vm.Raw);
    }, "紀錄角色位置為常用地點");

    private async void RowRevive_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow();
        if (vm?.Raw == null || string.IsNullOrWhiteSpace(vm.Raw.TabId)) return;
        var res = await SendServerControlAsync("revive-char", new[] { vm.Raw.TabId }, skipPk: false, staggerMs: 0, payload: new { resumeMoveAll = _autoReviveEnabled });
        if (res is { Ok: true, DispatchedCount: > 0 })
            ShowToast($"💫 已向「{vm.Raw.CharName}」送出復活回城指令", 4);
        else
            ShowToast($"⚠ 單獨復活失敗：{res?.Error ?? "請確認分頁連線"}", 4);
    }, "單獨復活角色");

    private void CharGrid_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (Keyboard.Modifiers == ModifierKeys.Shift && (e.Key == Key.Down || e.Key == Key.Up) && _rows.Count > 0)
        {
            var curIdx = CharGrid.SelectedIndex;
            if (curIdx < 0) curIdx = 0;
            var nextIdx = e.Key == Key.Down ? Math.Min(_rows.Count - 1, curIdx + 1) : Math.Max(0, curIdx - 1);
            e.Handled = true;
            var curVm = _rows[curIdx];
            if (!curVm.IsChecked) { curVm.IsChecked = true; OnRowCheckedChanged(curVm); }
            var nextVm = _rows[nextIdx];
            CharGrid.SelectedIndex = nextIdx;
            CharGrid.ScrollIntoView(nextVm);
            nextVm.IsChecked = !nextVm.IsChecked;
            OnRowCheckedChanged(nextVm);
            return;
        }
        if (Keyboard.Modifiers != ModifierKeys.None) return;
        if (e.Key == Key.Space)
        {
            var vm = GetSelectedRow();
            if (vm != null)
            {
                e.Handled = true;
                vm.IsChecked = !vm.IsChecked;
            }
        }
        else if (e.Key == Key.Enter)
        {
            var vm = GetSelectedRow();
            if (vm != null)
            {
                e.Handled = true;
                RowFocusTab_Click(sender, new RoutedEventArgs());
            }
        }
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
        if (vm != null)
        {
            SetTacTab("hunt");
            FillGroupHuntFromChar(vm.Raw);
        }
    }

    private void FillMoveAllFromChar(CharacterTelemetry c)
    {
        if (!c.MapId.HasValue)
        {
            ShowToast($"⚠ 「{c.CharName}」目前沒有有效的地圖與座標");
            return;
        }
        _syncingMaUi = true;
        try
        {
            if (MaDestCombo?.ItemsSource is IEnumerable<MoveAllDestOption> items)
            {
                var manual = items.FirstOrDefault(x => x.Kind == "manual");
                if (manual != null) MaDestCombo.SelectedItem = manual;
            }
            if (MaMapBox != null) MaMapBox.Text = c.MapId.Value.ToString();
            if (MaXBox != null) MaXBox.Text = c.X.HasValue ? c.X.Value.ToString() : "";
            if (MaYBox != null) MaYBox.Text = c.Y.HasValue ? c.Y.Value.ToString() : "";
        }
        finally
        {
            _syncingMaUi = false;
        }
        var mapLbl = string.IsNullOrWhiteSpace(c.MapName) ? $"地圖 {c.MapId.Value}" : c.MapName;
        _maLastPickedMapName = mapLbl;
        var xyLbl = (c.X.HasValue && c.Y.HasValue) ? $" ({c.X.Value},{c.Y.Value})" : "";
        ShowToast($"📍 已帶入「{c.CharName}」位置至全體前往：{mapLbl}{xyLbl}", 4);
    }

    private void RowPickPosForMa_Click(object sender, RoutedEventArgs e)
    {
        var vm = GetSelectedRow();
        if (vm != null)
        {
            SetTacTab("move");
            FillMoveAllFromChar(vm.Raw);
        }
    }

    private async void RowMoveAllToChar_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow();
        if (vm?.Raw == null || !vm.Raw.Online || !vm.Raw.InWorld || vm.Raw.Stale || !vm.Raw.MapId.HasValue)
        {
            ShowToast("⚠ 目標角色目前離線或尚未進入地圖", 4);
            return;
        }
        var c = vm.Raw;
        var payload = new Dictionary<string, object?>
        {
            ["kind"] = "char",
            ["targetTabId"] = c.TabId,
            ["targetCharKey"] = c.CharKey,
            ["targetCharName"] = c.CharName
        };
        await DispatchMoveAllAsync(payload, $"👤 {c.CharName} 身邊");
    }, "全體前往角色身邊");

    private void MaPickCharBtn_Click(object sender, RoutedEventArgs e)
    {
        var sel = GetSelectedRow();
        if (sel != null && sel.Raw.MapId.HasValue) { FillMoveAllFromChar(sel.Raw); return; }
        var firstChecked = GetCheckedLiveChars().FirstOrDefault(c => c.MapId.HasValue);
        if (firstChecked != null) { FillMoveAllFromChar(firstChecked); return; }
        var anyLive = _latestChars.FirstOrDefault(c => c.MapId.HasValue);
        if (anyLive != null) { FillMoveAllFromChar(anyLive); return; }
        ShowToast("⚠ 請先點選或勾選一個已進入地圖的角色");
    }

    private static bool IsTownTeleport(HuntTeleportItem t)
    {
        if (t == null) return false;
        if (t.ToiFloor > 0 || (t.Id > 91000 && t.Id <= 91100)) return false;
        if (t.AntPortal || (t.Id >= 92000 && t.Id < 93000)) return false;
        if (t.OumPortal || t.Cav450Portal || t.MultiHop || t.Id == 93310 || t.Id == 93400 || t.Map == 310) return false;
        var kind = (t.Kind ?? "").Trim();
        if (kind.Contains("村莊", StringComparison.Ordinal) || kind.Contains("城", StringComparison.Ordinal) ||
            kind.Contains("市集", StringComparison.Ordinal) || kind.Contains("安全", StringComparison.Ordinal))
            return true;
        if (kind.Contains("外圍", StringComparison.Ordinal) || kind.Contains("地監", StringComparison.Ordinal) ||
            kind.Contains("島嶼", StringComparison.Ordinal) || kind.Contains("傲慢", StringComparison.Ordinal) ||
            kind.Contains("狩獵", StringComparison.Ordinal) || kind.Contains("副本", StringComparison.Ordinal))
            return false;
        var nm = (t.Name ?? "").Trim();
        if (string.IsNullOrEmpty(nm) || nm.Contains('｜') || nm.Contains('|')) return false;
        return TownNameRegex.IsMatch(nm) && !DungeonNameRegex.IsMatch(nm);
    }

    private string GetMoveAllAutoMode() =>
        (MaAutoModeCombo?.SelectedItem as ComboBoxItem)?.Tag as string ?? "none";

    private void RefreshMoveAllUi(bool force = false, bool updateDest = true, bool updateQuick = true)
    {
        if (MaDestCombo == null || MaQuickSpotsPanel == null) return;
        var q = (MaSearchBox?.Text ?? "").Trim();

        if (updateDest && (force || !MaDestCombo.IsDropDownOpen))
        {
            var sb = new StringBuilder();
            sb.Append(q).Append("##");
            foreach (var l in _customLocations)
                sb.Append(l.Id).Append(':').Append(l.Name).Append('@').Append(l.MapId).Append(',').Append(l.X).Append(',').Append(l.Y).Append(',').Append(l.TeleportId).Append('|');
            sb.Append("##");
            var liveChars = _latestChars
                .Where(c => c.Online && c.InWorld && !c.Stale && c.MapId.HasValue)
                .OrderBy(c => c.Server, StringComparer.Ordinal)
                .ThenByDescending(c => c.SquadRole == "leader")
                .ThenBy(c => c.CharName, StringComparer.Ordinal)
                .ToList();
            foreach (var c in liveChars)
                sb.Append(c.TabId).Append(':').Append(c.CharName).Append('@').Append(c.MapId).Append('|');
            sb.Append("##");
            foreach (var b in _huntBookmarks)
                sb.Append(b.Name).Append('@').Append(b.Map).Append(',').Append(b.X).Append(',').Append(b.Y).Append('|');
            sb.Append("##");
            foreach (var t in _huntTeleports)
                sb.Append(t.Id).Append(':').Append(t.Kind).Append(':').Append(t.Map).Append(':').Append(t.Name).Append('|');

            var destSig = sb.ToString();
            if (force || destSig != _maDestSig || MaDestCombo.Items.Count == 0)
            {
            _maDestSig = destSig;
            var prevKey = (MaDestCombo.SelectedItem as MoveAllDestOption)?.Key ?? "manual";
            var allOpts = new List<MoveAllDestOption>
            {
                new() { Key = "manual", Kind = "manual", Display = "📍 手動輸入地圖＋座標", SearchText = "手動 地圖 座標 manual" }
            };

            foreach (var l in _customLocations)
            {
                var xy = (l.X.HasValue && l.Y.HasValue) ? $" {l.X.Value},{l.Y.Value}" : "";
                allOpts.Add(new MoveAllDestOption
                {
                    Key = $"cu:{l.Id}",
                    Kind = "custom",
                    MapId = l.MapId,
                    X = l.X,
                    Y = l.Y,
                    TeleportId = l.TeleportId,
                    ToiFloor = l.ToiFloor,
                    SpotName = l.Name,
                    DefaultAutoMode = l.DefaultAutoMode,
                    Display = $"⭐ [常用] {l.Name} [圖{l.MapId}{xy}]",
                    SearchText = $"{l.Name} {l.MapId} 常用"
                });
            }

            foreach (var c in liveChars)
            {
                var roleIcon = c.SquadRole == "leader" ? "👑" : "👤";
                var srv = string.IsNullOrWhiteSpace(c.Server) ? "" : $"[{c.Server.ToUpperInvariant()}] ";
                var mapDisp = string.IsNullOrWhiteSpace(c.MapName) ? $"圖{c.MapId}" : c.MapName;
                var xy = (c.X.HasValue && c.Y.HasValue) ? $" {c.X.Value},{c.Y.Value}" : "";
                allOpts.Add(new MoveAllDestOption
                {
                    Key = $"char:{c.TabId}",
                    Kind = "char",
                    MapId = c.MapId,
                    X = c.X,
                    Y = c.Y,
                    TargetTabId = c.TabId,
                    TargetCharKey = c.CharKey,
                    TargetCharName = c.CharName,
                    SpotName = $"{c.CharName}身邊",
                    Display = $"{roleIcon} [角色] {srv}{c.CharName} ({mapDisp}{xy})",
                    SearchText = $"{c.CharName} {c.Server} {c.MapName} {c.MapId} 角色 身邊"
                });
            }

            var towns = _huntTeleports.Where(IsTownTeleport).ToList();
            var oumList = _huntTeleports.Where(t => t.OumPortal || t.Cav450Portal || t.MultiHop || t.Id == 93310 || t.Id == 93400 || t.Map == 310).ToList();
            var antList = _huntTeleports.Where(t => t.AntPortal || (t.Id >= 92000 && t.Id < 93000)).ToList();
            var toiList = _huntTeleports.Where(t => t.ToiFloor > 0 || (t.Id > 91000 && t.Id <= 91100)).ToList();
            var townIds = new HashSet<int>(towns.Select(t => t.Id));
            var oumIds = new HashSet<int>(oumList.Select(t => t.Id));
            var antIds = new HashSet<int>(antList.Select(t => t.Id));
            var toiIds = new HashSet<int>(toiList.Select(t => t.Id));
            var huntList = _huntTeleports.Where(t => !townIds.Contains(t.Id) && !oumIds.Contains(t.Id) && !antIds.Contains(t.Id) && !toiIds.Contains(t.Id)).ToList();

            foreach (var t in towns)
            {
                var nm = string.IsNullOrWhiteSpace(t.Name) ? $"地圖 {t.Map}" : t.Name;
                var xy = (t.X.HasValue && t.Y.HasValue) ? $" {t.X.Value},{t.Y.Value}" : "";
                allOpts.Add(new MoveAllDestOption
                {
                    Key = $"tp:{t.Id}",
                    Kind = "town",
                    TeleportId = t.Id,
                    MapId = t.Map,
                    X = t.X,
                    Y = t.Y,
                    SpotName = nm,
                    Display = $"🏘 [城鎮] {nm} (圖{t.Map}{xy})",
                    SearchText = $"{nm} {t.Kind} {t.Map} 城鎮 村莊 安全區"
                });
            }

            for (var i = 0; i < _huntBookmarks.Count; i++)
            {
                var b = _huntBookmarks[i];
                allOpts.Add(new MoveAllDestOption
                {
                    Key = $"bm:{i}:{b.Name}",
                    Kind = "bookmark",
                    MapId = b.Map,
                    X = b.X,
                    Y = b.Y,
                    SpotName = b.Name,
                    Display = $"📌 [書籤] {b.Name} [圖{b.Map} {b.X},{b.Y}]",
                    SearchText = $"{b.Name} {b.Map} 書籤"
                });
            }

            foreach (var t in oumList)
            {
                var isCav = t.Cav450Portal || t.Id == 93400;
                var isLas = t.LasPortal || (t.Id >= 93450 && t.Id <= 93599);
                var nm = string.IsNullOrWhiteSpace(t.Name) ? (isLas ? $"拉斯塔巴德 圖{t.Map}" : (isCav ? "大洞穴·北區（拉門進入）" : $"歐姆地監 圖{t.Map}")) : t.Name;
                var hint = string.IsNullOrWhiteSpace(t.RouteHint) ? (isLas ? "拉斯塔巴德全系列自動跑傳點" : (isCav ? "拉斯塔巴德正門(264)→大洞穴北區(33005,32763)" : "大洞穴→隱遁地區→歐姆村→傳點")) : t.RouteHint;
                var ico = isCav ? "🏔" : "🏰";
                var kw = isLas ? $"拉斯塔巴德 拉洞 地監 跨圖地監 地下監獄 監獄 暗殺軍 地下通道 競技場 魔獸 法令 冥法 惡靈 長老 黑暗結界 1F 2F 3F 4F {hint}"
                    : (isCav ? "大洞穴 大洞穴北區 北邊 拉斯塔巴德 拉門 正門 跨圖地監 400 450" : "歐姆 歐姆地監 歐姆洞穴 隱遁 隱遁者 狄亞得 大洞穴 拉洞 跨圖地監");
                var tag = isLas ? "[拉斯塔巴德]" : "[跨圖地監]";
                allOpts.Add(new MoveAllDestOption
                {
                    Key = $"tp:{t.Id}",
                    Kind = "teleport",
                    TeleportId = t.Id,
                    IsOumPortal = !isCav && !isLas,
                    MapId = t.Map,
                    SpotName = nm,
                    Display = $"{ico} {tag} {nm} [圖{t.Map} · {hint}]",
                    SearchText = $"{nm} {kw} {t.Map}"
                });
            }

            foreach (var t in antList)
            {
                var nm = string.IsNullOrWhiteSpace(t.Name) ? $"巨蟻洞穴 圖{t.Map}" : t.Name;
                var pxy = (t.PortalX.HasValue && t.PortalY.HasValue) ? $" · 入口{t.PortalX.Value},{t.PortalY.Value}" : "";
                allOpts.Add(new MoveAllDestOption
                {
                    Key = $"tp:{t.Id}",
                    Kind = "ant",
                    TeleportId = t.Id,
                    IsAntPortal = true,
                    MapId = t.Map,
                    SpotName = nm,
                    Display = $"🐜 [巨蟻洞穴] {nm} [圖{t.Map}{pxy}]",
                    SearchText = $"{nm} 巨蟻 螞蟻 蟻洞 沙漠 {t.Map} {t.PortalX} {t.PortalY}"
                });
            }

            foreach (var t in toiList)
            {
                var fl = t.ToiFloor > 0 ? t.ToiFloor : (t.Id - 91000);
                var nm = string.IsNullOrWhiteSpace(t.Name) ? $"傲慢之塔 {fl}樓" : t.Name;
                allOpts.Add(new MoveAllDestOption
                {
                    Key = $"tp:{t.Id}",
                    Kind = "toi",
                    TeleportId = t.Id,
                    ToiFloor = fl,
                    MapId = t.Map,
                    SpotName = nm,
                    Display = $"🧗 [傲慢] {nm} [圖{t.Map}]",
                    SearchText = $"{nm} 傲慢 {fl}樓 {fl}F {t.Map}"
                });
            }

            foreach (var t in huntList)
            {
                var nm = string.IsNullOrWhiteSpace(t.Name) ? $"地圖 {t.Map}" : t.Name;
                var xy = (t.X.HasValue && t.Y.HasValue) ? $" {t.X.Value},{t.Y.Value}" : "";
                var kindLbl = string.IsNullOrWhiteSpace(t.Kind) ? "傳送" : t.Kind;
                allOpts.Add(new MoveAllDestOption
                {
                    Key = $"tp:{t.Id}",
                    Kind = "teleport",
                    TeleportId = t.Id,
                    MapId = t.Map,
                    X = t.X,
                    Y = t.Y,
                    SpotName = nm,
                    Display = $"🗺 [{kindLbl}] {nm} (圖{t.Map}{xy})",
                    SearchText = $"{nm} {t.Kind} {t.Map} 狩獵 傳送"
                });
            }

            List<MoveAllDestOption> filtered;
            if (string.IsNullOrEmpty(q))
            {
                filtered = allOpts;
            }
            else
            {
                filtered = allOpts
                    .Where(o => o.Kind == "manual" || ContainsCI(o.Display, q) || ContainsCI(o.SearchText, q))
                    .ToList();
            }

            _syncingMaUi = true;
            try
            {
                MaDestCombo.ItemsSource = filtered;
                var match = filtered.FirstOrDefault(o => o.Key == prevKey);
                if (match == null)
                {
                    match = !string.IsNullOrEmpty(q) && filtered.Count > 1 ? filtered[1] : filtered.FirstOrDefault();
                }
                MaDestCombo.SelectedItem = match;
                if (match != null && match.Kind != "manual" && !string.IsNullOrEmpty(q) && prevKey != match.Key)
                {
                    ApplyMoveAllOptionToBoxes(match);
                }
            }
            finally
            {
                _syncingMaUi = false;
            }
            }
        }

        if (!updateQuick) return;

        var baseBtnStyle = TryFindResource("DarkBtn") as Style;
        var goldBtnStyle = TryFindResource("GoldBtn") as Style;

        // 1. Rebuild dedicated ⭐ 常用練功地點紀錄 bar (always visible with quick-add buttons + inline chip actions)
        if (MaCustomSpotsPanel != null)
        {
            var csb = new StringBuilder();
            foreach (var l in _customLocations)
                csb.Append(l.Id).Append(':').Append(l.Name).Append('@').Append(l.MapId).Append(',').Append(l.X).Append(',').Append(l.Y).Append(',').Append(l.DefaultAutoMode).Append(',').Append(l.Pinned ? 1 : 0).Append(',').Append(l.Note).Append('|');
            var customSig = csb.ToString();
            if (force || customSig != _maCustomSig)
            {
                _maCustomSig = customSig;
                MaCustomSpotsPanel.Children.Clear();
                MaCustomSpotsPanel.Children.Add(new TextBlock
                {
                    Text = $"⭐ 常用練功地點 ({_customLocations.Count})：",
                    FontSize = 11.5,
                    FontWeight = FontWeights.Bold,
                    Foreground = Fmt.BrushOf("#FCD34D"),
                    VerticalAlignment = VerticalAlignment.Center,
                    Margin = new Thickness(0, 0, 6, 2)
                });

                var addCurBtn = new Button
                {
                    Content = "＋ 紀錄目前輸入",
                    Style = goldBtnStyle ?? baseBtnStyle,
                    FontSize = 11,
                    Padding = new Thickness(7, 2.5, 7, 2.5),
                    Margin = new Thickness(0, 0, 5, 2),
                    ToolTip = "將上方輸入的地圖／座標與掛機模式儲存為常用練功地點（與網頁主控台及 AI 共享）"
                };
                addCurBtn.Click += (s, e) => MaSaveSpotBtn_Click(s, e);
                MaCustomSpotsPanel.Children.Add(addCurBtn);

                var addCharBtn = new Button
                {
                    Content = "📍 紀錄角色現位",
                    Style = baseBtnStyle,
                    Background = Fmt.BrushOf("#1A2D44"),
                    BorderBrush = Fmt.BrushOf("#3B7AB8"),
                    Foreground = Fmt.BrushOf("#E0F2FE"),
                    FontSize = 11,
                    Padding = new Thickness(7, 2.5, 7, 2.5),
                    Margin = new Thickness(0, 0, 7, 2),
                    ToolTip = "直接抓取目前選中（或首位勾選／在線）角色所在的地圖與座標，一鍵存為常用練功地點"
                };
                addCharBtn.Click += async (_, _) => await SafeUiAsync(() => SaveCharCurrentSpotAsync(), "紀錄角色現位");
                MaCustomSpotsPanel.Children.Add(addCharBtn);

                if (_customLocations.Count == 0)
                {
                    MaCustomSpotsPanel.Children.Add(new TextBlock
                    {
                        Text = "尚無紀錄（點左側按鈕新增，或點下方「最近前往記憶」的 +⭐ 一鍵收藏）",
                        FontSize = 11,
                        Foreground = Fmt.BrushOf("#93A7C2"),
                        VerticalAlignment = VerticalAlignment.Center,
                        Margin = new Thickness(2, 0, 0, 2)
                    });
                }
                else
                {
                    foreach (var loc in _customLocations)
                    {
                        var captured = loc;
                        var coordTxt = (loc.X.HasValue && loc.Y.HasValue) ? $" {loc.X.Value},{loc.Y.Value}" : "";
                        var modeIco = loc.DefaultAutoMode == "game" ? " 🤖" : (loc.DefaultAutoMode == "edison" ? " ⚙" : "");
                        var pinIco = loc.Pinned ? "📌" : "⭐";

                        // Avoid repeating coordinates when Name already embeds (x,y)
                        var hasCoordsInName = loc.X.HasValue && loc.Y.HasValue
                            && loc.Name.Contains(loc.X.Value.ToString(), StringComparison.Ordinal)
                            && loc.Name.Contains(loc.Y.Value.ToString(), StringComparison.Ordinal);
                        var shortName = loc.Name.Length > 28 ? loc.Name[..27] + "…" : loc.Name;
                        var chipLabel = hasCoordsInName
                            ? $"{pinIco} {shortName} [圖{loc.MapId}]{modeIco}"
                            : $"{pinIco} {shortName} [{loc.MapId}{(string.IsNullOrEmpty(coordTxt) ? "" : $":{loc.X!.Value},{loc.Y!.Value}")}]{modeIco}";

                        var chipBorder = new Border
                        {
                            Background = Fmt.BrushOf(loc.Pinned ? "#241B0D" : "#18140C"),
                            BorderBrush = Fmt.BrushOf(loc.Pinned ? "#D97706" : "#4A3918"),
                            BorderThickness = new Thickness(1),
                            CornerRadius = new CornerRadius(11),
                            Padding = new Thickness(4, 1, 4, 1),
                            Margin = new Thickness(0, 0, 5, 2)
                        };
                        var chipRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

                        var goBtn = new Button
                        {
                            Content = chipLabel,
                            Background = Brushes.Transparent,
                            BorderThickness = new Thickness(0),
                            Foreground = Fmt.BrushOf("#FDE68A"),
                            FontSize = 11,
                            FontWeight = loc.Pinned ? FontWeights.SemiBold : FontWeights.Normal,
                            Padding = new Thickness(4, 1, 3, 1),
                            Cursor = System.Windows.Input.Cursors.Hand,
                            ToolTip = $"左鍵：立即全體前往「{loc.Name}」[圖{loc.MapId}{coordTxt}]"
                                + (string.IsNullOrWhiteSpace(loc.MapName) ? "" : $" · {loc.MapName}")
                                + (string.IsNullOrWhiteSpace(loc.Note) ? "" : $"\n備註：{loc.Note}")
                                + (loc.UseCount > 0 ? $"\n已使用 {loc.UseCount} 次" : "")
                                + "\n右側按鈕：📋 帶入座標 · ★ 置頂 · ✎ 編輯 · × 刪除"
                        };
                        goBtn.Click += async (_, _) => await SafeUiAsync(() =>
                        {
                            SelectMoveAllAutoMode(captured.DefaultAutoMode);
                            return DispatchMoveAllAsync(new Dictionary<string, object?>
                            {
                                ["mapId"] = captured.MapId,
                                ["mapName"] = captured.MapName,
                                ["x"] = captured.X,
                                ["y"] = captured.Y,
                                ["teleportId"] = captured.TeleportId,
                                ["toiFloor"] = captured.ToiFloor,
                                ["spotName"] = captured.Name
                            }, $"{pinIco} {captured.Name}");
                        }, "一鍵前往常用地點");

                        Button MakeMiniAct(string text, string tip, string fgHex, RoutedEventHandler onClick)
                        {
                            var b = new Button
                            {
                                Content = text,
                                Background = Brushes.Transparent,
                                BorderThickness = new Thickness(0),
                                Foreground = Fmt.BrushOf(fgHex),
                                FontSize = 10.5,
                                Padding = new Thickness(3, 1, 3, 1),
                                Cursor = System.Windows.Input.Cursors.Hand,
                                ToolTip = tip
                            };
                            b.Click += onClick;
                            return b;
                        }

                        var loadBtn = MakeMiniAct("📋", "僅載入座標到上方輸入欄（不立即移動）", "#93C5FD", (_, _) => LoadCustomLocationToBoxes(captured));
                        var pinBtn = MakeMiniAct(loc.Pinned ? "★" : "☆", loc.Pinned ? "取消置頂" : "置頂此常用地點", loc.Pinned ? "#FBBF24" : "#9CA3AF",
                            async (_, _) => await SafeUiAsync(() => PinCustomLocationAsync(captured, !captured.Pinned), "置頂常用地點"));
                        var editBtn = MakeMiniAct("✎", "修改名稱／備註", "#CBD5E1",
                            async (_, _) => await SafeUiAsync(() => EditCustomLocationAsync(captured), "編輯常用地點"));
                        var delBtn = MakeMiniAct("×", $"移除常用地點「{loc.Name}」", "#FCA5A5",
                            async (_, _) => await SafeUiAsync(() => DeleteCustomLocationAsync(captured), "刪除常用地點"));

                        var cm = new ContextMenu { Style = TryFindResource("DarkMenu") as Style };
                        var loadMi = new MenuItem { Header = "📋 僅載入座標到輸入欄（不立即移動）", Style = TryFindResource("DarkMenuItem") as Style };
                        loadMi.Click += (_, _) => LoadCustomLocationToBoxes(captured);
                        var pinMi = new MenuItem { Header = captured.Pinned ? "☆ 取消置頂" : "📌 置頂此常用地點", Style = TryFindResource("DarkMenuItem") as Style };
                        pinMi.Click += async (_, _) => await SafeUiAsync(() => PinCustomLocationAsync(captured, !captured.Pinned), "置頂常用地點");
                        var editMi = new MenuItem { Header = "✎ 修改名稱／備註", Style = TryFindResource("DarkMenuItem") as Style };
                        editMi.Click += async (_, _) => await SafeUiAsync(() => EditCustomLocationAsync(captured), "編輯常用地點");
                        var delMi = new MenuItem { Header = $"🗑 刪除常用地點「{loc.Name}」", Style = TryFindResource("DarkMenuItem") as Style };
                        delMi.Click += async (_, _) => await SafeUiAsync(() => DeleteCustomLocationAsync(captured), "刪除常用地點");
                        cm.Items.Add(loadMi);
                        cm.Items.Add(pinMi);
                        cm.Items.Add(editMi);
                        cm.Items.Add(new Separator());
                        cm.Items.Add(delMi);
                        chipBorder.ContextMenu = cm;

                        chipRow.Children.Add(goBtn);
                        chipRow.Children.Add(loadBtn);
                        chipRow.Children.Add(pinBtn);
                        chipRow.Children.Add(editBtn);
                        chipRow.Children.Add(delBtn);
                        chipBorder.Child = chipRow;
                        MaCustomSpotsPanel.Children.Add(chipBorder);
                    }
                }
            }
            if (MaSubCustomBtn != null)
                MaSubCustomBtn.Content = _customLocations.Count > 0 ? $"⭐ 常用地點 ({_customLocations.Count})" : "⭐ 常用地點";
        }

        // 2. Rebuild quick town shortcuts strip
        var qsb = new StringBuilder();
        var quickTowns = _huntTeleports.Where(IsTownTeleport).Take(8).ToList();
        if (MaSubTownBtn != null)
            MaSubTownBtn.Content = quickTowns.Count > 0 ? $"⚡ 一鍵城鎮 ({quickTowns.Count})" : "⚡ 一鍵城鎮";
        foreach (var t in quickTowns)
            qsb.Append(t.Id).Append(':').Append(t.Name).Append('@').Append(t.Map).Append('|');
        var quickSig = qsb.ToString();
        if (force || quickSig != _maQuickSig)
        {
            _maQuickSig = quickSig;
            MaQuickSpotsPanel.Children.Clear();
            MaQuickSpotsPanel.Children.Add(new TextBlock
            {
                Text = "⚡ 一鍵快移：",
                FontSize = 10.8,
                FontWeight = FontWeights.SemiBold,
                Foreground = Fmt.BrushOf("#7E8DA6"),
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 5, 0)
            });

            foreach (var town in quickTowns)
            {
                var captured = town;
                var nm = string.IsNullOrWhiteSpace(town.Name) ? $"圖{town.Map}" : town.Name;
                var btn = new Button
                {
                    Content = $"🏘 {nm}",
                    Style = baseBtnStyle,
                    Background = Fmt.BrushOf("#121824"),
                    BorderBrush = Fmt.BrushOf("#253248"),
                    Foreground = Fmt.BrushOf("#CBD5E1"),
                    FontSize = 11,
                    Padding = new Thickness(7, 2, 7, 2),
                    Margin = new Thickness(0, 0, 5, 2),
                    ToolTip = $"點擊立即全體傳送／前往城鎮「{nm}」(圖{town.Map})"
                };
                btn.Click += async (_, _) => await SafeUiAsync(() => DispatchMoveAllAsync(new Dictionary<string, object?>
                {
                    ["mapId"] = captured.Map,
                    ["x"] = captured.X,
                    ["y"] = captured.Y,
                    ["teleportId"] = captured.Id,
                    ["spotName"] = nm
                }, $"🏘 {nm}"), "一鍵前往城鎮");
                MaQuickSpotsPanel.Children.Add(btn);
            }
        }

        // 3. Rebuild Recent Destinations auto-memory strip (with inline +⭐ quick-save button!)
        if (MaRecentSpotsPanel != null)
        {
            if (MaSubRecentBtn != null)
                MaSubRecentBtn.Content = _recentLocations.Count > 0 ? $"🕒 最近記憶 ({_recentLocations.Count})" : "🕒 最近記憶";
            var rsb = new StringBuilder();
            foreach (var r in _recentLocations) rsb.Append(r.Id).Append(':').Append(r.Name).Append('@').Append(r.MapId).Append(',').Append(r.X).Append(',').Append(r.Y).Append('|');
            var rSig = rsb.ToString();
            if (force || rSig != _maRecentSig)
            {
                _maRecentSig = rSig;
                MaRecentSpotsPanel.Children.Clear();
                if (_recentLocations.Count == 0)
                {
                    MaRecentSpotsPanel.Children.Add(new TextBlock
                    {
                        Text = "🕒 尚無最近前往紀錄",
                        FontSize = 10.8,
                        Foreground = Fmt.BrushOf("#7E8DA6"),
                        VerticalAlignment = VerticalAlignment.Center
                    });
                }
                else
                {
                    MaRecentSpotsPanel.Children.Add(new TextBlock
                    {
                        Text = "🕒 最近記憶：",
                        FontSize = 10.5,
                        FontWeight = FontWeights.SemiBold,
                        Foreground = Fmt.BrushOf("#7DD3FC"),
                        VerticalAlignment = VerticalAlignment.Center,
                        Margin = new Thickness(0, 0, 5, 2)
                    });
                    foreach (var rec in _recentLocations.Take(8))
                    {
                        var captured = rec;
                        var cTxt = (rec.X.HasValue && rec.Y.HasValue) ? $":{rec.X.Value},{rec.Y.Value}" : "";
                        var recBorder = new Border
                        {
                            Background = Fmt.BrushOf("#101722"),
                            BorderBrush = Fmt.BrushOf("#23334B"),
                            BorderThickness = new Thickness(1),
                            CornerRadius = new CornerRadius(11),
                            Padding = new Thickness(3, 1, 3, 1),
                            Margin = new Thickness(0, 0, 4, 2)
                        };
                        var recRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
                        var goRecBtn = new Button
                        {
                            Content = $"{rec.Name} [{rec.MapId}{cTxt}]",
                            Background = Brushes.Transparent,
                            BorderThickness = new Thickness(0),
                            Foreground = Fmt.BrushOf("#BAE6FD"),
                            FontSize = 10.5,
                            Padding = new Thickness(4, 1, 3, 1),
                            Cursor = System.Windows.Input.Cursors.Hand,
                            ToolTip = $"左鍵：立即再次前往「{rec.Name}」[圖{rec.MapId}{cTxt}]\n點右側 +⭐ 可永久存為常用練功地點"
                        };
                        goRecBtn.Click += async (_, _) => await SafeUiAsync(() =>
                        {
                            SelectMoveAllAutoMode(captured.DefaultAutoMode);
                            return DispatchMoveAllAsync(new Dictionary<string, object?>
                            {
                                ["mapId"] = captured.MapId,
                                ["x"] = captured.X,
                                ["y"] = captured.Y,
                                ["teleportId"] = captured.TeleportId,
                                ["toiFloor"] = captured.ToiFloor,
                                ["spotName"] = captured.Name
                            }, $"🕒 {captured.Name}");
                        }, "再次前往最近地點");
                        var starRecBtn = new Button
                        {
                            Content = "+⭐",
                            Background = Brushes.Transparent,
                            BorderThickness = new Thickness(0),
                            Foreground = Fmt.BrushOf("#FCD34D"),
                            FontSize = 10.5,
                            FontWeight = FontWeights.Bold,
                            Padding = new Thickness(3, 1, 4, 1),
                            Cursor = System.Windows.Input.Cursors.Hand,
                            ToolTip = $"將「{rec.Name}」永久收藏至 ⭐ 常用練功地點"
                        };
                        starRecBtn.Click += async (_, _) => await SafeUiAsync(() => PromoteRecentLocationAsync(captured), "存為常用地點");
                        var cm = new ContextMenu { Style = TryFindResource("DarkMenu") as Style };
                        var saveMi = new MenuItem { Header = $"⭐ 存為永久常用練功點「{rec.Name}」", Style = TryFindResource("DarkMenuItem") as Style };
                        saveMi.Click += async (_, _) => await SafeUiAsync(() => PromoteRecentLocationAsync(captured), "存為常用地點");
                        var loadMi = new MenuItem { Header = "📋 僅載入座標到輸入欄", Style = TryFindResource("DarkMenuItem") as Style };
                        loadMi.Click += (_, _) => LoadCustomLocationToBoxes(captured);
                        var clrMi = new MenuItem { Header = "🧹 清空最近前往紀錄", Style = TryFindResource("DarkMenuItem") as Style };
                        clrMi.Click += async (_, _) => await SafeUiAsync(ClearRecentLocationsAsync, "清空最近紀錄");
                        cm.Items.Add(saveMi);
                        cm.Items.Add(loadMi);
                        cm.Items.Add(new Separator());
                        cm.Items.Add(clrMi);
                        recBorder.ContextMenu = cm;
                        recRow.Children.Add(goRecBtn);
                        recRow.Children.Add(starRecBtn);
                        recBorder.Child = recRow;
                        MaRecentSpotsPanel.Children.Add(recBorder);
                    }
                    var clrBtn = new Button
                    {
                        Content = "🧹 清紀錄",
                        Style = baseBtnStyle,
                        FontSize = 10.5,
                        Padding = new Thickness(6, 1.5, 6, 1.5),
                        Margin = new Thickness(2, 0, 0, 2),
                        ToolTip = "清空最近前往記憶列表（不影響 ⭐ 常用練功地點）"
                    };
                    clrBtn.Click += async (_, _) => await SafeUiAsync(ClearRecentLocationsAsync, "清空最近紀錄");
                    MaRecentSpotsPanel.Children.Add(clrBtn);
                }
            }
        }
    }

    private void SelectMoveAllAutoMode(string? mode)
    {
        if (MaAutoModeCombo == null || string.IsNullOrWhiteSpace(mode)) return;
        for (int i = 0; i < MaAutoModeCombo.Items.Count; i++)
        {
            if (MaAutoModeCombo.Items[i] is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), mode, StringComparison.OrdinalIgnoreCase))
            {
                MaAutoModeCombo.SelectedIndex = i;
                return;
            }
        }
    }

    private void LoadCustomLocationToBoxes(CustomLocationItem loc)
    {
        _syncingMaUi = true;
        try
        {
            if (MaMapBox != null) MaMapBox.Text = loc.MapId.ToString();
            if (MaXBox != null) MaXBox.Text = loc.X.HasValue ? loc.X.Value.ToString() : "";
            if (MaYBox != null) MaYBox.Text = loc.Y.HasValue ? loc.Y.Value.ToString() : "";
            SelectMoveAllAutoMode(loc.DefaultAutoMode);
            _maLastPickedMapName = string.IsNullOrWhiteSpace(loc.MapName) ? loc.Name : loc.MapName;
        }
        finally { _syncingMaUi = false; }
        ShowToast($"📋 已載入記憶地點「{loc.Name}」圖{loc.MapId}{(loc.X.HasValue && loc.Y.HasValue ? $" ({loc.X},{loc.Y})" : "")}", 3.5);
    }

    private async Task PinCustomLocationAsync(CustomLocationItem loc, bool pinned)
    {
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/locations", new Dictionary<string, object?> { ["action"] = "pin", ["id"] = loc.Id, ["pinned"] = pinned });
        ApplyLocationsResponse(txt, pinned ? $"📌 已置頂「{loc.Name}」" : $"已取消置頂「{loc.Name}」");
    }

    private async Task EditCustomLocationAsync(CustomLocationItem loc)
    {
        var nm = ShowDarkPromptDialog("✎ 編輯常用地點名稱", "請輸入新的常用地點名稱：", loc.Name);
        if (string.IsNullOrWhiteSpace(nm)) return;
        var note = ShowDarkPromptDialog("📝 編輯地點備註", "請輸入地點備註（可留空，例如：打幣快／組隊點）：", loc.Note ?? "");
        if (note == null) return;
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/locations", new Dictionary<string, object?>
        {
            ["action"] = "edit",
            ["item"] = new Dictionary<string, object?>
            {
                ["id"] = loc.Id, ["name"] = nm.Trim(), ["mapId"] = loc.MapId, ["mapName"] = loc.MapName,
                ["x"] = loc.X, ["y"] = loc.Y, ["teleportId"] = loc.TeleportId, ["toiFloor"] = loc.ToiFloor,
                ["defaultAutoMode"] = loc.DefaultAutoMode, ["category"] = loc.Category, ["note"] = note.Trim(), ["pinned"] = loc.Pinned
            }
        });
        ApplyLocationsResponse(txt, $"💾 已更新常用地點「{nm.Trim()}」");
    }

    private async Task PromoteRecentLocationAsync(CustomLocationItem rec)
    {
        var nm = ShowDarkPromptDialog("⭐ 存為永久常用練功點", "請輸入常用練功地點名稱：", rec.Name);
        if (string.IsNullOrWhiteSpace(nm)) return;
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/locations", new Dictionary<string, object?>
        {
            ["action"] = "save",
            ["name"] = nm.Trim(), ["mapId"] = rec.MapId, ["mapName"] = rec.MapName,
            ["x"] = rec.X, ["y"] = rec.Y, ["teleportId"] = rec.TeleportId, ["toiFloor"] = rec.ToiFloor,
            ["defaultAutoMode"] = rec.DefaultAutoMode, ["category"] = "練功"
        });
        ApplyLocationsResponse(txt, $"⭐ 已記憶常用練功點「{nm.Trim()}」");
    }

    private async Task ClearRecentLocationsAsync()
    {
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/locations", new Dictionary<string, object?> { ["action"] = "clear-recent" });
        ApplyLocationsResponse(txt, "🧹 已清空最近前往紀錄");
    }

    private void ApplyLocationsResponse(string txt, string fallbackToast)
    {
        try
        {
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
            var root = doc.RootElement;
            if (root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True)
            {
                if (root.TryGetProperty("items", out var itemsEl) && itemsEl.ValueKind == JsonValueKind.Array)
                    _customLocations = JsonSerializer.Deserialize<List<CustomLocationItem>>(itemsEl.GetRawText(), JsonOpts) ?? new();
                if (root.TryGetProperty("recent", out var recEl) && recEl.ValueKind == JsonValueKind.Array)
                    _recentLocations = JsonSerializer.Deserialize<List<CustomLocationItem>>(recEl.GetRawText(), JsonOpts) ?? new();
                RefreshMoveAllUi(force: true);
                var msg = root.TryGetProperty("msg", out var mEl) ? mEl.GetString() : null;
                ShowToast(string.IsNullOrWhiteSpace(msg) ? fallbackToast : msg, 4);
            }
        }
        catch { }
    }

    private void ApplyMoveAllOptionToBoxes(MoveAllDestOption opt)
    {
        if (MaMapBox == null || MaXBox == null || MaYBox == null) return;
        MaMapBox.Text = opt.MapId.HasValue ? opt.MapId.Value.ToString() : "";
        if (opt.ToiFloor > 0 || opt.IsAntPortal || opt.IsOumPortal)
        {
            MaXBox.Text = "";
            MaYBox.Text = "";
        }
        else
        {
            MaXBox.Text = opt.X.HasValue ? opt.X.Value.ToString() : "";
            MaYBox.Text = opt.Y.HasValue ? opt.Y.Value.ToString() : "";
        }
    }

    private void MaSearchBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        var empty = string.IsNullOrEmpty(MaSearchBox?.Text);
        if (MaSearchPlaceholder != null) MaSearchPlaceholder.Visibility = empty ? Visibility.Visible : Visibility.Collapsed;
        if (MaSearchClearBtn != null) MaSearchClearBtn.Visibility = empty ? Visibility.Collapsed : Visibility.Visible;
        if (!IsLoaded) return;
        RefreshMoveAllUi(force: true, updateDest: true, updateQuick: false);
    }

    private void MaSearchClearBtn_Click(object sender, RoutedEventArgs e)
    {
        if (MaSearchBox != null)
        {
            MaSearchBox.Text = "";
            MaSearchBox.Focus();
        }
    }

    private void MaInput_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter && Keyboard.Modifiers == ModifierKeys.None)
        {
            e.Handled = true;
            MaGoBtn_Click(sender, new RoutedEventArgs());
            return;
        }
        if (e.Key == Key.Escape && ReferenceEquals(sender, MaSearchBox) && !string.IsNullOrEmpty(MaSearchBox?.Text))
        {
            e.Handled = true;
            MaSearchBox.Text = "";
        }
    }

    private void MaDestCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!IsLoaded || _syncingMaUi) return;
        if (MaDestCombo?.SelectedItem is not MoveAllDestOption opt || opt.Kind == "manual") return;
        _syncingMaUi = true;
        try
        {
            ApplyMoveAllOptionToBoxes(opt);
        }
        finally
        {
            _syncingMaUi = false;
        }
    }

    private void MaCoordBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (!IsLoaded || _syncingMaUi) return;
        if (MaDestCombo?.SelectedItem is MoveAllDestOption cur && cur.Kind != "manual")
        {
            if (MaDestCombo.ItemsSource is IEnumerable<MoveAllDestOption> items)
            {
                var manual = items.FirstOrDefault(x => x.Kind == "manual");
                if (manual != null)
                {
                    _syncingMaUi = true;
                    try { MaDestCombo.SelectedItem = manual; }
                    finally { _syncingMaUi = false; }
                }
            }
        }
    }

    private async Task<(int StatusCode, string Body)> PostMonitorJsonAsync(string apiPath, object body)
    {
        var json = JsonSerializer.Serialize(body);
        for (int attempt = 0; attempt < 2; attempt++)
        {
            var prevPort = _port;
            var url = $"http://127.0.0.1:{prevPort}{apiPath}";
            using var req = new HttpRequestMessage(HttpMethod.Post, url)
            {
                Content = new StringContent(json, Encoding.UTF8, "application/json")
            };
            if (!string.IsNullOrEmpty(_token)) req.Headers.TryAddWithoutValidation("X-Edison-Token", _token);
            HttpResponseMessage resp;
            try
            {
                resp = await _http.SendAsync(req, _cts.Token);
            }
            catch (HttpRequestException ex) when (attempt == 0 && ex.InnerException is System.Net.Sockets.SocketException se && se.SocketErrorCode == System.Net.Sockets.SocketError.ConnectionRefused)
            {
                if (LoadSyncConfig() && _port != prevPort) continue;
                throw;
            }
            using (resp)
            {
                if (resp.StatusCode == HttpStatusCode.Unauthorized && attempt == 0)
                {
                    LoadSyncConfig();
                    continue;
                }
                var txt = await resp.Content.ReadAsStringAsync(_cts.Token);
                return ((int)resp.StatusCode, txt);
            }
        }
        return (401, "{\"ok\":false,\"error\":\"UNAUTHORIZED\"}");
    }

    private static string FormatMonitorApiFailure(int statusCode, JsonElement root, string fallbackLabel)
    {
        var msg = root.TryGetProperty("msg", out var mEl) ? (mEl.GetString() ?? "") : "";
        if (!string.IsNullOrWhiteSpace(msg)) return msg;
        var err = root.TryGetProperty("error", out var eEl) ? (eEl.GetString() ?? "") : "";
        if (statusCode == 404 || string.Equals(err, "NOT_FOUND", StringComparison.OrdinalIgnoreCase))
            return $"{fallbackLabel}：本機 edison-local-sync 尚未重啟至最新版（HTTP 404），請重啟同步服務";
        if (statusCode == 401 || string.Equals(err, "UNAUTHORIZED", StringComparison.OrdinalIgnoreCase))
            return $"{fallbackLabel}：Token 驗證未通過（HTTP 401），請重啟同步服務";
        return string.IsNullOrWhiteSpace(err) ? $"{fallbackLabel}（HTTP {statusCode}）" : $"{fallbackLabel}（{err}）";
    }

    private async Task DispatchMoveAllAsync(Dictionary<string, object?> destPayload, string displayLabel)
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLabel)) return;
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return; }

        var autoMode = GetMoveAllAutoMode();
        var inPlaceAuto = autoMode != "none" && (MaInPlaceCheck?.IsChecked != false);
        var modeTxt = autoMode == "game" ? (inPlaceAuto ? "抵達原地開內建AUTO" : "抵達開內建AUTO") : (autoMode == "edison" ? (inPlaceAuto ? "抵達原地開修改器AUTO" : "抵達開修改器AUTO") : "僅移動集結");
        var rawRad = (GhRadiusBox?.Text ?? "").Trim();
        var patrolRadius = int.TryParse(rawRad, out var rv) ? Math.Clamp(rv, 2, 60) : 0;
        var staggerMs = int.TryParse((GhStaggerBox?.Text ?? "").Trim(), out var sv) ? Math.Clamp(sv, 0, 5000) : 650;
        var skipPk = SkipPkToggle?.IsChecked == true;
        var includeNa = autoMode == "game" && GhApplyNativeAutoCheck?.IsChecked == true && _savedGroupNativeAutoPatch != null;

        var body = new Dictionary<string, object?>(destPayload)
        {
            ["targets"] = targets,
            ["autoMode"] = autoMode,
            ["inPlaceAuto"] = inPlaceAuto,
            ["patrolRadius"] = patrolRadius,
            ["arriveRadius"] = 2,
            ["staggerMs"] = staggerMs,
            ["skipPk"] = skipPk
        };
        if (includeNa) body["nativeAutoPatch"] = _savedGroupNativeAutoPatch;

        ShowToast($"🚀 正在派發【{scopeLabel}】前往 {displayLabel}（{modeTxt}）...");
        var (statusCode, txt) = await PostMonitorJsonAsync("/api/monitor/move-all", body);
        using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
        var root = doc.RootElement;
        var ok = root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
        var msg = root.TryGetProperty("msg", out var mEl) ? (mEl.GetString() ?? "") : "";
        if (root.TryGetProperty("moveAll", out var maEl) && maEl.ValueKind == JsonValueKind.Object)
        {
            try
            {
                var parsedMa = JsonSerializer.Deserialize<MonitorMoveAllState>(maEl.GetRawText(), JsonOpts);
                if (parsedMa != null)
                {
                    _moveAll = parsedMa;
                    RefreshMoveAllDiagUi(force: true);
                }
            }
            catch { }
        }
        if (ok)
        {
            ShowToast(string.IsNullOrWhiteSpace(msg) ? $"📍 已派發【{scopeLabel}】前往 {displayLabel}（{modeTxt}）" : msg, 5.5);
            AddAlertEvent("info", "全體前往", scopeLabel, string.IsNullOrWhiteSpace(msg) ? $"前往 {displayLabel}（{modeTxt}）" : msg);
        }
        else
        {
            ShowToast($"⚠ {FormatMonitorApiFailure(statusCode, root, "派發全體前往失敗")}", 6);
        }
    }

    private void RefreshMoveAllDiagUi(bool force = false)
    {
        if (MaStatusBar == null || MaDiagPanel == null) return;
        var st = _moveAll;
        if (st == null || !st.Active)
        {
            MaStatusBar.Visibility = Visibility.Collapsed;
            MaDiagPanel.Visibility = Visibility.Collapsed;
            _maDiagSig = "";
            return;
        }

        MaStatusBar.Visibility = Visibility.Visible;
        var members = st.Members ?? new List<MonitorMoveAllMemberItem>();
        var unarrived = st.UnarrivedCount;
        var inFlight = st.MovingCount + st.QueuedCount;
        var retryable = members.Count(m => IsMoveRetryCandidate(m, false));
        var pkSkippedCnt = members.Count(m => string.Equals(m.Code, "pk-skipped", StringComparison.Ordinal));

        if (unarrived > 0 && (inFlight == 0 || st.ElapsedSec >= 6) && !string.Equals(_maDiagAutoOpenedMission, st.MissionId, StringComparison.Ordinal))
        {
            _maDiagOpen = true;
            _maDiagAutoOpenedMission = st.MissionId ?? "";
        }

        MaStatusText.Text = string.IsNullOrWhiteSpace(st.StatusText)
            ? $"📍 全體前往：{st.ArrivedCount}/{st.MoverCount} 抵達"
            : st.StatusText;
        if (st.AllArrived)
        {
            MaStatusBadge.Background = Fmt.BrushOf("#10352A");
            MaStatusBadge.BorderBrush = Fmt.BrushOf("#34D399");
            MaStatusText.Foreground = Fmt.BrushOf("#A7F3D0");
        }
        else if (inFlight > 0)
        {
            MaStatusBadge.Background = Fmt.BrushOf("#0E2D4C");
            MaStatusBadge.BorderBrush = Fmt.BrushOf("#38BDF8");
            MaStatusText.Foreground = Fmt.BrushOf("#BAE6FD");
        }
        else
        {
            MaStatusBadge.Background = Fmt.BrushOf("#382610");
            MaStatusBadge.BorderBrush = Fmt.BrushOf("#FBBF24");
            MaStatusText.Foreground = Fmt.BrushOf("#FDE68A");
        }

        var exTxt = st.ExcludedUncheckedCount > 0 ? $"（另有 {st.ExcludedUncheckedCount} 隻未勾選未派發）" : "";
        MaReasonSummaryText.Text = (!string.IsNullOrWhiteSpace(st.ReasonSummary) ? $"原因統計：{st.ReasonSummary}" : "") + exTxt;
        MaReasonSummaryText.Visibility = string.IsNullOrWhiteSpace(MaReasonSummaryText.Text) ? Visibility.Collapsed : Visibility.Visible;

        var cntBadge = unarrived > 0 ? $" ({unarrived}未到)" : (inFlight > 0 ? $" ({inFlight}移動中)" : "");
        MaInspectBtn.Content = (_maDiagOpen ? "🔼 收合未到原因" : "🔍 檢查未到原因") + cntBadge;

        MaRetryBtn.Visibility = (unarrived > 0 || inFlight > 0) ? Visibility.Visible : Visibility.Collapsed;
        MaRetryBtn.IsEnabled = retryable > 0;
        MaRetryBtn.Content = retryable > 0 ? $"🔄 補派未到 ({retryable})" : "🔄 補派未到";

        MaRetryPkBtn.Visibility = pkSkippedCnt > 0 ? Visibility.Visible : Visibility.Collapsed;
        if (pkSkippedCnt > 0) MaRetryPkBtn.Content = $"⚔ 補派跳過的 PK ({pkSkippedCnt})";

        var pendCnt = unarrived + inFlight;
        MaSelectUnarrivedBtn.Visibility = pendCnt > 0 ? Visibility.Visible : Visibility.Collapsed;
        if (pendCnt > 0) MaSelectUnarrivedBtn.Content = $"☑ 勾選未到 ({pendCnt})";

        MaDiagPanel.Visibility = _maDiagOpen ? Visibility.Visible : Visibility.Collapsed;
        if (!_maDiagOpen) return;

        var showAll = MaDiagShowAllCheck?.IsChecked == true;
        var shown = showAll
            ? members
            : members.Where(m => m.Status != "arrived" && m.Status != "self").ToList();

        MaDiagTitleText.Text = $"🔍 全體前往成員診斷 — 目標：{st.DestLabel} · 已到 {st.ArrivedCount}/{st.MoverCount}"
            + (inFlight > 0 ? $" · 移動中 {inFlight}" : "")
            + (unarrived > 0 ? $" · 未到 {unarrived}" : "");

        var sig = $"{st.MissionId}|{(showAll ? 1 : 0)}|" + string.Join("||", shown.Select(m => $"{m.TabId}:{m.CharKey}:{m.Code}:{m.Status}:{m.Category}:{m.Reason}:{m.CurLoc}:{m.Dist}:{(m.Retryable ? 1 : 0)}"));
        if (!force && string.Equals(sig, _maDiagSig, StringComparison.Ordinal)) return;
        _maDiagSig = sig;

        MaDiagListPanel.Children.Clear();
        if (shown.Count == 0)
        {
            MaDiagListPanel.Children.Add(new TextBlock
            {
                Text = "✅ 所有受派發成員皆已抵達目標位置！（勾選右上角「同時顯示已抵達成員」可檢視完整名單）",
                FontSize = 11.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = Fmt.BrushOf("#A7F3D0"),
                Margin = new Thickness(4, 3, 4, 3)
            });
            return;
        }

        var darkBtnStyle = TryFindResource("DarkBtn") as Style;
        var skyBtnStyle = TryFindResource("SkyBtn") as Style;

        foreach (var item in shown)
        {
            var m = item;
            var (rowBg, rowBorder, catBg, catFg) = m.Status switch
            {
                "failed" => ("#2B121D", "#8F3042", "#4C1826", "#FECDD3"),
                "skipped" => ("#2A2010", "#8A651E", "#4A3512", "#FDE68A"),
                "moving" or "queued" => ("#0D233C", "#29689E", "#123A61", "#BAE6FD"),
                _ => ("#0B2722", "#226E59", "#124538", "#A7F3D0")
            };

            var card = new Border
            {
                Background = Fmt.BrushOf(rowBg),
                BorderBrush = Fmt.BrushOf(rowBorder),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(6),
                Padding = new Thickness(8, 4.5, 8, 4.5),
                Margin = new Thickness(0, 0, 0, 4)
            };

            var dock = new DockPanel { LastChildFill = true };
            var rightActs = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            DockPanel.SetDock(rightActs, Dock.Right);

            if (m.Status != "arrived" && m.Status != "self")
            {
                var bRetry = new Button
                {
                    Content = m.Code == "pk-skipped" ? "⚔ 強制補派" : "🔄 補派",
                    Style = skyBtnStyle ?? darkBtnStyle,
                    FontSize = 11,
                    Padding = new Thickness(7, 2, 7, 2),
                    Margin = new Thickness(5, 0, 0, 0),
                    ToolTip = "單獨對此角色重新派發前往指令"
                };
                bRetry.Click += async (_, _) => await SafeUiAsync(
                    () => RetryMoveAllAsync(new[] { m.TabId }, includePk: m.Code == "pk-skipped", includeMoving: true),
                    "單獨補派未到成員");
                rightActs.Children.Add(bRetry);
            }

            var bSel = new Button
            {
                Content = "☑ 單選",
                Style = darkBtnStyle,
                FontSize = 11,
                Padding = new Thickness(7, 2, 7, 2),
                Margin = new Thickness(5, 0, 0, 0),
                ToolTip = "在下方列表僅勾選此角色，方便單獨回城、解卡或 F5"
            };
            bSel.Click += (_, _) => SelectSingleMoveAllMember(m);
            rightActs.Children.Add(bSel);
            dock.Children.Add(rightActs);

            var leftWrap = new WrapPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            var srvBadge = new Border
            {
                Background = Fmt.BrushOf("#132642"),
                BorderBrush = Fmt.BrushOf("#2B5C8F"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(4),
                Padding = new Thickness(5, 1, 5, 1),
                Margin = new Thickness(0, 0, 6, 0),
                Child = new TextBlock
                {
                    Text = string.IsNullOrWhiteSpace(m.Server) ? "-" : m.Server.ToUpperInvariant(),
                    FontSize = 10.5,
                    FontWeight = FontWeights.Bold,
                    Foreground = Fmt.BrushOf("#7DD3FC")
                }
            };
            leftWrap.Children.Add(srvBadge);

            leftWrap.Children.Add(new TextBlock
            {
                Text = string.IsNullOrWhiteSpace(m.CharName) ? m.TabId : m.CharName,
                FontSize = 12,
                FontWeight = FontWeights.Bold,
                Foreground = Fmt.BrushOf("#F8FAFC"),
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 6, 0)
            });

            var catPill = new Border
            {
                Background = Fmt.BrushOf(catBg),
                BorderBrush = Fmt.BrushOf(rowBorder),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(7, 1, 7, 1),
                Margin = new Thickness(0, 0, 7, 0),
                Child = new TextBlock
                {
                    Text = string.IsNullOrWhiteSpace(m.Category) ? m.Status : m.Category,
                    FontSize = 11,
                    FontWeight = FontWeights.Bold,
                    Foreground = Fmt.BrushOf(catFg)
                }
            };
            leftWrap.Children.Add(catPill);

            if (!string.IsNullOrWhiteSpace(m.Reason))
            {
                leftWrap.Children.Add(new TextBlock
                {
                    Text = m.Reason,
                    FontSize = 11.5,
                    Foreground = Fmt.BrushOf("#E2E8F0"),
                    VerticalAlignment = VerticalAlignment.Center,
                    Margin = new Thickness(0, 0, 8, 0)
                });
            }

            if (!string.IsNullOrWhiteSpace(m.CurLoc))
            {
                var distSeg = m.Dist.HasValue ? $" · 距目標 {m.Dist.Value} 格" : "";
                leftWrap.Children.Add(new TextBlock
                {
                    Text = $"📍 目前：{m.CurLoc}{distSeg}",
                    FontSize = 11,
                    Foreground = Fmt.BrushOf("#94A3B8"),
                    VerticalAlignment = VerticalAlignment.Center
                });
            }

            dock.Children.Add(leftWrap);
            card.Child = dock;
            MaDiagListPanel.Children.Add(card);
        }
    }

    private void SelectSingleMoveAllMember(MonitorMoveAllMemberItem m)
    {
        var live = _latestChars.FirstOrDefault(c => c.TabId == m.TabId || (!string.IsNullOrEmpty(m.CharKey) && c.CharKey == m.CharKey));
        var key = live != null ? KeyOf(live) : (!string.IsNullOrEmpty(m.CharKey) ? m.CharKey : m.TabId);
        if (string.IsNullOrEmpty(key)) return;
        _checkedKeys.Clear();
        foreach (var vm in _rowByKey.Values) vm.SetCheckedSilent(false);
        _checkedKeys.Add(key);
        if (_rowByKey.TryGetValue(key, out var targetVm))
        {
            targetVm.SetCheckedSilent(true);
            CharGrid.SelectedItem = targetVm;
            CharGrid.ScrollIntoView(targetVm);
        }
        UpdateSelectionScopeUi();
        ShowToast($"☑ 已單選「{(string.IsNullOrWhiteSpace(m.CharName) ? key : m.CharName)}」", 3.5);
    }

    private async Task RetryMoveAllAsync(IReadOnlyList<string>? targets = null, bool includePk = false, bool includeMoving = false)
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return; }
        var body = new Dictionary<string, object?>
        {
            ["includePk"] = includePk,
            ["includeMoving"] = includeMoving
        };
        if (!ResolveRetryTabs(targets, out var retryTabs)) return;
        if (_moveAll is not { Active: true, Members: not null } mission) { ShowToast("目前沒有進行中的行程。"); return; }
        if (targets == null)
        {
            var allowed = retryTabs ?? TargetTabs(_latestChars);
            retryTabs = mission.Members.Where(m => IsMoveRetryCandidate(m, includePk) &&
                allowed.Contains(m.TabId) && _latestChars.Any(c => c.TabId == m.TabId && c.HasLiveState &&
                    (string.IsNullOrWhiteSpace(m.CharKey) || c.CharKey == m.CharKey) &&
                    (includePk || !c.PkEnabled)))
                .Select(m => m.TabId).Distinct(StringComparer.Ordinal).ToArray();
            if (retryTabs.Length == 0) { ShowToast("範圍內沒有需要補派的角色。"); return; }
            body["retryMode"] = includePk ? "pk-skipped" : "retryable";
        }
        body["missionId"] = mission.MissionId;
        body["targets"] = retryTabs;
        var (statusCode, txt) = await PostMonitorJsonAsync("/api/monitor/move-all/retry", body);
        using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
        var root = doc.RootElement;
        if (root.TryGetProperty("moveAll", out var maEl) && maEl.ValueKind == JsonValueKind.Object)
        {
            try
            {
                var parsedMa = JsonSerializer.Deserialize<MonitorMoveAllState>(maEl.GetRawText(), JsonOpts);
                if (parsedMa != null)
                {
                    _moveAll = parsedMa;
                    RefreshMoveAllDiagUi(force: true);
                }
            }
            catch { }
        }
        var ok = root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
        var msg = root.TryGetProperty("msg", out var mEl) ? (mEl.GetString() ?? "") : "";
        if (ok) ShowToast(string.IsNullOrWhiteSpace(msg) ? "🔄 已補派未到成員重新前往" : msg, 5);
        else ShowToast($"⚠ {FormatMonitorApiFailure(statusCode, root, "補派未到成員失敗")}", 5.5);
    }

    private void MaInspectBtn_Click(object sender, RoutedEventArgs e)
    {
        _maDiagOpen = !_maDiagOpen;
        if (!string.IsNullOrEmpty(_moveAll?.MissionId))
            _maDiagAutoOpenedMission = _moveAll.MissionId;
        RefreshMoveAllDiagUi(force: true);
    }

    private void MaDiagShowAllCheck_Changed(object sender, RoutedEventArgs e)
    {
        if (!IsLoaded) return;
        RefreshMoveAllDiagUi(force: true);
    }

    private async void MaRetryBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(
        () => RetryMoveAllAsync(includePk: false, includeMoving: false),
        "補派未到成員");

    private async void MaRetryPkBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(
        () => RetryMoveAllAsync(includePk: true, includeMoving: false),
        "強制補派含PK成員");

    private void MaSelectUnarrivedBtn_Click(object sender, RoutedEventArgs e)
    {
        var members = _moveAll?.Members ?? new List<MonitorMoveAllMemberItem>();
        var targetKeys = new HashSet<string>(StringComparer.Ordinal);
        foreach (var m in members)
        {
            if (m.Status == "arrived" || m.Status == "self") continue;
            var live = _latestChars.FirstOrDefault(c => c.TabId == m.TabId || (!string.IsNullOrEmpty(m.CharKey) && c.CharKey == m.CharKey));
            var k = live != null ? KeyOf(live) : (!string.IsNullOrEmpty(m.CharKey) ? m.CharKey : m.TabId);
            if (!string.IsNullOrEmpty(k)) targetKeys.Add(k);
        }
        if (targetKeys.Count == 0)
        {
            ShowToast("✅ 目前沒有未到成員可供勾選", 3.5);
            return;
        }
        _checkedKeys.Clear();
        foreach (var vm in _rowByKey.Values)
        {
            var on = targetKeys.Contains(vm.Key);
            vm.SetCheckedSilent(on);
            if (on) _checkedKeys.Add(vm.Key);
        }
        UpdateSelectionScopeUi();
        ShowToast($"☑ 已勾選 { _checkedKeys.Count } 隻未到成員，可直接執行回城、解卡或 F5", 4.5);
    }

    private async void MaDismissBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        try { await PostMonitorJsonAsync("/api/monitor/move-all/dismiss", new { }); } catch { }
        _moveAll = new MonitorMoveAllState();
        _maDiagOpen = false;
        RefreshMoveAllDiagUi(force: true);
    }, "關閉全體前往追蹤");

    private async void MaGoBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var opt = MaDestCombo?.SelectedItem as MoveAllDestOption;
        if (opt != null && opt.Kind == "char")
        {
            await DispatchMoveAllAsync(new Dictionary<string, object?>
            {
                ["kind"] = "char",
                ["targetTabId"] = opt.TargetTabId,
                ["targetCharKey"] = opt.TargetCharKey,
                ["targetCharName"] = opt.TargetCharName
            }, $"👤 {opt.TargetCharName} 身邊");
            return;
        }

        var rawMap = (MaMapBox?.Text ?? "").Trim();
        var rawX = (MaXBox?.Text ?? "").Trim();
        var rawY = (MaYBox?.Text ?? "").Trim();
        if ((rawX.Length > 0 && rawY.Length == 0) || (rawX.Length == 0 && rawY.Length > 0))
        {
            ShowToast("⚠ X 與 Y 座標須同時填寫（或同時留空代表傳送至該地圖預設點）", 4.5);
            return;
        }
        int? mapId = int.TryParse(rawMap, out var mv) && mv >= 0 ? mv : null;
        int? x = int.TryParse(rawX, out var xv) && xv > 0 ? xv : null;
        int? y = int.TryParse(rawY, out var yv) && yv > 0 ? yv : null;
        int teleportId = 0, toiFloor = 0;
        var spotName = "";

        if (opt != null && opt.Kind != "manual")
        {
            if (!mapId.HasValue) mapId = opt.MapId;
            if (!x.HasValue && !y.HasValue) { x = opt.X; y = opt.Y; }
            teleportId = opt.TeleportId;
            toiFloor = opt.ToiFloor;
            spotName = opt.SpotName;
        }
        if (!mapId.HasValue && teleportId <= 0 && toiFloor <= 0)
        {
            ShowToast("⚠ 請先選擇目的地／線上角色，或輸入有效的地圖 ID", 4.5);
            return;
        }
        var desc = (string.IsNullOrWhiteSpace(spotName) ? $"圖{mapId}" : spotName) + (x.HasValue && y.HasValue ? $" ({x.Value},{y.Value})" : "");
        await DispatchMoveAllAsync(new Dictionary<string, object?>
        {
            ["mapId"] = mapId,
            ["x"] = x,
            ["y"] = y,
            ["teleportId"] = teleportId,
            ["toiFloor"] = toiFloor,
            ["spotName"] = spotName
        }, desc);
    }, "全體前往指定位置");

    private string? ShowDarkPromptDialog(string title, string promptText, string defaultValue)
    {
        var dlg = new Window
        {
            Title = title,
            Width = 390,
            Height = 178,
            WindowStartupLocation = WindowStartupLocation.CenterOwner,
            Owner = this,
            ResizeMode = ResizeMode.NoResize,
            Background = Fmt.BrushOf("#0C1628"),
            Foreground = Fmt.BrushOf("#E6F0FF"),
            FontFamily = FontFamily
        };
        var root = new StackPanel { Margin = new Thickness(16, 14, 16, 14) };
        root.Children.Add(new TextBlock
        {
            Text = promptText,
            FontSize = 12.5,
            Foreground = Fmt.BrushOf("#C8DCFA"),
            Margin = new Thickness(0, 0, 0, 8),
            TextWrapping = TextWrapping.Wrap
        });
        var tb = new TextBox
        {
            Text = defaultValue,
            Style = TryFindResource("DarkInput") as Style,
            HorizontalContentAlignment = HorizontalAlignment.Left,
            Padding = new Thickness(8, 5, 8, 5),
            Margin = new Thickness(0, 0, 0, 12)
        };
        root.Children.Add(tb);

        var btnBar = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right };
        var okBtn = new Button
        {
            Content = "⭐ 儲存",
            Style = TryFindResource("GoldBtn") as Style,
            Padding = new Thickness(14, 5, 14, 5),
            Margin = new Thickness(0, 0, 8, 0),
            IsDefault = true
        };
        var cancelBtn = new Button
        {
            Content = "取消",
            Style = TryFindResource("DarkBtn") as Style,
            Padding = new Thickness(12, 5, 12, 5),
            IsCancel = true
        };
        okBtn.Click += (_, _) => { dlg.DialogResult = true; dlg.Close(); };
        btnBar.Children.Add(okBtn);
        btnBar.Children.Add(cancelBtn);
        root.Children.Add(btnBar);
        dlg.Content = root;
        dlg.Loaded += (_, _) => { tb.Focus(); tb.SelectAll(); };
        return dlg.ShowDialog() == true ? (tb.Text ?? "").Trim() : null;
    }

    private async void MaSaveSpotBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return; }

        var opt = MaDestCombo?.SelectedItem as MoveAllDestOption;
        var rawMap = (MaMapBox?.Text ?? "").Trim();
        var rawX = (MaXBox?.Text ?? "").Trim();
        var rawY = (MaYBox?.Text ?? "").Trim();
        int? mapId = int.TryParse(rawMap, out var mv) && mv >= 0 ? mv : opt?.MapId;
        int? x = int.TryParse(rawX, out var xv) && xv > 0 ? xv : null;
        int? y = int.TryParse(rawY, out var yv) && yv > 0 ? yv : null;
        int teleportId = (opt != null && opt.Kind != "manual" && opt.Kind != "char") ? opt.TeleportId : 0;
        int toiFloor = (opt != null && opt.Kind != "manual" && opt.Kind != "char") ? opt.ToiFloor : 0;

        if (!mapId.HasValue)
        {
            ShowToast("⚠ 請先選擇地點、帶入角色座標，或輸入有效的地圖 ID", 4.5);
            return;
        }
        var liveMapName = _latestChars.FirstOrDefault(c => c.MapId == mapId.Value && !string.IsNullOrWhiteSpace(c.MapName))?.MapName;
        var resolvedMapName = !string.IsNullOrWhiteSpace(liveMapName) ? liveMapName : _maLastPickedMapName;
        var suggested = (opt != null && opt.Kind != "manual" && !string.IsNullOrWhiteSpace(opt.SpotName))
            ? opt.SpotName
            : $"{(string.IsNullOrWhiteSpace(resolvedMapName) ? $"圖{mapId.Value}" : resolvedMapName)}" + (x.HasValue && y.HasValue ? $" ({x.Value},{y.Value})" : "");
        var name = ShowDarkPromptDialog("⭐ 記憶常用練功地點", "請輸入常用練功地點名稱（將儲存地圖、座標與自動掛機模式，與網頁主控台及 AI 共享）：", suggested);
        if (string.IsNullOrWhiteSpace(name)) return;

        var body = new Dictionary<string, object?>
        {
            ["action"] = "save",
            ["name"] = name,
            ["mapId"] = mapId.Value,
            ["mapName"] = string.IsNullOrWhiteSpace(resolvedMapName) ? (opt?.SpotName ?? "") : resolvedMapName,
            ["x"] = x,
            ["y"] = y,
            ["teleportId"] = teleportId,
            ["toiFloor"] = toiFloor,
            ["defaultAutoMode"] = GetMoveAllAutoMode(),
            ["category"] = "練功"
        };
        var (statusCode, txt) = await PostMonitorJsonAsync("/api/monitor/locations", body);
        using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
        var root = doc.RootElement;
        var ok = root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
        var msg = root.TryGetProperty("msg", out var mEl) ? (mEl.GetString() ?? "") : "";
        if (ok)
        {
            if (root.TryGetProperty("items", out var itemsEl) && itemsEl.ValueKind == JsonValueKind.Array)
            {
                _customLocations = JsonSerializer.Deserialize<List<CustomLocationItem>>(itemsEl.GetRawText(), JsonOpts) ?? new List<CustomLocationItem>();
                RefreshMoveAllUi(force: true);
            }
            ShowToast(string.IsNullOrWhiteSpace(msg) ? $"⭐ 已儲存常用地點「{name}」" : msg, 4.5);
        }
        else
        {
            ShowToast($"⚠ {FormatMonitorApiFailure(statusCode, root, "儲存常用地點失敗")}", 5.5);
        }
    }, "儲存常用地點");

    private async Task SaveCharCurrentSpotAsync(CharacterTelemetry? explicitChar = null)
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return; }

        var pick = explicitChar;
        if (pick == null || !pick.MapId.HasValue)
            pick = GetSelectedRow()?.Raw;
        if (pick == null || !pick.MapId.HasValue)
            pick = GetCheckedLiveChars().FirstOrDefault(c => c.MapId.HasValue);
        if (pick == null || !pick.MapId.HasValue)
            pick = _latestChars.FirstOrDefault(c => c.MapId.HasValue);
        if (pick == null || !pick.MapId.HasValue)
        {
            ShowToast("⚠ 找不到已進入地圖的線上角色", 4.5);
            return;
        }

        FillMoveAllFromChar(pick);
        var mapId = pick.MapId.Value;
        int? x = pick.X.HasValue && pick.X.Value > 0 ? pick.X.Value : null;
        int? y = pick.Y.HasValue && pick.Y.Value > 0 ? pick.Y.Value : null;
        var mapLbl = !string.IsNullOrWhiteSpace(pick.MapName) ? pick.MapName : $"圖{mapId}";
        var suggested = mapLbl + (x.HasValue && y.HasValue ? $" ({x.Value},{y.Value})" : "");
        var name = ShowDarkPromptDialog("⭐ 紀錄角色現位為常用練功地點",
            $"將「{pick.CharName}」目前位置（{mapLbl} 圖{mapId}{(x.HasValue && y.HasValue ? $" {x.Value},{y.Value}" : "")}）存為常用練功地點：",
            suggested);
        if (string.IsNullOrWhiteSpace(name)) return;

        var body = new Dictionary<string, object?>
        {
            ["action"] = "save",
            ["name"] = name,
            ["mapId"] = mapId,
            ["mapName"] = pick.MapName ?? "",
            ["x"] = x,
            ["y"] = y,
            ["teleportId"] = 0,
            ["toiFloor"] = (mapId >= 101 && mapId <= 200) ? (mapId - 100) : 0,
            ["defaultAutoMode"] = GetMoveAllAutoMode(),
            ["category"] = "練功"
        };
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/locations", body);
        ApplyLocationsResponse(txt, $"⭐ 已紀錄常用練功地點「{name}」");
    }

    private async Task DeleteCustomLocationAsync(CustomLocationItem item)
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return; }

        var body = new Dictionary<string, object?> { ["action"] = "delete", ["id"] = item.Id, ["name"] = item.Name };
        var (statusCode, txt) = await PostMonitorJsonAsync("/api/monitor/locations", body);
        using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
        var root = doc.RootElement;
        var ok = statusCode is >= 200 and < 300 && root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
        if (!ok)
        {
            ShowToast($"⚠ {FormatMonitorApiFailure(statusCode, root, "移除常用地點失敗")}", 4.5);
            return;
        }
        if (root.TryGetProperty("items", out var itemsEl) && itemsEl.ValueKind == JsonValueKind.Array)
        {
            _customLocations = JsonSerializer.Deserialize<List<CustomLocationItem>>(itemsEl.GetRawText(), JsonOpts) ?? new List<CustomLocationItem>();
            RefreshMoveAllUi(force: true);
        }
        ShowToast($"🗑 已移除常用地點「{item.Name}」", 3.5);
    }

    private async void MaStopBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => RunBulkActionAsync("group-hunt-stop", "停止全體移動", new { }), "停止全體移動");

    // =========================================================================
    // Continuous Follow Specific Character (全體跟隨指定角色)
    // =========================================================================

    private void RefreshFollowCharUi(bool force = false)
    {
        if (FcStatusText != null && FcStatusBadge != null)
        {
            FcStatusText.Text = string.IsNullOrWhiteSpace(_followChar.StatusText) ? "⏸ 未啟用全體跟隨" : _followChar.StatusText;
            if (_followChar.Active)
            {
                FcStatusBadge.Background = Fmt.BrushOf("#2A1B54");
                FcStatusBadge.BorderBrush = Fmt.BrushOf("#A855F7");
                FcStatusText.Foreground = Fmt.BrushOf("#F3E8FF");
            }
            else
            {
                FcStatusBadge.Background = Fmt.BrushOf("#161838");
                FcStatusBadge.BorderBrush = Fmt.BrushOf("#39366E");
                FcStatusText.Foreground = Fmt.BrushOf("#B4A8E0");
            }
        }
        var fcMembers = _followChar.Members ?? new List<MonitorFollowCharMemberItem>();
        if (FcRetryBtn != null)
        {
            var needRetry = _followChar.Active && (_followChar.DroppedCount > 0 || _followChar.PausedCount > 0);
            FcRetryBtn.Visibility = needRetry ? Visibility.Visible : Visibility.Collapsed;
            FcRetryBtn.Content = _followChar.DroppedCount > 0 ? $"🔄 補齊掉隊 ({_followChar.DroppedCount})" : "🔄 補齊掉隊";
        }
        if (FcInspectBtn != null)
        {
            FcInspectBtn.Visibility = _followChar.Active ? Visibility.Visible : Visibility.Collapsed;
            var cntTxt = fcMembers.Count > 0 ? $" ({_followChar.ActiveFollowerCount}/{fcMembers.Count})" : "";
            FcInspectBtn.Content = (_fcDiagOpen ? "🔼 收合狀態" : "🔍 跟隨狀態") + cntTxt;
        }
        if (FcDiagPanel != null && FcDiagListPanel != null)
        {
            if (!_followChar.Active || !_fcDiagOpen)
            {
                FcDiagPanel.Visibility = Visibility.Collapsed;
                if (!_followChar.Active) _fcDiagSig = "";
            }
            else
            {
                FcDiagPanel.Visibility = Visibility.Visible;
                if (FcDiagTitleText != null)
                    FcDiagTitleText.Text = $"🧲 跟隨「{_followChar.TargetCharName}」成員狀態（活躍 {_followChar.ActiveFollowerCount}/{_followChar.FollowerCount}" + (_followChar.DroppedCount > 0 ? $" · ⚠掉隊 {_followChar.DroppedCount}" : "") + "）";
                var dSig = string.Join("||", fcMembers.Select(m => $"{m.TabId}:{m.State}:{m.Label}:{m.Status}:{m.Dist}:{m.ReattachCount}"));
                if (force || !string.Equals(dSig, _fcDiagSig, StringComparison.Ordinal))
                {
                    _fcDiagSig = dSig;
                    FcDiagListPanel.Children.Clear();
                    var darkBtnStyle = TryFindResource("DarkBtn") as Style;
                    var skyBtnStyle = TryFindResource("SkyBtn") as Style;
                    foreach (var item in fcMembers)
                    {
                        var m = item;
                        var (bg, bd, cBg, cFg) = m.Dropped
                            ? ("#2B121D", "#8F3042", "#4C1826", "#FECDD3")
                            : m.State == "paused"
                                ? ("#2A2010", "#8A651E", "#4A3512", "#FDE68A")
                                : (m.State == "crossmap" || m.State == "chasing")
                                    ? ("#0D233C", "#29689E", "#123A61", "#BAE6FD")
                                    : ("#0B2722", "#226E59", "#124538", "#A7F3D0");
                        var card = new Border { Background = Fmt.BrushOf(bg), BorderBrush = Fmt.BrushOf(bd), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(6), Padding = new Thickness(8, 4, 8, 4), Margin = new Thickness(0, 0, 0, 4) };
                        var dock = new DockPanel { LastChildFill = true };
                        var acts = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
                        DockPanel.SetDock(acts, Dock.Right);
                        if (m.Dropped || m.State == "paused")
                        {
                            var bRe = new Button { Content = "🔄 補跟", Style = skyBtnStyle ?? darkBtnStyle, FontSize = 11, Padding = new Thickness(7, 2, 7, 2), Margin = new Thickness(5, 0, 0, 0) };
                            bRe.Click += async (_, _) => await SafeUiAsync(() => RetryFollowCharAsync(new[] { m.TabId }, includePk: true), "補派跟隨");
                            acts.Children.Add(bRe);
                        }
                        var bSel = new Button { Content = "☑ 單選", Style = darkBtnStyle, FontSize = 11, Padding = new Thickness(7, 2, 7, 2), Margin = new Thickness(5, 0, 0, 0) };
                        bSel.Click += (_, _) => SelectSingleMoveAllMember(new MonitorMoveAllMemberItem { TabId = m.TabId, CharKey = m.CharKey, CharName = m.CharName });
                        acts.Children.Add(bSel);
                        dock.Children.Add(acts);

                        var wrap = new WrapPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
                        wrap.Children.Add(new Border { Background = Fmt.BrushOf("#132642"), BorderBrush = Fmt.BrushOf("#2B5C8F"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(4), Padding = new Thickness(5, 1, 5, 1), Margin = new Thickness(0, 0, 6, 0), Child = new TextBlock { Text = string.IsNullOrWhiteSpace(m.Server) ? "-" : m.Server.ToUpperInvariant(), FontSize = 10.5, FontWeight = FontWeights.Bold, Foreground = Fmt.BrushOf("#7DD3FC") } });
                        wrap.Children.Add(new TextBlock { Text = string.IsNullOrWhiteSpace(m.CharName) ? m.TabId : m.CharName, FontSize = 12, FontWeight = FontWeights.Bold, Foreground = Fmt.BrushOf("#F8FAFC"), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 6, 0) });
                        wrap.Children.Add(new Border { Background = Fmt.BrushOf(cBg), BorderBrush = Fmt.BrushOf(bd), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(9), Padding = new Thickness(7, 1, 7, 1), Margin = new Thickness(0, 0, 7, 0), Child = new TextBlock { Text = string.IsNullOrWhiteSpace(m.Label) ? m.State : m.Label, FontSize = 11, FontWeight = FontWeights.Bold, Foreground = Fmt.BrushOf(cFg) } });
                        var stTxt = (m.Status ?? "") + (m.ReattachCount > 0 ? $" · 自動補掛×{m.ReattachCount}" : "");
                        if (!string.IsNullOrWhiteSpace(stTxt))
                            wrap.Children.Add(new TextBlock { Text = stTxt, FontSize = 11, Foreground = Fmt.BrushOf("#CBD5E1"), VerticalAlignment = VerticalAlignment.Center });
                        dock.Children.Add(wrap);
                        card.Child = dock;
                        FcDiagListPanel.Children.Add(card);
                    }
                }
            }
        }
        if (FcTargetCombo == null) return;
        if (!force && FcTargetCombo.IsDropDownOpen) return;

        var liveChars = _latestChars
            .Where(c => c.Online && c.InWorld && !c.Stale && c.MapId.HasValue)
            .OrderBy(c => c.Server ?? "s2", StringComparer.Ordinal)
            .ThenByDescending(c => c.SquadRole == "leader")
            .ThenBy(c => c.CharName ?? "", StringComparer.Ordinal)
            .ToList();

        var sb = new StringBuilder();
        foreach (var c in liveChars)
            sb.Append(c.TabId).Append(':').Append(c.CharName).Append(':').Append(c.SquadRole).Append('@').Append(c.MapId).Append(':').Append(c.MapName).Append('|');
        sb.Append("##").Append(_followChar.Active ? _followChar.TargetTabId : "");
        var sig = sb.ToString();
        if (!force && sig == _fcTargetSig && FcTargetCombo.Items.Count > 0) return;
        _fcTargetSig = sig;

        var prevKey = (FcTargetCombo.SelectedItem as FollowCharTargetOption)?.Key ?? (_followChar.Active ? _followChar.TargetTabId : "");
        var opts = new List<FollowCharTargetOption>();
        foreach (var c in liveChars)
        {
            var icon = c.SquadRole == "leader" ? "👑" : "👤";
            var srv = string.IsNullOrWhiteSpace(c.Server) ? "" : $"[{c.Server.ToUpperInvariant()}] ";
            var mapDisp = string.IsNullOrWhiteSpace(c.MapName) ? $"圖{c.MapId}" : c.MapName;
            opts.Add(new FollowCharTargetOption
            {
                Key = c.TabId,
                TabId = c.TabId,
                CharKey = c.CharKey,
                CharName = c.CharName,
                Display = $"{srv}{icon} {c.CharName} ({mapDisp})"
            });
        }
        FcTargetCombo.ItemsSource = opts;
        var match = opts.FirstOrDefault(o => o.Key == prevKey)
                    ?? (_followChar.Active ? opts.FirstOrDefault(o => o.TabId == _followChar.TargetTabId) : null)
                    ?? opts.FirstOrDefault();
        if (match != null) FcTargetCombo.SelectedItem = match;
    }

    private async Task StartFollowCharAsync(string targetTabId, string targetCharKey, string targetCharName)
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLabel)) return;
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return; }

        var mode = (FcModeCombo?.SelectedItem as ComboBoxItem)?.Tag as string ?? "strict";
        var distStr = (FcDistCombo?.SelectedItem as ComboBoxItem)?.Tag as string ?? "2";
        var followDist = int.TryParse(distStr, out var dv) ? Math.Clamp(dv, 1, 6) : 2;
        var crossMap = FcCrossMapCheck?.IsChecked != false;
        var skipPk = SkipPkToggle?.IsChecked == true;
        var modeTxt = mode == "assist" ? "跟隨停駐開內建AUTO" : (mode == "edison" ? "跟隨停駐開修改器AUTO" : "專心緊跟");

        var body = new Dictionary<string, object?>
        {
            ["targets"] = targets,
            ["targetTabId"] = targetTabId,
            ["targetCharKey"] = targetCharKey,
            ["targetCharName"] = targetCharName,
            ["mode"] = mode,
            ["followDist"] = followDist,
            ["crossMap"] = crossMap,
            ["skipPk"] = skipPk,
            ["staggerMs"] = 350
        };

        ShowToast($"🧲 正在啟動【{scopeLabel}】持續跟隨「{targetCharName}」（{modeTxt} · {followDist}格）...");
        var (statusCode, txt) = await PostMonitorJsonAsync("/api/monitor/follow-char", body);
        using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
        var root = doc.RootElement;
        var ok = root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
        var msg = root.TryGetProperty("msg", out var mEl) ? (mEl.GetString() ?? "") : "";
        if (root.TryGetProperty("followChar", out var fcEl) && fcEl.ValueKind == JsonValueKind.Object)
        {
            _followChar = JsonSerializer.Deserialize<MonitorFollowCharState>(fcEl.GetRawText(), JsonOpts) ?? new MonitorFollowCharState();
            RefreshFollowCharUi(force: true);
        }
        if (ok)
        {
            ShowToast(string.IsNullOrWhiteSpace(msg) ? $"🧲 已啟動【{scopeLabel}】跟隨「{targetCharName}」" : msg, 5.5);
            AddAlertEvent("info", "全體跟隨", scopeLabel, string.IsNullOrWhiteSpace(msg) ? $"持續跟隨「{targetCharName}」（{modeTxt}）" : msg);
        }
        else
        {
            ShowToast($"⚠ {FormatMonitorApiFailure(statusCode, root, "啟動全體跟隨失敗")}", 6);
        }
    }

    private async Task StopFollowCharAsync()
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return; }

        var body = new Dictionary<string, object?>();
        string scopeLabel = "全部";
        if (OnlyCheckedToggle.IsChecked == true && _checkedKeys.Count == 0)
        {
            // Never lock out emergency Stop when OnlyCheckedToggle is on with 0 checked rows.
            scopeLabel = "全部（緊急停止）";
        }
        else
        {
            if (!ResolveBulkTargets(out var targets, out _, out var restricted, out scopeLabel)) return;
            if (restricted) body["targets"] = targets;
        }
        var (statusCode, txt) = await PostMonitorJsonAsync("/api/monitor/follow-char/stop", body);
        using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
        var root = doc.RootElement;
        var ok = root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
        var msg = root.TryGetProperty("msg", out var mEl) ? (mEl.GetString() ?? "") : "";
        if (root.TryGetProperty("followChar", out var fcEl) && fcEl.ValueKind == JsonValueKind.Object)
        {
            _followChar = JsonSerializer.Deserialize<MonitorFollowCharState>(fcEl.GetRawText(), JsonOpts) ?? new MonitorFollowCharState();
            RefreshFollowCharUi(force: true);
        }
        var outcome = ok ? (string.IsNullOrWhiteSpace(msg) ? $"已停止跟隨（{scopeLabel}）" : msg)
                         : FormatMonitorApiFailure(statusCode, root, "停止跟隨失敗");
        ShowToast((ok ? "⏹ " : "⚠ ") + outcome, 5);
        AddAlertEvent(ok ? "info" : "warn", "停止跟隨", scopeLabel, outcome);
    }

    private async void FcStartBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (FcTargetCombo?.SelectedItem is not FollowCharTargetOption opt || string.IsNullOrWhiteSpace(opt.TabId))
        {
            ShowToast("⚠ 請先選擇一個線上目標角色", 4);
            return;
        }
        await StartFollowCharAsync(opt.TabId, opt.CharKey, opt.CharName);
    }, "開始全體跟隨");

    private async Task RetryFollowCharAsync(IReadOnlyList<string>? targets = null, bool includePk = false)
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return; }
        if (!ResolveRetryTabs(targets, out var retryTabs)) return;
        var body = new Dictionary<string, object?> { ["includePk"] = includePk, ["droppedOnly"] = targets == null };
        if (targets == null && retryTabs != null)
        {
            var dropped = _followChar.Members?.Where(m => m.Dropped || string.Equals(m.State, "paused", StringComparison.OrdinalIgnoreCase) || string.Equals(m.Stage, "paused", StringComparison.OrdinalIgnoreCase)).Select(m => m.TabId).ToHashSet(StringComparer.Ordinal);
            retryTabs = retryTabs.Where(t => dropped?.Contains(t) == true).ToArray();
            if (retryTabs.Length == 0) { ShowToast("範圍內沒有掉隊或暫停的角色。"); return; }
        }
        if (retryTabs != null) body["targets"] = retryTabs;
        var (statusCode, txt) = await PostMonitorJsonAsync("/api/monitor/follow-char/retry", body);
        using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
        var root = doc.RootElement;
        if (root.TryGetProperty("followChar", out var fcEl) && fcEl.ValueKind == JsonValueKind.Object)
        {
            _followChar = JsonSerializer.Deserialize<MonitorFollowCharState>(fcEl.GetRawText(), JsonOpts) ?? new MonitorFollowCharState();
            RefreshFollowCharUi(force: true);
        }
        var ok = root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
        var msg = root.TryGetProperty("msg", out var mEl) ? (mEl.GetString() ?? "") : "";
        ShowToast(ok ? (string.IsNullOrWhiteSpace(msg) ? "🔄 已補齊掉隊成員" : msg) : $"⚠ {FormatMonitorApiFailure(statusCode, root, "補齊掉隊失敗")}", 4.5);
    }

    private async void FcRetryBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => RetryFollowCharAsync(includePk: false), "補齊掉隊跟隨者");

    private void FcInspectBtn_Click(object sender, RoutedEventArgs e)
    {
        _fcDiagOpen = !_fcDiagOpen;
        RefreshFollowCharUi(force: true);
    }

    private async void FcStopBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(StopFollowCharAsync, "停止全體跟隨");

    private async void RowFollowAllToChar_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow();
        if (vm?.Raw == null || !vm.Raw.Online || !vm.Raw.InWorld || vm.Raw.Stale || !vm.Raw.MapId.HasValue)
        {
            ShowToast("⚠ 目標角色目前離線或尚未進入地圖", 4);
            return;
        }
        var c = vm.Raw;
        if (FcTargetCombo?.ItemsSource is IEnumerable<FollowCharTargetOption> items)
        {
            var match = items.FirstOrDefault(o => o.TabId == c.TabId);
            if (match != null) FcTargetCombo.SelectedItem = match;
        }
        await StartFollowCharAsync(c.TabId, c.CharKey, c.CharName);
    }, "全體跟隨此角色");

    private void RowPickPosForGf_Click(object sender, RoutedEventArgs e)
    {
        var vm = GetSelectedRow();
        if (vm?.Raw == null || !vm.Raw.MapId.HasValue)
        {
            ShowToast("⚠ 該角色目前尚無有效的地圖座標", 3.5);
            return;
        }
        var c = vm.Raw;
        SetTacTab("find");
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

    private void GhSearchBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (!IsLoaded) return;
        RefreshGroupHuntPresets(force: true);
    }

    private void RefreshGroupHuntPresets(bool force = false)
    {
        if (GhPresetCombo == null) return;
        if (!force && (GhPresetCombo.IsDropDownOpen || GfPresetCombo?.IsDropDownOpen == true)) return;
        var q = (GhSearchBox?.Text ?? "").Trim();
        var sb = new StringBuilder();
        sb.Append(q).Append("||");
        foreach (var l in _customLocations) sb.Append(l.Id).Append(':').Append(l.Name).Append('@').Append(l.MapId).Append(',').Append(l.X).Append(',').Append(l.Y).Append('|');
        sb.Append("||");
        foreach (var b in _huntBookmarks) sb.Append(b.Name).Append('@').Append(b.Map).Append(',').Append(b.X).Append(',').Append(b.Y).Append('|');
        sb.Append("||");
        foreach (var t in _huntTeleports) sb.Append(t.Id).Append(':').Append(t.Map).Append(':').Append(t.Name).Append('|');
        var sig = sb.ToString();
        if (!force && sig == _ghPresetSig && GhPresetCombo.Items.Count > 0) return;
        _ghPresetSig = sig;

        var prevKey = (GhPresetCombo.SelectedItem as GroupHuntPresetOption)?.Key ?? "manual";
        var opts = new List<GroupHuntPresetOption>
        {
            new() { Key = "manual", Kind = "manual", Display = "📍 手動輸入地圖＋座標", SearchText = "手動" }
        };
        foreach (var l in _customLocations)
        {
            var xy = (l.X.HasValue && l.Y.HasValue) ? $" {l.X.Value},{l.Y.Value}" : "";
            var pinIco = l.Pinned ? "📌" : "⭐";
            opts.Add(new GroupHuntPresetOption
            {
                Key = $"cu:{l.Id}",
                Kind = "custom",
                TeleportId = l.TeleportId,
                ToiFloor = l.ToiFloor,
                MapId = l.MapId,
                X = l.X,
                Y = l.Y,
                SpotName = l.Name,
                DefaultAutoMode = l.DefaultAutoMode,
                Display = $"{pinIco} [常用] {l.Name} [圖{l.MapId}{xy}]",
                SearchText = $"{l.Name} {l.MapId} 常用 {l.Note}"
            });
        }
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
                Display = $"🔖 {b.Name} [圖{b.Map} {b.X},{b.Y}]",
                SearchText = $"{b.Name} {b.Map} 書籤"
            });
        }
        var oumList = _huntTeleports.Where(t => t.OumPortal || t.Cav450Portal || t.MultiHop || t.Id == 93310 || t.Id == 93400 || t.Map == 310).ToList();
        var antList = _huntTeleports.Where(t => t.AntPortal || (t.Id >= 92000 && t.Id < 93000)).ToList();
        var toiList = _huntTeleports.Where(t => t.ToiFloor > 0 || (t.Id > 91000 && t.Id <= 91100))
            .OrderBy(t => t.ToiFloor > 0 ? t.ToiFloor : (t.Id - 91000)).ToList();
        var oumIds = new HashSet<int>(oumList.Select(t => t.Id));
        var antIds = new HashSet<int>(antList.Select(t => t.Id));
        var toiIds = new HashSet<int>(toiList.Select(t => t.Id));
        var normList = _huntTeleports.Where(t => !toiIds.Contains(t.Id) && !antIds.Contains(t.Id) && !oumIds.Contains(t.Id)).ToList();
        foreach (var t in oumList)
        {
            var isCav = t.Cav450Portal || t.Id == 93400;
            var isLas = t.LasPortal || (t.Id >= 93450 && t.Id <= 93599);
            var nm = string.IsNullOrWhiteSpace(t.Name) ? (isLas ? $"拉斯塔巴德 圖{t.Map}" : (isCav ? "大洞穴·北區（拉門進入）" : $"歐姆地監 圖{t.Map}")) : t.Name;
            var hint = string.IsNullOrWhiteSpace(t.RouteHint) ? (isLas ? "拉斯塔巴德全系列自動跑傳點" : (isCav ? "拉斯塔巴德正門(264)→大洞穴北區(33005,32763)" : "大洞穴→隱遁地區→歐姆村→傳點")) : t.RouteHint;
            var ico = isCav ? "🏔" : "🏰";
            opts.Add(new GroupHuntPresetOption
            {
                Key = $"tp:{t.Id}",
                Kind = "teleport",
                TeleportId = t.Id,
                IsOumPortal = !isCav && !isLas,
                MapId = t.Map,
                SpotName = nm,
                Display = $"{ico} {nm} [圖{t.Map} · {hint}]",
                SearchText = $"{nm} {hint} {t.Map} 拉斯塔巴德 拉洞 地監 地下監獄 監獄 暗殺軍 魔獸 法令 冥法 惡靈 長老 黑暗結界 歐姆 大洞穴 拉門 跨圖"
            });
        }
        foreach (var t in antList)
        {
            var nm = string.IsNullOrWhiteSpace(t.Name) ? $"巨蟻洞穴 圖{t.Map}" : t.Name;
            var pxy = (t.PortalX.HasValue && t.PortalY.HasValue) ? $" · 入口{t.PortalX.Value},{t.PortalY.Value}" : "";
            opts.Add(new GroupHuntPresetOption
            {
                Key = $"tp:{t.Id}",
                Kind = "teleport",
                TeleportId = t.Id,
                IsAntPortal = true,
                MapId = t.Map,
                SpotName = nm,
                Display = $"🐜 {nm} [圖{t.Map}{pxy}]",
                SearchText = $"{nm} 巨蟻 螞蟻 蟻洞 沙漠 {t.Map}"
            });
        }
        foreach (var t in toiList)
        {
            var fl = t.ToiFloor > 0 ? t.ToiFloor : (t.Id - 91000);
            var nm = string.IsNullOrWhiteSpace(t.Name) ? $"傲慢之塔 {fl}樓" : t.Name;
            opts.Add(new GroupHuntPresetOption
            {
                Key = $"tp:{t.Id}",
                Kind = "teleport",
                TeleportId = t.Id,
                ToiFloor = fl,
                MapId = t.Map,
                SpotName = nm,
                Display = $"🧗 {nm} [圖{t.Map}]",
                SearchText = $"{nm} 傲慢 {fl}樓 {fl}F {t.Map}"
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
                Display = $"🗺 {kindPfx}{nm} (圖{t.Map}{xy})",
                SearchText = $"{nm} {t.Kind} {t.Map}"
            });
        }

        var prevGfKey = (GfPresetCombo?.SelectedItem as GroupHuntPresetOption)?.Key ?? "manual";
        var ghOptsAll = new List<GroupHuntPresetOption>(opts.Count + 1)
        {
            opts[0],
            new() { Key = "leader", Kind = "leader", Display = "👑 移動到隊長身邊（自動對應隊長 · 預設內建AUTO）", SearchText = "隊長 leader" }
        };
        ghOptsAll.AddRange(opts.Skip(1));
        var ghOpts = string.IsNullOrEmpty(q)
            ? ghOptsAll
            : ghOptsAll.Where(o => o.Kind == "manual" || ContainsCI(o.Display, q) || ContainsCI(o.SearchText, q)).ToList();
        GhPresetCombo.ItemsSource = ghOpts;
        var match = ghOpts.FirstOrDefault(o => o.Key == prevKey)
            ?? (!string.IsNullOrEmpty(q) && ghOpts.Count > 1 ? ghOpts[1] : ghOpts[0]);
        GhPresetCombo.SelectedItem = match;
        if (GfPresetCombo != null && !force)
        {
            GfPresetCombo.ItemsSource = opts;
            GfPresetCombo.SelectedItem = opts.FirstOrDefault(o => o.Key == prevGfKey) ?? opts[0];
        }
    }

    private void SelectGhAutoModeTag(string tag)
    {
        if (GhAutoModeCombo == null) return;
        _syncingGhAutoMode = true;
        try
        {
            foreach (var item in GhAutoModeCombo.Items)
            {
                if (item is ComboBoxItem cbi && string.Equals(cbi.Tag as string, tag, StringComparison.Ordinal))
                {
                    GhAutoModeCombo.SelectedItem = cbi;
                    break;
                }
            }
        }
        finally
        {
            _syncingGhAutoMode = false;
        }
    }

    private void GhAutoModeCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!_syncingGhAutoMode && IsLoaded) _ghAutoModeUserPicked = true;
    }

    private void GhPresetCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!IsLoaded) return;
        if (GhPresetCombo.SelectedItem is not GroupHuntPresetOption opt || opt.Kind == "manual") return;
        if (opt.Kind == "leader")
        {
            GhMapBox.Text = "";
            GhXBox.Text = "";
            GhYBox.Text = "";
            if (!_ghAutoModeUserPicked) SelectGhAutoModeTag("game");
            ShowToast("👑 已選擇「移動到隊長身邊」（預設抵達開啟遊戲內建 AUTO）", 3.5);
            return;
        }
        GhMapBox.Text = opt.MapId.HasValue ? opt.MapId.Value.ToString() : "";
        if (opt.ToiFloor > 0 || opt.IsAntPortal || opt.IsOumPortal)
        {
            GhXBox.Text = "";
            GhYBox.Text = "";
        }
        else
        {
            GhXBox.Text = opt.X.HasValue ? opt.X.Value.ToString() : "";
            GhYBox.Text = opt.Y.HasValue ? opt.Y.Value.ToString() : "";
        }
        if (opt.Kind == "custom" && !string.IsNullOrWhiteSpace(opt.DefaultAutoMode))
            SelectGhAutoModeTag(opt.DefaultAutoMode);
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

    private void InlineJourneyLogs_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { DataContext: CharacterRowViewModel row } ||
            string.IsNullOrWhiteSpace(row.Raw.GroupHuntCmdId)) return;
        e.Handled = true;
        OpenSpotLogs(row.Raw, row.Raw.GroupHuntCmdId);
    }

    private void UpdateDetailDrawer(CharacterRowViewModel? vm)
    {
        DetailLine3Text.ToolTip = vm?.ActivityHint;
        if (vm == null)
        {
            DetailLine1Text.Text = "點選角色可操作單獨 F5／遠端開關 AUTO／回城；雙擊或按 Enter 切換到對應 Chromium 分頁，Space 切換勾選。";
            DetailLine2Text.Text = "";
            DetailLine3Text.Text = "";
            SelActionPanel.IsEnabled = false;
            SelActionPanel.Opacity = 0.45;
            if (RowReviveBtn != null) RowReviveBtn.Visibility = Visibility.Collapsed;
            return;
        }
        DetailLine1Text.Text = vm.DetailLine1;
        DetailLine2Text.Text = vm.DetailLine2;
        DetailLine3Text.Text = vm.DetailLine3;
        SelActionPanel.IsEnabled = true;
        SelActionPanel.Opacity = 1.0;
        if (RowReviveBtn != null)
            RowReviveBtn.Visibility = vm.Raw.IsEffectivelyDead ? Visibility.Visible : Visibility.Collapsed;
    }

    private CharacterRowViewModel? GetSelectedRow() =>
        CharGrid.SelectedItem is CharacterRowViewModel current && _rows.Contains(current) ? current : null;

    private static bool IsCharDupWarn(CharacterTelemetry c) =>
        c.DevDupWarn || c.IpDupWarn || c.DevDupCount > 3 || c.IpDupCount > 3
        || string.Equals(c.DevMode, "real", StringComparison.OrdinalIgnoreCase)
        || c.PrivacyShieldOn == false;

    private DeviceIpAuditState BuildClientDeviceIpAudit(List<CharacterTelemetry> chars, DeviceIpAuditState? srvAudit)
    {
        // Always trust server fleet-wide audit when available so account visibility filters can never hide fleet collisions or exposed tabs.
        if (srvAudit != null && (srvAudit.DupDevices != null || srvAudit.DupIps != null || srvAudit.ExposedRealChars != null))
            return srvAudit;

        var active = chars.Where(c => c.Online || c.InWorld).ToList();
        var devMap = new Dictionary<string, DeviceIpDupDeviceItem>(StringComparer.OrdinalIgnoreCase);
        var ipMap = new Dictionary<string, DeviceIpDupIpItem>(StringComparer.OrdinalIgnoreCase);

        foreach (var c in active)
        {
            var dLbl = (c.DevSpec ?? "").Trim();
            var dKey = string.IsNullOrWhiteSpace(c.DevSpecKey)
                ? (string.IsNullOrEmpty(dLbl) ? "" : "spec:" + dLbl.ToLowerInvariant())
                : c.DevSpecKey.Trim();
            if (!string.IsNullOrEmpty(dKey) && !string.IsNullOrEmpty(dLbl))
            {
                if (!devMap.TryGetValue(dKey, out var dg))
                {
                    dg = new DeviceIpDupDeviceItem
                    {
                        Key = dKey,
                        Label = dLbl,
                        CharNames = new List<string>(),
                        TabIds = new List<string>(),
                        CharKeys = new List<string>()
                    };
                    devMap[dKey] = dg;
                }
                dg.Count++;
                dg.CharNames!.Add(string.IsNullOrWhiteSpace(c.CharName) ? (c.TabId ?? "") : c.CharName);
                dg.TabIds!.Add(c.TabId ?? "");
                dg.CharKeys!.Add(KeyOf(c));
            }

            var ipVal = (c.PublicIp ?? "").Trim();
            if (!string.IsNullOrEmpty(ipVal))
            {
                if (!ipMap.TryGetValue(ipVal, out var ig))
                {
                    ig = new DeviceIpDupIpItem
                    {
                        Ip = ipVal,
                        CharNames = new List<string>(),
                        TabIds = new List<string>(),
                        CharKeys = new List<string>()
                    };
                    ipMap[ipVal] = ig;
                }
                ig.Count++;
                var ipSrc = (c.PublicIpSource ?? "").Trim();
                if (string.Equals(ipSrc, "node", StringComparison.OrdinalIgnoreCase)
                    || string.Equals(ipSrc, "remote-node", StringComparison.OrdinalIgnoreCase)
                    || string.Equals(ipSrc, "lan", StringComparison.OrdinalIgnoreCase))
                    ig.NodeFallbackCount++;
                ig.CharNames!.Add(string.IsNullOrWhiteSpace(c.CharName) ? (c.TabId ?? "") : c.CharName);
                ig.TabIds!.Add(c.TabId ?? "");
                ig.CharKeys!.Add(KeyOf(c));
            }
        }

        foreach (var c in chars)
        {
            var dLbl = (c.DevSpec ?? "").Trim();
            var dKey = string.IsNullOrWhiteSpace(c.DevSpecKey)
                ? (string.IsNullOrEmpty(dLbl) ? "" : "spec:" + dLbl.ToLowerInvariant())
                : c.DevSpecKey.Trim();
            c.DevDupCount = (!string.IsNullOrEmpty(dKey) && devMap.TryGetValue(dKey, out var dg)) ? dg.Count : 0;
            c.DevDupWarn = c.DevDupCount > 3;

            var ipVal = (c.PublicIp ?? "").Trim();
            c.IpDupCount = (!string.IsNullOrEmpty(ipVal) && ipMap.TryGetValue(ipVal, out var ig)) ? ig.Count : 0;
            c.IpDupWarn = c.IpDupCount > 3;
        }

        var dupDevs = devMap.Values.Where(x => x.Count > 3).OrderByDescending(x => x.Count).ToList();
        var dupIps = ipMap.Values.Where(x => x.Count > 3).OrderByDescending(x => x.Count).ToList();
        var exposedReal = active.Count(c => string.Equals(c.DevMode, "real", StringComparison.OrdinalIgnoreCase));
        var warn = dupDevs.Count > 0 || dupIps.Count > 0 || exposedReal > 0;
        var parts = new List<string>();
        if (exposedReal > 0)
            parts.Add($"⚠ {exposedReal} 個在線帳號隱私防護盾已關閉（真實硬體曝露）");
        foreach (var d in dupDevs)
            parts.Add($"💻 虛擬裝置「{d.Label}」重複 {d.Count} 個帳號 ({string.Join("、", (d.CharNames ?? new()).Take(6))})");
        foreach (var g in dupIps)
            parts.Add($"🌐 IP「{g.Ip}」重複 {g.Count} 個帳號 ({string.Join("、", (g.CharNames ?? new()).Take(6))})");

        return new DeviceIpAuditState
        {
            Warn = warn,
            Threshold = 3,
            AuditedCount = active.Count,
            UniqueDeviceCount = devMap.Count,
            UniqueIpCount = ipMap.Count,
            MaxSameDevice = devMap.Count > 0 ? devMap.Values.Max(x => x.Count) : 0,
            MaxSameIp = ipMap.Count > 0 ? ipMap.Values.Max(x => x.Count) : 0,
            ExposedRealCount = exposedReal,
            DupDevices = dupDevs,
            DupIps = dupIps,
            SummaryText = warn
                ? string.Join("   ｜   ", parts)
                : "✅ 裝置與 IP 分流正常"
        };
    }

    private static string ComputeDevIpWarnSig(DeviceIpAuditState audit)
    {
        if (!audit.Warn) return "";
        var dPart = string.Join(",", (audit.DupDevices ?? new()).Select(d => $"{d.Key}={d.Count}"));
        var iPart = string.Join(",", (audit.DupIps ?? new()).Select(g => $"{g.Ip}={g.Count}"));
        var fPart = string.Join(",", (audit.FpCollisions ?? new()).Select(f => $"{f.Fp}={f.Count}/{f.BrowserCount}"));
        return $"D:{dPart}|I:{iPart}|R:{audit.ExposedRealCount}|F:{fPart}";
    }

    private void DetectAndRecordDeviceIpAlert(DeviceIpAuditState audit)
    {
        if (!audit.Warn)
        {
            _lastDevIpAlertSig = "";
            _dismissedDevIpWarnSig = "";
            return;
        }
        var sig = ComputeDevIpWarnSig(audit);
        if (string.Equals(sig, _lastDevIpAlertSig, StringComparison.Ordinal)) return;
        _lastDevIpAlertSig = sig;

        var msg = string.IsNullOrWhiteSpace(audit.SummaryText)
            ? "偵測到虛擬裝置規格或 IP 重複超過 3 個帳號！"
            : audit.SummaryText;
        AddAlertEvent("danger", "裝置/IP超標", "多開稽核", msg);
        ShowToast($"🚨 警告：{msg}", 6.5);
        if (SoundAlertToggle?.IsChecked == true)
        {
            var now = DateTime.UtcNow;
            if (!_lastSoundAt.TryGetValue("devip:dup", out var last) || (now - last).TotalSeconds >= 15)
            {
                _lastSoundAt["devip:dup"] = now;
                try { SystemSounds.Exclamation.Play(); } catch { }
            }
        }
    }

    private void RefreshDevIpWarnBanner()
    {
        if (DevIpWarnBanner == null) return;
        var audit = _latestDevIpAudit;
        if (audit == null || !audit.Warn)
        {
            DevIpWarnBanner.Visibility = Visibility.Collapsed;
            _lastDevIpBannerRenderSig = "";
            return;
        }
        var sig = ComputeDevIpWarnSig(audit);
        if (!string.IsNullOrEmpty(_dismissedDevIpWarnSig) && string.Equals(sig, _dismissedDevIpWarnSig, StringComparison.Ordinal))
        {
            DevIpWarnBanner.Visibility = Visibility.Collapsed;
            return;
        }

        var dupDevs = audit.DupDevices ?? new List<DeviceIpDupDeviceItem>();
        var dupIps = audit.DupIps ?? new List<DeviceIpDupIpItem>();
        var exposedList = audit.ExposedRealChars ?? new List<DeviceIpExposedItem>();
        var fpColls = audit.FpCollisions ?? new List<DeviceIpFpCollisionItem>();
        var threshold = audit.Threshold > 0 ? audit.Threshold : 3;

        if (DevIpWarnDevBadgeText != null)
            DevIpWarnDevBadgeText.Text = audit.ExposedRealCount > 0 || fpColls.Count > 0
                ? $"💻 裝置超標 {dupDevs.Count} 組"
                  + (audit.ExposedRealCount > 0 ? $" · 🛡曝露 {audit.ExposedRealCount}" : "")
                  + (fpColls.Count > 0 ? $" · 🧬指紋撞 {fpColls.Count}" : "")
                : $"💻 裝置超標 {dupDevs.Count} 組";
        if (DevIpWarnDevPill != null)
        {
            var devAlert = dupDevs.Count > 0 || audit.ExposedRealCount > 0 || fpColls.Count > 0;
            DevIpWarnDevPill.Background = devAlert ? Fmt.BrushOf("#5E192B") : Fmt.BrushOf("#1D273B");
            DevIpWarnDevPill.BorderBrush = devAlert ? Fmt.BrushOf("#FF7A8A") : Fmt.BrushOf("#334766");
            if (DevIpWarnDevBadgeText != null)
                DevIpWarnDevBadgeText.Foreground = devAlert ? Fmt.BrushOf("#FFD8DE") : Fmt.BrushOf("#7E93B3");
        }

        if (DevIpWarnIpBadgeText != null)
            DevIpWarnIpBadgeText.Text = $"🌐 IP 超標 {dupIps.Count} 組";
        if (DevIpWarnIpPill != null)
        {
            DevIpWarnIpPill.Background = dupIps.Count > 0 ? Fmt.BrushOf("#4E2610") : Fmt.BrushOf("#1D273B");
            DevIpWarnIpPill.BorderBrush = dupIps.Count > 0 ? Fmt.BrushOf("#F59E0B") : Fmt.BrushOf("#334766");
            if (DevIpWarnIpBadgeText != null)
                DevIpWarnIpBadgeText.Foreground = dupIps.Count > 0 ? Fmt.BrushOf("#FDE68A") : Fmt.BrushOf("#7E93B3");
        }

        if (DevIpHardenBtn != null)
            DevIpHardenBtn.Visibility = (audit.ExposedRealCount > 0 || fpColls.Count > 0) ? Visibility.Visible : Visibility.Collapsed;
        if (DevIpRotateBtn != null)
            DevIpRotateBtn.Visibility = dupDevs.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        if (DevIpFilterBtn != null)
            DevIpFilterBtn.Content = FilterDup?.IsChecked == true ? "🔍 顯示全部" : "🔍 篩選超標";

        var detailSig = sig
            + "|D:" + string.Join(";", dupDevs.Select(d => string.Join(",", d.CharNames ?? new())))
            + "|I:" + string.Join(";", dupIps.Select(g => string.Join(",", g.CharNames ?? new())))
            + "|E:" + string.Join(",", exposedList.Select(x => x.CharName))
            + "|F:" + string.Join(";", fpColls.Select(f => f.Fp + ":" + string.Join(",", f.CharNames ?? new())));

        if (!string.Equals(detailSig, _lastDevIpBannerRenderSig, StringComparison.Ordinal) && DevIpWarnItemsList != null)
        {
            _lastDevIpBannerRenderSig = detailSig;
            var rows = new List<DevIpWarnRowVm>();
            if (exposedList.Count > 0 || audit.ExposedRealCount > 0)
            {
                var expNames = exposedList.Count > 0 ? string.Join("  ·  ", exposedList.Select(x => x.CharName)) : $"{audit.ExposedRealCount} 個在線帳號";
                rows.Add(new DevIpWarnRowVm
                {
                    IsDevice = true,
                    GroupKey = "exposed:real",
                    TypeBadge = "🛡 隱私盾關",
                    TypeBg = Fmt.BrushOf("#6B1222"),
                    TypeBorder = Fmt.BrushOf("#FB7185"),
                    TypeFg = Fmt.BrushOf("#FFE4E6"),
                    TargetLabel = "真實硬體指紋曝露（請按「🛡 一鍵強化隱私盾」）",
                    CountBadge = $"{Math.Max(audit.ExposedRealCount, exposedList.Count)} 隻",
                    ExcessHint = "已關閉隱私盾將直接曝露本機 GPU／CPU／螢幕指紋",
                    NamesText = expNames,
                    FilterQuery = "隱私盾關",
                    CharKeys = exposedList.Select(x => x.CharKey).Where(k => !string.IsNullOrEmpty(k)).ToList(),
                    TabIds = exposedList.Select(x => x.TabId).Where(k => !string.IsNullOrEmpty(k)).ToList(),
                    RotateVisibility = Visibility.Collapsed,
                });
            }
            foreach (var fc in fpColls)
            {
                var names = fc.CharNames != null && fc.CharNames.Count > 0 ? string.Join("  ·  ", fc.CharNames) : "—";
                rows.Add(new DevIpWarnRowVm
                {
                    IsDevice = true,
                    GroupKey = "fp:" + fc.Fp,
                    TypeBadge = "🧬 指紋碰撞",
                    TypeBg = Fmt.BrushOf("#3B1654"),
                    TypeBorder = Fmt.BrushOf("#A78BFA"),
                    TypeFg = Fmt.BrushOf("#F3E8FF"),
                    TargetLabel = $"指紋 #{fc.Fp}",
                    CountBadge = fc.Kind == "clone-browser" ? $"{fc.BrowserCount} 瀏覽器" : $"{fc.Count}/{threshold}",
                    ExcessHint = fc.Kind == "clone-browser"
                        ? "偵測到跨 Chrome 設定檔指紋重疊（疑複製設定檔），請一鍵強化換發獨立指紋"
                        : "單一指紋超過 3 開上限，建議分流或重配指紋",
                    NamesText = names,
                    FilterQuery = fc.Fp,
                    CharKeys = fc.CharKeys != null ? new List<string>(fc.CharKeys) : new List<string>(),
                    TabIds = fc.TabIds != null ? new List<string>(fc.TabIds) : new List<string>(),
                    RotateVisibility = Visibility.Visible,
                });
            }
            foreach (var d in dupDevs)
            {
                var names = d.CharNames != null && d.CharNames.Count > 0 ? string.Join("  ·  ", d.CharNames) : "—";
                var excess = Math.Max(1, d.Count - threshold);
                var fpNote = d.UniqueFpCount > 1 ? $" · 同指紋最多 {d.SameFpMax} 個" : "";
                var canRot = d.Key.StartsWith("vprof:", StringComparison.OrdinalIgnoreCase)
                          || d.Key.StartsWith("mode:", StringComparison.OrdinalIgnoreCase);
                rows.Add(new DevIpWarnRowVm
                {
                    IsDevice = true,
                    GroupKey = d.Key,
                    TypeBadge = "💻 虛擬裝置",
                    TypeBg = Fmt.BrushOf("#521628"),
                    TypeBorder = Fmt.BrushOf("#FF6B7B"),
                    TypeFg = Fmt.BrushOf("#FFD6DC"),
                    TargetLabel = string.IsNullOrWhiteSpace(d.Label) ? d.Key : d.Label,
                    CountBadge = $"{d.Count}/{threshold}",
                    ExcessHint = $"超額 +{excess} 個{fpNote}",
                    NamesText = names,
                    FilterQuery = string.IsNullOrWhiteSpace(d.Label) ? d.Key : d.Label,
                    CharKeys = d.CharKeys != null ? new List<string>(d.CharKeys) : new List<string>(),
                    TabIds = d.TabIds != null ? new List<string>(d.TabIds) : new List<string>(),
                    RotateVisibility = canRot ? Visibility.Visible : Visibility.Collapsed,
                });
            }
            foreach (var g in dupIps)
            {
                var names = g.CharNames != null && g.CharNames.Count > 0 ? string.Join("  ·  ", g.CharNames) : "—";
                var excess = Math.Max(1, g.Count - threshold);
                rows.Add(new DevIpWarnRowVm
                {
                    IsDevice = false,
                    GroupKey = g.Ip,
                    TypeBadge = "🌐 出口 IP",
                    TypeBg = Fmt.BrushOf("#4A2410"),
                    TypeBorder = Fmt.BrushOf("#F59E0B"),
                    TypeFg = Fmt.BrushOf("#FDE68A"),
                    TargetLabel = g.Ip,
                    CountBadge = $"{g.Count}/{threshold}",
                    ExcessHint = g.NodeFallbackCount > 0
                        ? $"超額 +{excess} 個（⚠ 其中 {g.NodeFallbackCount} 隻為主機IP回推，若用多代理請關閉「靜默出口IP」並 F5）"
                        : $"超額 +{excess} 個（實測同出口 IP，請檢查代理／VPN 分流）",
                    NamesText = names,
                    FilterQuery = g.Ip,
                    CharKeys = g.CharKeys != null ? new List<string>(g.CharKeys) : new List<string>(),
                    TabIds = g.TabIds != null ? new List<string>(g.TabIds) : new List<string>(),
                    RotateVisibility = Visibility.Collapsed,
                });
            }
            DevIpWarnItemsList.ItemsSource = rows;
        }
        DevIpWarnBanner.Visibility = Visibility.Visible;
    }

    private Dictionary<string, int> BuildVirtualProfileUsageMap()
    {
        var counts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var k in VirtualProfileKeys) counts[k] = 0;
        foreach (var c in _latestChars)
        {
            var raw = c.DevSpecKey ?? "";
            if (raw.StartsWith("vprof:", StringComparison.OrdinalIgnoreCase))
            {
                var pk = raw[6..];
                counts[pk] = counts.TryGetValue(pk, out var n) ? n + 1 : 1;
            }
        }
        return counts;
    }

    private static string PickLeastUsedVirtualProfile(Dictionary<string, int> counts, string? excludeGroupKey, int weight = 1)
    {
        var exclude = (excludeGroupKey ?? "").StartsWith("vprof:", StringComparison.OrdinalIgnoreCase)
            ? excludeGroupKey![6..]
            : (excludeGroupKey ?? "");
        var bestKey = VirtualProfileKeys
            .Where(k => !string.Equals(k, exclude, StringComparison.OrdinalIgnoreCase))
            .OrderBy(k => counts.TryGetValue(k, out var n) ? n : 0)
            .FirstOrDefault() ?? "auto";
        if (!string.Equals(bestKey, "auto", StringComparison.OrdinalIgnoreCase))
            counts[bestKey] = (counts.TryGetValue(bestKey, out var cur) ? cur : 0) + Math.Max(1, weight);
        return bestKey;
    }

    private int CountTabsInSameFpGroup(string tabId)
    {
        var me = _latestChars.FirstOrDefault(c => string.Equals(c.TabId, tabId, StringComparison.OrdinalIgnoreCase));
        if (me == null || string.IsNullOrWhiteSpace(me.DevFp)) return 1;
        return Math.Max(1, _latestChars.Count(c => string.Equals(c.DevFp, me.DevFp, StringComparison.OrdinalIgnoreCase)));
    }

    private async void DevIpHardenBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var targetTabs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var ex in _latestDevIpAudit?.ExposedRealChars ?? new List<DeviceIpExposedItem>())
            if (!string.IsNullOrWhiteSpace(ex.TabId)) targetTabs.Add(ex.TabId.Trim());
        foreach (var fc in _latestDevIpAudit?.FpCollisions ?? new List<DeviceIpFpCollisionItem>())
            foreach (var tid in (fc.TabIds ?? new List<string>()).Skip(1))
                if (!string.IsNullOrWhiteSpace(tid)) targetTabs.Add(tid.Trim());
        foreach (var c in _latestChars)
            if ((string.Equals(c.DevMode, "real", StringComparison.OrdinalIgnoreCase) || c.PrivacyShieldOn == false) && !string.IsNullOrWhiteSpace(c.TabId))
                targetTabs.Add(c.TabId.Trim());
        if (targetTabs.Count == 0)
        {
            ShowToast("目前沒有需要強化的曝露或碰撞帳號", 3.5);
            return;
        }
        var counts = BuildVirtualProfileUsageMap();
        int sent = 0;
        foreach (var tid in DedupeTabsByDeviceFp(targetTabs))
        {
            if (sent > 0) await Task.Delay(Random.Shared.Next(180, 380));
            var profileKey = PickLeastUsedVirtualProfile(counts, null, CountTabsInSameFpGroup(tid));
            var res = await SendServerControlAsync("privacy-shield-cfg", new[] { tid }, skipPk: false, staggerMs: 0, payload: new { harden = true, rotate = true, profileKey });
            if (res is { Ok: true, DispatchedCount: > 0 }) sent++;
        }
        ShowToast(sent > 0
            ? $"🛡 已一鍵強化 {sent} 組帳號深層隱私盾與獨立虛擬規格（重整分頁後立即全面生效）！"
            : "⚠ 強化指令未送達（請先對舊版分頁執行 F5 升級）", 5.5);
    }, "一鍵強化隱私盾");

    private void DevIpSelectBtn_Click(object sender, RoutedEventArgs e)
    {
        var dupKeys = new HashSet<string>(
            _latestChars.Where(IsCharDupWarn).Select(KeyOf).Where(k => !string.IsNullOrEmpty(k)),
            StringComparer.Ordinal);
        if (dupKeys.Count == 0)
        {
            ShowToast("目前沒有超過 3 個重複的帳號", 3.5);
            return;
        }
        _checkedKeys.Clear();
        foreach (var k in dupKeys) _checkedKeys.Add(k);
        foreach (var vm in _rowByKey.Values) vm.SetCheckedSilent(_checkedKeys.Contains(vm.Key));
        UpdateSelectionScopeUi();
        ShowToast($"☑ 已一鍵勾選全部 {dupKeys.Count} 個虛擬裝置／IP 重複超標帳號", 4.5);
    }

    private void DevIpFilterBtn_Click(object sender, RoutedEventArgs e)
    {
        if (FilterDup == null) return;
        if (FilterDup.IsChecked == true) FilterAll.IsChecked = true;
        else FilterDup.IsChecked = true;
        RefreshDevIpWarnBanner();
    }

    private void DevIpDismissBtn_Click(object sender, RoutedEventArgs e)
    {
        _dismissedDevIpWarnSig = ComputeDevIpWarnSig(_latestDevIpAudit);
        if (DevIpWarnBanner != null) DevIpWarnBanner.Visibility = Visibility.Collapsed;
        ShowToast("已暫時收合重複超標橫幅（若有新超標組別或重複數量增加將自動重新彈出）", 4);
    }

    private void DevIpItemSelectBtn_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not FrameworkElement { DataContext: DevIpWarnRowVm row }) return;
        var liveKeys = new HashSet<string>(_latestChars.Select(KeyOf), StringComparer.Ordinal);
        var picked = row.CharKeys.Where(k => !string.IsNullOrEmpty(k) && liveKeys.Contains(k)).ToList();
        if (picked.Count == 0)
        {
            ShowToast("此衝突組別目前沒有可勾選的在線帳號", 3.5);
            return;
        }
        _checkedKeys.Clear();
        foreach (var k in picked) _checkedKeys.Add(k);
        foreach (var vm in _rowByKey.Values) vm.SetCheckedSilent(_checkedKeys.Contains(vm.Key));
        UpdateSelectionScopeUi();
        ShowToast($"☑ 已勾選【{row.TargetLabel}】共 {picked.Count} 個帳號", 4);
    }

    private void DevIpItemFilterBtn_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not FrameworkElement { DataContext: DevIpWarnRowVm row }) return;
        if (FilterAll != null) FilterAll.IsChecked = true;
        if (SearchBox != null) SearchBox.Text = row.FilterQuery;
        ShowToast($"🔍 已篩選：{row.TargetLabel}", 3.5);
    }

    private List<string> DedupeTabsByDeviceFp(IEnumerable<string> tabIds)
    {
        var fpByTab = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var c in _latestChars)
        {
            if (!string.IsNullOrWhiteSpace(c.TabId) && !string.IsNullOrWhiteSpace(c.DevFp))
                fpByTab[c.TabId] = c.DevFp.Trim();
        }
        var seenFp = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var result = new List<string>();
        foreach (var rawTid in tabIds)
        {
            var tid = (rawTid ?? "").Trim();
            if (string.IsNullOrEmpty(tid)) continue;
            if (fpByTab.TryGetValue(tid, out var fp) && !string.IsNullOrEmpty(fp))
            {
                if (!seenFp.Add(fp)) continue;
            }
            result.Add(tid);
        }
        return result;
    }

    private async void DevIpItemRotateBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not FrameworkElement { DataContext: DevIpWarnRowVm row }) return;
        if (row.TabIds.Count <= 3)
        {
            ShowToast("此組目前未超過 3 個帳號，無須重配", 3.5);
            return;
        }
        var counts = BuildVirtualProfileUsageMap();
        var targets = DedupeTabsByDeviceFp(row.TabIds.Skip(row.GroupKey.StartsWith("fp:", StringComparison.OrdinalIgnoreCase) ? 1 : 3));
        int sent = 0;
        foreach (var tid in targets)
        {
            if (sent > 0) await Task.Delay(Random.Shared.Next(220, 480));
            var profileKey = PickLeastUsedVirtualProfile(counts, row.GroupKey, CountTabsInSameFpGroup(tid));
            var res = await SendServerControlAsync("rotate-device-fp", new[] { tid }, skipPk: false, staggerMs: 0, payload: new { profileKey });
            if (res is { Ok: true, DispatchedCount: > 0 }) sent++;
        }
        ShowToast(sent > 0
            ? $"🎲 已擬人錯峰為【{row.TargetLabel}】多出的 {sent} 組超額指紋群組換發獨立虛擬裝置（重整分頁後生效）！"
            : "⚠ 重配未送達（請先對舊版分頁執行 F5 升級至 v7.0.266+）", 5);
    }, "重配此組超額虛擬裝置");

    private async void DevIpRotateBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var dupDevs = _latestDevIpAudit?.DupDevices;
        if (dupDevs == null || dupDevs.Count == 0)
        {
            ShowToast("目前沒有需要重配的超額虛擬裝置組別", 3.5);
            return;
        }
        var counts = BuildVirtualProfileUsageMap();
        int sent = 0;
        foreach (var d in dupDevs)
        {
            var tids = d.TabIds ?? new List<string>();
            if (tids.Count <= 3) continue;
            foreach (var tid in DedupeTabsByDeviceFp(tids.Skip(3)))
            {
                if (sent > 0) await Task.Delay(Random.Shared.Next(220, 480));
                var profileKey = PickLeastUsedVirtualProfile(counts, d.Key, CountTabsInSameFpGroup(tid));
                var res = await SendServerControlAsync("rotate-device-fp", new[] { tid }, skipPk: false, staggerMs: 0, payload: new { profileKey });
                if (res is { Ok: true, DispatchedCount: > 0 }) sent++;
            }
        }
        ShowToast(sent > 0
            ? $"🎲 已擬人錯峰為 {sent} 組超額指紋群組換發全新獨立虛擬裝置規格！"
            : "⚠ 重配未送達（請先對舊版分頁執行 F5 升級至 v7.0.266+）", 5);
    }, "重配超額虛擬裝置");

    private async void RowRotateDeviceFp_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow();
        if (vm?.Raw == null || string.IsNullOrWhiteSpace(vm.Raw.TabId)) return;
        var counts = BuildVirtualProfileUsageMap();
        var pick = PickLeastUsedVirtualProfile(counts, vm.Raw.DevSpecKey);
        var res = await SendServerControlAsync("rotate-device-fp", new[] { vm.Raw.TabId }, skipPk: false, staggerMs: 0, payload: new { profileKey = pick });
        var errTxt = res?.Error ?? "分頁需先 F5 升級至 v7.0.266+";
        ShowToast(res is { Ok: true, DispatchedCount: > 0 }
            ? $"🎲 已派發「{vm.CharName}」重新配發虛擬裝置規格與指紋"
            : $"⚠ 派發失敗：{errTxt}", 4.5);
    }, "重新配發虛擬裝置");

    // =========================================================================
    // Tab 3.5: 🎒 背包物品設定（遊戲內建自動賣出 / 自動刪除）
    // =========================================================================

    private List<CharacterTelemetry> GetBagScopeCharacters()
    {
        var live = _latestChars.Where(c => c.HasLiveState).ToList();
        if (string.Equals(_bagScopeTag, "checked", StringComparison.Ordinal))
        {
            var picked = live.Where(c => _checkedKeys.Contains(KeyOf(c))).ToList();
            return picked;
        }
        if (_bagScopeTag.StartsWith("char:", StringComparison.Ordinal))
        {
            var key = _bagScopeTag[5..];
            return live.Where(c => string.Equals(KeyOf(c), key, StringComparison.Ordinal)).ToList();
        }
        return live;
    }

    private void SyncBagScopeCombo()
    {
        if (BagScopeCombo == null) return;
        var live = _latestChars.Where(c => c.HasLiveState).ToList();
        var checkedCnt = live.Count(c => _checkedKeys.Contains(KeyOf(c)));
        var opts = new List<(string Tag, string Text)>
        {
            ("all", $"🌐 全部在線角色 ({live.Count})"),
            ("checked", $"☑ 僅總覽已勾選 ({checkedCnt})")
        };
        foreach (var c in live)
        {
            if (string.IsNullOrWhiteSpace(c.TabId)) continue;
            var nm = string.IsNullOrWhiteSpace(c.CharName) ? c.TabId : c.CharName;
            opts.Add(("char:" + KeyOf(c), $"👤 {nm}"));
        }
        if (!opts.Any(o => o.Tag == _bagScopeTag))
            opts.Add((_bagScopeTag, "原角色不在線 · 請重新選取"));
        var sig = string.Join("|", opts.Select(o => o.Tag + "=" + o.Text));
        if (Equals(BagScopeCombo.Tag as string, sig)) return;

        _bagScopeUpdating = true;
        try
        {
            BagScopeCombo.Tag = sig;
            BagScopeCombo.Items.Clear();
            int selIdx = 0;
            for (int i = 0; i < opts.Count; i++)
            {
                BagScopeCombo.Items.Add(new ComboBoxItem { Content = opts[i].Text, Tag = opts[i].Tag });
                if (string.Equals(opts[i].Tag, _bagScopeTag, StringComparison.Ordinal)) selIdx = i;
            }
            BagScopeCombo.SelectedIndex = selIdx;
        }
        finally
        {
            _bagScopeUpdating = false;
        }
    }

    private void RefreshBagSettingsTab(bool forceRebuild)
    {
        if (BagCatalogGrid == null) return;
        if (BagCatalogGrid.ItemsSource == null) BagCatalogGrid.ItemsSource = _bagRows;
        SyncBagScopeCombo();

        var scopeChars = GetBagScopeCharacters();
        var q = (BagSearchBox?.Text ?? "").Trim();
        if (BagSearchPlaceholder != null)
            BagSearchPlaceholder.Visibility = string.IsNullOrEmpty(q) ? Visibility.Visible : Visibility.Collapsed;
        if (BagSearchClearBtn != null)
            BagSearchClearBtn.Visibility = string.IsNullOrEmpty(q) ? Visibility.Collapsed : Visibility.Visible;

        // Fast-path: reuse pre-aggregated server BagCatalog directly for unfiltered "all" scope
        List<BagCatalogItem> allItems;
        int reportedChars = 0;
        if (!_accountFilter.Enabled && string.Equals(_bagScopeTag, "all", StringComparison.Ordinal) && _latestSnapshot?.BagCatalog?.Items != null)
        {
            allItems = _latestSnapshot.BagCatalog.Items;
            reportedChars = _latestSnapshot.BagCatalog.CharCount;
        }
        else
        {
            var map = new Dictionary<int, BagCatalogItem>();
            foreach (var c in scopeChars)
            {
                var bi = c.BagInv;
                if (bi?.Items == null) continue;
                reportedChars++;
                var cName = string.IsNullOrWhiteSpace(c.CharName) ? c.TabId : c.CharName;
                foreach (var it in bi.Items)
                {
                    if (it == null || it.Tid <= 0) continue;
                    if (!map.TryGetValue(it.Tid, out var agg))
                    {
                        agg = new BagCatalogItem
                        {
                            Tid = it.Tid,
                            Name = string.IsNullOrWhiteSpace(it.Name) ? $"道具 {it.Tid}" : it.Name,
                            Cat = string.IsNullOrWhiteSpace(it.Cat) ? "道具" : it.Cat,
                            Protected = it.Protected != 0,
                            Supply = it.Supply != 0,
                            Holders = new List<BagCatalogHolder>()
                        };
                        map[it.Tid] = agg;
                    }
                    else
                    {
                        if (agg.Cat == "規則" && !string.IsNullOrWhiteSpace(it.Cat) && it.Cat != "規則") agg.Cat = it.Cat;
                        if (agg.Name.StartsWith("道具 ", StringComparison.Ordinal) && !string.IsNullOrWhiteSpace(it.Name) && !it.Name.StartsWith("道具 ", StringComparison.Ordinal))
                            agg.Name = it.Name;
                        if (it.Protected == 0) agg.Protected = false;
                        if (it.Supply != 0) agg.Supply = true;
                    }
                    agg.TotalQty += Math.Max(0, it.Qty);
                    if (it.Qty > 0) agg.HolderCount++;
                    if (it.Mode == "s") agg.SellCount++;
                    else if (it.Mode == "d") agg.DeleteCount++;
                    if (it.Qty > 0 || !string.IsNullOrEmpty(it.Mode))
                    {
                        agg.Holders!.Add(new BagCatalogHolder
                        {
                            CharKey = KeyOf(c),
                            TabId = c.TabId,
                            CharName = cName,
                            Qty = it.Qty,
                            Mode = it.Mode
                        });
                    }
                }
            }
            allItems = map.Values
                .OrderByDescending(x => (x.SellCount + x.DeleteCount) > 0 ? 1 : 0)
                .ThenByDescending(x => x.HolderCount)
                .ThenByDescending(x => x.TotalQty)
                .ThenBy(x => x.Name, StringComparer.CurrentCulture)
                .ToList();
        }

        int sellItemCnt = allItems.Count(x => x.SellCount > 0);
        int delItemCnt = allItems.Count(x => x.DeleteCount > 0);
        if (BagKpiTotalVal != null) BagKpiTotalVal.Text = $"{allItems.Count} 種";
        if (BagKpiTotalSub != null) BagKpiTotalSub.Text = $"已回報 {reportedChars} / {scopeChars.Count} 位角色";
        if (BagKpiSellVal != null) BagKpiSellVal.Text = $"{sellItemCnt} 種";
        if (BagKpiDelVal != null) BagKpiDelVal.Text = $"{delItemCnt} 種";
        if (BagKpiScopeVal != null)
        {
            BagKpiScopeVal.Text = _bagScopeTag == "all"
                ? $"全部角色 ({scopeChars.Count})"
                : (_bagScopeTag == "checked" ? $"已勾選 ({scopeChars.Count})" : (scopeChars.FirstOrDefault()?.CharName ?? "單一角色"));
        }
        if (BagKpiScopeSub != null)
        {
            BagKpiScopeSub.Text = reportedChars < scopeChars.Count
                ? $"⚠ 尚有 {scopeChars.Count - reportedChars} 位角色未升級 v7.0.269+"
                : "✅ 範圍內全部角色皆已即時同步背包";
        }

        string flt = "all";
        if (BagFilterSell?.IsChecked == true) flt = "sell";
        else if (BagFilterDel?.IsChecked == true) flt = "del";
        else if (BagFilterNone?.IsChecked == true) flt = "none";
        else if (BagFilterWeapon?.IsChecked == true) flt = "武器";
        else if (BagFilterArmor?.IsChecked == true) flt = "防具";
        else if (BagFilterMisc?.IsChecked == true) flt = "道具";

        var filtered = allItems.Where(x =>
        {
            if (flt == "sell" && x.SellCount <= 0) return false;
            if (flt == "del" && x.DeleteCount <= 0) return false;
            if (flt == "none" && (x.SellCount > 0 || x.DeleteCount > 0)) return false;
            if ((flt == "武器" || flt == "防具" || flt == "道具") && !string.Equals(x.Cat, flt, StringComparison.Ordinal)) return false;
            if (!string.IsNullOrEmpty(q))
            {
                bool hit = ContainsCI(x.Name, q)
                    || x.Tid.ToString().Contains(q, StringComparison.Ordinal)
                    || (x.Holders != null && x.Holders.Any(h => ContainsCI(h.CharName, q)));
                if (!hit) return false;
            }
            return true;
        }).ToList();

        var renderSig = $"{_bagScopeTag}|{flt}|{q}|{reportedChars}|{scopeChars.Count}|" +
            string.Join(";", filtered.Select(x => $"{x.Tid}:{x.TotalQty}:{x.HolderCount}:{x.SellCount}:{x.DeleteCount}:{(x.Protected ? 1 : 0)}:{(x.Supply ? 1 : 0)}"));
        if (!forceRebuild && string.Equals(renderSig, _lastBagRenderSig, StringComparison.Ordinal))
        {
            UpdateBagSelectionText();
            return;
        }
        _lastBagRenderSig = renderSig;

        int denom = Math.Max(1, reportedChars);
        _bagRows.Clear();
        foreach (var it in filtered)
        {
            var holders = (it.Holders ?? new List<BagCatalogHolder>())
                .OrderByDescending(h => h.Qty)
                .ThenBy(h => h.CharName, StringComparer.CurrentCulture)
                .ToList();
            var hPreview = holders.Count == 0
                ? "—"
                : string.Join(" · ", holders.Take(4).Select(h => $"{h.CharName}×{h.Qty}{(h.Mode == "s" ? "[賣]" : (h.Mode == "d" ? "[刪]" : ""))}"))
                  + (holders.Count > 4 ? $" …等 {holders.Count} 隻" : "");
            var hTip = holders.Count == 0
                ? "目前無角色持有"
                : string.Join("\n", holders.Select(h =>
                {
                    var mTxt = h.Mode == "s" ? "💰 自動賣出" : (h.Mode == "d" ? "🗑 自動刪除" : "— 未設定");
                    return $"{h.CharName}：數量 {h.Qty:N0}（{mTxt}）";
                }));

            string badge;
            SolidColorBrush sBg, sBorder, sFg;
            if (it.SellCount > 0 && it.DeleteCount > 0)
            {
                badge = $"💰 賣 {it.SellCount} · 🗑 刪 {it.DeleteCount} / {denom}";
                sBg = Fmt.BrushOf("#3B2516"); sBorder = Fmt.BrushOf("#F59E0B"); sFg = Fmt.BrushOf("#FDE68A");
            }
            else if (it.SellCount > 0)
            {
                badge = it.SellCount >= denom ? $"💰 全部自動賣出 ({it.SellCount}/{denom})" : $"💰 自動賣出 ({it.SellCount}/{denom})";
                sBg = Fmt.BrushOf("#382B11"); sBorder = Fmt.BrushOf("#F7C948"); sFg = Fmt.BrushOf("#FDE68A");
            }
            else if (it.DeleteCount > 0)
            {
                badge = it.DeleteCount >= denom ? $"🗑 全部自動刪除 ({it.DeleteCount}/{denom})" : $"🗑 自動刪除 ({it.DeleteCount}/{denom})";
                sBg = Fmt.BrushOf("#421420"); sBorder = Fmt.BrushOf("#FF5D6C"); sFg = Fmt.BrushOf("#FFD4DC");
            }
            else
            {
                badge = "— 未設定";
                sBg = Fmt.BrushOf("#152238"); sBorder = Fmt.BrushOf("#294066"); sFg = Fmt.BrushOf("#8AA2C4");
            }

            var catBrush = it.Cat switch
            {
                "武器" => Fmt.BrushOf("#FB923C"),
                "防具" => Fmt.BrushOf("#60A5FA"),
                "規則" => Fmt.BrushOf("#C084FC"),
                _ => Fmt.BrushOf("#3EE0CF")
            };
            var tagTxt = it.Protected ? "🛡 保護品" : (it.Supply ? "🧪 AUTO補給" : "");
            var tagBrush = it.Protected ? Fmt.BrushOf("#94A3B8") : Fmt.BrushOf("#38BDF8");

            _bagRows.Add(new BagCatalogRowVm
            {
                IsSelected = _bagCheckedTids.Contains(it.Tid),
                Tid = it.Tid,
                Name = it.Name,
                Cat = it.Cat,
                CatBrush = catBrush,
                TotalQty = it.TotalQty,
                HolderCount = it.HolderCount,
                HoldersText = hPreview,
                HoldersTooltip = hTip,
                SellCount = it.SellCount,
                DeleteCount = it.DeleteCount,
                Protected = it.Protected,
                Supply = it.Supply,
                TagText = tagTxt,
                TagBrush = tagBrush,
                StatusBadge = badge,
                StatusBg = sBg,
                StatusBorder = sBorder,
                StatusFg = sFg,
                CanModify = !it.Protected,
                CanDelete = !it.Protected && !it.Supply
            });
        }

        if (BagEmptyOverlay != null)
            BagEmptyOverlay.Visibility = _bagRows.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        SyncBagCopySourceCombo();
        UpdateBagSelectionText();
    }

    private void UpdateBagSelectionText()
    {
        if (BagSelectionText == null) return;
        int selCnt = _bagRows.Count(r => r.IsSelected);
        BagSelectionText.Text = $"已勾選 {selCnt} / {_bagRows.Count} 種顯示物品";
    }

    private void BagFilter_Changed(object sender, RoutedEventArgs e)
    {
        if (!IsLoaded) return;
        RefreshBagSettingsTab(forceRebuild: true);
    }

    private void BagSearchClearBtn_Click(object sender, RoutedEventArgs e)
    {
        if (BagSearchBox != null) BagSearchBox.Text = "";
    }

    private void BagScopeCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!IsLoaded || _bagScopeUpdating) return;
        if (BagScopeCombo?.SelectedItem is ComboBoxItem { Tag: string tag })
        {
            _bagScopeTag = tag;
            RefreshBagSettingsTab(forceRebuild: true);
        }
    }

    private void BagRowCheck_Changed(object sender, RoutedEventArgs e)
    {
        if (sender is FrameworkElement { DataContext: BagCatalogRowVm row })
        {
            if (row.IsSelected) _bagCheckedTids.Add(row.Tid);
            else _bagCheckedTids.Remove(row.Tid);
            UpdateBagSelectionText();
        }
    }

    private void BagSelectAllBtn_Click(object sender, RoutedEventArgs e)
    {
        foreach (var r in _bagRows)
        {
            r.IsSelected = true;
            _bagCheckedTids.Add(r.Tid);
        }
        UpdateBagSelectionText();
    }

    private void BagSelectClearBtn_Click(object sender, RoutedEventArgs e)
    {
        foreach (var r in _bagRows) r.IsSelected = false;
        _bagCheckedTids.Clear();
        UpdateBagSelectionText();
    }

    private async void BagRefreshBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (_wsConnected) await SendWsJsonAsync("{\"type\":\"refresh\"}", _cts.Token);
        RefreshBagSettingsTab(forceRebuild: true);
        ShowToast("🎒 已刷新全角色背包物品與自動規則清單", 3);
    }, "刷新背包物品設定");

    private async Task ApplyBagRulesAsync(IEnumerable<BagCatalogRowVm> items, string mode)
    {
        var itemList = items.Where(x => x != null && x.Tid > 0).ToList();
        if (itemList.Count == 0)
        {
            ShowToast("請先勾選至少 1 種物品", 3.5);
            return;
        }
        var targetChars = GetBagScopeCharacters().Where(c => !string.IsNullOrWhiteSpace(c.TabId)).ToList();
        if (targetChars.Count == 0)
        {
            ShowToast(_bagScopeTag == "checked" ? "總覽頁面目前沒有勾選任何在線角色" : "目前沒有在線角色可套用規則", 4);
            return;
        }
        if (mode == "delete")
        {
            var ans = MessageBox.Show(
                $"確定要將勾選的 {itemList.Count} 種物品設為「遊戲內建自動刪除」並同步套用到 {targetChars.Count} 位角色嗎？\n\n（設定後角色拾取或持有未強化／無屬性的該物品將會自動刪除，補給消耗品與保護品將自動略過）",
                "確認批次設定自動刪除", MessageBoxButton.YesNo, MessageBoxImage.Warning);
            if (ans != MessageBoxResult.Yes) return;
        }
        if (!TargetsStillMatch(targetChars)) return;
        var ops = itemList.Select(x => new { tid = x.Tid, mode }).ToList();
        var tids = TargetTabs(targetChars);
        var res = await SendServerControlAsync("bag-auto-sell", tids, skipPk: false, staggerMs: 0, payload: new { ops });
        var actLabel = mode == "sell" ? "💰 自動賣出" : (mode == "delete" ? "🗑 自動刪除" : "🧹 清除規則");
        if (res is { Ok: true, DispatchedCount: > 0 })
        {
            var title = itemList.Count == 1 ? $"「{itemList[0].Name}」" : $"{itemList.Count} 種物品";
            var spanTxt = res.MaxDelayMs > 0 ? $"（擬人錯峰 {res.MinDelayMs / 1000.0:0.1}~{res.MaxDelayMs / 1000.0:0.1}s）" : "";
            ShowToast($"🎒 已將 {title} 設為【{actLabel}】並送達 {res.DispatchedCount} 位角色 {spanTxt}", 5);
            await Task.Delay(Math.Clamp(res.MaxDelayMs + 450, 500, 4500));
            if (_wsConnected) await SendWsJsonAsync("{\"type\":\"refresh\"}", _cts.Token);
            RefreshBagSettingsTab(forceRebuild: true);
        }
        else
        {
            ShowToast($"⚠ 派發失敗：{res?.Error ?? "請確認目標角色分頁已升級至 v7.0.269+"}", 5);
        }
    }

    private async void BagBatchSellBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(
        () => ApplyBagRulesAsync(_bagRows.Where(r => r.IsSelected && r.CanModify), "sell"), "批次設定自動賣出");

    private async void BagBatchDeleteBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(
        () => ApplyBagRulesAsync(_bagRows.Where(r => r.IsSelected && r.CanDelete), "delete"), "批次設定自動刪除");

    private async void BagBatchRemoveBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(
        () => ApplyBagRulesAsync(_bagRows.Where(r => r.IsSelected), "remove"), "批次清除背包規則");

    private async void BagRowSellBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is FrameworkElement { DataContext: BagCatalogRowVm row })
            await ApplyBagRulesAsync(new[] { row }, "sell");
    }, "設定單項自動賣出");

    private async void BagRowDeleteBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is FrameworkElement { DataContext: BagCatalogRowVm row })
            await ApplyBagRulesAsync(new[] { row }, "delete");
    }, "設定單項自動刪除");

    private async void BagRowRemoveBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is FrameworkElement { DataContext: BagCatalogRowVm row })
            await ApplyBagRulesAsync(new[] { row }, "remove");
    }, "清除單項背包規則");

    // ════════════════════════════════════════════════════════════════════════
    //  🐾 一鍵寵物設定分頁（自動補血 / 加速 / 復活 / 呼叫 / 餵食 / 收集 / 寄放）
    // ════════════════════════════════════════════════════════════════════════

    private static string FormatPetHealLabel(int pct, int pot, int heal)
    {
        if (pct <= 0) return "— 不補 (0%)";
        string method = heal switch
        {
            1 => "初級治癒術",
            19 => "中級治癒術",
            35 => "高級治癒術",
            49 => "體力回復術",
            57 => "全部治癒術",
            > 0 => $"治癒#{heal}",
            _ => pot switch { 0 => "喝紅水", 1 => "喝橙水", 2 => "喝白水", _ => "藥水" }
        };
        return $"<{pct}% {method}";
    }

    private static string FormatPetGreenLabel(bool green, int gmode)
    {
        if (!green) return "— 關閉";
        return gmode switch
        {
            1 => "⚡ 加速術",
            2 => "⚡ 強化綠水",
            _ => "⚡ 綠水"
        };
    }

    private static string FormatPetBattleMode(int st, int state)
    {
        if (state != 1) return "—";
        return st switch
        {
            1 => "⚔ 攻擊",
            2 => "🛡 防禦",
            3 => "💤 休息",
            4 => "↔ 散開",
            5 => "👁 警戒",
            _ => "—"
        };
    }

    private void RefreshPetSettingsTab()
    {
        if (PetCatalogGrid == null) return;
        if (PetCatalogGrid.ItemsSource == null) PetCatalogGrid.ItemsSource = _petRows;
        var pc = _latestSnapshot?.PetCatalog;
        var allPets = pc?.Pets ?? new List<PetCatalogItem>();

        PetKpiTotalVal.Text = $"{pc?.TotalPets ?? allPets.Count} 隻";
        PetKpiTotalSub.Text = $"持寵 {pc?.OwnerCount ?? 0} 位 · 已回報 {pc?.CharCount ?? 0} / {pc?.TotalChars ?? 0} 位";
        PetKpiStateVal.Text = $"{pc?.ActiveCount ?? 0} / {pc?.StashedCount ?? 0} / {pc?.DeadCount ?? 0}";
        PetKpiFoodVal.Text = $"{pc?.HungryCount ?? 0} 隻";
        PetKpiAutoVal.Text = $"{pc?.ReviveOnCount ?? 0} / {pc?.SummonOnCount ?? 0}";

        var q = (PetSearchBox?.Text ?? "").Trim();
        var flt = (PetStatusFilterCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all";

        var petFiltered = new List<PetCatalogItem>();
        foreach (var p in allPets)
        {
            if (flt == "active" && p.State != 1) continue;
            if (flt == "stashed" && p.State != 0) continue;
            if (flt == "dead" && p.State != 2) continue;
            if (flt == "hungry" && !(p.State == 1 && p.Food.HasValue && p.Food.Value < 50)) continue;

            var cleanChar = StripCloudPrefix(p.CharName);
            if (!string.IsNullOrEmpty(q)
                && !ContainsCI(cleanChar, q)
                && !ContainsCI(p.HostLabel, q)
                && !ContainsCI(p.Name, q)) continue;
            petFiltered.Add(p);
        }

        var petSig = $"{flt}|{q}|{allPets.Count}|" + string.Join(";", petFiltered.Select(p =>
            $"{p.TabId}:{p.CharName}:{p.Collar}:{p.CompId}:{p.Name}:{p.Lv}:{p.State}:{p.Hp}:{p.Mhp}:{p.Food}:{p.Pct}:{p.Pot}:{p.Heal}:{(p.Green ? 1 : 0)}:{p.Gmode}:{(p.Revive ? 1 : 0)}:{p.ReviveMode}:{(p.Summon ? 1 : 0)}:{p.St}:{p.PetMpPct}:{(p.DeathPauseOn ? 1 : 0)}"));
        if (string.Equals(petSig, _lastPetRenderSig, StringComparison.Ordinal)) return;
        _lastPetRenderSig = petSig;

        _petRows.Clear();
        foreach (var p in petFiltered)
        {
            var cleanChar = StripCloudPrefix(p.CharName);

            var (hShort, hBg, hBd, hFg) = p.HostLabel switch
            {
                "本機" or "" => ("本機", "#0E2926", "#1F6E61", "#5EEAD4"),
                var s when s.Contains("GCP", StringComparison.OrdinalIgnoreCase) => ("GCP", "#12243B", "#2B5E9E", "#7DD3FC"),
                var s when s.Contains("Contabo", StringComparison.OrdinalIgnoreCase) => ("Contabo", "#2E2112", "#8A5A1E", "#FCD34D"),
                var s when s.StartsWith("Win", StringComparison.OrdinalIgnoreCase) => ("Win", "#23193B", "#5B3FA3", "#C4B5FD"),
                _ => (p.HostLabel.Length > 6 ? p.HostLabel[..6] : p.HostLabel, "#12243B", "#2B5E9E", "#7DD3FC")
            };

            var (stTxt, stBg, stBd, stFg) = p.State switch
            {
                1 => ("⚡ 在身邊", "#102E24", "#1F7A5B", "#6EE7B7"),
                2 => ("💀 已死亡", "#33141D", "#8F263C", "#FDA4AF"),
                _ => ("🎒 項圈中", "#152238", "#2B4570", "#93C5FD")
            };

            string kindTxt = p.Kind switch
            {
                1 => p.Collar > 0 ? $"寵物 · 項圈#{p.Collar}" : "寵物",
                2 => "召喚獸",
                3 => "迷魅",
                4 or 5 => "屬性精靈",
                6 => "造屍",
                _ => "夥伴"
            };

            string hpPart = p.Mhp > 0 ? $"HP {p.Hp}/{p.Mhp}" : "HP —";
            string foodPart = p.Food.HasValue ? $" · 飽食 {p.Food.Value}%" : "";
            string hpFoodColor = (p.State == 2 || (p.Mhp > 0 && p.Hp * 100 / p.Mhp < 35)) ? "#FCA5A5"
                : (p.Food.HasValue && p.Food.Value < 50 ? "#FDE047" : "#CBD5E1");

            var lcParts = new List<string>();
            if (p.Revive)
            {
                var rm = p.ReviveMode switch { 0 => "返生", 2 => "終返", _ => "復活卷" };
                lcParts.Add($"💫{rm}");
            }
            if (p.Summon) lcParts.Add("📣自叫");
            if (p.DeathPauseOn) lcParts.Add("🛡連死停");
            if (p.PetMpPct > 0) lcParts.Add($"MP<{p.PetMpPct}%停魔");

            _petRows.Add(new PetCatalogRowVm
            {
                TabId = p.TabId,
                CharKey = p.CharKey,
                HostShort = hShort,
                HostBg = Fmt.BrushOf(hBg),
                HostBorder = Fmt.BrushOf(hBd),
                HostFg = Fmt.BrushOf(hFg),
                CleanCharName = cleanChar,
                PetTitle = $"{p.Name}  Lv.{p.Lv}",
                KindLabel = kindTxt,
                State = p.State,
                StateBadge = stTxt,
                StateBg = Fmt.BrushOf(stBg),
                StateBorder = Fmt.BrushOf(stBd),
                StateFg = Fmt.BrushOf(stFg),
                HpFoodText = hpPart + foodPart,
                HpFoodFg = Fmt.BrushOf(hpFoodColor),
                HealCfgText = FormatPetHealLabel(p.Pct, p.Pot, p.Heal),
                HealCfgFg = Fmt.BrushOf(p.Pct > 0 ? "#7DD3FC" : "#64748B"),
                GreenCfgText = FormatPetGreenLabel(p.Green, p.Gmode),
                GreenCfgFg = Fmt.BrushOf(p.Green ? "#5EEAD4" : "#64748B"),
                LifecycleText = lcParts.Count > 0 ? string.Join(" · ", lcParts) : "— 未啟用",
                LifecycleFg = Fmt.BrushOf(lcParts.Count > 0 ? "#C4B5FD" : "#64748B"),
                ModeText = FormatPetBattleMode(p.St, p.State),
                ModeFg = Fmt.BrushOf(p.St == 1 ? "#FCA5A5" : (p.St == 2 ? "#7DD3FC" : "#94A3B8")),
                Raw = p
            });
        }

        if (PetGridCountText != null) PetGridCountText.Text = $"顯示 {_petRows.Count} / {allPets.Count} 隻寵物";
        if (PetSampleSourceCombo != null)
        {
            var prevTag = (PetSampleSourceCombo.SelectedItem as ComboBoxItem)?.Tag as string;
            PetSampleSourceCombo.Items.Clear();
            int selIdx = 0;
            for (int i = 0; i < allPets.Count; i++)
            {
                var pt = allPets[i];
                var tag = $"{pt.TabId}|{pt.Name}";
                var disp = $"{StripCloudPrefix(pt.CharName)} · {pt.Name}";
                PetSampleSourceCombo.Items.Add(new ComboBoxItem { Content = disp, Tag = tag });
                if (!string.IsNullOrEmpty(prevTag) && string.Equals(prevTag, tag, StringComparison.Ordinal)) selIdx = i;
            }
            if (PetSampleSourceCombo.Items.Count > 0) PetSampleSourceCombo.SelectedIndex = selIdx;
        }
        UpdatePetScopeCountBadge();
        if (PetEmptyOverlay != null)
        {
            PetEmptyOverlay.Visibility = _petRows.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
            if (allPets.Count > 0 && _petRows.Count == 0)
            {
                PetEmptyTitle.Text = "沒有符合篩選條件的寵物";
                PetEmptyHint.Text = "請清空搜尋關鍵字或切換狀態篩選。";
            }
            else
            {
                PetEmptyTitle.Text = "🐾 尚無角色回報寵物／項圈清單";
                PetEmptyHint.Text = "請確認分頁已按 F5 升級至 v7.0.274+ 且角色已進入遊戲世界；也可直接點上方「🔄 重新讀取寵物」。";
            }
        }
    }

    private static string StripCloudPrefix(string? name)
    {
        var s = (name ?? "").Trim();
        if (s.StartsWith("[☁"))
        {
            var end = s.IndexOf(']');
            if (end > 0 && end + 1 < s.Length) return s[(end + 1)..].Trim();
        }
        return s;
    }

    private List<CharacterTelemetry> GetPetTargetCharacters()
    {
        var all = _latestChars
            .Where(c => c.HasLiveState && !string.IsNullOrWhiteSpace(c.TabId))
            .ToList();
        var scopeTag = (PetScopeCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all";
        if (scopeTag == "checked")
        {
            return all.Where(c => _checkedKeys.Contains(KeyOf(c))).ToList();
        }
        return all;
    }

    private void PetFilter_Changed(object sender, EventArgs e)
    {
        if (IsLoaded) RefreshPetSettingsTab();
    }

    private void PetPresetFull_Click(object sender, RoutedEventArgs e)
    {
        PetApplyHealChk.IsChecked = true;
        PetHealPctBox.Text = "75";
        SelectComboByTag(PetHealMethodCombo, "p0");
        SelectComboByTag(PetFallbackPotCombo, "0");
        PetApplyGreenChk.IsChecked = true;
        PetGreenOnChk.IsChecked = true;
        SelectComboByTag(PetGreenModeCombo, "2");
        PetApplyLifecycleChk.IsChecked = true;
        PetReviveChk.IsChecked = true;
        SelectComboByTag(PetReviveModeCombo, "1");
        PetSummonChk.IsChecked = true;
        PetApplyGlobalChk.IsChecked = true;
        PetMpPctBox.Text = "30";
        PetDeathPauseChk.IsChecked = true;
        SelectComboByTag(PetBattleModeCombo, "aggressive");
        ShowToast("⚔ 已套用「掛機全配」範本（按下「🐾 一鍵套用寵物設定」即可下發至目標角色）", 4);
    }

    private void PetPresetSave_Click(object sender, RoutedEventArgs e)
    {
        PetApplyHealChk.IsChecked = true;
        PetHealPctBox.Text = "70";
        SelectComboByTag(PetHealMethodCombo, "p1");
        SelectComboByTag(PetFallbackPotCombo, "1");
        PetApplyGreenChk.IsChecked = true;
        PetGreenOnChk.IsChecked = true;
        SelectComboByTag(PetGreenModeCombo, "0");
        PetApplyLifecycleChk.IsChecked = true;
        PetReviveChk.IsChecked = true;
        SelectComboByTag(PetReviveModeCombo, "1");
        PetSummonChk.IsChecked = true;
        PetApplyGlobalChk.IsChecked = true;
        PetMpPctBox.Text = "30";
        PetDeathPauseChk.IsChecked = true;
        SelectComboByTag(PetBattleModeCombo, "defensive");
        ShowToast("🛡 已套用「保命省水」範本（按下「🐾 一鍵套用寵物設定」即可下發）", 4);
    }

    private void PetPresetMagic_Click(object sender, RoutedEventArgs e)
    {
        PetApplyHealChk.IsChecked = true;
        PetHealPctBox.Text = "75";
        SelectComboByTag(PetHealMethodCombo, "h35");
        SelectComboByTag(PetFallbackPotCombo, "2");
        PetApplyGreenChk.IsChecked = true;
        PetGreenOnChk.IsChecked = true;
        SelectComboByTag(PetGreenModeCombo, "1");
        PetApplyLifecycleChk.IsChecked = true;
        PetReviveChk.IsChecked = true;
        SelectComboByTag(PetReviveModeCombo, "1");
        PetSummonChk.IsChecked = true;
        PetApplyGlobalChk.IsChecked = true;
        PetMpPctBox.Text = "30";
        PetDeathPauseChk.IsChecked = true;
        SelectComboByTag(PetBattleModeCombo, "aggressive");
        ShowToast("✨ 已套用「法／妖魔補」範本（未學魔法的角色會自動改喝白水／綠水）", 4.5);
    }

    private void PetPresetOff_Click(object sender, RoutedEventArgs e)
    {
        PetApplyHealChk.IsChecked = true;
        PetHealPctBox.Text = "0";
        PetApplyGreenChk.IsChecked = true;
        PetGreenOnChk.IsChecked = false;
        PetApplyLifecycleChk.IsChecked = true;
        PetReviveChk.IsChecked = false;
        PetSummonChk.IsChecked = false;
        PetApplyGlobalChk.IsChecked = true;
        PetDeathPauseChk.IsChecked = false;
        SelectComboByTag(PetBattleModeCombo, "");
        ShowToast("💤 已填入「停用照顧」範本（按下「🐾 一鍵套用寵物設定」即可關閉全體自動照顧）", 4);
    }

    private void PetReadSampleBtn_Click(object sender, RoutedEventArgs e)
    {
        PetCatalogItem? sample = null;
        if (PetSampleSourceCombo?.SelectedItem is ComboBoxItem { Tag: string srcTag } && _latestSnapshot?.PetCatalog?.Pets != null)
        {
            sample = _latestSnapshot.PetCatalog.Pets.FirstOrDefault(p => string.Equals($"{p.TabId}|{p.Name}", srcTag, StringComparison.Ordinal));
        }
        sample ??= (PetCatalogGrid?.SelectedItem as PetCatalogRowVm)?.Raw
            ?? _latestSnapshot?.PetCatalog?.Pets?.FirstOrDefault();
        if (sample == null)
        {
            ShowToast("目前尚無寵物資料可讀取，請先點「🔄 重新讀取寵物」", 4);
            return;
        }
        PetApplyHealChk.IsChecked = true;
        PetHealPctBox.Text = sample.Pct.ToString();
        SelectComboByTag(PetHealMethodCombo, sample.Heal > 0 ? $"h{sample.Heal}" : $"p{sample.Pot}");
        SelectComboByTag(PetFallbackPotCombo, sample.Pot.ToString());
        PetApplyGreenChk.IsChecked = true;
        PetGreenOnChk.IsChecked = sample.Green;
        SelectComboByTag(PetGreenModeCombo, sample.Gmode.ToString());
        PetApplyLifecycleChk.IsChecked = true;
        PetReviveChk.IsChecked = sample.Revive;
        SelectComboByTag(PetReviveModeCombo, sample.ReviveMode.ToString());
        PetSummonChk.IsChecked = sample.Summon;
        PetApplyGlobalChk.IsChecked = true;
        PetMpPctBox.Text = sample.PetMpPct.ToString();
        PetDeathPauseChk.IsChecked = sample.DeathPauseOn;
        ShowToast($"📥 已讀取 {StripCloudPrefix(sample.CharName)} 的「{sample.Name}」現有設定", 4);
    }

    private async Task DispatchPetActionAsync(object payload, string actionTitle)
    {
        var targets = GetPetTargetCharacters();
        if (targets.Count == 0)
        {
            var isChecked = ((PetScopeCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all") == "checked";
            ShowToast(isChecked ? "總覽分頁目前沒有勾選任何在線角色" : "目前沒有在線且在遊戲世界中的角色", 4);
            return;
        }
        var tids = targets.Select(c => c.TabId).ToList();
        var res = await SendServerControlAsync("pet-settings", tids, skipPk: false, staggerMs: 0, payload: payload);
        if (res is { Ok: true, DispatchedCount: > 0 })
        {
            var spanTxt = res.MaxDelayMs > 0 ? $"（擬人錯峰 {res.MinDelayMs / 1000.0:0.1}~{res.MaxDelayMs / 1000.0:0.1}s）" : "";
            ShowToast($"🐾 已下發【{actionTitle}】至 {res.DispatchedCount} 位角色 {spanTxt}", 5);
            var firstDelay = Math.Clamp(res.MaxDelayMs + 900, 900, 5000);
            await Task.Delay(firstDelay);
            if (_wsConnected) await SendWsJsonAsync("{\"type\":\"refresh\"}", _cts.Token);
            RefreshPetSettingsTab();
            var tailDelay = Math.Min(22000, res.MaxDelayMs + 1800) - firstDelay;
            if (tailDelay > 600)
            {
                await Task.Delay(tailDelay);
                if (_wsConnected) await SendWsJsonAsync("{\"type\":\"refresh\"}", _cts.Token);
                RefreshPetSettingsTab();
            }
        }
        else
        {
            ShowToast($"⚠ 下發失敗：{res?.Error ?? "請確認目標角色分頁已升級至 v7.0.274+"}", 5);
        }
    }

    private async void PetApplyBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        bool applyHeal = PetApplyHealChk.IsChecked == true;
        bool applyGreen = PetApplyGreenChk.IsChecked == true;
        bool applyLifecycle = PetApplyLifecycleChk.IsChecked == true;
        bool applyGlobal = PetApplyGlobalChk.IsChecked == true;
        string battleMode = (PetBattleModeCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";

        if (!applyHeal && !applyGreen && !applyLifecycle && !applyGlobal && string.IsNullOrEmpty(battleMode))
        {
            ShowToast("請至少勾選一項寵物設定或選擇戰鬥模式", 3.5);
            return;
        }

        int pct = int.TryParse(PetHealPctBox.Text?.Trim(), out var parsedPct) ? Math.Clamp(parsedPct, 0, 99) : 75;
        int petMpPct = int.TryParse(PetMpPctBox.Text?.Trim(), out var parsedMp) ? Math.Clamp(parsedMp, 0, 100) : 30;
        string healTag = (PetHealMethodCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "p0";
        int pot = 0;
        int heal = 0;
        if (healTag.StartsWith("h") && int.TryParse(healTag[1..], out var hSid)) heal = hSid;
        else if (healTag.StartsWith("p") && int.TryParse(healTag[1..], out var pIdx)) pot = Math.Clamp(pIdx, 0, 2);

        int fallbackPot = int.TryParse((PetFallbackPotCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var fp) ? Math.Clamp(fp, 0, 2) : 0;
        int gmode = int.TryParse((PetGreenModeCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var gm) ? Math.Clamp(gm, 0, 2) : 2;
        int reviveMode = int.TryParse((PetReviveModeCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var rm) ? Math.Clamp(rm, 0, 2) : 1;
        string petScope = (PetTargetKindCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all";

        var payload = new
        {
            scope = petScope,
            applyHeal,
            pct,
            pot,
            heal,
            fallbackPot,
            applyGreen,
            green = PetGreenOnChk.IsChecked == true,
            gmode,
            applyAutoLifecycle = applyLifecycle,
            revive = PetReviveChk.IsChecked == true,
            reviveMode,
            summon = PetSummonChk.IsChecked == true,
            applyGlobal,
            petMpPct,
            deathPauseOn = PetDeathPauseChk.IsChecked == true,
            battleMode
        };
        await DispatchPetActionAsync(payload, "一鍵套用寵物設定");
    }, "一鍵套用寵物設定");

    private async void PetFeedBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        int below = int.TryParse((PetFeedBelowCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var b) ? b : 101;
        await DispatchPetActionAsync(new { feedNow = true, feedBelow = below }, below >= 101 ? "一鍵餵食全部寵物" : $"一鍵餵食(飽食<{below}%)");
    }, "一鍵餵食寵物");

    private async void PetCollectBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        await DispatchPetActionAsync(new { collectNow = true }, "一鍵寵物收集");
    }, "一鍵寵物收集");

    private async void PetStashBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var targets = GetPetTargetCharacters();
        if (targets.Count == 0) { ShowToast("目前沒有目標角色可寄放寵物", 3.5); return; }
        var ans = MessageBox.Show(
            $"確定要將 {targets.Count} 位目標角色身邊的寵物安全「寄放」回項圈嗎？\n\n（只會收進項圈，絕不會解散寵物）",
            "確認一鍵寄放寵物", MessageBoxButton.YesNo, MessageBoxImage.Question);
        if (ans != MessageBoxResult.Yes) return;
        await DispatchPetActionAsync(new { stashNow = true }, "一鍵寄放收起寵物");
    }, "一鍵寄放寵物");

    private async void PetRefreshBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        await DispatchPetActionAsync(new { refreshOnly = true }, "重新讀取寵物狀態");
    }, "重新讀取寵物狀態");

    private static bool ContainsCI(string? src, string query) =>
        !string.IsNullOrEmpty(src) && src.Contains(query, StringComparison.OrdinalIgnoreCase);

    private void ShowToast(string msg, double seconds = 4.5)
    {
        if (_isClosing) return;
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
        try { await Task.Delay(ms, ct).ConfigureAwait(false); } catch (OperationCanceledException) { }
    }

    // =========================================================================
    // Auto-Rescue Frozen Tabs (>60s Stale)
    // =========================================================================

    private async Task CheckAutoRescueFrozenTabsAsync()
    {
        if (AutoRescueToggle.IsChecked != true || _latestChars.Count == 0 || RosterExpired) return;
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
            catch (OperationCanceledException) when (_cts.IsCancellationRequested) { }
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
        catch (OperationCanceledException) when (_cts.IsCancellationRequested) { }
        catch (OperationCanceledException)
        {
            ShowToast($"⏱ {label}逾時或已中止，請稍後再試", 5);
        }
        catch (Exception ex)
        {
            ShowToast($"⚠ {label}異常：{ex.Message}", 5);
        }
    }

    private static string FormatRemoteErrorsSuffix(MonitorControlResult? res)
    {
        if (res?.RemoteErrors == null || res.RemoteErrors.Count == 0) return "";
        static string Reason(string error) => error switch
        {
            "REMOTE_RESULT_UNKNOWN" => "回覆中斷，請核對角色及 LOG，勿重複派送",
            "REMOTE_CONNECT_FAILED" => "無法連線",
            _ => error
        };
        return "（遠端異常　" + string.Join(", ", res.RemoteErrors.Select(e => $"{(string.IsNullOrEmpty(e.Label) ? e.NodeId : e.Label)} {Reason(e.Error)}")) + "）";
    }

    // =========================================================================
    // Tab 1 & Global Remote Control Handlers
    // =========================================================================

    private async void HotUpdateAllBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out _, out var matchedChars, out _, out var scopeLabel)) return;
        var skipPk = SkipPkToggle.IsChecked == true;
        matchedChars = matchedChars.Where(c => CanQueueHotUpdate(c, skipPk)).ToList();
        if (matchedChars.Count == 0) { ShowToast("沒有可更新分頁，請確認連線、PK 狀態或更新中的角色。"); return; }
        var hotChars = matchedChars.Where(c => c.HotUpdateCap).ToList();
        var legacyChars = matchedChars.Where(c => !c.HotUpdateCap).ToList();
        var allowFallbackReload = false;
        if (legacyChars.Count > 0)
        {
            if (hotChars.Count == 0)
            {
                var r = MessageBox.Show(
                    $"範圍【{scopeLabel}】內共 {legacyChars.Count} 隻目前為舊版（尚無熱更新引擎），首次升級需錯峰 F5 重整一次。\n升級至支援熱更的版本後，未來更新即可真正免重整熱更。\n\n是否現在改以錯峰 F5 升級這 {legacyChars.Count} 隻？",
                    "⚡ 免重整熱更新", MessageBoxButton.YesNo, MessageBoxImage.Question);
                if (r != MessageBoxResult.Yes) return;
                allowFallbackReload = true;
            }
            else
            {
                var r = MessageBox.Show(
                    $"範圍【{scopeLabel}】內：\n• {hotChars.Count} 隻支援 ⚡ 免重整熱更新（不斷線）\n• {legacyChars.Count} 隻為舊版（需首次 F5）\n\n按「是(Y)」= 熱更 {hotChars.Count} 隻＋錯峰 F5 升級 {legacyChars.Count} 隻\n按「否(N)」= 僅對 {hotChars.Count} 隻執行免重整熱更新（不動舊版）",
                    "⚡ 免重整熱更新", MessageBoxButton.YesNoCancel, MessageBoxImage.Question);
                if (r == MessageBoxResult.Cancel) return;
                allowFallbackReload = (r == MessageBoxResult.Yes);
            }
        }
        await DispatchHotUpdateAsync(allowFallbackReload ? matchedChars : hotChars, skipPk, allowFallbackReload, scopeLabel);
    }, "免重整熱更新");

    private async void ReloadAllBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => ReloadBatchAsync(outdatedOnly: false), "批次 F5");

    private async void ForceUiaReloadBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var skipPk = SkipPkToggle.IsChecked == true;
        if (_checkedKeys.Count > 0 || _accountFilter.Enabled || OnlyCheckedToggle.IsChecked == true)
        {
            if (!ResolveBulkTargets(out _, out var chars, out _, out var scope)) return;
            var count = await ReloadIdentifiedAsync(chars, skipPk);
            ShowToast($"【{scope}】重整 {count} 頁。未能唯一辨識的分頁已略過。", 5);
            return;
        }
        await RunOsForceReloadAllAsync(skipPk);
    }, "強刷瀏覽器");

    private async Task<OsControlResult> RunOsForceReloadAllAsync(bool skipPk)
    {
        if (!await _osActionLock.WaitAsync(0))
        {
            var busy = new OsControlResult { Ok = false, Message = "⏳ Chromium 分頁控制執行中，請稍候..." };
            ShowToast(busy.Message);
            return busy;
        }
        try
        {
            ShowToast("🖥 正在掃描 Chrome / Chromium 遊戲分頁並執行重整...", 5);
            var localRawChars = _rawLatestChars.Where(c => string.IsNullOrWhiteSpace(c.RemoteNodeId) && !(c.TabId ?? "").StartsWith("remote:", StringComparison.OrdinalIgnoreCase)).ToList();
            var knownNames = localRawChars.Select(c => c.CharName).Where(n => !string.IsNullOrWhiteSpace(n)).Distinct().ToList();
            var skipNames = skipPk
                ? localRawChars.Where(c => c.PkEnabled).Select(c => c.CharName).Where(n => !string.IsNullOrWhiteSpace(n)).ToList()
                : new List<string>();
            var osRes = await ChromiumController.ReloadAllGameTabsAsync(knownNames, skipNames, staggerMs: 350, _cts.Token);
            ShowToast(osRes.Message, 6.0);
            AddAlertEvent(osRes.Ok ? "ok" : "warn", "強刷瀏覽器", "Chromium", osRes.Message);
            return osRes;
        }
        finally { _osActionLock.Release(); }
    }

    private static bool IsInteractiveRowControl(DependencyObject? d)
    {
        while (d != null)
        {
            if (d is System.Windows.Controls.Primitives.ButtonBase || d is TextBox || d is ComboBox) return true;
            d = VisualTreeHelper.GetParent(d);
        }
        return false;
    }

    private async void CharRow_MouseDoubleClick(object sender, MouseButtonEventArgs e) => await SafeUiAsync(async () =>
    {
        if (IsInteractiveRowControl(e.OriginalSource as DependencyObject)) return;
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
        if (!TargetsStillMatch(new[] { c })) return;
        var result = await SendServerControlAsync("reload", new[] { c.TabId }, skipPk: false, staggerMs: 0);
        if (result is { Ok: true, DispatchedCount: 0 } && !vm.IsRemote &&
            result.NeedsOsFallback?.Any(f => f.TabId == c.TabId) == true)
        {
            var count = await ReloadIdentifiedAsync(new() { c }, skipPk: false);
            ShowToast(count > 0 ? $"已重整「{c.CharName}」" : "無法唯一辨識此分頁，未重整。", 5);
            return;
        }
        ReportSingleControlResult(c.CharName, "單獨 F5", result);
    }

    private async void RowHotUpdate_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        if (!vm.HotUpdateCap)
        {
            var r = MessageBox.Show($"「{vm.DisplayCharName}」目前版本 ({vm.VerShort}) 尚未支援免重整熱更新，是否改執行一次 F5 升級至新版？", "⚡ 單獨免重整熱更新", MessageBoxButton.YesNo, MessageBoxImage.Question);
            if (r == MessageBoxResult.Yes) await ReloadSingleCharacterAsync(vm);
            return;
        }
        await DispatchHotUpdateAsync(new() { vm.Raw }, false, false, vm.DisplayCharName);
    }, "單獨免重整熱更新");

    private async void RowReload_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () => { var vm = GetSelectedRow(); if (vm != null) await ReloadSingleCharacterAsync(vm); }, "單人重整");

    private void UpdateManualTakeoverBanner()
    {
        if (ManualTakeoverBanner == null || ManualTakeoverBannerText == null) return;
        var paused = _latestChars.Where(c => c.Online && c.ManualTakeover).ToList();
        if (paused.Count == 0)
        {
            ManualTakeoverBanner.Visibility = Visibility.Collapsed;
            return;
        }
        var names = string.Join("、", paused.Take(5).Select(c =>
        {
            var nm = StripCloudPrefix(c.CharName);
            var dur = Fmt.ElapsedSinceMs(c.ManualTakeoverAt);
            var info = string.Join(" · ", new[] { c.ManualTakeoverReason, dur }.Where(s => !string.IsNullOrWhiteSpace(s)));
            return string.IsNullOrWhiteSpace(info) ? nm : $"{nm}({info})";
        }));
        if (paused.Count > 5) names += $" 等共 {paused.Count} 隻";
        ManualTakeoverBannerText.Text = $"🖐 {paused.Count} 隻角色手動接管中（已禮讓所有自動協調）：{names}";
        ManualTakeoverBanner.Visibility = Visibility.Visible;
    }

    private void SelectTakeoverCharsBtn_Click(object sender, RoutedEventArgs e)
    {
        var paused = _latestChars.Where(c => c.Online && c.ManualTakeover).ToList();
        if (paused.Count == 0) { ShowToast("目前沒有處於手動接管狀態的角色"); return; }
        _checkedKeys.Clear();
        foreach (var vm in _rowByKey.Values) vm.SetCheckedSilent(false);
        foreach (var c in paused)
        {
            var k = KeyOf(c);
            _checkedKeys.Add(k);
            if (_rowByKey.TryGetValue(k, out var vm)) vm.SetCheckedSilent(true);
        }
        UpdateSelectionScopeUi();
        ShowToast($"☑ 已勾選 {paused.Count} 隻手動接管中的角色");
    }

    private async void ReleaseAllTakeoverBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var tabs = _latestChars.Where(c => c.Online && c.ManualTakeover && !string.IsNullOrWhiteSpace(c.TabId))
            .Select(c => c.TabId).Distinct().ToArray();
        if (tabs.Length == 0) { ShowToast("目前沒有需要解除接管的角色"); return; }
        var r = await SendServerControlAsync("manual-takeover", tabs, false, 0, new { active = false, resume = true });
        ShowToast(r is { Ok: true }
            ? $"▶ 已解除 {r.DispatchedCount}/{tabs.Length} 隻角色手動接管並恢復原本 AUTO{FormatRemoteErrorsSuffix(r)}"
            : $"解除手動接管失敗：{r?.Error ?? "未連線"}{FormatRemoteErrorsSuffix(r)}", 4.5);
    }, "全部解除手動接管");

    private void MainTabsStrip_PreviewMouseWheel(object sender, System.Windows.Input.MouseWheelEventArgs e)
    {
        if (sender is ScrollViewer sv && e.Delta != 0)
        {
            sv.ScrollToHorizontalOffset(sv.HorizontalOffset - e.Delta * 0.55);
            e.Handled = true;
        }
    }

    private async void RowManualTakeoverOn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        ReportSingleControlResult(vm.CharName, "進入手動接管", await SendServerControlAsync("manual-takeover", new[] { vm.Raw.TabId }, false, 0, new { active = true, reason = "主控台右鍵接管" }));
    }, "手動接管此角色");

    private async void RowManualTakeoverOff_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        ReportSingleControlResult(vm.CharName, "解除接管並恢復", await SendServerControlAsync("manual-takeover", new[] { vm.Raw.TabId }, false, 0, new { active = false, resume = true }));
    }, "解除手動接管");

    private async void RowToggleGameAuto_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        ReportSingleControlResult(vm.CharName, "切換遊戲 AUTO", await SendServerControlAsync("game-auto", new[] { vm.Raw.TabId }, false, 0, new { on = "toggle" }));
    }, "切換遊戲 AUTO");

    private async void RowToggleEdisonAuto_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        await ToggleSingleEdisonAutoAsync(vm.Raw, vm.CharName);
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

    // =========================================================================
    // Per-Character Hunting Spot System (各角色專屬練功點系統)
    // =========================================================================
    private void SyncCharSpotsUi()
    {
        if (CharSpotGuardToggle == null || CharSpotKpiText == null) return;
        _syncingCharSpotUi = true;
        try
        {
            var cfg = _charSpots.Config ?? new CharSpotConfig();
            var sum = _charSpots.Summary ?? new CharSpotSummary();
            CharSpotGuardToggle.IsChecked = cfg.GuardEnabled;
            CharSpotGuardToggle.Content = cfg.GuardEnabled ? "🤖 自動練功：開" : "🤖 自動練功：關";
            if (CharSpotAutoBootToggle != null)
            {
                CharSpotAutoBootToggle.IsChecked = cfg.AutoStartOnBoot;
                CharSpotAutoBootToggle.Content = cfg.AutoStartOnBoot ? "🚀 進圖自走：開" : "🚀 進圖自走：關";
            }
            CharSpotCommandBar.BorderBrush = Fmt.BrushOf(cfg.GuardEnabled ? "#34D399" : "#225B63");
            var alert = sum.BlockedCount > 0 || sum.RecoveringCount > 0 || sum.DriftedCount > 0;
            SpotTacProgress.Text = $"自動修復 {sum.RecoveringCount}  ·  受阻 {sum.BlockedCount}  ·  暫停 {sum.PausedCount}  ·  停止 {sum.StoppedCount}";
            CharSpotKpiText.Text = $"已設 {sum.AssignedCount}/{sum.TotalOnline} · 掛 {sum.HuntingCount} · 移 {sum.MovingCount} · 偏 {sum.DriftedCount}"
                + (sum.RecoveringCount > 0 ? $" · 修復 {sum.RecoveringCount}" : "") + (sum.BlockedCount > 0 ? $" · 受阻 {sum.BlockedCount}" : "");
            CharSpotKpiBadge.ToolTip = $"{SpotTacProgress.Text}  ·  休息 {sum.RestingCount}  ·  使用備用點 {sum.FallbackCount}";
            CharSpotKpiBadge.BorderBrush = Fmt.BrushOf(alert ? "#8A5920" : (cfg.GuardEnabled ? "#267963" : "#264860"));
            CharSpotKpiText.Foreground = Fmt.BrushOf(alert ? "#FFD093" : (cfg.GuardEnabled ? "#7EF7D4" : "#93C5FD"));

            if (CharSpotPlanCombo != null)
            {
                var plans = _charSpots.Plans ?? new List<CharSpotPlanSummary>();
                var sig = string.Join("|", plans.Select(p => $"{p.Id}:{p.Name}:{p.SpotCount}"));
                if (sig != _charSpotPlanSig)
                {
                    _charSpotPlanSig = sig;
                    var prevId = (CharSpotPlanCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
                    CharSpotPlanCombo.Items.Clear();
                    CharSpotPlanCombo.Items.Add(new ComboBoxItem { Content = plans.Count > 0 ? $"🗂 方案 ({plans.Count})" : "🗂 尚無方案", Tag = "" });
                    foreach (var p in plans)
                        CharSpotPlanCombo.Items.Add(new ComboBoxItem { Content = $"🗂 {p.Name} ({p.SpotCount})", Tag = p.Id });
                    int selIdx = 0;
                    for (int i = 1; i < CharSpotPlanCombo.Items.Count; i++)
                    {
                        if (CharSpotPlanCombo.Items[i] is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), prevId, StringComparison.Ordinal))
                        { selIdx = i; break; }
                    }
                    CharSpotPlanCombo.SelectedIndex = selIdx;
                }
            }
        }
        finally { _syncingCharSpotUi = false; }
    }

    private List<SpotCatalogChoice> BuildSpotCatalogChoices()
    {
        var list = new List<SpotCatalogChoice>();
        static string FormatSpotXy(string? name, int? x, int? y)
        {
            var nm = (name ?? "").Trim();
            if (!x.HasValue || !y.HasValue || x.Value <= 0 || y.Value <= 0) return nm;
            var xy = $"({x.Value},{y.Value})";
            return nm.Contains(xy, StringComparison.Ordinal) ? nm : $"{nm} {xy}";
        }
        static (int? X, int? Y) CleanXy(int? x, int? y) =>
            (x.HasValue && y.HasValue && x.Value > 0 && y.Value > 0) ? (x, y) : (null, null);
        foreach (var l in _customLocations)
        {
            var hasAuto = l.NativeAutoConfig.HasValue && l.NativeAutoConfig.Value.ValueKind == JsonValueKind.Object;
            var (lx, ly) = CleanXy(l.X, l.Y);
            list.Add(new SpotCatalogChoice
            {
                Key = $"cu:{l.Id}",
                Label = $"⭐ [常用] {FormatSpotXy(l.Name, lx, ly)} [圖{l.MapId}]{(hasAuto ? " ⚙專屬AUTO" : "")}",
                Dest = new CharSpotDest
                {
                    SpotName = l.Name, MapId = l.MapId >= 0 ? l.MapId : (l.ToiFloor > 0 ? 100 + l.ToiFloor : (int?)null), MapName = string.IsNullOrWhiteSpace(l.MapName) ? l.Name : l.MapName,
                    X = lx, Y = ly, TeleportId = l.TeleportId, ToiFloor = l.ToiFloor,
                    AutoMode = string.IsNullOrWhiteSpace(l.DefaultAutoMode) ? "game" : l.DefaultAutoMode,
                    PatrolRadius = 16, ArriveRadius = 2,
                    NativeAutoPreset = l.NativeAutoPreset ?? "",
                    NativeAutoConfig = hasAuto ? l.NativeAutoConfig!.Value.Clone() : null
                }
            });
        }
        foreach (var b in _huntBookmarks)
        {
            var (bx, by) = CleanXy(b.X, b.Y);
            list.Add(new SpotCatalogChoice
            {
                Key = $"bm:{b.Name}",
                Label = $"🔖 [記憶] {FormatSpotXy(b.Name, bx, by)} [圖{b.Map}]",
                Dest = new CharSpotDest { SpotName = b.Name, MapId = b.Map >= 0 ? b.Map : (int?)null, MapName = b.Name, X = bx, Y = by, TeleportId = 0, ToiFloor = b.Map is >= 101 and <= 200 ? b.Map - 100 : 0, AutoMode = "game", PatrolRadius = 16, ArriveRadius = 2 }
            });
        }
        foreach (var r in _recentLocations)
        {
            var (rx, ry) = CleanXy(r.X, r.Y);
            list.Add(new SpotCatalogChoice
            {
                Key = $"rc:{r.Id}",
                Label = $"🕘 [最近] {FormatSpotXy(r.Name, rx, ry)} [圖{r.MapId}]",
                Dest = new CharSpotDest { SpotName = r.Name, MapId = r.MapId >= 0 ? r.MapId : (r.ToiFloor > 0 ? 100 + r.ToiFloor : (int?)null), MapName = r.MapName, X = rx, Y = ry, TeleportId = r.TeleportId, ToiFloor = r.ToiFloor, AutoMode = string.IsNullOrWhiteSpace(r.DefaultAutoMode) ? "game" : r.DefaultAutoMode, PatrolRadius = 16, ArriveRadius = 2 }
            });
        }
        foreach (var t in _huntTeleports)
        {
            var (tx, ty) = CleanXy(t.X, t.Y);
            list.Add(new SpotCatalogChoice
            {
                Key = $"tp:{t.Id}",
                Label = $"✈ [傳送] {FormatSpotXy(t.Name, tx, ty)}" + (t.Map >= 0 ? $" [圖{t.Map}]" : ""),
                Dest = new CharSpotDest { SpotName = t.Name, MapId = t.Map >= 0 ? t.Map : null, MapName = t.Name, X = tx, Y = ty, TeleportId = t.Id, ToiFloor = t.ToiFloor, AutoMode = "game", PatrolRadius = 16, ArriveRadius = 2 }
            });
        }
        for (int f = 1; f <= 10; f++)
        {
            list.Add(new SpotCatalogChoice
            {
                Key = $"toi:{f}",
                Label = $"🗼 [傲慢] 傲慢之塔 {f}樓 [圖{100 + f}]",
                Dest = new CharSpotDest { SpotName = $"傲慢之塔 {f}樓", MapId = 100 + f, MapName = $"傲慢之塔 {f}樓", ToiFloor = f, AutoMode = "game", PatrolRadius = 16, ArriveRadius = 2 }
            });
        }
        return list;
    }

    private async Task<MonitorCharSpotsState?> PostCharSpotsApiAsync(string subPath, object body, string? okToast = null)
    {
        try
        {
            if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
            if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return null; }
            var json = JsonSerializer.Serialize(body);
            using var resp = await AuthedPostAsync(_http, $"/api/monitor/char-spots{subPath}", json, _cts.Token);
            var txt = await resp.Content.ReadAsStringAsync(_cts.Token);
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
            if (!doc.RootElement.TryGetProperty("ok", out var okEl) || okEl.ValueKind != JsonValueKind.True)
            {
                var serverMsg = doc.RootElement.TryGetProperty("msg", out var me) ? me.GetString() : null;
                var err = !string.IsNullOrWhiteSpace(serverMsg)
                    ? serverMsg
                    : (doc.RootElement.TryGetProperty("error", out var ee) ? ee.GetString() : $"HTTP {(int)resp.StatusCode}");
                ShowToast($"⚠ 操作失敗：{err}", 4.5);
                return null;
            }
            if (doc.RootElement.TryGetProperty("charSpots", out var csEl))
            {
                var parsed = JsonSerializer.Deserialize<MonitorCharSpotsState>(csEl.GetRawText(), JsonOpts);
                if (parsed != null) { _charSpots = parsed; SyncCharSpotsUi(); RefreshSpotTacLiveStatsUi(); }
            }
            if (subPath == "/dispatch")
            {
                var d = doc.RootElement.TryGetProperty("dispatchedCount", out var dc) ? dc.GetInt32() : 0;
                var maxD = doc.RootElement.TryGetProperty("maxDelayMs", out var md) ? md.GetInt32() : 0;
                var minD = doc.RootElement.TryGetProperty("minDelayMs", out var mn) ? mn.GetInt32() : 0;
                var span = maxD > 0 ? $" · 錯峰 {minD / 1000.0:0.0}~{maxD / 1000.0:0.0}s" : "";
                ShowToast(d > 0 ? $"🚀 已各自出發 {d} 隻角色前往專屬練功點{span}" : "ℹ 目前無需派發的角色（可能已在點或未設點）", 4.5);
            }
            else if (subPath == "/batch" && doc.RootElement.TryGetProperty("affected", out var count) &&
                doc.RootElement.TryGetProperty("op", out var operation) && operation.GetString() is "start-auto-hunt" or "pause-auto-hunt" or "stop-auto-hunt")
            {
                var action = operation.GetString() switch { "start-auto-hunt" => "啟動", "pause-auto-hunt" => "暫停", _ => "停止" };
                var affected = count.GetInt32();
                var status = affected == 0 ? "沒有符合條件的角色，請確認選取範圍與練功點" : $"已更新 {affected} 位角色的練功狀態（{action}）";
                if (doc.RootElement.TryGetProperty("stopResult", out var result) && result.ValueKind == JsonValueKind.Object &&
                    result.TryGetProperty("unconfirmedCount", out var missing) && missing.GetInt32() > 0)
                    status += $" · ⚠ {missing.GetInt32()} 位未確認停止動作，請檢查日誌";
                ShowToast(status, 5);
                _spotManager?.ShowControlResult(status);
            }
            else if (!string.IsNullOrEmpty(okToast))
            {
                ShowToast(okToast, 4.0);
            }
            return _charSpots;
        }
        catch (OperationCanceledException) { return null; }
        catch (Exception ex)
        {
            ShowToast($"⚠ 練功點 API 失敗：{ex.Message}", 4.5);
            return null;
        }
    }

    private (bool Accepted, bool Cleared, JsonElement? Patch) OpenSpotAutoDialog(string spotTitle, JsonElement? existing, string? preselectTabId = null)
    {
        var initDict = GroupAutoSettingsWindow.FromJsonElement(existing);
        var win = new GroupAutoSettingsWindow(
            $"🎯 練功點：{spotTitle}",
            _latestChars.ToList(),
            _groupAutoPresets.ToList(),
            initDict,
            (_, _, _, _) => Task.FromResult("已套用至此練功點"),
            SaveOrDeleteAutoPresetAsync,
            _latestChars.ToList(),
            preselectTabId,
            spotTitle)
        { Owner = this };
        var ok = win.ShowDialog() == true;
        if (!ok) return (false, false, existing);
        if (win.ClearedSpotAuto) return (true, true, null);
        return (true, false, GroupAutoSettingsWindow.ToJsonElement(win.CurrentPatch));
    }

    private async Task<MonitorCharSpotsState?> OpenCharSpotEditorForCharAsync(CharacterTelemetry ch)
    {
        var ck = string.IsNullOrWhiteSpace(ch.CharKey) ? ch.TabId : ch.CharKey;
        CharSpotProfile? existing = null;
        _charSpots.Spots?.TryGetValue(ck, out existing);
        var presets = _groupAutoPresets.Select(p => p.Name).Where(n => !string.IsNullOrWhiteSpace(n)).Distinct().ToList();
        var otherChecked = GetCheckedLiveChars()
            .Select(KeyOf)
            .Where(k => !string.IsNullOrWhiteSpace(k) && !string.Equals(k, ck, StringComparison.Ordinal))
            .Distinct()
            .ToArray();
        var win = new CharSpotEditorWindow(
            ch, existing, BuildSpotCatalogChoices(), presets,
            async body => (await PostCharSpotsApiAsync("/set", body, $"🎯 已更新「{Fmt.CleanCharName(ch.CharName)}」專屬練功點")) != null,
            async key => (await PostCharSpotsApiAsync("/batch", new { op = "reset-state", targets = new[] { key } }, "↺ 已重置此角色守點計數與休息狀態")) != null,
            otherChecked.Length,
            async srcKey => (await PostCharSpotsApiAsync("/batch", new
            {
                op = "copy-from",
                sourceCharKey = srcKey,
                targets = otherChecked,
                copyPrimary = true,
                copyBackup = true,
                copyGuard = true,
                copySchedule = true,
                copyGroupTag = true,
                autoSpreadRadius = 2
            }, $"📋 已同步複製練功點設定至主頁已勾選的 {otherChecked.Length} 隻角色")) != null,
            SaveDestAsGlobalCustomLocationAsync,
            _charSpots.Spots,
            OpenSpotAutoDialog,
            _latestChars.ToList())
        { Owner = this };
        win.ShowDialog();
        await Task.CompletedTask;
        return _charSpots;
    }

    private async void CharSpotGuardToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (_syncingCharSpotUi || !IsLoaded) return;
        var on = CharSpotGuardToggle?.IsChecked == true;
        await SafeUiAsync(async () =>
        {
            await PostCharSpotsApiAsync("/config", new { guardEnabled = on }, on ? "🤖 已開啟自動練功管理（角色進圖自動出發、偏離回點、復活返場）" : "⏸ 已關閉自動練功管理");
        }, "切換自動練功管理");
    }

    private async void CharSpotAutoBootToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (_syncingCharSpotUi || !IsLoaded) return;
        var on = CharSpotAutoBootToggle?.IsChecked == true;
        await SafeUiAsync(async () =>
        {
            await PostCharSpotsApiAsync("/config", new { autoStartOnBoot = on }, on ? "🚀 已開啟「角色啟動／進圖自動前往練功點」" : "⏸ 已關閉「進圖自動前往練功點」");
        }, "切換進圖自動前往");
    }

    private async Task ControlSpotAsync(string op, CharacterRowViewModel? row = null)
    {
        List<CharacterTelemetry> chars;
        if (row != null) chars = new() { row.Raw };
        else if (!ResolveBulkTargets(out _, out chars, out _, out _)) return;
        var targets = chars.Select(KeyOf).Where(k => !string.IsNullOrWhiteSpace(k)).Distinct().ToArray();
        if (targets.Length == 0) { ShowToast("目前無可操作的角色"); return; }
        await PostCharSpotsApiAsync("/batch", new { op, targets, dispatchAfter = op == "start-auto-hunt" });
    }

    private async void CharSpotStartBatch_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => ControlSpotAsync("start-auto-hunt"), "啟動自動練功");

    private async void CharSpotPauseBatch_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => ControlSpotAsync("pause-auto-hunt"), "暫停自動練功");

    private async void CharSpotStopBatch_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => ControlSpotAsync("stop-auto-hunt"), "停止自動練功");

    private async void CharSpotGoAll_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out _)) return;
        object body = targets is string ? new { scope = "enabled" } : new { targets, scope = "targets" };
        await PostCharSpotsApiAsync("/dispatch", body);
    }, "全體各自出發");

    private async void CharSpotGoMissing_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out _)) return;
        object body = targets is string ? new { scope = "not-at-spot", onlyIfNotAtSpot = true } : new { targets, scope = "targets", onlyIfNotAtSpot = true };
        await PostCharSpotsApiAsync("/dispatch", body);
    }, "補派未到位角色");

    private async void CharSpotCaptureAll_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var lbl)) return;
        object body = targets is string ? new { op = "capture-current" } : new { op = "capture-current", targets };
        await PostCharSpotsApiAsync("/batch", body, $"📌 已將 [{lbl}] 各角色現位鎖定為專屬練功點");
    }, "鎖定現位為專屬點");

    private async void CharSpotApplyPlan_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var pid = (CharSpotPlanCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        if (string.IsNullOrEmpty(pid)) { ShowToast("⚠ 請先選擇一份艦隊練功點方案"); return; }
        await PostCharSpotsApiAsync("/plans", new { op = "apply", id = pid, dispatchAfter = false }, "🗂 已套用艦隊練功點方案");
    }, "套用練功點方案");

    private async void CharSpotSavePlan_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var nm = PromptSimpleInput("儲存艦隊練功點方案", "請輸入方案名稱（例：平日高收益掛幣）：", $"方案 {DateTime.Now:MM-dd HH:mm}");
        if (string.IsNullOrWhiteSpace(nm)) return;
        await PostCharSpotsApiAsync("/plans", new { op = "save", name = nm.Trim() }, $"⭐ 已儲存艦隊練功點方案「{nm.Trim()}」");
    }, "儲存練功點方案");

    private string? PromptSimpleInput(string title, string prompt, string defaultValue = "")
    {
        var dlg = new Window
        {
            Title = title, Width = 400, Height = 165, WindowStartupLocation = WindowStartupLocation.CenterOwner,
            Owner = this, Background = Fmt.BrushOf("#0B111E"), Foreground = Fmt.BrushOf("#F3F6FC"), ResizeMode = ResizeMode.NoResize
        };
        var sp = new StackPanel { Margin = new Thickness(14) };
        sp.Children.Add(new TextBlock { Text = prompt, Foreground = Fmt.BrushOf("#CBD5E1"), FontSize = 12, Margin = new Thickness(0, 0, 0, 8) });
        var tb = new TextBox { Text = defaultValue, Background = Fmt.BrushOf("#090C14"), Foreground = Fmt.BrushOf("#F3F6FC"), Padding = new Thickness(6, 5, 6, 5), FontSize = 12 };
        sp.Children.Add(tb);
        var btns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 12, 0, 0) };
        var okB = new Button { Content = "確定", Width = 72, Padding = new Thickness(6, 4, 6, 4), Margin = new Thickness(0, 0, 6, 0), IsDefault = true };
        var noB = new Button { Content = "取消", Width = 72, Padding = new Thickness(6, 4, 6, 4), IsCancel = true };
        okB.Click += (_, _) => { dlg.DialogResult = true; dlg.Close(); };
        btns.Children.Add(okB); btns.Children.Add(noB);
        sp.Children.Add(btns);
        dlg.Content = sp;
        return dlg.ShowDialog() == true ? tb.Text : null;
    }

    private async Task<List<CustomLocationItem>?> PostCustomLocationApiAsync(Dictionary<string, object?> body)
    {
        try
        {
            if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
            if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return null; }
            var (_, txt) = await PostMonitorJsonAsync("/api/monitor/locations", body);
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
            var root = doc.RootElement;
            var ok = root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
            if (ok && root.TryGetProperty("items", out var itemsEl) && itemsEl.ValueKind == JsonValueKind.Array)
            {
                _customLocations = JsonSerializer.Deserialize<List<CustomLocationItem>>(itemsEl.GetRawText(), JsonOpts) ?? _customLocations;
                _spotTacChipsSig = "";
                _spotTacCatalogSig = "";
                RefreshSpotTacUi();
                var msg = root.TryGetProperty("msg", out var mEl) ? (mEl.GetString() ?? "") : "";
                if (!string.IsNullOrWhiteSpace(msg)) ShowToast(msg, 3.0);
                return _customLocations.ToList();
            }
            var errMsg = root.TryGetProperty("msg", out var eEl) ? (eEl.GetString() ?? "") : (root.TryGetProperty("error", out var erEl) ? (erEl.GetString() ?? "") : "操作失敗");
            ShowToast($"⚠ 練功點清單操作失敗：{errMsg}");
            return null;
        }
        catch (OperationCanceledException) { return null; }
        catch (Exception ex)
        {
            ShowToast($"⚠ 練功點清單操作失敗：{ex.Message}", 4.5);
            return null;
        }
    }

    private void OpenSpotLibraryDialog(Window? owner = null, string[]? explicitTargets = null, string? explicitScopeLabel = null)
    {
        var scopeLbl = !string.IsNullOrWhiteSpace(explicitScopeLabel)
            ? explicitScopeLabel
            : (SelectionScopeText?.Text ?? "全部在線角色");
        var presets = _groupAutoPresets.Select(p => p.Name).Where(n => !string.IsNullOrWhiteSpace(n)).Distinct().ToList();
        var win = new SpotLibraryWindow(
            _customLocations,
            () => _latestChars.ToList(),
            BuildSpotCatalogChoices(),
            presets,
            scopeLbl,
            PostCustomLocationApiAsync,
            async (req, msg) =>
            {
                if (!req.ContainsKey("targets"))
                {
                    if (explicitTargets != null && explicitTargets.Length > 0)
                    {
                        req["targets"] = explicitTargets;
                    }
                    else
                    {
                        if (!ResolveBulkTargets(out var targets, out _, out _, out _)) return false;
                        if (targets is not string) req["targets"] = targets;
                    }
                }
                return (await PostCharSpotsApiAsync("/batch", req, msg)) != null;
            },
            OpenSpotAutoDialog,
            () => _charSpots)
        { Owner = owner ?? this };
        win.ShowDialog();
    }

    private void OpenSpotLibrary_Click(object sender, RoutedEventArgs e) => OpenSpotLibraryDialog(this);

    private void CharSpotOpenManager_Click(object sender, RoutedEventArgs e)
    {
        var win = new CharSpotManagerWindow(
            _charSpots,
            () => _latestChars.ToList(),
            BuildSpotCatalogChoices(),
            body => PostCharSpotsApiAsync("/config", body, "💾 全域專屬練功點守衛設定已儲存"),
            async body =>
            {
                if (!body.ContainsKey("targets"))
                {
                    if (!ResolveBulkTargets(out _, out var chars, out _, out _)) return null;
                    var keys = chars.Select(KeyOf).Where(k => !string.IsNullOrWhiteSpace(k)).Distinct().ToArray();
                    if (keys.Length == 0) { ShowToast("目前無可操作的角色"); return null; }
                    body["targets"] = keys;
                }
                return await PostCharSpotsApiAsync("/batch", body, "✅ 已完成批次操作");
            },
            body => PostCharSpotsApiAsync("/dispatch", body),
            body => PostCharSpotsApiAsync("/plans", body, "🗂 艦隊方案已更新"),
            async rawJson =>
            {
                using var doc = JsonDocument.Parse(rawJson);
                var obj = JsonSerializer.Deserialize<Dictionary<string, object?>>(rawJson) ?? new();
                obj["merge"] = true;
                return await PostCharSpotsApiAsync("/import", obj, "📥 已匯入角色練功點與方案");
            },
            ch => OpenCharSpotEditorForCharAsync(ch),
            _checkedKeys.ToList(),
            _groupAutoPresets.Select(p => p.Name).Where(n => !string.IsNullOrWhiteSpace(n)).Distinct().ToList(),
            OpenSpotAutoDialog,
            (owner, keys, scopeLbl) => OpenSpotLibraryDialog(owner, keys, scopeLbl))
        { Owner = this };
        _spotManager = win;
        try { win.ShowDialog(); }
        finally { _spotManager = null; }
    }

    private async void InlineRowSpotEdit_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is FrameworkElement { DataContext: CharacterRowViewModel vm }) await OpenCharSpotEditorForCharAsync(vm.Raw);
    }, "編輯角色專屬練功點");

    private async void InlineRowSpotToggle_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is FrameworkElement { DataContext: CharacterRowViewModel vm })
            await ControlSpotAsync(vm.CharSpotEnabled ? "pause-auto-hunt" : "start-auto-hunt", vm);
    }, "切換角色自動練功");

    private async void InlineRowSpotStop_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is FrameworkElement { DataContext: CharacterRowViewModel vm }) await ControlSpotAsync("stop-auto-hunt", vm);
    }, "停止角色自動練功");

    private async void InlineRowSpotGo_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is FrameworkElement { DataContext: CharacterRowViewModel vm })
        {
            var ck = string.IsNullOrWhiteSpace(vm.Raw.CharKey) ? vm.Raw.TabId : vm.Raw.CharKey;
            await PostCharSpotsApiAsync("/dispatch", new { targets = new[] { ck }, scope = "targets", includeDisabled = true });
        }
    }, "出發至專屬練功點");

    private async void RowEditCharSpot_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm != null) await OpenCharSpotEditorForCharAsync(vm.Raw);
    }, "編輯角色專屬練功點");

    private async void RowCharSpotControl_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is MenuItem { Tag: string op } && GetSelectedRow() is { } vm) await ControlSpotAsync(op, vm);
    }, "切換角色自動練功");

    private async void RowGoCharSpot_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        var ck = string.IsNullOrWhiteSpace(vm.Raw.CharKey) ? vm.Raw.TabId : vm.Raw.CharKey;
        await PostCharSpotsApiAsync("/dispatch", new { targets = new[] { ck }, scope = "targets", includeDisabled = true });
    }, "單獨出發至專屬點");

    private async void RowLockCharSpot_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        var ck = string.IsNullOrWhiteSpace(vm.Raw.CharKey) ? vm.Raw.TabId : vm.Raw.CharKey;
        await PostCharSpotsApiAsync("/batch", new { op = "capture-current", targets = new[] { ck } }, $"📌 已鎖定「{vm.DisplayCharName}」目前位置為專屬練功點");
    }, "鎖定現位為專屬點");

    private async void RowSwapCharSpot_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        var ck = string.IsNullOrWhiteSpace(vm.Raw.CharKey) ? vm.Raw.TabId : vm.Raw.CharKey;
        await PostCharSpotsApiAsync("/batch", new { op = "switch-slot", targets = new[] { ck }, dispatchAfter = true }, $"🔀 已切換「{vm.DisplayCharName}」主／備用練功點並出發");
    }, "切換主備練功點");

    private async void RowResetCharSpot_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow(); if (vm == null) return;
        var ck = string.IsNullOrWhiteSpace(vm.Raw.CharKey) ? vm.Raw.TabId : vm.Raw.CharKey;
        await PostCharSpotsApiAsync("/batch", new { op = "reset-state", targets = new[] { ck } }, $"↺ 已重置「{vm.DisplayCharName}」守點計數與休息狀態");
    }, "重置守點計數");

    private void RefreshSpotTacUi()
    {
        if (SpotTacDestCombo == null) return;
        var q = SpotTacSearchBox?.Text?.Trim() ?? "";
        var catSig = $"{q}|{_customLocations.Count}|{_huntBookmarks.Count}|{_recentLocations.Count}|{_huntTeleports.Count}";
        if (catSig != _spotTacCatalogSig)
        {
            _spotTacCatalogSig = catSig;
            var all = BuildSpotCatalogChoices();
            var items = new List<object> { "— 快選常用點 / 傳送點 / 傲慢樓層 —" };
            foreach (var it in all)
            {
                if (!string.IsNullOrEmpty(q) && !it.Label.Contains(q, StringComparison.OrdinalIgnoreCase) && !(it.Dest.MapId?.ToString() ?? "").Contains(q))
                    continue;
                items.Add(it);
            }
            var prevKey = (SpotTacDestCombo.SelectedItem as SpotCatalogChoice)?.Key ?? "";
            SpotTacDestCombo.ItemsSource = items;
            int idx = 0;
            if (!string.IsNullOrEmpty(prevKey))
            {
                for (int i = 1; i < items.Count; i++)
                {
                    if (items[i] is SpotCatalogChoice sc && sc.Key == prevKey) { idx = i; break; }
                }
            }
            SpotTacDestCombo.SelectedIndex = idx;
        }

        if (SpotTacPresetCombo != null)
        {
            var hasPriorSelection = SpotTacPresetCombo.Items.Count > 0;
            var curPresetTag = hasPriorSelection
                ? ((SpotTacPresetCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "__active__")
                : "__active__";
            var pNames = _groupAutoPresets.Select(p => p.Name).Where(n => !string.IsNullOrWhiteSpace(n)).Distinct().ToList();
            var pSig = string.Join("|", pNames);
            if (pSig != _spotTacPresetsSig)
            {
                _spotTacPresetsSig = pSig;
                SpotTacPresetCombo.Items.Clear();
                SpotTacPresetCombo.Items.Add(new ComboBoxItem { Content = "⚙ 按照內建AUTO", Tag = "__active__" });
                SpotTacPresetCombo.Items.Add(new ComboBoxItem { Content = "預設:不套用", Tag = "" });
                foreach (var n in pNames) SpotTacPresetCombo.Items.Add(new ComboBoxItem { Content = n, Tag = n });
                var pi = 0;
                for (int i = 0; i < SpotTacPresetCombo.Items.Count; i++)
                    if (SpotTacPresetCombo.Items[i] is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), curPresetTag, StringComparison.Ordinal)) { pi = i; break; }
                SpotTacPresetCombo.SelectedIndex = pi;
            }
        }

        if (SpotTacQuickChipsPanel != null)
        {
            var chipSig = string.Join("|", _customLocations.Take(16).Select(l => $"{l.Id}:{l.Name}:{l.MapId}:{l.X}:{l.Y}"));
            if (chipSig != _spotTacChipsSig)
            {
                _spotTacChipsSig = chipSig;
                SpotTacQuickChipsPanel.Children.Clear();
                if (_customLocations.Count == 0)
                {
                    SpotTacQuickChipsPanel.Children.Add(new TextBlock
                    {
                        Text = "尚無常用地點（輸入或點「📍 帶入」座標後按「⭐ 存常用」，即可在此一鍵指派）",
                        Foreground = Fmt.BrushOf("#7E8DA6"), FontSize = 10.5, VerticalAlignment = VerticalAlignment.Center
                    });
                }
                else
                {
                    foreach (var loc in _customLocations.Take(16))
                    {
                        var item = loc;
                        var hasLocAuto = item.NativeAutoConfig.HasValue && item.NativeAutoConfig.Value.ValueKind == JsonValueKind.Object;
                        var locAutoSummary = hasLocAuto ? GroupAutoSettingsWindow.SummarizePatch(item.NativeAutoConfig) : "";
                        var btn = new Button
                        {
                            Content = hasLocAuto ? $"⭐ {item.Name} ⚙" : $"⭐ {item.Name}",
                            Style = (Style)FindResource(hasLocAuto ? "PrimaryBtn" : "DarkBtn"),
                            Padding = new Thickness(7, 2, 7, 2),
                            FontSize = 10.5,
                            Margin = new Thickness(0, 0, 4, 2),
                            ToolTip = $"左鍵：設為專屬點 · Shift+左鍵：設點並立即出發 · 右鍵：主點／備用點／編輯專屬AUTO\n「{item.Name}」[圖{item.MapId}{(item.X.HasValue && item.Y.HasValue ? $" {item.X},{item.Y}" : "")}]" + (string.IsNullOrWhiteSpace(locAutoSummary) ? "" : $"\n⚙ 已綁定專屬AUTO：{locAutoSummary}")
                        };
                        CharSpotDest BuildChipDest()
                        {
                            var auto = (SpotTacAutoCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? (string.IsNullOrWhiteSpace(item.DefaultAutoMode) ? "game" : item.DefaultAutoMode);
                            var preset = (SpotTacPresetCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "__active__";
                            if (preset == "__active__" && !string.IsNullOrWhiteSpace(item.NativeAutoPreset)) preset = item.NativeAutoPreset;
                            var cfg = hasLocAuto ? item.NativeAutoConfig!.Value.Clone() : _spotTacAutoCfg;
                            var hasXy = item.X.HasValue && item.Y.HasValue && item.X.Value > 0 && item.Y.Value > 0;
                            return new CharSpotDest
                            {
                                SpotName = item.Name, MapId = item.MapId >= 0 ? item.MapId : (item.ToiFloor > 0 ? 100 + item.ToiFloor : (int?)null), MapName = string.IsNullOrWhiteSpace(item.MapName) ? item.Name : item.MapName,
                                X = hasXy ? item.X : null, Y = hasXy ? item.Y : null, TeleportId = item.TeleportId, ToiFloor = item.ToiFloor,
                                AutoMode = auto, PatrolRadius = 16, ArriveRadius = 2, NativeAutoPreset = preset,
                                NativeAutoConfig = cfg
                            };
                        }
                        btn.Click += async (_, _) => await SafeUiAsync(async () =>
                        {
                            var slot = (SpotTacSlotCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "primary";
                            var spread = int.TryParse((SpotTacSpreadCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var sr) ? sr : 2;
                            var goNow = (Keyboard.Modifiers & ModifierKeys.Shift) != 0;
                            await ExecuteSpotTacAssignAsync(BuildChipDest(), slot, spread, goNow);
                        }, "一鍵套用常用練功點");
                        var cm = new ContextMenu();
                        var miPrimary = new MenuItem { Header = $"🎯 設為主練功點：{item.Name}" };
                        miPrimary.Click += async (_, _) => await SafeUiAsync(async () =>
                        {
                            var spread = int.TryParse((SpotTacSpreadCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var sr) ? sr : 2;
                            await ExecuteSpotTacAssignAsync(BuildChipDest(), "primary", spread, false);
                        }, "設為主練功點");
                        var miPrimaryGo = new MenuItem { Header = $"🚀 設為主練功點並立即出發" };
                        miPrimaryGo.Click += async (_, _) => await SafeUiAsync(async () =>
                        {
                            var spread = int.TryParse((SpotTacSpreadCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var sr) ? sr : 2;
                            await ExecuteSpotTacAssignAsync(BuildChipDest(), "primary", spread, true);
                        }, "設為主點並出發");
                        var miBackup = new MenuItem { Header = $"🔀 設為備用練功點：{item.Name}" };
                        miBackup.Click += async (_, _) => await SafeUiAsync(async () =>
                        {
                            var spread = int.TryParse((SpotTacSpreadCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var sr) ? sr : 2;
                            await ExecuteSpotTacAssignAsync(BuildChipDest(), "backup", spread, false);
                        }, "設為備用練功點");
                        var miEditAuto = new MenuItem { Header = $"⚙ 編輯此常用點專屬 AUTO (6區)" };
                        miEditAuto.Click += async (_, _) => await SafeUiAsync(async () =>
                        {
                            var res = OpenSpotAutoDialog($"常用點：{item.Name}", item.NativeAutoConfig);
                            if (!res.Accepted) return;
                            var saveBody = new Dictionary<string, object?>
                            {
                                ["action"] = "edit",
                                ["id"] = item.Id,
                                ["name"] = item.Name,
                                ["mapId"] = item.MapId,
                                ["mapName"] = item.MapName,
                                ["x"] = item.X,
                                ["y"] = item.Y,
                                ["teleportId"] = item.TeleportId,
                                ["toiFloor"] = item.ToiFloor,
                                ["defaultAutoMode"] = item.DefaultAutoMode,
                                ["category"] = item.Category,
                                ["note"] = item.Note,
                                ["nativeAutoPreset"] = item.NativeAutoPreset,
                                ["nativeAutoConfig"] = res.Cleared ? null : (object?)res.Patch
                            };
                            var (_, txt) = await PostMonitorJsonAsync("/api/monitor/locations", saveBody);
                            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
                            if (doc.RootElement.TryGetProperty("items", out var itemsEl) && itemsEl.ValueKind == JsonValueKind.Array)
                            {
                                _customLocations = JsonSerializer.Deserialize<List<CustomLocationItem>>(itemsEl.GetRawText(), JsonOpts) ?? _customLocations;
                                _spotTacChipsSig = "";
                                _spotTacCatalogSig = "";
                                RefreshSpotTacUi();
                            }
                            ShowToast(res.Cleared ? $"🗑 已清除常用點「{item.Name}」專屬 AUTO" : $"⚙ 已儲存常用點「{item.Name}」專屬 AUTO");
                        }, "編輯常用點專屬AUTO");
                        cm.Items.Add(miPrimary);
                        cm.Items.Add(miPrimaryGo);
                        cm.Items.Add(miBackup);
                        cm.Items.Add(new Separator());
                        cm.Items.Add(miEditAuto);
                        btn.ContextMenu = cm;
                        SpotTacQuickChipsPanel.Children.Add(btn);
                    }
                }
            }
        }
        RefreshSpotTacLiveStatsUi();
    }

    private string _spotTacLiveStatsSig = "";
    private string _spotTacLiveStructSig = "";
    private readonly List<Button> _spotTacLivePillButtons = new();

    private void RefreshSpotTacLiveStatsUi()
    {
        if (SpotTacLiveStatsBorder == null || SpotTacLivePillsPanel == null) return;
        var stats = _charSpots.SpotStats;
        if (stats == null || stats.Count == 0)
        {
            if (_spotTacLiveStatsSig != "__empty__")
            {
                _spotTacLiveStatsSig = "__empty__";
                _spotTacLiveStructSig = "";
                _spotTacLivePillButtons.Clear();
                SpotTacLiveStatsBorder.Visibility = Visibility.Collapsed;
                SpotTacLivePillsPanel.Children.Clear();
            }
            return;
        }
        if (IsLoaded && !ReferenceEquals(MainTabs?.SelectedItem, OverviewTabItem)) return;
        var sum = _charSpots.Summary;
        var dzCnt = _charSpots.DangerZones?.Count ?? 0;
        static string FmtRate(long v) => v >= 1000 ? $"{v / 1000.0:0.#}k/h" : $"{v}/h";
        var kpiGold = FmtRate(sum?.TotalGoldPerHour ?? 0);
        var dzTag = dzCnt > 0 ? $" · 🚨避險區 {dzCnt}" : "";
        var kpiTxt = $"📊 即時戰況：總時薪 {kpiGold} · 掛機 {sum?.HuntingCount ?? 0} · 移動 {sum?.MovingCount ?? 0} · 備用 {sum?.FallbackCount ?? 0}{dzTag}（左鍵勾選 · 右鍵指令）";
        var topStats = stats.Take(12).ToList();
        var sig = kpiTxt + "|" + string.Join("|", topStats.Select(s => $"{s.Key}:{s.AssignedCount}/{s.MaxCharsPerSpot}:{s.HuntingCount}:{FmtRate(s.TotalGoldPerHour)}:{s.Grade}:{s.RiskLevel}:{s.PvpHits1h}:{s.AvgCrowd:0.#}:{s.DangerEvacuated}"));
        if (sig == _spotTacLiveStatsSig) return;
        _spotTacLiveStatsSig = sig;
        SpotTacLiveStatsBorder.Visibility = Visibility.Visible;
        if (SpotTacFleetKpiText != null && SpotTacFleetKpiText.Text != kpiTxt) SpotTacFleetKpiText.Text = kpiTxt;

        var structSig = string.Join("|", topStats.Select(s => $"{s.Key}:{s.RiskLevel}:{(s.OverCapacity ? 1 : 0)}"));
        if (structSig != _spotTacLiveStructSig || _spotTacLivePillButtons.Count != topStats.Count)
        {
            _spotTacLiveStructSig = structSig;
            _spotTacLivePillButtons.Clear();
            SpotTacLivePillsPanel.Children.Clear();
            foreach (var st in topStats)
            {
                var styleKey = st.RiskLevel == "danger" ? "DangerBtn" : ((st.RiskLevel == "warn" || st.OverCapacity) ? "GoldBtn" : "DarkBtn");
                var btn = new Button
                {
                    Style = (Style)FindResource(styleKey),
                    Padding = new Thickness(7, 2, 7, 2),
                    FontSize = 10.5,
                    Margin = new Thickness(0, 0, 4, 2),
                    Tag = st
                };
                btn.Click += (_, _) =>
                {
                    if (btn.Tag is not CharSpotStatItem cur) return;
                    var keys = cur.CharKeys ?? new List<string>();
                    if (keys.Count == 0) return;
                    _checkedKeys.Clear();
                    foreach (var k in keys) _checkedKeys.Add(k);
                    foreach (var r in _rows) r.IsChecked = _checkedKeys.Contains(KeyOf(r.Raw));
                    UpdateSelectionScopeUi();
                    ShowToast($"🎯 已勾選「{cur.SpotName}」的 {keys.Count} 隻角色", 2.6);
                };
                var cm = new ContextMenu();
                var miStart = new MenuItem();
                miStart.Click += async (_, _) => await SafeUiAsync(async () =>
                {
                    if (btn.Tag is not CharSpotStatItem cur) return;
                    var keys = (cur.CharKeys ?? new List<string>()).ToArray();
                    if (keys.Length > 0) await PostCharSpotsApiAsync("/batch", new { op = "start-auto-hunt", targets = keys, dispatchAfter = true }, $"▶ 已啟動「{cur.SpotName}」{keys.Length} 隻角色");
                }, "啟動練功點全員");
                var miPause = new MenuItem();
                miPause.Click += async (_, _) => await SafeUiAsync(async () =>
                {
                    if (btn.Tag is not CharSpotStatItem cur) return;
                    var keys = (cur.CharKeys ?? new List<string>()).ToArray();
                    if (keys.Length > 0) await PostCharSpotsApiAsync("/batch", new { op = "pause-auto-hunt", targets = keys }, $"⏸ 已暫停「{cur.SpotName}」{keys.Length} 隻角色");
                }, "暫停練功點全員");
                var miBk = new MenuItem();
                miBk.Click += async (_, _) => await SafeUiAsync(async () =>
                {
                    if (btn.Tag is not CharSpotStatItem cur) return;
                    var keys = (cur.CharKeys ?? new List<string>()).ToArray();
                    if (keys.Length > 0) await PostCharSpotsApiAsync("/batch", new { op = "switch-slot", slot = "backup", targets = keys, dispatchAfter = true }, $"🔀 已將「{cur.SpotName}」{keys.Length} 隻切往備用點出發");
                }, "本點全員切備用");
                var miPri = new MenuItem();
                miPri.Click += async (_, _) => await SafeUiAsync(async () =>
                {
                    if (btn.Tag is not CharSpotStatItem cur) return;
                    var keys = (cur.CharKeys ?? new List<string>()).ToArray();
                    if (keys.Length > 0) await PostCharSpotsApiAsync("/batch", new { op = "switch-slot", slot = "primary", targets = keys, dispatchAfter = true }, $"↺ 已將「{cur.SpotName}」{keys.Length} 隻切回練功點1");
                }, "本點全員回主點");
                var miParty = new MenuItem();
                miParty.Click += async (_, _) => await SafeUiAsync(async () =>
                {
                    if (btn.Tag is not CharSpotStatItem cur) return;
                    var keys = (cur.CharKeys ?? new List<string>()).ToArray();
                    if (keys.Length > 0) await PostCharSpotsApiAsync("/batch", new { op = "party-spot", targets = keys }, $"🤝 已觸發「{cur.SpotName}」{keys.Length} 隻自動組隊！");
                }, "本點全員組隊");
                var miCoord = new MenuItem();
                miCoord.Click += async (_, _) => await SafeUiAsync(async () =>
                {
                    if (btn.Tag is not CharSpotStatItem cur) return;
                    var keys = (cur.CharKeys ?? new List<string>()).ToArray();
                    if (keys.Length == 0) return;
                    var firstC = _latestChars.FirstOrDefault(c => keys.Contains(KeyOf(c)));
                    var cs = firstC?.CharSpot;
                    var dlg = new SpotCoordEditorWindow($"本點全員：{cur.SpotName} ({keys.Length}隻)", cur.MapId ?? cs?.MapId, cs?.X ?? firstC?.X, cs?.Y ?? firstC?.Y, _latestChars.ToList(), cs?.PatrolRadius ?? 16, 2, cs?.DriftRadius ?? 28, 2, showApplyGoButton: true) { Owner = this };
                    if (dlg.ShowDialog() != true || !dlg.Result.Accepted) return;
                    await PostCharSpotsApiAsync("/batch", new
                    {
                        op = "adjust-coords",
                        mode = "set",
                        slot = "active",
                        targets = keys,
                        mapId = dlg.Result.MapId,
                        x = dlg.Result.X,
                        y = dlg.Result.Y,
                        clearXY = dlg.Result.ClearXY,
                        autoSpreadRadius = dlg.Result.SpreadRadius,
                        dispatchAfter = dlg.Result.DispatchAfter
                    }, $"🎯 已調整「{cur.SpotName}」{keys.Length} 隻座標（散點 {dlg.Result.SpreadRadius} 格）！");
                }, "調整本點全員座標");
                var miLib = new MenuItem { Header = "📚 開啟練功點清單管理" };
                miLib.Click += (_, _) =>
                {
                    if (btn.Tag is not CharSpotStatItem cur) return;
                    OpenSpotLibraryDialog(this, (cur.CharKeys ?? new List<string>()).ToArray(), $"練功點「{cur.SpotName}」({cur.AssignedCount}隻)");
                };
                cm.Opened += (_, _) =>
                {
                    if (btn.Tag is not CharSpotStatItem cur) return;
                    miStart.Header = $"▶ 啟動「{cur.SpotName}」全員 ({cur.AssignedCount}隻)";
                    miPause.Header = $"⏸ 暫停「{cur.SpotName}」全員";
                    miBk.Header = $"🔀 將「{cur.SpotName}」全員切往備用點出發";
                    miPri.Header = $"↺ 將「{cur.SpotName}」全員切回練功點1";
                    miParty.Header = $"🤝 「{cur.SpotName}」本點全員自動組隊";
                    miCoord.Header = $"🎯 視覺雷達調整「{cur.SpotName}」全員座標";
                };
                cm.Items.Add(miStart); cm.Items.Add(miPause); cm.Items.Add(new Separator());
                cm.Items.Add(miBk); cm.Items.Add(miPri); cm.Items.Add(miParty); cm.Items.Add(miCoord); cm.Items.Add(new Separator());
                cm.Items.Add(miLib);
                btn.ContextMenu = cm;
                _spotTacLivePillButtons.Add(btn);
                SpotTacLivePillsPanel.Children.Add(btn);
            }
        }

        for (int i = 0; i < topStats.Count; i++)
        {
            var item = topStats[i];
            var btn = _spotTacLivePillButtons[i];
            btn.Tag = item;
            var gTxt = FmtRate(item.TotalGoldPerHour);
            var histG = FmtRate(item.HistAvgGoldPerHour);
            var riskIcon = item.RiskLevel == "danger" ? "🔴" : (item.RiskLevel == "warn" ? "🟡" : "🟢");
            var gradeTag = string.IsNullOrEmpty(item.Grade) ? "" : $"[{item.Grade}] ";
            var capTag = item.MaxCharsPerSpot > 0 ? $"/{item.MaxCharsPerSpot}{(item.OverCapacity ? "⚠" : "")}" : "";
            var crowdTag = item.AvgCrowd >= 1 ? $" · 👀{item.AvgCrowd:0.#}" : "";
            var bestClsLbl = item.BestClass == "ranged" ? "遠程較優" : (item.BestClass == "melee" ? "近戰較優" : "均衡");
            var content = $"{riskIcon} {gradeTag}{item.SpotName} · 👥{item.AssignedCount}{capTag} · 💰{gTxt}{crowdTag}";
            if (!Equals(btn.Content, content)) btn.Content = content;
            var tip = $"【{item.SpotName}】評級 {(string.IsNullOrEmpty(item.Grade) ? "—" : $"{item.Grade} ({item.EfficiencyScore}分)")} · {item.RiskLabel}\n派駐 {item.AssignedCount}{(item.MaxCharsPerSpot > 0 ? $"/{item.MaxCharsPerSpot}上限" : "")} 隻（掛機 {item.HuntingCount} · 移動 {item.MovingCount} · 備用 {item.BackupCount} · 異常 {item.IssueCount}）\n即時總時薪 {gTxt} · 歷史單角均時薪 {histG}（累計 {item.HistHuntMinutes}分 · {bestClsLbl}）\n擊殺 {item.TotalKillsPerHour}/h · 附近玩家 {item.AvgCrowd:0.#} · 1h被攻 {item.PvpHits1h} · 陣亡 {item.DeathsSession}\n左鍵：一鍵勾選本點角色 · 右鍵：啟動／暫停／切備用／全員組隊";
            if (!Equals(btn.ToolTip, tip)) btn.ToolTip = tip;
        }
    }

    private SpotAnalyticsWindow? _analyticsWindow;

    private void SpotTacDiagnostics_Click(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return; }
        if (_analyticsWindow != null)
        {
            try
            {
                if (_analyticsWindow.WindowState == WindowState.Minimized) _analyticsWindow.WindowState = WindowState.Normal;
                _analyticsWindow.Activate();
                return;
            }
            catch { _analyticsWindow = null; }
        }
        var win = new SpotAnalyticsWindow(_http, () => _port, () => _token, _charSpots.Plans ?? new List<CharSpotPlanSummary>(), async () =>
        {
            await PostCharSpotsApiAsync("/batch", new { op = "migrate-low-yield", thresholdPct = 65, dispatchAfter = true }, "📈 已將低產掛機角色自動遷移至推薦高評級空位點！");
        })
        { Owner = this };
        win.Closed += (_, _) => { if (ReferenceEquals(_analyticsWindow, win)) _analyticsWindow = null; };
        _analyticsWindow = win;
        win.Show();
    }

    private async void SpotTacHealIssues_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLabel)) return;
        object body = targets is string
            ? new { op = "heal-issues", switchBlockedToBackup = true, dispatchAfter = true }
            : new { op = "heal-issues", targets, switchBlockedToBackup = true, dispatchAfter = true };
        await PostCharSpotsApiAsync("/batch", body, $"🩺 已一鍵修復異常／受阻角色並重新出發（{scopeLabel}）");
    }, "修復異常練功角色");

    private async void SpotTacRebalance_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLabel)) return;
        if (MessageBox.Show($"要針對「{scopeLabel}」執行⚡智慧均衡重配嗎？\n將自動避開高危練功點，並依練功點清單的職業偏好與人數上限平衡分配。", "智慧均衡重配", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;
        object body = targets is string
            ? new { op = "rebalance-spots", dispatchAfter = true }
            : new { op = "rebalance-spots", targets, dispatchAfter = true };
        await PostCharSpotsApiAsync("/batch", body, $"⚡ 已依職業適性與人數上限智慧均衡重配並出發（{scopeLabel}）");
    }, "智慧均衡重配練功點");

    private void SpotTacOpenCoordEditor_Click(object sender, RoutedEventArgs e)
    {
        int? m = int.TryParse((SpotTacMapBox?.Text ?? "").Trim(), out var mv) && mv >= 0 ? mv : null;
        int? x = int.TryParse((SpotTacXBox?.Text ?? "").Trim(), out var xv) && xv > 0 ? xv : null;
        int? y = int.TryParse((SpotTacYBox?.Text ?? "").Trim(), out var yv) && yv > 0 ? yv : null;
        int spread = int.TryParse((SpotTacSpreadCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var sr) ? sr : 2;
        var title = string.IsNullOrWhiteSpace(_spotTacSelectedName) ? "戰術列目標" : _spotTacSelectedName;
        var dlg = new SpotCoordEditorWindow(title, m, x, y, _latestChars.ToList(), 16, 2, 28, spread, showApplyGoButton: false) { Owner = this };
        if (dlg.ShowDialog() == true && dlg.Result.Accepted)
        {
            if (dlg.Result.MapId.HasValue && SpotTacMapBox != null) SpotTacMapBox.Text = dlg.Result.MapId.Value.ToString();
            if (SpotTacXBox != null) SpotTacXBox.Text = dlg.Result.X?.ToString() ?? "";
            if (SpotTacYBox != null) SpotTacYBox.Text = dlg.Result.Y?.ToString() ?? "";
            ShowToast(dlg.Result.ClearXY ? "🧹 已清空目標座標（全圖掛機）" : $"🎯 已帶入雷達座標：圖{SpotTacMapBox?.Text} ({SpotTacXBox?.Text},{SpotTacYBox?.Text})", 2.6);
        }
    }

    private void SpotTacSearchBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        _spotTacCatalogSig = "";
        RefreshSpotTacUi();
    }

    private void SpotTacDestCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (SpotTacDestCombo?.SelectedItem is not SpotCatalogChoice ch) return;
        _spotTacSelectedMapId = ch.Dest.MapId;
        _spotTacSelectedTpId = ch.Dest.TeleportId;
        _spotTacSelectedToiFloor = ch.Dest.ToiFloor;
        _spotTacSelectedName = ch.Dest.SpotName ?? "";
        SpotTacMapBox.Text = ch.Dest.MapId?.ToString() ?? "";
        var hasXy = ch.Dest.X.HasValue && ch.Dest.Y.HasValue && ch.Dest.X.Value > 0 && ch.Dest.Y.Value > 0;
        SpotTacXBox.Text = hasXy ? ch.Dest.X!.Value.ToString() : "";
        SpotTacYBox.Text = hasXy ? ch.Dest.Y!.Value.ToString() : "";
        _spotTacAutoCfg = (ch.Dest.NativeAutoConfig.HasValue && ch.Dest.NativeAutoConfig.Value.ValueKind == JsonValueKind.Object)
            ? ch.Dest.NativeAutoConfig.Value.Clone()
            : null;
        RefreshSpotTacAutoBtnVisual();
    }

    private void RefreshSpotTacAutoBtnVisual()
    {
        if (SpotTacAutoCfgBtn == null) return;
        if (_spotTacAutoCfg.HasValue && _spotTacAutoCfg.Value.ValueKind == JsonValueKind.Object)
        {
            var sum = GroupAutoSettingsWindow.SummarizePatch(_spotTacAutoCfg);
            SpotTacAutoCfgBtn.Content = "🟢 專屬AUTO已配";
            SpotTacAutoCfgBtn.Style = (Style)FindResource("SuccessBtn");
            SpotTacAutoCfgBtn.ToolTip = $"已配專屬 AUTO：{sum}\n點擊可繼續編輯；設點／出發／存常用點皆自動套用";
            if (SpotTacAutoClearBtn != null) SpotTacAutoClearBtn.Visibility = Visibility.Visible;
        }
        else
        {
            SpotTacAutoCfgBtn.Content = "⚙ 詳設此點AUTO";
            SpotTacAutoCfgBtn.Style = (Style)FindResource("DarkBtn");
            SpotTacAutoCfgBtn.ToolTip = "為目前這個練功點單獨設定完整 6 大分區遊戲內建 AUTO 參數（設點、出發或存常用點時自動一併綁定）";
            if (SpotTacAutoClearBtn != null) SpotTacAutoClearBtn.Visibility = Visibility.Collapsed;
        }
    }

    private void SpotTacAutoCfg_Click(object sender, RoutedEventArgs e)
    {
        var title = !string.IsNullOrWhiteSpace(_spotTacSelectedName)
            ? _spotTacSelectedName
            : (!string.IsNullOrWhiteSpace(SpotTacMapBox?.Text) ? $"地圖 {SpotTacMapBox.Text.Trim()}" : "戰術列目標練功點");
        var firstTab = (GetSelectedRow() ?? _rows.FirstOrDefault(r => r.IsChecked))?.Raw.TabId;
        var res = OpenSpotAutoDialog(title, _spotTacAutoCfg, firstTab);
        if (!res.Accepted) return;
        _spotTacAutoCfg = res.Cleared ? null : res.Patch;
        RefreshSpotTacAutoBtnVisual();
        if (_spotTacAutoCfg.HasValue)
            ShowToast($"⚙ 已綁定戰術列專屬 AUTO（{GroupAutoSettingsWindow.SummarizePatch(_spotTacAutoCfg)}）", 3.5);
    }

    private void SpotTacAutoClear_Click(object sender, RoutedEventArgs e)
    {
        _spotTacAutoCfg = null;
        RefreshSpotTacAutoBtnVisual();
    }

    private void SpotTacPickChar_Click(object sender, RoutedEventArgs e)
    {
        var vm = GetSelectedRow() ?? _rows.FirstOrDefault(r => r.IsChecked) ?? _rows.FirstOrDefault(r => r.Raw.MapId.HasValue);
        if (vm == null || !vm.Raw.MapId.HasValue) { ShowToast("⚠ 找不到有有效座標的角色"); return; }
        _spotTacSelectedMapId = vm.Raw.MapId;
        _spotTacSelectedTpId = 0;
        _spotTacSelectedToiFloor = vm.Raw.MapId is >= 101 and <= 200 ? vm.Raw.MapId.Value - 100 : 0;
        _spotTacSelectedName = string.IsNullOrWhiteSpace(vm.Raw.MapName) ? $"地圖 {vm.Raw.MapId}" : vm.Raw.MapName;
        SpotTacMapBox.Text = vm.Raw.MapId.Value.ToString();
        var hasXy = vm.Raw.X.HasValue && vm.Raw.Y.HasValue && vm.Raw.X.Value > 0 && vm.Raw.Y.Value > 0;
        SpotTacXBox.Text = hasXy ? vm.Raw.X!.Value.ToString() : "";
        SpotTacYBox.Text = hasXy ? vm.Raw.Y!.Value.ToString() : "";
        _spotTacAutoCfg = null;
        RefreshSpotTacAutoBtnVisual();
        ShowToast($"📍 已帶入「{vm.DisplayCharName}」位置：{_spotTacSelectedName}" + (hasXy ? $" ({SpotTacXBox.Text},{SpotTacYBox.Text})" : "（全圖）"), 3.2);
    }

    private (string mode, int radius) ReadSpotTacDriftPolicy()
    {
        var mode = (SpotTacDriftModeCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "free-map";
        if (mode is "free-map" or "guard-free" or "once") return (mode, 0);
        int defRad = mode == "anchor" ? 10 : 28;
        int rad = int.TryParse(SpotTacDriftRadBox?.Text?.Trim(), out var r)
            ? (r <= 0 ? 0 : Math.Clamp(r, 6, 300))
            : defRad;
        return (mode, rad);
    }

    private void SpotTacDriftModeCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (SpotTacDriftRadBox == null) return;
        var mode = (SpotTacDriftModeCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "free-map";
        if (mode is "free-map" or "guard-free" or "once")
        {
            SpotTacDriftRadBox.Text = "0";
            SpotTacDriftRadBox.IsEnabled = false;
        }
        else if (mode == "anchor")
        {
            SpotTacDriftRadBox.IsEnabled = true;
            if (!int.TryParse(SpotTacDriftRadBox.Text.Trim(), out var v) || v <= 0 || v > 20)
                SpotTacDriftRadBox.Text = "10";
        }
        else
        {
            SpotTacDriftRadBox.IsEnabled = true;
            if (!int.TryParse(SpotTacDriftRadBox.Text.Trim(), out var v) || v <= 0)
                SpotTacDriftRadBox.Text = "28";
        }
    }

    private async void SpotTacApplyDriftBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLbl)) return;
        var (mode, rad) = ReadSpotTacDriftPolicy();
        int fhMin = int.TryParse(SpotTacFreeHuntMinBox?.Text?.Trim(), out var fhm) ? Math.Clamp(fhm, 1, 720) : 10;
        var fields = new Dictionary<string, object?>
        {
            ["driftMode"] = mode,
            ["driftRadius"] = rad,
            ["freeHuntReturnMin"] = fhMin,
            ["countLeashAsDrift"] = false
        };
        if (mode == "anchor") fields["patrolRadius"] = 0;
        var body = new Dictionary<string, object?>
        {
            ["op"] = "update-fields",
            ["slot"] = "both",
            ["fields"] = fields
        };
        if (targets is not string) body["targets"] = targets;
        var modeLbl = mode switch
        {
            "free-map" => "🗺 同圖自由打（走遠不拉回）",
            "anchor" => $"📌 嚴格原地（限 {rad} 格 · 內建AUTO範圍自動調為 0）",
            "guard-free" => $"🎯 守點+自由打（AUTO自控範圍 · 被打飛自由打 {fhMin} 分後回點）",
            "once" => "🚀 送到放手（不拉回）",
            _ => rad == 0 ? "🗺 不限距自由打" : $"📏 限距拉回（上限 {rad} 格）"
        };
        await PostCharSpotsApiAsync("/batch", body, $"✓ [{scopeLbl}] 已套用守點模式：{modeLbl}");
    }, "套用守點模式");

    private void SpotTacAdvToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (SpotTacAdvDrawer == null) return;
        var open = SpotTacAdvToggle?.IsChecked == true;
        SpotTacAdvDrawer.Visibility = open ? Visibility.Visible : Visibility.Collapsed;
        if (SpotTacAdvToggle != null) SpotTacAdvToggle.Content = open ? "⚙ 進階詳設 ▴" : "⚙ 進階詳設 ▾";
        ArrangeSpotControls();
    }

    private void SpotTacSchedPreset_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button b || b.Tag is not string hrs) return;
        if (SpotTacHoursBox != null) SpotTacHoursBox.Text = hrs;
        if (SpotTacSchedChk != null) SpotTacSchedChk.IsChecked = hrs != "00:00-24:00";
    }

    private void SpotTacScenario_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button b || b.Tag is not string sc) return;
        if (sc == "freemap")
        {
            SelectComboByTag(SpotTacDriftModeCombo, "free-map");
            SpotTacPatrolBox.Text = "16"; SpotTacArriveBox.Text = "2"; SpotTacTightChk.IsChecked = false;
            SelectComboByTag(SpotTacOnLimitCombo, "fallback"); SpotTacMaxRetBox.Text = "3"; SpotTacDelayBox.Text = "8";
            SpotTacCountLeashChk.IsChecked = false; SpotTacPvpSwitchChk.IsChecked = true; SpotTacAutoReturnBox.Text = "0";
            SelectComboByTag(SpotTacBackupPvpCombo, "rest");
            SpotTacMinHpBox.Text = "60"; SpotTacMinMpBox.Text = "0"; SpotTacMaxWeightBox.Text = "80";
            SpotTacMinGoldBox.Text = "0"; SpotTacMinPotsBox.Text = "0"; SpotTacMinTpBox.Text = "0";
            SpotTacLowYieldBox.Text = "0"; SpotTacMaxCrowdBox.Text = "0"; SpotTacEvadeHostilesBox.Text = "0"; SpotTacRotateMinBox.Text = "0";
            ShowToast("⚡ 已套用場景範本「🗺 自由全圖掛」（按「✓ 批量套用全部規則」或「🚀 設點並出發」即可生效）", 3.5);
        }
        else if (sc == "anchor")
        {
            SelectComboByTag(SpotTacDriftModeCombo, "anchor");
            SpotTacDriftRadBox.Text = "10"; SpotTacPatrolBox.Text = "0"; SpotTacArriveBox.Text = "2"; SpotTacTightChk.IsChecked = false;
            SelectComboByTag(SpotTacOnLimitCombo, "fallback"); SpotTacMaxRetBox.Text = "3"; SpotTacDelayBox.Text = "6";
            SpotTacCountLeashChk.IsChecked = false; SpotTacPvpSwitchChk.IsChecked = true; SpotTacAutoReturnBox.Text = "0";
            SelectComboByTag(SpotTacBackupPvpCombo, "rest");
            SpotTacMinHpBox.Text = "65"; SpotTacMinMpBox.Text = "0"; SpotTacMaxWeightBox.Text = "80";
            SpotTacEvadeHostilesBox.Text = "1";
            ShowToast("⚡ 已套用場景範本「📌 定點死守」（原地 0 格、偏離 10 格拉回、紅名≥1 撤離）", 3.5);
        }
        else if (sc == "guardfree")
        {
            SelectComboByTag(SpotTacDriftModeCombo, "guard-free");
            SpotTacDriftRadBox.Text = "0"; SpotTacPatrolBox.Text = "16"; SpotTacArriveBox.Text = "2"; SpotTacTightChk.IsChecked = false;
            if (SpotTacFreeHuntMinBox != null) SpotTacFreeHuntMinBox.Text = "10";
            SelectComboByTag(SpotTacOnLimitCombo, "keep"); SpotTacMaxRetBox.Text = "0"; SpotTacDelayBox.Text = "8";
            SpotTacCountLeashChk.IsChecked = false; SpotTacPvpSwitchChk.IsChecked = false; SpotTacAutoReturnBox.Text = "0";
            SpotTacMinHpBox.Text = "60"; SpotTacMinMpBox.Text = "0"; SpotTacMaxWeightBox.Text = "80";
            ShowToast("⚡ 已套用場景範本「🎯 守點+自由打」（平常由 AUTO 控距不拉回，被打飛先自由打 10 分鐘再自動回到守點）", 3.5);
        }
        else if (sc == "highrisk")
        {
            SelectComboByTag(SpotTacDriftModeCombo, "free-map");
            SpotTacPatrolBox.Text = "16"; SpotTacArriveBox.Text = "2";
            SelectComboByTag(SpotTacOnLimitCombo, "fallback"); SpotTacMaxRetBox.Text = "2"; SpotTacDelayBox.Text = "10";
            SpotTacCountLeashChk.IsChecked = false; SpotTacPvpSwitchChk.IsChecked = true; SpotTacAutoReturnBox.Text = "15";
            SelectComboByTag(SpotTacBackupPvpCombo, "rest");
            SpotTacMinHpBox.Text = "75"; SpotTacMinMpBox.Text = "0"; SpotTacMaxWeightBox.Text = "75";
            SpotTacMinPotsBox.Text = "30"; SpotTacMinTpBox.Text = "10";
            SpotTacMaxCrowdBox.Text = "5"; SpotTacCrowdMinBox.Text = "5"; SpotTacEvadeHostilesBox.Text = "1";
            ShowToast("⚡ 已套用場景範本「🛡 高危避險」（被攻切備用 15 分回點1、人潮/紅名撤離、紅水≥30/瞬卷≥10）", 3.5);
        }
        else if (sc == "caster")
        {
            SelectComboByTag(SpotTacDriftModeCombo, "free-map");
            SpotTacPatrolBox.Text = "16"; SpotTacArriveBox.Text = "2";
            SelectComboByTag(SpotTacOnLimitCombo, "fallback"); SpotTacMaxRetBox.Text = "3"; SpotTacDelayBox.Text = "8";
            SpotTacCountLeashChk.IsChecked = false; SpotTacPvpSwitchChk.IsChecked = true; SpotTacAutoReturnBox.Text = "0";
            SelectComboByTag(SpotTacBackupPvpCombo, "rest");
            SpotTacMinHpBox.Text = "70"; SpotTacMinMpBox.Text = "65"; SpotTacMaxWeightBox.Text = "75";
            SpotTacMinPotsBox.Text = "20"; SpotTacMinTpBox.Text = "10";
            SpotTacLowYieldBox.Text = "15"; SpotTacMinKillsBox.Text = "2";
            ShowToast("⚡ 已套用場景範本「🧙 法妖回魔」（返場血≥70%、魔≥65%、負重<75%、低產15分換點）", 3.5);
        }
        else if (sc == "rush")
        {
            SelectComboByTag(SpotTacDriftModeCombo, "free-map");
            SpotTacPatrolBox.Text = "24"; SpotTacArriveBox.Text = "3";
            SelectComboByTag(SpotTacOnLimitCombo, "keep"); SpotTacMaxRetBox.Text = "0"; SpotTacDelayBox.Text = "5";
            SpotTacCountLeashChk.IsChecked = false; SpotTacPvpSwitchChk.IsChecked = false; SpotTacAutoReturnBox.Text = "0";
            SpotTacMinHpBox.Text = "50"; SpotTacMinMpBox.Text = "0"; SpotTacMaxWeightBox.Text = "0";
            SpotTacMinPotsBox.Text = "0"; SpotTacMinTpBox.Text = "0";
            SpotTacLowYieldBox.Text = "0"; SpotTacMaxCrowdBox.Text = "0"; SpotTacEvadeHostilesBox.Text = "0"; SpotTacRotateMinBox.Text = "0";
            ShowToast("⚡ 已套用場景範本「⚡ 衝等不停」（全圖自由打、無限重返、血≥50%）", 3.5);
        }
    }

    private Dictionary<string, object?> ReadSpotTacAdvFields()
    {
        var (driftMode, driftRad) = ReadSpotTacDriftPolicy();
        int patrol = driftMode == "anchor" ? 0 : (int.TryParse(SpotTacPatrolBox?.Text?.Trim(), out var pr) ? Math.Clamp(pr, 0, 60) : 16);
        int arrive = int.TryParse(SpotTacArriveBox?.Text?.Trim(), out var ar) ? Math.Clamp(ar, 1, 20) : 2;
        var ensureTag = (SpotTacEnsureAutoCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        var fields = new Dictionary<string, object?>
        {
            ["driftMode"] = driftMode,
            ["driftRadius"] = driftRad,
            ["freeHuntReturnMin"] = int.TryParse(SpotTacFreeHuntMinBox?.Text?.Trim(), out var fhAdv) ? Math.Clamp(fhAdv, 1, 720) : 10,
            ["countLeashAsDrift"] = SpotTacCountLeashChk?.IsChecked == true,
            ["patrolRadius"] = patrol,
            ["arriveRadius"] = arrive,
            ["tightPack"] = SpotTacTightChk?.IsChecked == true,
            ["onLimitAction"] = (SpotTacOnLimitCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "fallback",
            ["maxReturns"] = int.TryParse(SpotTacMaxRetBox?.Text?.Trim(), out var mr) ? Math.Clamp(mr, 0, 50) : 3,
            ["retryDelaySec"] = int.TryParse(SpotTacDelayBox?.Text?.Trim(), out var dl) ? Math.Clamp(dl, 2, 120) : 8,
            ["autoEnsureAutoOn"] = ensureTag == "on" ? (object)true : (ensureTag == "off" ? (object)false : null),
            ["switchBackupOnPvpTown"] = SpotTacPvpSwitchChk?.IsChecked != false,
            ["autoReturnPrimaryMin"] = int.TryParse(SpotTacAutoReturnBox?.Text?.Trim(), out var arm) ? Math.Clamp(arm, 0, 720) : 0,
            ["backupPvpAction"] = (SpotTacBackupPvpCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "rest",
            ["minHpToReturnPct"] = int.TryParse(SpotTacMinHpBox?.Text?.Trim(), out var mh) ? Math.Clamp(mh, 0, 95) : 60,
            ["minMpToReturnPct"] = int.TryParse(SpotTacMinMpBox?.Text?.Trim(), out var mmp) ? Math.Clamp(mmp, 0, 95) : 0,
            ["maxWeightToDepartPct"] = int.TryParse(SpotTacMaxWeightBox?.Text?.Trim(), out var mw) ? Math.Clamp(mw, 0, 98) : 0,
            ["minGoldToDepart"] = long.TryParse(SpotTacMinGoldBox?.Text?.Trim(), out var mg) ? Math.Max(0, mg) : 0,
            ["minHpPotsToDepart"] = int.TryParse(SpotTacMinPotsBox?.Text?.Trim(), out var mp) ? Math.Clamp(mp, 0, 1000) : 0,
            ["minTpScrollsToDepart"] = int.TryParse(SpotTacMinTpBox?.Text?.Trim(), out var mt) ? Math.Clamp(mt, 0, 1000) : 0,
            ["lowYieldFailoverMin"] = int.TryParse(SpotTacLowYieldBox?.Text?.Trim(), out var ly) ? Math.Clamp(ly, 0, 120) : 0,
            ["minKillsPer10m"] = int.TryParse(SpotTacMinKillsBox?.Text?.Trim(), out var mk) ? Math.Clamp(mk, 0, 60) : 2,
            ["maxCrowdPlayers"] = int.TryParse(SpotTacMaxCrowdBox?.Text?.Trim(), out var mc) ? Math.Clamp(mc, 0, 50) : 0,
            ["crowdFailoverMin"] = int.TryParse(SpotTacCrowdMinBox?.Text?.Trim(), out var cm) ? Math.Clamp(cm, 1, 60) : 5,
            ["evadeHostilesCount"] = int.TryParse(SpotTacEvadeHostilesBox?.Text?.Trim(), out var eh) ? Math.Clamp(eh, 0, 20) : 0,
            ["rotateIntervalMin"] = int.TryParse(SpotTacRotateMinBox?.Text?.Trim(), out var rt) ? Math.Clamp(rt, 0, 720) : 0,
            ["scheduleEnabled"] = SpotTacSchedChk?.IsChecked == true,
            ["activeHours"] = string.IsNullOrWhiteSpace(SpotTacHoursBox?.Text) ? "00:00-24:00" : SpotTacHoursBox.Text.Trim()
        };
        return fields;
    }

    private async void SpotTacApplyAdvBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLbl)) return;
        var fields = ReadSpotTacAdvFields();
        var body = new Dictionary<string, object?>
        {
            ["op"] = "update-fields",
            ["slot"] = "both",
            ["fields"] = fields
        };
        if (targets is not string) body["targets"] = targets;
        await PostCharSpotsApiAsync("/batch", body, $"✓ [{scopeLbl}] 已批量套用全部進階練功規則（保留各自地點與座標）");
    }, "批量套用進階練功規則");

    private async Task ExecuteSpotTacAssignAsync(CharSpotDest dest, string slot, int spread, bool dispatchAfter)
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLbl)) return;
        var isPrimary = string.Equals(slot, "primary", StringComparison.OrdinalIgnoreCase);
        var applyAdv = isPrimary
            && SpotTacIncludeAdvChk?.IsChecked == true
            && SpotTacAdvDrawer?.Visibility == Visibility.Visible;
        var (driftMode, driftRad) = ReadSpotTacDriftPolicy();
        if (isPrimary && driftMode == "anchor") dest.PatrolRadius = 0;
        if (spread == 0 && dest.X.HasValue && dest.Y.HasValue) dest.TightPack = true;
        var body = new Dictionary<string, object?>
        {
            ["op"] = "assign-spot",
            ["slot"] = slot,
            ["spot"] = dest,
            ["autoSpreadRadius"] = spread,
            ["dispatchAfter"] = dispatchAfter
        };
        if (isPrimary)
        {
            body["driftMode"] = driftMode;
            body["driftRadius"] = driftRad;
            body["freeHuntReturnMin"] = int.TryParse(SpotTacFreeHuntMinBox?.Text?.Trim(), out var fhAss) ? Math.Clamp(fhAss, 1, 720) : 10;
            body["countLeashAsDrift"] = applyAdv && SpotTacCountLeashChk?.IsChecked == true;
        }
        if (applyAdv)
        {
            foreach (var kv in ReadSpotTacAdvFields())
            {
                if (kv.Key is "patrolRadius" or "arriveRadius" or "tightPack") continue;
                body[kv.Key] = kv.Value;
            }
        }
        if (targets is not string) body["targets"] = targets;
        var slotLbl = slot == "backup" ? "備用點" : "專屬練功點";
        var anchorNote = isPrimary && driftMode == "anchor" ? " · 內建AUTO範圍=0" : "";
        var spreadNote = spread > 0 ? $"（防疊點散開 {spread} 格）" : (dest.X.HasValue && dest.Y.HasValue ? "（散0緊密靠攏目標座標）" : "");
        await PostCharSpotsApiAsync("/batch", body, dispatchAfter
            ? $"🚀 [{scopeLbl}] 已一鍵設為{slotLbl}「{dest.SpotName}」{spreadNote}並擬人錯峰出發{anchorNote}！"
            : $"🎯 [{scopeLbl}] 已一鍵設為{slotLbl}「{dest.SpotName}」{spreadNote}{anchorNote}");
    }

    internal static bool TryParseSpotCoordInputs(
        string? mapRaw,
        string? xRaw,
        string? yRaw,
        out int? mapId,
        out int? x,
        out int? y,
        out string? errorMsg)
    {
        mapId = null; x = null; y = null; errorMsg = null;
        var ms = (mapRaw ?? "").Trim();
        var xs = (xRaw ?? "").Trim();
        var ys = (yRaw ?? "").Trim();

        // Allow pasting "(32751,32786)" or "32751 32786" into X or Y box
        static bool TrySplitPair(string s, out int px, out int py)
        {
            px = 0; py = 0;
            if (string.IsNullOrWhiteSpace(s)) return false;
            var m = Regex.Match(s.Trim(), @"^\(?\s*(\d{1,6})\s*[,，\s:/]+\s*(\d{1,6})\s*\)?$");
            if (!m.Success) return false;
            if (!int.TryParse(m.Groups[1].Value, out px) || !int.TryParse(m.Groups[2].Value, out py)) return false;
            return px > 0 && py > 0;
        }

        if (!string.IsNullOrEmpty(ms))
        {
            var cleanedMap = Regex.Replace(ms, @"^(?:地圖|圖|map)\s*", "", RegexOptions.IgnoreCase);
            var triple = Regex.Match(cleanedMap, @"^(-?\d+)\s*(?:[\(\[（\s,，:/]+)(\d{1,6})\s*[,，\s:/]+\s*(\d{1,6})\s*[\)\]）]?$");
            if (triple.Success && int.TryParse(triple.Groups[1].Value, out var tm))
            {
                mapId = tm;
                if (string.IsNullOrEmpty(xs) && string.IsNullOrEmpty(ys)
                    && int.TryParse(triple.Groups[2].Value, out var tx) && tx > 0
                    && int.TryParse(triple.Groups[3].Value, out var ty) && ty > 0)
                {
                    xs = tx.ToString();
                    ys = ty.ToString();
                }
            }
            else if (int.TryParse(cleanedMap, out var mv))
            {
                mapId = mv;
            }
            else
            {
                errorMsg = "地圖 ID 格式無效（請輸入 ≥ 0 的數字）";
                return false;
            }
            if (mapId < 0)
            {
                errorMsg = "地圖 ID 不可為負數（請輸入 ≥ 0 的數字）";
                return false;
            }
        }

        var yIsEmptyOrZero = string.IsNullOrEmpty(ys) || ys == "0";
        var xIsEmptyOrZero = string.IsNullOrEmpty(xs) || xs == "0";
        if (yIsEmptyOrZero && TrySplitPair(xs, out var spX1, out var spY1))
        {
            xs = spX1.ToString();
            ys = spY1.ToString();
        }
        else if (xIsEmptyOrZero && TrySplitPair(ys, out var spX2, out var spY2))
        {
            xs = spX2.ToString();
            ys = spY2.ToString();
        }

        if (!string.IsNullOrEmpty(xs) && xs != "0")
        {
            if (!int.TryParse(xs, out var xv) || xv <= 0)
            {
                errorMsg = "X 座標格式無效（請輸入正整數，或 X／Y 同時留空改為全圖掛機）";
                return false;
            }
            x = xv;
        }
        if (!string.IsNullOrEmpty(ys) && ys != "0")
        {
            if (!int.TryParse(ys, out var yv) || yv <= 0)
            {
                errorMsg = "Y 座標格式無效（請輸入正整數，或 X／Y 同時留空改為全圖掛機）";
                return false;
            }
            y = yv;
        }
        if (x.HasValue != y.HasValue)
        {
            errorMsg = "座標 X 與 Y 必須同時填寫（大於 0），或同時留空改為全圖掛機";
            return false;
        }
        return true;
    }

    private CharSpotDest? ReadSpotTacDest(out string? errMsg)
    {
        errMsg = null;
        if (!TryParseSpotCoordInputs(SpotTacMapBox?.Text, SpotTacXBox?.Text, SpotTacYBox?.Text, out var mapId, out var x, out var y, out errMsg))
            return null;
        // Reflect parsed "x,y" or "圖28" back into boxes so user sees clean values
        if (mapId.HasValue && SpotTacMapBox != null && SpotTacMapBox.Text.Trim() != mapId.Value.ToString())
            SpotTacMapBox.Text = mapId.Value.ToString();
        if (x.HasValue && y.HasValue)
        {
            if (SpotTacXBox != null && SpotTacXBox.Text.Trim() != x.Value.ToString()) SpotTacXBox.Text = x.Value.ToString();
            if (SpotTacYBox != null && SpotTacYBox.Text.Trim() != y.Value.ToString()) SpotTacYBox.Text = y.Value.ToString();
        }
        // Drop stale combo teleport/name if user manually typed a different map ID or cleared it
        var mapChanged = (mapId.HasValue && (!_spotTacSelectedMapId.HasValue || _spotTacSelectedMapId.Value != mapId.Value))
            || (!mapId.HasValue && _spotTacSelectedMapId.HasValue);
        int tp = mapChanged ? 0 : _spotTacSelectedTpId;
        int toi = mapChanged
            ? (mapId is >= 101 and <= 200 ? mapId.Value - 100 : 0)
            : (_spotTacSelectedToiFloor > 0 ? _spotTacSelectedToiFloor : (mapId is >= 101 and <= 200 ? mapId.Value - 100 : 0));
        if (!mapId.HasValue && tp <= 0)
        {
            errMsg = "請先選擇地點、按「📍 帶入」或輸入地圖 ID";
            return null;
        }
        var selName = mapChanged ? "" : _spotTacSelectedName;
        var name = !string.IsNullOrWhiteSpace(selName) ? selName : (mapId.HasValue ? $"地圖 {mapId}" : $"傳送 #{tp}");
        var auto = (SpotTacAutoCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "game";
        var preset = (SpotTacPresetCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "__active__";
        var (driftMode, _) = ReadSpotTacDriftPolicy();
        int patrol = driftMode == "anchor" ? 0 : (int.TryParse(SpotTacPatrolBox?.Text?.Trim(), out var pr) ? Math.Clamp(pr, 0, 60) : 16);
        int arrive = int.TryParse(SpotTacArriveBox?.Text?.Trim(), out var ar) ? Math.Clamp(ar, 1, 20) : 2;
        return new CharSpotDest
        {
            SpotName = name, MapId = mapId, MapName = name, X = x, Y = y,
            TeleportId = tp, ToiFloor = toi, AutoMode = auto,
            PatrolRadius = patrol, ArriveRadius = arrive,
            TightPack = SpotTacTightChk?.IsChecked == true,
            NativeAutoPreset = preset,
            NativeAutoConfig = _spotTacAutoCfg
        };
    }

    private string _spotTacPresetsSig = "__init__";

    private async Task<bool> SaveDestAsGlobalCustomLocationAsync(CharSpotDest dest)
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return false; }
        if (!dest.MapId.HasValue && dest.TeleportId <= 0) { ShowToast("⚠ 請先填寫有效的地圖 ID 或傳送 ID"); return false; }
        var suggested = !string.IsNullOrWhiteSpace(dest.SpotName)
            ? dest.SpotName
            : $"地圖 {dest.MapId}" + (dest.X.HasValue && dest.Y.HasValue ? $" ({dest.X},{dest.Y})" : "");
        var name = ShowDarkPromptDialog("⭐ 存入全域常用練功點", "輸入名稱（將立即顯示在練功點快捷列，並與網頁主控台及 AI 共享）：", suggested);
        if (string.IsNullOrWhiteSpace(name)) return false;
        var body = new Dictionary<string, object?>
        {
            ["action"] = "save",
            ["name"] = name.Trim(),
            ["mapId"] = dest.MapId ?? 0,
            ["mapName"] = string.IsNullOrWhiteSpace(dest.MapName) ? name.Trim() : dest.MapName,
            ["x"] = dest.X,
            ["y"] = dest.Y,
            ["teleportId"] = dest.TeleportId,
            ["toiFloor"] = dest.ToiFloor,
            ["defaultAutoMode"] = string.IsNullOrWhiteSpace(dest.AutoMode) ? "game" : dest.AutoMode,
            ["nativeAutoPreset"] = dest.NativeAutoPreset ?? "",
            ["nativeAutoConfig"] = dest.NativeAutoConfig.HasValue && dest.NativeAutoConfig.Value.ValueKind == JsonValueKind.Object ? (object)dest.NativeAutoConfig.Value : null,
            ["category"] = "練功"
        };
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/locations", body);
        using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
        var root = doc.RootElement;
        var ok = root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
        if (ok)
        {
            if (root.TryGetProperty("items", out var itemsEl) && itemsEl.ValueKind == JsonValueKind.Array)
            {
                _customLocations = JsonSerializer.Deserialize<List<CustomLocationItem>>(itemsEl.GetRawText(), JsonOpts) ?? _customLocations;
                _spotTacChipsSig = "";
                RefreshSpotTacUi();
            }
            ShowToast($"⭐ 已存入全域常用點「{name.Trim()}」");
            return true;
        }
        var msg = root.TryGetProperty("msg", out var mEl) ? (mEl.GetString() ?? "") : "";
        ShowToast($"⚠ 儲存常用點失敗：{msg}");
        return false;
    }

    private async void SpotTacSaveCustom_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var dest = ReadSpotTacDest(out var errMsg);
        if (dest == null) { ShowToast($"⚠ {errMsg ?? "請先選擇地點、按「📍 帶入」或輸入地圖 ID"}", 4.5); return; }
        await SaveDestAsGlobalCustomLocationAsync(dest);
    }, "儲存為常用練功點");

    private async void SpotTacCaptureBackup_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLbl)) return;
        var body = new Dictionary<string, object?> { ["op"] = "capture-current", ["slot"] = "backup" };
        if (targets is not string) body["targets"] = targets;
        await PostCharSpotsApiAsync("/batch", body, $"📌 [{scopeLbl}] 已將目前所在座標鎖定為備用練功點");
    }, "鎖定現位為備用點");

    private async void SpotTacSwapBackup_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLbl)) return;
        var body = new Dictionary<string, object?> { ["op"] = "swap-backup" };
        if (targets is not string) body["targets"] = targets;
        await PostCharSpotsApiAsync("/batch", body, $"⇄ [{scopeLbl}] 已互換主練功點與備用點");
    }, "主備練功點互換");

    private async void SpotTacSwitchBackupGo_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLbl)) return;
        var body = new Dictionary<string, object?> { ["op"] = "switch-slot", ["slot"] = "backup", ["dispatchAfter"] = true };
        if (targets is not string) body["targets"] = targets;
        await PostCharSpotsApiAsync("/batch", body, $"🔀 [{scopeLbl}] 已切往備用練功點並立即出發！");
    }, "切往備用點並出發");

    private async void SpotTacClear_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out var chars, out _, out var scopeLbl)) return;
        if (MessageBox.Show($"確定要清除 [{scopeLbl}]（{chars.Count} 隻）的專屬練功點設定嗎？", "確認清除練功點", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return;
        var body = new Dictionary<string, object?> { ["op"] = "clear" };
        if (targets is not string) body["targets"] = targets;
        await PostCharSpotsApiAsync("/batch", body, $"🗑 [{scopeLbl}] 已清除專屬練功點設定");
    }, "清除練功點");

    private async void SpotTacAssignBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var dest = ReadSpotTacDest(out var errMsg);
        if (dest == null) { ShowToast($"⚠ {errMsg ?? "請先選擇地點或輸入地圖 ID"}", 4.5); return; }
        var slot = (SpotTacSlotCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "primary";
        var spread = int.TryParse((SpotTacSpreadCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var sr) ? sr : 2;
        await ExecuteSpotTacAssignAsync(dest, slot, spread, false);
    }, "一鍵設置練功點");

    private async void SpotTacAssignGoBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var dest = ReadSpotTacDest(out var errMsg);
        if (dest == null) { ShowToast($"⚠ {errMsg ?? "請先選擇地點或輸入地圖 ID"}", 4.5); return; }
        var slot = (SpotTacSlotCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "primary";
        var spread = int.TryParse((SpotTacSpreadCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var sr) ? sr : 2;
        await ExecuteSpotTacAssignAsync(dest, slot, spread, true);
    }, "一鍵設置練功點並出發");

    private async void MaSetAsCharSpotBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!TryParseSpotCoordInputs(MaMapBox?.Text, MaXBox?.Text, MaYBox?.Text, out var mapId, out var x, out var y, out var errMsg))
        {
            ShowToast($"⚠ {errMsg}", 4.5);
            return;
        }
        if (!mapId.HasValue) { ShowToast("⚠ 請先在全體前往選擇目的地或輸入地圖 ID", 4.5); return; }
        if (x.HasValue && y.HasValue)
        {
            if (MaXBox != null && MaXBox.Text.Trim() != x.Value.ToString()) MaXBox.Text = x.Value.ToString();
            if (MaYBox != null && MaYBox.Text.Trim() != y.Value.ToString()) MaYBox.Text = y.Value.ToString();
        }
        var autoRaw = (MaAutoModeCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "game";
        var auto = autoRaw == "none" ? "game" : autoRaw;
        var destLabel = (MaDestCombo?.SelectedItem?.ToString() ?? "").Trim();
        var cleanName = string.IsNullOrWhiteSpace(destLabel) || destLabel.StartsWith("📍 手動") ? $"地圖 {mapId}" : destLabel;
        var dest = new CharSpotDest
        {
            SpotName = cleanName.Length > 40 ? cleanName[..40] : cleanName,
            MapId = mapId, MapName = cleanName.Length > 40 ? cleanName[..40] : cleanName,
            X = x, Y = y, ToiFloor = mapId is >= 101 and <= 200 ? mapId.Value - 100 : 0,
            AutoMode = auto, PatrolRadius = 16, ArriveRadius = 2
        };
        await ExecuteSpotTacAssignAsync(dest, "primary", 2, false);
    }, "一鍵設為專屬練功點");

    private void InlineRowWheel_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not FrameworkElement { DataContext: CharacterRowViewModel vm } fe) return;
        var pt = fe.TranslatePoint(new Point(fe.ActualWidth / 2, fe.ActualHeight / 2), RadialWheelHostCanvas);
        OpenRadialWheel(pt, vm.Raw);
    }

    private async void InlineRowGameAuto_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not FrameworkElement { DataContext: CharacterRowViewModel vm }) return;
        ReportSingleControlResult(vm.DisplayCharName, "切換遊戲 AUTO", await SendServerControlAsync("game-auto", new[] { vm.Raw.TabId }, false, 0, new { on = "toggle" }));
    }, "切換遊戲 AUTO");

    private async void InlineRowEdisonAuto_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not FrameworkElement { DataContext: CharacterRowViewModel vm }) return;
        await ToggleSingleEdisonAutoAsync(vm.Raw, vm.DisplayCharName);
    }, "切換修改器 AUTO");

    private async void InlineRowReload_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not FrameworkElement { DataContext: CharacterRowViewModel vm }) return;
        await ReloadSingleCharacterAsync(vm);
    }, "單獨 F5");

    private async void InlineRowRecall_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not FrameworkElement { DataContext: CharacterRowViewModel vm }) return;
        ReportSingleControlResult(vm.DisplayCharName, "緊急回城", await SendServerControlAsync("town-recall", new[] { vm.Raw.TabId }, false, 0));
    }, "緊急回城");

    private async void InlineRowFocus_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not FrameworkElement { DataContext: CharacterRowViewModel vm }) return;
        CharGrid.SelectedItem = vm;
        await FocusCharacterTabAsync(vm);
    }, "切換分頁");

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
        else ShowToast($"⚠ 「{charName}」未派送　略過 PK {res.SkippedPkCount}　需重整 {res.FallbackCount}{rErr}", 5);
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
        if (!IsLoaded || !ReferenceEquals(e.Source, MainTabs)) return;
        (MainTabs.SelectedItem as FrameworkElement)?.BringIntoView();
        SyncRadarTimerState();
        FlushActiveTabUi();
        if (ReferenceEquals(MainTabs.SelectedItem, BrowserTabsTabItem) && _browserTabRows.Count == 0)
            await ScanChromiumTabsAsync();
        else if (ReferenceEquals(MainTabs.SelectedItem, AiControlTabItem))
            await LoadAiStatusAsync(forceHydrate: !_aiConfigHydrated, bypassCooldown: true);
        else if (ReferenceEquals(MainTabs.SelectedItem, AutoLoginTabItem))
            await LoadLoginAccountsAsync(silent: false);
        else if (ReferenceEquals(MainTabs.SelectedItem, NativeAutoTabItem))
        {
            EnsureNativeAutoTabEditorInitialized();
            AutoSelectNativeAutoScopeForChecked();
            RefreshNativeAutoTab();
        }
        else if (ReferenceEquals(MainTabs.SelectedItem, BagSettingsTabItem))
            AutoSelectBagScopeForChecked();
        else if (ReferenceEquals(MainTabs.SelectedItem, PetSettingsTabItem))
            AutoSelectPetScopeForChecked();
    }, "切換分頁");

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
        if (TrySetClipboardText("--remote-debugging-port=9222"))
            ShowToast("📋 已複製 --remote-debugging-port=9222");
        else
            ShowToast("⚠ 剪貼簿暫時被其他程式鎖定，請重試");
    }

    // =========================================================================
    // Tab 4 & 5: Bulk Actions, Diagnostics Bundle, Reports & Exports
    // =========================================================================

    private void BulkControlBtn_Click(object sender, RoutedEventArgs e) => OpenButtonContextMenu_Click(sender, e);

    private void OpenButtonContextMenu_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button btn && btn.ContextMenu != null)
        {
            btn.ContextMenu.PlacementTarget = btn;
            btn.ContextMenu.Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom;
            btn.ContextMenu.IsOpen = true;
        }
    }

    private void OpenButtonContextMenuTop_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button btn && btn.ContextMenu != null)
        {
            btn.ContextMenu.PlacementTarget = btn;
            btn.ContextMenu.Placement = System.Windows.Controls.Primitives.PlacementMode.Top;
            btn.ContextMenu.IsOpen = true;
        }
    }

    private async void BulkReloadOutdated_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => ReloadBatchAsync(outdatedOnly: true), "僅重整舊版");

    private static int ParseEdisonBuildNumber(string? ver)
    {
        if (string.IsNullOrWhiteSpace(ver)) return 0;
        var m = System.Text.RegularExpressions.Regex.Match(ver, @"\b7\.0\.(\d+)\b");
        return m.Success && int.TryParse(m.Groups[1].Value, out var n) ? n : 0;
    }

    private static object BuildEdisonSwitchAiExecPayload() => new
    {
        taskId = $"quick_eauto_{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}",
        title = "關閉內建AUTO並啟動修改器AUTO",
        maxUnitPrice = 0,
        maxTotalSpend = 0,
        steps = new object[]
        {
            new { op = "game-auto", on = false, _label = "⏸ 關閉遊戲內建 AUTO" },
            new { op = "wait", ms = 480, _label = "⏳ 等待內建 AUTO 停止" },
            new { op = "edison-auto", on = true, _label = "⚙ 啟動修改器 AUTO" }
        }
    };

    private async Task ToggleSingleEdisonAutoAsync(CharacterTelemetry raw, string displayName)
    {
        if (raw.EdisonAutoOn)
        {
            ReportSingleControlResult(displayName, "關閉修改器 AUTO", await SendServerControlAsync("edison-auto", new[] { raw.TabId }, false, 0, new { on = false }));
            return;
        }
        var bld = ParseEdisonBuildNumber(raw.Ver);
        if (raw.GameAutoOn && bld > 0 && bld < 323)
        {
            if (bld >= 254)
            {
                ReportSingleControlResult(displayName, "關閉內建並啟動修改器 AUTO", await SendServerControlAsync("ai-exec", new[] { raw.TabId }, false, 0, BuildEdisonSwitchAiExecPayload()));
            }
            else
            {
                var closed = await SendServerControlAsync("game-auto", new[] { raw.TabId }, false, 0, new { on = false });
                if (closed is not { Ok: true, DispatchedCount: 1 })
                {
                    ReportSingleControlResult(displayName, "關閉內建 AUTO", closed);
                    return;
                }
                await SafeDelay(550, _cts.Token);
                if (!TargetsStillMatch(new[] { raw })) return;
                ReportSingleControlResult(displayName, "關閉內建並啟動修改器 AUTO", await SendServerControlAsync("edison-auto", new[] { raw.TabId }, false, 0, new { on = true, closeGameAuto = true }));
            }
            return;
        }
        ReportSingleControlResult(displayName, "啟動修改器 AUTO（關內建）", await SendServerControlAsync("edison-auto", new[] { raw.TabId }, false, 0, new { on = true, closeGameAuto = true }));
    }

    private async Task<MonitorControlResult?> DispatchEdisonSwitchBatchAsync(List<CharacterTelemetry> batch)
    {
        if (batch.Count == 0) return null;
        var v323 = new List<string>();
        var aiExecTabs = new List<string>();
        var legacyTabs = new List<string>();
        foreach (var c in batch)
        {
            if (string.IsNullOrWhiteSpace(c.TabId)) continue;
            var bld = ParseEdisonBuildNumber(c.Ver);
            if (bld >= 323) v323.Add(c.TabId);
            else if (bld == 0 || bld >= 254) aiExecTabs.Add(c.TabId);
            else legacyTabs.Add(c.TabId);
        }

        MonitorControlResult? merged = null;
        void Accumulate(MonitorControlResult? r)
        {
            if (r == null) return;
            if (merged == null)
            {
                merged = new MonitorControlResult
                {
                    Ok = r.Ok,
                    Error = r.Error,
                    DispatchedCount = r.DispatchedCount,
                    FallbackCount = r.FallbackCount,
                    MaxDelayMs = r.MaxDelayMs,
                    MinDelayMs = r.MinDelayMs,
                    StaggerSpanMs = r.StaggerSpanMs,
                    RemoteErrors = r.RemoteErrors != null ? new List<MonitorRemoteError>(r.RemoteErrors) : new List<MonitorRemoteError>()
                };
            }
            else
            {
                merged.Ok = merged.Ok && r.Ok;
                merged.Error ??= r.Error;
                merged.DispatchedCount += r.DispatchedCount;
                merged.FallbackCount += r.FallbackCount;
                merged.MaxDelayMs = Math.Max(merged.MaxDelayMs, r.MaxDelayMs);
                merged.StaggerSpanMs = Math.Max(merged.StaggerSpanMs, r.StaggerSpanMs);
                if (r.RemoteErrors != null)
                {
                    merged.RemoteErrors ??= new List<MonitorRemoteError>();
                    merged.RemoteErrors.AddRange(r.RemoteErrors);
                }
            }
        }

        var tasks = new List<Task<MonitorControlResult?>>();
        if (v323.Count > 0)
            tasks.Add(SendServerControlAsync("edison-auto", v323.ToArray(), false, 0, new { on = true, closeGameAuto = true }));
        if (aiExecTabs.Count > 0)
            tasks.Add(SendServerControlAsync("ai-exec", aiExecTabs.ToArray(), false, 0, BuildEdisonSwitchAiExecPayload()));
        if (legacyTabs.Count > 0)
        {
            tasks.Add(Task.Run(async () =>
            {
                var closed = await SendServerControlAsync("game-auto", legacyTabs.ToArray(), false, 0, new { on = false });
                if (closed?.Ok != true || closed.DispatchedCount != legacyTabs.Count)
                    return ControlError(closed?.Error ?? "舊版內建 AUTO 未完整派送，已中止後續切換");
                await SafeDelay(550, _cts.Token);
                return await SendServerControlAsync("edison-auto", legacyTabs.ToArray(), false, 0, new { on = true, closeGameAuto = true });
            }));
        }
        var results = await Task.WhenAll(tasks);
        foreach (var r in results) Accumulate(r);
        return merged;
    }

    private async Task RunSwitchToEdisonAutoAsync()
    {
        if (!ResolveBulkTargets(out _, out var matchedChars, out _, out var scopeLabel)) return;
        var skipPk = SkipPkToggle.IsChecked == true;
        var active = matchedChars.Where(c => IsReadyForAuto(c, skipPk)).ToList();
        if (active.Count == 0)
        {
            ShowToast($"⚠ [{scopeLabel}] 目前沒有可切換修改器 AUTO 的在線角色", 4.5);
            return;
        }

        // Dispatch leaders first so members with squadFollowAutoOn never get reverted while leader is still on native AUTO
        var leaders = active.Where(c => string.Equals(c.SquadRole, "leader", StringComparison.OrdinalIgnoreCase) || c.PartyIsLeader).ToList();
        var leaderSet = new HashSet<string>(leaders.Select(c => c.TabId), StringComparer.Ordinal);
        var others = active.Where(c => !leaderSet.Contains(c.TabId)).ToList();

        MonitorControlResult? r1 = null;
        MonitorControlResult? r2 = null;
        if (leaders.Count > 0)
        {
            r1 = await DispatchEdisonSwitchBatchAsync(leaders);
            if (others.Count > 0) await SafeDelay(580, _cts.Token);
        }
        if (others.Count > 0)
        {
            var current = _latestChars.Where(c => IsReadyForAuto(c, skipPk) &&
                others.Any(old => old.TabId == c.TabId && KeyOf(old) == KeyOf(c))).ToList();
            if (!RosterExpired && current.Count > 0) r2 = await DispatchEdisonSwitchBatchAsync(current);
        }

        var dispatched = (r1?.DispatchedCount ?? 0) + (r2?.DispatchedCount ?? 0);
        var fallback = (r1?.FallbackCount ?? 0) + (r2?.FallbackCount ?? 0);
        var ok = (r1?.Ok ?? false) || (r2?.Ok ?? false);
        var err = r1?.Error ?? r2?.Error;
        var mergedErrs = new List<MonitorRemoteError>();
        if (r1?.RemoteErrors != null) mergedErrs.AddRange(r1.RemoteErrors);
        if (r2?.RemoteErrors != null) mergedErrs.AddRange(r2.RemoteErrors);
        var errRes = new MonitorControlResult { RemoteErrors = mergedErrs, MaxDelayMs = Math.Max(r1?.MaxDelayMs ?? 0, r2?.MaxDelayMs ?? 0), StaggerSpanMs = Math.Max(r1?.StaggerSpanMs ?? 0, r2?.StaggerSpanMs ?? 0) };
        var rErr = FormatRemoteErrorsSuffix(errRes);
        var spanTxt = FormatHumanSpanSuffix(errRes);
        if (!ok && dispatched == 0)
            ShowToast($"⚠ [{scopeLabel}] 全體啟動修改器 AUTO（關內建）失敗：{err ?? "本機服務未連線"}{rErr}", 5);
        else if (dispatched > 0)
            ShowToast($"⚙ [{scopeLabel}] 切換修改器 AUTO　已派送 {dispatched}/{active.Count} 隻{spanTxt}" + (fallback > 0 ? $"（{fallback} 隻需升級）" : "") + (err == null ? "" : $"　{err}") + rErr, 5);
        else
            ShowToast($"⚠ [{scopeLabel}] 沒有可遙控的角色分頁{rErr}", 5);
    }

    private async Task RunSwitchToGameAutoAsync()
    {
        if (!ResolveBulkTargets(out _, out var matched, out _, out var scope)) return;
        var skipPk = SkipPkToggle.IsChecked == true;
        var tabs = TargetTabs(matched.Where(c => IsReadyForAuto(c, skipPk)));
        if (tabs.Length == 0) { ShowToast("目前範圍沒有可開啟內建 AUTO 的在線角色。"); return; }
        var r = await SendServerControlAsync("game-auto", tabs, skipPk, 0, new { on = true });
        ShowToast(r is { Ok: true }
            ? $"【{scope}】內建 AUTO　已派送 {r.DispatchedCount}/{tabs.Length} 隻{FormatRemoteErrorsSuffix(r)}"
            : $"內建 AUTO 未確認　{r?.Error ?? "未連線"}{FormatRemoteErrorsSuffix(r)}", 5);
    }

    private async void BulkGameAutoOn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(RunSwitchToGameAutoAsync, "全體開啟遊戲內建 AUTO");
    private async void BulkGameAutoOff_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunBulkActionAsync("game-auto", "全體關閉遊戲 AUTO", new { on = false }), "全體關閉遊戲 AUTO");
    private async void BulkEdisonAutoOn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(RunSwitchToEdisonAutoAsync, "全體啟動修改器 AUTO（關閉內建 AUTO）");
    private async void BulkEdisonAutoOff_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunBulkActionAsync("edison-auto", "全體關閉修改器 AUTO", new { on = false }), "全體關閉修改器 AUTO");
    private async void BulkPathHuntStart_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunBulkActionAsync("path-hunt-start", "全體啟動路徑掛機", new { smart = true }), "全體啟動路徑掛機");
    private async void BulkPathHuntStop_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunBulkActionAsync("path-hunt-stop", "全體停止路徑掛機", new { }), "全體停止路徑掛機");
    private async void BulkPathHuntSkipRest_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunBulkActionAsync("path-hunt-skip-rest", "全體跳過城鎮休息出發", new { }), "全體跳過休息");
    private async void BulkTownRecall_Click(object sender, RoutedEventArgs e)
    {
        if (!ResolveBulkTargets(out _, out var matchedChars, out _, out var scopeLabel)) return;
        if (matchedChars.Count > 1)
        {
            var ans = MessageBox.Show(
                $"確定要對【{scopeLabel}】共 {matchedChars.Count} 隻角色下達「🏠 緊急回城」嗎？\n（會立即中斷目前掛機／移動並傳回安全區）",
                "確認全體回城",
                MessageBoxButton.YesNo,
                MessageBoxImage.Warning);
            if (ans != MessageBoxResult.Yes) return;
        }
        await SafeUiAsync(() => RunBulkActionAsync("town-recall", "全體緊急回城", new { }), "全體緊急回城");
    }

    private async Task RunGroupHuntToLeaderAsync(bool forceEnableAuto)
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLabel)) return;
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return; }

        string autoMode;
        if (!_ghAutoModeUserPicked)
        {
            autoMode = "game";
            SelectGhAutoModeTag("game");
        }
        else
        {
            var picked = (GhAutoModeCombo.SelectedItem as ComboBoxItem)?.Tag as string ?? "game";
            autoMode = (forceEnableAuto && picked == "none") ? "game" : picked;
        }

        var rawRad = (GhRadiusBox.Text ?? "").Trim();
        var patrolRadius = int.TryParse(rawRad, out var rv) ? Math.Clamp(rv, 2, 60) : 0;
        var staggerMs = int.TryParse((GhStaggerBox.Text ?? "").Trim(), out var sv) ? Math.Clamp(sv, 0, 5000) : 650;
        var skipPk = SkipPkToggle.IsChecked == true;
        var leaderKey = (ApLeaderCombo?.SelectedItem as AutoPartyLeaderOption)?.Key ?? _autoParty.LeaderCharKey ?? "auto";
        var includeNa = GhApplyNativeAutoCheck?.IsChecked == true && _savedGroupNativeAutoPatch != null;
        if (GhApplyNativeAutoCheck?.IsChecked == true && _savedGroupNativeAutoPatch == null)
        {
            ShowToast("⚠ 已勾選「出發同步內建AUTO」，但尚未設定配置（請先按「⚙ 內建AUTO設置」）", 4.5);
        }

        var modeTxt = autoMode == "game" ? "遊戲內建AUTO" : (autoMode == "edison" ? "修改器AUTO" : "僅移動");
        ShowToast($"👑 正在派發【{scopeLabel}】移動至隊長身邊並開啟「{modeTxt}」{(includeNa ? "（同步套用內建AUTO）" : "")}...");

        var body = new Dictionary<string, object?>
        {
            ["targets"] = targets,
            ["leaderCharKey"] = leaderKey,
            ["autoMode"] = autoMode,
            ["patrolRadius"] = patrolRadius,
            ["arriveRadius"] = 2,
            ["staggerMs"] = staggerMs,
            ["skipPk"] = skipPk
        };
        if (includeNa) body["nativeAutoPatch"] = _savedGroupNativeAutoPatch;

        var (statusCode, txt) = await PostMonitorJsonAsync("/api/monitor/group-hunt-to-leader", body);
        JsonDocument? doc = null;
        try { doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt); } catch { }
        using (doc)
        {
            var root = doc?.RootElement ?? default;
            if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty("moveAll", out var maEl) && maEl.ValueKind == JsonValueKind.Object)
            {
                try
                {
                    var parsedMa = JsonSerializer.Deserialize<MonitorMoveAllState>(maEl.GetRawText(), JsonOpts);
                    if (parsedMa != null)
                    {
                        _moveAll = parsedMa;
                        RefreshMoveAllDiagUi(force: true);
                    }
                }
                catch { }
            }
            var ok = statusCode is >= 200 and < 300 && root.ValueKind == JsonValueKind.Object && root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
            var msg = root.ValueKind == JsonValueKind.Object && root.TryGetProperty("msg", out var mEl) ? (mEl.GetString() ?? "") : "";
            if (ok)
            {
                ShowToast(string.IsNullOrWhiteSpace(msg) ? $"👑 已派發【{scopeLabel}】移動至隊長身邊（{modeTxt}）" : msg, 5.5);
                AddAlertEvent("info", "群體跟隊長", scopeLabel, string.IsNullOrWhiteSpace(msg) ? $"移動至隊長身邊（{modeTxt}）" : msg);
            }
            else
            {
                var errTxt = root.ValueKind == JsonValueKind.Object
                    ? FormatMonitorApiFailure(statusCode, root, "派發隊員至隊長身邊失敗")
                    : $"派發隊員至隊長身邊失敗（HTTP {statusCode}）";
                ShowToast($"⚠ {errTxt}", 5.5);
            }
        }
    }

    private async void GhToLeaderBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => RunGroupHuntToLeaderAsync(forceEnableAuto: true), "隊員至隊長身邊開AUTO");

    private async void GhStartBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (GhPresetCombo.SelectedItem is GroupHuntPresetOption leaderOpt && leaderOpt.Kind == "leader")
        {
            await RunGroupHuntToLeaderAsync(forceEnableAuto: false);
            return;
        }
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
            if (opt.Kind == "custom" && (!mapId.HasValue || mapId == opt.MapId))
            {
                teleportId = opt.TeleportId;
                toiFloor = opt.ToiFloor;
                spotName = opt.SpotName;
                if (!mapId.HasValue) mapId = opt.MapId;
            }
            else if (opt.Kind == "bookmark") spotName = opt.SpotName;
            else if (opt.Kind == "teleport" && (!mapId.HasValue || mapId == opt.MapId))
            {
                teleportId = opt.TeleportId;
                toiFloor = opt.ToiFloor;
                spotName = opt.SpotName;
                if (!mapId.HasValue) mapId = opt.MapId;
                if (teleportId == 93400 && x.HasValue && x.Value < 32840)
                {
                    teleportId = 0;
                    spotName = "";
                }
            }
        }

        if (!mapId.HasValue && teleportId <= 0)
        {
            ShowToast("⚠ 請先選擇目標狩獵場／常用地點／書籤，或輸入有效的「地圖 ID」", 4.5);
            return;
        }
        if ((rawX.Length > 0 && rawY.Length == 0) || (rawX.Length == 0 && rawY.Length > 0))
        {
            ShowToast("⚠ X 與 Y 座標須同時填寫（或同時留空代表傳送至該地圖預設點）", 4.5);
            return;
        }
        if (toiFloor <= 0 && mapId.HasValue && mapId.Value >= 101 && mapId.Value <= 200)
            toiFloor = mapId.Value - 100;

        var autoMode = (GhAutoModeCombo.SelectedItem as ComboBoxItem)?.Tag as string ?? "game";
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
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return; }

        ShowToast($"⚔ 正在派發【{scopeLabel}】群體掛機 → {destDesc}{(includeNa ? "（同步套用內建AUTO）" : "")}...");
        var body = new Dictionary<string, object?>
        {
            ["targets"] = targets,
            ["mapId"] = mapId,
            ["x"] = x,
            ["y"] = y,
            ["teleportId"] = teleportId,
            ["toiFloor"] = toiFloor,
            ["spotName"] = spotName,
            ["autoMode"] = autoMode,
            ["patrolRadius"] = patrolRadius,
            ["arriveRadius"] = 2,
            ["staggerMs"] = staggerMs,
            ["skipPk"] = skipPk
        };
        if (includeNa) body["nativeAutoPatch"] = _savedGroupNativeAutoPatch;
        var (statusCode, txt) = await PostMonitorJsonAsync("/api/monitor/move-all", body);
        using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
        var root = doc.RootElement;
        var ok = root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
        var msg = root.TryGetProperty("msg", out var mEl) ? (mEl.GetString() ?? "") : "";
        if (root.TryGetProperty("moveAll", out var maEl) && maEl.ValueKind == JsonValueKind.Object)
        {
            try
            {
                var parsedMa = JsonSerializer.Deserialize<MonitorMoveAllState>(maEl.GetRawText(), JsonOpts);
                if (parsedMa != null)
                {
                    _moveAll = parsedMa;
                    RefreshMoveAllDiagUi(force: true);
                }
            }
            catch { }
        }
        if (ok)
        {
            ShowToast(string.IsNullOrWhiteSpace(msg) ? $"⚔ 群體掛機 [{scopeLabel} → {destDesc}] 已派發" : msg, 5.5);
            AddAlertEvent("info", "群體掛機", scopeLabel, string.IsNullOrWhiteSpace(msg) ? $"前往 {destDesc}" : msg);
        }
        else
        {
            ShowToast($"⚠ {FormatMonitorApiFailure(statusCode, root, "群體掛機派發失敗")}", 5.5);
        }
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
        var tmStr = Fmt.UnixMsLocal(ev.At, "HH:mm:ss", DateTime.Now.ToString("HH:mm:ss"));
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

    private static string FormatTreasureItemLabel(TreasureAlertItem d)
    {
        var bless = d.Bless == 0 ? "[祝]" : (d.Bless == 2 ? "[詛]" : "");
        var en = d.En > 0 ? $"+{d.En} " : "";
        var cnt = d.Count > 1 ? $" ×{d.Count}" : "";
        return $"{bless}{en}{d.ItemName}{cnt}";
    }

    private void NotifyNewTreasureDrop(TreasureAlertItem drop)
    {
        var who = string.IsNullOrWhiteSpace(drop.CharName) ? drop.TabId : drop.CharName;
        var itemLbl = FormatTreasureItemLabel(drop);
        var mapSeg = !string.IsNullOrWhiteSpace(drop.MapName)
            ? $" @ {drop.MapName}"
            : (drop.MapId.HasValue ? $" @ 地圖{drop.MapId.Value}" : "");
        ShowToast($"💎 寶物警報！[{who}] 打到【{itemLbl}】{mapSeg}", 9.0);
        AddAlertEvent("ok", "💎 寶物警報", who, $"打到【{itemLbl}】{mapSeg}");
        var now = DateTime.UtcNow;
        if ((now - _lastTreasureChimeUtc).TotalSeconds >= 3.0)
        {
            _lastTreasureChimeUtc = now;
            try { SystemSounds.Asterisk.Play(); } catch { }
        }
    }

    private void HandleTreasureDropLive(TreasureAlertItem drop)
    {
        _treasureAlerts.Items ??= new List<TreasureAlertItem>();
        if (!_treasureAlerts.Items.Any(x => x != null && x.Id == drop.Id))
        {
            _treasureAlerts.Items.Insert(0, drop);
            if (_treasureAlerts.Items.Count > 30) _treasureAlerts.Items.RemoveRange(30, _treasureAlerts.Items.Count - 30);
        }
        _treasureAlerts.UnackedCount = _treasureAlerts.Items.Count(x => x != null && !x.Acked);
        _treasureAlerts.TotalCount = _treasureAlerts.Items.Count;
        _treasureHydrated = true;
        var isNew = !string.IsNullOrEmpty(drop.Id) && drop.Id != _lastTreasureTopId;
        if (!string.IsNullOrEmpty(drop.Id)) _lastTreasureTopId = drop.Id;
        RefreshTreasureBar(force: true);
        if (isNew) NotifyNewTreasureDrop(drop);
    }

    private void RefreshTreasureBar(bool force = false)
    {
        if (TreasureAlertBar == null || TreasureAlertText == null) return;
        var unacked = (_treasureAlerts.Items ?? new List<TreasureAlertItem>())
            .Where(x => x != null && !x.Acked)
            .ToList();
        var sig = string.Join("|", unacked.Select(x => $"{x.Id}:{x.Count}")) + "::" + (_treasureListOpen ? "1" : "0");
        if (!force && sig == _treasureBarSig) return;
        _treasureBarSig = sig;

        if (unacked.Count == 0)
        {
            _topTreasureItem = null;
            _treasureListOpen = false;
            TreasureAlertBar.Visibility = Visibility.Collapsed;
            if (TreasureListScroller != null) TreasureListScroller.Visibility = Visibility.Collapsed;
            TreasureListPanel?.Children.Clear();
            return;
        }

        var top = unacked[0];
        _topTreasureItem = top;
        var srv = string.IsNullOrWhiteSpace(top.Server) ? "" : $"[{top.Server.ToUpperInvariant()}] ";
        var hostTag = !string.IsNullOrWhiteSpace(top.HostLabel) && top.HostLabel != "本機" && !(top.CharName ?? "").StartsWith("[☁")
            ? $"[{top.HostLabel}] " : "";
        var who = string.IsNullOrWhiteSpace(top.CharName) ? top.TabId : top.CharName;
        var mapSeg = !string.IsNullOrWhiteSpace(top.MapName)
            ? $" · 📍 {top.MapName}"
            : (top.MapId.HasValue ? $" · 📍 地圖{top.MapId.Value}" : "");
        var tmStr = Fmt.UnixMsLocal(top.At, "HH:mm:ss", DateTime.Now.ToString("HH:mm:ss"));
        var txt = $"{srv}{hostTag}{who} 打到【{FormatTreasureItemLabel(top)}】{mapSeg} · {tmStr}";
        TreasureAlertText.Text = txt;
        TreasureAlertText.ToolTip = txt;
        var kws = _treasureAlerts.Keywords;
        if (kws != null && kws.Count > 0)
            TreasureAlertBar.ToolTip = $"監控稀有寶物 ({kws.Count} 項 + 祝武/祝防/傲塔傳送符)：\n{string.Join("、", kws)}";
        TreasureAlertBar.Visibility = Visibility.Visible;

        if (TreasureExpandBtn != null)
        {
            if (unacked.Count > 1)
            {
                TreasureExpandBtn.Visibility = Visibility.Visible;
                TreasureExpandBtn.Content = _treasureListOpen ? $"收合 ({unacked.Count}) ▴" : $"+{unacked.Count - 1} 筆 ▾";
            }
            else
            {
                TreasureExpandBtn.Visibility = Visibility.Collapsed;
                _treasureListOpen = false;
            }
        }

        if (TreasureListScroller != null && TreasureListPanel != null)
        {
            TreasureListPanel.Children.Clear();
            if (_treasureListOpen && unacked.Count > 1)
            {
                foreach (var it in unacked)
                {
                    var rowBorder = new Border
                    {
                        Background = Fmt.BrushOf("#2A1804"),
                        BorderBrush = Fmt.BrushOf("#92600E"),
                        BorderThickness = new Thickness(1),
                        CornerRadius = new CornerRadius(6),
                        Padding = new Thickness(8, 3, 8, 3),
                        Margin = new Thickness(0, 0, 0, 3)
                    };
                    var dp = new DockPanel { LastChildFill = true };
                    var btnRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
                    DockPanel.SetDock(btnRow, Dock.Right);

                    var itemCopy = it;
                    var bLoc = new Button
                    {
                        Content = "定位",
                        Style = (Style)FindResource("PrimaryBtn"),
                        Padding = new Thickness(7, 1, 7, 1),
                        FontSize = 10.5,
                        Margin = new Thickness(6, 0, 4, 0)
                    };
                    bLoc.Click += (_, _) => LocateTreasureItem(itemCopy);

                    var bAck = new Button
                    {
                        Content = "✕",
                        Style = (Style)FindResource("DarkBtn"),
                        Padding = new Thickness(6, 1, 6, 1),
                        FontSize = 10.5,
                        ToolTip = "關閉此筆寶物警報"
                    };
                    bAck.Click += async (_, _) => await SafeUiAsync(() => AckTreasureAlertsAsync(itemCopy.Id), "關閉寶物警報");

                    btnRow.Children.Add(bLoc);
                    btnRow.Children.Add(bAck);
                    dp.Children.Add(btnRow);

                    var iSrv = string.IsNullOrWhiteSpace(it.Server) ? "" : $"[{it.Server.ToUpperInvariant()}] ";
                    var iWho = string.IsNullOrWhiteSpace(it.CharName) ? it.TabId : it.CharName;
                    var iMap = !string.IsNullOrWhiteSpace(it.MapName) ? $" · {it.MapName}" : (it.MapId.HasValue ? $" · 地圖{it.MapId.Value}" : "");
                    var iTm = Fmt.UnixMsLocal(it.At, "HH:mm:ss", "");
                    dp.Children.Add(new TextBlock
                    {
                        Text = $"{(string.IsNullOrEmpty(iTm) ? "" : iTm + " · ")}{iSrv}{iWho} 打到【{FormatTreasureItemLabel(it)}】{iMap}",
                        Foreground = Fmt.BrushOf("#FEF3C7"),
                        FontSize = 11.5,
                        VerticalAlignment = VerticalAlignment.Center,
                        TextTrimming = TextTrimming.CharacterEllipsis
                    });

                    rowBorder.Child = dp;
                    TreasureListPanel.Children.Add(rowBorder);
                }
                TreasureListScroller.Visibility = Visibility.Visible;
            }
            else
            {
                TreasureListScroller.Visibility = Visibility.Collapsed;
            }
        }
    }

    private void LocateTreasureItem(TreasureAlertItem? item)
    {
        if (item == null) return;
        if (MainTabs != null && OverviewTabItem != null && !ReferenceEquals(MainTabs.SelectedItem, OverviewTabItem))
            MainTabs.SelectedItem = OverviewTabItem;
        SelectSingleMoveAllMember(new MonitorMoveAllMemberItem
        {
            TabId = item.TabId,
            CharKey = item.CharKey,
            CharName = item.CharName
        });
    }

    private async Task AckTreasureAlertsAsync(string id = "")
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return; }
        var body = string.IsNullOrWhiteSpace(id) ? new Dictionary<string, object?>() : new Dictionary<string, object?> { ["id"] = id };
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/treasure/ack", body);
        try
        {
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
            if (doc.RootElement.TryGetProperty("treasureAlerts", out var taEl) && taEl.ValueKind == JsonValueKind.Object)
            {
                var parsed = JsonSerializer.Deserialize<MonitorTreasureAlertsState>(taEl.GetRawText(), JsonOpts);
                if (parsed != null) _treasureAlerts = parsed;
            }
        }
        catch { }
        if (string.IsNullOrWhiteSpace(id) || _treasureAlerts.UnackedCount == 0) _treasureListOpen = false;
        RefreshTreasureBar(force: true);
        ShowToast(string.IsNullOrWhiteSpace(id) ? "✓ 已確認關閉寶物警報橫條" : "✓ 已關閉該筆寶物警報", 2.8);
    }

    private void TreasureExpandBtn_Click(object sender, RoutedEventArgs e)
    {
        _treasureListOpen = !_treasureListOpen;
        RefreshTreasureBar(force: true);
    }

    private void TreasureLocateBtn_Click(object sender, RoutedEventArgs e) => LocateTreasureItem(_topTreasureItem);

    private async void TreasureAckBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => AckTreasureAlertsAsync(""), "關閉寶物警報");

    private void GfPresetCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!IsLoaded) return;
        if (GfPresetCombo.SelectedItem is not GroupHuntPresetOption opt || opt.Kind == "manual") return;
        if (opt.MapId.HasValue) GfMapBox.Text = opt.MapId.Value.ToString();
        if (opt.ToiFloor > 0 || opt.IsAntPortal || opt.IsOumPortal)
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
        if (GfPresetCombo != null && GhPresetCombo.SelectedItem is GroupHuntPresetOption ghSel &&
            GfPresetCombo.ItemsSource is IEnumerable<GroupHuntPresetOption> gfOpts)
        {
            var matched = gfOpts.FirstOrDefault(o => string.Equals(o.Key, ghSel.Key, StringComparison.Ordinal))
                          ?? gfOpts.FirstOrDefault(o => o.Kind == "manual");
            if (matched != null) GfPresetCombo.SelectedItem = matched;
        }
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
            var url = $"http://127.0.0.1:{_port}/api/monitor/visible-accounts";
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
        var syncOn = GhApplyNativeAutoCheck?.IsChecked == true;
        var hasPatch = _savedGroupNativeAutoPatch != null;
        if (GhApplyNativeAutoCheck != null)
        {
            GhApplyNativeAutoCheck.ToolTip = hasPatch
                ? "已載入群體內建 AUTO 配置（出發移動時將一併同步給目標帳號）"
                : "尚未設定群體內建 AUTO 配置（請先至「⚙ 內建AUTO」分頁儲存配置）";
        }
        if (QuickNativeAutoSettingsHeaderBtn != null)
        {
            QuickNativeAutoSettingsHeaderBtn.Content = syncOn ? "⚙ 內建AUTO · 同步" : "⚙ 內建AUTO設置";
            QuickNativeAutoSettingsHeaderBtn.ToolTip = syncOn
                ? "切換至獨立「⚙ 內建AUTO」分頁 (Alt+N)｜目前「出發同步內建AUTO」已啟用"
                : "切換至獨立「⚙ 內建AUTO」設置中心，檢視全艦隊即時參數並批次同步 (Alt+N)";
        }
        NativeAutoTabEditor?.SetDepartSyncChecked(syncOn);
    }

    private void OpenGroupAutoSettingsBtn_Click(object sender, RoutedEventArgs e) =>
        OpenNativeAutoTab(null);

    private async Task<List<GroupAutoPresetItem>?> SaveOrDeleteAutoPresetAsync(string action, string name, Dictionary<string, object?>? settings)
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) return null;
        try
        {
            var url = $"http://127.0.0.1:{_port}/api/monitor/auto-presets";
            var json = JsonSerializer.Serialize(new { action, name, settings });
            using var content = new StringContent(json, Encoding.UTF8, "application/json");
            using var req = new HttpRequestMessage(HttpMethod.Post, url) { Content = content };
            req.Headers.Add("X-Edison-Token", _token);
            using var resp = await _http.SendAsync(req, _cts.Token);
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
            "relaxed" => "🌿舒緩擬人",
            "stealth" => "🥷深度防偵測",
            "natural" => "🧑標準擬人",
            _ => res.HumanProfile
        };
        var span = res.StaggerSpanMs >= 1000 ? $"{res.StaggerSpanMs / 1000.0:0.0}s" : $"{res.StaggerSpanMs}ms";
        return $" · {lbl} 跨距 {span}";
    }

    private bool _syncingAutoReviveUi;
    private bool _autoReviveEnabled = true;

    private void SyncAutoReviveUi(MonitorAutoReviveState? st)
    {
        if (st != null) _autoReviveEnabled = st.Enabled;
        if (AutoReviveCheck != null)
        {
            _syncingAutoReviveUi = true;
            try
            {
                if (AutoReviveCheck.IsChecked != _autoReviveEnabled) AutoReviveCheck.IsChecked = _autoReviveEnabled;
            }
            finally { _syncingAutoReviveUi = false; }
        }
        if (ReviveDeadBtn != null)
        {
            int deadCnt = _latestChars.Count(c => c.IsEffectivelyDead);
            ReviveDeadBtn.Content = deadCnt > 0 ? $"💫 一鍵復活 ({deadCnt})" : "💫 一鍵復活";
        }
    }

    private void SyncHitReturnUi()
    {
        if (HitReturnEnableCheck == null) return;
        var st = _hitReturn ?? new MonitorHitReturnState();
        _syncingHitReturnUi = true;
        try
        {
            if (HitReturnEnableCheck.IsChecked != st.Enabled) HitReturnEnableCheck.IsChecked = st.Enabled;
            if (HitReturnMaxBox != null && !HitReturnMaxBox.IsFocused) HitReturnMaxBox.Text = Math.Max(1, st.MaxHits).ToString();
            if (HitReturnDelayBox != null && !HitReturnDelayBox.IsFocused) HitReturnDelayBox.Text = Math.Max(2, st.DelaySec).ToString();
            if (HitReturnDeathCheck != null && HitReturnDeathCheck.IsChecked != st.CountDeath) HitReturnDeathCheck.IsChecked = st.CountDeath;
            if (HitReturnWinCombo != null && !HitReturnWinCombo.IsDropDownOpen)
            {
                var wTag = st.WindowMin.ToString();
                for (int i = 0; i < HitReturnWinCombo.Items.Count; i++)
                {
                    if (HitReturnWinCombo.Items[i] is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), wTag, StringComparison.Ordinal))
                    {
                        if (HitReturnWinCombo.SelectedIndex != i) HitReturnWinCombo.SelectedIndex = i;
                        break;
                    }
                }
            }
        }
        finally { _syncingHitReturnUi = false; }

        if (HitReturnBar != null)
            HitReturnBar.BorderBrush = Fmt.BrushOf(st.StoppedCount > 0 ? "#F43F5E" : (st.Enabled ? "#2A9D74" : "#1F5E48"));
        if (HitReturnStatusText != null && HitReturnStatusBadge != null)
        {
            if (!st.Enabled)
            {
                HitReturnStatusText.Text = "🛡 未啟用";
                HitReturnStatusText.Foreground = Fmt.BrushOf("#9FB4D1");
                HitReturnStatusBadge.Background = Fmt.BrushOf("#12263F");
                HitReturnStatusBadge.BorderBrush = Fmt.BrushOf("#2A4D75");
            }
            else if (st.StoppedCount > 0)
            {
                var names = st.StoppedNames != null && st.StoppedNames.Count > 0 ? $"（{string.Join("、", st.StoppedNames.Take(3))}）" : "";
                HitReturnStatusText.Text = $"🛑 超限停掛 {st.StoppedCount} 隻{names} · 回掛 {st.TotalReturns} 次";
                HitReturnStatusText.Foreground = Fmt.BrushOf("#FECDD3");
                HitReturnStatusBadge.Background = Fmt.BrushOf("#5C1424");
                HitReturnStatusBadge.BorderBrush = Fmt.BrushOf("#F43F5E");
            }
            else if (st.ReturningCount > 0)
            {
                HitReturnStatusText.Text = $"🏃 回掛中 {st.ReturningCount} 隻 · 守衛 {st.WatchingCount} 隻 · 累計回掛 {st.TotalReturns} 次";
                HitReturnStatusText.Foreground = Fmt.BrushOf("#FDE68A");
                HitReturnStatusBadge.Background = Fmt.BrushOf("#4A310B");
                HitReturnStatusBadge.BorderBrush = Fmt.BrushOf("#F59E0B");
            }
            else
            {
                HitReturnStatusText.Text = $"🛡 守衛 {st.WatchingCount} 隻 · 超過 {Math.Max(1, st.MaxHits)} 次停掛 · 累計回掛 {st.TotalReturns} 次";
                HitReturnStatusText.Foreground = Fmt.BrushOf("#6EE7B7");
                HitReturnStatusBadge.Background = Fmt.BrushOf("#0F3D2E");
                HitReturnStatusBadge.BorderBrush = Fmt.BrushOf("#34D399");
            }
        }
    }

    private async Task PushHitReturnConfigAsync()
    {
        if (_syncingHitReturnUi || !IsLoaded) return;
        int maxHits = int.TryParse(HitReturnMaxBox?.Text?.Trim(), out var mh) ? Math.Clamp(mh, 1, 20) : 3;
        int delaySec = int.TryParse(HitReturnDelayBox?.Text?.Trim(), out var ds) ? Math.Clamp(ds, 2, 180) : 8;
        int winMin = int.TryParse((HitReturnWinCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var wm) ? Math.Clamp(wm, 0, 720) : 60;
        var body = new Dictionary<string, object?>
        {
            ["action"] = "config",
            ["enabled"] = HitReturnEnableCheck?.IsChecked == true,
            ["maxHits"] = maxHits,
            ["delaySec"] = delaySec,
            ["windowMin"] = winMin,
            ["countDeath"] = HitReturnDeathCheck?.IsChecked != false
        };
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/hit-return", body);
        ApplyHitReturnResponse(txt, "🛡 已更新被打飛自動回掛設定");
    }

    private void ApplyHitReturnResponse(string txt, string fallbackToast)
    {
        try
        {
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
            var root = doc.RootElement;
            if (root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True)
            {
                if (root.TryGetProperty("hitReturn", out var hrEl) && hrEl.ValueKind == JsonValueKind.Object)
                {
                    var parsed = JsonSerializer.Deserialize<MonitorHitReturnState>(hrEl.GetRawText(), JsonOpts);
                    if (parsed != null) { _hitReturn = parsed; SyncHitReturnUi(); }
                }
                var msg = root.TryGetProperty("msg", out var mEl) ? mEl.GetString() : null;
                ShowToast(string.IsNullOrWhiteSpace(msg) ? fallbackToast : msg, 4.5);
            }
        }
        catch { }
    }

    private void SyncSustainedModeUi()
    {
        if (SusModeOffBtn == null) return;
        var st = _sustainedMode ?? new MonitorSustainedModeState();
        var mode = string.IsNullOrWhiteSpace(st.Mode) ? "off" : st.Mode;
        _syncingSustainedUi = true;
        try
        {
            if (SusMaxReturnsBox != null && !SusMaxReturnsBox.IsFocused)
                SusMaxReturnsBox.Text = Math.Max(1, st.MaxReturns).ToString();
        }
        finally { _syncingSustainedUi = false; }

        void StyleSusBtn(Button? b, bool on, string bg, string bd, string fg)
        {
            if (b == null) return;
            b.Background = Fmt.BrushOf(on ? bg : "#101520");
            b.BorderBrush = Fmt.BrushOf(on ? bd : "#1D2434");
            b.Foreground = Fmt.BrushOf(on ? fg : "#8B99B2");
            b.FontWeight = on ? FontWeights.Bold : FontWeights.SemiBold;
        }
        StyleSusBtn(SusModeOffBtn, mode == "off", "#1A2232", "#475569", "#E2E8F0");
        StyleSusBtn(SusModeMoveBtn, mode == "move-all", "#0E2633", "#38BDF8", "#E0F2FE");
        StyleSusBtn(SusModeHuntBtn, mode == "group-hunt", "#0D2924", "#2DD4BF", "#CCFBF1");
        StyleSusBtn(SusModeFollowBtn, mode == "follow-char", "#211636", "#A78BFA", "#EDE9FE");

        if (SustainedModeBar != null)
        {
            SustainedModeBar.BorderBrush = Fmt.BrushOf(
                st.RestingCount > 0 ? "#F43F5E"
                : (st.ReturningCount > 0 ? "#F59E0B"
                : (st.Active ? "#2DD4BF" : "#232D42")));
            if (st.Active)
            {
                SustainedModeBar.Visibility = Visibility.Visible;
                if (SusToggleBtn != null && SusToggleBtn.IsChecked != true) SusToggleBtn.IsChecked = true;
            }
            if (SusToggleBtn != null)
                SusToggleBtn.Content = st.Active ? $"🔄 持續({st.WatchingCount})" : "🔄 持續";
        }
        if (SusStatusBadge != null && SusStatusText != null)
        {
            if (!st.Active)
            {
                SusStatusText.Text = "⏸ 未啟用";
                SusStatusText.Foreground = Fmt.BrushOf("#8B99B2");
                SusStatusBadge.Background = Fmt.BrushOf("#111724");
                SusStatusBadge.BorderBrush = Fmt.BrushOf("#232D42");
                SusStatusBadge.ToolTip = "模式持續未啟用。點選「前往座標 / 原地掛機 / 全體跟隨」任一模式即持續運作，角色偏離自動回點，超過 3 次自動休息。";
            }
            else if (st.RestingCount > 0)
            {
                var rNames = st.RestingNames != null && st.RestingNames.Count > 0 ? $"({string.Join("、", st.RestingNames.Take(2))})" : "";
                SusStatusText.Text = $"💤 休息{st.RestingCount}{rNames} · 監{st.WatchingCount} · 回{st.ReturningCount}";
                SusStatusText.Foreground = Fmt.BrushOf("#FECDD3");
                SusStatusBadge.Background = Fmt.BrushOf("#2C1018");
                SusStatusBadge.BorderBrush = Fmt.BrushOf("#F43F5E");
            }
            else if (st.ReturningCount > 0)
            {
                SusStatusText.Text = $"🔄 回點中 {st.ReturningCount} · 監控 {st.WatchingCount}";
                SusStatusText.Foreground = Fmt.BrushOf("#FDE68A");
                SusStatusBadge.Background = Fmt.BrushOf("#261B0B");
                SusStatusBadge.BorderBrush = Fmt.BrushOf("#F59E0B");
            }
            else
            {
                SusStatusText.Text = $"● 監控 {st.WatchingCount} 隻 · 回點 {st.TotalReturns}";
                SusStatusText.Foreground = Fmt.BrushOf("#6EE7B7");
                SusStatusBadge.Background = Fmt.BrushOf("#0C241E");
                SusStatusBadge.BorderBrush = Fmt.BrushOf("#10B981");
            }
            if (st.Active)
            {
                var lines = new List<string> { st.StatusText };
                if (st.Members != null && st.Members.Count > 0)
                {
                    foreach (var m in st.Members.Where(x => x.Stage != "watching" || x.ReturnCount > 0).Take(10))
                    {
                        var icon = m.Stage == "resting" ? "💤休息" : (m.Stage == "returning" ? "🔄回點中" : (m.Stage == "waiting-return" ? "⏳待回點" : "●監控"));
                        var rsn = !string.IsNullOrEmpty(m.RestReason) ? m.RestReason : m.LastDriftReason;
                        lines.Add($"• {m.CharName}：{icon} ({m.ReturnCount}/{Math.Max(1, m.MaxReturns)}){(string.IsNullOrEmpty(rsn) ? "" : " · " + rsn)}");
                    }
                }
                SusStatusBadge.ToolTip = string.Join("\n", lines);
            }
        }
        if (SusWakeBtn != null)
        {
            var showWake = st.Active && (st.RestingCount > 0 || st.TotalReturns > 0);
            SusWakeBtn.Visibility = showWake ? Visibility.Visible : Visibility.Collapsed;
            if (showWake)
                SusWakeBtn.Content = st.RestingCount > 0 ? $"↺ 喚醒({st.RestingCount})" : "↺ 重置";
        }
    }

    private void ApplySustainedModeResponse(string txt, string fallbackToast)
    {
        try
        {
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
            var root = doc.RootElement;
            if (root.TryGetProperty("sustainedMode", out var smEl) && smEl.ValueKind == JsonValueKind.Object)
            {
                var parsed = JsonSerializer.Deserialize<MonitorSustainedModeState>(smEl.GetRawText(), JsonOpts);
                if (parsed != null) { _sustainedMode = parsed; SyncSustainedModeUi(); }
            }
            var msg = root.TryGetProperty("msg", out var mEl) ? mEl.GetString() : null;
            ShowToast(string.IsNullOrWhiteSpace(msg) ? fallbackToast : msg, 4.5);
        }
        catch { }
    }

    private async void SusModeBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not Button btn || btn.Tag is not string mode) return;
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return; }
        int maxRet = int.TryParse(SusMaxReturnsBox?.Text?.Trim(), out var mr) ? Math.Clamp(mr, 1, 20) : 3;

        if (mode == "off")
        {
            var (_, txtOff) = await PostMonitorJsonAsync("/api/monitor/sustained-mode", new { action = "stop" });
            ApplySustainedModeResponse(txtOff, "⏸ 已關閉模式持續");
            return;
        }

        if (!ResolveBulkTargets(out var scope, out _, out var restricted, out _)) return;
        var targets = restricted ? (string[])scope : null;
        var skipPk = SkipPkToggle?.IsChecked != false;

        if (mode == "move-all")
        {
            var opt = MaDestCombo?.SelectedItem as MoveAllDestOption;
            int? mapId = int.TryParse(MaMapBox?.Text?.Trim(), out var mv) ? mv : opt?.MapId;
            int? x = int.TryParse(MaXBox?.Text?.Trim(), out var xv) && xv > 0 ? xv : opt?.X;
            int? y = int.TryParse(MaYBox?.Text?.Trim(), out var yv) && yv > 0 ? yv : opt?.Y;
            var autoTag = (MaAutoModeCombo?.SelectedItem as ComboBoxItem)?.Tag as string;
            var autoMode = (autoTag == "game" || autoTag == "edison") ? autoTag : "game";
            var spotName = !string.IsNullOrWhiteSpace(opt?.SpotName) ? opt!.SpotName : _maLastPickedMapName;
            var body = new Dictionary<string, object?>
            {
                ["action"] = "start",
                ["mode"] = "move-all",
                ["maxReturns"] = maxRet,
                ["skipPk"] = skipPk,
                ["autoMode"] = autoMode,
                ["mapId"] = mapId,
                ["x"] = x,
                ["y"] = y,
                ["teleportId"] = opt?.TeleportId ?? 0,
                ["toiFloor"] = opt?.ToiFloor ?? 0,
                ["spotName"] = spotName,
                ["targets"] = targets
            };
            var (_, txt) = await PostMonitorJsonAsync("/api/monitor/sustained-mode", body);
            ApplySustainedModeResponse(txt, "🔄 已啟動持續【全體前往】");
        }
        else if (mode == "group-hunt")
        {
            var autoTag = (MaAutoModeCombo?.SelectedItem as ComboBoxItem)?.Tag as string;
            var autoMode = (autoTag == "edison") ? "edison" : "game";
            var body = new Dictionary<string, object?>
            {
                ["action"] = "start",
                ["mode"] = "group-hunt",
                ["maxReturns"] = maxRet,
                ["skipPk"] = skipPk,
                ["autoMode"] = autoMode,
                ["targets"] = targets
            };
            var (_, txt) = await PostMonitorJsonAsync("/api/monitor/sustained-mode", body);
            ApplySustainedModeResponse(txt, "🔄 已啟動持續【群體掛機(原地)】");
        }
        else if (mode == "follow-char")
        {
            var fcOpt = FcTargetCombo?.SelectedItem as FollowCharTargetOption;
            var fcMode = (FcModeCombo?.SelectedItem as ComboBoxItem)?.Tag as string ?? "assist";
            var distStr = (FcDistCombo?.SelectedItem as ComboBoxItem)?.Tag as string ?? "2";
            var fDist = int.TryParse(distStr, out var dv) ? Math.Clamp(dv, 1, 6) : 2;
            var crossMap = FcCrossMapCheck?.IsChecked != false;
            var body = new Dictionary<string, object?>
            {
                ["action"] = "start",
                ["mode"] = "follow-char",
                ["maxReturns"] = maxRet,
                ["skipPk"] = skipPk,
                ["targetTabId"] = fcOpt?.TabId ?? "",
                ["targetCharKey"] = fcOpt?.CharKey ?? "",
                ["followMode"] = fcMode,
                ["followDist"] = fDist,
                ["crossMap"] = crossMap,
                ["targets"] = targets
            };
            var (_, txt) = await PostMonitorJsonAsync("/api/monitor/sustained-mode", body);
            ApplySustainedModeResponse(txt, "🔄 已啟動持續【全體跟隨】");
        }
    }, "切換模式持續");

    private async void SusMaxReturnsBox_LostFocus(object sender, RoutedEventArgs e)
    {
        if (_syncingSustainedUi || !IsLoaded) return;
        await SafeUiAsync(async () =>
        {
            int maxRet = int.TryParse(SusMaxReturnsBox?.Text?.Trim(), out var mr) ? Math.Clamp(mr, 1, 20) : 3;
            var (_, txt) = await PostMonitorJsonAsync("/api/monitor/sustained-mode", new { action = "config", maxReturns = maxRet });
            ApplySustainedModeResponse(txt, $"⚙ 已設定偏離回點上限：{maxRet} 次");
        }, "更新持續模式上限");
    }

    private async void SusWakeBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var scope, out _, out var restricted, out _)) return;
        var targets = restricted ? (string[])scope : null;
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/sustained-mode", new { action = "reset", targets });
        ApplySustainedModeResponse(txt, "↺ 已重置偏離次數並喚醒休息角色");
    }, "喚醒休息角色");

    private async void HitReturnCfg_Changed(object sender, RoutedEventArgs e)
    {
        if (_syncingHitReturnUi || !IsLoaded) return;
        await SafeUiAsync(PushHitReturnConfigAsync, "更新被打飛回掛設定");
    }

    private async void HitReturnBox_LostFocus(object sender, RoutedEventArgs e)
    {
        if (_syncingHitReturnUi || !IsLoaded) return;
        await SafeUiAsync(PushHitReturnConfigAsync, "更新被打飛回掛數值");
    }

    private async void HitReturnWinCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_syncingHitReturnUi || !IsLoaded) return;
        await SafeUiAsync(PushHitReturnConfigAsync, "更新被打飛統計窗");
    }

    private async void HitReturnAnchorBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out _)) return;
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/hit-return", new Dictionary<string, object?>
        {
            ["action"] = "anchor",
            ["targets"] = targets is IEnumerable<string> tArr ? tArr.ToArray() : null
        });
        ApplyHitReturnResponse(txt, "📍 已鎖定目前座標為回掛點");
    }, "鎖定被打飛回掛點");

    private async void HitReturnResetBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out _)) return;
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/hit-return", new Dictionary<string, object?>
        {
            ["action"] = "reset",
            ["resumeStopped"] = true,
            ["targets"] = targets is IEnumerable<string> tArr ? tArr.ToArray() : null
        });
        ApplyHitReturnResponse(txt, "↺ 已重置被打飛次數");
    }, "重置被打飛次數");

    private async void AutoReviveCheck_Changed(object sender, RoutedEventArgs e)
    {
        if (_syncingAutoReviveUi || !IsLoaded) return;
        bool want = AutoReviveCheck?.IsChecked == true;
        if (want == _autoReviveEnabled) return;
        var prev = _autoReviveEnabled;
        _autoReviveEnabled = want;
        void RevertAutoRevive()
        {
            _autoReviveEnabled = prev;
            _syncingAutoReviveUi = true;
            try { if (AutoReviveCheck != null) AutoReviveCheck.IsChecked = prev; }
            finally { _syncingAutoReviveUi = false; }
        }
        await SafeUiAsync(async () =>
        {
            try
            {
                if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
                if (string.IsNullOrEmpty(_token)) { RevertAutoRevive(); ShowToast("⚠ 本機服務尚未連線"); return; }
                var json = JsonSerializer.Serialize(new { enabled = want, delaySec = 3, resumeMoveAll = true, maxRetries = 3 });
                using var resp = await AuthedPostAsync(_http, "/api/monitor/auto-revive", json, _cts.Token);
                if (resp.IsSuccessStatusCode)
                {
                    ShowToast(want
                        ? "💫 已開啟「全域自動復活」：角色死亡將自動復活，全體前往途中陣亡也會自動復活續跑！"
                        : "⏸ 已關閉「全域自動復活」（仍可隨時按「💫 一鍵復活」手動復活）", 4.5);
                }
                else
                {
                    RevertAutoRevive();
                    ShowToast($"⚠ 更新自動復活設定失敗（HTTP {(int)resp.StatusCode}）", 4);
                }
            }
            catch
            {
                RevertAutoRevive();
                throw;
            }
        }, "切換自動復活");
    }

    private async void ReviveDeadBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!ResolveBulkTargets(out var targets, out _, out _, out var scopeLabel)) return;
        var scopeSet = targets is IEnumerable<string> tList ? new HashSet<string>(tList, StringComparer.Ordinal) : null;
        var deadTabs = _latestChars
            .Where(c => c.IsEffectivelyDead && !string.IsNullOrWhiteSpace(c.TabId)
                && (scopeSet == null || scopeSet.Contains(c.TabId) || scopeSet.Contains(KeyOf(c))))
            .Select(c => c.TabId)
            .Distinct()
            .ToList();
        var usedLabel = scopeLabel;
        if (deadTabs.Count == 0 && scopeSet != null && OnlyCheckedToggle?.IsChecked != true)
        {
            deadTabs = _latestChars
                .Where(c => c.IsEffectivelyDead && !string.IsNullOrWhiteSpace(c.TabId))
                .Select(c => c.TabId)
                .Distinct()
                .ToList();
            if (deadTabs.Count > 0) usedLabel = "全部顯示角色";
        }
        if (deadTabs.Count == 0)
        {
            ShowToast($"✨【{scopeLabel}】目前沒有死亡中的角色", 3.5);
            return;
        }
        var res = await SendServerControlAsync("revive-char", deadTabs, skipPk: false, staggerMs: 0, payload: new { resumeMoveAll = _autoReviveEnabled });
        if (res is { Ok: true, DispatchedCount: > 0 })
        {
            var spanTxt = res.MaxDelayMs > 0 ? $"（擬人錯峰 {res.MinDelayMs / 1000.0:0.1}~{res.MaxDelayMs / 1000.0:0.1}s）" : "";
            ShowToast($"💫 已向【{usedLabel}】{res.DispatchedCount} 位死亡角色送出復活回城指令（含自動重試）{spanTxt}", 5);
        }
        else ShowToast($"⚠ 復活下發失敗：{res?.Error ?? "請確認分頁已連線並升級腳本"}", 4.5);
    }, "一鍵復活死亡角色");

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
        object targets;
        string scopeLabel;
        var syncPace = action == "squad-human-profile";
        if (syncPace)
        {
            var tabs = ResolvePaceTabs();
            if (tabs.Length == 0)
            {
                ShowToast("未派送。請選擇可操作的在線角色，PK、死亡及重連中會略過。", 5);
                return;
            }
            targets = tabs;
            scopeLabel = $"符合條件 {tabs.Length} 隻";
        }
        else
        {
            if (!ResolveBulkTargets(out _, out var matched, out _, out scopeLabel)) return;
            targets = TargetTabs(matched);
        }
        var res = await SendServerControlAsync(action, targets, syncPace || (action == "reload" && SkipPkToggle.IsChecked == true), 0, payload);
        var rErr = FormatRemoteErrorsSuffix(res);
        var spanTxt = FormatHumanSpanSuffix(res);
        if (res == null || !res.Ok) ShowToast($"⚠ [{scopeLabel}] {label}失敗：{res?.Error ?? "本機服務未連線"}{rErr}", 5);
        else if (res.DispatchedCount > 0) ShowToast($"⚡ [{scopeLabel}] {label}：已送出 {res.DispatchedCount} 隻{spanTxt}" + (res.FallbackCount > 0 ? $"（另有 {res.FallbackCount} 隻舊版需升級）" : "") + rErr, 5);
        else ShowToast($"⚠ [{scopeLabel}] 未派送　略過 PK {res.SkippedPkCount}　需重整 {res.FallbackCount}{rErr}", 5);
    }

    private void SyncHumanHealthBadgeUi(MonitorHumanProfileState? hp)
    {
        if (HumanHealthBadge == null || HumanHealthText == null) return;
        if (hp == null || string.IsNullOrWhiteSpace(hp.Profile))
        {
            HumanHealthBadge.Visibility = Visibility.Collapsed;
            return;
        }
        HumanHealthBadge.Visibility = Visibility.Visible;
        var sc = hp.Score;
        var unknown = Math.Max(0, hp.OnlineCount - hp.SyncedCount - hp.MismatchedCount);
        var txt = hp.Profile == "off" ? "擬人 · 主控關閉" : "擬人";
        if (hp.OnlineCount > 0) txt += $" · 同步 {hp.SyncedCount}/{hp.OnlineCount}";
        else txt += " · 待回報";
        if (hp.BreakingNow > 0) txt += $" · ☕{hp.BreakingNow}";
        HumanHealthText.Text = txt;

        if (sc < 50)
        {
            HumanHealthBadge.Background = Fmt.BrushOf("#3A1420");
            HumanHealthBadge.BorderBrush = Fmt.BrushOf("#9B2C43");
            HumanHealthText.Foreground = Fmt.BrushOf("#FF9BA6");
        }
        else if (hp.MismatchedCount > 0 || sc < 80)
        {
            HumanHealthBadge.Background = Fmt.BrushOf("#342310");
            HumanHealthBadge.BorderBrush = Fmt.BrushOf("#8A5920");
            HumanHealthText.Foreground = Fmt.BrushOf("#FFD093");
        }
        else
        {
            HumanHealthBadge.Background = Fmt.BrushOf("#0F342D");
            HumanHealthBadge.BorderBrush = Fmt.BrushOf("#267963");
            HumanHealthText.Foreground = Fmt.BrushOf("#7EF7D4");
        }

        var misDetail = hp.MismatchedCount > 0
            ? $"（{hp.MismatchedCount} 隻不同步  {string.Join("、", hp.MismatchedNames ?? new List<string>())}）"
            : hp.OnlineCount == 0 ? "（尚無在線分頁）" : unknown == 0 ? "（全部一致）" : "";
        if (unknown > 0) misDetail += $"  {unknown} 隻待回報";
        var ipDetail = hp.SameIpGapMs > 0
            ? $"{hp.SameIpGapMs}ms（偵測 {hp.SharedIpGroups} 組共用 IP）"
            : "已關閉";
        var brkDetail = hp.BreakingNow > 0
            ? $"累計 {hp.TotalBreaks} 次 · 目前 {hp.BreakingNow} 隻微歇中"
            : $"累計 {hp.TotalBreaks} 次";
        var pol = hp.Policy ?? new MonitorHumanPolicy();
        var aud = hp.Audit ?? new MonitorHumanAudit();
        HumanHealthBadge.ToolTip = string.Join("\n", new[]
        {
            $"目前模式：{hp.Label}（健康評分 {sc}/100）",
            $"分頁節奏同步：{hp.SyncedCount} / {hp.OnlineCount} {misDetail}",
            $"主控加強引擎：自動校正={(pol.AutoSyncClients ? "開" : "關")} · 同IP防撞={(pol.StrictSameIp ? "開" : "關")} · 防疊點={(pol.AntiStackCoords ? $"開({pol.AntiStackRadius}格)" : "關")} · 背景擬人={(pol.HumanizeAutoLoops ? "開" : "關")}",
            $"帳號人格速率分布：{hp.PersonaMin:0.00}× ~ {hp.PersonaMax:0.00}× · 時段漂移 {(hp.CircadianMult > 0 ? hp.CircadianMult : 1.0):0.00}×",
            $"同出口 IP 防撞間隔：{ipDetail}",
            $"即時稽核：派發 {aud.TotalDispatches} · IP防撞 {aud.IpCollisionsAvoided} · 防疊點 {aud.AntiStackApplied} · 自動校正 {aud.AutoSyncedTabs} · 微歇 {brkDetail}",
            "點擊開啟「擬人操作與動作協調」"
        });
    }

    private HumanSettingsWindow? _paceWindow;
    private long _nextPaceRefresh;

    private string[] ResolvePaceTabs()
    {
        if (!ResolveBulkTargets(out _, out var matched, out _, out _)) return Array.Empty<string>();
        return matched.Where(c => c.Online && c.InWorld && !c.Stale && !c.Reconnecting &&
                    !c.IsEffectivelyDead && !c.PkEnabled && c.ControlCapable && !c.BasicOnly &&
                    !string.IsNullOrWhiteSpace(c.TabId))
            .Select(c => c.TabId).Distinct(StringComparer.Ordinal).ToArray();
    }

    private void HumanHealthBadge_Click(object sender, System.Windows.Input.MouseButtonEventArgs e)
    {
        var win = new HumanSettingsWindow(
            _humanProfileState,
            async (profile, policy, syncClients) =>
            {
                if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
                if (string.IsNullOrEmpty(_token)) return (null, "本機服務尚未連線。");
                var syncTargets = syncClients ? ResolvePaceTabs() : Array.Empty<string>();
                // An empty array means "all" to the sync service. Stop before saving, too.
                if (syncClients && syncTargets.Length == 0)
                    return (null, "未儲存或派送。請選擇可操作的在線角色，PK、死亡及重連中會略過。");
                var json = JsonSerializer.Serialize(new { profile, policy, syncClients, targets = syncTargets, skipPk = true });
                using var resp = await AuthedPostAsync(_http, "/api/monitor/human-profile", json, _cts.Token);
                var txt = await resp.Content.ReadAsStringAsync(_cts.Token);
                using var doc = JsonDocument.Parse(txt);
                if (!doc.RootElement.TryGetProperty("ok", out var okEl) || okEl.ValueKind != JsonValueKind.True)
                    return (null, "服務未確認儲存，請檢查連線與策略。");
                MonitorHumanProfileState? updated = null;
                if (doc.RootElement.TryGetProperty("humanProfile", out var hpEl))
                    updated = JsonSerializer.Deserialize<MonitorHumanProfileState>(hpEl.GetRawText());
                if (updated != null)
                {
                    _humanProfile = updated.Profile;
                    _humanProfileState = updated;
                    SyncHumanProfileComboUi(_humanProfile);
                    SyncHumanHealthBadgeUi(_humanProfileState);
                }
                var lbl = profile switch { "fast" => "⚡ 緊急快速", "relaxed" => "🌿 舒緩擬人", "stealth" => "🥷 深度防偵測", "off" => "🔓 關閉錯峰", _ => "🧑 標準擬人" };
                var receipt = syncClients && doc.RootElement.TryGetProperty("syncResult", out var sync)
                    ? sync.Deserialize<MonitorControlResult>() : null;
                var outcome = !syncClients ? "已儲存主控策略，未立即派送。" :
                    receipt == null ? "主控策略已儲存，分頁派送尚未確認。" :
                    $"已儲存，送出 {receipt.DispatchedCount}/{syncTargets.Length} 隻，請核對分頁回報。" +
                    (receipt.RemoteErrors?.Count > 0 ? $" 遠端錯誤 {receipt.RemoteErrors.Count} 筆。" : "");
                ShowToast($"{lbl} · {outcome}", 4.5);
                return (updated, outcome);
            },
            async () =>
            {
                if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
                if (string.IsNullOrEmpty(_token)) return false;
                using var resp = await AuthedPostAsync(_http, "/api/monitor/human-profile/reset-audit", "{}", _cts.Token);
                return resp.IsSuccessStatusCode;
            })
        {
            Owner = this
        };
        _paceWindow = win;
        try { win.ShowDialog(); }
        finally { _paceWindow = null; }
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
            var json = JsonSerializer.Serialize(new { profile = p });
            using var resp = await AuthedPostAsync(_http, "/api/monitor/human-profile", json, _cts.Token);
            var txt = await resp.Content.ReadAsStringAsync(_cts.Token);
            using var doc = JsonDocument.Parse(txt);
            if (doc.RootElement.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True)
            {
                _humanProfile = p;
                var lbl = p switch { "fast" => "⚡ 緊急快速", "relaxed" => "🌿 舒緩擬人", "stealth" => "🥷 深度防偵測", "off" => "🔓 關閉錯峰", _ => "🧑 標準擬人" };
                ShowToast($"🧠 全域跨機擬人節奏已切換為：{lbl}（桌面／網頁主控台共享）", 4.5);
            }
            else ShowToast("⚠ 切換全域擬人節奏失敗", 4.5);
        }, "切換擬人節奏");
    }

    private async void SyncSquadHumanBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var p = (HumanProfileCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? _humanProfile;
        var lbl = p switch { "fast" => "⚡緊急快速", "relaxed" => "🌿舒緩擬人", "stealth" => "🥷深度防偵測", "off" => "🔓關閉錯峰", _ => "🧑標準擬人" };
        var on = p != "off";
        var pol = _humanProfileState?.Policy ?? new MonitorHumanPolicy();
        await RunBulkActionAsync("squad-human-profile", $"同步組隊擬人節奏 [{lbl}]", new
        {
            profile = p,
            humanAutoBreakOn = on && pol.HumanAutoBreakOn,
            humanThresholdDriftOn = on && pol.HumanThresholdDriftOn,
            humanPostKillJitterOn = on && pol.HumanPostKillJitterOn,
            squadHumanCombatOn = on && pol.HumanCombatOn,
            squadHumanFormationOn = on && pol.HumanFormationOn,
            squadHumanInertiaOn = on,
            squadHumanRealismOn = on
        });
    }, "同步組隊擬人");

    private void SyncAutoPartyUi()
    {
        if (ApLeaderCombo == null || ApEnabledToggle == null) return;
        _syncingAutoPartyUi = true;
        try
        {
            var opts = new List<AutoPartyLeaderOption>
            {
                new() { Key = "auto", Display = "👑 自動偵測（多服／多頻道分隊）" }
            };
            var sorted = _latestChars
                .OrderBy(c => c.SquadRole == "leader" ? 0 : (c.PartyIsLeader ? 1 : 2))
                .ThenBy(c => c.Server, StringComparer.OrdinalIgnoreCase)
                .ThenBy(c => c.SquadChannel > 0 ? c.SquadChannel : 99)
                .ThenBy(c => c.CharName, StringComparer.OrdinalIgnoreCase)
                .ToList();
            var seen = new HashSet<string>(StringComparer.Ordinal) { "auto" };
            foreach (var c in sorted)
            {
                var key = string.IsNullOrWhiteSpace(c.CharKey) ? c.TabId : c.CharKey;
                if (string.IsNullOrWhiteSpace(key) || !seen.Add(key)) continue;
                var srv = string.IsNullOrWhiteSpace(c.Server) ? "S2" : c.Server.ToUpperInvariant();
                var chTag = (!string.IsNullOrWhiteSpace(c.SquadRole) && c.SquadRole != "off" && c.SquadChannel > 0) ? $"·C{c.SquadChannel}" : "";
                var ptStr = c.InParty ? $"隊伍 {Math.Max(1, c.PartyCount)}/8" : (c.Online ? "單人" : "離線");
                var roleIco = c.SquadRole == "leader" ? "👑 " : "";
                opts.Add(new AutoPartyLeaderOption { Key = key, Display = $"[{srv}{chTag}] {roleIco}{c.CharName} ({ptStr})" });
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
                var activeList = (ApLeaderCombo.ItemsSource as IEnumerable<AutoPartyLeaderOption>) ?? opts;
                var match = activeList.FirstOrDefault(o => string.Equals(o.Key, curKey, StringComparison.Ordinal))
                    ?? activeList.FirstOrDefault();
                if (match != null && !Equals(ApLeaderCombo.SelectedItem, match))
                    ApLeaderCombo.SelectedItem = match;
            }

            if (ApEnabledToggle.IsChecked != _autoParty.Enabled) ApEnabledToggle.IsChecked = _autoParty.Enabled;
            ApEnabledToggle.Content = _autoParty.Enabled ? "🟢 自動找隊長組隊：開" : "🤝 沒組隊自動找隊長";
            if (ApPreferRecruitCheck != null && ApPreferRecruitCheck.IsChecked != _autoParty.PreferRecruit)
                ApPreferRecruitCheck.IsChecked = _autoParty.PreferRecruit;
            if (ApAutoCloseRecruitCheck != null && ApAutoCloseRecruitCheck.IsChecked != _autoParty.AutoCloseRecruit)
                ApAutoCloseRecruitCheck.IsChecked = _autoParty.AutoCloseRecruit;
            if (ApResumeAutoCheck != null && ApResumeAutoCheck.IsChecked != _autoParty.ResumeAutoAfterJoin)
                ApResumeAutoCheck.IsChecked = _autoParty.ResumeAutoAfterJoin;

            if (ApStatusText != null)
            {
                var stTxt = string.IsNullOrWhiteSpace(_autoParty.StatusText) ? (_autoParty.Enabled ? "🟢 監控中" : "⏸ 未啟用") : _autoParty.StatusText;
                ApStatusText.Text = stTxt;
                if (ApStatusBadge != null)
                {
                    ApStatusBadge.ToolTip = string.IsNullOrWhiteSpace(_autoParty.LastNote) ? stTxt : _autoParty.LastNote;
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
        var json = JsonSerializer.Serialize(payload);
        using var resp = await AuthedPostAsync(_http, "/api/monitor/auto-party", json, _cts.Token);
        var txt = await resp.Content.ReadAsStringAsync(_cts.Token);
        JsonDocument doc;
        try
        {
            doc = JsonDocument.Parse(txt);
        }
        catch (JsonException)
        {
            ShowToast($"⚠ 自動組隊回應異常 (HTTP {(int)resp.StatusCode})", 4.5);
            return null;
        }
        try
        {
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
        catch
        {
            doc.Dispose();
            throw;
        }
    }

    private object BuildAutoPartySavePayload(string action, List<string>? targets = null)
    {
        var leaderKey = (ApLeaderCombo?.SelectedItem as AutoPartyLeaderOption)?.Key ?? _autoParty.LeaderCharKey ?? "auto";
        var enabled = ApEnabledToggle?.IsChecked == true;
        var preferRecruit = ApPreferRecruitCheck?.IsChecked != false;
        var autoCloseRecruit = ApAutoCloseRecruitCheck?.IsChecked != false;
        var resumeAuto = ApResumeAutoCheck?.IsChecked != false;
        if (targets != null && targets.Count > 0)
            return new { action, enabled, leaderCharKey = leaderKey, preferRecruit, autoCloseRecruit, resumeAutoAfterJoin = resumeAuto, targets };
        return new { action, enabled, leaderCharKey = leaderKey, preferRecruit, autoCloseRecruit, resumeAutoAfterJoin = resumeAuto };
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
        if (!ResolveBulkTargets(out var scope, out _, out var restricted, out _)) return;
        var targetIds = restricted ? ((string[])scope).ToList() : null;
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

    // =========================================================================
    // Tab 2: 🤖 AI Control (Codex / Claude Shim Multi-Account Orchestrator)
    // =========================================================================

    private string SelectedAiProvider() =>
        ((AiProviderCombo?.SelectedItem as ComboBoxItem)?.Tag as string) == "claude" ? "claude" : "codex";

    private string SelectedAiMode() =>
        ((AiModeCombo?.SelectedItem as ComboBoxItem)?.Tag as string) == "http" ? "http" : "cli";

    private static void SelectComboByTag(ComboBox? cb, string tag)
    {
        if (cb == null) return;
        foreach (var item in cb.Items)
        {
            if (item is ComboBoxItem cbi && string.Equals(cbi.Tag as string, tag, StringComparison.OrdinalIgnoreCase))
            {
                cb.SelectedItem = cbi;
                return;
            }
        }
    }

    private void SyncAiModelBoxFromState()
    {
        if (_aiState?.Config == null || AiModelBox == null) return;
        var prov = SelectedAiProvider();
        var mode = SelectedAiMode();
        var pCfg = prov == "claude" ? _aiState.Config.Claude : _aiState.Config.Codex;
        _syncingAiUi = true;
        try
        {
            if (mode == "http")
            {
                var boxTxt = (prov == "claude" ? AiClaudeHttpModelBox?.Text : AiCodexHttpModelBox?.Text) ?? "";
                AiModelBox.Text = !string.IsNullOrEmpty(boxTxt) ? boxTxt : (pCfg.HttpModel ?? "");
            }
            else
            {
                AiModelBox.Text = pCfg.Model ?? "";
            }
        }
        finally { _syncingAiUi = false; }
    }

    private void AiModelBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (_syncingAiUi || !IsLoaded || AiModelBox == null) return;
        if (SelectedAiMode() != "http") return;
        var target = SelectedAiProvider() == "claude" ? AiClaudeHttpModelBox : AiCodexHttpModelBox;
        if (target == null || target.Text == AiModelBox.Text) return;
        _syncingAiUi = true;
        try { target.Text = AiModelBox.Text; }
        finally { _syncingAiUi = false; }
    }

    private void AiHttpModelBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (_syncingAiUi || !IsLoaded || AiModelBox == null) return;
        if (SelectedAiMode() != "http") return;
        var prov = SelectedAiProvider();
        var isMatch = (ReferenceEquals(sender, AiCodexHttpModelBox) && prov == "codex")
            || (ReferenceEquals(sender, AiClaudeHttpModelBox) && prov == "claude");
        if (!isMatch || sender is not TextBox tb || AiModelBox.Text == tb.Text) return;
        _syncingAiUi = true;
        try { AiModelBox.Text = tb.Text; }
        finally { _syncingAiUi = false; }
    }

    private void UpdateAiStatusBadge()
    {
        if (AiStatusText == null || AiStatusBadge == null) return;
        var busy = _aiBusy || (_aiSnapBrief?.Busy == true) || (_aiState?.Busy == true);
        var activeChars = _latestChars.Count(c => !string.IsNullOrEmpty(c.AiExecStage));
        var prov = SelectedAiProvider();
        var mode = SelectedAiMode();
        var shim = prov == "claude" ? _aiState?.Shims?.Claude : _aiState?.Shims?.Codex;
        if (busy)
        {
            AiStatusText.Text = "🧠 AI 思考解析中…";
            AiStatusText.Foreground = Fmt.BrushOf("#FFD59A");
            AiStatusBadge.Background = Fmt.BrushOf("#382210");
            AiStatusBadge.BorderBrush = Fmt.BrushOf("#FB923C");
        }
        else if (activeChars > 0)
        {
            AiStatusText.Text = $"🤖 執行中 ({activeChars} 隻)";
            AiStatusText.Foreground = Fmt.BrushOf("#EEDBFF");
            AiStatusBadge.Background = Fmt.BrushOf("#2D1B46");
            AiStatusBadge.BorderBrush = Fmt.BrushOf("#A855F7");
        }
        else if (mode == "http")
        {
            AiStatusText.Text = $"🌐 {(prov == "claude" ? "Claude" : "Codex")} HTTP 就緒";
            AiStatusText.Foreground = Fmt.BrushOf("#7FF7EA");
            AiStatusBadge.Background = Fmt.BrushOf("#0F3A3A");
            AiStatusBadge.BorderBrush = Fmt.BrushOf("#3EE0CF");
        }
        else if (shim != null)
        {
            if (shim.CliAvailable)
            {
                AiStatusText.Text = $"✅ {(prov == "claude" ? "Claude" : "Codex")} CLI 就緒";
                AiStatusText.Foreground = Fmt.BrushOf("#7FF7EA");
                AiStatusBadge.Background = Fmt.BrushOf("#0F3A3A");
                AiStatusBadge.BorderBrush = Fmt.BrushOf("#3EE0CF");
                AiStatusBadge.ToolTip = shim.CliResolvedPath;
            }
            else
            {
                AiStatusText.Text = $"⚠ 未偵測到 {prov} CLI（可切 HTTP Shim）";
                AiStatusText.Foreground = Fmt.BrushOf("#FFD59A");
                AiStatusBadge.Background = Fmt.BrushOf("#382210");
                AiStatusBadge.BorderBrush = Fmt.BrushOf("#FB923C");
            }
        }
        else
        {
            AiStatusText.Text = "⚡ 待命中";
            AiStatusText.Foreground = Fmt.BrushOf("#94D2FF");
            AiStatusBadge.Background = Fmt.BrushOf("#17243D");
            AiStatusBadge.BorderBrush = Fmt.BrushOf("#35517C");
        }
    }

    private void SetAiButtonsBusy(bool busy)
    {
        _aiBusy = busy;
        if (AiSendBtn != null) AiSendBtn.IsEnabled = !busy;
        if (AiPreviewBtn != null) AiPreviewBtn.IsEnabled = !busy;
        if (AiTestBtn != null) AiTestBtn.IsEnabled = !busy;
        if (AiExecPreviewBtn != null) AiExecPreviewBtn.IsEnabled = !busy;
        if (AiRetryBtn != null) AiRetryBtn.IsEnabled = !busy;
        if (AiSendBtn != null && busy) AiSendBtn.Content = "🧠 解析中…";
        UpdateAiStatusBadge();
        if (!busy) UpdateSelectionScopeUi();
    }

    private MonitorAiConfig ReadAiConfigFromUi()
    {
        var prov = SelectedAiProvider();
        var mode = SelectedAiMode();
        var quickModel = (AiModelBox?.Text ?? "").Trim();
        var baseCodex = _aiState?.Config?.Codex ?? new MonitorAiProviderConfig();
        var baseClaude = _aiState?.Config?.Claude ?? new MonitorAiProviderConfig();
        var maxUnit = long.TryParse((AiMaxUnitBox?.Text ?? "").Trim(), out var mu) ? Math.Max(0, mu) : 500000;
        var maxTot = long.TryParse((AiMaxTotalBox?.Text ?? "").Trim(), out var mt) ? Math.Max(0, mt) : 3000000;
        var stag = int.TryParse((AiStaggerBox?.Text ?? "").Trim(), out var sg) ? Math.Clamp(sg, 0, 5000) : 650;
        var tmo = int.TryParse((AiTimeoutBox?.Text ?? "").Trim(), out var to) ? Math.Clamp(to, 15, 240) : 90;
        return new MonitorAiConfig
        {
            Provider = prov,
            AutoExecute = AiAutoExecCheck?.IsChecked != false,
            UseFastPath = AiFastPathCheck?.IsChecked != false,
            FallbackProviderOnError = AiAutoFailoverCheck?.IsChecked != false,
            AutoHealRetry = AiAutoHealCheck?.IsChecked != false,
            ConfirmHighRisk = AiConfirmHighRiskCheck?.IsChecked != false,
            MaxUnitPrice = maxUnit,
            MaxTotalSpend = maxTot,
            StaggerMs = stag,
            TimeoutSec = tmo,
            Codex = new MonitorAiProviderConfig
            {
                Mode = prov == "codex" ? mode : (baseCodex.Mode ?? "cli"),
                CliPath = (AiCodexCliBox?.Text ?? "").Trim(),
                Model = (prov == "codex" && mode == "cli") ? quickModel : (baseCodex.Model ?? ""),
                HttpUrl = (AiCodexUrlBox?.Text ?? "").Trim(),
                HttpApiKey = SanitizeMaskedApiKey(AiCodexKeyBox?.Password),
                HttpModel = (prov == "codex" && mode == "http") ? quickModel : (AiCodexHttpModelBox?.Text ?? "").Trim()
            },
            Claude = new MonitorAiProviderConfig
            {
                Mode = prov == "claude" ? mode : (baseClaude.Mode ?? "cli"),
                CliPath = (AiClaudeCliBox?.Text ?? "").Trim(),
                Model = (prov == "claude" && mode == "cli") ? quickModel : (baseClaude.Model ?? ""),
                HttpUrl = (AiClaudeUrlBox?.Text ?? "").Trim(),
                HttpApiKey = SanitizeMaskedApiKey(AiClaudeKeyBox?.Password),
                HttpModel = (prov == "claude" && mode == "http") ? quickModel : (AiClaudeHttpModelBox?.Text ?? "").Trim()
            }
        };
    }

    private static string SanitizeMaskedApiKey(string? raw)
    {
        var s = (raw ?? "").Trim();
        if (string.IsNullOrEmpty(s) || s.Contains('•') || s.Contains("•••")) return "";
        return s;
    }

    private void HydrateAiUi(MonitorAiStatusResponse st, bool force = false)
    {
        _aiState = st;
        var c = st.Config;
        if (AiCodexCliBadge != null)
        {
            var cx = st.Shims?.Codex;
            AiCodexCliBadge.Text = cx?.CliAvailable == true ? $"✅ {Path.GetFileName(cx.CliResolvedPath)}" : "⚪ 未偵測本機 CLI";
        }
        if (AiClaudeCliBadge != null)
        {
            var cl = st.Shims?.Claude;
            AiClaudeCliBadge.Text = cl?.CliAvailable == true ? $"✅ {Path.GetFileName(cl.CliResolvedPath)}" : "⚪ 未偵測本機 CLI";
        }

        if (c != null && (!_aiConfigHydrated || force))
        {
            _aiConfigHydrated = true;
            _syncingAiUi = true;
            try
            {
                var prov = c.Provider == "claude" ? "claude" : "codex";
                SelectComboByTag(AiProviderCombo, prov);
                var pCfg = prov == "claude" ? c.Claude : c.Codex;
                SelectComboByTag(AiModeCombo, pCfg.Mode == "http" ? "http" : "cli");
                if (AiAutoExecCheck != null) AiAutoExecCheck.IsChecked = c.AutoExecute;
                if (AiFastPathCheck != null) AiFastPathCheck.IsChecked = c.UseFastPath;
                if (AiAutoFailoverCheck != null) AiAutoFailoverCheck.IsChecked = c.FallbackProviderOnError;
                if (AiAutoHealCheck != null) AiAutoHealCheck.IsChecked = c.AutoHealRetry;
                if (AiConfirmHighRiskCheck != null) AiConfirmHighRiskCheck.IsChecked = c.ConfirmHighRisk;
                if (AiCodexCliBox != null) AiCodexCliBox.Text = c.Codex.CliPath ?? "";
                if (AiCodexUrlBox != null) AiCodexUrlBox.Text = c.Codex.HttpUrl ?? "";
                if (AiCodexHttpModelBox != null) AiCodexHttpModelBox.Text = c.Codex.HttpModel ?? "";
                if (AiCodexKeyBox != null)
                {
                    AiCodexKeyBox.Password = "";
                    AiCodexKeyBox.ToolTip = !string.IsNullOrEmpty(c.Codex.HttpApiKey)
                        ? "已儲存加密 API Key（留空保持不變，輸入新 Key 即覆寫）"
                        : "輸入新 API Key（選填）";
                }
                if (AiClaudeCliBox != null) AiClaudeCliBox.Text = c.Claude.CliPath ?? "";
                if (AiClaudeUrlBox != null) AiClaudeUrlBox.Text = c.Claude.HttpUrl ?? "";
                if (AiClaudeHttpModelBox != null) AiClaudeHttpModelBox.Text = c.Claude.HttpModel ?? "";
                if (AiClaudeKeyBox != null)
                {
                    AiClaudeKeyBox.Password = "";
                    AiClaudeKeyBox.ToolTip = !string.IsNullOrEmpty(c.Claude.HttpApiKey)
                        ? "已儲存加密 API Key（留空保持不變，輸入新 Key 即覆寫）"
                        : "輸入新 API Key（選填）";
                }
                if (AiMaxUnitBox != null) AiMaxUnitBox.Text = c.MaxUnitPrice.ToString();
                if (AiMaxTotalBox != null) AiMaxTotalBox.Text = c.MaxTotalSpend.ToString();
                if (AiStaggerBox != null) AiStaggerBox.Text = c.StaggerMs.ToString();
                if (AiTimeoutBox != null) AiTimeoutBox.Text = c.TimeoutSec.ToString();
                if (AiModelBox != null) AiModelBox.Text = pCfg.Mode == "http" ? (pCfg.HttpModel ?? "") : (pCfg.Model ?? "");
            }
            finally { _syncingAiUi = false; }
        }

        UpdateAiStatusBadge();
        RenderAiRunsUi();
        RenderAiVaultAndAdvisor();
        RenderAiAutopilotAndMemory();
        SyncAiLivePoll();
    }

    private DateTime _lastAiAutoRefreshAt = DateTime.MinValue;
    private int _aiPromptHistIdx = -1;

    private void UpdateHeaderAiPill(MonitorAiControlBrief b)
    {
        if (AiHeaderStatusBtn == null) return;
        var parts = new List<string>();
        if (b.Busy) parts.Add("🧠思考");
        else if (b.ActiveCount > 0) parts.Add($"🤖跑{b.ActiveCount}");
        else if (b.AutopilotEnabled) parts.Add(b.AutopilotDryRun ? "👁托管模擬" : "🟢托管ON");
        else parts.Add("🤖 AI");
        if (b.HealthScore > 0) parts.Add($"{b.HealthScore}分");
        if (b.AdvisorCount > 0) parts.Add($"✦{b.AdvisorCount}");
        AiHeaderStatusBtn.Content = string.Join(" · ", parts);
        AiHeaderStatusBtn.ToolTip = $"艦隊健康 {b.HealthScore}分 ({b.HealthGrade}) · 體檢建議 {b.AdvisorCount} 項 · 全自動托管：{(b.AutopilotEnabled ? (b.AutopilotDryRun ? "模擬巡檢" : "已啟動") : "關閉")}（點擊直達 AI 控制 Alt+A）";
    }

    private void AiHeaderStatusBtn_Click(object sender, RoutedEventArgs e)
    {
        if (AiControlTabItem == null) return;
        MainTabs.SelectedItem = AiControlTabItem;
        _ = LoadAiStatusAsync(forceHydrate: false, bypassCooldown: true);
        Dispatcher.BeginInvoke(() => AiPromptBox?.Focus());
    }

    private void RenderAiAutopilotAndMemory()
    {
        var met = _aiState?.Metrics;
        if (met != null && AiMetricsText != null)
        {
            var costStr = met.TotalSpentGold > 0 ? $" ｜ 💰-{Fmt.Compact(met.TotalSpentGold)}" : "";
            var healStr = met.AutoRetryRuns > 0 ? $" ｜ ✦自癒{met.AutoRetryRuns}" : "";
            var apStr = met.AutopilotTriggers > 0 ? $" ｜ 🤖托管{met.AutopilotTriggers}" : "";
            AiMetricsText.Text = met.TotalRuns > 0
                ? $"📊 {met.TotalRuns}次 ｜ 成功率 {met.SuccessRatePct}% ｜ ⚡0ms秒判 {met.FastPathPct}%{costStr}{healStr}{apStr}"
                : "📊 尚無歷史統計";
        }
        var qa = _aiState?.QuickAnalysis;
        if (qa != null && AiHealthBadge != null && AiHealthText != null)
        {
            var sc = qa.HealthScore;
            AiHealthText.Text = $"{(sc >= 85 ? "💚" : (sc >= 65 ? "🟡" : "🔴"))} 艦隊健康 {sc}分 ({qa.Grade})";
            AiHealthText.Foreground = sc >= 85 ? Fmt.BrushOf("#86EFAC") : (sc >= 65 ? Fmt.BrushOf("#FDE68A") : Fmt.BrushOf("#FDA4AF"));
            AiHealthBadge.Background = sc >= 85 ? Fmt.BrushOf("#0D2C26") : (sc >= 65 ? Fmt.BrushOf("#36260E") : Fmt.BrushOf("#3B121D"));
            AiHealthBadge.BorderBrush = sc >= 85 ? Fmt.BrushOf("#22C55E") : (sc >= 65 ? Fmt.BrushOf("#F59E0B") : Fmt.BrushOf("#F43F5E"));
            AiHealthBadge.ToolTip = qa.Answer;
        }

        var ap = _aiState?.Autopilot;
        if (ap != null)
        {
            _syncingAiUi = true;
            try
            {
                if (AiApMasterBtn != null)
                {
                    AiApMasterBtn.Content = ap.Enabled
                        ? (ap.DryRun ? "🤖 全自動托管：模擬巡檢中" : "🟢 全自動托管：已啟動")
                        : "🤖 全自動托管：已關閉";
                    AiApMasterBtn.Background = ap.Enabled
                        ? (ap.DryRun ? Fmt.BrushOf("#4A3510") : Fmt.BrushOf("#0F3D2E"))
                        : Fmt.BrushOf("#1A2640");
                    AiApMasterBtn.BorderBrush = ap.Enabled
                        ? (ap.DryRun ? Fmt.BrushOf("#F59E0B") : Fmt.BrushOf("#22C55E"))
                        : Fmt.BrushOf("#334E82");
                }
                if (AiAutopilotBorder != null)
                {
                    AiAutopilotBorder.BorderBrush = ap.Enabled ? Fmt.BrushOf("#22C55E") : Fmt.BrushOf("#334E82");
                }
                if (AiApDryRunCheck != null) AiApDryRunCheck.IsChecked = ap.DryRun;
                var rules = ap.Rules ?? new Dictionary<string, bool>();
                void SetRule(CheckBox? cb, string key, bool defVal) { if (cb != null) cb.IsChecked = rules.TryGetValue(key, out var v) ? v : defVal; }
                SetRule(AiApRuleDead, "dead", true);
                SetRule(AiApRuleIdleWild, "idleWild", true);
                SetRule(AiApRuleSupply, "lowSupply", true);
                SetRule(AiApRuleFullBag, "fullBag", true);
                SetRule(AiApRuleArrow, "lowArrow", true);
                SetRule(AiApRuleGem, "lowGem", true);
                SetRule(AiApRulePet, "petHungry", true);
                SetRule(AiApRuleZeroEff, "zeroEfficiency", false);
                SetRule(AiApRuleBooks, "bagBooks", false);
                SetRule(AiApRuleLowGold, "lowGold", false);
                SetRule(AiApRuleOffline, "offlineLogin", false);
                SetRule(AiApRuleHotUpd, "outdatedHotUpdate", false);
                if (AiApCooldownBox != null && !AiApCooldownBox.IsKeyboardFocusWithin) AiApCooldownBox.Text = Math.Clamp(ap.CooldownMin, 2, 120).ToString();
                if (AiApHourlyBox != null && !AiApHourlyBox.IsKeyboardFocusWithin) AiApHourlyBox.Text = Math.Clamp(ap.MaxActionsPerHour, 2, 60).ToString();
                if (AiApHourlyUsedText != null) AiApHourlyUsedText.Text = $"本時 {ap.HourlyUsed}/{Math.Max(2, ap.MaxActionsPerHour)}";
            }
            finally { _syncingAiUi = false; }

            var logs = ap.RecentActions ?? new List<MonitorAiAutopilotAction>();
            if (AiApLogToggleBtn != null) AiApLogToggleBtn.Content = $"📜 決策紀錄 ({logs.Count})";
            if (AiApLogList != null)
            {
                AiApLogList.ItemsSource = logs.Take(25).Select(a =>
                {
                    var tm = Fmt.UnixMsLocal(a.At, "HH:mm:ss", "--:--:--");
                    return new AiAutopilotLogVm
                    {
                        TimeText = tm,
                        SummaryText = $"{a.Icon} {(a.DryRun ? "[模擬] " : "")}{a.Title} ({a.Count})",
                        DetailText = a.Detail,
                        BorderBrush = a.DryRun ? Fmt.BrushOf("#F59E0B") : (a.Ok ? Fmt.BrushOf("#22C55E") : Fmt.BrushOf("#F43F5E"))
                    };
                }).ToList();
            }
        }

        var mems = _aiState?.Memory ?? new List<MonitorAiMemoryRule>();
        if (AiMemCountText != null) AiMemCountText.Text = $"{mems.Count(m => m.Enabled)}/{mems.Count} 條";
        if (AiMemoryList != null)
        {
            AiMemoryList.ItemsSource = mems.Select(m => new AiMemoryVm
            {
                Id = m.Id,
                DisplayText = $"{(m.Enabled ? "🧠" : "⏸")} {m.Text}",
                ToggleLabel = m.Enabled ? "⏸" : "▶",
                TextBrush = m.Enabled ? Fmt.BrushOf("#E8F2FF") : Fmt.BrushOf("#7D95B8")
            }).ToList();
        }
    }

    private void RenderAiAnalysisReport(MonitorAiAnalysisReport? rep)
    {
        if (AiAnalysisBorder == null) return;
        if (rep == null) { AiAnalysisBorder.Visibility = Visibility.Collapsed; return; }
        AiAnalysisBorder.Visibility = Visibility.Visible;
        if (AiAnalysisHeadlineText != null) AiAnalysisHeadlineText.Text = $"📊 {rep.Headline}";
        if (AiAnalysisAnswerText != null) AiAnalysisAnswerText.Text = rep.Answer;
        if (AiAnalysisLlmBox != null)
        {
            if (rep.LlmAdvice != null)
            {
                AiAnalysisLlmBox.Visibility = Visibility.Visible;
                var lm = rep.LlmAdvice.Llm;
                if (AiAnalysisLlmHeaderText != null)
                    AiAnalysisLlmHeaderText.Text = $"🧠 大模型戰略顧問" + (lm != null ? $" [{lm.Via} · {lm.LatencyMs / 1000.0:0.0}s]" : "");
                var priLines = (rep.LlmAdvice.Priorities ?? new List<string>()).Select((p, idx) => $"{idx + 1}. {p}");
                if (AiAnalysisLlmBodyText != null)
                    AiAnalysisLlmBodyText.Text = rep.LlmAdvice.StrategicVerdict + (priLines.Any() ? ("\n" + string.Join("\n", priLines)) : "");
                if (AiAnalysisLlmCmdsList != null)
                    AiAnalysisLlmCmdsList.ItemsSource = rep.LlmAdvice.SuggestedCommands ?? new List<MonitorAiLlmSuggestedCmd>();
            }
            else
            {
                AiAnalysisLlmBox.Visibility = Visibility.Collapsed;
            }
        }
        if (AiAnalysisSectionsList != null)
        {
            AiAnalysisSectionsList.ItemsSource = (rep.Sections ?? new List<MonitorAiAnalysisSection>()).Select(s => new AiAnalysisSectionVm
            {
                Header = $"{s.Icon} {s.Title}",
                BodyText = string.Join("\n", s.Lines ?? new List<string>()),
                CardBg = s.Tone == "danger" ? Fmt.BrushOf("#2B111B") : (s.Tone == "warn" ? Fmt.BrushOf("#2C1E0E") : (s.Tone == "ok" ? Fmt.BrushOf("#0C2621") : Fmt.BrushOf("#10213D"))),
                CardBorder = s.Tone == "danger" ? Fmt.BrushOf("#F43F5E") : (s.Tone == "warn" ? Fmt.BrushOf("#FB923C") : (s.Tone == "ok" ? Fmt.BrushOf("#22C55E") : Fmt.BrushOf("#38BDF8"))),
                HeaderBrush = s.Tone == "danger" ? Fmt.BrushOf("#FECDD3") : (s.Tone == "warn" ? Fmt.BrushOf("#FED7AA") : (s.Tone == "ok" ? Fmt.BrushOf("#86EFAC") : Fmt.BrushOf("#BAE6FD")))
            }).ToList();
        }
        if (AiAnalysisActionsList != null)
        {
            AiAnalysisActionsList.ItemsSource = (rep.Actions ?? new List<MonitorAiAnalysisAction>()).Select(a => new AiAdvisorVm
            {
                Id = a.Id,
                ButtonLabel = a.Label,
                TooltipText = $"影響對象：{a.Detail}（點擊立即派發 0ms 修復處方）",
                Bg = a.Severity == "danger" ? Fmt.BrushOf("#5F1224") : (a.Severity == "warn" ? Fmt.BrushOf("#522A0E") : Fmt.BrushOf("#102C4A")),
                Border = a.Severity == "danger" ? Fmt.BrushOf("#F43F5E") : (a.Severity == "warn" ? Fmt.BrushOf("#FB923C") : Fmt.BrushOf("#38BDF8")),
                Fg = a.Severity == "danger" ? Fmt.BrushOf("#FECDD3") : (a.Severity == "warn" ? Fmt.BrushOf("#FED7AA") : Fmt.BrushOf("#BAE6FD"))
            }).ToList();
        }
    }

    private void RenderAiVaultAndAdvisor()
    {
        var advs = _aiState?.Advisor ?? new List<MonitorAiAdvisorItem>();
        if (AiAdvisorBorder != null && AiAdvisorList != null)
        {
            if (advs.Count > 0)
            {
                AiAdvisorBorder.Visibility = Visibility.Visible;
                AiAdvisorList.ItemsSource = advs.Select(a => new AiAdvisorVm
                {
                    Id = a.Id,
                    ButtonLabel = $"{a.Icon} {a.Title} → {a.ActionLabel}",
                    TooltipText = $"影響對象：{a.Detail}（點擊立即派發 0ms 修復處方）",
                    Bg = a.Severity == "danger" ? Fmt.BrushOf("#5F1224") : (a.Severity == "warn" ? Fmt.BrushOf("#522A0E") : Fmt.BrushOf("#102C4A")),
                    Border = a.Severity == "danger" ? Fmt.BrushOf("#F43F5E") : (a.Severity == "warn" ? Fmt.BrushOf("#FB923C") : Fmt.BrushOf("#38BDF8")),
                    Fg = a.Severity == "danger" ? Fmt.BrushOf("#FECDD3") : (a.Severity == "warn" ? Fmt.BrushOf("#FED7AA") : Fmt.BrushOf("#BAE6FD"))
                }).ToList();
            }
            else
            {
                AiAdvisorBorder.Visibility = Visibility.Collapsed;
                AiAdvisorList.ItemsSource = null;
            }
        }

        var pbs = _aiState?.Playbooks ?? new List<MonitorAiPlaybookItem>();
        if (AiPbCountText != null) AiPbCountText.Text = $"{pbs.Count} 個劇本";
        var pbVms = pbs.Select(p => new AiPlaybookVm
        {
            Id = p.Id,
            Name = p.Name,
            DisplayTitle = p.Name + (p.RunCount > 0 ? $" (跑{p.RunCount}次)" : ""),
            StepsBrief = $"{(p.Plan?.StepLabels?.Count ?? 0)} 步：{string.Join(" → ", p.Plan?.StepLabels ?? new())}",
            DeleteVisibility = p.Builtin ? Visibility.Collapsed : Visibility.Visible
        }).ToList();
        if (AiPlaybooksList != null) AiPlaybooksList.ItemsSource = pbVms;
        if (AiSchPlaybookCombo != null)
        {
            var prevId = (AiSchPlaybookCombo.SelectedItem as AiPlaybookVm)?.Id;
            AiSchPlaybookCombo.ItemsSource = pbVms;
            var hit = !string.IsNullOrEmpty(prevId) ? pbVms.FirstOrDefault(x => x.Id == prevId) : pbVms.FirstOrDefault();
            if (hit != null) AiSchPlaybookCombo.SelectedItem = hit;
        }

        var schs = _aiState?.Schedules ?? new List<MonitorAiScheduleItem>();
        if (AiSchCountText != null) AiSchCountText.Text = $"{schs.Count(s => s.Enabled)}/{schs.Count} 啟用";
        if (AiSchedulesList != null)
        {
            var nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            AiSchedulesList.ItemsSource = schs.Select(s =>
            {
                var remMin = s.Enabled ? Math.Max(0, (int)Math.Ceiling((s.NextRunAt - nowMs) / 60000.0)) : 0;
                return new AiScheduleVm
                {
                    Id = s.Id,
                    Title = $"{(s.Enabled ? "🟢" : "⏸")} {s.Name}（每 {s.IntervalMin} 分）",
                    SubText = (s.Enabled ? $"下次：約 {remMin} 分後" : "已暫停") + (s.RunCount > 0 ? $" ｜ 已跑 {s.RunCount} 次 · {s.LastResult}" : ""),
                    ToggleLabel = s.Enabled ? "⏸" : "▶"
                };
            }).ToList();
        }
    }

    private DispatcherTimer? _aiLivePollTimer;
    private void SyncAiLivePoll()
    {
        var runs = _aiState?.Runs;
        bool hasActive = _aiBusy || (_aiState?.Busy == true) ||
            (runs != null && runs.Take(3).Any(r => r != null && r.Executed && ((r.Stats?.Running ?? 0) + (r.Stats?.Dispatched ?? 0) > 0)));
        if (hasActive)
        {
            if (_aiLivePollTimer == null)
            {
                _aiLivePollTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(2500) };
                _aiLivePollTimer.Tick += (_, _) => _ = LoadAiStatusAsync(forceHydrate: false, bypassCooldown: false);
            }
            if (!_aiLivePollTimer.IsEnabled) _aiLivePollTimer.Start();
        }
        else if (_aiLivePollTimer != null && _aiLivePollTimer.IsEnabled)
        {
            _aiLivePollTimer.Stop();
        }
    }

    private string _aiCharFilter = "all";
    private string _lastAiRunComboSig = "";

    private void RenderAiRunsUi()
    {
        var runs = _aiState?.Runs ?? new List<MonitorAiRunItem>();
        _syncingAiUi = true;
        try
        {
            if (AiRunCombo != null)
            {
                var opts = runs.Select(r =>
                {
                    var tm = Fmt.UnixMsLocal(r.At, "HH:mm:ss", "--:--:--");
                    var rawIns = r.Instruction ?? "";
                    var ins = rawIns.Length > 28 ? rawIns[..28] + "…" : rawIns;
                    return new AiRunComboOption { RunId = r.RunId, Display = $"{(r.Executed ? "🚀" : "🧠")} {tm} · {ins}" };
                }).ToList();
                var comboSig = string.Join("|", opts.Select(o => o.RunId + "=" + o.Display));
                if (!AiRunCombo.IsDropDownOpen && !string.Equals(comboSig, _lastAiRunComboSig, StringComparison.Ordinal))
                {
                    _lastAiRunComboSig = comboSig;
                    AiRunCombo.ItemsSource = opts;
                }
                if (string.IsNullOrEmpty(_aiSelectedRunId) || !opts.Any(o => o.RunId == _aiSelectedRunId))
                    _aiSelectedRunId = opts.FirstOrDefault()?.RunId ?? "";
                if (!AiRunCombo.IsDropDownOpen)
                {
                    var curList = AiRunCombo.ItemsSource as List<AiRunComboOption> ?? opts;
                    var want = curList.FirstOrDefault(o => o.RunId == _aiSelectedRunId);
                    if (!Equals(AiRunCombo.SelectedItem, want)) AiRunCombo.SelectedItem = want;
                }
            }
        }
        finally { _syncingAiUi = false; }

        var cur = runs.FirstOrDefault(r => r.RunId == _aiSelectedRunId) ?? runs.FirstOrDefault();
        if (cur == null)
        {
            if (AiRunMetaText != null) AiRunMetaText.Text = "尚無執行紀錄，輸入自然語言指令即可開始";
            if (AiGuardrailText != null) AiGuardrailText.Text = "";
            if (AiProgressBadgeText != null) AiProgressBadgeText.Text = "";
            if (AiPlanSummaryText != null) AiPlanSummaryText.Text = "";
            if (AiWarningsBanner != null) AiWarningsBanner.Visibility = Visibility.Collapsed;
            if (AiOverallProgBox != null) AiOverallProgBox.Visibility = Visibility.Collapsed;
            if (AiExecPreviewBtn != null) AiExecPreviewBtn.Visibility = Visibility.Collapsed;
            if (AiRetryBtn != null) AiRetryBtn.Visibility = Visibility.Collapsed;
            if (AiStepsCardsList != null) AiStepsCardsList.ItemsSource = null;
            RefreshAiLiveLog();
            return;
        }

        var latStr = cur.LatencyMs > 0 ? $" · {cur.LatencyMs / 1000.0:0.0}s" : ((cur.Via == "local-fast-path" || cur.Via == "local-compound-fast-path") ? " · ⚡0ms" : "");
        var dispStr = cur.Executed ? $" · 已派發 {cur.Dispatch?.DispatchedCount ?? 0}/{cur.TargetCount} 隻" : " · 待確認下發";
        if (AiRunMetaText != null)
            AiRunMetaText.Text = $"[{cur.Via}{(string.IsNullOrEmpty(cur.Model) ? "" : " / " + cur.Model)}{latStr}]{dispStr}";
        if (AiForceLlmBtn != null)
            AiForceLlmBtn.Visibility = (cur.Via == "local-fast-path" || cur.Via == "local-compound-fast-path") ? Visibility.Visible : Visibility.Collapsed;

        if (AiGuardrailText != null && cur.Plan != null)
        {
            var u = cur.Plan.MaxUnitPrice > 0 ? Fmt.Compact(cur.Plan.MaxUnitPrice) : "不限";
            var tot = cur.Plan.MaxTotalSpend > 0 ? Fmt.Compact(cur.Plan.MaxTotalSpend) : "不限";
            var auditPart = cur.Plan.Audit != null && !string.IsNullOrWhiteSpace(cur.Plan.Audit.SummaryText)
                ? $" ｜ {(cur.Plan.Audit.RiskLevel == "high" ? "🔴" : (cur.Plan.Audit.RiskLevel == "medium" ? "🟡" : "🟢"))} {cur.Plan.Audit.SummaryText}"
                : "";
            AiGuardrailText.Text = $"🛡 單筆上限 {u} / 總上限 {tot}{auditPart}";
        }
        if (AiPlanSummaryText != null) AiPlanSummaryText.Text = "📋 " + (cur.Plan?.Summary ?? "");
        if (AiExecPreviewBtn != null) AiExecPreviewBtn.Visibility = cur.Executed ? Visibility.Collapsed : Visibility.Visible;

        var warns = cur.Plan?.Warnings ?? new List<string>();
        if (AiWarningsBanner != null && AiWarningsText != null)
        {
            if (warns.Count > 0)
            {
                AiWarningsBanner.Visibility = Visibility.Visible;
                AiWarningsText.Text = "⚠ 注意：" + string.Join(" ｜ ", warns);
            }
            else AiWarningsBanner.Visibility = Visibility.Collapsed;
        }
        if (AiStepsCardsList != null)
        {
            var stepVms = new List<AiStepProgressVm>();
            var stepStats = cur.StepStats;
            var labels = cur.Plan?.StepLabels ?? new List<string>();
            var cnt = (stepStats != null && stepStats.Count > 0) ? stepStats.Count : labels.Count;
            for (int i = 0; i < cnt; i++)
            {
                var ss = (stepStats != null && i < stepStats.Count) ? stepStats[i] : null;
                var lbl = !string.IsNullOrWhiteSpace(ss?.Label) ? ss!.Label : (i < labels.Count ? labels[i] : $"步驟 {i + 1}");
                var tot = ss?.TotalChars ?? 0;
                var done = ss?.DoneCount ?? 0;
                var run = ss?.RunningCount ?? 0;
                var fail = (ss?.FailedCount ?? 0) + (ss?.AbortedCount ?? 0);
                var pct = (cur.Executed && tot > 0) ? Math.Clamp(ss!.Pct, 0, 100) : 0;
                var isOk = cur.Executed && tot > 0 && fail == 0 && done >= tot;
                var isWarn = cur.Executed && fail > 0;
                var isRun = cur.Executed && !isWarn && !isOk && run > 0;
                var failTxt = (ss?.FailReasons != null && ss.FailReasons.Count > 0)
                    ? ("⚠ 未完成：" + string.Join(" ｜ ", ss.FailReasons.Select(r => $"{r.Reason} ({r.Count}隻：{string.Join("、", r.Chars ?? new())})")))
                    : "";
                stepVms.Add(new AiStepProgressVm
                {
                    RunId = cur.RunId ?? "",
                    StepIdx = i,
                    Title = $"{i + 1}. {lbl}",
                    RatioText = (cur.Executed && tot > 0) ? $"{done}/{tot} ({pct}%)" : "待執行",
                    RatioBrush = isOk ? Fmt.BrushOf("#86EFAC") : (isWarn ? Fmt.BrushOf("#FDBA74") : (isRun ? Fmt.BrushOf("#E9D5FF") : Fmt.BrushOf("#93C5FD"))),
                    ProgressPct = pct,
                    BarVisibility = (cur.Executed && tot > 0) ? Visibility.Visible : Visibility.Collapsed,
                    BarBrush = isOk ? Fmt.BrushOf("#22C55E") : (isWarn ? (done > 0 ? Fmt.BrushOf("#F59E0B") : Fmt.BrushOf("#EF4444")) : Fmt.BrushOf("#A855F7")),
                    CardBg = isOk ? Fmt.BrushOf("#0D2C26") : (isWarn ? Fmt.BrushOf("#341E0E") : (isRun ? Fmt.BrushOf("#24143E") : Fmt.BrushOf("#0F1D35"))),
                    CardBorder = isOk ? Fmt.BrushOf("#22C55E") : (isWarn ? Fmt.BrushOf("#FB923C") : (isRun ? Fmt.BrushOf("#A855F7") : Fmt.BrushOf("#263E66"))),
                    FailReasonText = failTxt,
                    FailReasonVisibility = string.IsNullOrEmpty(failTxt) ? Visibility.Collapsed : Visibility.Visible,
                    MoveUpVisibility = (!cur.Executed && i > 0) ? Visibility.Visible : Visibility.Collapsed,
                    MoveDownVisibility = (!cur.Executed && i < cnt - 1) ? Visibility.Visible : Visibility.Collapsed,
                    EditVisibility = (!cur.Executed && cur.Plan?.Steps != null && i < cur.Plan.Steps.Count && cur.Plan.Steps[i].Op is "shop-buy" or "market-buy" or "warehouse-withdraw" or "group-hunt" or "group-hunt-to-leader" or "wait" or "poly-use") ? Visibility.Visible : Visibility.Collapsed,
                    RemoveVisibility = (!cur.Executed && cnt > 1) ? Visibility.Visible : Visibility.Collapsed
                });
            }
            AiStepsCardsList.ItemsSource = stepVms;
        }
        RefreshAiLiveLog();
    }

    private void RefreshAiLiveLog()
    {
        if (AiCharCardsList == null) return;
        var runs = _aiState?.Runs ?? new List<MonitorAiRunItem>();
        var cur = runs.FirstOrDefault(r => r.RunId == _aiSelectedRunId) ?? runs.FirstOrDefault();
        var isLatest = cur == null || ReferenceEquals(cur, runs.FirstOrDefault());
        var active = _latestChars.Where(c => !string.IsNullOrEmpty(c.AiExecStage) && (cur == null || string.IsNullOrEmpty(c.AiExecTaskId) || c.AiExecTaskId == cur.RunId || isLatest)).ToList();
        var liveByTab = active.Where(c => !string.IsNullOrEmpty(c.TabId)).GroupBy(c => c.TabId).ToDictionary(g => g.Key, g => g.First());

        var merged = new List<MonitorAiCharState>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        if (cur?.CharStatesList != null)
        {
            foreach (var cs in cur.CharStatesList)
            {
                if (cs == null) continue;
                if (!string.IsNullOrEmpty(cs.TabId)) seen.Add(cs.TabId);
                if (!string.IsNullOrEmpty(cs.TabId) && liveByTab.TryGetValue(cs.TabId, out var live) && cs.Status is not ("ok" or "partial" or "failed" or "aborted"))
                {
                    var sTot = Math.Max(live.AiExecStepTotal, cs.StepTotal);
                    var sDone = Math.Max(live.AiExecDoneSteps, live.AiExecStepIdx);
                    var pct = sTot > 0 ? Math.Min(95, (int)Math.Round(((sDone + 0.45) / sTot) * 100.0)) : 25;
                    merged.Add(new MonitorAiCharState
                    {
                        TabId = cs.TabId,
                        CharName = !string.IsNullOrWhiteSpace(cs.CharName) ? cs.CharName : (live.CharName ?? cs.TabId),
                        Status = "running",
                        Detail = !string.IsNullOrWhiteSpace(live.AiExecStatus) ? live.AiExecStatus : live.AiExecStage,
                        StepIdx = live.AiExecStepIdx,
                        StepTotal = sTot,
                        DoneSteps = sDone,
                        FailedSteps = live.AiExecFailedSteps,
                        ProgressPct = pct,
                        SpentGold = Math.Max(live.AiExecSpentGold, cs.SpentGold),
                        StepResults = (live.AiExecStepResults != null && live.AiExecStepResults.Count > 0) ? live.AiExecStepResults : cs.StepResults,
                        At = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
                    });
                }
                else
                {
                    merged.Add(cs);
                }
            }
        }
        foreach (var c in active)
        {
            if (!string.IsNullOrEmpty(c.TabId) && seen.Contains(c.TabId)) continue;
            if (!string.IsNullOrEmpty(c.TabId)) seen.Add(c.TabId);
            var sTot = c.AiExecStepTotal;
            var sDone = Math.Max(c.AiExecDoneSteps, c.AiExecStepIdx);
            merged.Add(new MonitorAiCharState
            {
                TabId = c.TabId ?? "",
                CharName = c.CharName ?? c.TabId ?? "(未命名)",
                Status = "running",
                Detail = !string.IsNullOrWhiteSpace(c.AiExecStatus) ? c.AiExecStatus : c.AiExecStage,
                StepIdx = c.AiExecStepIdx,
                StepTotal = sTot,
                DoneSteps = sDone,
                FailedSteps = c.AiExecFailedSteps,
                ProgressPct = sTot > 0 ? Math.Min(95, (int)Math.Round(((sDone + 0.45) / sTot) * 100.0)) : 25,
                SpentGold = c.AiExecSpentGold,
                StepResults = c.AiExecStepResults,
                At = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
            });
        }

        int okCnt = 0, incCnt = 0, runCnt = 0, pctSum = 0;
        long spentTot = 0;
        foreach (var m in merged)
        {
            spentTot += Math.Max(0, m.SpentGold);
            var effPct = m.Status == "ok" ? 100 : Math.Clamp(m.ProgressPct, 0, 100);
            pctSum += effPct;
            if (m.Status == "ok") okCnt++;
            else if (m.Status is "running" or "dispatched") runCnt++;
            else incCnt++;
        }
        var totCnt = Math.Max(merged.Count, Math.Max(cur?.Stats?.Total ?? 0, cur?.TargetCount ?? 0));
        var overallPct = merged.Count > 0 ? Math.Clamp((int)Math.Round((double)pctSum / merged.Count), 0, 100) : (cur?.Stats?.OverallPct ?? 0);
        spentTot = Math.Max(spentTot, cur?.Stats?.TotalSpentGold ?? 0);

        if (AiOverallProgBox != null && cur != null && cur.Executed && totCnt > 0)
        {
            AiOverallProgBox.Visibility = Visibility.Visible;
            var stateTag = runCnt > 0 ? "⚡ 執行中" : (incCnt == 0 && okCnt >= totCnt ? "✅ 全部完成" : (okCnt > 0 ? "🟠 部分未完成" : "❌ 未完成"));
            if (AiOverallLblText != null) AiOverallLblText.Text = $"📊 任務總進度：{overallPct}% · {stateTag}";
            if (AiOverallCountsText != null)
                AiOverallCountsText.Text = $"✅ 完成 {okCnt} ｜ ⏳ 進行中 {runCnt} ｜ ❌ 未完成 {incCnt}" + (spentTot > 0 ? $" ｜ 💰 -{Fmt.Compact(spentTot)}" : "");
            if (AiOverallProgressBar != null)
            {
                AiOverallProgressBar.Value = overallPct;
                AiOverallProgressBar.Foreground = runCnt > 0
                    ? Fmt.BrushOf("#A855F7")
                    : (incCnt == 0 && okCnt >= totCnt ? Fmt.BrushOf("#22C55E") : (okCnt > 0 ? Fmt.BrushOf("#F59E0B") : Fmt.BrushOf("#EF4444")));
            }
        }
        else if (AiOverallProgBox != null)
        {
            AiOverallProgBox.Visibility = Visibility.Collapsed;
        }

        if (AiProgressBadgeText != null)
        {
            if (cur != null && cur.Executed && totCnt > 0)
            {
                var pParts = new List<string> { $"📊 {overallPct}%", $"✅ {okCnt}/{totCnt} 完成" };
                if (runCnt > 0) pParts.Add($"⏳ {runCnt} 執行中");
                if (incCnt > 0) pParts.Add($"❌ {incCnt} 未完成");
                if (spentTot > 0) pParts.Add($"💰 -{Fmt.Compact(spentTot)}");
                AiProgressBadgeText.Text = string.Join(" · ", pParts);
            }
            else AiProgressBadgeText.Text = "";
        }
        if (AiRetryBtn != null)
        {
            var showRetry = cur != null && cur.Executed && incCnt > 0 && runCnt == 0;
            AiRetryBtn.Visibility = showRetry ? Visibility.Visible : Visibility.Collapsed;
            if (showRetry) AiRetryBtn.Content = $"🔄 重試未完成 ({incCnt})";
        }

        if (AiCharFilterPanel != null)
        {
            AiCharFilterPanel.Visibility = merged.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
            void StyleFlt(Button? b, string tag, string lbl)
            {
                if (b == null) return;
                b.Content = lbl;
                var on = _aiCharFilter == tag;
                b.Background = on ? Fmt.BrushOf("#253D69") : Fmt.BrushOf("#15233E");
                b.BorderBrush = on ? Fmt.BrushOf("#5EA8FF") : Fmt.BrushOf("#2A436D");
            }
            StyleFlt(AiFltAllBtn, "all", $"全部 ({merged.Count})");
            StyleFlt(AiFltOkBtn, "ok", $"✅ 已完成 ({okCnt})");
            StyleFlt(AiFltIncBtn, "incomplete", $"❌ 未完成 ({incCnt})");
            StyleFlt(AiFltRunBtn, "running", $"⏳ 執行中 ({runCnt})");
        }

        var visible = merged.Where(m => _aiCharFilter switch
        {
            "ok" => m.Status == "ok",
            "incomplete" => m.Status is "failed" or "partial" or "aborted" or "skipped",
            "running" => m.Status is "running" or "dispatched",
            _ => true
        }).ToList();

        var sig = _aiCharFilter + "|" + (cur?.RunId ?? "") + "|" + string.Join(",", visible.Select(v => $"{v.TabId}:{v.Status}:{v.ProgressPct}:{v.DoneSteps}:{v.FailedSteps}:{v.Detail}:{v.UnfinishedReason}:{v.SpentGold}:{(v.StepResults != null ? string.Concat(v.StepResults.Select(x => x.Status)) : "")}"));
        if (sig == _aiLastLiveSig) return;
        _aiLastLiveSig = sig;

        var cards = new List<AiCharTaskVm>(visible.Count);
        foreach (var cs in visible)
        {
            var st = cs.Status ?? "dispatched";
            var isOk = st == "ok";
            var isRun = st is "running" or "dispatched";
            var isInc = !isOk && !isRun;
            var pct = isOk ? 100 : Math.Clamp(cs.ProgressPct, 0, 100);
            var badge = st switch
            {
                "ok" => $"✅ 完成 · {pct}%",
                "partial" => $"🟠 部分完成 · {pct}%",
                "failed" => $"❌ 失敗 · {pct}%",
                "aborted" => $"⏹ 已中止 · {pct}%",
                "skipped" => $"⏭ 已略過 · {pct}%",
                "running" => $"🤖 執行中 · {pct}%",
                _ => $"⏳ 已派發 · {pct}%"
            };
            var sTot = cs.StepTotal;
            var sDone = cs.DoneSteps;
            var sUnf = sTot > 0 ? Math.Max(0, sTot - sDone) : (isInc ? 1 : 0);
            var metaParts = new List<string>();
            if (sTot > 0) metaParts.Add($"進度 {sDone}/{sTot} 步" + (isInc && sUnf > 0 ? $"（未完成 {sUnf} 步）" : ""));
            if (cs.SpentGold > 0) metaParts.Add($"💰 -{Fmt.Compact(cs.SpentGold)}");
            if (cs.DurationMs > 0) metaParts.Add($"⏱ {cs.DurationMs / 1000.0:0.0}s");
            if ((isOk || isRun) && !string.IsNullOrWhiteSpace(cs.Detail)) metaParts.Add(cs.Detail);

            var strip = (cs.StepResults != null && cs.StepResults.Count > 0)
                ? string.Join("  ", cs.StepResults.Select(r =>
                {
                    var sym = r.Status switch { "done" or "skipped" => "✓", "failed" => "✗", "aborted" => "⏹", "running" => "▶", _ => "·" };
                    var nm = !string.IsNullOrWhiteSpace(r.Label) ? r.Label : r.Op;
                    if (nm.Length > 12) nm = nm[..12];
                    return $"[{r.Idx + 1}{sym} {nm}]";
                }))
                : "";
            var why = isInc ? ("⚠ 未完成原因：" + (!string.IsNullOrWhiteSpace(cs.UnfinishedReason) ? cs.UnfinishedReason : (!string.IsNullOrWhiteSpace(cs.Detail) ? cs.Detail : "未知原因"))) : "";
            var isWarnTone = st is "skipped" or "partial" or "aborted";

            cards.Add(new AiCharTaskVm
            {
                RunId = cur?.RunId ?? "",
                TabId = cs.TabId ?? "",
                CharName = string.IsNullOrWhiteSpace(cs.CharName) ? (cs.TabId ?? "(未命名)") : cs.CharName,
                Status = st,
                StatusBadge = badge,
                StatusBrush = isOk ? Fmt.BrushOf("#86EFAC") : (isRun ? Fmt.BrushOf("#D8B4FE") : (isWarnTone ? Fmt.BrushOf("#FDE68A") : Fmt.BrushOf("#FDA4AF"))),
                CardBg = isOk ? Fmt.BrushOf("#0C2A24") : (isRun ? Fmt.BrushOf("#22143B") : (isWarnTone ? Fmt.BrushOf("#331E0E") : Fmt.BrushOf("#39121C"))),
                CardBorder = isOk ? Fmt.BrushOf("#22C55E") : (isRun ? Fmt.BrushOf("#A855F7") : (isWarnTone ? Fmt.BrushOf("#FB923C") : Fmt.BrushOf("#EF4444"))),
                ProgressPct = pct,
                BarBrush = isOk ? Fmt.BrushOf("#22C55E") : (isRun ? Fmt.BrushOf("#A855F7") : (isWarnTone ? Fmt.BrushOf("#F59E0B") : Fmt.BrushOf("#EF4444"))),
                MetaLine = string.Join(" · ", metaParts),
                StepStripText = strip,
                StepStripVisibility = string.IsNullOrEmpty(strip) ? Visibility.Collapsed : Visibility.Visible,
                UnfinishedReasonText = why,
                UnfinishedReasonVisibility = string.IsNullOrEmpty(why) ? Visibility.Collapsed : Visibility.Visible,
                UnfinishedBoxBg = isWarnTone ? Fmt.BrushOf("#48280E") : Fmt.BrushOf("#4C141E"),
                UnfinishedBoxBorder = isWarnTone ? Fmt.BrushOf("#FB923C") : Fmt.BrushOf("#FF5D6C"),
                UnfinishedTextBrush = isWarnTone ? Fmt.BrushOf("#FDE68A") : Fmt.BrushOf("#FECACA"),
                StopVisibility = (isRun && !string.IsNullOrEmpty(cs.TabId)) ? Visibility.Visible : Visibility.Collapsed,
                RetryVisibility = (isInc && !string.IsNullOrEmpty(cur?.RunId) && !string.IsNullOrEmpty(cs.TabId)) ? Visibility.Visible : Visibility.Collapsed,
                OnlyUnfinishedSteps = st is "partial" or "aborted"
            });
        }
        AiCharCardsList.ItemsSource = cards;
        if (AiEmptyHintText != null)
        {
            if (cards.Count > 0) AiEmptyHintText.Visibility = Visibility.Collapsed;
            else
            {
                AiEmptyHintText.Visibility = Visibility.Visible;
                AiEmptyHintText.Text = merged.Count > 0
                    ? "目前篩選條件下無對應角色（點「全部」檢視完整清單）"
                    : (cur != null && !cur.Executed
                        ? "🧠 計畫預覽尚未下發，確認左側步驟與警告後按「▶ 確認下發」即可開始。"
                        : "等待派發 AI 指令…\n\n支援 30+ 種自動化動作，即時顯示每個步驟與每支角色的進度條、已完成與未完成原因，並支援單角或全體未完成步驟一鍵重試。");
            }
        }
    }

    private void OnAiControlAck(MonitorControlAck ack)
    {
        var runs = _aiState?.Runs;
        var top = (!string.IsNullOrEmpty(ack.TaskId) ? runs?.FirstOrDefault(r => r.RunId == ack.TaskId) : null) ?? runs?.FirstOrDefault();
        if (top != null)
        {
            top.Acks ??= new List<MonitorAiAckItem>();
            var item = new MonitorAiAckItem
            {
                At = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                TabId = ack.TabId,
                CharName = ack.CharName,
                Action = ack.Action,
                Ok = ack.Ok,
                Partial = ack.Partial,
                Aborted = ack.Aborted,
                DoneSteps = ack.DoneSteps,
                FailedSteps = ack.FailedSteps,
                StepsTotal = ack.StepsTotal,
                SpentGold = ack.SpentGold,
                UnfinishedReason = ack.UnfinishedReason,
                StepResults = ack.StepResults,
                Detail = ack.Detail
            };
            var idx = top.Acks.FindIndex(x => x.TabId == ack.TabId && x.Action == ack.Action);
            if (idx >= 0) top.Acks[idx] = item;
            else top.Acks.Add(item);

            if ((ack.Action == "ai-exec" || (ack.Action == "ai-exec-stop" && ack.Aborted)) && !string.IsNullOrEmpty(ack.TabId))
            {
                top.CharStatesList ??= new List<MonitorAiCharState>();
                var csIdx = top.CharStatesList.FindIndex(x => x.TabId == ack.TabId);
                var nextSt = ack.Aborted ? "aborted" : (ack.Ok ? "ok" : (ack.Partial ? "partial" : "failed"));
                var sTot = ack.StepsTotal;
                var pct = nextSt == "ok" ? 100 : (sTot > 0 ? Math.Min(99, (int)Math.Round((double)ack.DoneSteps / sTot * 100.0)) : 0);
                var cs = new MonitorAiCharState
                {
                    TabId = ack.TabId,
                    CharName = ack.CharName,
                    Status = nextSt,
                    Detail = ack.Detail,
                    UnfinishedReason = nextSt == "ok" ? "" : (!string.IsNullOrWhiteSpace(ack.UnfinishedReason) ? ack.UnfinishedReason : ack.Detail),
                    StepIdx = sTot,
                    StepTotal = sTot,
                    DoneSteps = ack.DoneSteps,
                    FailedSteps = ack.FailedSteps,
                    UnfinishedSteps = nextSt == "ok" ? 0 : Math.Max(0, sTot - ack.DoneSteps),
                    ProgressPct = pct,
                    SpentGold = ack.SpentGold,
                    StepResults = (ack.StepResults != null && ack.StepResults.Count > 0) ? ack.StepResults : (csIdx >= 0 ? top.CharStatesList[csIdx].StepResults : null),
                    At = item.At
                };
                if (csIdx >= 0) top.CharStatesList[csIdx] = cs;
                else top.CharStatesList.Add(cs);
                top.Stats = null;
                _ = LoadAiStatusAsync(forceHydrate: false, bypassCooldown: true);
            }
        }
        RefreshAiLiveLog();
    }

    private async Task LoadAiStatusAsync(bool forceHydrate = false, bool bypassCooldown = false)
    {
        if (!bypassCooldown && DateTime.UtcNow < _aiStatusFailUntil) return;
        if (Interlocked.CompareExchange(ref _aiStatusInFlight, 1, 0) != 0)
        {
            if (forceHydrate) Interlocked.Exchange(ref _aiStatusPendingForceHydrate, 1);
            return;
        }
        var myGen = Interlocked.Increment(ref _aiStateGen);
        var needRehydrate = false;
        try
        {
            if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
            if (string.IsNullOrEmpty(_token))
            {
                _aiStatusFailUntil = DateTime.UtcNow.AddSeconds(15);
                return;
            }
            using var resp = await AuthedGetAsync("/api/monitor/ai/status", _cts.Token).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
            {
                _aiStatusFailUntil = DateTime.UtcNow.AddSeconds(15);
                return;
            }
            var txt = await resp.Content.ReadAsStringAsync(_cts.Token).ConfigureAwait(false);
            var st = JsonSerializer.Deserialize<MonitorAiStatusResponse>(txt, JsonOpts);
            if (st != null && st.Ok)
            {
                _aiStatusFailUntil = DateTime.MinValue;
                await Dispatcher.InvokeAsync(() =>
                {
                    if (Volatile.Read(ref _aiStateGen) != myGen) return;
                    HydrateAiUi(st, forceHydrate);
                });
            }
            else
            {
                _aiStatusFailUntil = DateTime.UtcNow.AddSeconds(15);
            }
        }
        catch
        {
            _aiStatusFailUntil = DateTime.UtcNow.AddSeconds(15);
        }
        finally
        {
            needRehydrate = Interlocked.Exchange(ref _aiStatusPendingForceHydrate, 0) == 1;
            Interlocked.Exchange(ref _aiStatusInFlight, 0);
        }
        if (needRehydrate)
            _ = LoadAiStatusAsync(forceHydrate: true, bypassCooldown: true);
    }

    private async Task<bool> SaveAiConfigAsync(bool silent = false)
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) return false;
        Interlocked.Increment(ref _aiStateGen);
        var cfg = ReadAiConfigFromUi();
        using var resp = await AuthedPostAsync(_http, "/api/monitor/ai/config", JsonSerializer.Serialize(cfg), _cts.Token);
        var txt = await resp.Content.ReadAsStringAsync(_cts.Token);
        var st = JsonSerializer.Deserialize<MonitorAiStatusResponse>(txt, JsonOpts);
        if (st != null && st.Ok)
        {
            Interlocked.Increment(ref _aiStateGen);
            HydrateAiUi(st, force: true);
            if (!silent) ShowToast("💾 已儲存 AI Shim 與消費安全護欄設定（桌面／網頁主控台共用）", 3.8);
            return true;
        }
        if (!silent) ShowToast($"⚠ 儲存 AI 設定失敗：{st?.Error ?? resp.StatusCode.ToString()}", 4.5);
        return false;
    }

    private async Task SendAiCommandAsync(bool executeNow, string? refineRunId = null, bool forceLlm = false, string? instructionOverride = null)
    {
        if (_aiBusy) return;
        var instruction = (instructionOverride ?? AiPromptBox?.Text ?? "").Trim();
        if (string.IsNullOrEmpty(instruction))
        {
            AiPromptBox?.Focus();
            ShowToast(string.IsNullOrEmpty(refineRunId) ? "⚠ 請先輸入要交給 AI 執行的自然語言指令" : "⚠ 請先在上方輸入框填寫要微調的內容（例：第2步改成300瓶）", 4.0);
            return;
        }
        var allowZeroOnline = instruction.Contains("補登") || instruction.Contains("離線") || instruction.Contains("頂號") || instruction.Contains("？") || instruction.Contains("?") || instruction.Contains("誰") || instruction.Contains("健檢") || instruction.Contains("診斷");
        var matchedChars = new List<CharacterTelemetry>();
        var scopeLabel = "無在線角色";
        var offlineQuery = allowZeroOnline && _latestChars.Count == 0 && _checkedKeys.Count == 0 &&
            OnlyCheckedToggle.IsChecked != true && !_accountFilter.Enabled;
        if (!offlineQuery && !ResolveBulkTargets(out _, out matchedChars, out _, out scopeLabel)) return;
        if (matchedChars.Count == 0 && !allowZeroOnline)
        {
            ShowToast("⚠ 目前選定範圍內沒有線上角色（若要補登離線帳號可輸入「補登離線帳號」）", 4.0);
            return;
        }
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 未連線到本機同步服務", 4); return; }

        var cfg = ReadAiConfigFromUi();
        SetAiButtonsBusy(true);
        ShowToast($"{(string.IsNullOrEmpty(refineRunId) ? (forceLlm ? "🧠 強制交由大模型" : "🧠 正交由") : "✨ 正基於既有計畫交由")} {(cfg.Provider == "claude" ? "Claude" : "Codex")} ({(cfg.Provider == "claude" ? cfg.Claude.Mode : cfg.Codex.Mode).ToUpperInvariant()}) 為【{scopeLabel}】規劃步驟…", 9);
        using var reqCts = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
        reqCts.CancelAfter(TimeSpan.FromSeconds(Math.Clamp(cfg.TimeoutSec, 15, 240) + 20));
        Interlocked.Exchange(ref _activeAiReqCts, reqCts);
        try
        {
            var reqObj = new
            {
                instruction,
                refineRunId = string.IsNullOrEmpty(refineRunId) ? null : refineRunId,
                forceLlm,
                provider = cfg.Provider,
                config = cfg,
                targets = (matchedChars.Count == 0 && allowZeroOnline) ? null : matchedChars.Select(c => c.TabId).ToArray(),
                executeNow,
                maxUnitPrice = cfg.MaxUnitPrice,
                maxTotalSpend = cfg.MaxTotalSpend,
                staggerMs = cfg.StaggerMs,
                skipPk = SkipPkToggle?.IsChecked != false
            };
            using var resp = await AuthedPostAsync(_aiHttp, "/api/monitor/ai/command", JsonSerializer.Serialize(reqObj), reqCts.Token);
            var txt = await resp.Content.ReadAsStringAsync(reqCts.Token);
            var res = JsonSerializer.Deserialize<MonitorAiStatusResponse>(txt, JsonOpts);
            if (res != null && res.Ok)
            {
                Interlocked.Increment(ref _aiStateGen);
                if (res.Mode == "analysis" && res.Analysis != null)
                {
                    HydrateAiUi(res, force: false);
                    RenderAiAnalysisReport(res.Analysis);
                    ShowToast(string.IsNullOrWhiteSpace(res.Msg) ? "📊 艦隊智能問答完成" : res.Msg, 5.5);
                }
                else
                {
                    _aiSelectedRunId = res.Run?.RunId ?? "";
                    HydrateAiUi(res, force: false);
                    ShowToast(string.IsNullOrWhiteSpace(res.Msg) ? "🤖 AI 指令完成" : res.Msg, 5.5);
                    AddAlertEvent("ok", "AI 控制", scopeLabel, res.Run?.Plan?.Summary ?? instruction);
                }
            }
            else
            {
                var errMsg = res?.Msg ?? $"⚠ AI 解析失敗：{res?.Error ?? resp.StatusCode.ToString()}";
                ShowToast(errMsg, 6.5);
                AddAlertEvent("warn", "AI 控制", cfg.Provider, errMsg);
            }
        }
        finally
        {
            Interlocked.CompareExchange(ref _activeAiReqCts, null, reqCts);
            SetAiButtonsBusy(false);
        }
    }

    private void AiProviderCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_syncingAiUi || !IsLoaded) return;
        var prov = SelectedAiProvider();
        if (_aiState?.Config != null)
        {
            var pCfg = prov == "claude" ? _aiState.Config.Claude : _aiState.Config.Codex;
            _syncingAiUi = true;
            try { SelectComboByTag(AiModeCombo, pCfg.Mode == "http" ? "http" : "cli"); }
            finally { _syncingAiUi = false; }
        }
        SyncAiModelBoxFromState();
        UpdateAiStatusBadge();
    }

    private void AiModeCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_syncingAiUi || !IsLoaded) return;
        SyncAiModelBoxFromState();
        UpdateAiStatusBadge();
    }

    private void AiCfgToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (AiCfgPanel != null)
            AiCfgPanel.Visibility = AiCfgToggle?.IsChecked == true ? Visibility.Visible : Visibility.Collapsed;
    }

    private async void AiAutoExecCheck_Changed(object sender, RoutedEventArgs e)
    {
        if (_syncingAiUi || !IsLoaded) return;
        await SafeUiAsync(() => SaveAiConfigAsync(silent: true), "儲存 AI 執行模式");
    }

    private async void AiSaveCfgBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => SaveAiConfigAsync(silent: false), "儲存 AI 設定");

    private async void AiTestBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (_aiBusy) return;
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 未連線到本機同步服務", 4); return; }
        var cfg = ReadAiConfigFromUi();
        SetAiButtonsBusy(true);
        ShowToast($"🔌 正在測試 {(cfg.Provider == "claude" ? "Claude" : "Codex")} ({(cfg.Provider == "claude" ? cfg.Claude.Mode : cfg.Codex.Mode).ToUpperInvariant()}) 連線…", 8);
        using var reqCts = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
        reqCts.CancelAfter(TimeSpan.FromSeconds(Math.Clamp(cfg.TimeoutSec, 15, 240) + 15));
        Interlocked.Exchange(ref _activeAiReqCts, reqCts);
        try
        {
            using var resp = await AuthedPostAsync(_aiHttp, "/api/monitor/ai/test", JsonSerializer.Serialize(new { provider = cfg.Provider, config = cfg }), reqCts.Token);
            var txt = await resp.Content.ReadAsStringAsync(reqCts.Token);
            var res = JsonSerializer.Deserialize<MonitorAiTestResponse>(txt, JsonOpts);
            if (res != null && res.Ok)
                ShowToast($"✅ Shim 連線正常 [{res.Via} · {res.Model} · {res.LatencyMs}ms] 回覆：{res.Reply}", 5.5);
            else
                ShowToast($"⚠ Shim 連線失敗：{res?.Error ?? resp.StatusCode.ToString()}", 6.5);
        }
        finally
        {
            Interlocked.CompareExchange(ref _activeAiReqCts, null, reqCts);
            SetAiButtonsBusy(false);
        }
    }, "測試 AI Shim 連線");

    private async void AiSendBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => SendAiCommandAsync(AiAutoExecCheck?.IsChecked != false), "AI 智慧執行");

    private async void AiPreviewBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => SendAiCommandAsync(executeNow: false), "AI 生成計畫預覽");

    private async void AiExecPreviewBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (_aiBusy || string.IsNullOrEmpty(_aiSelectedRunId)) return;
        var curRun = (_aiState?.Runs ?? new List<MonitorAiRunItem>()).FirstOrDefault(r => r.RunId == _aiSelectedRunId);
        var hasLoginRecover = curRun?.Plan?.Steps?.Any(s => string.Equals(s.Op, "login-recover", StringComparison.OrdinalIgnoreCase)) == true;
        string[]? targetTabIds = null;
        if (hasLoginRecover && _latestChars.Count == 0)
        {
            targetTabIds = null;
        }
        else
        {
            if (!ResolveBulkTargets(out _, out var matchedChars, out _, out _)) return;
            targetTabIds = matchedChars.Select(c => c.TabId).ToArray();
        }
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) return;
        SetAiButtonsBusy(true);
        using var reqCts = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
        reqCts.CancelAfter(TimeSpan.FromSeconds(90));
        try
        {
            Interlocked.Increment(ref _aiStateGen);
            var stag = int.TryParse((AiStaggerBox?.Text ?? "").Trim(), out var sg) ? Math.Clamp(sg, 0, 5000) : 650;
            var reqObj = new Dictionary<string, object?>
            {
                ["runId"] = _aiSelectedRunId,
                ["staggerMs"] = stag,
                ["skipPk"] = SkipPkToggle?.IsChecked != false
            };
            if (targetTabIds != null) reqObj["targets"] = targetTabIds;
            using var resp = await AuthedPostAsync(_aiHttp, "/api/monitor/ai/execute", JsonSerializer.Serialize(reqObj), reqCts.Token);
            var txt = await resp.Content.ReadAsStringAsync(reqCts.Token);
            MonitorAiStatusResponse? res = null;
            try { res = JsonSerializer.Deserialize<MonitorAiStatusResponse>(txt, JsonOpts); } catch { }
            ShowToast(res?.Msg ?? (res?.Ok == true ? "🚀 已確認下發 AI 計畫" : $"⚠ 派發失敗：{res?.Error ?? resp.StatusCode.ToString()}"), 5);
            if (res?.Runs != null)
            {
                Interlocked.Increment(ref _aiStateGen);
                HydrateAiUi(res, force: false);
            }
            else
            {
                await LoadAiStatusAsync(forceHydrate: false, bypassCooldown: true);
            }
        }
        finally { SetAiButtonsBusy(false); }
    }, "確認下發 AI 計畫");

    private async Task RetryAiCharsAsync(string runId, string[]? tabIds, bool onlyUnfinishedSteps)
    {
        if (_aiBusy || string.IsNullOrEmpty(runId)) return;
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) return;
        SetAiButtonsBusy(true);
        try
        {
            Interlocked.Increment(ref _aiStateGen);
            var stag = int.TryParse((AiStaggerBox?.Text ?? "").Trim(), out var sg) ? Math.Clamp(sg, 0, 5000) : 650;
            object reqObj = (tabIds != null && tabIds.Length > 0)
                ? new { runId, tabIds, onlyUnfinishedSteps, staggerMs = stag, skipPk = SkipPkToggle?.IsChecked != false }
                : new { runId, onlyUnfinishedSteps, staggerMs = stag, skipPk = SkipPkToggle?.IsChecked != false };
            using var resp = await AuthedPostAsync(_http, "/api/monitor/ai/retry", JsonSerializer.Serialize(reqObj), _cts.Token);
            var txt = await resp.Content.ReadAsStringAsync(_cts.Token);
            var res = JsonSerializer.Deserialize<MonitorAiStatusResponse>(txt, JsonOpts);
            if (res != null && res.Ok)
            {
                Interlocked.Increment(ref _aiStateGen);
                HydrateAiUi(res, force: false);
                ShowToast(res.Msg ?? "🔄 已重試未完成角色", 5);
                AddAlertEvent("info", "AI 重試", runId, res.Msg ?? "已重試未完成角色");
            }
            else
            {
                ShowToast(res?.Msg ?? $"⚠ 重試失敗：{res?.Error ?? resp.StatusCode.ToString()}", 5);
            }
        }
        finally { SetAiButtonsBusy(false); }
    }

    private async void AiRetryBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => RetryAiCharsAsync(_aiSelectedRunId, null, onlyUnfinishedSteps: true), "續跑重試未完成 AI 角色");

    private async void AiCharRetryBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is FrameworkElement { DataContext: AiCharTaskVm vm } && !string.IsNullOrEmpty(vm.RunId) && !string.IsNullOrEmpty(vm.TabId))
            await RetryAiCharsAsync(vm.RunId, new[] { vm.TabId }, vm.OnlyUnfinishedSteps);
    }, "單獨重試 AI 角色");

    private async Task<MonitorAiStatusResponse?> PostAiApiAsync(string subPath, object body)
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 未連線到本機同步服務", 4); return null; }
        Interlocked.Increment(ref _aiStateGen);
        using var resp = await AuthedPostAsync(_http, $"/api/monitor/ai/{subPath}", JsonSerializer.Serialize(body), _cts.Token);
        var txt = await resp.Content.ReadAsStringAsync(_cts.Token);
        var res = JsonSerializer.Deserialize<MonitorAiStatusResponse>(txt, JsonOpts);
        if (res != null) Interlocked.Increment(ref _aiStateGen);
        return res;
    }

    private void AiVaultToggleBtn_Click(object sender, RoutedEventArgs e)
    {
        if (AiVaultBorder != null)
            AiVaultBorder.Visibility = AiVaultBorder.Visibility == Visibility.Visible ? Visibility.Collapsed : Visibility.Visible;
    }

    private async void AiAdvisorExecBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not FrameworkElement { DataContext: AiAdvisorVm vm } || string.IsNullOrEmpty(vm.Id)) return;
        var stag = int.TryParse((AiStaggerBox?.Text ?? "").Trim(), out var sg) ? Math.Clamp(sg, 0, 5000) : 650;
        var res = await PostAiApiAsync("advisor/exec", new { advisorId = vm.Id, staggerMs = stag, skipPk = SkipPkToggle?.IsChecked != false });
        if (res != null)
        {
            if (res.Run?.RunId != null) _aiSelectedRunId = res.Run.RunId;
            HydrateAiUi(res, force: false);
            ShowToast(res.Msg ?? "✦ 已派發體檢處方", 4.5);
        }
    }, "執行艦隊體檢處方");

    private async void AiPlaybookRunBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not FrameworkElement { DataContext: AiPlaybookVm vm } || string.IsNullOrEmpty(vm.Id)) return;
        if (!ResolveBulkTargets(out _, out var matchedChars, out _, out _)) return;
        var stag = int.TryParse((AiStaggerBox?.Text ?? "").Trim(), out var sg) ? Math.Clamp(sg, 0, 5000) : 650;
        var res = await PostAiApiAsync("playbooks", new { action = "run", id = vm.Id, targets = matchedChars.Select(c => c.TabId).ToArray(), staggerMs = stag, skipPk = SkipPkToggle?.IsChecked != false });
        if (res != null)
        {
            if (res.Run?.RunId != null) _aiSelectedRunId = res.Run.RunId;
            HydrateAiUi(res, force: false);
            ShowToast(res.Msg ?? $"📚 劇本「{vm.Name}」已派發", 4.5);
        }
    }, "執行 AI 劇本");

    private async void AiPlaybookDelBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not FrameworkElement { DataContext: AiPlaybookVm vm } || string.IsNullOrEmpty(vm.Id)) return;
        if (MessageBox.Show($"確定刪除自訂劇本「{vm.Name}」嗎？", "刪除劇本", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;
        var res = await PostAiApiAsync("playbooks", new { action = "delete", id = vm.Id });
        if (res != null && res.Ok) { HydrateAiUi(res, force: false); ShowToast(res.Msg ?? "🗑 已刪除劇本", 3); }
    }, "刪除 AI 劇本");

    private async void AiSavePlaybookBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var runs = _aiState?.Runs ?? new List<MonitorAiRunItem>();
        var cur = runs.FirstOrDefault(r => r.RunId == _aiSelectedRunId) ?? runs.FirstOrDefault();
        if (cur?.Plan == null) { ShowToast("⚠ 目前尚無可收藏的 AI 計畫", 3.5); return; }
        var name = (cur.Plan.Summary ?? cur.Instruction ?? "自訂劇本").Trim();
        if (name.Length > 42) name = name[..42];
        var res = await PostAiApiAsync("playbooks", new { action = "save", runId = cur.RunId, name });
        if (res != null && res.Ok)
        {
            HydrateAiUi(res, force: false);
            if (AiVaultBorder != null) AiVaultBorder.Visibility = Visibility.Visible;
            ShowToast(res.Msg ?? $"⭐ 已收藏劇本：{name}", 4);
        }
    }, "收藏 AI 劇本");

    private async void AiRefineBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var runs = _aiState?.Runs ?? new List<MonitorAiRunItem>();
        var cur = runs.FirstOrDefault(r => r.RunId == _aiSelectedRunId) ?? runs.FirstOrDefault();
        if (cur == null) { ShowToast("⚠ 請先產生一個 AI 計畫才能微調", 3.5); return; }
        await SendAiCommandAsync(executeNow: false, refineRunId: cur.RunId);
    }, "微調 AI 計畫");

    private async void AiForceLlmBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var runs = _aiState?.Runs ?? new List<MonitorAiRunItem>();
        var cur = runs.FirstOrDefault(r => r.RunId == _aiSelectedRunId) ?? runs.FirstOrDefault();
        if (cur == null || string.IsNullOrWhiteSpace(cur.Instruction)) { ShowToast("⚠ 找不到原指令可改用大模型重算", 3.5); return; }
        await SendAiCommandAsync(executeNow: false, refineRunId: null, forceLlm: true, instructionOverride: cur.Instruction);
    }, "大模型重新規劃");

    private async void AiSchAddBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (AiSchPlaybookCombo?.SelectedItem is not AiPlaybookVm pb || string.IsNullOrEmpty(pb.Id)) { ShowToast("⚠ 請先選擇劇本", 3.5); return; }
        var mins = int.TryParse((AiSchMinBox?.Text ?? "").Trim(), out var m) ? Math.Clamp(m, 5, 1440) : 60;
        var res = await PostAiApiAsync("schedules", new { action = "save", playbookId = pb.Id, intervalMin = mins, enabled = true, skipPk = SkipPkToggle?.IsChecked != false, onlyWhenIdle = true });
        if (res != null && res.Ok) { HydrateAiUi(res, force: false); ShowToast(res.Msg ?? "⏰ 已建立排程", 4); }
    }, "新增 AI 排程");

    private async void AiSchToggleBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not FrameworkElement { DataContext: AiScheduleVm vm } || string.IsNullOrEmpty(vm.Id)) return;
        var res = await PostAiApiAsync("schedules", new { action = "toggle", id = vm.Id });
        if (res != null && res.Ok) { HydrateAiUi(res, force: false); ShowToast(res.Msg ?? "⏰ 已切換排程狀態", 3.5); }
    }, "切換排程");

    private async void AiSchRunNowBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not FrameworkElement { DataContext: AiScheduleVm vm } || string.IsNullOrEmpty(vm.Id)) return;
        var res = await PostAiApiAsync("schedules", new { action = "run-now", id = vm.Id });
        if (res != null)
        {
            if (res.Run?.RunId != null) _aiSelectedRunId = res.Run.RunId;
            HydrateAiUi(res, force: false);
            ShowToast(res.Msg ?? "⏰ 已觸發排程", 4);
        }
    }, "立即執行排程");

    private async void AiSchDelBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not FrameworkElement { DataContext: AiScheduleVm vm } || string.IsNullOrEmpty(vm.Id)) return;
        var res = await PostAiApiAsync("schedules", new { action = "delete", id = vm.Id });
        if (res != null && res.Ok) { HydrateAiUi(res, force: false); ShowToast(res.Msg ?? "🗑 已刪除排程", 3); }
    }, "刪除排程");

    private async Task UpdateAiPlanStepAsync(AiStepProgressVm vm, string op)
    {
        if (string.IsNullOrEmpty(vm.RunId)) return;
        var res = await PostAiApiAsync("plan/update", new { runId = vm.RunId, stepIdx = vm.StepIdx, op });
        if (res != null && res.Ok) { HydrateAiUi(res, force: false); ShowToast(res.Msg ?? "✏ 已更新步驟", 2.5); }
        else if (res != null) ShowToast(res.Msg ?? "⚠ 無法編輯步驟", 3.5);
    }

    private async Task RunAiFleetAnalyzeAsync(string query = "", bool useLlm = false)
    {
        if (useLlm)
        {
            if (_aiBusy) return;
            SetAiButtonsBusy(true);
            ShowToast("🧠 正由大模型深度分析全艦隊戰略效率與優化建議…", 8);
        }
        using var reqCts = useLlm ? CancellationTokenSource.CreateLinkedTokenSource(_cts.Token) : null;
        if (reqCts != null)
        {
            reqCts.CancelAfter(TimeSpan.FromSeconds(180));
            Interlocked.Exchange(ref _activeAiReqCts, reqCts);
        }
        try
        {
            if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
            if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 未連線到本機同步服務", 4); return; }
            var client = useLlm ? _aiHttp : _http;
            var tok = reqCts?.Token ?? _cts.Token;
            Interlocked.Increment(ref _aiStateGen);
            using var resp = await AuthedPostAsync(client, "/api/monitor/ai/analyze", JsonSerializer.Serialize(new { query, useLlm, provider = SelectedAiProvider() }), tok);
            var txt = await resp.Content.ReadAsStringAsync(tok);
            var res = JsonSerializer.Deserialize<MonitorAiStatusResponse>(txt, JsonOpts);
            if (res != null && res.Ok && res.Analysis != null)
            {
                Interlocked.Increment(ref _aiStateGen);
                HydrateAiUi(res, force: false);
                RenderAiAnalysisReport(res.Analysis);
                ShowToast(res.Msg ?? "📊 AI 艦隊深度診斷完成", 4.8);
            }
            else if (res != null) ShowToast(res.Msg ?? "⚠ 無法取得艦隊診斷", 3.5);
        }
        finally
        {
            if (reqCts != null) Interlocked.CompareExchange(ref _activeAiReqCts, null, reqCts);
            if (useLlm) SetAiButtonsBusy(false);
        }
    }

    private async void AiAnalyzeBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => RunAiFleetAnalyzeAsync("", useLlm: false), "AI 艦隊深度診斷");

    private async void AiAnalyzeLlmBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => RunAiFleetAnalyzeAsync((AiPromptBox?.Text ?? "").Trim(), useLlm: true), "AI 大模型戰略顧問");

    private void AiLlmCmdFillBtn_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button b && b.Tag is string ins && !string.IsNullOrWhiteSpace(ins) && AiPromptBox != null)
        {
            AiPromptBox.Text = ins;
            AiPromptBox.Focus();
            AiPromptBox.CaretIndex = ins.Length;
            ShowToast("✨ 已填入大模型建議指令（確認目標後按「🚀 AI 智慧執行」）", 3.8);
        }
    }

    private async void AiApSaveLimitsBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var cd = int.TryParse((AiApCooldownBox?.Text ?? "").Trim(), out var cVal) ? Math.Clamp(cVal, 2, 120) : 8;
        var hr = int.TryParse((AiApHourlyBox?.Text ?? "").Trim(), out var hVal) ? Math.Clamp(hVal, 2, 60) : 18;
        var res = await PostAiApiAsync("autopilot", new { action = "save", cooldownMin = cd, maxActionsPerHour = hr });
        if (res != null && res.Ok) { HydrateAiUi(res, force: false); ShowToast($"💾 已更新托管護欄：冷卻 {cd} 分 / 每小時上限 {hr} 次", 3.5); }
    }, "儲存托管冷卻與上限");

    private async void AiPbExportBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var res = await PostAiApiAsync("playbooks", new { action = "export" });
        if (res != null && res.Ok && res.Bundle.HasValue)
        {
            var json = JsonSerializer.Serialize(res.Bundle.Value, new JsonSerializerOptions { WriteIndented = true });
            if (TrySetClipboardText(json)) ShowToast((res.Msg ?? "📤 已匯出劇本與記憶") + "（已複製至剪貼簿）", 4.5);
            else ShowToast("⚠ 複製至剪貼簿失敗", 3.5);
        }
    }, "匯出 AI 劇本與記憶");

    private async void AiPbImportBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var clip = Clipboard.ContainsText() ? (Clipboard.GetText() ?? "").Trim() : "";
        if (string.IsNullOrWhiteSpace(clip) || !clip.StartsWith("{"))
        {
            ShowToast("⚠ 請先將先前匯出的 AI 劇本／記憶 JSON 複製到剪貼簿，再點「📥 匯入」", 4.8);
            return;
        }
        using var doc = JsonDocument.Parse(clip);
        var res = await PostAiApiAsync("playbooks", new { action = "import", bundle = doc.RootElement });
        if (res != null && res.Ok) { HydrateAiUi(res, force: false); ShowToast(res.Msg ?? "📥 匯入完成", 4.5); }
        else ShowToast(res?.Msg ?? "⚠ 匯入失敗：JSON 格式無效", 4.5);
    }, "匯入 AI 劇本與記憶");

    private string? PromptSmallInputDialog(string title, string promptText, string initialValue)
    {
        var dlg = new Window
        {
            Title = title, Width = 410, Height = 165, ResizeMode = ResizeMode.NoResize,
            WindowStartupLocation = WindowStartupLocation.CenterOwner, Owner = this,
            Background = Fmt.BrushOf("#0E1728"), Foreground = Fmt.BrushOf("#EEF5FF")
        };
        var sp = new StackPanel { Margin = new Thickness(14) };
        sp.Children.Add(new TextBlock { Text = promptText, Foreground = Fmt.BrushOf("#CFE0F5"), FontSize = 12, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 8) });
        var tb = new TextBox { Text = initialValue, Background = Fmt.BrushOf("#15233E"), Foreground = Fmt.BrushOf("#FFFFFF"), BorderBrush = Fmt.BrushOf("#3B5C92"), Padding = new Thickness(8, 5, 8, 5), FontSize = 12.5 };
        sp.Children.Add(tb);
        var btnRow = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 12, 0, 0) };
        var okBtn = new Button { Content = "確認修改", Width = 86, Height = 28, Margin = new Thickness(0, 0, 8, 0), IsDefault = true, Background = Fmt.BrushOf("#2563EB"), Foreground = Brushes.White, BorderThickness = new Thickness(0) };
        var cancelBtn = new Button { Content = "取消", Width = 66, Height = 28, IsCancel = true, Background = Fmt.BrushOf("#1E2D4B"), Foreground = Fmt.BrushOf("#CFE0F5"), BorderThickness = new Thickness(0) };
        okBtn.Click += (_, _) => { dlg.DialogResult = true; dlg.Close(); };
        btnRow.Children.Add(okBtn);
        btnRow.Children.Add(cancelBtn);
        sp.Children.Add(btnRow);
        dlg.Content = sp;
        dlg.Loaded += (_, _) => { tb.Focus(); tb.SelectAll(); };
        return dlg.ShowDialog() == true ? tb.Text.Trim() : null;
    }

    private async void AiStepEditBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not FrameworkElement { DataContext: AiStepProgressVm vm } || string.IsNullOrEmpty(vm.RunId)) return;
        var cur = _aiState?.Runs?.FirstOrDefault(r => r.RunId == vm.RunId);
        var st = (cur?.Plan?.Steps != null && vm.StepIdx >= 0 && vm.StepIdx < cur.Plan.Steps.Count) ? cur.Plan.Steps[vm.StepIdx] : null;
        if (st == null) return;
        object? patch = null;
        if (st.Op is "shop-buy" or "market-buy" or "warehouse-withdraw")
        {
            var nm = !string.IsNullOrWhiteSpace(st.ItemName) ? st.ItemName : st.Query;
            var maxQ = nm.Contains("箭") ? 5000 : (st.Op == "market-buy" ? 50 : 2000);
            var inp = PromptSmallInputDialog("修改步驟數量", $"修改第 {vm.StepIdx + 1} 步「{nm}」的數量（1 ~ {maxQ}）：", Math.Max(1, st.Qty).ToString());
            if (inp == null) return;
            if (!int.TryParse(inp, out var q) || q < 1) { ShowToast("⚠ 請輸入有效正整數", 3); return; }
            patch = new { qty = Math.Clamp(q, 1, maxQ) };
        }
        else if (st.Op is "group-hunt" or "group-hunt-to-leader")
        {
            var inp = PromptSmallInputDialog("修改抵達後掛機模式", $"第 {vm.StepIdx + 1} 步抵達後模式（輸入 game=內建AUTO / edison=修改器AUTO / none=僅移動）：", string.IsNullOrWhiteSpace(st.AutoMode) ? "game" : st.AutoMode);
            if (inp == null) return;
            var am = inp.ToLowerInvariant();
            if (am is not ("game" or "edison" or "none")) { ShowToast("⚠ 請輸入 game、edison 或 none", 3); return; }
            patch = new { autoMode = am };
        }
        else if (st.Op == "wait")
        {
            var inp = PromptSmallInputDialog("修改等待毫秒", $"第 {vm.StepIdx + 1} 步等待毫秒數（200 ~ 15000）：", (st.Ms > 0 ? st.Ms : 1200).ToString());
            if (inp == null) return;
            if (!int.TryParse(inp, out var ms)) { ShowToast("⚠ 請輸入有效毫秒數", 3); return; }
            patch = new { ms = Math.Clamp(ms, 200, 15000) };
        }
        else if (st.Op == "poly-use")
        {
            var inp = PromptSmallInputDialog("修改變身名稱", $"第 {vm.StepIdx + 1} 步變身造型名稱（例：死亡騎士、白金巡守、解除）：", st.Poly ?? "死亡騎士");
            if (string.IsNullOrWhiteSpace(inp)) return;
            patch = new { poly = inp };
        }
        if (patch == null) return;
        var res = await PostAiApiAsync("plan/update", new { runId = vm.RunId, stepIdx = vm.StepIdx, op = "edit-step", patch });
        if (res != null && res.Ok) { HydrateAiUi(res, force: false); ShowToast(res.Msg ?? "✏ 已更新步驟參數", 3); }
        else if (res != null) ShowToast(res.Msg ?? "⚠ 無法修改步驟", 3.5);
    }, "行內編輯 AI 步驟");

    private async void AiHealthBadge_MouseLeftButtonUp(object sender, MouseButtonEventArgs e) =>
        await SafeUiAsync(() => RunAiFleetAnalyzeAsync(""), "AI 艦隊深度診斷");

    private void AiAnalysisCloseBtn_Click(object sender, RoutedEventArgs e)
    {
        if (AiAnalysisBorder != null) AiAnalysisBorder.Visibility = Visibility.Collapsed;
    }

    private async void AiApMasterBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var res = await PostAiApiAsync("autopilot", new { action = "toggle" });
        if (res != null && res.Ok) { HydrateAiUi(res, force: false); ShowToast(res.Msg ?? "🤖 已切換全自動托管狀態", 4.5); }
    }, "切換 AI 全自動托管");

    private async void AiApDryRunCheck_Changed(object sender, RoutedEventArgs e)
    {
        if (_syncingAiUi || !IsLoaded) return;
        await SafeUiAsync(async () =>
        {
            var res = await PostAiApiAsync("autopilot", new { action = "save", dryRun = AiApDryRunCheck?.IsChecked == true });
            if (res != null && res.Ok) { HydrateAiUi(res, force: false); ShowToast(AiApDryRunCheck?.IsChecked == true ? "👁 AI 托管已切至模擬觀察模式（僅記錄不派發）" : "⚡ AI 托管已切至實戰派發模式", 3.8); }
        }, "切換 AI 托管模擬模式");
    }

    private async void AiApRuleCheck_Changed(object sender, RoutedEventArgs e)
    {
        if (_syncingAiUi || !IsLoaded) return;
        if (sender is not CheckBox cb || cb.Tag is not string rk || string.IsNullOrEmpty(rk)) return;
        await SafeUiAsync(async () =>
        {
            var res = await PostAiApiAsync("autopilot", new { action = "toggle-rule", ruleKey = rk, enabled = cb.IsChecked == true });
            if (res != null && res.Ok) HydrateAiUi(res, force: false);
        }, "切換 AI 托管規則");
    }

    private async void AiApScanBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var res = await PostAiApiAsync("autopilot", new { action = "scan-now" });
        if (res != null && res.Ok)
        {
            HydrateAiUi(res, force: false);
            if (AiApLogPanel != null && (res.Autopilot?.RecentActions?.Count ?? 0) > 0) AiApLogPanel.Visibility = Visibility.Visible;
            ShowToast(res.Msg ?? "🔍 艦隊即時巡檢完畢", 4.5);
        }
    }, "立即執行 AI 全自動托管巡檢");

    private void AiApLogToggleBtn_Click(object sender, RoutedEventArgs e)
    {
        if (AiApLogPanel != null)
            AiApLogPanel.Visibility = AiApLogPanel.Visibility == Visibility.Visible ? Visibility.Collapsed : Visibility.Visible;
    }

    private async void AiApClearLogBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var res = await PostAiApiAsync("autopilot", new { action = "clear-log" });
        if (res != null && res.Ok) { HydrateAiUi(res, force: false); ShowToast(res.Msg ?? "🧹 已清除決策日誌", 3); }
    }, "清除托管日誌");

    private async void AiMemAddBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var txt = (AiMemInputBox?.Text ?? "").Trim();
        if (string.IsNullOrEmpty(txt)) { AiMemInputBox?.Focus(); ShowToast("⚠ 請輸入想讓 AI 長期遵守的戰術規則", 3); return; }
        var res = await PostAiApiAsync("memory", new { action = "add", text = txt });
        if (res != null && res.Ok)
        {
            if (AiMemInputBox != null) AiMemInputBox.Text = "";
            HydrateAiUi(res, force: false);
            ShowToast(res.Msg ?? "🧠 AI 已記住此規則", 4);
        }
    }, "新增 AI 戰術記憶");

    private async void AiMemToggleBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not FrameworkElement { DataContext: AiMemoryVm vm } || string.IsNullOrEmpty(vm.Id)) return;
        var res = await PostAiApiAsync("memory", new { action = "toggle", id = vm.Id });
        if (res != null && res.Ok) HydrateAiUi(res, force: false);
    }, "切換 AI 記憶規則");

    private async void AiMemDelBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not FrameworkElement { DataContext: AiMemoryVm vm } || string.IsNullOrEmpty(vm.Id)) return;
        var res = await PostAiApiAsync("memory", new { action = "delete", id = vm.Id });
        if (res != null && res.Ok) { HydrateAiUi(res, force: false); ShowToast(res.Msg ?? "🗑 已刪除記憶規則", 2.5); }
    }, "刪除 AI 記憶規則");

    private async void AiStepUpBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is FrameworkElement { DataContext: AiStepProgressVm vm }) await UpdateAiPlanStepAsync(vm, "move-up");
    }, "上移步驟");

    private async void AiStepDownBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is FrameworkElement { DataContext: AiStepProgressVm vm }) await UpdateAiPlanStepAsync(vm, "move-down");
    }, "下移步驟");

    private async void AiStepDelBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is FrameworkElement { DataContext: AiStepProgressVm vm }) await UpdateAiPlanStepAsync(vm, "remove");
    }, "刪除步驟");

    private async void AiCharStopBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not FrameworkElement { DataContext: AiCharTaskVm vm } || string.IsNullOrEmpty(vm.TabId)) return;
        var res = await PostAiApiAsync("stop", new { tabIds = new[] { vm.TabId } });
        if (res != null && res.Ok) { HydrateAiUi(res, force: false); ShowToast($"⏹ 已停止「{vm.CharName}」的 AI 任務", 3.5); }
    }, "停止單角 AI 任務");

    private void AiFltBtn_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button btn && btn.Tag is string tag)
        {
            _aiCharFilter = tag;
            _aiLastLiveSig = "";
            RefreshAiLiveLog();
        }
    }

    private void AiCopyAuditBtn_Click(object sender, RoutedEventArgs e)
    {
        var runs = _aiState?.Runs ?? new List<MonitorAiRunItem>();
        var cur = runs.FirstOrDefault(r => r.RunId == _aiSelectedRunId) ?? runs.FirstOrDefault();
        if (cur == null) { ShowToast("目前尚無可複製的 AI 任務紀錄", 3); return; }
        var sb = new StringBuilder();
        sb.AppendLine($"【AI 任務稽核報告】{cur.Plan?.Summary ?? cur.Instruction}");
        var tm = Fmt.UnixMsLocal(cur.At, "yyyy-MM-dd HH:mm:ss", "-");
        sb.AppendLine($"時間：{tm} ｜ 引擎：{cur.Via} ({cur.Model})");
        sb.AppendLine($"總進度：{cur.Stats?.OverallPct ?? 0}% ｜ 已完成 {cur.Stats?.Completed ?? cur.Stats?.Ok ?? 0}/{cur.Stats?.Total ?? cur.TargetCount} ｜ 未完成 {cur.Stats?.Incomplete ?? 0} ｜ 總花費 {cur.Stats?.TotalSpentGold ?? 0:N0} 金");
        sb.AppendLine();
        sb.AppendLine("--- 各步驟進度 ---");
        foreach (var s in cur.StepStats ?? new List<MonitorAiStepStat>())
        {
            var why = (s.FailReasons != null && s.FailReasons.Count > 0)
                ? " ｜ 失敗原因：" + string.Join("；", s.FailReasons.Select(x => $"{x.Reason}×{x.Count}"))
                : "";
            sb.AppendLine($"{s.Idx + 1}. {s.Label} → {s.DoneCount}/{s.TotalChars} ({s.Pct}%){why}");
        }
        sb.AppendLine();
        sb.AppendLine("--- 各角色完成與未完成明細 ---");
        foreach (var c in cur.CharStatesList ?? new List<MonitorAiCharState>())
        {
            var rsn = !string.IsNullOrWhiteSpace(c.UnfinishedReason) ? $" ｜ 未完成原因：{c.UnfinishedReason}" : $" ｜ {c.Detail}";
            sb.AppendLine($"[{(c.Status ?? "").ToUpperInvariant()} {c.ProgressPct}%] {c.CharName} ({c.DoneSteps}/{c.StepTotal}步){rsn}");
        }
        try { Clipboard.SetText(sb.ToString()); ShowToast("📋 已複製完整 AI 任務稽核報告至剪貼簿", 3.5); }
        catch (Exception ex) { ShowToast($"⚠ 複製失敗：{ex.Message}", 4); }
    }

    private async void AiClearRunsBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (MessageBox.Show("確定清除所有 AI 歷史執行紀錄嗎？", "清除 AI 紀錄", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) return;
        Interlocked.Increment(ref _aiStateGen);
        using var resp = await AuthedPostAsync(_http, "/api/monitor/ai/clear", "{}", _cts.Token);
        var txt = await resp.Content.ReadAsStringAsync(_cts.Token);
        var res = JsonSerializer.Deserialize<MonitorAiStatusResponse>(txt, JsonOpts);
        if (res != null && res.Ok) { Interlocked.Increment(ref _aiStateGen); _aiSelectedRunId = ""; _aiLastLiveSig = ""; HydrateAiUi(res, force: false); }
        ShowToast(res?.Msg ?? "🧹 已清除 AI 歷史紀錄", 3.5);
    }, "清除 AI 歷史紀錄");

    private async void AiStopBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        Interlocked.Increment(ref _aiStateGen);
        try { Interlocked.Exchange(ref _activeAiReqCts, null)?.Cancel(); } catch { }
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) return;
        using var resp = await AuthedPostAsync(_http, "/api/monitor/ai/stop", "{}", _cts.Token);
        var txt = await resp.Content.ReadAsStringAsync(_cts.Token);
        var res = JsonSerializer.Deserialize<MonitorAiStatusResponse>(txt, JsonOpts);
        if (res?.Runs != null) { Interlocked.Increment(ref _aiStateGen); HydrateAiUi(res, force: false); }
        ShowToast(res?.Msg ?? "⏹ 已送出停止 AI 動作指令", 4);
    }, "停止 AI 動作");

    private async void AiRefreshBtn_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(async () => { await LoadAiStatusAsync(forceHydrate: false, bypassCooldown: true); ShowToast("↻ 已重新整理 AI 控制狀態", 2.5); }, "刷新 AI 狀態");

    private void AiRunCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_syncingAiUi || !IsLoaded) return;
        if (AiRunCombo?.SelectedItem is AiRunComboOption opt && !string.IsNullOrEmpty(opt.RunId))
        {
            _aiSelectedRunId = opt.RunId;
            RenderAiRunsUi();
        }
    }

    private void AiPresetBtn_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button btn && btn.Tag is string tpl && AiPromptBox != null)
        {
            AiPromptBox.Text = tpl;
            AiPromptBox.Focus();
            AiPromptBox.CaretIndex = tpl.Length;
        }
    }

    private void AiPromptBox_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if ((Keyboard.Modifiers & ModifierKeys.Control) != 0 && e.Key == Key.Enter)
        {
            e.Handled = true;
            _aiPromptHistIdx = -1;
            _ = SafeUiAsync(() => SendAiCommandAsync(AiAutoExecCheck?.IsChecked != false), "AI 智慧執行");
            return;
        }
        if ((Keyboard.Modifiers & ModifierKeys.Alt) != 0 && (e.Key == Key.Up || e.Key == Key.Down || e.SystemKey == Key.Up || e.SystemKey == Key.Down))
        {
            var hist = (_aiState?.Runs ?? new List<MonitorAiRunItem>())
                .Select(r => (r.Instruction ?? "").Trim())
                .Where(s => !string.IsNullOrEmpty(s) && !s.StartsWith("["))
                .Distinct()
                .ToList();
            if (hist.Count == 0 || AiPromptBox == null) return;
            e.Handled = true;
            bool isUp = e.Key == Key.Up || e.SystemKey == Key.Up;
            _aiPromptHistIdx = isUp ? Math.Min(hist.Count - 1, _aiPromptHistIdx + 1) : Math.Max(-1, _aiPromptHistIdx - 1);
            AiPromptBox.Text = _aiPromptHistIdx >= 0 ? hist[_aiPromptHistIdx] : "";
            AiPromptBox.CaretIndex = AiPromptBox.Text.Length;
        }
    }

    // =========================================================================
    // Tab 3: 📦 This AUTO Session Obtained Items List (本次掛機獲取物品列表)
    // =========================================================================

    private static (bool rare, int rank, string badge, SolidColorBrush badgeBrush, SolidColorBrush nameBrush) ClassifyLootItem(AutoLootItemDto it)
    {
        var nm = (it.Name ?? "").Trim();
        var bless = it.Bless & 3;
        var cat = (it.Cat ?? "").Trim().ToLowerInvariant();
        var isEquip = cat is "武器" or "防具" or "weapon" or "armor" or "w" or "a";
        if (bless == 0 || nm.Contains("受祝福") || nm.Contains("祝福的"))
            return (true, 4, "🌟 祝福", Fmt.BrushOf("#FDE68A"), Fmt.BrushOf("#FDE68A"));
        if (it.En > 0 || (nm.Length > 1 && nm[0] == '+' && char.IsDigit(nm[1])))
            return (true, 3, $"✨ +{(it.En > 0 ? it.En.ToString() : "?")}", Fmt.BrushOf("#E9D5FF"), Fmt.BrushOf("#E9D5FF"));
        if (isEquip)
            return (true, 2, "⚔ 裝備", Fmt.BrushOf("#7FF7EA"), Fmt.BrushOf("#7FF7EA"));
        if (LootRareRegex.IsMatch(nm))
            return (true, 2, "📜 稀有", Fmt.BrushOf("#7FF7EA"), Fmt.BrushOf("#7FF7EA"));
        return (false, 1, "📦 一般", Fmt.BrushOf("#9BB0CC"), Fmt.BrushOf("#EEF5FF"));
    }

    private List<CharacterTelemetry> GetLootScopedChars()
    {
        if (_lootScopeKey == "checked") return GetCheckedLiveChars();
        if (_lootScopeKey.StartsWith("char:", StringComparison.Ordinal))
        {
            var ck = _lootScopeKey[5..];
            return _latestChars.Where(c => KeyOf(c) == ck).ToList();
        }
        return _latestChars.ToList();
    }

    private void SyncLootScopeCombo()
    {
        if (LootScopeCombo == null) return;
        var checkedCnt = GetCheckedLiveChars().Count;
        var opts = new List<LootScopeOption>
        {
            new() { Key = "all", Display = $"🌐 全部顯示角色 ({_latestChars.Count}隻)" },
            new() { Key = "checked", Display = $"🎯 僅已勾選帳號 ({checkedCnt}隻)" }
        };
        foreach (var c in _latestChars)
        {
            var ck = KeyOf(c);
            opts.Add(new LootScopeOption
            {
                Key = "char:" + ck,
                Display = $"👤 {c.CharName} ({(c.AutoLootCount > 0 ? c.AutoLootCount + "件" : "0")})"
            });
        }
        if (!opts.Any(o => o.Key == _lootScopeKey))
            opts.Add(new LootScopeOption { Key = _lootScopeKey, Display = "原角色不在線 · 請重新選取" });
        var sig = string.Join("|", opts.Select(o => o.Key + "=" + o.Display));
        if (sig != _lootLastScopeSig && !LootScopeCombo.IsDropDownOpen)
        {
            _lootLastScopeSig = sig;
            _syncingLootUi = true;
            try
            {
                LootScopeCombo.ItemsSource = opts;
                LootScopeCombo.SelectedItem = opts.FirstOrDefault(o => o.Key == _lootScopeKey) ?? opts[0];
            }
            finally { _syncingLootUi = false; }
        }
    }

    private void RefreshAutoLootTab()
    {
        if (LootGrid == null) return;
        SyncLootScopeCombo();

        var allLootTotal = _latestChars.Sum(c => Math.Max(0, c.AutoLootCount));
        if (LootTabItem != null)
        {
            var hdr = allLootTotal > 0 ? $"📦 戰利品 ({allLootTotal:N0})" : "📦 戰利品";
            if (!Equals(LootTabItem.Header, hdr)) LootTabItem.Header = hdr;
        }

        var chars = GetLootScopedChars();
        var perChar = ((LootModeCombo?.SelectedItem as ComboBoxItem)?.Tag as string) == "per-char";
        var rareOnly = LootRareOnlyCheck?.IsChecked == true;
        var query = (LootSearchBox?.Text ?? "").Trim();

        var built = new List<AutoLootDisplayRow>();
        if (perChar)
        {
            foreach (var c in chars)
            {
                if (c.AutoLootItems == null || c.AutoLootItems.Count == 0) continue;
                var sinceTxt = Fmt.UnixMsLocal(c.AutoStartAt, "HH:mm:ss", "—");
                var srv = string.IsNullOrWhiteSpace(c.Server) ? "S2" : c.Server.ToUpperInvariant();
                foreach (var it in c.AutoLootItems)
                {
                    if (it == null || string.IsNullOrWhiteSpace(it.Name)) continue;
                    var cls = ClassifyLootItem(it);
                    if (rareOnly && !cls.rare) continue;
                    if (!string.IsNullOrEmpty(query) && !ContainsCI(it.Name, query) && !ContainsCI(c.CharName, query)) continue;
                    var tm = Fmt.UnixMsLocal(it.At, "HH:mm:ss", "—");
                    built.Add(new AutoLootDisplayRow
                    {
                        Key = $"{KeyOf(c)}|{it.Name}|{it.Bless}|{it.En}",
                        RarityBadge = cls.badge,
                        RarityBrush = cls.badgeBrush,
                        ItemName = it.Name,
                        NameBrush = cls.nameBrush,
                        Count = Math.Max(1, it.Count),
                        CharSummary = $"[{srv}] {c.CharName}",
                        LastAtText = tm,
                        AutoSinceText = sinceTxt,
                        IsRare = cls.rare,
                        RarityRank = cls.rank,
                        LastAtMs = it.At
                    });
                }
            }
        }
        else
        {
            var merged = new Dictionary<string, (AutoLootItemDto sample, int count, long lastAt, long earliestStart, Dictionary<string, int> byChar)>(StringComparer.Ordinal);
            foreach (var c in chars)
            {
                if (c.AutoLootItems == null || c.AutoLootItems.Count == 0) continue;
                foreach (var it in c.AutoLootItems)
                {
                    if (it == null || string.IsNullOrWhiteSpace(it.Name)) continue;
                    var cls = ClassifyLootItem(it);
                    if (rareOnly && !cls.rare) continue;
                    var k = $"{it.Name}|{it.Bless & 3}|{it.En}";
                    var cnt = Math.Max(1, it.Count);
                    if (!merged.TryGetValue(k, out var acc))
                    {
                        acc = (it, 0, 0, c.AutoStartAt, new Dictionary<string, int>(StringComparer.Ordinal));
                    }
                    acc.count += cnt;
                    if (it.At > acc.lastAt) acc.lastAt = it.At;
                    if (c.AutoStartAt > 0 && (acc.earliestStart <= 0 || c.AutoStartAt < acc.earliestStart)) acc.earliestStart = c.AutoStartAt;
                    var cn = string.IsNullOrWhiteSpace(c.CharName) ? "(未命名)" : c.CharName;
                    acc.byChar[cn] = acc.byChar.TryGetValue(cn, out var prevC) ? prevC + cnt : cnt;
                    merged[k] = acc;
                }
            }
            foreach (var kv in merged)
            {
                var acc = kv.Value;
                var cls = ClassifyLootItem(acc.sample);
                var contributors = string.Join(" · ", acc.byChar.OrderByDescending(x => x.Value).Select(x => x.Value > 1 ? $"{x.Key}×{x.Value}" : x.Key));
                if (!string.IsNullOrEmpty(query) && !ContainsCI(acc.sample.Name, query) && !ContainsCI(contributors, query)) continue;
                var tm = Fmt.UnixMsLocal(acc.lastAt, "HH:mm:ss", "—");
                var sinceTxt = Fmt.UnixMsLocal(acc.earliestStart, "HH:mm:ss", "—");
                built.Add(new AutoLootDisplayRow
                {
                    Key = kv.Key,
                    RarityBadge = cls.badge,
                    RarityBrush = cls.badgeBrush,
                    ItemName = acc.sample.Name,
                    NameBrush = cls.nameBrush,
                    Count = acc.count,
                    CharSummary = contributors,
                    LastAtText = tm,
                    AutoSinceText = sinceTxt,
                    IsRare = cls.rare,
                    RarityRank = cls.rank,
                    LastAtMs = acc.lastAt
                });
            }
        }

        built.Sort((a, b) =>
        {
            var c1 = b.RarityRank.CompareTo(a.RarityRank);
            if (c1 != 0) return c1;
            var c2 = b.LastAtMs.CompareTo(a.LastAtMs);
            if (c2 != 0) return c2;
            var c3 = b.Count.CompareTo(a.Count);
            if (c3 != 0) return c3;
            return string.Compare(a.ItemName, b.ItemName, StringComparison.Ordinal);
        });

        var totalPieces = built.Sum(r => r.Count);
        var rarePieces = built.Where(r => r.IsRare).Sum(r => r.Count);
        var charsWithLoot = chars.Count(c => c.AutoLootCount > 0);
        var charsAutoOn = chars.Count(c => c.EdisonAutoOn || c.GameAutoOn);

        if (LootKpiTotalVal != null) LootKpiTotalVal.Text = $"{totalPieces:N0} 件";
        if (LootKpiDistinctVal != null) LootKpiDistinctVal.Text = $"{built.Count:N0} 種";
        if (LootKpiRareVal != null) LootKpiRareVal.Text = $"{rarePieces:N0} 件";
        if (LootKpiCharsVal != null) LootKpiCharsVal.Text = $"{charsWithLoot} / {charsAutoOn} 隻";
        if (LootTableStatusText != null) LootTableStatusText.Text = $"共 {built.Count:N0} 項 · {totalPieces:N0} 件";

        var sig = $"{_lootScopeKey}|{perChar}|{rareOnly}|{query}|" + string.Join(";", built.Select(r => $"{r.Key}:{r.Count}:{r.LastAtMs}:{r.CharSummary}"));
        if (sig == _lootLastSig) return;
        _lootLastSig = sig;

        // Sync in-place by index to preserve scroll position instead of clearing the entire grid
        for (var i = 0; i < built.Count; i++)
        {
            var next = built[i];
            if (i < _lootRows.Count)
            {
                var cur = _lootRows[i];
                if (cur.Key != next.Key || cur.Count != next.Count || cur.LastAtMs != next.LastAtMs || cur.CharSummary != next.CharSummary)
                    _lootRows[i] = next;
            }
            else
            {
                _lootRows.Add(next);
            }
        }
        while (_lootRows.Count > built.Count)
            _lootRows.RemoveAt(_lootRows.Count - 1);

        if (LootEmptyOverlay != null)
        {
            LootEmptyOverlay.Visibility = _lootRows.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
            if (_lootRows.Count == 0 && LootEmptyTitle != null && LootEmptyHint != null)
            {
                if (rareOnly || !string.IsNullOrEmpty(query))
                {
                    LootEmptyTitle.Text = "🔍 篩選條件下無符合物品";
                    LootEmptyHint.Text = "請清除搜尋關鍵字或取消「僅顯示稀有」勾選。";
                }
                else if (_lootScopeKey == "checked" && chars.Count == 0)
                {
                    LootEmptyTitle.Text = "🎯 尚未勾選任何帳號";
                    LootEmptyHint.Text = "請先於「📊 總覽監控」勾選帳號，或切換上方範圍為「全部顯示角色」。";
                }
                else
                {
                    LootEmptyTitle.Text = "📦 尚無本次掛機獲取物品紀錄";
                    LootEmptyHint.Text = "角色啟動修改器 AUTO 或遊戲內建 AUTO 後，凡是打怪拾取的戰利品皆會即時統計於此。";
                }
            }
        }
    }

    private void LootScopeCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_syncingLootUi || !IsLoaded) return;
        if (LootScopeCombo?.SelectedItem is LootScopeOption opt)
        {
            _lootScopeKey = opt.Key;
            _lootLastSig = "";
            RefreshAutoLootTab();
        }
    }

    private void LootModeCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!IsLoaded) return;
        _lootLastSig = "";
        RefreshAutoLootTab();
    }

    private void LootSearchBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (!IsLoaded) return;
        _lootLastSig = "";
        RefreshAutoLootTab();
    }

    private void LootRareOnlyCheck_Changed(object sender, RoutedEventArgs e)
    {
        if (!IsLoaded) return;
        _lootLastSig = "";
        RefreshAutoLootTab();
    }

    private void LootCopyBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_lootRows.Count == 0) { ShowToast("⚠ 目前沒有可複製的掛機獲取物品紀錄", 3.5); return; }
        var sb = new StringBuilder();
        sb.AppendLine($"【Edison 本次掛機獲取物品清單】{DateTime.Now:yyyy-MM-dd HH:mm:ss}");
        foreach (var r in _lootRows)
            sb.AppendLine($"{r.RarityBadge} {r.ItemName} {r.CountText} ｜ {r.CharSummary} · {r.LastAtText}");
        if (TrySetClipboardText(sb.ToString()))
            ShowToast($"📋 已複製 {_lootRows.Count} 項本次掛機獲取物品清單");
        else
            ShowToast("⚠ 複製失敗：剪貼簿暫時被其他程式鎖定");
    }

    private void LootExportCsvBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_lootRows.Count == 0) { ShowToast("⚠ 目前沒有可匯出的掛機獲取物品紀錄", 3.5); return; }
        var dlg = new SaveFileDialog
        {
            Filter = "CSV 檔案 (*.csv)|*.csv",
            FileName = $"EdisonAutoLoot_{DateTime.Now:yyyyMMdd_HHmmss}.csv",
            Title = "匯出本次掛機獲取物品清單"
        };
        if (dlg.ShowDialog() != true) return;
        var sb = new StringBuilder();
        sb.AppendLine("匯出時間,分類稀有度,物品名稱,本次獲取數量,獲取角色明細,最新獲取時間,掛機起算");
        var ts = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss");
        foreach (var r in _lootRows)
            sb.AppendLine(string.Join(",", new[] { Csv(ts), Csv(r.RarityBadge), Csv(r.ItemName), r.Count.ToString(), Csv(r.CharSummary), Csv(r.LastAtText), Csv(r.AutoSinceText) }));
        try
        {
            File.WriteAllText(dlg.FileName, sb.ToString(), new UTF8Encoding(true));
            ShowToast($"💾 已匯出 {_lootRows.Count} 項物品至 {Path.GetFileName(dlg.FileName)}");
        }
        catch (Exception ex) { ShowToast($"⚠ 匯出失敗：{ex.Message}"); }
    }

    private async void LootResetBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var chars = GetLootScopedChars();
        if (chars.Count == 0) { ShowToast("⚠ 目前範圍內沒有可清空的角色", 3.5); return; }
        if (MessageBox.Show(this, $"確定要清空範圍內 {chars.Count} 隻角色的「本次掛機獲取物品列表」重新累計？", "清空本次掛機物品", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes)
            return;
        if (!TargetsStillMatch(chars)) return;
        var res = await SendServerControlAsync("reset-auto-loot", TargetTabs(chars), skipPk: false, staggerMs: 0);
        if (res != null && res.Ok)
            ShowToast($"🧹 已向 {res.DispatchedCount} 隻角色送出清空本次掛機物品指令", 4);
        else
            ShowToast($"⚠ 清空失敗：{res?.Error ?? "中樞未回應"}", 4);
    }, "清空本次掛機物品");

    private async Task<string?> FetchDebugBundleJsonAsync()
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) return null;
        try
        {
            using var resp = await AuthedGetAsync("/api/monitor/debug-bundle", _cts.Token);
            if (!resp.IsSuccessStatusCode) return null;
            return await resp.Content.ReadAsStringAsync(_cts.Token);
        }
        catch { return null; }
    }

    private async void CopyDebugBundleBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var json = await FetchDebugBundleJsonAsync();
        if (string.IsNullOrEmpty(json)) { ShowToast("⚠ 無法取得中樞除錯診斷包"); return; }
        if (TrySetClipboardText(json))
            ShowToast($"📋 已複製完整除錯診斷包（{Math.Round(json.Length / 1024.0, 1)} KB），可直接貼上分析！", 5);
        else
            ShowToast("⚠ 複製失敗：剪貼簿暫時被其他程式鎖定");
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

    private static void OpenFolderSafe(string dir)
    {
        var full = Path.GetFullPath(dir);
        if (!Directory.Exists(full)) return;
        var explorer = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe");
        var psi = new ProcessStartInfo { FileName = File.Exists(explorer) ? explorer : "explorer.exe", UseShellExecute = false };
        psi.ArgumentList.Add(full);
        using var _ = Process.Start(psi);
    }

    private void OpenProjectDirBtn_Click(object sender, RoutedEventArgs e)
    {
        var dir = @"E:\edisonProject";
        if (Directory.Exists(dir)) OpenFolderSafe(dir);
    }

    private void OpenBackupDirBtn_Click(object sender, RoutedEventArgs e)
    {
        var dir = Path.Combine(string.IsNullOrEmpty(_syncDir) ? @"E:\edisonProject\edison-local-sync" : _syncDir, "data", "backups");
        if (Directory.Exists(dir)) OpenFolderSafe(dir);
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
        var empty = string.IsNullOrEmpty(SearchBox.Text);
        SearchPlaceholder.Visibility = empty ? Visibility.Visible : Visibility.Collapsed;
        if (SearchClearBtn != null) SearchClearBtn.Visibility = empty ? Visibility.Collapsed : Visibility.Visible;
        RefreshGridView();
    }

    private void SearchClearBtn_Click(object sender, RoutedEventArgs e)
    {
        SearchBox.Text = "";
        SearchBox.Focus();
    }

    private void Filter_Changed(object sender, RoutedEventArgs e)
    {
        if (!IsLoaded) return;
        RefreshKpiCardHighlights();
        RefreshGridView();
    }

    private void SortCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (CharGrid == null || _restoringRoster) return;
        _rosterReverse = false;
        ApplyRosterSort();
    }

    private void CompactGridToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (CharGrid == null) return;
        var compact = CompactGridToggle?.IsChecked == true;
        var key = compact ? "CharRowCompactStyle" : "CharRowStyle";
        if (TryFindResource(key) is Style st)
            CharGrid.RowStyle = st;
        SaveRoster();
    }

    private void SetTacTab(string tab)
    {
        _activeTacTab = tab;
        UpdateTacWorkbenchUi();
    }

    private void OverviewSurface_SizeChanged(object sender, SizeChangedEventArgs e) => ArrangeSpotControls();

    private void SusToggleBtn_Changed(object sender, RoutedEventArgs e)
    {
        if (SustainedModeBar == null) return;
        SustainedModeBar.Visibility = SusToggleBtn?.IsChecked == true ? Visibility.Visible : Visibility.Collapsed;
    }

    private void ArrangeSpotControls()
    {
        if (OverviewSurface == null || SpotBatchInline == null) return;
        var focus = FocusModeToggle?.IsChecked == true;
        var spot = _activeTacTab == "spot";
        var compact = (spot || _activeTacTab == "all") && OverviewSurface.ActualHeight < 520;
        OverviewKpiStrip.Visibility = focus || compact ? Visibility.Collapsed : Visibility.Visible;
        SpotBatchInline.Visibility = Visibility.Visible;
        // Leave generous room for the character table while keeping the 3-zone spot workbench crisp.
        OverviewWorkbenchCard.MaxHeight = spot || _activeTacTab == "all"
            ? Math.Max(155, OverviewSurface.ActualHeight - (compact ? 230 : 310)) : double.PositiveInfinity;
    }

    private void UpdateTacWorkbenchUi()
    {
        if (TacPaneMove == null) return;
        var isAll = _activeTacTab == "all";
        TacPaneMove.Visibility = (isAll || _activeTacTab == "move") ? Visibility.Visible : Visibility.Collapsed;
        TacPaneHunt.Visibility = (isAll || _activeTacTab == "hunt") ? Visibility.Visible : Visibility.Collapsed;
        TacPaneFollow.Visibility = (isAll || _activeTacTab == "follow") ? Visibility.Visible : Visibility.Collapsed;
        TacPaneFind.Visibility = (isAll || _activeTacTab == "find") ? Visibility.Visible : Visibility.Collapsed;
        TacPaneParty.Visibility = (isAll || _activeTacTab == "party") ? Visibility.Visible : Visibility.Collapsed;
        if (TacPaneSpot != null) TacPaneSpot.Visibility = (isAll || _activeTacTab == "spot") ? Visibility.Visible : Visibility.Collapsed;
        ArrangeSpotControls();

        StyleTacNavButton(TacMoveBtn, _activeTacTab == "move", "#38BDF8", "#102130");
        StyleTacNavButton(TacHuntBtn, _activeTacTab == "hunt", "#2DD4BF", "#0D2426");
        StyleTacNavButton(TacFollowBtn, _activeTacTab == "follow", "#A78BFA", "#1C152B");
        StyleTacNavButton(TacFindBtn, _activeTacTab == "find", "#FB923C", "#26170D");
        StyleTacNavButton(TacPartyBtn, _activeTacTab == "party", "#34D399", "#0D241E");
        StyleTacNavButton(TacSpotBtn, _activeTacTab == "spot", "#5EEAD4", "#0D262A");

        if (TacExpandAllBtn != null)
        {
            TacExpandAllBtn.BorderBrush = Fmt.BrushOf(isAll ? "#2DD4BF" : "#252E42");
            TacExpandAllBtn.Foreground = Fmt.BrushOf(isAll ? "#5EEAD4" : "#CBD5E1");
        }
        if (TacCollapseBtn != null)
        {
            var none = _activeTacTab == "none";
            TacCollapseBtn.Content = none ? "▾ 展開" : "▴ 收合";
            TacCollapseBtn.BorderBrush = Fmt.BrushOf(none ? "#2DD4BF" : "#252E42");
        }
    }

    private static void StyleTacNavButton(Button? btn, bool active, string accentHex, string activeBgHex)
    {
        if (btn == null) return;
        btn.Background = active ? Fmt.BrushOf(activeBgHex) : Brushes.Transparent;
        btn.BorderBrush = active ? Fmt.BrushOf(accentHex) : Brushes.Transparent;
        btn.Foreground = Fmt.BrushOf(active ? "#FFFFFF" : "#9BB4D6");
    }

    private void RefreshTacTabIndicators()
    {
        if (TacMoveBtn == null) return;
        // 1. Move All
        var maTag = "";
        if (_moveAll.Active)
        {
            var inF = _moveAll.MovingCount + _moveAll.QueuedCount;
            if (_moveAll.UnarrivedCount > 0 && inF == 0) maTag = $" · ⚠{_moveAll.UnarrivedCount}未到";
            else if (inF > 0) maTag = $" · {_moveAll.ArrivedCount}/{_moveAll.MoverCount}";
            else maTag = " · ✓全到";
        }
        TacMoveBtn.Content = $"📍 全體前往{maTag}";

        // 2. Group Hunt
        var ghCnt = !_moveAll.Active ? _latestChars.Count(c => !string.IsNullOrEmpty(c.GroupHuntStage)) : 0;
        TacHuntBtn.Content = ghCnt > 0 ? $"🗺 群體掛機 · {ghCnt}移動" : "🗺 群體掛機";

        // 3. Follow Char
        TacFollowBtn.Content = _followChar.Active ? $"🧲 全體跟隨 · {_followChar.ActiveFollowerCount}跟" : "🧲 全體跟隨";

        // 4. Group Find
        var gfCnt = _latestChars.Count(c => !string.IsNullOrEmpty(c.GroupFindStage));
        var spotted = GfSpottedBanner?.Visibility == Visibility.Visible;
        TacFindBtn.Content = spotted ? "🔎 全隊尋人 · 🎯尋獲" : (gfCnt > 0 ? $"🔎 全隊尋人 · {gfCnt}尋" : "🔎 全隊尋人");

        // 5. Auto Party
        var apCnt = _latestChars.Count(c => !string.IsNullOrEmpty(c.AutoPartyStage));
        TacPartyBtn.Content = apCnt > 0 ? $"🤝 自動組隊 · {apCnt}入隊" : (_autoParty.Enabled ? "🤝 自動組隊 · ON" : "🤝 自動組隊");

        // 6. Per-Char Hunting Spot Quick Setup
        if (TacSpotBtn != null)
        {
            var sum = _charSpots?.Summary;
            var asg = sum?.AssignedCount ?? 0;
            var tot = sum?.TotalOnline ?? _latestChars.Count;
            TacSpotBtn.Content = asg > 0 ? $"🎯 練功點設置 · {asg}/{tot}" : "🎯 練功點設置";
        }
    }

    private void ComputeOperationalStatus(List<CharacterTelemetry> chars)
    {
        var abnKeys = new HashSet<string>(StringComparer.Ordinal);
        var details = new List<string>();
        int total = chars.Count, normal = 0, autoStop = 0, wrongMap = 0, offlineDead = 0, spotAttention = 0, standby = 0;

        // Priority 1: Active MoveAll expected map per character
        var moveAllMapByKey = new Dictionary<string, int>(StringComparer.Ordinal);
        var moveAllActiveMovingByKey = new Dictionary<string, int>(StringComparer.Ordinal);
        if (_moveAll != null && _moveAll.Active && _moveAll.Members != null)
        {
            foreach (var m in _moveAll.Members)
            {
                if (m == null || m.Status == "self" || m.Status == "skipped") continue;
                var expMap = m.TargetMapId ?? (_moveAll.Kind != "multi-leader" ? _moveAll.MapId : null);
                if (!expMap.HasValue) continue;
                if (!string.IsNullOrWhiteSpace(m.CharKey)) moveAllMapByKey[m.CharKey] = expMap.Value;
                if (!string.IsNullOrWhiteSpace(m.TabId)) moveAllMapByKey[m.TabId] = expMap.Value;
                if (!_moveAll.AllArrived && m.Status != "arrived")
                {
                    if (!string.IsNullOrWhiteSpace(m.CharKey)) moveAllActiveMovingByKey[m.CharKey] = expMap.Value;
                    if (!string.IsNullOrWhiteSpace(m.TabId)) moveAllActiveMovingByKey[m.TabId] = expMap.Value;
                }
            }
        }

        // Priority 2 & 3: Majority hunting map per (Server, SquadChannel) and per Server
        var chMapCounts = new Dictionary<string, Dictionary<int, int>>(StringComparer.OrdinalIgnoreCase);
        var srvMapCounts = new Dictionary<string, Dictionary<int, int>>(StringComparer.OrdinalIgnoreCase);
        foreach (var c in chars)
        {
            if (c.CharSpot is { Assigned: true }) continue;
            if (!c.Online || c.Stale || !c.InWorld || c.IsEffectivelyDead || c.Reconnecting) continue;
            if (!(c.EdisonAutoOn || c.GameAutoOn)) continue;
            if (string.Equals(c.ZoneKind, "safe", StringComparison.OrdinalIgnoreCase)) continue;
            if (!c.MapId.HasValue) continue;
            var srv = string.IsNullOrWhiteSpace(c.Server) ? "s2" : c.Server;
            var mid = c.MapId.Value;
            if (!srvMapCounts.TryGetValue(srv, out var sd)) { sd = new Dictionary<int, int>(); srvMapCounts[srv] = sd; }
            sd[mid] = sd.TryGetValue(mid, out var sc) ? sc + 1 : 1;
            if (c.SquadChannel > 0 && !string.Equals(c.SquadRole, "off", StringComparison.OrdinalIgnoreCase))
            {
                var ck = $"{srv}:{c.SquadChannel}";
                if (!chMapCounts.TryGetValue(ck, out var cd)) { cd = new Dictionary<int, int>(); chMapCounts[ck] = cd; }
                cd[mid] = cd.TryGetValue(mid, out var cc) ? cc + 1 : 1;
            }
        }
        static int? ResolveConsensus(Dictionary<int, int> counts, int minTotal)
        {
            int tot = 0, bestMap = -1, bestCnt = 0;
            foreach (var kv in counts) { tot += kv.Value; if (kv.Value > bestCnt) { bestCnt = kv.Value; bestMap = kv.Key; } }
            return (tot >= minTotal && bestCnt * 100 >= tot * 60) ? bestMap : null;
        }
        var chConsensus = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var kv in chMapCounts) { var m = ResolveConsensus(kv.Value, 2); if (m.HasValue) chConsensus[kv.Key] = m.Value; }
        var srvConsensus = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var kv in srvMapCounts) { var m = ResolveConsensus(kv.Value, 3); if (m.HasValue) srvConsensus[kv.Key] = m.Value; }

        foreach (var c in chars)
        {
            var key = KeyOf(c);
            var nm = StripCloudPrefix(c.CharName);
            if (!c.Online || c.Stale || !c.InWorld || c.IsEffectivelyDead || c.Reconnecting)
            {
                offlineDead++;
                abnKeys.Add(key);
                var r = c.IsEffectivelyDead ? "角色死亡" : (c.Reconnecting ? "斷線重連中" : (!c.Online || c.Stale ? "分頁離線" : "尚未進入遊戲世界"));
                if (details.Count < 14) details.Add($"• {nm}：{r}");
                continue;
            }
            if (c.ManualTakeover)
            {
                standby++;
                normal++;
                continue;
            }

            // Per-character grinding spot assignment takes precedence over fleet consensus
            // and stale MoveAll missions. Server already verified map + radius + AUTO for hunting/fallback-active.
            var cs = c.CharSpot;
            if (cs is { Assigned: true })
            {
                if (cs.Stage is "hunting" or "fallback-active")
                {
                    normal++;
                    continue;
                }
                var inActiveMoveAll = (!string.IsNullOrWhiteSpace(c.CharKey) && moveAllActiveMovingByKey.ContainsKey(c.CharKey))
                    || (!string.IsNullOrWhiteSpace(c.TabId) && moveAllActiveMovingByKey.ContainsKey(c.TabId))
                    || moveAllActiveMovingByKey.ContainsKey(key);
                if (!inActiveMoveAll)
                {
                    if (cs.NeedsAttention || cs.Stage is "blocked" or "recovering" or "resting" or "waiting-gold" or "drifted")
                    {
                        spotAttention++;
                        abnKeys.Add(key);
                        if (details.Count < 14)
                        {
                            var prog = cs.ProgressText;
                            var msg = string.IsNullOrWhiteSpace(prog) ? cs.StageLabel : $"{cs.StageLabel} · {prog}";
                            details.Add($"• {nm}：{msg}");
                        }
                        continue;
                    }
                    if (!cs.Running
                        || cs.Stage is "schedule-rest" or "guard-off" or "pk-paused" or "waiting-task" or "boot-wait"
                            or "boot-deploying" or "moving" or "waiting-return" or "returning" or "town-recover"
                            or "reviving" or "paused" or "stopped" or "idle"
                        || (cs.Stage == "at-spot" && (string.Equals(cs.AutoMode, "none", StringComparison.OrdinalIgnoreCase)
                            || string.Equals(c.ZoneKind, "safe", StringComparison.OrdinalIgnoreCase))))
                    {
                        standby++;
                        normal++;
                        continue;
                    }
                    if (cs.Stage == "at-spot")
                    {
                        autoStop++;
                        abnKeys.Add(key);
                        if (details.Count < 14) details.Add($"• {nm}：已到練功點但 AUTO 停止");
                        continue;
                    }
                }
            }

            var hasAuto = c.EdisonAutoOn || c.GameAutoOn;
            bool isWrongMap = false;
            string mapReason = "";
            if (string.Equals(c.ZoneKind, "safe", StringComparison.OrdinalIgnoreCase))
            {
                isWrongMap = true;
                var mLbl = string.IsNullOrWhiteSpace(c.MapName) ? (c.MapId.HasValue ? $"圖{c.MapId}" : "安全區") : c.MapName;
                mapReason = $"位於安全區（{mLbl}）";
            }
            else if (c.HitReturnStage is "waiting-return" or "returning" or "stopped-limit")
            {
                isWrongMap = true;
                mapReason = "被打飛離開掛機點";
            }
            else if (c.MapId.HasValue)
            {
                int? expMap = null;
                if (!string.IsNullOrWhiteSpace(c.CharKey) && moveAllActiveMovingByKey.TryGetValue(c.CharKey, out var maActM)) expMap = maActM;
                else if (!string.IsNullOrWhiteSpace(c.TabId) && moveAllActiveMovingByKey.TryGetValue(c.TabId, out var maActT)) expMap = maActT;
                else if (cs is { Assigned: true, MapId: int spotMap }) expMap = spotMap;
                else if (!string.IsNullOrWhiteSpace(c.CharKey) && moveAllMapByKey.TryGetValue(c.CharKey, out var maM)) expMap = maM;
                else if (!string.IsNullOrWhiteSpace(c.TabId) && moveAllMapByKey.TryGetValue(c.TabId, out var maT)) expMap = maT;
                else
                {
                    var srv = string.IsNullOrWhiteSpace(c.Server) ? "s2" : c.Server;
                    var ck = $"{srv}:{c.SquadChannel}";
                    if (c.SquadChannel > 0 && !string.Equals(c.SquadRole, "off", StringComparison.OrdinalIgnoreCase) && chConsensus.TryGetValue(ck, out var cm)) expMap = cm;
                    else if (srvConsensus.TryGetValue(srv, out var sm)) expMap = sm;
                }
                if (expMap.HasValue && c.MapId.Value != expMap.Value)
                {
                    isWrongMap = true;
                    var curLbl = string.IsNullOrWhiteSpace(c.MapName) ? $"圖{c.MapId.Value}" : $"{c.MapName}(圖{c.MapId.Value})";
                    mapReason = $"地圖不對（目前 {curLbl}，預期 圖{expMap.Value}）";
                }
            }

            if (!isWrongMap && hasAuto)
            {
                normal++;
            }
            else if (isWrongMap)
            {
                wrongMap++;
                abnKeys.Add(key);
                if (details.Count < 14) details.Add($"• {nm}：{(hasAuto ? mapReason : $"{mapReason} 且 AUTO 停止")}");
            }
            else
            {
                autoStop++;
                abnKeys.Add(key);
                if (details.Count < 14) details.Add($"• {nm}：AUTO 停止");
            }
        }

        _lastOpTotalCnt = total;
        _lastOpNormalCnt = normal;
        _lastOpAbnormalCnt = total - normal;
        _lastOpAutoStopCnt = autoStop;
        _lastOpWrongMapCnt = wrongMap;
        _lastOpOfflineDeadCnt = offlineDead;
        _lastOpSpotAttentionCnt = spotAttention;
        _lastOpStandbyCnt = standby;
        _lastOpAbnormalKeys = abnKeys;
        _lastOpAbnormalDetails = details;
    }

    private void RefreshOperationalStatusUi()
    {
        if (FilterOpAbn != null)
        {
            FilterOpAbn.Content = $"異常 ({_lastOpAbnormalCnt})";
            FilterOpAbn.Foreground = _lastOpAbnormalCnt > 0 ? Fmt.BrushOf("#FB7185") : Fmt.BrushOf("#B8C4D8");
        }
        if (KpiCardOpStatus == null) return;

        int total = _lastOpTotalCnt, normal = _lastOpNormalCnt, abn = _lastOpAbnormalCnt;
        string accentHex, iconBg, iconChar, pillTxt, valHex, cardBg;
        if (total == 0)
        {
            accentHex = "#64748B"; iconBg = "#171E2C"; iconChar = "○"; pillTxt = "○ 待命"; valHex = "#94A3B8"; cardBg = "#111622";
        }
        else if (abn == 0)
        {
            accentHex = "#10B981"; iconBg = "#0C2820"; iconChar = "✓"; pillTxt = "● 正常"; valHex = "#34D399"; cardBg = "#0D1815";
        }
        else if (normal > 0)
        {
            accentHex = "#F59E0B"; iconBg = "#2B1D0A"; iconChar = "!"; pillTxt = $"⚠ 異常 {abn}"; valHex = "#FBBF24"; cardBg = "#1B150C";
        }
        else
        {
            accentHex = "#F43F5E"; iconBg = "#2F101A"; iconChar = "✕"; pillTxt = "✕ 全異常"; valHex = "#FB7185"; cardBg = "#1E0F15";
        }

        KpiOpAccent.Background = Fmt.BrushOf(accentHex);
        KpiCardOpStatus.Background = Fmt.BrushOf(cardBg);
        KpiOpIconBorder.Background = Fmt.BrushOf(iconBg);
        KpiOpIconBorder.BorderBrush = Fmt.BrushOf(accentHex);
        KpiOpIconText.Text = iconChar;
        KpiOpIconText.Foreground = Fmt.BrushOf(valHex);
        KpiOpStatusPill.Text = pillTxt;
        KpiOpStatusPill.Foreground = Fmt.BrushOf(valHex);
        KpiOpVal.Text = $"{normal} / {total}";
        KpiOpVal.Foreground = Fmt.BrushOf(valHex);

        if (total == 0)
        {
            KpiOpSub.Text = "尚無角色連線";
            KpiOpSub.Foreground = Fmt.BrushOf("#94A9C7");
        }
        else if (abn == 0)
        {
            KpiOpSub.Text = _lastOpStandbyCnt > 0
                ? $"狩獵 {normal - _lastOpStandbyCnt} · 待命/移動 {_lastOpStandbyCnt}"
                : $"全體正常狩獵中（共 {total} 隻）";
            KpiOpSub.Foreground = Fmt.BrushOf("#6EE7B7");
        }
        else
        {
            var parts = new List<string>();
            if (_lastOpAutoStopCnt > 0) parts.Add($"AUTO停 {_lastOpAutoStopCnt}");
            if (_lastOpSpotAttentionCnt > 0) parts.Add($"練功待查 {_lastOpSpotAttentionCnt}");
            if (_lastOpWrongMapCnt > 0) parts.Add($"地圖不對 {_lastOpWrongMapCnt}");
            if (_lastOpOfflineDeadCnt > 0) parts.Add($"離線/死 {_lastOpOfflineDeadCnt}");
            KpiOpSub.Text = string.Join(" · ", parts);
            KpiOpSub.Foreground = Fmt.BrushOf(normal > 0 ? "#FDE68A" : "#FDA4AF");
        }

        if (KpiOpBarFill != null && KpiOpBarFill.Parent is FrameworkElement track)
        {
            var w = track.ActualWidth > 10 ? track.ActualWidth : 140;
            var pct = total > 0 ? Math.Clamp((double)normal / total, 0, 1) : 0;
            KpiOpBarFill.Width = Math.Round(w * pct);
            KpiOpBarFill.Background = Fmt.BrushOf(accentHex);
        }

        if (total == 0)
            KpiCardOpStatus.ToolTip = "總覽運作狀態：目前尚無角色連線";
        else if (abn == 0)
            KpiCardOpStatus.ToolTip = _lastOpStandbyCnt > 0
                ? $"✅ 正常狩獵 {normal - _lastOpStandbyCnt} 隻，待命、移動或依設定暫停 {_lastOpStandbyCnt} 隻"
                : $"✅ 全體 {total} 隻角色皆正常開啟 AUTO 並在正確地圖狩獵中";
        else
        {
            var more = abn > _lastOpAbnormalDetails.Count ? $"\n…另有 {abn - _lastOpAbnormalDetails.Count} 隻" : "";
            var head = _lastOpStandbyCnt > 0
                ? $"運作狀態：正常狩獵 {normal - _lastOpStandbyCnt} 隻，待命/移動 {_lastOpStandbyCnt} 隻，異常 {abn} 隻"
                : $"運作狀態：正常狩獵 {normal} / 共 {total} 隻（異常 {abn} 隻）";
            KpiCardOpStatus.ToolTip = head + "\n" +
                string.Join("\n", _lastOpAbnormalDetails) + more + "\n\n👉 點擊立即篩選顯示異常角色";
        }
    }

    private void KpiCardOpStatus_Click(object sender, MouseButtonEventArgs e)
    {
        if (FilterOpAbn == null) return;
        if (_lastOpAbnormalCnt > 0 && FilterOpAbn.IsChecked != true)
            FilterOpAbn.IsChecked = true;
        else
            FilterAll.IsChecked = true;
        RefreshKpiCardHighlights();
        RefreshGridView();
    }

    private void RefreshAttackerBlacklistUi()
    {
        var items = _attackerBlacklist?.Items ?? new List<AttackerBlacklistItem>();
        var totCnt = items.Count;
        var totHits = _attackerBlacklist?.TotalHits ?? items.Sum(x => x?.HitCount ?? 0);
        if (AttackerBlacklistTabItem != null)
            AttackerBlacklistTabItem.Header = totCnt > 0 ? $"☠ 黑名單 ({totCnt})" : "☠ 黑名單";
        if (BlacklistHeaderBtn != null)
            BlacklistHeaderBtn.Content = totCnt > 0 ? $"☠ 黑名單 ({totCnt})" : "☠ 黑名單";
        if (BlkSummaryText != null)
            BlkSummaryText.Text = $"共 {totCnt} 名 · 累計遭受攻擊 {totHits} 次";
        if (AttackerBlacklistGrid == null) return;

        var q = (BlkSearchBox?.Text ?? "").Trim();
        var selId = (AttackerBlacklistGrid.SelectedItem as AttackerBlacklistRowVm)?.Id ?? "";
        _attackerBlRows.Clear();
        AttackerBlacklistRowVm? reselect = null;
        foreach (var it in items)
        {
            if (it == null || string.IsNullOrWhiteSpace(it.Name)) continue;
            var vicList = it.Victims != null && it.Victims.Count > 0 ? string.Join("、", it.Victims.Take(4)) : it.LastVictim;
            if (it.Victims != null && it.Victims.Count > 4) vicList += $" (+{it.Victims.Count - 4})";
            var mapLbl = !string.IsNullOrWhiteSpace(it.LastMapName) ? it.LastMapName : (it.LastMapId.HasValue ? $"圖{it.LastMapId}" : "—");
            var locTxt = it.LastMapId.HasValue
                ? (it.LastX.HasValue && it.LastY.HasValue ? $"{mapLbl} ({it.LastX},{it.LastY})" : $"{mapLbl} [圖{it.LastMapId}]")
                : mapLbl;
            if (!string.IsNullOrEmpty(q)
                && !ContainsCI(it.Name, q) && !ContainsCI(it.Clan, q)
                && !ContainsCI(vicList, q) && !ContainsCI(locTxt, q) && !ContainsCI(it.Note, q))
                continue;
            var srcLabel = it.Manual ? "手動加入" : (it.IsPet ? "寵物攻擊" : (it.LastSource switch
            {
                "wpnMagic" => "魔法武器",
                "rangeSkill" or "aoeDmg" => "範圍魔法",
                _ => "直接攻擊"
            }));
            var dmgTxt = it.Manual ? "手動" : (it.LastDamage.HasValue ? $"{srcLabel} · {it.LastDamage}" : srcLabel);
            var timeTxt = Fmt.UnixMsLocal(it.LastAt, "MM-dd HH:mm:ss", "—");
            var vm = new AttackerBlacklistRowVm
            {
                Id = it.Id,
                ServerTag = (it.Server ?? "s2").ToUpperInvariant(),
                Name = it.Name,
                Clan = string.IsNullOrWhiteSpace(it.Clan) ? "—" : it.Clan,
                HitCountText = it.Manual && it.HitCount == 0 ? "手動" : $"{it.HitCount} 次",
                VictimText = string.IsNullOrWhiteSpace(vicList) ? "—" : vicList,
                LocationText = locTxt,
                DamageSourceText = dmgTxt,
                LastTimeText = timeTxt,
                Note = it.Note ?? "",
                Raw = it
            };
            _attackerBlRows.Add(vm);
            if (!string.IsNullOrEmpty(selId) && vm.Id == selId) reselect = vm;
        }
        if (reselect != null) AttackerBlacklistGrid.SelectedItem = reselect;
    }

    private void ApplyAttackerBlacklistResponse(string body, string fallbackToast)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            var root = doc.RootElement;
            if (root.TryGetProperty("attackerBlacklist", out var blEl))
            {
                var parsed = JsonSerializer.Deserialize<MonitorAttackerBlacklistState>(blEl.GetRawText());
                if (parsed != null)
                {
                    _attackerBlacklist = parsed;
                    RefreshAttackerBlacklistUi();
                }
            }
            var msg = root.TryGetProperty("msg", out var mEl) ? mEl.GetString() : null;
            ShowToast(!string.IsNullOrWhiteSpace(msg) ? msg : fallbackToast, 4);
        }
        catch
        {
            ShowToast(fallbackToast, 4);
        }
    }

    private void BlkSearchBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (IsLoaded) RefreshAttackerBlacklistUi();
    }

    private async void BlkAddBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var name = (BlkAddNameBox?.Text ?? "").Trim();
        if (string.IsNullOrEmpty(name)) { ShowToast("⚠ 請輸入要加入黑名單的玩家名稱", 3.5); return; }
        var srv = (BlkAddSrvCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "s3";
        var clan = (BlkAddClanBox?.Text ?? "").Trim();
        var note = (BlkAddNoteBox?.Text ?? "").Trim();
        var (code, txt) = await PostMonitorJsonAsync("/api/monitor/attacker-blacklist", new { action = "add", name, server = srv, clan, note });
        if (code == 200)
        {
            if (BlkAddNameBox != null) BlkAddNameBox.Text = "";
            if (BlkAddClanBox != null) BlkAddClanBox.Text = "";
            if (BlkAddNoteBox != null) BlkAddNoteBox.Text = "";
            ApplyAttackerBlacklistResponse(txt, $"☠ 已加入黑名單：{name}");
        }
        else ShowToast($"⚠ 加入黑名單失敗（HTTP {code}）", 4);
    }, "手動加入攻擊黑名單");

    private async void BlkSyncTabsBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/attacker-blacklist", new { action = "sync-tabs", replace = false });
        ApplyAttackerBlacklistResponse(txt, "⚡ 已同步黑名單至全部連線分頁");
    }, "同步攻擊黑名單至分頁");

    private void BlkCopyBtn_Click(object sender, RoutedEventArgs e)
    {
        var names = _attackerBlRows.Select(r => r.Name).Where(n => !string.IsNullOrWhiteSpace(n)).Distinct().ToList();
        if (names.Count == 0) { ShowToast("目前沒有黑名單可複製", 3); return; }
        try { Clipboard.SetText(string.Join("\r\n", names)); ShowToast($"📋 已複製 {names.Count} 名黑名單玩家至剪貼簿", 3.5); }
        catch { ShowToast("⚠ 複製剪貼簿失敗", 3); }
    }

    private async void BlkRemoveBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (AttackerBlacklistGrid?.SelectedItem is not AttackerBlacklistRowVm row) { ShowToast("⚠ 請先點選要移出的黑名單列", 3.5); return; }
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/attacker-blacklist", new { action = "remove", id = row.Id });
        ApplyAttackerBlacklistResponse(txt, $"🗑 已移出黑名單：{row.Name}");
    }, "移出攻擊黑名單");

    private async void BlkClearBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (_attackerBlRows.Count == 0) return;
        if (MessageBox.Show($"確定要清空全部 {_attackerBlRows.Count} 筆攻擊者黑名單紀錄嗎？", "清空確認", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return;
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/attacker-blacklist", new { action = "clear" });
        ApplyAttackerBlacklistResponse(txt, "🧹 已清空攻擊黑名單");
    }, "清空攻擊黑名單");

    private void BlkRowFindPlayer_Click(object sender, RoutedEventArgs e)
    {
        if (AttackerBlacklistGrid?.SelectedItem is not AttackerBlacklistRowVm row) return;
        MainTabs.SelectedItem = OverviewTabItem;
        SetTacTab("find");
        if (GfTargetBox != null) GfTargetBox.Text = row.Name;
        if (row.Raw.LastMapId.HasValue && GfMapBox != null) GfMapBox.Text = row.Raw.LastMapId.Value.ToString();
        if (row.Raw.LastX.HasValue && GfXBox != null) GfXBox.Text = row.Raw.LastX.Value.ToString();
        if (row.Raw.LastY.HasValue && GfYBox != null) GfYBox.Text = row.Raw.LastY.Value.ToString();
        ShowToast($"🔎 已將「{row.Name}」帶入全隊尋人目標", 4);
    }

    private void BlkRowMoveToSpot_Click(object sender, RoutedEventArgs e)
    {
        if (AttackerBlacklistGrid?.SelectedItem is not AttackerBlacklistRowVm row || !row.Raw.LastMapId.HasValue)
        {
            ShowToast("⚠ 此筆黑名單沒有出沒地圖座標", 3.5);
            return;
        }
        MainTabs.SelectedItem = OverviewTabItem;
        SetTacTab("move");
        _syncingMaUi = true;
        try
        {
            if (MaMapBox != null) MaMapBox.Text = row.Raw.LastMapId.Value.ToString();
            if (MaXBox != null) MaXBox.Text = row.Raw.LastX.HasValue ? row.Raw.LastX.Value.ToString() : "";
            if (MaYBox != null) MaYBox.Text = row.Raw.LastY.HasValue ? row.Raw.LastY.Value.ToString() : "";
        }
        finally { _syncingMaUi = false; }
        ShowToast($"📍 已帶入「{row.Name}」出沒地點：{row.LocationText}", 4);
    }

    private async void BlkRowEditNote_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (AttackerBlacklistGrid?.SelectedItem is not AttackerBlacklistRowVm row) return;
        var next = ShowDarkPromptDialog("✎ 編輯黑名單備註", $"為「{row.Name}」填寫備註（如敵盟、裝備特徵等）：", row.Note);
        if (next == null) return;
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/attacker-blacklist", new { action = "note", id = row.Id, note = next });
        ApplyAttackerBlacklistResponse(txt, "✓ 已更新備註");
    }, "編輯黑名單備註");

    private void BlkRowCopyName_Click(object sender, RoutedEventArgs e)
    {
        if (AttackerBlacklistGrid?.SelectedItem is not AttackerBlacklistRowVm row) return;
        try { Clipboard.SetText(row.Name); ShowToast($"📋 已複製：{row.Name}", 3); } catch { }
    }

    private void BlacklistHeaderBtn_Click(object sender, RoutedEventArgs e)
    {
        if (AttackerBlacklistTabItem != null) MainTabs.SelectedItem = AttackerBlacklistTabItem;
    }

    private void FocusModeToggle_Changed(object sender, RoutedEventArgs e)
    {
        var on = FocusModeToggle?.IsChecked == true;
        var vis = on ? Visibility.Collapsed : Visibility.Visible;
        if (HeaderTier2Bar != null) HeaderTier2Bar.Visibility = vis;
        if (OverviewKpiStrip != null) OverviewKpiStrip.Visibility = vis;
        if (OverviewWorkbenchCard != null) OverviewWorkbenchCard.Visibility = vis;
        ArrangeSpotControls();
        if (FocusModeToggle != null) FocusModeToggle.Content = on ? "⛶ 退出專注" : "⛶ 專注";
        if (IsLoaded)
            ShowToast(on ? "⛶ 已進入「專注監控模式」（Alt+Z 可隨時還原上方戰術與 KPI 面板）" : "已還原完整指揮控制台視圖", 3.5);
    }

    private void ToggleFocusMode()
    {
        if (FocusModeToggle == null) return;
        FocusModeToggle.IsChecked = !(FocusModeToggle.IsChecked == true);
    }

    private void BlkRowRemove_Click(object sender, RoutedEventArgs e) => BlkRemoveBtn_Click(sender, e);

    private void RefreshKpiCardHighlights()
    {
        if (KpiCardOnline == null) return;
        var sortIdx = SortCombo?.SelectedIndex ?? 0;
        var isAlertFlt = FilterAlert?.IsChecked == true;
        var isAutoFlt = FilterAuto?.IsChecked == true;
        var isOpAbnFlt = FilterOpAbn?.IsChecked == true;
        if (KpiCardOpStatus != null)
        {
            var opBorder = isOpAbnFlt ? "#38BDF8"
                : (_lastOpTotalCnt == 0 ? "#1D2434"
                : (_lastOpAbnormalCnt == 0 ? "#184737"
                : (_lastOpNormalCnt > 0 ? "#854D0E" : "#9F1239")));
            KpiCardOpStatus.BorderBrush = Fmt.BrushOf(opBorder);
        }
        KpiCardOnline.BorderBrush = Fmt.BrushOf(_lastAlertCnt > 0 ? "#881337" : "#1D2434");
        KpiCardGold.BorderBrush = Fmt.BrushOf(sortIdx == 2 ? "#2DD4BF" : "#1D2434");
        KpiCardGold10m.BorderBrush = Fmt.BrushOf(sortIdx == 1 ? "#F59E0B" : "#4A3918");
        if (KpiCardGoldNet != null)
        {
            var isNetLoss = _lastSummary.TotalGoldNet10m < 0;
            KpiCardGoldNet.BorderBrush = Fmt.BrushOf((sortIdx == 7 || sortIdx == 8) ? (isNetLoss ? "#FB7185" : "#34D399") : (isNetLoss ? "#5E1E2B" : "#184737"));
        }
        KpiCardExp10m.BorderBrush = Fmt.BrushOf(sortIdx == 3 ? "#38BDF8" : "#1D2434");
        KpiCardAuto.BorderBrush = Fmt.BrushOf((isAutoFlt || isAlertFlt) ? "#34D399" : "#1D2434");
    }

    private void HeaderOptsBtn_Click(object sender, RoutedEventArgs e)
    {
        if (HeaderOptsPopup != null)
            HeaderOptsPopup.IsOpen = !HeaderOptsPopup.IsOpen;
    }

    private void MaSubTabBtn_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button b || b.Tag is not string tag) return;
        SetMaSubTab(string.Equals(_activeMaSubTab, tag, StringComparison.Ordinal) ? "" : tag);
    }

    private void HitReturnBadge_Click(object sender, MouseButtonEventArgs e) =>
        SetMaSubTab(string.Equals(_activeMaSubTab, "hitreturn", StringComparison.Ordinal) ? "custom" : "hitreturn");

    private void SetMaSubTab(string tab)
    {
        _activeMaSubTab = tab ?? "";
        if (MaCustomSpotsBar != null) MaCustomSpotsBar.Visibility = _activeMaSubTab == "custom" ? Visibility.Visible : Visibility.Collapsed;
        if (MaQuickSpotsPanel != null) MaQuickSpotsPanel.Visibility = _activeMaSubTab == "town" ? Visibility.Visible : Visibility.Collapsed;
        if (MaRecentSpotsPanel != null) MaRecentSpotsPanel.Visibility = _activeMaSubTab == "recent" ? Visibility.Visible : Visibility.Collapsed;
        if (HitReturnBar != null) HitReturnBar.Visibility = _activeMaSubTab == "hitreturn" ? Visibility.Visible : Visibility.Collapsed;

        void StyleSub(Button? btn, bool on, string activeBg, string activeBd, string activeFg)
        {
            if (btn == null) return;
            btn.Background = Fmt.BrushOf(on ? activeBg : "#101520");
            btn.BorderBrush = Fmt.BrushOf(on ? activeBd : "#1D2434");
            btn.Foreground = Fmt.BrushOf(on ? activeFg : "#8B99B2");
        }
        StyleSub(MaSubCustomBtn, _activeMaSubTab == "custom", "#221A0E", "#B45309", "#FDE68A");
        StyleSub(MaSubTownBtn, _activeMaSubTab == "town", "#0E202E", "#0284C7", "#BAE6FD");
        StyleSub(MaSubRecentBtn, _activeMaSubTab == "recent", "#101E2E", "#38BDF8", "#E0F2FE");
        StyleSub(MaSubHitReturnBtn, _activeMaSubTab == "hitreturn", "#0D241E", "#10B981", "#A7F3D0");
    }

    private void TacTabBtn_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button b || b.Tag is not string key) return;
        SetTacTab(string.Equals(_activeTacTab, key, StringComparison.Ordinal) ? "none" : key);
    }

    private void TacExpandAllBtn_Click(object sender, RoutedEventArgs e) =>
        SetTacTab(_activeTacTab == "all" ? "move" : "all");

    private void TacCollapseBtn_Click(object sender, RoutedEventArgs e) =>
        SetTacTab(_activeTacTab == "none" ? "move" : "none");

    private void KpiCardOnline_Click(object sender, MouseButtonEventArgs e)
    {
        if (_lastAlertCnt > 0 && FilterAll.IsChecked == true && SortCombo.SelectedIndex == 0)
            FilterAlert.IsChecked = true;
        else
        {
            FilterAll.IsChecked = true;
            _rosterReverse = false;
            SortCombo.SelectedIndex = 0;
            SetRosterIndicators();
            SaveRoster();
        }
        RefreshKpiCardHighlights();
        RefreshGridView();
    }

    private void KpiCardGold_Click(object sender, MouseButtonEventArgs e)
    {
        SortCombo.SelectedIndex = SortCombo.SelectedIndex == 2 ? 0 : 2;
        RefreshKpiCardHighlights();
    }

    private void KpiCardGold10m_Click(object sender, MouseButtonEventArgs e)
    {
        SortCombo.SelectedIndex = SortCombo.SelectedIndex == 1 ? 0 : 1;
        RefreshKpiCardHighlights();
    }

    private void KpiCardGoldNet_Click(object sender, MouseButtonEventArgs e)
    {
        SortCombo.SelectedIndex = SortCombo.SelectedIndex == 7 ? 8 : (SortCombo.SelectedIndex == 8 ? 0 : 7);
        RefreshKpiCardHighlights();
    }

    private void KpiCardExp10m_Click(object sender, MouseButtonEventArgs e)
    {
        SortCombo.SelectedIndex = SortCombo.SelectedIndex == 3 ? 0 : 3;
        RefreshKpiCardHighlights();
    }

    private void KpiCardAuto_Click(object sender, MouseButtonEventArgs e)
    {
        if (FilterAuto.IsChecked == true)
        {
            if (_lastPkCnt > 0) FilterPk.IsChecked = true;
            else FilterAll.IsChecked = true;
        }
        else FilterAuto.IsChecked = true;
        RefreshKpiCardHighlights();
        RefreshGridView();
    }

    private async void SelRallyFirstBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var checkedChars = GetCheckedLiveChars();
        if (checkedChars.Count < 2)
        {
            ShowToast("⚠ 請至少勾選 2 隻帳號（其他勾選角將前往第 1 隻身邊）", 4);
            return;
        }
        var anchor = checkedChars[0];
        SetTacTab("move");
        await DispatchMoveAllAsync(new Dictionary<string, object?>
        {
            ["kind"] = "char",
            ["targetTabId"] = anchor.TabId,
            ["targetCharKey"] = anchor.CharKey,
            ["targetCharName"] = anchor.CharName
        }, $"👤 {anchor.CharName} 身邊");
    }, "勾選角色集結至首選角");

    private void MainWindow_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.F1 && Keyboard.Modifiers == ModifierKeys.None)
        {
            e.Handled = true;
            ToggleShortcutHelpOverlay();
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.K)
        {
            e.Handled = true;
            if (CmdKOverlay.Visibility == Visibility.Visible) CloseCmdK(); else OpenCmdK();
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.Q)
        {
            e.Handled = true;
            if (RadialWheelOverlay.Visibility == Visibility.Visible) CloseRadialWheel();
            else OpenRadialWheel(new Point(ActualWidth / 2, ActualHeight / 2), null);
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.F)
        {
            if (ReferenceEquals(MainTabs?.SelectedItem, SpotLogsTab))
            {
                e.Handled = true;
                SpotLogSearch.Focus();
                SpotLogSearch.SelectAll();
                return;
            }
            if (ReferenceEquals(MainTabs?.SelectedItem, OverviewTabItem) && SearchBox != null)
            {
                e.Handled = true;
                SearchBox.Focus();
                SearchBox.SelectAll();
            }
            return;
        }
        if (Keyboard.Modifiers == (ModifierKeys.Control | ModifierKeys.Shift) && e.Key == Key.A)
        {
            if (ReferenceEquals(MainTabs?.SelectedItem, OverviewTabItem)
                && CmdKOverlay.Visibility != Visibility.Visible
                && Keyboard.FocusedElement is not System.Windows.Controls.Primitives.TextBoxBase
                && Keyboard.FocusedElement is not PasswordBox)
            {
                e.Handled = true;
                SelInvertBtn_Click(sender, new RoutedEventArgs());
            }
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.A)
        {
            if (ReferenceEquals(MainTabs?.SelectedItem, OverviewTabItem)
                && CmdKOverlay.Visibility != Visibility.Visible
                && Keyboard.FocusedElement is not System.Windows.Controls.Primitives.TextBoxBase
                && Keyboard.FocusedElement is not PasswordBox)
            {
                e.Handled = true;
                SelAllBtn_Click(sender, new RoutedEventArgs());
            }
            return;
        }
        if (Keyboard.Modifiers is ModifierKeys.Control or (ModifierKeys.Control | ModifierKeys.Shift)
            && ReferenceEquals(MainTabs.SelectedItem, OverviewTabItem)
            && CmdKOverlay.Visibility != Visibility.Visible
            && Keyboard.FocusedElement is not System.Windows.Controls.Primitives.TextBoxBase
            && Keyboard.FocusedElement is not PasswordBox)
        {
            var grpNum = e.Key switch
            {
                Key.D1 or Key.NumPad1 => 0, Key.D2 or Key.NumPad2 => 1, Key.D3 or Key.NumPad3 => 2,
                Key.D4 or Key.NumPad4 => 3, Key.D5 or Key.NumPad5 => 4, Key.D6 or Key.NumPad6 => 5,
                Key.D7 or Key.NumPad7 => 6, Key.D8 or Key.NumPad8 => 7, Key.D9 or Key.NumPad9 => 8,
                _ => -1
            };
            if (grpNum >= 0 && ApplySavedGroupByIndex(grpNum, Keyboard.Modifiers.HasFlag(ModifierKeys.Shift)))
            {
                e.Handled = true;
                return;
            }
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.S
            && ReferenceEquals(MainTabs.SelectedItem, NativeAutoTabItem)
            && CmdKOverlay.Visibility != Visibility.Visible)
        {
            e.Handled = true;
            NativeAutoTabEditor?.TriggerSave();
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.Enter
            && ReferenceEquals(MainTabs.SelectedItem, NativeAutoTabItem)
            && CmdKOverlay.Visibility != Visibility.Visible)
        {
            e.Handled = true;
            NativeAutoTabEditor?.TriggerApply(startGameAuto: false);
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Alt)
        {
            var realKey = e.Key == Key.System ? e.SystemKey : e.Key;
            if (realKey == Key.N)
            {
                e.Handled = true;
                OpenNativeAutoTab(null);
                return;
            }
            if (realKey == Key.G)
            {
                e.Handled = true;
                CharSpotOpenManager_Click(sender, new RoutedEventArgs());
                return;
            }
            if (realKey == Key.H)
            {
                e.Handled = true;
                OpenHumanSettingsShortcut_Click(sender, new RoutedEventArgs());
                return;
            }
            if (realKey == Key.V)
            {
                e.Handled = true;
                AccountSettingsBtn_Click(sender, new RoutedEventArgs());
                return;
            }
            if (realKey == Key.J)
            {
                e.Handled = true;
                MainTabs.SelectedItem = ReferenceEquals(MainTabs.SelectedItem, SpotLogsTab) ? OverviewTabItem : SpotLogsTab;
                return;
            }
            if (realKey == Key.Z)
            {
                e.Handled = true;
                ToggleFocusMode();
                return;
            }
            if (realKey == Key.R)
            {
                e.Handled = true;
                MainTabs.SelectedItem = ReferenceEquals(MainTabs.SelectedItem, TacticalRadarTabItem) ? OverviewTabItem : TacticalRadarTabItem;
                return;
            }
            if (realKey == Key.C && AnalyticsTabItem != null)
            {
                e.Handled = true;
                MainTabs.SelectedItem = ReferenceEquals(MainTabs.SelectedItem, AnalyticsTabItem) ? OverviewTabItem : AnalyticsTabItem;
                return;
            }
            if (realKey == Key.S && DiagnosticsTabItem != null)
            {
                e.Handled = true;
                MainTabs.SelectedItem = ReferenceEquals(MainTabs.SelectedItem, DiagnosticsTabItem) ? OverviewTabItem : DiagnosticsTabItem;
                return;
            }
            if (realKey == Key.L && AutoLoginTabItem != null)
            {
                e.Handled = true;
                MainTabs.SelectedItem = ReferenceEquals(MainTabs.SelectedItem, AutoLoginTabItem) ? OverviewTabItem : AutoLoginTabItem;
                return;
            }
            if (realKey == Key.A && AiControlTabItem != null)
            {
                e.Handled = true;
                MainTabs.SelectedItem = ReferenceEquals(MainTabs.SelectedItem, AiControlTabItem) ? OverviewTabItem : AiControlTabItem;
                if (ReferenceEquals(MainTabs.SelectedItem, AiControlTabItem))
                {
                    _ = LoadAiStatusAsync(forceHydrate: false, bypassCooldown: true);
                    Dispatcher.BeginInvoke(() => AiPromptBox?.Focus());
                }
                return;
            }
            var tac = realKey switch
            {
                Key.D1 or Key.NumPad1 => "move",
                Key.D2 or Key.NumPad2 => "hunt",
                Key.D3 or Key.NumPad3 => "follow",
                Key.D4 or Key.NumPad4 => "find",
                Key.D5 or Key.NumPad5 => "party",
                Key.D6 or Key.NumPad6 => "spot",
                Key.D0 or Key.NumPad0 => _activeTacTab == "all" ? "none" : "all",
                _ => null
            };
            if (tac != null && ReferenceEquals(MainTabs?.SelectedItem, OverviewTabItem))
            {
                e.Handled = true;
                SetTacTab(tac == _activeTacTab && tac != "all" && tac != "none" ? "none" : tac);
            }
            return;
        }
        if (e.Key == Key.Escape)
        {
            if (ShortcutHelpOverlay?.Visibility == Visibility.Visible) { e.Handled = true; ShortcutHelpOverlay.Visibility = Visibility.Collapsed; return; }
            if (CmdKOverlay.Visibility == Visibility.Visible) { e.Handled = true; CloseCmdK(); return; }
            if (RadialWheelOverlay.Visibility == Visibility.Visible) { e.Handled = true; CloseRadialWheel(); return; }
            if (SearchBox != null && SearchBox.IsKeyboardFocusWithin && !string.IsNullOrEmpty(SearchBox.Text))
            {
                e.Handled = true;
                SearchBox.Text = "";
            }
        }
    }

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
            var fullServerJs = Path.GetFullPath(serverJs);
            var psi = new ProcessStartInfo { FileName = "node", WorkingDirectory = Path.GetFullPath(syncDir), UseShellExecute = false, CreateNoWindow = true };
            psi.ArgumentList.Add(fullServerJs);
            using var _ = Process.Start(psi);
            ShowToast("▶ 已於背景啟動本機同步服務，正在自動連線...");
        }
        catch (Exception ex) { ShowToast($"⚠ 啟動失敗：{ex.Message}"); }
    }

    private void CopyReportBtn_Click(object sender, RoutedEventArgs e)
    {
        var s = _latestSnapshot?.Summary ?? new MonitorSummary();
        var sb = new StringBuilder();
        sb.AppendLine($"【Edison 連線角色監控報表】{DateTime.Now:yyyy-MM-dd HH:mm:ss}");
        var netHrRep = s.TotalGoldNetPerHour != 0 || s.TotalGoldNet10m == 0 ? s.TotalGoldNetPerHour : s.TotalGoldNet10m * 6;
        sb.AppendLine($"在線：{s.OnlineCount}/{s.TotalCount} ｜ 總金幣：{s.TotalGold:N0} ｜ 10分鐘獲取金幣：+{s.TotalGold10m:N0} (預估 {Fmt.Compact(s.TotalGoldPerHour)}/時) ｜ 10分金幣盈虧：{Fmt.Exact(s.TotalGoldNet10m, true)} (預估 {Fmt.Compact(netHrRep, true)}/時) ｜ 10分經驗：+{Fmt.Compact(s.TotalExp10m)} ｜ AUTO：{s.AutoTotalCount} ｜ PK：{s.PkCount}");
        sb.AppendLine(new string('-', 96));
        foreach (var vm in _rows)
            sb.AppendLine($"[{vm.ServerBadge}] {vm.CharName} ({vm.ClassLevelText}) | {vm.StateBadge} | {vm.HpText} {vm.MpText} | 經驗 {vm.ExpPctText} ({vm.Exp10mText}) | 金幣 {vm.GoldExactText} | 10分金幣 {vm.Gold10mText} ({vm.GoldPerHourText}) | 10分盈虧 {vm.GoldNet10mText} ({vm.GoldNetPerHourText}) | {vm.SquadRoleText} ({vm.SquadDetailText}) | {vm.AutoBadge}");
        try { Clipboard.SetText(sb.ToString()); ShowToast($"📋 已複製 {_rows.Count} 筆角色報表到剪貼簿"); }
        catch (Exception ex) { ShowToast($"⚠ 複製失敗：{ex.Message}"); }
    }

    private void ExportCsvBtn_Click(object sender, RoutedEventArgs e)
    {
        var dlg = new SaveFileDialog { Filter = "CSV 檔案 (*.csv)|*.csv", FileName = $"EdisonMonitor_{DateTime.Now:yyyyMMdd_HHmmss}.csv", Title = "匯出連線角色監控資料" };
        if (dlg.ShowDialog() != true) return;

        var sb = new StringBuilder();
        sb.AppendLine("時間,伺服器,角色名稱,職業,等級,狀態,地圖,X,Y,HP,MaxHP,HP%,MP,MaxMP,MP%,經驗%,10分經驗,持有金幣,10分鐘獲取金幣,預估時薪金幣,10分金幣盈虧,預估小時盈虧,組隊角色,組隊頻道,組隊明細,阻斷診斷,AUTO狀態,AUTO明細,PK中,PK目標,負重%,腳本版本");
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
                c.Gold?.ToString() ?? "", c.Gold10m.ToString(), c.GoldPerHour.ToString(), c.GoldNet10m.ToString(), c.EffectiveGoldNetPerHour.ToString(),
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

    // =========================================================================
    // Auto-Login & Individual Account Manager Tab
    // =========================================================================

    private async Task LoadLoginAccountsAsync(bool silent = false, bool forceQueue = false)
    {
        if (Interlocked.CompareExchange(ref _loginFetchInFlight, 1, 0) != 0)
        {
            if (forceQueue || !silent) Interlocked.Exchange(ref _loginFetchQueued, 1);
            return;
        }
        var myGen = Interlocked.Increment(ref _loginDataGen);
        var needRefetch = false;
        try
        {
            if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
            if (string.IsNullOrEmpty(_token))
            {
                if (!silent) ShowToast("⚠ 本機服務尚未連線");
                return;
            }
            using var resp = await AuthedGetAsync("/api/monitor/accounts", _cts.Token);
            var txt = await resp.Content.ReadAsStringAsync(_cts.Token);
            if (Volatile.Read(ref _loginDataGen) != myGen) return;
            var data = JsonSerializer.Deserialize<LoginAccountsResponse>(txt, JsonOpts);
            if (data is { Ok: true })
            {
                _loginMgrData = data;
                RenderLoginAccountsTab();
            }
            else if (!silent)
            {
                ShowToast($"⚠ 讀取帳號管理資料失敗：{data?.Error ?? "unknown"}");
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            if (!silent) ShowToast($"⚠ 無法連線帳號管理服務：{ex.Message}");
        }
        finally
        {
            needRefetch = Interlocked.Exchange(ref _loginFetchQueued, 0) == 1;
            Interlocked.Exchange(ref _loginFetchInFlight, 0);
        }
        if (needRefetch)
            _ = LoadLoginAccountsAsync(silent: true);
    }

    private void RenderLoginAccountsTab()
    {
        var data = _loginMgrData;
        if (data == null) return;
        var sum = data.Summary ?? new LoginAccountsSummary();
        LoginKpiTotalVal.Text = sum.Total.ToString();
        LoginKpiTotalSub.Text = $"啟用 {sum.Enabled} · 重登開 {sum.AutoOnLive}";
        LoginKpiInWorldVal.Text = sum.InWorld.ToString();
        LoginKpiProgressVal.Text = (sum.LoggingIn + sum.Queued).ToString();
        LoginKpiProgressSub.Text = sum.Queued > 0 ? $"排隊 {sum.Queued} · 登入/選角 {sum.LoggingIn}" : "登入流程進行中";
        LoginKpiIssueVal.Text = (sum.Blocked + sum.Kicked).ToString();
        LoginKpiOfflineVal.Text = (sum.Offline + sum.LoginScreen).ToString();
        LoginKpiOfflineSub.Text = $"未管理分頁 {sum.UnmatchedTabCount}";

        var iss = sum.Blocked + sum.Kicked;
        AutoLoginTabItem.Header = iss > 0
            ? $"🔐 登入 ⚠{iss}"
            : (sum.Total > 0 ? $"🔐 登入 ({sum.InWorld}/{sum.Total})" : "🔐 登入");
        UpdateLoginMissingPwdBadges();

        _syncingLoginUi = true;
        try
        {
            if (data.Config != null)
            {
                _lastSavedLoginStaggerMs = data.Config.StaggerMs;
                if (!LoginStaggerBox.IsKeyboardFocused)
                    LoginStaggerBox.Text = data.Config.StaggerMs.ToString();
                if (LoginParallelIpCheck != null)
                    LoginParallelIpCheck.IsChecked = data.Config.ParallelByIp;
            }

            if (LoginHostFilterCombo != null)
            {
                var prevHost = (LoginHostFilterCombo.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
                var curHosts = data.Hosts ?? new List<string>();
                var hostSig = string.Join("|", curHosts);
                if (!Equals(LoginHostFilterCombo.Tag, hostSig))
                {
                    LoginHostFilterCombo.Tag = hostSig;
                    LoginHostFilterCombo.Items.Clear();
                    LoginHostFilterCombo.Items.Add(new ComboBoxItem { Content = "🌐 全部主機", Tag = "", IsSelected = string.IsNullOrEmpty(prevHost) });
                    foreach (var h in curHosts)
                    {
                        var ic = h == "本機" ? "💻" : "☁";
                        LoginHostFilterCombo.Items.Add(new ComboBoxItem { Content = $"{ic} {h}", Tag = h, IsSelected = string.Equals(prevHost, h, StringComparison.Ordinal) });
                    }
                    if (LoginHostFilterCombo.SelectedIndex < 0) LoginHostFilterCombo.SelectedIndex = 0;
                }
            }

            var prevGroup = (LoginGroupFilterCombo.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
            var curGroups = data.Groups ?? new List<string>();
            var grpSig = string.Join("|", curGroups);
            if (!Equals(LoginGroupFilterCombo.Tag, grpSig))
            {
                LoginGroupFilterCombo.Tag = grpSig;
                LoginGroupFilterCombo.Items.Clear();
                LoginGroupFilterCombo.Items.Add(new ComboBoxItem { Content = "🏷 全部分組", Tag = "", IsSelected = string.IsNullOrEmpty(prevGroup) });
                foreach (var g in curGroups)
                {
                    LoginGroupFilterCombo.Items.Add(new ComboBoxItem { Content = $"🏷 {g}", Tag = g, IsSelected = string.Equals(prevGroup, g, StringComparison.Ordinal) });
                }
                if (LoginGroupFilterCombo.SelectedIndex < 0) LoginGroupFilterCombo.SelectedIndex = 0;
            }
        }
        finally { _syncingLoginUi = false; }

        var hostFlt = (LoginHostFilterCombo?.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
        var stageFlt = (LoginStageFilterCombo.SelectedItem as ComboBoxItem)?.Tag as string ?? "all";
        var grpFlt = (LoginGroupFilterCombo.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
        var search = (LoginSearchBox.Text ?? "").Trim();

        var filteredAccts = new List<LoginAccountItem>();
        foreach (var r in data.Accounts ?? new List<LoginAccountItem>())
        {
            if (!string.IsNullOrEmpty(hostFlt) && !string.Equals(r.HostLabel, hostFlt, StringComparison.Ordinal) && !string.Equals(r.HostTag, hostFlt, StringComparison.Ordinal)) continue;
            if (!string.IsNullOrEmpty(grpFlt) && !string.Equals(r.GroupTag, grpFlt, StringComparison.Ordinal)) continue;
            if (stageFlt == "in-world" && !(r.InWorld && r.LoginStage == "in-world")) continue;
            if (stageFlt == "progress" && r.LoginStage is not ("logging-in" or "char-select" or "queued" or "reconnecting")) continue;
            if (stageFlt == "issue" && r.LoginStage is not ("blocked" or "kicked" or "maint" or "paused")) continue;
            if (stageFlt == "offline" && r.LoginStage is not ("offline" or "login-screen" or "idle")) continue;
            if (!string.IsNullOrEmpty(search))
            {
                var hay = $"{r.Account} {r.CharName} {r.LiveCharName} {r.Server} {r.HostTag} {r.HostLabel} {r.GroupTag} {r.ChromeProfile} {r.Note}";
                if (!hay.Contains(search, StringComparison.OrdinalIgnoreCase)) continue;
            }
            filteredAccts.Add(r);
        }

        var renderSig = $"{hostFlt}|{stageFlt}|{grpFlt}|{search}|{filteredAccts.Count}|" + string.Join(";", filteredAccts.Select(r =>
            $"{r.Id}:{r.Account}:{r.Server}:{r.Slot}:{r.CharName}:{r.LiveCharName}:{r.PasswordSource}:{r.GroupTag}:{r.HostLabel}:{r.ChromeProfile}:{r.PostLoginAuto}:{r.MatchedTabId}:{r.MatchedBy}:{r.LoginStage}:{r.LoginQueuePos}:{r.LoginAttempts}:{r.LoginRecoveries}:{r.LoginRetryInSec}:{(r.LoginAutoOnLive ? 1 : 0)}:{(r.LoginBlocked ? 1 : 0)}:{(r.LoginKicked ? 1 : 0)}:{(r.InWorld ? 1 : 0)}:{(r.CanLaunch ? 1 : 0)}:{r.MapName}:{r.LoginStatus}:{r.LastDispatchAt}:{(r.Enabled ? 1 : 0)}"));
        if (!string.Equals(renderSig, _lastLoginRenderSig, StringComparison.Ordinal))
        {
            _lastLoginRenderSig = renderSig;
            var prevChecked = new HashSet<string>(_loginAccountRows.Where(x => x.IsSelected).Select(x => x.Id), StringComparer.Ordinal);
            _loginAccountRows.Clear();
            foreach (var r in filteredAccts)
            {

            var (stgTxt, stgBg, stgBd, stgFg) = r.LoginStage switch
            {
                "in-world" => ("🟢 已進場", "#104536", "#2DD4BF", "#7CF7CB"),
                "queued" => (r.LoginQueuePos > 0 ? $"⏳ 排隊 #{r.LoginQueuePos}" : "⏳ 排隊中", "#13325A", "#60B8FF", "#9AD5FF"),
                "char-select" => ("👤 選角進場中", "#13325A", "#60B8FF", "#9AD5FF"),
                "logging-in" => (r.LoginAttempts > 0 ? $"🔄 登入驗證 #{r.LoginAttempts}" : "🔄 登入驗證中", "#13325A", "#60B8FF", "#9AD5FF"),
                "reconnecting" => ("🔄 斷線重連中", "#47330E", "#FBBF24", "#FDE68A"),
                "kicked" => ("⚠ 被頂號停登", "#5A1622", "#FF5D6C", "#FFC2C8"),
                "blocked" => ("⛔ 登入遭拒硬停", "#5A1622", "#FF5D6C", "#FFC2C8"),
                "maint" => ("🔧 維修等待中", "#47330E", "#FBBF24", "#FDE68A"),
                "paused" => ("⏸ 已登出暫停", "#47330E", "#FBBF24", "#FDE68A"),
                "login-screen" => (r.LoginRetryInSec > 0 ? $"🖥 登入畫面 · {r.LoginRetryInSec}s" : "🖥 登入畫面待命", "#352A12", "#D97706", "#FDE68A"),
                _ => (r.Online && !string.IsNullOrEmpty(r.MatchedTabId) ? "🟡 分頁待命中" : "⚪ 未開分頁", "#1A263B", "#334A6B", "#94A3B8")
            };

            var (pwdTxt, pwdBg, pwdFg) = r.PasswordSource switch
            {
                "vault" => ("🔐 金庫加密", "#104035", "#6EE7B7"),
                "sync-secrets" => ("🔑 同步密鑰", "#143559", "#93C5FD"),
                "tab-local" => ("🧩 分頁本地", "#143559", "#93C5FD"),
                _ => ("⚠ 缺密碼", "#4A2E0E", "#FDE68A")
            };

            var postAutoTag = r.PostLoginAuto switch
            {
                "game" => "🎮遊戲AUTO",
                "edison" => "⚡修改器AUTO",
                "path" => "🗺路徑掛機",
                _ => ""
            };
            var metaParts = new List<string>();
            if (!string.IsNullOrWhiteSpace(r.GroupTag)) metaParts.Add($"🏷{r.GroupTag}");
            if (!string.IsNullOrWhiteSpace(r.HostLabel) && r.HostLabel != "—") metaParts.Add($"💻{r.HostLabel}");
            if (!string.IsNullOrWhiteSpace(r.ChromeProfile)) metaParts.Add($"🌐{r.ChromeProfile}");
            if (!string.IsNullOrWhiteSpace(postAutoTag)) metaParts.Add(postAutoTag);

            var hasTab = !string.IsNullOrEmpty(r.MatchedTabId);
            var bindLine = hasTab
                ? $"{(r.MatchedBy == "bound" ? "🔗已綁分頁" : "⚡自動配對")} · 重登:{(r.LoginAutoOnLive ? "開" : "關")}" +
                  (r.LoginRecoveries > 0 ? $" · 復原×{r.LoginRecoveries}" : "") +
                  (r.InWorld && !string.IsNullOrWhiteSpace(r.MapName) ? $" · {r.MapName}" : "")
                : (string.IsNullOrWhiteSpace(r.Note) ? "未偵測到對應瀏覽器分頁" : r.Note);

            var dispLine = r.LastDispatchAt is > 0 and <= Fmt.MaxSafeUnixMs
                ? $"最近派發 {Fmt.UnixMsLocal(r.LastDispatchAt, "HH:mm:ss", "—")} · {r.LastDispatchDetail}"
                : (r.Enabled ? "已納入批次登入" : "已排除批次登入");

            var isStuck = r.LoginStage is "blocked" or "kicked" or "paused" or "maint";
            var isLocalInWorld = hasTab && r.InWorld && !r.MatchedTabId.StartsWith("remote:", StringComparison.Ordinal);
            var primaryLbl = !hasTab
                ? (r.CanLaunch ? "🌐開頁登" : "▶登入")
                : (isStuck ? "🔄秒解" : (isLocalInWorld ? "👁切頁" : "▶秒登"));
            var primaryTip = !hasTab
                ? (r.CanLaunch ? $"於 {r.HostLabel} 以專屬 Chrome 設定檔啟動分頁並自動極速登入" : "尚未偵測到分頁或專屬快捷設定")
                : (isStuck ? "清除頂號／阻擋標記並立即重新登入" : (isLocalInWorld ? "一鍵切換至本機 Chrome 遊戲分頁" : "零延遲推送加密憑證並立即進入世界"));

            _loginAccountRows.Add(new LoginAccountRowVm
            {
                IsSelected = prevChecked.Contains(r.Id),
                Id = r.Id,
                Account = r.Account,
                ServerSlotBadge = $"{(string.IsNullOrWhiteSpace(r.Server) ? "S2" : r.Server.ToUpperInvariant())}·欄{r.Slot}",
                CharDisplay = !string.IsNullOrWhiteSpace(r.CharName) ? r.CharName : r.LiveCharName,
                MetaLine = string.Join(" · ", metaParts),
                PwdBadge = pwdTxt,
                PwdBg = Fmt.BrushOf(pwdBg),
                PwdFg = Fmt.BrushOf(pwdFg),
                StageBadge = stgTxt,
                StageBg = Fmt.BrushOf(stgBg),
                StageBorder = Fmt.BrushOf(stgBd),
                StageFg = Fmt.BrushOf(stgFg),
                BindingText = bindLine,
                StatusText = string.IsNullOrWhiteSpace(r.LoginStatus) ? "—" : r.LoginStatus,
                StatusFg = Fmt.BrushOf((r.LoginBlocked || r.LoginKicked) ? "#FDA4AF" : "#CBD5E1"),
                DispatchLine = dispLine,
                HasTab = hasTab,
                CanLaunch = r.CanLaunch,
                CanPrimaryAction = hasTab || r.CanLaunch,
                PrimaryActionLabel = primaryLbl,
                PrimaryActionTip = primaryTip,
                AutoToggleLabel = r.LoginAutoOnLive ? "🔑開" : "🔑關",
                Raw = r
            });
            }
        }

        var um = data.UnmatchedTabs ?? new List<LoginLiveTabOption>();
        if (um.Count > 0)
        {
            LoginUnmatchedBanner.Visibility = Visibility.Visible;
            var preview = string.Join("、", um.Take(5).Select(t => $"[{t.HostLabel}] {(string.IsNullOrWhiteSpace(t.CharName) ? t.LoginAccount : t.CharName)}"));
            LoginUnmatchedText.Text = $"🧩 偵測到 {um.Count} 個尚未納入帳號管理的分頁：{preview}{(um.Count > 5 ? "…" : "")}";
        }
        else
        {
            LoginUnmatchedBanner.Visibility = Visibility.Collapsed;
        }

        var topEvs = (data.Events ?? new List<LoginFlowEventItem>()).Take(30).ToList();
        var evSig = string.Join("|", topEvs.Select(e => $"{e.Id}:{e.At}"));
        if (!string.Equals(evSig, _lastLoginEventsSig, StringComparison.Ordinal))
        {
            _lastLoginEventsSig = evSig;
            _loginEventRows.Clear();
            foreach (var ev in topEvs)
            {
                var fg = ev.Sev switch
                {
                    "ok" => "#7CF7CB",
                    "warn" => "#FDE68A",
                    "danger" => "#FDA4AF",
                    _ => "#CBD5E1"
                };
                var who = $"[{(string.IsNullOrWhiteSpace(ev.HostLabel) ? "系統" : ev.HostLabel)}] {(!string.IsNullOrWhiteSpace(ev.Account) ? ev.Account : (!string.IsNullOrWhiteSpace(ev.CharName) ? ev.CharName : "系統"))}";
                _loginEventRows.Add(new LoginEventRowVm
                {
                    TimeText = Fmt.UnixMsLocal(ev.At, "HH:mm:ss", "--:--:--"),
                    WhoText = who,
                    MsgText = ev.Msg,
                    MsgFg = Fmt.BrushOf(fg)
                });
            }
        }
    }

    private void OpenLoginEditorPanel(LoginAccountItem? rec)
    {
        var isEdit = rec != null && !string.IsNullOrEmpty(rec.Id);
        _loginEditingId = isEdit ? rec!.Id : "";
        var cfg = _loginMgrData?.Config ?? new LoginAccountsConfig();

        LoginEdTitleText.Text = isEdit ? $"✏ 編輯帳號：{rec!.Account}" : "➕ 新增各別帳號";
        LoginEdAccountBox.Text = isEdit ? rec!.Account : "";
        LoginEdPasswordBox.Password = "";
        LoginEdServerBox.Text = isEdit ? rec!.Server : "s3";
        LoginEdCharBox.Text = isEdit ? rec!.CharName : "";
        LoginEdGroupBox.Text = isEdit ? rec!.GroupTag : "";
        LoginEdHostBox.Text = isEdit ? rec!.HostTag : "";
        LoginEdChromeBox.Text = isEdit ? rec!.ChromeProfile : "";
        LoginEdNoteBox.Text = isEdit ? rec!.Note : "";
        LoginEdEnabledChk.IsChecked = !isEdit || rec!.Enabled;
        LoginEdAutoOnChk.IsChecked = !isEdit || rec!.AutoLoginOn;
        LoginEdMatchCharChk.IsChecked = !isEdit || rec!.AutoMatchChar;
        LoginEdStopKickChk.IsChecked = isEdit ? rec!.StopOnKick : cfg.DefaultStopOnKick;
        LoginEdWatchdogChk.IsChecked = isEdit ? rec!.WatchdogOn : cfg.DefaultWatchdogOn;
        LoginEdRememberChk.IsChecked = isEdit ? rec!.RememberOnClient : cfg.DefaultRemember;
        LoginEdClearPwdChk.IsChecked = false;
        LoginEdClearPwdChk.Visibility = (isEdit && rec!.PasswordSource == "vault") ? Visibility.Visible : Visibility.Collapsed;

        LoginEdPwdStatusText.Text = !isEdit ? "💡 密碼以本機 AES-256-GCM 加密儲存" : rec!.PasswordSource switch
        {
            "vault" => "🔐 金庫已加密儲存密碼（留空即保留）",
            "sync-secrets" => "🔑 自動沿用同步密鑰庫密碼",
            "tab-local" => "🧩 分頁油猴已記住密碼",
            _ => "⚠ 尚未設定密碼"
        };

        var slotVal = isEdit ? rec!.Slot : 1;
        SelectLoginComboByTag(LoginEdSlotCombo, slotVal.ToString());
        SelectLoginComboByTag(LoginEdPostAutoCombo, isEdit ? rec!.PostLoginAuto : cfg.DefaultPostLoginAuto);

        LoginEdBoundTabCombo.Items.Clear();
        LoginEdBoundTabCombo.Items.Add(new LoginLiveTabOption { TabId = "", Label = "⚡ 自動配對（依帳號／角色名）" });
        var wantTab = isEdit ? rec!.BoundTabId : "";
        var foundTab = string.IsNullOrEmpty(wantTab);
        foreach (var t in _loginMgrData?.AllTabs ?? new List<LoginLiveTabOption>())
        {
            LoginEdBoundTabCombo.Items.Add(t);
            if (t.TabId == wantTab) foundTab = true;
        }
        if (!string.IsNullOrEmpty(wantTab) && !foundTab)
            LoginEdBoundTabCombo.Items.Add(new LoginLiveTabOption { TabId = wantTab, Label = $"⚪ 已綁定離線分頁 ({wantTab[..Math.Min(16, wantTab.Length)]})" });
        LoginEdBoundTabCombo.SelectedIndex = 0;
        for (var i = 0; i < LoginEdBoundTabCombo.Items.Count; i++)
        {
            if (LoginEdBoundTabCombo.Items[i] is LoginLiveTabOption opt && opt.TabId == wantTab)
            {
                LoginEdBoundTabCombo.SelectedIndex = i;
                break;
            }
        }

        LoginEditorPanel.Visibility = Visibility.Visible;
        LoginEdAccountBox.Focus();
    }

    private static void SelectLoginComboByTag(ComboBox cb, string tag)
    {
        for (var i = 0; i < cb.Items.Count; i++)
        {
            if (cb.Items[i] is ComboBoxItem item && string.Equals(item.Tag?.ToString(), tag, StringComparison.OrdinalIgnoreCase))
            {
                cb.SelectedIndex = i;
                return;
            }
        }
        if (cb.Items.Count > 0) cb.SelectedIndex = 0;
    }

    private async Task SaveLoginEditorAsync(bool triggerLogin)
    {
        var acct = (LoginEdAccountBox.Text ?? "").Trim();
        if (string.IsNullOrEmpty(acct)) { ShowToast("⚠ 請輸入登入帳號"); return; }
        var slotTag = (LoginEdSlotCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "1";
        var postTag = (LoginEdPostAutoCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "none";
        var boundTabId = (LoginEdBoundTabCombo.SelectedItem as LoginLiveTabOption)?.TabId ?? "";

        var body = new Dictionary<string, object?>
        {
            ["action"] = "save",
            ["account"] = new Dictionary<string, object?>
            {
                ["id"] = string.IsNullOrEmpty(_loginEditingId) ? null : _loginEditingId,
                ["account"] = acct,
                ["password"] = LoginEdPasswordBox.Password ?? "",
                ["clearPassword"] = LoginEdClearPwdChk.IsChecked == true,
                ["server"] = string.IsNullOrWhiteSpace(LoginEdServerBox.Text) ? "s3" : LoginEdServerBox.Text.Trim(),
                ["charName"] = (LoginEdCharBox.Text ?? "").Trim(),
                ["slot"] = int.TryParse(slotTag, out var sv) ? sv : 1,
                ["postLoginAuto"] = postTag,
                ["groupTag"] = (LoginEdGroupBox.Text ?? "").Trim(),
                ["hostTag"] = (LoginEdHostBox.Text ?? "").Trim(),
                ["chromeProfile"] = (LoginEdChromeBox.Text ?? "").Trim(),
                ["boundTabId"] = boundTabId,
                ["note"] = (LoginEdNoteBox.Text ?? "").Trim(),
                ["enabled"] = LoginEdEnabledChk.IsChecked == true,
                ["autoLoginOn"] = LoginEdAutoOnChk.IsChecked == true,
                ["autoMatchChar"] = LoginEdMatchCharChk.IsChecked == true,
                ["stopOnKick"] = LoginEdStopKickChk.IsChecked == true,
                ["watchdogOn"] = LoginEdWatchdogChk.IsChecked == true,
                ["rememberOnClient"] = LoginEdRememberChk.IsChecked == true
            }
        };

        Interlocked.Increment(ref _loginDataGen);
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/accounts", body);
        var res = JsonSerializer.Deserialize<LoginAccountsResponse>(txt, JsonOpts);
        if (res is not { Ok: true })
        {
            ShowToast($"⚠ 儲存帳號失敗：{res?.Msg ?? res?.Error ?? "unknown"}");
            return;
        }
        Interlocked.Increment(ref _loginDataGen);
        _loginMgrData = res;
        LoginEdPasswordBox.Password = "";
        LoginEditorPanel.Visibility = Visibility.Collapsed;
        RenderLoginAccountsTab();
        ShowToast($"💾 已加密儲存帳號：{acct}");
        if (triggerLogin && !string.IsNullOrEmpty(res.SavedId))
        {
            await DispatchLoginCommandAsync(new Dictionary<string, object?>
            {
                ["sub"] = "apply-login",
                ["accountIds"] = new[] { res.SavedId },
                ["skipInWorld"] = false,
                ["forceSwitch"] = true
            });
        }
    }

    private async Task DispatchLoginCommandAsync(Dictionary<string, object?> payload)
    {
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/login/dispatch", payload);
        var res = JsonSerializer.Deserialize<LoginDispatchResponse>(txt, JsonOpts);
        if (res is not { Ok: true })
        {
            ShowToast($"⚠ 登入派發失敗：{res?.Msg ?? res?.Error ?? "unknown"}");
            return;
        }
        ShowToast(string.IsNullOrWhiteSpace(res.Msg) ? $"🚀 已派發 {res.DispatchedCount} 組帳號" : res.Msg);
        await Task.Delay(450);
        await LoadLoginAccountsAsync(silent: true, forceQueue: true);
    }

    private int ReadLoginStaggerMs()
        => int.TryParse((LoginStaggerBox.Text ?? "").Trim(), out var v) ? Math.Clamp(v, 0, 15000) : 1000;

    private void QuickLoginHeaderBtn_Click(object sender, RoutedEventArgs e)
    {
        if (AutoLoginTabItem != null) MainTabs.SelectedItem = AutoLoginTabItem;
    }

    private async Task LaunchChromeAccountsAsync(Dictionary<string, object?> payload)
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 本機服務尚未連線"); return; }
        ShowToast("🚀 正在呼叫本機／遠端智慧啟動器開啟專屬 Chrome 並極速登入…", 4);
        using var reqCts = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
        reqCts.CancelAfter(TimeSpan.FromSeconds(30));
        using var resp = await AuthedPostAsync(_aiHttp, "/api/monitor/login/launch", JsonSerializer.Serialize(payload), reqCts.Token);
        var status = (int)resp.StatusCode;
        var txt = await resp.Content.ReadAsStringAsync(reqCts.Token);
        var msg = "";
        try
        {
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
            if (doc.RootElement.TryGetProperty("msg", out var mEl)) msg = mEl.GetString() ?? "";
        }
        catch { }
        ShowToast(string.IsNullOrWhiteSpace(msg) ? (status is >= 200 and < 300 ? "✅ 啟動請求已派發" : $"⚠ 啟動失敗 (HTTP {status})") : msg, 5.5);
        await LoadLoginAccountsAsync(silent: true, forceQueue: true);
    }

    private async void LoginTurboLaunchAll_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var ids = SelectedLoginAccountIds();
        var hostTag = (LoginHostFilterCombo?.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
        var grp = (LoginGroupFilterCombo?.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
        var pl = new Dictionary<string, object?>
        {
            ["turbo"] = true,
            ["alsoDispatchOpen"] = true
        };
        if (ids.Count > 0) pl["accountIds"] = ids;
        else
        {
            pl["allOffline"] = true;
            if (!string.IsNullOrEmpty(hostTag)) pl["hostTag"] = hostTag;
            if (!string.IsNullOrEmpty(grp)) pl["groupTag"] = grp;
        }
        await LaunchChromeAccountsAsync(pl);
    }, "一鍵全機極速補登");

    private async void LoginSpeedPreset_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is FrameworkElement fe && int.TryParse(fe.Tag?.ToString(), out var ms))
        {
            LoginStaggerBox.Text = ms.ToString();
            await SaveLoginStaggerAsync(force: true);
        }
    }, "切換登入速度");

    private async void LoginParallelIpCheck_Changed(object sender, RoutedEventArgs e)
    {
        if (_syncingLoginUi || !IsLoaded) return;
        var par = LoginParallelIpCheck?.IsChecked == true;
        void RevertParallel()
        {
            _syncingLoginUi = true;
            try { if (LoginParallelIpCheck != null) LoginParallelIpCheck.IsChecked = !par; }
            finally { _syncingLoginUi = false; }
        }
        await SafeUiAsync(async () =>
        {
            try
            {
                var (code, _) = await PostMonitorJsonAsync("/api/monitor/login/config", new Dictionary<string, object?> { ["parallelByIp"] = par });
                if (code is >= 200 and < 300)
                    ShowToast(par ? "🌐 已啟用跨主機／跨出口 IP 並行極速登入" : "🔒 已切換為全體單線錯峰登入");
                else
                {
                    RevertParallel();
                    ShowToast($"⚠ 切換跨IP並行模式失敗（HTTP {code}）", 4);
                }
            }
            catch
            {
                RevertParallel();
                throw;
            }
        }, "切換跨IP並行模式");
    }

    private async Task ExecuteLoginRowSmartActionAsync(LoginAccountRowVm row)
    {
        if (!row.HasTab)
        {
            if (row.CanLaunch)
            {
                await LaunchChromeAccountsAsync(new Dictionary<string, object?>
                {
                    ["accountIds"] = new[] { row.Id },
                    ["turbo"] = true,
                    ["alsoDispatchOpen"] = true
                });
            }
            else ShowToast($"⚠ 帳號 {row.Account} 尚未開啟分頁且無專屬快捷設定");
            return;
        }
        if (row.Raw.LoginStage is "blocked" or "kicked" or "paused" or "maint")
        {
            await DispatchLoginCommandAsync(new Dictionary<string, object?> { ["sub"] = "retry-now", ["accountIds"] = new[] { row.Id } });
            return;
        }
        if (row.Raw.InWorld && !row.Raw.MatchedTabId.StartsWith("remote:", StringComparison.Ordinal))
        {
            var c = _latestChars.FirstOrDefault(x => string.Equals(x.TabId, row.Raw.MatchedTabId, StringComparison.Ordinal));
            if (c != null)
            {
                var osRes = await ChromiumController.FocusGameTabAsync(c.CharName, c.TabTitle, c.Server, _cts.Token);
                ShowToast(osRes.Message);
                return;
            }
        }
        await DispatchLoginCommandAsync(new Dictionary<string, object?>
        {
            ["sub"] = "apply-login",
            ["accountIds"] = new[] { row.Id },
            ["skipInWorld"] = false,
            ["forceSwitch"] = !row.Raw.InWorld || (!string.IsNullOrWhiteSpace(row.Raw.CharName) && !string.Equals(row.Raw.LiveCharName, row.Raw.CharName, StringComparison.Ordinal))
        });
    }

    private async void LoginRowSmartAction_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var row = FindLoginRowByTag(sender);
        if (row != null) await ExecuteLoginRowSmartActionAsync(row);
    }, "單帳智慧秒登");

    private async void LoginRow_MouseDoubleClick(object sender, MouseButtonEventArgs e) => await SafeUiAsync(async () =>
    {
        if (LoginAccountsGrid?.SelectedItem is LoginAccountRowVm row)
            await ExecuteLoginRowSmartActionAsync(row);
    }, "雙擊秒登");

    private List<string> SelectedLoginAccountIds()
        => _loginAccountRows.Where(x => x.IsSelected).Select(x => x.Id).ToList();

    private async void LoginRefresh_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => LoadLoginAccountsAsync(false), "同步帳號狀態");
    private void LoginAddAccount_Click(object sender, RoutedEventArgs e) => OpenLoginEditorPanel(null);
    private void LoginEdCancel_Click(object sender, RoutedEventArgs e) { LoginEdPasswordBox.Password = ""; LoginEditorPanel.Visibility = Visibility.Collapsed; }
    private async void LoginEdSave_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => SaveLoginEditorAsync(false), "儲存帳號");
    private async void LoginEdSaveAndLogin_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => SaveLoginEditorAsync(true), "儲存並登入");

    private void LoginFilter_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (!_syncingLoginUi && IsLoaded) RenderLoginAccountsTab();
    }

    private void LoginSearch_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (!_syncingLoginUi && IsLoaded) RenderLoginAccountsTab();
    }

    private void LoginSelectAll_Click(object sender, RoutedEventArgs e)
    {
        var chk = LoginSelectAllCheck.IsChecked == true;
        foreach (var r in _loginAccountRows) r.IsSelected = chk;
    }

    private async Task SaveLoginStaggerAsync(bool force = false)
    {
        var ms = ReadLoginStaggerMs();
        LoginStaggerBox.Text = ms.ToString();
        if (!force && ms == _lastSavedLoginStaggerMs) return;
        var prevMs = _lastSavedLoginStaggerMs;
        _lastSavedLoginStaggerMs = ms;
        var (statusCode, _) = await PostMonitorJsonAsync("/api/monitor/login/config", new Dictionary<string, object?> { ["staggerMs"] = ms });
        if (statusCode is >= 200 and < 300)
            ShowToast($"⏱ 已儲存批次登入錯峰間隔：{ms} ms");
        else
        {
            _lastSavedLoginStaggerMs = prevMs;
            ShowToast($"⚠ 儲存批次登入錯峰間隔失敗（HTTP {statusCode}）", 4);
        }
    }

    private async void LoginSaveStagger_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => SaveLoginStaggerAsync(force: true), "儲存錯峰間隔");
    private async void LoginStaggerBox_LostFocus(object sender, RoutedEventArgs e) => await SafeUiAsync(() => SaveLoginStaggerAsync(force: false), "儲存錯峰間隔");

    private async void LoginImportProfiles_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        Interlocked.Increment(ref _loginDataGen);
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/accounts", new Dictionary<string, object?> { ["action"] = "import-profiles" });
        var res = JsonSerializer.Deserialize<LoginAccountsResponse>(txt, JsonOpts);
        if (res is { Ok: true })
        {
            Interlocked.Increment(ref _loginDataGen);
            _loginMgrData = res;
            RenderLoginAccountsTab();
            ShowToast(res.ImportedCount > 0 ? $"📥 已從現有角色設定檔匯入 {res.ImportedCount} 組帳號" : "ℹ 現有設定檔帳號均已在管理庫中");
        }
    }, "匯入設定檔帳號");

    private async void LoginImportLive_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        Interlocked.Increment(ref _loginDataGen);
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/accounts", new Dictionary<string, object?> { ["action"] = "import-live" });
        var res = JsonSerializer.Deserialize<LoginAccountsResponse>(txt, JsonOpts);
        if (res is { Ok: true })
        {
            Interlocked.Increment(ref _loginDataGen);
            _loginMgrData = res;
            RenderLoginAccountsTab();
            ShowToast(res.ImportedCount > 0 ? $"📥 已從目前分頁匯入並綁定 {res.ImportedCount} 組帳號" : "ℹ 目前所有分頁均已納入帳號管理");
        }
    }, "匯入線上分頁");

    private async void LoginBatchStart_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var ids = SelectedLoginAccountIds();
        var hostTag = (LoginHostFilterCombo?.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
        var grp = (LoginGroupFilterCombo.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
        var pl = new Dictionary<string, object?>
        {
            ["sub"] = "apply-login",
            ["staggerMs"] = ReadLoginStaggerMs(),
            ["parallelByIp"] = LoginParallelIpCheck?.IsChecked != false,
            ["skipInWorld"] = true
        };
        if (ids.Count > 0) pl["accountIds"] = ids;
        else { pl["filter"] = "not-in-world"; pl["groupTag"] = grp; pl["hostTag"] = hostTag; }
        await DispatchLoginCommandAsync(pl);
    }, "批次錯峰登入");

    private async void LoginRetryStuck_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var ids = SelectedLoginAccountIds();
        var hostTag = (LoginHostFilterCombo?.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
        var grp = (LoginGroupFilterCombo.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
        var pl = new Dictionary<string, object?>
        {
            ["sub"] = "retry-now",
            ["staggerMs"] = ReadLoginStaggerMs()
        };
        if (ids.Count > 0) pl["accountIds"] = ids;
        else { pl["filter"] = "stuck"; pl["groupTag"] = grp; pl["hostTag"] = hostTag; }
        await DispatchLoginCommandAsync(pl);
    }, "重試異常帳號");

    private async void LoginAutoAllOn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var ids = SelectedLoginAccountIds();
        var hostTag = (LoginHostFilterCombo?.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
        var grp = (LoginGroupFilterCombo.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
        var pl = new Dictionary<string, object?> { ["sub"] = "toggle-auto", ["on"] = true, ["staggerMs"] = 250 };
        if (ids.Count > 0) pl["accountIds"] = ids; else { pl["groupTag"] = grp; pl["hostTag"] = hostTag; }
        await DispatchLoginCommandAsync(pl);
    }, "批次開啟自動重登");

    private async void LoginAutoAllOff_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var ids = SelectedLoginAccountIds();
        var hostTag = (LoginHostFilterCombo?.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
        var grp = (LoginGroupFilterCombo.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
        var pl = new Dictionary<string, object?> { ["sub"] = "toggle-auto", ["on"] = false, ["staggerMs"] = 250 };
        if (ids.Count > 0) pl["accountIds"] = ids; else { pl["groupTag"] = grp; pl["hostTag"] = hostTag; }
        await DispatchLoginCommandAsync(pl);
    }, "批次關閉自動重登");

    private LoginAccountRowVm? FindLoginRowByTag(object sender)
    {
        var id = (sender as FrameworkElement)?.Tag?.ToString() ?? "";
        return _loginAccountRows.FirstOrDefault(x => x.Id == id);
    }

    private async void LoginRowStart_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var row = FindLoginRowByTag(sender);
        if (row == null) return;
        await DispatchLoginCommandAsync(new Dictionary<string, object?>
        {
            ["sub"] = "apply-login",
            ["accountIds"] = new[] { row.Id },
            ["skipInWorld"] = false,
            ["forceSwitch"] = !row.Raw.InWorld || (!string.IsNullOrWhiteSpace(row.Raw.CharName) && !string.Equals(row.Raw.LiveCharName, row.Raw.CharName, StringComparison.Ordinal))
        });
    }, "單獨啟動登入");

    private async void LoginRowRetry_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var row = FindLoginRowByTag(sender);
        if (row == null) return;
        await DispatchLoginCommandAsync(new Dictionary<string, object?> { ["sub"] = "retry-now", ["accountIds"] = new[] { row.Id } });
    }, "單獨重試登入");

    private async void LoginRowReconn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var row = FindLoginRowByTag(sender);
        if (row == null) return;
        await DispatchLoginCommandAsync(new Dictionary<string, object?> { ["sub"] = "force-reconnect", ["accountIds"] = new[] { row.Id } });
    }, "單獨強制重連");

    private async void LoginRowToggleAuto_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var row = FindLoginRowByTag(sender);
        if (row == null) return;
        await DispatchLoginCommandAsync(new Dictionary<string, object?> { ["sub"] = "toggle-auto", ["accountIds"] = new[] { row.Id }, ["on"] = !row.Raw.LoginAutoOnLive });
    }, "切換自動重登");

    private async void LoginRowLogout_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var row = FindLoginRowByTag(sender);
        if (row == null) return;
        if (MessageBox.Show($"確定將「{row.Account}」登出並暫停自動重登？", "確認登出暫停", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;
        await DispatchLoginCommandAsync(new Dictionary<string, object?> { ["sub"] = "logout-pause", ["accountIds"] = new[] { row.Id } });
    }, "登出並暫停");

    private void LoginRowEdit_Click(object sender, RoutedEventArgs e)
    {
        var row = FindLoginRowByTag(sender);
        if (row != null) OpenLoginEditorPanel(row.Raw);
    }

    private async void LoginRowDelete_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var row = FindLoginRowByTag(sender);
        if (row == null) return;
        if (MessageBox.Show($"確定從帳號管理庫移除「{row.Account}」？", "確認移除帳號", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return;
        Interlocked.Increment(ref _loginDataGen);
        var (_, txt) = await PostMonitorJsonAsync("/api/monitor/accounts", new Dictionary<string, object?> { ["action"] = "delete", ["id"] = row.Id });
        var res = JsonSerializer.Deserialize<LoginAccountsResponse>(txt, JsonOpts);
        if (res is { Ok: true })
        {
            Interlocked.Increment(ref _loginDataGen);
            _loginMgrData = res;
            RenderLoginAccountsTab();
            ShowToast($"🗑 已移除帳號 {row.Account}");
        }
    }, "移除帳號");

    // =========================================================================
    // Floating Multi-Select Helpers + 3D Tactical Radar + 360° Wheel + Ctrl+K
    // =========================================================================

    private async void MultiSelRallyFirst_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var checkedList = GetCheckedLiveChars();
        if (checkedList.Count < 2)
        {
            ShowToast("⚠ 請至少勾選 2 隻角色（其他勾選角將前往第 1 隻身邊）", 4);
            return;
        }
        var anchor = checkedList[0];
        var aNm = StripCloudPrefix(anchor.CharName);
        await DispatchMoveAllAsync(new Dictionary<string, object?>
        {
            ["kind"] = "char",
            ["targetTabId"] = anchor.TabId,
            ["targetCharKey"] = anchor.CharKey,
            ["targetCharName"] = aNm
        }, $"👤 {aNm} 身邊");
    }, "勾選角色集結至首選角");

    private async void FloatSelStopAuto_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(StopBothAutoAsync, "停掛");

    private async void FloatSelUnstuck_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => RunBulkActionAsync("squad-heal", "解卡重置跟隨／傳送暫存", new { }), "解卡重置");

    private async void FloatSelReleaseTakeover_Click(object sender, RoutedEventArgs e) =>
        await SafeUiAsync(() => RunBulkActionAsync("manual-takeover", "解除手動接管並恢復掛機", new { active = false, resume = true }), "解除手動接管");

    private void FloatSelClear_Click(object sender, RoutedEventArgs e)
    {
        _checkedKeys.Clear();
        foreach (var r in _rowByKey.Values) r.SetCheckedSilent(false);
        UpdateSelectionScopeUi();
        if (ReferenceEquals(MainTabs.SelectedItem, TacticalRadarTabItem)) RenderTacticalRadar();
        ShowToast("☐ 已取消所有帳號勾選");
    }

    private void OpenCmdKBtn_Click(object sender, RoutedEventArgs e) => OpenCmdK();
    private void OpenFleetWheelBtn_Click(object sender, RoutedEventArgs e)
    {
        OpenRadialWheel(new Point(ActualWidth / 2, ActualHeight / 2), null);
    }

    // --- 3D Isometric Tactical Radar Engine ---
    private void SyncRadarTimerState()
    {
        var active = IsLoaded && WindowState != WindowState.Minimized && ReferenceEquals(MainTabs?.SelectedItem, TacticalRadarTabItem);
        if (active)
        {
            if (_radarTimer == null)
            {
                _radarTimer = new DispatcherTimer(DispatcherPriority.Render) { Interval = TimeSpan.FromMilliseconds(45) };
                _radarTimer.Tick += (_, _) =>
                {
                    if (WindowState == WindowState.Minimized || !ReferenceEquals(MainTabs?.SelectedItem, TacticalRadarTabItem))
                    {
                        _radarTimer?.Stop();
                        return;
                    }
                    var fastMotion = RadarAutoSpinToggle?.IsChecked == true || _radarDragging;
                    var wantMs = fastMotion ? 45 : 130;
                    if (_radarTimer != null && Math.Abs(_radarTimer.Interval.TotalMilliseconds - wantMs) > 5)
                        _radarTimer.Interval = TimeSpan.FromMilliseconds(wantMs);
                    _radarPhase += fastMotion ? 0.045 : 0.11;
                    if (RadarAutoSpinToggle?.IsChecked == true && !_radarDragging) _radarYaw += 0.012;
                    RenderTacticalRadar();
                };
            }
            if (!_radarTimer.IsEnabled) _radarTimer.Start();
            SyncRadarMapFilterCombo();
            RenderTacticalRadar();
        }
        else
        {
            _radarTimer?.Stop();
        }
    }

    private void SyncRadarMapFilterCombo()
    {
        if (RadarMapFilterCombo == null) return;
        var mapCounts = new Dictionary<string, (string Label, int Count)>(StringComparer.Ordinal);
        foreach (var c in _latestChars)
        {
            var mk = c.MapId.HasValue ? c.MapId.Value.ToString() : "login";
            var lbl = !string.IsNullOrWhiteSpace(c.MapName) ? c.MapName : (c.MapId.HasValue ? $"地圖 {c.MapId.Value}" : "登入/離線");
            if (mapCounts.TryGetValue(mk, out var cur)) mapCounts[mk] = (cur.Label, cur.Count + 1);
            else mapCounts[mk] = (lbl, 1);
        }
        var sorted = mapCounts.OrderByDescending(kv => kv.Value.Count).ToList();
        var sig = _radarMapFilter + "|" + string.Join(",", sorted.Select(kv => kv.Key + ":" + kv.Value.Count));
        if (sig == _lastRadarMapComboSig) return;
        _lastRadarMapComboSig = sig;
        if (_radarMapFilter != "all" && !mapCounts.ContainsKey(_radarMapFilter)) _radarMapFilter = "all";

        _syncingRadarCombo = true;
        try
        {
            RadarMapFilterCombo.Items.Clear();
            RadarMapFilterCombo.Items.Add(new ComboBoxItem { Content = $"🌐 全部地圖 ({_latestChars.Count})", Tag = "all", IsSelected = _radarMapFilter == "all" });
            foreach (var kv in sorted.Take(10))
            {
                RadarMapFilterCombo.Items.Add(new ComboBoxItem
                {
                    Content = $"{kv.Value.Label} ({kv.Value.Count})",
                    Tag = kv.Key,
                    IsSelected = _radarMapFilter == kv.Key
                });
            }
            if (RadarMapFilterCombo.SelectedIndex < 0) RadarMapFilterCombo.SelectedIndex = 0;
        }
        finally { _syncingRadarCombo = false; }
    }

    private (double Sx, double Sy, double Depth, double Scale) RadarProject(double x, double y, double z, double w, double h)
    {
        if (_radarMode == "2d")
        {
            var s = 1.05 * _radarZoom;
            return (w * 0.5 + x * s, h * 0.52 + y * s, -z, s);
        }
        var cy = Math.Cos(_radarYaw); var sy = Math.Sin(_radarYaw);
        var cp = Math.Cos(_radarPitch); var sp = Math.Sin(_radarPitch);
        var rx = x * cy - y * sy;
        var ry = x * sy + y * cy;
        var py = ry * cp - z * sp;
        var pz = ry * sp + z * cp;
        var dist = 560.0 / Math.Clamp(_radarZoom, 0.45, 2.5);
        var scale = 720.0 / Math.Max(140.0, dist + pz);
        return (w * 0.5 + rx * scale, h * 0.54 + py * scale, pz, scale);
    }

    private static string RadarCharColorHex(CharacterTelemetry c)
    {
        if (c.Dead) return "#FF4D6D";
        if (c.PkEnabled) return "#FF5D6C";
        if (c.Stale || c.Reconnecting || (c.HpPct.HasValue && c.HpPct.Value < 35)) return "#F7C948";
        if (c.GameAutoOn) return "#34D399";
        if (c.EdisonAutoOn) return "#3EE0CF";
        if (!c.InWorld) return "#94A3B8";
        return "#38BDF8";
    }

    private sealed class RadarDrawingHost : FrameworkElement
    {
        private readonly DrawingVisual _visual = new();
        public RadarDrawingHost() { IsHitTestVisible = false; AddVisualChild(_visual); }
        protected override int VisualChildrenCount => 1;
        protected override Visual GetVisualChild(int index) => _visual;
        public DrawingContext RenderOpen() => _visual.RenderOpen();
    }

    private RadarDrawingHost? _radarHost;
    private readonly Dictionary<(string Hex, int Thick10), Pen> _radarPenCache = new();
    private readonly Dictionary<(string Text, bool Bold, string Hex), FormattedText> _radarTextCache = new();
    private static readonly Typeface RadarTfBold = new(new FontFamily("Microsoft JhengHei UI, Segoe UI"), FontStyles.Normal, FontWeights.Bold, FontStretches.Normal);
    private static readonly Typeface RadarTfSemi = new(new FontFamily("Microsoft JhengHei UI, Segoe UI"), FontStyles.Normal, FontWeights.SemiBold, FontStretches.Normal);
    private static readonly Pen RadarGridPen = CreateFrozenRadarPen("#1A38BDF8", 1.0);
    private static readonly Pen RadarSweepPen = CreateFrozenRadarPen("#553EE0CF", 2.0);
    private static readonly Pen RadarDangerHexPen = CreateFrozenRadarPen("#99FF5D6C", 1.4);
    private static readonly Pen RadarSafeHexPen = CreateFrozenRadarPen("#773EE0CF", 1.4);
    private static readonly Pen RadarLassoPen = CreateFrozenRadarPen("#3EE0CF", 1.5, new DashStyle(new[] { 5.0, 3.0 }, 0));

    private static Pen CreateFrozenRadarPen(string hex, double thickness, DashStyle? dash = null)
    {
        var p = new Pen(Fmt.BrushOf(hex), thickness);
        if (dash != null) p.DashStyle = dash;
        p.Freeze();
        return p;
    }

    private Pen GetRadarPen(string hex, double thickness)
    {
        var key = (hex, (int)Math.Round(thickness * 10));
        if (!_radarPenCache.TryGetValue(key, out var p))
        {
            p = CreateFrozenRadarPen(hex, key.Item2 / 10.0);
            if (_radarPenCache.Count > 128) _radarPenCache.Clear();
            _radarPenCache[key] = p;
        }
        return p;
    }

    private FormattedText GetRadarText(string text, bool bold, double size, string hex, double ppd)
    {
        var key = ($"{size:0.#}:{text}", bold, hex);
        if (!_radarTextCache.TryGetValue(key, out var ft))
        {
            ft = new FormattedText(text, System.Globalization.CultureInfo.CurrentUICulture, FlowDirection.LeftToRight, bold ? RadarTfBold : RadarTfSemi, size, Fmt.BrushOf(hex), ppd);
            if (_radarTextCache.Count > 256) _radarTextCache.Clear();
            _radarTextCache[key] = ft;
        }
        return ft;
    }

    private void RenderTacticalRadar()
    {
        if (TacticalRadarCanvas == null) return;
        var w = TacticalRadarCanvas.ActualWidth;
        var h = TacticalRadarCanvas.ActualHeight;
        if (w < 60 || h < 60) return;

        if (_radarHost == null)
        {
            _radarHost = new RadarDrawingHost();
            TacticalRadarCanvas.Children.Clear();
            TacticalRadarCanvas.Children.Add(_radarHost);
        }
        _radarProjectedNodes.Clear();

        var vis = _latestChars.Where(c =>
        {
            if (_radarMapFilter == "all") return true;
            var mk = c.MapId.HasValue ? c.MapId.Value.ToString() : "login";
            return mk == _radarMapFilter;
        }).ToList();

        int nAuto = 0, nPk = 0, nAlert = 0, nIdle = 0;
        long totalGph = 0;
        foreach (var c in vis)
        {
            totalGph += Math.Max(0, c.GoldPerHour);
            if (c.Dead || c.Stale || c.Reconnecting || (c.HpPct.HasValue && c.HpPct.Value < 35)) nAlert++;
            else if (c.PkEnabled) nPk++;
            else if (c.GameAutoOn || c.EdisonAutoOn) nAuto++;
            else nIdle++;
        }
        RadarHudTitle.Text = $"🛰 艦隊戰況（{vis.Count} 隻）";
        RadarHudStats.Text = $"掛機 {nAuto} · PK {nPk} · 警示 {nAlert} · 待命 {nIdle}";
        RadarHudGold.Text = $"預估總時薪：{Fmt.Compact(totalGph)} / 時";

        var ppd = VisualTreeHelper.GetDpi(this).PixelsPerDip;
        using var dc = _radarHost.RenderOpen();

        // 3D base holographic grid
        for (double g = -240; g <= 240; g += 48)
        {
            var a = RadarProject(g, -240, 0, w, h);
            var b = RadarProject(g, 240, 0, w, h);
            dc.DrawLine(RadarGridPen, new Point(a.Sx, a.Sy), new Point(b.Sx, b.Sy));
            var c1 = RadarProject(-240, g, 0, w, h);
            var d1 = RadarProject(240, g, 0, w, h);
            dc.DrawLine(RadarGridPen, new Point(c1.Sx, c1.Sy), new Point(d1.Sx, d1.Sy));
        }

        // Animated radar sweep line
        var swC = RadarProject(0, 0, 1, w, h);
        var swE = RadarProject(Math.Cos(_radarPhase) * 230, Math.Sin(_radarPhase) * 230, 1, w, h);
        dc.DrawLine(RadarSweepPen, new Point(swC.Sx, swC.Sy), new Point(swE.Sx, swE.Sy));

        if (vis.Count == 0)
        {
            var emptyFt = GetRadarText("📡 等待角色遙測連線中…（連線後將呈現 3D 艦隊星圖）", true, 14, "#7D95B8", ppd);
            dc.DrawText(emptyFt, new Point(Math.Max(20, w / 2 - emptyFt.Width / 2), h / 2 - 10));
            return;
        }

        // Group into map or host clusters
        var clusters = new Dictionary<string, (string Label, List<CharacterTelemetry> List)>(StringComparer.Ordinal);
        foreach (var c in vis)
        {
            var key = _radarMode == "hosts"
                ? (string.IsNullOrWhiteSpace(c.RemoteNodeLabel) ? "本機" : c.RemoteNodeLabel)
                : (c.MapId.HasValue ? ("m:" + c.MapId.Value) : "m:login");
            var label = _radarMode == "hosts"
                ? ("💻 " + (string.IsNullOrWhiteSpace(c.RemoteNodeLabel) ? "本機" : c.RemoteNodeLabel))
                : (!string.IsNullOrWhiteSpace(c.MapName) ? c.MapName : (c.MapId.HasValue ? $"地圖 {c.MapId.Value}" : "🔑 登入畫面"));
            if (!clusters.TryGetValue(key, out var cl)) { cl = (label, new List<CharacterTelemetry>()); clusters[key] = cl; }
            cl.List.Add(c);
        }
        var clList = clusters.Values.OrderByDescending(x => x.List.Count).ToList();

        var nodes = new List<(CharacterTelemetry C, (double Sx, double Sy, double Depth, double Scale) BaseP, (double Sx, double Sy, double Depth, double Scale) TopP)>(vis.Count);
        var nCl = clList.Count;
        for (int ci = 0; ci < nCl; ci++)
        {
            var cl = clList[ci];
            double cx0 = 0, cy0 = 0, rad = nCl > 1 ? (nCl <= 3 ? 76 : 60) : 160;
            if (nCl > 1)
            {
                var ang = (ci / (double)nCl) * Math.PI * 2 - Math.PI / 2;
                var ringR = nCl <= 3 ? 132 : 162;
                cx0 = Math.Cos(ang) * ringR;
                cy0 = Math.Sin(ang) * ringR;
            }

            // Hexagonal holographic platform
            var hasDanger = cl.List.Any(x => x.Dead || x.PkEnabled);
            var geo = new StreamGeometry();
            using (var gctx = geo.Open())
            {
                for (int s = 0; s < 6; s++)
                {
                    var a = (s / 6.0) * Math.PI * 2 + Math.PI / 6.0;
                    var p = RadarProject(cx0 + Math.Cos(a) * rad, cy0 + Math.Sin(a) * rad, 3, w, h);
                    if (s == 0) gctx.BeginFigure(new Point(p.Sx, p.Sy), true, true);
                    else gctx.LineTo(new Point(p.Sx, p.Sy), true, false);
                }
            }
            geo.Freeze();
            dc.DrawGeometry(Fmt.BrushOf(hasDanger ? "#385C1626" : "#38123854"), hasDanger ? RadarDangerHexPen : RadarSafeHexPen, geo);

            var lblP = RadarProject(cx0, cy0 + rad + 14, 4, w, h);
            var clFt = GetRadarText($"{cl.Label} ({cl.List.Count})", true, 11.5, "#93C5FD", ppd);
            dc.DrawText(clFt, new Point(lblP.Sx - clFt.Width / 2, lblP.Sy - 8));

            var validXY = cl.List.Where(x => x.X.HasValue && x.Y.HasValue && _radarMode != "hosts").ToList();
            double minX = double.MaxValue, maxX = double.MinValue, minY = double.MaxValue, maxY = double.MinValue;
            foreach (var x in validXY)
            {
                if (x.X!.Value < minX) minX = x.X.Value; if (x.X.Value > maxX) maxX = x.X.Value;
                if (x.Y!.Value < minY) minY = x.Y.Value; if (x.Y.Value > maxY) maxY = x.Y.Value;
            }
            var span = Math.Max(12.0, Math.Max(maxX - minX, maxY - minY));
            var midX = (minX + maxX) / 2.0;
            var midY = (minY + maxY) / 2.0;

            for (int idx = 0; idx < cl.List.Count; idx++)
            {
                var c = cl.List[idx];
                double lx, ly;
                if (_radarMode != "hosts" && c.X.HasValue && c.Y.HasValue && validXY.Count >= 2 && (maxX - minX > 0 || maxY - minY > 0))
                {
                    lx = ((c.X.Value - midX) / span) * (rad * 1.15);
                    ly = ((c.Y.Value - midY) / span) * (rad * 1.15);
                }
                else
                {
                    var a = (idx / (double)Math.Max(1, cl.List.Count)) * Math.PI * 2 + (_radarMode == "hosts" ? _radarPhase * 0.25 : 0);
                    var rr = cl.List.Count == 1 ? 0 : (rad * (0.42 + (idx % 2) * 0.2));
                    lx = Math.Cos(a) * rr;
                    ly = Math.Sin(a) * rr;
                }
                var hpH = 14 + Math.Clamp(c.HpPct ?? 50, 0, 100) * 0.36;
                var baseP = RadarProject(cx0 + lx, cy0 + ly, 4, w, h);
                var topP = RadarProject(cx0 + lx, cy0 + ly, _radarMode == "2d" ? 4 : hpH, w, h);
                nodes.Add((c, baseP, topP));
            }
        }

        // Leader / Follower energy tether beams (O(N) lookup maps)
        var leaderByCh = new Dictionary<string, (double Sx, double Sy)>(StringComparer.Ordinal);
        var byCleanName = new Dictionary<string, (double Sx, double Sy)>(StringComparer.OrdinalIgnoreCase);
        foreach (var n in nodes)
        {
            if (n.C.SquadRole == "leader") leaderByCh[$"{n.C.Server}:{n.C.SquadChannel}"] = (n.TopP.Sx, n.TopP.Sy);
            var cn = StripCloudPrefix(n.C.CharName);
            if (!string.IsNullOrEmpty(cn) && !byCleanName.ContainsKey(cn)) byCleanName[cn] = (n.TopP.Sx, n.TopP.Sy);
        }

        var dashStyle = new DashStyle(new[] { 4.0, 4.0 }, -_radarPhase * 10);
        dashStyle.Freeze();
        var followPen = CreateFrozenRadarPen("#99C084FC", 1.4, dashStyle);
        var squadPen = CreateFrozenRadarPen("#663EE0CF", 1.4, dashStyle);
        foreach (var n in nodes)
        {
            (double Sx, double Sy)? tgt = null;
            bool isFollow = false;
            if (!string.IsNullOrWhiteSpace(n.C.FollowCharStage) && !string.IsNullOrWhiteSpace(n.C.FollowCharTarget))
            {
                if (byCleanName.TryGetValue(StripCloudPrefix(n.C.FollowCharTarget), out var fp)) { tgt = fp; isFollow = true; }
            }
            else if (n.C.SquadRole == "member" && n.C.SquadActive && leaderByCh.TryGetValue($"{n.C.Server}:{n.C.SquadChannel}", out var lp))
            {
                tgt = lp;
            }
            if (tgt.HasValue)
                dc.DrawLine(isFollow ? followPen : squadPen, new Point(n.TopP.Sx, n.TopP.Sy), new Point(tgt.Value.Sx, tgt.Value.Sy));
        }

        // Depth-sorted character pillars & orbs
        nodes.Sort((a, b) => b.BaseP.Depth.CompareTo(a.BaseP.Depth));
        var tagBg = Fmt.BrushOf("#CC060C18");
        foreach (var n in nodes)
        {
            var c = n.C;
            var hex = RadarCharColorHex(c);
            var brush = Fmt.BrushOf(hex);
            var isSel = _checkedKeys.Contains(KeyOf(c));
            var isHov = string.Equals(_hoveredRadarTabId, c.TabId, StringComparison.Ordinal);
            var r = Math.Clamp(7.5 * n.TopP.Scale, 5.5, 11.5);

            if (c.PkEnabled || c.Dead || isSel || isHov || c.SquadRole == "leader")
            {
                var pulse = 1.65 + 0.45 * Math.Sin(_radarPhase * (c.PkEnabled || c.Dead ? 5.5 : 2.5));
                var hr = r * pulse;
                var ringHex = isSel ? "#5EF2E3" : (c.SquadRole == "leader" ? "#F7C948" : hex);
                dc.PushOpacity((isSel || isHov) ? 0.95 : 0.6);
                dc.DrawEllipse(null, GetRadarPen(ringHex, (isSel || isHov) ? 2.2 : 1.3), new Point(n.BaseP.Sx, n.BaseP.Sy), hr, hr);
                dc.Pop();
            }

            if (_radarMode != "2d")
            {
                dc.PushOpacity(0.78);
                dc.DrawLine(GetRadarPen(hex, Math.Max(2.5, r * 0.48)), new Point(n.BaseP.Sx, n.BaseP.Sy), new Point(n.TopP.Sx, n.TopP.Sy));
                dc.Pop();
            }

            dc.DrawEllipse(brush, GetRadarPen(isSel ? "#FFFFFF" : "#081222", isSel ? 2.4 : 1.3), new Point(n.TopP.Sx, n.TopP.Sy), r, r);

            var cleanNm = StripCloudPrefix(c.CharName);
            if (cleanNm.Length > 9) cleanNm = cleanNm[..9];
            var pfx = c.Dead ? "💀" : (c.SquadRole == "leader" ? "👑" : (c.PkEnabled ? "⚔" : ""));
            var emphatic = isSel || isHov;
            var ft = GetRadarText(pfx + cleanNm, emphatic, emphatic ? 11.5 : 10.5, isSel ? "#7FF7EA" : "#EAF4FF", ppd);
            var tagW = ft.Width + 8;
            var tagH = ft.Height + 2;
            var tagX = n.TopP.Sx - tagW / 2;
            var tagY = n.TopP.Sy - r - tagH - 4;
            dc.DrawRoundedRectangle(tagBg, null, new Rect(tagX, tagY, tagW, tagH), 4, 4);
            dc.DrawText(ft, new Point(tagX + 4, tagY + 1));

            _radarProjectedNodes.Add((c, n.TopP.Sx, n.TopP.Sy, Math.Max(13, r + 6)));
        }

        // Lasso multi-select rectangle
        if (_radarLasso && _radarDragMoved)
        {
            var lx = Math.Min(_radarDrag0.X, _radarDrag1.X);
            var ly = Math.Min(_radarDrag0.Y, _radarDrag1.Y);
            var lw = Math.Abs(_radarDrag1.X - _radarDrag0.X);
            var lh = Math.Abs(_radarDrag1.Y - _radarDrag0.Y);
            dc.DrawRectangle(Fmt.BrushOf("#243EE0CF"), RadarLassoPen, new Rect(lx, ly, lw, lh));
        }
    }

    private (CharacterTelemetry Char, double Sx, double Sy, double R)? RadarHitTest(Point p)
    {
        for (int i = _radarProjectedNodes.Count - 1; i >= 0; i--)
        {
            var n = _radarProjectedNodes[i];
            var dx = p.X - n.Sx; var dy = p.Y - n.Sy;
            if (dx * dx + dy * dy <= n.R * n.R) return n;
        }
        return null;
    }

    private void SetRadarMode(string mode)
    {
        _radarMode = mode;
        var priStyle = (Style)FindResource("PrimaryBtn");
        var darkStyle = (Style)FindResource("DarkBtn");
        RadarMode3dBtn.Style = mode == "3d" ? priStyle : darkStyle;
        RadarMode2dBtn.Style = mode == "2d" ? priStyle : darkStyle;
        RadarModeHostsBtn.Style = mode == "hosts" ? priStyle : darkStyle;
        RenderTacticalRadar();
    }

    private void RadarMode3d_Click(object sender, RoutedEventArgs e) => SetRadarMode("3d");
    private void RadarMode2d_Click(object sender, RoutedEventArgs e) => SetRadarMode("2d");
    private void RadarModeHosts_Click(object sender, RoutedEventArgs e) => SetRadarMode("hosts");
    private void RadarResetView_Click(object sender, RoutedEventArgs e) { _radarYaw = 0.62; _radarPitch = 0.68; _radarZoom = 1.0; _radarMapFilter = "all"; _lastRadarMapComboSig = ""; SyncRadarMapFilterCombo(); RenderTacticalRadar(); }
    private void RadarCanvas_SizeChanged(object sender, SizeChangedEventArgs e) { if (ReferenceEquals(MainTabs?.SelectedItem, TacticalRadarTabItem)) RenderTacticalRadar(); }
    private void RadarMapFilter_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (_syncingRadarCombo || !IsLoaded) return;
        _radarMapFilter = (RadarMapFilterCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all";
        RenderTacticalRadar();
    }

    private void RadarCanvas_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        var pos = e.GetPosition(TacticalRadarCanvas);
        _radarDragging = true;
        _radarLasso = (Keyboard.Modifiers & ModifierKeys.Shift) != 0;
        _radarDragMoved = false;
        _radarDrag0 = _radarDrag1 = pos;
        TacticalRadarCanvas.CaptureMouse();
    }

    private void RadarCanvas_MouseMove(object sender, MouseEventArgs e)
    {
        var pos = e.GetPosition(TacticalRadarCanvas);
        if (_radarDragging)
        {
            if (Math.Sqrt(Math.Pow(pos.X - _radarDrag0.X, 2) + Math.Pow(pos.Y - _radarDrag0.Y, 2)) > 4) _radarDragMoved = true;
            if (_radarLasso)
            {
                _radarDrag1 = pos;
            }
            else if (_radarMode != "2d")
            {
                _radarYaw += (pos.X - _radarDrag1.X) * 0.0085;
                _radarPitch = Math.Clamp(_radarPitch + (pos.Y - _radarDrag1.Y) * 0.007, 0.18, 1.42);
                _radarDrag1 = pos;
            }
            RenderTacticalRadar();
            return;
        }
        var hit = RadarHitTest(pos);
        if (hit.HasValue)
        {
            var c = hit.Value.Char;
            _hoveredRadarTabId = c.TabId;
            TacticalRadarCanvas.Cursor = Cursors.Hand;
            var nm = StripCloudPrefix(c.CharName);
            var st = c.Dead ? "💀 已死亡" : (c.PkEnabled ? $"⚔ PK：{c.PkTargetName}" : (c.GameAutoOn ? "🎮 遊戲AUTO" : (c.EdisonAutoOn ? "⚡ 修改器AUTO" : "待命中")));
            RadarHoverTitle.Text = $"{nm} [{(string.IsNullOrWhiteSpace(c.Server) ? "S2" : c.Server.ToUpperInvariant())}]";
            RadarHoverLine1.Text = $"{st} · HP {c.HpPct ?? 0}% / MP {c.MpPct ?? 0}%";
            RadarHoverLine2.Text = $"{c.MapName} {(c.X.HasValue ? $"({c.X},{c.Y})" : "")} · 時薪 {Fmt.Compact(c.GoldPerHour)}";
            RadarHoverCard.Margin = new Thickness(Math.Clamp(pos.X + 16, 8, Math.Max(8, TacticalRadarCanvas.ActualWidth - 265)), Math.Clamp(pos.Y - 18, 8, Math.Max(8, TacticalRadarCanvas.ActualHeight - 115)), 0, 0);
            RadarHoverCard.Visibility = Visibility.Visible;
        }
        else
        {
            _hoveredRadarTabId = "";
            TacticalRadarCanvas.Cursor = Cursors.SizeAll;
            RadarHoverCard.Visibility = Visibility.Collapsed;
        }
    }

    private async void RadarCanvas_MouseLeftButtonUp(object sender, MouseButtonEventArgs e) => await SafeUiAsync(async () =>
    {
        if (!_radarDragging) return;
        var pos = e.GetPosition(TacticalRadarCanvas);
        var wasLasso = _radarLasso;
        var wasMoved = _radarDragMoved;
        _radarDragging = false;
        _radarLasso = false;
        TacticalRadarCanvas.ReleaseMouseCapture();

        if (wasLasso && wasMoved)
        {
            var x0 = Math.Min(_radarDrag0.X, _radarDrag1.X); var x1 = Math.Max(_radarDrag0.X, _radarDrag1.X);
            var y0 = Math.Min(_radarDrag0.Y, _radarDrag1.Y); var y1 = Math.Max(_radarDrag0.Y, _radarDrag1.Y);
            int added = 0;
            foreach (var n in _radarProjectedNodes)
            {
                if (n.Sx >= x0 && n.Sx <= x1 && n.Sy >= y0 && n.Sy <= y1)
                {
                    _checkedKeys.Add(KeyOf(n.Char));
                    added++;
                }
            }
            if (added > 0)
            {
                foreach (var r in _rows) r.IsChecked = _checkedKeys.Contains(r.Key);
                UpdateSelectionScopeUi();
                RenderTacticalRadar();
                ShowToast($"🎯 沙盤框選已勾選 {added} 隻角色");
            }
            return;
        }

        if (!wasMoved)
        {
            var hit = RadarHitTest(pos);
            if (hit.HasValue)
            {
                var c = hit.Value.Char;
                if ((Keyboard.Modifiers & ModifierKeys.Alt) != 0)
                {
                    var nm = StripCloudPrefix(c.CharName);
                    await DispatchMoveAllAsync(new Dictionary<string, object?>
                    {
                        ["kind"] = "char",
                        ["targetTabId"] = c.TabId,
                        ["targetCharKey"] = c.CharKey,
                        ["targetCharName"] = nm
                    }, $"👤 {nm} 身邊");
                }
                else
                {
                    var k = KeyOf(c);
                    if (!_checkedKeys.Remove(k)) _checkedKeys.Add(k);
                    foreach (var r in _rows) r.IsChecked = _checkedKeys.Contains(r.Key);
                    UpdateSelectionScopeUi();
                    RenderTacticalRadar();
                }
            }
        }
    }, "沙盤操作");

    private void RadarCanvas_MouseRightButtonDown(object sender, MouseButtonEventArgs e)
    {
        var pos = e.GetPosition(TacticalRadarCanvas);
        var hit = RadarHitTest(pos);
        var hostPt = e.GetPosition(RadialWheelHostCanvas);
        OpenRadialWheel(hostPt, hit?.Char);
    }

    private void RadarCanvas_MouseWheel(object sender, MouseWheelEventArgs e)
    {
        _radarZoom = Math.Clamp(_radarZoom * (e.Delta > 0 ? 1.1 : 0.91), 0.55, 2.35);
        RenderTacticalRadar();
    }

    private void RadarCanvas_MouseLeave(object sender, MouseEventArgs e)
    {
        _hoveredRadarTabId = "";
        RadarHoverCard.Visibility = Visibility.Collapsed;
    }

    // --- 360° Vector Radial Pie Command Wheel ---
    private void OpenRadialWheel(Point hostPos, CharacterTelemetry? target)
    {
        CloseCmdK();
        var hostW = RadialWheelHostCanvas.ActualWidth > 100 ? RadialWheelHostCanvas.ActualWidth : ActualWidth;
        var hostH = RadialWheelHostCanvas.ActualHeight > 100 ? RadialWheelHostCanvas.ActualHeight : ActualHeight;
        var cx = Math.Clamp(hostPos.X, 150, Math.Max(150, hostW - 150));
        var cy = Math.Clamp(hostPos.Y, 150, Math.Max(150, hostH - 150));
        Canvas.SetLeft(RadialWheelContainer, cx - 140);
        Canvas.SetTop(RadialWheelContainer, cy - 140);

        var isSingle = target != null;
        var nm = isSingle ? StripCloudPrefix(target!.CharName) : "目標艦隊";
        RwCenterWho.Text = isSingle ? nm : (_checkedKeys.Count > 0 ? "已勾選艦隊" : "全體艦隊");
        RwCenterSub.Text = isSingle
            ? (target!.Dead ? "💀 已死亡" : $"HP {target.HpPct ?? 0}% · {target.MapName}")
            : $"{(_checkedKeys.Count > 0 ? _checkedKeys.Count : _latestChars.Count)} 隻目標";
        RwCenterAct.Text = "點選扇區";

        var wedges = new List<(string Icon, string Label, string HoverBg, string HoverStroke, Func<Task> Action)>
        {
            ("🤖", isSingle ? (target!.GameAutoOn ? "停內建AUTO" : "開內建AUTO") : "開內建AUTO", "#184E5E", "#5EF2E3", async () =>
            {
                if (isSingle) ReportSingleControlResult(nm, "切換遊戲內建 AUTO", await SendServerControlAsync("game-auto", new[] { target!.TabId }, false, 0, new { on = "toggle" }));
                else await RunSwitchToGameAutoAsync();
            }),
            ("⚙", isSingle ? (target!.EdisonAutoOn ? "停修改AUTO" : "開修改AUTO") : "開修改AUTO", "#184E5E", "#5EF2E3", async () =>
            {
                if (isSingle) await ToggleSingleEdisonAutoAsync(target!, nm);
                else await RunSwitchToEdisonAutoAsync();
            }),
            ("🖐", isSingle ? (target!.ManualTakeover ? "解除接管" : "手動接管") : "解除接管", "#5E4612", "#FBBF24", async () =>
            {
                if (isSingle)
                {
                    var was = target!.ManualTakeover;
                    ReportSingleControlResult(nm, was ? "解除接管並恢復" : "進入手動接管",
                        await SendServerControlAsync("manual-takeover", new[] { target.TabId }, false, 0,
                            was ? new { active = false, resume = true } : new { active = true, reason = "轉盤手動接管" }));
                }
                else
                {
                    await RunBulkActionAsync("manual-takeover", "解除手動接管並恢復", new { active = false, resume = true });
                }
            }),
            ("📍", isSingle ? "全體飛來" : "勾選集結", "#5E4612", "#F7C948", async () =>
            {
                if (isSingle)
                    await DispatchMoveAllAsync(new Dictionary<string, object?> { ["kind"] = "char", ["targetTabId"] = target!.TabId, ["targetCharKey"] = target.CharKey, ["targetCharName"] = nm }, $"👤 {nm} 身邊");
                else
                {
                    var checkedList = GetCheckedLiveChars();
                    if (checkedList.Count >= 2)
                    {
                        var anchor = checkedList[0];
                        var aNm = StripCloudPrefix(anchor.CharName);
                        await DispatchMoveAllAsync(new Dictionary<string, object?> { ["kind"] = "char", ["targetTabId"] = anchor.TabId, ["targetCharKey"] = anchor.CharKey, ["targetCharName"] = aNm }, $"👤 {aNm} 身邊");
                    }
                    else ShowToast("⚠ 請先勾選至少 2 隻角色或對單一角色開轉盤");
                }
            }),
            ("🧲", isSingle ? "全體跟隨" : "全停掛機", "#4A2272", "#C084FC", async () =>
            {
                if (isSingle) await StartFollowCharAsync(target!.TabId, target.CharKey, nm);
                else await StopBothAutoAsync();
            }),
            ("🏠", "緊急回城", "#6B1828", "#FF7582", async () =>
            {
                if (isSingle) ReportSingleControlResult(nm, "緊急回城", await SendServerControlAsync("town-recall", new[] { target!.TabId }, false, 0));
                else await RunBulkActionAsync("town-recall", "全體緊急回城", new { });
            }),
            ("💫", (isSingle && !target!.Dead) ? "解卡重置" : "復活／解卡", "#4A2272", "#C084FC", async () =>
            {
                if (isSingle)
                {
                    if (target!.Dead) ReportSingleControlResult(nm, "復活回城", await SendServerControlAsync("revive-char", new[] { target.TabId }, false, 0));
                    else ReportSingleControlResult(nm, "解卡重置", await SendServerControlAsync("squad-heal", new[] { target.TabId }, false, 0));
                }
                else
                {
                    await ReviveScopedAsync(healIfNone: true);
                }
            }),
            ("🔄", "F5 重整", "#184E5E", "#5EF2E3", async () =>
            {
                if (isSingle) ReportSingleControlResult(nm, "單獨 F5", await SendServerControlAsync("reload", new[] { target!.TabId }, false, 0));
                else await RunBulkActionAsync("reload", "批次 F5 重整", new { });
            }),
            ("🔐", isSingle ? "重試登入" : "自動登入分頁", "#5E4612", "#F7C948", async () =>
            {
                if (isSingle) ReportSingleControlResult(nm, "立即重試登入", await SendServerControlAsync("login-control", new[] { target!.TabId }, false, 0, new { sub = "retry-now" }));
                else MainTabs.SelectedItem = AutoLoginTabItem;
            })
        };

        RadialWheelSlicesCanvas.Children.Clear();
        const double r0 = 54, r1 = 134, center = 140;
        var step = Math.PI * 2.0 / wedges.Count;
        const double gap = 0.032;

        for (int i = 0; i < wedges.Count; i++)
        {
            var w = wedges[i];
            var a0 = -Math.PI / 2 - step / 2 + i * step + gap;
            var a1 = -Math.PI / 2 + step / 2 + i * step - gap;
            var am = (a0 + a1) / 2.0;

            var p1 = new Point(center + r1 * Math.Cos(a0), center + r1 * Math.Sin(a0));
            var p2 = new Point(center + r1 * Math.Cos(a1), center + r1 * Math.Sin(a1));
            var p3 = new Point(center + r0 * Math.Cos(a1), center + r0 * Math.Sin(a1));
            var p4 = new Point(center + r0 * Math.Cos(a0), center + r0 * Math.Sin(a0));

            var fig = new PathFigure { StartPoint = p1, IsClosed = true };
            fig.Segments.Add(new ArcSegment(p2, new Size(r1, r1), 0, false, SweepDirection.Clockwise, true));
            fig.Segments.Add(new LineSegment(p3, true));
            fig.Segments.Add(new ArcSegment(p4, new Size(r0, r0), 0, false, SweepDirection.Counterclockwise, true));
            var geo = new PathGeometry();
            geo.Figures.Add(fig);

            var normFill = Fmt.BrushOf("#EC0D1A30");
            var normStroke = Fmt.BrushOf("#5C3EE0CF");
            var hovFill = Fmt.BrushOf("#F2" + w.HoverBg.TrimStart('#'));
            var hovStroke = Fmt.BrushOf(w.HoverStroke);

            var slice = new Shapes.Path
            {
                Data = geo,
                Fill = normFill,
                Stroke = normStroke,
                StrokeThickness = 1.4,
                Cursor = Cursors.Hand
            };
            slice.MouseEnter += (_, _) => { slice.Fill = hovFill; slice.Stroke = hovStroke; slice.StrokeThickness = 2.0; RwCenterAct.Text = $"{w.Icon} {w.Label}"; };
            slice.MouseLeave += (_, _) => { slice.Fill = normFill; slice.Stroke = normStroke; slice.StrokeThickness = 1.4; RwCenterAct.Text = "點選扇區"; };
            slice.MouseLeftButtonDown += async (_, ev) =>
            {
                ev.Handled = true;
                CloseRadialWheel();
                await SafeUiAsync(w.Action, w.Label);
            };
            RadialWheelSlicesCanvas.Children.Add(slice);

            var rMid = (r0 + r1) / 2.0;
            var lx = center + rMid * Math.Cos(am);
            var ly = center + rMid * Math.Sin(am);
            var sp = new StackPanel { IsHitTestVisible = false, Width = 68 };
            sp.Children.Add(new TextBlock { Text = w.Icon, FontSize = 15, HorizontalAlignment = HorizontalAlignment.Center });
            sp.Children.Add(new TextBlock { Text = w.Label, FontSize = 10.5, FontWeight = FontWeights.Bold, Foreground = Fmt.BrushOf("#EEF6FF"), HorizontalAlignment = HorizontalAlignment.Center });
            Canvas.SetLeft(sp, lx - 34);
            Canvas.SetTop(sp, ly - 17);
            RadialWheelSlicesCanvas.Children.Add(sp);
        }

        RadialWheelOverlay.Visibility = Visibility.Visible;
    }

    private void CloseRadialWheel() => RadialWheelOverlay.Visibility = Visibility.Collapsed;
    private void RadialOverlay_MouseDown(object sender, MouseButtonEventArgs e) => CloseRadialWheel();

    // --- Ctrl+K Spotlight Visual Command Palette ---
    private void OpenCmdK()
    {
        CloseRadialWheel();
        CmdKInputBox.Text = "";
        RefreshCmdKItems("");
        CmdKOverlay.Visibility = Visibility.Visible;
        CmdKInputBox.Focus();
    }

    private void CloseCmdK() => CmdKOverlay.Visibility = Visibility.Collapsed;
    private void CmdKOverlay_MouseDown(object sender, MouseButtonEventArgs e) => CloseCmdK();
    private void CmdKCard_MouseDown(object sender, MouseButtonEventArgs e) => e.Handled = true;

    private void RefreshCmdKItems(string rawQuery)
    {
        var q = (rawQuery ?? "").Trim();
        var list = new List<CmdKItemVm>();

        void AddItem(string ico, string title, string desc, string tag, int scoreBase, Func<Task> run)
        {
            if (!string.IsNullOrEmpty(q) && !ContainsCI($"{title} {desc} {tag}", q)) return;
            var boost = !string.IsNullOrEmpty(q) && title.StartsWith(q, StringComparison.OrdinalIgnoreCase) ? 45 : 0;
            list.Add(new CmdKItemVm { Icon = ico, Title = title, Desc = desc, Tag = tag, Score = scoreBase + boost, ExecuteAsync = run });
        }

        AddItem("⚙", "切換至獨立「⚙ 內建AUTO」設置中心 (Alt+N)", "檢視全艦隊內建 AUTO 即時參數與健檢，批次套用補水／逃生／魔法／BUFF／召喚設定", "分頁跳轉", 98, () => { OpenNativeAutoTab(null); return Task.CompletedTask; });
        AddItem("🎯", "開啟專屬練功點批量總控 (Alt+G)", "批量指派練功點、複製單角設定、套用分組／AUTO預設／排程與艦隊方案", "批量設定", 97, () => { CharSpotOpenManager_Click(this, new RoutedEventArgs()); return Task.CompletedTask; });
        AddItem("📚", "開啟練功點清單與圖內全員行動中心", "管理自訂練功點清單，細設圖內陣型、遇敵策略、連動備用點與6區專屬AUTO，一鍵派駐全員", "批量設定", 96, () => { OpenSpotLibraryDialog(this); return Task.CompletedTask; });
        AddItem("👤", "開啟帳號顯示與過濾設定 (Alt+V)", "設定主控台要顯示與受控的帳號白名單", "批量設定", 95, () => { AccountSettingsBtn_Click(this, new RoutedEventArgs()); return Task.CompletedTask; });
        AddItem("🧠", "開啟擬人化與動作協調設定 (Alt+H)", "設定多開錯峰、同 IP 防撞與微歇防偵測策略", "批量設定", 94, () => { OpenHumanSettingsShortcut_Click(this, new RoutedEventArgs()); return Task.CompletedTask; });
        AddItem("💾", "儲存目前勾選為常用選取組合", "把目前勾選清單命名儲存，之後一鍵套用", "快選分隊", 93, () => { PromptSaveSelectionGroup(); return Task.CompletedTask; });
        foreach (var grp in _savedSelectionGroups)
        {
            var g = grp;
            AddItem("⭐", $"載入選取組合：{g.Name}", $"一鍵勾選已儲存組合（共 {g.Keys.Count} 個帳號）", "常用選組", 92, () => { MainTabs.SelectedItem = OverviewTabItem; ApplySavedSelectionGroup(g, false); return Task.CompletedTask; });
        }
        if (!string.IsNullOrEmpty(q))
        {
            foreach (var cg in _rows.Select(r => GetCharClassLabel(r.Raw)).Where(s => !string.IsNullOrEmpty(s)).GroupBy(s => s))
            {
                var cls = cg.Key;
                AddItem("⚔", $"勾選同職業：{cls} ({cg.Count()}隻)", $"快速圈選目前列表中所有「{cls}」角色", "快選分隊", 89, () => { MainTabs.SelectedItem = OverviewTabItem; ApplyPredicateSelection(r => string.Equals(GetCharClassLabel(r.Raw), cls, StringComparison.Ordinal), $"職業 {cls}", false); return Task.CompletedTask; });
            }
        }
        AddItem("⌨", "開啟快捷鍵與批量設定速查表 (F1)", "一覽所有圈選、選組、批量設定與戰術快捷鍵", "說明", 90, () => { ToggleShortcutHelpOverlay(); return Task.CompletedTask; });
        AddItem("🌐", "切換至 3D 全息戰術沙盤", "開啟 3D 戰術雷達與空間星圖 (Alt+R)", "視覺沙盤", 96, () => { MainTabs.SelectedItem = TacticalRadarTabItem; return Task.CompletedTask; });
        AddItem("⛶", "切換專注監控模式（最大化角色表格）", "一鍵隱藏／還原上方 KPI 與戰術列，大視野監控多開艦隊 (Alt+Z)", "視圖佈局", 95, () => { ToggleFocusMode(); return Task.CompletedTask; });
        AddItem("☠", "開啟攻擊者黑名單分頁", "檢視遭其他玩家攻擊自動紀錄之名單、血盟與出沒座標", "安全防禦", 94, () => { if (AttackerBlacklistTabItem != null) MainTabs.SelectedItem = AttackerBlacklistTabItem; return Task.CompletedTask; });
        AddItem("📈", "切換至圖表分析戰情中心", "檢視打幣時序趨勢、狀態環圖、多主機/地圖效率與生存熱力矩陣 (Alt+C)", "數據圖表", 95, () => { if (AnalyticsTabItem != null) MainTabs.SelectedItem = AnalyticsTabItem; return Task.CompletedTask; });
        AddItem("📋", "開啟事件日誌", "查詢角色、警告、錯誤、尋路和修復紀錄 (Alt+J)", "Log", 95, () => { MainTabs.SelectedItem = SpotLogsTab; return Task.CompletedTask; });
        AddItem("⚙", "切換至系統與中樞診斷中心", "檢視 4 主機叢集同步矩陣、資安健檢、記憶體負載與一鍵維運工具箱 (Alt+S)", "系統診斷", 94, () => { if (DiagnosticsTabItem != null) MainTabs.SelectedItem = DiagnosticsTabItem; return Task.CompletedTask; });
        AddItem("🎯", "開啟 360° 環形快操轉盤", "快速環形盲操作 (Ctrl+Q)", "快操轉盤", 95, () => { OpenRadialWheel(new Point(ActualWidth / 2, ActualHeight / 2), null); return Task.CompletedTask; });
        AddItem("🔐", "切換至便捷自動登入中心", "管理加密金庫、分頁綁定與極速並行登入 (Alt+L)", "自動登入", 95, () => { MainTabs.SelectedItem = AutoLoginTabItem; return Task.CompletedTask; });
        AddItem("🤖", "切換至 AI 智慧指揮大腦", "開啟 AI 多開指令、全自動托管、劇本與艦隊診斷 (Alt+A)", "AI 控制", 96, () => { MainTabs.SelectedItem = AiControlTabItem; _ = LoadAiStatusAsync(false, true); Dispatcher.BeginInvoke(() => AiPromptBox?.Focus()); return Task.CompletedTask; });
        AddItem("📊", "AI 艦隊深度診斷健檢 (0ms)", "即時分析打幣時薪排行、停掛卡點、補給預警與一鍵處方", "AI 控制", 95, async () => { MainTabs.SelectedItem = AiControlTabItem; await RunAiFleetAnalyzeAsync(""); });
        AddItem("🤖", "開關 AI 全自動托管大腦 (Autopilot)", "一鍵切換 24/7 自主巡檢與自癒托管模式", "AI 控制", 94, async () => { var r = await PostAiApiAsync("autopilot", new { action = "toggle" }); if (r != null && r.Ok) { HydrateAiUi(r, false); ShowToast(r.Msg ?? "🤖 已切換全自動托管", 4.5); } });
        AddItem("🔑", "批次輸入／自動帶入全部角色帳密", "統一密碼套用、逐角 Enter 連續快填、多行貼上並即時填入登入頁面", "自動登入", 97, async () =>
        {
            MainTabs.SelectedItem = AutoLoginTabItem;
            await LoadLoginAccountsAsync(silent: false);
            if (LoginQuickCredsPanel?.Visibility != Visibility.Visible)
                LoginQuickCredsToggle_Click(this, new RoutedEventArgs());
        });
        AddItem("📥", "全部登入頁一鍵自動帶入帳密", "將加密金庫的帳密立即填入所有已開啟的登入畫面／維修頁分頁並記住於油猴", "自動登入", 95, () =>
            DispatchLoginCommandAsync(new Dictionary<string, object?> { ["sub"] = "apply-login", ["filter"] = "not-in-world", ["triggerNow"] = false, ["skipInWorld"] = true, ["parallelByIp"] = true, ["staggerMs"] = 120 }));
        AddItem("⚡", "一鍵全機極速補登（開分頁＋秒登）", "自動於四台主機並行開啟缺少的專屬 Chrome 設定檔分頁，並同時極速秒登已開未進場分頁", "自動登入", 96, () => LaunchChromeAccountsAsync(new Dictionary<string, object?> { ["allOffline"] = true, ["turbo"] = true, ["alsoDispatchOpen"] = true }));
        AddItem("🚀", "僅批次登入已開未進場分頁", "跨出口 IP 並行錯峰派發帳密並自動登入", "自動登入", 93, () => DispatchLoginCommandAsync(new Dictionary<string, object?> { ["sub"] = "apply-login", ["filter"] = "not-in-world", ["skipInWorld"] = true, ["parallelByIp"] = true, ["staggerMs"] = ReadLoginStaggerMs() }));
        AddItem("🔄", "重試全部異常／被頂號帳號", "清除阻擋與頂號標記並立即重試登入", "自動登入", 92, () => DispatchLoginCommandAsync(new Dictionary<string, object?> { ["sub"] = "retry-now", ["filter"] = "stuck", ["staggerMs"] = ReadLoginStaggerMs() }));
        AddItem("⚙", "全體啟動修改器 AUTO（關閉內建 AUTO）", "先關閉遊戲內建 AUTO 再啟動修改器 AUTO（隊長優先防回彈）", "群控掛機", 91, RunSwitchToEdisonAutoAsync);
        AddItem("🤖", "全體開啟遊戲內建 AUTO", "對目前目標範圍全部開啟遊戲內建 AUTO（同時關閉修改器 AUTO）", "群控掛機", 90, RunSwitchToGameAutoAsync);
        AddItem("⏸", "停止範圍內所有 AUTO 掛機", "同時關閉遊戲 AUTO 與修改器 AUTO", "群控掛機", 88, StopBothAutoAsync);
        AddItem("🖐", "解除範圍內角色的手動接管並恢復", "結束手動接管狀態並自動恢復原本 AUTO 與協調守護", "群控掛機", 89, () => RunBulkActionAsync("manual-takeover", "解除手動接管並恢復", new { active = false, resume = true }));
        AddItem("🖐", "令範圍內角色進入手動接管（暫停）", "暫停所有自動化並讓主控台協調器禮讓玩家操作", "緊急處置", 87, () => RunBulkActionAsync("manual-takeover", "進入手動接管", new { active = true, reason = "指令面板手動接管" }));
        AddItem("🔧", "清除範圍內卡點／傳送暫存狀態", "重置跟隨／傳送暫存，不中斷正常登入連線", "緊急處置", 86, () => RunBulkActionAsync("squad-heal", "解卡與重置暫存", new { }));
        AddItem("🗺", "勾選同圖所有角色", "快速選取與目前選取／首選角色位於同一地圖的所有顯示帳號", "快選分隊", 87, () => { MainTabs.SelectedItem = OverviewTabItem; SelectSameMapOfChar(null); return Task.CompletedTask; });
        AddItem("⏸", "勾選在線未掛機角色", "快速找出並勾選目前在線健康但未開 AUTO／未 PK 的待命角色", "快選分隊", 87, () => { MainTabs.SelectedItem = OverviewTabItem; SelIdleBtn_Click(this, new RoutedEventArgs()); return Task.CompletedTask; });
        AddItem("💫", "復活範圍內死亡角色", "對目前勾選或顯示範圍的死亡角色發送復活回城", "緊急處置", 86, () => ReviveScopedAsync(healIfNone: false));
        AddItem("🏠", "全體緊急回城", "對目標範圍發送回城卷／主城石指令", "緊急處置", 85, () => RunBulkActionAsync("town-recall", "全體緊急回城", new { }));
        AddItem("🐾", "切換至寵物設定分頁", "一鍵設定全體寵物補血／加速／復活／餵食", "分頁跳轉", 82, () => { MainTabs.SelectedItem = PetSettingsTabItem; return Task.CompletedTask; });
        AddItem("🎒", "切換至背包物品設定分頁", "統一設定自動賣出／自動刪除規則", "分頁跳轉", 81, () => { MainTabs.SelectedItem = BagSettingsTabItem; return Task.CompletedTask; });

        foreach (var c in _latestChars)
        {
            var nm = StripCloudPrefix(c.CharName);
            var st = c.Dead ? "💀死亡" : (c.ManualTakeover ? "🖐接管中" : (c.PkEnabled ? "⚔PK" : (c.GameAutoOn ? "🎮遊戲AUTO" : (c.EdisonAutoOn ? "⚡修改AUTO" : "待命"))));
            AddItem("👤", $"{nm} · 全體飛往此人身邊", $"[{c.Server.ToUpperInvariant()}] {st} · {c.MapName} · HP {c.HpPct ?? 0}%", "角色集結", 75,
                () => DispatchMoveAllAsync(new Dictionary<string, object?> { ["kind"] = "char", ["targetTabId"] = c.TabId, ["targetCharKey"] = c.CharKey, ["targetCharName"] = nm }, $"👤 {nm} 身邊"));
            if (!string.IsNullOrEmpty(q))
            {
                AddItem("🎯", $"{nm} · 開啟 360° 單人轉盤", $"單獨快操 AUTO／跟隨／回城／F5 ({c.MapName})", "單人快操", 74, () =>
                {
                    OpenRadialWheel(new Point(ActualWidth / 2, ActualHeight / 2), c);
                    return Task.CompletedTask;
                });
            }
        }

        foreach (var loc in _customLocations)
        {
            var mapTag = !string.IsNullOrWhiteSpace(loc.MapName) ? $"{loc.MapName} (圖{loc.MapId})" : $"地圖 {loc.MapId}";
            AddItem("⭐", $"全體前往：{loc.Name}", $"常用練功地點 · {mapTag}{(loc.X.HasValue && loc.Y.HasValue ? $" ({loc.X},{loc.Y})" : "")}", "常用地點", 84,
                () => DispatchMoveAllAsync(new Dictionary<string, object?> { ["kind"] = "custom", ["id"] = loc.Id, ["mapId"] = loc.MapId, ["x"] = loc.X, ["y"] = loc.Y, ["teleportId"] = loc.TeleportId, ["toiFloor"] = loc.ToiFloor, ["spotName"] = loc.Name }, loc.Name));
        }

        if (!string.IsNullOrEmpty(q))
        {
            foreach (var tp in _huntTeleports)
            {
                var isCav = tp.Cav450Portal || tp.Id == 93400;
                var isLas = tp.LasPortal || (tp.Id >= 93450 && tp.Id <= 93599);
                var isOum = !isCav && !isLas && (tp.OumPortal || tp.Id == 93310 || tp.Map == 310);
                var extraKw = isLas ? $" 拉斯塔巴德 拉洞 地監 跨圖地監 地下監獄 暗殺軍 魔獸 法令 冥法 惡靈 長老 黑暗結界 {tp.RouteHint}" : (isCav ? " 大洞穴 大洞穴北區 北邊 拉斯塔巴德 拉門 正門 跨圖地監 400 450" : ((isOum || tp.MultiHop) ? " 歐姆 歐姆地監 狄亞得 大洞穴 跨圖地監" : ""));
                if (!ContainsCI($"{tp.Name} {tp.Kind} {tp.Map}{extraKw}", q)) continue;
                var isPortalHop = tp.ToiFloor > 0 || tp.AntPortal || isCav || isLas || isOum || tp.MultiHop;
                var ico = isCav ? "🏔" : ((isOum || isLas || tp.MultiHop) ? "🏰" : (tp.AntPortal ? "🐜" : (tp.ToiFloor > 0 ? "🧗" : "🧭")));
                var desc = $"{(string.IsNullOrWhiteSpace(tp.Kind) ? "傳送點" : tp.Kind)} · 地圖 {tp.Map}" + (string.IsNullOrWhiteSpace(tp.RouteHint) ? "" : $" · {tp.RouteHint}");
                AddItem(ico, $"全體前往：{tp.Name}", desc, "傳送地圖", 68,
                    () => DispatchMoveAllAsync(new Dictionary<string, object?> { ["kind"] = tp.ToiFloor > 0 ? "toi" : (tp.AntPortal ? "ant" : "teleport"), ["teleportId"] = tp.Id, ["toiFloor"] = tp.ToiFloor, ["mapId"] = tp.Map, ["x"] = isPortalHop ? null : tp.X, ["y"] = isPortalHop ? null : tp.Y, ["spotName"] = tp.Name }, tp.Name));
            }
        }

        var ordered = list.OrderByDescending(x => x.Score).Take(18).ToList();
        if (q.Length >= 2)
        {
            var promptText = q;
            ordered.Add(new CmdKItemVm
            {
                Icon = "🧠",
                Title = $"交給 AI 執行：「{promptText}」",
                Desc = "立即切換至 AI 控制分頁並解析派發執行",
                Tag = "AI 直通",
                Score = 1,
                ExecuteAsync = async () =>
                {
                    MainTabs.SelectedItem = AiControlTabItem;
                    if (AiPromptBox != null) AiPromptBox.Text = promptText;
                    await SendAiCommandAsync(AiAutoExecCheck?.IsChecked != false);
                }
            });
        }

        _cmdKItems.Clear();
        foreach (var it in ordered) _cmdKItems.Add(it);
        CmdKCountText.Text = $"{_cmdKItems.Count} 項";
        if (_cmdKItems.Count > 0) CmdKListBox.SelectedIndex = 0;
    }

    private void CmdKInput_TextChanged(object sender, TextChangedEventArgs e) => RefreshCmdKItems(CmdKInputBox.Text);

    private async void CmdKInput_PreviewKeyDown(object sender, KeyEventArgs e) => await SafeUiAsync(async () =>
    {
        if (e.Key == Key.Down && _cmdKItems.Count > 0)
        {
            e.Handled = true;
            CmdKListBox.SelectedIndex = (CmdKListBox.SelectedIndex + 1) % _cmdKItems.Count;
            CmdKListBox.ScrollIntoView(CmdKListBox.SelectedItem);
        }
        else if (e.Key == Key.Up && _cmdKItems.Count > 0)
        {
            e.Handled = true;
            CmdKListBox.SelectedIndex = (CmdKListBox.SelectedIndex - 1 + _cmdKItems.Count) % _cmdKItems.Count;
            CmdKListBox.ScrollIntoView(CmdKListBox.SelectedItem);
        }
        else if (e.Key == Key.Enter)
        {
            e.Handled = true;
            await ExecuteSelectedCmdKAsync();
        }
        else if (e.Key == Key.Escape)
        {
            e.Handled = true;
            CloseCmdK();
        }
    }, "快速指令面板");

    private async void CmdKList_DoubleClick(object sender, MouseButtonEventArgs e) => await SafeUiAsync(ExecuteSelectedCmdKAsync, "執行快速指令");
    private async void CmdKList_MouseUp(object sender, MouseButtonEventArgs e)
    {
        var dep = e.OriginalSource as DependencyObject;
        while (dep != null && dep is not ListBoxItem)
            dep = VisualTreeHelper.GetParent(dep);
        if (dep is not ListBoxItem) return;
        await SafeUiAsync(ExecuteSelectedCmdKAsync, "執行快速指令");
    }

    private async Task ExecuteSelectedCmdKAsync()
    {
        if (CmdKListBox.SelectedItem is not CmdKItemVm item) return;
        CloseCmdK();
        await item.ExecuteAsync();
    }
}
