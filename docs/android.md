# Android

The Android app is the NSH app in `packages/app`. Its packaging, signing and device testing are owned by [packages/app/AGENTS.md](../packages/app/AGENTS.md) and `packages/app/scripts/package-mobile.sh`; the release key is in `~/.config/android-signing/`.

## OS minimum

Android 17 (API 37) is the minimum.

## Hardware Back

A Back the app doesn't consume backgrounds the task instead of finishing it, however the task started. NSH's own default for that press, `BackHandler.exitApp()`, calls `Activity.onBackPressed()`, and on Android 12 and later that keeps a root activity alive only when its task's base intent is the launcher's: a task started from a notification, a link or `am start -n` finishes, and reopening it starts a new activity with the state gone. `packages/app/native/hoorse-android-task` calls `moveTaskToBack(true)` instead, for every unconsumed Back, whichever screen it comes from. Check Back on a device after a notification start as well as a launcher start. The compact chain that consumes Back is in [mobile panels](mobile-panels.md).

## Local network permission

The app must declare `android.permission.ACCESS_LOCAL_NETWORK` and request it before opening a non-loopback direct TCP daemon connection. Request it for every such endpoint, backup routes included: DNS and routing decide locality, so don't infer the requirement from a Tailscale IP alone. Saved-host connections, Add Host and backup-address probes all request it before dialing.

A refusal fails the connection. Background checks don't prompt again after a refusal; Retry, Add Host and the backup-address check can ask again.

`adb install -r` keeps a grant. For automated QA, grant it before launch with
`pm grant <package> android.permission.ACCESS_LOCAL_NETWORK`.
Rebuild the native binary after changing the declaration, then check the release APK with the
permission denied and granted, over LAN and Tailscale separately. After revoking the permission,
reconnect the saved host to check that Hoorse asks again. Hoorse checks on the next connection
attempt; it does not detect revocation in an already connected session.
Loopback through `adb reverse` must work without a prompt.

## Prerequisites (local dev)

Use a JDK and the Android SDK from Android Studio. The Mac release wrapper supplies
`JAVA_HOME` and `ANDROID_HOME` when unset; export them yourself when calling the packaging
scripts directly. See [the build procedure](../UPDATE.md#build).
Put `$ANDROID_HOME/cmdline-tools/latest/bin` and `platform-tools` on `PATH`:

```bash
sdkmanager --licenses
sdkmanager "platform-tools" "platforms;android-37" "build-tools;37.0.0"
```

## Running against a worktree daemon

Start the daemon with a private home as [development](development.md#running-the-dev-server) describes and connect the phone over USB or wireless ADB. Forward the daemon's port with `adb reverse tcp:<port> tcp:<port>` and add the isolated host through the app.

## Gradle build cache

Keep `~/.gradle` between builds. The NSH packaging builds Android in its own mirror checkout
(`packages/app/scripts/mirror.sh`), so Gradle's on-disk task cache is shared across checkouts on
one machine; inspect `FROM-CACHE` and `UP-TO-DATE` task results before claiming a cache benefit.
Leave the Gradle configuration cache off until the complete native build has been checked with it.

## Release build memory

The NSH packaging builds the runner with fat LTO over one codegen unit (`--local` opts out for
rebuilds, never for shipped builds). If a build is killed, inspect host memory and other running
builds before changing the profile.

## System traces

Android system-trace spans and the shell-profileable flag need `HOORSE_PROFILE_BUILD=1` in a custom build. The spans emit only while a system trace records `com.ragokan.hoorse` (`perfetto -a com.ragokan.hoorse ...`).

## Screenshots

```bash
adb exec-out screencap -p > screenshot.png
```

On a multi-display setup such as DeX, select a display from
`adb shell dumpsys SurfaceFlinger --display-id` and pass `screencap -d <id> -p`.
Check the saved image before using it as evidence.
