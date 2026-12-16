#!/usr/bin/env bash
# Opt-in on a disposable GitHub-hosted runner. Never run this on a phone.
# Reproduces the first CAM1 activation of a freshly installed APK in two
# permission states and preserves the native exception or exit reason.
set -euo pipefail
out="${RUNNER_TEMP:-/tmp}/cam1"
mkdir -p "$out"
report_failure() {
  local detail=''
  if [[ -n ${stage_log:-} && -f $stage_log ]]; then
    detail=$(tail -c 1200 "$stage_log" | tr '\r\n' ' ')
  fi
  echo "::error title=Audit CAM1::cam1-probe.sh:$1 $detail"
}
trap 'report_failure "$LINENO"' ERR
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
export ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
[[ -n $ANDROID_HOME ]]
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH"
export ANDROID_AVD_HOME="$RUNNER_TEMP/avd"
export ANDROID_SERIAL=emulator-5554
mkdir -p "$out" "$ANDROID_AVD_HOME"
app=com.dskmv.app

emulator_cmd=(emulator -no-window -memory 2048 -cores 2)
# shellcheck source=tests/android/boot-avd.sh
source tests/android/boot-avd.sh

adb shell dumpsys webviewupdate > "$out/webview.txt"
adb shell getprop > "$out/props.txt"
echo "::notice title=Audit CAM1::$(grep 'Current WebView package' "$out/webview.txt"); $(grep -m1 ro.build.version.release "$out/props.txt")"

collect() {
  local phase=$1
  adb shell dumpsys activity exit-info "$app" > "$out/exits-$phase.txt" || true
  adb shell dumpsys activity services "$app" > "$out/services-$phase.txt" || true
  adb shell run-as "$app" cat files/dsk-native-diagnostics.log > "$out/native-$phase.txt" || true
  adb shell dumpsys package "$app" > "$out/package-$phase.txt" || true
  if [[ -s $out/exits-$phase.txt ]]; then
    echo "::notice title=Exit-info phase $phase::$(head -14 "$out/exits-$phase.txt" | tr '\r\n' ' ')"
  fi
  if [[ -s $out/native-$phase.txt ]]; then
    echo "::notice title=Journal natif phase $phase (fin)::$(tail -c 900 "$out/native-$phase.txt" | tr '\r\n' ' ')"
  fi
}

adb logcat -v epoch -b main -b system -b events -b crash -T 1 ActivityManager:I ActivityTaskManager:I \
  am_kill:I am_crash:I am_proc_died:I am_anr:I wm_finish_activity:I lmkd:I lowmemorykiller:I AndroidRuntime:E \
  chromium:W libc:F DEBUG:E CameraService:I MediaCodec:W AudioFlinger:W AudioRecord:W '*:S' > "$out/logcat.txt" &
logcat_pid=$!

# Phase A : installation neuve sans aucune autorisation runtime, comme un
# premier lancement sur téléphone. La première activation CAM1 ne doit pas tuer
# le processus, même si le dialogue d'autorisation reste en attente.
stage_log="$out/install-A.txt"
adb uninstall "$app" >/dev/null 2>&1 || true
adb install "$RUNNER_TEMP/apk/app-debug.apk" | tee "$stage_log"
sleep 5
stage_log="$out/probe-A.txt"
node tests/android/cam1-probe.mjs A 2>&1 | tee "$stage_log"
sleep 3
collect A

# Phase B : témoin avec toutes les autorisations runtime accordées à
# l'installation. Si la phase A meurt et pas la B, la cause est l'ordre
# autorisation/service ; si les deux meurent, la cause est ailleurs.
stage_log="$out/install-B.txt"
adb uninstall "$app" | tee "$stage_log"
adb install -g "$RUNNER_TEMP/apk/app-debug.apk" | tee -a "$stage_log"
sleep 20
stage_log="$out/probe-B.txt"
node tests/android/cam1-probe.mjs B 2>&1 | tee "$stage_log"
sleep 3
collect B

kill "$logcat_pid" 2>/dev/null || true
adb logcat -d -b crash -v epoch > "$out/logcat-crash.txt" || true
echo "::notice title=Audit CAM1 terminé::$(grep -c 'FATAL EXCEPTION' "$out/logcat.txt" || true) exception(s) fatale(s) dans logcat.txt"
