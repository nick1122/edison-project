#Requires -Version 5.1
<#
.SYNOPSIS
  Edison Windows 11 Remote Host + Chrome Max-Performance Optimizer (Non-Disruptive)
.DESCRIPTION
  Optimizes power plan (anti-sleep + high performance), disables Windows 11 EcoQoS
  (Efficiency Mode) on running Chrome processes, binds Chrome to the High-Performance
  dedicated GPU (e.g. RTX 5060), applies Chrome Enterprise performance policies, and
  tunes Windows network/multimedia scheduling — WITHOUT restarting live Chrome tabs.
#>

[CmdletBinding()]
param(
  [switch]$SkipLiveBoost
)

$ErrorActionPreference = 'Continue'
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator
)

Write-Host "=== Edison Windows 11 + Chrome Max-Performance Optimizer ===" -ForegroundColor Cyan
Write-Host ("Privileges: " + ($(if ($isAdmin) { "Administrator (full tuning)" } else { "Standard User (HKCU + live process tuning)" })))

# ---------------------------------------------------------------------------
# 1. Ultimate / Best Performance Power Plan & Anti-Sleep (Win 11 S0ix-aware)
# ---------------------------------------------------------------------------
Write-Host "`n[1/5] Ultimate / Best Performance Power Plan & Anti-Sleep..." -ForegroundColor Yellow
try {
  $ultimatePerf = 'e9a42b02-d5df-448d-aa00-03f14749eb61'
  $highPerf     = '8c5e7fda-e8bf-4a9a-9a85-a6e23a8c635c'
  $schemes = (powercfg /list) -join "`n"

  # Try Ultimate Performance first (reuse existing named scheme to avoid creating duplicates), then High Performance
  if ($schemes -match '([0-9a-fA-F-]{36})\s*\((?:Ultimate Performance|終極效能)\)') {
    $ultimatePerf = $Matches[1]
  } elseif ($schemes -notmatch $ultimatePerf) {
    $dupOut = (powercfg /duplicatescheme $ultimatePerf 2>&1) -join "`n"
    if ($dupOut -match '([0-9a-fA-F-]{36})') {
      $ultimatePerf = $Matches[1]
    }
    $schemes = (powercfg /list) -join "`n"
  }
  if ($schemes -match $ultimatePerf) {
    powercfg /setactive $ultimatePerf | Out-Null
    Write-Host "  Activated Ultimate Performance power plan ($ultimatePerf)"
  } else {
    if ($schemes -notmatch $highPerf) {
      powercfg /duplicatescheme $highPerf 2>$null | Out-Null
      $schemes = (powercfg /list) -join "`n"
    }
    if ($schemes -match $highPerf) {
      powercfg /setactive $highPerf | Out-Null
      Write-Host "  Activated High Performance power plan ($highPerf)"
    } else {
      Write-Host "  Modern Standby (S0ix) host detected — tuning active scheme + Best Performance Overlay"
    }
  }

  # Set Windows 11 Power Mode Overlay to Best Performance (ded574b5-45a0-4f42-8737-46345c09c238)
  try {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class EdisonPowerOverlay {
    [DllImport("powrprof.dll", EntryPoint = "PowerSetActiveOverlayScheme")]
    public static extern uint PowerSetActiveOverlayScheme(ref Guid OverlaySchemeGuid);
}
"@ -ErrorAction SilentlyContinue
    $bestPerfOverlay = [Guid]'ded574b5-45a0-4f42-8737-46345c09c238'
    $rc = [EdisonPowerOverlay]::PowerSetActiveOverlayScheme([ref]$bestPerfOverlay)
    Write-Host "  Windows 11 Power Mode Overlay -> Best Performance (rc=$rc)"
  } catch {
    Write-Warning "  Power overlay API skipped: $($_.Exception.Message)"
  }

  # Prevent AC sleep / hibernate / disk spindown / display-off Modern Standby / lid-close sleep
  powercfg /change standby-timeout-ac 0 | Out-Null
  powercfg /change hibernate-timeout-ac 0 | Out-Null
  powercfg /change disk-timeout-ac 0 | Out-Null
  powercfg /change monitor-timeout-ac 0 | Out-Null
  powercfg /setacvalueindex SCHEME_CURRENT SUB_VIDEO VIDEOIDLE 0 2>$null | Out-Null
  powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP STANDBYIDLE 0 2>$null | Out-Null
  powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP HIBERNATEIDLE 0 2>$null | Out-Null
  powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0 2>$null | Out-Null
  # Keep network connected during Modern Standby (safety net)
  powercfg /setacvalueindex SCHEME_CURRENT SUB_NONE F15576E8-98B7-4186-B944-EAFA664402D9 1 2>$null | Out-Null
  # AC CPU: 10% min & 100% max (prevents 24/7 thermal throttling while boosting instantly), Aggressive Boost, Active Cooling
  powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMIN 10 2>$null | Out-Null
  powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMAX 100 2>$null | Out-Null
  powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR be337238-0d82-4146-a960-4f3749d470c7 2 2>$null | Out-Null
  powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR 94d3a615-a899-4ac5-ae2b-e4d8f634367f 1 2>$null | Out-Null
  # Wireless Adapter Power Saving Mode = Maximum Performance (0)
  powercfg /setacvalueindex SCHEME_CURRENT 19cbb8fa-5279-450e-9fac-8a3d5fedd0c1 12bbebe6-58d6-4636-95bb-3217ef867c1a 0 2>$null | Out-Null
  # Disable PCIe Link State Power Management (ASPM) & USB selective suspend on AC
  powercfg /setacvalueindex SCHEME_CURRENT SUB_PCIEXPRESS ASPM 0 2>$null | Out-Null
  powercfg /setacvalueindex SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 0 2>$null | Out-Null
  powercfg /setactive SCHEME_CURRENT | Out-Null
  Write-Host "  Active scheme: $(powercfg /getactivescheme)"

  # Disable "Allow the computer to turn off this device to save power" on Wi-Fi/Ethernet (including Traditional Chinese names)
  if ($isAdmin) {
    $nics = Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'Wi-Fi|Ethernet|乙太網路|無線網路' }
    foreach ($nic in $nics) {
      $pnpId = $nic.PnPDeviceID
      if ($pnpId) {
        $wmiObjs = Get-CimInstance -Namespace root\wmi -ClassName MSPower_DeviceEnable -ErrorAction SilentlyContinue |
          Where-Object { $_.InstanceName -like "$pnpId*" -and $_.Enable -eq $true }
        foreach ($obj in $wmiObjs) {
          Set-CimInstance -InputObject $obj -Property @{ Enable = $false } -ErrorAction SilentlyContinue
          Write-Host "  Disabled NIC power-off saving (non-disruptive): $($nic.Name)"
        }
      }
    }
  }
} catch {
  Write-Warning "  Power plan tuning warning: $($_.Exception.Message)"
}

