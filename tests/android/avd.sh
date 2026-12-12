#!/usr/bin/env bash
# Opt-in on a disposable GitHub-hosted runner. Never run this on a phone.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
[[ $P0_MODE == matrix || $P0_MODE == renderer-control ]]
export ANDROID_SERIAL=emulator-5554
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH"
export ANDROID_AVD_HOME="$RUNNER_TEMP/avd"
out="$RUNNER_TEMP/p0"
mkdir -p "$out" "$ANDROID_AVD_HOME"
# Surface the failing stage in Checks even when the emulator never boots.
report_failure() {
  local detail=''
  if [[ -n ${stage_log:-} && -f $stage_log ]]; then
    detail=$(tail -c 1200 "$stage_log" | tr '\r\n' ' ')
  fi
  echo "::error title=Android P0::avd.sh:$1 $detail"
}
trap 'report_failure "$LINENO"' ERR
node --test tests/android/observe.test.mjs

# Create the same muted-in-app, portrait VP8/Opus source for each MEDIA case.
if ! command -v ffmpeg >/dev/null; then
  python3 -m pip install --target "$RUNNER_TEMP/media" imageio-ffmpeg==0.6.0
  ffmpeg=$(PYTHONPATH="$RUNNER_TEMP/media" python3 -c 'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())')
else
  ffmpeg=ffmpeg
fi
"$ffmpeg" -nostdin -v error -f lavfi -i 'testsrc2=size=576x1024:rate=30' -f lavfi -i 'sine=frequency=440' \
  -t 6 -c:v libvpx -deadline realtime -cpu-used 8 -threads 2 -b:v 650k -c:a libopus -b:a 32k "$RUNNER_TEMP/portrait.webm"

image='system-images;android-34;google_apis;x86_64'
sudo chgrp "$(id -gn)" /dev/kvm
sudo chmod g+rw /dev/kvm
stage_log="$out/sdk.txt"
sdkmanager --install 'emulator' "$image" > "$stage_log" 2>&1
stage_log="$out/avd.txt"
avd="$ANDROID_AVD_HOME/dskP0.avd"
avdmanager create avd -n dskP0 -k "$image" -p "$avd" -d pixel_2 <<< no > "$stage_log" 2>&1
# Landscape is set by the APK, not by rotating the emulator during the run.
sed -i -E '/^hw\.(lcd\.(width|height|density)|audio(Input|Output))\s*=/d' "$avd/config.ini"
cat >> "$avd/config.ini" <<'AVD'
hw.lcd.width=800
hw.lcd.height=1440
hw.lcd.density=320
hw.audioInput=yes
hw.audioOutput=yes
AVD
stage_log="$out/emulator.txt"
emulator -avd dskP0 -port 5554 -no-snapshot -no-window -no-boot-anim -accel on \
  -memory 2048 -cores 2 -gpu swiftshader_indirect -camera-back emulated -camera-front none > "$stage_log" 2>&1 &
trap 'adb emu kill || true' EXIT
timeout 240s bash -c 'adb wait-for-device; until adb shell getprop sys.boot_completed | grep -q 1; do sleep 2; done'
[[ $(adb shell getprop ro.kernel.qemu) == 1 ]]
adb shell input keyevent 82
adb shell settings put system screen_off_timeout 1800000
adb install -g "$RUNNER_TEMP/apk/app-debug.apk"
app=com.dskmv.app
adb shell dumpsys webviewupdate > "$out/webview.txt"
echo "::notice title=P0 Android::$(grep 'Current WebView package' "$out/webview.txt"); $(adb shell head -1 /proc/meminfo)"

# Preserve the evidence even if the app dies and the WebView becomes unreachable.
collect() {
  adb shell dumpsys activity exit-info "$app" > "$out/exits.txt" || true
  adb shell dumpsys activity services "$app" > "$out/services.txt" || true
  adb shell run-as "$app" cat files/dsk-native-diagnostics.log > "$out/native.txt" || true
  if [[ -s $out/exits.txt ]]; then
    echo "::notice title=Android exit-info (latest pair)::$(head -14 "$out/exits.txt" | tr '\r\n' ' ')"
  fi
  adb emu kill || true
}
trap collect EXIT
adb logcat -v epoch -b main -b system -b events -b crash -T 1 ActivityManager:I ActivityTaskManager:I \
  am_kill:I am_crash:I am_proc_died:I am_anr:I wm_finish_activity:I lmkd:I lowmemorykiller:I AndroidRuntime:E \
  chromium:W libc:F DEBUG:E CameraService:I MediaCodec:W AudioFlinger:W AudioRecord:W '*:S' > "$out/logcat.txt" &
# First boot on a fresh Google APIs image can terminate bound clients of
# Play Services (see the saved DEPENDENCY_DIED trace). Let the OS settle once
# BEFORE starting DSK. Never restart an interrupted trial or disable a service.
sleep 120
stage_log="$out/driver.txt"
node tests/android/avd.mjs 2>&1 | tee "$stage_log"

# The separately dispatched fault control never runs a production scenario.
if [[ $P0_MODE == renderer-control ]]; then exit 0; fi

# Require a decodable video AND audio in the native MediaStore output.
stage_log="$out/playback.txt"
adb pull /sdcard/Movies/DSK-MV "$RUNNER_TEMP/rec"
recording=$(find "$RUNNER_TEMP/rec" -name '*.webm' -print -quit)
"$ffmpeg" -nostdin -xerror -i "$recording" -map 0:v:0 -map 0:a:0 -f null - 2> "$stage_log"
echo "::notice title=P0 REC decoded::$(grep -m 2 -E 'Stream #0:.*(Video|Audio):' "$stage_log" | tr '\r\n' ' ')"
if [[ -s $out/touch-errors.txt ]]; then
  cat "$out/touch-errors.txt" >&2
  exit 1
fi
