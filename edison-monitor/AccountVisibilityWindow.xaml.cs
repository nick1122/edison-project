using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;

namespace EdisonMonitor;

public sealed class AccountVisibilityRow : INotifyPropertyChanged
{
    private bool _isChecked;
    public bool IsChecked
    {
        get => _isChecked;
        set
        {
            if (_isChecked == value) return;
            _isChecked = value;
            PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(IsChecked)));
            CheckedChanged?.Invoke(this);
        }
    }
    public void SetCheckedSilent(bool value)
    {
        if (_isChecked == value) return;
        _isChecked = value;
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(IsChecked)));
    }
    public event Action<AccountVisibilityRow>? CheckedChanged;
    public event PropertyChangedEventHandler? PropertyChanged;

    public string CharKey { get; init; } = "";
    public string CharName { get; init; } = "";
    public string ServerBadge { get; init; } = "S2";
    public SolidColorBrush ServerBrush { get; init; } = Fmt.BrushOf("#38BDF8");
    public string HostId { get; init; } = "local";
    public string HostLabel { get; init; } = "🖥 本機";
    public string ClassLevelText { get; init; } = "—";
    public string LocationText { get; init; } = "⚪ 離線";
    public bool IsOnline { get; init; }
    public string StatusBadge => IsOnline ? "🟢 在線" : "⚪ 離線";
    public SolidColorBrush StatusBrush => IsOnline ? Fmt.BrushOf("#34D399") : Fmt.BrushOf("#7A91B3");
}

public partial class AccountVisibilityWindow : Window
{
    private readonly List<AccountVisibilityRow> _allRows = new();
    private readonly ObservableCollection<AccountVisibilityRow> _viewRows = new();
    private readonly Func<bool, List<string>, string?, Task<AccountFilterConfig?>> _onSaveAsync;
    private bool _filterEnabled;
    private bool _isBusy;
    private bool _isClosing;
    private string _lastAnchorKey = "";

    public AccountFilterConfig? ResultFilter { get; private set; }

    public AccountVisibilityWindow(
        List<CharacterTelemetry> liveChars,
        AccountFilterConfig currentFilter,
        Func<bool, List<string>, string?, Task<AccountFilterConfig?>> onSaveAsync)
    {
        InitializeComponent();
        Closing += (_, _) => _isClosing = true;
        _onSaveAsync = onSaveAsync;
        _filterEnabled = currentFilter.Enabled;
        AccountsGrid.ItemsSource = _viewRows;
        BuildRoster(liveChars, currentFilter);
        RefreshView();
    }

    private static string CleanName(string? raw)
    {
        var s = (raw ?? "").Trim();
        if (s.StartsWith("[☁", StringComparison.Ordinal))
        {
            var idx = s.IndexOf(']');
            if (idx > 0 && idx + 1 < s.Length) s = s[(idx + 1)..].Trim();
        }
        return string.IsNullOrWhiteSpace(s) ? "(未命名)" : s;
    }

