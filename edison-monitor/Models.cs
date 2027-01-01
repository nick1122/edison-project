using System.Collections.Concurrent;
using System.ComponentModel;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Windows;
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

public sealed class FlexibleBoolConverter : JsonConverter<bool>
{
    public override bool Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        return reader.TokenType switch
        {
            JsonTokenType.True => true,
            JsonTokenType.False => false,
            JsonTokenType.Null => false,
            JsonTokenType.Number => reader.TryGetInt64(out var lv) ? lv != 0 : (reader.TryGetDouble(out var dv) && dv != 0),
            JsonTokenType.String => reader.GetString()?.Trim().ToLowerInvariant() is "true" or "1" or "yes" or "on",
            _ => false
        };
    }

    public override void Write(Utf8JsonWriter writer, bool value, JsonSerializerOptions options)
        => writer.WriteBooleanValue(value);
}

public sealed class SyncKeyConfig
{
    [JsonPropertyName("token")] public string? Token { get; set; }
    [JsonPropertyName("port")] public int Port { get; set; } = 38945;
}

public sealed class RemoteNodeProfileSync
{
    [JsonPropertyName("ok"), JsonConverter(typeof(FlexibleBoolConverter))] public bool Ok { get; set; }
    [JsonPropertyName("secrets"), JsonConverter(typeof(FlexibleBoolConverter))] public bool Secrets { get; set; }
    [JsonPropertyName("lastSyncAt")] public long LastSyncAt { get; set; }
    [JsonPropertyName("lastCheckAt")] public long LastCheckAt { get; set; }
    [JsonPropertyName("remoteRev")] public int RemoteRev { get; set; }
    [JsonPropertyName("pulls")] public int Pulls { get; set; }
    [JsonPropertyName("pushes")] public int Pushes { get; set; }
    [JsonPropertyName("secretPulls")] public int SecretPulls { get; set; }
    [JsonPropertyName("secretPushes")] public int SecretPushes { get; set; }
    [JsonPropertyName("failStreak")] public int FailStreak { get; set; }
    [JsonPropertyName("lastScriptPushVer")] public string LastScriptPushVer { get; set; } = "";
    [JsonPropertyName("error")] public string Error { get; set; } = "";
}

public sealed class RemoteNodeSummary
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("host")] public string Host { get; set; } = "";
    [JsonPropertyName("publicIp")] public string PublicIp { get; set; } = "";
    [JsonPropertyName("connected")] public bool Connected { get; set; }
    [JsonPropertyName("reconnecting")] public bool Reconnecting { get; set; }
    [JsonPropertyName("charCount")] public int CharCount { get; set; }
    [JsonPropertyName("serverVersion")] public string ServerVersion { get; set; } = "";
    [JsonPropertyName("lastRxAt")] public long LastRxAt { get; set; }
    [JsonPropertyName("rxAgeSec")] public int RxAgeSec { get; set; } = -1;
    [JsonPropertyName("sshActive")] public bool SshActive { get; set; }
    [JsonPropertyName("wsConnected")] public bool WsConnected { get; set; }
    [JsonPropertyName("rttMs")] public int RttMs { get; set; }
    [JsonPropertyName("rttAvgMs")] public int RttAvgMs { get; set; }
    [JsonPropertyName("transport")] public string Transport { get; set; } = "";
    [JsonPropertyName("quality")] public string Quality { get; set; } = "";
    [JsonPropertyName("wsReconnects")] public int WsReconnects { get; set; }
    [JsonPropertyName("sshReconnects")] public int SshReconnects { get; set; }
    [JsonPropertyName("lastSnapKb")] public double LastSnapKb { get; set; }
    [JsonPropertyName("connectedSinceAt")] public long ConnectedSinceAt { get; set; }
    [JsonPropertyName("lastError")] public string LastError { get; set; } = "";
    [JsonPropertyName("profileSync")] public RemoteNodeProfileSync? ProfileSync { get; set; }
}

public sealed class ServerSecurityStatus
{
    [JsonPropertyName("loopbackMetaOnly")] public bool LoopbackMetaOnly { get; set; }
    [JsonPropertyName("remoteMonitorAuth")] public bool RemoteMonitorAuth { get; set; }
    [JsonPropertyName("aiCliAllowlist")] public bool AiCliAllowlist { get; set; }
    [JsonPropertyName("aiKeyMasked")] public bool AiKeyMasked { get; set; }
    [JsonPropertyName("vaultHealthy")] public bool VaultHealthy { get; set; } = true;
}

public sealed class ServerStabilityStatus
{
    [JsonPropertyName("uncaughtCount")] public int UncaughtCount { get; set; }
    [JsonPropertyName("unhandledRejectionCount")] public int UnhandledRejectionCount { get; set; }
    [JsonPropertyName("requestErrorCount")] public int RequestErrorCount { get; set; }
    [JsonPropertyName("elLagMs")] public int ElLagMs { get; set; }
    [JsonPropertyName("elLagMaxMs")] public int ElLagMaxMs { get; set; }
    [JsonPropertyName("lastErrorAt")] public long LastErrorAt { get; set; }
    [JsonPropertyName("lastErrorMsg")] public string LastErrorMsg { get; set; } = "";
}

public sealed class MonitorServerStats
{
    [JsonPropertyName("wsSquadTotal")] public int WsSquadTotal { get; set; }
    [JsonPropertyName("wsMonitorTotal")] public int WsMonitorTotal { get; set; }
    [JsonPropertyName("channelCount")] public int ChannelCount { get; set; }
    [JsonPropertyName("profileCount")] public int ProfileCount { get; set; }
    [JsonPropertyName("secretCount")] public int SecretCount { get; set; }
    [JsonPropertyName("accountVaultCount")] public int AccountVaultCount { get; set; }
    [JsonPropertyName("rev")] public int Rev { get; set; }
    [JsonPropertyName("uptimeSec")] public long UptimeSec { get; set; }
    [JsonPropertyName("pid")] public int Pid { get; set; }
    [JsonPropertyName("nodeVersion")] public string NodeVersion { get; set; } = "";
    [JsonPropertyName("platform")] public string Platform { get; set; } = "";
    [JsonPropertyName("cpuCount")] public int CpuCount { get; set; }
    [JsonPropertyName("rssMb")] public double RssMb { get; set; }
    [JsonPropertyName("heapUsedMb")] public double HeapUsedMb { get; set; }
    [JsonPropertyName("heapTotalMb")] public double HeapTotalMb { get; set; }
    [JsonPropertyName("sysFreeMemMb")] public long SysFreeMemMb { get; set; }
    [JsonPropertyName("sysTotalMemMb")] public long SysTotalMemMb { get; set; }
    [JsonPropertyName("scriptSha1")] public string ScriptSha1 { get; set; } = "";
    [JsonPropertyName("scriptSizeKb")] public int ScriptSizeKb { get; set; }
    [JsonPropertyName("loaderVersion")] public string LoaderVersion { get; set; } = "";
    [JsonPropertyName("backupCount")] public int BackupCount { get; set; }
    [JsonPropertyName("latestBackupAt")] public long LatestBackupAt { get; set; }
    [JsonPropertyName("latestBackupName")] public string LatestBackupName { get; set; } = "";
    [JsonPropertyName("security")] public ServerSecurityStatus? Security { get; set; }
    [JsonPropertyName("stability")] public ServerStabilityStatus? Stability { get; set; }
    [JsonPropertyName("nodePublicIp")] public string NodePublicIp { get; set; } = "";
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
    [JsonPropertyName("antPortal")] public bool AntPortal { get; set; }
    [JsonPropertyName("oumPortal")] public bool OumPortal { get; set; }
    [JsonPropertyName("cav450Portal")] public bool Cav450Portal { get; set; }
    [JsonPropertyName("lasPortal")] public bool LasPortal { get; set; }
    [JsonPropertyName("multiHop")] public bool MultiHop { get; set; }
    [JsonPropertyName("portalX")] public int? PortalX { get; set; }
    [JsonPropertyName("portalY")] public int? PortalY { get; set; }
    [JsonPropertyName("routeHint")] public string RouteHint { get; set; } = "";
}

public sealed class GroupHuntPresetOption
{
    public string Key { get; init; } = "manual";
    public string Kind { get; init; } = "manual"; // manual | bookmark | teleport
    public int TeleportId { get; init; }
    public int ToiFloor { get; init; }
    public bool IsAntPortal { get; init; }
    public bool IsOumPortal { get; init; }
    public int? MapId { get; init; }
    public int? X { get; init; }
    public int? Y { get; init; }
    public string SpotName { get; init; } = "";
    public string DefaultAutoMode { get; init; } = "";
    public string SearchText { get; init; } = "";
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

public sealed class MonitorHumanPolicy
{
    [JsonPropertyName("autoSyncClients")] public bool AutoSyncClients { get; set; } = false;
    [JsonPropertyName("strictSameIp")] public bool StrictSameIp { get; set; } = true;
    [JsonPropertyName("antiStackCoords")] public bool AntiStackCoords { get; set; } = true;
    [JsonPropertyName("antiStackRadius")] public int AntiStackRadius { get; set; } = 2;
    [JsonPropertyName("humanizeAutoLoops")] public bool HumanizeAutoLoops { get; set; } = true;
    [JsonPropertyName("circadianDrift")] public bool CircadianDrift { get; set; } = true;
    [JsonPropertyName("windowSwitchPause")] public bool WindowSwitchPause { get; set; } = true;
    [JsonPropertyName("behaviorDiversity")] public bool BehaviorDiversity { get; set; } = true;
    [JsonPropertyName("humanAutoBreakOn")] public bool HumanAutoBreakOn { get; set; } = true;
    [JsonPropertyName("humanThresholdDriftOn")] public bool HumanThresholdDriftOn { get; set; } = true;
    [JsonPropertyName("humanPostKillJitterOn")] public bool HumanPostKillJitterOn { get; set; } = true;
    [JsonPropertyName("humanCombatOn")] public bool HumanCombatOn { get; set; } = false;
    [JsonPropertyName("humanFormationOn")] public bool HumanFormationOn { get; set; } = false;
}

public sealed class MonitorHumanRiskItem
{
    [JsonPropertyName("level")] public string Level { get; set; } = "info";
    [JsonPropertyName("msg")] public string Msg { get; set; } = "";
}

public sealed class MonitorHumanIpGroup
{
    [JsonPropertyName("ipMasked")] public string IpMasked { get; set; } = "";
    [JsonPropertyName("count")] public int Count { get; set; }
    [JsonPropertyName("chars")] public List<string>? Chars { get; set; }
}

public sealed class MonitorHumanDispatchRec
{
    [JsonPropertyName("at")] public long At { get; set; }
    [JsonPropertyName("action")] public string Action { get; set; } = "";
    [JsonPropertyName("profile")] public string Profile { get; set; } = "";
    [JsonPropertyName("count")] public int Count { get; set; }
    [JsonPropertyName("spanMs")] public int SpanMs { get; set; }
    [JsonPropertyName("ipGuards")] public int IpGuards { get; set; }
    [JsonPropertyName("tabPads")] public int TabPads { get; set; }
    [JsonPropertyName("antiStack")] public int AntiStack { get; set; }
    [JsonPropertyName("wavePauses")] public int WavePauses { get; set; }
    [JsonPropertyName("diversity")] public int Diversity { get; set; }
}

public sealed class MonitorHumanAudit
{
    [JsonPropertyName("startedAt")] public long StartedAt { get; set; }
    [JsonPropertyName("totalDispatches")] public int TotalDispatches { get; set; }
    [JsonPropertyName("ipCollisionsAvoided")] public int IpCollisionsAvoided { get; set; }
    [JsonPropertyName("hubIpGuards")] public int HubIpGuards { get; set; }
    [JsonPropertyName("tabCooldownPads")] public int TabCooldownPads { get; set; }
    [JsonPropertyName("antiStackApplied")] public int AntiStackApplied { get; set; }
    [JsonPropertyName("wavePausesApplied")] public int WavePausesApplied { get; set; }
    [JsonPropertyName("diversityApplied")] public int DiversityApplied { get; set; }
    [JsonPropertyName("autoSyncedTabs")] public int AutoSyncedTabs { get; set; }
    [JsonPropertyName("autoLoopHumanized")] public int AutoLoopHumanized { get; set; }
    [JsonPropertyName("lastAutoSyncAt")] public long LastAutoSyncAt { get; set; }
    [JsonPropertyName("recentDispatches")] public List<MonitorHumanDispatchRec>? RecentDispatches { get; set; }
}

public sealed class MonitorHumanProfileState
{
    [JsonPropertyName("profile")] public string Profile { get; set; } = "natural";
    [JsonPropertyName("label")] public string Label { get; set; } = "🧑 標準擬人";
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }
    [JsonPropertyName("sameIpGapMs")] public int SameIpGapMs { get; set; }
    [JsonPropertyName("circadianMult")] public double CircadianMult { get; set; } = 1.0;
    [JsonPropertyName("ultradianMult")] public double UltradianMult { get; set; } = 1.0;
    [JsonPropertyName("effectiveTempoMult")] public double EffectiveTempoMult { get; set; } = 1.0;
    [JsonPropertyName("score")] public int Score { get; set; }
    [JsonPropertyName("onlineCount")] public int OnlineCount { get; set; }
    [JsonPropertyName("syncedCount")] public int SyncedCount { get; set; }
    [JsonPropertyName("mismatchedCount")] public int MismatchedCount { get; set; }
    [JsonPropertyName("mismatchedNames")] public List<string>? MismatchedNames { get; set; }
    [JsonPropertyName("sharedIpGroups")] public int SharedIpGroups { get; set; }
    [JsonPropertyName("ipGroups")] public List<MonitorHumanIpGroup>? IpGroups { get; set; }
    [JsonPropertyName("totalBreaks")] public int TotalBreaks { get; set; }
    [JsonPropertyName("breakingNow")] public int BreakingNow { get; set; }
    [JsonPropertyName("personaMin")] public double PersonaMin { get; set; } = 1.0;
    [JsonPropertyName("personaMax")] public double PersonaMax { get; set; } = 1.0;
    [JsonPropertyName("policy")] public MonitorHumanPolicy? Policy { get; set; }
    [JsonPropertyName("risks")] public List<MonitorHumanRiskItem>? Risks { get; set; }
    [JsonPropertyName("audit")] public MonitorHumanAudit? Audit { get; set; }
}

public sealed class MonitorAutoPartyState
{
    [JsonPropertyName("enabled")] public bool Enabled { get; set; }
    [JsonPropertyName("leaderCharKey")] public string LeaderCharKey { get; set; } = "auto";
    [JsonPropertyName("resolvedLeaderKey")] public string ResolvedLeaderKey { get; set; } = "";
    [JsonPropertyName("resolvedLeaderName")] public string ResolvedLeaderName { get; set; } = "";
    [JsonPropertyName("resolvedLeaderDisplay")] public string ResolvedLeaderDisplay { get; set; } = "";
    [JsonPropertyName("resolvedLeaderServer")] public string ResolvedLeaderServer { get; set; } = "";
    [JsonPropertyName("leaderCount")] public int LeaderCount { get; set; }
    [JsonPropertyName("leaderReady")] public bool LeaderReady { get; set; }
    [JsonPropertyName("leaderPartyCount")] public int LeaderPartyCount { get; set; }
    [JsonPropertyName("leaderRecruitOpen")] public bool LeaderRecruitOpen { get; set; }
    [JsonPropertyName("preferRecruit")] public bool PreferRecruit { get; set; } = true;
    [JsonPropertyName("autoCloseRecruit")] public bool AutoCloseRecruit { get; set; } = true;
    [JsonPropertyName("resumeAutoAfterJoin")] public bool ResumeAutoAfterJoin { get; set; } = true;
    [JsonPropertyName("needJoinCount")] public int NeedJoinCount { get; set; }
    [JsonPropertyName("seekingCount")] public int SeekingCount { get; set; }
    [JsonPropertyName("statusText")] public string StatusText { get; set; } = "";
    [JsonPropertyName("lastNote")] public string LastNote { get; set; } = "";
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }
}

public sealed class AutoPartyLeaderOption : IEquatable<AutoPartyLeaderOption>
{
    public string Key { get; init; } = "auto";
    public string Display { get; init; } = "";
    public override string ToString() => Display;
    public bool Equals(AutoPartyLeaderOption? other) =>
        other is not null && string.Equals(Key, other.Key, StringComparison.Ordinal) && string.Equals(Display, other.Display, StringComparison.Ordinal);
    public override bool Equals(object? obj) => Equals(obj as AutoPartyLeaderOption);
    public override int GetHashCode() => HashCode.Combine(Key, Display);
}

public sealed class SpotMapBehavior
{
    [JsonPropertyName("formation")] public string Formation { get; set; } = "spread"; // spread | tight | anchor | roam
    [JsonPropertyName("spreadRadius")] public int SpreadRadius { get; set; } = 2;
    [JsonPropertyName("patrolRadius")] public int PatrolRadius { get; set; } = 16;
    [JsonPropertyName("arriveRadius")] public int ArriveRadius { get; set; } = 2;
    [JsonPropertyName("autoPartyMode")] public string AutoPartyMode { get; set; } = "keep"; // keep | stay-party | solo
    [JsonPropertyName("pvpPolicy")] public string PvpPolicy { get; set; } = "evade-backup"; // normal | evade-backup | counter-pk | peaceful
    [JsonPropertyName("preferredClasses")] public string PreferredClasses { get; set; } = "all"; // all | ranged | melee
    [JsonPropertyName("maxCharsPerSpot")] public int MaxCharsPerSpot { get; set; }
}

public sealed class SpotGuardPolicy
{
    [JsonPropertyName("driftMode")] public string DriftMode { get; set; } = "";
    [JsonPropertyName("driftRadius")] public int? DriftRadius { get; set; }
    [JsonPropertyName("freeHuntReturnMin")] public int FreeHuntReturnMin { get; set; } = 10;
    [JsonPropertyName("countLeashAsDrift")] public bool CountLeashAsDrift { get; set; }
    [JsonPropertyName("routePolicy")] public string RoutePolicy { get; set; } = "";
    [JsonPropertyName("maxReturns")] public int? MaxReturns { get; set; }
    [JsonPropertyName("retryDelaySec")] public int? RetryDelaySec { get; set; }
    [JsonPropertyName("onLimitAction")] public string OnLimitAction { get; set; } = "fallback";
    [JsonPropertyName("minHpToReturnPct")] public int MinHpToReturnPct { get; set; } = 60;
    [JsonPropertyName("minMpToReturnPct")] public int MinMpToReturnPct { get; set; }
    [JsonPropertyName("maxWeightToDepartPct")] public int MaxWeightToDepartPct { get; set; }
    [JsonPropertyName("minGoldToDepart")] public long MinGoldToDepart { get; set; }
    [JsonPropertyName("switchBackupOnPvpTown")] public bool SwitchBackupOnPvpTown { get; set; } = true;
    [JsonPropertyName("autoReturnPrimaryMin")] public int AutoReturnPrimaryMin { get; set; }
    [JsonPropertyName("backupPvpAction")] public string BackupPvpAction { get; set; } = "rest";
    [JsonPropertyName("lowYieldFailoverMin")] public int LowYieldFailoverMin { get; set; }
    [JsonPropertyName("minKillsPer10m")] public int MinKillsPer10m { get; set; } = 2;
    [JsonPropertyName("maxCrowdPlayers")] public int MaxCrowdPlayers { get; set; }
    [JsonPropertyName("crowdFailoverMin")] public int CrowdFailoverMin { get; set; } = 5;
    [JsonPropertyName("evadeHostilesCount")] public int EvadeHostilesCount { get; set; }
    [JsonPropertyName("rotateIntervalMin")] public int RotateIntervalMin { get; set; }
    [JsonPropertyName("minHpPotsToDepart")] public int MinHpPotsToDepart { get; set; }
    [JsonPropertyName("minTpScrollsToDepart")] public int MinTpScrollsToDepart { get; set; }
    [JsonPropertyName("scheduleEnabled")] public bool ScheduleEnabled { get; set; }
    [JsonPropertyName("activeHours")] public string ActiveHours { get; set; } = "00:00-24:00";
}

public sealed class SpotLocationAnalytics
{
    [JsonPropertyName("histAvgGoldPerHour")] public long HistAvgGoldPerHour { get; set; }
    [JsonPropertyName("histAvgExpPerHour")] public long HistAvgExpPerHour { get; set; }
    [JsonPropertyName("histAvgKillsPerHour")] public int HistAvgKillsPerHour { get; set; }
    [JsonPropertyName("histHuntMinutes")] public int HistHuntMinutes { get; set; }
    [JsonPropertyName("histPvpPerHour")] public double HistPvpPerHour { get; set; }
    [JsonPropertyName("avgCrowd")] public double AvgCrowd { get; set; }
    [JsonPropertyName("bestClass")] public string BestClass { get; set; } = "all";
    [JsonPropertyName("efficiencyScore")] public int EfficiencyScore { get; set; }
    [JsonPropertyName("grade")] public string Grade { get; set; } = "";
    [JsonPropertyName("samples")] public int Samples { get; set; }
    [JsonPropertyName("peakGoldPerHour")] public long PeakGoldPerHour { get; set; }
    [JsonPropertyName("recentGoldTrend")] public List<long>? RecentGoldTrend { get; set; }
}

public sealed class CustomLocationItem
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("mapId")] public int MapId { get; set; }
    [JsonPropertyName("mapName")] public string MapName { get; set; } = "";
    [JsonPropertyName("x")] public int? X { get; set; }
    [JsonPropertyName("y")] public int? Y { get; set; }
    [JsonPropertyName("teleportId")] public int TeleportId { get; set; }
    [JsonPropertyName("toiFloor")] public int ToiFloor { get; set; }
    [JsonPropertyName("defaultAutoMode")] public string DefaultAutoMode { get; set; } = "game";
    [JsonPropertyName("category")] public string Category { get; set; } = "練功";
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    [JsonPropertyName("pinned")] public bool Pinned { get; set; }
    [JsonPropertyName("useCount")] public int UseCount { get; set; }
    [JsonPropertyName("lastUsedAt")] public long LastUsedAt { get; set; }
    [JsonPropertyName("priority")] public int Priority { get; set; } = 5;
    [JsonPropertyName("groupTag")] public string GroupTag { get; set; } = "";
    [JsonPropertyName("fallbackSpotId")] public string FallbackSpotId { get; set; } = "";
    [JsonPropertyName("behavior")] public SpotMapBehavior? Behavior { get; set; }
    [JsonPropertyName("guardPolicy")] public SpotGuardPolicy? GuardPolicy { get; set; }
    [JsonPropertyName("nativeAutoPreset")] public string NativeAutoPreset { get; set; } = "";
    [JsonPropertyName("nativeAutoConfig")] public JsonElement? NativeAutoConfig { get; set; }
    [JsonPropertyName("analytics")] public SpotLocationAnalytics? Analytics { get; set; }
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }
}

public sealed class MoveAllDestOption
{
    public string Key { get; init; } = "manual";
    public string Kind { get; init; } = "manual";
    public string Display { get; init; } = "";
    public string SearchText { get; init; } = "";
    public int? MapId { get; init; }
    public int? X { get; init; }
    public int? Y { get; init; }
    public int TeleportId { get; init; }
    public int ToiFloor { get; init; }
    public bool IsAntPortal { get; init; }
    public bool IsOumPortal { get; init; }
    public string SpotName { get; init; } = "";
    public string TargetTabId { get; init; } = "";
    public string TargetCharKey { get; init; } = "";
    public string TargetCharName { get; init; } = "";
    public string DefaultAutoMode { get; init; } = "none";
    public override string ToString() => Display;
}

public sealed class MonitorFollowCharMemberItem
{
    [JsonPropertyName("tabId")] public string TabId { get; set; } = "";
    [JsonPropertyName("charKey")] public string CharKey { get; set; } = "";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("server")] public string Server { get; set; } = "";
    [JsonPropertyName("state")] public string State { get; set; } = "";
    [JsonPropertyName("stage")] public string Stage { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("status")] public string Status { get; set; } = "";
    [JsonPropertyName("curLoc")] public string CurLoc { get; set; } = "";
    [JsonPropertyName("mapId")] public int? MapId { get; set; }
    [JsonPropertyName("dist")] public int? Dist { get; set; }
    [JsonPropertyName("dropped")] public bool Dropped { get; set; }
    [JsonPropertyName("reattachCount")] public int ReattachCount { get; set; }
}

public sealed class MonitorFollowCharState
{
    [JsonPropertyName("active")] public bool Active { get; set; }
    [JsonPropertyName("targetTabId")] public string TargetTabId { get; set; } = "";
    [JsonPropertyName("targetCharKey")] public string TargetCharKey { get; set; } = "";
    [JsonPropertyName("targetCharId")] public long TargetCharId { get; set; }
    [JsonPropertyName("targetCharName")] public string TargetCharName { get; set; } = "";
    [JsonPropertyName("targetServer")] public string TargetServer { get; set; } = "s2";
    [JsonPropertyName("mode")] public string Mode { get; set; } = "strict";
    [JsonPropertyName("followDist")] public int FollowDist { get; set; } = 2;
    [JsonPropertyName("crossMap")] public bool CrossMap { get; set; } = true;
    [JsonPropertyName("followerCount")] public int FollowerCount { get; set; }
    [JsonPropertyName("activeFollowerCount")] public int ActiveFollowerCount { get; set; }
    [JsonPropertyName("followingCount")] public int FollowingCount { get; set; }
    [JsonPropertyName("assistCount")] public int AssistCount { get; set; }
    [JsonPropertyName("chasingCount")] public int ChasingCount { get; set; }
    [JsonPropertyName("crossMapCount")] public int CrossMapCount { get; set; }
    [JsonPropertyName("pausedCount")] public int PausedCount { get; set; }
    [JsonPropertyName("droppedCount")] public int DroppedCount { get; set; }
    [JsonPropertyName("targetOnline")] public bool TargetOnline { get; set; }
    [JsonPropertyName("targetMapId")] public int? TargetMapId { get; set; }
    [JsonPropertyName("targetMapName")] public string TargetMapName { get; set; } = "";
    [JsonPropertyName("targetX")] public int? TargetX { get; set; }
    [JsonPropertyName("targetY")] public int? TargetY { get; set; }
    [JsonPropertyName("statusText")] public string StatusText { get; set; } = "⏸ 未啟用全體跟隨";
    [JsonPropertyName("members")] public List<MonitorFollowCharMemberItem>? Members { get; set; }
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }
}

