// dotnet run --project tests/RosterSort
// Link the production telemetry and sort code. No app window or service is started.
namespace EdisonMonitor;

public partial class MainWindow
{
    private readonly HashSet<string> _checkedKeys = new(StringComparer.Ordinal);
    private readonly HashSet<string> _lastOpAbnormalKeys = new(StringComparer.Ordinal);
    private static string KeyOf(CharacterTelemetry c) => string.IsNullOrEmpty(c.CharKey) ? c.TabId : c.CharKey;
    private static bool IsCharDupWarn(CharacterTelemetry c) =>
        c.DevDupWarn || c.IpDupWarn || c.DevDupCount > 3 || c.IpDupCount > 3;

    [STAThread]
    public static void Main() => new MainWindow().RunChecks();

    private static CharacterTelemetry Row(string key, string? name = null) =>
        new() { CharKey = key, CharName = name ?? key, InWorld = true, Online = true };

    private void RunChecks()
    {
        int count = 0;
        void Check(List<CharacterTelemetry> rows, int mode, string normal, string reverse)
        {
            var original = rows.ToArray();
            foreach (bool reversed in new[] { false, true })
            {
                var sorted = SortRoster(rows, mode, reversed);
                var actual = string.Concat(sorted.Select(KeyOf));
                var expected = reversed ? reverse : normal;
                if (actual != expected || !rows.SequenceEqual(original))
                    throw new Exception($"mode {mode}, reversed={reversed}, expected {expected}, actual {actual}");
                count++;
            }
        }

        var a = Row("a","角色10");
        var b = Row("b","角色2");
        var c = Row("c","");
        List<CharacterTelemetry> fleet = [c,a,b];
        a.Gold10m = a.Exp10m = 10;
        b.Gold10m = b.Exp10m = 20;
        a.Gold = 9_007_199_254_740_993;
        b.Gold = 9_007_199_254_740_992;
        a.GoldNet10m = -1;
        b.GoldNet10m = 5;
        a.Level = b.Level = 8;
        a.ExpPct = 20;
        b.ExpPct = 30;
        a.HpPct = a.MpPct = 90;
        b.HpPct = b.MpPct = 0;
        a.WeightPct = 90.2;
        b.WeightPct = 93;
        c.WeightPct = double.NaN;
        b.RemoteNodeLabel = "主機10";
        c.RemoteNodeId = "主機2";
        a.UpdatedAt = 1200;
        b.UpdatedAt = 2200;
        a.MapName = "地圖10";
        b.MapName = "地圖2";
        a.CharSpot = new() { Assigned=true, Enabled=true, Stage="recovering", Distance=5, SpotName="據點10" };
        b.CharSpot = new() { Assigned=true, Enabled=true, Stage="hunting", Dist=0, SpotLabel="據點2" };
        _checkedKeys.Add("a");
        Check(fleet,0,"cab","bac");
        Check(fleet,1,"bac","cab");
        Check(fleet,2,"abc","bac");
        Check(fleet,3,"bac","cab");
        Check(fleet,4,"bac","abc");
        Check(fleet,5,"bac","abc");
        Check(fleet,6,"acb","bca");
        Check(fleet,7,"bca","acb");
        Check(fleet,8,"acb","bca");
        Check(fleet,9,"bac","cab");
        Check(fleet,10,"abc","bac");
        Check(fleet,11,"bac","abc");
        Check(fleet,12,"bac","abc");
        Check(fleet,13,"bac","abc");
        Check(fleet,14,"bac","abc");
        Check(fleet,15,"bac","abc");
        Check(fleet,16,"abc","bca");
        Check(fleet,17,"bac","abc");
        Check(fleet,18,"bac","abc");

        c.Level = 8; // same level but experience missing
        Check(fleet,4,"bac","abc");
        c.CharSpot = new() { Assigned=true, MapId=3, Distance=1 };
        c.MapId = 7;
        Check(fleet,11,"bac","abc");
        a.MapName = b.MapName = "";
        a.MapId = 10;
        b.MapId = 2;
        Check(fleet,13,"bca","acb");
        Check([Row("c","Hero02"),Row("b","hero2"),Row("a","hero10000000000000000000000")],
            12,"bca","abc");
        var alerts = "abcdefgh".Select(k => Row(k.ToString())).ToList();
        alerts[0].Dead = true;
        alerts[1].Stale = true;
        alerts[2].HpPct = 34;
        alerts[3].CharSpot = a.CharSpot;
        alerts[4].WeightWarn = "over";
        alerts[5].Gold = 20;
        _lastOpAbnormalKeys.Add("g");
        Check(alerts,9,"abcdefgh","hgfedcba");
        alerts[5].Gold = null;
        alerts[5].DevDupCount = 4;
        Check(alerts,9,"abcdefgh","hgfedcba");
        var stages = new[] { "blocked","moving","waiting-task","hunting","paused","stopped","unassigned" };
        var spots = stages.Select((stage,i) =>
        {
            var row = Row(i.ToString());
            row.CharSpot = new() { Assigned=i!=6, Stage=stage };
            return row;
        }).Reverse().ToList();
        Check(spots,10,"0123456","5432106");

        var cloud = Row("a","[☁ SG] 角色2");
        var local = Row("b","角色10");
        var unknown = Row("c","");
        cloud.Hp=29; cloud.MaxHp=100; cloud.Mp=1; cloud.MaxMp=4;
        local.HpPct=50; local.MpPct=80;
        unknown.HpPct=-1; unknown.MpPct=101;
        var mixed = new List<CharacterTelemetry>{local,unknown,cloud};
        Check(mixed,12,"abc","bac");
        Check(mixed,5,"abc","bac");
        Check(mixed,14,"abc","bac");
        Check(mixed,9,"abc","bca");
        cloud.Stale=true;
        cloud.CharSpot=new() { Assigned=true, Enabled=true, Stage="hunting", Distance=0 };
        local.CharSpot=new() { Assigned=true, Enabled=true, Stage="moving", Distance=3 };
        Check(mixed,10,"abc","bac");
        Check(mixed,11,"bac","bac");

        void Expect(bool ok, string message)
        {
            if (!ok) throw new Exception(message);
            count++;
        }
        Expect(Fmt.CompareScriptVersion("7.0.99-gemini","7.0.101-gemini") < 0,"Numerical patch order");
        Expect(Fmt.CompareScriptVersion("V7.1.1","7.0.900-gemini") > 0,"Minor version beats patch");
        Expect(Fmt.CompareScriptVersion("7.0.101-gemini"," 7.0.101 ") == 0,"Equivalent versions");
        Expect(Fmt.CompareScriptVersion("unknown","7.0.101") == null && Fmt.CompareScriptVersion("7.0.1","") == null,
            "Unknown versions are not assumed outdated");
        Expect(!new CharacterTelemetry{BasicOnly=true}.HasRosterAlert,"No alarm for missing basic data");
        var live = Row("r", "[☁ SG] 見習");
        live.Ver="7.0.110-gemini"; live.ControlCapable=true; live.HotUpdateCap=true;
        live.GameAutoOn=true; live.InParty=true; live.SquadRole="off"; live.SquadActive=true;
        live.GroupHuntStage="walking"; live.GroupHuntCmdId="trace-1"; live.PathHuntStage="running";
        live.CharSpot=new(){Assigned=true,Enabled=true,Stage="hunting",StageLabel="守點掛機"};
        live.Hp=25; live.MaxHp=100; live.Mp=2; live.MaxMp=3;
        var vm=new CharacterRowViewModel(live,"7.0.101-gemini");
        Expect(vm.DisplayCharName=="見習" && vm.IsAutoActive && vm.JourneyBadge=="途中", "Live row");
        Expect(!vm.IsOutdatedVer && vm.VersionHint.Contains("較新") && !vm.ReloadBtnToolTip.Contains("升級"),
            "Newer tab never prompts downgrade");
        Expect(vm.IsAlert && vm.HpPct==25 && vm.MpPct==67 && vm.MpText.Contains("67%"),"Missing vital percentages calculated");
        Expect(!vm.SquadCompactLine.Contains("單練") && vm.SquadCompactLine.Contains("遊戲隊伍"),"Native party not labeled solo");
        live.Hp=0; live.HpPct=90;
        vm.Apply(live,"7.0.111");
        Expect(vm.IsAlert && vm.HpPct==0 && vm.StateBadge.Contains("死亡") && !vm.IsAutoActive &&
            !vm.IsPathHuntActive && vm.JourneyBadge=="" && !vm.AutoBadge.Contains("AUTO"),"Zero HP suppresses cached task flags");
        Expect(vm.CharSpotEnabled && !vm.CharSpotStatusBadge.Contains("守點") && !vm.CharSpotTooltip.Contains("守點"),
            "Preserve configured training while suppressing cached status");
        live.Reconnecting=true;
        vm.Apply(live,"7.0.111");
        Expect(vm.StateBadge.Contains("重連") && !vm.IsOutdatedVer && vm.VersionHint.Contains("等待新回報"),
            "Reconnection takes precedence over old zero HP and version");
        live.Hp=80; live.HpPct=null; live.Reconnecting=false; live.Online=false;
        vm.Apply(live,"7.0.111");
        Expect(vm.StateBadge.Contains("離線") && vm.IsAlert && !vm.IsAutoActive && vm.SquadCompactLine=="—" &&
            !vm.ActivityHint.Contains("掛機中"), "Offline cached state is not live");
        live.Online=true; live.InWorld=false;
        vm.Apply(live,"7.0.111");
        Expect(vm.StateBadge.Contains("未進圖") && !vm.IsAutoActive, "Login preserves held tasks without reporting activity");
        live.InWorld=true; live.CharSpot=null;
        vm.Apply(live,"7.0.111");
        Expect(vm.IsAutoActive && !vm.IsAlert && vm.IsOutdatedVer && vm.JourneyBadge=="途中" &&
            !vm.CharSpotEnabled && vm.CharSpotToggleIcon=="▶", "Normal telemetry restores the row without obsolete spot actions");
        Console.WriteLine($"PASS {count} roster checks across 19 sort modes, version and live status");
    }
}
