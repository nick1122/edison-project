using EdisonMonitor;
using System.IO;
using System.Net.WebSockets;
using System.Reflection;
using System.Text;
using System.Windows.Controls;

internal static class ConnectionChecks
{
    // Feed actual WebSocket frames from memory. No listener, local credentials
    // or running sync service are involved.
    private static WebSocket Socket(params string[] messages)
    {
        var stream = new MemoryStream();
        foreach (var message in messages)
        {
            var bytes = Encoding.UTF8.GetBytes(message);
            for (int i = 0; i < bytes.Length; i += 40)
            {
                int count = Math.Min(bytes.Length - i, 40);
                stream.WriteByte((byte)((i == 0 ? 1 : 0) | (i + count == bytes.Length ? 0x80 : 0)));
                stream.WriteByte((byte)count);
                stream.Write(bytes, i, count);
            }
        }
        stream.WriteByte(0x88);
        stream.WriteByte(0);
        stream.Position = 0;
        return WebSocket.CreateFromStream(stream, false, null, Timeout.InfiniteTimeSpan);
    }

    public static void Run(MainWindow win, Action<bool, string> verify)
    {
        const BindingFlags flags = BindingFlags.Instance | BindingFlags.NonPublic;
        T Read<T>(string field) => (T)typeof(MainWindow).GetField(field, flags).GetValue(win);
        void Write(string field, object value) => typeof(MainWindow).GetField(field, flags).SetValue(win, value);
        object Call(string name, params object[] args) => typeof(MainWindow).GetMethod(name, flags).Invoke(win, args);
        var inbox = Read<object>("_inbox");
        object Invoke(string name, params object[] args) => inbox.GetType().GetMethod(name).Invoke(inbox, args);
        long Version() => (long)inbox.GetType().GetProperty("StreamVersion").GetValue(inbox);
        MonitorSnapshot Take() => (MonitorSnapshot)Invoke("Take");
        void Receive(params string[] messages)
        {
            using var ws = Socket(messages);
            using var session = new CancellationTokenSource();
            Write("_ws", ws);
            Write("_wsConnected", false);
            Invoke("BeginStream");
            try { ((Task)Call("ReceiveMonitorFramesAsync", ws, session)).GetAwaiter().GetResult(); }
            finally { session.Cancel(); }
        }

        var before = Version();
        Receive("""{"type":"pong"}""", """{"type":"control-result"}""");
        verify(!Read<bool>("_wsConnected") && before == Version() && Take() == null,
            "Pongs and control events cannot mark a socket ready or renew a roster");
        Receive("""{"type":"snapshot","ok":true,"bootId":"a","now":900,"characters":[{"charKey":"p","tabId":"t","remoteNodeId":"A","bagInv":{}}]}""",
                """{"type":"snapshot","ok":true,"bootId":"a","now":901,"delta":true,"characters":[{"charKey":"p","tabId":"t","remoteNodeId":"B","_omit":1}]}""");
        var late = new MonitorSnapshot { Ok = true, BootId = "old", Now = 9999, Characters = new() };
        verify(!(bool)Invoke("OfferHttp", late, before), "An old HTTP download cannot displace a recovered stream");
        var frame = Take();
        verify(Read<bool>("_wsConnected") && frame.BootId == "a" && frame.Now == 901
            && frame.Characters.Single().BagInv == null, "Fragmented frames preserve node isolation after migration");
        verify(!(bool)Invoke("Offer", new MonitorSnapshot { BootId = "b", Now = 902, Delta = true, Characters = new() }),
            "A new server boot cannot inherit the previous delta baseline");
        var fallback = new MonitorSnapshot { Ok = true, BootId = "b", Now = 10, Characters = new() };
        verify((bool)Invoke("OfferHttp", fallback, Version()) && ReferenceEquals(Take(), fallback),
            "Fallback accepts an authoritative empty roster after server restart and clock rollback");
        bool invalidDelta = false;
        try { Receive("""{"type":"snapshot","ok":true,"bootId":"b","now":11,"delta":true,"characters":[]}"""); }
        catch (InvalidDataException) { invalidDelta = true; }
        verify(invalidDelta && !Read<bool>("_wsConnected") && Take() == null,
            "A new socket needs a full snapshot even if an HTTP baseline was received");
        Receive("""{"type":"snapshot","ok":true,"now":12,"characters":[],"serverStats":{"remoteNodes":[{"id":"r","label":"R","connected":true}]}}""");
        var legacy = Take();
        verify(legacy.Now == 12 && Read<bool>("_wsConnected"), "Legacy full snapshot without bootId still connects");
        Call("ApplySnapshot", legacy);
        var tick = Read<long>("_lastRosterTick");
        Thread.Sleep(25);
        Call("ApplySnapshot", legacy);
        verify(tick == Read<long>("_lastRosterTick"), "Redrawing local filters never renews roster freshness");
        var hosts = (Panel)win.FindName("HostPillsPanel");
        Write("_lastRosterTick", Environment.TickCount64 - 31_000);
        Call("RunHealthWatchdogTick");
        verify(hosts.Children.Count == 2 && hosts.Children.OfType<Border>().All(x => x.ToolTip.ToString().Contains("未收到角色快照")),
            "Expired roster marks local and remote indicators unconfirmed");
        Write("_lastRosterTick", Environment.TickCount64);
        Call("RefreshHostPillsBar", legacy);
        verify(hosts.Children.OfType<Border>().Last().ToolTip.ToString().Contains("在線"),
            "Fresh roster restores host status without a host list change");
        var remotePill = hosts.Children[1];
        for (int i = 1; i <= 100; i++)
        {
            legacy.ServerStats.RemoteNodes[0].LastSnapKb = i;
            Call("RefreshHostPillsBar", legacy);
        }
        verify(ReferenceEquals(remotePill, hosts.Children[1]),
            "Changes in payload size do not rebuild host controls and menus");

        Receive("""{"type":"snapshot","ok":true,"bootId":"v2","now":100,"characters":[{"charKey":"p","tabId":"t1","remoteNodeId":"","bagInv":{"items":[]}}],"customLocations":[{"id":"loc1","name":"測試點"}],"charSpots":{"spots":{"p":{"charKey":"p"}},"plans":[{"id":"pl1","name":"方案1"}],"summary":{"totalOnline":1}}}""",
                """{"type":"snapshot","ok":true,"bootId":"v2","now":101,"delta":true,"characters":[{"charKey":"p","tabId":"t1","remoteNodeId":"","_omit":1}],"charSpots":{"_spotsOmitted":true,"summary":{"totalOnline":1,"huntingCount":1}}}""");
        var v2 = Take();
        verify(v2 != null && v2.Delta && v2.CustomLocations?.Count == 1 && v2.CharSpots?.Spots?.ContainsKey("p") == true
            && v2.CharSpots?.Plans?.Count == 1 && v2.CharSpots?.Summary?.HuntingCount == 1,
            "Delta v2 carries forward omitted locations and static charSpots while updating live summary");
        bool orphanSpotDelta = false;
        try
        {
            Receive("""{"type":"snapshot","ok":true,"bootId":"v2b","now":102,"characters":[]}""",
                    """{"type":"snapshot","ok":true,"bootId":"v2b","now":103,"delta":true,"characters":[],"charSpots":{"_spotsOmitted":true}}""");
        }
        catch (InvalidDataException) { orphanSpotDelta = true; }
        verify(orphanSpotDelta, "Delta v2 rejects _spotsOmitted when no charSpots baseline was received");

        using var old = Socket();
        using var replacement = Socket();
        var gate = Read<SemaphoreSlim>("_wsSendLock");
        Write("_ws", old);
        gate.Wait();
        var queued = (Task<bool>)Call("SendWsJsonAsync", """{"type":"refresh"}""", CancellationToken.None, null);
        Write("_ws", replacement);
        gate.Release();
        verify(!queued.GetAwaiter().GetResult() && replacement.State == WebSocketState.Open,
            "Sender waiting on an old connection cannot write to or abort its successor");
        Write("_ws", null);
        Write("_wsConnected", false);
    }
}
