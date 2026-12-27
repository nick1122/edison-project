using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shapes;

namespace EdisonMonitor;

public partial class MainWindow
{
    private sealed record FleetMetricSample(
        DateTime Time,
        int Online,
        int Auto,
        int Pk,
        int Dead,
        int Alerts,
        long TotalGold,
        long Gold10m,
        long GoldPerHour,
        long GoldNet10m,
        long GoldNetPerHour,
        long Exp10m,
        long Kills10m);

    private readonly List<FleetMetricSample> _metricHistory = new(360);
    private DateTime _lastMetricSampleAt = DateTime.MinValue;
    private string _anMetricMode = "gold"; // gold | exp | kills | auto
    private int _anWindowMins = 30;        // 15 | 30 | 60
    private string _anHeatMode = "vitals"; // vitals | bag | supply
    private bool _analyticsTabDirty = true;
    private int _lastSparkSampleSeq;
    private DateTime _lastAnalyticsRenderAt = DateTime.MinValue;
    private string _lastHeatmapSig = "";

    // Interactive trend chart point cache for hover crosshair
    private readonly List<(double X, double Y, FleetMetricSample Sample, double Val)> _trendPlotPts = new();
    private double _trendPadL = 52, _trendPadT = 14, _trendPadR = 14, _trendPadB = 24;
    private Line? _trendHoverVLine;
    private Ellipse? _trendHoverDot;

    private void RecordAnalyticsTelemetrySample()
    {
        var now = DateTime.Now;
        var s = _lastSummary;
        if (_metricHistory.Count > 0 && (now - _lastMetricSampleAt).TotalSeconds < 8.0)
            return;
        _lastMetricSampleAt = now;
        var netHr = s.TotalGoldNetPerHour != 0 || s.TotalGoldNet10m == 0 ? s.TotalGoldNetPerHour : s.TotalGoldNet10m * 6;
        _metricHistory.Add(new FleetMetricSample(
            now, s.OnlineCount, s.AutoTotalCount, s.PkCount, s.DeadCount, s.AlertCount,
            s.TotalGold, s.TotalGold10m, s.TotalGoldPerHour, s.TotalGoldNet10m, netHr, s.Exp10mOrDefault(s.TotalExp10m), s.TotalKills10m));
        while (_metricHistory.Count > 360) _metricHistory.RemoveAt(0);
    }

    private void OpenAnalyticsTabBtn_Click(object sender, RoutedEventArgs e)
    {
        if (AnalyticsTabItem != null)
            MainTabs.SelectedItem = ReferenceEquals(MainTabs.SelectedItem, AnalyticsTabItem) ? OverviewTabItem : AnalyticsTabItem;
    }

