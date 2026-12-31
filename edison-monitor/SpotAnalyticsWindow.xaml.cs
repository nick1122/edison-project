using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shapes;

namespace EdisonMonitor;

public partial class SpotAnalyticsWindow : Window
{
    private sealed class LeaderboardRow
    {
        public int Rank { get; init; }
        public string Key { get; init; } = "";
        public string SpotName { get; init; } = "";
        public int? MapId { get; init; }
        public string Grade { get; init; } = "";
        public int EfficiencyScore { get; init; }
        public string GradeBadge => string.IsNullOrEmpty(Grade) ? "—" : $"{Grade} ({EfficiencyScore})";
        public int OnlineNow { get; init; }
        public int HuntingNow { get; init; }
        public string OnlineText => $"{OnlineNow} / {HuntingNow}";
        public long AvgGoldPerHour { get; init; }
        public long PeakGoldPerHour { get; init; }
        public string AvgGoldText => AvgGoldPerHour >= 1000 ? $"{AvgGoldPerHour / 1000.0:0.#}k/h" : $"{AvgGoldPerHour}/h";
        public string PeakGoldText => PeakGoldPerHour >= 1000 ? $"{PeakGoldPerHour / 1000.0:0.#}k/h" : $"{PeakGoldPerHour}/h";
        public int AvgKillsPerHour { get; init; }
        public double AvgCrowd { get; init; }
        public string CrowdText => AvgCrowd > 0 ? $"👀 {AvgCrowd:0.#}" : "—";
        public int HistHuntMinutes { get; init; }
        public string HuntMinText => HistHuntMinutes >= 60 ? $"{HistHuntMinutes / 60.0:0.#}h" : $"{HistHuntMinutes}分";
        public string BestClass { get; init; } = "all";
        public string BestClassLabel => BestClass == "ranged" ? "🏹 遠程" : (BestClass == "melee" ? "🗡 近戰" : "均衡");
        public string RiskLabel { get; init; } = "🟢 安全";
        public List<long> Trend { get; init; } = new();
    }

    private sealed class DangerZoneRow
    {
        public string Key { get; init; } = "";
        public string SpotName { get; init; } = "";
        public string MapId { get; init; } = "";
        public int RemainSec { get; init; }
        public string RemainText => RemainSec >= 60 ? $"{Math.Ceiling(RemainSec / 60.0):0} 分" : $"{RemainSec} 秒";
        public string Reason { get; init; } = "";
    }

    private sealed class PlanScheduleRow
    {
        public string Id { get; init; } = "";
        public bool Enabled { get; init; }
        public string EnabledBadge => Enabled ? "✅ 啟用" : "⏸ 停用";
        public string TimeHHMM { get; init; } = "";
        public string PlanName { get; init; } = "";
        public bool DispatchAfter { get; init; }
        public string DispatchLabel => DispatchAfter ? "🚀 是" : "僅套用";
        public string LastTriggeredDate { get; init; } = "";
    }

    private sealed class TimelineRow
    {
        public string TimeText { get; init; } = "";
        public string Code { get; init; } = "";
        public string CharName { get; init; } = "";
        public string SpotName { get; init; } = "";
        public string Msg { get; init; } = "";
    }

    private readonly HttpClient _http;
    private readonly int _port;
    private readonly string _token;
    private readonly List<CharSpotPlanSummary> _plans;
    private readonly Func<Task> _onTriggerMigrateAsync;
    private LeaderboardRow? _selectedSpot;

    public SpotAnalyticsWindow(HttpClient http, int port, string token, List<CharSpotPlanSummary> plans, Func<Task> onTriggerMigrateAsync)
    {
        InitializeComponent();
        _http = http;
        _port = port;
        _token = token;
        _plans = plans ?? new List<CharSpotPlanSummary>();
        _onTriggerMigrateAsync = onTriggerMigrateAsync;

        SchedPlanCombo.ItemsSource = _plans.Select(p => p.Name).Where(n => !string.IsNullOrWhiteSpace(n)).ToList();
        if (SchedPlanCombo.Items.Count > 0) SchedPlanCombo.SelectedIndex = 0;

        Loaded += async (_, _) => await RefreshAllAsync();
    }

