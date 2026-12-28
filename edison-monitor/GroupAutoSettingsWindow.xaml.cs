using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace EdisonMonitor;

public partial class GroupAutoSettingsWindow : Window
{
    private sealed class CharSourceItem
    {
        public string TabId { get; init; } = "";
        public string Display { get; init; } = "";
        public string CharName { get; init; } = "";
        public int ClassType { get; init; } = -1;
        public JsonElement NativeAuto { get; init; }
        public override string ToString() => Display;
    }

    private sealed class PresetChoiceItem
    {
        public string Key { get; init; } = "";
        public string Name { get; init; } = "";
        public bool IsBuiltin { get; init; }
        public JsonElement Settings { get; init; }
        public string Display { get; init; } = "";
        public override string ToString() => Display;
    }

    private readonly Func<Dictionary<string, object?>, int, bool, List<CharacterTelemetry>?, Task<string>> _applyCallback;
    private readonly Func<string, string, Dictionary<string, object?>?, Task<List<GroupAutoPresetItem>?>> _presetCallback;
    private readonly List<CharacterTelemetry> _chars;
    private readonly List<CharacterTelemetry> _targetChars;
    private readonly string _baseScopeText;
    private string _classFilter = "";
    private List<GroupAutoPresetItem> _userPresets;

    private string _rawSrcName = "";
    private int _rawClassType = -1;
    private JsonElement? _rawSkills;
    private JsonElement? _rawBuffs;
    private JsonElement? _rawLists;
    private readonly HashSet<int> _selectedBuffIds = new();
    private readonly List<CheckBox> _buffCheckBoxes = new();
    private static readonly (int Sid, string Name)[] DefaultBuffCatalog =
    {
        (3, "保護罩"), (8, "神聖武器"), (12, "擬似魔法武器"), (14, "負重強化"), (21, "鎧甲護持"), (26, "通暢氣脈術"), (31, "魔法屏障"), (32, "冥想術"),
        (42, "體魄強健術"), (43, "加速術"), (48, "祝福魔法武器"), (52, "狂暴術"), (54, "強力加速術"), (68, "聖結界"), (79, "靈魂昇華"),
        (88, "增幅防禦"), (90, "堅固防護"), (91, "反擊屏障"),
        (98, "附加劇毒"), (99, "暗影防護"), (101, "行走加速"), (102, "燃燒鬥志"), (105, "雙重破壞"), (106, "暗影閃避"), (107, "暗影之牙"), (110, "毒性抵抗"),
        (114, "激勵士氣"), (115, "衝擊士氣"), (117, "鋼鐵士氣"), (118, "勇猛意志"),
        (129, "魔法防禦"), (134, "精靈敏捷"), (137, "精靈力量"), (138, "屬性防禦"), (148, "火焰武器"), (149, "風之神射"), (150, "風之疾走"), (151, "大地防護"),
        (155, "烈炎氣息"), (156, "暴風之眼"), (159, "大地的祝福"), (163, "烈炎武器"), (166, "暴風神射"), (168, "鋼鐵防護"), (169, "體能激發"), (171, "屬性之火"), (175, "能量激發")
    };
    private bool _syncingMutex;
    private bool _isBusy;
    private bool _isClosing;
    private bool _uiReady;

    public Dictionary<string, object?> CurrentPatch { get; private set; }

    public GroupAutoSettingsWindow(
        string scopeText,
        List<CharacterTelemetry> chars,
        List<GroupAutoPresetItem> userPresets,
        Dictionary<string, object?>? initialPatch,
        Func<Dictionary<string, object?>, int, bool, List<CharacterTelemetry>?, Task<string>> applyCallback,
        Func<string, string, Dictionary<string, object?>?, Task<List<GroupAutoPresetItem>?>> presetCallback,
        List<CharacterTelemetry>? targetChars = null,
        string? preselectSourceTabId = null)
    {
        InitializeComponent();
        Closing += (_, _) => _isClosing = true;
        _uiReady = true;
        _baseScopeText = scopeText;
        ScopeText.Text = scopeText;
        _chars = chars;
        _targetChars = targetChars ?? chars;
        _userPresets = userPresets.ToList();
        _applyCallback = applyCallback;
        _presetCallback = presetCallback;

        PopulateCharSources();
        PopulatePresets();
        PopulateBuffCheckboxes();
        if (initialPatch != null)
        {
            var json = JsonSerializer.Serialize(initialPatch);
            using var doc = JsonDocument.Parse(json);
            WriteFromJson(doc.RootElement, "目前配置");
        }
        if (!string.IsNullOrWhiteSpace(preselectSourceTabId) && SrcCharCombo.ItemsSource is List<CharSourceItem> srcList)
        {
            var match = srcList.FirstOrDefault(x => string.Equals(x.TabId, preselectSourceTabId, StringComparison.Ordinal));
            if (match != null)
            {
                SrcCharCombo.SelectedItem = match;
                LoadCharBtn_Click(this, new RoutedEventArgs());
            }
        }
        RenderClassFilterPills();
        RenderTargetSummary();
        UpdateSectionCardVisuals();
        UpdateValidationBanner();
        CurrentPatch = ReadPatchDictionary();
    }

    private List<CharacterTelemetry> GetActiveTargets()
    {
        if (string.IsNullOrEmpty(_classFilter)) return _targetChars;
        return _targetChars.Where(c => string.Equals(string.IsNullOrWhiteSpace(c.ClassName) ? "未知" : c.ClassName.Trim(), _classFilter, StringComparison.Ordinal)).ToList();
    }

    private void RenderClassFilterPills()
    {
        if (TargetClassPillsPanel == null) return;
        TargetClassPillsPanel.Children.Clear();
        var groups = _targetChars
            .GroupBy(c => string.IsNullOrWhiteSpace(c.ClassName) ? "未知" : c.ClassName.Trim(), StringComparer.Ordinal)
            .OrderByDescending(g => g.Count())
            .ToList();
        if (groups.Count <= 1)
        {
            TargetClassPillsPanel.Visibility = Visibility.Collapsed;
            ScopeText.Text = _baseScopeText;
            return;
        }
        TargetClassPillsPanel.Visibility = Visibility.Visible;
        TargetClassPillsPanel.Children.Add(new TextBlock
        {
            Text = "⚡ 依職業篩選本次套用目標：",
            Foreground = Fmt.BrushOf("#94AECB"),
            FontSize = 11,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 6, 0)
        });

        void AddPill(string label, string clsKey)
        {
            var active = string.Equals(_classFilter, clsKey, StringComparison.Ordinal);
            var btn = new Button
            {
                Content = label,
                Style = (Style)FindResource(active ? "NaPriBtn" : "NaBtn"),
                Padding = new Thickness(8, 2.5, 8, 2.5),
                FontSize = 11,
                Margin = new Thickness(0, 0, 5, 0)
            };
            btn.Click += (_, _) =>
            {
                _classFilter = clsKey;
                var activeTargets = GetActiveTargets();
                ScopeText.Text = string.IsNullOrEmpty(_classFilter)
                    ? _baseScopeText
                    : $"⚔ 職業篩選：僅「{_classFilter}」({activeTargets.Count} / {_targetChars.Count} 隻)";
                RenderClassFilterPills();
                RenderTargetSummary();
            };
            TargetClassPillsPanel.Children.Add(btn);
        }

