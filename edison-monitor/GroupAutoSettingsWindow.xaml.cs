using System.Text.Json;
using System.Windows;
using System.Windows.Input;

namespace EdisonMonitor;

public partial class GroupAutoSettingsWindow : Window
{
    private readonly bool _spotMode;

    public Dictionary<string, object?> CurrentPatch => Editor?.CurrentPatch ?? new Dictionary<string, object?>();
    public bool ClearedSpotAuto => Editor?.ClearedSpotAuto == true;

    public GroupAutoSettingsWindow(
        string scopeText,
        List<CharacterTelemetry> chars,
        List<GroupAutoPresetItem> userPresets,
        Dictionary<string, object?>? initialPatch,
        Func<Dictionary<string, object?>, int, bool, List<CharacterTelemetry>?, Task<string>> applyCallback,
        Func<string, string, Dictionary<string, object?>?, Task<List<GroupAutoPresetItem>?>> presetCallback,
        List<CharacterTelemetry>? targetChars = null,
        string? preselectSourceTabId = null,
        string? spotModeTitle = null)
    {
        InitializeComponent();
        Closing += (_, _) => Editor.MarkClosing();
        _spotMode = !string.IsNullOrWhiteSpace(spotModeTitle);
        ScopeText.Text = scopeText;

        if (_spotMode)
        {
            Title = $"🎯 練功點專屬 AUTO 設置 — {spotModeTitle}";
            HeaderTitleText.Text = $"🎯 練功點專屬 AUTO 設置 — {spotModeTitle}";
            HeaderSubtitleText.Text = "（此設定僅綁定到此練功點；角色抵達或切點時自動寫入遊戲內建 AUTO）";
            HeaderBanner.Background = Fmt.BrushOf("#0F2A24");
            HeaderBanner.BorderBrush = Fmt.BrushOf("#2DA88A");
        }

        Editor.Configure(
            mode: _spotMode ? NativeAutoEditorControl.EditorMode.Spot : NativeAutoEditorControl.EditorMode.Dialog,
            scopeText: scopeText,
            chars: chars,
            userPresets: userPresets,
            initialPatch: initialPatch,
            applyCallback: applyCallback,
            presetCallback: presetCallback,
            targetChars: targetChars,
            preselectSourceTabId: preselectSourceTabId,
            scopeTextChangedCallback: txt => ScopeText.Text = txt,
            requestCloseCallback: ok =>
            {
                if (ok)
                {
                    try { DialogResult = true; } catch (InvalidOperationException) { }
                }
                Close();
            });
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
            Editor.TriggerSave();
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.Enter)
        {
            e.Handled = true;
            if (_spotMode) Editor.TriggerSave();
            else Editor.TriggerApply(startGameAuto: false);
        }
    }

    public Dictionary<string, object?> ReadPatchDictionary() => Editor.ReadPatchDictionary();

    public static Dictionary<string, object?>? BuildScenarioPatch(string scenarioKey)
    {
        object? cfg = scenarioKey switch
        {
            "safe_farm" => new
            {
                sections = new[] { "hunt", "escape", "supply", "scroll", "magic", "summon" },
                roamOn = true, roamRange = 20, chase = 0, politeOn = true, wandPull = false, hiLv = false, follow = false, leadHit = false,
                noMobTpOn = false, teleSec = 12, tpWay = 0, homeOn = true, homeHpPct = 30, homeWay = 0, escTpOn = true, escPct = 50, rhomeOn = true, rhomePct = 20, paraEsc = true, lowEffStopOn = false, pvpOn = false, pvpPct = 50, pvpMpPct = 30,
                potOn = true, potionId = -1, hpPct = 75, potFallbackOther = true, pot2On = true, pot2Id = 40012, pot2Pct = 50, greenPotOn = true, greenPot = 40013, bravePotOn = true, bluePotOn = false, bluePot = 40015, wisdomPotOn = false, breathPotOn = false, breathPot = 40032, expPotOn = false, expPot = 0, blessPotOn = false, blessPot = 49904, cureOn = true, cureBy = 1,
                polyOn = true, poly = "__keep__", mummyCureOn = true, cmScrollUseOn = false, cmScrollBuyOn = false, repairOn = true, repairAt = 5, silverArrowBuyOn = true, knifeOn = false, knifeType = 1, darkStone = false, elfStone = true, matNoBuy = false, deathPause = true,
                openMode = "keep", openMpPct = 50, aoeMode = "keep", aoeCount = 3, aoeMpPct = 50, atkMode = "keep", atkMpPct = 50, atkGap = 0, drainHpPct = 0, restMpOn = false, restMpPct = 30, restMpUp = 60, det13 = false, det72 = false, healMode = "keep", healHpPct = 70, hpSkillMode = "keep", hpSkillPct = 60, hpSkillMp = 90, convGap = 0, immuneOn = false, immuneN = 3, magicHelmOn = false,
                summonMode = "keep", dollMode = "keep", petMpPct = 30, petDeathPauseOn = true
            },
            "toi_high" => new
            {
                sections = new[] { "hunt", "escape", "supply", "scroll", "magic", "summon" },
                roamOn = false, roamRange = 20, chase = 0, politeOn = false, wandPull = false, hiLv = true, follow = false, leadHit = false,
                noMobTpOn = true, teleSec = 8, tpWay = 0, homeOn = true, homeHpPct = 40, homeWay = 0, escTpOn = true, escPct = 58, rhomeOn = true, rhomePct = 30, paraEsc = true, lowEffStopOn = false, pvpOn = false, pvpPct = 60, pvpMpPct = 30,
                potOn = true, potionId = -1, hpPct = 82, potFallbackOther = true, pot2On = true, pot2Id = 40012, pot2Pct = 62, greenPotOn = true, greenPot = 40018, bravePotOn = true, bluePotOn = true, bluePot = 40015, wisdomPotOn = true, breathPotOn = false, breathPot = 40032, expPotOn = false, expPot = 0, blessPotOn = false, blessPot = 49904, cureOn = true, cureBy = 1,
                polyOn = true, poly = "__keep__", mummyCureOn = true, cmScrollUseOn = true, cmScrollBuyOn = true, repairOn = true, repairAt = 4, silverArrowBuyOn = true, knifeOn = false, knifeType = 2, darkStone = true, elfStone = true, matNoBuy = false, deathPause = true,
                openMode = "keep", openMpPct = 50, aoeMode = "keep", aoeCount = 3, aoeMpPct = 50, atkMode = "keep", atkMpPct = 45, atkGap = 0, drainHpPct = 50, restMpOn = false, restMpPct = 25, restMpUp = 65, det13 = false, det72 = false, healMode = "keep", healHpPct = 75, hpSkillMode = "keep", hpSkillPct = 70, hpSkillMp = 85, convGap = 0, immuneOn = true, immuneN = 2, magicHelmOn = false,
                summonMode = "keep", dollMode = "keep", petMpPct = 30, petDeathPauseOn = true
            },
            "stand_focus" => new
            {
                sections = new[] { "hunt", "escape", "supply" },
                roamOn = true, roamRange = 0, chase = 1, politeOn = true, wandPull = false, hiLv = false, follow = false, leadHit = false,
                noMobTpOn = false, teleSec = 15, tpWay = 0, homeOn = true, homeHpPct = 30, homeWay = 0, escTpOn = true, escPct = 50, rhomeOn = false, rhomePct = 15, paraEsc = true, lowEffStopOn = false, pvpOn = false, pvpPct = 50, pvpMpPct = 30,
                potOn = true, potionId = -1, hpPct = 75, potFallbackOther = true, pot2On = false, pot2Id = -1, pot2Pct = 50, greenPotOn = true, greenPot = 40013, bravePotOn = true, bluePotOn = false, bluePot = 40015, wisdomPotOn = false, breathPotOn = false, breathPot = 40032, expPotOn = false, expPot = 0, blessPotOn = false, blessPot = 49904, cureOn = true, cureBy = 1
            },
            "speed_clear" => new
            {
                sections = new[] { "hunt", "escape", "supply", "scroll", "magic" },
                roamOn = false, roamRange = 20, chase = 0, politeOn = false, wandPull = false, hiLv = false, follow = false, leadHit = false,
                noMobTpOn = true, teleSec = 6, tpWay = 0, homeOn = true, homeHpPct = 28, homeWay = 0, escTpOn = true, escPct = 48, rhomeOn = false, rhomePct = 15, paraEsc = true, lowEffStopOn = false, pvpOn = false, pvpPct = 50, pvpMpPct = 30,
                potOn = true, potionId = -1, hpPct = 78, potFallbackOther = true, pot2On = true, pot2Id = 40012, pot2Pct = 52, greenPotOn = true, greenPot = 40018, bravePotOn = true, bluePotOn = true, bluePot = 40015, wisdomPotOn = false, breathPotOn = false, breathPot = 40032, expPotOn = false, expPot = 0, blessPotOn = false, blessPot = 49904, cureOn = true, cureBy = 1,
                polyOn = true, poly = "__keep__", mummyCureOn = true, cmScrollUseOn = false, cmScrollBuyOn = false, repairOn = true, repairAt = 5, silverArrowBuyOn = true, knifeOn = false, knifeType = 1, darkStone = true, elfStone = true, matNoBuy = false, deathPause = true,
                openMode = "keep", openMpPct = 40, aoeMode = "keep", aoeCount = 2, aoeMpPct = 40, atkMode = "keep", atkMpPct = 40, atkGap = 0, drainHpPct = 0, restMpOn = false, restMpPct = 20, restMpUp = 50, det13 = false, det72 = false, healMode = "keep", healHpPct = 65, hpSkillMode = "keep", hpSkillPct = 60, hpSkillMp = 85, convGap = 0, immuneOn = false, immuneN = 3, magicHelmOn = false
            },
            "eco_farm" => new
            {
                sections = new[] { "hunt", "escape", "supply", "magic" },
                roamOn = true, roamRange = 18, chase = 0, politeOn = true, wandPull = false, hiLv = false, follow = false, leadHit = false,
                noMobTpOn = false, teleSec = 15, tpWay = 0, homeOn = true, homeHpPct = 28, homeWay = 0, escTpOn = true, escPct = 45, rhomeOn = true, rhomePct = 18, paraEsc = true, lowEffStopOn = false, pvpOn = false, pvpPct = 50, pvpMpPct = 30,
                potOn = true, potionId = -1, hpPct = 65, potFallbackOther = true, pot2On = false, pot2Id = -1, pot2Pct = 40, greenPotOn = true, greenPot = 40013, bravePotOn = false, bluePotOn = false, bluePot = 40015, wisdomPotOn = false, breathPotOn = false, breathPot = 40032, expPotOn = false, expPot = 0, blessPotOn = false, blessPot = 49904, cureOn = true, cureBy = 1,
                openMode = "keep", openMpPct = 65, aoeMode = "keep", aoeCount = 4, aoeMpPct = 65, atkMode = "keep", atkMpPct = 65, atkGap = 0, drainHpPct = 0, restMpOn = true, restMpPct = 25, restMpUp = 65, det13 = false, det72 = false, healMode = "keep", healHpPct = 70, hpSkillMode = "keep", hpSkillPct = 60, hpSkillMp = 90, convGap = 0, immuneOn = false, immuneN = 3, magicHelmOn = false
            },
            "pvp_guard" => new
            {
                sections = new[] { "hunt", "escape", "supply", "scroll" },
                roamOn = true, roamRange = 16, chase = 0, politeOn = false, wandPull = false, hiLv = false, follow = false, leadHit = false,
                noMobTpOn = false, teleSec = 12, tpWay = 0, homeOn = true, homeHpPct = 38, homeWay = 0, escTpOn = true, escPct = 55, rhomeOn = true, rhomePct = 25, paraEsc = true, lowEffStopOn = false, pvpOn = true, pvpPct = 55, pvpMpPct = 30,
                potOn = true, potionId = -1, hpPct = 82, potFallbackOther = true, pot2On = true, pot2Id = 40012, pot2Pct = 60, greenPotOn = true, greenPot = 40018, bravePotOn = true, bluePotOn = true, bluePot = 40015, wisdomPotOn = false, breathPotOn = false, breathPot = 40032, expPotOn = false, expPot = 0, blessPotOn = false, blessPot = 49904, cureOn = true, cureBy = 1,
                polyOn = true, poly = "__keep__", mummyCureOn = true, cmScrollUseOn = true, cmScrollBuyOn = true, repairOn = true, repairAt = 4, silverArrowBuyOn = true, knifeOn = false, knifeType = 2, darkStone = true, elfStone = true, matNoBuy = false, deathPause = true
            },
            _ => null
        };
        if (cfg == null) return null;
        return JsonSerializer.Deserialize<Dictionary<string, object?>>(JsonSerializer.Serialize(cfg));
    }

    public static JsonElement? ToJsonElement(Dictionary<string, object?>? patch)
    {
        if (patch == null || patch.Count == 0) return null;
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(patch));
        return doc.RootElement.Clone();
    }

    public static Dictionary<string, object?>? FromJsonElement(JsonElement? el)
    {
        if (!el.HasValue || el.Value.ValueKind != JsonValueKind.Object) return null;
        return JsonSerializer.Deserialize<Dictionary<string, object?>>(el.Value.GetRawText());
    }

    public static List<(string Label, string Bg, string Fg)> BuildPatchBadges(JsonElement? cfg)
    {
        var badges = new List<(string, string, string)>();
        if (!cfg.HasValue || cfg.Value.ValueKind != JsonValueKind.Object) return badges;
        var root = cfg.Value;
        var secs = new HashSet<string>(StringComparer.Ordinal);
        if (root.TryGetProperty("sections", out var secEl) && secEl.ValueKind == JsonValueKind.Array)
            foreach (var s in secEl.EnumerateArray()) if (s.ValueKind == JsonValueKind.String) secs.Add(s.GetString() ?? "");
        bool HasSec(string s) => secs.Count == 0 || secs.Contains(s);
        bool Bool(string k) => root.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.True;
        int? Int(string k) => root.TryGetProperty(k, out var v) && v.TryGetInt32(out var n) ? n : null;
        string Str(string k) => root.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? (v.GetString() ?? "") : "";

        if (secs.Count > 0) badges.Add(($"⚙ {secs.Count}區", "#13424E", "#9EFBF0"));
        if (HasSec("hunt"))
        {
            if (Bool("roamOn"))
            {
                var r = Int("roamRange") ?? 0;
                badges.Add((r == 0 ? "📍原地0格" : $"🧭巡{r}格", "#152B47", "#93C5FD"));
            }
            if (Bool("politeOn")) badges.Add(("🤝禮貌", "#152B47", "#A5F3FC"));
            if (Bool("hiLv")) badges.Add(("🔥高階怪", "#3B2214", "#FDBA74"));
        }
        if (HasSec("escape"))
        {
            if (Bool("noMobTpOn")) badges.Add(($"🌀無怪瞬{Int("teleSec") ?? 10}s", "#261E4A", "#C4B5FD"));
            if (Bool("homeOn") && Int("homeHpPct") is int hh) badges.Add(($"🏠回≤{hh}%", "#3B1824", "#FDA4AF"));
            if (Bool("escTpOn") && Int("escPct") is int ep) badges.Add(($"⚡瞬≤{ep}%", "#3A2C0E", "#FDE68A"));
            if (Bool("pvpOn")) badges.Add(("⚔PVP反擊", "#471828", "#FCA5A5"));
        }
        if (HasSec("supply"))
        {
            if (Bool("potOn") && Int("hpPct") is int hp) badges.Add(($"🧪紅≤{hp}%", "#13362B", "#6EE7B7"));
            if (Bool("pot2On") && Int("pot2Pct") is int hp2) badges.Add(($"💊副≤{hp2}%", "#143838", "#5EEAD4"));
            if (Bool("bluePotOn")) badges.Add(("💧藍水", "#11284A", "#7DD3FC"));
            if (Bool("wisdomPotOn")) badges.Add(("🔮慎水", "#231B45", "#D8B4FE"));
        }
        if (HasSec("scroll"))
        {
            if (Bool("polyOn"))
            {
                var poly = Str("poly").Trim();
                badges.Add((poly == "__keep__" ? "🎭變卷(原)" : (string.IsNullOrEmpty(poly) ? "🎭變卷(隨機)" : $"🎭{poly}"), "#221C40", "#DDD6FE"));
            }
        }
        if (HasSec("magic"))
        {
            var bm = Str("buffsMode");
            if (bm == "all") badges.Add(("✨全Buff", "#2B1B4A", "#E9D5FF"));
            else if (bm == "set" && root.TryGetProperty("buffIds", out var bi) && bi.ValueKind == JsonValueKind.Array && bi.GetArrayLength() > 0)
                badges.Add(($"✨Buff×{bi.GetArrayLength()}", "#2B1B4A", "#E9D5FF"));
            if (Bool("restMpOn")) badges.Add(("🧘靜坐回魔", "#14293D", "#93C5FD"));
            if (Bool("immuneOn")) badges.Add(($"🛡聖界≥{Int("immuneN") ?? 3}", "#1D284D", "#C7D2FE"));
            if (Bool("dodgeOn")) badges.Add(($"🌑暗閃≥{Int("dodgeN") ?? 3}", "#2A1B42", "#D8B4FE"));
        }
        if (HasSec("summon"))
        {
            if (Str("summonMode") == "on") badges.Add(("🐾召喚", "#183328", "#86EFAC"));
            if (Bool("cloneLists")) badges.Add(("📦含賣刪名單", "#3A2C0E", "#FDE68A"));
        }
        return badges;
    }

    public static string SummarizePatch(JsonElement? cfg) =>
        string.Join(" · ", BuildPatchBadges(cfg).Select(b => b.Label));

    public static Dictionary<string, object?>? ExtractPatchFromCharLive(CharacterTelemetry ch, bool includeFullRollback = false)
    {
        if (!ch.NativeAuto.HasValue || ch.NativeAuto.Value.ValueKind != JsonValueKind.Object) return null;
        var dict = JsonSerializer.Deserialize<Dictionary<string, object?>>(ch.NativeAuto.Value.GetRawText());
        if (dict == null) return null;
        var secs = new List<string> { "hunt", "escape", "supply", "scroll", "magic", "summon" };
        if (includeFullRollback)
        {
            secs.Add("clone");
            dict["cloneSkills"] = dict.ContainsKey("rawSkills");
            dict["cloneBuffs"] = dict.ContainsKey("rawBuffs");
            dict["cloneLists"] = dict.ContainsKey("rawLists");
            dict["cloneSameClassOnly"] = false;
            if (ch.NativeAuto.Value.TryGetProperty("rawBuffs", out var rb) && rb.ValueKind == JsonValueKind.Array)
            {
                var ids = rb.EnumerateArray()
                    .Where(x => x.ValueKind == JsonValueKind.Number && x.TryGetInt32(out var n) && n > 0)
                    .Select(x => x.GetInt32())
                    .ToList();
                dict["buffsMode"] = ids.Count > 0 ? "set" : "clear";
                dict["buffIds"] = ids;
            }
        }
        dict["sections"] = secs.ToArray();
        dict.Remove("startGameAuto");
        return dict;
    }
}
