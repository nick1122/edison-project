using System.Collections.Concurrent;
using System.ComponentModel;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Windows.Media;

namespace EdisonMonitor;

public sealed class FlexibleIntConverter : JsonConverter<int>
{
    public override int Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        return reader.TokenType switch
        {
            JsonTokenType.Number => reader.TryGetInt32(out var iv) ? iv : (int)Math.Round(reader.GetDouble()),
            JsonTokenType.True => 1,
            JsonTokenType.False => 0,
            JsonTokenType.Null => 0,
            JsonTokenType.String => int.TryParse(reader.GetString(), out var sv) ? sv : 0,
            _ => 0
        };
    }

    public override void Write(Utf8JsonWriter writer, int value, JsonSerializerOptions options)
        => writer.WriteNumberValue(value);
}

public sealed class SyncKeyConfig
{
    [JsonPropertyName("token")] public string? Token { get; set; }
    [JsonPropertyName("port")] public int Port { get; set; } = 38945;
}

public sealed class RemoteNodeSummary
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("host")] public string Host { get; set; } = "";
    [JsonPropertyName("connected")] public bool Connected { get; set; }
    [JsonPropertyName("charCount")] public int CharCount { get; set; }
    [JsonPropertyName("serverVersion")] public string ServerVersion { get; set; } = "";
    [JsonPropertyName("lastRxAt")] public long LastRxAt { get; set; }
}

public sealed class MonitorServerStats
{
    [JsonPropertyName("wsSquadTotal")] public int WsSquadTotal { get; set; }
    [JsonPropertyName("wsMonitorTotal")] public int WsMonitorTotal { get; set; }
    [JsonPropertyName("channelCount")] public int ChannelCount { get; set; }
    [JsonPropertyName("profileCount")] public int ProfileCount { get; set; }
    [JsonPropertyName("rev")] public int Rev { get; set; }
    [JsonPropertyName("uptimeSec")] public long UptimeSec { get; set; }
    [JsonPropertyName("remoteNodes")] public List<RemoteNodeSummary>? RemoteNodes { get; set; }
}

public sealed class HuntBookmarkItem
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("map")] public int Map { get; set; }
    [JsonPropertyName("x")] public int X { get; set; }
    [JsonPropertyName("y")] public int Y { get; set; }
}

public sealed class HuntTeleportItem
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("map")] public int Map { get; set; }
    [JsonPropertyName("x")] public int? X { get; set; }
    [JsonPropertyName("y")] public int? Y { get; set; }
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("kind")] public string Kind { get; set; } = "";
    [JsonPropertyName("toiFloor")] public int ToiFloor { get; set; }
}

public sealed class GroupHuntPresetOption
{
    public string Key { get; init; } = "manual";
    public string Kind { get; init; } = "manual"; // manual | bookmark | teleport
    public int TeleportId { get; init; }
    public int ToiFloor { get; init; }
    public int? MapId { get; init; }
    public int? X { get; init; }
    public int? Y { get; init; }
    public string SpotName { get; init; } = "";
    public string Display { get; init; } = "";
    public override string ToString() => Display;
}

public sealed class GroupAutoPresetItem
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }
    [JsonPropertyName("settings")] public JsonElement Settings { get; set; }
}

public sealed class FindSpottedEvent
{
    [JsonPropertyName("type")] public string? Type { get; set; }
    [JsonPropertyName("missionId")] public string MissionId { get; set; } = "";
    [JsonPropertyName("finderTabId")] public string FinderTabId { get; set; } = "";
    [JsonPropertyName("finderName")] public string FinderName { get; set; } = "";
    [JsonPropertyName("server")] public string Server { get; set; } = "s2";
    [JsonPropertyName("targetQuery")] public string TargetQuery { get; set; } = "";
    [JsonPropertyName("targetId")] public long TargetId { get; set; }
    [JsonPropertyName("targetName")] public string TargetName { get; set; } = "";
    [JsonPropertyName("rawName")] public string RawName { get; set; } = "";
    [JsonPropertyName("clan")] public string Clan { get; set; } = "";
    [JsonPropertyName("hpPct")] public int? HpPct { get; set; }
    [JsonPropertyName("dist")] public int? Dist { get; set; }
    [JsonPropertyName("sectorLabel")] public string SectorLabel { get; set; } = "";
    [JsonPropertyName("mapId")] public int? MapId { get; set; }
    [JsonPropertyName("x")] public int? X { get; set; }
    [JsonPropertyName("y")] public int? Y { get; set; }
    [JsonPropertyName("dead")] public bool Dead { get; set; }
    [JsonPropertyName("safe")] public bool Safe { get; set; }
    [JsonPropertyName("onFound")] public string OnFound { get; set; } = "";
    [JsonPropertyName("at")] public long At { get; set; }
}

public sealed class KnownAccountItem
{
    [JsonPropertyName("charKey")] public string CharKey { get; set; } = "";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("server")] public string Server { get; set; } = "s2";
    [JsonPropertyName("remoteNodeId")] public string RemoteNodeId { get; set; } = "";
    [JsonPropertyName("remoteNodeLabel")] public string RemoteNodeLabel { get; set; } = "";
    [JsonPropertyName("className")] public string ClassName { get; set; } = "";
    [JsonPropertyName("level")] public int Level { get; set; }
    [JsonPropertyName("lastSeenAt")] public long LastSeenAt { get; set; }
}

public sealed class AccountFilterConfig
{
    [JsonPropertyName("enabled")] public bool Enabled { get; set; }
    [JsonPropertyName("keys")] public List<string>? Keys { get; set; }
    [JsonPropertyName("known")] public List<KnownAccountItem>? Known { get; set; }
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }
}

public sealed class MonitorHumanProfileState
{
    [JsonPropertyName("profile")] public string Profile { get; set; } = "natural";
    [JsonPropertyName("label")] public string Label { get; set; } = "🧑 標準擬人";
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }
}

public sealed class MonitorAutoPartyState
{
    [JsonPropertyName("enabled")] public bool Enabled { get; set; }
    [JsonPropertyName("leaderCharKey")] public string LeaderCharKey { get; set; } = "auto";
    [JsonPropertyName("resolvedLeaderKey")] public string ResolvedLeaderKey { get; set; } = "";
    [JsonPropertyName("resolvedLeaderName")] public string ResolvedLeaderName { get; set; } = "";
    [JsonPropertyName("resolvedLeaderDisplay")] public string ResolvedLeaderDisplay { get; set; } = "";
    [JsonPropertyName("resolvedLeaderServer")] public string ResolvedLeaderServer { get; set; } = "";
    [JsonPropertyName("leaderReady")] public bool LeaderReady { get; set; }
    [JsonPropertyName("leaderPartyCount")] public int LeaderPartyCount { get; set; }
    [JsonPropertyName("leaderRecruitOpen")] public bool LeaderRecruitOpen { get; set; }
    [JsonPropertyName("preferRecruit")] public bool PreferRecruit { get; set; } = true;
    [JsonPropertyName("resumeAutoAfterJoin")] public bool ResumeAutoAfterJoin { get; set; } = true;
    [JsonPropertyName("needJoinCount")] public int NeedJoinCount { get; set; }
    [JsonPropertyName("seekingCount")] public int SeekingCount { get; set; }
    [JsonPropertyName("statusText")] public string StatusText { get; set; } = "";
    [JsonPropertyName("lastNote")] public string LastNote { get; set; } = "";
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }
}

