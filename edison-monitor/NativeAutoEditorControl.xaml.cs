using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace EdisonMonitor;

public partial class NativeAutoEditorControl : UserControl
{
    public enum EditorMode
    {
        Dialog,
        EmbeddedTab,
        Spot
    }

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

    private Func<Dictionary<string, object?>, int, bool, List<CharacterTelemetry>?, Task<string>>? _applyCallback;
    private Func<string, string, Dictionary<string, object?>?, Task<List<GroupAutoPresetItem>?>>? _presetCallback;
    private Action<Dictionary<string, object?>>? _saveActiveCallback;
    private Action<bool>? _departSyncChangedCallback;
    private Action<string>? _scopeTextChangedCallback;
    private Action<bool>? _requestCloseCallback;

    private List<CharacterTelemetry> _chars = new();
    private List<CharacterTelemetry> _targetChars = new();
    private List<GroupAutoPresetItem> _userPresets = new();
    private string _baseScopeText = "🎯 目標：—";
    private string _classFilter = "";
    private string _activeScenarioKey = "";
    private string _activeSectionTab = "all";
    private EditorMode _mode = EditorMode.Dialog;

    private string _rawSrcName = "";
    private int _rawClassType = -1;
    private JsonElement? _rawSkills;
    private JsonElement? _rawBuffs;
    private JsonElement? _rawLists;
    private readonly HashSet<int> _selectedBuffIds = new();
    private readonly List<(CheckBox Cb, int Sid, string Name, int LearnedCount)> _buffEntries = new();

    private bool _syncingMutex;
    private bool _syncingDepartCheck;
    private bool _isBusy;
    private bool _isClosing;
    private bool _uiReady;
    private bool _handlersWired;
    private string _lastBuffCatalogSig = "";

    public event Action<Dictionary<string, object?>>? PatchChanged;
    public event Action? ClassFilterChanged;

    public Dictionary<string, object?> CurrentPatch { get; private set; } = new();
    public bool ClearedSpotAuto { get; private set; }
    public string ActiveClassFilter => _classFilter;

    public NativeAutoEditorControl()
    {
        InitializeComponent();
        _uiReady = true;
    }

    public void MarkClosing() => _isClosing = true;

    public void Configure(
        EditorMode mode,
        string scopeText,
        List<CharacterTelemetry> chars,
        List<GroupAutoPresetItem> userPresets,
        Dictionary<string, object?>? initialPatch,
        Func<Dictionary<string, object?>, int, bool, List<CharacterTelemetry>?, Task<string>> applyCallback,
        Func<string, string, Dictionary<string, object?>?, Task<List<GroupAutoPresetItem>?>> presetCallback,
        List<CharacterTelemetry>? targetChars = null,
        string? preselectSourceTabId = null,
        Action<Dictionary<string, object?>>? saveActiveCallback = null,
        Action<bool>? departSyncChangedCallback = null,
        Action<string>? scopeTextChangedCallback = null,
        Action<bool>? requestCloseCallback = null,
        bool departSyncEnabled = false)
    {
        _mode = mode;
        _baseScopeText = scopeText;
        _chars = chars.ToList();
        _targetChars = (targetChars ?? chars).ToList();
        _userPresets = userPresets.ToList();
        _applyCallback = applyCallback;
        _presetCallback = presetCallback;
        _saveActiveCallback = saveActiveCallback;
        _departSyncChangedCallback = departSyncChangedCallback;
        _scopeTextChangedCallback = scopeTextChangedCallback;
        _requestCloseCallback = requestCloseCallback;

        ApplyModeVisuals(departSyncEnabled);
        PopulateCharSources(preserveSelection: false);
        PopulatePresets();
        PopulateBuffCheckboxes();

        if (initialPatch != null)
        {
            var json = JsonSerializer.Serialize(initialPatch);
            using var doc = JsonDocument.Parse(json);
            WriteFromJson(doc.RootElement, mode == EditorMode.Spot ? "此練功點專屬配置" : "目前配置");
        }
        if (!string.IsNullOrWhiteSpace(preselectSourceTabId))
        {
            LoadFromCharacterTabId(preselectSourceTabId, forceLoad: initialPatch == null);
        }

        if (_mode != EditorMode.Spot) RenderClassFilterPills();
        RenderTargetSummary();
        UpdateSectionCardVisuals();
        UpdateValidationAndBadges();
        CurrentPatch = ReadPatchDictionary();
    }

    public void RefreshLiveContext(
        string scopeText,
        List<CharacterTelemetry> chars,
        List<CharacterTelemetry> targetChars,
        List<GroupAutoPresetItem> userPresets,
        bool departSyncEnabled)
    {
        _baseScopeText = scopeText;
        _chars = chars.ToList();
        _targetChars = targetChars.ToList();

        var presetSigBefore = string.Join("|", _userPresets.Select(p => p.Name));
        var presetSigAfter = string.Join("|", userPresets.Select(p => p.Name));
        _userPresets = userPresets.ToList();
        if (presetSigBefore != presetSigAfter)
        {
            var selKey = (PresetCombo.SelectedItem as PresetChoiceItem)?.Key;
            PopulatePresets(selKey);
        }

        PopulateCharSources(preserveSelection: true);
        SetDepartSyncChecked(departSyncEnabled);

        // Refresh learned buff counts automatically when new chars report in (preserving user selections)
        var buffSig = ComputeBuffCatalogSignature(_chars);
        if (buffSig != _lastBuffCatalogSig)
        {
            _lastBuffCatalogSig = buffSig;
            PopulateBuffCheckboxes(overrideSelected: null);
        }

        // Preserve explicit _classFilter even if matching chars transiently disconnect.

        if (_mode != EditorMode.Spot) RenderClassFilterPills();
        RenderTargetSummary();
        UpdateDiffButtonState(ReadPatchDictionary());
    }

    public void SetDepartSyncChecked(bool isChecked)
    {
        if (ChkDepartSync == null || ChkDepartSync.IsChecked == isChecked) return;
        _syncingDepartCheck = true;
        try { ChkDepartSync.IsChecked = isChecked; }
        finally { _syncingDepartCheck = false; }
    }

    public void HydrateFromPatch(Dictionary<string, object?> patch, string label = "目前配置")
    {
        var json = JsonSerializer.Serialize(patch);
        using var doc = JsonDocument.Parse(json);
        WriteFromJson(doc.RootElement, label);
        CurrentPatch = ReadPatchDictionary();
    }