# ---------------------------------------------------------------------------
# 2. Bind Chrome to Dedicated High-Performance GPU (RTX 5060, GpuPreference=2)
# ---------------------------------------------------------------------------
Write-Host "`n[2/5] Binding Chrome to High-Performance GPU..." -ForegroundColor Yellow
$chromePaths = @(
  'C:\Program Files\Google\Chrome\Application\chrome.exe',
  'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe'
) | Where-Object { Test-Path $_ }

$gpuKey = 'HKCU:\Software\Microsoft\DirectX\UserGpuPreferences'
if (-not (Test-Path $gpuKey)) { New-Item -Path $gpuKey -Force | Out-Null }
foreach ($cp in $chromePaths) {
  Set-ItemProperty -Path $gpuKey -Name $cp -Value 'GpuPreference=2;' -Type String
  Write-Host "  GPU High-Performance set for: $cp"
}

# ---------------------------------------------------------------------------
# 3. Chrome Managed Performance Policies (HKLM if Admin, else HKCU)
# ---------------------------------------------------------------------------
Write-Host "`n[3/5] Applying Chrome Performance Policies..." -ForegroundColor Yellow
$polRoot = if ($isAdmin) { 'HKLM:\SOFTWARE\Policies\Google\Chrome' } else { 'HKCU:\SOFTWARE\Policies\Google\Chrome' }
if (-not (Test-Path $polRoot)) { New-Item -Path $polRoot -Force | Out-Null }