public sealed class AutoPartyLeaderOption
{
    public string Key { get; init; } = "auto";
    public string Display { get; init; } = "";
    public override string ToString() => Display;
}

public sealed class MonitorSnapshot
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("type")] public string? Type { get; set; }
    [JsonPropertyName("now")] public long Now { get; set; }
    [JsonPropertyName("serverVersion")] public string? ServerVersion { get; set; }
    [JsonPropertyName("serverStats")] public MonitorServerStats? ServerStats { get; set; }
    [JsonPropertyName("summary")] public MonitorSummary? Summary { get; set; }
    [JsonPropertyName("characters")] public List<CharacterTelemetry>? Characters { get; set; }
    [JsonPropertyName("squadTraces")] public List<SquadCmdTrace>? SquadTraces { get; set; }
    [JsonPropertyName("huntBookmarks")] public List<HuntBookmarkItem>? HuntBookmarks { get; set; }
    [JsonPropertyName("huntTeleports")] public List<HuntTeleportItem>? HuntTeleports { get; set; }
    [JsonPropertyName("groupAutoPresets")] public List<GroupAutoPresetItem>? GroupAutoPresets { get; set; }
    [JsonPropertyName("groupAutoActive")] public JsonElement? GroupAutoActive { get; set; }
    [JsonPropertyName("findSightings")] public List<FindSpottedEvent>? FindSightings { get; set; }
    [JsonPropertyName("accountFilter")] public AccountFilterConfig? AccountFilter { get; set; }
    [JsonPropertyName("humanProfile")] public MonitorHumanProfileState? HumanProfile { get; set; }
    [JsonPropertyName("autoParty")] public MonitorAutoPartyState? AutoParty { get; set; }
}

public sealed class MonitorSummary
{
    [JsonPropertyName("totalCount")] public int TotalCount { get; set; }
    [JsonPropertyName("onlineCount")] public int OnlineCount { get; set; }
    [JsonPropertyName("inWorldCount")] public int InWorldCount { get; set; }
    [JsonPropertyName("autoEdisonCount")] public int AutoEdisonCount { get; set; }
    [JsonPropertyName("autoGameCount")] public int AutoGameCount { get; set; }
    [JsonPropertyName("autoTotalCount")] public int AutoTotalCount { get; set; }
    [JsonPropertyName("pkCount")] public int PkCount { get; set; }
    [JsonPropertyName("deadCount")] public int DeadCount { get; set; }
    [JsonPropertyName("alertCount")] public int AlertCount { get; set; }
    [JsonPropertyName("totalGold")] public long TotalGold { get; set; }
    [JsonPropertyName("totalGold10m")] public long TotalGold10m { get; set; }
    [JsonPropertyName("totalGoldPerHour")] public long TotalGoldPerHour { get; set; }
    [JsonPropertyName("totalExp10m")] public long TotalExp10m { get; set; }
    [JsonPropertyName("totalKills10m")] public long TotalKills10m { get; set; }
}

public sealed class SquadCmdExpected
{
    [JsonPropertyName("tabId")] public string TabId { get; set; } = "";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("bid")] public string Bid { get; set; } = "";
}

public sealed class SquadCmdMemberResp
{
    [JsonPropertyName("tabId")] public string TabId { get; set; } = "";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("role")] public string Role { get; set; } = "";
    [JsonPropertyName("status")] public string Status { get; set; } = "ok";
    [JsonPropertyName("reason")] public string Reason { get; set; } = "";
    [JsonPropertyName("detail")] public string Detail { get; set; } = "";
    [JsonPropertyName("lagMs")] public int LagMs { get; set; }
    [JsonPropertyName("at")] public long At { get; set; }
}

public sealed class SquadCmdTrace
{
    [JsonPropertyName("cmdId")] public string CmdId { get; set; } = "";
    [JsonPropertyName("seq")] public int Seq { get; set; }
    [JsonPropertyName("ts")] public long Ts { get; set; }
    [JsonPropertyName("srv")] public string Srv { get; set; } = "s2";
    [JsonPropertyName("ch")] public int Ch { get; set; } = 1;
    [JsonPropertyName("cmd")] public string Cmd { get; set; } = "";
    [JsonPropertyName("leaderName")] public string LeaderName { get; set; } = "";
    [JsonPropertyName("leaderTabId")] public string LeaderTabId { get; set; } = "";
    [JsonPropertyName("via")] public string Via { get; set; } = "";
    [JsonPropertyName("wsClients")] public int WsClients { get; set; }
    [JsonPropertyName("delivered")] public int Delivered { get; set; }
    [JsonPropertyName("staggerSent")]
    [JsonConverter(typeof(FlexibleIntConverter))]
    public int StaggerSent { get; set; }
    [JsonPropertyName("detail")] public string Detail { get; set; } = "";
    [JsonPropertyName("expectedMembers")] public List<SquadCmdExpected>? ExpectedMembers { get; set; }
    [JsonPropertyName("responses")] public List<SquadCmdMemberResp>? Responses { get; set; }
}

public sealed class SquadCmdTraceEvent
{
    [JsonPropertyName("type")] public string? Type { get; set; }
    [JsonPropertyName("trace")] public SquadCmdTrace? Trace { get; set; }
}