    public bool LoadFromCharacterTabId(string tabId, bool forceLoad = true)
    {
        if (string.IsNullOrWhiteSpace(tabId) || SrcCharCombo.ItemsSource is not List<CharSourceItem> srcList)
            return false;
        var match = srcList.FirstOrDefault(x => string.Equals(x.TabId, tabId, StringComparison.Ordinal));
        if (match == null) return false;
        SrcCharCombo.SelectedItem = match;
        if (forceLoad) LoadCharBtn_Click(this, new RoutedEventArgs());
        return true;
    }

    public void TriggerApply(bool startGameAuto)
    {
        if (startGameAuto) ApplyStartBtn_Click(this, new RoutedEventArgs());
        else ApplyBtn_Click(this, new RoutedEventArgs());
    }

    public void TriggerSave()
    {
        if (_mode == EditorMode.EmbeddedTab) SaveActiveBtn_Click(this, new RoutedEventArgs());
        else SaveCloseBtn_Click(this, new RoutedEventArgs());
    }

    public int GetStaggerMs() => ParseInt(TxtStaggerMs, 0, 5000, 450);

    public (bool ok, List<string> errs, List<string> warns) ValidateCurrent() => UpdateValidationAndBadges();

    private void ApplyModeVisuals(bool departSyncEnabled)
    {
        if (_mode == EditorMode.Spot)
        {
            StaggerPanel.Visibility = Visibility.Collapsed;
            ChkDepartSync.Visibility = Visibility.Collapsed;
            BtnSaveActive.Visibility = Visibility.Collapsed;
            BtnApplyDiff.Visibility = Visibility.Collapsed;
            BtnApply.Visibility = Visibility.Collapsed;
            BtnApplyStart.Visibility = Visibility.Collapsed;
            BtnSpotClear.Visibility = Visibility.Visible;
            BtnSaveClose.Visibility = Visibility.Visible;
            BtnSaveClose.Content = "✓ 確認套用至此練功點 (Ctrl+S)";
            BtnSaveClose.Style = (Style)FindResource("NaPriBtn");
            StatusText.Text = "設定完成按「確認套用至此練功點」即會綁定，角色抵達或切點時自動套用。";
            ChkLoadKeepPersonal.IsChecked = false;
        }
        else if (_mode == EditorMode.EmbeddedTab)
        {
            StaggerPanel.Visibility = Visibility.Visible;
            ChkDepartSync.Visibility = Visibility.Visible;
            SetDepartSyncChecked(departSyncEnabled);
            BtnSaveActive.Visibility = Visibility.Visible;
            BtnApplyDiff.Visibility = Visibility.Visible;
            BtnApply.Visibility = Visibility.Visible;
            BtnApplyStart.Visibility = Visibility.Visible;
            BtnSpotClear.Visibility = Visibility.Collapsed;
            BtnSaveClose.Visibility = Visibility.Collapsed;
            StatusText.Text = "僅勾選之分區會寫入目標帳號，未勾選分區保持原樣。";
        }
        else
        {
            StaggerPanel.Visibility = Visibility.Visible;
            ChkDepartSync.Visibility = Visibility.Collapsed;
            BtnSaveActive.Visibility = Visibility.Collapsed;
            BtnApplyDiff.Visibility = Visibility.Visible;
            BtnApply.Visibility = Visibility.Visible;
            BtnApplyStart.Visibility = Visibility.Visible;
            BtnSpotClear.Visibility = Visibility.Collapsed;
            BtnSaveClose.Visibility = Visibility.Visible;
            BtnSaveClose.Content = "✓ 儲存配置並關閉";
            BtnSaveClose.Style = (Style)FindResource("NaBtn");
            StatusText.Text = "僅勾選之分區會套用至目標帳號，未勾選分區保持原樣。";
        }
    }

    private void Control_Loaded(object sender, RoutedEventArgs e)
    {
        UpdateSectionCardVisuals();
        RenderTargetSummary();
        UpdateValidationAndBadges();
        if (!_handlersWired)
        {
            _handlersWired = true;
            AddHandler(TextBox.TextChangedEvent, new TextChangedEventHandler((s, args) =>
            {
                if (!IsLoaded || _syncingMutex) return;
                if (ReferenceEquals(args.OriginalSource, TxtBuffSearch) || ReferenceEquals(args.OriginalSource, PresetNameBox)) return;
                UpdateValidationAndBadges();
            }));
            AddHandler(CheckBox.CheckedEvent, new RoutedEventHandler((s, args) =>
            {
                if (!IsLoaded || _syncingMutex) return;
                if (ReferenceEquals(args.OriginalSource, ChkBuffLearnedOnly) || ReferenceEquals(args.OriginalSource, ChkDepartSync) || ReferenceEquals(args.OriginalSource, ChkLoadKeepPersonal)) return;
                UpdateValidationAndBadges();
            }));
            AddHandler(CheckBox.UncheckedEvent, new RoutedEventHandler((s, args) =>
            {
                if (!IsLoaded || _syncingMutex) return;
                if (ReferenceEquals(args.OriginalSource, ChkBuffLearnedOnly) || ReferenceEquals(args.OriginalSource, ChkDepartSync) || ReferenceEquals(args.OriginalSource, ChkLoadKeepPersonal)) return;
                UpdateValidationAndBadges();
            }));
            AddHandler(ComboBox.SelectionChangedEvent, new SelectionChangedEventHandler((s, args) =>
            {
                if (!IsLoaded || _syncingMutex) return;
                if (ReferenceEquals(args.OriginalSource, SrcCharCombo) || ReferenceEquals(args.OriginalSource, PresetCombo) || ReferenceEquals(args.OriginalSource, CmbPolyQuick)) return;
                UpdateValidationAndBadges();
            }));
        }
    }

