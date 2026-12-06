# Android Build & Install

## Prerequisites

- JDK 17, Node 22+, Android SDK with platform 37 + build-tools 37
  (`ANDROID_HOME` or `mobile/android/local.properties` → `sdk.dir=...`).

## Debug build

```bash
cd mobile
npm ci
cd android
export JAVA_HOME=<your JDK 17>
./gradlew assembleDebug
# APK: android/app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Unit tests + Kotlin compile check: `./gradlew test`.

## Release signing

Generate a keystore OUTSIDE the repository (never commit it):

```bash
keytool -genkeypair -v -keystore ~/homelab-release.keystore -alias homelab \
  -keyalg RSA -keysize 4096 -validity 10000
```

`android/app/build.gradle` signing config from environment variables:

```gradle
signingConfigs {
    release {
        storeFile file(System.getenv("HOMELAB_KEYSTORE") ?: "missing.keystore")
        storePassword System.getenv("HOMELAB_KEYSTORE_PASSWORD")
        keyAlias System.getenv("HOMELAB_KEY_ALIAS") ?: "homelab"
        keyPassword System.getenv("HOMELAB_KEY_PASSWORD")
    }
}
```

Then `HOMELAB_KEYSTORE=... ./gradlew assembleRelease`. Keep the keystore and
passwords in a password manager; losing them means uninstall/reinstall to update.

## First-run setup

1. Open the app → Settings.
2. Gateway URL: `https://home-server.<tailnet>.ts.net`.
3. Client ID + secret from `homelab-gateway create-credential --kind client`.
4. "Save & Test" → must show the gateway as reachable.
5. Optional: enable the monitoring service (foreground, persistent notification).
6. Add the widget: long-press home screen → Widgets → Homelab Monitor.

## On-device acceptance checklist

- [ ] Widget installs from the launcher and shows BOTH machines.
- [ ] Resize: small (3×2), medium (4×3), large (5×4) layouts render without clipping.
- [ ] Fresh data: CPU/RAM percentages change within ~15 s while the service runs.
- [ ] Stale state: stop the foreground service → footer shows "updated Xm ago" + stale tint, never fake-live values.
- [ ] Offline node: power off one server → its row turns red/offline after 60 s.
- [ ] Gateway unreachable: disable Tailscale on the phone → "gateway unreachable" footer (distinct from node offline).
- [ ] Manual refresh button works with the service stopped (WorkManager one-shot).
- [ ] Tap widget → app opens on Overview.
- [ ] Reboot the phone → widget shows the last persisted snapshot (stale, honest), app/service behavior matches the Settings toggles.
- [ ] Foreground service notification shows the truthful state and "Stop" works.
- [ ] Settings screen shows the Android 15 dataSync budget explanation.
