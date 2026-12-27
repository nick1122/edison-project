using EdisonMonitor;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Text.Json;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;

internal static class OperationChecks
{
    private sealed class Handler(Func<int, HttpResponseMessage> response) : HttpMessageHandler
    {
        public int Calls;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token) =>
            Task.FromResult(response(++Calls));
    }

    public static void Run(MainWindow win, Action<bool,string> verify)
    {
        const BindingFlags flags = BindingFlags.Instance | BindingFlags.NonPublic;
        object Call(string name, params object[] args) => typeof(MainWindow).GetMethod(name, flags).Invoke(win, args);
        T Read<T>(string name) => (T)typeof(MainWindow).GetField(name, flags).GetValue(win);
        void Write(string name, object value) => typeof(MainWindow).GetField(name, flags).SetValue(win,value);
        var inbox = Read<object>("_inbox");
        bool Offer(MonitorSnapshot s) => (bool)inbox.GetType().GetMethod("Offer").Invoke(inbox,new object[]{s});
        MonitorSnapshot Take() => (MonitorSnapshot)inbox.GetType().GetMethod("Take").Invoke(inbox,null);
        static CharacterTelemetry Role(string id="a",string tab="tab") => new(){
            Online=true, InWorld=true, CharKey=id, CharName="角色"+id, TabId=tab, ControlCapable=true,
            HotUpdateCap=true, TabTitle="[S2] 角色"+id, Hp=900, MaxHp=1000, GameAutoOn=true
        };
        var initial=Role();
        initial.NativeAuto=JsonSerializer.SerializeToElement(new {mode="first"});
        initial.BagInv=new CharacterBagInv();
        initial.AutoLootItems=new(){new AutoLootItemDto()};
        var catalog=new BagCatalogState();
        var first=new MonitorSnapshot{Now=10,Characters=new(){initial},BagCatalog=catalog};
        var change=Role();
        change.OmitMask=10;
        change.BagInv=new CharacterBagInv();
        var newest=Role();
        newest.OmitMask=11;
        Offer(first);
        Offer(new MonitorSnapshot{Now=11,Delta=true,Characters=new(){ change }});
        Offer(new MonitorSnapshot{Now=12,Delta=true,Characters=new(){ newest }});
        verify(!Offer(first),"Out-of-order response rejected before it can replace a pending frame");
        var applied=Take();
        verify(applied.Now==12 && Take()==null,"Render queue keeps only the newest snapshot");
        verify(ReferenceEquals(applied.BagCatalog,catalog) && ReferenceEquals(newest.BagInv,change.BagInv) &&
            newest.NativeAuto.HasValue && ReferenceEquals(newest.AutoLootItems,initial.AutoLootItems),
            "Skipped repaint preserves all intermediate inventory, loot and AUTO changes");
        var swapped=Role("b");
        swapped.OmitMask=11;
        Offer(new MonitorSnapshot{Now=13,Delta=true,Characters=new(){swapped}});
        verify(swapped.BagInv==null && !swapped.NativeAuto.HasValue && swapped.AutoLootItems==null,
            "Same tab with a different role cannot inherit the other inventory");
        Offer(new MonitorSnapshot{Now=14,Characters=new(){initial}});
        var absent=Role();
        absent.OmitMask=11;
        Offer(new MonitorSnapshot{Now=15,Characters=new()});
        Offer(new MonitorSnapshot{Now=16,Characters=new(){absent},Delta=true});
        verify(Take().BagCatalog==null && absent.BagInv==null,"Fresh full frame and empty roster invalidate old caches");
        verify(!Offer(new MonitorSnapshot{Now=17}) && Take()==null,"Missing roster is not treated as an empty roster");

        var list=new List<CharacterTelemetry>{Role(),Role("b","another")};
        Write("_latestChars",list);
        var checks=Read<HashSet<string>>("_checkedKeys");
        var only=(ToggleButton)win.FindName("OnlyCheckedToggle");
        checks.Clear();
        only.IsChecked=false;
        bool Resolve(out object ids)
        {
            var args=new object[4];
            var ok=(bool)Call("ResolveBulkTargets",args);
            ids=args[0];
            return ok;
        }
        verify(Resolve(out var all) && (string)all=="all","Explicit unrestricted scope retained");
        checks.Add("gone");
        verify(!Resolve(out var blocked) && ((string[])blocked).Length==0,"Lost checked role blocks bulk dispatch");
        Call("UpdateSelectionScopeUi");
        verify(((TextBlock)win.FindName("SelectionScopeText")).Text.Contains("失效"),"Missing checked role shown on scope badge");
        checks.Add("b");
        verify(Resolve(out var partial) && ((string[])partial).SequenceEqual(new[]{"another"}),"Only remaining checked target is included");
        var retryArgs=new object[]{null,null};
        verify((bool)Call("ResolveRetryTabs",retryArgs) && ((string[])retryArgs[1]).SequenceEqual(new[]{"another"}),
            "Follow and move retries inherit the exact checked scope");
        verify(!(bool)Call("ResolveRetryTabs",Array.Empty<string>(),null),"Empty explicit retry never falls back to all");
        checks.Clear();
        only.IsChecked=true;
        verify(!Resolve(out _),"Only-checked toggle blocks empty requests");
        only.IsChecked=false;
        Write("_accountFilter",new AccountFilterConfig{Enabled=true});
        verify(Resolve(out var filtered) && ((string[])filtered).Length==2,"Visible-account scope is frozen to explicit tabs");
        Write("_lastRosterTick",Environment.TickCount64-31000);
        verify(!Resolve(out _),"Expired roster blocks new group requests");
        Write("_lastRosterTick",Environment.TickCount64);
        Write("_bagScopeTag","char:gone");
        Call("SyncBagScopeCombo");
        verify(((List<CharacterTelemetry>)Call("GetBagScopeCharacters")).Count==0 && Read<string>("_bagScopeTag")=="char:gone",
            "Offline bag selection cannot widen to all accounts");
        Write("_lootScopeKey","char:gone");
        Call("SyncLootScopeCombo");
        verify(((List<CharacterTelemetry>)Call("GetLootScopedChars")).Count==0,"Offline loot selection stays empty");
        verify(!(bool)Call("TargetsStillMatch",new List<CharacterTelemetry>{Role("replacement")}),
            "Revalidate identity when a confirmation dialog returns");
        var b=list[1];
        verify((bool)Call("CanQueueHotUpdate",b,true),"Current role can receive update");
        Read<Dictionary<string,long>>("_hotUpdatePending")[b.TabId]=Environment.TickCount64+30000;
        verify(!(bool)Call("CanQueueHotUpdate",b,true),"Do not redispatch to an updating tab");
        var methods=BindingFlags.Static|BindingFlags.NonPublic;
        object Static(string name,params object[] args)=>typeof(MainWindow).GetMethod(name,methods).Invoke(null,args);
        bool Retry(string status, string code, bool retryable, bool pk=false) =>
            (bool)Static("IsMoveRetryCandidate",new MonitorMoveAllMemberItem { Status=status, Code=code, Retryable=retryable }, pk);
        verify(!Retry("queued","",true) && !Retry("moving","",false),"Normal travel and queued roles are not batch retries");
        verify(Retry("moving","",true) && Retry("failed","stuck",true),"Stalled or explicitly retryable failures can be selected");
        verify(!Retry("failed","cancelled",true) && !Retry("failed","offline",true),"Do not restart cancelled or offline trips");
        verify(!Retry("failed","pk-skipped",true) && Retry("skipped","pk-skipped",false,true)
            && !Retry("failed","stuck",true,true),"Forced PK retry is confined to skipped PK rows");
        var a=list[0];
        a.PkEnabled=true;
        verify(!(bool)Static("IsReadyForAuto",a,true) && (bool)Static("IsReadyForAuto",a,false),"AUTO start respects skip-PK preference");
        a.PkEnabled=false;
        a.Reconnecting=true;
        verify(!(bool)Static("IsReadyForAuto",a,false) && !(bool)Static("IsCharOnlineIdle",a),
            "Reconnecting characters are neither ready nor idle");
        a.Reconnecting=false;
        a.Ver="7.0.410";
        verify(!(bool)Static("NeedsVersionUpdate",a,"7.0.365-gemini"),"Do not reload newer clients as outdated");
        var browser=new List<ChromiumTabRow>{new(){IsGameTab=true,TabTitle=a.TabTitle},new(){IsGameTab=true,TabTitle=a.TabTitle+"2"}};
        int Matches()=>((List<ChromiumTabRow>)Static("MatchReloadTabs",new[]{a},browser,list,true)).Count;
        verify(Matches()==1,"Only one exact local game title can be an OS fallback");
        browser.Add(new ChromiumTabRow{IsGameTab=true,TabTitle=a.TabTitle});
        verify(Matches()==0,"Ambiguous browser titles never trigger fallback");
        browser.RemoveAt(2);
        a.PkEnabled=true;
        verify(Matches()==0,"PK state checked again after tab inspection");

        int refreshes=0;
        MonitorControlResult Request(Handler handler)
        {
            using var mock=new HttpClient(handler);
            Func<HttpRequestMessage> make=()=>new HttpRequestMessage(HttpMethod.Post,"http://localhost/unit-test");
            Action refresh=()=>refreshes++;
            return ((Task<MonitorControlResult>)Static("SendControlRequestAsync",mock,make,refresh,CancellationToken.None))
                .GetAwaiter().GetResult();
        }
        var dropped=new Handler(_=>throw new HttpRequestException("simulated lost reply"));
        verify(!Request(dropped).Ok && dropped.Calls==1,"Lost POST reply is never replayed");
        var invalid=new Handler(_=>new(HttpStatusCode.OK){Content=new StringContent("{")});
        verify(!Request(invalid).Ok && invalid.Calls==1,"Malformed reply does not trigger repeat dispatch");
        var auth=new Handler(n=>new(n==1?HttpStatusCode.Unauthorized:HttpStatusCode.OK){
            Content=new StringContent("{\"ok\":true}")});
        verify(Request(auth).Ok && auth.Calls==2 && refreshes==1,"Explicit authentication rejection refreshes credentials once");
        var rejected=new Handler(_=>new(HttpStatusCode.InternalServerError){Content=new StringContent("{\"ok\":true}")});
        verify(!Request(rejected).Ok && rejected.Calls==1,"HTTP failures cannot become successful receipts");
        var dead=Role("c","third");
        dead.Hp=0;
        b.Stale=true;
        Call("ApplySnapshot",new MonitorSnapshot{Now=44,Characters=new(){a,b,dead},AccountFilter=new()});
        var summary=Read<MonitorSummary>("_lastSummary");
        verify(summary.AutoTotalCount==1 && summary.DeadCount==1 && summary.OnlineCount==2,
            "Fleet summary excludes stale and dead AUTO telemetry");
        Call("ApplySnapshot",new MonitorSnapshot{Now=45,Characters=new()});
        verify(Read<List<CharacterTelemetry>>("_latestChars").Count==0 && !Resolve(out _),
            "An empty HTTP response clears previously live dispatch targets");
    }
}