public sealed class FollowCharTargetOption
{
    public string Key { get; init; } = "";
    public string TabId { get; init; } = "";
    public string CharKey { get; init; } = "";
    public string CharName { get; init; } = "";
    public string Display { get; init; } = "";
    public override string ToString() => Display;
}

public sealed class MonitorMoveAllMemberItem
{
    [JsonPropertyName("tabId")] public string TabId { get; set; } = "";
    [JsonPropertyName("charKey")] public string CharKey { get; set; } = "";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("server")] public string Server { get; set; } = "";
    [JsonPropertyName("status")] public string Status { get; set; } = "";
    [JsonPropertyName("code")] public string Code { get; set; } = "";
    [JsonPropertyName("category")] public string Category { get; set; } = "";
    [JsonPropertyName("reason")] public string Reason { get; set; } = "";
    [JsonPropertyName("stage")] public string Stage { get; set; } = "";
    [JsonPropertyName("curLoc")] public string CurLoc { get; set; } = "";
    [JsonPropertyName("mapId")] public int? MapId { get; set; }
    [JsonPropertyName("targetMapId")] public int? TargetMapId { get; set; }
    [JsonPropertyName("x")] public int? X { get; set; }
    [JsonPropertyName("y")] public int? Y { get; set; }
    [JsonPropertyName("dist")] public int? Dist { get; set; }
    [JsonPropertyName("online")] public bool Online { get; set; }
    [JsonPropertyName("dead")] public bool Dead { get; set; }
    [JsonPropertyName("pk")] public bool Pk { get; set; }
    [JsonPropertyName("retryable")] public bool Retryable { get; set; }
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }
}

public sealed class MonitorMoveAllState
{
    [JsonPropertyName("active")] public bool Active { get; set; }
    [JsonPropertyName("missionId")] public string MissionId { get; set; } = "";
    [JsonPropertyName("kind")] public string Kind { get; set; } = "";
    [JsonPropertyName("destLabel")] public string DestLabel { get; set; } = "";
    [JsonPropertyName("autoMode")] public string AutoMode { get; set; } = "none";
    [JsonPropertyName("modeLabel")] public string ModeLabel { get; set; } = "";
    [JsonPropertyName("mapId")] public int? MapId { get; set; }
    [JsonPropertyName("x")] public int? X { get; set; }
    [JsonPropertyName("y")] public int? Y { get; set; }
    [JsonPropertyName("startedAt")] public long StartedAt { get; set; }
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }
    [JsonPropertyName("elapsedSec")] public int ElapsedSec { get; set; }
    [JsonPropertyName("totalCount")] public int TotalCount { get; set; }
    [JsonPropertyName("moverCount")] public int MoverCount { get; set; }
    [JsonPropertyName("arrivedCount")] public int ArrivedCount { get; set; }
    [JsonPropertyName("movingCount")] public int MovingCount { get; set; }
    [JsonPropertyName("queuedCount")] public int QueuedCount { get; set; }
    [JsonPropertyName("unarrivedCount")] public int UnarrivedCount { get; set; }
    [JsonPropertyName("selfCount")] public int SelfCount { get; set; }
    [JsonPropertyName("excludedUncheckedCount")] public int ExcludedUncheckedCount { get; set; }
    [JsonPropertyName("retryableCount")] public int RetryableCount { get; set; }
    [JsonPropertyName("autoRetryingCount")] public int AutoRetryingCount { get; set; }
    [JsonPropertyName("allArrived")] public bool AllArrived { get; set; }
    [JsonPropertyName("statusText")] public string StatusText { get; set; } = "";
    [JsonPropertyName("reasonSummary")] public string ReasonSummary { get; set; } = "";
    [JsonPropertyName("members")] public List<MonitorMoveAllMemberItem>? Members { get; set; }
}

public sealed class DeviceIpDupDeviceItem
{
    [JsonPropertyName("key")] public string Key { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("count")] public int Count { get; set; }
    [JsonPropertyName("sameFpMax")] public int SameFpMax { get; set; }
    [JsonPropertyName("uniqueFpCount")] public int UniqueFpCount { get; set; }
    [JsonPropertyName("charNames")] public List<string>? CharNames { get; set; }
    [JsonPropertyName("tabIds")] public List<string>? TabIds { get; set; }
    [JsonPropertyName("charKeys")] public List<string>? CharKeys { get; set; }
}

public sealed class DeviceIpDupIpItem
{
    [JsonPropertyName("ip")] public string Ip { get; set; } = "";
    [JsonPropertyName("count")] public int Count { get; set; }
    [JsonPropertyName("nodeFallbackCount")] public int NodeFallbackCount { get; set; }
    [JsonPropertyName("charNames")] public List<string>? CharNames { get; set; }
    [JsonPropertyName("tabIds")] public List<string>? TabIds { get; set; }
    [JsonPropertyName("charKeys")] public List<string>? CharKeys { get; set; }
}

public sealed class DeviceIpExposedItem
{
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("tabId")] public string TabId { get; set; } = "";
    [JsonPropertyName("charKey")] public string CharKey { get; set; } = "";
    [JsonPropertyName("devSpec")] public string DevSpec { get; set; } = "";
}

public sealed class DeviceIpFpCollisionItem
{
    [JsonPropertyName("fp")] public string Fp { get; set; } = "";
    [JsonPropertyName("count")] public int Count { get; set; }
    [JsonPropertyName("browserCount")] public int BrowserCount { get; set; }
    [JsonPropertyName("kind")] public string Kind { get; set; } = "";
    [JsonPropertyName("charNames")] public List<string>? CharNames { get; set; }
    [JsonPropertyName("tabIds")] public List<string>? TabIds { get; set; }
    [JsonPropertyName("charKeys")] public List<string>? CharKeys { get; set; }
}

public sealed class DeviceIpAuditState
{
    [JsonPropertyName("warn")] public bool Warn { get; set; }
    [JsonPropertyName("threshold")] public int Threshold { get; set; } = 3;
    [JsonPropertyName("auditedCount")] public int AuditedCount { get; set; }
    [JsonPropertyName("hiddenAuditedCount")] public int HiddenAuditedCount { get; set; }
    [JsonPropertyName("uniqueDeviceCount")] public int UniqueDeviceCount { get; set; }
    [JsonPropertyName("uniqueIpCount")] public int UniqueIpCount { get; set; }
    [JsonPropertyName("maxSameDevice")] public int MaxSameDevice { get; set; }
    [JsonPropertyName("maxSameIp")] public int MaxSameIp { get; set; }
    [JsonPropertyName("exposedRealCount")] public int ExposedRealCount { get; set; }
    [JsonPropertyName("exposedRealChars")] public List<DeviceIpExposedItem>? ExposedRealChars { get; set; }
    [JsonPropertyName("deepHardenedCount")] public int DeepHardenedCount { get; set; }
    [JsonPropertyName("needsReloadIdentityCount")] public int NeedsReloadIdentityCount { get; set; }
    [JsonPropertyName("dupDevices")] public List<DeviceIpDupDeviceItem>? DupDevices { get; set; }
    [JsonPropertyName("dupIps")] public List<DeviceIpDupIpItem>? DupIps { get; set; }
    [JsonPropertyName("fpCollisions")] public List<DeviceIpFpCollisionItem>? FpCollisions { get; set; }
    [JsonPropertyName("summaryText")] public string SummaryText { get; set; } = "";
}

public sealed class MonitorSnapshot
{
    [JsonPropertyName("bootId")] public string? BootId { get; set; }
    [JsonIgnore] internal long ReceivedTick { get; } = Environment.TickCount64;
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("delta")] public bool Delta { get; set; }
    [JsonPropertyName("type")] public string? Type { get; set; }
    [JsonPropertyName("now")] public long Now { get; set; }
    [JsonPropertyName("serverVersion")] public string? ServerVersion { get; set; }
    [JsonPropertyName("serverStats")] public MonitorServerStats? ServerStats { get; set; }
    [JsonPropertyName("deviceIpAudit")] public DeviceIpAuditState? DeviceIpAudit { get; set; }
    [JsonPropertyName("bagCatalog")] public BagCatalogState? BagCatalog { get; set; }
    [JsonPropertyName("petCatalog")] public PetCatalogState? PetCatalog { get; set; }
    [JsonPropertyName("summary")] public MonitorSummary? Summary { get; set; }
    [JsonPropertyName("characters")] public List<CharacterTelemetry>? Characters { get; set; }
    [JsonPropertyName("squadTraces")] public List<SquadCmdTrace>? SquadTraces { get; set; }
    [JsonPropertyName("huntBookmarks")] public List<HuntBookmarkItem>? HuntBookmarks { get; set; }
    [JsonPropertyName("huntTeleports")] public List<HuntTeleportItem>? HuntTeleports { get; set; }
    [JsonPropertyName("customLocations")] public List<CustomLocationItem>? CustomLocations { get; set; }
    [JsonPropertyName("recentLocations")] public List<CustomLocationItem>? RecentLocations { get; set; }
    [JsonPropertyName("groupAutoPresets")] public List<GroupAutoPresetItem>? GroupAutoPresets { get; set; }
    [JsonPropertyName("groupAutoActive")] public JsonElement? GroupAutoActive { get; set; }
    [JsonPropertyName("findSightings")] public List<FindSpottedEvent>? FindSightings { get; set; }
    [JsonPropertyName("accountFilter")] public AccountFilterConfig? AccountFilter { get; set; }
    [JsonPropertyName("loginSummary")] public LoginAccountsSummary? LoginSummary { get; set; }
    [JsonPropertyName("autoRevive")] public MonitorAutoReviveState? AutoRevive { get; set; }
    [JsonPropertyName("hitReturn")] public MonitorHitReturnState? HitReturn { get; set; }
    [JsonPropertyName("sustainedMode")] public MonitorSustainedModeState? SustainedMode { get; set; }
    [JsonPropertyName("charSpots")] public MonitorCharSpotsState? CharSpots { get; set; }
    [JsonPropertyName("humanProfile")] public MonitorHumanProfileState? HumanProfile { get; set; }
    [JsonPropertyName("autoParty")] public MonitorAutoPartyState? AutoParty { get; set; }
    [JsonPropertyName("followChar")] public MonitorFollowCharState? FollowChar { get; set; }
    [JsonPropertyName("moveAll")] public MonitorMoveAllState? MoveAll { get; set; }
    [JsonPropertyName("treasureAlerts")] public MonitorTreasureAlertsState? TreasureAlerts { get; set; }
    [JsonPropertyName("attackerBlacklist")] public MonitorAttackerBlacklistState? AttackerBlacklist { get; set; }
    [JsonPropertyName("aiControl")] public MonitorAiControlBrief? AiControl { get; set; }
}

public sealed class TreasureAlertItem
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("itemName")] public string ItemName { get; set; } = "";
    [JsonPropertyName("matchedKeyword")] public string MatchedKeyword { get; set; } = "";
    [JsonPropertyName("count")] public int Count { get; set; } = 1;
    [JsonPropertyName("bless")] public int Bless { get; set; } = 1;
    [JsonPropertyName("en")] public int En { get; set; }
    [JsonPropertyName("cat")] public string Cat { get; set; } = "";
    [JsonPropertyName("tabId")] public string TabId { get; set; } = "";
    [JsonPropertyName("charKey")] public string CharKey { get; set; } = "";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("hostLabel")] public string HostLabel { get; set; } = "";
    [JsonPropertyName("server")] public string Server { get; set; } = "";
    [JsonPropertyName("mapId")] public int? MapId { get; set; }
    [JsonPropertyName("mapName")] public string MapName { get; set; } = "";
    [JsonPropertyName("x")] public int? X { get; set; }
    [JsonPropertyName("y")] public int? Y { get; set; }
    [JsonPropertyName("at")] public long At { get; set; }
    [JsonPropertyName("acked")] public bool Acked { get; set; }
}

public sealed class MonitorTreasureAlertsState
{
    [JsonPropertyName("keywords")] public List<string>? Keywords { get; set; }
    [JsonPropertyName("unackedCount")] public int UnackedCount { get; set; }
    [JsonPropertyName("totalCount")] public int TotalCount { get; set; }
    [JsonPropertyName("items")] public List<TreasureAlertItem>? Items { get; set; }
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }
}

public sealed class AttackerBlacklistItem
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("clan")] public string Clan { get; set; } = "";
    [JsonPropertyName("server")] public string Server { get; set; } = "s2";
    [JsonPropertyName("hitCount")] public int HitCount { get; set; }
    [JsonPropertyName("totalDamage")] public long TotalDamage { get; set; }
    [JsonPropertyName("lastDamage")] public int? LastDamage { get; set; }
    [JsonPropertyName("lastSource")] public string LastSource { get; set; } = "attack";
    [JsonPropertyName("isPet")] public bool IsPet { get; set; }
    [JsonPropertyName("lastVictim")] public string LastVictim { get; set; } = "";
    [JsonPropertyName("victims")] public List<string>? Victims { get; set; }
    [JsonPropertyName("lastMapId")] public int? LastMapId { get; set; }
    [JsonPropertyName("lastMapName")] public string LastMapName { get; set; } = "";
    [JsonPropertyName("lastX")] public int? LastX { get; set; }
    [JsonPropertyName("lastY")] public int? LastY { get; set; }
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    [JsonPropertyName("manual")] public bool Manual { get; set; }
    [JsonPropertyName("firstAt")] public long FirstAt { get; set; }
    [JsonPropertyName("lastAt")] public long LastAt { get; set; }
}

public sealed class MonitorAttackerBlacklistState
{
    [JsonPropertyName("totalCount")] public int TotalCount { get; set; }
    [JsonPropertyName("totalHits")] public int TotalHits { get; set; }
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }
    [JsonPropertyName("items")] public List<AttackerBlacklistItem>? Items { get; set; }
}

public sealed class AttackerBlacklistRowVm
{
    public string Id { get; init; } = "";
    public string ServerTag { get; init; } = "";
    public string Name { get; init; } = "";
    public string Clan { get; init; } = "";
    public string HitCountText { get; init; } = "";
    public string VictimText { get; init; } = "";
    public string LocationText { get; init; } = "";
    public string DamageSourceText { get; init; } = "";
    public string LastTimeText { get; init; } = "";
    public string Note { get; init; } = "";
    public AttackerBlacklistItem Raw { get; init; } = new();
}

public sealed class TreasureDropWsEvent
{
    [JsonPropertyName("type")] public string? Type { get; set; }
    [JsonPropertyName("drop")] public TreasureAlertItem? Drop { get; set; }
}

public sealed class MonitorAiControlBrief
{
    [JsonPropertyName("busy")] public bool Busy { get; set; }
    [JsonPropertyName("provider")] public string Provider { get; set; } = "codex";
    [JsonPropertyName("autoExecute")] public bool AutoExecute { get; set; } = true;
    [JsonPropertyName("activeCount")] public int ActiveCount { get; set; }
    [JsonPropertyName("autopilotEnabled")] public bool AutopilotEnabled { get; set; }
    [JsonPropertyName("autopilotDryRun")] public bool AutopilotDryRun { get; set; }
    [JsonPropertyName("advisorCount")] public int AdvisorCount { get; set; }
    [JsonPropertyName("healthScore")] public int HealthScore { get; set; } = 100;
    [JsonPropertyName("healthGrade")] public string HealthGrade { get; set; } = "S";
}

public sealed class MonitorAutoReviveState
{
    [JsonPropertyName("enabled")] public bool Enabled { get; set; } = true;
    [JsonPropertyName("delaySec")] public int DelaySec { get; set; } = 3;
    [JsonPropertyName("resumeMoveAll")] public bool ResumeMoveAll { get; set; } = true;
    [JsonPropertyName("maxRetries")] public int MaxRetries { get; set; } = 3;
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }
}

public sealed class MonitorHitReturnEntry
{
    [JsonPropertyName("charKey")] public string CharKey { get; set; } = "";
    [JsonPropertyName("tabId")] public string TabId { get; set; } = "";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("stage")] public string Stage { get; set; } = "";
    [JsonPropertyName("hitCount")] public int HitCount { get; set; }
    [JsonPropertyName("maxHits")] public int MaxHits { get; set; } = 3;
    [JsonPropertyName("totalReturns")] public int TotalReturns { get; set; }
    [JsonPropertyName("spotLabel")] public string SpotLabel { get; set; } = "";
    [JsonPropertyName("lastHitReason")] public string LastHitReason { get; set; } = "";
    [JsonPropertyName("lastHitAt")] public long LastHitAt { get; set; }
}

public sealed class MonitorHitReturnState
{
    [JsonPropertyName("enabled")] public bool Enabled { get; set; }
    [JsonPropertyName("maxHits")] public int MaxHits { get; set; } = 3;
    [JsonPropertyName("delaySec")] public int DelaySec { get; set; } = 8;
    [JsonPropertyName("windowMin")] public int WindowMin { get; set; } = 60;
    [JsonPropertyName("countDeath")] public bool CountDeath { get; set; } = true;
    [JsonPropertyName("watchingCount")] public int WatchingCount { get; set; }
    [JsonPropertyName("returningCount")] public int ReturningCount { get; set; }
    [JsonPropertyName("stoppedCount")] public int StoppedCount { get; set; }
    [JsonPropertyName("totalReturns")] public int TotalReturns { get; set; }
    [JsonPropertyName("stoppedNames")] public List<string>? StoppedNames { get; set; }
    [JsonPropertyName("entries")] public List<MonitorHitReturnEntry>? Entries { get; set; }
}

public sealed class MonitorSustainedMember
{
    [JsonPropertyName("charKey")] public string CharKey { get; set; } = "";
    [JsonPropertyName("tabId")] public string TabId { get; set; } = "";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("stage")] public string Stage { get; set; } = "";
    [JsonPropertyName("returnCount")] public int ReturnCount { get; set; }
    [JsonPropertyName("maxReturns")] public int MaxReturns { get; set; } = 3;
    [JsonPropertyName("anchorLabel")] public string AnchorLabel { get; set; } = "";
    [JsonPropertyName("lastDriftReason")] public string LastDriftReason { get; set; } = "";
    [JsonPropertyName("restReason")] public string RestReason { get; set; } = "";
    [JsonPropertyName("lastDriftAt")] public long LastDriftAt { get; set; }
}

public sealed class CharSpotConfig
{
    [JsonPropertyName("guardEnabled")] public bool GuardEnabled { get; set; } = true;
    [JsonPropertyName("autoStartOnBoot")] public bool AutoStartOnBoot { get; set; } = true;
    [JsonPropertyName("bootDelaySec")] public int BootDelaySec { get; set; } = 4;
    [JsonPropertyName("townReturnDelaySec")] public int TownReturnDelaySec { get; set; } = 6;
    [JsonPropertyName("defaultDriftMode")] public string DefaultDriftMode { get; set; } = "leash";
    [JsonPropertyName("defaultDriftRadius")] public int DefaultDriftRadius { get; set; } = 28;
    [JsonPropertyName("defaultMaxReturns")] public int DefaultMaxReturns { get; set; } = 3;
    [JsonPropertyName("returnWindowMin")] public int ReturnWindowMin { get; set; } = 60;
    [JsonPropertyName("defaultRetryDelaySec")] public int DefaultRetryDelaySec { get; set; } = 8;
    [JsonPropertyName("maxConsecutiveFails")] public int MaxConsecutiveFails { get; set; } = 5;
    [JsonPropertyName("autoEnsureAutoOn")] public bool AutoEnsureAutoOn { get; set; } = true;
    [JsonPropertyName("skipPk")] public bool SkipPk { get; set; } = true;
    [JsonPropertyName("autoRevive")] public bool AutoRevive { get; set; } = true;
    [JsonPropertyName("respectHumanStagger")] public bool RespectHumanStagger { get; set; } = true;
}

public sealed class CharSpotDest
{
    [JsonPropertyName("id")] public string? Id { get; set; }
    [JsonPropertyName("enabled")] public bool Enabled { get; set; } = true;
    [JsonPropertyName("spotName")] public string SpotName { get; set; } = "";
    [JsonPropertyName("mapId")] public int? MapId { get; set; }
    [JsonPropertyName("mapName")] public string MapName { get; set; } = "";
    [JsonPropertyName("x")] public int? X { get; set; }
    [JsonPropertyName("y")] public int? Y { get; set; }
    [JsonPropertyName("teleportId")] public int TeleportId { get; set; }
    [JsonPropertyName("toiFloor")] public int ToiFloor { get; set; }
    [JsonPropertyName("autoMode")] public string AutoMode { get; set; } = "game";
    [JsonPropertyName("patrolRadius")] public int PatrolRadius { get; set; } = 16;
    [JsonPropertyName("arriveRadius")] public int ArriveRadius { get; set; } = 2;
    [JsonPropertyName("tightPack")] public bool TightPack { get; set; }
    [JsonPropertyName("nativeAutoPreset")] public string NativeAutoPreset { get; set; } = "";
    [JsonPropertyName("nativeAutoConfig")] public JsonElement? NativeAutoConfig { get; set; }
    [JsonPropertyName("analytics")] public SpotLocationAnalytics? Analytics { get; set; }
}

public sealed class CharSpotProfile
{
    [JsonPropertyName("runState")] public string? RunState { get; set; }
    [JsonPropertyName("charKey")] public string CharKey { get; set; } = "";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("server")] public string Server { get; set; } = "s2";
    [JsonPropertyName("enabled")] public bool Enabled { get; set; } = true;
    [JsonPropertyName("priority")] public int Priority { get; set; } = 5;
    [JsonPropertyName("groupTag")] public string GroupTag { get; set; } = "";
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    [JsonPropertyName("primary")] public CharSpotDest? Primary { get; set; }
    [JsonPropertyName("backup")] public CharSpotDest? Backup { get; set; }
    [JsonPropertyName("favorites")] public List<CharSpotDest>? Favorites { get; set; }
    [JsonPropertyName("driftMode")] public string DriftMode { get; set; } = "";
    [JsonPropertyName("driftRadius")] public int? DriftRadius { get; set; }
    [JsonPropertyName("freeHuntReturnMin")] public int FreeHuntReturnMin { get; set; } = 10;
    [JsonPropertyName("countLeashAsDrift")] public bool CountLeashAsDrift { get; set; }
    [JsonPropertyName("maxReturns")] public int? MaxReturns { get; set; }
    [JsonPropertyName("retryDelaySec")] public int? RetryDelaySec { get; set; }
    [JsonPropertyName("onLimitAction")] public string OnLimitAction { get; set; } = "rest";
    [JsonPropertyName("routePolicy")] public string RoutePolicy { get; set; } = "retry-2-switch";
    [JsonPropertyName("switchBackupOnPvpTown")] public bool SwitchBackupOnPvpTown { get; set; } = true;
    [JsonPropertyName("autoReturnPrimaryMin")] public int AutoReturnPrimaryMin { get; set; }
    [JsonPropertyName("backupPvpAction")] public string BackupPvpAction { get; set; } = "rest";
    [JsonPropertyName("lowYieldFailoverMin")] public int LowYieldFailoverMin { get; set; }
    [JsonPropertyName("minKillsPer10m")] public int MinKillsPer10m { get; set; } = 2;
    [JsonPropertyName("maxCrowdPlayers")] public int MaxCrowdPlayers { get; set; }
    [JsonPropertyName("crowdFailoverMin")] public int CrowdFailoverMin { get; set; } = 5;
    [JsonPropertyName("evadeHostilesCount")] public int EvadeHostilesCount { get; set; }
    [JsonPropertyName("rotateIntervalMin")] public int RotateIntervalMin { get; set; }
    [JsonPropertyName("minHpPotsToDepart")] public int MinHpPotsToDepart { get; set; }
    [JsonPropertyName("minTpScrollsToDepart")] public int MinTpScrollsToDepart { get; set; }
    [JsonPropertyName("autoEnsureAutoOn")] public bool? AutoEnsureAutoOn { get; set; }
    [JsonPropertyName("minHpToReturnPct")] public int MinHpToReturnPct { get; set; } = 60;
    [JsonPropertyName("minMpToReturnPct")] public int MinMpToReturnPct { get; set; }
    [JsonPropertyName("maxWeightToDepartPct")] public int MaxWeightToDepartPct { get; set; }
    [JsonPropertyName("minGoldToDepart")] public long MinGoldToDepart { get; set; }
    [JsonPropertyName("scheduleEnabled")] public bool ScheduleEnabled { get; set; }
    [JsonPropertyName("activeHours")] public string ActiveHours { get; set; } = "00:00-24:00";
}

public sealed class CharSpotPlanSummary
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    [JsonPropertyName("spotCount")] public int SpotCount { get; set; }
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }
}