$dwordPolicies = @{
  IntensiveWakeUpThrottlingEnabled      = 0
  HighEfficiencyModeEnabled             = 0
  BatterySaverModeAvailability          = 0
  BackgroundModeEnabled                 = 0
  HardwareAccelerationModeEnabled       = 1
  MetricsReportingEnabled               = 0
  PromotionalTabsEnabled                = 0
  DiskCacheSize                         = 209715200
  NetworkPredictionOptions              = 2
  QuicAllowed                           = 0
  WebRtcEventLogCollectionAllowed       = 0
  SyncDisabled                          = 1
  BrowserSignin                         = 0
  AlternateErrorPagesEnabled            = 0
  AutofillAddressEnabled                = 0
  AutofillCreditCardEnabled             = 0
  SpellcheckEnabled                     = 0
  SearchSuggestEnabled                  = 0
  FeedbackSurveysEnabled                = 0
  UserFeedbackAllowed                   = 0
  ShoppingListEnabled                   = 0
  LiveCaptionEnabled                    = 0
  GenAILocalFoundationalModelSettings   = 1
  TranslateEnabled                      = 0
  PrivacySandboxPromptEnabled           = 0
  PrivacySandboxAdTopicsEnabled         = 0
  PrivacySandboxSiteEnabledAdsEnabled   = 0
  PrivacySandboxAdMeasurementEnabled    = 0
  MediaRecommendationsEnabled           = 0
  DefaultNotificationsSetting           = 2
}

foreach ($kv in $dwordPolicies.GetEnumerator()) {
  Set-ItemProperty -Path $polRoot -Name $kv.Key -Value $kv.Value -Type DWord
}

$stringPolicies = @{
  WebRtcIPHandling = 'disable_non_proxied_udp'
}
foreach ($kv in $stringPolicies.GetEnumerator()) {
  Set-ItemProperty -Path $polRoot -Name $kv.Key -Value $kv.Value -Type String
}

$tabExcKey = Join-Path $polRoot 'TabDiscardingExceptions'
if (-not (Test-Path $tabExcKey)) { New-Item -Path $tabExcKey -Force | Out-Null }
Set-ItemProperty -Path $tabExcKey -Name '1' -Value '*' -Type String

# Allow webl1 game origins to open native 0ms WebSocket to local sync server (127.0.0.1:38945)
# without Chrome 136+ Local Network / Loopback Network Access autoblocking.
foreach ($lnaSub in @('LoopbackNetworkAllowedForUrls', 'LocalNetworkAccessAllowedForUrls')) {
  $lnaKey = Join-Path $polRoot $lnaSub
  if (-not (Test-Path $lnaKey)) { New-Item -Path $lnaKey -Force | Out-Null }
  Set-ItemProperty -Path $lnaKey -Name '1' -Value 'https://[*.]webl1.com' -Type String
  Set-ItemProperty -Path $lnaKey -Name '2' -Value 'https://s2.webl1.com' -Type String
  Set-ItemProperty -Path $lnaKey -Name '3' -Value 'https://s3.webl1.com' -Type String
}
Write-Host "  Policies written to: $polRoot (incl. LoopbackNetworkAllowedForUrls; takes effect automatically or via chrome://policy)"

# ---------------------------------------------------------------------------
# 4. Windows Network & Multimedia Scheduler Tuning (Admin only)
# ---------------------------------------------------------------------------
Write-Host "`n[4/5] Windows Network & Scheduler Tuning..." -ForegroundColor Yellow
if ($isAdmin) {
  $mmKey = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile'
  if (Test-Path $mmKey) {
    Set-ItemProperty -Path $mmKey -Name 'NetworkThrottlingIndex' -Value 0xffffffff -Type DWord
    Set-ItemProperty -Path $mmKey -Name 'SystemResponsiveness' -Value 0 -Type DWord
    Write-Host "  Disabled NetworkThrottlingIndex & set SystemResponsiveness=0"
  }
  netsh int tcp set global autotuninglevel=normal | Out-Null
  netsh int tcp set global rss=enabled | Out-Null
  netsh int tcp set global ecncapability=disabled | Out-Null
  Write-Host "  TCP stack tuned (autotuninglevel=normal, rss=enabled, ecn=disabled)"
} else {
  Write-Host "  Skipped HKLM/netsh tuning (run PowerShell as Administrator to apply)."
}