    private async Task<JsonDocument?> ApiGetAsync(string path)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, $"http://127.0.0.1:{_port}{path}");
        req.Headers.Add("X-Edison-Token", _token);
        using var res = await _http.SendAsync(req);
        var txt = await res.Content.ReadAsStringAsync();
        if (!res.IsSuccessStatusCode) return null;
        return JsonDocument.Parse(txt);
    }

    private async Task<JsonDocument?> ApiPostAsync(string path, object body)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, $"http://127.0.0.1:{_port}{path}")
        {
            Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json")
        };
        req.Headers.Add("X-Edison-Token", _token);
        using var res = await _http.SendAsync(req);
        var txt = await res.Content.ReadAsStringAsync();
        if (!res.IsSuccessStatusCode) return null;
        return JsonDocument.Parse(txt);
    }

    private async Task RefreshAllAsync()
    {
        try
        {
            var tDiag = ApiGetAsync("/api/monitor/char-spots/diagnostics");
            var tAna = ApiGetAsync("/api/monitor/char-spots/analytics");
            var tDz = ApiGetAsync("/api/monitor/char-spots/danger-zones");
            var tSc = ApiGetAsync("/api/monitor/char-spots/plan-schedules");
            var tTl = ApiGetAsync($"/api/monitor/char-spots/timeline?limit=100&spotName={Uri.EscapeDataString((TlFilterBox?.Text ?? "").Trim())}");
            await Task.WhenAll(tDiag, tAna, tDz, tSc, tTl);

            using var dDoc = tDiag.Result;
            if (dDoc != null)
            {
                var r = dDoc.RootElement;
                var hs = r.TryGetProperty("healthScore", out var hEl) ? hEl.GetInt32() : 100;
                HealthScoreText.Text = $"🩺 健康度：{hs} / 100";
                HealthBadgeBorder.Background = Fmt.BrushOf(hs >= 80 ? "#0D352A" : (hs >= 55 ? "#3D270C" : "#451320"));
                HealthBadgeBorder.BorderBrush = Fmt.BrushOf(hs >= 80 ? "#267963" : (hs >= 55 ? "#9C6521" : "#9B2C43"));
                if (r.TryGetProperty("recommendations", out var recEl) && recEl.ValueKind == JsonValueKind.Array && recEl.GetArrayLength() > 0)
                {
                    var lines = recEl.EnumerateArray().Select(x => "• " + (x.TryGetProperty("text", out var t) ? t.GetString() : "")).ToList();
                    DiagRecommendationsText.Text = string.Join("   ", lines);
                }
                else
                {
                    DiagRecommendationsText.Text = "✅ 目前所有練功點運作健康，無高危、超載或異常停擺警告！";
                }
            }

            using var aDoc = tAna.Result;
            if (aDoc != null)
            {
                var root = aDoc.RootElement;
                if (root.TryGetProperty("analytics", out var anEl)) root = anEl;
                var med = root.TryGetProperty("fleetMedianGoldPerHour", out var mEl) ? mEl.GetInt64() : 0;
                MedianGoldText.Text = $"艦隊中位時薪：{(med >= 1000 ? $"{med / 1000.0:0.#}k/h" : $"{med}/h")}";
                var rows = new List<LeaderboardRow>();
                if (root.TryGetProperty("spots", out var spEl) && spEl.ValueKind == JsonValueKind.Array)
                {
                    int rank = 0;
                    foreach (var s in spEl.EnumerateArray())
                    {
                        rank++;
                        var trend = new List<long>();
                        if (s.TryGetProperty("recentGoldTrend", out var trEl) && trEl.ValueKind == JsonValueKind.Array)
                            foreach (var tv in trEl.EnumerateArray()) trend.Add(tv.GetInt64());
                        rows.Add(new LeaderboardRow
                        {
                            Rank = rank,
                            Key = s.TryGetProperty("key", out var k) ? (k.GetString() ?? "") : "",
                            SpotName = s.TryGetProperty("spotName", out var nm) ? (nm.GetString() ?? "") : "",
                            MapId = s.TryGetProperty("mapId", out var mp) && mp.ValueKind == JsonValueKind.Number ? mp.GetInt32() : null,
                            Grade = s.TryGetProperty("grade", out var gr) ? (gr.GetString() ?? "") : "",
                            EfficiencyScore = s.TryGetProperty("efficiencyScore", out var sc) ? sc.GetInt32() : 0,
                            OnlineNow = s.TryGetProperty("onlineNow", out var onl) ? onl.GetInt32() : 0,
                            HuntingNow = s.TryGetProperty("huntingNow", out var hnt) ? hnt.GetInt32() : 0,
                            AvgGoldPerHour = s.TryGetProperty("avgGoldPerHour", out var ag) ? ag.GetInt64() : 0,
                            PeakGoldPerHour = s.TryGetProperty("peakGoldPerHour", out var pg) ? pg.GetInt64() : 0,
                            AvgKillsPerHour = s.TryGetProperty("avgKillsPerHour", out var ak) ? ak.GetInt32() : 0,
                            AvgCrowd = s.TryGetProperty("avgCrowd", out var cr) ? cr.GetDouble() : 0,
                            HistHuntMinutes = s.TryGetProperty("histHuntMinutes", out var hm) ? hm.GetInt32() : 0,
                            BestClass = s.TryGetProperty("bestClass", out var bc) ? (bc.GetString() ?? "all") : "all",
                            RiskLabel = s.TryGetProperty("riskLabel", out var rl) ? (rl.GetString() ?? "🟢 安全") : "🟢 安全",
                            Trend = trend
                        });
                    }
                }
                LeaderboardGrid.ItemsSource = rows;
                if (rows.Count > 0)
                {
                    var keep = _selectedSpot != null ? rows.FirstOrDefault(x => x.Key == _selectedSpot.Key) : rows[0];
                    LeaderboardGrid.SelectedItem = keep ?? rows[0];
                }
            }

            using var dzDoc = tDz.Result;
            if (dzDoc != null && dzDoc.RootElement.TryGetProperty("dangerZones", out var dzEl) && dzEl.ValueKind == JsonValueKind.Array)
            {
                var dzRows = dzEl.EnumerateArray().Select(z => new DangerZoneRow
                {
                    Key = z.TryGetProperty("key", out var k) ? (k.GetString() ?? "") : "",
                    SpotName = z.TryGetProperty("spotName", out var nm) ? (nm.GetString() ?? "") : "",
                    MapId = z.TryGetProperty("mapId", out var mp) && mp.ValueKind == JsonValueKind.Number ? mp.GetInt32().ToString() : "—",
                    RemainSec = z.TryGetProperty("remainSec", out var rs) ? rs.GetInt32() : 0,
                    Reason = z.TryGetProperty("reason", out var re) ? (re.GetString() ?? "") : ""
                }).ToList();
                DangerZonesGrid.ItemsSource = dzRows;
            }

            using var scDoc = tSc.Result;
            if (scDoc != null && scDoc.RootElement.TryGetProperty("planSchedules", out var psEl) && psEl.ValueKind == JsonValueKind.Array)
            {
                var scRows = psEl.EnumerateArray().Select(s => new PlanScheduleRow
                {
                    Id = s.TryGetProperty("id", out var id) ? (id.GetString() ?? "") : "",
                    Enabled = !s.TryGetProperty("enabled", out var en) || en.GetBoolean(),
                    TimeHHMM = s.TryGetProperty("timeHHMM", out var tm) ? (tm.GetString() ?? "") : "",
                    PlanName = s.TryGetProperty("planName", out var pn) ? (pn.GetString() ?? "") : "",
                    DispatchAfter = !s.TryGetProperty("dispatchAfter", out var dp) || dp.GetBoolean(),
                    LastTriggeredDate = s.TryGetProperty("lastTriggeredDate", out var ld) ? (ld.GetString() ?? "") : ""
                }).ToList();
                PlanSchedGrid.ItemsSource = scRows;
            }

            using var tlDoc = tTl.Result;
            if (tlDoc != null && tlDoc.RootElement.TryGetProperty("items", out var tlEl) && tlEl.ValueKind == JsonValueKind.Array)
            {
                var tlRows = tlEl.EnumerateArray().Select(ev =>
                {
                    var at = ev.TryGetProperty("at", out var a) ? a.GetInt64() : 0;
                    var tStr = at > 0 ? DateTimeOffset.FromUnixTimeMilliseconds(at).ToLocalTime().ToString("HH:mm:ss") : "";
                    return new TimelineRow
                    {
                        TimeText = tStr,
                        Code = ev.TryGetProperty("code", out var c) ? (c.GetString() ?? "") : "",
                        CharName = ev.TryGetProperty("charName", out var cn) ? (cn.GetString() ?? "") : "",
                        SpotName = ev.TryGetProperty("spotName", out var sn) ? (sn.GetString() ?? "") : "",
                        Msg = ev.TryGetProperty("msg", out var m) ? (m.GetString() ?? "") : ""
                    };
                }).ToList();
                TimelineGrid.ItemsSource = tlRows;
            }
            FooterText.Text = $"已更新：{DateTime.Now:HH:mm:ss} · 點位排行榜、聯防避險區、自動排程與事件時間軸皆已同步。";
        }
        catch (Exception ex)
        {
            FooterText.Text = $"⚠ 載入失敗：{ex.Message}";
        }
    }

    private void RenderSparkline()
    {
        SparkCanvas.Children.Clear();
        if (_selectedSpot == null) return;
        SparkTitleText.Text = $"📈 {_selectedSpot.SpotName} 近 {_selectedSpot.Trend.Count} 期時薪走勢（均 {_selectedSpot.AvgGoldText} · 峰 {_selectedSpot.PeakGoldText} · 評級 {_selectedSpot.GradeBadge}）";
        var data = _selectedSpot.Trend;
        var w = SparkCanvas.ActualWidth;
        var h = SparkCanvas.ActualHeight;
        if (w < 40 || h < 24 || data.Count == 0)
        {
            var tb = new TextBlock { Text = data.Count == 0 ? "（此點尚無歷史趨勢點，掛機滿 1 分鐘後將自動繪製）" : "", Foreground = Fmt.BrushOf("#7E8DA6"), FontSize = 11 };
            Canvas.SetLeft(tb, 12); Canvas.SetTop(tb, 26);
            SparkCanvas.Children.Add(tb);
            return;
        }
        var maxV = Math.Max(1000, data.Max());
        var minV = Math.Min(0, data.Min());
        var span = Math.Max(1, maxV - minV);
        const double padX = 16, padY = 12;
        var plotW = Math.Max(10, w - padX * 2);
        var plotH = Math.Max(10, h - padY * 2);
        var poly = new Polyline { Stroke = Fmt.BrushOf("#3EE0CF"), StrokeThickness = 2.2 };
        for (int i = 0; i < data.Count; i++)
        {
            var x = padX + (data.Count == 1 ? plotW / 2 : (plotW * i / (data.Count - 1)));
            var y = padY + plotH - ((data[i] - minV) / (double)span) * plotH;
            poly.Points.Add(new Point(x, y));
            var dot = new Ellipse { Width = 6, Height = 6, Fill = Fmt.BrushOf("#7EF7D4"), ToolTip = $"第 {i + 1} 期：{(data[i] >= 1000 ? $"{data[i] / 1000.0:0.#}k/h" : $"{data[i]}/h")}" };
            Canvas.SetLeft(dot, x - 3); Canvas.SetTop(dot, y - 3);
            SparkCanvas.Children.Add(dot);
        }
        SparkCanvas.Children.Add(poly);
    }

    private void LeaderboardGrid_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        _selectedSpot = LeaderboardGrid.SelectedItem as LeaderboardRow;
        RenderSparkline();
    }

    private void SparkCanvas_SizeChanged(object sender, SizeChangedEventArgs e) => RenderSparkline();

    private async void SampleRefreshBtn_Click(object sender, RoutedEventArgs e)
    {
        using var _ = await ApiPostAsync("/api/monitor/char-spots/analytics", new { op = "sample-now" });
        await RefreshAllAsync();
    }

    private async void MigrateLowYieldBtn_Click(object sender, RoutedEventArgs e)
    {
        await _onTriggerMigrateAsync();
        await RefreshAllAsync();
    }

    private async void MarkSelectedDangerBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSpot == null) return;
        using var _ = await ApiPostAsync("/api/monitor/char-spots/danger-zones", new { op = "mark", key = _selectedSpot.Key, spotName = _selectedSpot.SpotName, mapId = _selectedSpot.MapId, durationMin = 20 });
        await RefreshAllAsync();
    }

    private async void ResetSelectedHistBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSpot == null) return;
        using var _ = await ApiPostAsync("/api/monitor/char-spots/analytics", new { op = "reset-spot", key = _selectedSpot.Key });
        await RefreshAllAsync();
    }

    private async void ResetAllHistBtn_Click(object sender, RoutedEventArgs e)
    {
        if (MessageBox.Show("確定清空所有練功點歷史效率紀錄嗎？", "確認重置", MessageBoxButton.YesNo) != MessageBoxResult.Yes) return;
        using var _ = await ApiPostAsync("/api/monitor/char-spots/analytics", new { op = "reset-all" });
        await RefreshAllAsync();
    }

    private async void AddDangerZoneBtn_Click(object sender, RoutedEventArgs e)
    {
        var nm = (DzNameBox.Text ?? "").Trim();
        int? mp = int.TryParse((DzMapBox.Text ?? "").Trim(), out var m) ? m : null;
        int min = int.TryParse((DzMinBox.Text ?? "").Trim(), out var mn) ? Math.Clamp(mn, 1, 240) : 20;
        if (string.IsNullOrEmpty(nm) && !mp.HasValue) { MessageBox.Show("請輸入點位名稱或地圖ID。", "提示"); return; }
        using var _ = await ApiPostAsync("/api/monitor/char-spots/danger-zones", new { op = "mark", spotName = nm, mapId = mp, durationMin = min });
        DzNameBox.Text = "";
        await RefreshAllAsync();
    }

    private async void ClearOneDangerBtn_Click(object sender, RoutedEventArgs e)
    {
        if ((sender as FrameworkElement)?.DataContext is not DangerZoneRow r) return;
        using var _ = await ApiPostAsync("/api/monitor/char-spots/danger-zones", new { op = "clear", key = r.Key });
        await RefreshAllAsync();
    }

    private async void ClearAllDangerBtn_Click(object sender, RoutedEventArgs e)
    {
        using var _ = await ApiPostAsync("/api/monitor/char-spots/danger-zones", new { op = "clear-all" });
        await RefreshAllAsync();
    }

    private async void AddPlanSchedBtn_Click(object sender, RoutedEventArgs e)
    {
        var tm = (SchedTimeBox.Text ?? "").Trim();
        var planName = SchedPlanCombo.SelectedItem?.ToString() ?? "";
        var plan = _plans.FirstOrDefault(p => p.Name == planName);
        if (string.IsNullOrEmpty(planName)) { MessageBox.Show("請先在「艦隊練功點總管」建立至少一個艦隊方案。", "提示"); return; }
        using var _ = await ApiPostAsync("/api/monitor/char-spots/plan-schedules", new { op = "save", timeHHMM = tm, planId = plan?.Id ?? "", planName, dispatchAfter = SchedDispatchChk.IsChecked == true });
        await RefreshAllAsync();
    }

    private async void TogglePlanSchedBtn_Click(object sender, RoutedEventArgs e)
    {
        if ((sender as FrameworkElement)?.DataContext is not PlanScheduleRow r) return;
        using var _ = await ApiPostAsync("/api/monitor/char-spots/plan-schedules", new { op = "toggle", id = r.Id });
        await RefreshAllAsync();
    }

    private async void DeletePlanSchedBtn_Click(object sender, RoutedEventArgs e)
    {
        if ((sender as FrameworkElement)?.DataContext is not PlanScheduleRow r) return;
        using var _ = await ApiPostAsync("/api/monitor/char-spots/plan-schedules", new { op = "delete", id = r.Id });
        await RefreshAllAsync();
    }

    private async void RefreshTimelineBtn_Click(object sender, RoutedEventArgs e) => await RefreshAllAsync();
    private void Window_PreviewKeyDown(object sender, KeyEventArgs e) { if (e.Key == Key.Escape) { e.Handled = true; Close(); } }
    private void CloseBtn_Click(object sender, RoutedEventArgs e) => Close();
}
