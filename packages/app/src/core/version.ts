/**
 * The release the daemons must run: a daemon older than this is out of date, and the daemon-outdated callout says so.
 * The callout compares a daemon against this, not against the app's own version: the app's nsh build versions
 * independently of the daemon, so an nsh-only bump must not make the callout show against current daemons. Raise it
 * when the app needs a newer daemon.
 *
 * Lives in core, re-exported by src/app/app-info.ts: hosts/connection.ts needs it as the
 * APP_VERSION fallback (for a build that reports no version) without core importing src/app.
 */
export const MIN_DAEMON_VERSION = "0.1.0";