public sealed class CharacterTelemetry
{
    [JsonPropertyName("tabId")] public string TabId { get; set; } = "";
    [JsonPropertyName("charKey")] public string CharKey { get; set; } = "";
    [JsonPropertyName("server")] public string Server { get; set; } = "s2";
    [JsonPropertyName("charId")] public long CharId { get; set; }
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("classType")] public int ClassType { get; set; } = -1;
    [JsonPropertyName("className")] public string ClassName { get; set; } = "";
    [JsonPropertyName("level")] public int Level { get; set; }
    [JsonPropertyName("profileName")] public string ProfileName { get; set; } = "";
    [JsonPropertyName("ver")] public string Ver { get; set; } = "";
    [JsonPropertyName("browserId")] public string BrowserId { get; set; } = "";

    [JsonPropertyName("inWorld")] public bool InWorld { get; set; }
    [JsonPropertyName("dead")] public bool Dead { get; set; }
    [JsonPropertyName("reconnecting")] public bool Reconnecting { get; set; }
    [JsonPropertyName("linkState")] public string LinkState { get; set; } = "";
    [JsonPropertyName("mapId")] public int? MapId { get; set; }
    [JsonPropertyName("mapName")] public string MapName { get; set; } = "";
    [JsonPropertyName("x")] public int? X { get; set; }
    [JsonPropertyName("y")] public int? Y { get; set; }
    [JsonPropertyName("zoneKind")] public string ZoneKind { get; set; } = "normal";
    [JsonPropertyName("polyName")] public string PolyName { get; set; } = "";

    [JsonPropertyName("hp")] public int? Hp { get; set; }
    [JsonPropertyName("maxHp")] public int? MaxHp { get; set; }
    [JsonPropertyName("hpPct")] public int? HpPct { get; set; }
    [JsonPropertyName("mp")] public int? Mp { get; set; }
    [JsonPropertyName("maxMp")] public int? MaxMp { get; set; }
    [JsonPropertyName("mpPct")] public int? MpPct { get; set; }
    [JsonPropertyName("weightPct")] public double? WeightPct { get; set; }
    [JsonPropertyName("weightWarn")] public string WeightWarn { get; set; } = "";
    [JsonPropertyName("bagPct")] public int? BagPct { get; set; }
    [JsonPropertyName("foodPct")] public int? FoodPct { get; set; }
    [JsonPropertyName("ac")] public int? Ac { get; set; }
    [JsonPropertyName("mr")] public int? Mr { get; set; }
    [JsonPropertyName("lawful")] public int? Lawful { get; set; }
    [JsonPropertyName("debuffs")] public List<string>? Debuffs { get; set; }
    [JsonPropertyName("nearbyPc")] public int NearbyPc { get; set; }
    [JsonPropertyName("nearbyMob")] public int NearbyMob { get; set; }

    [JsonPropertyName("exp")] public long? Exp { get; set; }
    [JsonPropertyName("expPct")] public double? ExpPct { get; set; }
    [JsonPropertyName("expGainSession")] public long ExpGainSession { get; set; }
    [JsonPropertyName("exp10m")] public long Exp10m { get; set; }
    [JsonPropertyName("expPerHour")] public long ExpPerHour { get; set; }
    [JsonPropertyName("killsSession")] public int KillsSession { get; set; }
    [JsonPropertyName("kills10m")] public int Kills10m { get; set; }
    [JsonPropertyName("deathsSession")] public int DeathsSession { get; set; }

    [JsonPropertyName("gold")] public long? Gold { get; set; }
    [JsonPropertyName("goldLootSession")] public long GoldLootSession { get; set; }
    [JsonPropertyName("goldNetSession")] public long GoldNetSession { get; set; }
    [JsonPropertyName("gold10m")] public long Gold10m { get; set; }
    [JsonPropertyName("goldNet10m")] public long GoldNet10m { get; set; }
    [JsonPropertyName("goldPerHour")] public long GoldPerHour { get; set; }
    [JsonPropertyName("goldSinceAuto")] public long? GoldSinceAuto { get; set; }
    [JsonPropertyName("autoStartAt")] public long AutoStartAt { get; set; }

    [JsonPropertyName("squadRole")] public string SquadRole { get; set; } = "off";
    [JsonPropertyName("squadActive")] public bool SquadActive { get; set; }
    [JsonPropertyName("squadChannel")] public int SquadChannel { get; set; } = 1;
    [JsonPropertyName("squadFollowMode")] public string SquadFollowMode { get; set; } = "";
    [JsonPropertyName("squadFollowAllActive")] public bool SquadFollowAllActive { get; set; }
    [JsonPropertyName("squadFollowAllPhase")] public string SquadFollowAllPhase { get; set; } = "";
    [JsonPropertyName("squadSupportOnly")] public bool SquadSupportOnly { get; set; }
    [JsonPropertyName("squadRelayTransport")] public string SquadRelayTransport { get; set; } = "";
    [JsonPropertyName("squadRelayConnected")] public bool SquadRelayConnected { get; set; }
    [JsonPropertyName("squadCmdLagMs")] public int SquadCmdLagMs { get; set; } = -1;
    [JsonPropertyName("squadStatus")] public string SquadStatus { get; set; } = "";
    [JsonPropertyName("squadDutyOn")] public bool SquadDutyOn { get; set; }
    [JsonPropertyName("squadLeaderNameCfg")] public string SquadLeaderNameCfg { get; set; } = "";
    [JsonPropertyName("squadOnlyCheckedOn")] public bool SquadOnlyCheckedOn { get; set; }
    [JsonPropertyName("squadFollowAllActionsOn")] public bool SquadFollowAllActionsOn { get; set; } = true;
    [JsonPropertyName("squadFollowAutoOn")] public bool SquadFollowAutoOn { get; set; }
    [JsonPropertyName("squadPendingState")] public string SquadPendingState { get; set; } = "";
    [JsonPropertyName("squadCmdStatus")] public string SquadCmdStatus { get; set; } = "";
    [JsonPropertyName("squadBlocker")] public string SquadBlocker { get; set; } = "";

    [JsonPropertyName("edisonAutoOn")] public bool EdisonAutoOn { get; set; }
    [JsonPropertyName("gameAutoOn")] public bool GameAutoOn { get; set; }
    [JsonPropertyName("autoMode")] public string AutoMode { get; set; } = "off";
    [JsonPropertyName("autoHuntMode")] public string AutoHuntMode { get; set; } = "";
    [JsonPropertyName("autoMessage")] public string AutoMessage { get; set; } = "";
    [JsonPropertyName("autoStopReason")] public string AutoStopReason { get; set; } = "";

    [JsonPropertyName("pkEnabled")] public bool PkEnabled { get; set; }
    [JsonPropertyName("pkTargetName")] public string PkTargetName { get; set; } = "";
    [JsonPropertyName("pkFromSquad")] public bool PkFromSquad { get; set; }
    [JsonPropertyName("pkPhase")] public string PkPhase { get; set; } = "";
    [JsonPropertyName("pkReason")] public string PkReason { get; set; } = "";

    [JsonPropertyName("tripStage")] public string TripStage { get; set; } = "";
    [JsonPropertyName("deathReturnStage")] public string DeathReturnStage { get; set; } = "";
    [JsonPropertyName("pathHuntStage")] public string PathHuntStage { get; set; } = "";
    [JsonPropertyName("groupHuntStage")] public string GroupHuntStage { get; set; } = "";
    [JsonPropertyName("groupHuntTarget")] public string GroupHuntTarget { get; set; } = "";
    [JsonPropertyName("groupFindStage")] public string GroupFindStage { get; set; } = "";
    [JsonPropertyName("groupFindTarget")] public string GroupFindTarget { get; set; } = "";
    [JsonPropertyName("inParty")] public bool InParty { get; set; }
    [JsonPropertyName("partyIsLeader")] public bool PartyIsLeader { get; set; }
    [JsonPropertyName("partyLeaderId")] public long PartyLeaderId { get; set; }
    [JsonPropertyName("partyLeaderName")] public string PartyLeaderName { get; set; } = "";
    [JsonPropertyName("partyCount")] public int PartyCount { get; set; }
    [JsonPropertyName("partyRecruitOpen")] public bool PartyRecruitOpen { get; set; }
    [JsonPropertyName("autoPartyStage")] public string AutoPartyStage { get; set; } = "";
    [JsonPropertyName("autoPartyStatus")] public string AutoPartyStatus { get; set; } = "";
    [JsonPropertyName("nativeAuto")] public JsonElement? NativeAuto { get; set; }
    [JsonPropertyName("squadHumanProfile")] public string SquadHumanProfile { get; set; } = "";
    [JsonPropertyName("remoteNodeId")] public string RemoteNodeId { get; set; } = "";
    [JsonPropertyName("remoteNodeLabel")] public string RemoteNodeLabel { get; set; } = "";
    [JsonPropertyName("stateSummary")] public string StateSummary { get; set; } = "";
    [JsonPropertyName("tabTitle")] public string TabTitle { get; set; } = "";
    [JsonPropertyName("controlCapable")] public bool ControlCapable { get; set; }
    [JsonPropertyName("basicOnly")] public bool BasicOnly { get; set; }
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }
    [JsonPropertyName("ageMs")] public long AgeMs { get; set; }
    [JsonPropertyName("stale")] public bool Stale { get; set; }
    [JsonPropertyName("online")] public bool Online { get; set; }
}