public sealed class CharSpotSummary
{
    [JsonPropertyName("pausedCount")] public int PausedCount { get; set; }
    [JsonPropertyName("stoppedCount")] public int StoppedCount { get; set; }
    [JsonPropertyName("recoveringCount")] public int RecoveringCount { get; set; }
    [JsonPropertyName("blockedCount")] public int BlockedCount { get; set; }
    [JsonPropertyName("totalOnline")] public int TotalOnline { get; set; }
    [JsonPropertyName("assignedCount")] public int AssignedCount { get; set; }
    [JsonPropertyName("enabledCount")] public int EnabledCount { get; set; }
    [JsonPropertyName("huntingCount")] public int HuntingCount { get; set; }
    [JsonPropertyName("movingCount")] public int MovingCount { get; set; }
    [JsonPropertyName("driftedCount")] public int DriftedCount { get; set; }
    [JsonPropertyName("restingCount")] public int RestingCount { get; set; }
    [JsonPropertyName("fallbackCount")] public int FallbackCount { get; set; }
    [JsonPropertyName("unassignedCount")] public int UnassignedCount { get; set; }
    [JsonPropertyName("totalGoldPerHour")] public long TotalGoldPerHour { get; set; }
    [JsonPropertyName("totalKillsPerHour")] public int TotalKillsPerHour { get; set; }
    [JsonPropertyName("totalPvpHits1h")] public int TotalPvpHits1h { get; set; }
    [JsonPropertyName("totalSavedProfiles")] public int TotalSavedProfiles { get; set; }
    [JsonPropertyName("planCount")] public int PlanCount { get; set; }
    [JsonPropertyName("groupTags")] public List<string>? GroupTags { get; set; }
}

public sealed class CharSpotStatItem
{
    [JsonPropertyName("key")] public string Key { get; set; } = "";
    [JsonPropertyName("spotName")] public string SpotName { get; set; } = "";
    [JsonPropertyName("mapId")] public int? MapId { get; set; }
    [JsonPropertyName("locationId")] public string LocationId { get; set; } = "";
    [JsonPropertyName("assignedCount")] public int AssignedCount { get; set; }
    [JsonPropertyName("huntingCount")] public int HuntingCount { get; set; }
    [JsonPropertyName("movingCount")] public int MovingCount { get; set; }
    [JsonPropertyName("backupCount")] public int BackupCount { get; set; }
    [JsonPropertyName("issueCount")] public int IssueCount { get; set; }
    [JsonPropertyName("restingCount")] public int RestingCount { get; set; }
    [JsonPropertyName("totalGoldPerHour")] public long TotalGoldPerHour { get; set; }
    [JsonPropertyName("avgGoldPerHour")] public long AvgGoldPerHour { get; set; }
    [JsonPropertyName("totalExpPerHour")] public long TotalExpPerHour { get; set; }
    [JsonPropertyName("totalKillsPerHour")] public int TotalKillsPerHour { get; set; }
    [JsonPropertyName("pvpHits1h")] public int PvpHits1h { get; set; }
    [JsonPropertyName("returns1h")] public int Returns1h { get; set; }
    [JsonPropertyName("deathsSession")] public int DeathsSession { get; set; }
    [JsonPropertyName("efficiencyScore")] public int EfficiencyScore { get; set; }
    [JsonPropertyName("grade")] public string Grade { get; set; } = "";
    [JsonPropertyName("histAvgGoldPerHour")] public long HistAvgGoldPerHour { get; set; }
    [JsonPropertyName("histAvgKillsPerHour")] public int HistAvgKillsPerHour { get; set; }
    [JsonPropertyName("histHuntMinutes")] public int HistHuntMinutes { get; set; }
    [JsonPropertyName("histPvpPerHour")] public double HistPvpPerHour { get; set; }
    [JsonPropertyName("avgCrowd")] public double AvgCrowd { get; set; }
    [JsonPropertyName("avgArrivalMs")] public int AvgArrivalMs { get; set; }
    [JsonPropertyName("stuckTotal")] public int StuckTotal { get; set; }
    [JsonPropertyName("maxCharsPerSpot")] public int MaxCharsPerSpot { get; set; }
    [JsonPropertyName("capacityPct")] public int CapacityPct { get; set; }
    [JsonPropertyName("overCapacity")] public bool OverCapacity { get; set; }
    [JsonPropertyName("dangerEvacuated")] public bool DangerEvacuated { get; set; }
    [JsonPropertyName("bestClass")] public string BestClass { get; set; } = "all";
    [JsonPropertyName("recentGoldTrend")] public List<long>? RecentGoldTrend { get; set; }
    [JsonPropertyName("riskLevel")] public string RiskLevel { get; set; } = "safe";
    [JsonPropertyName("riskLabel")] public string RiskLabel { get; set; } = "🟢 安全";
    [JsonPropertyName("charKeys")] public List<string>? CharKeys { get; set; }
}

public sealed class SpotDangerZoneItem
{
    [JsonPropertyName("key")] public string Key { get; set; } = "";
    [JsonPropertyName("spotName")] public string SpotName { get; set; } = "";
    [JsonPropertyName("mapId")] public int? MapId { get; set; }
    [JsonPropertyName("until")] public long Until { get; set; }
    [JsonPropertyName("remainSec")] public int RemainSec { get; set; }
    [JsonPropertyName("reason")] public string Reason { get; set; } = "";
    [JsonPropertyName("manual")] public bool Manual { get; set; }
}

public sealed class SpotPlanScheduleItem
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("enabled")] public bool Enabled { get; set; } = true;
    [JsonPropertyName("timeHHMM")] public string TimeHHMM { get; set; } = "08:00";
    [JsonPropertyName("planId")] public string PlanId { get; set; } = "";
    [JsonPropertyName("planName")] public string PlanName { get; set; } = "";
    [JsonPropertyName("dispatchAfter")] public bool DispatchAfter { get; set; } = true;
    [JsonPropertyName("lastTriggeredDate")] public string LastTriggeredDate { get; set; } = "";
}

public sealed class MonitorCharSpotsState
{
    [JsonPropertyName("_spotsOmitted")] public bool SpotsOmitted { get; set; }
    [JsonPropertyName("config")] public CharSpotConfig? Config { get; set; }
    [JsonPropertyName("summary")] public CharSpotSummary? Summary { get; set; }
    [JsonPropertyName("spotStats")] public List<CharSpotStatItem>? SpotStats { get; set; }
    [JsonPropertyName("dangerZones")] public List<SpotDangerZoneItem>? DangerZones { get; set; }
    [JsonPropertyName("planSchedules")] public List<SpotPlanScheduleItem>? PlanSchedules { get; set; }
    [JsonPropertyName("spots")] public Dictionary<string, CharSpotProfile>? Spots { get; set; }
    [JsonPropertyName("plans")] public List<CharSpotPlanSummary>? Plans { get; set; }
}

public sealed class CharSpotLiveInfo
{
    [JsonPropertyName("runState")] public string? RunState { get; set; }
    [JsonPropertyName("diagnosis")] public string? Diagnosis { get; set; }
    [JsonPropertyName("distance")] public double? Distance { get; set; }
    [JsonPropertyName("recoveryAttempts")] public int RecoveryAttempts { get; set; }
    [JsonPropertyName("nextRetryInMs")] public long NextRetryInMs { get; set; }
    [JsonIgnore] public bool Running => (RunState == "running" || (string.IsNullOrEmpty(RunState) && Enabled)) && Stage != "guard-off";
    [JsonIgnore] public bool NeedsAttention => Assigned && Running && Stage is "blocked" or "recovering" or "waiting-gold";
    [JsonIgnore] public string ProgressText
    {
        get
        {
            var parts = new List<string>();
            if (RecoveryAttempts > 0) parts.Add($"修復 {RecoveryAttempts} 次");
            if (Running && NextRetryInMs > 0 && Stage is not ("recovering" or "waiting-return" or "boot-wait"))
                parts.Add($"{Math.Ceiling(NextRetryInMs / 1000d):0} 秒後重試");
            if ((Distance ?? Dist) is double d && d >= 0 && Stage is not ("hunting" or "fallback-active" or "at-spot" or "drifted"))
                parts.Add($"距 {d:0.#} 格");
            if (!string.IsNullOrWhiteSpace(Diagnosis)) parts.Add(Diagnosis);
            return string.Join(" · ", parts);
        }
    }
    [JsonPropertyName("assigned")] public bool Assigned { get; set; }
    [JsonPropertyName("enabled")] public bool Enabled { get; set; }
    [JsonPropertyName("priority")] public int Priority { get; set; } = 5;
    [JsonPropertyName("groupTag")] public string GroupTag { get; set; } = "";
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    [JsonPropertyName("stage")] public string Stage { get; set; } = "unassigned";
    [JsonPropertyName("stageLabel")] public string StageLabel { get; set; } = "📍 未設練功點";
    [JsonPropertyName("activeSlot")] public string ActiveSlot { get; set; } = "primary";
    [JsonPropertyName("spotName")] public string SpotName { get; set; } = "";
    [JsonPropertyName("spotLabel")] public string SpotLabel { get; set; } = "";
    [JsonPropertyName("mapId")] public int? MapId { get; set; }
    [JsonPropertyName("x")] public int? X { get; set; }
    [JsonPropertyName("y")] public int? Y { get; set; }
    [JsonPropertyName("autoMode")] public string AutoMode { get; set; } = "game";
    [JsonPropertyName("patrolRadius")] public int PatrolRadius { get; set; } = 16;
    [JsonPropertyName("nativeAutoPreset")] public string NativeAutoPreset { get; set; } = "";
    [JsonPropertyName("hasCustomAuto")] public bool HasCustomAuto { get; set; }
    [JsonPropertyName("autoConfigSummary")] public string AutoConfigSummary { get; set; } = "";
    [JsonPropertyName("primaryAutoSummary")] public string PrimaryAutoSummary { get; set; } = "";
    [JsonPropertyName("backupAutoSummary")] public string BackupAutoSummary { get; set; } = "";
    [JsonPropertyName("primaryLabel")] public string PrimaryLabel { get; set; } = "";
    [JsonPropertyName("backupEnabled")] public bool BackupEnabled { get; set; }
    [JsonPropertyName("backupLabel")] public string BackupLabel { get; set; } = "";
    [JsonPropertyName("dist")] public int? Dist { get; set; }
    [JsonPropertyName("sameMap")] public bool SameMap { get; set; }
    [JsonPropertyName("driftMode")] public string DriftMode { get; set; } = "leash";
    [JsonPropertyName("driftModeRaw")] public string DriftModeRaw { get; set; } = "";
    [JsonPropertyName("driftRadius")] public int DriftRadius { get; set; } = 28;
    [JsonPropertyName("freeHuntReturnMin")] public int FreeHuntReturnMin { get; set; } = 10;
    [JsonPropertyName("freeHuntActive")] public bool FreeHuntActive { get; set; }
    [JsonPropertyName("freeHuntUntil")] public long FreeHuntUntil { get; set; }
    [JsonPropertyName("freeHuntRemainSec")] public int FreeHuntRemainSec { get; set; }
    [JsonPropertyName("countLeashAsDrift")] public bool CountLeashAsDrift { get; set; }
    [JsonPropertyName("returnCount")] public int ReturnCount { get; set; }
    [JsonPropertyName("maxReturns")] public int MaxReturns { get; set; } = 3;
    [JsonPropertyName("onLimitAction")] public string OnLimitAction { get; set; } = "rest";
    [JsonPropertyName("routePolicy")] public string RoutePolicy { get; set; } = "retry-2-switch";
    [JsonPropertyName("switchBackupOnPvpTown")] public bool SwitchBackupOnPvpTown { get; set; } = true;
    [JsonPropertyName("autoReturnPrimaryMin")] public int AutoReturnPrimaryMin { get; set; }
    [JsonPropertyName("backupPvpAction")] public string BackupPvpAction { get; set; } = "rest";
    [JsonPropertyName("lowYieldFailoverMin")] public int LowYieldFailoverMin { get; set; }
    [JsonPropertyName("minKillsPer10m")] public int MinKillsPer10m { get; set; } = 2;
    [JsonPropertyName("maxWeightToDepartPct")] public int MaxWeightToDepartPct { get; set; }
    [JsonPropertyName("maxCrowdPlayers")] public int MaxCrowdPlayers { get; set; }
    [JsonPropertyName("crowdFailoverMin")] public int CrowdFailoverMin { get; set; } = 5;
    [JsonPropertyName("evadeHostilesCount")] public int EvadeHostilesCount { get; set; }
    [JsonPropertyName("rotateIntervalMin")] public int RotateIntervalMin { get; set; }
    [JsonPropertyName("minHpPotsToDepart")] public int MinHpPotsToDepart { get; set; }
    [JsonPropertyName("minTpScrollsToDepart")] public int MinTpScrollsToDepart { get; set; }
    [JsonPropertyName("minHpToReturnPct")] public int MinHpToReturnPct { get; set; } = 60;
    [JsonPropertyName("minMpToReturnPct")] public int MinMpToReturnPct { get; set; }
    [JsonPropertyName("switchedToBackupAt")] public long SwitchedToBackupAt { get; set; }
    [JsonPropertyName("returnPrimaryRemainSec")] public int ReturnPrimaryRemainSec { get; set; }
    [JsonPropertyName("pvpHits1h")] public int PvpHits1h { get; set; }
    [JsonPropertyName("lastPvpAttacker")] public string LastPvpAttacker { get; set; } = "";
    [JsonPropertyName("pvpHitPendingSwitch")] public bool PvpHitPendingSwitch { get; set; }
    [JsonPropertyName("lastDriftReason")] public string LastDriftReason { get; set; } = "";
    [JsonPropertyName("scheduleEnabled")] public bool ScheduleEnabled { get; set; }
    [JsonPropertyName("activeHours")] public string ActiveHours { get; set; } = "00:00-24:00";
}

public sealed class MonitorSustainedModeState
{
    [JsonPropertyName("active")] public bool Active { get; set; }
    [JsonPropertyName("mode")] public string Mode { get; set; } = "off";
    [JsonPropertyName("modeLabel")] public string ModeLabel { get; set; } = "關閉";
    [JsonPropertyName("maxReturns")] public int MaxReturns { get; set; } = 3;
    [JsonPropertyName("driftRadius")] public int DriftRadius { get; set; } = 28;
    [JsonPropertyName("retryDelaySec")] public int RetryDelaySec { get; set; } = 5;
    [JsonPropertyName("autoMode")] public string AutoMode { get; set; } = "game";
    [JsonPropertyName("targetSummary")] public string TargetSummary { get; set; } = "";
    [JsonPropertyName("watchingCount")] public int WatchingCount { get; set; }
    [JsonPropertyName("returningCount")] public int ReturningCount { get; set; }
    [JsonPropertyName("restingCount")] public int RestingCount { get; set; }
    [JsonPropertyName("totalReturns")] public int TotalReturns { get; set; }
    [JsonPropertyName("totalTracked")] public int TotalTracked { get; set; }
    [JsonPropertyName("restingNames")] public List<string>? RestingNames { get; set; }
    [JsonPropertyName("statusText")] public string StatusText { get; set; } = "";
    [JsonPropertyName("members")] public List<MonitorSustainedMember>? Members { get; set; }
}

public sealed class MonitorAiProviderConfig
{
    [JsonPropertyName("mode")] public string Mode { get; set; } = "cli";
    [JsonPropertyName("cliPath")] public string CliPath { get; set; } = "";
    [JsonPropertyName("model")] public string Model { get; set; } = "";
    [JsonPropertyName("httpUrl")] public string HttpUrl { get; set; } = "";
    [JsonPropertyName("httpApiKey")] public string HttpApiKey { get; set; } = "";
    [JsonPropertyName("httpModel")] public string HttpModel { get; set; } = "";
}

public sealed class MonitorAiConfig
{
    [JsonPropertyName("version")] public int Version { get; set; } = 1;
    [JsonPropertyName("provider")] public string Provider { get; set; } = "codex";
    [JsonPropertyName("autoExecute")] public bool AutoExecute { get; set; } = true;
    [JsonPropertyName("useFastPath")] public bool UseFastPath { get; set; } = true;
    [JsonPropertyName("fallbackProviderOnError")] public bool FallbackProviderOnError { get; set; } = true;
    [JsonPropertyName("autoHealRetry")] public bool AutoHealRetry { get; set; } = true;
    [JsonPropertyName("confirmHighRisk")] public bool ConfirmHighRisk { get; set; } = true;
    [JsonPropertyName("maxUnitPrice")] public long MaxUnitPrice { get; set; } = 500000;
    [JsonPropertyName("maxTotalSpend")] public long MaxTotalSpend { get; set; } = 3000000;
    [JsonPropertyName("staggerMs")] public int StaggerMs { get; set; } = 650;
    [JsonPropertyName("timeoutSec")] public int TimeoutSec { get; set; } = 90;
    [JsonPropertyName("codex")] public MonitorAiProviderConfig Codex { get; set; } = new();
    [JsonPropertyName("claude")] public MonitorAiProviderConfig Claude { get; set; } = new();
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }
}

public sealed class MonitorAiShimDetectItem
{
    [JsonPropertyName("mode")] public string Mode { get; set; } = "cli";
    [JsonPropertyName("cliAvailable")] public bool CliAvailable { get; set; }
    [JsonPropertyName("cliResolvedPath")] public string CliResolvedPath { get; set; } = "";
    [JsonPropertyName("httpUrl")] public string HttpUrl { get; set; } = "";
    [JsonPropertyName("model")] public string Model { get; set; } = "";
}

public sealed class MonitorAiShimsInfo
{
    [JsonPropertyName("codex")] public MonitorAiShimDetectItem? Codex { get; set; }
    [JsonPropertyName("claude")] public MonitorAiShimDetectItem? Claude { get; set; }
}

public sealed class MonitorAiPlanAudit
{
    [JsonPropertyName("riskLevel")] public string RiskLevel { get; set; } = "low";
    [JsonPropertyName("estimatedMinGoldPerChar")] public long EstimatedMinGoldPerChar { get; set; }
    [JsonPropertyName("estimatedTotalGold")] public long EstimatedTotalGold { get; set; }
    [JsonPropertyName("eligibleCount")] public int EligibleCount { get; set; }
    [JsonPropertyName("skippedEstimate")] public int SkippedEstimate { get; set; }
    [JsonPropertyName("hasLongTravel")] public bool HasLongTravel { get; set; }
    [JsonPropertyName("hasSpending")] public bool HasSpending { get; set; }
    [JsonPropertyName("summaryText")] public string SummaryText { get; set; } = "";
}

public sealed class MonitorAiPlanStep
{
    [JsonPropertyName("op")] public string Op { get; set; } = "";
    [JsonPropertyName("itemName")] public string ItemName { get; set; } = "";
    [JsonPropertyName("query")] public string Query { get; set; } = "";
    [JsonPropertyName("qty")] public int Qty { get; set; }
    [JsonPropertyName("autoMode")] public string AutoMode { get; set; } = "";
    [JsonPropertyName("ms")] public int Ms { get; set; }
    [JsonPropertyName("poly")] public string Poly { get; set; } = "";
}

public sealed class MonitorAiPlan
{
    [JsonPropertyName("summary")] public string Summary { get; set; } = "";
    [JsonPropertyName("warnings")] public List<string>? Warnings { get; set; }
    [JsonPropertyName("maxUnitPrice")] public long MaxUnitPrice { get; set; }
    [JsonPropertyName("maxTotalSpend")] public long MaxTotalSpend { get; set; }
    [JsonPropertyName("steps")] public List<MonitorAiPlanStep>? Steps { get; set; }
    [JsonPropertyName("stepLabels")] public List<string>? StepLabels { get; set; }
    [JsonPropertyName("audit")] public MonitorAiPlanAudit? Audit { get; set; }
}

public sealed class MonitorAiSkippedChar
{
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("reason")] public string Reason { get; set; } = "";
}

public sealed class MonitorAiDispatchResult
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("dispatchedCount")] public int DispatchedCount { get; set; }
    [JsonPropertyName("skippedPkCount")] public int SkippedPkCount { get; set; }
    [JsonPropertyName("fallbackCount")] public int FallbackCount { get; set; }
    [JsonPropertyName("triggeredAutoParty")] public bool TriggeredAutoParty { get; set; }
    [JsonPropertyName("skippedChars")] public List<MonitorAiSkippedChar>? SkippedChars { get; set; }
}

public sealed class MonitorAiStepResult
{
    [JsonPropertyName("idx")] public int Idx { get; set; }
    [JsonPropertyName("planIdx")] public int? PlanIdx { get; set; }
    [JsonPropertyName("op")] public string Op { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("status")] public string Status { get; set; } = "pending";
    [JsonPropertyName("reason")] public string Reason { get; set; } = "";
    [JsonPropertyName("at")] public long At { get; set; }
}

public sealed class MonitorAiStepFailReason
{
    [JsonPropertyName("reason")] public string Reason { get; set; } = "";
    [JsonPropertyName("count")] public int Count { get; set; }
    [JsonPropertyName("chars")] public List<string>? Chars { get; set; }
}

public sealed class MonitorAiStepStat
{
    [JsonPropertyName("idx")] public int Idx { get; set; }
    [JsonPropertyName("op")] public string Op { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("totalChars")] public int TotalChars { get; set; }
    [JsonPropertyName("doneCount")] public int DoneCount { get; set; }
    [JsonPropertyName("runningCount")] public int RunningCount { get; set; }
    [JsonPropertyName("failedCount")] public int FailedCount { get; set; }
    [JsonPropertyName("abortedCount")] public int AbortedCount { get; set; }
    [JsonPropertyName("pendingCount")] public int PendingCount { get; set; }
    [JsonPropertyName("pct")] public int Pct { get; set; }
    [JsonPropertyName("failReasons")] public List<MonitorAiStepFailReason>? FailReasons { get; set; }
}

public sealed class MonitorAiAckItem
{
    [JsonPropertyName("at")] public long At { get; set; }
    [JsonPropertyName("tabId")] public string TabId { get; set; } = "";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("action")] public string Action { get; set; } = "";
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("partial")] public bool Partial { get; set; }
    [JsonPropertyName("aborted")] public bool Aborted { get; set; }
    [JsonPropertyName("doneSteps")] public int DoneSteps { get; set; }
    [JsonPropertyName("failedSteps")] public int FailedSteps { get; set; }
    [JsonPropertyName("stepsTotal")] public int StepsTotal { get; set; }
    [JsonPropertyName("spentGold")] public long SpentGold { get; set; }
    [JsonPropertyName("unfinishedReason")] public string UnfinishedReason { get; set; } = "";
    [JsonPropertyName("stepResults")] public List<MonitorAiStepResult>? StepResults { get; set; }
    [JsonPropertyName("detail")] public string Detail { get; set; } = "";
}

public sealed class MonitorAiCharState
{
    [JsonPropertyName("tabId")] public string TabId { get; set; } = "";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("status")] public string Status { get; set; } = "";
    [JsonPropertyName("detail")] public string Detail { get; set; } = "";
    [JsonPropertyName("unfinishedReason")] public string UnfinishedReason { get; set; } = "";
    [JsonPropertyName("stepIdx")] public int StepIdx { get; set; }
    [JsonPropertyName("stepTotal")] public int StepTotal { get; set; }
    [JsonPropertyName("doneSteps")] public int DoneSteps { get; set; }
    [JsonPropertyName("failedSteps")] public int FailedSteps { get; set; }
    [JsonPropertyName("unfinishedSteps")] public int UnfinishedSteps { get; set; }
    [JsonPropertyName("progressPct")] public int ProgressPct { get; set; }
    [JsonPropertyName("spentGold")] public long SpentGold { get; set; }
    [JsonPropertyName("durationMs")] public long DurationMs { get; set; }
    [JsonPropertyName("stepResults")] public List<MonitorAiStepResult>? StepResults { get; set; }
    [JsonPropertyName("at")] public long At { get; set; }
}

public sealed class MonitorAiFailureGroup
{
    [JsonPropertyName("reason")] public string Reason { get; set; } = "";
    [JsonPropertyName("count")] public int Count { get; set; }
    [JsonPropertyName("tabIds")] public List<string>? TabIds { get; set; }
    [JsonPropertyName("chars")] public List<string>? Chars { get; set; }
}

public sealed class MonitorAiRunStats
{
    [JsonPropertyName("total")] public int Total { get; set; }
    [JsonPropertyName("ok")] public int Ok { get; set; }
    [JsonPropertyName("completed")] public int Completed { get; set; }
    [JsonPropertyName("incomplete")] public int Incomplete { get; set; }
    [JsonPropertyName("partial")] public int Partial { get; set; }
    [JsonPropertyName("failed")] public int Failed { get; set; }
    [JsonPropertyName("aborted")] public int Aborted { get; set; }
    [JsonPropertyName("running")] public int Running { get; set; }
    [JsonPropertyName("dispatched")] public int Dispatched { get; set; }
    [JsonPropertyName("skipped")] public int Skipped { get; set; }
    [JsonPropertyName("retryableCount")] public int RetryableCount { get; set; }
    [JsonPropertyName("overallPct")] public int OverallPct { get; set; }
    [JsonPropertyName("totalSpentGold")] public long TotalSpentGold { get; set; }
    [JsonPropertyName("topFailureReasons")] public List<MonitorAiFailureGroup>? TopFailureReasons { get; set; }
}

