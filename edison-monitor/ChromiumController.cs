using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Net.NetworkInformation;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Windows.Automation;

namespace EdisonMonitor;

public sealed class CdpTargetInfo
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("type")] public string Type { get; set; } = "";
    [JsonPropertyName("title")] public string Title { get; set; } = "";
    [JsonPropertyName("url")] public string Url { get; set; } = "";
    [JsonPropertyName("webSocketDebuggerUrl")] public string WebSocketDebuggerUrl { get; set; } = "";
}

public sealed class OsControlResult
{
    public bool Ok { get; set; }
    public string Via { get; set; } = "";
    public int MatchedCount { get; set; }
    public int ReloadedCount { get; set; }
    public string Message { get; set; } = "";
    public List<string> Details { get; set; } = new();
}

public static class ChromiumController
{
    private static readonly HttpClient CdpHttp = new(new SocketsHttpHandler
    {
        UseProxy = false,
        PooledConnectionLifetime = TimeSpan.FromMinutes(5)
    }) { Timeout = TimeSpan.FromMilliseconds(260) };
    private static readonly JsonSerializerOptions JsonOpts = new() { PropertyNameCaseInsensitive = true };

    private static readonly HashSet<string> ChromiumProcs = new(StringComparer.OrdinalIgnoreCase)
    {
        "chrome", "chromium", "msedge", "brave", "vivaldi", "opera", "thorium", "cent", "ungoogled-chromium", "browser"
    };

    private static readonly string[] GameTitleHints =
    {
        "webl1", "web l1", "天堂", "lineage", "l1web", "l1j", "亞丁", "奇岩", "s2.webl1", "s3.webl1", "[s2]", "[s3]", "[s1]", "[s4]"
    };

    private static readonly string[] NonGameExcludeHints =
    {
        "edisonmonitor", "antigravity", "youtube", "gmail", "github", "chatgpt", "gemini", "facebook", "discord", "twitch", "netflix", "google 搜尋", "google search"
    };

    private static readonly string[] ReloadBtnKeywords =
    {
        "重新載入", "reload", "重新整理", "refresh"
    };