public sealed class MonitorControlFallbackItem
{
    [JsonPropertyName("tabId")] public string TabId { get; set; } = "";
    [JsonPropertyName("charKey")] public string CharKey { get; set; } = "";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("server")] public string Server { get; set; } = "";
    [JsonPropertyName("tabTitle")] public string TabTitle { get; set; } = "";
    [JsonPropertyName("reason")] public string Reason { get; set; } = "";
}

public sealed class MonitorRemoteError
{
    [JsonPropertyName("nodeId")] public string NodeId { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("error")] public string Error { get; set; } = "";
}

public sealed class MonitorControlResult
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("type")] public string? Type { get; set; }
    [JsonPropertyName("reqId")] public string? ReqId { get; set; }
    [JsonPropertyName("action")] public string Action { get; set; } = "";
    [JsonPropertyName("humanProfile")] public string HumanProfile { get; set; } = "";
    [JsonPropertyName("staggerSpanMs")] public int StaggerSpanMs { get; set; }
    [JsonPropertyName("minDelayMs")] public int MinDelayMs { get; set; }
    [JsonPropertyName("maxDelayMs")] public int MaxDelayMs { get; set; }
    [JsonPropertyName("totalMatched")] public int TotalMatched { get; set; }
    [JsonPropertyName("dispatchedCount")] public int DispatchedCount { get; set; }
    [JsonPropertyName("skippedPkCount")] public int SkippedPkCount { get; set; }
    [JsonPropertyName("fallbackCount")] public int FallbackCount { get; set; }
    [JsonPropertyName("needsOsFallback")] public List<MonitorControlFallbackItem>? NeedsOsFallback { get; set; }
    [JsonPropertyName("remoteErrors")] public List<MonitorRemoteError>? RemoteErrors { get; set; }
}

public sealed class MonitorControlAck
{
    [JsonPropertyName("type")] public string? Type { get; set; }
    [JsonPropertyName("cmdId")] public string CmdId { get; set; } = "";
    [JsonPropertyName("action")] public string Action { get; set; } = "";
    [JsonPropertyName("tabId")] public string TabId { get; set; } = "";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("detail")] public string Detail { get; set; } = "";
}

public static class Fmt
{
    public static string Compact(long val, bool signed = false)
    {
        var sign = val < 0 ? "-" : (signed && val > 0 ? "+" : "");
        var abs = Math.Abs(val);
        if (abs >= 100_000_000) return $"{sign}{abs / 100_000_000.0:0.00}億";
        if (abs >= 10_000)
        {
            if (abs >= 1_000_000) return $"{sign}{abs / 10_000.0:N0}萬";
            return $"{sign}{abs / 10_000.0:0.#}萬";
        }
        return $"{sign}{abs:N0}";
    }

    public static string Exact(long? val, bool signed = false)
    {
        if (!val.HasValue) return "—";
        var v = val.Value;
        if (signed && v > 0) return $"+{v:N0}";
        return v.ToString("N0");
    }

    private static readonly ConcurrentDictionary<string, SolidColorBrush> BrushCache = new(StringComparer.OrdinalIgnoreCase);

    public static SolidColorBrush BrushOf(string hex) =>
        BrushCache.GetOrAdd(hex, static h =>
        {
            var b = (SolidColorBrush)new BrushConverter().ConvertFromString(h)!;
            b.Freeze();
            return b;
        });

    public static string PathStageLabel(string? stage) => (stage ?? "") switch
    {
        "recording" => "🔴 錄製路徑",
        "running" => "🗺 路徑跑圖",
        "armed" => "🛡 路徑警戒",
        "recalling" => "🏠 路徑回城",
        "recall-pause" => "🏠 撤離停頓",
        "retry-recall" => "🔄 卡點重試",
        "resting" => "☕ 城鎮休息",
        "dead-wait" => "💀 待復活",
        "reviving" => "💀 復活中",
        "paused" => "🛑 路徑熔斷",
        _ => ""
    };

    public static string ShortVer(string? ver)
    {
        if (string.IsNullOrWhiteSpace(ver)) return "舊版";
        return ver.Replace("-gemini", "");
    }

    public static string ShortBrowserId(string? bid)
    {
        if (string.IsNullOrWhiteSpace(bid)) return "—";
        var parts = bid.Split('-');
        var tail = parts.Length > 0 ? parts[^1] : bid;
        return tail.Length > 5 ? tail[..5] : tail;
    }

    public static string CmdLabel(string cmd) => cmd switch
    {
        "rally" => "📍 全隊集合",
        "follow-all-on" => "🧲 全動作跟隨",
        "follow-all-off" => "🔓 解除跟隨",
        "leader-warp" => "✈ 飛狩獵場",
        "leader-portal" => "🌀 進傳送點",
        "leader-item-tp" => "🏠 道具傳送",
        "game-auto-on" => "🤖 全隊遊戲AUTO",
        "game-auto-off" => "⏸ 停遊戲AUTO",
        "auto-on" => "⚔ 全隊修改器AUTO",
        "auto-off" => "⏸ 全隊停掛",
        "stop-pk" => "🛑 全隊急停PK",
        "stop-all" => "🚨 全隊緊急全停",
        "town-stone" => "🏠 主城石回奇岩",
        "focus" => "🎯 廣播集火",
        _ => cmd
    };
}

public sealed class CharacterRowViewModel : INotifyPropertyChanged
{
    private static readonly SolidColorBrush BgNormal = Fmt.BrushOf("#111B2E");
    private static readonly SolidColorBrush BgAlert = Fmt.BrushOf("#2A121C");
    private static readonly SolidColorBrush BgPk = Fmt.BrushOf("#2A1A14");
    private static readonly SolidColorBrush BgStale = Fmt.BrushOf("#1B1F2A");

