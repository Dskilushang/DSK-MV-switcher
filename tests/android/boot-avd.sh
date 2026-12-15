#!/usr/bin/env bash
# Sourced only by the two disposable Android test runners. The exit trap
# remains active in the caller until the test has pulled its MediaStore files.
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
[[ $ANDROID_SERIAL == emulator-5554 ]]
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
emulator "${avd_options[@]}" -avd dskP0 -port 5554 -no-snapshot -no-window -no-boot-anim -accel on \
  -memory 2048 -cores 2 -gpu swiftshader_indirect -camera-back emulated -camera-front none > "$stage_log" 2>&1 &
trap 'adb emu kill || true' EXIT
timeout 240s bash -c 'adb wait-for-device; until adb shell getprop sys.boot_completed | grep -q 1; do sleep 2; done'
[[ $(adb shell getprop ro.kernel.qemu) == 1 ]]
adb shell input keyevent 82
adb shell settings put system screen_off_timeout 1800000