    private void AnMetricBtn_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string m) return;
        _anMetricMode = m;
        UpdateAnalyticsFilterButtons();
        RenderAnalyticsDashboard(force: true);
    }

    private void AnWindowBtn_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || !int.TryParse(btn.Tag?.ToString(), out var mins)) return;
        _anWindowMins = mins;
        UpdateAnalyticsFilterButtons();
        RenderAnalyticsDashboard(force: true);
    }

    private void AnHeatBtn_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string hm) return;
        _anHeatMode = hm;
        _lastHeatmapSig = "";
        UpdateAnalyticsFilterButtons();
        RenderVitalsHeatmap(force: true);
    }

    private void UpdateAnalyticsFilterButtons()
    {
        var dark = (Style)FindResource("DarkBtn");
        var pri = (Style)FindResource("PrimaryBtn");
        var gold = (Style)FindResource("GoldBtn");
        if (AnMetricGoldBtn != null) AnMetricGoldBtn.Style = _anMetricMode == "gold" ? gold : dark;
        if (AnMetricGoldNetBtn != null) AnMetricGoldNetBtn.Style = _anMetricMode == "goldNet" ? pri : dark;
        if (AnMetricExpBtn != null) AnMetricExpBtn.Style = _anMetricMode == "exp" ? pri : dark;
        if (AnMetricKillBtn != null) AnMetricKillBtn.Style = _anMetricMode == "kills" ? pri : dark;
        if (AnMetricAutoBtn != null) AnMetricAutoBtn.Style = _anMetricMode == "auto" ? pri : dark;

        if (AnWin15Btn != null) AnWin15Btn.Style = _anWindowMins == 15 ? pri : dark;
        if (AnWin30Btn != null) AnWin30Btn.Style = _anWindowMins == 30 ? pri : dark;
        if (AnWin60Btn != null) AnWin60Btn.Style = _anWindowMins == 60 ? pri : dark;

        if (AnHeatHpBtn != null) AnHeatHpBtn.Style = _anHeatMode == "vitals" ? pri : dark;
        if (AnHeatBagBtn != null) AnHeatBagBtn.Style = _anHeatMode == "bag" ? pri : dark;
        if (AnHeatSupBtn != null) AnHeatSupBtn.Style = _anHeatMode == "supply" ? pri : dark;
    }

    private void KpiSpark_SizeChanged(object sender, SizeChangedEventArgs e)
    {
        if (IsLoaded && ReferenceEquals(MainTabs?.SelectedItem, OverviewTabItem))
            RenderKpiSparklines(force: true);
    }

    private void AnalyticsCanvas_SizeChanged(object sender, SizeChangedEventArgs e)
    {
        if (IsLoaded && ReferenceEquals(MainTabs?.SelectedItem, AnalyticsTabItem))
            RenderAnalyticsDashboard(force: true);
    }

    private void ProfitBarChartCanvas_SizeChanged(object sender, SizeChangedEventArgs e)
    {
        if (IsLoaded && ReferenceEquals(MainTabs?.SelectedItem, ProfitAlertsTabItem))
            RenderProfitMiniBarChart();
    }

    // =========================================================================
    // 1. Overview KPI Mini Sparklines & Live Velocity Trend Delta
    // =========================================================================
    private void RenderKpiSparklines(bool force = false)
    {
        if (_metricHistory.Count == 0) return;
        var sampleSeq = _metricHistory.Count * 100003 + (int)(_metricHistory[^1].Time.Ticks & 0xFFFF);
        if (!force && sampleSeq == _lastSparkSampleSeq) return;
        _lastSparkSampleSeq = sampleSeq;

        var slice = _metricHistory.Count > 45 ? _metricHistory.GetRange(_metricHistory.Count - 45, 45) : _metricHistory;
        DrawMiniSparkline(KpiSparkOnline, slice.Select(p => (double)p.Online).ToList(), "#2DD4BF", "#382DD4BF");
        DrawMiniSparkline(KpiSparkGold, slice.Select(p => (double)p.TotalGold).ToList(), "#CBD5E1", "#30CBD5E1");
        DrawMiniSparkline(KpiSparkGold10m, slice.Select(p => (double)p.GoldPerHour).ToList(), "#F59E0B", "#40F59E0B");
        var lastNetHr = slice[^1].GoldNetPerHour;
        DrawMiniSparkline(KpiSparkGoldNet, slice.Select(p => (double)p.GoldNetPerHour).ToList(), lastNetHr < 0 ? "#FB7185" : "#34D399", lastNetHr < 0 ? "#40FB7185" : "#4034D399");
        DrawMiniSparkline(KpiSparkExp10m, slice.Select(p => (double)p.Exp10m).ToList(), "#38BDF8", "#3838BDF8");
        DrawMiniSparkline(KpiSparkAuto, slice.Select(p => (double)p.Auto).ToList(), "#34D399", "#3834D399");

        if (KpiGoldTrendPill != null && slice.Count >= 3)
        {
            var avgGph = slice.Average(p => (double)p.GoldPerHour);
            var curGph = (double)slice[^1].GoldPerHour;
            if (avgGph > 100)
            {
                var pct = (int)Math.Round((curGph - avgGph) * 100.0 / avgGph);
                if (pct >= 2) { KpiGoldTrendPill.Text = $"▲ +{pct}%"; KpiGoldTrendPill.Foreground = Fmt.BrushOf("#34D399"); }
                else if (pct <= -2) { KpiGoldTrendPill.Text = $"▼ {pct}%"; KpiGoldTrendPill.Foreground = Fmt.BrushOf("#FB923C"); }
                else { KpiGoldTrendPill.Text = "● 穩定"; KpiGoldTrendPill.Foreground = Fmt.BrushOf("#D4B86A"); }
            }
        }
    }

    private static void DrawMiniSparkline(Canvas? cv, List<double> vals, string strokeHex, string fillHex)
    {
        if (cv == null) return;
        cv.Children.Clear();
        var w = cv.ActualWidth;
        var h = cv.ActualHeight;
        if (w < 24 || h < 8 || vals.Count == 0) return;

        var minV = vals.Min();
        var maxV = vals.Max();
        var span = maxV - minV;
        var pts = new PointCollection();
        var polyPts = new PointCollection();

        if (vals.Count == 1)
        {
            var y = h * 0.5;
            pts.Add(new Point(0, y));
            pts.Add(new Point(w, y));
            polyPts.Add(new Point(0, h));
            polyPts.Add(new Point(0, y));
            polyPts.Add(new Point(w, y));
            polyPts.Add(new Point(w, h));
        }
        else
        {
            polyPts.Add(new Point(0, h));
            for (int i = 0; i < vals.Count; i++)
            {
                var x = (double)i / (vals.Count - 1) * (w - 4) + 1;
                var norm = span > 1e-6 ? (vals[i] - minV) / span : 0.5;
                var y = (h - 3) - norm * (h - 6);
                var p = new Point(x, y);
                pts.Add(p);
                polyPts.Add(p);
            }
            polyPts.Add(new Point(pts[^1].X, h));
        }

        var fillGrad = new LinearGradientBrush
        {
            StartPoint = new Point(0, 0),
            EndPoint = new Point(0, 1)
        };
        fillGrad.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString(fillHex), 0));
        fillGrad.GradientStops.Add(new GradientStop(Color.FromArgb(0, 0, 0, 0), 1));
        cv.Children.Add(new Polygon { Points = polyPts, Fill = fillGrad, IsHitTestVisible = false });
        cv.Children.Add(new Polyline
        {
            Points = pts,
            Stroke = Fmt.BrushOf(strokeHex),
            StrokeThickness = 1.6,
            StrokeLineJoin = PenLineJoin.Round,
            IsHitTestVisible = false
        });
        var last = pts[^1];
        var dot = new Ellipse { Width = 4.6, Height = 4.6, Fill = Fmt.BrushOf(strokeHex), IsHitTestVisible = false };
        Canvas.SetLeft(dot, last.X - 2.3);
        Canvas.SetTop(dot, last.Y - 2.3);
        cv.Children.Add(dot);
    }

    // =========================================================================
    // 2. Full 6-Chart Analytics Dashboard (Throttled & Signature-Gated for Zero Flicker)
    // =========================================================================
    private void RenderAnalyticsDashboard(bool force = false)
    {
        var now = DateTime.UtcNow;
        if (!force && (now - _lastAnalyticsRenderAt).TotalMilliseconds < 1500)
            return;
        _lastAnalyticsRenderAt = now;
        _analyticsTabDirty = false;
        if (AnalyticsTabItem == null) return;
        UpdateAnalyticsFilterButtons();

        // Top Summary Badges
        var online = _latestChars.Where(c => c.Online).ToList();
        var healthy = online.Count(c => !c.Dead && !c.Reconnecting && !c.Stale && (!c.HpPct.HasValue || c.HpPct >= 45) && c.WeightWarn != "over");
        var healthPct = online.Count > 0 ? (int)Math.Round(healthy * 100.0 / online.Count) : 100;
        if (AnHealthBadgeText != null)
        {
            AnHealthBadgeText.Text = healthPct >= 90 ? $"💚 健康度 {healthPct}%" : (healthPct >= 70 ? $"🟡 健康度 {healthPct}%" : $"🚨 健康度 {healthPct}%");
            AnHealthBadgeText.Foreground = Fmt.BrushOf(healthPct >= 90 ? "#34D399" : (healthPct >= 70 ? "#F7C948" : "#FF6B63"));
        }
        var totalGph = _lastSummary.TotalGoldPerHour;
        var avgGph = online.Count > 0 ? totalGph / online.Count : 0;
        if (AnVelocityBadgeText != null)
            AnVelocityBadgeText.Text = $"💰 {Fmt.Compact(totalGph)}/時 · 均 {Fmt.Compact(avgGph)}/角";
        if (AnSamplesBadgeText != null)
            AnSamplesBadgeText.Text = $"取樣 {_metricHistory.Count} 點 ({_anWindowMins}m)";

        RenderTrendAreaChart();
        RenderStatusDonutChart();
        RenderHostComparisonChart();
        RenderMapEfficiencyChart();
        RenderTopEarnersChart();
        RenderVitalsHeatmap(force);
    }

    private void RenderTrendAreaChart()
    {
        var cv = ChartTrendCanvas;
        if (cv == null) return;
        cv.Children.Clear();
        _trendPlotPts.Clear();
        _trendHoverVLine = null;
        _trendHoverDot = null;
        if (ChartTrendTip != null) ChartTrendTip.Visibility = Visibility.Collapsed;

        var w = cv.ActualWidth;
        var h = cv.ActualHeight;
        if (w < 80 || h < 60) return;

        var cutoff = DateTime.Now.AddMinutes(-_anWindowMins);
        var pts = _metricHistory.Where(m => m.Time >= cutoff).ToList();
        if (pts.Count == 0 && _metricHistory.Count > 0) pts = _metricHistory.TakeLast(1).ToList();

        var lastNetHrPt = pts.Count > 0 ? pts[^1].GoldNetPerHour : 0;
        var netColor = lastNetHrPt < 0 ? "#FF6B7A" : "#34D399";
        var netFill = lastNetHrPt < 0 ? "#55FF6B7A" : "#5534D399";
        var (title, colorHex, fillHex, getVal, fmtVal) = _anMetricMode switch
        {
            "goldNet" => ("⚖ 全艦隊金幣盈虧趨勢（預估金幣/時）", netColor, netFill, (Func<FleetMetricSample, double>)(p => p.GoldNetPerHour), (Func<double, string>)(v => Fmt.Compact((long)v, signed: true))),
            "exp" => ("✨ 全艦隊 10 分鐘經驗速率趨勢", "#38BDF8", "#5538BDF8", (Func<FleetMetricSample, double>)(p => p.Exp10m), (Func<double, string>)(v => Fmt.Compact((long)v))),
            "kills" => ("⚔ 全艦隊 10 分鐘擊殺速率趨勢", "#C084FC", "#55C084FC", (Func<FleetMetricSample, double>)(p => p.Kills10m), (Func<double, string>)(v => $"{(long)v:N0}隻")),
            "auto" => ("⚡ 全艦隊即時 AUTO 掛機人數趨勢", "#34D399", "#5534D399", (Func<FleetMetricSample, double>)(p => p.Auto), (Func<double, string>)(v => $"{(long)v}支")),
            _ => ("💰 全艦隊預估打幣時薪趨勢（金幣/時）", "#F7C948", "#55F7C948", (Func<FleetMetricSample, double>)(p => p.GoldPerHour), (Func<double, string>)(v => Fmt.Compact((long)v)))
        };
        if (ChartTrendTitle != null)
        {
            ChartTrendTitle.Text = title;
            ChartTrendTitle.Foreground = Fmt.BrushOf(colorHex);
        }

        if (pts.Count == 0)
        {
            AddCanvasText(cv, "等待即時遙測資料串流中…", w / 2 - 70, h / 2 - 8, 12, "#6E89AD");
            return;
        }

        var vals = pts.Select(getVal).ToList();
        var rawMax = vals.Max();
        var rawMin = vals.Min();
        var maxV = _anMetricMode == "goldNet" ? (rawMax > 0 ? rawMax : Math.Max(100, Math.Abs(rawMin) * 0.12)) : Math.Max(1, rawMax);
        var minV = _anMetricMode == "auto" ? 0 : (_anMetricMode == "goldNet" ? (rawMin < 0 ? rawMin * 1.12 : 0) : Math.Min(0, rawMin));
        var yTop = maxV * 1.12;
        var ySpan = Math.Max(1, yTop - minV);
        var avgV = vals.Average();
        if (ChartTrendMeta != null)
            ChartTrendMeta.Text = $"目前 {fmtVal(vals[^1])} ｜ 均值 {fmtVal(avgV)} ｜ 峰值 {fmtVal(rawMax)}";

        double padL = _trendPadL, padT = _trendPadT, padR = _trendPadR, padB = _trendPadB;
        var plotW = Math.Max(20, w - padL - padR);
        var plotH = Math.Max(20, h - padT - padB);

        // Horizontal gridlines & Y ticks
        for (int g = 0; g <= 4; g++)
        {
            var ratio = g / 4.0;
            var y = padT + plotH * (1 - ratio);
            var tickVal = minV + ySpan * ratio;
            cv.Children.Add(new Line
            {
                X1 = padL, X2 = w - padR, Y1 = y, Y2 = y,
                Stroke = Fmt.BrushOf("#1C2333"), StrokeThickness = 1,
                StrokeDashArray = g == 0 ? null : new DoubleCollection { 3, 3 }
            });
            AddCanvasText(cv, fmtVal(tickVal), 4, y - 7, 10, "#7E98BB", width: padL - 8, align: TextAlignment.Right);
        }

        // Zero baseline when spanning negative & positive
        var zeroY = (minV < 0 && yTop > 0) ? (padT + plotH * (1 - (0 - minV) / ySpan)) : (padT + plotH);
        if (minV < 0 && yTop > 0)
        {
            cv.Children.Add(new Line
            {
                X1 = padL, X2 = w - padR, Y1 = zeroY, Y2 = zeroY,
                Stroke = Fmt.BrushOf("#77E2E8F0"), StrokeThickness = 1.2
            });
        }

        // Average baseline dashed line
        var avgY = padT + plotH * (1 - (avgV - minV) / ySpan);
        cv.Children.Add(new Line
        {
            X1 = padL, X2 = w - padR, Y1 = avgY, Y2 = avgY,
            Stroke = Fmt.BrushOf("#66FFFFFF"), StrokeThickness = 1,
            StrokeDashArray = new DoubleCollection { 5, 4 }
        });

        var linePts = new PointCollection();
        var areaPts = new PointCollection { new Point(padL, zeroY) };
        int peakIdx = 0;
        for (int i = 0; i < pts.Count; i++)
        {
            var x = pts.Count == 1 ? padL + plotW : padL + (double)i / (pts.Count - 1) * plotW;
            var y = padT + plotH * (1 - (vals[i] - minV) / ySpan);
            var p = new Point(x, y);
            linePts.Add(p);
            areaPts.Add(p);
            _trendPlotPts.Add((x, y, pts[i], vals[i]));
            if (vals[i] >= vals[peakIdx]) peakIdx = i;
        }
        if (pts.Count == 1)
        {
            linePts.Insert(0, new Point(padL, linePts[0].Y));
            areaPts.Insert(1, new Point(padL, linePts[0].Y));
        }
        areaPts.Add(new Point(linePts[^1].X, zeroY));

        var grad = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(0, 1) };
        grad.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString(fillHex), 0));
        grad.GradientStops.Add(new GradientStop(Color.FromArgb(4, 10, 20, 36), 1));
        cv.Children.Add(new Polygon { Points = areaPts, Fill = grad });

        // Secondary overlay when in "auto" mode: draw Total Online dashed line
        if (_anMetricMode == "auto" && pts.Count >= 2)
        {
            var onPts = new PointCollection();
            var onMax = Math.Max(yTop, pts.Max(p => p.Online) * 1.12);
            for (int i = 0; i < pts.Count; i++)
            {
                var x = padL + (double)i / (pts.Count - 1) * plotW;
                var y = padT + plotH * (1 - pts[i].Online / Math.Max(1, onMax));
                onPts.Add(new Point(x, y));
            }
            cv.Children.Add(new Polyline { Points = onPts, Stroke = Fmt.BrushOf("#703EE0CF"), StrokeThickness = 1.4, StrokeDashArray = new DoubleCollection { 4, 3 } });
        }

        cv.Children.Add(new Polyline
        {
            Points = linePts,
            Stroke = Fmt.BrushOf(colorHex),
            StrokeThickness = 2.2,
            StrokeLineJoin = PenLineJoin.Round
        });

        // Peak marker + current pulsing dot
        var pkPt = _trendPlotPts[peakIdx];
        var pkDot = new Ellipse { Width = 7, Height = 7, Fill = Fmt.BrushOf("#FFFFFF"), Stroke = Fmt.BrushOf(colorHex), StrokeThickness = 2 };
        Canvas.SetLeft(pkDot, pkPt.X - 3.5);
        Canvas.SetTop(pkDot, pkPt.Y - 3.5);
        cv.Children.Add(pkDot);

        var curPt = _trendPlotPts[^1];
        var halo = new Ellipse { Width = 14, Height = 14, Fill = Fmt.BrushOf(fillHex) };
        Canvas.SetLeft(halo, curPt.X - 7);
        Canvas.SetTop(halo, curPt.Y - 7);
        cv.Children.Add(halo);
        var curDot = new Ellipse { Width = 7, Height = 7, Fill = Fmt.BrushOf(colorHex) };
        Canvas.SetLeft(curDot, curPt.X - 3.5);
        Canvas.SetTop(curDot, curPt.Y - 3.5);
        cv.Children.Add(curDot);

        // X-axis time labels (start, mid, end)
        var xIndices = pts.Count >= 3 ? new[] { 0, pts.Count / 2, pts.Count - 1 } : new[] { 0, pts.Count - 1 };
        foreach (var xi in xIndices.Distinct())
        {
            var pt = _trendPlotPts[xi];
            AddCanvasText(cv, pt.Sample.Time.ToString("HH:mm:ss"), Math.Clamp(pt.X - 24, padL, w - padR - 50), padT + plotH + 4, 9.5, "#7B95B8");
        }

        // Reusable hover crosshair elements
        _trendHoverVLine = new Line
        {
            Y1 = padT, Y2 = padT + plotH,
            Stroke = Fmt.BrushOf("#993EE0CF"), StrokeThickness = 1,
            StrokeDashArray = new DoubleCollection { 3, 2 },
            Visibility = Visibility.Collapsed, IsHitTestVisible = false
        };
        _trendHoverDot = new Ellipse
        {
            Width = 9, Height = 9,
            Fill = Fmt.BrushOf("#FFFFFF"), Stroke = Fmt.BrushOf(colorHex), StrokeThickness = 2.5,
            Visibility = Visibility.Collapsed, IsHitTestVisible = false
        };
        cv.Children.Add(_trendHoverVLine);
        cv.Children.Add(_trendHoverDot);
    }

    private void ChartTrendCanvas_MouseMove(object sender, MouseEventArgs e)
    {
        if (_trendPlotPts.Count == 0 || ChartTrendCanvas == null || _trendHoverVLine == null || _trendHoverDot == null || ChartTrendTip == null || ChartTrendTipText == null)
            return;
        var pos = e.GetPosition(ChartTrendCanvas);
        var nearest = _trendPlotPts.MinBy(p => Math.Abs(p.X - pos.X));
        _trendHoverVLine.X1 = _trendHoverVLine.X2 = nearest.X;
        _trendHoverVLine.Visibility = Visibility.Visible;
        Canvas.SetLeft(_trendHoverDot, nearest.X - 4.5);
        Canvas.SetTop(_trendHoverDot, nearest.Y - 4.5);
        _trendHoverDot.Visibility = Visibility.Visible;

        var s = nearest.Sample;
        ChartTrendTipText.Text =
            $"⏱ {s.Time:HH:mm:ss}\n" +
            $"💰 打幣：{Fmt.Compact(s.GoldPerHour)}/時 (10分 +{s.Gold10m:N0})\n" +
            $"⚖ 盈虧：{Fmt.Compact(s.GoldNetPerHour, true)}/時 (10分 {Fmt.Exact(s.GoldNet10m, true)})\n" +
            $"✨ 經驗：+{Fmt.Compact(s.Exp10m)} ｜ ⚔ 擊殺：{s.Kills10m:N0}\n" +
            $"⚡ 在線：{s.Online} ｜ AUTO：{s.Auto} ｜ 💀 死：{s.Dead}";
        var tx = Math.Clamp(nearest.X + 12, 8, Math.Max(8, ChartTrendCanvas.ActualWidth - 215));
        var ty = Math.Clamp(nearest.Y - 38, 6, Math.Max(6, ChartTrendCanvas.ActualHeight - 78));
        ChartTrendTip.Margin = new Thickness(tx, ty, 0, 0);
        ChartTrendTip.Visibility = Visibility.Visible;
    }

    private void ChartTrendCanvas_MouseLeave(object sender, MouseEventArgs e)
    {
        if (_trendHoverVLine != null) _trendHoverVLine.Visibility = Visibility.Collapsed;
        if (_trendHoverDot != null) _trendHoverDot.Visibility = Visibility.Collapsed;
        if (ChartTrendTip != null) ChartTrendTip.Visibility = Visibility.Collapsed;
    }

    private void RenderStatusDonutChart()
    {
        var cv = ChartStatusDonutCanvas;
        var leg = ChartStatusLegendPanel;
        if (cv == null || leg == null) return;
        cv.Children.Clear();
        leg.Children.Clear();

        int nGame = 0, nEd = 0, nPk = 0, nDead = 0, nIdle = 0, nOff = 0;
        foreach (var c in _latestChars)
        {
            if (!c.Online || c.Stale) nOff++;
            else if (c.Dead) nDead++;
            else if (c.PkEnabled) nPk++;
            else if (c.GameAutoOn) nGame++;
            else if (c.EdisonAutoOn) nEd++;
            else nIdle++;
        }
        var total = Math.Max(1, _latestChars.Count);
        var slices = new (string Label, int Count, string Color, string Filter)[]
        {
            ("遊戲 AUTO", nGame, "#3EE0CF", "auto"),
            ("修改器 AUTO", nEd, "#34D399", "auto"),
            ("PK 交戰", nPk, "#FB923C", "pk"),
            ("死亡 / 斷線", nDead + nOff, "#FF5D6C", "alert"),
            ("待命 / 移動", nIdle, "#38BDF8", "all")
        };

        double cx = 77, cy = 77, rOut = 64, rIn = 43;
        // Background track ring
        var track = new Ellipse { Width = rOut * 2, Height = rOut * 2, Stroke = Fmt.BrushOf("#1C2333"), StrokeThickness = rOut - rIn };
        Canvas.SetLeft(track, cx - rOut);
        Canvas.SetTop(track, cy - rOut);
        cv.Children.Add(track);

        double startDeg = -90;
        foreach (var sl in slices)
        {
            if (sl.Count <= 0) continue;
            var sweep = sl.Count * 360.0 / total;
            if (sweep >= 359.9) sweep = 359.5;
            var path = CreateDonutSlice(cx, cy, rOut, rIn, startDeg, startDeg + sweep - 1.5, sl.Color);
            path.Cursor = Cursors.Hand;
            path.ToolTip = $"{sl.Label}：{sl.Count} 支 ({sl.Count * 100.0 / total:F0}%) · 點擊立即篩選";
            var slFilter = sl.Filter;
            path.MouseEnter += (_, _) => path.Opacity = 0.82;
            path.MouseLeave += (_, _) => path.Opacity = 1.0;
            path.MouseLeftButtonUp += (_, _) => ApplyFilterAndJumpOverview(slFilter, null);
            cv.Children.Add(path);
            startDeg += sweep;
        }

        var activePct = (int)Math.Round((nGame + nEd) * 100.0 / total);
        AddCanvasText(cv, $"{activePct}%", cx - 34, cy - 17, 21, "#EEF6FF", bold: true, width: 68, align: TextAlignment.Center);
        AddCanvasText(cv, $"稼動率 ({nGame + nEd}/{_latestChars.Count})", cx - 42, cy + 9, 9.5, "#8DA8CB", width: 84, align: TextAlignment.Center);

        foreach (var sl in slices)
        {
            var pct = (int)Math.Round(sl.Count * 100.0 / total);
            var row = new Border
            {
                Background = Brushes.Transparent,
                CornerRadius = new CornerRadius(5),
                Padding = new Thickness(5, 3, 5, 3),
                Margin = new Thickness(0, 1, 0, 2),
                Cursor = Cursors.Hand,
                ToolTip = $"點擊跳回總覽並篩選「{sl.Label}」"
            };
            var dp = new DockPanel();
            var dot = new Ellipse { Width = 8, Height = 8, Fill = Fmt.BrushOf(sl.Color), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 6, 0) };
            DockPanel.SetDock(dot, Dock.Left);
            var valTxt = new TextBlock { Text = $"{sl.Count} ({pct}%)", FontSize = 11, FontWeight = FontWeights.Bold, Foreground = Fmt.BrushOf("#DCE9FC"), HorizontalAlignment = HorizontalAlignment.Right };
            DockPanel.SetDock(valTxt, Dock.Right);
            var lblTxt = new TextBlock { Text = sl.Label, FontSize = 11, Foreground = Fmt.BrushOf("#A6BEDD"), VerticalAlignment = VerticalAlignment.Center };
            dp.Children.Add(dot);
            dp.Children.Add(valTxt);
            dp.Children.Add(lblTxt);
            row.Child = dp;
            var flt = sl.Filter;
            row.MouseEnter += (_, _) => row.Background = Fmt.BrushOf("#1A2E4C");
            row.MouseLeave += (_, _) => row.Background = Brushes.Transparent;
            row.MouseLeftButtonUp += (_, _) => ApplyFilterAndJumpOverview(flt, null);
            leg.Children.Add(row);
        }
    }

    private void RenderHostComparisonChart()
    {
        var cv = ChartHostBarCanvas;
        if (cv == null) return;
        cv.Children.Clear();
        var w = cv.ActualWidth;
        var h = cv.ActualHeight;
        if (w < 80 || h < 50) return;

        var groups = _latestChars
            .GroupBy(c => string.IsNullOrWhiteSpace(c.RemoteNodeId) ? "local" : ("node:" + c.RemoteNodeId.Trim()))
            .Select(g => new
            {
                HostTag = g.Key,
                Host = g.Key == "local" ? "本機" : (g.Select(x => x.RemoteNodeLabel).FirstOrDefault(s => !string.IsNullOrWhiteSpace(s)) ?? g.Key[5..]),
                Online = g.Count(x => x.Online),
                Total = g.Count(),
                Auto = g.Count(x => x.Online && (x.GameAutoOn || x.EdisonAutoOn)),
                Dead = g.Count(x => x.Online && x.Dead),
                Gph = g.Sum(x => Math.Max(0, x.GoldPerHour)),
                AvgGph = g.Count(x => x.Online) > 0 ? g.Sum(x => Math.Max(0, x.GoldPerHour)) / g.Count(x => x.Online) : 0
            })
            .OrderByDescending(x => x.Gph)
            .ThenByDescending(x => x.Online)
            .Take(6)
            .ToList();

        if (groups.Count == 0)
        {
            AddCanvasText(cv, "尚無連線主機資料", 12, h / 2 - 8, 11.5, "#6E89AD");
            return;
        }

        var maxGph = Math.Max(1, groups.Max(x => x.Gph));
        var rowH = Math.Min(42, (h - 6) / Math.Max(1, groups.Count));
        var palette = new[] { "#3EE0CF", "#38BDF8", "#A78BFA", "#F7C948", "#34D399", "#FB923C" };

        for (int i = 0; i < groups.Count; i++)
        {
            var g = groups[i];
            var y = i * rowH + 2;
            var col = palette[i % palette.Length];
            var barW = Math.Max(6, (w - 16) * (g.Gph > 0 ? (double)g.Gph / maxGph : (double)g.Online / Math.Max(1, groups.Max(x => x.Online)) * 0.35));

            var hostHdr = $"{g.Host}  ({g.Online}/{g.Total}在線 · AUTO {g.Auto}{(g.Dead > 0 ? $" · 💀{g.Dead}" : "")})";
            AddCanvasText(cv, hostHdr, 2, y, 10.5, "#DCE9FC", bold: true);
            AddCanvasText(cv, $"{Fmt.Compact(g.Gph)}/時 (均{Fmt.Compact(g.AvgGph)})", w - 148, y, 10.5, "#F7C948", bold: true, width: 146, align: TextAlignment.Right);

            var track = new Border { Width = Math.Max(10, w - 4), Height = 11, Background = Fmt.BrushOf("#161C29"), CornerRadius = new CornerRadius(5) };
            Canvas.SetLeft(track, 2);
            Canvas.SetTop(track, y + 16);
            cv.Children.Add(track);

            var fill = new Border
            {
                Width = Math.Min(w - 4, barW),
                Height = 11,
                CornerRadius = new CornerRadius(5),
                Cursor = Cursors.Hand,
                Background = new LinearGradientBrush(
                    (Color)ColorConverter.ConvertFromString(col),
                    (Color)ColorConverter.ConvertFromString("#2563EB"),
                    0),
                ToolTip = $"點擊篩選「{g.Host}」主機角色"
            };
            var hostTag = g.HostTag;
            var hostLbl = g.Host;
            fill.MouseEnter += (_, _) => fill.Opacity = 0.85;
            fill.MouseLeave += (_, _) => fill.Opacity = 1.0;
            fill.MouseLeftButtonUp += (_, _) => ApplyFilterAndJumpOverview("all", hostTag, hostLbl);
            Canvas.SetLeft(fill, 2);
            Canvas.SetTop(fill, y + 16);
            cv.Children.Add(fill);
        }
    }

    private void RenderMapEfficiencyChart()
    {
        var cv = ChartMapBarCanvas;
        if (cv == null) return;
        cv.Children.Clear();
        var w = cv.ActualWidth;
        var h = cv.ActualHeight;
        if (w < 80 || h < 50) return;

        var maps = _latestChars
            .Where(c => c.Online && c.InWorld)
            .GroupBy(c => string.IsNullOrWhiteSpace(c.MapName) ? (c.MapId.HasValue ? $"地圖 {c.MapId}" : "未知地點") : c.MapName.Trim())
            .Select(g => new
            {
                Map = g.Key,
                Count = g.Count(),
                Gph = g.Sum(x => Math.Max(0, x.GoldPerHour)),
                AvgGph = g.Sum(x => Math.Max(0, x.GoldPerHour)) / Math.Max(1, g.Count())
            })
            .OrderByDescending(x => x.Gph)
            .ThenByDescending(x => x.Count)
            .Take(6)
            .ToList();

        if (maps.Count == 0)
        {
            AddCanvasText(cv, "尚無世界內角色地圖資料", 12, h / 2 - 8, 11.5, "#6E89AD");
            return;
        }

        var bestAvgMap = maps.Where(m => m.Gph > 0).OrderByDescending(m => m.AvgGph).FirstOrDefault()?.Map;
        var maxMetric = Math.Max(1, maps.Max(m => m.Gph > 0 ? m.Gph : m.Count));
        var useCount = maps.All(m => m.Gph == 0);
        if (ChartMapSubText != null)
            ChartMapSubText.Text = useCount ? "依駐紮人數排序" : "依總時薪排序 (👑最賺均薪)";

        var rowH = Math.Min(34, (h - 4) / Math.Max(1, maps.Count));
        for (int i = 0; i < maps.Count; i++)
        {
            var m = maps[i];
            var y = i * rowH + 1;
            var isBest = !useCount && m.Map == bestAvgMap;
            var ratio = useCount ? (double)m.Count / maxMetric : (double)m.Gph / maxMetric;
            var barW = Math.Max(8, (w - 8) * ratio);

            AddCanvasText(cv, $"{(isBest ? "👑 " : "")}{m.Map} · {m.Count}人", 2, y, 10.5, isBest ? "#FDE68A" : "#DCE9FC", bold: isBest);
            var rTxt = useCount ? $"{m.Count} 支" : $"{Fmt.Compact(m.Gph)}/時 (均{Fmt.Compact(m.AvgGph)})";
            AddCanvasText(cv, rTxt, w - 146, y, 10, "#6EE7B7", bold: true, width: 144, align: TextAlignment.Right);

            var track = new Border { Width = Math.Max(10, w - 4), Height = 9, Background = Fmt.BrushOf("#161C29"), CornerRadius = new CornerRadius(4.5) };
            Canvas.SetLeft(track, 2);
            Canvas.SetTop(track, y + 15);
            cv.Children.Add(track);

            var bar = new Border
            {
                Width = Math.Min(w - 4, barW),
                Height = 9,
                CornerRadius = new CornerRadius(4.5),
                Background = new LinearGradientBrush(
                    (Color)ColorConverter.ConvertFromString(isBest ? "#F7C948" : "#34D399"),
                    (Color)ColorConverter.ConvertFromString(isBest ? "#F59E0B" : "#0EA5E9"),
                    0)
            };
            Canvas.SetLeft(bar, 2);
            Canvas.SetTop(bar, y + 15);
            cv.Children.Add(bar);
        }
    }

    private void RenderTopEarnersChart()
    {
        var cv = ChartTopEarnersCanvas;
        if (cv == null) return;
        cv.Children.Clear();
        var w = cv.ActualWidth;
        var h = cv.ActualHeight;
        if (w < 80 || h < 50) return;

        var top = _latestChars
            .Where(c => c.Online)
            .OrderByDescending(c => c.GoldPerHour)
            .ThenByDescending(c => c.Gold10m)
            .ThenByDescending(c => c.Exp10m)
            .Take(7)
            .ToList();

        if (top.Count == 0)
        {
            AddCanvasText(cv, "尚無在線角色資料", 12, h / 2 - 8, 11.5, "#6E89AD");
            return;
        }

        var maxG = Math.Max(1, top.Max(c => c.GoldPerHour));
        var rowH = Math.Min(28, (h - 2) / Math.Max(1, top.Count));
        for (int i = 0; i < top.Count; i++)
        {
            var c = top[i];
            var y = i * rowH + 1;
            var nm = StripHostPrefix(c.CharName);
            if (nm.Length > 11) nm = nm[..11] + "…";
            var clsHex = ClassColorHex(c.ClassName);
            var ratio = c.GoldPerHour > 0 ? (double)c.GoldPerHour / maxG : 0.04;
            var barMax = Math.Max(20, w - 165);

            AddCanvasText(cv, $"{i + 1}. {nm}", 2, y + 2, 10.5, i == 0 ? "#FDE68A" : "#DCE9FC", bold: i < 3, width: 96);

            var track = new Border { Width = barMax, Height = 10, Background = Fmt.BrushOf("#161C29"), CornerRadius = new CornerRadius(5) };
            Canvas.SetLeft(track, 98);
            Canvas.SetTop(track, y + 5);
            cv.Children.Add(track);

            var bar = new Border
            {
                Width = Math.Max(4, barMax * ratio),
                Height = 10,
                CornerRadius = new CornerRadius(5),
                Cursor = Cursors.Hand,
                Background = Fmt.BrushOf(clsHex),
                ToolTip = $"{c.CharName} ({c.ClassName}) · 10分 +{c.Gold10m:N0} · {Fmt.Compact(c.GoldPerHour)}/時 · 點擊定位"
            };
            var captured = c;
            bar.MouseLeftButtonUp += (_, _) => JumpAndLocateCharacter(captured);
            Canvas.SetLeft(bar, 98);
            Canvas.SetTop(bar, y + 5);
            cv.Children.Add(bar);

            AddCanvasText(cv, $"{Fmt.Compact(c.GoldPerHour)}/h", w - 64, y + 2, 10, "#F7C948", bold: true, width: 62, align: TextAlignment.Right);
        }
    }

    private void RenderVitalsHeatmap(bool force = false)
    {
        var panel = ChartVitalsHeatmapPanel;
        if (panel == null) return;

        var ordered = _latestChars
            .OrderByDescending(c => c.Dead ? 3 : (!c.Online || c.Stale ? 2 : (c.PkEnabled ? 1 : 0)))
            .ThenBy(c => c.HpPct ?? 100)
            .ToList();

        var sig = _anHeatMode + "|" + string.Join(";", ordered.Select(c =>
            $"{KeyOf(c)}:{(c.Online ? 1 : 0)}{(c.Dead ? 1 : 0)}{(c.PkEnabled ? 1 : 0)}{(c.GameAutoOn || c.EdisonAutoOn ? 1 : 0)}:{c.HpPct}:{c.MpPct}:{(int)Math.Round(c.WeightPct ?? 0)}:{c.BagPct}:{c.AiBrief?.Pot}:{c.AiBrief?.Tp}"));
        if (!force && string.Equals(sig, _lastHeatmapSig, StringComparison.Ordinal))
            return;
        _lastHeatmapSig = sig;
        panel.Children.Clear();

        if (ChartHeatmapTitle != null)
        {
            ChartHeatmapTitle.Text = _anHeatMode switch
            {
                "bag" => "🎒 全艦隊負重與背包容量熱力矩陣",
                "supply" => "🧪 全艦隊藥水與瞬卷庫存熱力矩陣",
                _ => "❤️ 全艦隊 HP / MP 生存健康熱力矩陣"
            };
        }

        foreach (var c in ordered)
        {
            string bgHex, brdHex, valText, subText;
            double bar1Pct, bar2Pct;
            string bar1Hex, bar2Hex;

            if (!c.Online || c.Stale)
            {
                bgHex = "#1A1E2B"; brdHex = "#3D4B66"; valText = "離線"; subText = "無心跳";
                bar1Pct = 0; bar2Pct = 0; bar1Hex = "#64748B"; bar2Hex = "#64748B";
            }
            else if (c.Dead)
            {
                bgHex = "#3A131F"; brdHex = "#FF5D6C"; valText = "💀 死亡"; subText = c.MapName;
                bar1Pct = 0; bar2Pct = 0; bar1Hex = "#FF5D6C"; bar2Hex = "#FF5D6C";
            }
            else if (_anHeatMode == "bag")
            {
                var wt = Math.Round(c.WeightPct ?? 0);
                var bg = c.BagPct ?? 0;
                var severe = wt >= 82 || bg >= 92 || c.WeightWarn == "over" || c.WeightWarn == "no-attack";
                var warn = !severe && (wt >= 68 || bg >= 80);
                bgHex = severe ? "#241016" : (warn ? "#1E170D" : "#0D1816");
                brdHex = severe ? "#F43F5E" : (warn ? "#F59E0B" : "#1F5948");
                valText = $"重 {wt:0}%";
                subText = $"包 {bg}%";
                bar1Pct = Math.Clamp(wt, 0, 100); bar2Pct = Math.Clamp(bg, 0, 100);
                bar1Hex = severe ? "#FF5D6C" : (warn ? "#F7C948" : "#34D399");
                bar2Hex = bg >= 85 ? "#FB923C" : "#38BDF8";
            }
            else if (_anHeatMode == "supply")
            {
                var pot = c.AiBrief?.Pot ?? -1;
                var tp = c.AiBrief?.Tp ?? -1;
                var severe = (pot >= 0 && pot < 35) || (tp >= 0 && tp < 10);
                var warn = !severe && ((pot >= 0 && pot < 90) || (tp >= 0 && tp < 25));
                bgHex = severe ? "#241016" : (warn ? "#1E170D" : "#0D1620");
                brdHex = severe ? "#F43F5E" : (warn ? "#F59E0B" : "#224B70");
                valText = pot >= 0 ? $"紅 {pot}" : "待回報";
                subText = tp >= 0 ? $"瞬 {tp}" : "—";
                bar1Pct = pot >= 0 ? Math.Clamp(pot * 100.0 / 200.0, 0, 100) : 0;
                bar2Pct = tp >= 0 ? Math.Clamp(tp * 100.0 / 60.0, 0, 100) : 0;
                bar1Hex = severe ? "#FF5D6C" : (warn ? "#F7C948" : "#34D399");
                bar2Hex = "#60B8FF";
            }
            else
            {
                var hp = c.HpPct ?? 100;
                var mp = c.MpPct ?? 100;
                var severe = hp < 40 || c.PkEnabled;
                var warn = !severe && hp < 70;
                bgHex = severe ? "#241016" : (warn ? "#1E170D" : "#0D1815");
                brdHex = severe ? "#F43F5E" : (warn ? "#F59E0B" : "#1E5B4C");
                valText = $"HP {hp}%";
                subText = $"MP {mp}%";
                bar1Pct = Math.Clamp(hp, 0, 100); bar2Pct = Math.Clamp(mp, 0, 100);
                bar1Hex = severe ? "#FF5D6C" : (warn ? "#F7C948" : "#34D399");
                bar2Hex = "#38BDF8";
            }

            var shortNm = StripHostPrefix(c.CharName);
            if (shortNm.Length > 8) shortNm = shortNm[..8] + "…";
            var tile = new Border
            {
                Width = 118,
                Background = Fmt.BrushOf(bgHex),
                BorderBrush = Fmt.BrushOf(brdHex),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(7),
                Padding = new Thickness(7, 5, 7, 5),
                Margin = new Thickness(0, 0, 6, 6),
                Cursor = Cursors.Hand,
                ToolTip = $"{c.CharName} ({c.ClassName} Lv.{c.Level})\n主機：{c.RemoteNodeLabel} · {c.MapName}\nHP {c.HpPct ?? 0}% / MP {c.MpPct ?? 0}% · 負重 {Math.Round(c.WeightPct ?? 0)}% · 背包 {c.BagPct ?? 0}%\n左鍵定位角色 · 右鍵開啟 360° 轉盤"
            };
            var sp = new StackPanel();
            var topDp = new DockPanel();
            var nmTb = new TextBlock { Text = shortNm, FontSize = 11, FontWeight = FontWeights.Bold, Foreground = Fmt.BrushOf("#EEF6FF"), TextTrimming = TextTrimming.CharacterEllipsis };
            var autoDot = new Ellipse
            {
                Width = 7, Height = 7,
                Fill = Fmt.BrushOf(c.Dead ? "#FF5D6C" : (c.GameAutoOn || c.EdisonAutoOn ? "#3EE0CF" : "#64748B")),
                VerticalAlignment = VerticalAlignment.Center
            };
            DockPanel.SetDock(autoDot, Dock.Right);
            topDp.Children.Add(autoDot);
            topDp.Children.Add(nmTb);
            sp.Children.Add(topDp);

            var midDp = new DockPanel { Margin = new Thickness(0, 2, 0, 3) };
            var v1 = new TextBlock { Text = valText, FontSize = 10, FontWeight = FontWeights.Bold, Foreground = Fmt.BrushOf(bar1Hex) };
            var v2 = new TextBlock { Text = subText, FontSize = 9.5, Foreground = Fmt.BrushOf("#93AED1"), HorizontalAlignment = HorizontalAlignment.Right };
            DockPanel.SetDock(v2, Dock.Right);
            midDp.Children.Add(v2);
            midDp.Children.Add(v1);
            sp.Children.Add(midDp);

            sp.Children.Add(new ProgressBar { Minimum = 0, Maximum = 100, Value = bar1Pct, Height = 3.5, Background = Fmt.BrushOf("#171E2C"), BorderThickness = new Thickness(0), Foreground = Fmt.BrushOf(bar1Hex), Margin = new Thickness(0, 0, 0, 2) });
            sp.Children.Add(new ProgressBar { Minimum = 0, Maximum = 100, Value = bar2Pct, Height = 3, Background = Fmt.BrushOf("#171E2C"), BorderThickness = new Thickness(0), Foreground = Fmt.BrushOf(bar2Hex) });

            tile.Child = sp;
            var captured = c;
            tile.MouseLeftButtonUp += (_, _) => JumpAndLocateCharacter(captured);
            tile.MouseRightButtonUp += (s2, ev) =>
            {
                ev.Handled = true;
                OpenRadialWheel(ev.GetPosition(this), captured);
            };
            panel.Children.Add(tile);
        }
    }

    // =========================================================================
    // 3. Profit Tab Embedded Top-12 Visual Bar Chart
    // =========================================================================
    private void RenderProfitMiniBarChart()
    {
        var cv = ProfitBarChartCanvas;
        if (cv == null) return;
        cv.Children.Clear();
        var w = cv.ActualWidth;
        var h = cv.ActualHeight;
        if (w < 120 || h < 50) return;

        var top = _latestChars
            .Where(c => c.Online)
            .OrderByDescending(c => c.Gold10m)
            .ThenByDescending(c => c.GoldPerHour)
            .Take(12)
            .ToList();
        if (top.Count == 0)
        {
            AddCanvasText(cv, "尚無在線打幣排行資料", 12, h / 2 - 8, 11.5, "#6E89AD");
            return;
        }
        var maxV = Math.Max(1, top.Max(c => c.Gold10m > 0 ? c.Gold10m : c.GoldPerHour));
        var useHour = top.All(c => c.Gold10m == 0);
        var slotW = Math.Max(46, (w - 16) / top.Count);
        var barW = Math.Clamp(slotW - 14, 16, 48);
        var maxBarH = Math.Max(20, h - 38);

        for (int i = 0; i < top.Count; i++)
        {
            var c = top[i];
            var v = useHour ? c.GoldPerHour : c.Gold10m;
            var bh = Math.Max(4, maxBarH * ((double)v / maxV));
            var x = 8 + i * slotW + (slotW - barW) / 2;
            var y = h - 18 - bh;

            var bar = new Border
            {
                Width = barW,
                Height = bh,
                CornerRadius = new CornerRadius(4, 4, 1, 1),
                Cursor = Cursors.Hand,
                Background = new LinearGradientBrush(
                    (Color)ColorConverter.ConvertFromString(i == 0 ? "#FDE047" : (i < 3 ? "#F59E0B" : "#38BDF8")),
                    (Color)ColorConverter.ConvertFromString(i < 3 ? "#B45309" : "#1D4ED8"),
                    90),
                ToolTip = $"{c.CharName} · 10分 +{c.Gold10m:N0} · 時薪 {Fmt.Compact(c.GoldPerHour)}/h · 10分經驗 +{Fmt.Compact(c.Exp10m)}"
            };
            var captured = c;
            bar.MouseLeftButtonUp += (_, _) => JumpAndLocateCharacter(captured);
            Canvas.SetLeft(bar, x);
            Canvas.SetTop(bar, y);
            cv.Children.Add(bar);

            AddCanvasText(cv, Fmt.Compact(v), x - 12, Math.Max(0, y - 14), 9.5, i < 3 ? "#FDE68A" : "#93C5FD", bold: i < 3, width: barW + 24, align: TextAlignment.Center);
            var nm = StripHostPrefix(c.CharName);
            if (nm.Length > 5) nm = nm[..5];
            AddCanvasText(cv, nm, x - 12, h - 15, 9.5, "#B6CBE6", width: barW + 24, align: TextAlignment.Center);
        }
    }

    // =========================================================================
    // Helper Geometry & Interactive Jump Utilities
    // =========================================================================
    private void ApplyFilterAndJumpOverview(string filterKind, string? hostTag, string? hostLabel = null)
    {
        if (OverviewTabItem != null) MainTabs.SelectedItem = OverviewTabItem;
        if (filterKind == "auto" && FilterAuto != null) FilterAuto.IsChecked = true;
        else if (filterKind == "pk" && FilterPk != null) FilterPk.IsChecked = true;
        else if (filterKind == "alert" && FilterAlert != null) FilterAlert.IsChecked = true;
        else if (FilterAll != null) FilterAll.IsChecked = true;

        if (!string.IsNullOrWhiteSpace(hostTag))
        {
            _hostFilterTag = hostTag;
            SyncHostFilterCombo();
            if (HostFilterCombo != null)
            {
                _hostFilterUpdating = true;
                try
                {
                    foreach (var it in HostFilterCombo.Items)
                    {
                        if (it is ComboBoxItem cbi && string.Equals(cbi.Tag as string, hostTag, StringComparison.Ordinal))
                        {
                            HostFilterCombo.SelectedItem = cbi;
                            break;
                        }
                    }
                }
                finally { _hostFilterUpdating = false; }
            }
            if (SearchBox != null) SearchBox.Text = "";
            ShowToast($"🛰 已篩選主機：{hostLabel ?? hostTag}", 3.0);
        }
        RefreshGridView();
    }

    private void JumpAndLocateCharacter(CharacterTelemetry c)
    {
        if (OverviewTabItem != null) MainTabs.SelectedItem = OverviewTabItem;
        if (FilterAll != null) FilterAll.IsChecked = true;
        if (SearchBox != null) SearchBox.Text = "";
        RefreshGridView();
        var key = KeyOf(c);
        _selectedKey = key;
        if (_rowByKey.TryGetValue(key, out var vm))
        {
            CharGrid.SelectedItem = vm;
            CharGrid.ScrollIntoView(vm);
        }
        ShowToast($"🎯 已定位角色：{c.CharName}（{c.MapName}）", 3.0);
    }

    private static string StripHostPrefix(string? raw)
    {
        var s = (raw ?? "").Trim();
        if (s.StartsWith("[☁", StringComparison.Ordinal))
        {
            var end = s.IndexOf(']');
            if (end > 0 && end + 1 < s.Length) s = s[(end + 1)..].Trim();
        }
        return s.StartsWith("🔑", StringComparison.Ordinal) ? s[1..].Trim() : s;
    }

    private static string ClassColorHex(string? cls)
    {
        var s = cls ?? "";
        if (s.Contains("黑妖") || s.Contains("黑暗")) return "#F43F5E";
        if (s.Contains("妖")) return "#34D399";
        if (s.Contains("法")) return "#A78BFA";
        if (s.Contains("騎")) return "#38BDF8";
        if (s.Contains("王")) return "#F7C948";
        return "#3EE0CF";
    }

    private static System.Windows.Shapes.Path CreateDonutSlice(double cx, double cy, double rOut, double rIn, double startDeg, double endDeg, string fillHex)
    {
        if (endDeg <= startDeg) endDeg = startDeg + 0.5;
        double rad1 = startDeg * Math.PI / 180.0;
        double rad2 = endDeg * Math.PI / 180.0;
        var large = (endDeg - startDeg) > 180.0;

        var p1 = new Point(cx + rOut * Math.Cos(rad1), cy + rOut * Math.Sin(rad1));
        var p2 = new Point(cx + rOut * Math.Cos(rad2), cy + rOut * Math.Sin(rad2));
        var p3 = new Point(cx + rIn * Math.Cos(rad2), cy + rIn * Math.Sin(rad2));
        var p4 = new Point(cx + rIn * Math.Cos(rad1), cy + rIn * Math.Sin(rad1));

        var fig = new PathFigure { StartPoint = p1, IsClosed = true };
        fig.Segments.Add(new ArcSegment(p2, new Size(rOut, rOut), 0, large, SweepDirection.Clockwise, true));
        fig.Segments.Add(new LineSegment(p3, true));
        fig.Segments.Add(new ArcSegment(p4, new Size(rIn, rIn), 0, large, SweepDirection.Counterclockwise, true));

        var geom = new PathGeometry();
        geom.Figures.Add(fig);
        return new System.Windows.Shapes.Path { Data = geom, Fill = Fmt.BrushOf(fillHex) };
    }

    private static void AddCanvasText(Canvas cv, string text, double left, double top, double fontSize, string fgHex, bool bold = false, double width = double.NaN, TextAlignment align = TextAlignment.Left)
    {
        var tb = new TextBlock
        {
            Text = text,
            FontSize = fontSize,
            Foreground = Fmt.BrushOf(fgHex),
            FontWeight = bold ? FontWeights.Bold : FontWeights.Normal,
            TextAlignment = align,
            TextTrimming = TextTrimming.CharacterEllipsis,
            IsHitTestVisible = false
        };
        if (!double.IsNaN(width)) tb.Width = width;
        Canvas.SetLeft(tb, left);
        Canvas.SetTop(tb, top);
        cv.Children.Add(tb);
    }
}

internal static class MonitorSummaryExt
{
    public static long Exp10mOrDefault(this MonitorSummary s, long val) => val;
}