    private static readonly SolidColorBrush CGreen = Fmt.BrushOf("#34D399");
    private static readonly SolidColorBrush CCyan = Fmt.BrushOf("#38BDF8");
    private static readonly SolidColorBrush CTeal = Fmt.BrushOf("#3EE0CF");
    private static readonly SolidColorBrush CGold = Fmt.BrushOf("#F7C948");
    private static readonly SolidColorBrush COrange = Fmt.BrushOf("#FB923C");
    private static readonly SolidColorBrush CRed = Fmt.BrushOf("#FF5D6C");
    private static readonly SolidColorBrush CPurple = Fmt.BrushOf("#C084FC");
    private static readonly SolidColorBrush CMuted = Fmt.BrushOf("#8DA2C0");

    public string Key { get; }
    public CharacterTelemetry Raw { get; private set; }

    private bool _isChecked;
    public bool IsChecked
    {
        get => _isChecked;
        set
        {
            if (_isChecked == value) return;
            _isChecked = value;
            OnPropertyChanged(nameof(IsChecked));
            CheckedChanged?.Invoke(this);
        }
    }
    public void SetCheckedSilent(bool value)
    {
        if (_isChecked == value) return;
        _isChecked = value;
        OnPropertyChanged(nameof(IsChecked));
    }
    public event Action<CharacterRowViewModel>? CheckedChanged;

    public CharacterRowViewModel(CharacterTelemetry raw)
    {
        Key = string.IsNullOrEmpty(raw.CharKey) ? raw.TabId : raw.CharKey;
        Raw = raw;
        Apply(raw);
    }

    public string ServerBadge { get; private set; } = "";
    public SolidColorBrush ServerBrush { get; private set; } = CCyan;
    public string CharName { get; private set; } = "";
    public string ClassLevelText { get; private set; } = "";
    public string LocationText { get; private set; } = "";
    public string ZoneTag { get; private set; } = "";
    public string ControlBadge { get; private set; } = "";
    public SolidColorBrush ControlBadgeBrush { get; private set; } = CMuted;
    public string BrowserGroupShort { get; private set; } = "—";
    public string VerShort { get; private set; } = "";

    public string StateBadge { get; private set; } = "";
    public SolidColorBrush StateBrush { get; private set; } = CMuted;
    public string HpText { get; private set; } = "—";
    public double HpPct { get; private set; }
    public SolidColorBrush HpBrush { get; private set; } = CGreen;
    public string MpText { get; private set; } = "—";
    public double MpPct { get; private set; }
    public string VitalsExtra { get; private set; } = "";
    public SolidColorBrush VitalsExtraBrush { get; private set; } = CMuted;

    public string ExpPctText { get; private set; } = "—";
    public double ExpPctVal { get; private set; }
    public string Exp10mText { get; private set; } = "—";
    public string ExpRateText { get; private set; } = "";

    public string GoldExactText { get; private set; } = "—";
    public string GoldShortText { get; private set; } = "";
    public string GoldSinceAutoText { get; private set; } = "";
    public SolidColorBrush GoldSinceAutoBrush { get; private set; } = CTeal;
    public string RemoteNodeTag { get; private set; } = "";
    public bool IsRemote { get; private set; }
    public bool IsPathHuntActive { get; private set; }

    public string Gold10mText { get; private set; } = "+0";
    public SolidColorBrush Gold10mBrush { get; private set; } = CMuted;
    public string GoldPerHourText { get; private set; } = "";
    public string GoldNet10mText { get; private set; } = "";
    public string GoldSessionText { get; private set; } = "+0";
    public string KillsDeathsText { get; private set; } = "0 / 0";
    public double Gold10mSharePct { get; set; }
    public int RankIndex { get; set; }

    public string SquadRoleText { get; private set; } = "單練";
    public SolidColorBrush SquadBrush { get; private set; } = CMuted;
    public string SquadDetailText { get; private set; } = "";
    public string SquadActiveBadge { get; private set; } = "";
    public SolidColorBrush SquadActiveBrush { get; private set; } = CMuted;
    public string SquadTransportText { get; private set; } = "";
    public string SquadModeSummary { get; private set; } = "";
    public string SquadPendingText { get; private set; } = "—";
    public string SquadBlockerText { get; private set; } = "";
    public SolidColorBrush SquadBlockerBrush { get; private set; } = CMuted;
    public string PartyBadgeText { get; private set; } = "";
    public SolidColorBrush PartyBadgeBrush { get; private set; } = CMuted;

    public string AutoBadge { get; private set; } = "⏸ 未啟動";
    public SolidColorBrush AutoBrush { get; private set; } = CMuted;
    public string AutoDetailText { get; private set; } = "";

    public SolidColorBrush RowBackground { get; private set; } = BgNormal;
    public bool IsAlert { get; private set; }
    public bool IsAutoActive { get; private set; }
    public bool IsPkActive { get; private set; }

    public string DetailLine1 { get; private set; } = "";
    public string DetailLine2 { get; private set; } = "";
    public string DetailLine3 { get; private set; } = "";