    public List<CharacterTelemetry> GetActiveTargets()
    {
        if (string.IsNullOrEmpty(_classFilter)) return _targetChars;
        return _targetChars
            .Where(c => string.Equals(string.IsNullOrWhiteSpace(c.ClassName) ? "未知" : c.ClassName.Trim(), _classFilter, StringComparison.Ordinal))
            .ToList();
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
            _scopeTextChangedCallback?.Invoke(_baseScopeText);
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
                var nextScope = string.IsNullOrEmpty(_classFilter)
                    ? _baseScopeText
                    : $"⚔ 職業篩選：僅「{_classFilter}」({activeTargets.Count} / {_targetChars.Count} 隻)";
                _scopeTextChangedCallback?.Invoke(nextScope);
                RenderClassFilterPills();
                RenderTargetSummary();
                UpdateDiffButtonState(ReadPatchDictionary());
                ClassFilterChanged?.Invoke();
            };
            TargetClassPillsPanel.Children.Add(btn);
        }

        AddPill($"🌐 全部目標 ({_targetChars.Count})", "");
        foreach (var g in groups) AddPill($"⚔ {g.Key} ({g.Count()})", g.Key);
    }

    private static List<PresetChoiceItem> BuildBuiltinPresets()
    {
        var specs = new (string Key, string Name)[]
        {
            ("safe_farm", "🛡 內建範本：安全打幣標準"),
            ("toi_high", "🧗 內建範本：傲慢高壓保命"),
            ("stand_focus", "📍 內建範本：原地定點不追怪"),
            ("speed_clear", "⚡ 內建範本：極速清怪衝等"),
            ("eco_farm", "🩸 內建範本：省水低消回魔"),
            ("pvp_guard", "⚔ 內建範本：防紅 PVP 反擊")
        };
        var outList = new List<PresetChoiceItem>();
        foreach (var (key, name) in specs)
        {
            var dict = GroupAutoSettingsWindow.BuildScenarioPatch(key);
            if (dict == null) continue;
            using var doc = JsonDocument.Parse(JsonSerializer.Serialize(dict));
            outList.Add(new PresetChoiceItem { Key = "__builtin:" + key, Name = name, IsBuiltin = true, Settings = doc.RootElement.Clone(), Display = name });
        }
        return outList;
    }

    private void PopulateCharSources(bool preserveSelection)
    {
        var prevTabId = preserveSelection ? (SrcCharCombo.SelectedItem as CharSourceItem)?.TabId : null;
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
        if (!string.IsNullOrEmpty(prevTabId))
        {
            var keep = items.FirstOrDefault(x => string.Equals(x.TabId, prevTabId, StringComparison.Ordinal));
            if (keep != null) { SrcCharCombo.SelectedItem = keep; return; }
        }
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
        RenderUserPresetChips();
    }

    private void RenderUserPresetChips()
    {
        if (UserPresetChipsRow == null) return;
        UserPresetChipsRow.Children.Clear();
        if (_userPresets.Count == 0)
        {
            UserPresetChipsRow.Visibility = Visibility.Collapsed;
            return;
        }
        UserPresetChipsRow.Visibility = Visibility.Visible;
        UserPresetChipsRow.Children.Add(new TextBlock
        {
            Text = "⭐ 我的範本快選：",
            Foreground = Fmt.BrushOf("#FDE68A"),
            FontSize = 11,
            FontWeight = FontWeights.Bold,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 5, 0)
        });
        foreach (var p in _userPresets)
        {
            var preset = p;
            var sum = GroupAutoSettingsWindow.SummarizePatch(preset.Settings);
            var btn = new Button
            {
                Content = "⭐ " + preset.Name,
                Style = (Style)FindResource("NaBtn"),
                Padding = new Thickness(7, 2, 7, 2),
                FontSize = 10.5,
                Margin = new Thickness(0, 0, 4, 0),
                ToolTip = string.IsNullOrEmpty(sum) ? $"一鍵套用自訂範本「{preset.Name}」" : $"{preset.Name}：{sum}"
            };
            btn.Click += (_, _) =>
            {
                _activeScenarioKey = "";
                HighlightScenarioChips();
                if (PresetNameBox != null) PresetNameBox.Text = preset.Name;
                if (PresetCombo.ItemsSource is List<PresetChoiceItem> list)
                {
                    var m = list.FirstOrDefault(x => x.Key == "user:" + preset.Name);
                    if (m != null) PresetCombo.SelectedItem = m;
                }
                WriteFromJson(preset.Settings, preset.Name);
                CurrentPatch = ReadPatchDictionary();
                StatusText.Text = $"⭐ 已一鍵套用自訂範本「{preset.Name}」";
            };
            UserPresetChipsRow.Children.Add(btn);
        }
    }

    private static string ComputeBuffCatalogSignature(List<CharacterTelemetry> chars)
    {
        int reported = 0, totalBuffs = 0;
        foreach (var c in chars)
        {
            if (!c.NativeAuto.HasValue || c.NativeAuto.Value.ValueKind != JsonValueKind.Object) continue;
            reported++;
            if (c.NativeAuto.Value.TryGetProperty("availBuffs", out var av) && av.ValueKind == JsonValueKind.Array)
                totalBuffs += av.GetArrayLength();
        }
        return $"{reported}:{totalBuffs}";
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
        _buffEntries.Clear();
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
            _buffEntries.Add((cb, sid, kv.Value.Name, cnt));
            BuffsWrapPanel.Children.Add(cb);
        }
        ApplyBuffFilter();
        UpdateBuffsCountText();
    }

    private void ApplyBuffFilter()
    {
        var q = (TxtBuffSearch?.Text ?? "").Trim();
        var learnedOnly = ChkBuffLearnedOnly?.IsChecked == true;
        foreach (var (cb, sid, name, cnt) in _buffEntries)
        {
            var matchLearned = !learnedOnly || cnt > 0 || _selectedBuffIds.Contains(sid);
            var matchSearch = string.IsNullOrEmpty(q)
                || name.Contains(q, StringComparison.OrdinalIgnoreCase)
                || sid.ToString().Contains(q, StringComparison.Ordinal);
            cb.Visibility = (matchLearned && matchSearch) ? Visibility.Visible : Visibility.Collapsed;
        }
    }

    private void TxtBuffSearch_TextChanged(object sender, TextChangedEventArgs e) => ApplyBuffFilter();
    private void BuffFilter_Changed(object sender, RoutedEventArgs e) => ApplyBuffFilter();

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
        if (IsLoaded && !_syncingMutex) UpdateValidationAndBadges();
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
            foreach (var (cb, sid, _, _) in _buffEntries)
            {
                if (cb.Visibility != Visibility.Visible) continue;
                cb.IsChecked = true;
                _selectedBuffIds.Add(sid);
            }
            if (CmbBuffsMode != null && GetComboTag(CmbBuffsMode, "keep") == "keep") SelectComboTag(CmbBuffsMode, "set");
        }
        finally { _syncingMutex = false; }
        UpdateBuffsCountText();
        UpdateValidationAndBadges();
    }

    private void BtnBuffsNone_Click(object sender, RoutedEventArgs e)
    {
        _syncingMutex = true;
        try
        {
            foreach (var (cb, sid, _, _) in _buffEntries)
            {
                if (cb.Visibility != Visibility.Visible) continue;
                cb.IsChecked = false;
                _selectedBuffIds.Remove(sid);
            }
            if (CmbBuffsMode != null && GetComboTag(CmbBuffsMode, "keep") == "keep") SelectComboTag(CmbBuffsMode, "set");
        }
        finally { _syncingMutex = false; }
        UpdateBuffsCountText();
        UpdateValidationAndBadges();
    }

    private void ScenarioChip_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string key) return;
        var patch = GroupAutoSettingsWindow.BuildScenarioPatch(key);
        if (patch == null) return;
        _activeScenarioKey = key;
        HighlightScenarioChips();
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(patch));
        WriteFromJson(doc.RootElement, btn.Content?.ToString() ?? key);
        CurrentPatch = ReadPatchDictionary();
        StatusText.Text = $"⚡ 已套用場景套裝「{btn.Content}」，可再微調任何細項！";
    }

    private void HighlightScenarioChips()
    {
        if (ScenarioChipsPanel == null) return;
        foreach (var child in ScenarioChipsPanel.Children)
        {
            if (child is Button b)
                b.Style = (Style)FindResource(string.Equals(b.Tag?.ToString(), _activeScenarioKey, StringComparison.Ordinal) ? "NaGoldBtn" : "NaBtn");
        }
    }

    private void SectionTab_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string tab) return;
        _activeSectionTab = tab;
        var cards = new (string Key, Border Card, int Row, int Col)[]
        {
            ("hunt", CardHunt, 0, 0),
            ("escape", CardEscape, 0, 1),
            ("supply", CardSupply, 1, 0),
            ("scroll", CardScroll, 1, 1),
            ("magic", CardMagic, 2, 0),
            ("summon", CardSummon, 2, 1),
        };
        foreach (var (k, card, row, col) in cards)
        {
            if (tab == "all")
            {
                card.Visibility = Visibility.Visible;
                Grid.SetRow(card, row);
                Grid.SetColumn(card, col);
                Grid.SetColumnSpan(card, 1);
            }
            else if (k == tab)
            {
                card.Visibility = Visibility.Visible;
                Grid.SetRow(card, 0);
                Grid.SetColumn(card, 0);
                Grid.SetColumnSpan(card, 2);
            }
            else
            {
                card.Visibility = Visibility.Collapsed;
            }
        }
        foreach (var child in SectionTabsPanel.Children)
        {
            if (child is Button tb)
                tb.Style = (Style)FindResource(string.Equals(tb.Tag?.ToString(), tab, StringComparison.Ordinal) ? "NaPriBtn" : "NaBtn");
        }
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
        if (IsLoaded && !_syncingMutex) UpdateValidationAndBadges();
    }

    private void AnyField_Changed(object sender, RoutedEventArgs e)
    {
        if (!_uiReady) return;
        if (IsLoaded && !_syncingMutex) UpdateValidationAndBadges();
    }

    private void PresetCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!_uiReady || !IsLoaded) return;
        if (PresetCombo.SelectedItem is PresetChoiceItem p && !p.IsBuiltin && PresetNameBox != null)
            PresetNameBox.Text = p.Name;
    }

    private void CmbPolyMode_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!_uiReady || PolyCustomPanel == null) return;
        var tag = GetComboTag(CmbPolyMode, "__keep__");
        PolyCustomPanel.Visibility = tag == "custom" ? Visibility.Visible : Visibility.Collapsed;
        if (IsLoaded && !_syncingMutex) UpdateValidationAndBadges();
    }

    private void CmbPolyQuick_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!_uiReady || !IsLoaded || CmbPolyQuick == null || TxtPoly == null) return;
        var tag = GetComboTag(CmbPolyQuick, "");
        if (!string.IsNullOrEmpty(tag))
        {
            TxtPoly.Text = tag;
            CmbPolyQuick.SelectedIndex = 0;
        }
    }

    private string ReadPolyValue()
    {
        var mode = GetComboTag(CmbPolyMode, "__keep__");
        return mode switch
        {
            "__keep__" => "__keep__",
            "" => "",
            _ => (TxtPoly?.Text ?? "").Trim()
        };
    }

    private void WritePolyValue(string raw)
    {
        var val = (raw ?? "__keep__").Trim();
        if (val == "__keep__")
        {
            SelectComboTag(CmbPolyMode, "__keep__");
            if (TxtPoly != null) TxtPoly.Text = "";
        }
        else if (string.IsNullOrEmpty(val))
        {
            SelectComboTag(CmbPolyMode, "");
            if (TxtPoly != null) TxtPoly.Text = "";
        }
        else
        {
            SelectComboTag(CmbPolyMode, "custom");
            if (TxtPoly != null) TxtPoly.Text = val;
        }
        if (PolyCustomPanel != null)
            PolyCustomPanel.Visibility = GetComboTag(CmbPolyMode, "__keep__") == "custom" ? Visibility.Visible : Visibility.Collapsed;
    }

    private void RenderTargetSummary()
    {
        if (TargetSummaryText == null) return;
        if (_mode == EditorMode.Spot)
        {
            TargetSummaryText.Text = "🎯 此處設定僅綁定至指定練功點，角色抵達或切點時將自動套用遊戲內建 AUTO 參數。";
            return;
        }
        var activeTargets = GetActiveTargets();
        if (activeTargets.Count == 0)
        {
            TargetSummaryText.Text = "⚠ 目前沒有符合條件的目標帳號（請檢查勾選狀態、目標範圍或帳號顯示設定）";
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
        var missCnt = activeTargets.Count - withNa.Count;
        var missTxt = missCnt > 0 ? $" · ⚠ {missCnt} 隻未回報" : "";
        TargetSummaryText.Text = $"📊 目標 {activeTargets.Count} 隻（{clsTxt}）｜ 現況回報 {withNa.Count} 隻：喝水 {hpSpan} · 回村 {homeSpan} · 巡邏 {roamCnt}隻 · 沒怪瞬移 {tpCnt}隻{missTxt}";
    }

    private void RenderLivePatchBadges(Dictionary<string, object?> patch)
    {
        if (PatchBadgesPanel == null) return;
        PatchBadgesPanel.Children.Clear();
        var el = GroupAutoSettingsWindow.ToJsonElement(patch);
        var badges = GroupAutoSettingsWindow.BuildPatchBadges(el);
        PatchBadgesPanel.Children.Add(new TextBlock
        {
            Text = "📋 套用摘要：",
            Foreground = Fmt.BrushOf("#7E95B8"),
            FontSize = 10.5,
            FontWeight = FontWeights.SemiBold,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 1, 5, 1)
        });
        if (badges.Count == 0)
        {
            PatchBadgesPanel.Children.Add(new TextBlock
            {
                Text = "尚未勾選任何設定分區",
                Foreground = Fmt.BrushOf("#94A3B8"),
                FontSize = 10.5,
                VerticalAlignment = VerticalAlignment.Center
            });
            return;
        }
        foreach (var (label, bg, fg) in badges)
        {
            PatchBadgesPanel.Children.Add(new Border
            {
                Background = Fmt.BrushOf(bg),
                BorderBrush = Fmt.BrushOf(fg),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(7, 1, 7, 1),
                Margin = new Thickness(0, 1, 4, 1),
                Child = new TextBlock
                {
                    Text = label,
                    Foreground = Fmt.BrushOf(fg),
                    FontSize = 10.5,
                    FontWeight = FontWeights.SemiBold
                }
            });
        }
    }

    private (bool ok, List<string> errs, List<string> warns) UpdateValidationAndBadges()
    {
        var errs = new List<string>();
        var warns = new List<string>();
        if (!_uiReady || SecHunt == null || ValidationBorder == null || ValidationText == null) return (true, errs, warns);

        var patch = ReadPatchDictionary();
        CurrentPatch = patch;
        RenderLivePatchBadges(patch);
        UpdateDiffButtonState(patch);
        PatchChanged?.Invoke(patch);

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
        var polyStr = ReadPolyValue();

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
            warns.Add($"已強制指定全隊變身為「{polyStr}」（如需保留各職業原變身，請將模式改為「保留各角原變身」）");
        if (sec.Contains("escape") && ChkEscTpOn.IsChecked == true && int.TryParse((TxtEscPct.Text ?? "").Trim(), out var rawEsc) && rawEsc > 60)
            warns.Add($"撐不住先瞬移輸入 {rawEsc}% 超過遊戲上限，實際寫入時將自動上限為 60%");
        if (sec.Contains("supply") && sec.Contains("magic") && ChkBravePotOn.IsChecked == true
            && GetComboTag(CmbBuffsMode, "keep") is "set" or "add" && _selectedBuffIds.Contains(150))
            warns.Add("已同時啟用「二段加速」與「風之疾走(#150)」，妖精套用時遊戲端會自動略過風之疾走避免互斥");
        if (sec.Contains("magic") && GetComboTag(CmbHealMode, "keep") == "on" && TxtHealMpMin != null && ParseInt(TxtHealMpMin, 0, 95, 0) >= 85)
            warns.Add($"治癒保留魔力設為 {ParseInt(TxtHealMpMin, 0, 95, 0)}% 偏高，魔力稍降即會停放治癒魔法");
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
        if (BtnApplyDiff != null) BtnApplyDiff.IsEnabled = !busy;
        if (BtnApplyStart != null) BtnApplyStart.IsEnabled = !busy;
        if (BtnSaveActive != null) BtnSaveActive.IsEnabled = !busy;
        if (BtnSavePreset != null) BtnSavePreset.IsEnabled = !busy;
        if (BtnDeletePreset != null) BtnDeletePreset.IsEnabled = !busy;
    }

    private void UpdateDiffButtonState(Dictionary<string, object?> patch)
    {
        if (BtnApplyDiff == null || _mode == EditorMode.Spot) return;
        var targets = GetActiveTargets();
        int diffChars = 0;
        foreach (var c in targets)
        {
            var (cnt, _) = ComputeCharDiff(c, patch);
            if (cnt > 0) diffChars++;
        }
        BtnApplyDiff.Content = diffChars > 0 ? $"🎯 僅套差異 ({diffChars}隻)" : "✓ 全員已一致";
        BtnApplyDiff.IsEnabled = !_isBusy && diffChars > 0;
    }

    public static (int DiffCount, List<string> Details) ComputeCharDiff(CharacterTelemetry ch, Dictionary<string, object?>? patch)
    {
        var details = new List<string>();
        if (patch == null || patch.Count == 0) return (0, details);
        if (!ch.NativeAuto.HasValue || ch.NativeAuto.Value.ValueKind != JsonValueKind.Object)
            return (1, new List<string> { "尚未回報現況（將強制覆寫）" });

        var na = ch.NativeAuto.Value;
        var secs = new HashSet<string>(StringComparer.Ordinal);
        if (patch.TryGetValue("sections", out var sObj) && sObj is IEnumerable<string> sEnum)
            foreach (var s in sEnum) secs.Add(s);
        else if (sObj is JsonElement sEl && sEl.ValueKind == JsonValueKind.Array)
            foreach (var x in sEl.EnumerateArray()) if (x.ValueKind == JsonValueKind.String) secs.Add(x.GetString() ?? "");

        if (secs.Count == 0) return (0, details);

        bool PBool(string k, bool fb = false) => patch.TryGetValue(k, out var v) && v switch { bool b => b, JsonElement je when je.ValueKind == JsonValueKind.True => true, JsonElement je when je.ValueKind == JsonValueKind.False => false, _ => fb };
        int PInt(string k, int fb = 0) => patch.TryGetValue(k, out var v) ? v switch { int i => i, long l => (int)l, JsonElement je when je.TryGetInt32(out var n) => n, _ => fb } : fb;
        string PStr(string k, string fb = "") => patch.TryGetValue(k, out var v) ? v switch { string s => s, JsonElement je when je.ValueKind == JsonValueKind.String => je.GetString() ?? fb, _ => fb } : fb;

        bool NBool(string k, bool fb = false) => TryBool(na, k, out var b) ? b : fb;
        int NInt(string k, int fb = 0) => TryInt(na, k, out var n) ? n : fb;
        string NStr(string k, string fb = "") => TryStr(na, k, out var s) ? s : fb;

        void CmpBool(string label, string k)
        {
            var a = NBool(k);
            var b = PBool(k);
            if (a != b) details.Add($"{label}: {(a ? "開" : "關")}→{(b ? "開" : "關")}");
        }
        void CmpInt(string label, string k, string unit = "")
        {
            var a = NInt(k);
            var b = PInt(k);
            if (a != b) details.Add($"{label}: {a}{unit}→{b}{unit}");
        }

        if (secs.Contains("hunt"))
        {
            CmpBool("巡邏", "roamOn");
            if (PBool("roamOn")) CmpInt("巡邏格", "roamRange", "格");
            CmpInt("打法", "chase");
            CmpBool("禮貌", "politeOn");
            CmpBool("閃杖開怪", "wandPull");
            CmpBool("高階怪", "hiLv");
            CmpBool("內建跟隨", "follow");
            CmpBool("打隊長目標", "leadHit");
        }
        if (secs.Contains("escape"))
        {
            CmpBool("沒怪瞬移", "noMobTpOn");
            if (PBool("noMobTpOn"))
            {
                CmpInt("瞬移秒", "teleSec", "s");
                CmpInt("瞬移方式", "tpWay");
            }
            CmpBool("低血回村", "homeOn");
            if (PBool("homeOn"))
            {
                CmpInt("回村血", "homeHpPct", "%");
                CmpInt("回村方式", "homeWay");
            }
            CmpBool("撐不住瞬移", "escTpOn");
            if (PBool("escTpOn")) CmpInt("瞬移血", "escPct", "%");
            CmpBool("退開低血回", "rhomeOn");
            if (PBool("rhomeOn")) CmpInt("退開回血", "rhomePct", "%");
            CmpBool("麻痺逃跑", "paraEsc");
            CmpBool("低效停掛", "lowEffStopOn");
            CmpBool("PVP反擊", "pvpOn");
            if (PBool("pvpOn"))
            {
                CmpInt("PVP回血", "pvpPct", "%");
                CmpInt("PVP魔力", "pvpMpPct", "%");
            }
        }
        if (secs.Contains("supply"))
        {
            CmpBool("主藥水", "potOn");
            if (PBool("potOn"))
            {
                CmpInt("主藥水血", "hpPct", "%");
                CmpBool("喝完改喝", "potFallbackOther");
                var pid = PInt("potionId", -1);
                if (pid > 0 && NInt("potionId") != pid) details.Add($"主藥水ID: {NInt("potionId")}→{pid}");
            }
            CmpBool("副藥水", "pot2On");
            if (PBool("pot2On"))
            {
                CmpInt("副藥水血", "pot2Pct", "%");
                var pid2 = PInt("pot2Id", -1);
                if (pid2 > 0 && NInt("pot2Id") != pid2) details.Add($"副藥水ID: {NInt("pot2Id")}→{pid2}");
            }
            CmpBool("綠水", "greenPotOn");
            if (PBool("greenPotOn")) CmpInt("綠水種", "greenPot");
            CmpBool("勇水", "bravePotOn");
            CmpBool("藍水", "bluePotOn");
            if (PBool("bluePotOn")) CmpInt("藍水種", "bluePot");
            CmpBool("慎水", "wisdomPotOn");
            CmpBool("水中呼吸", "breathPotOn");
            if (PBool("breathPotOn")) CmpInt("呼吸種", "breathPot");
            CmpBool("經驗水", "expPotOn");
            if (PBool("expPotOn")) CmpInt("經驗水種", "expPot");
            CmpBool("祝福水", "blessPotOn");
            if (PBool("blessPotOn")) CmpInt("祝福水種", "blessPot");
            CmpBool("解毒", "cureOn");
            if (PBool("cureOn")) CmpInt("解毒方式", "cureBy");
        }
        if (secs.Contains("scroll"))
        {
            CmpBool("自動變卷", "polyOn");
            var pv = PStr("poly", "__keep__").Trim();
            if (PBool("polyOn") && pv != "__keep__" && !string.Equals(NStr("poly").Trim(), pv, StringComparison.Ordinal))
                details.Add($"變身: {(string.IsNullOrEmpty(NStr("poly")) ? "隨機" : NStr("poly"))}→{(string.IsNullOrEmpty(pv) ? "隨機" : pv)}");
            CmpBool("聖潔解木乃伊", "mummyCureOn");
            CmpBool("魔屏卷", "cmScrollUseOn");
            CmpBool("買魔屏", "cmScrollBuyOn");
            CmpBool("自動修武", "repairOn");
            if (PBool("repairOn")) CmpInt("修武損傷", "repairAt");
            CmpBool("連死停買", "deathPause");
            CmpBool("買銀箭", "silverArrowBuyOn");
            CmpBool("買飛刀", "knifeOn");
            if (PBool("knifeOn")) CmpInt("飛刀種", "knifeType");
            CmpBool("買黑魔石", "darkStone");
            CmpBool("買精靈玉", "elfStone");
            CmpBool("不買材料", "matNoBuy");
        }
        if (secs.Contains("magic"))
        {
            foreach (var (lbl, k) in new[] { ("開怪技", "openMode"), ("範圍技", "aoeMode"), ("攻擊技", "atkMode"), ("治癒魔", "healMode"), ("洗魔技", "hpSkillMode") })
            {
                var pm = PStr(k, "keep");
                if (pm != "keep" && !string.Equals(NStr(k), pm, StringComparison.Ordinal))
                    details.Add($"{lbl}: {NStr(k)}→{pm}");
            }
            if (PStr("openMode", "keep") != "off") CmpInt("開怪MP", "openMpPct", "%");
            if (PStr("aoeMode", "keep") != "off") { CmpInt("範圍隻數", "aoeCount"); CmpInt("範圍MP", "aoeMpPct", "%"); }
            if (PStr("atkMode", "keep") != "off") { CmpInt("攻擊MP", "atkMpPct", "%"); CmpInt("攻擊間隔", "atkGap", "s"); CmpInt("不魔奪HP", "drainHpPct", "%"); }
            if (PStr("healMode", "keep") != "off")
            {
                CmpInt("治癒HP", "healHpPct", "%");
                CmpInt("治癒留MP", "healMpMin", "%");
            }
            if (PStr("hpSkillMode", "keep") != "off") { CmpInt("洗魔HP", "hpSkillPct", "%"); CmpInt("洗魔MP", "hpSkillMp", "%"); CmpInt("洗魔間隔", "convGap", "s"); }
            CmpBool("靜坐回魔", "restMpOn");
            if (PBool("restMpOn")) { CmpInt("回魔起點", "restMpPct", "%"); CmpInt("回魔目標", "restMpUp", "%"); }
            CmpBool("無所遁形", "det13");
            CmpBool("強無所遁形", "det72");
            CmpBool("聖結界圍怪", "immuneOn");
            if (PBool("immuneOn")) CmpInt("聖結界隻數", "immuneN");
            CmpBool("暗閃圍怪", "dodgeOn");
            if (PBool("dodgeOn")) CmpInt("暗閃隻數", "dodgeN");
            CmpBool("魔頭輔助", "magicHelmOn");

            var bm = PStr("buffsMode", "keep");
            if (bm is "clear" or "all" or "set" or "add" or "remove")
            {
                var curBuffs = new HashSet<int>();
                if (na.TryGetProperty("rawBuffs", out var rb) && rb.ValueKind == JsonValueKind.Array)
                    foreach (var x in rb.EnumerateArray()) if (x.ValueKind == JsonValueKind.Number && x.TryGetInt32(out var n) && n > 0) curBuffs.Add(n);

                var availBuffs = new HashSet<int>();
                if (na.TryGetProperty("availBuffs", out var av) && av.ValueKind == JsonValueKind.Array)
                    foreach (var b in av.EnumerateArray()) if (TryInt(b, "sid", out var sid) && sid > 0) availBuffs.Add(sid);

                var patchBuffs = new HashSet<int>();
                if (patch.TryGetValue("buffIds", out var biObj))
                {
                    if (biObj is IEnumerable<int> iEnum) foreach (var id in iEnum) if (id > 0) patchBuffs.Add(id);
                    else if (biObj is JsonElement biEl && biEl.ValueKind == JsonValueKind.Array)
                        foreach (var x in biEl.EnumerateArray()) if (x.ValueKind == JsonValueKind.Number && x.TryGetInt32(out var n) && n > 0) patchBuffs.Add(n);
                }

                // Filter patchBuffs by character's learned buffs when available so diff matches actual game apply result
                var effectivePatch = availBuffs.Count > 0 ? patchBuffs.Where(availBuffs.Contains).ToHashSet() : patchBuffs;
                if (ch.ClassType == 2 && PBool("bravePotOn")) effectivePatch.Remove(150);

                if (bm == "clear")
                {
                    if (curBuffs.Count > 0) details.Add($"輔助魔法: {curBuffs.Count}項→清空");
                }
                else if (bm == "all")
                {
                    var expected = new HashSet<int>(availBuffs);
                    if (ch.ClassType == 2 && PBool("bravePotOn")) expected.Remove(150);
                    if (expected.Count > 0 && !curBuffs.SetEquals(expected))
                        details.Add($"輔助魔法: {curBuffs.Count}項→全開({expected.Count}項)");
                }
                else if (bm == "set")
                {
                    if (!curBuffs.SetEquals(effectivePatch))
                        details.Add($"輔助魔法: {curBuffs.Count}項→{effectivePatch.Count}項");
                }
                else if (bm == "add")
                {
                    var missing = effectivePatch.Count(id => !curBuffs.Contains(id));
                    if (missing > 0) details.Add($"輔助魔法: 追加 {missing} 項");
                }
                else if (bm == "remove")
                {
                    var toRemove = patchBuffs.Count(curBuffs.Contains);
                    if (toRemove > 0) details.Add($"輔助魔法: 移除 {toRemove} 項");
                }
            }
        }
        if (secs.Contains("summon"))
        {
            foreach (var (lbl, k) in new[] { ("自動召喚", "summonMode"), ("魔法娃娃", "dollMode") })
            {
                var pm = PStr(k, "keep");
                if (pm != "keep" && !string.Equals(NStr(k), pm, StringComparison.Ordinal))
                    details.Add($"{lbl}: {NStr(k)}→{pm}");
            }
            CmpInt("寵物補魔", "petMpPct", "%");
            CmpBool("寵連死停復活", "petDeathPauseOn");
        }
        if (secs.Contains("clone"))
        {
            if (PBool("cloneSkills")) details.Add("克隆技能/娃娃/戒指");
            if (PBool("cloneBuffs")) details.Add("克隆輔助魔法");
            if (PBool("cloneLists")) details.Add("克隆賣刪/怪物名單");
        }

        return (details.Count, details);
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
        UpdateValidationAndBadges();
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
        UpdateValidationAndBadges();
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
        UpdateValidationAndBadges();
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

    public void WriteFromJson(JsonElement d, string srcName)
    {
        _syncingMutex = true;
        try
        {
            // Reset optional/destructive fields before applying preset/template so stale state never leaks across loads.
            if (CmbBuffsMode != null) SelectComboTag(CmbBuffsMode, "keep");
            if (ChkDodgeOn != null) ChkDodgeOn.IsChecked = false;
            if (TxtHealMpMin != null) TxtHealMpMin.Text = "0";
            ChkCloneSkills.IsChecked = false;
            ChkCloneBuffs.IsChecked = false;
            ChkCloneLists.IsChecked = false;
            ChkCloneSameClassOnly.IsChecked = true;
            _rawSkills = null;
            _rawBuffs = null;
            _rawLists = null;
            _rawClassType = -1;
            _rawSrcName = "";
            if (TxtCloneInfo != null) TxtCloneInfo.Text = "尚未載入單一角色範本（如需複製特定角色的技能／清單，請先從上方「從角色載入」挑選）";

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
            if (TryStr(d, "poly", out var sv)) WritePolyValue(sv);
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
            if (TryInt(d, "healMpMin", out iv) && TxtHealMpMin != null) TxtHealMpMin.Text = iv.ToString();
            if (TryStr(d, "hpSkillMode", out sv)) SelectComboTag(CmbHpSkillMode, sv);
            if (TryInt(d, "hpSkillPct", out iv)) TxtHpSkillPct.Text = iv.ToString();
            if (TryInt(d, "hpSkillMp", out iv)) TxtHpSkillMp.Text = iv.ToString();
            if (TryInt(d, "convGap", out iv)) TxtConvGap.Text = iv.ToString();
            if (TryBool(d, "immuneOn", out b)) ChkImmuneOn.IsChecked = b;
            if (TryInt(d, "immuneN", out iv)) TxtImmuneN.Text = iv.ToString();
            if (TryBool(d, "dodgeOn", out b) && ChkDodgeOn != null) ChkDodgeOn.IsChecked = b;
            if (TryInt(d, "dodgeN", out iv) && TxtDodgeN != null) TxtDodgeN.Text = iv.ToString();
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
                int sCnt = 0, dCnt = 0;
                if (_rawLists.HasValue && _rawLists.Value.TryGetProperty("sell", out var sArr) && sArr.ValueKind == JsonValueKind.Array)
                {
                    foreach (var el in sArr.EnumerateArray())
                    {
                        if (el.ValueKind == JsonValueKind.Number && el.TryGetInt32(out var tid))
                        {
                            if (tid > 0) sCnt++;
                            else if (tid < 0) dCnt++;
                        }
                    }
                }
                var totalSellDel = sCnt + dCnt;
                var delNote = dCnt > 0 ? $"（含強制改刪 {dCnt} 項）" : (totalSellDel > 0 ? "（含無收購直刪）" : "");
                if (TxtCloneInfo != null)
                    TxtCloneInfo.Text = $"已載入範本 {clsLabel}「{_rawSrcName}」：輔助魔法 {bCnt} 個 · 賣出／刪除清單 {totalSellDel} 項{delNote}（勾選上方項目即一併複製）";
            }
        }
        finally
        {
            _syncingMutex = false;
            UpdateSectionCardVisuals();
            UpdateValidationAndBadges();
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
            ["poly"] = ReadPolyValue(),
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
            ["healMpMin"] = TxtHealMpMin != null ? ParseInt(TxtHealMpMin, 0, 95, 0) : 0,
            ["hpSkillMode"] = GetComboTag(CmbHpSkillMode, "keep"),
            ["hpSkillPct"] = ParseInt(TxtHpSkillPct, 0, 100, 60),
            ["hpSkillMp"] = ParseInt(TxtHpSkillMp, 1, 100, 90),
            ["convGap"] = ParseInt(TxtConvGap, 0, 30, 0),
            ["immuneOn"] = ChkImmuneOn.IsChecked == true,
            ["immuneN"] = ParseInt(TxtImmuneN, 1, 10, 3),
            ["dodgeOn"] = ChkDodgeOn?.IsChecked == true,
            ["dodgeN"] = TxtDodgeN != null ? ParseInt(TxtDodgeN, 1, 10, 3) : 3,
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
        _activeScenarioKey = "";
        HighlightScenarioChips();
        var keepPersonal = ChkLoadKeepPersonal?.IsChecked == true;
        _rawClassType = item.ClassType;
        WriteFromJson(item.NativeAuto, item.CharName);
        if (keepPersonal)
        {
            _syncingMutex = true;
            try
            {
                SelectComboTag(CmbPotionId, "-1");
                SelectComboTag(CmbPot2Id, "-1");
                WritePolyValue("__keep__");
                if (CmbBuffsMode != null) SelectComboTag(CmbBuffsMode, "keep");
            }
            finally { _syncingMutex = false; }
            UpdateValidationAndBadges();
        }
        CurrentPatch = ReadPatchDictionary();
        StatusText.Text = $"📥 已讀取「{item.CharName}」內建 AUTO 設置" + (keepPersonal ? "（已保留各角原藥水／原變身／原輔助魔法）" : "（含指定藥水／變身／輔助魔法）");
    }

    private void LoadPresetBtn_Click(object sender, RoutedEventArgs e)
    {
        if (PresetCombo.SelectedItem is not PresetChoiceItem p) return;
        _activeScenarioKey = p.IsBuiltin && p.Key.StartsWith("__builtin:", StringComparison.Ordinal) ? p.Key["__builtin:".Length..] : "";
        HighlightScenarioChips();
        if (!p.IsBuiltin && PresetNameBox != null) PresetNameBox.Text = p.Name;
        WriteFromJson(p.Settings, p.Name);
        CurrentPatch = ReadPatchDictionary();
        StatusText.Text = $"✓ 已載入範本：{p.Name}";
    }

    private async void SavePresetBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy || _isClosing || _presetCallback == null) return;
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
        if (_isBusy || _isClosing || _presetCallback == null) return;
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

    private void ChkDepartSync_Changed(object sender, RoutedEventArgs e)
    {
        if (_syncingDepartCheck || !_uiReady) return;
        _departSyncChangedCallback?.Invoke(ChkDepartSync.IsChecked == true);
    }

    private void SaveActiveBtn_Click(object sender, RoutedEventArgs e)
    {
        var (ok, errs, _) = UpdateValidationAndBadges();
        if (!ok) { StatusText.Text = "⛔ " + errs[0]; return; }
        CurrentPatch = ReadPatchDictionary();
        _saveActiveCallback?.Invoke(CurrentPatch);
        StatusText.Text = "✓ 已儲存為出發同步內建 AUTO 配置（桌面／網頁共享）";
    }

    private void CopyJsonBtn_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var patch = ReadPatchDictionary();
            var json = JsonSerializer.Serialize(patch, new JsonSerializerOptions { WriteIndented = true });
            Clipboard.SetText(json);
            StatusText.Text = "📋 已將目前內建 AUTO 配置 JSON 複製到剪貼簿！";
        }
        catch (Exception ex)
        {
            StatusText.Text = $"⚠ 複製 JSON 失敗：{ex.Message}";
        }
    }

    private void ImportJsonBtn_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            if (!Clipboard.ContainsText())
            {
                StatusText.Text = "⚠ 剪貼簿目前沒有文字內容（請先複製 JSON 配置）";
                return;
            }
            var raw = (Clipboard.GetText() ?? "").Trim();
            using var doc = JsonDocument.Parse(raw);
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
            {
                StatusText.Text = "⚠ 剪貼簿 JSON 格式無效（需為物件 {}）";
                return;
            }
            _activeScenarioKey = "";
            HighlightScenarioChips();
            WriteFromJson(doc.RootElement, "剪貼簿匯入");
            CurrentPatch = ReadPatchDictionary();
            StatusText.Text = "📥 已從剪貼簿成功匯入內建 AUTO 配置！";
        }
        catch (Exception ex)
        {
            StatusText.Text = $"⚠ 匯入 JSON 失敗（請確認剪貼簿內容為有效 JSON）：{ex.Message}";
        }
    }

    private async void ApplyDiffBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy || _isClosing || _applyCallback == null) return;
        var (ok, errs, _) = UpdateValidationAndBadges();
        if (!ok) { StatusText.Text = "⛔ " + errs[0]; return; }
        CurrentPatch = ReadPatchDictionary();
        var diffList = GetActiveTargets().Where(c => ComputeCharDiff(c, CurrentPatch).DiffCount > 0).ToList();
        if (diffList.Count == 0)
        {
            StatusText.Text = "✓ 所有目標角色的內建 AUTO 參數皆已與編輯器一致，無需重複派發！";
            return;
        }
        var stagger = ParseInt(TxtStaggerMs, 0, 5000, 450);
        SetBusy(true);
        StatusText.Text = $"⏳ 正在僅對有差異的 {diffList.Count} 隻角色派發內建 AUTO 設置…";
        try
        {
            var msg = await _applyCallback(CurrentPatch, stagger, false, diffList);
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

    private async void ApplyBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy || _isClosing || _applyCallback == null) return;
        var (ok, errs, _) = UpdateValidationAndBadges();
        if (!ok) { StatusText.Text = "⛔ " + errs[0]; return; }
        CurrentPatch = ReadPatchDictionary();
        var stagger = ParseInt(TxtStaggerMs, 0, 5000, 450);
        SetBusy(true);
        StatusText.Text = "⏳ 正在派發完整內建 AUTO 設置…";
        try
        {
            var scoped = (_mode == EditorMode.Dialog || !string.IsNullOrEmpty(_classFilter)) ? GetActiveTargets() : null;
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
        if (_isBusy || _isClosing || _applyCallback == null) return;
        var (ok, errs, _) = UpdateValidationAndBadges();
        if (!ok) { StatusText.Text = "⛔ " + errs[0]; return; }
        CurrentPatch = ReadPatchDictionary();
        var stagger = ParseInt(TxtStaggerMs, 0, 5000, 450);
        SetBusy(true);
        StatusText.Text = "⏳ 正在派發內建 AUTO 設置並開啟遊戲 AUTO…";
        try
        {
            var scoped = (_mode == EditorMode.Dialog || !string.IsNullOrEmpty(_classFilter)) ? GetActiveTargets() : null;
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

    private void SpotClearBtn_Click(object sender, RoutedEventArgs e)
    {
        ClearedSpotAuto = true;
        CurrentPatch = new Dictionary<string, object?>();
        _requestCloseCallback?.Invoke(true);
    }

    private void SaveCloseBtn_Click(object sender, RoutedEventArgs e)
    {
        CurrentPatch = ReadPatchDictionary();
        _requestCloseCallback?.Invoke(true);
    }
}
