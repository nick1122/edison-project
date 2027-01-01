using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;

namespace EdisonMonitor;

public sealed class CharSpotMgrRow : INotifyPropertyChanged
{
    private bool _isSelected;
    public event PropertyChangedEventHandler? PropertyChanged;
    public bool IsSelected
    {
        get => _isSelected;
        set
        {
            if (_isSelected == value) return;
            _isSelected = value;
            PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(IsSelected)));
        }
    }
    public CharacterTelemetry Telemetry { get; set; } = new();
    public string CharKey { get; init; } = "";
    public string CharHost { get; init; } = "";
    public string ClassName { get; init; } = "未知";
    public string SpotBucketName { get; init; } = "";
    public string HostTag { get; init; } = "本機";
    public string GroupTag { get; init; } = "";
    public bool IsAssigned { get; init; }
    public bool IsIssue => Telemetry.CharSpot?.Stage is "blocked" or "dead" or "drifted" or "recovering" or "paused" or "waiting-gold" or "waiting-hp" or "resting";
    public long GoldPerHourSort => _disconnected ? -1 : Telemetry.GoldPerHour;
    public string LivePerfText
    {
        get
        {
            if (_disconnected) return "—";
            var g = Telemetry.GoldPerHour;
            var gTxt = g >= 1000 ? $"{g / 1000.0:0.#}k/h" : $"{g}/h";
            var kph = Telemetry.Kills10m * 6;
            var pvp = Telemetry.CharSpot?.PvpHits1h ?? 0;
            var pvpTag = pvp > 0 ? $" · ⚔{pvp}" : "";
            return $"💰{gTxt} · {kph}殺{pvpTag}";
        }
    }
    public string CurrentLoc => (string.IsNullOrWhiteSpace(Telemetry.MapName) ? $"圖{Telemetry.MapId?.ToString() ?? "?"}" : Telemetry.MapName)
        + (Telemetry.X.HasValue && Telemetry.Y.HasValue ? $" ({Telemetry.X},{Telemetry.Y})" : "");
    public string PrimarySummary { get; init; } = "";
    public string BackupSummary { get; init; } = "";
    private bool _disconnected;
    public string StatusLabel => _disconnected ? "離線" : Telemetry.CharSpot?.StageLabel ?? (GoVis == Visibility.Visible ? "已設定" : "未設練功點");
    public string ProgressText => _disconnected ? "等待角色重新連線" : Telemetry.CharSpot?.ProgressText ?? "";
    public string StateColor => _disconnected ? "#91A3BC" : Telemetry.CharSpot?.Stage switch
    {
        "blocked" or "dead" => "#FDA4AF",
        "paused" or "recovering" or "waiting-gold" or "waiting-task" => "#FCD34D",
        "stopped" or "guard-off" or "unassigned" => "#91A3BC",
        "hunting" or "at-spot" => "#7EF7D4",
        _ => "#93C5FD"
    };
    public void UpdateTelemetry(CharacterTelemetry? telemetry)
    {
        var old = (CurrentLoc, StatusLabel, ProgressText, StateColor, LivePerfText);
        _disconnected = telemetry == null;
        if (telemetry != null) Telemetry = telemetry;
        if (old != (CurrentLoc, StatusLabel, ProgressText, StateColor, LivePerfText))
            PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(null));
    }
    public string MetaTag { get; init; } = "";
    public Visibility GoVis { get; init; } = Visibility.Collapsed;
}

public partial class CharSpotManagerWindow : Window
{
    private sealed class CopySrcItem
    {
        public string CharKey { get; init; } = "";
        public string Display { get; init; } = "";
        public override string ToString() => Display;
    }

    private MonitorCharSpotsState _state;
    private readonly Func<List<CharacterTelemetry>> _getChars;
    private readonly List<SpotCatalogChoice> _catalog;
    private readonly Func<Dictionary<string, object?>, Task<MonitorCharSpotsState?>> _onSaveCfgAsync;
    private readonly Func<Dictionary<string, object?>, Task<MonitorCharSpotsState?>> _onBatchAsync;
    private readonly Func<Dictionary<string, object?>, Task<MonitorCharSpotsState?>> _onDispatchAsync;
    private readonly Func<Dictionary<string, object?>, Task<MonitorCharSpotsState?>> _onPlanAsync;
    private readonly Func<string, Task<MonitorCharSpotsState?>> _onImportJsonAsync;
    private readonly Func<CharacterTelemetry, Task<MonitorCharSpotsState?>> _onEditCharAsync;
    private readonly Func<string, JsonElement?, string?, (bool Accepted, bool Cleared, JsonElement? Patch)>? _onEditSpotAuto;
    private readonly Action<Window, string[]?, string>? _onOpenSpotLibrary;
    private readonly HashSet<string> _mainInitialKeys;
    private readonly List<string> _nativePresets;
    private List<CharSpotMgrRow> _allRows = new();
    private readonly List<SpotCatalogChoice> _distQueue = new();
    private string _activeSpotBucketFilter = "";
    private string _lastAnchorKey = "";
    private bool _hydratingFilters;
    private bool _busy;
    private bool _closed;

    private async Task RunActionAsync(string label, Func<Task> body)
    {
        if (_busy || _closed) return;
        _busy = true;
        try
        {
            await UiGuard.RunAsync(async () =>
            {
                await body();
            }, label, msg => { if (!_closed) FooterStatusText.Text = msg; });
        }
        finally { _busy = false; }
    }

    public CharSpotManagerWindow(
        MonitorCharSpotsState state,
        Func<List<CharacterTelemetry>> getChars,
        List<SpotCatalogChoice> catalog,
        Func<Dictionary<string, object?>, Task<MonitorCharSpotsState?>> onSaveCfgAsync,
        Func<Dictionary<string, object?>, Task<MonitorCharSpotsState?>> onBatchAsync,
        Func<Dictionary<string, object?>, Task<MonitorCharSpotsState?>> onDispatchAsync,
        Func<Dictionary<string, object?>, Task<MonitorCharSpotsState?>> onPlanAsync,
        Func<string, Task<MonitorCharSpotsState?>> onImportJsonAsync,
        Func<CharacterTelemetry, Task<MonitorCharSpotsState?>> onEditCharAsync,
        IEnumerable<string>? initialCheckedKeys = null,
        List<string>? nativePresets = null,
        Func<string, JsonElement?, string?, (bool Accepted, bool Cleared, JsonElement? Patch)>? onEditSpotAuto = null,
        Action<Window, string[]?, string>? onOpenSpotLibrary = null)
    {
        InitializeComponent();
        _state = state;
        _getChars = getChars;
        _catalog = catalog;
        _onSaveCfgAsync = onSaveCfgAsync;
        _onBatchAsync = onBatchAsync;
        _onDispatchAsync = onDispatchAsync;
        _onPlanAsync = onPlanAsync;
        _onImportJsonAsync = onImportJsonAsync;
        _onEditCharAsync = onEditCharAsync;
        _onEditSpotAuto = onEditSpotAuto;
        _onOpenSpotLibrary = onOpenSpotLibrary;
        _mainInitialKeys = initialCheckedKeys != null
            ? new HashSet<string>(initialCheckedKeys.Where(k => !string.IsNullOrWhiteSpace(k)), StringComparer.OrdinalIgnoreCase)
            : new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        _nativePresets = nativePresets ?? new List<string>();

        PopulateBatchSpotCombo("");
        PopulateBatchPresets();
        RenderDistQueue();
        ImportMainSelBtn.Visibility = _mainInitialKeys.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        ImportMainSelBtn.Content = $"📌 帶入主頁勾選 ({_mainInitialKeys.Count})";
        Closed += (_, _) => _closed = true;

        HydrateState(state, true, useMainInitialSelection: _mainInitialKeys.Count > 0);
    }

    private void PopulateBatchSpotCombo(string filter)
    {
        var q = (filter ?? "").Trim();
        var items = new List<object> { "— 選擇批次指派目的地 —" };
        foreach (var it in _catalog)
        {
            if (!string.IsNullOrEmpty(q) && !it.Label.Contains(q, StringComparison.OrdinalIgnoreCase) && !(it.Dest.MapId?.ToString() ?? "").Contains(q))
                continue;
            items.Add(it);
        }
        BatchSpotCombo.ItemsSource = items;
        BatchSpotCombo.SelectedIndex = items.Count > 1 && !string.IsNullOrEmpty(q) ? 1 : 0;
    }

