using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;

namespace EdisonMonitor;

public partial class MainWindow
{
    private sealed record SavedSelectionGroup(string Name, List<string> Keys, long SavedAt);
    private sealed record SavedBagRuleEntry(int Tid, string Name, string Mode);
    private sealed record SavedBagPreset(string Name, List<SavedBagRuleEntry> Rules, long SavedAt);
    private sealed record SavedPetPreset(
        string Name,
        bool ApplyHeal, int HealPct, string HealMethodTag, string FallbackPotTag,
        bool ApplyGreen, bool GreenOn, string GreenModeTag,
        bool ApplyLifecycle, bool ReviveOn, string ReviveModeTag, bool SummonOn,
        bool ApplyGlobal, int PetMpPct, bool DeathPauseOn, string BattleModeTag,
        long SavedAt);

    private static string SelectionGroupsPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "EdisonMonitor", "selection-groups.json");
    private static string BagPresetsPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "EdisonMonitor", "bag-presets.json");
    private static string PetPresetsPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "EdisonMonitor", "pet-presets.json");

    private readonly List<SavedSelectionGroup> _savedSelectionGroups = new();
    private readonly List<SavedBagPreset> _savedBagPresets = new();
    private readonly List<SavedPetPreset> _savedPetPresets = new();
    private string _cohortFilterTag = "all";
    private bool _cohortFilterUpdating;
    private string _savedGroupsChipSig = "";
    private int _bagLastAnchorTid;

    private void LoadSelectionGroups()
    {
        _savedSelectionGroups.Clear();
        try
        {
            if (File.Exists(SelectionGroupsPath))
            {
                var list = JsonSerializer.Deserialize<List<SavedSelectionGroup>>(File.ReadAllText(SelectionGroupsPath));
                if (list != null)
                {
                    foreach (var g in list)
                    {
                        if (!string.IsNullOrWhiteSpace(g.Name) && g.Keys != null && g.Keys.Count > 0)
                            _savedSelectionGroups.Add(g);
                    }
                }
            }
        }
        catch (Exception ex)
        {
            System.Diagnostics.Debug.WriteLine($"LoadSelectionGroups: {ex.Message}");
        }
        LoadBagPresets();
        LoadPetPresets();
        RefreshSavedGroupsChipBar(force: true);
    }

    private void SaveSelectionGroups()
    {
        try
        {
            var path = SelectionGroupsPath;
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, JsonSerializer.Serialize(_savedSelectionGroups));
        }
        catch (Exception ex)
        {
            System.Diagnostics.Debug.WriteLine($"SaveSelectionGroups: {ex.Message}");
        }
        RefreshSavedGroupsChipBar(force: true);
    }

    private void RefreshSavedGroupsChipBar(bool force = false)
    {
        if (SavedGroupsChipBar == null || SavedGroupsChipPanel == null) return;
        if (_savedSelectionGroups.Count == 0)
        {
            SavedGroupsChipBar.Visibility = Visibility.Collapsed;
            _savedGroupsChipSig = "";
            return;
        }
        var liveKeys = new HashSet<string>(_latestChars.Select(KeyOf), StringComparer.Ordinal);
        var sig = string.Join("|", _savedSelectionGroups.Select((g, i) => $"{i}:{g.Name}:{g.Keys.Count(k => liveKeys.Contains(k))}/{g.Keys.Count}"));
        if (!force && string.Equals(sig, _savedGroupsChipSig, StringComparison.Ordinal)) return;
        _savedGroupsChipSig = sig;

        SavedGroupsChipBar.Visibility = Visibility.Visible;
        SavedGroupsChipPanel.Children.Clear();
        SavedGroupsChipPanel.Children.Add(new TextBlock
        {
            Text = "⭐ 選組 (Ctrl+1~9)：",
            Foreground = Fmt.BrushOf("#93C5FD"),
            FontSize = 10.5,
            FontWeight = FontWeights.Bold,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(2, 0, 6, 0)
        });

        var chipStyle = TryFindResource("DarkBtn") as Style;
        for (int i = 0; i < _savedSelectionGroups.Count; i++)
        {
            var grp = _savedSelectionGroups[i];
            var idx = i;
            var hits = grp.Keys.Count(k => liveKeys.Contains(k));
            var kbdPrefix = idx < 9 ? $"[{idx + 1}] " : "";
            var btn = new Button
            {
                Content = $"{kbdPrefix}{grp.Name} ({hits})",
                Style = chipStyle,
                Padding = new Thickness(7, 2, 7, 2),
                FontSize = 10.5,
                Margin = new Thickness(0, 0, 4, 0),
                Foreground = Fmt.BrushOf(hits > 0 ? "#FDE68A" : "#7E8DA6"),
                ToolTip = $"左鍵載入「{grp.Name}」({hits}/{grp.Keys.Count} 在線)" + (idx < 9 ? $" · 快捷鍵 Ctrl+{idx + 1}" : "") + "\n按住 Shift 點擊為加選 · 右鍵可刪除此組合"
            };
            btn.Click += (_, _) => ApplySavedSelectionGroup(grp, Keyboard.Modifiers.HasFlag(ModifierKeys.Shift));
            btn.MouseRightButtonUp += (_, ev) =>
            {
                ev.Handled = true;
                if (MessageBox.Show($"刪除常用選取組合「{grp.Name}」？", "確認刪除", MessageBoxButton.YesNo, MessageBoxImage.Question) == MessageBoxResult.Yes)
                {
                    _savedSelectionGroups.RemoveAll(x => string.Equals(x.Name, grp.Name, StringComparison.OrdinalIgnoreCase));
                    SaveSelectionGroups();
                    ShowToast($"🗑 已刪除選取組合「{grp.Name}」", 3);
                }
            };
            SavedGroupsChipPanel.Children.Add(btn);
        }

        var addBtn = new Button
        {
            Content = "＋存勾選",
            Style = TryFindResource("SkyBtn") as Style,
            Padding = new Thickness(6, 2, 6, 2),
            FontSize = 10.5,
            Margin = new Thickness(2, 0, 0, 0),
            ToolTip = "將目前勾選清單存成新的常用選取組合"
        };
        addBtn.Click += (_, _) => PromptSaveSelectionGroup();
        SavedGroupsChipPanel.Children.Add(addBtn);
    }

    private bool ApplySavedGroupByIndex(int zeroBasedIndex, bool additive)
    {
        if (zeroBasedIndex < 0 || zeroBasedIndex >= _savedSelectionGroups.Count) return false;
        ApplySavedSelectionGroup(_savedSelectionGroups[zeroBasedIndex], additive);
        return true;
    }

    private void SyncCohortFilterCombo()
    {
        if (CohortFilterCombo == null) return;
        var classes = _latestChars.Select(GetCharClassLabel).Where(s => !string.IsNullOrEmpty(s)).Distinct(StringComparer.Ordinal).OrderBy(s => s).ToList();
        var groups = _latestChars.Select(GetCharGroupTag).Where(s => !string.IsNullOrEmpty(s)).Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(s => s).ToList();
        var sig = string.Join(",", classes) + "|" + string.Join(",", groups);
        if (Equals(CohortFilterCombo.Tag as string, sig)) return;

        _cohortFilterUpdating = true;
        try
        {
            CohortFilterCombo.Tag = sig;
            CohortFilterCombo.Items.Clear();
            CohortFilterCombo.Items.Add(new ComboBoxItem { Content = "分群 · 全部", Tag = "all" });
            foreach (var cls in classes)
                CohortFilterCombo.Items.Add(new ComboBoxItem { Content = $"⚔ {cls}", Tag = "cls:" + cls });
            foreach (var grp in groups)
                CohortFilterCombo.Items.Add(new ComboBoxItem { Content = $"🏷 #{grp}", Tag = "grp:" + grp });

            int selIdx = 0;
            for (int i = 0; i < CohortFilterCombo.Items.Count; i++)
            {
                if (CohortFilterCombo.Items[i] is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), _cohortFilterTag, StringComparison.OrdinalIgnoreCase))
                {
                    selIdx = i;
                    break;
                }
            }
            if (selIdx == 0 && _cohortFilterTag != "all") _cohortFilterTag = "all";
            CohortFilterCombo.SelectedIndex = selIdx;
        }
        finally { _cohortFilterUpdating = false; }
    }

    private void CohortFilterCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_cohortFilterUpdating || !IsLoaded) return;
        _cohortFilterTag = (CohortFilterCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all";
        RefreshGridView();
    }

    private bool MatchesCohortFilter(CharacterTelemetry c)
    {
        if (string.IsNullOrEmpty(_cohortFilterTag) || _cohortFilterTag == "all") return true;
        if (_cohortFilterTag.StartsWith("cls:", StringComparison.Ordinal))
            return string.Equals(GetCharClassLabel(c), _cohortFilterTag[4..], StringComparison.Ordinal);
        if (_cohortFilterTag.StartsWith("grp:", StringComparison.Ordinal))
            return string.Equals(GetCharGroupTag(c), _cohortFilterTag[4..], StringComparison.OrdinalIgnoreCase);
        return true;
    }

    // ==================== Shortcut Cheat-Sheet Overlay (F1) ====================
    private void ToggleShortcutHelpOverlay()
    {
        if (ShortcutHelpOverlay == null) return;
        if (ShortcutHelpOverlay.Visibility == Visibility.Visible) ShortcutHelpOverlay.Visibility = Visibility.Collapsed;
        else
        {
            CloseCmdK();
            CloseRadialWheel();
            ShortcutHelpOverlay.Visibility = Visibility.Visible;
        }
    }
    private void ShortcutHelpBtn_Click(object sender, RoutedEventArgs e) => ToggleShortcutHelpOverlay();
    private void ShortcutHelpCloseBtn_Click(object sender, RoutedEventArgs e) { if (ShortcutHelpOverlay != null) ShortcutHelpOverlay.Visibility = Visibility.Collapsed; }
    private void ShortcutHelpOverlay_MouseDown(object sender, MouseButtonEventArgs e) { if (ShortcutHelpOverlay != null) ShortcutHelpOverlay.Visibility = Visibility.Collapsed; }
    private void ShortcutHelpCard_MouseDown(object sender, MouseButtonEventArgs e) => e.Handled = true;

    private static DependencyObject? SafeParent(DependencyObject? d)
    {
        if (d == null) return null;
        if (d is Visual || d is System.Windows.Media.Media3D.Visual3D)
            return VisualTreeHelper.GetParent(d);
        return LogicalTreeHelper.GetParent(d);
    }

    private static T? FindVisualAncestor<T>(DependencyObject? d) where T : DependencyObject
    {
        while (d != null)
        {
            if (d is T match) return match;
            d = SafeParent(d);
        }
        return null;
    }

    private string GetCharGroupTag(CharacterTelemetry c)
    {
        var ck = KeyOf(c);
        if (!string.IsNullOrWhiteSpace(ck) && _charSpots.Spots != null && _charSpots.Spots.TryGetValue(ck, out var prof) && !string.IsNullOrWhiteSpace(prof.GroupTag))
            return prof.GroupTag.Trim();
        var acct = _loginMgrData?.Accounts?.FirstOrDefault(a =>
            (!string.IsNullOrWhiteSpace(c.TabId) && string.Equals(a.BoundTabId, c.TabId, StringComparison.Ordinal)) ||
            (!string.IsNullOrWhiteSpace(a.CharName) && string.Equals(a.CharName, StripCloudPrefix(c.CharName), StringComparison.OrdinalIgnoreCase)));
        return acct?.GroupTag?.Trim() ?? "";
    }

    private static string GetCharClassLabel(CharacterTelemetry c)
    {
        if (!string.IsNullOrWhiteSpace(c.ClassName)) return c.ClassName.Trim();
        return c.ClassType switch
        {
            0 => "王族",
            1 => "騎士",
            2 => "妖精",
            3 => "法師",
            4 => "黑暗妖精",
            _ => ""
        };
    }

    private void ApplyPredicateSelection(Func<CharacterRowViewModel, bool> predicate, string label, bool additive)
    {
        if (!additive)
        {
            _checkedKeys.Clear();
            foreach (var vm in _rowByKey.Values) vm.SetCheckedSilent(false);
        }
        int matched = 0;
        foreach (var r in _rows)
        {
            if (predicate(r))
            {
                r.SetCheckedSilent(true);
                _checkedKeys.Add(r.Key);
                matched++;
            }
        }
        UpdateSelectionScopeUi();
        var modeTxt = additive ? "已加選" : "已勾選";
        ShowToast(matched > 0
            ? $"🎯 {modeTxt}「{label}」{matched} 隻（目前共已選 {GetCheckedLiveChars().Count} 隻）"
            : $"⚠ 目前列表中沒有符合「{label}」的角色", 3.5);
    }

    private void ApplySavedSelectionGroup(SavedSelectionGroup grp, bool additive)
    {
        var keySet = new HashSet<string>(grp.Keys, StringComparer.Ordinal);
        if (!additive)
        {
            _checkedKeys.Clear();
            foreach (var vm in _rowByKey.Values) vm.SetCheckedSilent(false);
        }
        int liveMatched = 0;
        foreach (var k in keySet)
        {
            _checkedKeys.Add(k);
            if (_rowByKey.TryGetValue(k, out var vm))
            {
                vm.SetCheckedSilent(true);
                liveMatched++;
            }
        }
        UpdateSelectionScopeUi();
        ShowToast($"⭐ {(additive ? "已加選" : "已載入")}選取組合「{grp.Name}」（列表中命中 {liveMatched}/{keySet.Count} 隻）", 3.8);
    }

    private void PromptSaveSelectionGroup()
    {
        var live = GetCheckedLiveChars();
        if (_checkedKeys.Count == 0)
        {
            ShowToast("⚠ 請先勾選至少 1 個角色再儲存為選取組合", 3.5);
            return;
        }
        var defName = live.Count > 0 ? $"自訂組 ({live.Count}隻)" : $"自訂組 ({_checkedKeys.Count}隻)";
        var nm = PromptSimpleInput("儲存常用選取組合", "輸入此選取組合的名稱（之後可從「分群／選組」或 Ctrl+K 一鍵套用）：", defName);
        if (string.IsNullOrWhiteSpace(nm)) return;
        var clean = nm.Trim();
        var keys = _checkedKeys.Distinct(StringComparer.Ordinal).ToList();
        var idx = _savedSelectionGroups.FindIndex(g => string.Equals(g.Name, clean, StringComparison.OrdinalIgnoreCase));
        var item = new SavedSelectionGroup(clean, keys, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        if (idx >= 0) _savedSelectionGroups[idx] = item;
        else _savedSelectionGroups.Insert(0, item);
        if (_savedSelectionGroups.Count > 20) _savedSelectionGroups.RemoveRange(20, _savedSelectionGroups.Count - 20);
        SaveSelectionGroups();
        ShowToast($"⭐ 已儲存選取組合「{clean}」（共 {keys.Count} 個帳號）", 4);
    }

    private void CohortSelectBtn_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn) return;
        var menu = new ContextMenu
        {
            Style = TryFindResource("DarkMenu") as Style,
            PlacementTarget = btn,
            Placement = PlacementMode.Bottom
        };
        var itemStyle = TryFindResource("DarkMenuItem") as Style;
        var sepStyle = TryFindResource("DarkMenuSep") as Style;

        MenuItem MakeItem(string header, Action<bool> onClick, string? tip = null)
        {
            var mi = new MenuItem { Header = header, Style = itemStyle };
            if (!string.IsNullOrWhiteSpace(tip)) mi.ToolTip = tip;
            mi.Click += (_, _) => onClick(Keyboard.Modifiers.HasFlag(ModifierKeys.Shift));
            return mi;
        }

        void AddSep() => menu.Items.Add(new Separator { Style = sepStyle });

        // 1. Saved Selection Groups
        menu.Items.Add(MakeItem("💾 儲存目前勾選為常用組合...", _ => PromptSaveSelectionGroup(), "將目前勾選清單存成可重複一鍵選取的群組"));
        if (_savedSelectionGroups.Count > 0)
        {
            foreach (var g in _savedSelectionGroups)
            {
                var grp = g;
                var liveHits = _latestChars.Count(c => grp.Keys.Contains(KeyOf(c)));
                menu.Items.Add(MakeItem($"⭐ {grp.Name}  ({liveHits}/{grp.Keys.Count} 在線)", add => ApplySavedSelectionGroup(grp, add), "點擊載入此組合（按住 Shift 點擊為加選）"));
            }
            var delMenu = new MenuItem { Header = "🗑 刪除已存選取組合", Style = itemStyle };
            foreach (var g in _savedSelectionGroups)
            {
                var grp = g;
                var dm = new MenuItem { Header = $"✕ 刪除「{grp.Name}」", Style = itemStyle };
                dm.Click += (_, _) =>
                {
                    _savedSelectionGroups.RemoveAll(x => string.Equals(x.Name, grp.Name, StringComparison.OrdinalIgnoreCase));
                    SaveSelectionGroups();
                    ShowToast($"🗑 已刪除選取組合「{grp.Name}」", 3);
                };
                delMenu.Items.Add(dm);
            }
            menu.Items.Add(delMenu);
        }

        // 2. Select by Class
        var classGroups = _rows
            .Select(r => (Row: r, Cls: GetCharClassLabel(r.Raw)))
            .Where(x => !string.IsNullOrEmpty(x.Cls))
            .GroupBy(x => x.Cls, StringComparer.Ordinal)
            .OrderByDescending(g => g.Count())
            .ToList();
        if (classGroups.Count > 0)
        {
            AddSep();
            foreach (var cg in classGroups)
            {
                var cls = cg.Key;
                menu.Items.Add(MakeItem($"⚔ 同職業：{cls}  ({cg.Count()} 隻)", add => ApplyPredicateSelection(r => string.Equals(GetCharClassLabel(r.Raw), cls, StringComparison.Ordinal), $"職業 {cls}", add), "點選勾選該職業所有顯示帳號（按住 Shift 點擊為加選）"));
            }
        }

        // 3. Select by GroupTag
        var tagGroups = _rows
            .Select(r => (Row: r, Tag: GetCharGroupTag(r.Raw)))
            .Where(x => !string.IsNullOrEmpty(x.Tag))
            .GroupBy(x => x.Tag, StringComparer.OrdinalIgnoreCase)
            .OrderByDescending(g => g.Count())
            .ToList();
        if (tagGroups.Count > 0)
        {
            AddSep();
            foreach (var tg in tagGroups)
            {
                var tag = tg.Key;
                menu.Items.Add(MakeItem($"🏷 同分組：{tag}  ({tg.Count()} 隻)", add => ApplyPredicateSelection(r => string.Equals(GetCharGroupTag(r.Raw), tag, StringComparison.OrdinalIgnoreCase), $"分組 {tag}", add), "點選勾選此練功／登入分組的所有顯示帳號（按住 Shift 為加選）"));
            }
        }

        // 4. Select by Host
        var hostGroups = _rows
            .GroupBy(r => string.IsNullOrWhiteSpace(r.Raw.RemoteNodeLabel) ? "本機" : r.Raw.RemoteNodeLabel.Trim(), StringComparer.OrdinalIgnoreCase)
            .OrderByDescending(g => g.Count())
            .ToList();
        if (hostGroups.Count > 1)
        {
            AddSep();
            foreach (var hg in hostGroups)
            {
                var host = hg.Key;
                menu.Items.Add(MakeItem($"🖥 同主機：{host}  ({hg.Count()} 隻)", add => ApplyPredicateSelection(r => string.Equals(string.IsNullOrWhiteSpace(r.Raw.RemoteNodeLabel) ? "本機" : r.Raw.RemoteNodeLabel.Trim(), host, StringComparison.OrdinalIgnoreCase), $"主機 {host}", add)));
            }
        }

        // 5. Select by Spot / Health Status
        AddSep();
        var setSpotCnt = _rows.Count(r => r.Raw.CharSpot?.Assigned == true);
        var unsetSpotCnt = _rows.Count - setSpotCnt;
        var deadCnt = _rows.Count(r => r.Raw.IsEffectivelyDead);
        var driftCnt = _rows.Count(r => r.Raw.CharSpot?.Stage is "drifted" or "recovering" or "blocked" or "paused" or "waiting-gold" or "waiting-hp");
        menu.Items.Add(MakeItem($"🎯 已設專屬練功點  ({setSpotCnt} 隻)", add => ApplyPredicateSelection(r => r.Raw.CharSpot?.Assigned == true, "已設練功點", add)));
        menu.Items.Add(MakeItem($"❓ 未設專屬練功點  ({unsetSpotCnt} 隻)", add => ApplyPredicateSelection(r => r.Raw.CharSpot?.Assigned != true, "未設練功點", add)));
        if (driftCnt > 0)
            menu.Items.Add(MakeItem($"⚠ 練功點異常／待返場  ({driftCnt} 隻)", add => ApplyPredicateSelection(r => r.Raw.CharSpot?.Stage is "drifted" or "recovering" or "blocked" or "paused" or "waiting-gold" or "waiting-hp", "練功異常", add)));
        if (deadCnt > 0)
            menu.Items.Add(MakeItem($"💀 死亡角色  ({deadCnt} 隻)", add => ApplyPredicateSelection(r => r.Raw.IsEffectivelyDead, "死亡角色", add)));

        menu.IsOpen = true;
    }

    private void RowSelectSameClass_Click(object sender, RoutedEventArgs e)
    {
        var vm = GetSelectedRow();
        if (vm == null) return;
        var cls = GetCharClassLabel(vm.Raw);
        if (string.IsNullOrEmpty(cls)) { ShowToast("⚠ 此角色尚未回報職業資訊", 3.5); return; }
        ApplyPredicateSelection(r => string.Equals(GetCharClassLabel(r.Raw), cls, StringComparison.Ordinal), $"同職業 {cls}", Keyboard.Modifiers.HasFlag(ModifierKeys.Shift));
    }

    private void RowSelectSameGroup_Click(object sender, RoutedEventArgs e)
    {
        var vm = GetSelectedRow();
        if (vm == null) return;
        var tag = GetCharGroupTag(vm.Raw);
        if (string.IsNullOrEmpty(tag)) { ShowToast("⚠ 此角色尚未設定分組標籤（可於練功點總控或自動登入批量設定）", 4); return; }
        ApplyPredicateSelection(r => string.Equals(GetCharGroupTag(r.Raw), tag, StringComparison.OrdinalIgnoreCase), $"同分組 {tag}", Keyboard.Modifiers.HasFlag(ModifierKeys.Shift));
    }

    private void RowSelectSameHost_Click(object sender, RoutedEventArgs e)
    {
        var vm = GetSelectedRow();
        if (vm == null) return;
        var host = string.IsNullOrWhiteSpace(vm.Raw.RemoteNodeLabel) ? "本機" : vm.Raw.RemoteNodeLabel.Trim();
        ApplyPredicateSelection(r => string.Equals(string.IsNullOrWhiteSpace(r.Raw.RemoteNodeLabel) ? "本機" : r.Raw.RemoteNodeLabel.Trim(), host, StringComparison.OrdinalIgnoreCase), $"同主機 {host}", Keyboard.Modifiers.HasFlag(ModifierKeys.Shift));
    }

    private void RowOpenGroupAutoFromChar_Click(object sender, RoutedEventArgs e)
    {
        var vm = GetSelectedRow();
        if (vm?.Raw == null) return;
        OpenGroupAutoSettingsDialog(vm.Raw);
    }

    private async void RowCopySpotToChecked_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var vm = GetSelectedRow();
        if (vm?.Raw == null) return;
        var srcKey = KeyOf(vm.Raw);
        if (string.IsNullOrWhiteSpace(srcKey) || _charSpots.Spots == null || !_charSpots.Spots.ContainsKey(srcKey))
        {
            ShowToast($"⚠ 「{StripCloudPrefix(vm.Raw.CharName)}」尚未設定專屬練功點，無法作為複製範本", 4);
            return;
        }
        var targets = GetCheckedLiveChars().Select(KeyOf).Where(k => !string.IsNullOrWhiteSpace(k) && !string.Equals(k, srcKey, StringComparison.Ordinal)).Distinct().ToArray();
        if (targets.Length == 0)
        {
            ShowToast("⚠ 請先勾選至少 1 個要套用的其他角色，再右鍵複製此角色練功點設定", 4.5);
            return;
        }
        var srcName = StripCloudPrefix(vm.Raw.CharName);
        var confirm = MessageBox.Show(
            $"確定將「{srcName}」的專屬練功點設定（主點／備用點／守護參數／排程／分組標籤）\n批量複製到已勾選的 {targets.Length} 隻角色？\n\n（將自動加上半徑 2 防疊點偏移，避免多角重疊）",
            "複製角色練功點設定到已勾選",
            MessageBoxButton.YesNo,
            MessageBoxImage.Question);
        if (confirm != MessageBoxResult.Yes) return;
        await PostCharSpotsApiAsync("/batch", new
        {
            op = "copy-from",
            sourceCharKey = srcKey,
            targets,
            copyPrimary = true,
            copyBackup = true,
            copyGuard = true,
            copySchedule = true,
            copyGroupTag = true,
            autoSpreadRadius = 2
        }, $"📋 已將「{srcName}」練功點設定批量複製至 {targets.Length} 隻角色");
    }, "複製角色練功點設定");

    private void OpenBagForChecked_Click(object sender, RoutedEventArgs e)
    {
        if (BagSettingsTabItem != null) MainTabs.SelectedItem = BagSettingsTabItem;
        AutoSelectBagScopeForChecked();
    }

    private void OpenPetForChecked_Click(object sender, RoutedEventArgs e)
    {
        if (PetSettingsTabItem != null) MainTabs.SelectedItem = PetSettingsTabItem;
        AutoSelectPetScopeForChecked();
    }

    private void AutoSelectBagScopeForChecked()
    {
        if (BagScopeCombo == null) return;
        SyncBagScopeCombo();
        if (_checkedKeys.Count > 0)
        {
            for (int i = 0; i < BagScopeCombo.Items.Count; i++)
            {
                if (BagScopeCombo.Items[i] is ComboBoxItem { Tag: "checked" })
                {
                    BagScopeCombo.SelectedIndex = i;
                    break;
                }
            }
        }
    }

    private void AutoSelectPetScopeForChecked()
    {
        if (PetScopeCombo == null) return;
        var wantTag = _checkedKeys.Count > 0 ? "checked" : "all";
        for (int i = 0; i < PetScopeCombo.Items.Count; i++)
        {
            if (PetScopeCombo.Items[i] is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), wantTag, StringComparison.Ordinal))
            {
                PetScopeCombo.SelectedIndex = i;
                break;
            }
        }
    }

    private void OpenHumanSettingsShortcut_Click(object sender, RoutedEventArgs e) =>
        HumanHealthBadge_Click(sender, null!);

    private void OpenGroupAutoSettingsDialog(CharacterTelemetry? sourceChar)
    {
        try
        {
            var checkedChars = GetCheckedLiveChars();
            var restrict = OnlyCheckedToggle.IsChecked == true || _checkedKeys.Count > 0;
            var targetList = checkedChars.Count > 0
                ? checkedChars
                : (restrict ? new List<CharacterTelemetry>() : _latestChars.ToList());
            var scopeTxt = checkedChars.Count > 0
                ? $"🎯 將套用至：已勾選 {checkedChars.Count} / {_latestChars.Count} 隻帳號"
                : (restrict
                    ? $"🔒 僅勾選模式：尚未勾選帳號 (0 / {_latestChars.Count})"
                    : $"🌐 將套用至：全部 {_latestChars.Count} 隻帳號");

            var dlg = new GroupAutoSettingsWindow(
                scopeTxt,
                _latestChars.ToList(),
                _groupAutoPresets,
                _savedGroupNativeAutoPatch,
                async (patch, staggerMs, alsoStartGameAuto, scopedOverride) =>
                {
                    _savedGroupNativeAutoPatch = patch;
                    UpdateGhApplyNaUi();
                    object targets;
                    string scopeLabel;
                    if (scopedOverride != null)
                    {
                        var tabs = TargetTabs(scopedOverride);
                        if (tabs.Length == 0) return "⚠ 篩選後的目標範圍沒有可操作的在線分頁！";
                        targets = tabs;
                        scopeLabel = $"篩選目標 {tabs.Length} 隻";
                    }
                    else
                    {
                        if (!ResolveBulkTargets(out targets, out _, out _, out scopeLabel))
                            return "⚠ 已啟用「僅對勾選做動」，請先勾選至少 1 個帳號！";
                    }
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
                targetList,
                sourceChar?.TabId)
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

    private async void LoginBatchUpdate_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var ids = SelectedLoginAccountIds();
        if (ids.Count == 0)
        {
            ShowToast("⚠ 請先勾選至少 1 筆要批量修改的帳號", 4);
            return;
        }
        var body = new Dictionary<string, object?> { ["action"] = "batch-update", ["ids"] = ids };
        int changes = 0;

        var grp = (LoginBatchGroupBox?.Text ?? "").Trim();
        if (!string.IsNullOrEmpty(grp)) { body["groupTag"] = grp == "-" ? "" : grp; changes++; }

        var srv = (LoginBatchServerBox?.Text ?? "").Trim();
        if (!string.IsNullOrEmpty(srv)) { body["server"] = srv; changes++; }

        var host = (LoginBatchHostBox?.Text ?? "").Trim();
        if (!string.IsNullOrEmpty(host)) { body["hostTag"] = host == "-" ? "" : host; changes++; }

        var postAuto = (LoginBatchPostAutoCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        if (!string.IsNullOrEmpty(postAuto)) { body["postLoginAuto"] = postAuto; changes++; }

        var autoLogin = (LoginBatchAutoLoginCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        if (autoLogin == "on") { body["autoLoginOn"] = true; changes++; }
        else if (autoLogin == "off") { body["autoLoginOn"] = false; changes++; }

        var wd = (LoginBatchWatchdogCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        if (wd == "on") { body["watchdogOn"] = true; changes++; }
        else if (wd == "off") { body["watchdogOn"] = false; changes++; }

        if (changes == 0)
        {
            ShowToast("⚠ 請至少填寫或選擇一個要批量套用的欄位（分組／服／主機／進場AUTO／開關）", 4.5);
            return;
        }

        var (status, txt) = await PostMonitorJsonAsync("/api/monitor/accounts", body);
        var res = string.IsNullOrWhiteSpace(txt) ? null : JsonSerializer.Deserialize<LoginAccountsResponse>(txt, JsonOpts);
        if (status is >= 200 and < 300 && res is { Ok: true })
        {
            _loginMgrData = res;
            RenderLoginAccountsTab();
            ShowToast($"🛠 已批量更新 {ids.Count} 筆帳號（{changes} 項欄位）", 4.5);
        }
        else
        {
            ShowToast($"⚠ 批量修改帳號失敗（HTTP {status}）", 4.5);
        }
    }, "批量修改登入帳號");

    private async void LoginBatchDelete_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var ids = SelectedLoginAccountIds();
        if (ids.Count == 0)
        {
            ShowToast("⚠ 請先勾選至少 1 筆要刪除的帳號", 4);
            return;
        }
        if (MessageBox.Show($"確定從帳號管理庫批量刪除已勾選的 {ids.Count} 筆帳號？\n（僅刪除管理庫紀錄，不會關閉已開啟的瀏覽器分頁）", "確認批量刪除", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes)
            return;
        var (status, txt) = await PostMonitorJsonAsync("/api/monitor/accounts", new Dictionary<string, object?> { ["action"] = "delete", ["ids"] = ids });
        var res = string.IsNullOrWhiteSpace(txt) ? null : JsonSerializer.Deserialize<LoginAccountsResponse>(txt, JsonOpts);
        if (status is >= 200 and < 300 && res is { Ok: true })
        {
            _loginMgrData = res;
            RenderLoginAccountsTab();
            ShowToast($"🗑 已批量刪除 {ids.Count} 筆帳號紀錄", 4.5);
        }
        else
        {
            ShowToast($"⚠ 批量刪除失敗（HTTP {status}）", 4.5);
        }
    }, "批量刪除登入帳號");

    // ==================== Bag Batch Presets, Copy-From-Char & Shift Range Select ====================
    private void LoadBagPresets()
    {
        _savedBagPresets.Clear();
        try
        {
            if (File.Exists(BagPresetsPath))
            {
                var list = JsonSerializer.Deserialize<List<SavedBagPreset>>(File.ReadAllText(BagPresetsPath));
                if (list != null) _savedBagPresets.AddRange(list.Where(p => !string.IsNullOrWhiteSpace(p.Name) && p.Rules?.Count > 0));
            }
        }
        catch (Exception ex) { System.Diagnostics.Debug.WriteLine($"LoadBagPresets: {ex.Message}"); }
        SyncBagPresetCombo();
    }

    private void SaveBagPresets()
    {
        try
        {
            var path = BagPresetsPath;
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, JsonSerializer.Serialize(_savedBagPresets));
        }
        catch (Exception ex) { System.Diagnostics.Debug.WriteLine($"SaveBagPresets: {ex.Message}"); }
        SyncBagPresetCombo();
    }

    private void SyncBagPresetCombo(string? selectName = null)
    {
        if (BagPresetCombo == null) return;
        var prev = selectName ?? (BagPresetCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        BagPresetCombo.Items.Clear();
        if (_savedBagPresets.Count == 0)
        {
            BagPresetCombo.Items.Add(new ComboBoxItem { Content = "（尚無自訂範本）", Tag = "" });
            BagPresetCombo.SelectedIndex = 0;
            return;
        }
        int selIdx = 0;
        for (int i = 0; i < _savedBagPresets.Count; i++)
        {
            var p = _savedBagPresets[i];
            BagPresetCombo.Items.Add(new ComboBoxItem { Content = $"⭐ {p.Name} ({p.Rules.Count}條)", Tag = p.Name });
            if (string.Equals(p.Name, prev, StringComparison.OrdinalIgnoreCase)) selIdx = i;
        }
        BagPresetCombo.SelectedIndex = selIdx;
    }

    private void SyncBagCopySourceCombo()
    {
        if (BagCopySrcCombo == null) return;
        var items = _latestSnapshot?.BagCatalog?.Items ?? new List<BagCatalogItem>();
        var charRuleCounts = new Dictionary<string, (string Name, int Sell, int Del)>(StringComparer.Ordinal);
        foreach (var it in items)
        {
            if (it.Holders == null) continue;
            foreach (var h in it.Holders)
            {
                if (h.Mode != "s" && h.Mode != "d") continue;
                var key = !string.IsNullOrWhiteSpace(h.CharKey) ? h.CharKey : h.TabId;
                if (string.IsNullOrWhiteSpace(key)) continue;
                charRuleCounts.TryGetValue(key, out var cur);
                charRuleCounts[key] = (string.IsNullOrWhiteSpace(cur.Name) ? StripCloudPrefix(h.CharName) : cur.Name,
                    cur.Sell + (h.Mode == "s" ? 1 : 0), cur.Del + (h.Mode == "d" ? 1 : 0));
            }
        }
        var sig = string.Join("|", charRuleCounts.OrderBy(k => k.Key).Select(kv => $"{kv.Key}:{kv.Value.Sell}:{kv.Value.Del}"));
        if (Equals(BagCopySrcCombo.Tag as string, sig)) return;
        BagCopySrcCombo.Tag = sig;
        var prev = (BagCopySrcCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        BagCopySrcCombo.Items.Clear();
        if (charRuleCounts.Count == 0)
        {
            BagCopySrcCombo.Items.Add(new ComboBoxItem { Content = "（尚無已設規則角色）", Tag = "" });
            BagCopySrcCombo.SelectedIndex = 0;
            return;
        }
        int selIdx = 0, idx = 0;
        foreach (var kv in charRuleCounts.OrderByDescending(x => x.Value.Sell + x.Value.Del))
        {
            BagCopySrcCombo.Items.Add(new ComboBoxItem { Content = $"{kv.Value.Name} (賣{kv.Value.Sell}/刪{kv.Value.Del})", Tag = kv.Key });
            if (string.Equals(kv.Key, prev, StringComparison.Ordinal)) selIdx = idx;
            idx++;
        }
        BagCopySrcCombo.SelectedIndex = selIdx;
    }

    private void BagSelectUnsetBtn_Click(object sender, RoutedEventArgs e)
    {
        int cnt = 0;
        foreach (var r in _bagRows)
        {
            var pick = r.CanModify && r.SellCount == 0 && r.DeleteCount == 0;
            r.IsSelected = pick;
            if (pick) { _bagCheckedTids.Add(r.Tid); cnt++; } else _bagCheckedTids.Remove(r.Tid);
        }
        UpdateBagSelectionText();
        ShowToast($"⬜ 已勾選尚未設定規則的可修改物品 {cnt} 種", 3);
    }

    private void BagSelectInvertBtn_Click(object sender, RoutedEventArgs e)
    {
        foreach (var r in _bagRows)
        {
            r.IsSelected = !r.IsSelected;
            if (r.IsSelected) _bagCheckedTids.Add(r.Tid); else _bagCheckedTids.Remove(r.Tid);
        }
        UpdateBagSelectionText();
    }

    private void BagCatalogGrid_PreviewMouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        var src = e.OriginalSource as DependencyObject;
        if (FindVisualAncestor<ButtonBase>(src) != null && FindVisualAncestor<CheckBox>(src) == null) return;
        var rowEl = FindVisualAncestor<DataGridRow>(src);
        if (rowEl?.Item is not BagCatalogRowVm row) return;
        var isChk = FindVisualAncestor<CheckBox>(src) != null;
        if (Keyboard.Modifiers == ModifierKeys.Shift && _bagLastAnchorTid > 0)
        {
            var i1 = -1;
            var i2 = -1;
            for (int i = 0; i < _bagRows.Count; i++)
            {
                if (_bagRows[i].Tid == _bagLastAnchorTid) i1 = i;
                if (_bagRows[i].Tid == row.Tid) i2 = i;
            }
            if (i1 >= 0 && i2 >= 0)
            {
                e.Handled = true;
                var want = !row.IsSelected || isChk;
                for (int k = Math.Min(i1, i2); k <= Math.Max(i1, i2); k++)
                {
                    _bagRows[k].IsSelected = want;
                    if (want) _bagCheckedTids.Add(_bagRows[k].Tid); else _bagCheckedTids.Remove(_bagRows[k].Tid);
                }
                _bagLastAnchorTid = row.Tid;
                UpdateBagSelectionText();
                return;
            }
        }
        if (isChk) _bagLastAnchorTid = row.Tid;
    }

    private async Task DispatchRawBagOpsAsync(List<SavedBagRuleEntry> rules, string label)
    {
        if (rules.Count == 0) { ShowToast("⚠ 沒有可套用的賣／刪規則", 3.5); return; }
        var targetChars = GetBagScopeCharacters().Where(c => !string.IsNullOrWhiteSpace(c.TabId)).ToList();
        if (targetChars.Count == 0)
        {
            ShowToast(_bagScopeTag == "checked" ? "總覽頁面目前沒有勾選任何在線角色" : "目前沒有在線角色可套用規則", 4);
            return;
        }
        if (!TargetsStillMatch(targetChars)) return;
        var ops = rules.Select(r => new { tid = r.Tid, mode = r.Mode }).ToList();
        var res = await SendServerControlAsync("bag-auto-sell", TargetTabs(targetChars), skipPk: false, staggerMs: 0, payload: new { ops });
        if (res is { Ok: true, DispatchedCount: > 0 })
        {
            ShowToast($"🎒 已將【{label}】({rules.Count} 條規則) 批次套用至 {res.DispatchedCount} 位角色", 5);
            await Task.Delay(Math.Clamp(res.MaxDelayMs + 450, 500, 4500));
            if (_wsConnected) await SendWsJsonAsync("{\"type\":\"refresh\"}", _cts.Token);
            RefreshBagSettingsTab(forceRebuild: true);
        }
        else ShowToast($"⚠ 派發失敗：{res?.Error ?? "請確認目標分頁連線"}", 4.5);
    }

    private async void BagCopyFromChar_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var srcKey = (BagCopySrcCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        if (string.IsNullOrWhiteSpace(srcKey)) { ShowToast("⚠ 請先選擇一位已設好賣／刪規則的來源角色", 3.5); return; }
        var rules = new List<SavedBagRuleEntry>();
        foreach (var it in _latestSnapshot?.BagCatalog?.Items ?? new List<BagCatalogItem>())
        {
            if (it.Protected || it.Holders == null) continue;
            var h = it.Holders.FirstOrDefault(x => string.Equals(!string.IsNullOrWhiteSpace(x.CharKey) ? x.CharKey : x.TabId, srcKey, StringComparison.Ordinal));
            if (h == null) continue;
            if (h.Mode == "s") rules.Add(new SavedBagRuleEntry(it.Tid, it.Name, "sell"));
            else if (h.Mode == "d" && !it.Supply) rules.Add(new SavedBagRuleEntry(it.Tid, it.Name, "delete"));
        }
        if (rules.Count == 0) { ShowToast("⚠ 此來源角色目前無可複製的自動賣出／刪除規則", 3.5); return; }
        var srcLbl = (BagCopySrcCombo?.SelectedItem as ComboBoxItem)?.Content?.ToString() ?? srcKey;
        if (MessageBox.Show($"確定從「{srcLbl}」複製 {rules.Count} 條規則（賣 {rules.Count(r => r.Mode == "sell")} / 刪 {rules.Count(r => r.Mode == "delete")}）\n並批量套用到目前目標範圍？", "複製背包規則", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;
        await DispatchRawBagOpsAsync(rules, $"複製 {srcLbl}");
    }, "複製角色背包規則");

    private void BagSavePreset_Click(object sender, RoutedEventArgs e)
    {
        var sourceRows = _bagRows.Any(r => r.IsSelected) ? _bagRows.Where(r => r.IsSelected) : _bagRows;
        var rules = new List<SavedBagRuleEntry>();
        foreach (var r in sourceRows)
        {
            if (!r.CanModify) continue;
            if (r.SellCount > 0 && r.SellCount >= r.DeleteCount) rules.Add(new SavedBagRuleEntry(r.Tid, r.Name, "sell"));
            else if (r.DeleteCount > 0 && r.CanDelete) rules.Add(new SavedBagRuleEntry(r.Tid, r.Name, "delete"));
        }
        if (rules.Count == 0)
        {
            ShowToast("⚠ 目前列表（或勾選項目）中沒有已設好自動賣出／刪除的物品可存成範本", 4);
            return;
        }
        var nm = PromptSimpleInput("儲存背包規則範本", $"將儲存 {rules.Count} 條賣／刪規則，請輸入範本名稱：", $"背包規則 ({rules.Count}條)");
        if (string.IsNullOrWhiteSpace(nm)) return;
        var clean = nm.Trim();
        _savedBagPresets.RemoveAll(p => string.Equals(p.Name, clean, StringComparison.OrdinalIgnoreCase));
        _savedBagPresets.Insert(0, new SavedBagPreset(clean, rules, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()));
        if (_savedBagPresets.Count > 20) _savedBagPresets.RemoveRange(20, _savedBagPresets.Count - 20);
        SaveBagPresets();
        SyncBagPresetCombo(clean);
        ShowToast($"⭐ 已儲存背包規則範本「{clean}」（{rules.Count} 條）", 4);
    }

    private async void BagApplyPreset_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var nm = (BagPresetCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        var preset = _savedBagPresets.FirstOrDefault(p => string.Equals(p.Name, nm, StringComparison.OrdinalIgnoreCase));
        if (preset == null) { ShowToast("⚠ 請先選擇一份已儲存的背包規則範本", 3.5); return; }
        await DispatchRawBagOpsAsync(preset.Rules, $"範本 {preset.Name}");
    }, "套用背包規則範本");

    private void BagDeletePreset_Click(object sender, RoutedEventArgs e)
    {
        var nm = (BagPresetCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        if (string.IsNullOrWhiteSpace(nm)) return;
        if (MessageBox.Show($"確定刪除背包規則範本「{nm}」？", "確認刪除", MessageBoxButton.YesNo) != MessageBoxResult.Yes) return;
        _savedBagPresets.RemoveAll(p => string.Equals(p.Name, nm, StringComparison.OrdinalIgnoreCase));
        SaveBagPresets();
        ShowToast($"🗑 已刪除背包規則範本「{nm}」", 3);
    }

    // ==================== Pet Custom Presets, Scope Counter & Row Double-Click ====================
    private void LoadPetPresets()
    {
        _savedPetPresets.Clear();
        try
        {
            if (File.Exists(PetPresetsPath))
            {
                var list = JsonSerializer.Deserialize<List<SavedPetPreset>>(File.ReadAllText(PetPresetsPath));
                if (list != null) _savedPetPresets.AddRange(list.Where(p => !string.IsNullOrWhiteSpace(p.Name)));
            }
        }
        catch (Exception ex) { System.Diagnostics.Debug.WriteLine($"LoadPetPresets: {ex.Message}"); }
        SyncPetCustomPresetCombo();
    }

    private void SavePetPresets()
    {
        try
        {
            var path = PetPresetsPath;
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, JsonSerializer.Serialize(_savedPetPresets));
        }
        catch (Exception ex) { System.Diagnostics.Debug.WriteLine($"SavePetPresets: {ex.Message}"); }
        SyncPetCustomPresetCombo();
    }

    private void SyncPetCustomPresetCombo(string? selectName = null)
    {
        if (PetCustomPresetCombo == null) return;
        var prev = selectName ?? (PetCustomPresetCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        PetCustomPresetCombo.Items.Clear();
        if (_savedPetPresets.Count == 0)
        {
            PetCustomPresetCombo.Items.Add(new ComboBoxItem { Content = "（無自訂範本）", Tag = "" });
            PetCustomPresetCombo.SelectedIndex = 0;
            return;
        }
        int selIdx = 0;
        for (int i = 0; i < _savedPetPresets.Count; i++)
        {
            var p = _savedPetPresets[i];
            PetCustomPresetCombo.Items.Add(new ComboBoxItem { Content = $"⭐ {p.Name}", Tag = p.Name });
            if (string.Equals(p.Name, prev, StringComparison.OrdinalIgnoreCase)) selIdx = i;
        }
        PetCustomPresetCombo.SelectedIndex = selIdx;
    }

    private void UpdatePetScopeCountBadge()
    {
        if (PetScopeCountText == null || PetScopeCountBadge == null) return;
        var isChecked = ((PetScopeCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all") == "checked";
        var cnt = GetPetTargetCharacters().Count;
        PetScopeCountText.Text = isChecked ? $"🎯 已勾選 {cnt} 隻" : $"🌐 全部 {cnt} 隻";
        PetScopeCountBadge.BorderBrush = Fmt.BrushOf(isChecked ? "#3EE0CF" : "#3B82F6");
        PetScopeCountText.Foreground = Fmt.BrushOf(isChecked ? "#7FF7EA" : "#93C5FD");
    }

    private void PetScopeCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (IsLoaded) UpdatePetScopeCountBadge();
    }

    private void PetSaveCustomPreset_Click(object sender, RoutedEventArgs e)
    {
        var nm = PromptSimpleInput("儲存自訂寵物範本", "請輸入寵物照顧範本名稱（例：法師高治省魔、打幣紅水）：", "自訂寵物範本");
        if (string.IsNullOrWhiteSpace(nm)) return;
        var clean = nm.Trim();
        var item = new SavedPetPreset(
            clean,
            PetApplyHealChk.IsChecked == true,
            int.TryParse(PetHealPctBox.Text?.Trim(), out var hp) ? Math.Clamp(hp, 0, 99) : 75,
            (PetHealMethodCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "p0",
            (PetFallbackPotCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "0",
            PetApplyGreenChk.IsChecked == true,
            PetGreenOnChk.IsChecked == true,
            (PetGreenModeCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "2",
            PetApplyLifecycleChk.IsChecked == true,
            PetReviveChk.IsChecked == true,
            (PetReviveModeCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "1",
            PetSummonChk.IsChecked == true,
            PetApplyGlobalChk.IsChecked == true,
            int.TryParse(PetMpPctBox.Text?.Trim(), out var mp) ? Math.Clamp(mp, 0, 100) : 30,
            PetDeathPauseChk.IsChecked == true,
            (PetBattleModeCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "",
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        _savedPetPresets.RemoveAll(p => string.Equals(p.Name, clean, StringComparison.OrdinalIgnoreCase));
        _savedPetPresets.Insert(0, item);
        if (_savedPetPresets.Count > 20) _savedPetPresets.RemoveRange(20, _savedPetPresets.Count - 20);
        SavePetPresets();
        SyncPetCustomPresetCombo(clean);
        ShowToast($"⭐ 已儲存自訂寵物範本「{clean}」", 3.5);
    }

    private void PetApplyCustomPreset_Click(object sender, RoutedEventArgs e)
    {
        var nm = (PetCustomPresetCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        var p = _savedPetPresets.FirstOrDefault(x => string.Equals(x.Name, nm, StringComparison.OrdinalIgnoreCase));
        if (p == null) { ShowToast("⚠ 請先選擇一份自訂寵物範本", 3); return; }
        PetApplyHealChk.IsChecked = p.ApplyHeal;
        PetHealPctBox.Text = p.HealPct.ToString();
        SelectComboByTag(PetHealMethodCombo, p.HealMethodTag);
        SelectComboByTag(PetFallbackPotCombo, p.FallbackPotTag);
        PetApplyGreenChk.IsChecked = p.ApplyGreen;
        PetGreenOnChk.IsChecked = p.GreenOn;
        SelectComboByTag(PetGreenModeCombo, p.GreenModeTag);
        PetApplyLifecycleChk.IsChecked = p.ApplyLifecycle;
        PetReviveChk.IsChecked = p.ReviveOn;
        SelectComboByTag(PetReviveModeCombo, p.ReviveModeTag);
        PetSummonChk.IsChecked = p.SummonOn;
        PetApplyGlobalChk.IsChecked = p.ApplyGlobal;
        PetMpPctBox.Text = p.PetMpPct.ToString();
        PetDeathPauseChk.IsChecked = p.DeathPauseOn;
        SelectComboByTag(PetBattleModeCombo, p.BattleModeTag);
        ShowToast($"⭐ 已載入自訂寵物範本「{p.Name}」（按下方一鍵套用即可下發）", 4);
    }

    private void PetDeleteCustomPreset_Click(object sender, RoutedEventArgs e)
    {
        var nm = (PetCustomPresetCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";
        if (string.IsNullOrWhiteSpace(nm)) return;
        if (MessageBox.Show($"確定刪除自訂寵物範本「{nm}」？", "確認刪除", MessageBoxButton.YesNo) != MessageBoxResult.Yes) return;
        _savedPetPresets.RemoveAll(p => string.Equals(p.Name, nm, StringComparison.OrdinalIgnoreCase));
        SavePetPresets();
        ShowToast($"🗑 已刪除自訂寵物範本「{nm}」", 3);
    }

    private void PetCatalogGrid_MouseDoubleClick(object sender, MouseButtonEventArgs e)
    {
        if (PetCatalogGrid?.SelectedItem is not PetCatalogRowVm row) return;
        var sample = row.Raw;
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
        ShowToast($"📥 已雙擊載入 {StripCloudPrefix(sample.CharName)} 的「{sample.Name}」寵物設定", 4);
    }

    // ==================== Bulk Login Credentials Quick-Fill & Auto-Fill ====================
    private sealed class QuickCredRowEntry
    {
        public string Id { get; init; } = "";
        public string OrigAccount { get; init; } = "";
        public TextBox AccountBox { get; init; } = null!;
        public PasswordBox PasswordBox { get; init; } = null!;
    }

    private readonly List<QuickCredRowEntry> _quickCredEntries = new();

    private void UpdateLoginMissingPwdBadges()
    {
        var accts = _loginMgrData?.Accounts;
        if (accts == null) return;
        var missing = accts.Count(a => !a.HasPassword);
        if (LoginQuickCredsBtn != null)
        {
            LoginQuickCredsBtn.Content = missing > 0 ? $"🔑 批次填帳密 (缺 {missing})" : "🔑 批次填帳密";
            LoginQuickCredsBtn.ToolTip = missing > 0
                ? $"尚有 {missing} 筆帳號缺少密碼，點擊開啟所有角色快速帳密補齊與自動帶入面板"
                : "所有帳號均已有密碼，點擊可快速修改或重新帶入登入頁";
        }
        if (QuickLoginHeaderBtn != null)
        {
            QuickLoginHeaderBtn.ToolTip = missing > 0
                ? $"自動登入中心 (Alt+L) · ⚠ 尚有 {missing} 筆帳號未設密碼"
                : "便捷自動登入中心 (Alt+L)";
        }
    }

    private void LoginQuickCredsToggle_Click(object sender, RoutedEventArgs e)
    {
        if (LoginQuickCredsPanel == null) return;
        if (LoginQuickCredsPanel.Visibility == Visibility.Visible)
        {
            LoginQuickCredsPanel.Visibility = Visibility.Collapsed;
            return;
        }
        LoginEditorPanel.Visibility = Visibility.Collapsed;
        var missing = _loginMgrData?.Accounts?.Count(a => !a.HasPassword) ?? 0;
        if (LoginQcOnlyMissingChk != null) LoginQcOnlyMissingChk.IsChecked = missing > 0;
        RebuildQuickCredsTable();
        LoginQuickCredsPanel.Visibility = Visibility.Visible;
        LoginQcUniformPwdBox?.Focus();
    }

    private void LoginQuickCredsClose_Click(object sender, RoutedEventArgs e)
    {
        if (LoginQuickCredsPanel != null) LoginQuickCredsPanel.Visibility = Visibility.Collapsed;
    }

    private void LoginQcFilter_Changed(object sender, RoutedEventArgs e)
    {
        if (IsLoaded && LoginQuickCredsPanel?.Visibility == Visibility.Visible) RebuildQuickCredsTable();
    }

    private void RebuildQuickCredsTable()
    {
        if (LoginQcRowsPanel == null) return;
        LoginQcRowsPanel.Children.Clear();
        _quickCredEntries.Clear();
        var accts = _loginMgrData?.Accounts ?? new List<LoginAccountItem>();
        var onlyMissing = LoginQcOnlyMissingChk?.IsChecked == true;
        var list = onlyMissing ? accts.Where(a => !a.HasPassword).ToList() : accts;
        var missingTotal = accts.Count(a => !a.HasPassword);
        if (LoginQcSummaryText != null)
            LoginQcSummaryText.Text = $"（共 {accts.Count} 帳 · 缺密碼 {missingTotal} 筆 · Enter 自動跳下一格 · 加密同步四主機）";
        if (list.Count == 0)
        {
            LoginQcRowsPanel.Children.Add(new TextBlock
            {
                Text = onlyMissing ? "✅ 所有帳號都已有密碼！取消「僅顯示缺密碼」可修改既有密碼。" : "尚無管理帳號，可先匯入線上分頁或使用右側多行貼上新增。",
                Foreground = Fmt.BrushOf("#7CF7CB"),
                FontSize = 11.5,
                Margin = new Thickness(4, 10, 4, 10)
            });
            return;
        }

        for (int i = 0; i < list.Count; i++)
        {
            var a = list[i];
            var idx = i;
            var grid = new Grid { Margin = new Thickness(0, 0, 0, 4) };
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(95) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(95) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(125) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(64) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            var hostTb = new TextBlock
            {
                Text = string.IsNullOrWhiteSpace(a.HostLabel) ? "本機" : a.HostLabel,
                Foreground = Fmt.BrushOf("#7DD3FC"),
                FontSize = 11,
                VerticalAlignment = VerticalAlignment.Center,
                TextTrimming = TextTrimming.CharacterEllipsis,
                Margin = new Thickness(0, 0, 4, 0)
            };
            Grid.SetColumn(hostTb, 0);

            var charTb = new TextBlock
            {
                Text = !string.IsNullOrWhiteSpace(a.CharName) ? a.CharName : a.LiveCharName,
                Foreground = Fmt.BrushOf("#E2E8F0"),
                FontWeight = FontWeights.SemiBold,
                FontSize = 11.5,
                VerticalAlignment = VerticalAlignment.Center,
                TextTrimming = TextTrimming.CharacterEllipsis,
                Margin = new Thickness(0, 0, 4, 0)
            };
            Grid.SetColumn(charTb, 1);

            var acctBox = new TextBox
            {
                Text = a.Account,
                Background = Fmt.BrushOf("#0D182C"),
                Foreground = Fmt.BrushOf("#F1F7FF"),
                BorderBrush = Fmt.BrushOf("#243A5E"),
                BorderThickness = new Thickness(1),
                Padding = new Thickness(5, 2.5, 5, 2.5),
                FontSize = 11.5,
                Margin = new Thickness(0, 0, 4, 0)
            };
            Grid.SetColumn(acctBox, 2);

            var stTb = new TextBlock
            {
                Text = a.HasPassword ? (a.PasswordSource == "vault" ? "🔐金庫" : "🧩分頁") : "⚠缺密",
                Foreground = Fmt.BrushOf(a.HasPassword ? "#6EE7B7" : "#FDE68A"),
                FontSize = 10.5,
                FontWeight = FontWeights.Bold,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(2, 0, 4, 0)
            };
            Grid.SetColumn(stTb, 3);

            var pwdBox = new PasswordBox
            {
                Background = Fmt.BrushOf("#070D18"),
                Foreground = Fmt.BrushOf("#EEF5FF"),
                BorderBrush = Fmt.BrushOf(a.HasPassword ? "#243A5E" : "#B4691E"),
                BorderThickness = new Thickness(1),
                Padding = new Thickness(5, 2.5, 5, 2.5),
                FontSize = 11.5,
                ToolTip = a.HasPassword ? "留空保留原密碼；輸入新密碼可覆寫並同步四主機" : "輸入密碼後按 Enter 自動跳下一筆"
            };
            pwdBox.PreviewKeyDown += (_, ev) =>
            {
                if (ev.Key == Key.Enter)
                {
                    ev.Handled = true;
                    if (idx + 1 < _quickCredEntries.Count) _quickCredEntries[idx + 1].PasswordBox.Focus();
                    else LoginQcSaveTable_Click(this, new RoutedEventArgs());
                }
            };
            Grid.SetColumn(pwdBox, 4);

            grid.Children.Add(hostTb);
            grid.Children.Add(charTb);
            grid.Children.Add(acctBox);
            grid.Children.Add(stTb);
            grid.Children.Add(pwdBox);
            LoginQcRowsPanel.Children.Add(grid);
            _quickCredEntries.Add(new QuickCredRowEntry { Id = a.Id, OrigAccount = a.Account, AccountBox = acctBox, PasswordBox = pwdBox });
        }
    }

    private async Task PostBatchCredentialsAsync(Dictionary<string, object?> body, string okPrefix)
    {
        body["action"] = "batch-credentials";
        body["alsoFillLiveTabs"] = LoginQcAutoFillChk?.IsChecked != false;
        body["triggerLogin"] = LoginQcAlsoLoginChk?.IsChecked == true;
        var (status, txt) = await PostMonitorJsonAsync("/api/monitor/accounts", body);
        if (status is < 200 or >= 300 || string.IsNullOrWhiteSpace(txt))
        {
            ShowToast($"⚠ 批次寫入帳密失敗（HTTP {status}）", 4.5);
            return;
        }
        var res = JsonSerializer.Deserialize<LoginAccountsResponse>(txt, JsonOpts);
        if (res is not { Ok: true })
        {
            ShowToast($"⚠ 批次寫入帳密失敗：{res?.Msg ?? res?.Error ?? "unknown"}", 4.5);
            return;
        }
        int upd = 0, cre = 0, filled = 0;
        try
        {
            using var doc = JsonDocument.Parse(txt);
            if (doc.RootElement.TryGetProperty("updatedCount", out var uEl)) upd = uEl.GetInt32();
            if (doc.RootElement.TryGetProperty("createdCount", out var cEl)) cre = cEl.GetInt32();
            if (doc.RootElement.TryGetProperty("filledTabsCount", out var fEl)) filled = fEl.GetInt32();
        }
        catch { }
        _loginMgrData = res;
        RenderLoginAccountsTab();
        RebuildQuickCredsTable();
        var fillNote = filled > 0 ? $" · 已自動帶入 {filled} 個登入頁分頁" : "";
        ShowToast($"🔑 {okPrefix}：更新 {upd} 筆{(cre > 0 ? $"、新增 {cre} 筆" : "")}{fillNote}", 5.5);
    }

    private async void LoginQcApplyUniform_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var pwd = LoginQcUniformPwdBox?.Password ?? "";
        if (string.IsNullOrEmpty(pwd)) { ShowToast("⚠ 請先輸入統一密碼", 3.5); LoginQcUniformPwdBox?.Focus(); return; }
        var scope = (LoginQcUniformScopeCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "missing";
        var body = new Dictionary<string, object?> { ["uniformPassword"] = pwd };
        if (scope == "missing") body["missingOnly"] = true;
        else if (scope == "checked")
        {
            var ids = SelectedLoginAccountIds();
            if (ids.Count == 0) { ShowToast("⚠ 請先在下方清單勾選至少 1 筆帳號", 4); return; }
            body["ids"] = ids;
        }
        else
        {
            if (MessageBox.Show("確定將此統一密碼套用到管理庫中「全部」帳號？", "確認統一套用密碼", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;
        }
        await PostBatchCredentialsAsync(body, "統一密碼套用完成");
        if (LoginQcUniformPwdBox != null) LoginQcUniformPwdBox.Password = "";
    }, "套用統一密碼");

    private async void LoginQcSaveTable_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var items = new List<Dictionary<string, object?>>();
        foreach (var row in _quickCredEntries)
        {
            var acct = (row.AccountBox.Text ?? "").Trim();
            var pwd = row.PasswordBox.Password ?? "";
            if (string.IsNullOrEmpty(pwd) && string.Equals(acct, row.OrigAccount, StringComparison.Ordinal)) continue;
            var rec = new Dictionary<string, object?> { ["id"] = row.Id };
            if (!string.IsNullOrEmpty(acct)) rec["account"] = acct;
            if (!string.IsNullOrEmpty(pwd)) rec["password"] = pwd;
            items.Add(rec);
        }
        if (items.Count == 0) { ShowToast("ℹ 尚未在表格中輸入任何新密碼或帳號異動", 3.5); return; }
        await PostBatchCredentialsAsync(new Dictionary<string, object?> { ["items"] = items, ["createMissing"] = false }, "逐角帳密儲存完成");
    }, "儲存逐角帳密");

    private async void LoginQcImportPaste_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var raw = LoginQcPasteBox?.Text ?? "";
        var lines = raw.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
        var items = new List<Dictionary<string, object?>>();
        foreach (var ln in lines)
        {
            var t = ln.Trim();
            if (string.IsNullOrEmpty(t) || t.StartsWith("#") || t.StartsWith("//")) continue;
            var parts = t.Split(new[] { '\t', ',', ':', ' ' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length < 2) continue;
            var rec = new Dictionary<string, object?>
            {
                ["account"] = parts[0].Trim(),
                ["password"] = parts[1].Trim()
            };
            if (parts.Length >= 3 && !string.IsNullOrWhiteSpace(parts[2])) rec["charName"] = parts[2].Trim();
            if (parts.Length >= 4 && !string.IsNullOrWhiteSpace(parts[3])) rec["server"] = parts[3].Trim().ToLowerInvariant();
            items.Add(rec);
        }
        if (items.Count == 0) { ShowToast("⚠ 找不到有效的「帳號 密碼」資料行，每行請以空白／Tab／逗號／冒號分隔", 4.5); return; }
        await PostBatchCredentialsAsync(new Dictionary<string, object?> { ["items"] = items, ["createMissing"] = true }, "批次貼上匯入完成");
        if (LoginQcPasteBox != null) LoginQcPasteBox.Text = "";
    }, "解析貼上帳密");

    private async void LoginAutoFillAll_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var ids = SelectedLoginAccountIds();
        var hostTag = (LoginHostFilterCombo?.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
        var grp = (LoginGroupFilterCombo?.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
        var pl = new Dictionary<string, object?>
        {
            ["sub"] = "apply-login",
            ["triggerNow"] = false,
            ["skipInWorld"] = true,
            ["parallelByIp"] = true,
            ["staggerMs"] = 120
        };
        if (ids.Count > 0) pl["accountIds"] = ids;
        else { pl["filter"] = "not-in-world"; pl["groupTag"] = grp; pl["hostTag"] = hostTag; }
        await DispatchLoginCommandAsync(pl);
    }, "登入頁自動帶入帳密");

    private void LoginEdBoundTabCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!IsLoaded || LoginEditorPanel?.Visibility != Visibility.Visible) return;
        if (LoginEdBoundTabCombo?.SelectedItem is not LoginLiveTabOption opt || string.IsNullOrWhiteSpace(opt.TabId)) return;
        if (string.IsNullOrWhiteSpace(LoginEdAccountBox.Text) && !string.IsNullOrWhiteSpace(opt.LoginAccount))
            LoginEdAccountBox.Text = opt.LoginAccount;
        if (string.IsNullOrWhiteSpace(LoginEdCharBox.Text) && !string.IsNullOrWhiteSpace(opt.CharName))
            LoginEdCharBox.Text = StripCloudPrefix(opt.CharName);
        if (!string.IsNullOrWhiteSpace(opt.Server))
            LoginEdServerBox.Text = opt.Server;
        if (string.IsNullOrWhiteSpace(LoginEdHostBox.Text) && !string.IsNullOrWhiteSpace(opt.HostLabel))
            LoginEdHostBox.Text = opt.HostLabel;
    }
}
