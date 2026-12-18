# Trustme train (proposal and scripts)

Scripts that build, sign, verify and install **Trustme only** from one commit. They are self-contained under
`trustme/web/beta-train/` and do not edit or depend on the Hoorse Beta train scripts in
`~/.local/state/hoorse/beta1/` (which stay untouched). Nothing here has been run against the devices yet: the
sandbox test (`sandbox.test.sh`) exercises the guards with stubs, and `--guards-only` prints what a real run
would refuse.

## Files

| File                      | What                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `trustme-train.sh`        | the train: guards, unsigned builds on `TRUSTME_BUILD_HOST` through `rb.sh`, signing on the sign host, verification, installs, receipt                                                                                                                                                                                                                                                                        |
| `trustme-mac.zsh`         | Mac install: `Trustme.app` replaces the old one in place, data folder archived first, previous app backed up, running app quit gracefully and relaunched, quit app stays quit, never downgrades                                                                                                                                                                                                              |
| `trustme-mac-run.sh`      | runs `trustme-mac.zsh` on the Mac, optionally under the host's shared GUI lock (`TRUSTME_GUI_LOCK_HOST`/`TRUSTME_GUI_LOCK`)                                                                                                                                                                                                                                                                                  |
| `trustme-android.zsh`     | Android install-over: checks sha, never downgrades, compares the installed APK's signing certificate (apksigner) with the new APK's, refuses on mismatch/unreadable certificate and **never uninstalls**; `adb install -r` and `firstInstallTime` read-back                                                                                                                                                  |
| `sign-trustme-ios.sh`     | signs the unsigned Trustme iOS app with the team's wildcard development profile and makes the IPA; never installs                                                                                                                                                                                                                                                                                            |
| `sign-trustme-android.sh` | zipalign + apksigner (v2/v3, v1 off) with the release keystore                                                                                                                                                                                                                                                                                                                                               |
| `verify-trustme.sh`       | verifies `final/`: Mac zip (id, name, version/build, scheme, strict codesign, Developer ID/team/runtime/timestamp, no `hoorse-beta` helper, Dark-style icon check, no test fakes), IPA (same, embedded profile, entitlements, iPad in profile), APK (package, versionCode/versionName, label, signer SHA-256, v2/v3, 16 KB alignment, Trustme notification resources in the manifest); all with `SHA256SUMS` |
| `sandbox.test.sh`         | stub tests of the Android guard and the train's guards; no real adb, keystore, identity or device is touched                                                                                                                                                                                                                                                                                                 |

## Usage

```sh
trustme-train.sh [--dry-run | --guards-only] <sha> [<n>]
```

- `<n>`: beta number (`--beta-build n`, the beta train's version and build). Omitted: the stable train's. Both come from
  the commit's `packages/app/scripts/channel.mjs` and `packages/app/nsh.json`.
- `--dry-run`: builds, signs and verifies, then probes the Mac installer (`PROBE=1`: checks everything, quits and
  replaces nothing); installs nothing on Android, never touches the iPad.
- `--guards-only`: prints what a real run would refuse and exits 0 (no lock, no build).

## Configuration

Host-specific values live outside the repo in `TRUSTME_TRAIN_ENV` (default
`~/.config/hoorse/trustme-train.env`, sourced with `set -a`). Nothing in this directory contains real host
names, accounts or keys:

```sh
# Example only; put real values in ~/.config/hoorse/trustme-train.env (mode 0600).
TRUSTME_REPO=/path/to/hoorse-checkout           # git repo the train resolves <sha> in
TRUSTME_BUILD_HOST=build-host                   # ssh host running rb.sh builds (never this laptop)
TRUSTME_SIGN_HOST=$(hostname -s)                # Mac holding identities, keystore and adb (default: this Mac)
TRUSTME_WT_APPLE=~/coding/wt/trustme-train-apple
TRUSTME_WT_ANDROID=~/coding/wt/trustme-train-android
TRUSTME_STATE=~/.local/state/trustme-train
TRUSTME_DEV_ID=<SHA-1 of the Developer ID Application identity>
TRUSTME_TEAM=<Apple team id>
TRUSTME_IOS_IDENTITY=<SHA-1 of the Apple Development identity>
TRUSTME_IOS_PROFILE=<path to the wildcard .mobileprovision>
TRUSTME_IPAD_UDID=<iPad UDID the profile lists>
TRUSTME_KEYSTORE=<path to release keystore>
TRUSTME_KEY_ALIAS=<alias>
TRUSTME_KEY_PASS_FILE=<path to keystore password file>
TRUSTME_ANDROID_CERT=<expected release signer SHA-256, optional>
TRUSTME_FIREBASE=<path to google-services.json with a com.ragokan.trustme.nsh client>
TRUSTME_MAC_HOSTS="host-a host-b"               # Macs to install on (ssh names; this Mac by its hostname)
TRUSTME_MAC_GUI_LOCK_HOST=host-a                # optional: shared GUI lock on that host
TRUSTME_MAC_GUI_LOCK=host-gui.lock              # optional: lock dir under ~/.local/state on that host
TRUSTME_ANDROID_SERIALS="serial-or-endpoint"    # adb serials/endpoints to install on
TRUSTME_ANDROID_CONNECT=<host:port>             # optional: adb connect endpoint before install (phone)
```

## Wiring into the Hoorse Beta train (proposal, not applied)

The Hoorse Beta train (`~/.local/state/hoorse/beta1/beta-train.sh`) is read-only for this track. Two ways to wire
Trustme:

1. **Separate train (as scripted here):** after a beta number `n` passes the Hoorse Beta train for commit `sha`, run
   `trustme-train.sh <sha> <n>` on the sign host. Trustme therefore carries the same version/build as Hoorse Beta
   (`--trustme --beta-build n`) and the same commit, with its own identity and data folder. The Hoorse Beta train
   scripts need no edits.
2. **Inside `beta-train.sh` (needs the train owner):** add a Trustme phase after the beta verification, guarded by a
   `TRAIN_TRUSTME=1` flag or a separate invocation, that calls `trustme/web/beta-train/trustme-train.sh "$SHA" "$N"`.
   Reuse the train's guards (source/gate/preflight) and its worktrees, add the Trustme preflight checks above, and add
   the Mac/Android installs for `com.ragokan.trustme.nsh` with the guards in `trustme-mac.zsh` /
   `trustme-android.zsh`. Never add the iPad to Trustme installs; the Trustme Mac installer archives
   `~/Library/Application Support/Trustme` before replacement and leaves a quit app quit.

The train never runs against the live devices from this repository's checks: `sandbox.test.sh` is the check.