    private void BuildRoster(List<CharacterTelemetry> liveChars, AccountFilterConfig cfg)
    {
        var allowed = new HashSet<string>(cfg.Keys ?? new List<string>(), StringComparer.Ordinal);
        var map = new Dictionary<string, AccountVisibilityRow>(StringComparer.Ordinal);

        if (cfg.Known != null)
        {
            foreach (var k in cfg.Known)
            {
                var ck = (k.CharKey ?? "").Trim();
                if (string.IsNullOrEmpty(ck)) continue;
                var srv = string.IsNullOrWhiteSpace(k.Server) ? "S2" : k.Server.ToUpperInvariant();
                var hostId = string.IsNullOrWhiteSpace(k.RemoteNodeId) ? "local" : k.RemoteNodeId;
                var hostLbl = string.IsNullOrWhiteSpace(k.RemoteNodeLabel) ? "🖥 本機" : $"☁ {k.RemoteNodeLabel}";
                var clsLv = $"{(string.IsNullOrWhiteSpace(k.ClassName) ? "" : k.ClassName + " ")}{(k.Level > 0 ? "Lv." + k.Level : "")}".Trim();
                var row = new AccountVisibilityRow
                {
                    CharKey = ck,
                    CharName = CleanName(k.CharName),
                    ServerBadge = srv,
                    ServerBrush = srv == "S3" ? Fmt.BrushOf("#C084FC") : Fmt.BrushOf("#38BDF8"),
                    HostId = hostId,
                    HostLabel = hostLbl,
                    ClassLevelText = string.IsNullOrEmpty(clsLv) ? "—" : clsLv,
                    LocationText = "⚪ 離線（歷史紀錄）",
                    IsOnline = false
                };
                row.SetCheckedSilent(cfg.Enabled ? allowed.Contains(ck) : true);
                map[ck] = row;
            }
        }

        foreach (var c in liveChars)
        {
            var ck = string.IsNullOrEmpty(c.CharKey) ? c.TabId : c.CharKey;
            if (string.IsNullOrEmpty(ck)) continue;
            var srv = string.IsNullOrWhiteSpace(c.Server) ? "S2" : c.Server.ToUpperInvariant();
            var hostId = string.IsNullOrWhiteSpace(c.RemoteNodeId) ? "local" : c.RemoteNodeId;
            var hostLbl = string.IsNullOrWhiteSpace(c.RemoteNodeLabel) ? "🖥 本機" : $"☁ {c.RemoteNodeLabel}";
            var clsLv = $"{(string.IsNullOrWhiteSpace(c.ClassName) ? "" : c.ClassName + " ")}{(c.Level > 0 ? "Lv." + c.Level : "")}".Trim();
            var mapStr = !string.IsNullOrWhiteSpace(c.MapName) ? c.MapName : (c.MapId.HasValue ? $"地圖 {c.MapId.Value}" : "—");
            var xyStr = c.X.HasValue && c.Y.HasValue ? $" ({c.X.Value},{c.Y.Value})" : "";
            var row = new AccountVisibilityRow
            {
                CharKey = ck,
                CharName = CleanName(c.CharName),
                ServerBadge = srv,
                ServerBrush = srv == "S3" ? Fmt.BrushOf("#C084FC") : Fmt.BrushOf("#38BDF8"),
                HostId = hostId,
                HostLabel = hostLbl,
                ClassLevelText = string.IsNullOrEmpty(clsLv) ? "—" : clsLv,
                LocationText = mapStr + xyStr,
                IsOnline = c.Online && !c.Stale
            };
            row.SetCheckedSilent(cfg.Enabled ? allowed.Contains(ck) : true);
            map[ck] = row;
        }

        _allRows.Clear();
        foreach (var r in map.Values
            .OrderByDescending(x => x.IsOnline)
            .ThenBy(x => x.HostLabel, StringComparer.Ordinal)
            .ThenBy(x => x.ServerBadge, StringComparer.Ordinal)
            .ThenBy(x => x.CharName, StringComparer.Ordinal))
        {
            r.CheckedChanged += _ => UpdateSummaryAndHosts();
            _allRows.Add(r);
        }
    }

    private void RefreshView()
    {
        var q = (SearchBox?.Text ?? "").Trim();
        _viewRows.Clear();
        foreach (var r in _allRows)
        {
            if (!string.IsNullOrEmpty(q))
            {
                var hay = $"{r.CharName} {r.ServerBadge} {r.HostLabel} {r.ClassLevelText} {r.LocationText}";
                if (!hay.Contains(q, StringComparison.OrdinalIgnoreCase)) continue;
            }
            _viewRows.Add(r);
        }
        UpdateSummaryAndHosts();
    }