public sealed class MonitorAiRunItem
{
    [JsonPropertyName("runId")] public string RunId { get; set; } = "";
    [JsonPropertyName("at")] public long At { get; set; }
    [JsonPropertyName("instruction")] public string Instruction { get; set; } = "";
    [JsonPropertyName("provider")] public string Provider { get; set; } = "";
    [JsonPropertyName("via")] public string Via { get; set; } = "";
    [JsonPropertyName("model")] public string Model { get; set; } = "";
    [JsonPropertyName("latencyMs")] public int LatencyMs { get; set; }
    [JsonPropertyName("targetCount")] public int TargetCount { get; set; }
    [JsonPropertyName("targetTabs")] public List<string>? TargetTabs { get; set; }
    [JsonPropertyName("targetNames")] public List<string>? TargetNames { get; set; }
    [JsonPropertyName("plan")] public MonitorAiPlan? Plan { get; set; }
    [JsonPropertyName("executed")] public bool Executed { get; set; }
    [JsonPropertyName("executedAt")] public long ExecutedAt { get; set; }
    [JsonPropertyName("retryCount")] public int RetryCount { get; set; }
    [JsonPropertyName("dispatch")] public MonitorAiDispatchResult? Dispatch { get; set; }
    [JsonPropertyName("stats")] public MonitorAiRunStats? Stats { get; set; }
    [JsonPropertyName("stepStats")] public List<MonitorAiStepStat>? StepStats { get; set; }
    [JsonPropertyName("charStatesList")] public List<MonitorAiCharState>? CharStatesList { get; set; }
    [JsonPropertyName("acks")] public List<MonitorAiAckItem>? Acks { get; set; }
}

public sealed class MonitorAiStatusResponse
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("busy")] public bool Busy { get; set; }
    [JsonPropertyName("config")] public MonitorAiConfig? Config { get; set; }
    [JsonPropertyName("shims")] public MonitorAiShimsInfo? Shims { get; set; }
    [JsonPropertyName("runs")] public List<MonitorAiRunItem>? Runs { get; set; }
    [JsonPropertyName("run")] public MonitorAiRunItem? Run { get; set; }
    [JsonPropertyName("playbooks")] public List<MonitorAiPlaybookItem>? Playbooks { get; set; }
    [JsonPropertyName("schedules")] public List<MonitorAiScheduleItem>? Schedules { get; set; }
    [JsonPropertyName("advisor")] public List<MonitorAiAdvisorItem>? Advisor { get; set; }
    [JsonPropertyName("autopilot")] public MonitorAiAutopilotState? Autopilot { get; set; }
    [JsonPropertyName("memory")] public List<MonitorAiMemoryRule>? Memory { get; set; }
    [JsonPropertyName("metrics")] public MonitorAiConsoleMetrics? Metrics { get; set; }
    [JsonPropertyName("quickAnalysis")] public MonitorAiQuickAnalysis? QuickAnalysis { get; set; }
    [JsonPropertyName("mode")] public string? Mode { get; set; }
    [JsonPropertyName("analysis")] public MonitorAiAnalysisReport? Analysis { get; set; }
    [JsonPropertyName("heldForRisk")] public bool HeldForRisk { get; set; }
    [JsonPropertyName("bundle")] public System.Text.Json.JsonElement? Bundle { get; set; }
    [JsonPropertyName("executed")] public bool Executed { get; set; }
    [JsonPropertyName("dispatch")] public MonitorAiDispatchResult? Dispatch { get; set; }
    [JsonPropertyName("stoppedCount")] public int StoppedCount { get; set; }
    [JsonPropertyName("msg")] public string? Msg { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
}

public sealed class MonitorAiTestResponse
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("provider")] public string Provider { get; set; } = "";
    [JsonPropertyName("via")] public string Via { get; set; } = "";
    [JsonPropertyName("model")] public string Model { get; set; } = "";
    [JsonPropertyName("latencyMs")] public int LatencyMs { get; set; }
    [JsonPropertyName("reply")] public string Reply { get; set; } = "";
    [JsonPropertyName("error")] public string? Error { get; set; }
}

public sealed class AiRunComboOption
{
    public string RunId { get; init; } = "";
    public string Display { get; init; } = "";
    public override string ToString() => Display;
}

public sealed class MonitorAiPlaybookItem
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("instruction")] public string Instruction { get; set; } = "";
    [JsonPropertyName("builtin")] public bool Builtin { get; set; }
    [JsonPropertyName("plan")] public MonitorAiPlan? Plan { get; set; }
    [JsonPropertyName("runCount")] public int RunCount { get; set; }
    [JsonPropertyName("lastRunAt")] public long LastRunAt { get; set; }
}

public sealed class MonitorAiScheduleItem
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("playbookId")] public string PlaybookId { get; set; } = "";
    [JsonPropertyName("intervalMin")] public int IntervalMin { get; set; } = 60;
    [JsonPropertyName("enabled")] public bool Enabled { get; set; }
    [JsonPropertyName("nextRunAt")] public long NextRunAt { get; set; }
    [JsonPropertyName("lastRunAt")] public long LastRunAt { get; set; }
    [JsonPropertyName("runCount")] public int RunCount { get; set; }
    [JsonPropertyName("lastResult")] public string LastResult { get; set; } = "";
}

public sealed class MonitorAiAdvisorItem
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("severity")] public string Severity { get; set; } = "info";
    [JsonPropertyName("icon")] public string Icon { get; set; } = "⚡";
    [JsonPropertyName("title")] public string Title { get; set; } = "";
    [JsonPropertyName("actionLabel")] public string ActionLabel { get; set; } = "";
    [JsonPropertyName("detail")] public string Detail { get; set; } = "";
    [JsonPropertyName("count")] public int Count { get; set; }
}

public sealed class MonitorAiAutopilotStats
{
    [JsonPropertyName("totalTriggers")] public int TotalTriggers { get; set; }
    [JsonPropertyName("lastScanAt")] public long LastScanAt { get; set; }
    [JsonPropertyName("lastActionAt")] public long LastActionAt { get; set; }
}

public sealed class MonitorAiAutopilotAction
{
    [JsonPropertyName("at")] public long At { get; set; }
    [JsonPropertyName("ruleKey")] public string RuleKey { get; set; } = "";
    [JsonPropertyName("icon")] public string Icon { get; set; } = "🤖";
    [JsonPropertyName("title")] public string Title { get; set; } = "";
    [JsonPropertyName("actionLabel")] public string ActionLabel { get; set; } = "";
    [JsonPropertyName("count")] public int Count { get; set; }
    [JsonPropertyName("chars")] public List<string>? Chars { get; set; }
    [JsonPropertyName("dryRun")] public bool DryRun { get; set; }
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("runId")] public string RunId { get; set; } = "";
    [JsonPropertyName("detail")] public string Detail { get; set; } = "";
}

public sealed class MonitorAiAutopilotState
{
    [JsonPropertyName("enabled")] public bool Enabled { get; set; }
    [JsonPropertyName("dryRun")] public bool DryRun { get; set; }
    [JsonPropertyName("cooldownMin")] public int CooldownMin { get; set; } = 8;
    [JsonPropertyName("maxActionsPerHour")] public int MaxActionsPerHour { get; set; } = 18;
    [JsonPropertyName("hourlyUsed")] public int HourlyUsed { get; set; }
    [JsonPropertyName("skipPk")] public bool SkipPk { get; set; } = true;
    [JsonPropertyName("rules")] public Dictionary<string, bool>? Rules { get; set; }
    [JsonPropertyName("recentActions")] public List<MonitorAiAutopilotAction>? RecentActions { get; set; }
    [JsonPropertyName("stats")] public MonitorAiAutopilotStats? Stats { get; set; }
}

public sealed class MonitorAiMemoryRule
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("text")] public string Text { get; set; } = "";
    [JsonPropertyName("enabled")] public bool Enabled { get; set; } = true;
    [JsonPropertyName("createdAt")] public long CreatedAt { get; set; }
}

public sealed class MonitorAiQuickAnalysis
{
    [JsonPropertyName("at")] public long At { get; set; }
    [JsonPropertyName("healthScore")] public int HealthScore { get; set; }
    [JsonPropertyName("grade")] public string Grade { get; set; } = "A";
    [JsonPropertyName("headline")] public string Headline { get; set; } = "";
    [JsonPropertyName("answer")] public string Answer { get; set; } = "";
}

public sealed class MonitorAiAnalysisSection
{
    [JsonPropertyName("icon")] public string Icon { get; set; } = "📊";
    [JsonPropertyName("title")] public string Title { get; set; } = "";
    [JsonPropertyName("tone")] public string Tone { get; set; } = "info";
    [JsonPropertyName("lines")] public List<string>? Lines { get; set; }
}

public sealed class MonitorAiAnalysisAction
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("severity")] public string Severity { get; set; } = "info";
    [JsonPropertyName("icon")] public string Icon { get; set; } = "⚡";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("detail")] public string Detail { get; set; } = "";
    [JsonPropertyName("count")] public int Count { get; set; }
}

public sealed class MonitorAiConsoleMetrics
{
    [JsonPropertyName("totalRuns")] public int TotalRuns { get; set; }
    [JsonPropertyName("executedRuns")] public int ExecutedRuns { get; set; }
    [JsonPropertyName("fastPathRuns")] public int FastPathRuns { get; set; }
    [JsonPropertyName("fastPathPct")] public int FastPathPct { get; set; }
    [JsonPropertyName("totalCharTasks")] public int TotalCharTasks { get; set; }
    [JsonPropertyName("okCharTasks")] public int OkCharTasks { get; set; }
    [JsonPropertyName("successRatePct")] public int SuccessRatePct { get; set; } = 100;
    [JsonPropertyName("totalSpentGold")] public long TotalSpentGold { get; set; }
    [JsonPropertyName("autoRetryRuns")] public int AutoRetryRuns { get; set; }
    [JsonPropertyName("autopilotTriggers")] public int AutopilotTriggers { get; set; }
}

public sealed class MonitorAiLlmSuggestedCmd
{
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("instruction")] public string Instruction { get; set; } = "";
}

public sealed class MonitorAiLlmMeta
{
    [JsonPropertyName("via")] public string Via { get; set; } = "";
    [JsonPropertyName("model")] public string Model { get; set; } = "";
    [JsonPropertyName("latencyMs")] public int LatencyMs { get; set; }
}

public sealed class MonitorAiLlmAdvice
{
    [JsonPropertyName("strategicVerdict")] public string StrategicVerdict { get; set; } = "";
    [JsonPropertyName("priorities")] public List<string>? Priorities { get; set; }
    [JsonPropertyName("suggestedCommands")] public List<MonitorAiLlmSuggestedCmd>? SuggestedCommands { get; set; }
    [JsonPropertyName("llm")] public MonitorAiLlmMeta? Llm { get; set; }
}

public sealed class MonitorAiAnalysisReport
{
    [JsonPropertyName("at")] public long At { get; set; }
    [JsonPropertyName("query")] public string Query { get; set; } = "";
    [JsonPropertyName("healthScore")] public int HealthScore { get; set; }
    [JsonPropertyName("grade")] public string Grade { get; set; } = "A";
    [JsonPropertyName("headline")] public string Headline { get; set; } = "";
    [JsonPropertyName("answer")] public string Answer { get; set; } = "";
    [JsonPropertyName("sections")] public List<MonitorAiAnalysisSection>? Sections { get; set; }
    [JsonPropertyName("actions")] public List<MonitorAiAnalysisAction>? Actions { get; set; }
    [JsonPropertyName("llmAdvice")] public MonitorAiLlmAdvice? LlmAdvice { get; set; }
}

public sealed class AiMemoryVm
{
    public string Id { get; init; } = "";
    public string DisplayText { get; init; } = "";
    public string ToggleLabel { get; init; } = "⏸";
    public Brush TextBrush { get; init; } = Brushes.White;
}

public sealed class AiAutopilotLogVm
{
    public string TimeText { get; init; } = "";
    public string SummaryText { get; init; } = "";
    public string DetailText { get; init; } = "";
    public Brush BorderBrush { get; init; } = Brushes.SteelBlue;
}

public sealed class AiAnalysisSectionVm
{
    public string Header { get; init; } = "";
    public string BodyText { get; init; } = "";
    public Brush CardBg { get; init; } = Brushes.Transparent;
    public Brush CardBorder { get; init; } = Brushes.SteelBlue;
    public Brush HeaderBrush { get; init; } = Brushes.White;
}

public sealed class AiPlaybookVm
{
    public string Id { get; init; } = "";
    public string Name { get; init; } = "";
    public string DisplayTitle { get; init; } = "";
    public string StepsBrief { get; init; } = "";
    public Visibility DeleteVisibility { get; init; } = Visibility.Collapsed;
    public override string ToString() => Name;
}

public sealed class AiScheduleVm
{
    public string Id { get; init; } = "";
    public string Title { get; init; } = "";
    public string SubText { get; init; } = "";
    public string ToggleLabel { get; init; } = "⏸";
}

public sealed class AiAdvisorVm
{
    public string Id { get; init; } = "";
    public string ButtonLabel { get; init; } = "";
    public string TooltipText { get; init; } = "";
    public Brush Bg { get; init; } = Brushes.DarkSlateBlue;
    public Brush Border { get; init; } = Brushes.SkyBlue;
    public Brush Fg { get; init; } = Brushes.White;
}

public sealed class AiStepProgressVm
{
    public string RunId { get; init; } = "";
    public int StepIdx { get; init; }
    public string Title { get; init; } = "";
    public string RatioText { get; init; } = "";
    public Brush RatioBrush { get; init; } = Brushes.SkyBlue;
    public int ProgressPct { get; init; }
    public Visibility BarVisibility { get; init; } = Visibility.Collapsed;
    public Brush BarBrush { get; init; } = Brushes.MediumPurple;
    public Brush CardBg { get; init; } = Brushes.Transparent;
    public Brush CardBorder { get; init; } = Brushes.SteelBlue;
    public string FailReasonText { get; init; } = "";
    public Visibility FailReasonVisibility { get; init; } = Visibility.Collapsed;
    public Visibility MoveUpVisibility { get; init; } = Visibility.Collapsed;
    public Visibility MoveDownVisibility { get; init; } = Visibility.Collapsed;
    public Visibility EditVisibility { get; init; } = Visibility.Collapsed;
    public Visibility RemoveVisibility { get; init; } = Visibility.Collapsed;
}

public sealed class AiCharTaskVm
{
    public string RunId { get; init; } = "";
    public string TabId { get; init; } = "";
    public string CharName { get; init; } = "";
    public string Status { get; init; } = "";
    public string StatusBadge { get; init; } = "";
    public Brush StatusBrush { get; init; } = Brushes.LightGray;
    public Brush CardBg { get; init; } = Brushes.Transparent;
    public Brush CardBorder { get; init; } = Brushes.SteelBlue;
    public int ProgressPct { get; init; }
    public Brush BarBrush { get; init; } = Brushes.MediumPurple;
    public string MetaLine { get; init; } = "";
    public string StepStripText { get; init; } = "";
    public Visibility StepStripVisibility { get; init; } = Visibility.Collapsed;
    public string UnfinishedReasonText { get; init; } = "";
    public Visibility UnfinishedReasonVisibility { get; init; } = Visibility.Collapsed;
    public Brush UnfinishedBoxBg { get; init; } = Brushes.Transparent;
    public Brush UnfinishedBoxBorder { get; init; } = Brushes.OrangeRed;
    public Brush UnfinishedTextBrush { get; init; } = Brushes.LightPink;
    public Visibility StopVisibility { get; init; } = Visibility.Collapsed;
    public Visibility RetryVisibility { get; init; } = Visibility.Collapsed;
    public bool OnlyUnfinishedSteps { get; init; }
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
    [JsonPropertyName("totalGoldNet10m")] public long TotalGoldNet10m { get; set; }
    [JsonPropertyName("totalGoldNetPerHour")] public long TotalGoldNetPerHour { get; set; }
    [JsonPropertyName("totalGoldNetSession")] public long TotalGoldNetSession { get; set; }
    [JsonPropertyName("totalExp10m")] public long TotalExp10m { get; set; }
    [JsonPropertyName("totalKills10m")] public long TotalKills10m { get; set; }
    [JsonPropertyName("totalAutoLootCount")] public long TotalAutoLootCount { get; set; }
}

public sealed class AutoLootItemDto
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("count")] public int Count { get; set; } = 1;
    [JsonPropertyName("bless")] public int Bless { get; set; } = 1;
    [JsonPropertyName("en")] public int En { get; set; }
    [JsonPropertyName("cat")] public string Cat { get; set; } = "";
    [JsonPropertyName("at")] public long At { get; set; }
}

public sealed class AutoLootDisplayRow
{
    public string Key { get; init; } = "";
    public string RarityBadge { get; init; } = "📦 一般";
    public SolidColorBrush RarityBrush { get; init; } = Fmt.BrushOf("#9BB0CC");
    public string ItemName { get; init; } = "";
    public SolidColorBrush NameBrush { get; init; } = Fmt.BrushOf("#EEF5FF");
    public int Count { get; init; }
    public string CountText => $"×{Count:N0}";
    public string CharSummary { get; init; } = "";
    public string LastAtText { get; init; } = "—";
    public string AutoSinceText { get; init; } = "—";
    public bool IsRare { get; init; }
    public int RarityRank { get; init; }
    public long LastAtMs { get; init; }
}

public sealed class LootScopeOption : IEquatable<LootScopeOption>
{
    public string Key { get; init; } = "all";
    public string Display { get; init; } = "";
    public override string ToString() => Display;
    public bool Equals(LootScopeOption? other) =>
        other is not null && string.Equals(Key, other.Key, StringComparison.Ordinal) && string.Equals(Display, other.Display, StringComparison.Ordinal);
    public override bool Equals(object? obj) => Equals(obj as LootScopeOption);
    public override int GetHashCode() => HashCode.Combine(Key, Display);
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

public sealed class AiBriefDto
{
    [JsonPropertyName("pot"), JsonConverter(typeof(FlexibleIntConverter))] public int Pot { get; set; }
    [JsonPropertyName("tp"), JsonConverter(typeof(FlexibleIntConverter))] public int Tp { get; set; }
    [JsonPropertyName("home"), JsonConverter(typeof(FlexibleIntConverter))] public int Home { get; set; }
    [JsonPropertyName("poly"), JsonConverter(typeof(FlexibleIntConverter))] public int Poly { get; set; }
    [JsonPropertyName("arrow"), JsonConverter(typeof(FlexibleIntConverter))] public int Arrow { get; set; }
    [JsonPropertyName("gem"), JsonConverter(typeof(FlexibleIntConverter))] public int Gem { get; set; }
    [JsonPropertyName("brave"), JsonConverter(typeof(FlexibleIntConverter))] public int Brave { get; set; }
    [JsonPropertyName("stone"), JsonConverter(typeof(FlexibleBoolConverter))] public bool Stone { get; set; }
    [JsonPropertyName("wpn")] public string Wpn { get; set; } = "";
    [JsonPropertyName("books")] public List<string>? Books { get; set; }
}

public sealed class CharacterTelemetry
{
    [JsonPropertyName("aiBrief")] public AiBriefDto? AiBrief { get; set; }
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
    [JsonPropertyName("hotUpdateCap")] public bool HotUpdateCap { get; set; }
    [JsonPropertyName("coreAbi")] public string CoreAbi { get; set; } = "";
    [JsonPropertyName("hotUpdateCount")] public int HotUpdateCount { get; set; }
    [JsonPropertyName("lastHotUpdateAt")] public long LastHotUpdateAt { get; set; }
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
    [JsonPropertyName("goldNetPerHour")] public long? GoldNetPerHour { get; set; }
    public long EffectiveGoldNetPerHour => GoldNetPerHour ?? (GoldNet10m * 6);
    [JsonPropertyName("goldSinceAuto")] public long? GoldSinceAuto { get; set; }
    [JsonPropertyName("autoStartAt")] public long AutoStartAt { get; set; }
    [JsonPropertyName("autoStartKind")] public string AutoStartKind { get; set; } = "";
    [JsonPropertyName("autoLootCount")] public int AutoLootCount { get; set; }
    [JsonPropertyName("autoLootItems")] public List<AutoLootItemDto>? AutoLootItems { get; set; }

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
    [JsonPropertyName("manualTakeover")] public bool ManualTakeover { get; set; }
    [JsonPropertyName("manualTakeoverReason")] public string ManualTakeoverReason { get; set; } = "";
    [JsonPropertyName("manualTakeoverAt")] public long ManualTakeoverAt { get; set; }
    [JsonPropertyName("marketRunActive")] public bool MarketRunActive { get; set; }
    [JsonPropertyName("newbieAutoActive")] public bool NewbieAutoActive { get; set; }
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
    [JsonPropertyName("hitReturnStage")] public string HitReturnStage { get; set; } = "";
    [JsonPropertyName("hitReturnCount")] public int HitReturnCount { get; set; }
    [JsonPropertyName("hitReturnMax")] public int HitReturnMax { get; set; } = 3;
    [JsonPropertyName("hitReturnSpotLabel")] public string HitReturnSpotLabel { get; set; } = "";
    [JsonPropertyName("hitReturnReason")] public string HitReturnReason { get; set; } = "";
    [JsonPropertyName("sustainedStage")] public string SustainedStage { get; set; } = "";
    [JsonPropertyName("sustainedReturnCount")] public int SustainedReturnCount { get; set; }
    [JsonPropertyName("sustainedMaxReturns")] public int SustainedMaxReturns { get; set; } = 3;
    [JsonPropertyName("sustainedReason")] public string SustainedReason { get; set; } = "";
    [JsonPropertyName("sustainedAnchorLabel")] public string SustainedAnchorLabel { get; set; } = "";
    [JsonPropertyName("charSpot")] public CharSpotLiveInfo? CharSpot { get; set; }
    public bool IsEffectivelyDead => InWorld && (Dead || (Hp.HasValue && MaxHp.HasValue && MaxHp.Value > 0 && Hp.Value <= 0));
    // A reconnect snapshot keeps the previous task flags. They describe the
    // previous report, not the current execution state of the character.
    [JsonIgnore] public bool HasLiveState => Online && InWorld && !Stale && !Reconnecting && !IsEffectivelyDead;
    [JsonIgnore] public int? EffectiveHpPct => IsEffectivelyDead ? 0 : VitalPercent(HpPct, Hp, MaxHp);
    [JsonIgnore] public int? EffectiveMpPct => VitalPercent(MpPct, Mp, MaxMp);
    private static int? VitalPercent(int? reported, int? current, int? maximum)
    {
        if (reported is >= 0 and <= 100) return reported;
        if (current is not >= 0 || maximum is not > 0) return null;
        return (int)Math.Round(Math.Min(100d, current.Value * 100d / maximum.Value), MidpointRounding.AwayFromZero);
    }

    [JsonIgnore] public bool HasRosterAlert => RosterAlertSeverity > 0;
    [JsonIgnore] public int RosterAlertSeverity
    {
        get
        {
            if (Stale || Reconnecting || (!Online && !BasicOnly)) return 6;
            if (IsEffectivelyDead) return 7;
            if (InWorld && EffectiveHpPct is < 35) return 5;
            if (CharSpot?.NeedsAttention == true) return 4;
            if (WeightWarn is "over" or "no-attack") return 3;
            if (DevDupWarn || IpDupWarn || DevDupCount > 3 || IpDupCount > 3 ||
                CharacterRowViewModel.IsCharLowGold(this)) return 2;
            return 0;
        }
    }

