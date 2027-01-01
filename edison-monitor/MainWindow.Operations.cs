using System.IO;
using System.Net;
using System.Net.Http;
using System.Text.Json;

namespace EdisonMonitor;

// Resolve omitted fields on receipt. A busy dispatcher can skip repainting a
// frame, but later deltas still depend on every accepted frame in the stream.
internal sealed class SnapshotInbox
{
    private readonly object _gate = new();
    private MonitorSnapshot? _pending;
    private long _lastTime;
    private string? _lastBootId;
    private long _streamVersion;
    private bool _hasBaseline;
    private BagCatalogState? _bags;
    private PetCatalogState? _pets;
    private List<HuntTeleportItem>? _destinations;
    private List<CustomLocationItem>? _customLocations;
    private List<CustomLocationItem>? _recentLocations;
    private List<GroupAutoPresetItem>? _groupAutoPresets;
    private List<HuntBookmarkItem>? _huntBookmarks;
    private AccountFilterConfig? _accountFilter;
    private Dictionary<string, CharSpotProfile>? _charSpotSpots;
    private List<CharSpotPlanSummary>? _charSpotPlans;
    private List<SpotPlanScheduleItem>? _charSpotPlanSchedules;
    private bool _hasCharSpotsBaseline;
    private Dictionary<string, TabData> _current = new(StringComparer.Ordinal);
    private Dictionary<string, TabData> _next = new(StringComparer.Ordinal);

    private readonly record struct TabData(string Character, string Node, CharacterBagInv? Inventory,
        JsonElement? Auto, List<AutoLootItemDto>? Loot);

    // A slow HTTP request must not overwrite an active stream, even when a
    // restarted service has a smaller clock or an older server omits bootId.
    public long StreamVersion { get { lock (_gate) return _streamVersion; } }

    public void BeginStream()
    {
        lock (_gate)
        {
            _hasBaseline = false;
            _hasCharSpotsBaseline = false;
        }
    }

    public bool OfferHttp(MonitorSnapshot frame, long version) =>
        frame.Ok && !frame.Delta && Store(frame, version);

    public bool Offer(MonitorSnapshot frame) => Store(frame, null);

    private bool Store(MonitorSnapshot frame, long? httpVersion)
    {
        if (frame.Characters == null) return false;
        lock (_gate)
        {
            if (httpVersion.HasValue && httpVersion.Value != _streamVersion) return false;
            bool sameBoot = frame.BootId == _lastBootId;
            if (frame.Delta && (!_hasBaseline || !sameBoot)) return false;
            if ((_hasBaseline || httpVersion.HasValue) && sameBoot && frame.Now > 0 && frame.Now < _lastTime)
                return false;
            frame.Characters.RemoveAll(c => c == null);

            bool isStream = !httpVersion.HasValue;
            if (isStream)
            {
                if (frame.Delta && frame.CharSpots is { SpotsOmitted: true } && !_hasCharSpotsBaseline)
                    return false;
                _next.Clear();
                foreach (var c in frame.Characters)
                {
                    if (string.IsNullOrWhiteSpace(c.TabId))
                    {
                        if (frame.Delta && c.OmitMask != 0) { _next.Clear(); return false; }
                        continue;
                    }
                    if (frame.Delta && c.OmitMask != 0)
                    {
                        if (!_current.TryGetValue(c.TabId, out var prior))
                        {
                            _next.Clear();
                            return false;
                        }
                        if (prior.Character == c.CharKey && prior.Node == c.RemoteNodeId)
                        {
                            if ((c.OmitMask & 1) != 0) c.BagInv ??= prior.Inventory;
                            if ((c.OmitMask & 2) != 0) c.NativeAuto ??= prior.Auto;
                            if ((c.OmitMask & 8) != 0) c.AutoLootItems ??= prior.Loot;
                        }
                    }
                    _next[c.TabId] = new(c.CharKey, c.RemoteNodeId, c.BagInv, c.NativeAuto, c.AutoLootItems);
                }
                if (frame.Delta)
                {
                    frame.BagCatalog ??= _bags;
                    frame.PetCatalog ??= _pets;
                    frame.HuntTeleports ??= _destinations;
                    frame.CustomLocations ??= _customLocations;
                    frame.RecentLocations ??= _recentLocations;
                    frame.GroupAutoPresets ??= _groupAutoPresets;
                    frame.HuntBookmarks ??= _huntBookmarks;
                    frame.AccountFilter ??= _accountFilter;
                    if (frame.CharSpots is { SpotsOmitted: true } csDelta)
                    {
                        csDelta.Spots ??= _charSpotSpots;
                        csDelta.Plans ??= _charSpotPlans;
                        csDelta.PlanSchedules ??= _charSpotPlanSchedules;
                    }
                }
                _bags = frame.BagCatalog;
                _pets = frame.PetCatalog;
                _destinations = frame.HuntTeleports;
                _customLocations = frame.CustomLocations;
                _recentLocations = frame.RecentLocations;
                _groupAutoPresets = frame.GroupAutoPresets;
                _huntBookmarks = frame.HuntBookmarks;
                _accountFilter = frame.AccountFilter;
                if (frame.CharSpots != null && !frame.CharSpots.SpotsOmitted)
                {
                    _charSpotSpots = frame.CharSpots.Spots;
                    _charSpotPlans = frame.CharSpots.Plans;
                    _charSpotPlanSchedules = frame.CharSpots.PlanSchedules;
                    _hasCharSpotsBaseline = true;
                }
                (_current, _next) = (_next, _current);
                _next.Clear();
                _streamVersion++;
            }

            _lastTime = frame.Now;
            _lastBootId = frame.BootId;
            _pending = frame;
            _hasBaseline = isStream;
            return true;
        }
    }