    public void Apply(CharacterTelemetry t)
    {
        Raw = t;

        var srv = string.IsNullOrWhiteSpace(t.Server) ? "S2" : t.Server.ToUpperInvariant();
        ServerBadge = srv;
        ServerBrush = srv == "S3" ? CPurple : CCyan;
        CharName = string.IsNullOrWhiteSpace(t.CharName) ? "(未命名)" : t.CharName;
        IsRemote = !string.IsNullOrWhiteSpace(t.RemoteNodeId) || (t.TabId ?? "").StartsWith("remote:", StringComparison.OrdinalIgnoreCase);
        RemoteNodeTag = !string.IsNullOrWhiteSpace(t.RemoteNodeLabel) ? ("☁ " + t.RemoteNodeLabel) : (IsRemote ? "☁ 遠端" : "");
        IsPathHuntActive = !string.IsNullOrWhiteSpace(t.PathHuntStage) && t.PathHuntStage != "idle";
        VerShort = Fmt.ShortVer(t.Ver);
        BrowserGroupShort = "瀏覽器 #" + Fmt.ShortBrowserId(t.BrowserId);
        ControlBadge = t.ControlCapable ? $"⚡{VerShort}" : $"🖥{VerShort}";
        ControlBadgeBrush = t.ControlCapable ? CTeal : COrange;

        var clsPart = string.IsNullOrWhiteSpace(t.ClassName) ? "" : t.ClassName + " ";
        var lvPart = t.Level > 0 ? $"Lv.{t.Level}" : (t.BasicOnly ? "待升級" : "Lv.?");
        ClassLevelText = clsPart + lvPart;

        var mapStr = !string.IsNullOrWhiteSpace(t.MapName) ? t.MapName : (t.MapId.HasValue ? $"地圖 {t.MapId}" : "未在地圖");
        var xyStr = (t.X.HasValue && t.Y.HasValue) ? $" ({t.X},{t.Y})" : "";
        LocationText = mapStr + xyStr;
        ZoneTag = t.ZoneKind switch { "safe" => "安全區", "combat" => "戰鬥區", _ => "" };

        IsPkActive = t.PkEnabled;
        IsAutoActive = t.EdisonAutoOn || t.GameAutoOn;
        var lowHp = t.HpPct.HasValue && t.HpPct.Value < 35;
        var badWt = t.WeightWarn == "over" || t.WeightWarn == "no-attack";
        IsAlert = t.Dead || t.Reconnecting || t.Stale || lowHp || badWt;

        if (t.Stale) { StateBadge = $"⚠ 訊號中斷 ({Math.Round(t.AgeMs / 1000.0)}s)"; StateBrush = COrange; RowBackground = BgStale; }
        else if (t.Dead) { StateBadge = "💀 角色死亡"; StateBrush = CRed; RowBackground = BgAlert; }
        else if (t.Reconnecting) { StateBadge = "🔄 斷線重連中"; StateBrush = COrange; RowBackground = BgAlert; }
        else if (t.PkEnabled) { StateBadge = string.IsNullOrWhiteSpace(t.PkTargetName) ? "⚔ PK 戰鬥中" : $"⚔ PK · {t.PkTargetName}"; StateBrush = CRed; RowBackground = BgPk; }
        else if (!string.IsNullOrEmpty(t.DeathReturnStage)) { StateBadge = $"🏃 死亡回掛 ({t.DeathReturnStage})"; StateBrush = COrange; RowBackground = BgNormal; }
        else if (IsPathHuntActive && t.PathHuntStage != "armed")
        {
            var phLbl = Fmt.PathStageLabel(t.PathHuntStage);
            StateBadge = string.IsNullOrEmpty(phLbl) ? $"🗺 路徑 ({t.PathHuntStage})" : phLbl;
            StateBrush = t.PathHuntStage == "paused" ? CRed : ((t.PathHuntStage == "resting" || t.PathHuntStage == "recalling" || t.PathHuntStage == "retry-recall") ? COrange : CPurple);
            RowBackground = t.PathHuntStage == "paused" ? BgAlert : BgNormal;
        }
        else if (!string.IsNullOrEmpty(t.TripStage)) { StateBadge = $"🏠 回城補給 ({t.TripStage})"; StateBrush = CCyan; RowBackground = BgNormal; }
        else if (!string.IsNullOrEmpty(t.GroupHuntStage)) { StateBadge = string.IsNullOrWhiteSpace(t.GroupHuntTarget) ? $"🧭 群體移動 ({t.GroupHuntStage})" : $"🧭 群體→{t.GroupHuntTarget}"; StateBrush = CTeal; RowBackground = BgNormal; }
        else if (!string.IsNullOrEmpty(t.GroupFindStage)) { StateBadge = string.IsNullOrWhiteSpace(t.GroupFindTarget) ? $"🔎 尋人 ({t.GroupFindStage})" : $"🔎 尋人·{t.GroupFindTarget}"; StateBrush = COrange; RowBackground = BgNormal; }
        else if (t.SquadFollowAllActive) { StateBadge = "🧲 集合跟隨中"; StateBrush = CPurple; RowBackground = BgNormal; }
        else if (t.GameAutoOn) { StateBadge = "🤖 遊戲 AUTO"; StateBrush = CGreen; RowBackground = IsAlert ? BgAlert : BgNormal; }
        else if (t.EdisonAutoOn) { StateBadge = "⚙ 修改器 AUTO"; StateBrush = CTeal; RowBackground = IsAlert ? BgAlert : BgNormal; }
        else { StateBadge = !string.IsNullOrWhiteSpace(t.StateSummary) ? t.StateSummary : "🛡 待命中"; StateBrush = CMuted; RowBackground = IsAlert ? BgAlert : BgNormal; }

        HpPct = t.HpPct ?? 0;
        HpText = (t.Hp.HasValue && t.MaxHp.HasValue) ? $"HP {t.Hp}/{t.MaxHp} ({t.HpPct ?? 0}%)" : (t.HpPct.HasValue ? $"HP {t.HpPct}%" : "HP —");
        HpBrush = HpPct < 35 ? CRed : (HpPct < 65 ? COrange : CGreen);

        MpPct = t.MpPct ?? 0;
        MpText = (t.Mp.HasValue && t.MaxMp.HasValue) ? $"MP {t.Mp}/{t.MaxMp} ({t.MpPct ?? 0}%)" : (t.MpPct.HasValue ? $"MP {t.MpPct}%" : "MP —");

        var extras = new List<string>();
        if (t.WeightPct.HasValue) extras.Add($"重 {t.WeightPct.Value:0}%");
        if (t.Debuffs != null && t.Debuffs.Count > 0) extras.Add(string.Join("/", t.Debuffs));
        if (t.NearbyPc > 0) extras.Add($"附近人 {t.NearbyPc}");
        VitalsExtra = string.Join(" · ", extras);
        VitalsExtraBrush = (badWt || (t.Debuffs?.Count ?? 0) > 0) ? COrange : CMuted;

        ExpPctVal = t.ExpPct ?? 0;
        ExpPctText = t.ExpPct.HasValue ? $"{t.ExpPct.Value:0.00}%" : (t.BasicOnly ? "需升級" : "—");
        Exp10mText = t.Exp10m > 0 ? $"10分 +{Fmt.Compact(t.Exp10m)}" : "10分 +0";
        ExpRateText = t.ExpPerHour > 0 ? $"{Fmt.Compact(t.ExpPerHour)}/時 · {t.Kills10m}殺" : (t.KillsSession > 0 ? $"本場 {t.KillsSession}殺" : "");

        GoldExactText = t.Gold.HasValue ? Fmt.Exact(t.Gold.Value) : "—";
        GoldShortText = t.Gold.HasValue ? Fmt.Compact(t.Gold.Value) : (t.BasicOnly ? "需7.0.165" : "");
        if (t.GoldSinceAuto.HasValue)
        {
            var dg = t.GoldSinceAuto.Value;
            GoldSinceAutoText = $"AUTO {(dg >= 0 ? "+" : "")}{Fmt.Compact(dg)}";
            GoldSinceAutoBrush = dg < 0 ? CRed : (dg > 0 ? CGreen : CMuted);
        }
        else
        {
            GoldSinceAutoText = "";
            GoldSinceAutoBrush = CMuted;
        }

        Gold10mText = $"+{t.Gold10m:N0}";
        Gold10mBrush = t.Gold10m > 0 ? CGold : CMuted;
        GoldPerHourText = t.GoldPerHour > 0 ? $"預估 {Fmt.Compact(t.GoldPerHour)}/時" : "預估 0/時";
        GoldNet10mText = t.GoldNet10m != 0 ? $"淨 {Fmt.Compact(t.GoldNet10m, true)}" : "";
        GoldSessionText = $"+{t.GoldLootSession:N0}";
        KillsDeathsText = $"{t.Kills10m} / {t.DeathsSession}";

        SquadRoleText = t.SquadRole switch
        {
            "leader" => $"👑 隊長 · Ch{t.SquadChannel}",
            "member" => $"🛡 隊員 · Ch{t.SquadChannel}",
            "free" => $"🦅 自由 · Ch{t.SquadChannel}",
            _ => "單練 (未組隊)"
        };
        SquadBrush = t.SquadRole == "off" ? CMuted : (t.SquadActive ? (t.SquadRole == "leader" ? CGold : CTeal) : COrange);

        if (t.SquadRole == "off")
        {
            SquadDetailText = "獨立運作";
            SquadActiveBadge = "單練";
            SquadActiveBrush = CMuted;
            SquadTransportText = t.ControlCapable ? "🌐HTTP" : "—";
            SquadModeSummary = "—";
        }
        else
        {
            var modeStr = t.SquadFollowAllActive ? $"跟隨({t.SquadFollowAllPhase})" : (t.SquadActive ? (t.SquadSupportOnly ? "純補守護" : "執勤聯防") : "未執勤");
            var relayStr = (t.SquadRelayTransport ?? "").StartsWith("ws", StringComparison.OrdinalIgnoreCase)
                ? (t.SquadCmdLagMs >= 0 ? $"⚡WS {t.SquadCmdLagMs}ms" : "⚡WS")
                : (t.SquadRelayConnected ? "🌐HTTP" : "單瀏覽器");
            SquadDetailText = $"{modeStr} · {relayStr}";
            SquadActiveBadge = t.SquadActive ? "✅ 執勤中" : "⛔ 未執勤";
            SquadActiveBrush = t.SquadActive ? CGreen : CRed;
            SquadTransportText = $"{relayStr} · {BrowserGroupShort}";
            var fm = string.IsNullOrWhiteSpace(t.SquadFollowMode) ? "rally-only" : t.SquadFollowMode;
            SquadModeSummary = $"{fm} · {(t.SquadFollowAllActive ? "🧲跟隨中/" + t.SquadFollowAllPhase : "獨立待命")}";
        }

        SquadPendingText = string.IsNullOrWhiteSpace(t.SquadPendingState) ? "無暫存" : $"⏳ {t.SquadPendingState}";
        SquadBlockerText = string.IsNullOrWhiteSpace(t.SquadBlocker) ? (t.SquadActive ? "✅ 正常" : "—") : t.SquadBlocker;
        SquadBlockerBrush = SquadBlockerText.StartsWith("⛔") ? CRed
            : (SquadBlockerText.StartsWith("⚠") ? COrange
            : (SquadBlockerText.StartsWith("👑") ? CGold : CGreen));

        if (!string.IsNullOrEmpty(t.AutoPartyStage))
        {
            PartyBadgeText = $"🤝 尋隊中 ({t.AutoPartyStage})";
            PartyBadgeBrush = CGold;
        }
        else if (t.InParty)
        {
            var cnt = Math.Max(1, t.PartyCount);
            PartyBadgeText = t.PartyIsLeader
                ? $"👑 遊戲隊長 ({cnt}/8)" + (t.PartyRecruitOpen ? "·招募" : "")
                : $"👥 遊戲隊伍 ({cnt}/8)";
            PartyBadgeBrush = t.PartyIsLeader ? CGold : CGreen;
        }
        else if (t.InWorld)
        {
            PartyBadgeText = t.PartyRecruitOpen ? "📡 單人招募中" : "👤 未組隊";
            PartyBadgeBrush = t.PartyRecruitOpen ? CTeal : CMuted;
        }
        else
        {
            PartyBadgeText = "";
            PartyBadgeBrush = CMuted;
        }

        if (t.GameAutoOn)
        {
            AutoBadge = IsPathHuntActive ? "🤖 遊戲 AUTO · 🗺路徑" : "🤖 遊戲 AUTO";
            AutoBrush = CGreen;
            AutoDetailText = string.IsNullOrWhiteSpace(t.SquadStatus) ? "遊戲內建掛機中" : t.SquadStatus;
        }
        else if (t.EdisonAutoOn)
        {
            var hm = t.AutoHuntMode switch { "fixed" => "固定點", "hunting" => "狩獵場", "roam" => "漫遊", _ => "" };
            var baseLbl = string.IsNullOrEmpty(hm) ? "⚙ 修改器 AUTO" : $"⚙ AUTO ({hm})";
            AutoBadge = IsPathHuntActive ? (baseLbl + " · 🗺") : baseLbl;
            AutoBrush = CTeal;
            AutoDetailText = !string.IsNullOrWhiteSpace(t.AutoMessage) ? t.AutoMessage : "修改器掛機運行中";
        }
        else if (IsPathHuntActive)
        {
            AutoBadge = Fmt.PathStageLabel(t.PathHuntStage);
            AutoBrush = t.PathHuntStage == "paused" ? CRed : (t.PathHuntStage == "resting" ? COrange : CPurple);
            AutoDetailText = !string.IsNullOrWhiteSpace(t.StateSummary) ? t.StateSummary : "路徑掛機運作中";
        }
        else if (!string.IsNullOrEmpty(t.GroupHuntStage))
        {
            AutoBadge = "🧭 群體前往中";
            AutoBrush = CTeal;
            AutoDetailText = !string.IsNullOrWhiteSpace(t.GroupHuntTarget) ? $"目標：{t.GroupHuntTarget}" : "正在前往指定掛機點…";
        }
        else if (!string.IsNullOrEmpty(t.GroupFindStage))
        {
            AutoBadge = "🔎 全隊尋人中";
            AutoBrush = COrange;
            AutoDetailText = !string.IsNullOrWhiteSpace(t.GroupFindTarget) ? $"尋找：{t.GroupFindTarget}" : "正在前往指定座標尋人…";
        }
        else if (!string.IsNullOrEmpty(t.AutoPartyStage))
        {
            AutoBadge = "🤝 自動找隊長組隊";
            AutoBrush = CGold;
            AutoDetailText = !string.IsNullOrWhiteSpace(t.AutoPartyStatus) ? t.AutoPartyStatus : $"尋隊階段：{t.AutoPartyStage}";
        }
        else
        {
            AutoBadge = "⏸ 未啟動";
            AutoBrush = t.PkEnabled ? CRed : CMuted;
            AutoDetailText = t.PkEnabled
                ? (!string.IsNullOrWhiteSpace(t.PkReason) ? t.PkReason : $"PK 鎖定 {t.PkTargetName}")
                : (!string.IsNullOrWhiteSpace(t.AutoStopReason) && t.AutoStopReason != "尚無" ? $"停掛: {t.AutoStopReason}" : "待命中");
        }

        var ctrlTag = t.ControlCapable ? "⚡可背景遙控" : "🖥需強刷升級";
        var autoGoldSeg = string.IsNullOrEmpty(GoldSinceAutoText) ? "" : $" · {GoldSinceAutoText}";
        DetailLine1 = $"角色：{CharName} ({ClassLevelText}) · {ServerBadge} · {(string.IsNullOrEmpty(RemoteNodeTag) ? "本機" : RemoteNodeTag)} · {ctrlTag} · 角色檔：{(string.IsNullOrEmpty(t.ProfileName) ? "—" : t.ProfileName)} · 變身：{(string.IsNullOrEmpty(t.PolyName) ? "—" : t.PolyName)} · 版本：{(string.IsNullOrEmpty(t.Ver) ? "—" : t.Ver)}";
        DetailLine2 = $"能力：AC {(t.Ac?.ToString() ?? "—")} / MR {(t.Mr?.ToString() ?? "—")} / 正義 {(t.Lawful?.ToString() ?? "—")} · 負重 {(t.WeightPct.HasValue ? t.WeightPct.Value.ToString("0.0") + "%" : "—")} / 背包 {(t.BagPct.HasValue ? t.BagPct + "%" : "—")} · 附近人 {t.NearbyPc} / 怪 {t.NearbyMob} · 本場打幣 +{t.GoldLootSession:N0}{autoGoldSeg} / 經驗 +{Fmt.Compact(t.ExpGainSession)} / 擊殺 {t.KillsSession} / 死亡 {t.DeathsSession}";
        DetailLine3 = $"組隊：{t.SquadStatus}   ｜   AUTO/PK：{(t.PkEnabled ? t.PkReason : t.AutoMessage)}";

        OnPropertyChanged(string.Empty);
    }

