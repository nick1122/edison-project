using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;

namespace EdisonMonitor;

public sealed class SpotCatalogChoice
{
    public string Key { get; init; } = "";
    public string Label { get; init; } = "";
    public CharSpotDest Dest { get; init; } = new();
    public override string ToString() => Label;
}

public partial class CharSpotEditorWindow : Window
{
    private readonly CharacterTelemetry _char;
    private readonly List<SpotCatalogChoice> _catalog;
    private readonly List<string> _nativePresets;
    private readonly Func<Dictionary<string, object?>, Task<bool>> _onSaveAsync;
    private readonly Func<string, Task<bool>> _onResetTrackAsync;
    private readonly Func<string, Task<bool>>? _onCopyToCheckedAsync;
    private readonly List<CharSpotDest> _favs = new();
    private bool _hydrating;

    public CharSpotEditorWindow(
        CharacterTelemetry ch,
        CharSpotProfile? existing,
        List<SpotCatalogChoice> catalog,
        List<string> nativePresets,
        Func<Dictionary<string, object?>, Task<bool>> onSaveAsync,
        Func<string, Task<bool>> onResetTrackAsync,
        int otherCheckedCount = 0,
        Func<string, Task<bool>>? onCopyToCheckedAsync = null)
    {
        InitializeComponent();
        _char = ch;
        _catalog = catalog;
        _nativePresets = nativePresets;
        _onSaveAsync = onSaveAsync;
        _onResetTrackAsync = onResetTrackAsync;
        _onCopyToCheckedAsync = onCopyToCheckedAsync;
        if (otherCheckedCount > 0 && _onCopyToCheckedAsync != null && SaveApplyCheckedBtn != null)
        {
            SaveApplyCheckedBtn.Content = $"📋 存並套用到已勾選 ({otherCheckedCount}隻)";
            SaveApplyCheckedBtn.Visibility = Visibility.Visible;
        }

        var cleanName = Fmt.CleanCharName(ch.CharName);
        TitleText.Text = $"🎯 設定專屬練功點 — {cleanName}";
        var host = string.IsNullOrWhiteSpace(ch.RemoteNodeLabel) ? "本機" : $"☁{ch.RemoteNodeLabel}";
        CharMetaText.Text = $"{(ch.Server ?? "s2").ToUpperInvariant()} · {ch.ClassName} Lv.{ch.Level} · {host}";
        var loc = (string.IsNullOrWhiteSpace(ch.MapName) ? $"圖{ch.MapId?.ToString() ?? "?"}" : ch.MapName)
            + (ch.X.HasValue && ch.Y.HasValue ? $" ({ch.X},{ch.Y})" : "");
        LivePosText.Text = $"現位：{loc}";

        _hydrating = true;
        PopulateCatalog(PrimaryPickerCombo, "");
        PopulateCatalog(BackupPickerCombo, "");
        PopulatePresets(PPresetCombo);
        PopulatePresets(BPresetCombo);

        ChkEnabled.IsChecked = existing?.Enabled ?? true;
        var initP = existing?.Primary ?? (ch.MapId.HasValue
            ? new CharSpotDest
            {
                SpotName = string.IsNullOrWhiteSpace(ch.MapName) ? $"地圖 {ch.MapId}" : ch.MapName,
                MapId = ch.MapId,
                X = ch.X,
                Y = ch.Y,
                ToiFloor = ch.MapId is >= 101 and <= 200 ? ch.MapId.Value - 100 : 0,
                AutoMode = ch.EdisonAutoOn ? "edison" : "game",
                PatrolRadius = 16,
                ArriveRadius = 2
            }
            : new CharSpotDest());
        FillPrimary(initP);

        var hasBk = existing?.Backup != null && existing.Backup.Enabled;
        ChkBackupEn.IsChecked = hasBk;
        if (existing?.Backup != null) FillBackup(existing.Backup);
        BackupFieldsPanel.Opacity = hasBk ? 1.0 : 0.52;

        SelectComboTag(OnLimitCombo, existing?.OnLimitAction ?? "rest");
        DriftBox.Text = existing?.DriftRadius?.ToString() ?? "";
        MaxRetBox.Text = existing?.MaxReturns?.ToString() ?? "";
        DelayBox.Text = existing?.RetryDelaySec?.ToString() ?? "";
        MinHpBox.Text = (existing?.MinHpToReturnPct ?? 60).ToString();
        MinGoldBox.Text = (existing?.MinGoldToDepart ?? 0).ToString();
        ChkSched.IsChecked = existing?.ScheduleEnabled ?? false;
        HoursBox.Text = string.IsNullOrWhiteSpace(existing?.ActiveHours) ? "00:00-24:00" : existing.ActiveHours;
        PrioBox.Text = (existing?.Priority ?? 5).ToString();
        GroupBox.Text = existing?.GroupTag ?? "";
        NoteBox.Text = existing?.Note ?? "";

        if (existing?.Favorites != null) _favs.AddRange(existing.Favorites);
        RenderFavs();
        _hydrating = false;
    }