    public MonitorSnapshot? Take()
    {
        lock (_gate)
        {
            var result = _pending;
            _pending = null;
            return result;
        }
    }
}

public partial class MainWindow
{
    private readonly SnapshotInbox _inbox = new();
    private int _httpSnapshotRunning;
    private long _lastRosterTick;
    private bool _hotUpdateBusy;
    private readonly Dictionary<string, long> _hotUpdatePending = new(StringComparer.Ordinal);
    private bool RosterExpired => _lastRosterTick > 0 && Environment.TickCount64 - _lastRosterTick > 30_000;

    private static string[] TargetTabs(IEnumerable<CharacterTelemetry> chars) =>
        chars.Select(c => c.TabId).Where(t => !string.IsNullOrWhiteSpace(t)).Distinct(StringComparer.Ordinal).ToArray();

    private bool ResolveRetryTabs(IReadOnlyList<string>? requested, out string[]? tabs)
    {
        tabs = null;
        if (requested == null)
        {
            if (!ResolveBulkTargets(out var scoped, out _, out var restricted, out _)) return false;
            if (restricted) tabs = (string[])scoped;
            return true;
        }
        // A retry button on a single member must never turn into "retry all".
        tabs = TargetTabs(_latestChars.Where(c => requested.Contains(c.TabId)));
        if (!RosterExpired && tabs.Length > 0) return true;
        ShowToast("原分頁已離線或回報過期，未補派。");
        return false;
    }

    private static bool IsReadyForAuto(CharacterTelemetry c, bool skipPk) =>
        c.HasLiveState && c.ControlCapable && !c.BasicOnly && (!skipPk || !c.PkEnabled) &&
        !string.IsNullOrWhiteSpace(c.TabId);

    private static bool IsMoveRetryCandidate(MonitorMoveAllMemberItem m, bool onlySkippedPk) =>
        m.Status is not ("arrived" or "self" or "queued") &&
        (onlySkippedPk ? m.Code == "pk-skipped" :
            m.Retryable && m.Code is not ("pk" or "pk-skipped" or "cancelled" or "dead" or "offline" or "reconnecting" or "not-in-world"));

    private static bool NeedsVersionUpdate(CharacterTelemetry c, string? version) =>
        c.BasicOnly || !c.ControlCapable ||
        (Fmt.CompareScriptVersion(c.Ver, version) is int cmp ? cmp < 0 :
            !string.IsNullOrWhiteSpace(version) && !version.Equals("unknown", StringComparison.OrdinalIgnoreCase)
            && !string.Equals(c.Ver, version, StringComparison.OrdinalIgnoreCase));

    private static MonitorControlResult ControlError(string message) => new() { Ok = false, Error = message };

