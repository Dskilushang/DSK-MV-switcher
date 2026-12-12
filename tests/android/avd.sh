#!/usr/bin/env bash
# Opt-in on a disposable GitHub-hosted runner. Never run this on a phone.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
export ANDROID_SERIAL=emulator-5554
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH"
out="$RUNNER_TEMP/p0"
mkdir -p "$out"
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
sdkmanager --install 'emulator' "$image"
echo no | avdmanager create avd -n dskP0 -k "$image" -d pixel_2
# Landscape is set by the APK, not by rotating the emulator during the run.
cat >> "$HOME/.android/avd/dskP0.avd/config.ini" <<'AVD'
hw.lcd.width=800
hw.lcd.height=1440
hw.lcd.density=320
hw.audioInput=yes
hw.audioOutput=yes
AVD
emulator -avd dskP0 -port 5554 -no-snapshot -no-window -no-boot-anim -accel on \
  -memory 2048 -cores 2 -gpu swiftshader_indirect -camera-back emulated -camera-front none > "$out/emulator.txt" 2>&1 &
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
  adb emu kill || true
}
trap collect EXIT
adb logcat -v epoch -b main -b system -b events -b crash -T 1 ActivityManager:I ActivityTaskManager:I \
  am_kill:I am_crash:I am_proc_died:I am_anr:I wm_finish_activity:I lmkd:I lowmemorykiller:I AndroidRuntime:E \
  chromium:W libc:F DEBUG:E CameraService:I MediaCodec:W AudioFlinger:W AudioRecord:W '*:S' > "$out/logcat.txt" &
node tests/android/avd.mjs

# Require a decodable video AND audio in the native MediaStore output.
adb pull /sdcard/Movies/DSK-MV "$RUNNER_TEMP/rec"
"$ffmpeg" -nostdin -xerror -i "$RUNNER_TEMP"/rec/*.webm -map 0:v:0 -map 0:a:0 -f null - 2> "$out/playback.txt"
