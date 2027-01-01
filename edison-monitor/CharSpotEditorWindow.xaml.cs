using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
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

public sealed class SpotProfileCopyChoice
{
    public string CharKey { get; init; } = "";
    public string Label { get; init; } = "";
    public CharSpotProfile Profile { get; init; } = new();
    public override string ToString() => Label;
}

public partial class CharSpotEditorWindow : Window
{
    private readonly CharacterTelemetry _char;
    private readonly List<CharacterTelemetry> _liveChars;
    private readonly List<SpotCatalogChoice> _catalog;
    private readonly List<string> _nativePresets;
    private readonly Func<Dictionary<string, object?>, Task<bool>> _onSaveAsync;
    private readonly Func<string, Task<bool>> _onResetTrackAsync;
    private readonly Func<string, Task<bool>>? _onCopyToCheckedAsync;
    private readonly Func<CharSpotDest, Task<bool>>? _onSaveGlobalCustomAsync;
    private readonly Func<string, JsonElement?, string?, (bool Accepted, bool Cleared, JsonElement? Patch)>? _onEditSpotAuto;
    private readonly List<CharSpotDest> _favs = new();
    private JsonElement? _primaryAutoCfg;
    private JsonElement? _backupAutoCfg;
    private bool _hydrating;

    public CharSpotEditorWindow(
        CharacterTelemetry ch,
        CharSpotProfile? existing,
        List<SpotCatalogChoice> catalog,
        List<string> nativePresets,
        Func<Dictionary<string, object?>, Task<bool>> onSaveAsync,
        Func<string, Task<bool>> onResetTrackAsync,
        int otherCheckedCount = 0,
        Func<string, Task<bool>>? onCopyToCheckedAsync = null,
        Func<CharSpotDest, Task<bool>>? onSaveGlobalCustomAsync = null,
        Dictionary<string, CharSpotProfile>? allProfiles = null,
        Func<string, JsonElement?, string?, (bool Accepted, bool Cleared, JsonElement? Patch)>? onEditSpotAuto = null,
        List<CharacterTelemetry>? liveChars = null)
    {
        InitializeComponent();
        _char = ch;
        _liveChars = liveChars ?? new List<CharacterTelemetry> { ch };
        _catalog = catalog;
        _nativePresets = nativePresets;
        _onSaveAsync = onSaveAsync;
        _onResetTrackAsync = onResetTrackAsync;
        _onCopyToCheckedAsync = onCopyToCheckedAsync;
        _onSaveGlobalCustomAsync = onSaveGlobalCustomAsync;
        _onEditSpotAuto = onEditSpotAuto;
        if (SaveGlobalFavBtn != null) SaveGlobalFavBtn.Visibility = _onSaveGlobalCustomAsync != null ? Visibility.Visible : Visibility.Collapsed;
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
                ArriveRadius = 2,
                NativeAutoPreset = "__active__"
            }
            : new CharSpotDest { NativeAutoPreset = "__active__" });
        FillPrimary(initP);

        var hasBk = existing?.Backup != null && existing.Backup.Enabled;
        ChkBackupEn.IsChecked = hasBk;
        if (existing?.Backup != null) FillBackup(existing.Backup);
        BackupFieldsPanel.Opacity = hasBk ? 1.0 : 0.52;

        SelectComboTag(DriftModeCombo, existing?.DriftMode ?? "");
        SelectComboTag(RoutePolicyCombo, string.IsNullOrWhiteSpace(existing?.RoutePolicy) ? "retry-2-switch" : existing.RoutePolicy);
        DriftBox.Text = existing?.DriftRadius?.ToString() ?? "";
        FreeHuntMinBox.Text = Math.Clamp(existing?.FreeHuntReturnMin ?? 10, 1, 720).ToString();
        ChkCountLeashAsDrift.IsChecked = existing?.CountLeashAsDrift ?? false;
        SelectComboTag(OnLimitCombo, existing?.OnLimitAction ?? "rest");
        ChkPvpSwitchBackup.IsChecked = existing?.SwitchBackupOnPvpTown ?? true;
        AutoReturnMinBox.Text = (existing?.AutoReturnPrimaryMin ?? 0).ToString();
        SelectComboTag(BackupPvpCombo, existing?.BackupPvpAction ?? "rest");
        MaxRetBox.Text = existing?.MaxReturns?.ToString() ?? "";
        DelayBox.Text = existing?.RetryDelaySec?.ToString() ?? "";
        MinHpBox.Text = (existing?.MinHpToReturnPct ?? 60).ToString();
        MinMpBox.Text = (existing?.MinMpToReturnPct ?? 0).ToString();
        MaxWeightBox.Text = (existing?.MaxWeightToDepartPct ?? 0).ToString();
        LowYieldMinBox.Text = (existing?.LowYieldFailoverMin ?? 0).ToString();
        MaxCrowdBox.Text = (existing?.MaxCrowdPlayers ?? 0).ToString();
        CrowdMinBox.Text = Math.Max(1, existing?.CrowdFailoverMin ?? 5).ToString();
        EvadeHostilesBox.Text = (existing?.EvadeHostilesCount ?? 0).ToString();
        RotateMinBox.Text = (existing?.RotateIntervalMin ?? 0).ToString();
        MinHpPotsBox.Text = (existing?.MinHpPotsToDepart ?? 0).ToString();
        MinTpScrollsBox.Text = (existing?.MinTpScrollsToDepart ?? 0).ToString();
        MinGoldBox.Text = (existing?.MinGoldToDepart ?? 0).ToString();
        ChkSched.IsChecked = existing?.ScheduleEnabled ?? false;
        HoursBox.Text = string.IsNullOrWhiteSpace(existing?.ActiveHours) ? "00:00-24:00" : existing.ActiveHours;
        PrioBox.Text = (existing?.Priority ?? 5).ToString();
        GroupBox.Text = existing?.GroupTag ?? "";
        NoteBox.Text = existing?.Note ?? "";

        if (existing?.Favorites != null) _favs.AddRange(existing.Favorites);
        PopulateCopyFromProfiles(allProfiles);
        RenderFavs();
        RenderAutoBadges(PrimaryAutoBadgesWrap, ClearPrimaryAutoBtn, _primaryAutoCfg);
        RenderAutoBadges(BackupAutoBadgesWrap, ClearBackupAutoBtn, _backupAutoCfg);
        _hydrating = false;
    }

    private void PopulateCopyFromProfiles(Dictionary<string, CharSpotProfile>? allProfiles)
    {
        if (CopyFromCharCombo == null) return;
        var selfKey = string.IsNullOrWhiteSpace(_char.CharKey) ? _char.TabId : _char.CharKey;
        var items = new List<object> { "📋 套用他角範本…" };
        if (allProfiles != null)
        {
            foreach (var kv in allProfiles.OrderBy(k => k.Value.CharName ?? k.Key, StringComparer.OrdinalIgnoreCase))
            {
                if (string.Equals(kv.Key, selfKey, StringComparison.Ordinal)) continue;
                var p = kv.Value;
                if (p?.Primary == null) continue;
                var nm = string.IsNullOrWhiteSpace(p.CharName) ? kv.Key : Fmt.CleanCharName(p.CharName);
                var sp = string.IsNullOrWhiteSpace(p.Primary.SpotName) ? $"圖{p.Primary.MapId}" : p.Primary.SpotName;
                items.Add(new SpotProfileCopyChoice { CharKey = kv.Key, Label = $"{nm} → {sp}", Profile = p });
            }
        }
        CopyFromCharCombo.ItemsSource = items;
        CopyFromCharCombo.SelectedIndex = 0;
        CopyFromCharCombo.Visibility = items.Count > 1 ? Visibility.Visible : Visibility.Collapsed;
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

    private const string FollowActivePresetLabel = "⚙ 按照內建AUTO設置";
    private const string NoPresetLabel = "（不套用預設）";

    private void PopulatePresets(ComboBox cb)
    {
        var items = new List<string> { FollowActivePresetLabel, NoPresetLabel };
        items.AddRange(_nativePresets);
        cb.ItemsSource = items;
        cb.SelectedIndex = 0;
    }

    private static string PresetValueToLabel(string? raw) =>
        string.Equals(raw, "__active__", StringComparison.Ordinal) ? FollowActivePresetLabel
        : (string.IsNullOrWhiteSpace(raw) ? NoPresetLabel : raw);

    private static string PresetComboToValue(ComboBox cb)
    {
        var s = cb.SelectedItem?.ToString() ?? "";
        if (s == FollowActivePresetLabel) return "__active__";
        if (string.IsNullOrWhiteSpace(s) || s == NoPresetLabel) return "";
        return s;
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
        var hasXy = d.X.HasValue && d.Y.HasValue && d.X.Value > 0 && d.Y.Value > 0;
        PXBox.Text = hasXy ? d.X!.Value.ToString() : "";
        PYBox.Text = hasXy ? d.Y!.Value.ToString() : "";
        PTpBox.Text = d.TeleportId.ToString();
        PToiBox.Text = d.ToiFloor.ToString();
        SelectComboTag(PAutoCombo, d.AutoMode ?? "game");
        PPatrolBox.Text = d.PatrolRadius.ToString();
        PArriveBox.Text = d.ArriveRadius.ToString();
        PTightChk.IsChecked = d.TightPack;
        PPresetCombo.SelectedItem = PresetValueToLabel(d.NativeAutoPreset);
        if (PPresetCombo.SelectedIndex < 0) PPresetCombo.SelectedIndex = 0;
        _primaryAutoCfg = d.NativeAutoConfig.HasValue && d.NativeAutoConfig.Value.ValueKind == JsonValueKind.Object ? d.NativeAutoConfig.Value.Clone() : null;
        RenderAutoBadges(PrimaryAutoBadgesWrap, ClearPrimaryAutoBtn, _primaryAutoCfg);
    }

    private void FillBackup(CharSpotDest d)
    {
        BNameBox.Text = d.SpotName ?? "";
        BMapBox.Text = d.MapId?.ToString() ?? "";
        var hasXy = d.X.HasValue && d.Y.HasValue && d.X.Value > 0 && d.Y.Value > 0;
        BXBox.Text = hasXy ? d.X!.Value.ToString() : "";
        BYBox.Text = hasXy ? d.Y!.Value.ToString() : "";
        BTpBox.Text = d.TeleportId.ToString();
        SelectComboTag(BAutoCombo, d.AutoMode ?? "game");
        BPatrolBox.Text = d.PatrolRadius.ToString();
        BPresetCombo.SelectedItem = PresetValueToLabel(d.NativeAutoPreset);
        if (BPresetCombo.SelectedIndex < 0) BPresetCombo.SelectedIndex = 0;
        _backupAutoCfg = d.NativeAutoConfig.HasValue && d.NativeAutoConfig.Value.ValueKind == JsonValueKind.Object ? d.NativeAutoConfig.Value.Clone() : null;
        RenderAutoBadges(BackupAutoBadgesWrap, ClearBackupAutoBtn, _backupAutoCfg);
    }

    private static void RenderAutoBadges(WrapPanel? panel, Button? clearBtn, JsonElement? cfg)
    {
        if (panel == null) return;
        panel.Children.Clear();
        var badges = GroupAutoSettingsWindow.BuildPatchBadges(cfg);
        if (clearBtn != null) clearBtn.Visibility = badges.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        if (badges.Count == 0)
        {
            panel.Children.Add(new TextBlock
            {
                Text = "尚未設定此點專屬 AUTO（抵達時套用上方預設檔或維持角色原本遊戲設定）",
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
            panel.Children.Add(pill);
        }
    }

    private CharSpotDest? ReadPrimary(out string? errMsg)
    {
        errMsg = null;
        if (!MainWindow.TryParseSpotCoordInputs(PMapBox.Text, PXBox.Text, PYBox.Text, out var mapId, out var x, out var y, out errMsg))
            return null;
        int toi = int.TryParse(PToiBox.Text.Trim(), out var tf) ? Math.Clamp(tf, 0, 100) : 0;
        int tp = int.TryParse(PTpBox.Text.Trim(), out var t) ? Math.Max(0, t) : 0;
        if (!mapId.HasValue && toi > 0) mapId = 100 + toi;
        if (!mapId.HasValue && tp <= 0) { errMsg = "請輸入有效的主練功點（地圖 ID 或傳送 ID）。"; return null; }
        if (x.HasValue && y.HasValue) { PXBox.Text = x.Value.ToString(); PYBox.Text = y.Value.ToString(); }
        var preset = PresetComboToValue(PPresetCombo);
        return new CharSpotDest
        {
            SpotName = PNameBox.Text.Trim(),
            MapId = mapId,
            X = x,
            Y = y,
            TeleportId = tp,
            ToiFloor = toi,
            AutoMode = GetComboTag(PAutoCombo, "game"),
            PatrolRadius = int.TryParse(PPatrolBox.Text.Trim(), out var pr) ? Math.Clamp(pr, 0, 60) : 16,
            ArriveRadius = int.TryParse(PArriveBox.Text.Trim(), out var ar) ? Math.Clamp(ar, 1, 20) : 2,
            TightPack = PTightChk.IsChecked == true,
            NativeAutoPreset = preset,
            NativeAutoConfig = _primaryAutoCfg
        };
    }

    private CharSpotDest? ReadPrimary() => ReadPrimary(out _);

    private CharSpotDest? ReadBackup(out string? errMsg)
    {
        errMsg = null;
        if (!MainWindow.TryParseSpotCoordInputs(BMapBox.Text, BXBox.Text, BYBox.Text, out var mapId, out var x, out var y, out errMsg))
            return null;
        int tp = int.TryParse(BTpBox.Text.Trim(), out var t) ? Math.Max(0, t) : 0;
        if (!mapId.HasValue && tp <= 0) return null;
        if (x.HasValue && y.HasValue) { BXBox.Text = x.Value.ToString(); BYBox.Text = y.Value.ToString(); }
        var preset = PresetComboToValue(BPresetCombo);
        return new CharSpotDest
        {
            Enabled = ChkBackupEn.IsChecked == true,
            SpotName = BNameBox.Text.Trim(),
            MapId = mapId,
            X = x,
            Y = y,
            TeleportId = tp,
            ToiFloor = mapId is >= 101 and <= 200 ? mapId.Value - 100 : 0,
            AutoMode = GetComboTag(BAutoCombo, "game"),
            PatrolRadius = int.TryParse(BPatrolBox.Text.Trim(), out var pr) ? Math.Clamp(pr, 0, 60) : 16,
            ArriveRadius = 2,
            NativeAutoPreset = preset,
            NativeAutoConfig = _backupAutoCfg
        };
    }

    private CharSpotDest? ReadBackup() => ReadBackup(out _);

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
        var cur = ReadPrimary();
        FillPrimary(new CharSpotDest
        {
            SpotName = string.IsNullOrWhiteSpace(_char.MapName) ? $"地圖 {_char.MapId}" : _char.MapName,
            MapId = _char.MapId, X = _char.X, Y = _char.Y,
            ToiFloor = _char.MapId is >= 101 and <= 200 ? _char.MapId.Value - 100 : 0,
            AutoMode = _char.EdisonAutoOn ? "edison" : "game", PatrolRadius = cur?.PatrolRadius ?? 16, ArriveRadius = cur?.ArriveRadius ?? 2,
            NativeAutoPreset = cur?.NativeAutoPreset ?? "",
            NativeAutoConfig = cur?.NativeAutoConfig
        });
    }

    private void UseCurBackup_Click(object sender, RoutedEventArgs e)
    {
        if (!_char.MapId.HasValue) { MessageBox.Show("此角色目前沒有有效座標。", "提示"); return; }
        var cur = ReadBackup();
        FillBackup(new CharSpotDest
        {
            Enabled = true, SpotName = string.IsNullOrWhiteSpace(_char.MapName) ? $"地圖 {_char.MapId}" : _char.MapName,
            MapId = _char.MapId, X = _char.X, Y = _char.Y,
            AutoMode = _char.EdisonAutoOn ? "edison" : "game", PatrolRadius = cur?.PatrolRadius ?? 16,
            NativeAutoPreset = cur?.NativeAutoPreset ?? "",
            NativeAutoConfig = cur?.NativeAutoConfig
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

    private async void SaveGlobalFavBtn_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(async () =>
    {
        if (_onSaveGlobalCustomAsync == null) return;
        var p = ReadPrimary();
        if (p == null) { MessageBox.Show("請先填寫有效的主練功點。", "提示"); return; }
        SaveGlobalFavBtn.IsEnabled = false;
        try
        {
            if (await _onSaveGlobalCustomAsync(p))
            {
                SaveGlobalFavBtn.Content = "✓ 已存全域";
                await Task.Delay(1200);
                SaveGlobalFavBtn.Content = "⭐ 存全域常用";
            }
        }
        finally { SaveGlobalFavBtn.IsEnabled = true; }
    }, "儲存全域常用練功點");

    private void CopyFromCharCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_hydrating) return;
        if (CopyFromCharCombo.SelectedItem is not SpotProfileCopyChoice choice) return;
        var src = choice.Profile;
        _hydrating = true;
        try
        {
            if (src.Primary != null) FillPrimary(src.Primary);
            if (src.Backup != null && src.Backup.Enabled)
            {
                FillBackup(src.Backup);
                ChkBackupEn.IsChecked = true;
                BackupFieldsPanel.Opacity = 1.0;
            }
            else
            {
                ChkBackupEn.IsChecked = false;
                BackupFieldsPanel.Opacity = 0.52;
            }
            SelectComboTag(OnLimitCombo, src.OnLimitAction ?? "rest");
            SelectComboTag(RoutePolicyCombo, string.IsNullOrWhiteSpace(src.RoutePolicy) ? "retry-2-switch" : src.RoutePolicy);
            ChkPvpSwitchBackup.IsChecked = src.SwitchBackupOnPvpTown;
            AutoReturnMinBox.Text = src.AutoReturnPrimaryMin.ToString();
            SelectComboTag(BackupPvpCombo, src.BackupPvpAction ?? "rest");
            SelectComboTag(DriftModeCombo, src.DriftMode ?? "");
            DriftBox.Text = src.DriftRadius?.ToString() ?? "";
            FreeHuntMinBox.Text = Math.Clamp(src.FreeHuntReturnMin > 0 ? src.FreeHuntReturnMin : 10, 1, 720).ToString();
            MaxRetBox.Text = src.MaxReturns?.ToString() ?? "";
            DelayBox.Text = src.RetryDelaySec?.ToString() ?? "";
            MinHpBox.Text = src.MinHpToReturnPct.ToString();
            MinGoldBox.Text = src.MinGoldToDepart.ToString();
            if (ChkCountLeashAsDrift != null) ChkCountLeashAsDrift.IsChecked = src.CountLeashAsDrift;
            if (MinMpBox != null) MinMpBox.Text = src.MinMpToReturnPct.ToString();
            if (MaxWeightBox != null) MaxWeightBox.Text = src.MaxWeightToDepartPct.ToString();
            if (LowYieldMinBox != null) LowYieldMinBox.Text = src.LowYieldFailoverMin.ToString();
            if (MaxCrowdBox != null) MaxCrowdBox.Text = src.MaxCrowdPlayers.ToString();
            if (CrowdMinBox != null) CrowdMinBox.Text = Math.Max(1, src.CrowdFailoverMin).ToString();
            if (EvadeHostilesBox != null) EvadeHostilesBox.Text = src.EvadeHostilesCount.ToString();
            if (RotateMinBox != null) RotateMinBox.Text = src.RotateIntervalMin.ToString();
            if (MinHpPotsBox != null) MinHpPotsBox.Text = src.MinHpPotsToDepart.ToString();
            if (MinTpScrollsBox != null) MinTpScrollsBox.Text = src.MinTpScrollsToDepart.ToString();
            ChkSched.IsChecked = src.ScheduleEnabled;
            HoursBox.Text = string.IsNullOrWhiteSpace(src.ActiveHours) ? "00:00-24:00" : src.ActiveHours;
            if (!string.IsNullOrWhiteSpace(src.GroupTag)) GroupBox.Text = src.GroupTag;
            CopyFromCharCombo.SelectedIndex = 0;
        }
        finally { _hydrating = false; }
    }

    private void NudgePrimaryCoord_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string raw) return;
        var parts = raw.Split(',');
        if (parts.Length != 2 || !int.TryParse(parts[0], out var dx) || !int.TryParse(parts[1], out var dy)) return;
        var curX = int.TryParse(PXBox.Text.Trim(), out var x) && x > 0 ? x : (_char.X ?? 0);
        var curY = int.TryParse(PYBox.Text.Trim(), out var y) && y > 0 ? y : (_char.Y ?? 0);
        if (curX <= 0 && curY <= 0) { MessageBox.Show("請先填入或帶入有效座標才能微調。", "提示"); return; }
        PXBox.Text = Math.Max(1, curX + dx).ToString();
        PYBox.Text = Math.Max(1, curY + dy).ToString();
    }

    private void GuardPreset_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string preset) return;
        if (preset == "freemap")
        {
            SelectComboTag(DriftModeCombo, "free-map");
            DriftBox.Text = "0";
            ChkCountLeashAsDrift.IsChecked = false;
            MaxRetBox.Text = "3";
            DelayBox.Text = "8";
            MinHpBox.Text = "60";
            MinMpBox.Text = "0";
            SelectComboTag(OnLimitCombo, "fallback");
        }
        else if (preset == "guardfree")
        {
            SelectComboTag(DriftModeCombo, "guard-free");
            DriftBox.Text = "0";
            FreeHuntMinBox.Text = "10";
            ChkCountLeashAsDrift.IsChecked = false;
            ChkPvpSwitchBackup.IsChecked = false;
            MaxRetBox.Text = "0";
            DelayBox.Text = "8";
            MinHpBox.Text = "60";
            MinMpBox.Text = "0";
            SelectComboTag(OnLimitCombo, "keep");
        }
        else if (preset == "caster")
        {
            SelectComboTag(DriftModeCombo, "free-map");
            DriftBox.Text = "0";
            ChkCountLeashAsDrift.IsChecked = false;
            MaxRetBox.Text = "3";
            DelayBox.Text = "8";
            MinHpBox.Text = "70";
            MinMpBox.Text = "65";
            MaxWeightBox.Text = "75";
            SelectComboTag(OnLimitCombo, "fallback");
        }
        else if (preset == "safe")
        {
            DriftBox.Text = "24";
            MaxRetBox.Text = "2";
            DelayBox.Text = "10";
            MinHpBox.Text = "70";
            SelectComboTag(OnLimitCombo, "fallback");
        }
        else if (preset == "aggro")
        {
            DriftBox.Text = "32";
            MaxRetBox.Text = "5";
            DelayBox.Text = "6";
            MinHpBox.Text = "55";
            SelectComboTag(OnLimitCombo, "keep");
        }
        else if (preset == "steady")
        {
            DriftBox.Text = "28";
            MaxRetBox.Text = "3";
            DelayBox.Text = "8";
            MinHpBox.Text = "65";
            SelectComboTag(OnLimitCombo, "rest");
        }
    }

    private void SchedPreset_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string hrs) return;
        HoursBox.Text = hrs;
        ChkSched.IsChecked = hrs != "00:00-24:00";
    }

    private void EditPrimaryAuto_Click(object sender, RoutedEventArgs e)
    {
        if (_onEditSpotAuto == null) return;
        var spotTitle = $"主點：{(string.IsNullOrWhiteSpace(PNameBox.Text) ? $"圖{PMapBox.Text}" : PNameBox.Text.Trim())}（{Fmt.CleanCharName(_char.CharName)}）";
        var res = _onEditSpotAuto(spotTitle, _primaryAutoCfg, _char.TabId);
        if (!res.Accepted) return;
        _primaryAutoCfg = res.Cleared ? null : res.Patch;
        RenderAutoBadges(PrimaryAutoBadgesWrap, ClearPrimaryAutoBtn, _primaryAutoCfg);
    }

    private void EditBackupAuto_Click(object sender, RoutedEventArgs e)
    {
        if (_onEditSpotAuto == null) return;
        var spotTitle = $"備用點：{(string.IsNullOrWhiteSpace(BNameBox.Text) ? $"圖{BMapBox.Text}" : BNameBox.Text.Trim())}（{Fmt.CleanCharName(_char.CharName)}）";
        var res = _onEditSpotAuto(spotTitle, _backupAutoCfg ?? _primaryAutoCfg, _char.TabId);
        if (!res.Accepted) return;
        _backupAutoCfg = res.Cleared ? null : res.Patch;
        if (_backupAutoCfg != null) { ChkBackupEn.IsChecked = true; BackupFieldsPanel.Opacity = 1.0; }
        RenderAutoBadges(BackupAutoBadgesWrap, ClearBackupAutoBtn, _backupAutoCfg);
    }

    private void QuickPrimaryAutoScenario_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string key) return;
        _primaryAutoCfg = GroupAutoSettingsWindow.ToJsonElement(GroupAutoSettingsWindow.BuildScenarioPatch(key));
        RenderAutoBadges(PrimaryAutoBadgesWrap, ClearPrimaryAutoBtn, _primaryAutoCfg);
    }

    private void QuickBackupAutoScenario_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string key) return;
        _backupAutoCfg = GroupAutoSettingsWindow.ToJsonElement(GroupAutoSettingsWindow.BuildScenarioPatch(key));
        ChkBackupEn.IsChecked = true;
        BackupFieldsPanel.Opacity = 1.0;
        RenderAutoBadges(BackupAutoBadgesWrap, ClearBackupAutoBtn, _backupAutoCfg);
    }

    private void GrabLivePrimaryAuto_Click(object sender, RoutedEventArgs e)
    {
        var live = GroupAutoSettingsWindow.ExtractPatchFromCharLive(_char);
        if (live == null) { MessageBox.Show("此角色尚未回報遊戲內建 AUTO 設定，請確認角色已進遊戲。", "提示"); return; }
        _primaryAutoCfg = GroupAutoSettingsWindow.ToJsonElement(live);
        RenderAutoBadges(PrimaryAutoBadgesWrap, ClearPrimaryAutoBtn, _primaryAutoCfg);
    }

    private void GrabLiveBackupAuto_Click(object sender, RoutedEventArgs e)
    {
        var live = GroupAutoSettingsWindow.ExtractPatchFromCharLive(_char);
        if (live == null) { MessageBox.Show("此角色尚未回報遊戲內建 AUTO 設定，請確認角色已進遊戲。", "提示"); return; }
        _backupAutoCfg = GroupAutoSettingsWindow.ToJsonElement(live);
        ChkBackupEn.IsChecked = true;
        BackupFieldsPanel.Opacity = 1.0;
        RenderAutoBadges(BackupAutoBadgesWrap, ClearBackupAutoBtn, _backupAutoCfg);
    }

    private void CopyPrimaryAutoToBackup_Click(object sender, RoutedEventArgs e)
    {
        if (!_primaryAutoCfg.HasValue) { MessageBox.Show("主點尚未設定專屬 AUTO。", "提示"); return; }
        _backupAutoCfg = _primaryAutoCfg.Value.Clone();
        ChkBackupEn.IsChecked = true;
        BackupFieldsPanel.Opacity = 1.0;
        RenderAutoBadges(BackupAutoBadgesWrap, ClearBackupAutoBtn, _backupAutoCfg);
    }

    private void ClearPrimaryAuto_Click(object sender, RoutedEventArgs e)
    {
        _primaryAutoCfg = null;
        RenderAutoBadges(PrimaryAutoBadgesWrap, ClearPrimaryAutoBtn, _primaryAutoCfg);
    }

    private void ClearBackupAuto_Click(object sender, RoutedEventArgs e)
    {
        _backupAutoCfg = null;
        RenderAutoBadges(BackupAutoBadgesWrap, ClearBackupAutoBtn, _backupAutoCfg);
    }

    private async Task SubmitAsync(bool dispatchNow, bool alsoCopyToChecked = false)
    {
        var p = ReadPrimary(out var pErr);
        if (p == null) { MessageBox.Show(pErr ?? "請輸入有效的主練功點（地圖 ID 或傳送 ID）。", "提示"); return; }
        var bk = ReadBackup(out var bErr);
        if (!string.IsNullOrEmpty(bErr) && ChkBackupEn.IsChecked == true)
        {
            MessageBox.Show($"備用練功點無效：{bErr}", "提示");
            return;
        }
        var driftModeVal = GetComboTag(DriftModeCombo, "");
        if (driftModeVal == "anchor")
        {
            p.PatrolRadius = 0;
            if (bk != null) bk.PatrolRadius = 0;
        }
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
                ["backup"] = bk,
                ["favorites"] = _favs,
                ["driftMode"] = driftModeVal,
                ["driftRadius"] = int.TryParse(DriftBox.Text.Trim(), out var dr) ? (object)(dr <= 0 ? 0 : Math.Clamp(dr, 6, 300)) : null,
                ["freeHuntReturnMin"] = int.TryParse(FreeHuntMinBox.Text.Trim(), out var fhm) ? Math.Clamp(fhm, 1, 720) : 10,
                ["countLeashAsDrift"] = ChkCountLeashAsDrift.IsChecked == true,
                ["maxReturns"] = int.TryParse(MaxRetBox.Text.Trim(), out var mr) ? (object)Math.Clamp(mr, 0, 50) : null,
                ["retryDelaySec"] = int.TryParse(DelayBox.Text.Trim(), out var dl) ? (object)Math.Clamp(dl, 2, 120) : null,
                ["onLimitAction"] = GetComboTag(OnLimitCombo, "rest"),
                ["routePolicy"] = GetComboTag(RoutePolicyCombo, "retry-2-switch"),
                ["switchBackupOnPvpTown"] = ChkPvpSwitchBackup.IsChecked == true,
                ["autoReturnPrimaryMin"] = int.TryParse(AutoReturnMinBox.Text.Trim(), out var arm) ? Math.Clamp(arm, 0, 720) : 0,
                ["backupPvpAction"] = GetComboTag(BackupPvpCombo, "rest"),
                ["minHpToReturnPct"] = int.TryParse(MinHpBox.Text.Trim(), out var mh) ? Math.Clamp(mh, 0, 95) : 60,
                ["minMpToReturnPct"] = int.TryParse(MinMpBox.Text.Trim(), out var mmp) ? Math.Clamp(mmp, 0, 95) : 0,
                ["maxWeightToDepartPct"] = int.TryParse(MaxWeightBox.Text.Trim(), out var mw) ? Math.Clamp(mw, 0, 98) : 0,
                ["lowYieldFailoverMin"] = int.TryParse(LowYieldMinBox.Text.Trim(), out var ly) ? Math.Clamp(ly, 0, 120) : 0,
                ["maxCrowdPlayers"] = int.TryParse(MaxCrowdBox.Text.Trim(), out var mcr) ? Math.Clamp(mcr, 0, 50) : 0,
                ["crowdFailoverMin"] = int.TryParse(CrowdMinBox.Text.Trim(), out var crm) ? Math.Clamp(crm, 1, 60) : 5,
                ["evadeHostilesCount"] = int.TryParse(EvadeHostilesBox.Text.Trim(), out var evh) ? Math.Clamp(evh, 0, 20) : 0,
                ["rotateIntervalMin"] = int.TryParse(RotateMinBox.Text.Trim(), out var rtm) ? Math.Clamp(rtm, 0, 720) : 0,
                ["minHpPotsToDepart"] = int.TryParse(MinHpPotsBox.Text.Trim(), out var mhp) ? Math.Clamp(mhp, 0, 1000) : 0,
                ["minTpScrollsToDepart"] = int.TryParse(MinTpScrollsBox.Text.Trim(), out var mtp) ? Math.Clamp(mtp, 0, 1000) : 0,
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

    private async void SaveOnlyBtn_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(() => SubmitAsync(false), "儲存練功點設定");
    private async void SaveGoBtn_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(() => SubmitAsync(true), "儲存並出發練功點");
    private async void SaveApplyCheckedBtn_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(() => SubmitAsync(false, alsoCopyToChecked: true), "儲存並套用至勾選角色");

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

    private async void ClearBtn_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(async () =>
    {
        if (MessageBox.Show($"確定要清除「{Fmt.CleanCharName(_char.CharName)}」的專屬練功點嗎？", "確認清除", MessageBoxButton.YesNo) != MessageBoxResult.Yes) return;
        var ck = string.IsNullOrWhiteSpace(_char.CharKey) ? _char.TabId : _char.CharKey;
        if (await _onSaveAsync(new Dictionary<string, object?> { ["charKey"] = ck, ["remove"] = true })) Close();
    }, "清除專屬練功點");

    private async void ResetTrackBtn_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(async () =>
    {
        var ck = string.IsNullOrWhiteSpace(_char.CharKey) ? _char.TabId : _char.CharKey;
        await _onResetTrackAsync(ck);
    }, "重置守衛追蹤");

    private void NudgeBackupCoord_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string tag) return;
        var parts = tag.Split(',');
        if (parts.Length != 2 || !int.TryParse(parts[0], out var dx) || !int.TryParse(parts[1], out var dy)) return;
        var curX = int.TryParse(BXBox.Text.Trim(), out var x) && x > 0 ? x : (_char.X ?? 0);
        var curY = int.TryParse(BYBox.Text.Trim(), out var y) && y > 0 ? y : (_char.Y ?? 0);
        if (curX <= 0 || curY <= 0) return;
        BXBox.Text = Math.Max(1, curX + dx).ToString();
        BYBox.Text = Math.Max(1, curY + dy).ToString();
        ChkBackupEn.IsChecked = true;
        BackupFieldsPanel.Opacity = 1.0;
    }

    private void OpenPrimaryCoordEditor_Click(object sender, RoutedEventArgs e)
    {
        int? m = int.TryParse(PMapBox.Text.Trim(), out var mv) && mv >= 0 ? mv : _char.MapId;
        int? x = int.TryParse(PXBox.Text.Trim(), out var xv) && xv > 0 ? xv : null;
        int? y = int.TryParse(PYBox.Text.Trim(), out var yv) && yv > 0 ? yv : null;
        int patrol = int.TryParse(PPatrolBox.Text.Trim(), out var pr) ? pr : 16;
        int arrive = int.TryParse(PArriveBox.Text.Trim(), out var ar) ? ar : 2;
        int drift = int.TryParse(DriftBox.Text.Trim(), out var dr) ? dr : 28;
        var dlg = new SpotCoordEditorWindow($"主點：{Fmt.CleanCharName(_char.CharName)}", m, x, y, _liveChars, patrol, arrive, drift, 2, showApplyGoButton: false) { Owner = this };
        if (dlg.ShowDialog() == true && dlg.Result.Accepted)
        {
            if (dlg.Result.MapId.HasValue) PMapBox.Text = dlg.Result.MapId.Value.ToString();
            PXBox.Text = dlg.Result.X?.ToString() ?? "";
            PYBox.Text = dlg.Result.Y?.ToString() ?? "";
        }
    }

    private void OpenBackupCoordEditor_Click(object sender, RoutedEventArgs e)
    {
        int? m = int.TryParse(BMapBox.Text.Trim(), out var mv) && mv >= 0 ? mv : _char.MapId;
        int? x = int.TryParse(BXBox.Text.Trim(), out var xv) && xv > 0 ? xv : null;
        int? y = int.TryParse(BYBox.Text.Trim(), out var yv) && yv > 0 ? yv : null;
        int patrol = int.TryParse(BPatrolBox.Text.Trim(), out var pr) ? pr : 16;
        int drift = int.TryParse(DriftBox.Text.Trim(), out var dr) ? dr : 28;
        var dlg = new SpotCoordEditorWindow($"備用點：{Fmt.CleanCharName(_char.CharName)}", m, x, y, _liveChars, patrol, 2, drift, 2, showApplyGoButton: false) { Owner = this };
        if (dlg.ShowDialog() == true && dlg.Result.Accepted)
        {
            if (dlg.Result.MapId.HasValue) BMapBox.Text = dlg.Result.MapId.Value.ToString();
            BXBox.Text = dlg.Result.X?.ToString() ?? "";
            BYBox.Text = dlg.Result.Y?.ToString() ?? "";
            ChkBackupEn.IsChecked = true;
            BackupFieldsPanel.Opacity = 1.0;
        }
    }

    private void CloseBtn_Click(object sender, RoutedEventArgs e) => Close();
}