    private void PopulateCatalog(ComboBox cb, string filter)
    {
        var q = (filter ?? "").Trim();
        var items = new List<object> { "— 從傳送點 / 常用點 / 傲慢樓層快選 —" };
        foreach (var it in _catalog)
        {
            if (!string.IsNullOrEmpty(q) && !it.Label.Contains(q, StringComparison.OrdinalIgnoreCase) && !(it.Dest.MapId?.ToString() ?? "").Contains(q))
                continue;
            items.Add(it);
        }
        cb.ItemsSource = items;
        cb.SelectedIndex = 0;
    }

    private void PopulatePresets(ComboBox cb)
    {
        var items = new List<string> { "（不套用預設）" };
        items.AddRange(_nativePresets);
        cb.ItemsSource = items;
        cb.SelectedIndex = 0;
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

    private void FillPrimary(CharSpotDest d)
    {
        PNameBox.Text = d.SpotName ?? "";
        PMapBox.Text = d.MapId?.ToString() ?? "";
        PXBox.Text = d.X?.ToString() ?? "";
        PYBox.Text = d.Y?.ToString() ?? "";
        PTpBox.Text = d.TeleportId.ToString();
        PToiBox.Text = d.ToiFloor.ToString();
        SelectComboTag(PAutoCombo, d.AutoMode ?? "game");
        PPatrolBox.Text = d.PatrolRadius.ToString();
        PArriveBox.Text = d.ArriveRadius.ToString();
        PTightChk.IsChecked = d.TightPack;
        PPresetCombo.SelectedItem = string.IsNullOrWhiteSpace(d.NativeAutoPreset) ? "（不套用預設）" : d.NativeAutoPreset;
        if (PPresetCombo.SelectedIndex < 0) PPresetCombo.SelectedIndex = 0;
    }

    private void FillBackup(CharSpotDest d)
    {
        BNameBox.Text = d.SpotName ?? "";
        BMapBox.Text = d.MapId?.ToString() ?? "";
        BXBox.Text = d.X?.ToString() ?? "";
        BYBox.Text = d.Y?.ToString() ?? "";
        BTpBox.Text = d.TeleportId.ToString();
        SelectComboTag(BAutoCombo, d.AutoMode ?? "game");
        BPatrolBox.Text = d.PatrolRadius.ToString();
        BPresetCombo.SelectedItem = string.IsNullOrWhiteSpace(d.NativeAutoPreset) ? "（不套用預設）" : d.NativeAutoPreset;
        if (BPresetCombo.SelectedIndex < 0) BPresetCombo.SelectedIndex = 0;
    }

    private CharSpotDest? ReadPrimary()
    {
        int? mapId = int.TryParse(PMapBox.Text.Trim(), out var m) ? m : null;
        int toi = int.TryParse(PToiBox.Text.Trim(), out var tf) ? Math.Clamp(tf, 0, 100) : 0;
        int tp = int.TryParse(PTpBox.Text.Trim(), out var t) ? Math.Max(0, t) : 0;
        if (!mapId.HasValue && toi > 0) mapId = 100 + toi;
        if (!mapId.HasValue && tp <= 0) return null;
        var preset = PPresetCombo.SelectedIndex > 0 ? (PPresetCombo.SelectedItem?.ToString() ?? "") : "";
        return new CharSpotDest
        {
            SpotName = PNameBox.Text.Trim(),
            MapId = mapId,
            X = int.TryParse(PXBox.Text.Trim(), out var x) && x > 0 ? x : null,
            Y = int.TryParse(PYBox.Text.Trim(), out var y) && y > 0 ? y : null,
            TeleportId = tp,
            ToiFloor = toi,
            AutoMode = GetComboTag(PAutoCombo, "game"),
            PatrolRadius = int.TryParse(PPatrolBox.Text.Trim(), out var pr) ? Math.Clamp(pr, 0, 60) : 16,
            ArriveRadius = int.TryParse(PArriveBox.Text.Trim(), out var ar) ? Math.Clamp(ar, 1, 20) : 2,
            TightPack = PTightChk.IsChecked == true,
            NativeAutoPreset = preset
        };
    }

    private CharSpotDest? ReadBackup()
    {
        int? mapId = int.TryParse(BMapBox.Text.Trim(), out var m) ? m : null;
        int tp = int.TryParse(BTpBox.Text.Trim(), out var t) ? Math.Max(0, t) : 0;
        if (!mapId.HasValue && tp <= 0) return null;
        var preset = BPresetCombo.SelectedIndex > 0 ? (BPresetCombo.SelectedItem?.ToString() ?? "") : "";
        return new CharSpotDest
        {
            Enabled = ChkBackupEn.IsChecked == true,
            SpotName = BNameBox.Text.Trim(),
            MapId = mapId,
            X = int.TryParse(BXBox.Text.Trim(), out var x) && x > 0 ? x : null,
            Y = int.TryParse(BYBox.Text.Trim(), out var y) && y > 0 ? y : null,
            TeleportId = tp,
            ToiFloor = mapId is >= 101 and <= 200 ? mapId.Value - 100 : 0,
            AutoMode = GetComboTag(BAutoCombo, "game"),
            PatrolRadius = int.TryParse(BPatrolBox.Text.Trim(), out var pr) ? Math.Clamp(pr, 0, 60) : 16,
            ArriveRadius = 2,
            NativeAutoPreset = preset
        };
    }

    private void RenderFavs()
    {
        FavsWrap.Children.Clear();
        if (_favs.Count == 0)
        {
            FavsWrap.Children.Add(new TextBlock { Text = "尚無常用點（點右側「＋ 存入常用」可保留最多 6 組快速切換點）", Foreground = Fmt.BrushOf("#7E8DA6"), FontSize = 11 });
            return;
        }
        for (int i = 0; i < _favs.Count; i++)
        {
            var idx = i;
            var f = _favs[i];
            var pill = new Border { Background = Fmt.BrushOf("#13233B"), BorderBrush = Fmt.BrushOf("#2B476E"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(10), Padding = new Thickness(7, 2, 5, 2), Margin = new Thickness(0, 0, 5, 2) };
            var sp = new StackPanel { Orientation = Orientation.Horizontal };
            var lblBtn = new Button
            {
                Content = (string.IsNullOrWhiteSpace(f.SpotName) ? $"圖{f.MapId}" : f.SpotName) + (f.X.HasValue && f.Y.HasValue ? $"({f.X},{f.Y})" : ""),
                Background = System.Windows.Media.Brushes.Transparent, BorderThickness = new Thickness(0),
                Foreground = Fmt.BrushOf("#93C5FD"), FontSize = 11, Cursor = System.Windows.Input.Cursors.Hand, Padding = new Thickness(0, 0, 4, 0)
            };
            lblBtn.Click += (_, _) => FillPrimary(f);
            var delBtn = new Button
            {
                Content = "✕", Background = System.Windows.Media.Brushes.Transparent, BorderThickness = new Thickness(0),
                Foreground = Fmt.BrushOf("#FDA4AF"), FontSize = 10, Cursor = System.Windows.Input.Cursors.Hand, Padding = new Thickness(2, 0, 0, 0)
            };
            delBtn.Click += (_, _) => { _favs.RemoveAt(idx); RenderFavs(); };
            sp.Children.Add(lblBtn);
            sp.Children.Add(delBtn);
            pill.Child = sp;
            FavsWrap.Children.Add(pill);
        }
    }

    private void PrimarySearchBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (!_hydrating) PopulateCatalog(PrimaryPickerCombo, PrimarySearchBox.Text);
    }

    private void BackupSearchBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (!_hydrating) PopulateCatalog(BackupPickerCombo, BackupSearchBox.Text);
    }

