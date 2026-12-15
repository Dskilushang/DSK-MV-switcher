#!/usr/bin/env bash
# Only on a disposable hosted VM. Pulse is private and has no hardware modules.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
export ANDROID_SERIAL=emulator-5554 ANDROID_AVD_HOME="$RUNNER_TEMP/avd"
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH"
export XDG_RUNTIME_DIR="$RUNNER_TEMP/audio-runtime"
out="$RUNNER_TEMP/avd-run"
inputs="$RUNNER_TEMP/recordings"
results="$RUNNER_TEMP/results/android"
mkdir -p "$ANDROID_AVD_HOME" "$out" "$results"
mkdir -m 700 "$XDG_RUNTIME_DIR"
stage_log="$out/pa.log"
failure() {
  echo "::error title=Android Audio P0 ligne $1::$(tail -c 1600 "$stage_log" | tr '\r\n' ' ')"
}
trap 'failure "$LINENO"' ERR

# Distinct buses: the speech recording goes only to CAM 1; the application's
# headphone return goes only to regie.monitor. Neither can feed back into the other.
cat > "$out/virtual.pa" <<'PULSE'
load-module module-native-protocol-unix
load-module module-null-sink sink_name=voix rate=48000 channels=1 channel_map=mono
load-module module-null-sink sink_name=regie rate=48000 channels=2
load-module module-remap-source master=voix.monitor source_name=cam1
set-default-sink regie
set-default-source cam1
PULSE
pulseaudio -nF "$out/virtual.pa" --daemonize=yes --exit-idle-time=-1 --log-target="file:$stage_log"
test "$(pactl get-default-source)" = cam1
test "$(pactl get-default-sink)" = regie
pactl list short sources
export QEMU_AUDIO_DRV=pa PULSE_SOURCE=cam1 PULSE_SINK=regie
avd_options=(-allow-host-audio)
source tests/android/boot-avd.sh
adb install -g "$TRIAL_APK"
adb shell dumpsys webviewupdate > "$out/view.txt"
echo "::notice title=Installation Android 14::$(grep 'Current WebView package' "$out/view.txt"); $(adb shell pm path com.dskmv.app.audiop0v04)"
# As for the process matrix, let Play Services finish the first boot.
sleep 120
adb emu avd hostmicon
adb shell cmd media_session volume --stream 3 --set 10
ffmpeg -v error -nostdin -stream_loop -1 -i "$inputs/speech.wav" -f s16le - | \
  pacat --playback --raw -d voix --channels=1 --rate=48000 --format=s16le --latency-msec=40 &
feed=$!
trap 'kill "$feed" 2>/dev/null || true; adb emu kill || true; pulseaudio --kill || true' EXIT
stage_log="$out/measure.log"
node tests/audio-p0/record.mjs emulator "$inputs" "$results" 2>&1 | tee "$stage_log"
python3 tests/audio-p0/analyse.py "$inputs" "$results" 2>&1 | tee -a "$stage_log"
