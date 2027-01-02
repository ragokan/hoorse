// The one compatibility rule: an app and a daemon connect only when both are the same Hoorse release
// (docs/protocol-compatibility.md). The daemon checks the hello; the client also checks `server_info`,
// because a daemon older than the app cannot know to refuse it.

/** The release a hello's `appVersion` names: the app sends `nsh-<release>`, the CLI the release. */
export function releaseOf(appVersion: string): string {
  return appVersion.replace(/^nsh-/, "");
}

/** Whether release `left` came before `right`: 0.1.9 before 0.1.10. */
export function isOlderRelease(left: string, right: string): boolean {
  const others = right.split(".");
  for (const [index, part] of left.split(".").entries()) {
    const difference = Number.parseInt(part, 10) - Number.parseInt(others[index] ?? "0", 10);
    if (difference) return difference < 0;
  }
  return false;
}

/** What an app shows for a daemon of another release. */
export function describeReleaseMismatch(daemonRelease: string, appRelease: string): string {
  const remedy = isOlderRelease(daemonRelease, appRelease)
    ? "Update the daemon on that computer, then restart it."
    : "Update this app.";
  return `The daemon runs v${daemonRelease} and this app is v${appRelease}. ${remedy}`;
}
