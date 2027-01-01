using System.Collections.ObjectModel;
using System.Diagnostics;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace EdisonMonitor;

public partial class MainWindow
{
    private readonly List<double> _sysMemHistory = new(60);
    private DateTime _lastSysMemAt = DateTime.MinValue;
    private DateTime _lastDiagSparkDrawnAt = DateTime.MinValue;
    private int _lastDiagSparkCount = -1;
    private readonly ObservableCollection<string> _sysOpsLogs = new();
    private string _lastDiagClusterSig = "";
    private string _lastDiagSecSig = "";
    private string _lastDiagVerSig = "";

    private void AppendSysOpsLog(string msg)
    {
        var line = $"[{DateTime.Now:HH:mm:ss}] {msg}";
        _sysOpsLogs.Insert(0, line);
        while (_sysOpsLogs.Count > 30) _sysOpsLogs.RemoveAt(_sysOpsLogs.Count - 1);
        if (DiagOpsLogList != null && !ReferenceEquals(DiagOpsLogList.ItemsSource, _sysOpsLogs))
            DiagOpsLogList.ItemsSource = _sysOpsLogs;
        if (DiagOpsLogEmptyText != null)
            DiagOpsLogEmptyText.Visibility = _sysOpsLogs.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private void RecordSystemMemSample(MonitorServerStats? st)
    {
        if (st == null || st.RssMb <= 0) return;
        var now = DateTime.UtcNow;
        if (_sysMemHistory.Count > 0 && (now - _lastSysMemAt).TotalSeconds < 8) return;
        _lastSysMemAt = now;
        _sysMemHistory.Add(st.RssMb);
        while (_sysMemHistory.Count > 60) _sysMemHistory.RemoveAt(0);
    }

    private void RefreshDiagnosticsTabEnhanced(MonitorSnapshot snap)
    {
        var st = snap.ServerStats;
        RecordSystemMemSample(st);

        DiagEndpointVal.Text = $"127.0.0.1:{_port}";
        var ver = string.IsNullOrWhiteSpace(snap.ServerVersion) ? "—" : snap.ServerVersion;
        DiagVerVal.Text = ver;

        if (st != null)
        {
            var ts = TimeSpan.FromSeconds(st.UptimeSec);
            var stab = st.Stability;
            var lagTxt = stab != null ? $" · 迴圈 {stab.ElLagMs}ms" : "";
            DiagUptimeSub.Text = $"運行 {(int)ts.TotalHours}時 {ts.Minutes}分 {ts.Seconds}秒 · PID {st.Pid}{lagTxt}";
            if (DiagNodeEnvSub != null)
                DiagNodeEnvSub.Text = $"{st.NodeVersion} ({st.CpuCount}C) · IP {(string.IsNullOrWhiteSpace(st.NodePublicIp) ? "—" : st.NodePublicIp)}";

            if (DiagMemVal != null)
                DiagMemVal.Text = $"{st.RssMb:0.0} MB";
            if (DiagMemSub != null)
            {
                var usedSys = Math.Max(0, st.SysTotalMemMb - st.SysFreeMemMb);
                var usedPct = st.SysTotalMemMb > 0 ? (int)Math.Round(usedSys * 100.0 / st.SysTotalMemMb) : 0;
                DiagMemSub.Text = $"Heap {st.HeapUsedMb:0.0}/{st.HeapTotalMb:0.0} MB · 系統 {usedSys / 1024.0:0.1}/{st.SysTotalMemMb / 1024.0:0.1} GB";
                if (DiagRamPctText != null)
                {
                    DiagRamPctText.Text = $"RAM {usedPct}%";
                    DiagRamPctText.Foreground = Fmt.BrushOf(usedPct >= 88 ? "#FF6B63" : (usedPct >= 75 ? "#F7C948" : "#7DD3FC"));
                }
            }
            if (DiagMemSparkCanvas != null && _sysMemHistory.Count > 0 &&
                (_sysMemHistory.Count != _lastDiagSparkCount || _lastSysMemAt != _lastDiagSparkDrawnAt || DiagMemSparkCanvas.Children.Count == 0))
            {
                _lastDiagSparkCount = _sysMemHistory.Count;
                _lastDiagSparkDrawnAt = _lastSysMemAt;
                DrawMiniSparkline(DiagMemSparkCanvas, _sysMemHistory, "#38BDF8", "#4538BDF8");
            }

            if (DiagSha1Text != null)
                DiagSha1Text.Text = string.IsNullOrWhiteSpace(st.ScriptSha1) ? "" : $"#{st.ScriptSha1[..Math.Min(8, st.ScriptSha1.Length)]} · {st.ScriptSizeKb:N0}KB";

            DiagWsVal.Text = $"{st.WsSquadTotal} 遊戲 / {st.WsMonitorTotal} 監控";
            DiagChanSub.Text = $"活躍組隊頻道：{st.ChannelCount} · 載入殼 {(string.IsNullOrWhiteSpace(st.LoaderVersion) ? "—" : st.LoaderVersion)}";
            var remNodes = st.RemoteNodes ?? new List<RemoteNodeSummary>();
            var remOnline = remNodes.Count(n => n.Connected);
            if (DiagClusterSub != null)
            {
                DiagClusterSub.Text = $"叢集主機：本機 ＋ 遠端 {remOnline}/{remNodes.Count} 在線";
                DiagClusterSub.Foreground = Fmt.BrushOf(remOnline == remNodes.Count ? "#7EE7B8" : "#FB923C");
            }

            DiagProfVal.Text = $"{st.ProfileCount} 組設定";
            DiagRevSub.Text = $"rev #{st.Rev} · 密鑰 {st.SecretCount} · 金庫 {st.AccountVaultCount}";
            if (DiagBackupSub != null)
            {
                var bkTime = Fmt.UnixMsLocal(st.LatestBackupAt, "MM/dd HH:mm", "無");
                DiagBackupSub.Text = $"硬碟備份：{st.BackupCount} 份（最新 {bkTime}）";
            }
        }

        // Version Parity & Visual Distribution Bars
        var outdated = _latestChars.Where(c => c.BasicOnly || !c.ControlCapable || (!string.IsNullOrEmpty(snap.ServerVersion) && c.Ver != snap.ServerVersion)).ToList();
        var upToDate = _latestChars.Count - outdated.Count;
        var parityPct = _latestChars.Count > 0 ? Math.Round(upToDate * 100.0 / _latestChars.Count) : 100;
        DiagVerParitySub.Text = _latestChars.Count > 0 ? $"最新一致：{upToDate}/{_latestChars.Count} 隻 ({parityPct:0}%)" : "尚無連線角色";
        if (DiagVerParityBar != null)
        {
            DiagVerParityBar.Value = parityPct;
            DiagVerParityBar.Foreground = Fmt.BrushOf(outdated.Count == 0 ? "#34D399" : "#FB923C");
        }
        if (outdated.Count == 0)
        {
            DiagOutdatedDetail.Text = _latestChars.Count > 0
                ? $"✅ 全部 {_latestChars.Count} 隻連線角色皆運行最新版 {ver}，支援 100% 背景遙控與極智能尋路！"
                : "尚無連線中的遊戲分頁。";
            DiagOutdatedDetail.Foreground = Fmt.BrushOf("#34D399");
        }
        else
        {
            var names = string.Join("、", outdated.Select(c => $"{c.CharName}({Fmt.ShortVer(c.Ver)})"));
            DiagOutdatedDetail.Text = $"⚠ 偵測到 {outdated.Count} 隻舊版分頁尚未更新至 {ver}：{names}";
            DiagOutdatedDetail.Foreground = Fmt.BrushOf("#FB923C");
        }

        RenderDiagVersionBars(ver);
        RenderDiagClusterMatrix(snap);
        RenderDiagSecurityAudit(snap);
    }

    private void RenderDiagVersionBars(string latestVer)
    {
        if (DiagVersionBarsPanel == null) return;
        var groups = _latestChars
            .GroupBy(c => string.IsNullOrWhiteSpace(c.Ver) ? "未知版本" : c.Ver.Trim())
            .Select(g => new { Ver = g.Key, Count = g.Count(), IsLatest = g.Key == latestVer })
            .OrderByDescending(x => x.IsLatest)
            .ThenByDescending(x => x.Count)
            .ToList();

        var sig = latestVer + "|" + string.Join(";", groups.Select(g => $"{g.Ver}={g.Count}"));
        if (string.Equals(sig, _lastDiagVerSig, StringComparison.Ordinal)) return;
        _lastDiagVerSig = sig;
        DiagVersionBarsPanel.Children.Clear();

        var tot = Math.Max(1, _latestChars.Count);
        foreach (var g in groups)
        {
            var pct = g.Count * 100.0 / tot;
            var sp = new StackPanel { Margin = new Thickness(0, 0, 0, 5) };
            var dp = new DockPanel();
            var lbl = new TextBlock
            {
                Text = (g.IsLatest ? "✅ " : "⚠ ") + g.Ver,
                FontSize = 11,
                FontWeight = FontWeights.SemiBold,
                Foreground = Fmt.BrushOf(g.IsLatest ? "#6EE7B7" : "#FDBA74")
            };
            var cnt = new TextBlock
            {
                Text = $"{g.Count} 隻 ({pct:0}%)",
                FontSize = 11,
                FontWeight = FontWeights.Bold,
                Foreground = Fmt.BrushOf("#DCE9FC"),
                HorizontalAlignment = HorizontalAlignment.Right
            };
            DockPanel.SetDock(cnt, Dock.Right);
            dp.Children.Add(cnt);
            dp.Children.Add(lbl);
            sp.Children.Add(dp);
            sp.Children.Add(new ProgressBar
            {
                Minimum = 0, Maximum = 100, Value = pct, Height = 6,
                Margin = new Thickness(0, 3, 0, 0),
                Background = Fmt.BrushOf("#152540"),
                BorderThickness = new Thickness(0),
                Foreground = Fmt.BrushOf(g.IsLatest ? "#34D399" : "#FB923C")
            });
            DiagVersionBarsPanel.Children.Add(sp);
        }
    }

    private void RenderDiagClusterMatrix(MonitorSnapshot snap)
    {
        if (DiagClusterNodesPanel == null) return;
        var st = snap.ServerStats;
        var localVer = snap.ServerVersion ?? "—";
        var localChars = _latestChars.Count(c => string.IsNullOrWhiteSpace(c.RemoteNodeId));
        var remNodes = st?.RemoteNodes ?? new List<RemoteNodeSummary>();

        var expired = RosterExpired;
        var sig = $"{localVer}:{localChars}:{st?.NodePublicIp}:{st?.Rev}:{expired}:{_wsConnected}:{_wsRttMs}|" + string.Join(";", remNodes.Select(n =>
            $"{n.Id}:{n.Connected}:{n.Reconnecting}:{n.CharCount}:{n.ServerVersion}:{n.PublicIp}:{n.RttAvgMs}:{n.Transport}:{n.WsReconnects}:{n.SshReconnects}:{n.LastSnapKb:0.0}:{n.SshActive}:{n.WsConnected}:{n.ProfileSync?.Ok}:{n.ProfileSync?.RemoteRev}:{n.ProfileSync?.Pushes}:{n.ProfileSync?.Pulls}:{n.LastError}"));
        if (string.Equals(sig, _lastDiagClusterSig, StringComparison.Ordinal)) return;
        _lastDiagClusterSig = sig;
        DiagClusterNodesPanel.Children.Clear();

        // Local Primary Hub Card
        DiagClusterNodesPanel.Children.Add(BuildClusterNodeCard(
            label: "💻 本機主控中樞 (127.0.0.1)",
            connected: !expired,
            reconnecting: expired,
            ip: string.IsNullOrWhiteSpace(st?.NodePublicIp) ? "本機內網" : st!.NodePublicIp,
            charCount: localChars,
            ver: localVer,
            verMatch: true,
            connMeta: expired ? "角色快照逾時，等待重新連線" : _wsConnected ? $"⚡ 本機 WS {(_wsRttMs > 0 ? _wsRttMs + "ms" : "已連線")}" : "🟠 HTTP 輪詢中",
            syncText: $"主同步庫 rev #{st?.Rev ?? 0} · 角色設定 {st?.ProfileCount ?? 0} 組 · 備份 {st?.BackupCount ?? 0} 份",
            errText: "",
            nodeIdForSync: null));

        foreach (var n in remNodes)
        {
            var ps = n.ProfileSync;
            var verOk = !string.IsNullOrWhiteSpace(n.ServerVersion) && n.ServerVersion == localVer;
            var syncAgo = (ps != null && ps.LastSyncAt > 0)
                ? $"{Math.Max(0, (int)((DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - ps.LastSyncAt) / 1000))}s前"
                : "待同步";
            var rttDisp = n.RttAvgMs > 0 ? $"{n.RttMs}ms(均{n.RttAvgMs}ms)" : (n.RttMs > 0 ? $"{n.RttMs}ms" : "測速中");
            var trLbl = n.Transport switch
            {
                "ws" => "⚡ WS Delta",
                "http" => "🟠 HTTP 備援",
                "reconnecting" => "🔄 重連中",
                _ => "🔴 離線"
            };
            var connMeta = $"{trLbl} · 延遲 {rttDisp} · SSH {(n.SshActive ? "✅" : "❌")} · 快照 {n.LastSnapKb:0.0}KB · 重連 WS:{n.WsReconnects}/SSH:{n.SshReconnects}";
            var syncSummary = ps != null
                ? $"雙向同步 {(ps.Ok ? "✅" : "⚠")} · rev #{ps.RemoteRev} · 推{ps.Pushes}/拉{ps.Pulls} · 上次 {syncAgo}"
                : "未啟用設定檔雙向同步";
            DiagClusterNodesPanel.Children.Add(BuildClusterNodeCard(
                label: $"☁ {n.Label} ({n.Id})",
                connected: !expired && n.Connected,
                reconnecting: expired || n.Reconnecting,
                ip: string.IsNullOrWhiteSpace(n.PublicIp) ? n.Host : n.PublicIp,
                charCount: n.CharCount,
                ver: string.IsNullOrWhiteSpace(n.ServerVersion) ? "—" : n.ServerVersion,
                verMatch: verOk,
                connMeta: expired ? "本機回報逾時，遠端狀態待確認" : connMeta,
                syncText: syncSummary,
                errText: n.LastError,
                nodeIdForSync: n.Id));
        }
    }

    private Border BuildClusterNodeCard(string label, bool connected, bool reconnecting, string ip, int charCount, string ver, bool verMatch, string connMeta, string syncText, string errText, string? nodeIdForSync)
    {
        var brdHex = connected ? "#23574D" : (reconnecting ? "#7A4C1E" : "#6E2836");
        var bgHex = connected ? "#0E2027" : (reconnecting ? "#241B10" : "#24131B");
        var stBadge = connected ? "🟢 在線" : (reconnecting ? "🟠 重連中" : "🔴 離線");
        var stCol = connected ? "#34D399" : (reconnecting ? "#F7C948" : "#FF6B63");

        var card = new Border
        {
            Background = Fmt.BrushOf(bgHex),
            BorderBrush = Fmt.BrushOf(brdHex),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(10, 7, 10, 7),
            Margin = new Thickness(0, 0, 0, 6)
        };
        var sp = new StackPanel();
        var top = new DockPanel();
        if (!string.IsNullOrEmpty(nodeIdForSync))
        {
            var nid = nodeIdForSync;
            var reconnBtn = new Button
            {
                Content = "🔌 重連",
                Style = (Style)FindResource("DarkBtn"),
                Padding = new Thickness(7, 2, 7, 2),
                FontSize = 10.5,
                Margin = new Thickness(4, 0, 0, 0),
                ToolTip = $"重新建立 {label} 的 SSH 隧道與 WebSocket 連線"
            };
            reconnBtn.Click += async (_, _) => await SafeUiAsync(() => RunSystemActionAsync("reconnect-node", nid), "重連節點通道");
            DockPanel.SetDock(reconnBtn, Dock.Right);
            top.Children.Add(reconnBtn);

            var syncBtn = new Button
            {
                Content = "🔄 同步",
                Style = (Style)FindResource("DarkBtn"),
                Padding = new Thickness(7, 2, 7, 2),
                FontSize = 10.5,
                Margin = new Thickness(6, 0, 0, 0),
                ToolTip = $"立即同步 {label}"
            };
            syncBtn.Click += async (_, _) => await SafeUiAsync(() => RunSystemActionAsync("force-peer-sync", nid), "單機同步");
            DockPanel.SetDock(syncBtn, Dock.Right);
            top.Children.Add(syncBtn);
        }
        var verPill = new TextBlock
        {
            Text = $"{(verMatch ? "✅" : "⚠")} {Fmt.ShortVer(ver)}",
            FontSize = 10.5,
            FontWeight = FontWeights.Bold,
            Foreground = Fmt.BrushOf(verMatch ? "#6EE7B7" : "#FDBA74"),
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(8, 0, 0, 0)
        };
        DockPanel.SetDock(verPill, Dock.Right);
        top.Children.Add(verPill);

        var stTb = new TextBlock
        {
            Text = $"{stBadge} · {charCount} 角",
            FontSize = 11,
            FontWeight = FontWeights.Bold,
            Foreground = Fmt.BrushOf(stCol),
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(8, 0, 0, 0)
        };
        DockPanel.SetDock(stTb, Dock.Right);
        top.Children.Add(stTb);

        top.Children.Add(new TextBlock
        {
            Text = label,
            FontSize = 12,
            FontWeight = FontWeights.Bold,
            Foreground = Fmt.BrushOf("#EEF6FF"),
            VerticalAlignment = VerticalAlignment.Center
        });
        sp.Children.Add(top);

        sp.Children.Add(new TextBlock
        {
            Text = connMeta,
            FontSize = 10.5,
            Foreground = Fmt.BrushOf("#7DD3FC"),
            Margin = new Thickness(0, 3, 0, 0),
            TextTrimming = TextTrimming.CharacterEllipsis
        });
        sp.Children.Add(new TextBlock
        {
            Text = $"🌐 IP：{ip}   ｜   {syncText}",
            FontSize = 10.5,
            Foreground = Fmt.BrushOf("#9AB3D4"),
            Margin = new Thickness(0, 2, 0, 0),
            TextTrimming = TextTrimming.CharacterEllipsis
        });
        if (!string.IsNullOrWhiteSpace(errText))
        {
            sp.Children.Add(new TextBlock
            {
                Text = $"⚠ {errText}",
                FontSize = 10.5,
                Foreground = Fmt.BrushOf("#FCA5A5"),
                Margin = new Thickness(0, 2, 0, 0),
                TextWrapping = TextWrapping.Wrap
            });
        }
        card.Child = sp;
        return card;
    }

    private void RenderDiagSecurityAudit(MonitorSnapshot snap)
    {
        if (DiagSecurityListPanel == null) return;
        var sec = snap.ServerStats?.Security;
        var stab = snap.ServerStats?.Stability;
        var audit = _latestDevIpAudit;
        var dupDev = audit?.DupDevices?.Count ?? 0;
        var dupIp = audit?.DupIps?.Count ?? 0;
        var expReal = audit?.ExposedRealCount ?? 0;
        var srvErrs = (stab?.UncaughtCount ?? 0) + (stab?.UnhandledRejectionCount ?? 0);
        var uiErrs = App.RecoveredUiErrorCount;
        var lagMs = stab?.ElLagMs ?? 0;
        var lagMax = stab?.ElLagMaxMs ?? 0;
        var stabOk = srvErrs == 0 && uiErrs == 0 && lagMs < 250;

        var items = new (bool Ok, string Title, string Detail)[]
        {
            (sec?.LoopbackMetaOnly != false, "/script/meta 本機 Loopback 隔離", "封鎖遠端／尾網未驗證取得主 Token"),
            (sec?.RemoteMonitorAuth != false, "遠端 Web 主控台 Token 認證", "非 127.0.0.1 強制驗證 Cookie / Header"),
            (sec?.AiCliAllowlist != false, "AI CLI 白名單與 SSRF 防護", "僅允許 codex/claude 執行檔，阻擋內網 SSRF"),
            (sec?.AiKeyMasked != false, "AI API Key 遮蔽保護", "前端與快照絕不暴露明文 API 金鑰"),
            (sec?.VaultHealthy != false, "加密帳號金庫完整性", sec?.VaultHealthy == false ? "⚠ 偵測損毀保護鎖定，請檢查 backups" : "AES-256-GCM 讀寫正常且已自動備份"),
            (dupDev == 0 && dupIp == 0 && expReal == 0, "多開裝置規格／出口 IP 隱私稽核",
                $"獨立裝置 {audit?.UniqueDeviceCount ?? 0} · 獨立 IP {audit?.UniqueIpCount ?? 0}" +
                (expReal > 0 ? $" · 🚨真實硬體曝露 {expReal}" : "") +
                (dupDev > 0 || dupIp > 0 ? $" · ⚠裝置超標 {dupDev} / IP超標 {dupIp}" : " · 全數正常")),
            (stabOk, "主控台運行穩定度與防當機守護",
                $"事件迴圈 {lagMs}ms（峰 {lagMax}ms）· 伺服器攔截 {srvErrs}（HTTP錯 {stab?.RequestErrorCount ?? 0}）· WPF復原 {uiErrs}" +
                (!string.IsNullOrWhiteSpace(stab?.LastErrorMsg) ? $" · 最近：{stab!.LastErrorMsg}" : " · 零異常"))
        };

        var sig = string.Join("|", items.Select(x => $"{x.Ok}:{x.Detail}"));
        if (string.Equals(sig, _lastDiagSecSig, StringComparison.Ordinal)) return;
        _lastDiagSecSig = sig;
        DiagSecurityListPanel.Children.Clear();

        var failCnt = items.Count(x => !x.Ok);
        if (DiagSecScoreBadge != null)
        {
            DiagSecScoreBadge.Text = failCnt == 0 ? "✅ 7/7 全數達標" : $"⚠ {failCnt} 項待處理";
            DiagSecScoreBadge.Foreground = Fmt.BrushOf(failCnt == 0 ? "#34D399" : "#FB923C");
        }

        foreach (var it in items)
        {
            var row = new Border
            {
                Background = Fmt.BrushOf(it.Ok ? "#0F222C" : "#2C151D"),
                BorderBrush = Fmt.BrushOf(it.Ok ? "#1F4459" : "#7A2838"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(6),
                Padding = new Thickness(9, 5, 9, 5),
                Margin = new Thickness(0, 0, 0, 5)
            };
            var sp = new StackPanel();
            sp.Children.Add(new TextBlock
            {
                Text = (it.Ok ? "✅ " : "🚨 ") + it.Title,
                FontSize = 11.5,
                FontWeight = FontWeights.Bold,
                Foreground = Fmt.BrushOf(it.Ok ? "#DCFCE7" : "#FECDD3")
            });
            sp.Children.Add(new TextBlock
            {
                Text = it.Detail,
                FontSize = 10.5,
                Foreground = Fmt.BrushOf(it.Ok ? "#8FAAC9" : "#FDA4AF"),
                Margin = new Thickness(18, 1, 0, 0),
                TextWrapping = TextWrapping.Wrap
            });
            row.Child = sp;
            DiagSecurityListPanel.Children.Add(row);
        }
    }

    private async Task RunSystemActionAsync(string action, string? nodeId = null, bool? restartSsh = null, bool onlyUnhealthy = false)
    {
        if (string.IsNullOrEmpty(_token)) LoadSyncConfig();
        if (string.IsNullOrEmpty(_token)) { ShowToast("⚠ 尚未連上本機服務"); return; }

        var body = new Dictionary<string, object?> { ["action"] = action };
        if (!string.IsNullOrWhiteSpace(nodeId)) body["nodeId"] = nodeId;
        if (restartSsh.HasValue) body["restartSsh"] = restartSsh.Value;
        if (onlyUnhealthy) body["onlyUnhealthy"] = true;
        var (status, txt) = await PostMonitorJsonAsync("/api/monitor/system/action", body);
        var msg = "";
        var ok = false;
        try
        {
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(txt) ? "{}" : txt);
            ok = status is >= 200 and < 300 && doc.RootElement.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
            if (doc.RootElement.TryGetProperty("msg", out var mEl)) msg = mEl.GetString() ?? "";
        }
        catch { }

        if (string.IsNullOrWhiteSpace(msg))
            msg = ok ? $"✅ 系統指令 {action} 執行成功" : $"⚠ 系統指令 {action} 失敗 (HTTP {status})";
        AppendSysOpsLog(msg);
        ShowToast(msg, 4.5);
        if (!await SendWsJsonAsync("{\"type\":\"refresh\"}", _cts.Token))
            await TryHttpSnapshotAsync(_cts.Token);
    }

    private async void SysForcePeerSyncBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunSystemActionAsync("force-peer-sync"), "強制全機同步");
    private async void SysPingNodesBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunSystemActionAsync("ping-nodes"), "探測全節點延遲");
    private async void SysReconnectAllNodesBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunSystemActionAsync("reconnect-node"), "重連全部遠端節點");
    private async void SysBackupNowBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunSystemActionAsync("backup-now"), "建立硬碟備份");
    private async void SysClearCachesBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunSystemActionAsync("clear-caches"), "刷新腳本與快取");
    private async void SysPruneStaleBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunSystemActionAsync("prune-stale"), "清理逾時離線分頁");
    private async void SysRefreshIpBtn_Click(object sender, RoutedEventArgs e) => await SafeUiAsync(() => RunSystemActionAsync("refresh-node-ip"), "重測本機出口 IP");

    private void SysOpenWebMonitorBtn_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            Process.Start(new ProcessStartInfo($"http://127.0.0.1:{_port}/monitor") { UseShellExecute = true });
            AppendSysOpsLog($"🌐 已於預設瀏覽器開啟 Web 主控台 (http://127.0.0.1:{_port}/monitor)");
        }
        catch (Exception ex) { ShowToast($"⚠ 無法開啟瀏覽器：{ex.Message}"); }
    }

    private void Open3dDynamicsBtn_Click(object sender, RoutedEventArgs e)
    {
        if (HeaderOptsPopup != null) HeaderOptsPopup.IsOpen = false;
        try
        {
            Process.Start(new ProcessStartInfo($"http://127.0.0.1:{_port}/monitor/3d") { UseShellExecute = true });
            AppendSysOpsLog($"🧊 已於預設瀏覽器開啟 3D 運行動態全景圖 (http://127.0.0.1:{_port}/monitor/3d)");
        }
        catch (Exception ex) { ShowToast($"⚠ 無法開啟瀏覽器：{ex.Message}"); }
    }

    private void SysClearLogBtn_Click(object sender, RoutedEventArgs e)
    {
        _sysOpsLogs.Clear();
        if (DiagOpsLogEmptyText != null) DiagOpsLogEmptyText.Visibility = Visibility.Visible;
    }
}