    // A connection failure can occur after the service performs the action.
    // Retry only explicit authentication rejections, never an unknown outcome.
    internal static async Task<MonitorControlResult> SendControlRequestAsync(HttpClient http,
        Func<HttpRequestMessage> makeRequest, Action refreshConfig, CancellationToken ct)
    {
        const string uncertain = "未收到派送結果，請先核對角色狀態及 LOG，未自動重送";
        try
        {
            for (int attempt = 0; attempt < 2; attempt++)
            {
                using var request = makeRequest();
                using var response = await http.SendAsync(request, ct).ConfigureAwait(false);
                if (response.StatusCode == HttpStatusCode.Unauthorized && attempt == 0)
                {
                    refreshConfig();
                    continue;
                }
                var raw = await response.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
                var result = JsonSerializer.Deserialize<MonitorControlResult>(raw, JsonOpts);
                if (!response.IsSuccessStatusCode)
                    return ControlError(result?.Error ?? $"HTTP {(int)response.StatusCode}，請核對 LOG");
                return result ?? ControlError(uncertain);
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { return ControlError("已取消等待回覆"); }
        catch (Exception ex) when (ex is HttpRequestException or IOException or JsonException or OperationCanceledException)
        {
            return ControlError(uncertain);
        }
        return ControlError(uncertain);
    }

    private bool TargetsStillMatch(IReadOnlyList<CharacterTelemetry> original)
    {
        if (!RosterExpired && original.Count > 0 && original.All(c =>
            !string.IsNullOrWhiteSpace(c.TabId) &&
            _latestChars.Any(t => t.TabId == c.TabId && KeyOf(t) == KeyOf(c) && t.RemoteNodeId == c.RemoteNodeId)))
            return true;
        ShowToast("角色或分頁已變更，未派送。請重新核對範圍。", 5);
        return false;
    }

    private async Task ReviveScopedAsync(bool healIfNone)
    {
        if (!ResolveBulkTargets(out _, out var matched, out _, out var label)) return;
        var dead = TargetTabs(matched.Where(c => c.Online && !c.Stale && !c.Reconnecting && c.IsEffectivelyDead));
        if (dead.Length == 0)
        {
            if (healIfNone) await RunBulkActionAsync("squad-heal", "重置卡點", new { });
            else ShowToast($"【{label}】沒有死亡中的在線角色");
            return;
        }
        var r = await SendServerControlAsync("revive-char", dead, false, 0);
        ShowToast(r is { Ok: true, DispatchedCount: > 0 }
            ? $"【{label}】已派送復活 {r.DispatchedCount}/{dead.Length} 隻{FormatRemoteErrorsSuffix(r)}"
            : $"復活未確認　{r?.Error ?? "無派送回覆"}{FormatRemoteErrorsSuffix(r)}");
    }

    private async Task StopBothAutoAsync()
    {
        if (!ResolveBulkTargets(out _, out var matched, out _, out var label)) return;
        var ids = TargetTabs(matched);
        var game = await SendServerControlAsync("game-auto", ids, false, 0, new { on = false });
        if (!TargetsStillMatch(matched)) return;
        var edison = await SendServerControlAsync("edison-auto", ids, false, 0, new { on = false });
        string Describe(MonitorControlResult? result) =>
            (result is { Ok: true } ? $"{result.DispatchedCount}/{ids.Length}" : result?.Error ?? "無回覆") +
            FormatRemoteErrorsSuffix(result);
        ShowToast($"【{label}】停止指令派送　遊戲 {Describe(game)}　修改器 {Describe(edison)}", 6);
    }

    private bool CanQueueHotUpdate(CharacterTelemetry c, bool skipPk)
    {
        if (string.IsNullOrWhiteSpace(c.TabId) || !c.Online || c.Stale || c.Reconnecting ||
            (skipPk && c.PkEnabled)) return false;
        return !_hotUpdatePending.TryGetValue(c.TabId, out var until) || Environment.TickCount64 >= until;
    }

    private async Task DispatchHotUpdateAsync(List<CharacterTelemetry> candidates, bool skipPk, bool allowReload, string scope)
    {
        if (_hotUpdateBusy) { ShowToast("已有熱更新正在派送，請稍候。"); return; }
        if (!TargetsStillMatch(candidates)) return;
        var eligible = _latestChars.Where(c => CanQueueHotUpdate(c, skipPk) &&
            candidates.Any(original => original.TabId == c.TabId &&
                (c.HotUpdateCap || (allowReload && !original.HotUpdateCap)))).ToList();
        var tabs = TargetTabs(eligible);
        if (tabs.Length == 0) { ShowToast("目前沒有可更新的分頁。請確認連線、PK 狀態或上次更新結果。"); return; }
        _hotUpdateBusy = true;
        try
        {
            var now = Environment.TickCount64;
            foreach (var old in _hotUpdatePending.Where(kv => kv.Value <= now).Select(kv => kv.Key).ToList())
                _hotUpdatePending.Remove(old);
            foreach (var id in tabs) _hotUpdatePending[id] = now + 45_000;
            ShowToast($"【{scope}】正在派發更新至 {tabs.Length} 個分頁");
            var r = await SendServerControlAsync("hot-update", tabs, skipPk, 130, new { force = true, allowFallbackReload = allowReload });
            var message = r is { Ok: true }
                ? $"派送 {r.DispatchedCount}/{tabs.Length}　略過 PK {r.SkippedPkCount}　需重整 {r.FallbackCount}"
                : r?.Error ?? "本機服務未連線";
            var summary = $"【{scope}】熱更新　{message}{FormatRemoteErrorsSuffix(r)}";
            ShowToast(summary, 6);
            AddAlertEvent(r is { Ok: true } && r.DispatchedCount == tabs.Length ? "info" : "warn", "熱更新", scope, summary);
        }
        finally { _hotUpdateBusy = false; }
    }

    // An unacknowledged send is not proof that a browser needs reloading.
    // Match only the requested local identities and unique game titles.
    private static List<ChromiumTabRow> MatchReloadTabs(IEnumerable<CharacterTelemetry> wanted,
        List<ChromiumTabRow> browser, IReadOnlyList<CharacterTelemetry> roster, bool skipPk)
    {
        var matched = new List<ChromiumTabRow>();
        foreach (var c in wanted)
        {
            if (!string.IsNullOrWhiteSpace(c.RemoteNodeId) || string.IsNullOrWhiteSpace(c.TabId) ||
                c.TabId.StartsWith("remote:", StringComparison.OrdinalIgnoreCase) ||
                string.IsNullOrWhiteSpace(c.CharName) || string.IsNullOrWhiteSpace(c.TabTitle) ||
                !c.TabTitle.Contains(c.CharName, StringComparison.OrdinalIgnoreCase)) continue;
            var current = roster.Where(t => string.Equals(t.TabTitle, c.TabTitle, StringComparison.OrdinalIgnoreCase)
                && string.IsNullOrWhiteSpace(t.RemoteNodeId)).ToList();
            if (current.Count != 1 || current[0].TabId != c.TabId || KeyOf(current[0]) != KeyOf(c) ||
                (skipPk && current[0].PkEnabled)) continue;
            var exact = browser.Where(t => t.IsGameTab && string.Equals(t.TabTitle, c.TabTitle, StringComparison.OrdinalIgnoreCase)).ToList();
            if (exact.Count == 1 && !matched.Contains(exact[0])) matched.Add(exact[0]);
        }
        return matched;
    }

    private async Task<int> ReloadIdentifiedAsync(List<CharacterTelemetry> wanted, bool skipPk)
    {
        if (wanted.Count == 0 || RosterExpired || !await _osActionLock.WaitAsync(0)) return 0;
        try
        {
            var rows = await ChromiumController.InspectAllChromiumTabsAsync(wanted.Select(c => c.CharName).ToArray(), _cts.Token);
            if (!TargetsStillMatch(wanted)) return 0;
            var safe = MatchReloadTabs(wanted, rows, _rawLatestChars, skipPk);
            if (safe.Count == 0) return 0;
            var result = await ChromiumController.ReloadInspectorTabsAsync(safe, 350, _cts.Token);
            return result.ReloadedCount;
        }
        finally { _osActionLock.Release(); }
    }

    private async Task ReloadBatchAsync(bool outdatedOnly)
    {
        if (!ResolveBulkTargets(out _, out var matched, out _, out var scope)) return;
        var skipPk = SkipPkToggle.IsChecked == true;
        var version = _latestSnapshot?.ServerVersion;
        var wanted = matched.Where(c => !outdatedOnly || NeedsVersionUpdate(c, version)).ToList();
        var tabs = TargetTabs(wanted);
        if (tabs.Length == 0) { ShowToast($"【{scope}】沒有符合重整條件的分頁"); return; }
        if (!outdatedOnly && tabs.Length > 1)
        {
            var ans = System.Windows.MessageBox.Show(
                $"確定要對【{scope}】共 {tabs.Length} 個分頁執行錯峰 F5 重整嗎？\n（會短暫重載遊戲，將自動跳過 PK 中角色）",
                "確認批次 F5 重整",
                System.Windows.MessageBoxButton.YesNo,
                System.Windows.MessageBoxImage.Warning);
            if (ans != System.Windows.MessageBoxResult.Yes) return;
        }
        var r = await SendServerControlAsync("reload", tabs, skipPk, 400);
        if (r is not { Ok: true })
        {
            ShowToast($"【{scope}】F5 未確認　{r?.Error ?? "無回覆"}{FormatRemoteErrorsSuffix(r)}", 6);
            return;
        }
        var fallbacks = wanted.Where(c => r.NeedsOsFallback?.Any(f => f.TabId == c.TabId) == true &&
            string.IsNullOrWhiteSpace(c.RemoteNodeId) && (!skipPk || !c.PkEnabled)).ToList();
        var reloaded = await ReloadIdentifiedAsync(fallbacks, skipPk);
        var skipped = Math.Max(0, r.FallbackCount - reloaded);
        var message = $"【{scope}】F5 已派送 {r.DispatchedCount}　跳過 PK {r.SkippedPkCount}　補刷 {reloaded}" +
            (skipped > 0 ? $"　待核對 {skipped}" : "") + FormatRemoteErrorsSuffix(r);
        ShowToast(message, 6);
        AddAlertEvent(skipped > 0 || r.RemoteErrors?.Count > 0 ? "warn" : "info", "批次 F5", scope, message);
    }
}