    [JsonIgnore] public string RosterName
    {
        get
        {
            var name = (CharName ?? "").Trim();
            if (!name.StartsWith("[☁", StringComparison.Ordinal)) return name;
            int index = name.IndexOf(']');
            return index < 0 ? name : name[(index + 1)..].Trim();
        }
    }
    [JsonPropertyName("groupHuntStage")] public string GroupHuntStage { get; set; } = "";
    [JsonPropertyName("groupHuntTarget")] public string GroupHuntTarget { get; set; } = "";
    [JsonPropertyName("groupHuntStatus")] public string GroupHuntStatus { get; set; } = "";
    [JsonPropertyName("groupHuntOutcome")] public string GroupHuntOutcome { get; set; } = "";
    [JsonPropertyName("groupHuntReason")] public string GroupHuntReason { get; set; } = "";
    [JsonPropertyName("groupHuntCode")] public string GroupHuntCode { get; set; } = "";
    [JsonPropertyName("groupHuntCmdId")] public string GroupHuntCmdId { get; set; } = "";
    [JsonPropertyName("groupHuntUpdatedAt")] public long GroupHuntUpdatedAt { get; set; }
    [JsonPropertyName("followCharStage")] public string FollowCharStage { get; set; } = "";
    [JsonPropertyName("followCharTarget")] public string FollowCharTarget { get; set; } = "";
    [JsonPropertyName("followCharMode")] public string FollowCharMode { get; set; } = "";
    [JsonPropertyName("followCharStatus")] public string FollowCharStatus { get; set; } = "";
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
    [JsonPropertyName("aiExecStage")] public string AiExecStage { get; set; } = "";
    [JsonPropertyName("aiExecStatus")] public string AiExecStatus { get; set; } = "";
    [JsonPropertyName("aiExecTaskId")] public string AiExecTaskId { get; set; } = "";
    [JsonPropertyName("aiExecStepIdx")] public int AiExecStepIdx { get; set; }
    [JsonPropertyName("aiExecStepTotal")] public int AiExecStepTotal { get; set; }
    [JsonPropertyName("aiExecDoneSteps")] public int AiExecDoneSteps { get; set; }
    [JsonPropertyName("aiExecFailedSteps")] public int AiExecFailedSteps { get; set; }
    [JsonPropertyName("aiExecSpentGold")] public long AiExecSpentGold { get; set; }
    [JsonPropertyName("aiExecStepResults")] public List<MonitorAiStepResult>? AiExecStepResults { get; set; }
    [JsonPropertyName("nativeAuto")] public JsonElement? NativeAuto { get; set; }
    [JsonPropertyName("squadHumanProfile")] public string SquadHumanProfile { get; set; } = "";
    [JsonPropertyName("humanPersona")] public double HumanPersona { get; set; }
    [JsonPropertyName("humanFatigue")] public double HumanFatigue { get; set; }
    [JsonPropertyName("humanBreaks")] public int HumanBreaks { get; set; }
    [JsonPropertyName("humanBreaking")] public bool HumanBreaking { get; set; }
    [JsonPropertyName("remoteNodeId")] public string RemoteNodeId { get; set; } = "";
    [JsonPropertyName("remoteNodeLabel")] public string RemoteNodeLabel { get; set; } = "";
    [JsonPropertyName("stateSummary")] public string StateSummary { get; set; } = "";
    [JsonPropertyName("tabTitle")] public string TabTitle { get; set; } = "";
    [JsonPropertyName("devMode")] public string DevMode { get; set; } = "";
    [JsonPropertyName("devSpecKey")] public string DevSpecKey { get; set; } = "";
    [JsonPropertyName("devSpec")] public string DevSpec { get; set; } = "";
    [JsonPropertyName("devDetail")] public string DevDetail { get; set; } = "";
    [JsonPropertyName("devFp")] public string DevFp { get; set; } = "";
    [JsonPropertyName("devScope")] public string DevScope { get; set; } = "";
    [JsonPropertyName("privacyShieldOn")] public bool? PrivacyShieldOn { get; set; }
    [JsonPropertyName("privacyRuntimeApiShieldOn")] public bool? PrivacyRuntimeApiShieldOn { get; set; }
    [JsonPropertyName("diagStealthOn")] public bool? DiagStealthOn { get; set; }
    [JsonPropertyName("privacyStealthIpProbeOn")] public bool PrivacyStealthIpProbeOn { get; set; }
    [JsonPropertyName("privacyIsolateMode")] public string PrivacyIsolateMode { get; set; } = "";
    [JsonPropertyName("fpPatched")] public bool FpPatched { get; set; }
    [JsonPropertyName("deepHardened")] public bool DeepHardened { get; set; }
    [JsonPropertyName("chromeFpGroup")] public int ChromeFpGroup { get; set; }
    [JsonPropertyName("chromeFpGroupTabs")] public int ChromeFpGroupTabs { get; set; }
    [JsonPropertyName("needsReloadForNewIdentity")] public bool NeedsReloadForNewIdentity { get; set; }
    [JsonPropertyName("beaconBlockedCount")] public int BeaconBlockedCount { get; set; }
    [JsonPropertyName("publicIp")] public string PublicIp { get; set; } = "";
    [JsonPropertyName("publicIpSource")] public string PublicIpSource { get; set; } = "";
    [JsonPropertyName("devDupCount")] public int DevDupCount { get; set; }
    [JsonPropertyName("devDupWarn")] public bool DevDupWarn { get; set; }
    [JsonPropertyName("ipDupCount")] public int IpDupCount { get; set; }
    [JsonPropertyName("ipDupWarn")] public bool IpDupWarn { get; set; }
    [JsonPropertyName("bagInv")] public CharacterBagInv? BagInv { get; set; }
    [JsonPropertyName("_omit")] public int OmitMask { get; set; }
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
    [JsonPropertyName("taskId")] public string TaskId { get; set; } = "";
    [JsonPropertyName("doneSteps")] public int DoneSteps { get; set; }
    [JsonPropertyName("failedSteps")] public int FailedSteps { get; set; }
    [JsonPropertyName("stepsTotal")] public int StepsTotal { get; set; }
    [JsonPropertyName("spentGold")] public long SpentGold { get; set; }
    [JsonPropertyName("partial")] public bool Partial { get; set; }
    [JsonPropertyName("aborted")] public bool Aborted { get; set; }
    [JsonPropertyName("unfinishedReason")] public string UnfinishedReason { get; set; } = "";
    [JsonPropertyName("stepResults")] public List<MonitorAiStepResult>? StepResults { get; set; }
}

public static class AtomicJsonStore
{
    public static T? Read<T>(string path, out bool corrupted, JsonSerializerOptions? options = null)
    {
        corrupted = false;
        if (!System.IO.File.Exists(path)) return default;
        try
        {
            var text = System.IO.File.ReadAllText(path, System.Text.Encoding.UTF8);
            if (string.IsNullOrWhiteSpace(text)) throw new JsonException("EMPTY_JSON_FILE");
            return JsonSerializer.Deserialize<T>(text, options);
        }
        catch (JsonException)
        {
            corrupted = true;
            TryQuarantine(path);
            return default;
        }
        catch (Exception ex) when (ex is System.IO.IOException or UnauthorizedAccessException)
        {
            System.Diagnostics.Debug.WriteLine($"AtomicJsonStore.Read({path}): {ex.Message}");
            return default;
        }
    }

    public static bool Write<T>(string path, T value, JsonSerializerOptions? options = null)
    {
        var tmp = $"{path}.{Environment.ProcessId}.{Guid.NewGuid():N}.tmp";
        try
        {
            var dir = System.IO.Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) System.IO.Directory.CreateDirectory(dir);
            var bytes = JsonSerializer.SerializeToUtf8Bytes(value, options);
            using (var fs = new System.IO.FileStream(tmp, System.IO.FileMode.Create, System.IO.FileAccess.Write, System.IO.FileShare.None, 4096, System.IO.FileOptions.WriteThrough))
            {
                fs.Write(bytes, 0, bytes.Length);
                fs.Flush(flushToDisk: true);
            }
            System.IO.File.Move(tmp, path, overwrite: true);
            return true;
        }
        catch (Exception ex) when (ex is System.IO.IOException or UnauthorizedAccessException)
        {
            System.Diagnostics.Debug.WriteLine($"AtomicJsonStore.Write({path}): {ex.Message}");
            try { if (System.IO.File.Exists(tmp)) System.IO.File.Delete(tmp); } catch { }
            return false;
        }
    }

    private static void TryQuarantine(string path)
    {
        try
        {
            var bak = $"{path}.corrupt.{DateTimeOffset.UtcNow.ToUnixTimeSeconds()}";
            System.IO.File.Copy(path, bak, overwrite: true);
        }
        catch { }
    }
}

public static class Fmt
{
    public const long MaxSafeUnixMs = 253402300799999L;

    public static string UnixMsLocal(long ms, string format, string fallback = "—")
        => ms is > 0 and <= MaxSafeUnixMs
            ? DateTimeOffset.FromUnixTimeMilliseconds(ms).ToLocalTime().ToString(format)
            : fallback;

    public static string CleanCharName(string? raw)
    {
        var s = (raw ?? "").Trim();
        if (s.StartsWith("[☁"))
        {
            var end = s.IndexOf(']');
            if (end > 0 && end + 1 < s.Length) s = s[(end + 1)..].Trim();
        }
        return s;
    }

    public static string ElapsedSinceMs(long sinceUnixMs)
    {
        if (sinceUnixMs <= 0) return "";
        var sec = Math.Max(0, (DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - sinceUnixMs) / 1000);
        if (sec >= 3600) return $"{sec / 3600}h{(sec % 3600) / 60}m";
        if (sec >= 60) return $"{sec / 60}m{sec % 60:00}s";
        return sec > 0 ? $"{sec}s" : "";
    }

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
    private static readonly ConcurrentDictionary<(string C1, string C2, double Angle), LinearGradientBrush> GradientCache = new();
    private static readonly ConcurrentDictionary<(string TopHex, uint BottomArgb), LinearGradientBrush> VerticalFadeCache = new();

    public static readonly DoubleCollection Dash3_3 = CreateFrozenDash(3, 3);
    public static readonly DoubleCollection Dash5_4 = CreateFrozenDash(5, 4);
    public static readonly DoubleCollection Dash4_3 = CreateFrozenDash(4, 3);
    public static readonly DoubleCollection Dash4_4 = CreateFrozenDash(4, 4);
    public static readonly DoubleCollection Dash5_3 = CreateFrozenDash(5, 3);

    private static DoubleCollection CreateFrozenDash(params double[] values)
    {
        var dc = new DoubleCollection(values);
        dc.Freeze();
        return dc;
    }

    private static readonly SolidColorBrush FallbackBrush = CreateFrozenBrush("#8DA2C0");
    private static SolidColorBrush CreateFrozenBrush(string hex)
    {
        var b = (SolidColorBrush)new BrushConverter().ConvertFromString(hex)!;
        b.Freeze();
        return b;
    }

    public static SolidColorBrush BrushOf(string? hex)
    {
        if (string.IsNullOrWhiteSpace(hex)) return FallbackBrush;
        return BrushCache.GetOrAdd(hex, static h =>
        {
            try
            {
                return CreateFrozenBrush(h);
            }
            catch
            {
                return FallbackBrush;
            }
        });
    }

    public static LinearGradientBrush GradientOf(string c1Hex, string c2Hex, double angle = 90) =>
        GradientCache.GetOrAdd((c1Hex, c2Hex, angle), static k =>
        {
            var g = new LinearGradientBrush(
                (Color)ColorConverter.ConvertFromString(k.C1),
                (Color)ColorConverter.ConvertFromString(k.C2),
                k.Angle);
            g.Freeze();
            return g;
        });