    public void RefreshRankBindings() => OnPropertyChanged(string.Empty);

    public event PropertyChangedEventHandler? PropertyChanged;
    private void OnPropertyChanged([CallerMemberName] string? name = null) =>
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
}

public sealed class SquadTraceRowViewModel : INotifyPropertyChanged
{
    public string CmdId { get; }
    public string TimeText { get; private set; } = "";
    public string ChannelLeaderText { get; private set; } = "";
    public string CmdText { get; private set; } = "";
    public string FanoutText { get; private set; } = "";
    public string ResultBadge { get; private set; } = "";
    public SolidColorBrush ResultBrush { get; private set; } = Fmt.BrushOf("#8DA2C0");
    public string AvgLagText { get; private set; } = "—";
    public string MemberDetailsText { get; private set; } = "—";

    public SquadTraceRowViewModel(SquadCmdTrace t)
    {
        CmdId = t.CmdId;
        Apply(t);
    }

    public void Apply(SquadCmdTrace t)
    {
        TimeText = t.Ts > 0
            ? DateTimeOffset.FromUnixTimeMilliseconds(t.Ts).ToLocalTime().ToString("HH:mm:ss.fff")
            : DateTime.Now.ToString("HH:mm:ss");
        ChannelLeaderText = $"[{(t.Srv ?? "s2").ToUpperInvariant()} Ch{t.Ch}] {(string.IsNullOrWhiteSpace(t.LeaderName) ? "隊長" : t.LeaderName)}";
        CmdText = string.IsNullOrWhiteSpace(t.Detail) ? Fmt.CmdLabel(t.Cmd ?? "") : $"{Fmt.CmdLabel(t.Cmd ?? "")} ({t.Detail})";
        var stagTag = t.StaggerSent > 0 ? $" · 擬人錯峰({t.StaggerSent})" : "";
        FanoutText = $"{(t.Via ?? "").ToUpperInvariant()} · 投遞 {t.Delivered}/{Math.Max(0, t.WsClients - 1)} WS{stagTag}";

        var resps = t.Responses ?? new List<SquadCmdMemberResp>();
        var expCount = t.ExpectedMembers?.Count ?? 0;
        var okCnt = resps.Count(r => r.Status == "ok");
        var rejCnt = resps.Count(r => r.Status == "rejected");
        var warnCnt = resps.Count(r => r.Status == "warn");

        if (resps.Count == 0)
        {
            ResultBadge = expCount > 0 ? $"⏳ 尚無回執 (預期 {expCount} 人)" : "📡 已廣播";
            ResultBrush = Fmt.BrushOf("#8DA2C0");
            AvgLagText = "—";
        }
        else
        {
            var avg = (int)Math.Round(resps.Average(r => r.LagMs));
            AvgLagText = $"{avg} ms";
            if (rejCnt > 0)
            {
                ResultBadge = $"⛔ {okCnt}執行 / {rejCnt}拒絕" + (warnCnt > 0 ? $" / {warnCnt}警告" : "");
                ResultBrush = Fmt.BrushOf("#FF5D6C");
            }
            else if (warnCnt > 0)
            {
                ResultBadge = $"⚠ {okCnt}執行 / {warnCnt}警告";
                ResultBrush = Fmt.BrushOf("#FB923C");
            }
            else
            {
                ResultBadge = expCount > 0 ? $"✅ {okCnt}/{expCount} 全員執行" : $"✅ {okCnt} 人執行";
                ResultBrush = Fmt.BrushOf("#34D399");
            }
        }

        var parts = new List<string>();
        foreach (var r in resps)
        {
            var ic = r.Status == "ok" ? "✅" : (r.Status == "rejected" ? "⛔" : "⚠");
            var msg = r.Status == "ok" ? $"{r.LagMs}ms" : $"{r.Reason}: {r.Detail}";
            parts.Add($"{ic}{r.CharName}({msg})");
        }
        if (t.ExpectedMembers != null && t.ExpectedMembers.Count > 0)
        {
            var got = new HashSet<string>(resps.Select(r => r.TabId), StringComparer.Ordinal);
            foreach (var ex in t.ExpectedMembers)
            {
                if (!got.Contains(ex.TabId))
                    parts.Add($"⬜{ex.CharName}(未回執/舊版)");
            }
        }
        MemberDetailsText = parts.Count > 0 ? string.Join(" ｜ ", parts) : "—";
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(string.Empty));
    }

    public event PropertyChangedEventHandler? PropertyChanged;
}