    private void UpdateSummaryAndHosts()
    {
        var picked = _allRows.Count(r => r.IsChecked);
        CountBadgeText.Text = $"已勾選 {picked} / {_allRows.Count} 隻" + (_filterEnabled ? "（過濾中）" : "（目前顯示全部）");

        HostPillsPanel.Children.Clear();
        HostPillsPanel.Children.Add(new TextBlock
        {
            Text = "依主機快選：",
            FontSize = 11.5,
            FontWeight = FontWeights.Bold,
            Foreground = Fmt.BrushOf("#8DA2C0"),
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 6, 0)
        });
        foreach (var grp in _allRows.GroupBy(r => r.HostId))
        {
            var items = grp.ToList();
            var hostLbl = items[0].HostLabel;
            var cnt = items.Count(x => x.IsChecked);
            var allPicked = cnt == items.Count && items.Count > 0;
            var btn = new Button
            {
                Content = $"{hostLbl} ({cnt}/{items.Count})",
                Style = (Style)FindResource(allPicked ? "AvPriBtn" : "AvBtn"),
                Padding = new Thickness(8, 3, 8, 3),
                Margin = new Thickness(0, 0, 6, 0),
                ToolTip = allPicked ? "點擊取消勾選此主機全部帳號" : "點擊勾選此主機全部帳號"
            };
            btn.Click += (_, _) =>
            {
                var targetState = !allPicked;
                foreach (var it in items) it.SetCheckedSilent(targetState);
                UpdateSummaryAndHosts();
            };
            HostPillsPanel.Children.Add(btn);
        }
    }

    private void SearchBox_TextChanged(object sender, TextChangedEventArgs e) => RefreshView();

    private void SelectAllBtn_Click(object sender, RoutedEventArgs e)
    {
        foreach (var r in _viewRows) r.SetCheckedSilent(true);
        UpdateSummaryAndHosts();
    }

    private void SelectNoneBtn_Click(object sender, RoutedEventArgs e)
    {
        foreach (var r in _viewRows) r.SetCheckedSilent(false);
        UpdateSummaryAndHosts();
    }

    private void SelectOnlineBtn_Click(object sender, RoutedEventArgs e)
    {
        foreach (var r in _allRows) r.SetCheckedSilent(r.IsOnline);
        UpdateSummaryAndHosts();
    }

    private void InvertBtn_Click(object sender, RoutedEventArgs e)
    {
        foreach (var r in _viewRows) r.SetCheckedSilent(!r.IsChecked);
        UpdateSummaryAndHosts();
    }

    private void AccountsGrid_MouseDoubleClick(object sender, MouseButtonEventArgs e)
    {
        if (e.OriginalSource is DependencyObject dep)
        {
            var cur = dep;
            while (cur != null)
            {
                if (cur is CheckBox) return;
                cur = System.Windows.Media.VisualTreeHelper.GetParent(cur);
            }
        }
        if (AccountsGrid.SelectedItem is AccountVisibilityRow row)
            row.IsChecked = !row.IsChecked;
    }

    private async void PruneOfflineBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy || _isClosing) return;
        SetBusy(true);
        try
        {
            var keys = _allRows.Where(r => r.IsChecked).Select(r => r.CharKey).ToList();
            var updated = await _onSaveAsync(_filterEnabled, keys, "prune-offline");
            if (_isClosing) return;
            if (updated != null)
            {
                var keepSet = new HashSet<string>((updated.Known ?? new List<KnownAccountItem>()).Select(x => x.CharKey ?? ""), StringComparer.Ordinal);
                _allRows.RemoveAll(r => !r.IsOnline && !r.IsChecked && !keepSet.Contains(r.CharKey));
                RefreshView();
                StatusMsgText.Text = "🧹 已清理未勾選的離線歷史帳號";
            }
            else StatusMsgText.Text = "⚠ 清理失敗，請確認本機同步服務已連線";
        }
        catch (Exception ex)
        {
            if (!_isClosing) StatusMsgText.Text = $"⚠ 清理異常：{ex.Message}";
        }
        finally
        {
            if (!_isClosing) SetBusy(false);
        }
    }

    private async void ShowAllBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy || _isClosing) return;
        SetBusy(true);
        try
        {
            var keys = _allRows.Where(r => r.IsChecked).Select(r => r.CharKey).ToList();
            var updated = await _onSaveAsync(false, keys, null);
            if (_isClosing) return;
            if (updated != null)
            {
                ResultFilter = updated;
                try { DialogResult = true; } catch (InvalidOperationException) { }
                Close();
            }
            else StatusMsgText.Text = "⚠ 儲存失敗，請確認本機同步服務已連線";
        }
        catch (Exception ex)
        {
            if (!_isClosing) StatusMsgText.Text = $"⚠ 儲存異常：{ex.Message}";
        }
        finally
        {
            if (!_isClosing) SetBusy(false);
        }
    }

    private async void SaveApplyBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy || _isClosing) return;
        var keys = _allRows.Where(r => r.IsChecked).Select(r => r.CharKey).ToList();
        if (keys.Count == 0 && _allRows.Count > 0)
        {
            StatusMsgText.Text = "⚠ 請至少勾選 1 個帳號（若要顯示全部請按「全部顯示」）";
            return;
        }
        SetBusy(true);
        try
        {
            var updated = await _onSaveAsync(true, keys, null);
            if (_isClosing) return;
            if (updated != null)
            {
                ResultFilter = updated;
                try { DialogResult = true; } catch (InvalidOperationException) { }
                Close();
            }
            else StatusMsgText.Text = "⚠ 儲存失敗，請確認本機同步服務已連線";
        }
        catch (Exception ex)
        {
            if (!_isClosing) StatusMsgText.Text = $"⚠ 儲存異常：{ex.Message}";
        }
        finally
        {
            if (!_isClosing) SetBusy(false);
        }
    }

    private void CancelBtn_Click(object sender, RoutedEventArgs e)
    {
        try { DialogResult = false; } catch (InvalidOperationException) { }
        Close();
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

    private void AccountsGrid_PreviewMouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        var src = e.OriginalSource as DependencyObject;
        var rowEl = FindAncestor<DataGridRow>(src);
        if (rowEl?.Item is not AccountVisibilityRow row) return;
        var isChk = FindAncestor<CheckBox>(src) != null;
        var mods = Keyboard.Modifiers;
        if (mods == ModifierKeys.Shift && !string.IsNullOrEmpty(_lastAnchorKey))
        {
            var i1 = -1;
            var i2 = -1;
            for (int i = 0; i < _viewRows.Count; i++)
            {
                if (string.Equals(_viewRows[i].CharKey, _lastAnchorKey, StringComparison.Ordinal)) i1 = i;
                if (string.Equals(_viewRows[i].CharKey, row.CharKey, StringComparison.Ordinal)) i2 = i;
            }
            if (i1 >= 0 && i2 >= 0)
            {
                e.Handled = true;
                var want = !row.IsChecked || isChk;
                for (int i = Math.Min(i1, i2); i <= Math.Max(i1, i2); i++) _viewRows[i].SetCheckedSilent(want);
                _lastAnchorKey = row.CharKey;
                UpdateSummaryAndHosts();
                return;
            }
        }
        if (!isChk && mods == ModifierKeys.Control)
        {
            e.Handled = true;
            row.IsChecked = !row.IsChecked;
            _lastAnchorKey = row.CharKey;
            return;
        }
        if (isChk) _lastAnchorKey = row.CharKey;
    }

    private void AccountsGrid_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (Keyboard.Modifiers == ModifierKeys.None && e.Key == Key.Space && AccountsGrid.SelectedItem is AccountVisibilityRow row)
        {
            e.Handled = true;
            row.IsChecked = !row.IsChecked;
            _lastAnchorKey = row.CharKey;
        }
    }

    private void Window_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape)
        {
            e.Handled = true;
            CancelBtn_Click(sender, new RoutedEventArgs());
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.S)
        {
            e.Handled = true;
            SaveApplyBtn_Click(sender, new RoutedEventArgs());
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.F)
        {
            e.Handled = true;
            SearchBox.Focus();
            SearchBox.SelectAll();
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.A && Keyboard.FocusedElement is not TextBoxBase)
        {
            e.Handled = true;
            SelectAllBtn_Click(sender, new RoutedEventArgs());
        }
    }

    private void SetBusy(bool busy)
    {
        _isBusy = busy;
        SaveApplyBtn.IsEnabled = !busy;
        ShowAllBtn.IsEnabled = !busy;
        PruneOfflineBtn.IsEnabled = !busy;
    }
}