    public static LinearGradientBrush VerticalFadeGradientOf(string topHex, Color bottomColor)
    {
        var bKey = ((uint)bottomColor.A << 24) | ((uint)bottomColor.R << 16) | ((uint)bottomColor.G << 8) | bottomColor.B;
        return VerticalFadeCache.GetOrAdd((topHex, bKey), k =>
        {
            var g = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(0, 1) };
            g.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString(k.TopHex), 0));
            g.GradientStops.Add(new GradientStop(bottomColor, 1));
            g.Freeze();
            return g;
        });
    }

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
        var value = (ver ?? "").Trim();
        if (value.Length == 0 || value.Equals("unknown", StringComparison.OrdinalIgnoreCase)) return "—";
        return value.EndsWith("-gemini", StringComparison.OrdinalIgnoreCase) ? value[..^7] : value;
    }

    // Numeric comparison only. An unidentified build must never imply an upgrade.
    public static int? CompareScriptVersion(string? tab, string? server)
    {
        static Version? Parse(string? raw)
        {
            var value = ShortVer(raw).AsSpan();
            if (!value.IsEmpty && value[0] is 'v' or 'V') value = value[1..];
            return Version.TryParse(value, out var parsed) && parsed.Build >= 0 ? parsed : null;
        }
        var installed = Parse(tab);
        var available = Parse(server);
        return installed == null || available == null ? null : installed.CompareTo(available);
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
    private static readonly SolidColorBrush BgNormal = Fmt.BrushOf("#0D111A");
    private static readonly SolidColorBrush BgAlert = Fmt.BrushOf("#231017");
    private static readonly SolidColorBrush BgPk = Fmt.BrushOf("#241711");
    private static readonly SolidColorBrush BgStale = Fmt.BrushOf("#131620");

    private static readonly SolidColorBrush CGreen = Fmt.BrushOf("#34D399");
    private static readonly SolidColorBrush CCyan = Fmt.BrushOf("#38BDF8");
    private static readonly SolidColorBrush CTeal = Fmt.BrushOf("#2DD4BF");
    private static readonly SolidColorBrush CGold = Fmt.BrushOf("#FBBF24");
    private static readonly SolidColorBrush COrange = Fmt.BrushOf("#FB923C");
    private static readonly SolidColorBrush CRed = Fmt.BrushOf("#FB7185");
    private static readonly SolidColorBrush CPurple = Fmt.BrushOf("#C084FC");
    private static readonly SolidColorBrush CMuted = Fmt.BrushOf("#7E8DA6");
    private static readonly SolidColorBrush CIdleBar = Fmt.BrushOf("#222B3E");

    public string Key { get; }
    public CharacterTelemetry Raw { get; private set; }
    private SolidColorBrush _baseAccentBrush = CIdleBar;
    public SolidColorBrush RowAccentBrush => _isChecked ? CTeal : _baseAccentBrush;

    private bool _isChecked;
    public bool IsChecked
    {
        get => _isChecked;
        set
        {
            if (_isChecked == value) return;
            _isChecked = value;
            OnPropertyChanged(nameof(IsChecked));
            OnPropertyChanged(nameof(RowAccentBrush));
            CheckedChanged?.Invoke(this);
        }
    }
    public void SetCheckedSilent(bool value)
    {
        if (_isChecked == value) return;
        _isChecked = value;
        OnPropertyChanged(nameof(IsChecked));
        OnPropertyChanged(nameof(RowAccentBrush));
    }
    public event Action<CharacterRowViewModel>? CheckedChanged;

    public CharacterRowViewModel(CharacterTelemetry raw, string? latestServerVer = null)
    {
        Key = !string.IsNullOrEmpty(raw.CharKey) ? raw.CharKey : (raw.TabId ?? "");
        Raw = raw;
        Apply(raw, latestServerVer);
    }

    public string ServerBadge { get; private set; } = "";
    public SolidColorBrush ServerBrush { get; private set; } = CCyan;
    public string CharName { get; private set; } = "";
    public string DisplayCharName { get; private set; } = "";
    public string HostShortBadge { get; private set; } = "本機";
    public SolidColorBrush HostBg { get; private set; } = Fmt.BrushOf("#112E2A");
    public SolidColorBrush HostBorder { get; private set; } = Fmt.BrushOf("#2A7A68");
    public SolidColorBrush HostFg { get; private set; } = Fmt.BrushOf("#6EE7B7");
    public bool IsOutdatedVer { get; private set; }
    public bool HotUpdateCap { get; private set; }
    public int HotUpdateCount { get; private set; }
    public string ClassLevelText { get; private set; } = "";
    public string LocationText { get; private set; } = "";
    public string ZoneTag { get; private set; } = "";
    public string ControlBadge { get; private set; } = "";
    public string VersionHint { get; private set; } = "";
    public string ActivityHint { get; private set; } = "";
    public string JourneyBadge { get; private set; } = "";
    public string JourneyHint { get; private set; } = "";
    public string PaceLabel { get; private set; } = "";
    public Visibility JourneyVisibility => JourneyBadge.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
    public SolidColorBrush JourneyBrush { get; private set; } = CMuted;

    private static string ReportTime(long ms) => Fmt.UnixMsLocal(ms, "MM/dd HH:mm:ss", "尚無時間");

    private void UpdateMovementDetail(CharacterTelemetry t)
    {
        var live = t.HasLiveState;
        var moving = !string.IsNullOrWhiteSpace(t.GroupHuntStage);
        var status = moving ? "moving" : t.GroupHuntOutcome;
        JourneyBadge = string.IsNullOrWhiteSpace(t.GroupHuntCmdId) ? "" : status switch
        {
            "moving" => "途中", "arrived" => "抵達", "cancelled" => "取消", "failed" => "未達", _ => ""
        };
        if (!live && moving) JourneyBadge = "";
        JourneyBrush = status switch
        {
            "failed" => COrange, "moving" => CGold, "arrived" => CTeal, _ => CMuted
        };
        var profile = t.SquadHumanProfile switch
        {
            "natural" => "自然", "relaxed" => "舒緩", "fast" => "快速", "off" => "關閉",
            "stealth" => "慢速", _ => "未回報"
        };
        PaceLabel = !live ? "未連線或暫停" : t.HumanBreaking && t.SquadHumanProfile != "off" ? "安全微歇" : profile;
        var info = new List<string> { $"操作節奏  {PaceLabel}  ·  微歇 {t.HumanBreaks:N0} 次" };
        if (!string.IsNullOrWhiteSpace(AutoDetailText)) info.Add(AutoDetailText);
        if (JourneyBadge.Length > 0)
        {
            info.Add($"{(moving ? "目前行程" : "上次行程")}  {JourneyBadge}  ·  {ReportTime(t.GroupHuntUpdatedAt)}");
            if (!string.IsNullOrWhiteSpace(t.GroupHuntTarget)) info.Add(t.GroupHuntTarget);
            if (!moving && !string.IsNullOrWhiteSpace(t.GroupHuntReason)) info.Add(t.GroupHuntReason);
            if (!string.IsNullOrWhiteSpace(t.GroupHuntStatus)) info.Add(t.GroupHuntStatus);
            if (!moving && !string.IsNullOrWhiteSpace(t.GroupHuntCode)) info.Add(t.GroupHuntCode);
            info.Add(t.GroupHuntCmdId);
        }
        ActivityHint = string.Join("\n", info.Distinct());
        JourneyHint = JourneyBadge.Length > 0 ? ActivityHint + "\n按一下查看這趟行程的 LOG" : "";
    }
    public SolidColorBrush ControlBadgeBrush { get; private set; } = CMuted;
    public string BrowserGroupShort { get; private set; } = "—";
    public string VerShort { get; private set; } = "";

    public string StateBadge { get; private set; } = "";
    public SolidColorBrush StateBrush { get; private set; } = CMuted;
    public SolidColorBrush StatePillBg { get; private set; } = Fmt.BrushOf("#152238");
    public SolidColorBrush StatePillBorder { get; private set; } = Fmt.BrushOf("#2A4066");
    public string SquadCompactLine { get; private set; } = "單練";
    public SolidColorBrush SquadCompactBrush { get; private set; } = CMuted;
    public string HpText { get; private set; } = "—";
    public string HpShortText { get; private set; } = "—";
    public double HpPct { get; private set; }
    public SolidColorBrush HpBrush { get; private set; } = CGreen;
    public string MpText { get; private set; } = "—";
    public string MpShortText { get; private set; } = "—";
    public double MpPct { get; private set; }
    public string VitalsExtra { get; private set; } = "";
    public SolidColorBrush VitalsExtraBrush { get; private set; } = CMuted;

    public string ExpPctText { get; private set; } = "—";
    public double ExpPctVal { get; private set; }
    public string Exp10mText { get; private set; } = "—";
    public string Exp10mShort { get; private set; } = "+0";
    public string ExpRateText { get; private set; } = "";
    public string ExpFooterLine { get; private set; } = "";
    public string GoldHoldLine { get; private set; } = "—";
    public SolidColorBrush GameAutoBtnBg { get; private set; } = Fmt.BrushOf("#15233C");
    public SolidColorBrush GameAutoBtnBorder { get; private set; } = Fmt.BrushOf("#2B446B");
    public SolidColorBrush EdisonAutoBtnBg { get; private set; } = Fmt.BrushOf("#15233C");
    public SolidColorBrush EdisonAutoBtnBorder { get; private set; } = Fmt.BrushOf("#2B446B");
    public SolidColorBrush ReloadBtnBg { get; private set; } = Fmt.BrushOf("#15233C");
    public SolidColorBrush ReloadBtnBorder { get; private set; } = Fmt.BrushOf("#2B446B");
    public string ReloadBtnToolTip { get; private set; } = "單獨 F5 重整此分頁";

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
    public string GoldNet10mText { get; private set; } = "0";
    public SolidColorBrush GoldNet10mBrush { get; private set; } = CMuted;
    public string GoldNetPerHourText { get; private set; } = "預估 0/時";
    public SolidColorBrush GoldNetPerHourBrush { get; private set; } = CMuted;
    public string GoldNetInlineLine { get; private set; } = "盈虧 0 · 0/時";
    public string GoldDetailTooltip { get; private set; } = "";
    public string GoldSessionText { get; private set; } = "+0";
    public string AutoLootText { get; private set; } = "—";
    public string KillsDeathsText { get; private set; } = "0 / 0";
    private double _gold10mSharePct;
    public double Gold10mSharePct
    {
        get => _gold10mSharePct;
        set
        {
            if (Math.Abs(_gold10mSharePct - value) < 0.0001) return;
            _gold10mSharePct = value;
            OnPropertyChanged(nameof(Gold10mSharePct));
        }
    }
    private int _rankIndex;
    public int RankIndex
    {
        get => _rankIndex;
        set
        {
            if (_rankIndex == value) return;
            _rankIndex = value;
            OnPropertyChanged(nameof(RankIndex));
        }
    }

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

    public string DeviceSpecText { get; private set; } = "💻 待F5讀規格";
    public SolidColorBrush DeviceSpecBrush { get; private set; } = CMuted;
    public string PublicIpText { get; private set; } = "🌐 偵測中…";
    public SolidColorBrush PublicIpBrush { get; private set; } = CMuted;
    public string DeviceIpTooltip { get; private set; } = "";
    public const long LowGoldWarnThreshold = 10_000;
    public static bool IsCharLowGold(CharacterTelemetry? t) =>
        t != null && t.InWorld && t.Gold.HasValue && t.Gold.Value < LowGoldWarnThreshold;

    public bool IsDupWarn { get; private set; }
    public bool IsLowGold { get; private set; }
    public Visibility LowGoldWarnVisibility => IsLowGold ? Visibility.Visible : Visibility.Collapsed;
    public SolidColorBrush GoldHoldBrush { get; private set; } = Fmt.BrushOf("#B4C6DF");
    public FontWeight GoldHoldFontWeight => IsLowGold ? FontWeights.Bold : FontWeights.Normal;

    public SolidColorBrush RowBackground { get; private set; } = BgNormal;
    public bool IsAlert { get; private set; }
    public bool IsAutoActive { get; private set; }
    public bool IsPkActive { get; private set; }

    public string DetailLine1 { get; private set; } = "";
    public string DetailLine2 { get; private set; } = "";
    public string DetailLine3 { get; private set; } = "";

    private string _lastRenderSig = "";
    private string _lastSlowSig = "";
    private static readonly PropertyChangedEventArgs EmptyPropArgs = new(string.Empty);
    private static readonly ConcurrentDictionary<string, PropertyChangedEventArgs> PropArgsCache = new(StringComparer.Ordinal);

    public void Apply(CharacterTelemetry t, string? latestServerVer = null)
    {
        Raw = t;
        var csKey = t.CharSpot;
        var mtTick = t.ManualTakeover ? DateTimeOffset.UtcNow.ToUnixTimeSeconds() : 0L;
        var staleSec = t.Stale ? (long)Math.Round(t.AgeMs / 1000.0) : 0L;
        var renderSig = string.Concat(
            t.Server, "|", t.CharName, "|", t.RemoteNodeId, "|", t.RemoteNodeLabel, "|", t.Ver, "|", latestServerVer, "|",
            t.Online ? "1" : "0", t.Stale ? "1" : "0", t.Reconnecting ? "1" : "0", t.InWorld ? "1" : "0", t.Dead ? "1" : "0", t.IsEffectivelyDead ? "1" : "0",
            t.PkEnabled ? "1" : "0", t.GameAutoOn ? "1" : "0", t.EdisonAutoOn ? "1" : "0", t.ManualTakeover ? "1" : "0", "|", mtTick, "|", staleSec, "|",
            t.Hp, "/", t.MaxHp, "/", t.HpPct, "|", t.Mp, "/", t.MaxMp, "/", t.MpPct, "|",
            t.MapId, ":", t.MapName, ":", t.X, ",", t.Y, ":", t.ZoneKind, "|",
            t.WeightPct, ":", t.WeightWarn, ":", t.BagPct, ":", t.Ac, ":", t.Mr, ":", t.Lawful, ":", t.NearbyPc, ":", t.Debuffs?.Count ?? 0, "|",
            t.ExpPct, ":", t.Exp10m, ":", t.ExpPerHour, "|",
            t.Gold, ":", t.Gold10m, ":", t.GoldNet10m, ":", t.GoldPerHour, ":", t.GoldNetPerHour, ":", t.GoldNetSession, ":", t.GoldLootSession, ":", t.GoldSinceAuto, "|",
            t.AutoLootCount, ":", t.Kills10m, ":", t.KillsSession, ":", t.DeathsSession, ":", t.Level, ":", t.ClassName, "|",
            t.StateSummary, "|", t.AutoMessage, "|", t.AutoHuntMode, "|", t.ManualTakeoverReason, "|", t.PkTargetName, "|", t.PkReason, "|", t.PolyName, "|", t.ProfileName, "|",
            t.SquadRole, ":", t.SquadActive ? "1" : "0", ":", t.SquadChannel, ":", t.SquadCmdLagMs, ":", t.SquadBlocker, ":", t.SquadStatus, ":", t.SquadFollowAllActive ? "1" : "0", ":", t.SquadFollowAllPhase, ":", t.SquadPendingState, ":", t.SquadHumanProfile, ":", t.HumanBreaking ? "1" : "0", ":", t.HumanBreaks, "|",
            t.InParty ? "1" : "0", ":", t.PartyCount, ":", t.PartyIsLeader ? "1" : "0", ":", t.PartyRecruitOpen ? "1" : "0", ":", t.AutoPartyStage, "|",
            t.DevSpec, ":", t.DevDupCount, ":", t.PublicIp, ":", t.IpDupCount, ":", t.DevMode, ":", t.PrivacyShieldOn, ":", t.DeepHardened ? "1" : "0", ":", t.NeedsReloadForNewIdentity ? "1" : "0", ":", t.BeaconBlockedCount, "|",
            t.PathHuntStage, ":", t.GroupHuntStage, ":", t.GroupHuntOutcome, ":", t.GroupHuntCmdId, ":", t.GroupHuntStatus, ":", t.GroupHuntReason, "|",
            t.FollowCharStage, ":", t.TripStage, ":", t.DeathReturnStage, ":", t.AiExecStage, ":", t.HitReturnStage, ":", t.SustainedStage, "|",
            t.HotUpdateCap ? "1" : "0", ":", t.HotUpdateCount, ":", t.ControlCapable ? "1" : "0", ":", t.BasicOnly ? "1" : "0", "|",
            csKey == null ? "" : $"{csKey.Assigned}:{csKey.Enabled}:{csKey.Stage}:{csKey.StageLabel}:{csKey.ActiveSlot}:{csKey.SpotLabel}:{csKey.SpotName}:{csKey.AutoMode}:{csKey.ReturnCount}:{csKey.MaxReturns}:{csKey.Dist}:{csKey.DriftRadius}:{csKey.BackupEnabled}:{csKey.ProgressText}:{csKey.LastDriftReason}:{csKey.Note}:{csKey.RoutePolicy}");
        if (renderSig == _lastRenderSig) return;
        _lastRenderSig = renderSig;

        var slowSig = string.Concat(
            t.Server, "|", t.CharName, "|", t.RemoteNodeId, "|", t.RemoteNodeLabel, "|", t.Ver, "|", latestServerVer, "|",
            t.Online ? "1" : "0", t.Stale ? "1" : "0", t.Reconnecting ? "1" : "0", t.InWorld ? "1" : "0", t.Dead ? "1" : "0", t.IsEffectivelyDead ? "1" : "0",
            t.PkEnabled ? "1" : "0", t.GameAutoOn ? "1" : "0", t.EdisonAutoOn ? "1" : "0", t.ManualTakeover ? "1" : "0",
            t.HasRosterAlert ? "1" : "0", IsCharLowGold(t) ? "1" : "0", "|", staleSec, "|",
            t.ZoneKind, "|", t.WeightWarn, "|", t.Level, ":", t.ClassName, "|",
            t.StateSummary, "|", t.AutoMessage, "|", t.AutoHuntMode, "|", t.ManualTakeoverReason, "|", t.PkTargetName, "|", t.PkReason, "|", t.AutoStopReason, "|",
            t.SquadRole, ":", t.SquadActive ? "1" : "0", ":", t.SquadChannel, ":", t.SquadBlocker, ":", t.SquadStatus, ":", t.SquadFollowAllActive ? "1" : "0", ":", t.SquadFollowAllPhase, ":", t.SquadPendingState, ":", t.SquadRelayTransport, ":", t.SquadRelayConnected ? "1" : "0", ":", t.SquadSupportOnly ? "1" : "0", ":", t.SquadFollowMode, ":", t.SquadHumanProfile, ":", t.HumanBreaking ? "1" : "0", ":", t.HumanBreaks, "|",
            t.InParty ? "1" : "0", ":", t.PartyCount, ":", t.PartyIsLeader ? "1" : "0", ":", t.PartyRecruitOpen ? "1" : "0", ":", t.AutoPartyStage, "|",
            t.DevSpec, ":", t.DevFp, ":", t.DevDupCount, ":", t.PublicIp, ":", t.IpDupCount, ":", t.PublicIpSource, ":", t.DevMode, ":", t.PrivacyShieldOn, ":", t.DeepHardened ? "1" : "0", ":", t.NeedsReloadForNewIdentity ? "1" : "0", ":", t.BeaconBlockedCount, "|",
            t.PathHuntStage, ":", t.GroupHuntStage, ":", t.GroupHuntOutcome, ":", t.GroupHuntCmdId, ":", t.GroupHuntStatus, ":", t.GroupHuntReason, ":", t.GroupHuntTarget, "|",
            t.FollowCharStage, ":", t.FollowCharTarget, ":", t.GroupFindStage, ":", t.GroupFindTarget, ":", t.TripStage, ":", t.DeathReturnStage, ":", t.AiExecStage, ":", t.AiExecStatus, ":", t.AiExecStepIdx, ":", t.HitReturnStage, ":", t.HitReturnCount, ":", t.SustainedStage, ":", t.SustainedReturnCount, "|",
            t.HotUpdateCap ? "1" : "0", ":", t.HotUpdateCount, ":", t.ControlCapable ? "1" : "0", ":", t.BasicOnly ? "1" : "0", ":", t.BrowserId, "|",
            csKey == null ? "" : $"{csKey.Assigned}:{csKey.Enabled}:{csKey.Stage}:{csKey.StageLabel}:{csKey.ActiveSlot}:{csKey.SpotLabel}:{csKey.SpotName}:{csKey.AutoMode}:{csKey.ReturnCount}:{csKey.MaxReturns}:{csKey.Dist}:{csKey.DriftRadius}:{csKey.BackupEnabled}:{csKey.ProgressText}:{csKey.LastDriftReason}:{csKey.Note}:{csKey.RoutePolicy}");
        var fastOnlyDiff = slowSig == _lastSlowSig && _lastSlowSig.Length > 0;
        var prevStateBadge = StateBadge;
        var prevLoc = LocationText;
        var prevHpT = HpText; var prevHpS = HpShortText; var prevHpP = HpPct; var prevHpB = HpBrush;
        var prevMpT = MpText; var prevMpS = MpShortText; var prevMpP = MpPct;
        var prevVit = VitalsExtra; var prevVitB = VitalsExtraBrush;
        var prevExpP = ExpPctText; var prevExpV = ExpPctVal; var prevExp10 = Exp10mText; var prevExp10S = Exp10mShort; var prevExpR = ExpRateText; var prevExpF = ExpFooterLine;
        var prevGoldEx = GoldExactText; var prevGoldSh = GoldShortText; var prevGoldHl = GoldHoldLine; var prevGoldSa = GoldSinceAutoText; var prevGoldSaB = GoldSinceAutoBrush;
        var prevGold10 = Gold10mText; var prevGold10B = Gold10mBrush; var prevGoldHr = GoldPerHourText;
        var prevNet10 = GoldNet10mText; var prevNet10B = GoldNet10mBrush; var prevNetHr = GoldNetPerHourText; var prevNetHrB = GoldNetPerHourBrush;
        var prevNetIn = GoldNetInlineLine; var prevGoldTip = GoldDetailTooltip; var prevGoldSes = GoldSessionText;
        var prevLoot = AutoLootText; var prevKd = KillsDeathsText;
        var prevSqDet = SquadDetailText; var prevSqTr = SquadTransportText;
        var prevD1 = DetailLine1; var prevD2 = DetailLine2; var prevD3 = DetailLine3;

        var live = t.HasLiveState;
        var fresh = t.Online && !t.Stale && !t.Reconnecting;
        var badWt = t.WeightWarn == "over" || t.WeightWarn == "no-attack";

        // Fast-changing fields: always updated (location, HP/MP/vitals, exp, gold, loot, K/D, manual-takeover clock)
        var mapStr = !string.IsNullOrWhiteSpace(t.MapName) ? t.MapName : (t.MapId.HasValue ? $"地圖 {t.MapId}" : "未在地圖");
        var xyStr = (t.X.HasValue && t.Y.HasValue) ? $" ({t.X},{t.Y})" : "";
        LocationText = mapStr + xyStr;

        static string FormatVital(int? current, int? maximum, int? pct) =>
            current >= 0 && maximum > 0 && pct.HasValue ? $"{current}/{maximum} ({pct}%)" : pct.HasValue ? $"{pct}%" : "—";
        int? hp = t.EffectiveHpPct, mp = t.EffectiveMpPct;
        HpPct = hp ?? 0;
        HpShortText = FormatVital(t.Hp, t.MaxHp, hp);
        HpText = "HP " + HpShortText;
        HpBrush = hp == null || !fresh ? CMuted : HpPct < 35 ? CRed : (HpPct < 65 ? COrange : CGreen);

        MpPct = mp ?? 0;
        MpShortText = FormatVital(t.Mp, t.MaxMp, mp);
        MpText = "MP " + MpShortText;

        var extras = new List<string>(3);
        if (t.WeightPct.HasValue) extras.Add($"重 {t.WeightPct.Value:0}%");
        if (t.Debuffs != null && t.Debuffs.Count > 0) extras.Add(string.Join("/", t.Debuffs));
        if (t.NearbyPc > 0) extras.Add($"附近人 {t.NearbyPc}");
        VitalsExtra = string.Join(" · ", extras);
        VitalsExtraBrush = (badWt || (t.Debuffs?.Count ?? 0) > 0) ? COrange : CMuted;

        ExpPctVal = t.ExpPct ?? 0;
        ExpPctText = t.ExpPct.HasValue ? $"{t.ExpPct.Value:0.00}%" : (t.BasicOnly ? "需升級" : "—");
        Exp10mText = t.Exp10m > 0 ? $"10分 +{Fmt.Compact(t.Exp10m)}" : "10分 +0";
        Exp10mShort = t.Exp10m > 0 ? $"+{Fmt.Compact(t.Exp10m)}" : "+0";
        ExpRateText = t.ExpPerHour > 0 ? $"{Fmt.Compact(t.ExpPerHour)}/時 · {t.Kills10m}殺" : (t.KillsSession > 0 ? $"本場 {t.KillsSession}殺" : "");
        var expFootParts = new List<string>(3);
        if (t.ExpPerHour > 0) expFootParts.Add($"{Fmt.Compact(t.ExpPerHour)}/時");
        if (t.Kills10m > 0) expFootParts.Add($"{t.Kills10m}殺");
        else if (t.KillsSession > 0) expFootParts.Add($"場{t.KillsSession}殺");
        if (t.AutoLootCount > 0) expFootParts.Add($"📦{t.AutoLootCount}");
        ExpFooterLine = expFootParts.Count > 0 ? string.Join(" · ", expFootParts) : "—";

        IsLowGold = IsCharLowGold(t);
        GoldExactText = t.Gold.HasValue ? Fmt.Exact(t.Gold.Value) : "—";
        GoldShortText = t.Gold.HasValue ? Fmt.Compact(t.Gold.Value) : (t.BasicOnly ? "需7.0.165" : "");
        GoldHoldLine = IsLowGold
            ? $"⚠ 持 {Fmt.Exact(t.Gold!.Value)}"
            : (t.Gold.HasValue ? $"持 {Fmt.Compact(t.Gold.Value)}" : "持 —");
        GoldHoldBrush = IsLowGold ? CRed : Fmt.BrushOf("#B4C6DF");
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
        var net10 = t.GoldNet10m;
        var netHr = t.EffectiveGoldNetPerHour;
        GoldNet10mText = Fmt.Exact(net10, signed: true);
        GoldNet10mBrush = net10 > 0 ? CGreen : (net10 < 0 ? CRed : CMuted);
        GoldNetPerHourText = $"預估 {Fmt.Compact(netHr, signed: true)}/時";
        GoldNetPerHourBrush = netHr > 0 ? Fmt.BrushOf("#6EE7B7") : (netHr < 0 ? Fmt.BrushOf("#FDA4AF") : CMuted);
        GoldNetInlineLine = $"盈虧 {Fmt.Compact(net10, signed: true)} · {Fmt.Compact(netHr, signed: true)}/時";
        GoldDetailTooltip =
            (IsLowGold ? $"⚠ 金幣過低警告：目前僅剩 {GoldExactText} 金幣（低於 {LowGoldWarnThreshold:N0}）\n" : "") +
            $"持有金幣：{GoldExactText}\n" +
            $"10分鐘打幣獲取：+{t.Gold10m:N0}（預估 {Fmt.Compact(t.GoldPerHour)}/時）\n" +
            $"10分鐘金幣盈虧：{Fmt.Exact(net10, signed: true)}（預估 {Fmt.Compact(netHr, signed: true)}/時）\n" +
            $"本場淨盈虧：{Fmt.Exact(t.GoldNetSession, signed: true)}";
        GoldSessionText = $"+{t.GoldLootSession:N0}";
        AutoLootText = t.AutoLootCount > 0 ? $"📦 {t.AutoLootCount:N0}件" : "—";
        KillsDeathsText = $"{t.Kills10m} / {t.DeathsSession}";

        var autoGoldSeg = string.IsNullOrEmpty(GoldSinceAutoText) ? "" : $" · {GoldSinceAutoText}";
        var autoLootSeg = t.AutoLootCount > 0 ? $" · 📦本次物品 {t.AutoLootCount:N0}件" : "";
        DetailLine2 = $"能力：AC {(t.Ac?.ToString() ?? "—")} / MR {(t.Mr?.ToString() ?? "—")} / 正義 {(t.Lawful?.ToString() ?? "—")} · 負重 {(t.WeightPct.HasValue ? t.WeightPct.Value.ToString("0.0") + "%" : "—")} / 背包 {(t.BagPct.HasValue ? t.BagPct + "%" : "—")} · 角色檔：{(string.IsNullOrEmpty(t.ProfileName) ? "—" : t.ProfileName)} · 變身：{(string.IsNullOrEmpty(t.PolyName) ? "—" : t.PolyName)} · 本場打幣 +{t.GoldLootSession:N0}{autoGoldSeg}{autoLootSeg}";

        if (fastOnlyDiff)
        {
            if (live && t.SquadRole != "off")
            {
                var modeStr = t.SquadFollowAllActive ? $"跟隨({t.SquadFollowAllPhase})" : (t.SquadActive ? (t.SquadSupportOnly ? "純補守護" : "執勤聯防") : "未執勤");
                var relayStr = (t.SquadRelayTransport ?? "").StartsWith("ws", StringComparison.OrdinalIgnoreCase)
                    ? (t.SquadCmdLagMs >= 0 ? $"⚡WS {t.SquadCmdLagMs}ms" : "⚡WS")
                    : (t.SquadRelayConnected ? "🌐HTTP" : "單瀏覽器");
                SquadDetailText = $"{modeStr} · {relayStr}";
                SquadTransportText = $"{relayStr} · {BrowserGroupShort}";
            }
            if (!t.Reconnecting && !t.Stale && t.Online && t.InWorld && !t.IsEffectivelyDead && t.ManualTakeover)
            {
                var mtDur = Fmt.ElapsedSinceMs(t.ManualTakeoverAt);
                var mtTail = string.IsNullOrWhiteSpace(t.ManualTakeoverReason) ? "" : $"·{t.ManualTakeoverReason}";
                StateBadge = string.IsNullOrEmpty(mtDur) ? $"🖐 手動接管{mtTail}" : $"🖐 接管 {mtDur}{mtTail}";
            }
            if (StateBadge != prevStateBadge) OnPropertyChanged(nameof(StateBadge));
            if (LocationText != prevLoc) OnPropertyChanged(nameof(LocationText));
            if (HpText != prevHpT) OnPropertyChanged(nameof(HpText));
            if (HpShortText != prevHpS) OnPropertyChanged(nameof(HpShortText));
            if (Math.Abs(HpPct - prevHpP) > 0.0001) OnPropertyChanged(nameof(HpPct));
            if (!ReferenceEquals(HpBrush, prevHpB)) OnPropertyChanged(nameof(HpBrush));
            if (MpText != prevMpT) OnPropertyChanged(nameof(MpText));
            if (MpShortText != prevMpS) OnPropertyChanged(nameof(MpShortText));
            if (Math.Abs(MpPct - prevMpP) > 0.0001) OnPropertyChanged(nameof(MpPct));
            if (VitalsExtra != prevVit) OnPropertyChanged(nameof(VitalsExtra));
            if (!ReferenceEquals(VitalsExtraBrush, prevVitB)) OnPropertyChanged(nameof(VitalsExtraBrush));
            if (ExpPctText != prevExpP) OnPropertyChanged(nameof(ExpPctText));
            if (Math.Abs(ExpPctVal - prevExpV) > 0.0001) OnPropertyChanged(nameof(ExpPctVal));
            if (Exp10mText != prevExp10) OnPropertyChanged(nameof(Exp10mText));
            if (Exp10mShort != prevExp10S) OnPropertyChanged(nameof(Exp10mShort));
            if (ExpRateText != prevExpR) OnPropertyChanged(nameof(ExpRateText));
            if (ExpFooterLine != prevExpF) OnPropertyChanged(nameof(ExpFooterLine));
            if (GoldExactText != prevGoldEx) OnPropertyChanged(nameof(GoldExactText));
            if (GoldShortText != prevGoldSh) OnPropertyChanged(nameof(GoldShortText));
            if (GoldHoldLine != prevGoldHl) OnPropertyChanged(nameof(GoldHoldLine));
            if (GoldSinceAutoText != prevGoldSa) OnPropertyChanged(nameof(GoldSinceAutoText));
            if (!ReferenceEquals(GoldSinceAutoBrush, prevGoldSaB)) OnPropertyChanged(nameof(GoldSinceAutoBrush));
            if (Gold10mText != prevGold10) OnPropertyChanged(nameof(Gold10mText));
            if (!ReferenceEquals(Gold10mBrush, prevGold10B)) OnPropertyChanged(nameof(Gold10mBrush));
            if (GoldPerHourText != prevGoldHr) OnPropertyChanged(nameof(GoldPerHourText));
            if (GoldNet10mText != prevNet10) OnPropertyChanged(nameof(GoldNet10mText));
            if (!ReferenceEquals(GoldNet10mBrush, prevNet10B)) OnPropertyChanged(nameof(GoldNet10mBrush));
            if (GoldNetPerHourText != prevNetHr) OnPropertyChanged(nameof(GoldNetPerHourText));
            if (!ReferenceEquals(GoldNetPerHourBrush, prevNetHrB)) OnPropertyChanged(nameof(GoldNetPerHourBrush));
            if (GoldNetInlineLine != prevNetIn) OnPropertyChanged(nameof(GoldNetInlineLine));
            if (GoldDetailTooltip != prevGoldTip) OnPropertyChanged(nameof(GoldDetailTooltip));
            if (GoldSessionText != prevGoldSes) OnPropertyChanged(nameof(GoldSessionText));
            if (AutoLootText != prevLoot) OnPropertyChanged(nameof(AutoLootText));
            if (KillsDeathsText != prevKd) OnPropertyChanged(nameof(KillsDeathsText));
            if (SquadDetailText != prevSqDet) OnPropertyChanged(nameof(SquadDetailText));
            if (SquadTransportText != prevSqTr) OnPropertyChanged(nameof(SquadTransportText));
            if (DetailLine2 != prevD2) OnPropertyChanged(nameof(DetailLine2));
            return;
        }

        // Slow fields: only recomputed when status/badges/host/spot/squad/privacy/version change
        var srv = string.IsNullOrWhiteSpace(t.Server) ? "S2" : t.Server.ToUpperInvariant();
        ServerBadge = srv;
        ServerBrush = srv == "S3" ? CPurple : CCyan;
        CharName = string.IsNullOrWhiteSpace(t.CharName) ? "(未命名)" : t.CharName;
        var cleanNm = t.RosterName;
        DisplayCharName = cleanNm.Length == 0 ? "(未命名)" : cleanNm;
        IsRemote = !string.IsNullOrWhiteSpace(t.RemoteNodeId) || (t.TabId ?? "").StartsWith("remote:", StringComparison.OrdinalIgnoreCase);
        RemoteNodeTag = !string.IsNullOrWhiteSpace(t.RemoteNodeLabel) ? ("☁ " + t.RemoteNodeLabel) : (IsRemote ? "☁ 遠端" : "");

        var nid = (t.RemoteNodeId ?? "").Trim().ToLowerInvariant();
        if (!IsRemote)
        {
            HostShortBadge = "本機"; HostBg = Fmt.BrushOf("#112E2A"); HostBorder = Fmt.BrushOf("#2A7A68"); HostFg = Fmt.BrushOf("#6EE7B7");
        }
        else if (nid.Contains("gcp") || (t.RemoteNodeLabel ?? "").Contains("GCP", StringComparison.OrdinalIgnoreCase))
        {
            HostShortBadge = "GCP"; HostBg = Fmt.BrushOf("#0E2944"); HostBorder = Fmt.BrushOf("#0284C7"); HostFg = Fmt.BrushOf("#7DD3FC");
        }
        else if (nid.Contains("contabo") || (t.RemoteNodeLabel ?? "").Contains("Contabo", StringComparison.OrdinalIgnoreCase))
        {
            HostShortBadge = "Contabo"; HostBg = Fmt.BrushOf("#33230F"); HostBorder = Fmt.BrushOf("#D97706"); HostFg = Fmt.BrushOf("#FDE68A");
        }
        else if (nid.StartsWith("win", StringComparison.Ordinal) || (t.RemoteNodeLabel ?? "").StartsWith("Win", StringComparison.OrdinalIgnoreCase))
        {
            HostShortBadge = "Win"; HostBg = Fmt.BrushOf("#261942"); HostBorder = Fmt.BrushOf("#7C3AED"); HostFg = Fmt.BrushOf("#DDD6FE");
        }
        else
        {
            var lbl = (string.IsNullOrWhiteSpace(t.RemoteNodeLabel) ? t.RemoteNodeId : t.RemoteNodeLabel)?.Trim();
            if (string.IsNullOrEmpty(lbl)) lbl = "遠端";
            HostShortBadge = lbl.Length > 6 ? lbl[..6] : lbl;
            HostBg = Fmt.BrushOf("#152A45"); HostBorder = Fmt.BrushOf("#3B82F6"); HostFg = Fmt.BrushOf("#93C5FD");
        }

        IsPathHuntActive = live && !string.IsNullOrWhiteSpace(t.PathHuntStage) && t.PathHuntStage != "idle";
        VerShort = Fmt.ShortVer(t.Ver);
        var srvVerClean = (latestServerVer ?? "").Trim();
        var versionOrder = Fmt.CompareScriptVersion(t.Ver, srvVerClean);
        IsOutdatedVer = fresh && versionOrder < 0;
        BrowserGroupShort = "瀏覽器 #" + Fmt.ShortBrowserId(t.BrowserId);
        var canHotUpdate = t.ControlCapable && t.HotUpdateCap;
        ControlBadge = !fresh || versionOrder == null ? $"· {VerShort}" : IsOutdatedVer ? $"⬆{VerShort}" : (canHotUpdate ? $"⚡{VerShort}" : $"🖥{VerShort}");
        ControlBadgeBrush = !fresh || versionOrder == null ? CMuted : IsOutdatedVer ? CGold : (canHotUpdate ? CTeal : COrange);
        var comparison = !fresh ? "等待新回報" : versionOrder switch
        {
            null => "版本未確認", < 0 => "可更新", > 0 => "分頁版本較新", _ => "版本一致"
        };
        VersionHint = $"分頁  {VerShort}  ·  {comparison}\n主控腳本  {Fmt.ShortVer(srvVerClean)}\n" +
            (canHotUpdate ? $"支援免重整更新  ·  累計 {t.HotUpdateCount:N0} 次" : "目前不支援免重整更新") +
            (t.LastHotUpdateAt > 0 ? $"\n最近熱更新  {ReportTime(t.LastHotUpdateAt)}" : "") +
            (string.IsNullOrWhiteSpace(t.CoreAbi) ? "" : $"\n核心  {t.CoreAbi}");

        var clsPart = string.IsNullOrWhiteSpace(t.ClassName) ? "" : t.ClassName + " ";
        var lvPart = t.Level > 0 ? $"Lv.{t.Level}" : (t.BasicOnly ? "待升級" : "Lv.?");
        ClassLevelText = clsPart + lvPart;

        ZoneTag = t.ZoneKind switch { "safe" => "安全區", "combat" => "戰鬥區", _ => "" };

        IsPkActive = live && t.PkEnabled;
        IsAutoActive = live && (t.EdisonAutoOn || t.GameAutoOn);
        var isExposed = string.Equals(t.DevMode, "real", StringComparison.OrdinalIgnoreCase) || t.PrivacyShieldOn == false;
        var devWarn = t.DevDupWarn || t.DevDupCount > 3 || isExposed;
        var ipWarn = t.IpDupWarn || t.IpDupCount > 3;
        IsDupWarn = devWarn || ipWarn;
        IsAlert = t.HasRosterAlert;

        var rawSpec = (t.DevSpec ?? "").Trim();
        if (isExposed)
        {
            DeviceSpecText = "⚠ 🛡隱私盾關 · " + (string.IsNullOrEmpty(rawSpec) ? "真實硬體曝露" : rawSpec);
            DeviceSpecBrush = CRed;
        }
        else if (!string.IsNullOrEmpty(rawSpec))
        {
            var cntSfx = devWarn ? $" (重複×{t.DevDupCount}!)" : (t.DevDupCount >= 2 ? $" · ×{t.DevDupCount}" : "");
            var relSfx = t.NeedsReloadForNewIdentity ? " 🔄需重整" : "";
            var shieldIco = t.DeepHardened ? "🛡 " : "💻 ";
            DeviceSpecText = (devWarn ? "⚠ 💻 " : shieldIco) + rawSpec + cntSfx + relSfx;
            DeviceSpecBrush = devWarn ? CRed : (t.NeedsReloadForNewIdentity ? CGold : (t.DevDupCount >= 3 ? CGold : CCyan));
        }
        else
        {
            DeviceSpecText = "💻 待F5讀規格";
            DeviceSpecBrush = CMuted;
        }

        var rawIp = (t.PublicIp ?? "").Trim();
        var ipSrcTag = t.PublicIpSource switch
        {
            "browser" => "",
            "node" or "remote-node" => " [主機]",
            "lan" => " [內網]",
            _ => ""
        };
        if (!string.IsNullOrEmpty(rawIp))
        {
            var ipSfx = ipWarn ? $" (重複×{t.IpDupCount}!)" : (t.IpDupCount >= 2 ? $" · ×{t.IpDupCount}" : "");
            PublicIpText = (ipWarn ? "⚠ 🌐 " : "🌐 ") + rawIp + ipSrcTag + ipSfx;
            PublicIpBrush = ipWarn ? CRed : (t.IpDupCount >= 3 ? CGold : CGreen);
        }
        else
        {
            PublicIpText = t.PrivacyStealthIpProbeOn ? "🌐 靜默隱匿" : "🌐 IP偵測中…";
            PublicIpBrush = t.PrivacyStealthIpProbeOn ? CCyan : CMuted;
        }

        var ipSrcText = t.PublicIpSource switch
        {
            "browser" => "瀏覽器/代理出口",
            "remote-node" or "remote-tab" => "遠端節點出口",
            "lan" => "本機內網",
            "node" => "本機公網出口",
            _ => "自動偵測"
        };
        var shieldStateTxt = isExposed
            ? "⚠ 已關閉（真實硬體曝露）"
            : (t.DeepHardened ? "🛡 深層強化 v2（跨 iframe / Worker / 原生偽裝）" : "🛡 標準開啟")
              + (t.BeaconBlockedCount > 0 ? $" · 已攔截遙測 {t.BeaconBlockedCount} 次" : "")
              + (t.NeedsReloadForNewIdentity ? " · ⚠ 換機需 F5 生效" : "");
        DeviceIpTooltip =
            $"隱私盾狀態：{shieldStateTxt}\n" +
            $"虛擬裝置：{(string.IsNullOrEmpty(t.DevDetail) ? (string.IsNullOrEmpty(rawSpec) ? "待重整 F5 升級後回報" : rawSpec) : t.DevDetail)}\n" +
            $"同規格帳號數：{(string.IsNullOrEmpty(rawSpec) ? "—" : $"{Math.Max(1, t.DevDupCount)} 隻（安全上限 3 隻）")}\n" +
            $"出口 IP：{(string.IsNullOrEmpty(rawIp) ? (t.PrivacyStealthIpProbeOn ? "靜默模式（未外探）" : "偵測中") : $"{rawIp} ({ipSrcText})")}\n" +
            $"同 IP 帳號數：{(string.IsNullOrEmpty(rawIp) ? "—" : $"{Math.Max(1, t.IpDupCount)} 隻（安全上限 3 隻）")}";
        _baseAccentBrush = (IsPkActive || IsAlert)
            ? CRed
            : (live && string.Equals(t.SquadRole, "leader", StringComparison.OrdinalIgnoreCase)
                ? CGold
                : ((IsAutoActive || IsPathHuntActive) ? CGreen : CIdleBar));

        if (t.Reconnecting) { StateBadge = "🔄 斷線重連中"; StateBrush = COrange; RowBackground = BgStale; }
        else if (t.Stale) { StateBadge = $"⚠ 訊號中斷 ({Math.Round(t.AgeMs / 1000.0)}s)"; StateBrush = COrange; RowBackground = BgStale; }
        else if (!t.Online) { StateBadge = t.BasicOnly ? "待分頁回報" : "🔌 分頁離線"; StateBrush = CMuted; RowBackground = BgStale; }
        else if (!t.InWorld) { StateBadge = t.BasicOnly ? "待角色回報" : "尚未進圖"; StateBrush = CMuted; RowBackground = BgNormal; }
        else if (t.IsEffectivelyDead) { StateBadge = "💀 角色死亡"; StateBrush = CRed; RowBackground = BgAlert; }
        else if (t.ManualTakeover)
        {
            var mtDur = Fmt.ElapsedSinceMs(t.ManualTakeoverAt);
            var mtTail = string.IsNullOrWhiteSpace(t.ManualTakeoverReason) ? "" : $"·{t.ManualTakeoverReason}";
            StateBadge = string.IsNullOrEmpty(mtDur) ? $"🖐 手動接管{mtTail}" : $"🖐 接管 {mtDur}{mtTail}";
            StateBrush = CGold;
            RowBackground = BgNormal;
        }
        else if (t.SustainedStage == "resting") { StateBadge = $"💤 偏離休息 ({t.SustainedReturnCount}/{Math.Max(1, t.SustainedMaxReturns)})"; StateBrush = CRed; RowBackground = BgAlert; }
        else if (t.SustainedStage == "waiting-return" || t.SustainedStage == "returning") { StateBadge = $"{(t.SustainedStage == "returning" ? "🔄 回點中" : "⏳ 待回點")} ({t.SustainedReturnCount}/{Math.Max(1, t.SustainedMaxReturns)})"; StateBrush = COrange; RowBackground = BgNormal; }
        else if (t.HitReturnStage == "stopped-limit") { StateBadge = $"🛑 打飛停掛 ({t.HitReturnCount}/>{Math.Max(1, t.HitReturnMax)})"; StateBrush = CRed; RowBackground = BgAlert; }
        else if (t.HitReturnStage == "waiting-return" || t.HitReturnStage == "returning") { StateBadge = $"{(t.HitReturnStage == "returning" ? "🏃 回掛中" : "⏳ 待回掛")} ({t.HitReturnCount}/{Math.Max(1, t.HitReturnMax)})"; StateBrush = COrange; RowBackground = BgNormal; }
        else if (t.PkEnabled) { StateBadge = string.IsNullOrWhiteSpace(t.PkTargetName) ? "⚔ PK 戰鬥中" : $"⚔ PK · {t.PkTargetName}"; StateBrush = CRed; RowBackground = BgPk; }
        else if (!string.IsNullOrEmpty(t.DeathReturnStage)) { StateBadge = $"🏃 死亡回掛 ({t.DeathReturnStage})"; StateBrush = COrange; RowBackground = BgNormal; }
        else if (IsPathHuntActive && t.PathHuntStage != "armed")
        {
            var phLbl = Fmt.PathStageLabel(t.PathHuntStage);
            StateBadge = string.IsNullOrEmpty(phLbl) ? $"🗺 路徑 ({t.PathHuntStage})" : phLbl;
            StateBrush = t.PathHuntStage == "paused" ? CRed : ((t.PathHuntStage == "resting" || t.PathHuntStage == "recalling" || t.PathHuntStage == "retry-recall") ? COrange : CPurple);
            RowBackground = t.PathHuntStage == "paused" ? BgAlert : BgNormal;
        }
        else if (!string.IsNullOrEmpty(t.AiExecStage)) { StateBadge = string.IsNullOrWhiteSpace(t.AiExecStatus) ? $"🤖 AI ({t.AiExecStage})" : $"🤖 {t.AiExecStatus}"; StateBrush = CPurple; RowBackground = BgNormal; }
        else if (!string.IsNullOrEmpty(t.TripStage)) { StateBadge = $"🏠 回城補給 ({t.TripStage})"; StateBrush = CCyan; RowBackground = BgNormal; }
        else if (!string.IsNullOrEmpty(t.GroupHuntStage)) { StateBadge = string.IsNullOrWhiteSpace(t.GroupHuntTarget) ? $"🧭 群體移動 ({t.GroupHuntStage})" : $"🧭 群體→{t.GroupHuntTarget}"; StateBrush = CTeal; RowBackground = BgNormal; }
        else if (!string.IsNullOrEmpty(t.FollowCharStage)) { StateBadge = string.IsNullOrWhiteSpace(t.FollowCharTarget) ? $"🧲 跟隨中 ({t.FollowCharStage})" : (t.FollowCharStage == "assist-auto" ? $"🤖 跟隨AUTO·{t.FollowCharTarget}" : $"🧲 跟隨·{t.FollowCharTarget}"); StateBrush = CPurple; RowBackground = BgNormal; }
        else if (!string.IsNullOrEmpty(t.GroupFindStage)) { StateBadge = string.IsNullOrWhiteSpace(t.GroupFindTarget) ? $"🔎 尋人 ({t.GroupFindStage})" : $"🔎 尋人·{t.GroupFindTarget}"; StateBrush = COrange; RowBackground = BgNormal; }
        else if (t.SquadFollowAllActive) { StateBadge = "🧲 集合跟隨中"; StateBrush = CPurple; RowBackground = BgNormal; }
        else if (t.GameAutoOn) { StateBadge = "🤖 遊戲 AUTO"; StateBrush = CGreen; RowBackground = IsAlert ? BgAlert : BgNormal; }
        else if (t.EdisonAutoOn) { StateBadge = "⚙ 修改器 AUTO"; StateBrush = CTeal; RowBackground = IsAlert ? BgAlert : BgNormal; }
        else if (t.CharSpot is { Assigned: true, Running: true } task && t.InWorld)
        {
            StateBadge = task.StageLabel;
            StateBrush = task.Stage == "blocked" ? CRed : task.NeedsAttention ? COrange : CTeal;
            RowBackground = IsAlert ? BgAlert : BgNormal;
        }
        else { StateBadge = !string.IsNullOrWhiteSpace(t.StateSummary) ? t.StateSummary : "🛡 待命中"; StateBrush = CMuted; RowBackground = IsAlert ? BgAlert : BgNormal; }

        SquadRoleText = t.SquadRole switch
        {
            "leader" => $"👑 隊長 · Ch{t.SquadChannel}",
            "member" => $"🛡 隊員 · Ch{t.SquadChannel}",
            "free" => $"🦅 自由 · Ch{t.SquadChannel}",
            _ => t.InParty ? "遊戲組隊" : "單練"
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

        if (!live)
        {
            AutoBadge = StateBadge;
            AutoBrush = StateBrush;
            AutoDetailText = fresh && t.IsEffectivelyDead ? "角色死亡，待復活" : $"{StateBadge} · 等待新的角色回報";
            SquadDetailText = SquadActiveBadge = SquadBlockerText = SquadModeSummary = "—";
            SquadTransportText = SquadPendingText = "—";
            SquadBrush = SquadActiveBrush = SquadBlockerBrush = CMuted;
            PartyBadgeText = "";
            PartyBadgeBrush = CMuted;
        }
        else if (t.GameAutoOn)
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
            if (AutoBadge.Length == 0) AutoBadge = $"🗺 路徑 ({t.PathHuntStage})";
            AutoBrush = t.PathHuntStage == "paused" ? CRed : (t.PathHuntStage == "resting" ? COrange : CPurple);
            AutoDetailText = !string.IsNullOrWhiteSpace(t.StateSummary) ? t.StateSummary : "路徑掛機運作中";
        }
        else if (!string.IsNullOrEmpty(t.AiExecStage))
        {
            AutoBadge = t.AiExecStepTotal > 0
                ? $"🤖 AI 執行 ({Math.Min(t.AiExecStepIdx + 1, t.AiExecStepTotal)}/{t.AiExecStepTotal})"
                : "🤖 AI 指令執行中";
            AutoBrush = CPurple;
            AutoDetailText = !string.IsNullOrWhiteSpace(t.AiExecStatus) ? t.AiExecStatus : $"AI 階段：{t.AiExecStage}";
        }
        else if (!string.IsNullOrEmpty(t.GroupHuntStage))
        {
            AutoBadge = "🧭 群體前往中";
            AutoBrush = CTeal;
            AutoDetailText = !string.IsNullOrWhiteSpace(t.GroupHuntStatus)
                ? t.GroupHuntStatus
                : (!string.IsNullOrWhiteSpace(t.GroupHuntTarget) ? $"目標：{t.GroupHuntTarget}" : "正在前往指定掛機點…");
        }
        else if (!string.IsNullOrEmpty(t.FollowCharStage))
        {
            AutoBadge = t.FollowCharStage == "assist-auto" ? "🤖 跟隨停駐AUTO" : "🧲 持續跟隨中";
            AutoBrush = CPurple;
            AutoDetailText = !string.IsNullOrWhiteSpace(t.FollowCharStatus) ? t.FollowCharStatus : $"正在跟隨「{t.FollowCharTarget}」…";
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
        else if (!t.PkEnabled && t.GroupHuntOutcome == "failed" && !string.IsNullOrWhiteSpace(t.GroupHuntReason) && (DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - t.GroupHuntUpdatedAt) < 600_000)
        {
            AutoBadge = "⚠ 前往未到";
            AutoBrush = COrange;
            AutoDetailText = $"未到原因：{t.GroupHuntReason}";
        }
        else
        {
            AutoBadge = "⏸ 未啟動";
            AutoBrush = t.PkEnabled ? CRed : CMuted;
            AutoDetailText = t.PkEnabled
                ? (!string.IsNullOrWhiteSpace(t.PkReason) ? t.PkReason : $"PK 鎖定 {t.PkTargetName}")
                : (!string.IsNullOrWhiteSpace(t.AutoStopReason) && t.AutoStopReason != "尚無" ? $"停掛: {t.AutoStopReason}" : "待命中");
        }

        UpdateMovementDetail(t);
        var ctrlTag = !fresh ? "等待分頁回報" : t.ControlCapable ? "⚡可背景遙控" : "目前不支援遙控";
        var devSeg = string.IsNullOrWhiteSpace(t.DevSpec) ? "待F5讀規格" : (t.DevSpec + (string.IsNullOrWhiteSpace(t.DevFp) ? "" : $" #{t.DevFp}") + (t.DevDupCount > 3 ? $" [⚠重複×{t.DevDupCount}]" : ""));
        var ipSeg = string.IsNullOrWhiteSpace(t.PublicIp) ? "偵測中" : (t.PublicIp + (t.IpDupCount > 3 ? $" [⚠重複×{t.IpDupCount}]" : ""));
        DetailLine1 = $"角色：{CharName} ({ClassLevelText}) · {ServerBadge} · {(string.IsNullOrEmpty(RemoteNodeTag) ? "本機" : RemoteNodeTag)} · {ctrlTag} · 💻 裝置：{devSeg} · 🌐 IP：{ipSeg} · 版本：{(string.IsNullOrEmpty(t.Ver) ? "—" : t.Ver)}";
        DetailLine3 = live ? $"節奏 {PaceLabel}   ｜   組隊 {t.SquadStatus}   ｜   AUTO/PK {(t.PkEnabled ? t.PkReason : AutoDetailText)}"
            : AutoDetailText;

        if (!live && !IsAlert)
        {
            StatePillBg = Fmt.BrushOf("#152238"); StatePillBorder = Fmt.BrushOf("#2A4066");
        }
        else if (!live || IsPkActive)
        {
            StatePillBg = Fmt.BrushOf("#3A1520"); StatePillBorder = Fmt.BrushOf("#FF5D6C");
        }
        else if (t.GameAutoOn)
        {
            StatePillBg = Fmt.BrushOf("#112E24"); StatePillBorder = Fmt.BrushOf("#2DA876");
        }
        else if (t.EdisonAutoOn || !string.IsNullOrEmpty(t.GroupHuntStage))
        {
            StatePillBg = Fmt.BrushOf("#103038"); StatePillBorder = Fmt.BrushOf("#2CC4B5");
        }
        else if (IsPathHuntActive || !string.IsNullOrEmpty(t.FollowCharStage) || t.SquadFollowAllActive || !string.IsNullOrEmpty(t.AiExecStage))
        {
            StatePillBg = Fmt.BrushOf("#23173D"); StatePillBorder = Fmt.BrushOf("#8B5CF6");
        }
        else if (!string.IsNullOrEmpty(t.GroupFindStage) || !string.IsNullOrEmpty(t.DeathReturnStage) || !string.IsNullOrEmpty(t.TripStage))
        {
            StatePillBg = Fmt.BrushOf("#332211"); StatePillBorder = Fmt.BrushOf("#E69235");
        }
        else
        {
            StatePillBg = Fmt.BrushOf("#152238"); StatePillBorder = Fmt.BrushOf("#2A4066");
        }

        bool squadRole = t.SquadRole is "leader" or "member" or "free";
        var party = string.IsNullOrWhiteSpace(PartyBadgeText) ? "單練" : PartyBadgeText;
        SquadCompactLine = !live ? "—" : squadRole ? $"{SquadRoleText} · {party}" : party;
        SquadCompactBrush = !live ? CMuted : squadRole ? SquadBrush : PartyBadgeBrush;

        GameAutoBtnBg = live && t.GameAutoOn ? Fmt.BrushOf("#144530") : Fmt.BrushOf("#15233C");
        GameAutoBtnBorder = live && t.GameAutoOn ? Fmt.BrushOf("#34D399") : Fmt.BrushOf("#2B446B");
        EdisonAutoBtnBg = live && t.EdisonAutoOn ? Fmt.BrushOf("#134248") : Fmt.BrushOf("#15233C");
        EdisonAutoBtnBorder = live && t.EdisonAutoOn ? Fmt.BrushOf("#3EE0CF") : Fmt.BrushOf("#2B446B");
        HotUpdateCap = t.HotUpdateCap;
        HotUpdateCount = t.HotUpdateCount;
        ReloadBtnBg = IsOutdatedVer ? Fmt.BrushOf("#3F2E10") : Fmt.BrushOf("#15233C");
        ReloadBtnBorder = IsOutdatedVer ? Fmt.BrushOf("#F7C948") : Fmt.BrushOf("#2B446B");
        var huSuffix = canHotUpdate ? $" · ⚡支援免重整熱更（已熱更 {t.HotUpdateCount} 次）" : " · 目前不支援免重整更新";
        ReloadBtnToolTip = (IsOutdatedVer ? $"單獨 F5 升級分頁（目前 {VerShort} → 最新 {Fmt.ShortVer(latestServerVer)}）" : "單獨 F5 重整此分頁") + huSuffix;

        // Per-Character Hunting Spot bindings
        CharSpotInfo = t.CharSpot;
        if (t.CharSpot != null && t.CharSpot.Assigned)
        {
            var cs = t.CharSpot;
            CharSpotAssigned = true;
            CharSpotEnabled = cs.Running;
            var unconfirmed = cs.Running && !live && !(fresh && t.IsEffectivelyDead && cs.Stage is "dead" or "reviving");
            CharSpotDrifted = live && cs.Running && cs.Stage is "drifted" or "resting" or "waiting-return" or "returning" or "blocked" or "recovering";
            var autoIco = cs.AutoMode switch { "edison" => "⚙", "path" => "🗺", "none" => "⏹", _ => "🤖" };
            var pfx = cs.ActiveSlot == "backup" ? "🔀 " : "🎯 ";
            CharSpotNameText = $"{pfx}{(string.IsNullOrWhiteSpace(cs.SpotLabel) ? cs.SpotName : cs.SpotLabel)} · {autoIco}";
            CharSpotStatusBadge = cs.Stage switch
            {
                "recovering" => $"重新尋路 {Math.Ceiling(cs.NextRetryInMs / 1000d):0}s",
                "blocked" => "⛔ 受阻",
                _ => cs.StageLabel
            };
            if (unconfirmed)
            {
                CharSpotStatusBadge = StateBadge;
                CharSpotStatusBrush = StateBrush; CharSpotPillBg = StatePillBg; CharSpotPillBorder = StatePillBorder;
            }
            else if (cs.RunState == "paused")
            {
                CharSpotStatusBrush = Fmt.BrushOf("#FCD34D"); CharSpotPillBg = Fmt.BrushOf("#3D270C"); CharSpotPillBorder = Fmt.BrushOf("#9C6521");
            }
            else if (!cs.Running)
            {
                CharSpotStatusBrush = CMuted; CharSpotPillBg = Fmt.BrushOf("#151C2B"); CharSpotPillBorder = Fmt.BrushOf("#2A3548");
            }
            else if (cs.FreeHuntActive || cs.Stage == "free-hunt")
            {
                CharSpotStatusBrush = Fmt.BrushOf("#67E8F9"); CharSpotPillBg = Fmt.BrushOf("#0C303D"); CharSpotPillBorder = Fmt.BrushOf("#22D3EE");
            }
            else if (cs.Stage == "hunting" || (cs.Stage == "at-spot" && cs.AutoMode == "none"))
            {
                CharSpotStatusBrush = Fmt.BrushOf("#6EE7B7"); CharSpotPillBg = Fmt.BrushOf("#0D352A"); CharSpotPillBorder = Fmt.BrushOf("#267963");
            }
            else if (cs.Stage == "fallback-active")
            {
                CharSpotStatusBrush = Fmt.BrushOf("#D8B4FE"); CharSpotPillBg = Fmt.BrushOf("#2D1A52"); CharSpotPillBorder = Fmt.BrushOf("#8B5CF6");
            }
            else if (cs.Stage is "resting" or "schedule-rest" or "dead" or "blocked")
            {
                CharSpotStatusBrush = Fmt.BrushOf("#FDA4AF"); CharSpotPillBg = Fmt.BrushOf("#451320"); CharSpotPillBorder = Fmt.BrushOf("#9B2C43");
            }
            else if (cs.Stage is "boot-wait" or "boot-deploying" or "reviving")
            {
                CharSpotStatusBrush = Fmt.BrushOf("#5EEAD4"); CharSpotPillBg = Fmt.BrushOf("#0D2F36"); CharSpotPillBorder = Fmt.BrushOf("#2DD4BF");
            }
            else if (cs.Stage is "drifted" or "at-spot" or "waiting-return" or "returning" or "town-recover" or "recovering" or "waiting-gold" or "waiting-task")
            {
                CharSpotStatusBrush = Fmt.BrushOf("#FCD34D"); CharSpotPillBg = Fmt.BrushOf("#3D270C"); CharSpotPillBorder = Fmt.BrushOf("#9C6521");
            }
            else
            {
                CharSpotStatusBrush = Fmt.BrushOf("#93C5FD"); CharSpotPillBg = Fmt.BrushOf("#13263A"); CharSpotPillBorder = Fmt.BrushOf("#285580");
            }
            var mParts = new List<string>();
            var progress = live ? cs.ProgressText : "";
            if (!string.IsNullOrEmpty(progress)) mParts.Add(progress);
            if (live && !t.PkEnabled && cs.NeedsAttention)
                DetailLine3 = $"{cs.StageLabel} · {progress}   ｜   {DetailLine3}";
            var naPresetDisp = cs.NativeAutoPreset == "__active__" ? "按照內建AUTO" : cs.NativeAutoPreset;
            if (!string.IsNullOrWhiteSpace(naPresetDisp)) mParts.Add($"預設:{naPresetDisp}");
            if (!string.IsNullOrWhiteSpace(cs.GroupTag)) mParts.Add($"#{cs.GroupTag}");
            if (cs.BackupEnabled && !string.IsNullOrWhiteSpace(cs.BackupLabel)) mParts.Add("🔀備點");
            CharSpotMetaText = string.Join(" · ", mParts);
            CharSpotGoVisibility = Visibility.Visible;
            CharSpotToggleIcon = cs.Running ? "⏸" : "▶";
            CharSpotToggleBg = Fmt.BrushOf(cs.Running ? "#2A2110" : "#0F3D2E");
            CharSpotToggleBorder = Fmt.BrushOf(cs.Running ? "#B48324" : "#34D399");
            CharSpotToggleFg = Fmt.BrushOf(cs.Running ? "#FDE68A" : "#A7F3D0");
            CharSpotToggleTooltip = cs.Running ? "暫停練功，保留進度" : cs.RunState == "paused" ? "繼續練功" : "啟動練功，依角色設定自動出發";
            var limTxt = cs.OnLimitAction switch { "fallback" => "自動切備用點", "keep" => "無限重返", _ => "安全休息" };
            var routeTxt = cs.RoutePolicy switch
            {
                "retry-3-pause" => "1. 原路持續嘗試，最多三次死亡&回村暫停",
                "switch-on-1" => "3. 原路尋路，死亡或回村就換路線",
                _ => "2. 原路持續嘗試2次，連續死亡或回村更換"
            };
            var retLim = cs.MaxReturns > 0 ? cs.MaxReturns.ToString() : "∞";
            var driftModeTxt = cs.DriftMode switch
            {
                "guard-free" => $"🎯 守點+自由打（打飛先自由打 {Math.Clamp(cs.FreeHuntReturnMin > 0 ? cs.FreeHuntReturnMin : 10, 1, 720)}分後回點{(cs.FreeHuntActive && cs.FreeHuntRemainSec > 0 ? $" · 自由打倒數 {cs.FreeHuntRemainSec / 60}分{cs.FreeHuntRemainSec % 60:00}秒" : "")}）",
                "free-map" => "🗺 同圖自由打",
                "anchor" => "📌 嚴格原地",
                "once" => "🚀 送到放手",
                _ => $"📏 限距拉回（上限 {cs.DriftRadius}格）"
            };
            var driftRadDisp = cs.DriftMode is "free-map" or "guard-free" or "once" ? "AUTO自控範圍" : $"偏離上限 {cs.DriftRadius}格";
            CharSpotTooltip = string.Join("\n", new[]
            {
                $"練功點1：{cs.PrimaryLabel}（{cs.AutoMode}）",
                $"防偏模式：{driftModeTxt}",
                $"尋路策略：{routeTxt}",
                cs.BackupEnabled ? $"備用點：{cs.BackupLabel}（達上限：{limTxt}{(cs.SwitchBackupOnPvpTown ? " · 被打回村自動換點" : "")}）" : "備用點：未設定",
                $"守衛狀態：{(unconfirmed ? StateBadge : cs.StageLabel)} · {driftRadDisp} · 回點 {cs.ReturnCount}/{retLim}",
                progress,
                string.IsNullOrWhiteSpace(naPresetDisp) ? "" : $"專屬內建預設：{naPresetDisp}",
                string.IsNullOrWhiteSpace(cs.LastDriftReason) ? "" : $"最近偏離：{cs.LastDriftReason}",
                string.IsNullOrWhiteSpace(cs.Note) ? "" : $"備註：{cs.Note}",
                "右鍵選擇「查看此角色日誌」追蹤尋路與修復紀錄"
            }.Where(x => !string.IsNullOrEmpty(x)));
        }
        else
        {
            CharSpotAssigned = false;
            CharSpotEnabled = false;
            CharSpotDrifted = false;
            CharSpotNameText = "📍 未設練功點";
            CharSpotStatusBadge = "點擊 🎯 設點";
            CharSpotStatusBrush = CMuted;
            CharSpotPillBg = Fmt.BrushOf("#121A2A");
            CharSpotPillBorder = Fmt.BrushOf("#253248");
            CharSpotMetaText = "";
            CharSpotGoVisibility = Visibility.Collapsed;
            CharSpotToggleIcon = "▶";
            CharSpotToggleBg = Fmt.BrushOf("#0F3D2E");
            CharSpotToggleBorder = Fmt.BrushOf("#34D399");
            CharSpotToggleFg = Fmt.BrushOf("#A7F3D0");
            CharSpotToggleTooltip = "尚未設定練功點";
            CharSpotTooltip = "尚未設定此角色的專屬練功點；點擊「🎯」設點或右鍵「📌 鎖定目前位置為專屬練功點」";
        }

        _lastSlowSig = slowSig;
        PropertyChanged?.Invoke(this, EmptyPropArgs);
    }

    public CharSpotLiveInfo? CharSpotInfo { get; private set; }
    public bool CharSpotAssigned { get; private set; }
    public bool CharSpotEnabled { get; private set; }
    public bool CharSpotDrifted { get; private set; }
    public string CharSpotNameText { get; private set; } = "📍 未設練功點";
    public string CharSpotStatusBadge { get; private set; } = "點擊 🎯 設點";
    public SolidColorBrush CharSpotStatusBrush { get; private set; } = Fmt.BrushOf("#8DA2C0");
    public SolidColorBrush CharSpotPillBg { get; private set; } = Fmt.BrushOf("#121A2A");
    public SolidColorBrush CharSpotPillBorder { get; private set; } = Fmt.BrushOf("#253248");
    public string CharSpotMetaText { get; private set; } = "";
    public string CharSpotTooltip { get; private set; } = "";
    public Visibility CharSpotGoVisibility { get; private set; } = Visibility.Collapsed;
    public string CharSpotToggleIcon { get; private set; } = "▶";
    public SolidColorBrush CharSpotToggleBg { get; private set; } = Fmt.BrushOf("#0F3D2E");
    public SolidColorBrush CharSpotToggleBorder { get; private set; } = Fmt.BrushOf("#34D399");
    public SolidColorBrush CharSpotToggleFg { get; private set; } = Fmt.BrushOf("#A7F3D0");
    public string CharSpotToggleTooltip { get; private set; } = "啟動／暫停自動練功";

    public void RefreshRankBindings()
    {
        // RankIndex & Gold10mSharePct now raise targeted PropertyChanged notifications on change.
    }

    public event PropertyChangedEventHandler? PropertyChanged;
    private void OnPropertyChanged([CallerMemberName] string? name = null) =>
        PropertyChanged?.Invoke(this, string.IsNullOrEmpty(name) ? EmptyPropArgs : PropArgsCache.GetOrAdd(name, static n => new PropertyChangedEventArgs(n)));
}

public sealed class SquadTraceRowViewModel : INotifyPropertyChanged
{
    private static readonly PropertyChangedEventArgs EmptyPropArgs = new(string.Empty);
    private string _lastSig = "";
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
        var resps0 = t.Responses;
        var respCnt = resps0?.Count ?? 0;
        int ok0 = 0, rej0 = 0, warn0 = 0;
        long lagSum = 0;
        if (resps0 != null)
        {
            for (int i = 0; i < resps0.Count; i++)
            {
                var r = resps0[i];
                lagSum += r.LagMs;
                if (r.Status == "ok") ok0++;
                else if (r.Status == "rejected") rej0++;
                else if (r.Status == "warn") warn0++;
            }
        }
        var sig = $"{t.Ts}|{t.Srv}|{t.Ch}|{t.LeaderName}|{t.Cmd}|{t.Detail}|{t.Via}|{t.Delivered}/{t.WsClients}|{t.StaggerSent}|{t.ExpectedMembers?.Count ?? 0}|{respCnt}:{ok0}:{rej0}:{warn0}:{lagSum}";
        if (sig == _lastSig) return;
        _lastSig = sig;

        TimeText = Fmt.UnixMsLocal(t.Ts, "HH:mm:ss.fff", DateTime.Now.ToString("HH:mm:ss"));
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
        PropertyChanged?.Invoke(this, EmptyPropArgs);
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

public sealed class DevIpWarnRowVm
{
    public bool IsDevice { get; init; }
    public string GroupKey { get; init; } = "";
    public string TypeBadge { get; init; } = "";
    public SolidColorBrush TypeBg { get; init; } = Fmt.BrushOf("#4D1827");
    public SolidColorBrush TypeBorder { get; init; } = Fmt.BrushOf("#FF6B7B");
    public SolidColorBrush TypeFg { get; init; } = Fmt.BrushOf("#FFD6DC");
    public string TargetLabel { get; init; } = "";
    public string CountBadge { get; init; } = "";
    public string ExcessHint { get; init; } = "";
    public string NamesText { get; init; } = "";
    public string FilterQuery { get; init; } = "";
    public List<string> CharKeys { get; init; } = new();
    public List<string> TabIds { get; init; } = new();
    public System.Windows.Visibility RotateVisibility { get; init; } = System.Windows.Visibility.Collapsed;
}

public sealed class BagInvItem
{
    [JsonPropertyName("tid")] public int Tid { get; set; }
    [JsonPropertyName("n")] public string Name { get; set; } = "";
    [JsonPropertyName("c")] public string Cat { get; set; } = "道具";
    [JsonPropertyName("q")] public int Qty { get; set; }
    [JsonPropertyName("m")] public string Mode { get; set; } = "";
    [JsonPropertyName("p")] public int Protected { get; set; }
    [JsonPropertyName("s")] public int Supply { get; set; }
}

public sealed class CharacterBagInv
{
    [JsonPropertyName("maxSell")] public int MaxSell { get; set; } = 100;
    [JsonPropertyName("flagsOn")] public bool FlagsOn { get; set; }
    [JsonPropertyName("sellCount")] public int SellCount { get; set; }
    [JsonPropertyName("items")] public List<BagInvItem>? Items { get; set; }
}

public sealed class BagCatalogHolder
{
    [JsonPropertyName("charKey")] public string CharKey { get; set; } = "";
    [JsonPropertyName("tabId")] public string TabId { get; set; } = "";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("qty")] public int Qty { get; set; }
    [JsonPropertyName("mode")] public string Mode { get; set; } = "";
}

public sealed class BagCatalogItem
{
    [JsonPropertyName("tid")] public int Tid { get; set; }
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("cat")] public string Cat { get; set; } = "道具";
    [JsonPropertyName("totalQty")] public int TotalQty { get; set; }
    [JsonPropertyName("holderCount")] public int HolderCount { get; set; }
    [JsonPropertyName("sellCount")] public int SellCount { get; set; }
    [JsonPropertyName("deleteCount")] public int DeleteCount { get; set; }
    [JsonPropertyName("protected")] public bool Protected { get; set; }
    [JsonPropertyName("supply")] public bool Supply { get; set; }
    [JsonPropertyName("holders")] public List<BagCatalogHolder>? Holders { get; set; }
}

