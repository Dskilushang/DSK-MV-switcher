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
load-module module-null-sink sink_name=voix rate=48000 channels=2
load-module module-null-sink sink_name=regie rate=48000 channels=2
set-default-sink regie
set-default-source voix.monitor
PULSE
pulseaudio -nF "$out/virtual.pa" --daemonize=yes --exit-idle-time=-1 --log-target="file:$stage_log"
test "$(pactl get-default-source)" = voix.monitor
test "$(pactl get-default-sink)" = regie
pactl list short sources
# The headless QEMU binary used by -no-window can start without a Pulse
# client, silently exposing a live but near-empty guest AudioRecord track.
# Run the windowed binary on a disposable virtual display instead. Keep the
# process-pressure matrix on the original, smaller headless configuration.
export QEMU_AUDIO_DRV=pa PULSE_SOURCE=voix.monitor PULSE_SINK=regie
export PULSE_SERVER="unix:$XDG_RUNTIME_DIR/pulse/native"
export QEMU_PA_SERVER="$PULSE_SERVER" QEMU_PA_SOURCE="$PULSE_SOURCE" QEMU_PA_SINK="$PULSE_SINK"
pactl set-source-mute voix.monitor 0
pactl set-source-volume voix.monitor 100%
pactl set-sink-mute regie 0
emulator_cmd=(xvfb-run -a -s '-screen 0 1920x1200x24' emulator -allow-host-audio -debug audio -memory 4096 -cores 4)
source tests/android/boot-avd.sh
adb install -g "$TRIAL_APK"
installed=$(adb shell pm path com.dskmv.app.audiop0v05 | tr -d '\r')
[[ "$installed" == package:/data/app/*/base.apk ]]
adb pull "${installed#package:}" "$out/installed.apk"
cmp "$TRIAL_APK" "$out/installed.apk"
echo "::notice title=APK relu sur Android 14::$(sha256sum "$out/installed.apk" | cut -d' ' -f1)"
# Include only sound setup information from the emulator, not its full log.
grep -Ei 'audio driver|PA context|pulse|audio backend' "$stage_log" | tail -15 > "$results/backend.txt" || true
cat "$results/backend.txt"
adb shell dumpsys webviewupdate > "$out/view.txt"
echo "::notice title=Installation Android 14::$(grep 'Current WebView package' "$out/view.txt"); $(adb shell pm path com.dskmv.app.audiop0v05)"
# As for the process matrix, let Play Services finish the first boot.
sleep 120
adb emu avd hostmicon
if [[ ${1:-} == phases ]]; then
  # Do not request a different starting volume for the independent check.
  sha256sum "$out/installed.apk" | cut -d' ' -f1 > "$results/installed.sha256"
  grep 'Current WebView package' "$out/view.txt" > "$results/webview.txt"
  cp "$out/virtual.pa" "$results/"
else
  adb shell cmd media_session volume --stream 3 --set 10
fi
ffmpeg -v error -nostdin -stream_loop -1 -i "$inputs/speech.wav" -f s16le - | \
  pacat --playback --raw -d voix --channels=1 --rate=48000 --format=s16le --latency-msec=40 &
feed=$!
trap 'kill "$feed" 2>/dev/null || true; adb emu kill || true; pulseaudio --kill || true' EXIT
stage_log="$out/measure.log"
node tests/audio-p0/record.mjs emulator "$inputs" "$results" "$@" 2>&1 | tee "$stage_log"