public sealed class AlertEventItem
{
    public string TimeText { get; init; } = "";
    public string LevelIcon { get; init; } = "ℹ";
    public SolidColorBrush LevelBrush { get; init; } = Fmt.BrushOf("#8DA2C0");
    public string CharName { get; init; } = "";
    public string Category { get; init; } = "";
    public string Message { get; init; } = "";
}

public sealed class LeaderChannelOption
{
    public string Key { get; init; } = "";
    public string Server { get; init; } = "s3";
    public int Channel { get; init; } = 1;
    public string LeaderTabId { get; init; } = "";
    public string LeaderName { get; init; } = "";
    public bool LeaderCapable { get; init; }
    public string Display { get; init; } = "";
    public override string ToString() => Display;
}

public sealed class ChromiumTabRow : INotifyPropertyChanged
{
    private bool _isSelected;
    public bool IsSelected
    {
        get => _isSelected;
        set { if (_isSelected != value) { _isSelected = value; PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(IsSelected))); } }
    }
    public string Via { get; init; } = "UIA";
    public string ProcName { get; init; } = "";
    public IntPtr WindowHandle { get; init; }
    public string WindowTitle { get; init; } = "";
    public string RuntimeIdKey { get; init; } = "";
    public string TabTitle { get; init; } = "";
    public string Url { get; init; } = "";
    public string CdpWsUrl { get; init; } = "";
    public bool IsGameTab { get; init; }
    public string GameBadge => IsGameTab ? "🎮 遊戲分頁" : "其他";
    public SolidColorBrush GameBrush => IsGameTab ? Fmt.BrushOf("#34D399") : Fmt.BrushOf("#6E84A3");
    public string MatchedCharName { get; init; } = "—";

    public event PropertyChangedEventHandler? PropertyChanged;
}
