using EdisonMonitor;
using System.Reflection;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;

internal static class Program
{
    // Measure the real WPF controls, without showing the window, connecting to
    // the sync service or reading/writing the operator's local preferences.
    [STAThread]
    public static void Main()
    {
        var app = new App();
        app.InitializeComponent();
        var win = new MainWindow();
        const BindingFlags flags = BindingFlags.Instance | BindingFlags.NonPublic;
        void Set(string name, object value) => typeof(MainWindow).GetField(name, flags).SetValue(win, value);
        object Run(string name, params object[] args) => typeof(MainWindow).GetMethod(name, flags).Invoke(win, args);
        T Field<T>(string name) => (T)win.FindName(name);
        void Assert(bool ok, string message)
        {
            if (!ok) throw new Exception(message);
            Console.WriteLine("PASS  " + message);
        }
        void Layout(int width, int height)
        {
            // DataGrid recalculates star widths after the first measure pass.
            var el = (FrameworkElement)win.Content;
            for (int pass = 0; pass < 3; pass++)
            {
                win.Dispatcher.Invoke(() => {}, DispatcherPriority.ContextIdle);
                el.Measure(new Size(width, height));
                el.Arrange(new Rect(0, 0, width, height));
                el.UpdateLayout();
            }
        }

        var version = typeof(MainWindow).Assembly.GetName().Version.ToString(3);
        Assert(Field<TextBlock>("FooterRightText").Text.Contains($"v{version} ·"), $"Desktop footer shows v{version}");
        var labels=new[]{"霜嶺 2","霜嶺 10","星野","星河","清風","星野旅人與山谷的長名稱","月影","小雪","望海","松間","山嵐","遠山"};
        var list=labels.Select((name,i)=>new CharacterTelemetry{
            CharName=name,CharKey="demo"+i,TabId="sample"+i,Server="s2",Online=true,InWorld=true,
            ClassName=new[]{"騎士","妖精","法師"}[i%3],Level=72+i,GameAutoOn=i%4==2,Ver="7.0.349",
            MapId=102,MapName="傲慢之塔 2 樓", X=32727+i,Y=32877,Hp=900-i*55,MaxHp=1000,HpPct=90-i*5,
            Mp=150+i*10,MaxMp=400,MpPct=38+i*3,ExpPct=12.35+i,Gold10m=23678-100*i,
            Exp10m=68474+i*100,GoldPerHour=142068-i*600,GoldNet10m=16430-i*3000,Gold=568244-i*1000,
            WeightPct=35+i,SquadRole=i%3==0?"leader":"member",SquadChannel=1+i/3,
            CharSpot=new(){Assigned=true,Enabled=i%4!=3, RunState=i%4==3?"paused":"running",
                Stage=new[]{"recovering","moving","hunting","paused"}[i%4],
                StageLabel=new[]{"重新尋路","前往練功點","守點掛機","已暫停練功"}[i%4],
                SpotName="北側大廳",SpotLabel=new[]{"北側大廳","迴廊入口","南側階梯"}[i%3],
                RecoveryAttempts=i%4==0?1:0,NextRetryInMs=i%4==0?3500:0,Distance=i%4==2?1:12+i}
        }).ToList();
        Set("_latestChars",list);
        Run("SetTacTab","spot"); Run("SyncCharSpotsUi");
        var combo=Field<ComboBox>("SortCombo");
        var view=Field<ComboBox>("RosterLayout");
        var grid=Field<DataGrid>("CharGrid");
        combo.SelectedIndex=12;
        Assert(grid.Items.Count==12 && combo.Items.Count==19,"Roster sort mode count");
        var a=(CharacterRowViewModel)grid.Items[3];
        grid.SelectedItem=a;
        a.IsChecked=true;
        Run("SortDirectionBtn_Click",combo,new RoutedEventArgs());
        Assert(ReferenceEquals(a,grid.SelectedItem)&&a.IsChecked,"Selected and checked row retained");
        combo.SelectedIndex=16;
        Assert(ReferenceEquals(a,grid.Items[0]),"Checked role first");
        combo.SelectedIndex=9;
        Layout(1440,900);
        Assert(grid.Columns.Count(x=>x.Visibility==Visibility.Visible)==8,"Overview");
        Assert(grid.FrozenColumnCount==2,"Frozen identity");
        view.SelectedIndex=1;
        combo.SelectedIndex=11;
        Field<System.Windows.Controls.Primitives.ToggleButton>("CompactGridToggle").IsChecked=true;
        Layout(1144,680);
        Assert(grid.Columns.Count(x=>x.Visibility==Visibility.Visible)==6,"Training layout");
        Assert(grid.Columns.Where(c => c.Visibility == Visibility.Visible).Sum(c => c.ActualWidth) <= grid.ActualWidth, "No horizontal overflow in training layout");
        view.SelectedIndex=2;
        Assert(grid.Columns.Count(x=>x.Visibility==Visibility.Visible)==6,"Profit layout");
        view.SelectedIndex=3;
        Assert(grid.Columns.All(x=>x.Visibility==Visibility.Visible),"Full layout");
        var args=new DataGridSortingEventArgs(grid.Columns[1]);
        Run("CharGrid_Sorting",grid,args);
        Assert(args.Handled && combo.SelectedIndex==12,"Header sort");
        Run("CharGrid_Sorting",grid,args);
        Assert(grid.Columns[1].SortDirection==System.ComponentModel.ListSortDirection.Descending,"Header sort reversed");
        view.SelectedIndex=0;
        combo.SelectedIndex=5;
        Layout(1440,900);
        var scroll=(ScrollViewer)Run("RosterScroll");
        Assert(scroll!=null,"Scroll viewer accessible");
        scroll.ScrollToVerticalOffset(3);
        Layout(1440,900);
        var first=(CharacterRowViewModel)grid.Items[(int)scroll.VerticalOffset];
        list[0].HpPct=9;
        Run("RefreshGridView");
        Layout(1440,900);
        Assert(ReferenceEquals(first,grid.Items[(int)scroll.VerticalOffset]),"Viewport anchor survives new telemetry");
        combo.SelectedIndex=12;
        Layout(1440,900);
        Assert(scroll.VerticalOffset==0,"Explicit sort returns to top");
        Assert(ReferenceEquals(a,grid.SelectedItem)&&a.IsChecked,"Retained selection across filtered layouts");
        foreach(var t in list) t.ControlCapable=true;
        a.Raw.PkEnabled=true;
        Assert(((string[])Run("ResolvePaceTabs")).Length==0,"Excluded checked role cannot widen sync to the fleet");
        a.Raw.PkEnabled=false;
        Assert(((string[])Run("ResolvePaceTabs")).SequenceEqual(new[]{a.Raw.TabId}),"Pace sync is limited to checked tabs");
        var evt = new CharacterTelemetry {
            Online=true,InWorld=true,ControlCapable=true,HotUpdateCap=true,Ver="7.0.363-gemini",
            SquadHumanProfile="natural", GroupHuntOutcome="cancelled", GroupHuntCmdId="test-trip",
            GroupHuntReason="主控台停止群體掛機移動", GameAutoOn=true, LastHotUpdateAt=1798355558151L
        };
        var row = new CharacterRowViewModel(evt,evt.Ver);
        Assert(row.PaceLabel=="自然" && row.JourneyBadge=="取消" && row.ActivityHint.Contains("上次行程")
            && row.JourneyHint.Contains(evt.GroupHuntReason) && row.JourneyHint.Contains(evt.GroupHuntCmdId),
            "Past cancellation and current pace shown separately");
        Assert(row.VersionHint.Contains("版本一致") && row.VersionHint.Contains("最近熱更新"),"Show actual update status");
        evt.GroupHuntCmdId="";
        evt.Stale=true;
        row.Apply(evt,evt.Ver);
        Assert(row.JourneyVisibility==Visibility.Collapsed && !row.ActivityHint.Contains("test-trip") &&
            row.VersionHint.Contains("等待新回報"), "No obsolete journey link or live version on stale row");
        var hp = new MonitorHumanProfileState {Profile="off",Policy=new MonitorHumanPolicy {
            HumanCombatOn=false, HumanAutoBreakOn=false, HumanizeAutoLoops=false, HumanFormationOn=false,
            HumanPostKillJitterOn=false, HumanThresholdDriftOn=false, AutoSyncClients=false }};
        var pace = new HumanSettingsWindow(hp,(profile,policy,sync)=>throw new Exception("Unexpected save"),()=>Task.FromResult(true));
        hp.OnlineCount=2;
        hp.SyncedCount=1;
        Run("SyncHumanHealthBadgeUi",hp);
        Assert(Field<TextBlock>("HumanHealthText").Text.Contains("同步 1/2") &&
            Field<Border>("HumanHealthBadge").ToolTip.ToString().Contains("1 隻待回報"),
            "Missing response never reported as full sync");
        ((Button)pace.FindName("CoordinatedPreset")).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        pace.ApplyState(hp,false);
        var draft = (MonitorHumanPolicy)typeof(HumanSettingsWindow).GetMethod("CollectPolicy",flags).Invoke(pace,null);
        Assert(draft.HumanCombatOn && draft.HumanAutoBreakOn && draft.HumanizeAutoLoops && draft.HumanFormationOn
            && draft.HumanPostKillJitterOn && !draft.HumanThresholdDriftOn && !draft.AutoSyncClients && !hp.Policy.HumanCombatOn,
            "Live refresh keeps unsaved preset, sync and safety preferences");
        OperationChecks.Run(win,Assert);
        ConnectionChecks.Run(win,Assert);
        Assert(!win.IsLoaded,"Offline test never opens the live window");
    }
}