    private void BatchSpotSearchBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (BatchSpotCombo != null) PopulateBatchSpotCombo(BatchSpotSearchBox.Text);
    }

    private void PopulateBatchPresets()
    {
        var items = new List<ComboBoxItem>
        {
            new() { Content = "預設:不變", Tag = "__unchanged__" },
            new() { Content = "⚙ 按照內建AUTO設置", Tag = "__active__" },
            new() { Content = "（清除預設）", Tag = "" }
        };
        foreach (var n in _nativePresets.Where(s => !string.IsNullOrWhiteSpace(s)).Distinct())
            items.Add(new ComboBoxItem { Content = n, Tag = n });
        BatchPresetCombo.ItemsSource = items;
        BatchPresetCombo.SelectedIndex = 0;
    }

    public void ShowControlResult(string text) { if (!_closed) FooterStatusText.Text = text; }

    // Keep the selection stable while the main window streams telemetry.
    public void RefreshLive(MonitorCharSpotsState state)
    {
        if (_closed) return;
        _state = state;
        UpdateSummary(state);
        var current = new Dictionary<string, CharacterTelemetry>(StringComparer.Ordinal);
        foreach (var ch in _getChars())
            current[string.IsNullOrWhiteSpace(ch.CharKey) ? ch.TabId : ch.CharKey] = ch;
        foreach (var row in _allRows) row.UpdateTelemetry(current.GetValueOrDefault(row.CharKey));
    }

    private void UpdateSummary(MonitorCharSpotsState st)
    {
        var sum = st.Summary ?? new CharSpotSummary();
        var gTxt = sum.TotalGoldPerHour >= 1000 ? $"{sum.TotalGoldPerHour / 1000.0:0.#}k/h" : $"{sum.TotalGoldPerHour}/h";
        var dzCnt = st.DangerZones?.Count ?? 0;
        var dzTag = dzCnt > 0 ? $" · 🚨避險區 {dzCnt}" : "";
        SummaryText.Text = $"已設 {sum.AssignedCount}/{sum.TotalOnline} · 掛機 {sum.HuntingCount} · 移動 {sum.MovingCount} · 備點 {sum.FallbackCount} · 受阻 {sum.BlockedCount} · 💰總時薪 {gTxt}{dzTag}";
    }

    public void HydrateState(MonitorCharSpotsState st, bool hydrateCfg, bool useMainInitialSelection = false)
    {
        if (_closed) return;
        _state = st;
        UpdateSummary(st);
        if (hydrateCfg)
        {
            var cfg = st.Config ?? new CharSpotConfig();
            CfgGuardChk.IsChecked = cfg.GuardEnabled;
            CfgAutoBootChk.IsChecked = cfg.AutoStartOnBoot;
            CfgBootDelayBox.Text = cfg.BootDelaySec.ToString();
            CfgTownDelayBox.Text = cfg.TownReturnDelaySec.ToString();
            var dMode = string.IsNullOrWhiteSpace(cfg.DefaultDriftMode) ? "leash" : cfg.DefaultDriftMode;
            if (CfgDriftModeCombo != null)
            {
                foreach (var it in CfgDriftModeCombo.Items)
                    if (it is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), dMode, StringComparison.Ordinal)) { CfgDriftModeCombo.SelectedItem = cbi; break; }
            }
            CfgDriftBox.Text = cfg.DefaultDriftRadius.ToString();
            CfgMaxRetBox.Text = cfg.DefaultMaxReturns.ToString();
            CfgWinBox.Text = cfg.ReturnWindowMin.ToString();
            CfgDelayBox.Text = cfg.DefaultRetryDelaySec.ToString();
            CfgMaxFailsBox.Text = cfg.MaxConsecutiveFails.ToString();
            CfgEnsureChk.IsChecked = cfg.AutoEnsureAutoOn;
            CfgSkipPkChk.IsChecked = cfg.SkipPk;
            CfgReviveChk.IsChecked = cfg.AutoRevive;
        }

        PlansWrap.Children.Clear();
        var plans = st.Plans ?? new List<CharSpotPlanSummary>();
        if (plans.Count == 0)
        {
            PlansWrap.Children.Add(new TextBlock { Text = "尚無已存艦隊方案", Foreground = Fmt.BrushOf("#7E8DA6"), FontSize = 11 });
        }
        else
        {
            foreach (var pl in plans)
            {
                var p = pl;
                var b = new Border { Background = Fmt.BrushOf("#152238"), BorderBrush = Fmt.BrushOf("#2B446C"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(10), Padding = new Thickness(7, 2, 5, 2), Margin = new Thickness(0, 0, 5, 2) };
                var sp = new StackPanel { Orientation = Orientation.Horizontal };
                sp.Children.Add(new TextBlock { Text = $"{p.Name} ({p.SpotCount})", Foreground = Fmt.BrushOf("#FCD34D"), FontWeight = FontWeights.SemiBold, FontSize = 11, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 6, 0) });
                var bApp = new Button { Content = "套用", Style = (Style)FindResource("CmPriBtn"), Padding = new Thickness(5, 1, 5, 1), FontSize = 10.5, Margin = new Thickness(0, 0, 3, 0) };
                bApp.Click += async (_, _) => await RunActionAsync("套用艦隊方案", async () => { var ns = await _onPlanAsync(new Dictionary<string, object?> { ["op"] = "apply", ["id"] = p.Id, ["dispatchAfter"] = false }); if (!_closed && ns != null) HydrateState(ns, false); });
                var bGo = new Button { Content = "套用+出發", Style = (Style)FindResource("CmGoldBtn"), Padding = new Thickness(5, 1, 5, 1), FontSize = 10.5, Margin = new Thickness(0, 0, 3, 0) };
                bGo.Click += async (_, _) => await RunActionAsync("套用方案並出發", async () => { var ns = await _onPlanAsync(new Dictionary<string, object?> { ["op"] = "apply", ["id"] = p.Id, ["dispatchAfter"] = true }); if (!_closed && ns != null) HydrateState(ns, false); });
                var bDel = new Button { Content = "✕", Background = System.Windows.Media.Brushes.Transparent, BorderThickness = new Thickness(0), Foreground = Fmt.BrushOf("#FDA4AF"), FontSize = 10.5, Cursor = System.Windows.Input.Cursors.Hand };
                bDel.Click += async (_, _) => await RunActionAsync("刪除艦隊方案", async () =>
                {
                    if (MessageBox.Show($"刪除方案「{p.Name}」？", "確認", MessageBoxButton.YesNo) != MessageBoxResult.Yes) return;
                    var ns = await _onPlanAsync(new Dictionary<string, object?> { ["op"] = "delete", ["id"] = p.Id });
                    if (!_closed && ns != null) HydrateState(ns, false);
                });
                sp.Children.Add(bApp); sp.Children.Add(bGo); sp.Children.Add(bDel);
                b.Child = sp;
                PlansWrap.Children.Add(b);
            }
        }

        var prevChecked = useMainInitialSelection
            ? new HashSet<string>(_mainInitialKeys, StringComparer.OrdinalIgnoreCase)
            : _allRows.Where(r => r.IsSelected).Select(r => r.CharKey).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var chars = _getChars();
        var rows = new List<CharSpotMgrRow>();
        var copySources = new List<object> { "— 選擇來源角色 —" };
        foreach (var c in chars)
        {
            var ck = string.IsNullOrWhiteSpace(c.CharKey) ? c.TabId : c.CharKey;
            var host = string.IsNullOrWhiteSpace(c.RemoteNodeLabel) ? "本機" : $"☁{c.RemoteNodeLabel}";
            var cs = c.CharSpot;
            CharSpotProfile? prof = null;
            st.Spots?.TryGetValue(ck, out prof);
            var assigned = (cs != null && cs.Assigned) || (prof?.Primary != null);
            var gTag = (cs?.GroupTag ?? prof?.GroupTag ?? "").Trim();
            var pAutoTag = !string.IsNullOrWhiteSpace(cs?.PrimaryAutoSummary)
                ? $" ⚙({cs.PrimaryAutoSummary})"
                : (prof?.Primary?.NativeAutoConfig.HasValue == true ? " ⚙自訂AUTO" : "");
            var bAutoTag = !string.IsNullOrWhiteSpace(cs?.BackupAutoSummary)
                ? $" ⚙({cs.BackupAutoSummary})"
                : (prof?.Backup?.NativeAutoConfig.HasValue == true ? " ⚙自訂AUTO" : "");
            var presetDisp = cs?.NativeAutoPreset == "__active__" ? "按照內建AUTO" : (cs?.NativeAutoPreset ?? "");
            var pLbl = cs != null && cs.Assigned
                ? $"{cs.PrimaryLabel} [{cs.AutoMode}{(string.IsNullOrWhiteSpace(presetDisp) ? "" : "/" + presetDisp)}]{pAutoTag}"
                : (prof?.Primary != null ? $"{prof.Primary.SpotName} [{prof.Primary.AutoMode}]{pAutoTag}" : "尚未設定");
            var pvpSwTag = (cs?.SwitchBackupOnPvpTown ?? prof?.SwitchBackupOnPvpTown ?? true) ? " · ⚔被攻回村換" : "";
            var bLbl = cs != null && cs.BackupEnabled
                ? $"{cs.BackupLabel} ({(cs.OnLimitAction == "fallback" ? "自動切" : "手動")}{pvpSwTag}){bAutoTag}"
                : (prof?.Backup?.Enabled == true ? $"{prof.Backup.SpotName} ({(pvpSwTag.Length > 0 ? "⚔被攻回村換" : "備用")}){bAutoTag}" : "—");
            var clsName = string.IsNullOrWhiteSpace(c.ClassName) ? "未知" : c.ClassName.Trim();
            var bucketName = assigned
                ? (cs != null && cs.Assigned && !string.IsNullOrWhiteSpace(cs.PrimaryLabel)
                    ? cs.PrimaryLabel.Split('(')[0].Trim()
                    : (prof?.Primary?.SpotName ?? "已設點"))
                : "__unassigned__";
            var row = new CharSpotMgrRow
            {
                IsSelected = prevChecked.Contains(ck),
                Telemetry = c,
                CharKey = ck,
                CharHost = $"{Fmt.CleanCharName(c.CharName)} ({host})",
                ClassName = clsName,
                SpotBucketName = bucketName,
                HostTag = host,
                GroupTag = gTag,
                IsAssigned = assigned,
                PrimarySummary = pLbl,
                BackupSummary = bLbl,
                MetaTag = assigned ? $"P{cs?.Priority ?? prof?.Priority ?? 5}{(string.IsNullOrWhiteSpace(gTag) ? "" : " · #" + gTag)}" : (string.IsNullOrWhiteSpace(gTag) ? "—" : "#" + gTag),
                GoVis = assigned ? Visibility.Visible : Visibility.Collapsed
            };
            row.PropertyChanged += (_, ev) => { if (ev.PropertyName == nameof(CharSpotMgrRow.IsSelected)) SyncFleetHeaderCheck(); };
            rows.Add(row);
            if (assigned)
                copySources.Add(new CopySrcItem { CharKey = ck, Display = $"{Fmt.CleanCharName(c.CharName)} · {pLbl}" });
        }
        _allRows = rows;

        var prevSrcKey = (CopySrcCharCombo.SelectedItem as CopySrcItem)?.CharKey;
        CopySrcCharCombo.ItemsSource = copySources;
        var srcIdx = string.IsNullOrEmpty(prevSrcKey) ? 0 : copySources.FindIndex(x => x is CopySrcItem ci && string.Equals(ci.CharKey, prevSrcKey, StringComparison.OrdinalIgnoreCase));
        CopySrcCharCombo.SelectedIndex = srcIdx >= 0 ? srcIdx : 0;

        RebuildFilterDropdowns();
        RenderSpotDistributionBar();
        ApplyFleetFilter();
    }

    private void RenderSpotDistributionBar()
    {
        if (SpotDistWrap == null) return;
        SpotDistWrap.Children.Clear();
        SpotDistWrap.Children.Add(new TextBlock
        {
            Text = "📊 點位分佈（點擊篩選）：",
            Foreground = Fmt.BrushOf("#93C5FD"),
            FontSize = 10.5,
            FontWeight = FontWeights.SemiBold,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 5, 0)
        });
        var groups = _allRows
            .GroupBy(r => r.SpotBucketName, StringComparer.OrdinalIgnoreCase)
            .OrderByDescending(g => g.Key != "__unassigned__")
            .ThenByDescending(g => g.Count())
            .ThenBy(g => g.Key)
            .Take(12)
            .ToList();
        foreach (var g in groups)
        {
            var key = g.Key;
            var active = string.Equals(_activeSpotBucketFilter, key, StringComparison.OrdinalIgnoreCase);
            var label = key == "__unassigned__" ? $"❓ 未設點 ×{g.Count()}" : $"{key} ×{g.Count()}";
            var btn = new Button
            {
                Content = label,
                Style = (Style)FindResource(active ? "CmPriBtn" : "CmBtn"),
                Padding = new Thickness(6.5, 1.5, 6.5, 1.5),
                FontSize = 10.5,
                Margin = new Thickness(0, 0, 4, 2),
                ToolTip = active ? "再次點擊取消地點篩選" : $"點擊僅顯示分佈於「{label}」的角色"
            };
            btn.Click += (_, _) =>
            {
                _activeSpotBucketFilter = active ? "" : key;
                RenderSpotDistributionBar();
                ApplyFleetFilter();
            };
            SpotDistWrap.Children.Add(btn);
        }
        if (!string.IsNullOrEmpty(_activeSpotBucketFilter))
        {
            var clr = new Button
            {
                Content = "✕ 清除地點篩選",
                Style = (Style)FindResource("CmGoldBtn"),
                Padding = new Thickness(6, 1.5, 6, 1.5),
                FontSize = 10.5,
                Margin = new Thickness(2, 0, 0, 2)
            };
            clr.Click += (_, _) => { _activeSpotBucketFilter = ""; RenderSpotDistributionBar(); ApplyFleetFilter(); };
            SpotDistWrap.Children.Add(clr);
        }
    }

    private void RenderDistQueue()
    {
        if (DistSpotsWrap == null) return;
        DistSpotsWrap.Children.Clear();
        if (_distQueue.Count == 0)
        {
            DistSpotsWrap.Children.Add(new TextBlock
            {
                Text = "尚未加入地點（上方選地點按「＋ 加分流」或按「⭐ 帶入常用點」）",
                Foreground = Fmt.BrushOf("#7E8DA6"),
                FontSize = 10.5,
                VerticalAlignment = VerticalAlignment.Center
            });
            return;
        }
        for (int i = 0; i < _distQueue.Count; i++)
        {
            var idx = i;
            var it = _distQueue[i];
            var pill = new Border
            {
                Background = Fmt.BrushOf("#1A2942"),
                BorderBrush = Fmt.BrushOf("#3B5D8C"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(6, 1.5, 4, 1.5),
                Margin = new Thickness(0, 0, 4, 2)
            };
            var sp = new StackPanel { Orientation = Orientation.Horizontal };
            sp.Children.Add(new TextBlock
            {
                Text = $"{idx + 1}. {it.Dest.SpotName}",
                Foreground = Fmt.BrushOf("#FFE694"),
                FontSize = 10.5,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 4, 0)
            });
            var del = new Button
            {
                Content = "✕",
                Background = Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Foreground = Fmt.BrushOf("#FDA4AF"),
                FontSize = 10,
                Cursor = Cursors.Hand
            };
            del.Click += (_, _) => { _distQueue.RemoveAt(idx); RenderDistQueue(); };
            sp.Children.Add(del);
            pill.Child = sp;
            DistSpotsWrap.Children.Add(pill);
        }
    }

    private void RebuildFilterDropdowns()
    {
        _hydratingFilters = true;
        try
        {
            if (FleetClassFilterCombo != null)
            {
                var curCls = (FleetClassFilterCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all";
                FleetClassFilterCombo.Items.Clear();
                FleetClassFilterCombo.Items.Add(new ComboBoxItem { Content = "職業:全部", Tag = "all" });
                foreach (var cl in _allRows.Select(r => r.ClassName).Where(s => !string.IsNullOrWhiteSpace(s)).Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(x => x))
                    FleetClassFilterCombo.Items.Add(new ComboBoxItem { Content = $"⚔ {cl}", Tag = cl });
                var ci = 0;
                for (int i = 0; i < FleetClassFilterCombo.Items.Count; i++)
                    if (FleetClassFilterCombo.Items[i] is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), curCls, StringComparison.OrdinalIgnoreCase)) { ci = i; break; }
                FleetClassFilterCombo.SelectedIndex = ci;
            }
            var curHost = (FleetHostFilterCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all";
            FleetHostFilterCombo.Items.Clear();
            FleetHostFilterCombo.Items.Add(new ComboBoxItem { Content = "主機:全部", Tag = "all" });
            foreach (var h in _allRows.Select(r => r.HostTag).Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(x => x))
                FleetHostFilterCombo.Items.Add(new ComboBoxItem { Content = h, Tag = h });
            var hi = 0;
            for (int i = 0; i < FleetHostFilterCombo.Items.Count; i++)
                if (FleetHostFilterCombo.Items[i] is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), curHost, StringComparison.OrdinalIgnoreCase)) { hi = i; break; }
            FleetHostFilterCombo.SelectedIndex = hi;

            var curGrp = (FleetGroupFilterCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all";
            FleetGroupFilterCombo.Items.Clear();
            FleetGroupFilterCombo.Items.Add(new ComboBoxItem { Content = "分組:全部", Tag = "all" });
            foreach (var g in _allRows.Select(r => r.GroupTag).Where(s => !string.IsNullOrWhiteSpace(s)).Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(x => x))
                FleetGroupFilterCombo.Items.Add(new ComboBoxItem { Content = $"#{g}", Tag = g });
            var gi = 0;
            for (int i = 0; i < FleetGroupFilterCombo.Items.Count; i++)
                if (FleetGroupFilterCombo.Items[i] is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), curGrp, StringComparison.OrdinalIgnoreCase)) { gi = i; break; }
            FleetGroupFilterCombo.SelectedIndex = gi;
        }
        finally { _hydratingFilters = false; }
    }

    private void ApplyFleetFilter()
    {
        var q = (FleetSearchBox?.Text ?? "").Trim();
        var clsTag = (FleetClassFilterCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all";
        var hostTag = (FleetHostFilterCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all";
        var grpTag = (FleetGroupFilterCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all";
        var stTag = (FleetStatusFilterCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all";
        var filtered = _allRows.Where(r =>
        {
            if (clsTag != "all" && !string.Equals(r.ClassName, clsTag, StringComparison.OrdinalIgnoreCase)) return false;
            if (!string.IsNullOrEmpty(_activeSpotBucketFilter) && !string.Equals(r.SpotBucketName, _activeSpotBucketFilter, StringComparison.OrdinalIgnoreCase)) return false;
            if (hostTag != "all" && !string.Equals(r.HostTag, hostTag, StringComparison.OrdinalIgnoreCase)) return false;
            if (grpTag != "all" && !string.Equals(r.GroupTag, grpTag, StringComparison.OrdinalIgnoreCase)) return false;
            if (stTag == "hunting" && r.Telemetry.CharSpot?.Stage is not ("hunting" or "fallback-active")) return false;
            if (stTag == "moving" && r.Telemetry.CharSpot?.Stage is not ("moving" or "returning" or "waiting-return" or "boot-wait" or "boot-deploying" or "town-recover" or "reviving")) return false;
            if (stTag == "backup" && r.Telemetry.CharSpot?.ActiveSlot != "backup") return false;
            if (stTag == "pvp" && (r.Telemetry.CharSpot?.PvpHits1h ?? 0) <= 0) return false;
            if (stTag == "assigned" && !r.IsAssigned) return false;
            if (stTag == "unassigned" && r.IsAssigned) return false;
            if (stTag == "issue" && !r.IsIssue) return false;
            if (!string.IsNullOrEmpty(q))
            {
                var hay = $"{r.CharHost} {r.ClassName} {r.CurrentLoc} {r.PrimarySummary} {r.BackupSummary} {r.MetaTag} {r.StatusLabel}";
                if (!hay.Contains(q, StringComparison.OrdinalIgnoreCase)) return false;
            }
            return true;
        }).ToList();
        FleetGrid.ItemsSource = filtered;
        SyncFleetHeaderCheck();
    }

    private void FleetFilter_Changed(object sender, EventArgs e)
    {
        if (!_hydratingFilters && IsLoaded) ApplyFleetFilter();
    }

    private List<CharSpotMgrRow> GetFleetRows() => (FleetGrid.ItemsSource as IEnumerable<CharSpotMgrRow>)?.ToList() ?? new List<CharSpotMgrRow>();
    private string[] GetCheckedRowKeys() => _allRows.Where(r => r.IsSelected && !string.IsNullOrWhiteSpace(r.CharKey)).Select(r => r.CharKey).ToArray();

    private void SyncFleetHeaderCheck()
    {
        var totalChecked = _allRows.Count(r => r.IsSelected);
        if (FleetSelCountText != null)
            FleetSelCountText.Text = totalChecked > 0 ? $"🎯 已勾選 {totalChecked} / {_allRows.Count} 隻" : $"未勾選（操作沿用主頁範圍）";
        if (FleetHeaderCheckAll == null) return;
        var rows = GetFleetRows();
        if (rows.Count == 0) FleetHeaderCheckAll.IsChecked = false;
        else if (rows.All(r => r.IsSelected)) FleetHeaderCheckAll.IsChecked = true;
        else if (rows.Any(r => r.IsSelected)) FleetHeaderCheckAll.IsChecked = null;
        else FleetHeaderCheckAll.IsChecked = false;
    }

    private void FleetHeaderCheckAll_Click(object sender, RoutedEventArgs e)
    {
        var want = FleetHeaderCheckAll?.IsChecked == true;
        foreach (var r in GetFleetRows()) r.IsSelected = want;
        SyncFleetHeaderCheck();
        FooterStatusText.Text = want ? $"☑ 已全選目前顯示的 {GetFleetRows().Count} 位角色" : "☐ 已取消目前顯示角色的勾選";
    }

    private void SelectAllRows_Click(object sender, RoutedEventArgs e)
    {
        foreach (var r in GetFleetRows()) r.IsSelected = true;
        SyncFleetHeaderCheck();
        FooterStatusText.Text = $"☑ 已全選目前顯示的 {GetFleetRows().Count} 位角色（總計已勾選 {GetCheckedRowKeys().Length} 隻）";
    }

    private void SelectUnassigned_Click(object sender, RoutedEventArgs e)
    {
        int cnt = 0;
        foreach (var r in _allRows) { r.IsSelected = !r.IsAssigned; if (r.IsSelected) cnt++; }
        SyncFleetHeaderCheck();
        FooterStatusText.Text = $"❓ 已一鍵勾選 {cnt} 位尚未設點的角色";
    }

    private void SelectIssues_Click(object sender, RoutedEventArgs e)
    {
        int cnt = 0;
        foreach (var r in _allRows) { r.IsSelected = r.IsIssue; if (r.IsSelected) cnt++; }
        SyncFleetHeaderCheck();
        FooterStatusText.Text = $"⚠ 已一鍵勾選 {cnt} 位異常／受阻／暫停中的角色";
    }

    private void InvertRows_Click(object sender, RoutedEventArgs e)
    {
        foreach (var r in GetFleetRows()) r.IsSelected = !r.IsSelected;
        SyncFleetHeaderCheck();
        FooterStatusText.Text = $"🔄 已反選目前顯示角色（總計已勾選 {GetCheckedRowKeys().Length} 隻）";
    }

    private void ClearRows_Click(object sender, RoutedEventArgs e)
    {
        foreach (var r in _allRows) r.IsSelected = false;
        SyncFleetHeaderCheck();
        FooterStatusText.Text = "☐ 已取消全部勾選";
    }

    private void ImportMainSel_Click(object sender, RoutedEventArgs e)
    {
        int cnt = 0;
        foreach (var r in _allRows)
        {
            var hit = _mainInitialKeys.Contains(r.CharKey);
            r.IsSelected = hit;
            if (hit) cnt++;
        }
        SyncFleetHeaderCheck();
        FooterStatusText.Text = $"📌 已帶入主頁勾選名單（命中 {cnt} 位角色）";
    }

    private static T? FindAncestor<T>(DependencyObject? d) where T : DependencyObject
    {
        while (d != null)
        {
            if (d is T match) return match;
            d = (d is Visual || d is System.Windows.Media.Media3D.Visual3D) ? VisualTreeHelper.GetParent(d) : LogicalTreeHelper.GetParent(d);
        }
        return null;
    }

    private void FleetGrid_PreviewMouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        var src = e.OriginalSource as DependencyObject;
        if (FindAncestor<ButtonBase>(src) != null && FindAncestor<CheckBox>(src) == null) return;
        var rowEl = FindAncestor<DataGridRow>(src);
        if (rowEl?.Item is not CharSpotMgrRow row) return;
        var mods = Keyboard.Modifiers;
        var isChk = FindAncestor<CheckBox>(src) != null;
        if (mods == ModifierKeys.Shift && !string.IsNullOrEmpty(_lastAnchorKey))
        {
            var vis = GetFleetRows();
            var i1 = vis.FindIndex(x => string.Equals(x.CharKey, _lastAnchorKey, StringComparison.OrdinalIgnoreCase));
            var i2 = vis.FindIndex(x => string.Equals(x.CharKey, row.CharKey, StringComparison.OrdinalIgnoreCase));
            if (i1 >= 0 && i2 >= 0)
            {
                e.Handled = true;
                var want = !row.IsSelected || isChk;
                for (int i = Math.Min(i1, i2); i <= Math.Max(i1, i2); i++) vis[i].IsSelected = want;
                _lastAnchorKey = row.CharKey;
                SyncFleetHeaderCheck();
                return;
            }
        }
        if (!isChk && mods == ModifierKeys.Control)
        {
            e.Handled = true;
            row.IsSelected = !row.IsSelected;
            _lastAnchorKey = row.CharKey;
            SyncFleetHeaderCheck();
            return;
        }
        if (isChk) _lastAnchorKey = row.CharKey;
    }

    private void FleetGrid_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (Keyboard.Modifiers == ModifierKeys.None && e.Key == Key.Space && FleetGrid.SelectedItem is CharSpotMgrRow r)
        {
            e.Handled = true;
            r.IsSelected = !r.IsSelected;
            _lastAnchorKey = r.CharKey;
            SyncFleetHeaderCheck();
        }
    }

    private void Window_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape)
        {
            e.Handled = true;
            Close();
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.F)
        {
            e.Handled = true;
            FleetSearchBox.Focus();
            FleetSearchBox.SelectAll();
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.A && Keyboard.FocusedElement is not TextBoxBase)
        {
            e.Handled = true;
            SelectAllRows_Click(sender, new RoutedEventArgs());
        }
    }

    private async void BatchUpdateFields_Click(object sender, RoutedEventArgs e) => await RunActionAsync("批量更新欄位", async () =>
    {
        var fields = new Dictionary<string, object?>();
        var autoTag = (BatchAutoFieldCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        if (!string.IsNullOrEmpty(autoTag))
            fields["autoMode"] = autoTag;
        var grpTxt = (BatchGroupBox.Text ?? "").Trim();
        if (!string.IsNullOrEmpty(grpTxt))
            fields["groupTag"] = grpTxt == "-" ? "" : grpTxt;
        var presetTag = (BatchPresetCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "__unchanged__";
        if (presetTag != "__unchanged__")
            fields["nativeAutoPreset"] = presetTag;
        var onLimTag = (BatchOnLimitCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        if (!string.IsNullOrEmpty(onLimTag))
            fields["onLimitAction"] = onLimTag;
        var pvpSwTag = (BatchPvpSwitchCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        if (pvpSwTag == "on") fields["switchBackupOnPvpTown"] = true;
        else if (pvpSwTag == "off") fields["switchBackupOnPvpTown"] = false;
        var dmTag = (BatchDriftModeCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        if (!string.IsNullOrEmpty(dmTag))
        {
            fields["driftMode"] = dmTag;
            if (dmTag is "free-map" or "guard-free" or "once") fields["driftRadius"] = 0;
            else if (dmTag == "anchor") fields["patrolRadius"] = 0;
        }
        if (int.TryParse((BatchDriftBox?.Text ?? "").Trim(), out var dr))
            fields["driftRadius"] = dr <= 0 ? 0 : Math.Clamp(dr, 6, 300);
        if (int.TryParse((BatchMaxRetBox?.Text ?? "").Trim(), out var mr))
            fields["maxReturns"] = Math.Clamp(mr, 0, 50);
        var schedTag = (BatchSchedCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        if (schedTag == "on") fields["scheduleEnabled"] = true;
        else if (schedTag == "off") fields["scheduleEnabled"] = false;
        var hoursTxt = (BatchSchedHoursBox.Text ?? "").Trim();
        if (!string.IsNullOrEmpty(hoursTxt))
            fields["activeHours"] = hoursTxt;

        if (fields.Count == 0)
        {
            FooterStatusText.Text = "⚠ 請先填寫或選擇至少一個要批量套用的欄位（AUTO模式／分組／預設／上限／偏離／排程）";
            return;
        }
        var req = new Dictionary<string, object?> { ["op"] = "update-fields", ["fields"] = fields };
        var keys = GetCheckedRowKeys();
        if (keys.Length > 0) req["targets"] = keys;
        var ns = await _onBatchAsync(req);
        if (!_closed && ns != null)
        {
            HydrateState(ns, false);
            FooterStatusText.Text = $"🛠 已批量套用 {fields.Count} 項欄位（保留各角色原地圖與座標）";
        }
    });

    private void DistAddSpot_Click(object sender, RoutedEventArgs e)
    {
        if (BatchSpotCombo.SelectedItem is not SpotCatalogChoice ch)
        {
            FooterStatusText.Text = "⚠ 請先在上方下拉選單選擇一個地點再按「＋ 加分流」";
            return;
        }
        if (_distQueue.Count >= 12) { FooterStatusText.Text = "⚠ 分流佇列最多 12 個地點"; return; }
        _distQueue.Add(ch);
        RenderDistQueue();
        FooterStatusText.Text = $"🎲 已加入分流地點「{ch.Dest.SpotName}」（目前共 {_distQueue.Count} 個點）";
    }

    private void DistLoadCustom_Click(object sender, RoutedEventArgs e)
    {
        var customs = _catalog.Where(c => c.Key.StartsWith("cu:", StringComparison.OrdinalIgnoreCase)).Take(12).ToList();
        if (customs.Count == 0)
        {
            FooterStatusText.Text = "⚠ 尚未收藏全域常用練功點（可於練功點分頁按「⭐ 存常用」）";
            return;
        }
        _distQueue.Clear();
        _distQueue.AddRange(customs);
        RenderDistQueue();
        FooterStatusText.Text = $"⭐ 已將 {customs.Count} 個常用練功點帶入分流佇列";
    }

    private void DistClear_Click(object sender, RoutedEventArgs e)
    {
        _distQueue.Clear();
        RenderDistQueue();
        FooterStatusText.Text = "已清空多點分流佇列";
    }

    private async Task RunDistributeAsync(bool dispatchAfter)
    {
        if (_distQueue.Count == 0) { MessageBox.Show("請先加入至少 1 個地點到多點分流佇列。", "提示"); return; }
        var slot = (BatchSlotCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "primary";
        var auto = (BatchAutoCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "game";
        var spread = int.TryParse((BatchSpreadCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var sr) ? sr : 2;
        var spots = _distQueue.Select(ch => new CharSpotDest
        {
            SpotName = ch.Dest.SpotName, MapId = ch.Dest.MapId, MapName = ch.Dest.MapName,
            X = ch.Dest.X, Y = ch.Dest.Y, TeleportId = ch.Dest.TeleportId, ToiFloor = ch.Dest.ToiFloor,
            AutoMode = auto,
            PatrolRadius = ch.Dest.PatrolRadius,
            ArriveRadius = ch.Dest.ArriveRadius > 0 ? ch.Dest.ArriveRadius : 2,
            TightPack = spread == 0 || ch.Dest.TightPack,
            NativeAutoPreset = ch.Dest.NativeAutoPreset,
            NativeAutoConfig = ch.Dest.NativeAutoConfig.HasValue && ch.Dest.NativeAutoConfig.Value.ValueKind == JsonValueKind.Object
                ? ch.Dest.NativeAutoConfig.Value.Clone()
                : null
        }).ToList();
        var keys = GetCheckedRowKeys();
        var req = new Dictionary<string, object?>
        {
            ["op"] = "distribute-spots",
            ["slot"] = slot,
            ["spots"] = spots,
            ["autoSpreadRadius"] = spread,
            ["dispatchAfter"] = dispatchAfter
        };
        if (keys.Length > 0) req["targets"] = keys;
        var ns = await _onBatchAsync(req);
        if (!_closed && ns != null)
        {
            HydrateState(ns, false);
            FooterStatusText.Text = dispatchAfter
                ? $"🚀 已將角色平均分流至 {spots.Count} 個練功點並立即錯峰出發！"
                : (spread == 0
                    ? $"🎲 已將角色平均分流至 {spots.Count} 個練功點（散0緊密靠攏設定座標）"
                    : $"🎲 已將角色平均分流至 {spots.Count} 個練功點（同點自動防疊散開 {spread} 格）");
        }
    }

    private async void DistApply_Click(object sender, RoutedEventArgs e) => await RunActionAsync("多點分流指派", () => RunDistributeAsync(false));
    private async void DistApplyGo_Click(object sender, RoutedEventArgs e) => await RunActionAsync("多點分流並出發", () => RunDistributeAsync(true));

    private async void BatchSwapBackup_Click(object sender, RoutedEventArgs e) => await RunActionAsync("互換主備用點", async () =>
    {
        var keys = GetCheckedRowKeys();
        var req = new Dictionary<string, object?> { ["op"] = "swap-backup" };
        if (keys.Length > 0) req["targets"] = keys;
        var ns = await _onBatchAsync(req);
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = "⇄ 已互換勾選角色的主練功點與備用點"; }
    });

    private async void BatchSwitchBackupGo_Click(object sender, RoutedEventArgs e) => await RunActionAsync("切往備用點出發", async () =>
    {
        var keys = GetCheckedRowKeys();
        var req = new Dictionary<string, object?> { ["op"] = "switch-slot", ["slot"] = "backup", ["dispatchAfter"] = true };
        if (keys.Length > 0) req["targets"] = keys;
        var ns = await _onBatchAsync(req);
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = "🔀 已將勾選角色切往備用點並立即出發"; }
    });

    private async void BatchCaptureBackup_Click(object sender, RoutedEventArgs e) => await RunActionAsync("鎖定現位為備用點", async () =>
    {
        var keys = GetCheckedRowKeys();
        var req = new Dictionary<string, object?> { ["op"] = "capture-current", ["slot"] = "backup" };
        if (keys.Length > 0) req["targets"] = keys;
        var ns = await _onBatchAsync(req);
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = "📌 已將勾選角色目前座標鎖定為備用練功點"; }
    });

    private async void BatchClearSpots_Click(object sender, RoutedEventArgs e) => await RunActionAsync("清除專屬練功點", async () =>
    {
        var keys = GetCheckedRowKeys();
        var desc = keys.Length > 0 ? $"已勾選的 {keys.Length} 隻角色" : "目前主畫面作用範圍內的角色";
        if (MessageBox.Show($"確定要清除「{desc}」的專屬練功點設定嗎？", "確認清除", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return;
        var req = new Dictionary<string, object?> { ["op"] = "clear" };
        if (keys.Length > 0) req["targets"] = keys;
        var ns = await _onBatchAsync(req);
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = "🗑 已清除目標角色的專屬練功點設定"; }
    });

    private async void FleetGrid_MouseDoubleClick(object sender, MouseButtonEventArgs e) => await RunActionAsync("編輯角色練功點", async () =>
    {
        if (FindAncestor<ButtonBase>(e.OriginalSource as DependencyObject) != null) return;
        if (FleetGrid.SelectedItem is CharSpotMgrRow r)
        {
            var ns = await _onEditCharAsync(r.Telemetry);
            if (!_closed && ns != null) HydrateState(ns, false);
        }
    });

    private CharSpotMgrRow? GetContextRow() => FleetGrid.SelectedItem as CharSpotMgrRow;

    private async void CtxEdit_Click(object sender, RoutedEventArgs e) => await RunActionAsync("編輯角色練功點", async () =>
    {
        var r = GetContextRow(); if (r == null) return;
        var ns = await _onEditCharAsync(r.Telemetry);
        if (!_closed && ns != null) HydrateState(ns, false);
    });

    private async void CtxEditPrimaryAuto_Click(object sender, RoutedEventArgs e) => await RunActionAsync("編輯主點專屬AUTO", () => EditRowSpotAutoAsync("primary"));
    private async void CtxEditBackupAuto_Click(object sender, RoutedEventArgs e) => await RunActionAsync("編輯備用點專屬AUTO", () => EditRowSpotAutoAsync("backup"));

    private async Task EditRowSpotAutoAsync(string slot)
    {
        var r = GetContextRow(); if (r == null || _onEditSpotAuto == null) return;
        CharSpotProfile? prof = null;
        _state.Spots?.TryGetValue(r.CharKey, out prof);
        var dest = slot == "backup" ? prof?.Backup : prof?.Primary;
        if (dest == null)
        {
            MessageBox.Show(slot == "backup" ? "此角色尚未設定備用練功點，請先設定備用點。" : "此角色尚未設定主練功點，請先設定主點。", "提示");
            return;
        }
        var slotName = slot == "backup" ? "備用點" : "主點";
        var res = _onEditSpotAuto($"{slotName}：{dest.SpotName}（{r.CharHost}）", dest.NativeAutoConfig, r.Telemetry.TabId);
        if (!res.Accepted) return;
        var fields = new Dictionary<string, object?> { ["nativeAutoConfig"] = res.Cleared ? null : (object?)res.Patch };
        var ns = await _onBatchAsync(new Dictionary<string, object?> { ["op"] = "update-fields", ["slot"] = slot, ["targets"] = new[] { r.CharKey }, ["fields"] = fields });
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = res.Cleared ? $"🗑 已清除「{r.CharHost}」{slotName}專屬 AUTO" : $"⚙ 已更新「{r.CharHost}」{slotName}專屬 AUTO"; }
    }

    private async void BatchEditSpotAuto_Click(object sender, RoutedEventArgs e) => await RunActionAsync("批量設定專屬AUTO", async () =>
    {
        if (_onEditSpotAuto == null) return;
        var keys = GetCheckedRowKeys();
        var slot = (BatchSlotCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "primary";
        var slotName = slot == "backup" ? "備用點" : "主點";
        var scopeLbl = keys.Length > 0 ? $"已勾選 {keys.Length} 隻角色" : "作用範圍角色";
        JsonElement? initCfg = null;
        string? firstTabId = null;
        if (keys.Length > 0)
        {
            var first = _allRows.FirstOrDefault(x => string.Equals(x.CharKey, keys[0], StringComparison.OrdinalIgnoreCase));
            firstTabId = first?.Telemetry.TabId;
            if (_state.Spots != null && _state.Spots.TryGetValue(keys[0], out var fp))
                initCfg = slot == "backup" ? fp.Backup?.NativeAutoConfig : fp.Primary?.NativeAutoConfig;
        }
        var res = _onEditSpotAuto($"批量設定【{slotName}】專屬 AUTO（{scopeLbl}）", initCfg, firstTabId);
        if (!res.Accepted) return;
        var fields = new Dictionary<string, object?> { ["nativeAutoConfig"] = res.Cleared ? null : (object?)res.Patch };
        var req = new Dictionary<string, object?> { ["op"] = "update-fields", ["slot"] = slot, ["fields"] = fields };
        if (keys.Length > 0) req["targets"] = keys;
        var ns = await _onBatchAsync(req);
        if (!_closed && ns != null)
        {
            HydrateState(ns, false);
            FooterStatusText.Text = res.Cleared
                ? $"🗑 已清除 {scopeLbl} 的{slotName}專屬 AUTO"
                : $"⚙ 已將專屬 AUTO 批次套用至 {scopeLbl} 的{slotName}（保留各自座標）";
        }
    });

    private async void CtxGo_Click(object sender, RoutedEventArgs e) => await RunActionAsync("派發前往練功點", async () =>
    {
        var r = GetContextRow(); if (r == null) return;
        var ns = await _onDispatchAsync(new Dictionary<string, object?> { ["targets"] = new[] { r.CharKey }, ["scope"] = "targets", ["includeDisabled"] = true });
        if (!_closed && ns != null) HydrateState(ns, false);
    });

    private async void CtxSwitchBackupGo_Click(object sender, RoutedEventArgs e) => await RunActionAsync("單角切備用點出發", async () =>
    {
        var r = GetContextRow(); if (r == null) return;
        var ns = await _onBatchAsync(new Dictionary<string, object?> { ["op"] = "switch-slot", ["slot"] = "backup", ["targets"] = new[] { r.CharKey }, ["dispatchAfter"] = true });
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = $"🔀 已將「{r.CharHost}」切往備用點出發"; }
    });

    private async void CtxSwapBackup_Click(object sender, RoutedEventArgs e) => await RunActionAsync("單角互換主備用點", async () =>
    {
        var r = GetContextRow(); if (r == null) return;
        var ns = await _onBatchAsync(new Dictionary<string, object?> { ["op"] = "swap-backup", ["targets"] = new[] { r.CharKey } });
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = $"⇄ 已互換「{r.CharHost}」主／備用點"; }
    });

    private async void CtxLockPrimary_Click(object sender, RoutedEventArgs e) => await RunActionAsync("鎖定現位為主點", async () =>
    {
        var r = GetContextRow(); if (r == null) return;
        var ns = await _onBatchAsync(new Dictionary<string, object?> { ["op"] = "capture-current", ["slot"] = "primary", ["targets"] = new[] { r.CharKey } });
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = $"📌 已鎖定「{r.CharHost}」現位為主練功點"; }
    });

    private async void CtxLockBackup_Click(object sender, RoutedEventArgs e) => await RunActionAsync("鎖定現位為備用點", async () =>
    {
        var r = GetContextRow(); if (r == null) return;
        var ns = await _onBatchAsync(new Dictionary<string, object?> { ["op"] = "capture-current", ["slot"] = "backup", ["targets"] = new[] { r.CharKey } });
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = $"📌 已鎖定「{r.CharHost}」現位為備用點"; }
    });

    private async void CtxCopyToChecked_Click(object sender, RoutedEventArgs e) => await RunActionAsync("複製設定至勾選角色", async () =>
    {
        var r = GetContextRow(); if (r == null) return;
        var keys = GetCheckedRowKeys().Where(k => !string.Equals(k, r.CharKey, StringComparison.OrdinalIgnoreCase)).ToArray();
        if (keys.Length == 0) { FooterStatusText.Text = "⚠ 請先勾選至少 1 位其他目標角色"; return; }
        var spread = int.TryParse((BatchSpreadCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var sr) ? sr : 2;
        var ns = await _onBatchAsync(new Dictionary<string, object?>
        {
            ["op"] = "copy-from", ["sourceCharKey"] = r.CharKey, ["targets"] = keys,
            ["copyPrimary"] = true, ["copyBackup"] = true, ["copyGuard"] = true, ["copySchedule"] = true, ["copyGroupTag"] = true,
            ["autoSpreadRadius"] = spread
        });
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = $"📋 已將「{r.CharHost}」練功點設定複製至 {keys.Length} 位已勾選角色"; }
    });

    private async void CtxClear_Click(object sender, RoutedEventArgs e) => await RunActionAsync("清除單角練功點", async () =>
    {
        var r = GetContextRow(); if (r == null) return;
        if (MessageBox.Show($"確定清除「{r.CharHost}」的專屬練功點？", "確認", MessageBoxButton.YesNo) != MessageBoxResult.Yes) return;
        var ns = await _onBatchAsync(new Dictionary<string, object?> { ["op"] = "clear", ["targets"] = new[] { r.CharKey } });
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = $"🗑 已清除「{r.CharHost}」練功點"; }
    });

    private async void BatchCopyFrom_Click(object sender, RoutedEventArgs e) => await RunActionAsync("從來源複製練功點", async () =>
    {
        if (CopySrcCharCombo.SelectedItem is not CopySrcItem src)
        {
            FooterStatusText.Text = "⚠ 請先選擇一位已設點的角色作為複製範本來源";
            return;
        }
        var spread = int.TryParse((BatchSpreadCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var sr) ? sr : 2;
        var req = new Dictionary<string, object?>
        {
            ["op"] = "copy-from",
            ["sourceCharKey"] = src.CharKey,
            ["copyPrimary"] = true,
            ["copyBackup"] = true,
            ["copyGuard"] = true,
            ["copySchedule"] = true,
            ["copyGroupTag"] = true,
            ["autoSpreadRadius"] = spread
        };
        var keys = GetCheckedRowKeys();
        if (keys.Length > 0) req["targets"] = keys;
        var ns = await _onBatchAsync(req);
        if (!_closed && ns != null)
        {
            HydrateState(ns, false);
            FooterStatusText.Text = $"📋 已將來源角色練功點設定複製至目標角色（散點半徑 {spread} 格）";
        }
    });

    private async void SaveCfg_Click(object sender, RoutedEventArgs e) => await RunActionAsync("儲存全域自動練功設定", async () =>
    {
        var ns = await _onSaveCfgAsync(new Dictionary<string, object?>
        {
            ["guardEnabled"] = CfgGuardChk.IsChecked == true,
            ["autoStartOnBoot"] = CfgAutoBootChk.IsChecked == true,
            ["bootDelaySec"] = int.TryParse(CfgBootDelayBox.Text.Trim(), out var bd) ? Math.Clamp(bd, 2, 60) : 4,
            ["townReturnDelaySec"] = int.TryParse(CfgTownDelayBox.Text.Trim(), out var td) ? Math.Clamp(td, 3, 120) : 6,
            ["defaultDriftMode"] = (CfgDriftModeCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "leash",
            ["defaultDriftRadius"] = int.TryParse(CfgDriftBox.Text.Trim(), out var dr) ? (dr <= 0 ? 0 : Math.Clamp(dr, 6, 300)) : 28,
            ["defaultMaxReturns"] = int.TryParse(CfgMaxRetBox.Text.Trim(), out var mr) ? Math.Clamp(mr, 0, 50) : 3,
            ["returnWindowMin"] = int.TryParse(CfgWinBox.Text.Trim(), out var wn) ? Math.Clamp(wn, 0, 720) : 60,
            ["defaultRetryDelaySec"] = int.TryParse(CfgDelayBox.Text.Trim(), out var dl) ? Math.Clamp(dl, 2, 120) : 8,
            ["maxConsecutiveFails"] = int.TryParse(CfgMaxFailsBox.Text.Trim(), out var mf) ? Math.Clamp(mf, 2, 20) : 5,
            ["autoEnsureAutoOn"] = CfgEnsureChk.IsChecked == true,
            ["skipPk"] = CfgSkipPkChk.IsChecked == true,
            ["autoRevive"] = CfgReviveChk.IsChecked == true
        });
        if (!_closed && ns != null) { HydrateState(ns, true); FooterStatusText.Text = "✅ 已儲存全域自動練功設定（跨四主機同步）"; }
    });

    private async Task RunBatchAssignAsync(bool dispatchAfter)
    {
        if (BatchSpotCombo.SelectedItem is not SpotCatalogChoice ch) { MessageBox.Show("請先選擇要批次指派的目的地。", "提示"); return; }
        var slot = (BatchSlotCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "primary";
        var auto = (BatchAutoCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "game";
        var spread = int.TryParse((BatchSpreadCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var sr) ? sr : 2;
        var spotObj = new CharSpotDest
        {
            SpotName = ch.Dest.SpotName, MapId = ch.Dest.MapId, MapName = ch.Dest.MapName,
            X = ch.Dest.X, Y = ch.Dest.Y, TeleportId = ch.Dest.TeleportId, ToiFloor = ch.Dest.ToiFloor,
            AutoMode = auto,
            PatrolRadius = ch.Dest.PatrolRadius,
            ArriveRadius = ch.Dest.ArriveRadius > 0 ? ch.Dest.ArriveRadius : 2,
            TightPack = spread == 0 || ch.Dest.TightPack,
            NativeAutoPreset = ch.Dest.NativeAutoPreset,
            NativeAutoConfig = ch.Dest.NativeAutoConfig.HasValue && ch.Dest.NativeAutoConfig.Value.ValueKind == JsonValueKind.Object
                ? ch.Dest.NativeAutoConfig.Value.Clone()
                : null
        };
        var checkedKeys = GetCheckedRowKeys();
        var req = new Dictionary<string, object?>
        {
            ["op"] = "assign-spot",
            ["slot"] = slot,
            ["spot"] = spotObj,
            ["autoSpreadRadius"] = spread,
            ["dispatchAfter"] = dispatchAfter
        };
        if (checkedKeys.Length > 0) req["targets"] = checkedKeys;
        var ns = await _onBatchAsync(req);
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = dispatchAfter ? "✅ 已完成批次指派並各自錯峰出發" : "✅ 已完成批次指派"; }
    }

    private async void BatchAssign_Click(object sender, RoutedEventArgs e) => await RunActionAsync("批次指派練功點", () => RunBatchAssignAsync(false));
    private async void BatchAssignGo_Click(object sender, RoutedEventArgs e) => await RunActionAsync("批次指派並出發", () => RunBatchAssignAsync(true));

    private async void ControlSelected_Click(object sender, RoutedEventArgs e) => await RunActionAsync("更新練功狀態", async () =>
    {
        if (sender is not Button { Tag: string op }) return;
        var keys = GetCheckedRowKeys();
        var req = new Dictionary<string, object?> { ["op"] = op, ["dispatchAfter"] = op == "start-auto-hunt" };
        if (keys.Length > 0) req["targets"] = keys;
        FooterStatusText.Text = "正在更新練功狀態…";
        var ns = await _onBatchAsync(req);
        if (_closed) return;
        if (ns == null) { FooterStatusText.Text = "無法更新，請檢查角色範圍或本機服務連線。"; return; }
        RefreshLive(ns);
        if (op == "start-auto-hunt" && ns.Config != null) CfgGuardChk.IsChecked = ns.Config.GuardEnabled;
    });

    private async void CtxEditCoords_Click(object sender, RoutedEventArgs e) => await RunActionAsync("更新角色座標", async () =>
    {
        if (FleetGrid.SelectedItem is not CharSpotMgrRow r) return;
        var cs = r.Telemetry.CharSpot;
        var dlg = new SpotCoordEditorWindow(
            Fmt.CleanCharName(r.Telemetry.CharName),
            cs?.MapId ?? r.Telemetry.MapId,
            cs?.X ?? r.Telemetry.X,
            cs?.Y ?? r.Telemetry.Y,
            _getChars(),
            cs?.PatrolRadius ?? 16, 2, cs?.DriftRadius ?? 28, 0, showApplyGoButton: true) { Owner = this };
        if (dlg.ShowDialog() != true || !dlg.Result.Accepted) return;
        var ns = await _onBatchAsync(new Dictionary<string, object?>
        {
            ["op"] = "adjust-coords",
            ["mode"] = "set",
            ["slot"] = "active",
            ["targets"] = new[] { r.CharKey },
            ["mapId"] = dlg.Result.MapId,
            ["x"] = dlg.Result.X,
            ["y"] = dlg.Result.Y,
            ["clearXY"] = dlg.Result.ClearXY,
            ["autoSpreadRadius"] = 0,
            ["dispatchAfter"] = dlg.Result.DispatchAfter
        });
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = $"🎯 已更新「{Fmt.CleanCharName(r.Telemetry.CharName)}」座標！"; }
    });

    private async void BatchAdjustCoords_Click(object sender, RoutedEventArgs e) => await RunActionAsync("批次更新座標", async () =>
    {
        var keys = GetCheckedRowKeys();
        var first = (keys.Length > 0 ? _allRows.FirstOrDefault(r => keys.Contains(r.CharKey)) : _allRows.FirstOrDefault())?.Telemetry;
        var cs = first?.CharSpot;
        var scopeLbl = keys.Length > 0 ? $"已勾選 {keys.Length} 隻" : "目標範圍角色";
        var dlg = new SpotCoordEditorWindow(
            $"批次座標（{scopeLbl}）",
            cs?.MapId ?? first?.MapId,
            cs?.X ?? first?.X,
            cs?.Y ?? first?.Y,
            _getChars(),
            cs?.PatrolRadius ?? 16, 2, cs?.DriftRadius ?? 28, 2, showApplyGoButton: true) { Owner = this };
        if (dlg.ShowDialog() != true || !dlg.Result.Accepted) return;
        var req = new Dictionary<string, object?>
        {
            ["op"] = "adjust-coords",
            ["mode"] = "set",
            ["slot"] = "active",
            ["mapId"] = dlg.Result.MapId,
            ["x"] = dlg.Result.X,
            ["y"] = dlg.Result.Y,
            ["clearXY"] = dlg.Result.ClearXY,
            ["autoSpreadRadius"] = dlg.Result.SpreadRadius,
            ["dispatchAfter"] = dlg.Result.DispatchAfter
        };
        if (keys.Length > 0) req["targets"] = keys;
        var ns = await _onBatchAsync(req);
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = $"🎯 已批次更新「{scopeLbl}」座標（散點 {dlg.Result.SpreadRadius} 格）！"; }
    });

    private async void BatchHealIssues_Click(object sender, RoutedEventArgs e) => await RunActionAsync("修復異常角色", async () =>
    {
        var keys = GetCheckedRowKeys();
        var req = new Dictionary<string, object?> { ["op"] = "heal-issues", ["switchBlockedToBackup"] = true, ["dispatchAfter"] = true };
        if (keys.Length > 0) req["targets"] = keys;
        var ns = await _onBatchAsync(req);
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = "🩺 已修復異常／受阻／休息中角色並重新出發！"; }
    });

    private async void BatchRebalance_Click(object sender, RoutedEventArgs e) => await RunActionAsync("智慧均衡重配", async () =>
    {
        if (MessageBox.Show("確定要執行⚡智慧均衡重配嗎？\n將自動避開高危／避險冷卻點，並依練功點清單的職業適性與人數上限平衡分配。", "智慧均衡重配", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;
        var keys = GetCheckedRowKeys();
        var req = new Dictionary<string, object?> { ["op"] = "rebalance-spots", ["dispatchAfter"] = true };
        if (keys.Length > 0) req["targets"] = keys;
        var ns = await _onBatchAsync(req);
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = "⚡ 已依職業適性、人數上限與安全度完成智慧均衡重配並出發！"; }
    });

    private async void BatchMigrateLowYield_Click(object sender, RoutedEventArgs e) => await RunActionAsync("遷移低產角色", async () =>
    {
        var keys = GetCheckedRowKeys();
        var req = new Dictionary<string, object?> { ["op"] = "migrate-low-yield", ["thresholdPct"] = 65, ["dispatchAfter"] = true };
        if (keys.Length > 0) req["targets"] = keys;
        var ns = await _onBatchAsync(req);
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = "📈 已將低產掛機角色遷移至有空位的高評級練功點並出發！"; }
    });

    private async void CtxPartySameSpot_Click(object sender, RoutedEventArgs e) => await RunActionAsync("同點全員組隊", async () =>
    {
        if (FleetGrid.SelectedItem is not CharSpotMgrRow r || string.IsNullOrWhiteSpace(r.SpotBucketName)) return;
        var same = _allRows.Where(x => string.Equals(x.SpotBucketName, r.SpotBucketName, StringComparison.OrdinalIgnoreCase)).Select(x => x.CharKey).Where(k => !string.IsNullOrWhiteSpace(k)).ToArray();
        if (same.Length < 2) { FooterStatusText.Text = $"「{r.SpotBucketName}」目前只有 {same.Length} 隻角色，無須組隊。"; return; }
        var ns = await _onBatchAsync(new Dictionary<string, object?> { ["op"] = "party-spot", ["targets"] = same });
        if (!_closed && ns != null) { RefreshLive(ns); FooterStatusText.Text = $"🤝 已觸發「{r.SpotBucketName}」{same.Length} 隻角色自動組隊！"; }
    });

    private async void ResetAll_Click(object sender, RoutedEventArgs e) => await RunActionAsync("重置守衛狀態", async () =>
    {
        var keys = GetCheckedRowKeys();
        var req = new Dictionary<string, object?> { ["op"] = "reset-state" };
        if (keys.Length > 0) req["targets"] = keys;
        var ns = await _onBatchAsync(req);
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = "↺ 已重置守衛狀態與受阻／休息標記（將自動重新前往練功點）"; }
    });

    private async void SavePlan_Click(object sender, RoutedEventArgs e) => await RunActionAsync("儲存艦隊方案", async () =>
    {
        var nm = NewPlanNameBox.Text.Trim();
        if (string.IsNullOrEmpty(nm)) { MessageBox.Show("請輸入新方案名稱。", "提示"); return; }
        var ns = await _onPlanAsync(new Dictionary<string, object?> { ["op"] = "save", ["name"] = nm });
        if (!_closed && ns != null) { NewPlanNameBox.Text = ""; HydrateState(ns, false); FooterStatusText.Text = $"⭐ 已儲存艦隊方案「{nm}」"; }
    });

    private async void RowEdit_Click(object sender, RoutedEventArgs e) => await RunActionAsync("編輯角色練功點", async () =>
    {
        if ((sender as FrameworkElement)?.DataContext is CharSpotMgrRow r)
        {
            var ns = await _onEditCharAsync(r.Telemetry);
            if (!_closed && ns != null) HydrateState(ns, false);
        }
    });

    private async void RowGo_Click(object sender, RoutedEventArgs e) => await RunActionAsync("派發前往練功點", async () =>
    {
        if ((sender as FrameworkElement)?.DataContext is CharSpotMgrRow r)
        {
            var ns = await _onDispatchAsync(new Dictionary<string, object?> { ["targets"] = new[] { r.CharKey }, ["scope"] = "targets", ["includeDisabled"] = true });
            if (!_closed && ns != null) HydrateState(ns, false);
        }
    });

    private async void RowLock_Click(object sender, RoutedEventArgs e) => await RunActionAsync("鎖定現位為練功點", async () =>
    {
        if ((sender as FrameworkElement)?.DataContext is CharSpotMgrRow r)
        {
            var ns = await _onBatchAsync(new Dictionary<string, object?> { ["op"] = "capture-current", ["targets"] = new[] { r.CharKey } });
            if (!_closed && ns != null) HydrateState(ns, false);
        }
    });

    private async void CaptureAll_Click(object sender, RoutedEventArgs e) => await RunActionAsync("批次鎖定現位", async () =>
    {
        var ns = await _onBatchAsync(new Dictionary<string, object?> { ["op"] = "capture-current" });
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = "📌 已將作用範圍內角色現位鎖定為專屬點"; }
    });

    private async void GoMissing_Click(object sender, RoutedEventArgs e) => await RunActionAsync("補派未到位角色", async () =>
    {
        var ns = await _onDispatchAsync(new Dictionary<string, object?> { ["scope"] = "not-at-spot", ["onlyIfNotAtSpot"] = true });
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = "🧭 已對未到位角色補派出發"; }
    });

    private async void GoAll_Click(object sender, RoutedEventArgs e) => await RunActionAsync("全員各自出發", async () =>
    {
        var ns = await _onDispatchAsync(new Dictionary<string, object?> { ["scope"] = "enabled" });
        if (!_closed && ns != null) { HydrateState(ns, false); FooterStatusText.Text = "🚀 已對全體已設點角色各自出發"; }
    });

    private void ExportJson_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var json = JsonSerializer.Serialize(new { config = _state.Config, spots = _state.Spots, plans = _state.Plans }, new JsonSerializerOptions { WriteIndented = true });
            Clipboard.SetText(json);
            FooterStatusText.Text = "📤 已複製全部角色練功點與方案 JSON 至剪貼簿！";
        }
        catch (Exception ex) { MessageBox.Show("複製失敗：" + ex.Message); }
    }

    private async void ImportJson_Click(object sender, RoutedEventArgs e) => await RunActionAsync("匯入練功點 JSON", async () =>
    {
        var raw = Clipboard.ContainsText() ? Clipboard.GetText() : "";
        if (string.IsNullOrWhiteSpace(raw) || !raw.TrimStart().StartsWith("{"))
        {
            MessageBox.Show("請先將先前匯出的 JSON 複製到剪貼簿，再點擊「📥 匯入 JSON」。", "匯入提示");
            return;
        }
        if (MessageBox.Show("確定從剪貼簿匯入角色練功點與方案（合併現有設定）？", "確認匯入", MessageBoxButton.YesNo) != MessageBoxResult.Yes) return;
        var ns = await _onImportJsonAsync(raw);
        if (!_closed && ns != null) { HydrateState(ns, true); FooterStatusText.Text = "📥 已成功匯入角色練功點與方案！"; }
    });

    private void OpenSpotLibraryBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_onOpenSpotLibrary == null) return;
        var keys = GetCheckedRowKeys();
        var lbl = keys.Length > 0 ? $"總控已勾選 {keys.Length} 隻角色" : "主頁作用範圍角色";
        _onOpenSpotLibrary(this, keys.Length > 0 ? keys : null, lbl);
    }

    private void CloseBtn_Click(object sender, RoutedEventArgs e) => Close();
}
