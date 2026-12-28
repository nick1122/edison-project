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
    public string HostTag { get; init; } = "本機";
    public string GroupTag { get; init; } = "";
    public bool IsAssigned { get; init; }
    public bool IsIssue => Telemetry.CharSpot?.Stage is "blocked" or "dead" or "drifted" or "recovering" or "paused" or "waiting-gold" or "waiting-hp";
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
        var old = (CurrentLoc, StatusLabel, ProgressText, StateColor);
        _disconnected = telemetry == null;
        if (telemetry != null) Telemetry = telemetry;
        if (old != (CurrentLoc, StatusLabel, ProgressText, StateColor))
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
    private readonly HashSet<string> _mainInitialKeys;
    private readonly List<string> _nativePresets;
    private List<CharSpotMgrRow> _allRows = new();
    private string _lastAnchorKey = "";
    private bool _hydratingFilters;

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
        List<string>? nativePresets = null)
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
        _mainInitialKeys = initialCheckedKeys != null
            ? new HashSet<string>(initialCheckedKeys.Where(k => !string.IsNullOrWhiteSpace(k)), StringComparer.OrdinalIgnoreCase)
            : new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        _nativePresets = nativePresets ?? new List<string>();

        PopulateBatchSpotCombo("");
        PopulateBatchPresets();
        ImportMainSelBtn.Visibility = _mainInitialKeys.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        ImportMainSelBtn.Content = $"📌 帶入主頁勾選 ({_mainInitialKeys.Count})";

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
            new() { Content = "（清除預設）", Tag = "" }
        };
        foreach (var n in _nativePresets.Where(s => !string.IsNullOrWhiteSpace(s)).Distinct())
            items.Add(new ComboBoxItem { Content = n, Tag = n });
        BatchPresetCombo.ItemsSource = items;
        BatchPresetCombo.SelectedIndex = 0;
    }

    public void ShowControlResult(string text) => FooterStatusText.Text = text;

    // Keep the selection stable while the main window streams telemetry.
    public void RefreshLive(MonitorCharSpotsState state)
    {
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
        SummaryText.Text = $"已設 {sum.AssignedCount}/{sum.TotalOnline} · 掛機 {sum.HuntingCount} · 移動 {sum.MovingCount} · 修復 {sum.RecoveringCount} · 受阻 {sum.BlockedCount} · 暫停 {sum.PausedCount} · 停止 {sum.StoppedCount}";
    }

    public void HydrateState(MonitorCharSpotsState st, bool hydrateCfg, bool useMainInitialSelection = false)
    {
        _state = st;
        UpdateSummary(st);
        if (hydrateCfg)
        {
            var cfg = st.Config ?? new CharSpotConfig();
            CfgGuardChk.IsChecked = cfg.GuardEnabled;
            CfgAutoBootChk.IsChecked = cfg.AutoStartOnBoot;
            CfgBootDelayBox.Text = cfg.BootDelaySec.ToString();
            CfgTownDelayBox.Text = cfg.TownReturnDelaySec.ToString();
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
                bApp.Click += async (_, _) => { var ns = await _onPlanAsync(new Dictionary<string, object?> { ["op"] = "apply", ["id"] = p.Id, ["dispatchAfter"] = false }); if (ns != null) HydrateState(ns, false); };
                var bGo = new Button { Content = "套用+出發", Style = (Style)FindResource("CmGoldBtn"), Padding = new Thickness(5, 1, 5, 1), FontSize = 10.5, Margin = new Thickness(0, 0, 3, 0) };
                bGo.Click += async (_, _) => { var ns = await _onPlanAsync(new Dictionary<string, object?> { ["op"] = "apply", ["id"] = p.Id, ["dispatchAfter"] = true }); if (ns != null) HydrateState(ns, false); };
                var bDel = new Button { Content = "✕", Background = System.Windows.Media.Brushes.Transparent, BorderThickness = new Thickness(0), Foreground = Fmt.BrushOf("#FDA4AF"), FontSize = 10.5, Cursor = System.Windows.Input.Cursors.Hand };
                bDel.Click += async (_, _) =>
                {
                    if (MessageBox.Show($"刪除方案「{p.Name}」？", "確認", MessageBoxButton.YesNo) != MessageBoxResult.Yes) return;
                    var ns = await _onPlanAsync(new Dictionary<string, object?> { ["op"] = "delete", ["id"] = p.Id });
                    if (ns != null) HydrateState(ns, false);
                };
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
            var pLbl = cs != null && cs.Assigned
                ? $"{cs.PrimaryLabel} [{cs.AutoMode}{(string.IsNullOrWhiteSpace(cs.NativeAutoPreset) ? "" : "/" + cs.NativeAutoPreset)}]"
                : (prof?.Primary != null ? $"{prof.Primary.SpotName} [{prof.Primary.AutoMode}]" : "尚未設定");
            var bLbl = cs != null && cs.BackupEnabled
                ? $"{cs.BackupLabel} ({(cs.OnLimitAction == "fallback" ? "自動切" : "手動")})"
                : (prof?.Backup?.Enabled == true ? prof.Backup.SpotName : "—");
            var row = new CharSpotMgrRow
            {
                IsSelected = prevChecked.Contains(ck),
                Telemetry = c,
                CharKey = ck,
                CharHost = $"{Fmt.CleanCharName(c.CharName)} ({host})",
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
        ApplyFleetFilter();
    }

    private void RebuildFilterDropdowns()
    {
        _hydratingFilters = true;
        try
        {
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
        var hostTag = (FleetHostFilterCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all";
        var grpTag = (FleetGroupFilterCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all";
        var stTag = (FleetStatusFilterCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all";
        var filtered = _allRows.Where(r =>
        {
            if (hostTag != "all" && !string.Equals(r.HostTag, hostTag, StringComparison.OrdinalIgnoreCase)) return false;
            if (grpTag != "all" && !string.Equals(r.GroupTag, grpTag, StringComparison.OrdinalIgnoreCase)) return false;
            if (stTag == "assigned" && !r.IsAssigned) return false;
            if (stTag == "unassigned" && r.IsAssigned) return false;
            if (stTag == "issue" && !r.IsIssue) return false;
            if (!string.IsNullOrEmpty(q))
            {
                var hay = $"{r.CharHost} {r.CurrentLoc} {r.PrimarySummary} {r.BackupSummary} {r.MetaTag} {r.StatusLabel}";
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

    private async void BatchUpdateFields_Click(object sender, RoutedEventArgs e)
    {
        var fields = new Dictionary<string, object?>();
        var grpTxt = (BatchGroupBox.Text ?? "").Trim();
        if (!string.IsNullOrEmpty(grpTxt))
            fields["groupTag"] = grpTxt == "-" ? "" : grpTxt;
        var presetTag = (BatchPresetCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "__unchanged__";
        if (presetTag != "__unchanged__")
            fields["nativeAutoPreset"] = presetTag;
        var onLimTag = (BatchOnLimitCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        if (!string.IsNullOrEmpty(onLimTag))
            fields["onLimitAction"] = onLimTag;
        var schedTag = (BatchSchedCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        if (schedTag == "on") fields["scheduleEnabled"] = true;
        else if (schedTag == "off") fields["scheduleEnabled"] = false;
        var hoursTxt = (BatchSchedHoursBox.Text ?? "").Trim();
        if (!string.IsNullOrEmpty(hoursTxt))
            fields["activeHours"] = hoursTxt;

        if (fields.Count == 0)
        {
            FooterStatusText.Text = "⚠ 請先填寫或選擇至少一個要批量套用的欄位（分組／AUTO預設／上限動作／排程）";
            return;
        }
        var req = new Dictionary<string, object?> { ["op"] = "update-fields", ["fields"] = fields };
        var keys = GetCheckedRowKeys();
        if (keys.Length > 0) req["targets"] = keys;
        var ns = await _onBatchAsync(req);
        if (ns != null)
        {
            HydrateState(ns, false);
            FooterStatusText.Text = $"🛠 已批量套用 {fields.Count} 項欄位（保留各角色原地圖與座標）";
        }
    }

    private async void BatchCopyFrom_Click(object sender, RoutedEventArgs e)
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
        if (ns != null)
        {
            HydrateState(ns, false);
            FooterStatusText.Text = $"📋 已將來源角色練功點設定複製至目標角色（散點半徑 {spread} 格）";
        }
    }

    private async void SaveCfg_Click(object sender, RoutedEventArgs e)
    {
        var ns = await _onSaveCfgAsync(new Dictionary<string, object?>
        {
            ["guardEnabled"] = CfgGuardChk.IsChecked == true,
            ["autoStartOnBoot"] = CfgAutoBootChk.IsChecked == true,
            ["bootDelaySec"] = int.TryParse(CfgBootDelayBox.Text.Trim(), out var bd) ? Math.Clamp(bd, 2, 60) : 4,
            ["townReturnDelaySec"] = int.TryParse(CfgTownDelayBox.Text.Trim(), out var td) ? Math.Clamp(td, 3, 120) : 6,
            ["defaultDriftRadius"] = int.TryParse(CfgDriftBox.Text.Trim(), out var dr) ? Math.Clamp(dr, 6, 150) : 28,
            ["defaultMaxReturns"] = int.TryParse(CfgMaxRetBox.Text.Trim(), out var mr) ? Math.Clamp(mr, 0, 50) : 3,
            ["returnWindowMin"] = int.TryParse(CfgWinBox.Text.Trim(), out var wn) ? Math.Clamp(wn, 0, 720) : 60,
            ["defaultRetryDelaySec"] = int.TryParse(CfgDelayBox.Text.Trim(), out var dl) ? Math.Clamp(dl, 2, 120) : 8,
            ["maxConsecutiveFails"] = int.TryParse(CfgMaxFailsBox.Text.Trim(), out var mf) ? Math.Clamp(mf, 2, 20) : 5,
            ["autoEnsureAutoOn"] = CfgEnsureChk.IsChecked == true,
            ["skipPk"] = CfgSkipPkChk.IsChecked == true,
            ["autoRevive"] = CfgReviveChk.IsChecked == true
        });
        if (ns != null) { HydrateState(ns, true); FooterStatusText.Text = "✅ 已儲存全域自動練功設定（跨四主機同步）"; }
    }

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
            AutoMode = auto, PatrolRadius = 16, ArriveRadius = 2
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
        if (ns != null) { HydrateState(ns, false); FooterStatusText.Text = dispatchAfter ? "✅ 已完成批次指派並各自錯峰出發" : "✅ 已完成批次指派"; }
    }

    private async void BatchAssign_Click(object sender, RoutedEventArgs e) => await RunBatchAssignAsync(false);
    private async void BatchAssignGo_Click(object sender, RoutedEventArgs e) => await RunBatchAssignAsync(true);

    private async void ControlSelected_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { Tag: string op }) return;
        var keys = GetCheckedRowKeys();
        var req = new Dictionary<string, object?> { ["op"] = op, ["dispatchAfter"] = op == "start-auto-hunt" };
        if (keys.Length > 0) req["targets"] = keys;
        FooterStatusText.Text = "正在更新練功狀態…";
        try
        {
            var ns = await _onBatchAsync(req);
            if (ns == null) { FooterStatusText.Text = "無法更新，請檢查角色範圍或本機服務連線。"; return; }
            RefreshLive(ns);
            if (op == "start-auto-hunt" && ns.Config != null) CfgGuardChk.IsChecked = ns.Config.GuardEnabled;
        }
        catch (Exception ex) { FooterStatusText.Text = $"練功操作失敗 · {ex.Message}"; }
    }

    private async void ResetAll_Click(object sender, RoutedEventArgs e)
    {
        var keys = GetCheckedRowKeys();
        var req = new Dictionary<string, object?> { ["op"] = "reset-state" };
        if (keys.Length > 0) req["targets"] = keys;
        var ns = await _onBatchAsync(req);
        if (ns != null) { HydrateState(ns, false); FooterStatusText.Text = "↺ 已重置守衛狀態與受阻／休息標記（將自動重新前往練功點）"; }
    }

    private async void SavePlan_Click(object sender, RoutedEventArgs e)
    {
        var nm = NewPlanNameBox.Text.Trim();
        if (string.IsNullOrEmpty(nm)) { MessageBox.Show("請輸入新方案名稱。", "提示"); return; }
        var ns = await _onPlanAsync(new Dictionary<string, object?> { ["op"] = "save", ["name"] = nm });
        if (ns != null) { NewPlanNameBox.Text = ""; HydrateState(ns, false); FooterStatusText.Text = $"⭐ 已儲存艦隊方案「{nm}」"; }
    }

    private async void RowEdit_Click(object sender, RoutedEventArgs e)
    {
        if ((sender as FrameworkElement)?.DataContext is CharSpotMgrRow r)
        {
            var ns = await _onEditCharAsync(r.Telemetry);
            if (ns != null) HydrateState(ns, false);
        }
    }

    private async void RowGo_Click(object sender, RoutedEventArgs e)
    {
        if ((sender as FrameworkElement)?.DataContext is CharSpotMgrRow r)
        {
            var ns = await _onDispatchAsync(new Dictionary<string, object?> { ["targets"] = new[] { r.CharKey }, ["scope"] = "targets", ["includeDisabled"] = true });
            if (ns != null) HydrateState(ns, false);
        }
    }

    private async void RowLock_Click(object sender, RoutedEventArgs e)
    {
        if ((sender as FrameworkElement)?.DataContext is CharSpotMgrRow r)
        {
            var ns = await _onBatchAsync(new Dictionary<string, object?> { ["op"] = "capture-current", ["targets"] = new[] { r.CharKey } });
            if (ns != null) HydrateState(ns, false);
        }
    }

    private async void CaptureAll_Click(object sender, RoutedEventArgs e)
    {
        var ns = await _onBatchAsync(new Dictionary<string, object?> { ["op"] = "capture-current" });
        if (ns != null) { HydrateState(ns, false); FooterStatusText.Text = "📌 已將作用範圍內角色現位鎖定為專屬點"; }
    }

    private async void GoMissing_Click(object sender, RoutedEventArgs e)
    {
        var ns = await _onDispatchAsync(new Dictionary<string, object?> { ["scope"] = "not-at-spot", ["onlyIfNotAtSpot"] = true });
        if (ns != null) { HydrateState(ns, false); FooterStatusText.Text = "🧭 已對未到位角色補派出發"; }
    }

    private async void GoAll_Click(object sender, RoutedEventArgs e)
    {
        var ns = await _onDispatchAsync(new Dictionary<string, object?> { ["scope"] = "enabled" });
        if (ns != null) { HydrateState(ns, false); FooterStatusText.Text = "🚀 已對全體已設點角色各自出發"; }
    }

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

    private async void ImportJson_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var raw = Clipboard.ContainsText() ? Clipboard.GetText() : "";
            if (string.IsNullOrWhiteSpace(raw) || !raw.TrimStart().StartsWith("{"))
            {
                MessageBox.Show("請先將先前匯出的 JSON 複製到剪貼簿，再點擊「📥 匯入 JSON」。", "匯入提示");
                return;
            }
            if (MessageBox.Show("確定從剪貼簿匯入角色練功點與方案（合併現有設定）？", "確認匯入", MessageBoxButton.YesNo) != MessageBoxResult.Yes) return;
            var ns = await _onImportJsonAsync(raw);
            if (ns != null) { HydrateState(ns, true); FooterStatusText.Text = "📥 已成功匯入角色練功點與方案！"; }
        }
        catch (Exception ex) { MessageBox.Show("匯入失敗：" + ex.Message); }
    }

    private void CloseBtn_Click(object sender, RoutedEventArgs e) => Close();
}
