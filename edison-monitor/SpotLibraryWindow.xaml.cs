using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;

namespace EdisonMonitor;

public sealed class SpotLibraryListRow
{
    public string Id { get; init; } = "";
    public string Name { get; init; } = "";
    public string Category { get; init; } = "練功";
    public string PinMark { get; init; } = "";
    public string CoordLine { get; init; } = "";
    public string AnalyticsLine { get; init; } = "";
    public Visibility AnalyticsLineVis { get; init; } = Visibility.Collapsed;
    public string BehaviorLine { get; init; } = "";
    public string AutoLine { get; init; } = "";
    public Visibility AutoLineVis { get; init; } = Visibility.Collapsed;
    public string LiveCountBadge { get; init; } = "";
    public bool IsCheckedForDist { get; set; }
    public CustomLocationItem Item { get; init; } = new();
}

public partial class SpotLibraryWindow : Window
{
    private sealed class FallbackChoice
    {
        public string Id { get; init; } = "";
        public string Label { get; init; } = "";
        public override string ToString() => Label;
    }

    private sealed class CharPosChoice
    {
        public CharacterTelemetry Char { get; init; } = new();
        public string Display { get; init; } = "";
        public override string ToString() => Display;
    }

    private List<CustomLocationItem> _items;
    private readonly Func<List<CharacterTelemetry>> _getChars;
    private readonly List<SpotCatalogChoice> _catalog;
    private readonly List<string> _nativePresets;
    private readonly string _scopeSummary;
    private readonly Func<Dictionary<string, object?>, Task<List<CustomLocationItem>?>> _onLocationApiAsync;
    private readonly Func<Dictionary<string, object?>, string, Task<bool>> _onDeployLocationAsync;
    private readonly Func<string, JsonElement?, string?, (bool Accepted, bool Cleared, JsonElement? Patch)> _onEditSpotAuto;
    private readonly Func<MonitorCharSpotsState>? _getCharSpotsState;

    private string _activeCatFilter = "";
    private string _editingId = "";
    private string _selectedFormation = "spread";
    private JsonElement? _draftAutoCfg;
    private readonly HashSet<string> _distCheckedIds = new(StringComparer.Ordinal);
    private CharSpotStatItem? _currentLiveStat;
    private bool _hydrating;
    private bool _loadedCountLeashAsDrift;
    private int _loadedMinMpToReturnPct;
    private string _loadedRoutePolicy = "";

    public SpotLibraryWindow(
        List<CustomLocationItem> initialItems,
        Func<List<CharacterTelemetry>> getChars,
        List<SpotCatalogChoice> catalog,
        List<string> nativePresets,
        string scopeSummary,
        Func<Dictionary<string, object?>, Task<List<CustomLocationItem>?>> onLocationApiAsync,
        Func<Dictionary<string, object?>, string, Task<bool>> onDeployLocationAsync,
        Func<string, JsonElement?, string?, (bool Accepted, bool Cleared, JsonElement? Patch)> onEditSpotAuto,
        Func<MonitorCharSpotsState>? getCharSpotsState = null)
    {
        InitializeComponent();
        _items = initialItems.ToList();
        _getChars = getChars;
        _catalog = catalog;
        _nativePresets = nativePresets;
        _scopeSummary = scopeSummary;
        _onLocationApiAsync = onLocationApiAsync;
        _onDeployLocationAsync = onDeployLocationAsync;
        _onEditSpotAuto = onEditSpotAuto;
        _getCharSpotsState = getCharSpotsState;

        TargetScopeText.Text = $"派駐範圍：{scopeSummary}";
        PopulateCatalog("");
        PopulatePresets();
        PopulateLiveChars();
        RefreshList(_items.FirstOrDefault()?.Id);
        if (_items.Count == 0) BeginNewSpot(null);
    }

    private void PopulateCatalog(string q)
    {
        var filter = (q ?? "").Trim();
        var list = new List<object> { "— 從傳送點 / 記憶點 / 傲慢樓層快帶 —" };
        foreach (var it in _catalog)
        {
            if (it.Key.StartsWith("cu:", StringComparison.Ordinal)) continue;
            if (!string.IsNullOrEmpty(filter) &&
                !it.Label.Contains(filter, StringComparison.OrdinalIgnoreCase) &&
                !(it.Dest.MapId?.ToString() ?? "").Contains(filter, StringComparison.OrdinalIgnoreCase))
                continue;
            list.Add(it);
        }
        CatalogPickerCombo.ItemsSource = list;
        CatalogPickerCombo.SelectedIndex = 0;
    }

    private const string FollowActivePresetLabel = "⚙ 按照內建AUTO設置";
    private const string NoPresetLabel = "（不套用預設）";

    private void PopulatePresets()
    {
        var items = new List<string> { FollowActivePresetLabel, NoPresetLabel };
        items.AddRange(_nativePresets);
        PresetCombo.ItemsSource = items;
        PresetCombo.SelectedIndex = 0;
    }

    private void PopulateLiveChars()
    {
        var chars = _getChars()
            .Where(c => c.MapId.HasValue)
            .Select(c => new CharPosChoice
            {
                Char = c,
                Display = $"{Fmt.CleanCharName(c.CharName)} [圖{c.MapId}{(c.X.HasValue && c.Y.HasValue ? $" {c.X},{c.Y}" : "")}]"
            })
            .ToList();
        PickCharCombo.ItemsSource = chars;
        if (chars.Count > 0) PickCharCombo.SelectedIndex = 0;
    }

    private void PopulateFallbackDropdown(string currentId, string? selectedFallbackId)
    {
        var list = new List<FallbackChoice> { new() { Id = "", Label = "（不自動連動備用點）" } };
        foreach (var it in _items)
        {
            if (!string.IsNullOrEmpty(currentId) && string.Equals(it.Id, currentId, StringComparison.Ordinal)) continue;
            var hasAuto = it.NativeAutoConfig.HasValue && it.NativeAutoConfig.Value.ValueKind == JsonValueKind.Object;
            list.Add(new FallbackChoice
            {
                Id = it.Id,
                Label = $"{it.Name} [圖{it.MapId}{(it.X.HasValue && it.Y.HasValue ? $" {it.X},{it.Y}" : "")}]{(hasAuto ? " ⚙" : "")}"
            });
        }
        FallbackSpotCombo.ItemsSource = list;
        var idx = string.IsNullOrEmpty(selectedFallbackId) ? 0 : list.FindIndex(x => string.Equals(x.Id, selectedFallbackId, StringComparison.Ordinal));
        FallbackSpotCombo.SelectedIndex = idx >= 0 ? idx : 0;
    }

    private static string FormatFormationBadge(SpotMapBehavior? b) => (b?.Formation ?? "spread") switch
    {
        "tight" => "🎯緊密集中",
        "anchor" => "📍原地定點",
        "roam" => "🌀自由巡航",
        _ => $"🛡分散{b?.SpreadRadius ?? 2}格"
    };

