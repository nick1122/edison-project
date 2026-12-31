using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shapes;

namespace EdisonMonitor;

public sealed class SpotCoordEditResult
{
    public bool Accepted { get; init; }
    public bool DispatchAfter { get; init; }
    public int? MapId { get; init; }
    public int? X { get; init; }
    public int? Y { get; init; }
    public int SpreadRadius { get; init; }
    public bool ClearXY => !X.HasValue || !Y.HasValue;
}

public partial class SpotCoordEditorWindow : Window
{
    private sealed class LiveCharChoice
    {
        public CharacterTelemetry Char { get; init; } = new();
        public string Display { get; init; } = "";
        public override string ToString() => Display;
    }

    private readonly List<CharacterTelemetry> _liveChars;
    private readonly int _arriveRadius;
    private readonly int _driftRadius;
    private readonly Stack<(int? MapId, int? X, int? Y)> _undoStack = new();
    private int _viewCenterX;
    private int _viewCenterY;
    private bool _hydrating;
    private bool _dragging;

    public SpotCoordEditResult Result { get; private set; } = new() { Accepted = false };

    public SpotCoordEditorWindow(
        string title,
        int? mapId,
        int? x,
        int? y,
        List<CharacterTelemetry> liveChars,
        int patrolRadius = 16,
        int arriveRadius = 2,
        int driftRadius = 28,
        int spreadRadius = 2,
        bool showApplyGoButton = false)
    {
        InitializeComponent();
        _liveChars = liveChars ?? new List<CharacterTelemetry>();
        _arriveRadius = Math.Clamp(arriveRadius, 1, 20);
        _driftRadius = Math.Clamp(driftRadius, 6, 150);

        if (!string.IsNullOrWhiteSpace(title))
            HeaderTitleText.Text = $"🎯 座標編輯器 — {title}";
        ApplyGoBtn.Visibility = showApplyGoButton ? Visibility.Visible : Visibility.Collapsed;

        _hydrating = true;
        MapIdBox.Text = mapId?.ToString() ?? "";
        XBox.Text = x?.ToString() ?? "";
        YBox.Text = y?.ToString() ?? "";
        PatrolBox.Text = Math.Clamp(patrolRadius, 0, 60).ToString();
        SelectComboTag(SpreadPreviewCombo, Math.Clamp(spreadRadius, 0, 4).ToString());

        var choices = _liveChars
            .Where(c => c.InWorld && c.MapId.HasValue && c.X.HasValue && c.Y.HasValue)
            .OrderByDescending(c => mapId.HasValue && c.MapId == mapId)
            .ThenBy(c => Fmt.CleanCharName(c.CharName), StringComparer.OrdinalIgnoreCase)
            .Select(c => new LiveCharChoice
            {
                Char = c,
                Display = $"{Fmt.CleanCharName(c.CharName)} [圖{c.MapId} ({c.X},{c.Y})]"
            }).ToList();
        CharPickCombo.ItemsSource = choices;
        if (choices.Count > 0) CharPickCombo.SelectedIndex = 0;

        if (x.HasValue && y.HasValue)
        {
            _viewCenterX = x.Value;
            _viewCenterY = y.Value;
        }
        else
        {
            var same = _liveChars.FirstOrDefault(c => c.InWorld && mapId.HasValue && c.MapId == mapId && c.X.HasValue && c.Y.HasValue);
            _viewCenterX = same?.X ?? 32800;
            _viewCenterY = same?.Y ?? 32800;
        }
        _hydrating = false;

        Loaded += (_, _) => RenderRadar();
    }