public sealed class BagCatalogState
{
    [JsonPropertyName("charCount")] public int CharCount { get; set; }
    [JsonPropertyName("totalChars")] public int TotalChars { get; set; }
    [JsonPropertyName("itemCount")] public int ItemCount { get; set; }
    [JsonPropertyName("sellItemCount")] public int SellItemCount { get; set; }
    [JsonPropertyName("deleteItemCount")] public int DeleteItemCount { get; set; }
    [JsonPropertyName("items")] public List<BagCatalogItem>? Items { get; set; }
}

public sealed class BagCatalogRowVm : INotifyPropertyChanged
{
    private bool _isSelected;
    public bool IsSelected
    {
        get => _isSelected;
        set
        {
            if (_isSelected != value)
            {
                _isSelected = value;
                PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(IsSelected)));
            }
        }
    }
    public int Tid { get; init; }
    public string TidText => $"#{Tid}";
    public string Name { get; init; } = "";
    public string Cat { get; init; } = "道具";
    public SolidColorBrush CatBrush { get; init; } = Fmt.BrushOf("#93C5FD");
    public int TotalQty { get; init; }
    public int HolderCount { get; init; }
    public string QtySummaryText => TotalQty > 0 ? $"{TotalQty:N0}（{HolderCount} 隻）" : "0（僅規則）";
    public string HoldersText { get; init; } = "";
    public string HoldersTooltip { get; init; } = "";
    public int SellCount { get; init; }
    public int DeleteCount { get; init; }
    public bool Protected { get; init; }
    public bool Supply { get; init; }
    public string TagText { get; init; } = "";
    public SolidColorBrush TagBrush { get; init; } = Fmt.BrushOf("#94A3B8");
    public string StatusBadge { get; init; } = "— 未設定";
    public SolidColorBrush StatusBg { get; init; } = Fmt.BrushOf("#152238");
    public SolidColorBrush StatusBorder { get; init; } = Fmt.BrushOf("#294066");
    public SolidColorBrush StatusFg { get; init; } = Fmt.BrushOf("#8AA2C4");
    public bool CanModify { get; init; } = true;
    public bool CanDelete { get; init; } = true;

    public event PropertyChangedEventHandler? PropertyChanged;
}