    private static string FormatPvpBadge(SpotMapBehavior? b) => (b?.PvpPolicy ?? "evade-backup") switch
    {
        "evade-backup" => "🏃被攻換備用",
        "counter-pk" => "⚔積極反擊",
        "peaceful" => "🤝禮貌避戰",
        _ => "⚖一般"
    };

    private void RefreshList(string? selectId = null)
    {
        var q = (ListSearchBox?.Text ?? "").Trim();
        var liveChars = _getChars();
        var autoConfiguredCount = _items.Count(x => x.NativeAutoConfig.HasValue && x.NativeAutoConfig.Value.ValueKind == JsonValueKind.Object);
        SummaryText.Text = $"共 {_items.Count} 個自訂點 · 已配專屬AUTO {autoConfiguredCount} 個";

        var byId = _items.ToDictionary(x => x.Id, x => x.Name, StringComparer.Ordinal);
        var sortTag = ListSortCombo != null ? GetComboTag(ListSortCombo, "default") : "default";
        IEnumerable<CustomLocationItem> ordered = sortTag switch
        {
            "grade" => _items.OrderByDescending(x => x.Analytics?.EfficiencyScore ?? 0).ThenByDescending(x => x.Analytics?.HistAvgGoldPerHour ?? 0),
            "gold" => _items.OrderByDescending(x => x.Analytics?.HistAvgGoldPerHour ?? 0).ThenByDescending(x => x.Analytics?.EfficiencyScore ?? 0),
            "safe" => _items.OrderBy(x => x.Analytics?.HistPvpPerHour ?? 0).ThenByDescending(x => x.Analytics?.EfficiencyScore ?? 0),
            "use" => _items.OrderByDescending(x => x.UseCount).ThenByDescending(x => x.LastUsedAt),
            _ => _items
        };
        var rows = new List<SpotLibraryListRow>();
        foreach (var it in ordered)
        {
            if (!string.IsNullOrEmpty(_activeCatFilter) && !string.Equals(it.Category, _activeCatFilter, StringComparison.OrdinalIgnoreCase))
                continue;
            if (!string.IsNullOrEmpty(q))
            {
                var hay = $"{it.Name} {it.Category} {it.MapId} {it.MapName} {it.Note} {it.GroupTag}";
                if (!hay.Contains(q, StringComparison.OrdinalIgnoreCase)) continue;
            }
            var assignedNow = liveChars.Count(c =>
                c.CharSpot != null && c.CharSpot.Assigned &&
                (string.Equals(c.CharSpot.SpotName, it.Name, StringComparison.OrdinalIgnoreCase) ||
                 (c.CharSpot.MapId == it.MapId &&
                  (!it.X.HasValue || (c.CharSpot.X.HasValue && Math.Abs(c.CharSpot.X.Value - it.X.Value) <= 6)) &&
                  (!it.Y.HasValue || (c.CharSpot.Y.HasValue && Math.Abs(c.CharSpot.Y.Value - it.Y.Value) <= 6)))));
            var xy = it.X.HasValue && it.Y.HasValue ? $" ({it.X},{it.Y})" : "";
            var fbName = !string.IsNullOrEmpty(it.FallbackSpotId) && byId.TryGetValue(it.FallbackSpotId, out var fn) ? $" · 🔗備用→{fn}" : "";
            var capVal = it.Behavior?.MaxCharsPerSpot ?? 0;
            var capBadge = capVal > 0 ? $" · 上限{capVal}" : "";
            var autoSum = GroupAutoSettingsWindow.SummarizePatch(it.NativeAutoConfig);
            var presetDisp = it.NativeAutoPreset == "__active__" ? "按照內建AUTO" : it.NativeAutoPreset;
            var an = it.Analytics;
            var anLine = (an != null && an.Samples > 0)
                ? $"🏆 {an.Grade}({an.EfficiencyScore}分) · 💰{(an.HistAvgGoldPerHour >= 1000 ? $"{an.HistAvgGoldPerHour / 1000.0:0.#}k/h" : $"{an.HistAvgGoldPerHour}/h")} · ⚔{an.HistAvgKillsPerHour}/h · ⏱{an.HistHuntMinutes}分"
                : "";
            rows.Add(new SpotLibraryListRow
            {
                Id = it.Id,
                Name = it.Name,
                Category = string.IsNullOrWhiteSpace(it.Category) ? "練功" : it.Category,
                PinMark = it.Pinned ? "📌" : "⭐",
                CoordLine = $"圖{it.MapId}{xy}{(string.IsNullOrWhiteSpace(it.MapName) || it.MapName == it.Name ? "" : $" · {it.MapName}")}{capBadge}",
                AnalyticsLine = anLine,
                AnalyticsLineVis = !string.IsNullOrEmpty(anLine) ? Visibility.Visible : Visibility.Collapsed,
                BehaviorLine = $"{FormatFormationBadge(it.Behavior)} · {FormatPvpBadge(it.Behavior)}{fbName}",
                AutoLine = string.IsNullOrWhiteSpace(autoSum) ? (string.IsNullOrWhiteSpace(presetDisp) ? "" : $"⚙ 預設：{presetDisp}") : $"⚙ {autoSum}",
                AutoLineVis = (!string.IsNullOrWhiteSpace(autoSum) || !string.IsNullOrWhiteSpace(it.NativeAutoPreset)) ? Visibility.Visible : Visibility.Collapsed,
                LiveCountBadge = assignedNow > 0 ? (capVal > 0 ? $"👥{assignedNow}/{capVal}" : $"👥{assignedNow}") : "",
                IsCheckedForDist = _distCheckedIds.Contains(it.Id),
                Item = it
            });
        }

        _hydrating = true;
        SpotListBox.ItemsSource = rows;
        var targetId = selectId ?? _editingId;
        var idx = string.IsNullOrEmpty(targetId) ? -1 : rows.FindIndex(r => string.Equals(r.Id, targetId, StringComparison.Ordinal));
        if (idx >= 0) SpotListBox.SelectedIndex = idx;
        _hydrating = false;

        UpdateDistButtonsUi();
        if (idx >= 0) HydrateDetail(rows[idx].Item);
    }

    private void UpdateDistButtonsUi()
    {
        var cnt = _distCheckedIds.Count(id => _items.Any(x => x.Id == id));
        if (DistApplyBtn != null) { DistApplyBtn.Content = $"🎲 智慧分流 ({cnt}點)"; DistApplyBtn.IsEnabled = cnt >= 2; }
        if (DistGoBtn != null) DistGoBtn.IsEnabled = cnt >= 2;
        if (DistHintText != null)
            DistHintText.Text = cnt >= 2
                ? $"🎲 已選 {cnt} 個練功點：將依職業偏好、陣型、專屬AUTO與連動備用點智慧分流！"
                : "🎲 勾選 2 個以上練功點即可依職業偏好與陣型智慧分流";
    }

    private void RenderLiveSpotBanner(CustomLocationItem it)
    {
        _currentLiveStat = null;
        if (LiveSpotStatsBanner == null) return;
        var stats = _getCharSpotsState?.Invoke()?.SpotStats;
        var hit = (!string.IsNullOrEmpty(it.Id) ? stats?.FirstOrDefault(s => string.Equals(s.LocationId, it.Id, StringComparison.Ordinal)) : null)
            ?? stats?.FirstOrDefault(s => string.Equals(s.SpotName, it.Name, StringComparison.OrdinalIgnoreCase))
            ?? (it.MapId >= 0 ? stats?.FirstOrDefault(s => s.MapId == it.MapId && (!it.X.HasValue || string.IsNullOrWhiteSpace(s.SpotName))) : null);
        if (hit == null || hit.AssignedCount <= 0)
        {
            LiveSpotStatsBanner.Visibility = Visibility.Collapsed;
            return;
        }
        _currentLiveStat = hit;
        LiveSpotStatsBanner.Visibility = Visibility.Visible;
        var gBadge = string.IsNullOrEmpty(hit.Grade) ? "" : $" 🏆 {hit.Grade} ({hit.EfficiencyScore}分)";
        var capInfo = hit.MaxCharsPerSpot > 0 ? $"/{hit.MaxCharsPerSpot}上限" : "";
        LiveSpotStatsTitle.Text = $"📊 即時戰況 — {hit.SpotName}（派駐 {hit.AssignedCount}{capInfo} 隻）{gBadge}";
        LiveSpotRiskText.Text = $"{hit.RiskLabel}（1h被攻 {hit.PvpHits1h} · 偏離 {hit.Returns1h} · 陣亡 {hit.DeathsSession} · 👀人潮 {hit.AvgCrowd:0.#}）";
        LiveSpotRiskText.Foreground = Fmt.BrushOf(hit.RiskLevel == "danger" ? "#FDA4AF" : (hit.RiskLevel == "warn" ? "#FCD34D" : "#6EE7B7"));
        var totalG = hit.TotalGoldPerHour >= 1000 ? $"{hit.TotalGoldPerHour / 1000.0:0.#}k/h" : $"{hit.TotalGoldPerHour}/h";
        var avgG = hit.AvgGoldPerHour >= 1000 ? $"{hit.AvgGoldPerHour / 1000.0:0.#}k/h" : $"{hit.AvgGoldPerHour}/h";
        var histG = hit.HistAvgGoldPerHour >= 1000 ? $"{hit.HistAvgGoldPerHour / 1000.0:0.#}k/h" : $"{hit.HistAvgGoldPerHour}/h";
        LiveSpotStatsMetrics.Text = $"✅ 掛機 {hit.HuntingCount} · 🧭 移動 {hit.MovingCount} · 🔀 備用 {hit.BackupCount} · ⚠ 異常 {hit.IssueCount} · 💤 休息 {hit.RestingCount}  |  💰 總時薪 {totalG}（均 {avgG} · 史均 {histG}）· ⚔ {hit.TotalKillsPerHour} 殺/h";
    }

    private void SetFormationVisual(string formation)
    {
        _selectedFormation = string.IsNullOrEmpty(formation) ? "spread" : formation;
        var map = new (string Key, Button Btn)[]
        {
            ("spread", FormBtnSpread),
            ("tight", FormBtnTight),
            ("anchor", FormBtnAnchor),
            ("roam", FormBtnRoam)
        };
        foreach (var (k, b) in map)
        {
            var active = string.Equals(k, _selectedFormation, StringComparison.Ordinal);
            b.Background = Fmt.BrushOf(active ? "#133642" : "#0D1628");
            b.BorderBrush = Fmt.BrushOf(active ? "#3EE0CF" : "#243554");
        }
    }

    private static void SelectComboTag(ComboBox cb, string tag)
    {
        foreach (var item in cb.Items)
        {
            if (item is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), tag, StringComparison.Ordinal))
            {
                cb.SelectedItem = cbi;
                return;
            }
        }
    }

    private static string GetComboTag(ComboBox cb, string fallback) =>
        (cb.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? fallback;

    private void HydrateDetail(CustomLocationItem it)
    {
        _hydrating = true;
        try
        {
            _editingId = it.Id ?? "";
            EditorCardTitle.Text = string.IsNullOrEmpty(_editingId) ? "📍 新增自訂練功點" : $"📍 編輯練功點 — {it.Name}";
            DeleteSpotBtn.IsEnabled = !string.IsNullOrEmpty(_editingId);

            NameBox.Text = it.Name ?? "";
            CategoryCombo.Text = string.IsNullOrWhiteSpace(it.Category) ? "練功" : it.Category;
            NoteBox.Text = it.Note ?? "";
            ChkPinned.IsChecked = it.Pinned;
            MapIdBox.Text = it.MapId >= 0 ? it.MapId.ToString() : "";
            MapNameBox.Text = it.MapName ?? "";
            var hasXy = it.X.HasValue && it.Y.HasValue && it.X.Value > 0 && it.Y.Value > 0;
            XBox.Text = hasXy ? it.X!.Value.ToString() : "";
            YBox.Text = hasXy ? it.Y!.Value.ToString() : "";
            TpIdBox.Text = it.TeleportId.ToString();
            ToiFloorBox.Text = it.ToiFloor.ToString();

            var beh = it.Behavior ?? new SpotMapBehavior();
            SetFormationVisual(beh.Formation);
            SelectComboTag(AutoModeCombo, string.IsNullOrWhiteSpace(it.DefaultAutoMode) ? "game" : it.DefaultAutoMode);
            SpreadRadBox.Text = beh.SpreadRadius.ToString();
            PatrolRadBox.Text = beh.PatrolRadius.ToString();
            ArriveRadBox.Text = beh.ArriveRadius.ToString();
            SelectComboTag(PartyModeCombo, beh.AutoPartyMode ?? "keep");
            SelectComboTag(PvpPolicyCombo, beh.PvpPolicy ?? "evade-backup");
            SelectComboTag(PreferredClassCombo, beh.PreferredClasses ?? "all");
            MaxCharsBox.Text = beh.MaxCharsPerSpot.ToString();
            PopulateFallbackDropdown(_editingId, it.FallbackSpotId);

            var gp = it.GuardPolicy ?? new SpotGuardPolicy();
            _loadedCountLeashAsDrift = gp.CountLeashAsDrift;
            _loadedMinMpToReturnPct = gp.MinMpToReturnPct;
            _loadedRoutePolicy = gp.RoutePolicy ?? "";
            SelectComboTag(OnLimitCombo, gp.OnLimitAction ?? "fallback");
            SelectComboTag(DriftModeCombo, gp.DriftMode ?? "");
            DriftBox.Text = gp.DriftRadius?.ToString() ?? "";
            FreeHuntMinBox.Text = Math.Clamp(gp.FreeHuntReturnMin > 0 ? gp.FreeHuntReturnMin : 10, 1, 720).ToString();
            MaxRetBox.Text = gp.MaxReturns?.ToString() ?? "";
            DelayBox.Text = gp.RetryDelaySec?.ToString() ?? "";
            MinHpBox.Text = gp.MinHpToReturnPct.ToString();
            MaxWeightBox.Text = gp.MaxWeightToDepartPct.ToString();
            MinGoldBox.Text = gp.MinGoldToDepart.ToString();
            ChkPvpSwitchBackup.IsChecked = gp.SwitchBackupOnPvpTown;
            AutoReturnMinBox.Text = gp.AutoReturnPrimaryMin.ToString();
            SelectComboTag(BackupPvpActionCombo, gp.BackupPvpAction ?? "rest");
            LowYieldMinBox.Text = gp.LowYieldFailoverMin.ToString();
            MinKillsBox.Text = gp.MinKillsPer10m.ToString();
            MaxCrowdBox.Text = gp.MaxCrowdPlayers.ToString();
            CrowdMinBox.Text = Math.Max(1, gp.CrowdFailoverMin).ToString();
            EvadeHostilesBox.Text = gp.EvadeHostilesCount.ToString();
            RotateMinBox.Text = gp.RotateIntervalMin.ToString();
            MinHpPotsBox.Text = gp.MinHpPotsToDepart.ToString();
            MinTpScrollsBox.Text = gp.MinTpScrollsToDepart.ToString();
            ChkSched.IsChecked = gp.ScheduleEnabled;
            HoursBox.Text = string.IsNullOrWhiteSpace(gp.ActiveHours) ? "00:00-24:00" : gp.ActiveHours;
            PrioBox.Text = Math.Clamp(it.Priority, 1, 9).ToString();
            GroupTagBox.Text = it.GroupTag ?? "";

            PresetCombo.SelectedItem = it.NativeAutoPreset == "__active__"
                ? FollowActivePresetLabel
                : (string.IsNullOrWhiteSpace(it.NativeAutoPreset) ? NoPresetLabel : it.NativeAutoPreset);
            if (PresetCombo.SelectedIndex < 0) PresetCombo.SelectedIndex = 0;
            _draftAutoCfg = it.NativeAutoConfig.HasValue && it.NativeAutoConfig.Value.ValueKind == JsonValueKind.Object
                ? it.NativeAutoConfig.Value.Clone()
                : null;
            RenderAutoBadges();
            RenderLiveSpotBanner(it);
        }
        finally { _hydrating = false; }
    }

    private void RenderAutoBadges()
    {
        AutoBadgesWrap.Children.Clear();
        var badges = GroupAutoSettingsWindow.BuildPatchBadges(_draftAutoCfg);
        ClearAutoBtn.Visibility = badges.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        if (badges.Count == 0)
        {
            AutoBadgesWrap.Children.Add(new TextBlock
            {
                Text = "尚未設定此點專屬 6 區 AUTO（可按上方「開啟 6 區詳細 AUTO 編輯器」或任一一鍵場景套裝）",
                Foreground = Fmt.BrushOf("#7E8DA6"),
                FontSize = 10.5
            });
            return;
        }
        foreach (var (lbl, bg, fg) in badges)
        {
            var pill = new Border
            {
                Background = Fmt.BrushOf(bg),
                BorderBrush = Fmt.BrushOf(fg),
                BorderThickness = new Thickness(0.7),
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(6, 1.5, 6, 1.5),
                Margin = new Thickness(0, 1, 4, 1)
            };
            pill.Child = new TextBlock { Text = lbl, Foreground = Fmt.BrushOf(fg), FontSize = 10.5, FontWeight = FontWeights.SemiBold };
            AutoBadgesWrap.Children.Add(pill);
        }
    }

    private void BeginNewSpot(CharacterTelemetry? fromChar)
    {
        SpotListBox.SelectedIndex = -1;
        var item = new CustomLocationItem
        {
            Id = "",
            Name = fromChar != null
                ? (string.IsNullOrWhiteSpace(fromChar.MapName) ? $"地圖 {fromChar.MapId}" : fromChar.MapName)
                : "",
            MapId = fromChar?.MapId ?? -1,
            MapName = fromChar?.MapName ?? "",
            X = fromChar?.X,
            Y = fromChar?.Y,
            ToiFloor = fromChar?.MapId is >= 101 and <= 200 ? fromChar.MapId.Value - 100 : 0,
            DefaultAutoMode = fromChar?.EdisonAutoOn == true ? "edison" : "game",
            NativeAutoPreset = "__active__",
            Category = "練功",
            Behavior = new SpotMapBehavior(),
            GuardPolicy = new SpotGuardPolicy()
        };
        HydrateDetail(item);
        NameBox.Focus();
    }

    private Dictionary<string, object?>? ReadDetailPayload()
    {
        var name = (NameBox.Text ?? "").Trim();
        if (string.IsNullOrWhiteSpace(name)) { MessageBox.Show("請輸入練功點名稱。", "提示"); return null; }
        if (!MainWindow.TryParseSpotCoordInputs(MapIdBox.Text, XBox.Text, YBox.Text, out var mapId, out var x, out var y, out var errMsg))
        {
            MessageBox.Show(errMsg ?? "練功點地圖 ID 或座標無效。", "提示");
            return null;
        }
        int toi = int.TryParse((ToiFloorBox.Text ?? "").Trim(), out var tf) ? Math.Clamp(tf, 0, 100) : 0;
        if (!mapId.HasValue && toi > 0) mapId = 100 + toi;
        if (!mapId.HasValue || mapId.Value < 0) { MessageBox.Show("請輸入有效的地圖 ID（或從下拉快選）。", "提示"); return null; }
        if (x.HasValue && y.HasValue) { XBox.Text = x.Value.ToString(); YBox.Text = y.Value.ToString(); }

        int tp = int.TryParse((TpIdBox.Text ?? "").Trim(), out var tv) ? Math.Max(0, tv) : 0;
        var rawSel = PresetCombo.SelectedItem?.ToString() ?? "";
        var preset = rawSel == FollowActivePresetLabel ? "__active__" : (rawSel == NoPresetLabel ? "" : rawSel);
        var fbId = (FallbackSpotCombo.SelectedItem as FallbackChoice)?.Id ?? "";

        return new Dictionary<string, object?>
        {
            ["action"] = string.IsNullOrEmpty(_editingId) ? "save" : "edit",
            ["id"] = _editingId,
            ["name"] = name,
            ["mapId"] = mapId.Value,
            ["mapName"] = string.IsNullOrWhiteSpace(MapNameBox.Text) ? name : MapNameBox.Text.Trim(),
            ["x"] = x,
            ["y"] = y,
            ["teleportId"] = tp,
            ["toiFloor"] = toi,
            ["defaultAutoMode"] = GetComboTag(AutoModeCombo, "game"),
            ["category"] = string.IsNullOrWhiteSpace(CategoryCombo.Text) ? "練功" : CategoryCombo.Text.Trim(),
            ["note"] = (NoteBox.Text ?? "").Trim(),
            ["pinned"] = ChkPinned.IsChecked == true,
            ["priority"] = int.TryParse((PrioBox.Text ?? "").Trim(), out var pr) ? Math.Clamp(pr, 1, 9) : 5,
            ["groupTag"] = (GroupTagBox.Text ?? "").Trim(),
            ["fallbackSpotId"] = fbId,
            ["nativeAutoPreset"] = preset,
            ["nativeAutoConfig"] = _draftAutoCfg.HasValue && _draftAutoCfg.Value.ValueKind == JsonValueKind.Object ? (object)_draftAutoCfg.Value : null,
            ["behavior"] = new Dictionary<string, object?>
            {
                ["formation"] = _selectedFormation,
                ["spreadRadius"] = int.TryParse((SpreadRadBox.Text ?? "").Trim(), out var sr) ? Math.Clamp(sr, 0, 6) : 2,
                ["patrolRadius"] = int.TryParse((PatrolRadBox.Text ?? "").Trim(), out var pat) ? Math.Clamp(pat, 0, 60) : 16,
                ["arriveRadius"] = int.TryParse((ArriveRadBox.Text ?? "").Trim(), out var arr) ? Math.Clamp(arr, 1, 20) : 2,
                ["autoPartyMode"] = GetComboTag(PartyModeCombo, "keep"),
                ["pvpPolicy"] = GetComboTag(PvpPolicyCombo, "evade-backup"),
                ["preferredClasses"] = GetComboTag(PreferredClassCombo, "all"),
                ["maxCharsPerSpot"] = int.TryParse((MaxCharsBox.Text ?? "").Trim(), out var mc) ? Math.Clamp(mc, 0, 50) : 0
            },
            ["guardPolicy"] = new Dictionary<string, object?>
            {
                ["driftMode"] = GetComboTag(DriftModeCombo, ""),
                ["driftRadius"] = int.TryParse((DriftBox.Text ?? "").Trim(), out var dr) ? (object)(dr <= 0 ? 0 : Math.Clamp(dr, 6, 300)) : null,
                ["freeHuntReturnMin"] = int.TryParse((FreeHuntMinBox.Text ?? "").Trim(), out var fhm) ? Math.Clamp(fhm, 1, 720) : 10,
                ["countLeashAsDrift"] = _loadedCountLeashAsDrift,
                ["routePolicy"] = _loadedRoutePolicy,
                ["maxReturns"] = int.TryParse((MaxRetBox.Text ?? "").Trim(), out var mr) ? (object)Math.Clamp(mr, 0, 50) : null,
                ["retryDelaySec"] = int.TryParse((DelayBox.Text ?? "").Trim(), out var dl) ? (object)Math.Clamp(dl, 2, 120) : null,
                ["onLimitAction"] = GetComboTag(OnLimitCombo, "fallback"),
                ["minHpToReturnPct"] = int.TryParse((MinHpBox.Text ?? "").Trim(), out var mh) ? Math.Clamp(mh, 0, 95) : 60,
                ["minMpToReturnPct"] = Math.Clamp(_loadedMinMpToReturnPct, 0, 95),
                ["maxWeightToDepartPct"] = int.TryParse((MaxWeightBox.Text ?? "").Trim(), out var mw) ? Math.Clamp(mw, 0, 98) : 0,
                ["minGoldToDepart"] = long.TryParse((MinGoldBox.Text ?? "").Trim(), out var mg) ? Math.Max(0, mg) : 0,
                ["switchBackupOnPvpTown"] = ChkPvpSwitchBackup.IsChecked == true,
                ["autoReturnPrimaryMin"] = int.TryParse((AutoReturnMinBox.Text ?? "").Trim(), out var arm) ? Math.Clamp(arm, 0, 720) : 0,
                ["backupPvpAction"] = GetComboTag(BackupPvpActionCombo, "rest"),
                ["lowYieldFailoverMin"] = int.TryParse((LowYieldMinBox.Text ?? "").Trim(), out var ly) ? Math.Clamp(ly, 0, 120) : 0,
                ["minKillsPer10m"] = int.TryParse((MinKillsBox.Text ?? "").Trim(), out var mk) ? Math.Clamp(mk, 0, 60) : 2,
                ["maxCrowdPlayers"] = int.TryParse((MaxCrowdBox.Text ?? "").Trim(), out var mcr) ? Math.Clamp(mcr, 0, 50) : 0,
                ["crowdFailoverMin"] = int.TryParse((CrowdMinBox.Text ?? "").Trim(), out var crm) ? Math.Clamp(crm, 1, 60) : 5,
                ["evadeHostilesCount"] = int.TryParse((EvadeHostilesBox.Text ?? "").Trim(), out var evh) ? Math.Clamp(evh, 0, 20) : 0,
                ["rotateIntervalMin"] = int.TryParse((RotateMinBox.Text ?? "").Trim(), out var rtm) ? Math.Clamp(rtm, 0, 720) : 0,
                ["minHpPotsToDepart"] = int.TryParse((MinHpPotsBox.Text ?? "").Trim(), out var mhp) ? Math.Clamp(mhp, 0, 1000) : 0,
                ["minTpScrollsToDepart"] = int.TryParse((MinTpScrollsBox.Text ?? "").Trim(), out var mtp) ? Math.Clamp(mtp, 0, 1000) : 0,
                ["scheduleEnabled"] = ChkSched.IsChecked == true,
                ["activeHours"] = string.IsNullOrWhiteSpace(HoursBox.Text) ? "00:00-24:00" : HoursBox.Text.Trim()
            }
        };
    }

    private async Task<CustomLocationItem?> SaveCurrentSpotAsync()
    {
        var payload = ReadDetailPayload();
        if (payload == null) return null;
        var updated = await _onLocationApiAsync(payload);
        if (updated == null) return null;
        _items = updated;
        var targetName = payload["name"]?.ToString() ?? "";
        var saved = (!string.IsNullOrEmpty(_editingId) ? _items.FirstOrDefault(x => x.Id == _editingId) : null)
            ?? _items.FirstOrDefault(x => string.Equals(x.Name, targetName, StringComparison.Ordinal));
        if (saved != null) _editingId = saved.Id;
        RefreshList(saved?.Id);
        StatusText.Text = $"💾 已儲存練功點「{saved?.Name ?? targetName}」（含圖內行動與專屬AUTO）";
        return saved;
    }

    private async Task DeployCurrentSpotAsync(string slot, bool dispatchAfter)
    {
        var saved = await SaveCurrentSpotAsync();
        if (saved == null) return;
        var req = new Dictionary<string, object?>
        {
            ["op"] = "apply-location",
            ["locationId"] = saved.Id,
            ["slot"] = slot,
            ["applyLinkedFallback"] = ChkApplyFallback.IsChecked == true,
            ["applyGuardPolicy"] = ChkApplyGuard.IsChecked == true,
            ["dispatchAfter"] = dispatchAfter
        };
        var msg = dispatchAfter
            ? $"🚀 已套用練功點「{saved.Name}」（{FormatFormationBadge(saved.Behavior)}）並全員出發！"
            : (slot == "backup"
                ? $"🔀 已將「{saved.Name}」設為目標角色的備用練功點"
                : $"🎯 已將練功點「{saved.Name}」（{FormatFormationBadge(saved.Behavior)}）套用至目標角色");
        if (await _onDeployLocationAsync(req, msg))
        {
            StatusText.Text = msg;
            RefreshList(saved.Id);
        }
    }

    private void ListSearchBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (!_hydrating) RefreshList();
    }

    private void CatFilter_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string cat) return;
        _activeCatFilter = cat;
        foreach (var ch in CatFilterWrap.Children)
        {
            if (ch is Button b)
                b.Style = (Style)FindResource(string.Equals(b.Tag?.ToString(), cat, StringComparison.Ordinal) ? "SlPriBtn" : "SlBtn");
        }
        RefreshList();
    }

    private void SpotListBox_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_hydrating) return;
        if (SpotListBox.SelectedItem is SpotLibraryListRow row) HydrateDetail(row.Item);
    }

    private void NewSpotBtn_Click(object sender, RoutedEventArgs e) => BeginNewSpot(null);

    private void NewFromLiveBtn_Click(object sender, RoutedEventArgs e)
    {
        var ch = (PickCharCombo.SelectedItem as CharPosChoice)?.Char ?? _getChars().FirstOrDefault(c => c.MapId.HasValue);
        if (ch == null) { MessageBox.Show("目前找不到有有效座標的在線角色。", "提示"); return; }
        BeginNewSpot(ch);
        StatusText.Text = $"📍 已從「{Fmt.CleanCharName(ch.CharName)}」帶入座標，編輯後按儲存即可加入清單。";
    }

    private void CatalogSearchBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (!_hydrating) PopulateCatalog(CatalogSearchBox.Text);
    }

    private void CatalogPickerCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_hydrating || CatalogPickerCombo.SelectedItem is not SpotCatalogChoice ch) return;
        if (string.IsNullOrWhiteSpace(NameBox.Text)) NameBox.Text = ch.Dest.SpotName ?? "";
        MapIdBox.Text = ch.Dest.MapId?.ToString() ?? "";
        MapNameBox.Text = ch.Dest.MapName ?? ch.Dest.SpotName ?? "";
        var hasXy = ch.Dest.X.HasValue && ch.Dest.Y.HasValue && ch.Dest.X.Value > 0 && ch.Dest.Y.Value > 0;
        XBox.Text = hasXy ? ch.Dest.X!.Value.ToString() : "";
        YBox.Text = hasXy ? ch.Dest.Y!.Value.ToString() : "";
        TpIdBox.Text = ch.Dest.TeleportId.ToString();
        ToiFloorBox.Text = ch.Dest.ToiFloor.ToString();
    }

    private void UseSelectedCharPos_Click(object sender, RoutedEventArgs e)
    {
        var ch = (PickCharCombo.SelectedItem as CharPosChoice)?.Char;
        if (ch == null || !ch.MapId.HasValue) { MessageBox.Show("請先選擇有有效座標的角色。", "提示"); return; }
        if (string.IsNullOrWhiteSpace(NameBox.Text)) NameBox.Text = string.IsNullOrWhiteSpace(ch.MapName) ? $"地圖 {ch.MapId}" : ch.MapName;
        MapIdBox.Text = ch.MapId.Value.ToString();
        MapNameBox.Text = ch.MapName ?? "";
        var hasXy = ch.X.HasValue && ch.Y.HasValue && ch.X.Value > 0 && ch.Y.Value > 0;
        XBox.Text = hasXy ? ch.X!.Value.ToString() : "";
        YBox.Text = hasXy ? ch.Y!.Value.ToString() : "";
        ToiFloorBox.Text = ch.MapId is >= 101 and <= 200 ? (ch.MapId.Value - 100).ToString() : "0";
    }

    private void NudgeCoord_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string raw) return;
        var parts = raw.Split(',');
        if (parts.Length != 2 || !int.TryParse(parts[0], out var dx) || !int.TryParse(parts[1], out var dy)) return;
        if (!int.TryParse((XBox.Text ?? "").Trim(), out var cx) || !int.TryParse((YBox.Text ?? "").Trim(), out var cy))
        {
            MessageBox.Show("請先填入或帶入座標才能微調。", "提示");
            return;
        }
        XBox.Text = Math.Max(1, cx + dx).ToString();
        YBox.Text = Math.Max(1, cy + dy).ToString();
    }

    private void FormationCard_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string form) return;
        SetFormationVisual(form);
        if (form == "tight") SpreadRadBox.Text = "0";
        else if (form == "spread" && (SpreadRadBox.Text ?? "").Trim() == "0") SpreadRadBox.Text = "2";
        else if (form == "anchor") { PatrolRadBox.Text = "0"; }
        else if (form == "roam") { PatrolRadBox.Text = "28"; }
    }

    private void SchedChip_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string hrs) return;
        HoursBox.Text = hrs;
        ChkSched.IsChecked = hrs != "00:00-24:00";
    }

    private void AutoRetChip_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { Tag: string m }) AutoReturnMinBox.Text = m;
    }

    private void SpotDistCheck_Click(object sender, RoutedEventArgs e)
    {
        if (sender is CheckBox { DataContext: SpotLibraryListRow row } cb)
        {
            if (cb.IsChecked == true) _distCheckedIds.Add(row.Id);
            else _distCheckedIds.Remove(row.Id);
            UpdateDistButtonsUi();
        }
    }

    private async Task RunDistributeLocationsAsync(bool dispatchAfter)
    {
        var ids = _distCheckedIds.Where(id => _items.Any(x => x.Id == id)).ToArray();
        if (ids.Length < 2) { MessageBox.Show("請先在左側清單勾選至少 2 個練功點。", "提示"); return; }
        var req = new Dictionary<string, object?>
        {
            ["op"] = "distribute-locations",
            ["locationIds"] = ids,
            ["slot"] = "primary",
            ["applyLinkedFallback"] = ChkApplyFallback.IsChecked == true,
            ["applyGuardPolicy"] = ChkApplyGuard.IsChecked == true,
            ["dispatchAfter"] = dispatchAfter
        };
        var msg = dispatchAfter
            ? $"🚀 已將目標角色智慧分流至 {ids.Length} 個練功點並全員出發！"
            : $"🎲 已將目標角色智慧分流指派至 {ids.Length} 個練功點（依職業偏好／陣型／專屬AUTO）";
        if (await _onDeployLocationAsync(req, msg))
        {
            StatusText.Text = msg;
            RefreshList(_editingId);
        }
    }

    private async void DistributeLocations_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(() => RunDistributeLocationsAsync(false), "智慧分流套用", m => StatusText.Text = m);
    private async void DistributeLocationsGo_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(() => RunDistributeLocationsAsync(true), "智慧分流並出發", m => StatusText.Text = m);

    private async void SpotScopedAction_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(async () =>
    {
        if (_currentLiveStat?.CharKeys == null || _currentLiveStat.CharKeys.Count == 0) return;
        if (sender is not Button { Tag: string act }) return;
        var targets = _currentLiveStat.CharKeys.ToArray();
        Dictionary<string, object?> req;
        string msg;
        if (act == "switch-backup")
        {
            req = new Dictionary<string, object?> { ["op"] = "switch-slot", ["slot"] = "backup", ["targets"] = targets, ["dispatchAfter"] = true };
            msg = $"🔀 已將「{_currentLiveStat.SpotName}」{targets.Length} 隻角色切往備用點並出發";
        }
        else if (act == "switch-primary")
        {
            req = new Dictionary<string, object?> { ["op"] = "switch-slot", ["slot"] = "primary", ["targets"] = targets, ["dispatchAfter"] = true };
            msg = $"↺ 已將「{_currentLiveStat.SpotName}」{targets.Length} 隻角色切回練功點1並出發";
        }
        else if (act == "party-spot")
        {
            req = new Dictionary<string, object?> { ["op"] = "party-spot", ["targets"] = targets };
            msg = $"🤝 已觸發「{_currentLiveStat.SpotName}」{targets.Length} 隻角色自動組隊！";
        }
        else
        {
            req = new Dictionary<string, object?> { ["op"] = act, ["targets"] = targets, ["dispatchAfter"] = act == "start-auto-hunt" };
            msg = $"✅ 已對「{_currentLiveStat.SpotName}」{targets.Length} 隻角色執行 {act}";
        }
        if (await _onDeployLocationAsync(req, msg))
        {
            StatusText.Text = msg;
            RefreshList(_editingId);
        }
    }, "練功點角色批量操作", m => StatusText.Text = m);

    private void EditSpotAutoBtn_Click(object sender, RoutedEventArgs e)
    {
        var nm = string.IsNullOrWhiteSpace(NameBox.Text) ? $"圖{MapIdBox.Text}" : NameBox.Text.Trim();
        var tabId = (PickCharCombo.SelectedItem as CharPosChoice)?.Char.TabId;
        var res = _onEditSpotAuto($"練功點：{nm}", _draftAutoCfg, tabId);
        if (!res.Accepted) return;
        _draftAutoCfg = res.Cleared ? null : res.Patch;
        RenderAutoBadges();
    }

    private void ScenarioAutoBtn_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string key) return;
        _draftAutoCfg = GroupAutoSettingsWindow.ToJsonElement(GroupAutoSettingsWindow.BuildScenarioPatch(key));
        RenderAutoBadges();
        StatusText.Text = $"⚡ 已套用場景套裝「{btn.Content}」（記得點儲存此點）";
    }

    private void GrabCharAutoBtn_Click(object sender, RoutedEventArgs e)
    {
        var ch = (PickCharCombo.SelectedItem as CharPosChoice)?.Char;
        if (ch == null) { MessageBox.Show("請先於上方選擇一位在線角色。", "提示"); return; }
        var live = GroupAutoSettingsWindow.ExtractPatchFromCharLive(ch);
        if (live == null) { MessageBox.Show("該角色尚未回報遊戲內建 AUTO 資料。", "提示"); return; }
        _draftAutoCfg = GroupAutoSettingsWindow.ToJsonElement(live);
        RenderAutoBadges();
        StatusText.Text = $"📥 已擷取「{Fmt.CleanCharName(ch.CharName)}」目前遊戲 AUTO 至此練功點";
    }

    private void ClearSpotAutoBtn_Click(object sender, RoutedEventArgs e)
    {
        _draftAutoCfg = null;
        RenderAutoBadges();
    }

    private void DuplicateSpotBtn_Click(object sender, RoutedEventArgs e)
    {
        _editingId = "";
        NameBox.Text = ((NameBox.Text ?? "").Trim() + " 副本").Trim();
        EditorCardTitle.Text = "📍 複製為新練功點（按儲存建立）";
        DeleteSpotBtn.IsEnabled = false;
        SpotListBox.SelectedIndex = -1;
        NameBox.Focus();
    }

    private async void DeleteSpotBtn_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(async () =>
    {
        if (string.IsNullOrEmpty(_editingId)) return;
        var nm = NameBox.Text.Trim();
        if (MessageBox.Show($"確定刪除練功點「{nm}」？", "確認刪除", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return;
        var updated = await _onLocationApiAsync(new Dictionary<string, object?> { ["action"] = "delete", ["id"] = _editingId, ["name"] = nm });
        if (updated != null)
        {
            _items = updated;
            _editingId = _items.FirstOrDefault()?.Id ?? "";
            RefreshList(_editingId);
            if (_items.Count == 0) BeginNewSpot(null);
            StatusText.Text = $"🗑 已刪除練功點「{nm}」";
        }
    }, "刪除練功點", m => StatusText.Text = m);

    private async void SaveSpotBtn_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(SaveCurrentSpotAsync, "儲存練功點", m => StatusText.Text = m);
    private async void DeployPrimaryBtn_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(() => DeployCurrentSpotAsync("primary", false), "指派主練功點", m => StatusText.Text = m);
    private async void DeployGoBtn_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(() => DeployCurrentSpotAsync("primary", true), "指派主點並出發", m => StatusText.Text = m);
    private async void DeployBackupBtn_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(() => DeployCurrentSpotAsync("backup", false), "指派備用練功點", m => StatusText.Text = m);

    private void ExportBtn_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var json = JsonSerializer.Serialize(new { version = 2, items = _items }, new JsonSerializerOptions { WriteIndented = true });
            Clipboard.SetText(json);
            StatusText.Text = $"📤 已複製全部 {_items.Count} 個練功點設定 JSON 至剪貼簿！";
        }
        catch (Exception ex) { MessageBox.Show($"匯出失敗：{ex.Message}", "錯誤"); }
    }

    private async void ImportBtn_Click(object sender, RoutedEventArgs e)
    {
        var raw = Clipboard.ContainsText() ? Clipboard.GetText() : "";
        var dlg = new Window
        {
            Title = "📥 匯入練功點清單 JSON", Width = 540, Height = 320, WindowStartupLocation = WindowStartupLocation.CenterOwner,
            Owner = this, Background = Fmt.BrushOf("#0B111E"), Foreground = Fmt.BrushOf("#F3F6FC")
        };
        var sp = new Grid { Margin = new Thickness(12) };
        sp.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        sp.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        sp.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        sp.Children.Add(new TextBlock { Text = "貼上先前匯出的練功點清單 JSON（將合併匯入）：", Foreground = Fmt.BrushOf("#CBD5E1"), FontSize = 12, Margin = new Thickness(0, 0, 0, 6) });
        var tb = new TextBox { Text = raw, AcceptsReturn = true, TextWrapping = TextWrapping.Wrap, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Background = Fmt.BrushOf("#090C14"), Foreground = Fmt.BrushOf("#F3F6FC"), Padding = new Thickness(6), FontSize = 11 };
        Grid.SetRow(tb, 1);
        sp.Children.Add(tb);
        var btns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 8, 0, 0) };
        var okB = new Button { Content = "📥 確認匯入", Width = 96, Padding = new Thickness(6, 4, 6, 4), Margin = new Thickness(0, 0, 6, 0) };
        var noB = new Button { Content = "取消", Width = 72, Padding = new Thickness(6, 4, 6, 4), IsCancel = true };
        okB.Click += (_, _) => { dlg.DialogResult = true; dlg.Close(); };
        btns.Children.Add(okB); btns.Children.Add(noB);
        Grid.SetRow(btns, 2);
        sp.Children.Add(btns);
        dlg.Content = sp;
        if (dlg.ShowDialog() != true || string.IsNullOrWhiteSpace(tb.Text)) return;
        try
        {
            using var doc = JsonDocument.Parse(tb.Text);
            var arrEl = doc.RootElement.ValueKind == JsonValueKind.Array
                ? doc.RootElement
                : (doc.RootElement.TryGetProperty("items", out var itEl) ? itEl : default);
            if (arrEl.ValueKind != JsonValueKind.Array) { MessageBox.Show("JSON 格式錯誤（找不到 items 陣列）。", "錯誤"); return; }
            var itemsObj = JsonSerializer.Deserialize<List<object>>(arrEl.GetRawText());
            var updated = await _onLocationApiAsync(new Dictionary<string, object?> { ["action"] = "import", ["merge"] = true, ["items"] = itemsObj });
            if (updated != null)
            {
                _items = updated;
                RefreshList(_items.FirstOrDefault()?.Id);
                StatusText.Text = $"📥 匯入成功！目前共 {_items.Count} 個練功點";
            }
        }
        catch (Exception ex) { MessageBox.Show($"匯入失敗：{ex.Message}", "錯誤"); }
    }

    private void Window_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape) { e.Handled = true; Close(); return; }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.S)
        {
            e.Handled = true;
            SaveSpotBtn_Click(sender, new RoutedEventArgs());
        }
    }

    private void OpenCoordEditorBtn_Click(object sender, RoutedEventArgs e)
    {
        int? m = int.TryParse((MapIdBox.Text ?? "").Trim(), out var mv) && mv >= 0 ? mv : null;
        int? x = int.TryParse((XBox.Text ?? "").Trim(), out var xv) && xv > 0 ? xv : null;
        int? y = int.TryParse((YBox.Text ?? "").Trim(), out var yv) && yv > 0 ? yv : null;
        int patrol = int.TryParse((PatrolRadBox.Text ?? "").Trim(), out var pr) ? pr : 16;
        int arrive = int.TryParse((ArriveRadBox.Text ?? "").Trim(), out var ar) ? ar : 2;
        int drift = int.TryParse((DriftBox.Text ?? "").Trim(), out var dr) ? dr : 28;
        int spread = int.TryParse((SpreadRadBox.Text ?? "").Trim(), out var sr) ? sr : 2;
        var title = string.IsNullOrWhiteSpace(NameBox.Text) ? "自訂練功點" : NameBox.Text.Trim();
        var dlg = new SpotCoordEditorWindow(title, m, x, y, _getChars(), patrol, arrive, drift, spread, showApplyGoButton: false) { Owner = this };
        if (dlg.ShowDialog() == true && dlg.Result.Accepted)
        {
            if (dlg.Result.MapId.HasValue) MapIdBox.Text = dlg.Result.MapId.Value.ToString();
            XBox.Text = dlg.Result.X?.ToString() ?? "";
            YBox.Text = dlg.Result.Y?.ToString() ?? "";
            SpreadRadBox.Text = dlg.Result.SpreadRadius.ToString();
            StatusText.Text = dlg.Result.ClearXY
                ? "🧹 已清空點位座標（改為全圖自由掛機，請按儲存）"
                : $"🎯 已更新座標：圖{MapIdBox.Text} ({XBox.Text},{YBox.Text})（請按儲存）";
        }
    }

    private void GuardPolicyPreset_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button b || b.Tag is not string preset) return;
        if (preset == "night_safe")
        {
            ChkPvpSwitchBackup.IsChecked = true;
            SelectComboTag(OnLimitCombo, "fallback");
            MinHpBox.Text = "72";
            MaxWeightBox.Text = "82";
            AutoReturnMinBox.Text = "30";
            SelectComboTag(BackupPvpActionCombo, "next-favorite");
            LowYieldMinBox.Text = "15";
            MinKillsBox.Text = "2";
            MaxCrowdBox.Text = "6";
            CrowdMinBox.Text = "5";
            EvadeHostilesBox.Text = "1";
            MinHpPotsBox.Text = "30";
            MinTpScrollsBox.Text = "15";
            StatusText.Text = "🌙 已套用「夜間安全防線」守衛預設（請按儲存套用）";
        }
        else if (preset == "fast_farm")
        {
            ChkPvpSwitchBackup.IsChecked = true;
            SelectComboTag(OnLimitCombo, "fallback");
            MinHpBox.Text = "60";
            MaxWeightBox.Text = "85";
            AutoReturnMinBox.Text = "15";
            SelectComboTag(BackupPvpActionCombo, "swap-primary");
            LowYieldMinBox.Text = "10";
            MinKillsBox.Text = "3";
            MaxCrowdBox.Text = "5";
            CrowdMinBox.Text = "3";
            EvadeHostilesBox.Text = "2";
            MinHpPotsBox.Text = "20";
            MinTpScrollsBox.Text = "10";
            StatusText.Text = "💰 已套用「極速打幣」守衛預設（請按儲存套用）";
        }
    }

    private void ListSortCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_hydrating) return;
        RefreshList(_editingId);
    }

    private async void SyncRemotesBtn_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(async () =>
    {
        var updated = await _onLocationApiAsync(new Dictionary<string, object?> { ["action"] = "sync-remotes" });
        if (updated != null)
        {
            _items = updated;
            StatusText.Text = $"☁ 已推送 {_items.Count} 個練功點清單至遠端節點！";
        }
    }, "推送練功點至遠端", m => StatusText.Text = m);

    private void CloseBtn_Click(object sender, RoutedEventArgs e) => Close();
}
