#!/usr/bin/env bash
# Edison Linux VPS / WSL2 Non-Disruptive Performance & Stability Optimizer
# - Never kills or restarts live Chrome game tabs.
# - Tunes kernel VM/network sysctls, OOM killer priority protection, and live process nice values.
set -euo pipefail

echo "=== Edison Linux Host Optimizer (Non-Disruptive) ==="

is_root=0
if [ "$(id -u)" -eq 0 ]; then
  is_root=1
fi

apply_sysctl() {
  local key="$1" val="$2"
  if [ "$is_root" -eq 1 ]; then
    sysctl -w "${key}=${val}" >/dev/null 2>&1 && echo "  sysctl ${key}=${val}" || true
  elif command -v sudo >/dev/null 2>&1; then
    sudo -n sysctl -w "${key}=${val}" >/dev/null 2>&1 && echo "  sysctl ${key}=${val}" || true
  fi
}

echo "[1/3] Kernel VM & Network Tuning..."
apply_sysctl vm.swappiness 15
apply_sysctl vm.vfs_cache_pressure 50
apply_sysctl vm.dirty_background_ratio 5
apply_sysctl vm.dirty_ratio 15
apply_sysctl fs.inotify.max_user_watches 524288
apply_sysctl net.core.rmem_max 16777216
apply_sysctl net.core.wmem_max 16777216
apply_sysctl net.ipv4.tcp_keepalive_time 300
apply_sysctl net.ipv4.tcp_keepalive_intvl 30
apply_sysctl net.ipv4.tcp_keepalive_probes 5

echo "[2/3] Live Process Priority & OOM Killer Protection..."
set_oom_and_nice() {
  local pid="$1" nice_val="$2" oom_val="$3"
  [ -d "/proc/$pid" ] || return 0
  if [ "$is_root" -eq 1 ]; then
    renice -n "$nice_val" -p "$pid" >/dev/null 2>&1 || true
    [ -w "/proc/$pid/oom_score_adj" ] && echo "$oom_val" > "/proc/$pid/oom_score_adj" 2>/dev/null || true
  elif command -v sudo >/dev/null 2>&1; then
    sudo -n renice -n "$nice_val" -p "$pid" >/dev/null 2>&1 || true
    sudo -n sh -c "echo '$oom_val' > /proc/$pid/oom_score_adj" 2>/dev/null || true
  fi
}

node_cnt=0
for p in $(pgrep -f 'edison-local-sync/server\.js|wsl-mux-linux\.pl' 2>/dev/null || true); do
  set_oom_and_nice "$p" -5 -500
  node_cnt=$((node_cnt + 1))
done

sshd_cnt=0
for p in $(pgrep -x sshd 2>/dev/null || true); do
  set_oom_and_nice "$p" -2 -500
  sshd_cnt=$((sshd_cnt + 1))
done

# Deprioritize Chrome Remote Desktop video host so idle remote encoding never steals CPU from game tabs or sync server
crd_cnt=0
for p in $(pgrep -f 'chrome-remote-desktop-host' 2>/dev/null || true); do
  set_oom_and_nice "$p" 15 100
  crd_cnt=$((crd_cnt + 1))
done

# Normalize Chrome browser/GPU to nice 0 (instead of inherited CRD nice 10), and mark renderers OOM +200
# so any extreme memory event evicts a single renderer rather than sshd or edison-local-sync.
chr_core=0
chr_rend=0
for p in $(pgrep -f '/opt/google/chrome/chrome' 2>/dev/null || true); do
  [ -r "/proc/$p/cmdline" ] || continue
  cmd="$(tr '\0' ' ' < "/proc/$p/cmdline" 2>/dev/null || true)"
  if echo "$cmd" | grep -q -- '--type=renderer'; then
    set_oom_and_nice "$p" 2 200
    chr_rend=$((chr_rend + 1))
  else
    set_oom_and_nice "$p" 0 50
    chr_core=$((chr_core + 1))
  fi
done

echo "  Tuned: sync/mux=$node_cnt (nice=-5, oom=-500), sshd=$sshd_cnt (oom=-500), crd=$crd_cnt (nice=15), chrome_core=$chr_core (nice=0), chrome_renderers=$chr_rend (nice=2, oom=+200)"

echo "[3/4] Chrome Loopback / Local Network Access Policy..."
lna_json='{"LoopbackNetworkAllowedForUrls":["https://[*.]webl1.com","https://s2.webl1.com","https://s3.webl1.com"],"LocalNetworkAccessAllowedForUrls":["https://[*.]webl1.com","https://s2.webl1.com","https://s3.webl1.com"]}'
if [ "$is_root" -eq 1 ]; then
  mkdir -p /etc/opt/chrome/policies/managed && printf '%s\n' "$lna_json" > /etc/opt/chrome/policies/managed/edison-lna.json && chmod 644 /etc/opt/chrome/policies/managed/edison-lna.json && echo "  Installed /etc/opt/chrome/policies/managed/edison-lna.json"
elif command -v sudo >/dev/null 2>&1; then
  sudo -n mkdir -p /etc/opt/chrome/policies/managed 2>/dev/null && printf '%s\n' "$lna_json" | sudo -n tee /etc/opt/chrome/policies/managed/edison-lna.json >/dev/null 2>&1 && sudo -n chmod 644 /etc/opt/chrome/policies/managed/edison-lna.json 2>/dev/null && echo "  Installed /etc/opt/chrome/policies/managed/edison-lna.json" || true
fi

echo "[4/4] Checking /dev/shm & Swap..."
df -h /dev/shm 2>/dev/null | tail -n 1 || true
/sbin/swapon --show 2>/dev/null || swapon --show 2>/dev/null || true
echo "=== Done! Running Chrome tabs were NOT touched. ==="