# ---------------------------------------------------------------------------
# 5. Live Chrome Boost: Disable Win 11 EcoQoS (Efficiency Mode) + AboveNormal
# ---------------------------------------------------------------------------
Write-Host "`n[5/5] Live Chrome Anti-EcoQoS & Priority Boost..." -ForegroundColor Yellow
if (-not $SkipLiveBoost) {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class EdisonWinQoS {
    [StructLayout(LayoutKind.Sequential)]
    public struct PROCESS_POWER_THROTTLING_STATE {
        public uint Version;
        public uint ControlMask;
        public uint StateMask;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetProcessInformation(
        IntPtr hProcess,
        int ProcessInformationClass,
        ref PROCESS_POWER_THROTTLING_STATE ProcessInformation,
        int ProcessInformationSize);

    public static bool DisableEcoQoS(IntPtr handle) {
        var state = new PROCESS_POWER_THROTTLING_STATE {
            Version = 1,
            ControlMask = 1, // PROCESS_POWER_THROTTLING_EXECUTION_SPEED
            StateMask = 0    // 0 = Disable throttling (HighQoS / P-cores)
        };
        return SetProcessInformation(handle, 4, ref state, Marshal.SizeOf(state));
    }
}
"@ -ErrorAction SilentlyContinue

  $boostedCore = 0
  $rendererNormal = 0
  $ecoOff = 0
  $chromeCmdMap = @{}
  foreach ($cp in (Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction SilentlyContinue)) {
    $chromeCmdMap[[int]$cp.ProcessId] = [string]$cp.CommandLine
  }
  foreach ($p in (Get-Process -Name 'chrome' -ErrorAction SilentlyContinue)) {
    try {
      $cmd = $chromeCmdMap[$p.Id]
      # Keep Chrome browser/GPU/NetworkService at AboveNormal; keep renderers at Normal + EcoQoS disabled
      # so 20-50 renderers stay unthrottled on P-cores without starving DWM, SSH tunnels, Tailscale, or server.js.
      $isRenderer = $cmd -and ($cmd -match '--type=renderer')
      if ($isRenderer) {
        if ($p.PriorityClass -ne [System.Diagnostics.ProcessPriorityClass]::Normal) {
          $p.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::Normal
        }
        $rendererNormal++
      } else {
        $p.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::AboveNormal
        $boostedCore++
      }
      if ([EdisonWinQoS]::DisableEcoQoS($p.Handle)) { $ecoOff++ }
    } catch {} finally {
      try { $p.Dispose() } catch {}
    }
  }
  $syncBoosted = 0
  foreach ($np in (Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='EdisonMonitor.exe' OR Name='ssh.exe' OR Name='tailscaled.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'node.exe' -or $_.CommandLine -match 'edison-local-sync|server\.js|wsl-mux' })) {
    $proc = $null
    try {
      $proc = Get-Process -Id $np.ProcessId -ErrorAction SilentlyContinue
      if ($proc) {
        $proc.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::AboveNormal
        [EdisonWinQoS]::DisableEcoQoS($proc.Handle) | Out-Null
        $syncBoosted++
      }
    } catch {} finally {
      if ($proc) { try { $proc.Dispose() } catch {} }
    }
  }
  Write-Host "  Live Chrome tuned: core/GPU/net AboveNormal ($boostedCore), renderers Normal+NoEcoQoS ($rendererNormal), EcoQoS disabled ($ecoOff); control/sync/tunnel procs boosted ($syncBoosted)"
}

Write-Host "`n=== Done! Running Chrome tabs were NOT restarted. ===" -ForegroundColor Green
