using System.Collections.ObjectModel;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;

namespace EdisonMonitor;

public partial class MainWindow
{
    private bool _nativeAutoTabDirty = true;
    private bool _nativeAutoEditorReady;
    private bool _syncingDepartAutoCheck;
    private string _lastNaRowsSig = "";
    private System.Windows.Threading.DispatcherTimer? _naPatchDebounceTimer;
    private readonly ObservableCollection<NativeAutoRowVm> _nativeAutoRows = new();
    private readonly HashSet<string> _naTabCheckedKeys = new(StringComparer.Ordinal);
    private List<(string TabId, string CharName, Dictionary<string, object?> Snapshot)> _lastNaRollbackSnapshots = new();

    private void OpenNativeAutoTab(CharacterTelemetry? sourceChar = null)
    {
        if (NativeAutoTabItem != null)
            MainTabs.SelectedItem = NativeAutoTabItem;

        EnsureNativeAutoTabEditorInitialized();
        AutoSelectNativeAutoScopeForChecked();
        RefreshNativeAutoTab();

        if (sourceChar != null && !string.IsNullOrWhiteSpace(sourceChar.TabId))
        {
            if (NativeAutoTabEditor.LoadFromCharacterTabId(sourceChar.TabId, forceLoad: true))
                ShowToast($"📥 已於「⚙ 內建AUTO」分頁載入「{StripCloudPrefix(sourceChar.CharName)}」現有內建 AUTO 參數", 3.5);
        }
    }