        AddPill($"🌐 全部目標 ({_targetChars.Count})", "");
        foreach (var g in groups) AddPill($"⚔ {g.Key} ({g.Count()})", g.Key);
    }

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
            SaveCloseBtn_Click(sender, new RoutedEventArgs());
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.Enter)
        {
            e.Handled = true;
            ApplyBtn_Click(sender, new RoutedEventArgs());
        }
    }

    private void Window_Loaded(object sender, RoutedEventArgs e)
    {
        UpdateSectionCardVisuals();
        RenderTargetSummary();
        UpdateValidationBanner();
        // Hook live validation on textboxes/checkboxes inside cards (skip during bulk WriteFromJson sync)
        AddHandler(TextBox.TextChangedEvent, new TextChangedEventHandler((_, _) => { if (IsLoaded && !_syncingMutex) UpdateValidationBanner(); }));
        AddHandler(CheckBox.CheckedEvent, new RoutedEventHandler((_, _) => { if (IsLoaded && !_syncingMutex) UpdateValidationBanner(); }));
        AddHandler(CheckBox.UncheckedEvent, new RoutedEventHandler((_, _) => { if (IsLoaded && !_syncingMutex) UpdateValidationBanner(); }));
    }

    private static List<PresetChoiceItem> BuildBuiltinPresets()
    {
        var list = new List<(string key, string name, object cfg)>
        {
            ("__builtin:safe_farm", "🛡 內建範本：安全打幣標準", new
            {
                sections = new[] { "hunt", "escape", "supply", "scroll", "magic", "summon" },
                roamOn = true, roamRange = 20, chase = 0, politeOn = true, wandPull = false, hiLv = false, follow = false, leadHit = false,
                noMobTpOn = false, teleSec = 12, tpWay = 0, homeOn = true, homeHpPct = 30, homeWay = 0, escTpOn = true, escPct = 50, rhomeOn = true, rhomePct = 20, paraEsc = true, lowEffStopOn = false, pvpOn = false, pvpPct = 50, pvpMpPct = 30,
                potOn = true, potionId = -1, hpPct = 75, potFallbackOther = true, pot2On = true, pot2Id = 40012, pot2Pct = 50, greenPotOn = true, greenPot = 40013, bravePotOn = true, bluePotOn = false, bluePot = 40015, wisdomPotOn = false, breathPotOn = false, breathPot = 40032, expPotOn = false, expPot = 0, blessPotOn = false, blessPot = 49904, cureOn = true, cureBy = 1,
                polyOn = true, poly = "__keep__", mummyCureOn = true, cmScrollUseOn = false, cmScrollBuyOn = false, repairOn = true, repairAt = 5, silverArrowBuyOn = true, knifeOn = false, knifeType = 1, darkStone = false, elfStone = true, matNoBuy = false, deathPause = true,
                openMode = "keep", openMpPct = 50, aoeMode = "keep", aoeCount = 3, aoeMpPct = 50, atkMode = "keep", atkMpPct = 50, atkGap = 0, drainHpPct = 0, restMpOn = false, restMpPct = 30, restMpUp = 60, det13 = false, det72 = false, healMode = "keep", healHpPct = 70, hpSkillMode = "keep", hpSkillPct = 60, hpSkillMp = 90, convGap = 0, immuneOn = false, immuneN = 3, magicHelmOn = false,
                summonMode = "keep", dollMode = "keep", petMpPct = 30, petDeathPauseOn = true
            }),
            ("__builtin:toi_high", "🧗 內建範本：傲慢高壓保命", new
            {
                sections = new[] { "hunt", "escape", "supply", "scroll", "magic", "summon" },
                roamOn = false, roamRange = 20, chase = 0, politeOn = false, wandPull = false, hiLv = true, follow = false, leadHit = false,
                noMobTpOn = true, teleSec = 8, tpWay = 0, homeOn = true, homeHpPct = 40, homeWay = 0, escTpOn = true, escPct = 58, rhomeOn = true, rhomePct = 30, paraEsc = true, lowEffStopOn = false, pvpOn = false, pvpPct = 60, pvpMpPct = 30,
                potOn = true, potionId = -1, hpPct = 82, potFallbackOther = true, pot2On = true, pot2Id = 40012, pot2Pct = 62, greenPotOn = true, greenPot = 40018, bravePotOn = true, bluePotOn = true, bluePot = 40015, wisdomPotOn = true, breathPotOn = false, breathPot = 40032, expPotOn = false, expPot = 0, blessPotOn = false, blessPot = 49904, cureOn = true, cureBy = 1,
                polyOn = true, poly = "__keep__", mummyCureOn = true, cmScrollUseOn = true, cmScrollBuyOn = true, repairOn = true, repairAt = 4, silverArrowBuyOn = true, knifeOn = false, knifeType = 2, darkStone = true, elfStone = true, matNoBuy = false, deathPause = true,
                openMode = "keep", openMpPct = 50, aoeMode = "keep", aoeCount = 3, aoeMpPct = 50, atkMode = "keep", atkMpPct = 45, atkGap = 0, drainHpPct = 50, restMpOn = false, restMpPct = 25, restMpUp = 65, det13 = false, det72 = false, healMode = "keep", healHpPct = 75, hpSkillMode = "keep", hpSkillPct = 70, hpSkillMp = 85, convGap = 0, immuneOn = true, immuneN = 2, magicHelmOn = false,
                summonMode = "keep", dollMode = "keep", petMpPct = 30, petDeathPauseOn = true
            }),
            ("__builtin:stand_focus", "📍 內建範本：原地定點不追怪", new
            {
                sections = new[] { "hunt", "escape", "supply" },
                roamOn = true, roamRange = 0, chase = 1, politeOn = true, wandPull = false, hiLv = false, follow = false, leadHit = false,
                noMobTpOn = false, teleSec = 15, tpWay = 0, homeOn = true, homeHpPct = 30, homeWay = 0, escTpOn = true, escPct = 50, rhomeOn = false, rhomePct = 15, paraEsc = true, lowEffStopOn = false, pvpOn = false, pvpPct = 50, pvpMpPct = 30,
                potOn = true, potionId = -1, hpPct = 75, potFallbackOther = true, pot2On = false, pot2Id = -1, pot2Pct = 50, greenPotOn = true, greenPot = 40013, bravePotOn = true, bluePotOn = false, bluePot = 40015, wisdomPotOn = false, breathPotOn = false, breathPot = 40032, expPotOn = false, expPot = 0, blessPotOn = false, blessPot = 49904, cureOn = true, cureBy = 1
            })
        };
        var outList = new List<PresetChoiceItem>();
        foreach (var (key, name, cfg) in list)
        {
            using var doc = JsonDocument.Parse(JsonSerializer.Serialize(cfg));
            outList.Add(new PresetChoiceItem { Key = key, Name = name, IsBuiltin = true, Settings = doc.RootElement.Clone(), Display = name });
        }
        return outList;
    }

    private void PopulateCharSources()
    {
        var items = _chars
            .Where(c => c.NativeAuto.HasValue && c.NativeAuto.Value.ValueKind == JsonValueKind.Object)
            .Select(c => new CharSourceItem
            {
                TabId = c.TabId,
                CharName = c.CharName,
                ClassType = c.ClassType,
                NativeAuto = c.NativeAuto!.Value.Clone(),
                Display = $"{c.CharName} ({(string.IsNullOrWhiteSpace(c.ClassName) ? $"Lv.{c.Level}" : c.ClassName)})"
            })
            .ToList();
        SrcCharCombo.ItemsSource = items;
        if (items.Count > 0) SrcCharCombo.SelectedIndex = 0;
    }

    private void PopulatePresets(string? selectKey = null)
    {
        var opts = BuildBuiltinPresets();
        foreach (var p in _userPresets)
        {
            opts.Add(new PresetChoiceItem
            {
                Key = "user:" + p.Name,
                Name = p.Name,
                IsBuiltin = false,
                Settings = p.Settings.Clone(),
                Display = "⭐ " + p.Name
            });
        }
        PresetCombo.ItemsSource = opts;
        var match = !string.IsNullOrEmpty(selectKey) ? opts.FirstOrDefault(x => x.Key == selectKey) : null;
        PresetCombo.SelectedItem = match ?? opts.FirstOrDefault();
    }

    private void PopulateBuffCheckboxes(IEnumerable<int>? overrideSelected = null)
    {
        if (BuffsWrapPanel == null) return;
        if (overrideSelected != null)
        {
            _selectedBuffIds.Clear();
            foreach (var sid in overrideSelected) if (sid > 0) _selectedBuffIds.Add(sid);
        }
        var catalog = new Dictionary<int, (string Name, int Lv, bool Fallback)>();
        var learnedCnt = new Dictionary<int, int>();
        foreach (var c in _chars)
        {
            if (!c.NativeAuto.HasValue || c.NativeAuto.Value.ValueKind != JsonValueKind.Object) continue;
            var na = c.NativeAuto.Value;
            if (na.TryGetProperty("availBuffs", out var av) && av.ValueKind == JsonValueKind.Array)
            {
                foreach (var b in av.EnumerateArray())
                {
                    if (!TryInt(b, "sid", out var sid) || sid <= 0) continue;
                    var nm = TryStr(b, "name", out var bn) && !string.IsNullOrWhiteSpace(bn) ? bn : $"輔助 #{sid}";
                    var lv = TryInt(b, "lv", out var blv) ? blv : 0;
                    if (!catalog.TryGetValue(sid, out var cur) || cur.Fallback) catalog[sid] = (nm, lv, false);
                    learnedCnt[sid] = learnedCnt.GetValueOrDefault(sid) + 1;
                }
            }
            if (na.TryGetProperty("rawBuffs", out var rb) && rb.ValueKind == JsonValueKind.Array)
            {
                foreach (var x in rb.EnumerateArray())
                {
                    if (x.ValueKind == JsonValueKind.Number && x.TryGetInt32(out var sid) && sid > 0 && !catalog.ContainsKey(sid))
                    {
                        var def = DefaultBuffCatalog.FirstOrDefault(d => d.Sid == sid);
                        catalog[sid] = (string.IsNullOrEmpty(def.Name) ? $"輔助 #{sid}" : def.Name, 50, string.IsNullOrEmpty(def.Name));
                    }
                }
            }
        }
        foreach (var (sid, name) in DefaultBuffCatalog)
            if (!catalog.ContainsKey(sid)) catalog[sid] = (name, 90, true);
        foreach (var sid in _selectedBuffIds)
            if (!catalog.ContainsKey(sid)) catalog[sid] = ($"輔助 #{sid}", 99, true);

        var sorted = catalog.OrderByDescending(kv => learnedCnt.GetValueOrDefault(kv.Key) > 0)
            .ThenBy(kv => kv.Value.Lv)
            .ThenBy(kv => kv.Key)
            .ToList();

        BuffsWrapPanel.Children.Clear();
        _buffCheckBoxes.Clear();
        var style = TryFindResource("NaChk") as Style;
        foreach (var kv in sorted)
        {
            var sid = kv.Key;
            var cnt = learnedCnt.GetValueOrDefault(sid);
            var cb = new CheckBox
            {
                Tag = sid,
                Content = cnt > 0 ? $"{kv.Value.Name} ({cnt})" : kv.Value.Name,
                IsChecked = _selectedBuffIds.Contains(sid),
                Foreground = cnt > 0 ? Fmt.BrushOf("#E6F1FF") : Fmt.BrushOf("#8EA6C7"),
                FontSize = 11.5,
                Margin = new Thickness(0, 2, 10, 2),
                ToolTip = cnt > 0
                    ? $"技能 ID #{sid} · 目前有 {cnt} 隻線上角色已學會"
                    : $"技能 ID #{sid} · 預設目錄（未學會該招的角色會自動安全略過）"
            };
            if (style != null) cb.Style = style;
            cb.Checked += BuffCheck_Changed;
            cb.Unchecked += BuffCheck_Changed;
            _buffCheckBoxes.Add(cb);
            BuffsWrapPanel.Children.Add(cb);
        }
        UpdateBuffsCountText();
    }

    private void BuffCheck_Changed(object sender, RoutedEventArgs e)
    {
        if (sender is CheckBox cb && cb.Tag is int sid)
        {
            if (cb.IsChecked == true) _selectedBuffIds.Add(sid);
            else _selectedBuffIds.Remove(sid);
        }
        if (!_syncingMutex && CmbBuffsMode != null && GetComboTag(CmbBuffsMode, "keep") == "keep")
            SelectComboTag(CmbBuffsMode, "set");
        UpdateBuffsCountText();
    }

    private void UpdateBuffsCountText()
    {
        if (TxtBuffsCount != null) TxtBuffsCount.Text = $"已勾選 {_selectedBuffIds.Count} 項";
    }

    private void BtnBuffsAll_Click(object sender, RoutedEventArgs e)
    {
        _syncingMutex = true;
        try
        {
            foreach (var cb in _buffCheckBoxes)
            {
                cb.IsChecked = true;
                if (cb.Tag is int sid) _selectedBuffIds.Add(sid);
            }
            if (CmbBuffsMode != null && GetComboTag(CmbBuffsMode, "keep") == "keep") SelectComboTag(CmbBuffsMode, "set");
        }
        finally { _syncingMutex = false; }
        UpdateBuffsCountText();
    }

    private void BtnBuffsNone_Click(object sender, RoutedEventArgs e)
    {
        _syncingMutex = true;
        try
        {
            foreach (var cb in _buffCheckBoxes) cb.IsChecked = false;
            _selectedBuffIds.Clear();
            if (CmbBuffsMode != null && GetComboTag(CmbBuffsMode, "keep") == "keep") SelectComboTag(CmbBuffsMode, "set");
        }
        finally { _syncingMutex = false; }
        UpdateBuffsCountText();
    }

    private void UpdateSectionCardVisuals()
    {
        if (!_uiReady) return;
        if (CardHunt != null && SecHunt != null) CardHunt.Opacity = SecHunt.IsChecked == true ? 1.0 : 0.45;
        if (TxtRoamRange != null && ChkRoamOn != null) TxtRoamRange.Opacity = ChkRoamOn.IsChecked == true ? 1.0 : 0.5;
        if (CardEscape != null && SecEscape != null) CardEscape.Opacity = SecEscape.IsChecked == true ? 1.0 : 0.45;
        if (CardSupply != null && SecSupply != null) CardSupply.Opacity = SecSupply.IsChecked == true ? 1.0 : 0.45;
        if (CardScroll != null && SecScroll != null) CardScroll.Opacity = SecScroll.IsChecked == true ? 1.0 : 0.45;
        if (CardMagic != null && SecMagic != null) CardMagic.Opacity = SecMagic.IsChecked == true ? 1.0 : 0.45;
        if (CardSummon != null && SecSummon != null) CardSummon.Opacity = SecSummon.IsChecked == true ? 1.0 : 0.45;
    }

    private void SecToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (!_uiReady) return;
        UpdateSectionCardVisuals();
        if (IsLoaded) UpdateValidationBanner();
    }

    private void AnyField_Changed(object sender, RoutedEventArgs e)
    {
        if (!_uiReady) return;
        if (IsLoaded) UpdateValidationBanner();
    }

    private void PresetCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!_uiReady || !IsLoaded) return;
        if (PresetCombo.SelectedItem is PresetChoiceItem p && !p.IsBuiltin && PresetNameBox != null)
            PresetNameBox.Text = p.Name;
    }

    private void RenderTargetSummary()
    {
        if (TargetSummaryText == null) return;
        var activeTargets = GetActiveTargets();
        if (activeTargets.Count == 0)
        {
            TargetSummaryText.Text = "⚠ 目前沒有符合條件的目標帳號（請檢查勾選狀態或帳號顯示設定）";
            return;
        }
        var clsGroups = activeTargets
            .GroupBy(c => string.IsNullOrWhiteSpace(c.ClassName) ? "未知" : c.ClassName)
            .Select(g => $"{g.Key}×{g.Count()}");
        var clsTxt = string.Join(" · ", clsGroups);
        var withNa = activeTargets.Where(c => c.NativeAuto.HasValue && c.NativeAuto.Value.ValueKind == JsonValueKind.Object).ToList();
        if (withNa.Count == 0)
        {
            TargetSummaryText.Text = $"📊 目標 {activeTargets.Count} 隻（{clsTxt}）｜ ⚠ 尚未收到任何角色回報內建 AUTO（請確認已進遊戲並升級至最新版）";
            return;
        }
        var hpVals = new SortedSet<int>();
        var homeVals = new SortedSet<int>();
        int roamCnt = 0, tpCnt = 0;
        foreach (var c in withNa)
        {
            var na = c.NativeAuto!.Value;
            hpVals.Add(TryInt(na, "hpPct", out var hp) ? hp : 70);
            var hOn = TryBool(na, "homeOn", out var hb) && hb;
            homeVals.Add(hOn ? (TryInt(na, "homeHpPct", out var hh) ? hh : 30) : 0);
            if (TryBool(na, "roamOn", out var rb) && rb) roamCnt++;
            if (TryBool(na, "noMobTpOn", out var tb) && tb) tpCnt++;
        }
        var hpSpan = hpVals.Count == 1 ? $"{hpVals.Min}%" : $"{hpVals.Min}~{hpVals.Max}%";
        var homeSpan = homeVals.Count == 1 ? (homeVals.Min > 0 ? $"{homeVals.Min}%" : "關") : $"{homeVals.Min}~{homeVals.Max}%";
        var missTxt = withNa.Count < _targetChars.Count ? $" · ⚠ {_targetChars.Count - withNa.Count} 隻未回報" : "";
        TargetSummaryText.Text = $"📊 目標 {_targetChars.Count} 隻（{clsTxt}）｜ 現況回報 {withNa.Count} 隻：喝水 {hpSpan} · 回村 {homeSpan} · 巡邏 {roamCnt}隻 · 沒怪瞬移 {tpCnt}隻{missTxt}";
    }

    private (bool ok, List<string> errs, List<string> warns) UpdateValidationBanner()
    {
        var errs = new List<string>();
        var warns = new List<string>();
        if (!_uiReady || SecHunt == null || ValidationBorder == null || ValidationText == null) return (true, errs, warns);
        var sec = new HashSet<string>();
        if (SecHunt.IsChecked == true) sec.Add("hunt");
        if (SecEscape.IsChecked == true) sec.Add("escape");
        if (SecSupply.IsChecked == true) sec.Add("supply");
        if (SecScroll.IsChecked == true) sec.Add("scroll");
        if (SecMagic.IsChecked == true) sec.Add("magic");
        if (SecSummon.IsChecked == true) sec.Add("summon");
        var hasClone = ChkCloneSkills.IsChecked == true || ChkCloneBuffs.IsChecked == true || ChkCloneLists.IsChecked == true;
        if (hasClone) sec.Add("clone");

        if (sec.Count == 0) errs.Add("請至少勾選 1 個要套用的設定分區");

        var hpPct = ParseInt(TxtHpPct, 1, 95, 70);
        var pot2Pct = ParseInt(TxtPot2Pct, 1, 95, 50);
        var homeHpPct = ParseInt(TxtHomeHpPct, 1, 90, 30);
        var escPct = ParseInt(TxtEscPct, 10, 60, 60);
        var restLo = ParseInt(TxtRestMpPct, 1, 95, 30);
        var restHi = ParseInt(TxtRestMpUp, 2, 100, 60);
        var polyStr = (TxtPoly.Text ?? "").Trim();

        if (sec.Contains("hunt") && ChkRoamOn.IsChecked != true && GetComboIntTag(CmbChase, 0) == 1)
            warns.Add("已關閉巡邏範圍（將套用不限巡邏範圍 roamRange=0），目前仍維持「不追怪」打法");
        if (sec.Contains("escape") && sec.Contains("supply") && ChkHomeOn.IsChecked == true && ChkPotOn.IsChecked == true && homeHpPct >= hpPct)
            warns.Add($"低血回村 ({homeHpPct}%) ≥ 主藥水 ({hpPct}%)，可能還沒喝水就先回村");
        if (sec.Contains("escape") && ChkEscTpOn.IsChecked == true && ChkHomeOn.IsChecked == true && escPct <= homeHpPct)
            warns.Add($"撐不住先瞬移 ({escPct}%) ≤ 低血回村 ({homeHpPct}%)，將直接觸發回村");
        if (sec.Contains("supply") && ChkPotOn.IsChecked == true && ChkPot2On.IsChecked == true && pot2Pct >= hpPct)
            warns.Add($"第二藥水 ({pot2Pct}%) ≥ 主藥水 ({hpPct}%)，將優先改喝第二藥水");
        if (sec.Contains("magic") && ChkRestMpOn.IsChecked == true && restHi <= restLo)
            warns.Add($"回魔目標 ({restHi}%) ≤ 休息門檻 ({restLo}%)，寫入時將自動修正為 {Math.Min(100, restLo + 1)}%");
        if (sec.Contains("scroll") && ChkPolyOn.IsChecked == true && !string.IsNullOrEmpty(polyStr) && polyStr != "__keep__")
            warns.Add($"已強制指定全隊變身為「{polyStr}」（保留各職原變身請填 __keep__）");
        if (hasClone && !_rawSkills.HasValue && !_rawBuffs.HasValue && !_rawLists.HasValue)
            warns.Add("已勾選範本複製項目，但尚未按上方「讀取設定」載入來源範本");

        if (errs.Count > 0)
        {
            ValidationBorder.Background = Fmt.BrushOf("#34121D");
            ValidationBorder.BorderBrush = Fmt.BrushOf("#D9485B");
            ValidationText.Foreground = Fmt.BrushOf("#FFB3BC");
            ValidationText.Text = "⛔ " + string.Join(" ｜ ", errs);
            ValidationBorder.Visibility = Visibility.Visible;
        }
        else if (warns.Count > 0)
        {
            ValidationBorder.Background = Fmt.BrushOf("#2B1E0E");
            ValidationBorder.BorderBrush = Fmt.BrushOf("#B4691E");
            ValidationText.Foreground = Fmt.BrushOf("#FFD599");
            ValidationText.Text = "⚠ 提醒：" + string.Join(" ｜ ", warns);
            ValidationBorder.Visibility = Visibility.Visible;
        }
        else
        {
            ValidationBorder.Visibility = Visibility.Collapsed;
        }
        return (errs.Count == 0, errs, warns);
    }

    private void SetBusy(bool busy)
    {
        _isBusy = busy;
        if (BtnApply != null) BtnApply.IsEnabled = !busy;
        if (BtnApplyStart != null) BtnApplyStart.IsEnabled = !busy;
        if (BtnSavePreset != null) BtnSavePreset.IsEnabled = !busy;
        if (BtnDeletePreset != null) BtnDeletePreset.IsEnabled = !busy;
    }

    private void SecAllBtn_Click(object sender, RoutedEventArgs e)
    {
        SecHunt.IsChecked = SecEscape.IsChecked = SecSupply.IsChecked = SecScroll.IsChecked = SecMagic.IsChecked = SecSummon.IsChecked = true;
    }

    private void SecNoneBtn_Click(object sender, RoutedEventArgs e)
    {
        SecHunt.IsChecked = SecEscape.IsChecked = SecSupply.IsChecked = SecScroll.IsChecked = SecMagic.IsChecked = SecSummon.IsChecked = false;
    }

    private void RoamOn_Changed(object sender, RoutedEventArgs e)
    {
        if (TxtRoamRange != null && ChkRoamOn != null) TxtRoamRange.Opacity = ChkRoamOn.IsChecked == true ? 1.0 : 0.5;
        if (_syncingMutex || !IsLoaded) return;
        _syncingMutex = true;
        try { if (ChkRoamOn?.IsChecked == true) ChkNoMobTpOn.IsChecked = false; }
        finally { _syncingMutex = false; }
        UpdateValidationBanner();
    }

    private void NoMobTpOn_Changed(object sender, RoutedEventArgs e)
    {
        if (_syncingMutex || !IsLoaded) return;
        _syncingMutex = true;
        try
        {
            if (ChkNoMobTpOn.IsChecked == true)
            {
                ChkRoamOn.IsChecked = false;
                SelectComboTag(CmbChase, "0");
            }
        }
        finally { _syncingMutex = false; }
    }

    private void CmbChase_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_syncingMutex || !IsLoaded) return;
        if (GetComboTag(CmbChase, "0") == "1")
        {
            _syncingMutex = true;
            try { ChkRoamOn.IsChecked = true; ChkNoMobTpOn.IsChecked = false; }
            finally { _syncingMutex = false; }
        }
    }

    private static string GetComboTag(ComboBox cmb, string fb) =>
        (cmb.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? fb;

    private static int GetComboIntTag(ComboBox cmb, int fb) =>
        int.TryParse(GetComboTag(cmb, fb.ToString()), out var v) ? v : fb;

    private static void SelectComboTag(ComboBox cmb, string tag, string? fallbackLabel = null)
    {
        foreach (var item in cmb.Items)
        {
            if (item is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), tag, StringComparison.Ordinal))
            {
                cmb.SelectedItem = cbi;
                return;
            }
        }
        if (!string.IsNullOrEmpty(fallbackLabel))
        {
            var added = new ComboBoxItem { Content = fallbackLabel, Tag = tag };
            cmb.Items.Add(added);
            cmb.SelectedItem = added;
        }
    }

    private static int ParseInt(TextBox tb, int lo, int hi, int fb) =>
        int.TryParse((tb.Text ?? "").Trim(), out var v) ? Math.Clamp(v, lo, hi) : fb;

    private static bool TryBool(JsonElement root, string prop, out bool val)
    {
        val = false;
        if (!root.TryGetProperty(prop, out var el)) return false;
        if (el.ValueKind == JsonValueKind.True) { val = true; return true; }
        if (el.ValueKind == JsonValueKind.False) { val = false; return true; }
        if (el.ValueKind == JsonValueKind.Number && el.TryGetDouble(out var d)) { val = d != 0; return true; }
        return false;
    }

    private static bool TryInt(JsonElement root, string prop, out int val)
    {
        val = 0;
        if (!root.TryGetProperty(prop, out var el)) return false;
        if (el.ValueKind == JsonValueKind.Number && el.TryGetInt32(out val)) return true;
        if (el.ValueKind == JsonValueKind.String && int.TryParse(el.GetString(), out val)) return true;
        return false;
    }

    private static bool TryStr(JsonElement root, string prop, out string val)
    {
        val = "";
        if (!root.TryGetProperty(prop, out var el) || el.ValueKind != JsonValueKind.String) return false;
        val = el.GetString() ?? "";
        return true;
    }

    private void WriteFromJson(JsonElement d, string srcName)
    {
        _syncingMutex = true;
        try
        {
            if (d.TryGetProperty("sections", out var secEl) && secEl.ValueKind == JsonValueKind.Array && secEl.GetArrayLength() > 0)
            {
                var set = new HashSet<string>(secEl.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString() ?? ""));
                SecHunt.IsChecked = set.Contains("hunt");
                SecEscape.IsChecked = set.Contains("escape");
                SecSupply.IsChecked = set.Contains("supply");
                SecScroll.IsChecked = set.Contains("scroll");
                SecMagic.IsChecked = set.Contains("magic");
                SecSummon.IsChecked = set.Contains("summon");
            }
            if (TryBool(d, "roamOn", out var b)) ChkRoamOn.IsChecked = b;
            if (TryInt(d, "roamRange", out var iv)) TxtRoamRange.Text = iv.ToString();
            if (TryInt(d, "chase", out iv)) SelectComboTag(CmbChase, iv.ToString());
            if (TryBool(d, "politeOn", out b)) ChkPoliteOn.IsChecked = b;
            if (TryBool(d, "wandPull", out b)) ChkWandPull.IsChecked = b;
            if (TryBool(d, "hiLv", out b)) ChkHiLv.IsChecked = b;
            if (TryBool(d, "follow", out b)) ChkFollow.IsChecked = b;
            if (TryBool(d, "leadHit", out b)) ChkLeadHit.IsChecked = b;

            if (TryBool(d, "noMobTpOn", out b)) ChkNoMobTpOn.IsChecked = b;
            if (TryInt(d, "teleSec", out iv)) TxtTeleSec.Text = iv.ToString();
            if (TryInt(d, "tpWay", out iv)) SelectComboTag(CmbTpWay, iv.ToString());
            if (TryBool(d, "homeOn", out b)) ChkHomeOn.IsChecked = b;
            if (TryInt(d, "homeHpPct", out iv)) TxtHomeHpPct.Text = iv.ToString();
            if (TryInt(d, "homeWay", out iv)) SelectComboTag(CmbHomeWay, iv.ToString());
            if (TryBool(d, "escTpOn", out b)) ChkEscTpOn.IsChecked = b;
            if (TryInt(d, "escPct", out iv)) TxtEscPct.Text = iv.ToString();
            if (TryBool(d, "rhomeOn", out b)) ChkRhomeOn.IsChecked = b;
            if (TryInt(d, "rhomePct", out iv)) TxtRhomePct.Text = iv.ToString();
            if (TryBool(d, "paraEsc", out b)) ChkParaEsc.IsChecked = b;
            if (TryBool(d, "lowEffStopOn", out b)) ChkLowEffStopOn.IsChecked = b;
            if (TryBool(d, "pvpOn", out b)) ChkPvpOn.IsChecked = b;
            if (TryInt(d, "pvpPct", out iv)) TxtPvpPct.Text = iv.ToString();
            if (TryInt(d, "pvpMpPct", out iv)) TxtPvpMpPct.Text = iv.ToString();

            if (TryBool(d, "potOn", out b)) ChkPotOn.IsChecked = b;
            if (TryInt(d, "potionId", out iv)) SelectComboTag(CmbPotionId, iv.ToString(), iv > 0 ? $"藥水 #{iv}" : null);
            if (TryInt(d, "hpPct", out iv)) TxtHpPct.Text = iv.ToString();
            if (TryBool(d, "potFallbackOther", out b)) ChkPotFallback.IsChecked = b;
            if (TryBool(d, "pot2On", out b)) ChkPot2On.IsChecked = b;
            if (TryInt(d, "pot2Id", out iv)) SelectComboTag(CmbPot2Id, iv.ToString(), iv > 0 ? $"藥水 #{iv}" : null);
            if (TryInt(d, "pot2Pct", out iv)) TxtPot2Pct.Text = iv.ToString();
            if (TryBool(d, "greenPotOn", out b)) ChkGreenPotOn.IsChecked = b;
            if (TryInt(d, "greenPot", out iv)) SelectComboTag(CmbGreenPot, iv.ToString());
            if (TryBool(d, "bravePotOn", out b)) ChkBravePotOn.IsChecked = b;
            if (TryBool(d, "bluePotOn", out b)) ChkBluePotOn.IsChecked = b;
            if (TryInt(d, "bluePot", out iv)) SelectComboTag(CmbBluePot, iv.ToString());
            if (TryBool(d, "wisdomPotOn", out b)) ChkWisdomPotOn.IsChecked = b;
            if (TryBool(d, "breathPotOn", out b)) ChkBreathPotOn.IsChecked = b;
            if (TryInt(d, "breathPot", out iv)) SelectComboTag(CmbBreathPot, iv.ToString());
            if (TryBool(d, "expPotOn", out b)) ChkExpPotOn.IsChecked = b;
            if (TryInt(d, "expPot", out iv)) SelectComboTag(CmbExpPot, iv.ToString());
            if (TryBool(d, "blessPotOn", out b)) ChkBlessPotOn.IsChecked = b;
            if (TryInt(d, "blessPot", out iv)) SelectComboTag(CmbBlessPot, iv.ToString());
            if (TryBool(d, "cureOn", out b)) ChkCureOn.IsChecked = b;
            if (TryInt(d, "cureBy", out iv)) SelectComboTag(CmbCureBy, iv.ToString());

            if (TryBool(d, "polyOn", out b)) ChkPolyOn.IsChecked = b;
            if (TryStr(d, "poly", out var sv)) TxtPoly.Text = sv;
            if (TryBool(d, "mummyCureOn", out b)) ChkMummyCureOn.IsChecked = b;
            if (TryBool(d, "cmScrollUseOn", out b)) ChkCmUseOn.IsChecked = b;
            if (TryBool(d, "cmScrollBuyOn", out b)) ChkCmBuyOn.IsChecked = b;
            if (TryBool(d, "repairOn", out b)) ChkRepairOn.IsChecked = b;
            if (TryInt(d, "repairAt", out iv)) TxtRepairAt.Text = iv.ToString();
            if (TryBool(d, "silverArrowBuyOn", out b)) ChkSilverArrow.IsChecked = b;
            if (TryBool(d, "knifeOn", out b)) ChkKnifeOn.IsChecked = b;
            if (TryInt(d, "knifeType", out iv)) SelectComboTag(CmbKnifeType, iv.ToString());
            if (TryBool(d, "darkStone", out b)) ChkDarkStone.IsChecked = b;
            if (TryBool(d, "elfStone", out b)) ChkElfStone.IsChecked = b;
            if (TryBool(d, "matNoBuy", out b)) ChkMatNoBuy.IsChecked = b;
            if (TryBool(d, "deathPause", out b)) ChkDeathPause.IsChecked = b;

            if (TryStr(d, "openMode", out sv)) SelectComboTag(CmbOpenMode, sv);
            if (TryInt(d, "openMpPct", out iv)) TxtOpenMpPct.Text = iv.ToString();
            if (TryStr(d, "aoeMode", out sv)) SelectComboTag(CmbAoeMode, sv);
            if (TryInt(d, "aoeCount", out iv)) TxtAoeCount.Text = iv.ToString();
            if (TryInt(d, "aoeMpPct", out iv)) TxtAoeMpPct.Text = iv.ToString();
            if (TryStr(d, "atkMode", out sv)) SelectComboTag(CmbAtkMode, sv);
            if (TryInt(d, "atkMpPct", out iv)) TxtAtkMpPct.Text = iv.ToString();
            if (TryInt(d, "atkGap", out iv)) TxtAtkGap.Text = iv.ToString();
            if (TryInt(d, "drainHpPct", out iv)) TxtDrainHpPct.Text = iv.ToString();
            if (TryBool(d, "restMpOn", out b)) ChkRestMpOn.IsChecked = b;
            if (TryInt(d, "restMpPct", out iv)) TxtRestMpPct.Text = iv.ToString();
            if (TryInt(d, "restMpUp", out iv)) TxtRestMpUp.Text = iv.ToString();
            if (TryBool(d, "det13", out b)) ChkDet13.IsChecked = b;
            if (TryBool(d, "det72", out b)) ChkDet72.IsChecked = b;
            if (TryStr(d, "healMode", out sv)) SelectComboTag(CmbHealMode, sv);
            if (TryInt(d, "healHpPct", out iv)) TxtHealHpPct.Text = iv.ToString();
            if (TryStr(d, "hpSkillMode", out sv)) SelectComboTag(CmbHpSkillMode, sv);
            if (TryInt(d, "hpSkillPct", out iv)) TxtHpSkillPct.Text = iv.ToString();
            if (TryInt(d, "hpSkillMp", out iv)) TxtHpSkillMp.Text = iv.ToString();
            if (TryInt(d, "convGap", out iv)) TxtConvGap.Text = iv.ToString();
            if (TryBool(d, "immuneOn", out b)) ChkImmuneOn.IsChecked = b;
            if (TryInt(d, "immuneN", out iv)) TxtImmuneN.Text = iv.ToString();
            if (TryBool(d, "magicHelmOn", out b)) ChkMagicHelmOn.IsChecked = b;
            var hasBuffsModeProp = TryStr(d, "buffsMode", out sv);
            if (hasBuffsModeProp && CmbBuffsMode != null) SelectComboTag(CmbBuffsMode, sv);
            if (d.TryGetProperty("buffIds", out var biEl) && biEl.ValueKind == JsonValueKind.Array)
            {
                var ids = biEl.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.Number && x.TryGetInt32(out var n) && n > 0).Select(x => x.GetInt32()).ToList();
                PopulateBuffCheckboxes(ids);
            }
            else if (d.TryGetProperty("rawBuffs", out var rbEl2) && rbEl2.ValueKind == JsonValueKind.Array)
            {
                var ids = rbEl2.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.Number && x.TryGetInt32(out var n) && n > 0).Select(x => x.GetInt32()).ToList();
                PopulateBuffCheckboxes(ids);
                if (!hasBuffsModeProp && ids.Count > 0 && CmbBuffsMode != null) SelectComboTag(CmbBuffsMode, "set");
            }

            if (TryStr(d, "summonMode", out sv)) SelectComboTag(CmbSummonMode, sv);
            if (TryStr(d, "dollMode", out sv)) SelectComboTag(CmbDollMode, sv);
            if (TryInt(d, "petMpPct", out iv)) TxtPetMpPct.Text = iv.ToString();
            if (TryBool(d, "petDeathPauseOn", out b)) ChkPetDeathPauseOn.IsChecked = b;
            if (TryBool(d, "cloneSkills", out b)) ChkCloneSkills.IsChecked = b;
            if (TryBool(d, "cloneBuffs", out b)) ChkCloneBuffs.IsChecked = b;
            if (TryBool(d, "cloneLists", out b)) ChkCloneLists.IsChecked = b;
            if (TryBool(d, "cloneSameClassOnly", out b)) ChkCloneSameClassOnly.IsChecked = b;

            var hasRaw = false;
            if (d.TryGetProperty("rawSkills", out var rs) && rs.ValueKind == JsonValueKind.Object) { _rawSkills = rs.Clone(); hasRaw = true; }
            if (d.TryGetProperty("rawBuffs", out var rb) && rb.ValueKind == JsonValueKind.Array) { _rawBuffs = rb.Clone(); hasRaw = true; }
            if (d.TryGetProperty("rawLists", out var rl) && rl.ValueKind == JsonValueKind.Object) { _rawLists = rl.Clone(); hasRaw = true; }
            if (TryInt(d, "sourceClassType", out var sct)) _rawClassType = sct;
            else if (TryInt(d, "classType", out var ct)) _rawClassType = ct;
            if (hasRaw)
            {
                _rawSrcName = srcName;
                var clsLabel = _rawClassType switch { 0 => "[王族] ", 1 => "[騎士] ", 2 => "[妖精] ", 3 => "[法師] ", 4 => "[黑妖] ", _ => "" };
                var bCnt = _rawBuffs?.GetArrayLength() ?? 0;
                var sCnt = (_rawLists.HasValue && _rawLists.Value.TryGetProperty("sell", out var sArr) && sArr.ValueKind == JsonValueKind.Array) ? sArr.GetArrayLength() : 0;
                TxtCloneInfo.Text = $"已載入範本 {clsLabel}「{_rawSrcName}」：輔助魔法 {bCnt} 個 · 賣物 {sCnt} 項（勾選上方項目即一併複製）";
            }
        }
        finally
        {
            _syncingMutex = false;
            UpdateSectionCardVisuals();
            UpdateValidationBanner();
        }
    }

    public Dictionary<string, object?> ReadPatchDictionary()
    {
        var sections = new List<string>();
        if (SecHunt.IsChecked == true) sections.Add("hunt");
        if (SecEscape.IsChecked == true) sections.Add("escape");
        if (SecSupply.IsChecked == true) sections.Add("supply");
        if (SecScroll.IsChecked == true) sections.Add("scroll");
        if (SecMagic.IsChecked == true) sections.Add("magic");
        if (SecSummon.IsChecked == true) sections.Add("summon");
        var cloneSkills = ChkCloneSkills.IsChecked == true;
        var cloneBuffs = ChkCloneBuffs.IsChecked == true;
        var cloneLists = ChkCloneLists.IsChecked == true;
        if (cloneSkills || cloneBuffs || cloneLists) sections.Add("clone");

        var dict = new Dictionary<string, object?>
        {
            ["sections"] = sections,
            ["roamOn"] = ChkRoamOn.IsChecked == true,
            ["roamRange"] = ParseInt(TxtRoamRange, 0, 60, 20),
            ["chase"] = GetComboIntTag(CmbChase, 0),
            ["politeOn"] = ChkPoliteOn.IsChecked == true,
            ["wandPull"] = ChkWandPull.IsChecked == true,
            ["hiLv"] = ChkHiLv.IsChecked == true,
            ["follow"] = ChkFollow.IsChecked == true,
            ["leadHit"] = ChkLeadHit.IsChecked == true,

            ["noMobTpOn"] = ChkNoMobTpOn.IsChecked == true,
            ["teleSec"] = ParseInt(TxtTeleSec, 3, 120, 10),
            ["tpWay"] = GetComboIntTag(CmbTpWay, 0),
            ["homeOn"] = ChkHomeOn.IsChecked == true,
            ["homeHpPct"] = ParseInt(TxtHomeHpPct, 1, 90, 30),
            ["homeWay"] = GetComboIntTag(CmbHomeWay, 0),
            ["escTpOn"] = ChkEscTpOn.IsChecked == true,
            ["escPct"] = ParseInt(TxtEscPct, 10, 60, 60),
            ["rhomeOn"] = ChkRhomeOn.IsChecked == true,
            ["rhomePct"] = ParseInt(TxtRhomePct, 5, 50, 15),
            ["paraEsc"] = ChkParaEsc.IsChecked == true,
            ["lowEffStopOn"] = ChkLowEffStopOn.IsChecked == true,
            ["pvpOn"] = ChkPvpOn.IsChecked == true,
            ["pvpPct"] = ParseInt(TxtPvpPct, 10, 90, 50),
            ["pvpMpPct"] = ParseInt(TxtPvpMpPct, 0, 100, 30),

            ["potOn"] = ChkPotOn.IsChecked == true,
            ["potionId"] = GetComboIntTag(CmbPotionId, -1),
            ["hpPct"] = ParseInt(TxtHpPct, 1, 95, 70),
            ["potFallbackOther"] = ChkPotFallback.IsChecked == true,
            ["pot2On"] = ChkPot2On.IsChecked == true,
            ["pot2Id"] = GetComboIntTag(CmbPot2Id, -1),
            ["pot2Pct"] = ParseInt(TxtPot2Pct, 1, 95, 50),
            ["greenPotOn"] = ChkGreenPotOn.IsChecked == true,
            ["greenPot"] = GetComboIntTag(CmbGreenPot, 40013),
            ["bravePotOn"] = ChkBravePotOn.IsChecked == true,
            ["bluePotOn"] = ChkBluePotOn.IsChecked == true,
            ["bluePot"] = GetComboIntTag(CmbBluePot, 40015),
            ["wisdomPotOn"] = ChkWisdomPotOn.IsChecked == true,
            ["breathPotOn"] = ChkBreathPotOn.IsChecked == true,
            ["breathPot"] = GetComboIntTag(CmbBreathPot, 40032),
            ["expPotOn"] = ChkExpPotOn.IsChecked == true,
            ["expPot"] = GetComboIntTag(CmbExpPot, 0),
            ["blessPotOn"] = ChkBlessPotOn.IsChecked == true,
            ["blessPot"] = GetComboIntTag(CmbBlessPot, 49904),
            ["cureOn"] = ChkCureOn.IsChecked == true,
            ["cureBy"] = GetComboIntTag(CmbCureBy, 1),

            ["polyOn"] = ChkPolyOn.IsChecked == true,
            ["poly"] = TxtPoly.Text ?? "__keep__",
            ["mummyCureOn"] = ChkMummyCureOn.IsChecked == true,
            ["cmScrollUseOn"] = ChkCmUseOn.IsChecked == true,
            ["cmScrollBuyOn"] = ChkCmBuyOn.IsChecked == true,
            ["repairOn"] = ChkRepairOn.IsChecked == true,
            ["repairAt"] = ParseInt(TxtRepairAt, 1, 10, 5),
            ["silverArrowBuyOn"] = ChkSilverArrow.IsChecked == true,
            ["knifeOn"] = ChkKnifeOn.IsChecked == true,
            ["knifeType"] = GetComboIntTag(CmbKnifeType, 1),
            ["darkStone"] = ChkDarkStone.IsChecked == true,
            ["elfStone"] = ChkElfStone.IsChecked == true,
            ["matNoBuy"] = ChkMatNoBuy.IsChecked == true,
            ["deathPause"] = ChkDeathPause.IsChecked == true,

            ["openMode"] = GetComboTag(CmbOpenMode, "keep"),
            ["openMpPct"] = ParseInt(TxtOpenMpPct, 0, 100, 50),
            ["aoeMode"] = GetComboTag(CmbAoeMode, "keep"),
            ["aoeCount"] = ParseInt(TxtAoeCount, 2, 8, 3),
            ["aoeMpPct"] = ParseInt(TxtAoeMpPct, 0, 100, 50),
            ["atkMode"] = GetComboTag(CmbAtkMode, "keep"),
            ["atkMpPct"] = ParseInt(TxtAtkMpPct, 0, 100, 50),
            ["atkGap"] = ParseInt(TxtAtkGap, 0, 30, 0),
            ["drainHpPct"] = ParseInt(TxtDrainHpPct, 0, 99, 0),
            ["restMpOn"] = ChkRestMpOn.IsChecked == true,
            ["restMpPct"] = ParseInt(TxtRestMpPct, 1, 95, 30),
            ["restMpUp"] = ParseInt(TxtRestMpUp, 2, 100, 60),
            ["det13"] = ChkDet13.IsChecked == true,
            ["det72"] = ChkDet72.IsChecked == true,
            ["healMode"] = GetComboTag(CmbHealMode, "keep"),
            ["healHpPct"] = ParseInt(TxtHealHpPct, 1, 95, 70),
            ["hpSkillMode"] = GetComboTag(CmbHpSkillMode, "keep"),
            ["hpSkillPct"] = ParseInt(TxtHpSkillPct, 0, 100, 60),
            ["hpSkillMp"] = ParseInt(TxtHpSkillMp, 1, 100, 90),
            ["convGap"] = ParseInt(TxtConvGap, 0, 30, 0),
            ["immuneOn"] = ChkImmuneOn.IsChecked == true,
            ["immuneN"] = ParseInt(TxtImmuneN, 1, 10, 3),
            ["magicHelmOn"] = ChkMagicHelmOn.IsChecked == true,
            ["buffsMode"] = CmbBuffsMode != null ? GetComboTag(CmbBuffsMode, "keep") : "keep",
            ["buffIds"] = _selectedBuffIds.OrderBy(x => x).ToList(),

            ["summonMode"] = GetComboTag(CmbSummonMode, "keep"),
            ["dollMode"] = GetComboTag(CmbDollMode, "keep"),
            ["petMpPct"] = ParseInt(TxtPetMpPct, 0, 100, 30),
            ["petDeathPauseOn"] = ChkPetDeathPauseOn.IsChecked == true,

            ["cloneSkills"] = cloneSkills,
            ["cloneBuffs"] = cloneBuffs,
            ["cloneLists"] = cloneLists,
            ["cloneSameClassOnly"] = ChkCloneSameClassOnly.IsChecked != false,
            ["sourceClassType"] = _rawClassType
        };
        if (cloneSkills && _rawSkills.HasValue) dict["rawSkills"] = _rawSkills.Value;
        if (cloneBuffs && _rawBuffs.HasValue) dict["rawBuffs"] = _rawBuffs.Value;
        if (cloneLists && _rawLists.HasValue) dict["rawLists"] = _rawLists.Value;
        return dict;
    }

    private void LoadCharBtn_Click(object sender, RoutedEventArgs e)
    {
        if (SrcCharCombo.SelectedItem is not CharSourceItem item)
        {
            StatusText.Text = "⚠ 目前尚無角色回報內建 AUTO 資料（請確認分頁已進遊戲並升級最新版）";
            return;
        }
        var keepPersonal = ChkLoadKeepPersonal?.IsChecked == true;
        _rawClassType = item.ClassType;
        WriteFromJson(item.NativeAuto, item.CharName);
        if (keepPersonal)
        {
            SelectComboTag(CmbPotionId, "-1");
            SelectComboTag(CmbPot2Id, "-1");
            TxtPoly.Text = "__keep__";
            if (CmbBuffsMode != null) SelectComboTag(CmbBuffsMode, "keep");
            UpdateValidationBanner();
        }
        CurrentPatch = ReadPatchDictionary();
        StatusText.Text = $"📥 已讀取「{item.CharName}」內建 AUTO 設置" + (keepPersonal ? "（已保留各角原藥水／原變身／原輔助魔法）" : "（含指定藥水／變身／輔助魔法）");
    }

    private void LoadPresetBtn_Click(object sender, RoutedEventArgs e)
    {
        if (PresetCombo.SelectedItem is not PresetChoiceItem p) return;
        if (!p.IsBuiltin && PresetNameBox != null) PresetNameBox.Text = p.Name;
        WriteFromJson(p.Settings, p.Name);
        CurrentPatch = ReadPatchDictionary();
        StatusText.Text = $"✓ 已載入範本：{p.Name}";
    }

    private async void SavePresetBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy || _isClosing) return;
        var nm = (PresetNameBox.Text ?? "").Trim();
        if (string.IsNullOrEmpty(nm) && PresetCombo.SelectedItem is PresetChoiceItem selP && !selP.IsBuiltin)
            nm = selP.Name;
        if (string.IsNullOrEmpty(nm))
        {
            StatusText.Text = "⚠ 請先在右側輸入要儲存的範本名稱";
            PresetNameBox.Focus();
            return;
        }
        CurrentPatch = ReadPatchDictionary();
        SetBusy(true);
        try
        {
            var updated = await _presetCallback("save", nm, CurrentPatch);
            if (_isClosing) return;
            if (updated != null)
            {
                _userPresets = updated;
                PopulatePresets("user:" + nm);
                StatusText.Text = $"💾 已儲存範本「{nm}」（桌面／網頁主控台共享）";
            }
            else StatusText.Text = "⚠ 儲存範本失敗，請確認本機同步服務連線中";
        }
        catch (Exception ex)
        {
            if (!_isClosing) StatusText.Text = $"⚠ 儲存範本異常：{ex.Message}";
        }
        finally
        {
            if (!_isClosing) SetBusy(false);
        }
    }

    private async void DeletePresetBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy || _isClosing) return;
        if (PresetCombo.SelectedItem is not PresetChoiceItem p || p.IsBuiltin)
        {
            StatusText.Text = "⚠ 內建範本不可刪除，請先選擇 ⭐ 自訂範本";
            return;
        }
        SetBusy(true);
        try
        {
            var updated = await _presetCallback("delete", p.Name, null);
            if (_isClosing) return;
            if (updated != null)
            {
                _userPresets = updated;
                PopulatePresets();
                StatusText.Text = $"🗑 已刪除自訂範本「{p.Name}」";
            }
            else StatusText.Text = "⚠ 刪除範本失敗";
        }
        catch (Exception ex)
        {
            if (!_isClosing) StatusText.Text = $"⚠ 刪除範本異常：{ex.Message}";
        }
        finally
        {
            if (!_isClosing) SetBusy(false);
        }
    }

    private async void ApplyBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy || _isClosing) return;
        var (ok, errs, _) = UpdateValidationBanner();
        if (!ok) { StatusText.Text = "⛔ " + errs[0]; return; }
        CurrentPatch = ReadPatchDictionary();
        var stagger = ParseInt(TxtStaggerMs, 0, 5000, 450);
        SetBusy(true);
        StatusText.Text = "⏳ 正在派發完整內建 AUTO 設置…";
        try
        {
            var scoped = string.IsNullOrEmpty(_classFilter) ? null : GetActiveTargets();
            var msg = await _applyCallback(CurrentPatch, stagger, false, scoped);
            if (!_isClosing) StatusText.Text = msg;
        }
        catch (Exception ex)
        {
            if (!_isClosing) StatusText.Text = $"⚠ 派發異常：{ex.Message}";
        }
        finally
        {
            if (!_isClosing) SetBusy(false);
        }
    }

    private async void ApplyStartBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy || _isClosing) return;
        var (ok, errs, _) = UpdateValidationBanner();
        if (!ok) { StatusText.Text = "⛔ " + errs[0]; return; }
        CurrentPatch = ReadPatchDictionary();
        var stagger = ParseInt(TxtStaggerMs, 0, 5000, 450);
        SetBusy(true);
        StatusText.Text = "⏳ 正在派發內建 AUTO 設置並開啟遊戲 AUTO…";
        try
        {
            var scoped = string.IsNullOrEmpty(_classFilter) ? null : GetActiveTargets();
            var msg = await _applyCallback(CurrentPatch, stagger, true, scoped);
            if (!_isClosing) StatusText.Text = msg;
        }
        catch (Exception ex)
        {
            if (!_isClosing) StatusText.Text = $"⚠ 派發異常：{ex.Message}";
        }
        finally
        {
            if (!_isClosing) SetBusy(false);
        }
    }

    private void SaveCloseBtn_Click(object sender, RoutedEventArgs e)
    {
        CurrentPatch = ReadPatchDictionary();
        try { DialogResult = true; } catch (InvalidOperationException) { }
        Close();
    }
}
