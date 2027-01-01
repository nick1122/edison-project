using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace EdisonMonitor;

public partial class HumanSettingsWindow : Window
{
    private readonly Func<string, MonitorHumanPolicy, bool, Task<(MonitorHumanProfileState? State, string Message)>> _onSaveAsync;
    private readonly Func<Task<bool>> _onResetAuditAsync;
    private string _selectedProfile = "natural";
    private bool _saving;

    public HumanSettingsWindow(
        MonitorHumanProfileState? state,
        Func<string, MonitorHumanPolicy, bool, Task<(MonitorHumanProfileState? State, string Message)>> onSaveAsync,
        Func<Task<bool>> onResetAuditAsync)
    {
        InitializeComponent();
        _onSaveAsync = onSaveAsync;
        _onResetAuditAsync = onResetAuditAsync;
        ApplyState(state, true);
    }

    public void ApplyState(MonitorHumanProfileState? hp, bool hydrateForm)
    {
        if (hp == null) return;
        var sc = hp.Score;
        ScoreText.Text = $"健康度 {sc}/100";
        if (sc < 50)
        {
            ScoreBadge.Background = Fmt.BrushOf("#3A1420");
            ScoreBadge.BorderBrush = Fmt.BrushOf("#9B2C43");
            ScoreText.Foreground = Fmt.BrushOf("#FF9BA6");
        }
        else if (hp.MismatchedCount > 0 || sc < 80)
        {
            ScoreBadge.Background = Fmt.BrushOf("#342310");
            ScoreBadge.BorderBrush = Fmt.BrushOf("#8A5920");
            ScoreText.Foreground = Fmt.BrushOf("#FFD093");
        }
        else
        {
            ScoreBadge.Background = Fmt.BrushOf("#0F342D");
            ScoreBadge.BorderBrush = Fmt.BrushOf("#267963");
            ScoreText.Foreground = Fmt.BrushOf("#7EF7D4");
        }

        var unknown = Math.Max(0, hp.OnlineCount - hp.SyncedCount - hp.MismatchedCount);
        SyncText.Text = hp.OnlineCount < 1 ? "尚無在線回報" :
            $"分頁同步 {hp.SyncedCount}/{hp.OnlineCount}" +
            (hp.MismatchedCount > 0 ? $" · {hp.MismatchedCount} 未同步" : "") +
            (unknown > 0 ? $" · {unknown} 待回報" : "");
        var mode = hp.Profile switch { "natural" => "自然", "fast" => "快速", "relaxed" => "舒緩", "off" => "關閉", "stealth" => "慢速", _ => "未回報" };
        PaceLiveText.Text = $"主控節奏  {mode}     ·     微歇中 {hp.BreakingNow} 隻     ·     累計微歇 {hp.TotalBreaks:N0} 次";
        SyncBadge.BorderBrush = Fmt.BrushOf(hp.MismatchedCount > 0 ? "#8A5920" : "#267963");
        SyncText.Foreground = Fmt.BrushOf(hp.MismatchedCount > 0 ? "#FFD093" : "#A7F3D0");

        RisksStack.Children.Clear();
        if (hp.Risks != null && hp.Risks.Count > 0)
        {
            RisksPanel.Visibility = Visibility.Visible;
            foreach (var r in hp.Risks)
            {
                var ico = r.Level == "err" ? "🔴" : (r.Level == "warn" ? "🟠" : "🔵");
                var clr = r.Level == "err" ? "#FDA4AF" : (r.Level == "warn" ? "#FCD34D" : "#93C5FD");
                RisksStack.Children.Add(new TextBlock
                {
                    Text = $"{ico} {r.Msg}",
                    Foreground = Fmt.BrushOf(clr),
                    FontSize = 11.5,
                    TextWrapping = TextWrapping.Wrap,
                    Margin = new Thickness(0, 1, 0, 1)
                });
            }
        }
        else
        {
            RisksPanel.Visibility = Visibility.Collapsed;
        }

        var aud = hp.Audit ?? new MonitorHumanAudit();
        KpiDispatches.Text = aud.TotalDispatches.ToString();
        KpiIpGuards.Text = (aud.IpCollisionsAvoided + aud.HubIpGuards).ToString();
        KpiAntiStack.Text = (aud.AntiStackApplied + aud.DiversityApplied).ToString();
        KpiAutoSync.Text = aud.AutoSyncedTabs.ToString();
        KpiAutoLoops.Text = (aud.AutoLoopHumanized + aud.WavePausesApplied).ToString();
        KpiBreaks.Text = $"{hp.TotalBreaks}次 · {hp.PersonaMin:0.00}~{hp.PersonaMax:0.00}×";
        var effT = hp.EffectiveTempoMult > 0 ? hp.EffectiveTempoMult : (hp.CircadianMult > 0 ? hp.CircadianMult : 1.0);
        var ultT = hp.UltradianMult > 0 ? hp.UltradianMult : 1.0;
        CircadianInfoText.Text = $"目前綜合節奏：{effT:0.00}×（時段 {(hp.CircadianMult > 0 ? hp.CircadianMult : 1.0):0.00}× · 專注波 {ultT:0.00}× · 換窗停頓 {aud.WavePausesApplied} 次）";

        IpGroupsStack.Children.Clear();
        if (hp.IpGroups == null || hp.IpGroups.Count == 0)
        {
            IpGroupsStack.Children.Add(new TextBlock
            {
                Text = "目前在線帳號無同公網出口 IP 重疊（或尚未回報 IP）",
                Foreground = Fmt.BrushOf("#7E8DA6"),
                FontSize = 11.5,
                TextWrapping = TextWrapping.Wrap
            });
        }
        else
        {
            foreach (var g in hp.IpGroups)
            {
                var row = new DockPanel { Margin = new Thickness(0, 2, 0, 2) };
                var ipTb = new TextBlock { Text = g.IpMasked, Foreground = Fmt.BrushOf("#67E8F9"), FontFamily = new FontFamily("Consolas"), FontSize = 11.5, Margin = new Thickness(0, 0, 8, 0) };
                DockPanel.SetDock(ipTb, Dock.Left);
                row.Children.Add(ipTb);
                row.Children.Add(new TextBlock
                {
                    Text = $"{g.Count} 隻：{string.Join("、", g.Chars ?? new List<string>())}",
                    Foreground = Fmt.BrushOf("#E2E8F0"),
                    FontSize = 11.5,
                    TextTrimming = TextTrimming.CharacterEllipsis
                });
                IpGroupsStack.Children.Add(row);
            }
        }

        RecentLogStack.Children.Clear();
        var recs = aud.RecentDispatches?.Take(8).ToList() ?? new List<MonitorHumanDispatchRec>();
        if (recs.Count == 0)
        {
            RecentLogStack.Children.Add(new TextBlock
            {
                Text = "尚無擬人派發紀錄（操作任一群控指令後顯示）",
                Foreground = Fmt.BrushOf("#7E8DA6"),
                FontSize = 11.5
            });
        }
        else
        {
            foreach (var rec in recs)
            {
                var tStr = Fmt.UnixMsLocal(rec.At, "HH:mm:ss", "");
                var tags = new List<string>();
                if (rec.SpanMs > 0) tags.Add($"錯峰 {rec.SpanMs / 1000.0:0.00}s");
                if (rec.IpGuards > 0) tags.Add($"IP防撞×{rec.IpGuards}");
                if (rec.WavePauses > 0) tags.Add($"換窗×{rec.WavePauses}");
                if (rec.AntiStack > 0) tags.Add($"防疊點×{rec.AntiStack}");
                if (rec.Diversity > 0) tags.Add($"多樣×{rec.Diversity}");
                if (rec.TabPads > 0) tags.Add($"防連發×{rec.TabPads}");
                var dp = new DockPanel { Margin = new Thickness(0, 2, 0, 2) };
                var left = new TextBlock { Text = $"{tStr} {rec.Action} ({rec.Count}隻)", Foreground = Fmt.BrushOf("#CBD5E1"), FontSize = 11 };
                DockPanel.SetDock(left, Dock.Left);
                var right = new TextBlock { Text = tags.Count > 0 ? string.Join(" · ", tags) : "即時", Foreground = Fmt.BrushOf("#7EF7D4"), FontSize = 11, HorizontalAlignment = HorizontalAlignment.Right };
                DockPanel.SetDock(right, Dock.Right);
                dp.Children.Add(left);
                dp.Children.Add(right);
                RecentLogStack.Children.Add(dp);
            }
        }

        if (hydrateForm)
        {
            _selectedProfile = string.IsNullOrWhiteSpace(hp.Profile) ? "natural" : hp.Profile;
            HighlightPresets();
            var pol = hp.Policy ?? new MonitorHumanPolicy();
            ChkAutoSync.IsChecked = pol.AutoSyncClients;
            ChkStrictIp.IsChecked = pol.StrictSameIp;
            ChkAntiStack.IsChecked = pol.AntiStackCoords;
            var rad = Math.Clamp(pol.AntiStackRadius, 1, 4);
            CmbStackRad.SelectedIndex = rad - 1;
            ChkAutoLoops.IsChecked = pol.HumanizeAutoLoops;
            ChkWinPause.IsChecked = pol.WindowSwitchPause;
            ChkDiversity.IsChecked = pol.BehaviorDiversity;
            ChkCircadian.IsChecked = pol.CircadianDrift;
            ChkAutoBreak.IsChecked = pol.HumanAutoBreakOn;
            ChkDrift.IsChecked = pol.HumanThresholdDriftOn;
            ChkPostKill.IsChecked = pol.HumanPostKillJitterOn;
            ChkCombat.IsChecked = pol.HumanCombatOn;
            ChkFormation.IsChecked = pol.HumanFormationOn;
        }
    }