public sealed class PetCatalogItem
{
    [JsonPropertyName("charKey")] public string CharKey { get; set; } = "";
    [JsonPropertyName("tabId")] public string TabId { get; set; } = "";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("hostLabel")] public string HostLabel { get; set; } = "本機";
    [JsonPropertyName("collar")] public int Collar { get; set; }
    [JsonPropertyName("compId")] public int CompId { get; set; }
    [JsonPropertyName("kind")] public int Kind { get; set; } = 1;
    [JsonPropertyName("name")] public string Name { get; set; } = "寵物";
    [JsonPropertyName("lv")] public int Lv { get; set; }
    [JsonPropertyName("hp")] public int Hp { get; set; }
    [JsonPropertyName("mhp")] public int Mhp { get; set; }
    [JsonPropertyName("food")] public int? Food { get; set; }
    [JsonPropertyName("state")] public int State { get; set; }
    [JsonPropertyName("st")] public int St { get; set; }
    [JsonPropertyName("pct")] public int Pct { get; set; }
    [JsonPropertyName("pot")] public int Pot { get; set; }
    [JsonPropertyName("heal")] public int Heal { get; set; }
    [JsonPropertyName("green")] public bool Green { get; set; }
    [JsonPropertyName("gmode")] public int Gmode { get; set; }
    [JsonPropertyName("revive")] public bool Revive { get; set; }
    [JsonPropertyName("reviveMode")] public int ReviveMode { get; set; } = 1;
    [JsonPropertyName("summon")] public bool Summon { get; set; }
    [JsonPropertyName("petMpPct")] public int PetMpPct { get; set; }
    [JsonPropertyName("deathPauseOn")] public bool DeathPauseOn { get; set; }
}

public sealed class PetCatalogState
{
    [JsonPropertyName("charCount")] public int CharCount { get; set; }
    [JsonPropertyName("totalChars")] public int TotalChars { get; set; }
    [JsonPropertyName("ownerCount")] public int OwnerCount { get; set; }
    [JsonPropertyName("totalPets")] public int TotalPets { get; set; }
    [JsonPropertyName("activeCount")] public int ActiveCount { get; set; }
    [JsonPropertyName("stashedCount")] public int StashedCount { get; set; }
    [JsonPropertyName("deadCount")] public int DeadCount { get; set; }
    [JsonPropertyName("hungryCount")] public int HungryCount { get; set; }
    [JsonPropertyName("reviveOnCount")] public int ReviveOnCount { get; set; }
    [JsonPropertyName("summonOnCount")] public int SummonOnCount { get; set; }
    [JsonPropertyName("pets")] public List<PetCatalogItem>? Pets { get; set; }
}

public sealed class PetCatalogRowVm
{
    public string TabId { get; init; } = "";
    public string CharKey { get; init; } = "";
    public string HostShort { get; init; } = "本機";
    public SolidColorBrush HostBg { get; init; } = Fmt.BrushOf("#0E2926");
    public SolidColorBrush HostBorder { get; init; } = Fmt.BrushOf("#1F6E61");
    public SolidColorBrush HostFg { get; init; } = Fmt.BrushOf("#5EEAD4");
    public string CleanCharName { get; init; } = "";
    public string PetTitle { get; init; } = "";
    public string KindLabel { get; init; } = "寵物";
    public int State { get; init; }
    public string StateBadge { get; init; } = "收在項圈";
    public SolidColorBrush StateBg { get; init; } = Fmt.BrushOf("#152238");
    public SolidColorBrush StateBorder { get; init; } = Fmt.BrushOf("#294066");
    public SolidColorBrush StateFg { get; init; } = Fmt.BrushOf("#93C5FD");
    public string HpFoodText { get; init; } = "—";
    public SolidColorBrush HpFoodFg { get; init; } = Fmt.BrushOf("#CBD5E1");
    public string HealCfgText { get; init; } = "不補";
    public SolidColorBrush HealCfgFg { get; init; } = Fmt.BrushOf("#94A3B8");
    public string GreenCfgText { get; init; } = "關閉";
    public SolidColorBrush GreenCfgFg { get; init; } = Fmt.BrushOf("#94A3B8");
    public string LifecycleText { get; init; } = "—";
    public SolidColorBrush LifecycleFg { get; init; } = Fmt.BrushOf("#94A3B8");
    public string ModeText { get; init; } = "—";
    public SolidColorBrush ModeFg { get; init; } = Fmt.BrushOf("#94A3B8");
    public PetCatalogItem Raw { get; init; } = new();
}

public sealed class LoginAccountsSummary
{
    [JsonPropertyName("total")] public int Total { get; set; }
    [JsonPropertyName("enabled")] public int Enabled { get; set; }
    [JsonPropertyName("inWorld")] public int InWorld { get; set; }
    [JsonPropertyName("loggingIn")] public int LoggingIn { get; set; }
    [JsonPropertyName("queued")] public int Queued { get; set; }
    [JsonPropertyName("blocked")] public int Blocked { get; set; }
    [JsonPropertyName("kicked")] public int Kicked { get; set; }
    [JsonPropertyName("loginScreen")] public int LoginScreen { get; set; }
    [JsonPropertyName("offline")] public int Offline { get; set; }
    [JsonPropertyName("autoOnLive")] public int AutoOnLive { get; set; }
    [JsonPropertyName("unmatchedTabCount")] public int UnmatchedTabCount { get; set; }
}

public sealed class LoginAccountsConfig
{
    [JsonPropertyName("staggerMs")] public int StaggerMs { get; set; } = 1000;
    [JsonPropertyName("parallelByIp")] public bool ParallelByIp { get; set; } = true;
    [JsonPropertyName("defaultPostLoginAuto")] public string DefaultPostLoginAuto { get; set; } = "none";
    [JsonPropertyName("defaultStopOnKick")] public bool DefaultStopOnKick { get; set; } = true;
    [JsonPropertyName("defaultWatchdogOn")] public bool DefaultWatchdogOn { get; set; } = true;
    [JsonPropertyName("defaultRemember")] public bool DefaultRemember { get; set; } = true;
}

public sealed class LoginAccountItem
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("account")] public string Account { get; set; } = "";
    [JsonPropertyName("hasPassword")] public bool HasPassword { get; set; }
    [JsonPropertyName("passwordSource")] public string PasswordSource { get; set; } = "none";
    [JsonPropertyName("server")] public string Server { get; set; } = "s3";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("slot")] public int Slot { get; set; } = 1;
    [JsonPropertyName("autoMatchChar")] public bool AutoMatchChar { get; set; } = true;
    [JsonPropertyName("hostTag")] public string HostTag { get; set; } = "";
    [JsonPropertyName("groupTag")] public string GroupTag { get; set; } = "";
    [JsonPropertyName("chromeProfile")] public string ChromeProfile { get; set; } = "";
    [JsonPropertyName("boundTabId")] public string BoundTabId { get; set; } = "";
    [JsonPropertyName("autoLoginOn")] public bool AutoLoginOn { get; set; } = true;
    [JsonPropertyName("stopOnKick")] public bool StopOnKick { get; set; } = true;
    [JsonPropertyName("watchdogOn")] public bool WatchdogOn { get; set; } = true;
    [JsonPropertyName("postLoginAuto")] public string PostLoginAuto { get; set; } = "none";
    [JsonPropertyName("rememberOnClient")] public bool RememberOnClient { get; set; } = true;
    [JsonPropertyName("enabled")] public bool Enabled { get; set; } = true;
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    [JsonPropertyName("lastDispatchAt")] public long LastDispatchAt { get; set; }
    [JsonPropertyName("lastDispatchSub")] public string LastDispatchSub { get; set; } = "";
    [JsonPropertyName("lastDispatchDetail")] public string LastDispatchDetail { get; set; } = "";
    [JsonPropertyName("matchedTabId")] public string MatchedTabId { get; set; } = "";
    [JsonPropertyName("matchedBy")] public string MatchedBy { get; set; } = "none";
    [JsonPropertyName("online")] public bool Online { get; set; }
    [JsonPropertyName("inWorld")] public bool InWorld { get; set; }
    [JsonPropertyName("liveCharName")] public string LiveCharName { get; set; } = "";
    [JsonPropertyName("hostLabel")] public string HostLabel { get; set; } = "—";
    [JsonPropertyName("exitIp")] public string ExitIp { get; set; } = "";
    [JsonPropertyName("canLaunch")] public bool CanLaunch { get; set; }
    [JsonPropertyName("launchHostId")] public string LaunchHostId { get; set; } = "";
    [JsonPropertyName("loginStage")] public string LoginStage { get; set; } = "offline";
    [JsonPropertyName("loginStatus")] public string LoginStatus { get; set; } = "";
    [JsonPropertyName("loginBlocked")] public bool LoginBlocked { get; set; }
    [JsonPropertyName("loginKicked")] public bool LoginKicked { get; set; }
    [JsonPropertyName("loginManualPause")] public bool LoginManualPause { get; set; }
    [JsonPropertyName("loginAutoOnLive")] public bool LoginAutoOnLive { get; set; }
    [JsonPropertyName("loginAttempts")] public int LoginAttempts { get; set; }
    [JsonPropertyName("loginRecoveries")] public int LoginRecoveries { get; set; }
    [JsonPropertyName("loginQueuePos")] public int LoginQueuePos { get; set; } = -1;
    [JsonPropertyName("loginRetryInSec")] public int LoginRetryInSec { get; set; }
    [JsonPropertyName("hpPct")] public int? HpPct { get; set; }
    [JsonPropertyName("mapName")] public string MapName { get; set; } = "";
    [JsonPropertyName("autoMode")] public string AutoMode { get; set; } = "off";
    [JsonPropertyName("controlCapable")] public bool ControlCapable { get; set; }
}

public sealed class LoginLiveTabOption
{
    [JsonPropertyName("tabId")] public string TabId { get; set; } = "";
    [JsonPropertyName("server")] public string Server { get; set; } = "s2";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("loginAccount")] public string LoginAccount { get; set; } = "";
    [JsonPropertyName("hostLabel")] public string HostLabel { get; set; } = "本機";
    [JsonPropertyName("inWorld")] public bool InWorld { get; set; }
    [JsonPropertyName("online")] public bool Online { get; set; }
    [JsonPropertyName("loginStage")] public string LoginStage { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    public override string ToString() => string.IsNullOrWhiteSpace(Label) ? TabId : Label;
}

public sealed class LoginFlowEventItem
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("at")] public long At { get; set; }
    [JsonPropertyName("sev")] public string Sev { get; set; } = "info";
    [JsonPropertyName("kind")] public string Kind { get; set; } = "";
    [JsonPropertyName("account")] public string Account { get; set; } = "";
    [JsonPropertyName("charName")] public string CharName { get; set; } = "";
    [JsonPropertyName("hostLabel")] public string HostLabel { get; set; } = "";
    [JsonPropertyName("stage")] public string Stage { get; set; } = "";
    [JsonPropertyName("msg")] public string Msg { get; set; } = "";
}

public sealed class LoginAccountsResponse
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("msg")] public string? Msg { get; set; }
    [JsonPropertyName("savedId")] public string? SavedId { get; set; }
    [JsonPropertyName("importedCount")] public int ImportedCount { get; set; }
    [JsonPropertyName("deletedCount")] public int DeletedCount { get; set; }
    [JsonPropertyName("config")] public LoginAccountsConfig? Config { get; set; }
    [JsonPropertyName("summary")] public LoginAccountsSummary? Summary { get; set; }
    [JsonPropertyName("groups")] public List<string>? Groups { get; set; }
    [JsonPropertyName("hosts")] public List<string>? Hosts { get; set; }
    [JsonPropertyName("accounts")] public List<LoginAccountItem>? Accounts { get; set; }
    [JsonPropertyName("unmatchedTabs")] public List<LoginLiveTabOption>? UnmatchedTabs { get; set; }
    [JsonPropertyName("allTabs")] public List<LoginLiveTabOption>? AllTabs { get; set; }
    [JsonPropertyName("events")] public List<LoginFlowEventItem>? Events { get; set; }
}

public sealed class LoginDispatchResponse
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("msg")] public string? Msg { get; set; }
    [JsonPropertyName("dispatchedCount")] public int DispatchedCount { get; set; }
    [JsonPropertyName("skippedNoTabCount")] public int SkippedNoTabCount { get; set; }
    [JsonPropertyName("skippedInWorldCount")] public int SkippedInWorldCount { get; set; }
    [JsonPropertyName("errorCount")] public int ErrorCount { get; set; }
}

public sealed class LoginAccountRowVm : INotifyPropertyChanged
{
    private bool _isSelected;
    public bool IsSelected
    {
        get => _isSelected;
        set { if (_isSelected != value) { _isSelected = value; PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(IsSelected))); } }
    }
    public event PropertyChangedEventHandler? PropertyChanged;

    public string Id { get; init; } = "";
    public string Account { get; init; } = "";
    public string ServerSlotBadge { get; init; } = "";
    public string CharDisplay { get; init; } = "";
    public string MetaLine { get; init; } = "";
    public string PwdBadge { get; init; } = "";
    public SolidColorBrush PwdBg { get; init; } = Fmt.BrushOf("#2A2210");
    public SolidColorBrush PwdFg { get; init; } = Fmt.BrushOf("#FDE68A");
    public string StageBadge { get; init; } = "";
    public SolidColorBrush StageBg { get; init; } = Fmt.BrushOf("#152238");
    public SolidColorBrush StageBorder { get; init; } = Fmt.BrushOf("#294066");
    public SolidColorBrush StageFg { get; init; } = Fmt.BrushOf("#94A3B8");
    public string BindingText { get; init; } = "";
    public string StatusText { get; init; } = "";
    public SolidColorBrush StatusFg { get; init; } = Fmt.BrushOf("#CBD5E1");
    public string DispatchLine { get; init; } = "";
    public bool HasTab { get; init; }
    public bool CanLaunch { get; init; }
    public bool CanPrimaryAction { get; init; }
    public string PrimaryActionLabel { get; init; } = "▶秒登";
    public string PrimaryActionTip { get; init; } = "推送帳密設定並立即啟動登入";
    public string AutoToggleLabel { get; init; } = "🔑重登";
    public LoginAccountItem Raw { get; init; } = new();
}

public sealed class LoginEventRowVm
{
    public string TimeText { get; init; } = "";
    public string WhoText { get; init; } = "";
    public string MsgText { get; init; } = "";
    public SolidColorBrush MsgFg { get; init; } = Fmt.BrushOf("#CBD5E1");
}

public sealed class CmdKItemVm
{
    public string Icon { get; init; } = "⚡";
    public string Title { get; init; } = "";
    public string Desc { get; init; } = "";
    public string Tag { get; init; } = "";
    public int Score { get; init; }
    public Func<Task> ExecuteAsync { get; init; } = () => Task.CompletedTask;
}

public sealed class NativeAutoRowVm
{
    public bool IsChecked { get; set; }
    public string CharKey { get; init; } = "";
    public string TabId { get; init; } = "";
    public string CleanCharName { get; init; } = "";
    public string ClassName { get; init; } = "";
    public string HostShort { get; init; } = "本機";
    public SolidColorBrush HostBg { get; init; } = Fmt.BrushOf("#0E2926");
    public SolidColorBrush HostBorder { get; init; } = Fmt.BrushOf("#1F6E61");
    public SolidColorBrush HostFg { get; init; } = Fmt.BrushOf("#5EEAD4");
    public string StateBadge { get; init; } = "待命";
    public SolidColorBrush StateBg { get; init; } = Fmt.BrushOf("#152238");
    public SolidColorBrush StateBorder { get; init; } = Fmt.BrushOf("#294066");
    public SolidColorBrush StateFg { get; init; } = Fmt.BrushOf("#94A3B8");
    public string HuntSummary { get; init; } = "—";
    public string SupplySummary { get; init; } = "—";
    public string EscapeSummary { get; init; } = "—";
    public string MagicSummonSummary { get; init; } = "—";
    public string RiskText { get; init; } = "✓ 正常";
    public SolidColorBrush RiskFg { get; init; } = Fmt.BrushOf("#34D399");
    public string DiffBadge { get; init; } = "✓ 一致";
    public SolidColorBrush DiffBg { get; init; } = Fmt.BrushOf("#0E2920");
    public SolidColorBrush DiffBorder { get; init; } = Fmt.BrushOf("#1D5C46");
    public SolidColorBrush DiffFg { get; init; } = Fmt.BrushOf("#6EE7B7");
    public string DiffTooltip { get; init; } = "與下方編輯器目前勾選分區設定一致";
    public int DiffCount { get; init; }
    public bool HasRisk { get; init; }
    public bool HasReported { get; init; }
    public bool IsGameAutoOn { get; init; }
    public CharacterTelemetry Raw { get; init; } = new();
}