    private static readonly string[] StopBtnKeywords =
    {
        "停止", "stop"
    };

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] private static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
    [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    private const int SW_RESTORE = 9;
    private const uint INPUT_KEYBOARD = 1;
    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const ushort VK_CONTROL = 0x11;
    private const ushort VK_R = 0x52;

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint type;
        public InputUnion U;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public nint dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public nint dwExtraInfo;
    }

    private sealed class DiagLog : IDisposable
    {
        private readonly StringBuilder _sb = new(2048);

        public DiagLog(string header)
        {
            _sb.Append("=== ").Append(DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss")).Append(' ').Append(header).Append(" ===\n");
        }

        public void Line(string line)
        {
            var safe = App.RedactSecrets(System.Text.RegularExpressions.Regex.Replace(
                line,
                @"https?://(?!(?:[a-z0-9-]+\.)?webl1\.com(?::\d+)?(?:/|\s|$))[^\s""'<>]+",
                "[redacted-url]",
                System.Text.RegularExpressions.RegexOptions.IgnoreCase));
            _sb.Append('[').Append(DateTime.Now.ToString("HH:mm:ss.fff")).Append("] ").Append(safe).Append('\n');
        }

        public void Dispose()
        {
            try
            {
                var path = App.GetSafeLogPath("EdisonMonitor-uia.log");
                File.WriteAllText(path, _sb.ToString(), Encoding.UTF8);
            }
            catch { }
        }
    }

    internal static bool IsWebL1Url(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return false;
        var s = raw.Trim();
        if (!s.Contains("://", StringComparison.Ordinal))
        {
            if (s.StartsWith("chrome:", StringComparison.OrdinalIgnoreCase)
                || s.StartsWith("edge:", StringComparison.OrdinalIgnoreCase)
                || s.StartsWith("about:", StringComparison.OrdinalIgnoreCase)
                || s.StartsWith("file:", StringComparison.OrdinalIgnoreCase)
                || s.StartsWith("javascript:", StringComparison.OrdinalIgnoreCase))
                return false;
            s = "https://" + s;
        }
        if (!Uri.TryCreate(s, UriKind.Absolute, out var uri)) return false;
        if (!string.Equals(uri.Scheme, "https", StringComparison.OrdinalIgnoreCase)
            && !string.Equals(uri.Scheme, "http", StringComparison.OrdinalIgnoreCase))
            return false;
        var host = uri.Host.TrimEnd('.');
        return host.Equals("webl1.com", StringComparison.OrdinalIgnoreCase)
            || host.EndsWith(".webl1.com", StringComparison.OrdinalIgnoreCase);
    }

    internal static bool IsSafeLoopbackCdpWsUrl(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return false;
        if (!Uri.TryCreate(raw.Trim(), UriKind.Absolute, out var uri)) return false;
        if (!string.Equals(uri.Scheme, "ws", StringComparison.OrdinalIgnoreCase)
            && !string.Equals(uri.Scheme, "wss", StringComparison.OrdinalIgnoreCase))
            return false;
        if (!uri.IsLoopback) return false;
        return uri.Port >= 9222 && uri.Port <= 9230;
    }

    private static bool SleepCancelable(int ms, CancellationToken ct) =>
        ms > 0 && ct.WaitHandle.WaitOne(ms);

    private sealed class WalkedBrowserWindow
    {
        public BrowserWindowInfo Win { get; init; } = null!;
        public bool WasMinimized { get; init; }
        public List<AutomationElement> Tabs { get; init; } = new();
        public List<AutomationElement> Buttons { get; init; } = new();
        public List<AutomationElement> Edits { get; init; } = new();
        public string ActiveAddr { get; init; } = "";
    }

    // =========================================================================
    // Tier 2A: Chrome DevTools Protocol (CDP) — Pure Background, Zero Focus Steal
    // =========================================================================

    public static async Task<List<CdpTargetInfo>> DiscoverCdpGameTargetsAsync(CancellationToken ct = default)
    {
        IEnumerable<int> ports;
        try
        {
            var listening = new HashSet<int>();
            foreach (var ep in IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners())
            {
                if (ep.Port >= 9222 && ep.Port <= 9230) listening.Add(ep.Port);
            }
            if (listening.Count == 0) return new List<CdpTargetInfo>();
            ports = listening;
        }
        catch
        {
            ports = Enumerable.Range(9222, 9); // 9222..9230 fallback
        }

        var tasks = ports.Select(p => QueryCdpPortAsync(p, ct)).ToArray();
        var results = await Task.WhenAll(tasks).ConfigureAwait(false);
        var list = new List<CdpTargetInfo>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var batch in results)
        {
            foreach (var t in batch)
            {
                if (!string.Equals(t.Type, "page", StringComparison.OrdinalIgnoreCase)) continue;
                if (!IsWebL1Url(t.Url)) continue;
                if (!IsSafeLoopbackCdpWsUrl(t.WebSocketDebuggerUrl)) continue;
                if (seen.Add(t.WebSocketDebuggerUrl)) list.Add(t);
            }
        }
        return list;
    }

    private static async Task<List<CdpTargetInfo>> QueryCdpPortAsync(int port, CancellationToken ct)
    {
        try
        {
            using var resp = await CdpHttp.GetAsync($"http://127.0.0.1:{port}/json/list", ct);
            if (!resp.IsSuccessStatusCode) return new List<CdpTargetInfo>();
            var txt = await resp.Content.ReadAsStringAsync(ct);
            return JsonSerializer.Deserialize<List<CdpTargetInfo>>(txt, JsonOpts) ?? new List<CdpTargetInfo>();
        }
        catch
        {
            return new List<CdpTargetInfo>();
        }
    }

    private static string GetElementRuntimeIdKey(AutomationElement el)
    {
        try
        {
            var rid = el.GetRuntimeId();
            if (rid != null && rid.Length > 0) return string.Join(".", rid);
        }
        catch { }
        return "";
    }

    private static async Task<bool> SendCdpCommandAsync(string wsUrl, string jsonCmd, CancellationToken ct)
    {
        if (!IsSafeLoopbackCdpWsUrl(wsUrl)) return false;
        try
        {
            using var ws = new ClientWebSocket();
            using var tmo = CancellationTokenSource.CreateLinkedTokenSource(ct);
            tmo.CancelAfter(TimeSpan.FromSeconds(2));
            await ws.ConnectAsync(new Uri(wsUrl), tmo.Token);
            var bytes = Encoding.UTF8.GetBytes(jsonCmd);
            await ws.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, tmo.Token);
            var buf = new byte[4096];
            using var ms = new MemoryStream();
            WebSocketReceiveResult res;
            do
            {
                res = await ws.ReceiveAsync(new ArraySegment<byte>(buf), tmo.Token);
                if (res.MessageType == WebSocketMessageType.Close) return false;
                if (res.Count > 0) ms.Write(buf, 0, res.Count);
            }
            while (!res.EndOfMessage && ms.Length < 65536);

            bool cmdOk = true;
            if (ms.Length > 0)
            {
                try
                {
                    using var doc = JsonDocument.Parse(ms.ToArray());
                    if (doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty("error", out _))
                        cmdOk = false;
                }
                catch { }
            }
            try
            {
                using var closeCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                closeCts.CancelAfter(500);
                await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "ok", closeCts.Token);
            }
            catch { }
            return cmdOk;
        }
        catch
        {
            return false;
        }
    }

    // =========================================================================
    // Tab 3 Inspector: List ALL Open Chrome / Chromium Tabs + Targeted Actions
    // =========================================================================

    public static async Task<List<ChromiumTabRow>> InspectAllChromiumTabsAsync(
        IReadOnlyCollection<string> knownCharNames,
        CancellationToken ct = default)
    {
        using var diag = new DiagLog("InspectAllChromiumTabsAsync");
        var result = new List<ChromiumTabRow>();

        var cdpTargets = await DiscoverCdpGameTargetsAsync(ct).ConfigureAwait(false);
        diag.Line($"CDP targets found: {cdpTargets.Count}");
        foreach (var t in cdpTargets)
        {
            var matchedChar = knownCharNames.FirstOrDefault(n => !string.IsNullOrWhiteSpace(n) && t.Title.Contains(n, StringComparison.OrdinalIgnoreCase)) ?? "—";
            result.Add(new ChromiumTabRow
            {
                IsSelected = true,
                Via = "CDP",
                ProcName = "CDP",
                WindowHandle = IntPtr.Zero,
                WindowTitle = "(CDP 背景埠)",
                TabTitle = t.Title,
                Url = t.Url,
                CdpWsUrl = t.WebSocketDebuggerUrl,
                IsGameTab = true,
                MatchedCharName = matchedChar
            });
        }

        var uiaRows = await Task.Run(() =>
        {
            var rows = new List<ChromiumTabRow>();
            var wins = EnumChromiumWindows();
            diag.Line($"UIA Chromium windows found: {wins.Count}");
            var (walked, learnedTitles) = WalkWindowsAndLearnTitles(wins, ct, diag);
            foreach (var item in walked)
            {
                if (ct.IsCancellationRequested) break;
                var w = item.Win;
                var safeAddr = IsWebL1Url(item.ActiveAddr) ? item.ActiveAddr : "[non-game]";
                diag.Line($"  Win [{w.ProcName}] HWND={w.Handle} tabs={item.Tabs.Count} addr='{safeAddr}'");
                foreach (var tab in item.Tabs)
                {
                    string tn;
                    try { tn = tab.Current.Name ?? ""; } catch { continue; }
                    if (string.IsNullOrWhiteSpace(tn)) continue;
                    var isSel = IsTabSelected(tab);
                    var isGame = IsGameTabTitle(tn, knownCharNames, learnedTitles)
                                 || (isSel && IsWebL1Url(item.ActiveAddr));
                    var matchedChar = knownCharNames.FirstOrDefault(n => !string.IsNullOrWhiteSpace(n) && n.Length >= 2 && tn.Contains(n, StringComparison.OrdinalIgnoreCase)) ?? "—";
                    rows.Add(new ChromiumTabRow
                    {
                        IsSelected = isGame,
                        Via = "UIA",
                        ProcName = w.ProcName,
                        WindowHandle = w.Handle,
                        WindowTitle = w.Title,
                        RuntimeIdKey = GetElementRuntimeIdKey(tab),
                        TabTitle = tn,
                        Url = isSel ? item.ActiveAddr : "",
                        IsGameTab = isGame,
                        MatchedCharName = matchedChar
                    });
                }
            }
            return rows;
        }, ct).ConfigureAwait(false);

        result.AddRange(uiaRows);
        return result;
    }

    public static async Task<OsControlResult> FocusInspectorTabAsync(ChromiumTabRow row, CancellationToken ct = default)
    {
        if (row.Via == "CDP" && !string.IsNullOrEmpty(row.CdpWsUrl))
        {
            var ok = await SendCdpCommandAsync(row.CdpWsUrl, "{\"id\":1,\"method\":\"Page.bringToFront\"}", ct);
            if (ok)
            {
                await Task.Run(() => SurfaceChromiumWindowContainingTitle(row.TabTitle), ct);
                return new OsControlResult { Ok = true, Via = "CDP", Message = $"👁 已切換至 CDP 分頁：{row.TabTitle}" };
            }
        }

        return await Task.Run(() =>
        {
            if (row.WindowHandle == IntPtr.Zero) return new OsControlResult { Ok = false, Via = "UIA", Message = "⚠ 無效視窗控制代碼" };
            try
            {
                ForceForegroundWindow(row.WindowHandle);
                Thread.Sleep(70);
                var (tabs, _, _) = WalkBrowserChromeWithRetry(row.WindowHandle);
                AutomationElement? hit = null;
                if (!string.IsNullOrEmpty(row.RuntimeIdKey))
                {
                    hit = tabs.FirstOrDefault(t => string.Equals(GetElementRuntimeIdKey(t), row.RuntimeIdKey, StringComparison.Ordinal));
                }
                hit ??= tabs.FirstOrDefault(t =>
                {
                    try { return string.Equals(t.Current.Name, row.TabTitle, StringComparison.OrdinalIgnoreCase); }
                    catch { return false; }
                });
                if (hit != null)
                {
                    SelectTabItem(hit);
                    return new OsControlResult { Ok = true, Via = "UIA", Message = $"👁 已切換至 [{row.ProcName}] {row.TabTitle}" };
                }
                return new OsControlResult { Ok = true, Via = "UIA", Message = $"👁 已前景顯示 [{row.ProcName}] 視窗" };
            }
            catch (Exception ex)
            {
                return new OsControlResult { Ok = false, Via = "UIA", Message = $"⚠ 切換失敗：{ex.Message}" };
            }
        }, ct);
    }

    public static async Task<OsControlResult> ReloadInspectorTabsAsync(
        IReadOnlyList<ChromiumTabRow> selected,
        int staggerMs = 350,
        CancellationToken ct = default)
    {
        if (selected.Count == 0)
            return new OsControlResult { Ok = false, Message = "⚠ 請先勾選至少 1 個分頁" };

        using var diag = new DiagLog($"ReloadInspectorTabsAsync count={selected.Count}");
        int reloaded = 0;
        var cdpList = selected.Where(r => r.Via == "CDP" && !string.IsNullOrEmpty(r.CdpWsUrl)).ToList();
        foreach (var r in cdpList)
        {
            if (ct.IsCancellationRequested) break;
            if (await SendCdpCommandAsync(r.CdpWsUrl, "{\"id\":1,\"method\":\"Page.reload\",\"params\":{\"ignoreCache\":false}}", ct).ConfigureAwait(false))
            {
                reloaded++;
                if (staggerMs > 0) await Task.Delay(staggerMs, ct).ConfigureAwait(false);
            }
        }

        var uiaGroups = selected.Where(r => r.Via == "UIA" && r.WindowHandle != IntPtr.Zero).GroupBy(r => r.WindowHandle).ToList();
        if (uiaGroups.Count > 0)
        {
            reloaded += await Task.Run(() =>
            {
                var prevFg = GetForegroundWindow();
                var cnt = 0;
                try
                {
                    foreach (var grp in uiaGroups)
                    {
                        if (ct.IsCancellationRequested) break;
                        try
                        {
                            var hWnd = grp.Key;
                            ForceForegroundWindow(hWnd);
                            if (SleepCancelable(120, ct)) break;
                            var (tabs, btns, _) = WalkBrowserChromeWithRetry(hWnd);
                            var origSel = tabs.FirstOrDefault(IsTabSelected);

                            var usedRids = new HashSet<string>(StringComparer.Ordinal);
                            foreach (var item in grp)
                            {
                                if (ct.IsCancellationRequested) break;
                                AutomationElement? hit = null;
                                if (!string.IsNullOrEmpty(item.RuntimeIdKey))
                                {
                                    hit = tabs.FirstOrDefault(t => string.Equals(GetElementRuntimeIdKey(t), item.RuntimeIdKey, StringComparison.Ordinal));
                                }
                                hit ??= tabs.FirstOrDefault(t =>
                                {
                                    try
                                    {
                                        var rk = GetElementRuntimeIdKey(t);
                                        if (!string.IsNullOrEmpty(rk) && usedRids.Contains(rk)) return false;
                                        return string.Equals(t.Current.Name, item.TabTitle, StringComparison.OrdinalIgnoreCase);
                                    }
                                    catch { return false; }
                                });
                                if (hit == null || !string.Equals(hit.Current.Name, item.TabTitle, StringComparison.OrdinalIgnoreCase)) continue;
                                var hitRid = GetElementRuntimeIdKey(hit);
                                if (!string.IsNullOrEmpty(hitRid)) usedRids.Add(hitRid);
                                SelectTabItem(hit);
                                if (SleepCancelable(130, ct)) break;
                                if (!IsTabSelected(hit) || !string.Equals(hit.Current.Name, item.TabTitle, StringComparison.OrdinalIgnoreCase)) continue;
                                var (_, curBtns, _) = WalkBrowserChrome(hWnd);
                                var via = TriggerReloadOnWindow(hWnd, curBtns.Count > 0 ? curBtns : btns);
                                diag.Line($"  Inspector reload '{item.TabTitle}' -> {via}");
                                if (!string.IsNullOrEmpty(via))
                                {
                                    cnt++;
                                    if (SleepCancelable(staggerMs, ct)) break;
                                }
                            }
                            if (origSel != null) try { SelectTabItem(origSel); } catch { }
                        }
                        catch (Exception ex) { diag.Line($"  Inspector err: {ex.Message}"); }
                    }
                }
                finally
                {
                    if (prevFg != IntPtr.Zero) try { ForceForegroundWindow(prevFg); } catch { }
                }
                return cnt;
            }, ct).ConfigureAwait(false);
        }

        return new OsControlResult
        {
            Ok = reloaded > 0,
            Via = cdpList.Count > 0 && uiaGroups.Count == 0 ? "CDP" : "UIA",
            MatchedCount = selected.Count,
            ReloadedCount = reloaded,
            Message = reloaded > 0 ? $"🔄 已成功重整 {reloaded}/{selected.Count} 個勾選分頁" : "⚠ 無法重整已勾選的分頁"
        };
    }

    // =========================================================================
    // Public High-Level Operations (CDP first -> Windows UI Automation fallback)
    // =========================================================================

    public static async Task<OsControlResult> FocusGameTabAsync(string charName, string? tabTitle, string? server, CancellationToken ct = default)
    {
        var srvTag = string.IsNullOrWhiteSpace(server) ? "" : $"[{server.Trim().ToUpperInvariant()}]";

        var cdpTargets = await DiscoverCdpGameTargetsAsync(ct);
        var cdpHit = FindBestCdpTarget(cdpTargets, charName, tabTitle, srvTag);
        if (cdpHit != null)
        {
            var ok = await SendCdpCommandAsync(cdpHit.WebSocketDebuggerUrl, "{\"id\":1,\"method\":\"Page.bringToFront\"}", ct);
            if (ok)
            {
                await Task.Run(() => SurfaceChromiumWindowContainingTitle(cdpHit.Title), ct);
                return new OsControlResult { Ok = true, Via = "CDP", MatchedCount = 1, Message = $"👁 已透過 CDP 切換至分頁：{cdpHit.Title}" };
            }
        }

        return await Task.Run(() => FocusTabViaUia(charName, tabTitle, srvTag), ct);
    }

    public static async Task<OsControlResult> ReloadAllGameTabsAsync(
        IReadOnlyCollection<string> knownCharNames,
        IReadOnlyCollection<string>? skipCharNames = null,
        int staggerMs = 350,
        CancellationToken ct = default)
    {
        var userSkipSet = new HashSet<string>(
            (skipCharNames ?? Array.Empty<string>()).Where(s => !string.IsNullOrWhiteSpace(s)),
            StringComparer.OrdinalIgnoreCase);
        var cdpHandledExactTitles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        // 1. Try CDP first (handles CDP windows silently in background)
        var cdpTargets = await DiscoverCdpGameTargetsAsync(ct).ConfigureAwait(false);
        var cdpReloaded = 0;
        var cdpSkipped = 0;
        var details = new List<string>();
        if (cdpTargets.Count > 0)
        {
            foreach (var t in cdpTargets)
            {
                if (ct.IsCancellationRequested) break;
                var cleanT = CleanTabName(t.Title);
                if (userSkipSet.Any(sn => t.Title.Contains(sn, StringComparison.OrdinalIgnoreCase)))
                {
                    if (!string.IsNullOrWhiteSpace(cleanT)) cdpHandledExactTitles.Add(cleanT);
                    cdpSkipped++;
                    details.Add($"跳過：{t.Title}");
                    continue;
                }
                if (await SendCdpCommandAsync(t.WebSocketDebuggerUrl, "{\"id\":1,\"method\":\"Page.reload\",\"params\":{\"ignoreCache\":false}}", ct).ConfigureAwait(false))
                {
                    if (!string.IsNullOrWhiteSpace(cleanT)) cdpHandledExactTitles.Add(cleanT);
                    cdpReloaded++;
                    details.Add($"CDP F5：{t.Title}");
                    if (staggerMs > 0) await Task.Delay(staggerMs, ct).ConfigureAwait(false);
                }
            }
        }

        // 2. Also scan non-CDP Chrome / Chromium windows via UIA (exact CDP-handled titles are isolated from userSkipSet so PK skip & generic titles cannot poison each other)
        var uiaRes = await Task.Run(() => ReloadTabsViaUia(knownCharNames, onlyCharName: null, onlyTabTitle: null, onlySrvTag: null, userSkipSet, staggerMs, ct, cdpHandledExactTitles), ct).ConfigureAwait(false);
        if (cdpTargets.Count > 0)
        {
            var totalReloaded = cdpReloaded + uiaRes.ReloadedCount;
            var totalMatched = cdpTargets.Count + uiaRes.MatchedCount;
            details.AddRange(uiaRes.Details);
            if (totalReloaded > 0)
            {
                var via = uiaRes.ReloadedCount > 0 ? "CDP+UIA" : "CDP";
                return new OsControlResult
                {
                    Ok = true,
                    Via = via,
                    MatchedCount = totalMatched,
                    ReloadedCount = totalReloaded,
                    Details = details,
                    Message = $"🔄 已透過 {via} 重整 {totalReloaded}/{totalMatched} 個遊戲分頁"
                };
            }
            if (cdpSkipped > 0 && uiaRes.MatchedCount == 0)
            {
                return new OsControlResult
                {
                    Ok = true,
                    Via = "CDP",
                    MatchedCount = cdpTargets.Count,
                    ReloadedCount = 0,
                    Details = details,
                    Message = $"⏭ 已依設定跳過 {cdpSkipped} 個 PK／豁免 CDP 遊戲分頁"
                };
            }
        }
        return uiaRes;
    }

    public static async Task<OsControlResult> ReloadSingleGameTabAsync(
        string charName,
        string? tabTitle,
        string? server,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(charName))
            return new OsControlResult { Ok = false, Message = "缺少角色名稱，未重整分頁" };
        var srvTag = string.IsNullOrWhiteSpace(server) ? "" : $"[{server.Trim().ToUpperInvariant()}]";

        var cdpTargets = await DiscoverCdpGameTargetsAsync(ct);
        var hit = FindBestCdpTarget(cdpTargets, charName, tabTitle, srvTag);
        if (hit != null)
        {
            var ok = await SendCdpCommandAsync(hit.WebSocketDebuggerUrl, "{\"id\":1,\"method\":\"Page.reload\",\"params\":{\"ignoreCache\":false}}", ct);
            if (ok)
                return new OsControlResult { Ok = true, Via = "CDP", MatchedCount = 1, ReloadedCount = 1, Message = $"🔄 已透過 CDP 背景重整：{hit.Title}" };
        }

        var known = string.IsNullOrWhiteSpace(charName) ? Array.Empty<string>() : new[] { charName };
        return await Task.Run(() => ReloadTabsViaUia(known, charName, tabTitle, srvTag, new HashSet<string>(), staggerMs: 0, ct), ct);
    }

    private static CdpTargetInfo? FindBestCdpTarget(List<CdpTargetInfo> targets, string charName, string? tabTitle, string srvTag)
    {
        if (targets.Count == 0) return null;
        if (!string.IsNullOrWhiteSpace(tabTitle))
        {
            var exact = targets.FirstOrDefault(t => string.Equals(t.Title, tabTitle, StringComparison.OrdinalIgnoreCase));
            if (exact != null) return exact;
        }
        if (!string.IsNullOrWhiteSpace(charName) && !string.IsNullOrWhiteSpace(srvTag))
        {
            var exactChar = targets.FirstOrDefault(t =>
                t.Title.Contains(srvTag, StringComparison.OrdinalIgnoreCase) &&
                t.Title.Contains(charName, StringComparison.OrdinalIgnoreCase));
            if (exactChar != null) return exactChar;
        }
        if (!string.IsNullOrWhiteSpace(charName))
        {
            var byName = targets.FirstOrDefault(t => t.Title.Contains(charName, StringComparison.OrdinalIgnoreCase));
            if (byName != null) return byName;
        }
        return null;
    }

    // =========================================================================
    // Tier 2B: Windows UI Automation — Fast BFS Non-Document TreeWalker + Lazy Hydration
    // =========================================================================

    private sealed class BrowserWindowInfo
    {
        public IntPtr Handle { get; init; }
        public string ProcName { get; init; } = "";
        public string Title { get; init; } = "";
    }

    private static List<BrowserWindowInfo> EnumChromiumWindows()
    {
        var list = new List<BrowserWindowInfo>();
        EnumWindows((hWnd, lParam) =>
        {
            if (!IsWindowVisible(hWnd)) return true;
            var cls = new StringBuilder(128);
            _ = GetClassName(hWnd, cls, cls.Capacity);
            var clsStr = cls.ToString();
            if (clsStr != "Chrome_WidgetWin_1" && clsStr != "Chrome_WidgetWin_0") return true;

            var titleSb = new StringBuilder(256);
            _ = GetWindowText(hWnd, titleSb, titleSb.Capacity);
            if (titleSb.Length == 0) return true;

            _ = GetWindowThreadProcessId(hWnd, out var pid);
            string procName;
            try
            {
                using var p = Process.GetProcessById((int)pid);
                procName = p.ProcessName;
            }
            catch { return true; }

            if (!ChromiumProcs.Contains(procName) &&
                !procName.Contains("chrom", StringComparison.OrdinalIgnoreCase) &&
                !procName.Contains("edge", StringComparison.OrdinalIgnoreCase) &&
                !procName.Contains("brave", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }

            list.Add(new BrowserWindowInfo
            {
                Handle = hWnd,
                ProcName = procName,
                Title = titleSb.ToString()
            });
            return true;
        }, IntPtr.Zero);
        return list;
    }

    /// <summary>
    /// BFS UIA walk over browser chrome ONLY (strictly skips ControlType.Document & Bookmarks so TabStrip & Toolbar are reached in &lt;15ms!).
    /// </summary>
    private static (List<AutomationElement> tabs, List<AutomationElement> buttons, List<AutomationElement> edits) WalkBrowserChrome(
        IntPtr hWnd,
        int maxNodes = 2500)
    {
        var tabItems = new List<AutomationElement>();
        var buttons = new List<AutomationElement>();
        var edits = new List<AutomationElement>();

        AutomationElement root;
        try { root = AutomationElement.FromHandle(hWnd); }
        catch { return (tabItems, buttons, edits); }

        var walker = TreeWalker.ControlViewWalker;
        var queue = new Queue<AutomationElement>();
        queue.Enqueue(root);
        var visited = 0;

        while (queue.Count > 0 && visited < maxNodes)
        {
            var cur = queue.Dequeue();
            visited++;

            ControlType? ct;
            string curName = "";
            try
            {
                ct = cur.Current.ControlType;
                if (ct == ControlType.ToolBar || ct == ControlType.Pane)
                    curName = cur.Current.Name ?? "";
            }
            catch { continue; }

            // Strictly skip heavy web content DOM, menus, and bookmarks bars!
            if (ct == ControlType.Document || ct == ControlType.Menu || ct == ControlType.MenuBar) continue;
            if ((ct == ControlType.ToolBar || ct == ControlType.Pane) &&
                (curName.Contains("書籤", StringComparison.OrdinalIgnoreCase) || curName.Contains("bookmark", StringComparison.OrdinalIgnoreCase)))
                continue;

            if (ct == ControlType.TabItem)
            {
                tabItems.Add(cur);
                continue; // Don't descend into the close 'X' button inside each TabItem
            }
            if (ct == ControlType.Button) buttons.Add(cur);
            else if (ct == ControlType.Edit) edits.Add(cur);

            AutomationElement? child;
            try { child = walker.GetFirstChild(cur); }
            catch { continue; }

            while (child != null)
            {
                queue.Enqueue(child);
                try { child = walker.GetNextSibling(child); }
                catch { break; }
            }
        }

        return (tabItems, buttons, edits);
    }

    /// <summary>
    /// Handles Chromium's lazy UIA tree hydration (first WM_GETOBJECT wakes up Chromium's accessibility tree asynchronously!).
    /// </summary>
    private static (List<AutomationElement> tabs, List<AutomationElement> buttons, List<AutomationElement> edits) WalkBrowserChromeWithRetry(IntPtr hWnd)
    {
        var res = WalkBrowserChrome(hWnd);
        if (res.tabs.Count == 0)
        {
            Thread.Sleep(180);
            res = WalkBrowserChrome(hWnd);
        }
        return res;
    }

    private static bool IsTabSelected(AutomationElement tab)
    {
        try
        {
            return tab.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var spObj)
                   && spObj is SelectionItemPattern sp
                   && sp.Current.IsSelected;
        }
        catch { return false; }
    }

    private static string ReadAddressBarUrl(List<AutomationElement> edits)
    {
        foreach (var ed in edits)
        {
            try
            {
                var name = ed.Current.Name ?? "";
                if (!name.Contains("網址", StringComparison.OrdinalIgnoreCase) &&
                    !name.Contains("address", StringComparison.OrdinalIgnoreCase) &&
                    !name.Contains("搜尋", StringComparison.OrdinalIgnoreCase) &&
                    !name.Contains("url", StringComparison.OrdinalIgnoreCase))
                    continue;
                if (ed.TryGetCurrentPattern(ValuePattern.Pattern, out var vpObj) && vpObj is ValuePattern vp)
                {
                    var val = vp.Current.Value ?? "";
                    if (!string.IsNullOrWhiteSpace(val)) return val;
                }
            }
            catch { }
        }
        return "";
    }

    /// <summary>
    /// Walks each Chromium window ONCE and auto-discovers real game tab titles from windows whose active Address Bar URL contains webl1.com.
    /// </summary>
    private static (List<WalkedBrowserWindow> walked, HashSet<string> learnedTitles) WalkWindowsAndLearnTitles(
        List<BrowserWindowInfo> wins,
        CancellationToken ct,
        DiagLog? diag)
    {
        var walked = new List<WalkedBrowserWindow>(wins.Count);
        var learned = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var w in wins)
        {
            if (ct.IsCancellationRequested) break;
            try
            {
                var wasMin = IsIconic(w.Handle);
                var (tabs, btns, edits) = WalkBrowserChromeWithRetry(w.Handle);
                var addr = ReadAddressBarUrl(edits);
                walked.Add(new WalkedBrowserWindow
                {
                    Win = w,
                    WasMinimized = wasMin,
                    Tabs = tabs,
                    Buttons = btns,
                    Edits = edits,
                    ActiveAddr = addr
                });
                if (addr.Contains("webl1.com", StringComparison.OrdinalIgnoreCase))
                {
                    var selTab = tabs.FirstOrDefault(IsTabSelected);
                    if (selTab != null)
                    {
                        var tn = CleanTabName(selTab.Current.Name ?? "");
                        if (tn.Length >= 2)
                        {
                            learned.Add(tn);
                            diag?.Line($"  Auto-learned game tab title from URL '{addr}': '{tn}'");
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                diag?.Line($"  Walk win err [{w.ProcName}] HWND={w.Handle}: {ex.Message}");
            }
        }
        return (walked, learned);
    }

    private static string CleanTabName(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "";
        // Strip Chrome suffixes like " - 記憶體使用量：...", " - 音訊播放中", " - Audio playing"
        var s = raw.Trim();
        var dashIdx = s.IndexOf(" - 記憶體", StringComparison.OrdinalIgnoreCase);
        if (dashIdx > 1) s = s[..dashIdx].Trim();
        dashIdx = s.IndexOf(" - Memory", StringComparison.OrdinalIgnoreCase);
        if (dashIdx > 1) s = s[..dashIdx].Trim();
        dashIdx = s.IndexOf(" - 正在播放", StringComparison.OrdinalIgnoreCase);
        if (dashIdx > 1) s = s[..dashIdx].Trim();
        dashIdx = s.IndexOf(" - Audio", StringComparison.OrdinalIgnoreCase);
        if (dashIdx > 1) s = s[..dashIdx].Trim();
        return s;
    }

    private static bool IsGameTabTitle(string tabName, IReadOnlyCollection<string> knownCharNames, HashSet<string>? learnedTitles = null)
    {
        if (string.IsNullOrWhiteSpace(tabName)) return false;
        var clean = CleanTabName(tabName);

        if (learnedTitles != null && learnedTitles.Count > 0)
        {
            foreach (var lt in learnedTitles)
                if (clean.Equals(lt, StringComparison.OrdinalIgnoreCase) || clean.Contains(lt, StringComparison.OrdinalIgnoreCase))
                    return true;
        }

        foreach (var cn in knownCharNames)
        {
            if (string.IsNullOrWhiteSpace(cn) || cn.Length < 2) continue;
            if (clean.Contains(cn, StringComparison.OrdinalIgnoreCase) &&
                (clean.Contains("[S", StringComparison.OrdinalIgnoreCase) ||
                 GameTitleHints.Any(h => clean.Contains(h, StringComparison.OrdinalIgnoreCase))))
            {
                return true;
            }
        }

        if (!clean.Contains("webl1", StringComparison.OrdinalIgnoreCase) &&
            NonGameExcludeHints.Any(ex => clean.Contains(ex, StringComparison.OrdinalIgnoreCase)))
        {
            return false;
        }

        if (GameTitleHints.Any(h => clean.Contains(h, StringComparison.OrdinalIgnoreCase)))
            return true;

        return false;
    }

    private static int ScoreSingleTabMatch(string tabName, string charName, string? tabTitle, string? srvTag)
    {
        if (string.IsNullOrWhiteSpace(tabName)) return 0;
        var clean = CleanTabName(tabName);
        if (!string.IsNullOrWhiteSpace(tabTitle) && clean.Contains(tabTitle, StringComparison.OrdinalIgnoreCase))
            return 100;
        if (!string.IsNullOrWhiteSpace(charName) && !string.IsNullOrWhiteSpace(srvTag) &&
            clean.Contains(srvTag, StringComparison.OrdinalIgnoreCase) &&
            clean.Contains(charName, StringComparison.OrdinalIgnoreCase))
            return 95;
        if (!string.IsNullOrWhiteSpace(charName) && clean.Contains(charName, StringComparison.OrdinalIgnoreCase))
        {
            if (GameTitleHints.Any(h => clean.Contains(h, StringComparison.OrdinalIgnoreCase))) return 80;
            return 50;
        }
        return 0;
    }

    private static bool SelectTabItem(AutomationElement tab)
    {
        try
        {
            if (tab.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var spObj) && spObj is SelectionItemPattern sp)
            {
                sp.Select();
                return true;
            }
        }
        catch { }
        try
        {
            if (tab.TryGetCurrentPattern(InvokePattern.Pattern, out var ipObj) && ipObj is InvokePattern ip)
            {
                ip.Invoke();
                return true;
            }
        }
        catch { }
        return false;
    }

    private static bool SendCtrlR(IntPtr expectedHwnd)
    {
        // Safety guard: ONLY send Ctrl+R if target Chromium window is genuinely the foreground window!
        if (GetForegroundWindow() != expectedHwnd)
        {
            ForceForegroundWindow(expectedHwnd);
            Thread.Sleep(80);
            if (GetForegroundWindow() != expectedHwnd) return false;
        }

        var inputs = new INPUT[4];
        inputs[0].type = INPUT_KEYBOARD;
        inputs[0].U.ki.wVk = VK_CONTROL;
        inputs[1].type = INPUT_KEYBOARD;
        inputs[1].U.ki.wVk = VK_R;
        inputs[2].type = INPUT_KEYBOARD;
        inputs[2].U.ki.wVk = VK_R;
        inputs[2].U.ki.dwFlags = KEYEVENTF_KEYUP;
        inputs[3].type = INPUT_KEYBOARD;
        inputs[3].U.ki.wVk = VK_CONTROL;
        inputs[3].U.ki.dwFlags = KEYEVENTF_KEYUP;

        var sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<INPUT>());
        return sent == inputs.Length;
    }

    /// <summary>
    /// Reloads the active tab of a Chromium window:
    /// 1) Preferred: UIA InvokePattern on Chromium's native Toolbar Reload button (bypasses game F5 hotbar capture!)
    /// 2) Fallback: Hardware SendInput(Ctrl+R) to the focused Chromium window (also bypasses game F5 hotbar capture!)
    /// </summary>
    private static string TriggerReloadOnWindow(IntPtr hWnd, List<AutomationElement> buttons)
    {
        // Pass 1: Prefer finding Chromium's native Toolbar Reload button FIRST (never fooled by unrelated media/extension Stop buttons)
        foreach (var btn in buttons)
        {
            string name;
            try { name = btn.Current.Name ?? ""; }
            catch { continue; }
            if (string.IsNullOrWhiteSpace(name)) continue;

            if (ReloadBtnKeywords.Any(k => name.Contains(k, StringComparison.OrdinalIgnoreCase)))
            {
                try
                {
                    if (btn.TryGetCurrentPattern(InvokePattern.Pattern, out var ipObj) && ipObj is InvokePattern ip)
                    {
                        ip.Invoke();
                        return $"UIA-Btn({name})";
                    }
                }
                catch { }
            }
        }

        // Pass 2: Only if no Reload button exists, check for explicit page-load Stop button (strictly exclude generic short "Stop" buttons from media/extensions)
        foreach (var btn in buttons)
        {
            string name;
            try { name = btn.Current.Name ?? ""; }
            catch { continue; }
            if (string.IsNullOrWhiteSpace(name)) continue;

            if (StopBtnKeywords.Any(k => name.Contains(k, StringComparison.OrdinalIgnoreCase)) &&
                (name.Contains("載入", StringComparison.OrdinalIgnoreCase) || name.Contains("load", StringComparison.OrdinalIgnoreCase) || name.Contains("重新", StringComparison.OrdinalIgnoreCase)))
            {
                return "already-loading";
            }
        }

        if (SendCtrlR(hWnd))
            return "SendInput(Ctrl+R)";

        return "";
    }

    private static void ForceForegroundWindow(IntPtr hWnd)
    {
        if (hWnd == IntPtr.Zero) return;
        try
        {
            if (IsIconic(hWnd)) ShowWindow(hWnd, SW_RESTORE);
            var fg = GetForegroundWindow();
            var fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out _) : 0;
            var curThread = GetCurrentThreadId();
            var attached = false;
            if (fgThread != 0 && fgThread != curThread)
                attached = AttachThreadInput(curThread, fgThread, true);
            try
            {
                BringWindowToTop(hWnd);
                SetForegroundWindow(hWnd);
            }
            finally
            {
                if (attached) AttachThreadInput(curThread, fgThread, false);
            }
        }
        catch { }
    }

    private static void SurfaceChromiumWindowContainingTitle(string titlePart)
    {
        if (string.IsNullOrWhiteSpace(titlePart)) return;
        foreach (var w in EnumChromiumWindows())
        {
            if (w.Title.Contains(titlePart, StringComparison.OrdinalIgnoreCase))
            {
                ForceForegroundWindow(w.Handle);
                return;
            }
        }
    }

    private static OsControlResult FocusTabViaUia(string charName, string? tabTitle, string srvTag)
    {
        var wins = EnumChromiumWindows();
        if (wins.Count == 0)
            return new OsControlResult { Ok = false, Via = "UIA", Message = "⚠ 找不到開啟中的 Chrome / Chromium 視窗" };

        IntPtr bestHwnd = IntPtr.Zero;
        AutomationElement? bestTab = null;
        string bestProc = "";
        string bestName = "";
        int bestScore = 0;

        foreach (var w in wins)
        {
            try
            {
                var (tabs, _, _) = WalkBrowserChromeWithRetry(w.Handle);
                foreach (var tab in tabs)
                {
                    string tn;
                    try { tn = tab.Current.Name ?? ""; } catch { continue; }
                    var sc = ScoreSingleTabMatch(tn, charName, tabTitle, srvTag);
                    if (sc > bestScore)
                    {
                        bestScore = sc;
                        bestHwnd = w.Handle;
                        bestTab = tab;
                        bestProc = w.ProcName;
                        bestName = tn;
                    }
                }
            }
            catch { }
        }

        if (bestTab != null && bestHwnd != IntPtr.Zero)
        {
            ForceForegroundWindow(bestHwnd);
            Thread.Sleep(60);
            SelectTabItem(bestTab);
            return new OsControlResult { Ok = true, Via = "UIA", MatchedCount = 1, Message = $"👁 已切換至 [{bestProc}] 分頁：{bestName}" };
        }

        return new OsControlResult
        {
            Ok = false,
            Via = "UIA",
            Message = $"⚠ 找不到含「{charName}」標題的分頁（請先到「🌐 Chromium 分頁管理」掃描重整升級 7.0.165）"
        };
    }

    private static OsControlResult ReloadTabsViaUia(
        IReadOnlyCollection<string> knownCharNames,
        string? onlyCharName,
        string? onlyTabTitle,
        string? onlySrvTag,
        HashSet<string> skipCharNames,
        int staggerMs,
        CancellationToken ct,
        HashSet<string>? cdpHandledExactTitles = null)
    {
        using var diag = new DiagLog($"ReloadTabsViaUia onlyChar='{onlyCharName ?? ""}' known={knownCharNames.Count}");
        var wins = EnumChromiumWindows();
        diag.Line($"Chromium windows found: {wins.Count}");
        if (wins.Count == 0)
        {
            return new OsControlResult
            {
                Ok = false,
                Via = "UIA",
                Message = "⚠ 找不到開啟中的 Chrome / Chromium 視窗"
            };
        }

        var (walkedWindows, learnedTitles) = WalkWindowsAndLearnTitles(wins, ct, diag);
        var prevFg = GetForegroundWindow();
        int totalTabsScanned = 0, matched = 0, reloaded = 0;
        var details = new List<string>();

        try
        {
            foreach (var item in walkedWindows)
            {
                if (ct.IsCancellationRequested) break;
                var w = item.Win;
                try
                {
                    var wasMinimized = item.WasMinimized;
                    var tabs = item.Tabs;
                    var btns = item.Buttons;
                    var activeAddr = item.ActiveAddr;
                    totalTabsScanned += tabs.Count;
                    var safeActiveAddr = IsWebL1Url(activeAddr) ? activeAddr : "[non-game]";
                    diag.Line($"Win [{w.ProcName}] HWND={w.Handle} min={wasMinimized} tabs={tabs.Count} btns={btns.Count} addr='{safeActiveAddr}'");

                    var targets = new List<(AutomationElement tab, string name)>();
                    if (!string.IsNullOrWhiteSpace(onlyCharName))
                    {
                        AutomationElement? topTab = null;
                        string topName = "";
                        int topScore = 0;
                        foreach (var tab in tabs)
                        {
                            string tn;
                            try { tn = tab.Current.Name ?? ""; } catch { continue; }
                            var sc = ScoreSingleTabMatch(tn, onlyCharName, onlyTabTitle, onlySrvTag);
                            if (sc > topScore) { topScore = sc; topTab = tab; topName = tn; }
                        }
                        if (topTab != null) targets.Add((topTab, topName));
                    }
                    else
                    {
                        foreach (var tab in tabs)
                        {
                            string tn;
                            try { tn = tab.Current.Name ?? ""; } catch { continue; }
                            var byTitle = IsGameTabTitle(tn, knownCharNames, learnedTitles);
                            var byActiveUrl = IsTabSelected(tab) && IsWebL1Url(activeAddr);
                            if (byTitle || byActiveUrl) diag.Line($"   Tab '{tn}' byTitle={byTitle} byActiveUrl={byActiveUrl}");
                            if (!byTitle && !byActiveUrl) continue;
                            var cleanTn = CleanTabName(tn);
                            if (cdpHandledExactTitles != null && !string.IsNullOrWhiteSpace(cleanTn) && cdpHandledExactTitles.Contains(cleanTn))
                            {
                                continue;
                            }
                            if (skipCharNames.Any(sn => !string.IsNullOrWhiteSpace(sn) && tn.Contains(sn, StringComparison.OrdinalIgnoreCase)))
                            {
                                details.Add($"跳過：[{w.ProcName}] {tn}");
                                continue;
                            }
                            targets.Add((tab, tn));
                        }
                    }

                    if (targets.Count == 0) continue;
                    matched += targets.Count;

                    // Bring Chromium window forward so toolbar InvokePattern & Ctrl+R work reliably even if minimized/occluded
                    ForceForegroundWindow(w.Handle);
                    if (SleepCancelable(wasMinimized ? 180 : 90, ct)) break;

                    var origSelected = tabs.FirstOrDefault(IsTabSelected);

                    foreach (var (tab, tn) in targets)
                    {
                        if (ct.IsCancellationRequested) break;
                        SelectTabItem(tab);
                        if (SleepCancelable(130, ct)) break;

                        var (_, curBtns, curEdits) = WalkBrowserChrome(w.Handle);
                        var addr = ReadAddressBarUrl(curEdits);
                        if (!string.IsNullOrWhiteSpace(addr) &&
                            (addr.Contains('.') || addr.StartsWith("http", StringComparison.OrdinalIgnoreCase) || addr.StartsWith("chrome", StringComparison.OrdinalIgnoreCase)) &&
                            !IsWebL1Url(addr))
                        {
                            diag.Line($"   SKIP non-game tab");
                            details.Add("安全略過非遊戲網址");
                            continue;
                        }

                        var via = TriggerReloadOnWindow(w.Handle, curBtns.Count > 0 ? curBtns : btns);
                        diag.Line($"   RELOAD tab '{tn}' addr='{addr}' via='{via}'");
                        if (!string.IsNullOrEmpty(via))
                        {
                            reloaded++;
                            details.Add($"[{w.ProcName}] {via}：{tn}");
                            if (SleepCancelable(staggerMs, ct)) break;
                        }
                    }

                    if (origSelected != null && string.IsNullOrWhiteSpace(onlyCharName))
                    {
                        try { SelectTabItem(origSelected); } catch { }
                    }
                }
                catch (Exception ex) { diag.Line($"Win loop err: {ex.Message}"); }
            }
        }
        finally
        {
            if (prevFg != IntPtr.Zero && string.IsNullOrWhiteSpace(onlyCharName))
            {
                try { ForceForegroundWindow(prevFg); } catch { }
            }
        }

        if (reloaded > 0)
        {
            return new OsControlResult
            {
                Ok = true,
                Via = "UIA",
                MatchedCount = matched,
                ReloadedCount = reloaded,
                Details = details,
                Message = $"🖥 已重整 {reloaded}/{matched} 個遊戲分頁（掃描 {wins.Count} 視窗 / {totalTabsScanned} 分頁）"
            };
        }

        return new OsControlResult
        {
            Ok = false,
            Via = "UIA",
            MatchedCount = matched,
            ReloadedCount = 0,
            Details = details,
            Message = matched == 0
                ? $"⚠ 掃描 {wins.Count} 個視窗 / {totalTabsScanned} 個分頁未自動辨識出遊戲標題（請點「🌐 Chromium 分頁管理」直接勾選重整！）"
                : $"⚠ 命中 {matched} 個遊戲分頁但觸發重整失敗（請確認瀏覽器未以系統管理員身分執行導致權限隔離）"
        };
    }
}