    private void HighlightPresets()
    {
        var btns = new[] { PresetFastBtn, PresetNaturalBtn, PresetRelaxedBtn, PresetStealthBtn, PresetOffBtn };
        foreach (var b in btns)
        {
            var tag = b.Tag?.ToString() ?? "";
            var active = string.Equals(tag, _selectedProfile, StringComparison.Ordinal);
            if (active)
            {
                b.Background = Fmt.BrushOf(tag == "off" ? "#451923" : "#13424E");
                b.BorderBrush = Fmt.BrushOf(tag == "off" ? "#E11D48" : "#3EE0CF");
                b.Foreground = Fmt.BrushOf(tag == "off" ? "#FDA4AF" : "#9EFBF0");
            }
            else
            {
                b.Background = Fmt.BrushOf("#151B27");
                b.BorderBrush = Fmt.BrushOf("#252E42");
                b.Foreground = Fmt.BrushOf("#D8E1EE");
            }
        }
    }

    private void PresetBtn_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button btn && btn.Tag is string tag && !string.IsNullOrWhiteSpace(tag))
        {
            _selectedProfile = tag;
            HighlightPresets();
        }
    }

    private void CoordinatedPreset_Click(object sender, RoutedEventArgs e)
    {
        if (_saving) return;
        _selectedProfile = "natural";
        HighlightPresets();
        ChkCombat.IsChecked = ChkPostKill.IsChecked = ChkAutoBreak.IsChecked = ChkFormation.IsChecked = true;
        ChkAutoLoops.IsChecked = ChkWinPause.IsChecked = ChkDiversity.IsChecked = true;
        FooterStatusText.Text = "已選用自然協調。儲存後才生效，立即同步將依主控台勾選範圍派送。";
    }

    private MonitorHumanPolicy CollectPolicy()
    {
        var rad = 2;
        if (CmbStackRad.SelectedItem is ComboBoxItem cbi && int.TryParse(cbi.Tag?.ToString(), out var parsed))
            rad = Math.Clamp(parsed, 1, 4);
        return new MonitorHumanPolicy
        {
            AutoSyncClients = ChkAutoSync.IsChecked == true,
            StrictSameIp = ChkStrictIp.IsChecked == true,
            AntiStackCoords = ChkAntiStack.IsChecked == true,
            AntiStackRadius = rad,
            HumanizeAutoLoops = ChkAutoLoops.IsChecked == true,
            WindowSwitchPause = ChkWinPause.IsChecked == true,
            BehaviorDiversity = ChkDiversity.IsChecked == true,
            CircadianDrift = ChkCircadian.IsChecked == true,
            HumanAutoBreakOn = ChkAutoBreak.IsChecked == true,
            HumanThresholdDriftOn = ChkDrift.IsChecked == true,
            HumanPostKillJitterOn = ChkPostKill.IsChecked == true,
            HumanCombatOn = ChkCombat.IsChecked == true,
            HumanFormationOn = ChkFormation.IsChecked == true
        };
    }

    private async Task DoSaveAsync(bool syncClients)
    {
        if (_saving) return;
        _saving = true;
        SaveOnlyBtn.IsEnabled = false;
        SaveAndSyncBtn.IsEnabled = false;
        FooterStatusText.Text = syncClients ? "正在儲存並同步符合條件的分頁…" : "正在儲存主控策略…";
        try
        {
            var result = await _onSaveAsync(_selectedProfile, CollectPolicy(), syncClients);
            if (result.State != null) ApplyState(result.State, true);
            FooterStatusText.Text = result.Message;
        }
        catch (OperationCanceledException) { FooterStatusText.Text = "要求逾時或已取消，請核對主控與分頁回報。"; }
        catch (Exception) { FooterStatusText.Text = "未收到儲存確認，請檢查同步服務再試。"; }
        finally
        {
            _saving = false;
            SaveOnlyBtn.IsEnabled = true;
            SaveAndSyncBtn.IsEnabled = true;
        }
    }

    private async void SaveOnlyBtn_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(() => DoSaveAsync(false), "儲存擬人設定", m => FooterStatusText.Text = m);
    private async void SaveAndSyncBtn_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(() => DoSaveAsync(true), "儲存並同步擬人設定", m => FooterStatusText.Text = m);

    private async void ResetAuditBtn_Click(object sender, RoutedEventArgs e) => await UiGuard.RunAsync(async () =>
    {
        ResetAuditBtn.IsEnabled = false;
        try
        {
            var ok = await _onResetAuditAsync();
            if (ok)
            {
                KpiDispatches.Text = "0";
                KpiIpGuards.Text = "0";
                KpiAntiStack.Text = "0";
                KpiAutoSync.Text = "0";
                KpiAutoLoops.Text = "0";
                RecentLogStack.Children.Clear();
                FooterStatusText.Text = "🧹 已歸零主控擬人稽核統計";
            }
        }
        finally
        {
            ResetAuditBtn.IsEnabled = true;
        }
    }, "歸零擬人稽核統計", m => FooterStatusText.Text = m);

    private void CloseBtn_Click(object sender, RoutedEventArgs e) => Close();

    private void Window_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape)
        {
            e.Handled = true;
            Close();
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.S)
        {
            e.Handled = true;
            SaveAndSyncBtn_Click(sender, new RoutedEventArgs());
        }
    }
}