    private static void SelectComboTag(ComboBox cb, string tag)
    {
        foreach (var item in cb.Items)
        {
            if (item is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), tag, StringComparison.Ordinal))
            {
                cb.SelectedItem = cbi;
                return;
            }
        }
    }

    private static int GetComboInt(ComboBox cb, int fallback) =>
        int.TryParse((cb?.SelectedItem as ComboBoxItem)?.Tag?.ToString(), out var v) ? v : fallback;

    private (int? MapId, int? X, int? Y) ReadCurrentCoords()
    {
        int? m = int.TryParse((MapIdBox?.Text ?? "").Trim(), out var mv) && mv >= 0 ? mv : null;
        int? x = int.TryParse((XBox?.Text ?? "").Trim(), out var xv) && xv > 0 ? xv : null;
        int? y = int.TryParse((YBox?.Text ?? "").Trim(), out var yv) && yv > 0 ? yv : null;
        return (m, x, y);
    }

    private void PushUndo()
    {
        var cur = ReadCurrentCoords();
        if (_undoStack.Count > 0 && _undoStack.Peek() == cur) return;
        _undoStack.Push(cur);
    }

    private void SetCoords(int? mapId, int? x, int? y, bool recenter = false, bool recordUndo = true)
    {
        if (recordUndo) PushUndo();
        _hydrating = true;
        if (mapId.HasValue) MapIdBox.Text = mapId.Value.ToString();
        XBox.Text = x?.ToString() ?? "";
        YBox.Text = y?.ToString() ?? "";
        _hydrating = false;
        if (recenter && x.HasValue && y.HasValue)
        {
            _viewCenterX = x.Value;
            _viewCenterY = y.Value;
        }
        RenderRadar();
    }

    private static List<(int Dx, int Dy)> ComputePreviewOffsets(int count, int radius)
    {
        var list = new List<(int, int)>();
        if (count <= 1 || radius <= 0) { list.Add((0, 0)); return list; }
        list.Add((0, 0));
        var ring = new List<(int, int)>();
        for (int r = 1; r <= radius; r++)
        {
            for (int dx = -r; dx <= r; dx++)
            {
                for (int dy = -r; dy <= r; dy++)
                {
                    if (Math.Max(Math.Abs(dx), Math.Abs(dy)) == r) ring.Add((dx, dy));
                }
            }
        }
        for (int i = 1; i < count && i - 1 < ring.Count; i++)
        {
            var idx = (int)Math.Floor((i - 1) * (ring.Count / (double)Math.Max(1, count - 1))) % ring.Count;
            list.Add(ring[idx]);
        }
        return list;
    }

    private void RenderRadar()
    {
        if (RadarCanvas == null) return;
        RadarCanvas.Children.Clear();
        var w = RadarCanvas.ActualWidth;
        var h = RadarCanvas.ActualHeight;
        if (w < 60 || h < 60) return;

        var (mapId, tx, ty) = ReadCurrentCoords();
        var halfSpan = GetComboInt(ZoomCombo, 30);
        var scale = Math.Min(w, h) / (halfSpan * 2.0);
        var cxPx = w / 2.0;
        var cyPx = h / 2.0;

        double ToPxX(double gx) => cxPx + (gx - _viewCenterX) * scale;
        double ToPxY(double gy) => cyPx + (gy - _viewCenterY) * scale;

        // Grid lines every 5 or 10 tiles
        int gridStep = halfSpan <= 20 ? 2 : (halfSpan <= 35 ? 5 : 10);
        int startX = ((_viewCenterX - halfSpan) / gridStep) * gridStep;
        int endX = _viewCenterX + halfSpan;
        int startY = ((_viewCenterY - halfSpan) / gridStep) * gridStep;
        int endY = _viewCenterY + halfSpan;
        var gridBrush = Fmt.BrushOf("#112233");
        var axisBrush = Fmt.BrushOf("#1E3A54");

        for (int gx = startX; gx <= endX; gx += gridStep)
        {
            var px = ToPxX(gx);
            if (px < 0 || px > w) continue;
            RadarCanvas.Children.Add(new Line { X1 = px, Y1 = 0, X2 = px, Y2 = h, Stroke = gx == _viewCenterX ? axisBrush : gridBrush, StrokeThickness = gx == _viewCenterX ? 1.2 : 0.7 });
            if (gx % (gridStep * 2) == 0)
            {
                var lbl = new TextBlock { Text = gx.ToString(), Foreground = Fmt.BrushOf("#4D6580"), FontSize = 9 };
                Canvas.SetLeft(lbl, px + 2); Canvas.SetTop(lbl, 2);
                RadarCanvas.Children.Add(lbl);
            }
        }
        for (int gy = startY; gy <= endY; gy += gridStep)
        {
            var py = ToPxY(gy);
            if (py < 0 || py > h) continue;
            RadarCanvas.Children.Add(new Line { X1 = 0, Y1 = py, X2 = w, Y2 = py, Stroke = gy == _viewCenterY ? axisBrush : gridBrush, StrokeThickness = gy == _viewCenterY ? 1.2 : 0.7 });
            if (gy % (gridStep * 2) == 0)
            {
                var lbl = new TextBlock { Text = gy.ToString(), Foreground = Fmt.BrushOf("#4D6580"), FontSize = 9 };
                Canvas.SetLeft(lbl, 3); Canvas.SetTop(lbl, py + 1);
                RadarCanvas.Children.Add(lbl);
            }
        }

        // Same-map online characters
        var sameMapChars = _liveChars.Where(c => c.InWorld && mapId.HasValue && c.MapId == mapId && c.X.HasValue && c.Y.HasValue).ToList();
        SameMapCharsInfo.Text = mapId.HasValue
            ? $"同圖（圖{mapId}）在線角色：{sameMapChars.Count} 隻" + (sameMapChars.Count > 0 ? "（雷達上綠色圓點）" : "")
            : "尚未指定地圖 ID";

        // Rings around target coordinate
        if (tx.HasValue && ty.HasValue)
        {
            var ptx = ToPxX(tx.Value);
            var pty = ToPxY(ty.Value);
            int patrol = int.TryParse((PatrolBox?.Text ?? "").Trim(), out var pr) ? Math.Clamp(pr, 0, 60) : 16;

            void DrawRing(int rad, string strokeHex, double dash)
            {
                if (rad <= 0) return;
                var rPx = rad * scale;
                var el = new Ellipse
                {
                    Width = rPx * 2,
                    Height = rPx * 2,
                    Stroke = Fmt.BrushOf(strokeHex),
                    StrokeThickness = 1.1,
                    StrokeDashArray = new DoubleCollection { dash, dash }
                };
                Canvas.SetLeft(el, ptx - rPx);
                Canvas.SetTop(el, pty - rPx);
                RadarCanvas.Children.Add(el);
            }

            DrawRing(_driftRadius, "#60A5FA", 4);
            DrawRing(patrol, "#38BDF8", 3);
            DrawRing(_arriveRadius, "#34D399", 2);

            // Spread preview dots
            int spRad = GetComboInt(SpreadPreviewCombo, 2);
            int spCnt = GetComboInt(SpreadCountCombo, 4);
            var offsets = ComputePreviewOffsets(spCnt, spRad);
            for (int i = 1; i < offsets.Count; i++)
            {
                var sx = ToPxX(tx.Value + offsets[i].Dx);
                var sy = ToPxY(ty.Value + offsets[i].Dy);
                var dot = new Ellipse { Width = 8, Height = 8, Fill = Fmt.BrushOf("#FDE68A"), Opacity = 0.85 };
                Canvas.SetLeft(dot, sx - 4); Canvas.SetTop(dot, sy - 4);
                RadarCanvas.Children.Add(dot);
            }

            // Target crosshair & anchor dot
            RadarCanvas.Children.Add(new Line { X1 = ptx - 12, Y1 = pty, X2 = ptx + 12, Y2 = pty, Stroke = Fmt.BrushOf("#3EE0CF"), StrokeThickness = 1.5 });
            RadarCanvas.Children.Add(new Line { X1 = ptx, Y1 = pty - 12, X2 = ptx, Y2 = pty + 12, Stroke = Fmt.BrushOf("#3EE0CF"), StrokeThickness = 1.5 });
            var anchor = new Ellipse { Width = 11, Height = 11, Fill = Fmt.BrushOf("#3EE0CF"), Stroke = Brushes.White, StrokeThickness = 1.5 };
            Canvas.SetLeft(anchor, ptx - 5.5); Canvas.SetTop(anchor, pty - 5.5);
            RadarCanvas.Children.Add(anchor);
            var aLbl = new TextBlock { Text = $"🎯 ({tx},{ty})", Foreground = Fmt.BrushOf("#7EF7D4"), FontSize = 10.5, FontWeight = FontWeights.Bold };
            Canvas.SetLeft(aLbl, ptx + 8); Canvas.SetTop(aLbl, pty - 16);
            RadarCanvas.Children.Add(aLbl);
        }

        // Draw live same-map chars on top
        foreach (var ch in sameMapChars)
        {
            var cx = ToPxX(ch.X!.Value);
            var cy = ToPxY(ch.Y!.Value);
            if (cx < -10 || cx > w + 10 || cy < -10 || cy > h + 10) continue;
            var dot = new Ellipse { Width = 9, Height = 9, Fill = Fmt.BrushOf("#34D399"), Stroke = Fmt.BrushOf("#064E3B"), StrokeThickness = 1.2 };
            Canvas.SetLeft(dot, cx - 4.5); Canvas.SetTop(dot, cy - 4.5);
            RadarCanvas.Children.Add(dot);
            var lbl = new TextBlock { Text = Fmt.CleanCharName(ch.CharName), Foreground = Fmt.BrushOf("#A7F3D0"), FontSize = 9.5 };
            Canvas.SetLeft(lbl, cx + 6); Canvas.SetTop(lbl, cy - 6);
            RadarCanvas.Children.Add(lbl);
        }
    }

    private (int gx, int gy) PixelToTile(Point p)
    {
        var w = RadarCanvas.ActualWidth;
        var h = RadarCanvas.ActualHeight;
        var halfSpan = GetComboInt(ZoomCombo, 30);
        var scale = Math.Min(w, h) / (halfSpan * 2.0);
        int gx = Math.Max(1, (int)Math.Round(_viewCenterX + (p.X - w / 2.0) / scale));
        int gy = Math.Max(1, (int)Math.Round(_viewCenterY + (p.Y - h / 2.0) / scale));
        return (gx, gy);
    }

    private void RadarCanvas_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        _dragging = true;
        RadarCanvas.CaptureMouse();
        var (gx, gy) = PixelToTile(e.GetPosition(RadarCanvas));
        SetCoords(null, gx, gy, recenter: false, recordUndo: true);
    }

    private void RadarCanvas_MouseMove(object sender, MouseEventArgs e)
    {
        var (gx, gy) = PixelToTile(e.GetPosition(RadarCanvas));
        var (_, tx, ty) = ReadCurrentCoords();
        var distTxt = (tx.HasValue && ty.HasValue) ? $" · 距目標 {Math.Max(Math.Abs(gx - tx.Value), Math.Abs(gy - ty.Value))} 格" : "";
        HoverCoordText.Text = $"游標：({gx}, {gy}){distTxt}";
        if (_dragging && e.LeftButton == MouseButtonState.Pressed)
            SetCoords(null, gx, gy, recenter: false, recordUndo: false);
    }

    private void RadarCanvas_MouseLeftButtonUp(object sender, MouseButtonEventArgs e)
    {
        if (!_dragging) return;
        _dragging = false;
        RadarCanvas.ReleaseMouseCapture();
    }

    private void RadarCanvas_SizeChanged(object sender, SizeChangedEventArgs e) => RenderRadar();
    private void ZoomCombo_SelectionChanged(object sender, SelectionChangedEventArgs e) { if (!_hydrating) RenderRadar(); }
    private void PreviewOpt_Changed(object sender, SelectionChangedEventArgs e) { if (!_hydrating) RenderRadar(); }
    private void CoordInput_TextChanged(object sender, TextChangedEventArgs e) { if (!_hydrating) RenderRadar(); }

    private void NudgeBy(int dx, int dy)
    {
        var (m, x, y) = ReadCurrentCoords();
        int bx = x ?? _viewCenterX;
        int by = y ?? _viewCenterY;
        SetCoords(m, Math.Max(1, bx + dx), Math.Max(1, by + dy), recenter: false, recordUndo: true);
    }

    private void Nudge_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button b || b.Tag is not string tag) return;
        var parts = tag.Split(',');
        if (parts.Length != 2) return;
        int step = GetComboInt(StepCombo, 2);
        NudgeBy(int.Parse(parts[0]) * step, int.Parse(parts[1]) * step);
    }

    private void Recenter_Click(object sender, RoutedEventArgs e)
    {
        var (_, x, y) = ReadCurrentCoords();
        if (x.HasValue && y.HasValue) { _viewCenterX = x.Value; _viewCenterY = y.Value; RenderRadar(); }
    }

    private void UndoBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_undoStack.Count == 0) return;
        var prev = _undoStack.Pop();
        SetCoords(prev.MapId, prev.X, prev.Y, recenter: false, recordUndo: false);
    }

    private void PasteParseBtn_Click(object sender, RoutedEventArgs e)
    {
        var raw = Clipboard.ContainsText() ? (Clipboard.GetText() ?? "").Trim() : "";
        if (string.IsNullOrEmpty(raw)) { FooterInfoText.Text = "⚠ 剪貼簿為空"; return; }
        // Match 3 numbers (map, x, y) or 2 numbers (x, y)
        var nums = Regex.Matches(raw, @"\d+").Select(m => int.TryParse(m.Value, out var v) ? v : -1).Where(v => v >= 0).ToList();
        if (nums.Count >= 3 && nums[0] < 10000 && nums[1] > 10000 && nums[2] > 10000)
        {
            SetCoords(nums[0], nums[1], nums[2], recenter: true, recordUndo: true);
            FooterInfoText.Text = $"📋 已解析剪貼簿：圖{nums[0]} ({nums[1]}, {nums[2]})";
        }
        else if (nums.Count >= 2)
        {
            var bigs = nums.Where(n => n > 1000).ToList();
            if (bigs.Count >= 2)
            {
                SetCoords(null, bigs[0], bigs[1], recenter: true, recordUndo: true);
                FooterInfoText.Text = $"📋 已解析剪貼簿座標：({bigs[0]}, {bigs[1]})";
                return;
            }
            SetCoords(null, nums[0], nums[1], recenter: true, recordUndo: true);
            FooterInfoText.Text = $"📋 已解析剪貼簿座標：({nums[0]}, {nums[1]})";
        }
        else
        {
            FooterInfoText.Text = "⚠ 無法從剪貼簿解析有效座標（例：32800,32850 或 圖310 32800 32850）";
        }
    }

    private void CopyCoordBtn_Click(object sender, RoutedEventArgs e)
    {
        var (m, x, y) = ReadCurrentCoords();
        var txt = (m.HasValue ? $"圖{m} " : "") + (x.HasValue && y.HasValue ? $"({x},{y})" : "全圖");
        try { Clipboard.SetText(txt); FooterInfoText.Text = $"📋 已複製：{txt}"; } catch { }
    }

    private void SnapCharBtn_Click(object sender, RoutedEventArgs e)
    {
        if (CharPickCombo.SelectedItem is not LiveCharChoice ch) return;
        SetCoords(ch.Char.MapId, ch.Char.X, ch.Char.Y, recenter: true, recordUndo: true);
        FooterInfoText.Text = $"📍 已帶入「{Fmt.CleanCharName(ch.Char.CharName)}」座標：圖{ch.Char.MapId} ({ch.Char.X},{ch.Char.Y})";
    }

    private void CentroidBtn_Click(object sender, RoutedEventArgs e)
    {
        var (mapId, _, _) = ReadCurrentCoords();
        var same = _liveChars.Where(c => c.InWorld && (!mapId.HasValue || c.MapId == mapId) && c.X.HasValue && c.Y.HasValue).ToList();
        if (same.Count == 0) { FooterInfoText.Text = "⚠ 該地圖目前沒有在線角色可供計算中心點"; return; }
        var avgX = (int)Math.Round(same.Average(c => c.X!.Value));
        var avgY = (int)Math.Round(same.Average(c => c.Y!.Value));
        var effMap = mapId ?? same[0].MapId;
        SetCoords(effMap, avgX, avgY, recenter: true, recordUndo: true);
        FooterInfoText.Text = $"📊 已計算 {same.Count} 隻同圖角色中心點：圖{effMap} ({avgX},{avgY})";
    }

    private void ClearXYBtn_Click(object sender, RoutedEventArgs e)
    {
        SetCoords(null, null, null, recenter: false, recordUndo: true);
        FooterInfoText.Text = "🧹 已清除 X/Y 座標（套用後將改為全圖自由掛機）";
    }

    private void Accept(bool dispatchAfter)
    {
        var (m, x, y) = ReadCurrentCoords();
        if ((x.HasValue) != (y.HasValue))
        {
            MessageBox.Show("X 與 Y 座標需同時填寫，或同時留空（全圖掛機）。", "提示");
            return;
        }
        Result = new SpotCoordEditResult
        {
            Accepted = true,
            DispatchAfter = dispatchAfter,
            MapId = m,
            X = x,
            Y = y,
            SpreadRadius = GetComboInt(SpreadPreviewCombo, 2)
        };
        DialogResult = true;
        Close();
    }

    private void ApplyBtn_Click(object sender, RoutedEventArgs e) => Accept(false);
    private void ApplyGoBtn_Click(object sender, RoutedEventArgs e) => Accept(true);
    private void CancelBtn_Click(object sender, RoutedEventArgs e) => Close();

    private void Window_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape) { e.Handled = true; Close(); return; }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.Z) { e.Handled = true; UndoBtn_Click(sender, new RoutedEventArgs()); return; }
        if (e.Key == Key.Enter && Keyboard.FocusedElement is not Button) { e.Handled = true; Accept(false); return; }
        if (Keyboard.FocusedElement is TextBox) return;
        int mul = (Keyboard.Modifiers & ModifierKeys.Shift) != 0 ? 5 : 1;
        int step = GetComboInt(StepCombo, 2) * mul;
        if (e.Key == Key.Left) { e.Handled = true; NudgeBy(-step, 0); }
        else if (e.Key == Key.Right) { e.Handled = true; NudgeBy(step, 0); }
        else if (e.Key == Key.Up) { e.Handled = true; NudgeBy(0, -step); }
        else if (e.Key == Key.Down) { e.Handled = true; NudgeBy(0, step); }
    }
}
