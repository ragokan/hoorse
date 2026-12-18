# src/features/push: Android remote push

Remote push is Android only: iOS and the web register nothing. The app gets an Expo push token, registers it with every connected host
(`client.registerPushToken`, again on each connect) and revokes it with the host
(`client.unregisterPushToken`). The daemon sends through Expo's push service. A press opens the notification's session,
or the Board item a Board alert names. Each registration says whether that host pushes this device the Board's alerts
(`boardAlerts`: the Board reader with Notify on; [docs/board.md](../../../../../docs/board.md#notifications)).

| File | What |
|---|---|
| `index.tsx` | `registerPushFeature(core)` (a background service: subscriptions per connected host, the open router), `revokePushNotifications(core, hostId)` |
| `subscriptions.ts` | permission, the per-server token cache `@hoorse:expo-push-token:<serverId>`, `startSubscription`, `hostSubscription` (again on a `boardAlerts` change), `revokeSubscription`, `PushTokens` (one FCM registration and one Expo request per run; a token FCM changes is posted to Expo again) |
| `expo-token.ts` | `POST https://exp.host/--/api/v2/push/getExpoPushToken` with `{ type: "fcm", deviceId, development: false, appId, deviceToken, projectId }`: `projectId` is Hoorse's Expo project (`EXPO_PROJECT_ID`), `appId` the app's own Android package (`appInfo().id`, so Hoorse Beta's is its own), `EXPO_APP_ID` the fallback |
| `open.ts` | target parsing (session, Board item, host), the open router, nsh-extra press payload → tap |
| `board-alerts.ts` | which host alerts this device about the Board (the reader, while Notify is on); the desktop heartbeat reads it too |
| `dev/` | the fixture app with a simulated push tap and desktop Board alert (`alerts.test.tsx`, frames in `alerts.screens.test.tsx`) |
| `native.ts` | `import("nsh-extra")` on Android only |
| `push.test.ts` | headless, over a fake `Push` |

## Native side: `ext/hoorse-push`

An nshm crate, FCM as `nsh-extra`'s push provider (`nsh_extra::push::PushProvider`): TSX uses `nsh-extra`'s
`Push` (`register`, `on("token")`, `on("press")`).

- `src/android.rs`: `register()` calls `HoorsePush.requestToken`; broadcast receivers (`nsh::receiver`) hear
  the token / failure / refresh and call `provide_token` / `provide_registration_failure`.
- `android/java/…/HoorsePush.java`: Firebase from the app's google-services resource values
  (`FirebaseOptions.fromResource`), the `"default"` channel (importance DEFAULT), the token,
  and Expo's Android payload shown as expo-notifications shows it (`title`, `message`, `body` JSON,
  `channelId`, `tag`, `threadIdentifier`, `subtitle`, `color`, `badge`, `sticky`, `autoDismiss`); in front,
  list only with no banner or sound. Icon and color are the channel's manifest resources
  (`notification_icon` / `#20744A` for Hoorse and the beta; Trustme's AAR defines the same names as `#1A73E8`), read from the `default_notification_icon` / `default_notification_color` meta-data. A press opens
  the launch activity with extras `id` and `body`, which NSH hands to nsh-extra, which reports `Push.on("press")`.
- `android/java/…/HoorseMessagingService.java`: the `FirebaseMessagingService` (`onNewToken`, `onMessageReceived`).
- Expo sends Android pushes as FCM *notification* messages: in front `onMessageReceived` shows them (above);
  in the background FCM shows them itself, from the manifest meta-data the crate declares (channel `default`,
  icon `@drawable/notification_icon`, color `@color/notification_icon_color`), and a press opens the app with the
  message's data (`body`, `title`, `message`, `google.message_id`) as extras. There are no manifest placeholders
  (the shared test host reads no `nsh.json` and leaves them empty); `scripts/channel.mjs trustme` lists
  `trustme-push-res.aar` first in `android.libraries`, which wins over the crate's Hoorse AAR for those names.
- `android/build-res.sh` → `android/libs/hoorse-push-res.aar` and `trustme-push-res.aar`: each channel's resources (icons
  `assets/images/notification-icon.png` and `assets/images/trustme/notification-icon.png`, colors `#20744A` and
  `#1A73E8`).
- `android/build-glue.sh` → `android/libs/hoorse-push-glue.jar`; `android/maven/` is firebase-messaging 26.0.2 and
  its closure, from `nsh-native-deps android --crate add` (successor of nsh-maven).
- `android/google-services.mjs`: writes the google-services resource values (the Gradle plugin's) from the
  resolved `google-services.json` (see "The app's setup"), the client of the package being built only (Hoorse's
  and Hoorse Beta's are separate Android apps in the file), into a git-ignored file at package time.

## The app's setup

`nsh.json`:

```json
"dependencies": {
  "nsh-extra": { "version": "0.10.0", "features": ["push"], "targets": ["android"] },
  "hoorse-push": { "path": "ext/hoorse-push", "targets": ["android"] }
}
```

`scripts/package-mobile.sh android` resolves the Firebase config before packaging, in this order:

1. `GOOGLE_SERVICES_FILE` (an absolute path), else
2. `~/.config/hoorse/secrets/google-services.json`, outside the repo.

The file holds an Android client for `com.ragokan.hoorse`, one for `com.ragokan.hoorse.beta` and one for
`com.ragokan.trustme.nsh`; a build whose package has no client in it fails.

It runs `google-services.mjs` on the resolved file into the mirror's
`android/res/values/google-services.xml` (0600, git-ignored, no values printed). If neither exists it
**fails before `nsh package`**, naming both options above: without the values the APK still builds (the
Firebase libraries are linked from `ext/hoorse-push`'s Cargo metadata) but push never registers
(`Push.register()` rejects "Firebase is not configured"), so a device build must not pass silently. The only escape is
`HOORSE_NSH_ALLOW_NO_PUSH=1`, which prints one "this APK has no push" line and builds anyway; benches and
CI only.

The default is outside the repo and its mirrors, so every build host needs its own copy of the file (or
`GOOGLE_SERVICES_FILE` pointing at one).

By hand, the same generation is:

```sh
node ext/hoorse-push/android/google-services.mjs ~/.config/hoorse/secrets/google-services.json android/res/values/google-services.xml com.ragokan.hoorse
```
