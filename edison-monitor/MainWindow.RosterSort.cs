using System.Globalization;

namespace EdisonMonitor;

public partial class MainWindow
{
    // Mode numbers are persisted by the roster toolbar. Reverse only the user's
    // sort keys, never the missing-value bucket or the deterministic tie-breakers.
    private static bool RosterDefaultDescending(int mode) =>
        mode is 1 or 2 or 3 or 4 or 7 or 9 or 15 or 16 or 18;

    private List<CharacterTelemetry> SortRoster(List<CharacterTelemetry> filtered, int mode, bool reversed)
    {
        if (mode is < 1 or > 18)
            return reversed ? filtered.AsEnumerable().Reverse().ToList() : filtered;

        bool desc = RosterDefaultDescending(mode) ^ reversed;
        var textOrder = desc ? RosterTextDescending : RosterTextAscending;
        IOrderedEnumerable<CharacterTelemetry> ByNumber<T>(Func<CharacterTelemetry, T?> key,
            IOrderedEnumerable<CharacterTelemetry>? previous = null) where T : struct, IComparable<T>
        {
            var order = Comparer<T?>.Create((a, b) =>
            {
                if (!a.HasValue || !b.HasValue) return b.HasValue.CompareTo(a.HasValue);
                return desc ? b.Value.CompareTo(a.Value) : a.Value.CompareTo(b.Value);
            });
            return previous == null ? filtered.OrderBy(key, order) : previous.ThenBy(key, order);
        }

        var sorted = mode switch
        {
            1 => ByNumber<long>(c => c.Gold10m),
            2 => ByNumber<long>(c => c.Gold),
            3 => ByNumber<long>(c => c.Exp10m),
            4 => ByNumber<double>(c => RosterMeasure(c.ExpPct),
                ByNumber<int>(c => c.Level > 0 ? c.Level : null)),
            5 => ByNumber<int>(c => c.EffectiveHpPct),
            6 => filtered.OrderBy(c => RosterHost(c), textOrder),
            7 or 8 => ByNumber<long>(c => c.GoldNet10m),
            9 => ByNumber<int>(c => RosterAlertRank(c)),
            10 => ByNumber<int>(RosterSpotRank),
            11 => ByNumber<double>(RosterSpotDistance),
            12 => filtered.OrderBy(c => c.RosterName, textOrder),
            13 => filtered.OrderBy(c => string.IsNullOrWhiteSpace(c.MapName)
                ? c.MapId?.ToString(CultureInfo.InvariantCulture) : c.MapName, textOrder),
            14 => ByNumber<int>(c => c.EffectiveMpPct),
            15 => ByNumber<long>(c => c.UpdatedAt > 0 ? c.UpdatedAt : null),
            16 => ByNumber<bool>(c => _checkedKeys.Contains(KeyOf(c))),
            17 => filtered.OrderBy(c => c.CharSpot is { Assigned: true } spot
                ? string.IsNullOrWhiteSpace(spot.SpotName) ? spot.SpotLabel : spot.SpotName
                : null, textOrder),
            18 => ByNumber<double>(c => RosterMeasure(c.WeightPct)),
            _ => throw new ArgumentOutOfRangeException(nameof(mode))
        };
        if (mode != 12) sorted = sorted.ThenBy(c => c.RosterName, RosterTextAscending);
        return sorted.ThenBy(KeyOf, StringComparer.Ordinal).ToList();
    }

    private static string RosterHost(CharacterTelemetry c)
    {
        string host = string.IsNullOrWhiteSpace(c.RemoteNodeLabel) ? c.RemoteNodeId : c.RemoteNodeLabel;
        return string.IsNullOrWhiteSpace(host) ? "0" : "1_" + host;
    }

    private static double? RosterMeasure(double? value) =>
        value is >= 0 && double.IsFinite(value.Value) ? value : null;

    private static double? RosterSpotDistance(CharacterTelemetry c)
    {
        if (!c.HasLiveState || c.CharSpot is not { Assigned: true } spot ||
            (c.MapId != null && spot.MapId != null && c.MapId != spot.MapId)) return null;
        return RosterMeasure(spot.Distance) ?? RosterMeasure(spot.Dist);
    }

    private int RosterAlertRank(CharacterTelemetry c)
    {
        int severity = c.RosterAlertSeverity;
        if (severity > 0) return severity;
        if (IsCharDupWarn(c)) return 2;
        return _lastOpAbnormalKeys.Contains(KeyOf(c)) ? 1 : 0;
    }

    private static int? RosterSpotRank(CharacterTelemetry c)
    {
        var spot = c.CharSpot;
        if (spot?.Assigned != true) return null;
        if (spot.RunState == "stopped") return 5;
        if (spot.RunState == "paused") return 4;
        if (!c.HasLiveState && spot.Running) return 0;
        return spot.Stage switch
        {
            "blocked" or "recovering" or "waiting-gold" or "dead" or "offline" => 0,
            "moving" or "boot-deploying" or "returning" => 1,
            "hunting" or "at-spot" or "fallback-active" => 3,
            "paused" or "guard-off" or "pk-paused" or "schedule-rest" or "resting" => 4,
            "stopped" => 5,
            _ => 2
        };
    }

    private static readonly CompareInfo RosterCulture = CultureInfo.GetCultureInfo("zh-TW").CompareInfo;
    private static readonly IComparer<string?> RosterTextAscending =
        Comparer<string?>.Create((a, b) => RosterCompareText(a, b, false));
    private static readonly IComparer<string?> RosterTextDescending =
        Comparer<string?>.Create((a, b) => RosterCompareText(a, b, true));

    private static int RosterCompareText(string? a, string? b, bool desc)
    {
        bool emptyA = string.IsNullOrWhiteSpace(a), emptyB = string.IsNullOrWhiteSpace(b);
        if (emptyA || emptyB) return emptyA.CompareTo(emptyB);
        var left = (desc ? b : a).AsSpan().Trim();
        var right = (desc ? a : b).AsSpan().Trim();
        // Compare digit runs by magnitude without parsing or overflowing long IDs.
        while (!left.IsEmpty && !right.IsEmpty)
        {
            bool digit = char.IsAsciiDigit(left[0]);
            if (digit != char.IsAsciiDigit(right[0])) return digit ? -1 : 1;
            int i = 1, j = 1;
            while (i < left.Length && char.IsAsciiDigit(left[i]) == digit) i++;
            while (j < right.Length && char.IsAsciiDigit(right[j]) == digit) j++;
            int cmp;
            if (digit)
            {
                var x = left[..i].TrimStart('0');
                var y = right[..j].TrimStart('0');
                cmp = x.Length.CompareTo(y.Length);
                if (cmp == 0) cmp = x.SequenceCompareTo(y);
            }
            else
            {
                cmp = RosterCulture.Compare(left[..i], right[..j], CompareOptions.IgnoreCase);
            }
            if (cmp != 0) return cmp;
            left = left[i..];
            right = right[j..];
        }
        return left.Length.CompareTo(right.Length);
    }
}