    private void PrimaryPickerCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!_hydrating && PrimaryPickerCombo.SelectedItem is SpotCatalogChoice ch) FillPrimary(ch.Dest);
    }

    private void BackupPickerCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!_hydrating && BackupPickerCombo.SelectedItem is SpotCatalogChoice ch)
        {
            FillBackup(ch.Dest);
            ChkBackupEn.IsChecked = true;
            BackupFieldsPanel.Opacity = 1.0;
        }
    }

    private void BackupToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (BackupFieldsPanel != null) BackupFieldsPanel.Opacity = ChkBackupEn.IsChecked == true ? 1.0 : 0.52;
    }

    private void UseCurPrimary_Click(object sender, RoutedEventArgs e)
    {
        if (!_char.MapId.HasValue) { MessageBox.Show("此角色目前沒有有效座標。", "提示"); return; }
        FillPrimary(new CharSpotDest
        {
            SpotName = string.IsNullOrWhiteSpace(_char.MapName) ? $"地圖 {_char.MapId}" : _char.MapName,
            MapId = _char.MapId, X = _char.X, Y = _char.Y,
            ToiFloor = _char.MapId is >= 101 and <= 200 ? _char.MapId.Value - 100 : 0,
            AutoMode = _char.EdisonAutoOn ? "edison" : "game", PatrolRadius = 16, ArriveRadius = 2
        });
    }

    private void UseCurBackup_Click(object sender, RoutedEventArgs e)
    {
        if (!_char.MapId.HasValue) { MessageBox.Show("此角色目前沒有有效座標。", "提示"); return; }
        FillBackup(new CharSpotDest
        {
            Enabled = true, SpotName = string.IsNullOrWhiteSpace(_char.MapName) ? $"地圖 {_char.MapId}" : _char.MapName,
            MapId = _char.MapId, X = _char.X, Y = _char.Y,
            AutoMode = _char.EdisonAutoOn ? "edison" : "game", PatrolRadius = 16
        });
        ChkBackupEn.IsChecked = true;
        BackupFieldsPanel.Opacity = 1.0;
    }

    private void SwapPB_Click(object sender, RoutedEventArgs e)
    {
        var p = ReadPrimary();
        var b = ReadBackup();
        if (b == null) { MessageBox.Show("請先填寫備用練功點才能互換。", "提示"); return; }
        FillPrimary(b);
        if (p != null) FillBackup(p);
    }

    private void AddFavBtn_Click(object sender, RoutedEventArgs e)
    {
        var p = ReadPrimary();
        if (p == null) { MessageBox.Show("請先填寫有效的主練功點。", "提示"); return; }
        _favs.Insert(0, p);
        if (_favs.Count > 6) _favs.RemoveRange(6, _favs.Count - 6);
        RenderFavs();
    }

    private async Task SubmitAsync(bool dispatchNow, bool alsoCopyToChecked = false)
    {
        var p = ReadPrimary();
        if (p == null) { MessageBox.Show("請輸入有效的主練功點（地圖 ID 或傳送 ID）。", "提示"); return; }
        SaveOnlyBtn.IsEnabled = false;
        SaveGoBtn.IsEnabled = false;
        if (SaveApplyCheckedBtn != null) SaveApplyCheckedBtn.IsEnabled = false;
        try
        {
            var ck = string.IsNullOrWhiteSpace(_char.CharKey) ? _char.TabId : _char.CharKey;
            var body = new Dictionary<string, object?>
            {
                ["charKey"] = ck,
                ["charName"] = Fmt.CleanCharName(_char.CharName),
                ["server"] = _char.Server ?? "s2",
                ["enabled"] = ChkEnabled.IsChecked == true,
                ["priority"] = int.TryParse(PrioBox.Text.Trim(), out var pr) ? Math.Clamp(pr, 1, 9) : 5,
                ["groupTag"] = GroupBox.Text.Trim(),
                ["note"] = NoteBox.Text.Trim(),
                ["primary"] = p,
                ["backup"] = ReadBackup(),
                ["favorites"] = _favs,
                ["driftRadius"] = int.TryParse(DriftBox.Text.Trim(), out var dr) ? (object)Math.Clamp(dr, 6, 150) : null,
                ["maxReturns"] = int.TryParse(MaxRetBox.Text.Trim(), out var mr) ? (object)Math.Clamp(mr, 0, 50) : null,
                ["retryDelaySec"] = int.TryParse(DelayBox.Text.Trim(), out var dl) ? (object)Math.Clamp(dl, 2, 120) : null,
                ["onLimitAction"] = GetComboTag(OnLimitCombo, "rest"),
                ["minHpToReturnPct"] = int.TryParse(MinHpBox.Text.Trim(), out var mh) ? Math.Clamp(mh, 0, 95) : 60,
                ["minGoldToDepart"] = long.TryParse(MinGoldBox.Text.Trim(), out var mg) ? Math.Max(0, mg) : 0,
                ["scheduleEnabled"] = ChkSched.IsChecked == true,
                ["activeHours"] = HoursBox.Text.Trim(),
                ["dispatchNow"] = dispatchNow
            };
            if (await _onSaveAsync(body))
            {
                if (alsoCopyToChecked && _onCopyToCheckedAsync != null)
                    await _onCopyToCheckedAsync(ck);
                Close();
            }
        }
        finally
        {
            SaveOnlyBtn.IsEnabled = true;
            SaveGoBtn.IsEnabled = true;
            if (SaveApplyCheckedBtn != null) SaveApplyCheckedBtn.IsEnabled = true;
        }
    }

    private async void SaveOnlyBtn_Click(object sender, RoutedEventArgs e) => await SubmitAsync(false);
    private async void SaveGoBtn_Click(object sender, RoutedEventArgs e) => await SubmitAsync(true);
    private async void SaveApplyCheckedBtn_Click(object sender, RoutedEventArgs e) => await SubmitAsync(false, alsoCopyToChecked: true);

    private void Window_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape)
        {
            e.Handled = true;
            Close();
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.S)
        {
            e.Handled = true;
            SaveOnlyBtn_Click(sender, new RoutedEventArgs());
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.Enter)
        {
            e.Handled = true;
            SaveGoBtn_Click(sender, new RoutedEventArgs());
        }
    }

    private async void ClearBtn_Click(object sender, RoutedEventArgs e)
    {
        if (MessageBox.Show($"確定要清除「{Fmt.CleanCharName(_char.CharName)}」的專屬練功點嗎？", "確認清除", MessageBoxButton.YesNo) != MessageBoxResult.Yes) return;
        var ck = string.IsNullOrWhiteSpace(_char.CharKey) ? _char.TabId : _char.CharKey;
        if (await _onSaveAsync(new Dictionary<string, object?> { ["charKey"] = ck, ["remove"] = true })) Close();
    }

    private async void ResetTrackBtn_Click(object sender, RoutedEventArgs e)
    {
        var ck = string.IsNullOrWhiteSpace(_char.CharKey) ? _char.TabId : _char.CharKey;
        await _onResetTrackAsync(ck);
    }

    private void CloseBtn_Click(object sender, RoutedEventArgs e) => Close();
}