    private void AutoSelectNativeAutoScopeForChecked()
    {
        if (NaScopeCombo == null) return;
        var wantTag = _checkedKeys.Count > 0 ? "checked" : "all";
        for (int i = 0; i < NaScopeCombo.Items.Count; i++)
        {
            if (NaScopeCombo.Items[i] is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), wantTag, StringComparison.Ordinal))
            {
                NaScopeCombo.SelectedIndex = i;
                break;
            }
        }
    }

    private void EnsureNativeAutoTabEditorInitialized()
    {
        if (_nativeAutoEditorReady || NativeAutoTabEditor == null) return;
        _nativeAutoEditorReady = true;

        if (NativeAutoGrid != null) NativeAutoGrid.ItemsSource = _nativeAutoRows;

        var targets = ResolveNativeAutoTabTargetList(out var scopeText);
        NativeAutoTabEditor.Configure(
            mode: NativeAutoEditorControl.EditorMode.EmbeddedTab,
            scopeText: scopeText,
            chars: _latestChars.ToList(),
            userPresets: _groupAutoPresets,
            initialPatch: _savedGroupNativeAutoPatch,
            applyCallback: ApplyNativeAutoPatchAsync,
            presetCallback: SaveOrDeleteAutoPresetAsync,
            targetChars: targets,
            saveActiveCallback: patch =>
            {
                _savedGroupNativeAutoPatch = patch;
                UpdateGhApplyNaUi();
                _ = SaveOrDeleteAutoPresetAsync("set-active", "", _savedGroupNativeAutoPatch);
                ShowToast("✓ 已儲存群體內建 AUTO 配置（桌面／網頁共享，開啟「出發同步內建AUTO」即於出發時自動寫入）", 4.5);
                RefreshNativeAutoKpis();
            },
            departSyncChangedCallback: isOn => SetDepartSyncNativeAuto(isOn),
            scopeTextChangedCallback: txt =>
            {
                if (NaKpiScopeSub != null) NaKpiScopeSub.Text = txt;
            },
            departSyncEnabled: GhApplyNativeAutoCheck?.IsChecked == true);

        NativeAutoTabEditor.PatchChanged += _ =>
        {
            if (!ReferenceEquals(MainTabs?.SelectedItem, NativeAutoTabItem)) return;
            _naPatchDebounceTimer ??= new System.Windows.Threading.DispatcherTimer { Interval = TimeSpan.FromMilliseconds(110) };
            _naPatchDebounceTimer.Stop();
            _naPatchDebounceTimer.Tick -= NaPatchDebounce_Tick;
            _naPatchDebounceTimer.Tick += NaPatchDebounce_Tick;
            _naPatchDebounceTimer.Start();
        };
        NativeAutoTabEditor.ClassFilterChanged += () => RefreshNativeAutoKpis();
    }

    private void NaPatchDebounce_Tick(object? sender, EventArgs e)
    {
        _naPatchDebounceTimer?.Stop();
        if (ReferenceEquals(MainTabs?.SelectedItem, NativeAutoTabItem))
            RebuildNativeAutoRows(forceRebuild: false);
    }

    private List<CharacterTelemetry> ResolveNativeAutoTabTargetList(out string scopeText)
    {
        var scopeTag = (NaScopeCombo?.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "all";
        if (scopeTag == "tabchecked")
        {
            var list = _latestChars.Where(c => _naTabCheckedKeys.Contains(KeyOf(c))).ToList();
            scopeText = $"🎯 本分頁勾選 {list.Count} / {_latestChars.Count} 隻";
            return list;
        }
        if (scopeTag == "checked")
        {
            var checkedChars = GetCheckedLiveChars();
            scopeText = $"☑ 主表已勾選 {checkedChars.Count} / {_latestChars.Count} 隻";
            return checkedChars;
        }
        var restrict = OnlyCheckedToggle?.IsChecked == true && _checkedKeys.Count == 0;
        if (restrict)
        {
            scopeText = $"🔒 僅勾選模式：主表尚未勾選 (0 / {_latestChars.Count})";
            return new List<CharacterTelemetry>();
        }
        var all = _latestChars.ToList();
        scopeText = $"🌐 全部在線 {all.Count} 隻";
        return all;
    }

    private Task<string> ApplyNativeAutoPatchAsync(
        Dictionary<string, object?> patch,
        int staggerMs,
        bool alsoStartGameAuto,
        List<CharacterTelemetry>? scopedOverride) =>
        ApplyNativeAutoPatchCoreAsync(patch, staggerMs, alsoStartGameAuto, scopedOverride, persistAsActive: true);

    private async Task<string> ApplyNativeAutoPatchCoreAsync(
        Dictionary<string, object?> patch,
        int staggerMs,
        bool alsoStartGameAuto,
        List<CharacterTelemetry>? scopedOverride,
        bool persistAsActive)
    {
        if (persistAsActive)
        {
            _savedGroupNativeAutoPatch = patch;
            UpdateGhApplyNaUi();
            _ = SaveOrDeleteAutoPresetAsync("set-active", "", _savedGroupNativeAutoPatch);
        }

        object targets;
        string scopeLabel;
        if (scopedOverride != null)
        {
            var tabs = TargetTabs(scopedOverride);
            if (tabs.Length == 0) return "⚠ 篩選後的目標範圍沒有可操作的在線分頁！";
            targets = tabs;
            scopeLabel = $"選定目標 {tabs.Length} 隻";
        }
        else if (ReferenceEquals(MainTabs?.SelectedItem, NativeAutoTabItem))
        {
            var list = ResolveNativeAutoTabTargetList(out _);
            var tabs = TargetTabs(list);
            if (tabs.Length == 0) return "⚠ 目前目標範圍沒有可操作的在線分頁，請調整目標範圍或勾選角色！";
            targets = tabs;
            scopeLabel = $"內建AUTO目標 {tabs.Length} 隻";
        }
        else
        {
            if (!ResolveBulkTargets(out targets, out _, out _, out scopeLabel))
                return "⚠ 已啟用「僅對勾選做動」，請先勾選至少 1 個帳號！";
        }

        if (patch.TryGetValue("sections", out var secsObj) && secsObj is List<string> sList && sList.Count == 0)
            return "⚠ 請至少勾選 1 個要套用的設定分區！";

        var sendPayload = new Dictionary<string, object?>(patch)
        {
            ["startGameAuto"] = alsoStartGameAuto,
            ["persistActive"] = persistAsActive
        };
        // Capture pre-dispatch snapshots per target character for 1-click rollback
        var snapTargets = scopedOverride
            ?? (ReferenceEquals(MainTabs?.SelectedItem, NativeAutoTabItem)
                ? ResolveNativeAutoTabTargetList(out _)
                : (GetCheckedLiveChars().Count > 0 ? GetCheckedLiveChars() : _latestChars.ToList()));
        var rollbackList = new List<(string TabId, string CharName, Dictionary<string, object?> Snapshot)>();
        foreach (var ch in snapTargets)
        {
            if (string.IsNullOrWhiteSpace(ch.TabId)) continue;
            var snap = GroupAutoSettingsWindow.ExtractPatchFromCharLive(ch, includeFullRollback: true);
            if (snap != null) rollbackList.Add((ch.TabId, StripCloudPrefix(ch.CharName), snap));
        }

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
        if (rollbackList.Count > 0)
        {
            _lastNaRollbackSnapshots = rollbackList;
            UpdateNaRollbackUi();
        }
        var okMsg = $"⚙ [{scopeLabel}] 已派發完整內建 AUTO 設置"
            + (alsoStartGameAuto ? "並開啟遊戲 AUTO" : "")
            + $"（{res.DispatchedCount} 隻）"
            + (res.FallbackCount > 0 ? $"（另有 {res.FallbackCount} 隻舊版）" : "")
            + rErr;
        ShowToast(okMsg, 5.5);
        AddAlertEvent("info", "內建AUTO設置", scopeLabel, $"批次套用內建 AUTO{(alsoStartGameAuto ? "並開掛" : "")}（{res.DispatchedCount} 隻）");
        RefreshNativeAutoKpis();
        return okMsg;
    }

    private void SetDepartSyncNativeAuto(bool enabled)
    {
        if (_syncingDepartAutoCheck) return;
        _syncingDepartAutoCheck = true;
        try
        {
            if (GhApplyNativeAutoCheck != null) GhApplyNativeAutoCheck.IsChecked = enabled;
            NativeAutoTabEditor?.SetDepartSyncChecked(enabled);
        }
        finally
        {
            _syncingDepartAutoCheck = false;
        }
        UpdateGhApplyNaUi();
        RefreshNativeAutoKpis();
    }

    private void GhApplyNativeAutoCheck_Changed(object sender, RoutedEventArgs e)
    {
        if (_syncingDepartAutoCheck) return;
        SetDepartSyncNativeAuto(GhApplyNativeAutoCheck?.IsChecked == true);
    }

    private void NaKpiSyncCard_Click(object sender, MouseButtonEventArgs e)
    {
        var next = GhApplyNativeAutoCheck?.IsChecked != true;
        if (next && _savedGroupNativeAutoPatch == null && NativeAutoTabEditor != null)
        {
            _savedGroupNativeAutoPatch = NativeAutoTabEditor.ReadPatchDictionary();
            _ = SaveOrDeleteAutoPresetAsync("set-active", "", _savedGroupNativeAutoPatch);
        }
        SetDepartSyncNativeAuto(next);
        ShowToast(next
            ? "✓ 已開啟「出發同步內建AUTO」：之後執行全體前往／群體掛機將自動套用內建 AUTO 配置"
            : "⏸ 已關閉「出發同步內建AUTO」", 3.5);
    }

    private void NaKpiRiskCard_Click(object sender, MouseButtonEventArgs e)
    {
        if (NaFilterRisk != null)
        {
            NaFilterRisk.IsChecked = true;
            if (NaFleetCollapseToggle?.IsChecked == true) NaFleetCollapseToggle.IsChecked = false;
        }
    }

    private void RefreshNativeAutoTab()
    {
        if (NativeAutoTabItem == null) return;
        EnsureNativeAutoTabEditorInitialized();

        // Prune offline/stale keys from tab-level selection so counts stay exact
        if (_naTabCheckedKeys.Count > 0)
        {
            var liveKeys = _latestChars.Select(KeyOf).ToHashSet(StringComparer.Ordinal);
            _naTabCheckedKeys.RemoveWhere(k => !liveKeys.Contains(k));
        }

        var targets = ResolveNativeAutoTabTargetList(out var scopeText);
        NativeAutoTabEditor?.RefreshLiveContext(
            scopeText,
            _latestChars.ToList(),
            targets,
            _groupAutoPresets,
            GhApplyNativeAutoCheck?.IsChecked == true);

        RebuildNativeAutoRows(forceRebuild: false);
        RefreshNativeAutoKpis();
    }

    private void RefreshNativeAutoKpis()
    {
        if (NaKpiAutoVal == null) return;
        int total = _latestChars.Count;
        int reported = 0, gameAutoOn = 0, edisonOn = 0, riskCnt = 0;

        foreach (var c in _latestChars)
        {
            if (c.GameAutoOn) gameAutoOn++;
            else if (c.EdisonAutoOn) edisonOn++;

            var (_, hasRisk, hasRep) = AnalyzeNativeAutoChar(c);
            if (hasRep) reported++;
            if (hasRisk) riskCnt++;
        }

        NaKpiAutoVal.Text = $"{gameAutoOn} / {reported}";
        NaKpiAutoSub.Text = $"內建開 {gameAutoOn} · 修改器 {edisonOn} · 未回報 {Math.Max(0, total - reported)}";

        var healthy = Math.Max(0, reported - riskCnt);
        NaKpiRiskVal.Text = riskCnt > 0 ? $"⚠ {riskCnt} 隻警示" : $"✓ {healthy} 隻正常";
        NaKpiRiskVal.Foreground = Fmt.BrushOf(riskCnt > 0 ? "#FBBF24" : "#34D399");
        NaKpiRiskSub.Text = riskCnt > 0
            ? "點擊篩選：含未開回村／回村≥喝水／未回報"
            : "已回報角色之藥水與保命參數皆正常";

        var fixableRiskCnt = _latestChars.Count(c =>
        {
            var (_, hasRisk, hasRep) = AnalyzeNativeAutoChar(c);
            return hasRep && hasRisk;
        });
        if (NaQuickFixRiskBtn != null)
        {
            NaQuickFixRiskBtn.Visibility = fixableRiskCnt > 0 ? Visibility.Visible : Visibility.Collapsed;
            NaQuickFixRiskBtn.Content = $"🩺 修正風險 ({fixableRiskCnt})";
        }
        UpdateNaRollbackUi();

        var syncOn = GhApplyNativeAutoCheck?.IsChecked == true;
        var hasCfg = _savedGroupNativeAutoPatch != null;
        NaKpiSyncVal.Text = syncOn ? "● 已開啟同步" : "○ 未啟用同步";
        NaKpiSyncVal.Foreground = Fmt.BrushOf(syncOn ? "#5EEAD4" : "#94A3B8");
        var cfgSummary = hasCfg ? GroupAutoSettingsWindow.SummarizePatch(GroupAutoSettingsWindow.ToJsonElement(_savedGroupNativeAutoPatch)) : "";
        NaKpiSyncSub.Text = hasCfg
            ? (string.IsNullOrEmpty(cfgSummary) ? "已載入配置（點擊卡片切換）" : cfgSummary)
            : "點擊卡片啟用並套用下方配置為出發預設";

        var targetList = ResolveNativeAutoTabTargetList(out var scopeText);
        var activeTargets = NativeAutoTabEditor?.GetActiveTargets() ?? targetList;
        NaKpiScopeVal.Text = $"{activeTargets.Count} / {total} 隻";
        NaKpiScopeSub.Text = string.IsNullOrEmpty(NativeAutoTabEditor?.ActiveClassFilter)
            ? scopeText
            : $"⚔ 僅「{NativeAutoTabEditor.ActiveClassFilter}」({activeTargets.Count} / {targetList.Count} 隻)";
    }

    private static (string RiskText, bool HasRisk, bool HasReported) AnalyzeNativeAutoChar(CharacterTelemetry c)
    {
        if (!c.NativeAuto.HasValue || c.NativeAuto.Value.ValueKind != JsonValueKind.Object)
            return ("⚠ 未回報（請更新腳本）", true, false);

        var na = c.NativeAuto.Value;
        bool Bool(string k) => na.TryGetProperty(k, out var v) && (v.ValueKind == JsonValueKind.True || (v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out var d) && d != 0));
        int Int(string k, int fb) => na.TryGetProperty(k, out var v) && v.TryGetInt32(out var n) ? n : fb;

        var potOn = Bool("potOn");
        var hpPct = Int("hpPct", 70);
        var homeOn = Bool("homeOn");
        var homeHp = Int("homeHpPct", 30);
        var escOn = Bool("escTpOn");
        var escPct = Int("escPct", 60);

        var issues = new List<string>();
        if (!potOn) issues.Add("未開主藥水");
        if (!homeOn) issues.Add("未開低血回村");
        if (potOn && homeOn && homeHp >= hpPct) issues.Add($"回村{homeHp}%≥喝水{hpPct}%");
        if (escOn && homeOn && escPct <= homeHp) issues.Add($"瞬移{escPct}%≤回村{homeHp}%");

        if (issues.Count == 0) return ("✓ 正常", false, true);
        return ("⚠ " + string.Join(" · ", issues), true, true);
    }

    private void RebuildNativeAutoRows(bool forceRebuild = true)
    {
        if (NativeAutoGrid == null) return;
        var q = (NaSearchBox?.Text ?? "").Trim();
        if (NaSearchPlaceholder != null) NaSearchPlaceholder.Visibility = string.IsNullOrEmpty(q) ? Visibility.Visible : Visibility.Collapsed;
        if (NaSearchClearBtn != null) NaSearchClearBtn.Visibility = string.IsNullOrEmpty(q) ? Visibility.Collapsed : Visibility.Visible;

        var onlyGameAuto = NaFilterGameAuto?.IsChecked == true;
        var onlyDiff = NaFilterDiff?.IsChecked == true;
        var onlyRisk = NaFilterRisk?.IsChecked == true;
        var onlyUnreported = NaFilterUnreported?.IsChecked == true;
        var editorPatch = _nativeAutoEditorReady ? NativeAutoTabEditor?.CurrentPatch : _savedGroupNativeAutoPatch;

        var rows = new List<NativeAutoRowVm>();
        int totalDiffCount = 0;
        foreach (var c in _latestChars)
        {
            var key = KeyOf(c);
            var cleanName = StripCloudPrefix(c.CharName);
            var cls = string.IsNullOrWhiteSpace(c.ClassName) ? $"Lv.{c.Level}" : c.ClassName.Trim();
            var (riskText, hasRisk, hasRep) = AnalyzeNativeAutoChar(c);
            var (diffCount, diffDetails) = NativeAutoEditorControl.ComputeCharDiff(c, editorPatch);
            if (diffCount > 0) totalDiffCount++;

            if (onlyGameAuto && !c.GameAutoOn) continue;
            if (onlyDiff && diffCount == 0) continue;
            if (onlyRisk && !hasRisk) continue;
            if (onlyUnreported && hasRep) continue;

            if (!string.IsNullOrEmpty(q))
            {
                var hay = $"{cleanName} {cls} {c.RemoteNodeLabel} {riskText}";
                if (!hay.Contains(q, StringComparison.OrdinalIgnoreCase)) continue;
            }

            string huntTxt = "—", supplyTxt = "—", escapeTxt = "—", magicTxt = "—";
            if (hasRep && c.NativeAuto.HasValue)
            {
                var na = c.NativeAuto.Value;
                bool Bool(string k) => na.TryGetProperty(k, out var v) && (v.ValueKind == JsonValueKind.True || (v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out var d) && d != 0));
                int Int(string k, int fb) => na.TryGetProperty(k, out var v) && v.TryGetInt32(out var n) ? n : fb;
                string Str(string k) => na.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? (v.GetString() ?? "") : "";

                var hp = new List<string>();
                if (Bool("roamOn")) hp.Add(Int("roamRange", 0) == 0 ? "📍原地0格" : $"🧭巡{Int("roamRange", 20)}格");
                else if (Bool("noMobTpOn")) hp.Add($"🌀無怪瞬{Int("teleSec", 10)}s");
                else hp.Add("自由打");
                if (Bool("politeOn")) hp.Add("🤝禮貌");
                if (Bool("hiLv")) hp.Add("🔥高階");
                huntTxt = string.Join(" ", hp);

                var sp = new List<string>();
                sp.Add(Bool("potOn") ? $"🧪≤{Int("hpPct", 70)}%" : "🧪關");
                if (Bool("pot2On")) sp.Add($"💊副≤{Int("pot2Pct", 50)}%");
                if (Bool("greenPotOn")) sp.Add("⚡綠");
                if (Bool("bravePotOn")) sp.Add("🔥勇");
                if (Bool("bluePotOn")) sp.Add("💧藍");
                if (Bool("wisdomPotOn")) sp.Add("🔮慎");
                supplyTxt = string.Join(" ", sp);

                var ep = new List<string>();
                ep.Add(Bool("homeOn") ? $"🏠≤{Int("homeHpPct", 30)}%" : "🏠關");
                if (Bool("escTpOn")) ep.Add($"⚡瞬≤{Int("escPct", 60)}%");
                if (Bool("pvpOn")) ep.Add("⚔PVP");
                if (Bool("paraEsc")) ep.Add("🛡麻逃");
                escapeTxt = string.Join(" ", ep);

                var mp = new List<string>();
                if (na.TryGetProperty("rawBuffs", out var rb) && rb.ValueKind == JsonValueKind.Array && rb.GetArrayLength() > 0)
                    mp.Add($"✨Buff×{rb.GetArrayLength()}");
                if (Bool("restMpOn")) mp.Add("🧘回魔");
                if (Str("summonMode") == "on") mp.Add("🐾召");
                if (Str("dollMode") == "on") mp.Add("🎎娃");
                if (Bool("polyOn")) mp.Add("🎭變卷");
                magicTxt = mp.Count > 0 ? string.Join(" ", mp) : "—";
            }

            var (stateBadge, stateBg, stateBorder, stateFg) = c.Dead
                ? ("💀 死亡", "#36121C", "#A8324B", "#FDA4AF")
                : c.GameAutoOn
                    ? ("🤖 內建中", "#0F362B", "#269973", "#6EE7B7")
                    : c.EdisonAutoOn
                        ? ("⚙ 修改中", "#112D3E", "#2C8AB5", "#7DD3FC")
                        : ("⏸ 待命", "#161E2E", "#2C3B56", "#94A3B8");

            var hostShort = string.IsNullOrWhiteSpace(c.RemoteNodeLabel) ? "本機" : c.RemoteNodeLabel.Trim();
            var isRemote = !string.Equals(hostShort, "本機", StringComparison.Ordinal);

            rows.Add(new NativeAutoRowVm
            {
                IsChecked = _naTabCheckedKeys.Contains(key),
                CharKey = key,
                TabId = c.TabId,
                CleanCharName = cleanName,
                ClassName = cls,
                HostShort = hostShort,
                HostBg = Fmt.BrushOf(isRemote ? "#1A1B38" : "#0E2926"),
                HostBorder = Fmt.BrushOf(isRemote ? "#4C4F99" : "#1F6E61"),
                HostFg = Fmt.BrushOf(isRemote ? "#C4B5FD" : "#5EEAD4"),
                StateBadge = stateBadge,
                StateBg = Fmt.BrushOf(stateBg),
                StateBorder = Fmt.BrushOf(stateBorder),
                StateFg = Fmt.BrushOf(stateFg),
                HuntSummary = huntTxt,
                SupplySummary = supplyTxt,
                EscapeSummary = escapeTxt,
                MagicSummonSummary = magicTxt,
                RiskText = riskText,
                RiskFg = Fmt.BrushOf(hasRisk ? (hasRep ? "#FBBF24" : "#FDA4AF") : "#34D399"),
                DiffBadge = diffCount == 0 ? "✓ 一致" : (hasRep ? $"Δ {diffCount}項" : "未回報"),
                DiffBg = Fmt.BrushOf(diffCount == 0 ? "#0E2920" : (hasRep ? "#2E230F" : "#2D141E")),
                DiffBorder = Fmt.BrushOf(diffCount == 0 ? "#1D5C46" : (hasRep ? "#A87720" : "#8F2D45")),
                DiffFg = Fmt.BrushOf(diffCount == 0 ? "#6EE7B7" : (hasRep ? "#FDE68A" : "#FDA4AF")),
                DiffTooltip = diffCount == 0
                    ? "目前內建 AUTO 參數已與下方編輯器一致"
                    : string.Join("\n", diffDetails),
                DiffCount = diffCount,
                HasRisk = hasRisk,
                HasReported = hasRep,
                IsGameAutoOn = c.GameAutoOn,
                Raw = c
            });
        }

        var sigSb = new System.Text.StringBuilder(rows.Count * 48);
        foreach (var r in rows)
            sigSb.Append(r.CharKey).Append('|').Append(r.IsChecked ? '1' : '0').Append('|').Append(r.StateBadge).Append('|')
                .Append(r.HuntSummary).Append('|').Append(r.SupplySummary).Append('|').Append(r.EscapeSummary).Append('|')
                .Append(r.MagicSummonSummary).Append('|').Append(r.DiffBadge).Append('|').Append(r.DiffTooltip.Length).Append('|').Append(r.RiskText).Append('\n');
        var newSig = sigSb.ToString();
        if (!forceRebuild && string.Equals(newSig, _lastNaRowsSig, StringComparison.Ordinal))
        {
            if (NaTableCountText != null)
                NaTableCountText.Text = $"顯示 {rows.Count} / {_latestChars.Count} 隻 · 差異 {totalDiffCount} 隻 · 本表已勾 {_naTabCheckedKeys.Count} 隻";
            return;
        }
        _lastNaRowsSig = newSig;

        var prevSelectedKey = (NativeAutoGrid.SelectedItem as NativeAutoRowVm)?.CharKey;
        _nativeAutoRows.Clear();
        foreach (var r in rows) _nativeAutoRows.Add(r);
        if (!string.IsNullOrEmpty(prevSelectedKey))
        {
            var match = _nativeAutoRows.FirstOrDefault(x => string.Equals(x.CharKey, prevSelectedKey, StringComparison.Ordinal));
            if (match != null) NativeAutoGrid.SelectedItem = match;
        }
        if (NaTableCountText != null)
            NaTableCountText.Text = $"顯示 {rows.Count} / {_latestChars.Count} 隻 · 差異 {totalDiffCount} 隻 · 本表已勾 {_naTabCheckedKeys.Count} 隻";
    }

    private void NativeAutoGrid_MouseDoubleClick(object sender, MouseButtonEventArgs e)
    {
        if (NativeAutoGrid?.SelectedItem is not NativeAutoRowVm row) return;
        if (!row.HasReported)
        {
            ShowToast($"⚠ 「{row.CleanCharName}」尚未回報內建 AUTO 參數（請先進入遊戲並更新腳本）", 4);
            return;
        }
        EnsureNativeAutoTabEditorInitialized();
        if (NativeAutoTabEditor.LoadFromCharacterTabId(row.TabId, forceLoad: true))
            ShowToast($"📥 已雙擊載入「{row.CleanCharName}」現有內建 AUTO 設置到下方編輯器", 3.5);
    }

    private void UpdateNaRollbackUi()
    {
        if (NaRollbackBtn == null) return;
        var cnt = _lastNaRollbackSnapshots.Count;
        NaRollbackBtn.Visibility = cnt > 0 ? Visibility.Visible : Visibility.Collapsed;
        NaRollbackBtn.Content = $"↶ 還原上次 ({cnt}隻)";
    }

    private void NaSelectDiffRowsBtn_Click(object sender, RoutedEventArgs e)
    {
        _naTabCheckedKeys.Clear();
        int cnt = 0;
        foreach (var r in _nativeAutoRows)
        {
            if (r.DiffCount > 0)
            {
                _naTabCheckedKeys.Add(r.CharKey);
                r.IsChecked = true;
                cnt++;
            }
            else r.IsChecked = false;
        }
        if (cnt == 0)
        {
            ShowToast("✓ 目前顯示的所有角色參數皆與編輯器一致！", 3.5);
            return;
        }
        SelectNaScopeByTag("tabchecked");
        RefreshNativeAutoTab();
        ShowToast($"🎯 已勾選 {cnt} 隻與編輯器有差異的角色", 3.5);
    }

    private async void NaQuickGameAutoOnBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var list = NativeAutoTabEditor?.GetActiveTargets() ?? ResolveNativeAutoTabTargetList(out _);
        var tabs = TargetTabs(list);
        if (tabs.Length == 0) { ShowToast("⚠ 目前目標範圍沒有可操作的在線分頁", 4); return; }
        var res = await SendServerControlAsync("game-auto", tabs, skipPk: false, staggerMs: NativeAutoTabEditor?.GetStaggerMs() ?? 450, payload: new { on = true });
        ShowToast(res?.Ok == true ? $"🤖 已對目標 {res.DispatchedCount} 隻開啟遊戲內建 AUTO" : $"⚠ 開啟失敗：{res?.Error}", 4);
    }, "內建AUTO分頁開掛");

    private async void NaQuickGameAutoOffBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var list = NativeAutoTabEditor?.GetActiveTargets() ?? ResolveNativeAutoTabTargetList(out _);
        var tabs = TargetTabs(list);
        if (tabs.Length == 0) { ShowToast("⚠ 目前目標範圍沒有可操作的在線分頁", 4); return; }
        var res = await SendServerControlAsync("game-auto", tabs, skipPk: false, staggerMs: 250, payload: new { on = false });
        ShowToast(res?.Ok == true ? $"⏸ 已對目標 {res.DispatchedCount} 隻關閉遊戲內建 AUTO" : $"⚠ 關閉失敗：{res?.Error}", 4);
    }, "內建AUTO分頁停掛");

    private async void NaQuickFixRiskBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        var risky = _latestChars.Where(c =>
        {
            var (_, hasRisk, hasRep) = AnalyzeNativeAutoChar(c);
            return hasRep && hasRisk && !string.IsNullOrWhiteSpace(c.TabId);
        }).ToList();
        if (risky.Count == 0)
        {
            ShowToast("✓ 目前沒有需要修復風險的已回報角色", 3.5);
            return;
        }
        var confirm = MessageBox.Show(
            $"偵測到 {risky.Count} 隻角色存在保命／補水安全風險：\n"
            + string.Join("、", risky.Take(8).Select(c => StripCloudPrefix(c.CharName)))
            + (risky.Count > 8 ? $" 等 {risky.Count} 隻" : "")
            + "\n\n確定要對這些角色補寫安全保護參數嗎？\n• 主藥水：啟用 ≤ 75%（保留各角原藥水）\n• 低血回村：啟用 ≤ 30%\n• 撐不住先瞬移：啟用 ≤ 50%\n（其餘狩獵／卷軸／魔法／召喚分區完全不動）",
            "🩺 一鍵修正風險角色",
            MessageBoxButton.YesNo,
            MessageBoxImage.Question);
        if (confirm != MessageBoxResult.Yes) return;

        var safePatch = new Dictionary<string, object?>
        {
            ["sections"] = new List<string> { "escape", "supply" },
            ["homeOn"] = true,
            ["homeHpPct"] = 30,
            ["escTpOn"] = true,
            ["escPct"] = 50,
            ["potOn"] = true,
            ["potionId"] = -1,
            ["hpPct"] = 75,
            ["potFallbackOther"] = true
        };
        await ApplyNativeAutoPatchCoreAsync(safePatch, staggerMs: 350, alsoStartGameAuto: false, scopedOverride: risky, persistAsActive: false);
    }, "一鍵修正風險角色");

    private async void NaRollbackBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (_lastNaRollbackSnapshots.Count == 0) return;
        var snaps = _lastNaRollbackSnapshots.ToList();
        var confirm = MessageBox.Show(
            $"確定將上次派發過的 {snaps.Count} 隻角色各自還原回派發前的原本內建 AUTO 設定？\n\n角色："
            + string.Join("、", snaps.Take(10).Select(x => x.CharName))
            + (snaps.Count > 10 ? $" 等 {snaps.Count} 隻" : ""),
            "↶ 還原上次派發前設定",
            MessageBoxButton.YesNo,
            MessageBoxImage.Warning);
        if (confirm != MessageBoxResult.Yes) return;

        int okCnt = 0, failCnt = 0;
        foreach (var (tabId, _, snap) in snaps)
        {
            var payload = new Dictionary<string, object?>(snap) { ["startGameAuto"] = false, ["persistActive"] = false };
            var res = await SendServerControlAsync("native-auto-settings", new[] { tabId }, skipPk: false, staggerMs: 0, payload: payload);
            if (res?.Ok == true && res.DispatchedCount > 0) okCnt++;
            else failCnt++;
        }
        _lastNaRollbackSnapshots.Clear();
        UpdateNaRollbackUi();
        ShowToast($"↶ 已還原 {okCnt} 隻角色的派發前內建 AUTO 設定" + (failCnt > 0 ? $"（{failCnt} 隻離線或失敗）" : ""), 5);
        AddAlertEvent("info", "內建AUTO還原", $"{okCnt}隻", "已將目標角色還原至上次派發前的內建 AUTO 設定");
    }, "還原上次內建AUTO派發");

    private void NaFilter_Changed(object sender, RoutedEventArgs e) => RebuildNativeAutoRows();

    private void NaSearchClearBtn_Click(object sender, RoutedEventArgs e)
    {
        if (NaSearchBox != null) NaSearchBox.Text = "";
    }

    private void NaScopeCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!IsLoaded) return;
        RefreshNativeAutoTab();
    }

    private void NaRowCheck_Click(object sender, RoutedEventArgs e)
    {
        if (sender is CheckBox cb && cb.DataContext is NativeAutoRowVm row)
        {
            if (cb.IsChecked == true) _naTabCheckedKeys.Add(row.CharKey);
            else _naTabCheckedKeys.Remove(row.CharKey);
            row.IsChecked = cb.IsChecked == true;
            if (NaScopeCombo != null && _naTabCheckedKeys.Count > 0)
            {
                for (int i = 0; i < NaScopeCombo.Items.Count; i++)
                {
                    if (NaScopeCombo.Items[i] is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), "tabchecked", StringComparison.Ordinal))
                    {
                        NaScopeCombo.SelectedIndex = i;
                        break;
                    }
                }
            }
            RefreshNativeAutoTab();
        }
    }

    private void NaSelectAllRowsBtn_Click(object sender, RoutedEventArgs e)
    {
        foreach (var r in _nativeAutoRows)
        {
            _naTabCheckedKeys.Add(r.CharKey);
            r.IsChecked = true;
        }
        SelectNaScopeByTag("tabchecked");
        RefreshNativeAutoTab();
    }

    private void NaClearRowsBtn_Click(object sender, RoutedEventArgs e)
    {
        _naTabCheckedKeys.Clear();
        foreach (var r in _nativeAutoRows) r.IsChecked = false;
        RefreshNativeAutoTab();
    }

    private void SelectNaScopeByTag(string tag)
    {
        if (NaScopeCombo == null) return;
        for (int i = 0; i < NaScopeCombo.Items.Count; i++)
        {
            if (NaScopeCombo.Items[i] is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), tag, StringComparison.Ordinal))
            {
                NaScopeCombo.SelectedIndex = i;
                break;
            }
        }
    }

    private void NaFleetCollapseToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (NaFleetPanelRow == null || NaFleetSplitterRow == null || NativeAutoGridBorder == null) return;
        var collapsed = NaFleetCollapseToggle?.IsChecked == true;
        NativeAutoGridBorder.Visibility = collapsed ? Visibility.Collapsed : Visibility.Visible;
        if (NaFleetSplitter != null) NaFleetSplitter.Visibility = collapsed ? Visibility.Collapsed : Visibility.Visible;
        NaFleetPanelRow.Height = collapsed ? GridLength.Auto : new GridLength(210);
        NaFleetPanelRow.MinHeight = collapsed ? 0 : 120;
        NaFleetSplitterRow.Height = collapsed ? new GridLength(0) : new GridLength(6);
        if (NaFleetCollapseToggle != null) NaFleetCollapseToggle.Content = collapsed ? "▾ 展開角色表" : "▴ 收合角色表";
    }

    private void NaRowLoadBtn_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.DataContext is not NativeAutoRowVm row) return;
        if (!row.HasReported)
        {
            ShowToast($"⚠ 「{row.CleanCharName}」尚未回報內建 AUTO 參數（請先進入遊戲並更新腳本）", 4);
            return;
        }
        EnsureNativeAutoTabEditorInitialized();
        if (NativeAutoTabEditor.LoadFromCharacterTabId(row.TabId, forceLoad: true))
            ShowToast($"📥 已從「{row.CleanCharName}」讀取現有內建 AUTO 設置到下方編輯器", 3.5);
    }

    private async void NaRowApplySingleBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(async () =>
    {
        if (sender is not Button btn || btn.DataContext is not NativeAutoRowVm row) return;
        EnsureNativeAutoTabEditorInitialized();
        var (ok, errs, _) = NativeAutoTabEditor.ValidateCurrent();
        if (!ok)
        {
            ShowToast("⛔ " + errs[0], 4);
            return;
        }
        var patch = NativeAutoTabEditor.ReadPatchDictionary();
        await ApplyNativeAutoPatchCoreAsync(patch, staggerMs: 0, alsoStartGameAuto: false, scopedOverride: new List<CharacterTelemetry> { row.Raw }, persistAsActive: false);
    }, "單角色套用內建 AUTO");

    private void NaOpenPopoutBtn_Click(object sender, RoutedEventArgs e)
    {
        if (NativeAutoTabEditor != null)
            _savedGroupNativeAutoPatch = NativeAutoTabEditor.ReadPatchDictionary();
        OpenGroupAutoSettingsDialog(null);
    }
}
