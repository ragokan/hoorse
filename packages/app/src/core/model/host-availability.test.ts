// Host availability (the sidebar's host callouts) and the daemon-outdated callout.
import { describe, expect, test } from "nsh/test";
import {
  HOST_AVAILABILITY_MESSAGES,
  hostAvailability,
  hostRetryAction,
  compareSemver,
  isOpenCodeUnavailableOrStarting,
  resolveDaemonOutdatedCallout,
} from "./host-availability";
import type { EventsTunnelState } from "../transport";

const live: EventsTunnelState = { events: { status: "live" }, versionMismatch: null };
const ready = { phase: "ready" };

describe("hostAvailability", () => {
  for (const code of ["opencode_unavailable", "location_not_ready"]) {
    test(`keeps the unavailable label and refresh action for ${code}`, () => {
      const error = Object.assign(new Error("Try again"), { code });
      const availability = hostAvailability({ connectionStatus: "online", tunnel: null, snapshot: { phase: "error", error } });
      expect(availability).toBe("unavailable");
      expect(hostRetryAction(availability, null)).toBe("refresh");
    });
  }

  test("a connection that is not online is connecting or disconnected, with no callout", () => {
    const at = (connectionStatus: "idle" | "connecting" | "offline" | "error") =>
      hostAvailability({ connectionStatus, tunnel: live, snapshot: ready });
    expect([at("idle"), at("connecting"), at("offline"), at("error")]).toEqual([
      "connecting",
      "connecting",
      "disconnected",
      "disconnected",
    ]);
    expect(HOST_AVAILABILITY_MESSAGES.disconnected).toBe(undefined);
    expect(HOST_AVAILABILITY_MESSAGES.connecting).toBe(undefined);
  });

  test("an unsupported OpenCode version wins and offers no retry", () => {
    const mismatch = { ...live, versionMismatch: "OpenCode 1.0.0 is older than 1.2.0" };
    expect(hostAvailability({ connectionStatus: "online", tunnel: mismatch, snapshot: ready })).toBe("version");
    const refused: EventsTunnelState = {
      events: { status: "failed", error: { code: "version_mismatch", message: "Too old" } },
      versionMismatch: null,
    };
    expect(hostAvailability({ connectionStatus: "online", tunnel: refused, snapshot: ready })).toBe("version");
    expect(hostRetryAction("version", refused)).toBe(null);
    expect(HOST_AVAILABILITY_MESSAGES.version).toBe("OpenCode version is not supported");
  });

  test("a refused subscription retries the events; OpenCode down retries nothing", () => {
    const refused: EventsTunnelState = { events: { status: "failed", error: { code: "access_denied", message: "No" } }, versionMismatch: null };
    expect(hostAvailability({ connectionStatus: "online", tunnel: refused, snapshot: ready })).toBe("refused");
    expect(hostRetryAction("refused", refused)).toBe("events");
    expect(HOST_AVAILABILITY_MESSAGES.refused).toBe("OpenCode session subscription failed");
    for (const status of ["upstream_down", "disconnected"] as const) {
      const down: EventsTunnelState = { events: { status }, versionMismatch: null };
      expect(hostAvailability({ connectionStatus: "online", tunnel: down, snapshot: ready })).toBe("unavailable");
      expect(hostRetryAction("unavailable", down)).toBe(null);
    }
  });

  test("the session read decides the rest", () => {
    const at = (snapshot: { phase: string; error?: unknown; sessionID?: string } | null) =>
      hostAvailability({ connectionStatus: "online", tunnel: live, snapshot });
    expect(at({ phase: "error", error: new Error("boom") })).toBe("error");
    expect(hostRetryAction("error", live)).toBe("refresh");
    expect(HOST_AVAILABILITY_MESSAGES.error).toBe("Could not load sessions");
    // The open session's own read failed: its pane says so; the sidebar adds nothing.
    expect(at({ phase: "error", error: new Error("boom"), sessionID: "ses_1" })).toBe("ready");
    expect(at({ phase: "syncing" })).toBe("loading");
    expect(at({ phase: "disconnected" })).toBe("connecting");
    expect(at(null)).toBe("connecting");
    expect(at(ready)).toBe("ready");
  });

  test("finds an unavailable code along the error's causes", () => {
    const inner = Object.assign(new Error("down"), { code: "opencode_stopped" });
    expect(isOpenCodeUnavailableOrStarting(Object.assign(new Error("Transport: down"), { cause: inner }))).toBe(true);
    expect(isOpenCodeUnavailableOrStarting(new Error("other"))).toBe(false);
  });
});

describe("resolveDaemonOutdatedCallout", () => {
  const input = { serverId: "daemon", hostLabel: "My computer", appVersion: "0.13.2", daemonVersion: "0.12.0" };

  test("outdated host notice includes versions and manual update guidance", () => {
    const callout = resolveDaemonOutdatedCallout(input);
    expect(callout?.description.join(" ")).toContain("daemon v0.12.0");
    expect(callout?.description.join(" ")).toContain("Update the Hoorse binary");
    // Exactly two lines, no more.
    expect(callout?.description).toEqual([
      "My computer runs daemon v0.12.0. This app is v0.13.2.",
      "Update the Hoorse binary on that computer, then restart the daemon.",
    ]);
    expect(callout?.dismissalKey).not.toBe(resolveDaemonOutdatedCallout({ ...input, daemonVersion: "0.11.0" })?.dismissalKey);
    // The key names the server and the daemon's version: a dismissal at one neither hides another
    // server's callout nor this server's at a later version (0.12.0-beta.1 is a different key).
    expect(resolveDaemonOutdatedCallout({ ...input, daemonVersion: "0.12.0-beta.1" })?.dismissalKey).toBe(
      "daemon-outdated:daemon:0.12.0-beta.1",
    );
    expect(resolveDaemonOutdatedCallout({ ...input, serverId: "other" })?.dismissalKey).toBe("daemon-outdated:other:0.12.0");
  });

  for (const daemonVersion of ["0.13.2", null]) {
    test(`hides the notice for the app's own release or an unknown daemon ${daemonVersion}`, () => {
      expect(resolveDaemonOutdatedCallout({ ...input, daemonVersion })).toBe(null);
    });
  }

  test("a newer daemon says to update this app, comparing the parts as numbers", () => {
    expect(resolveDaemonOutdatedCallout({ ...input, daemonVersion: "0.13.10" })).toMatchObject({
      title: "App out of date",
      description: ["My computer runs daemon v0.13.10. This app is v0.13.2.", "Update Hoorse on this device."],
    });
  });
});

describe("compareSemver", () => {
  for (const [older, newer] of [
    ["0.13.2-beta.1", "0.13.2"],
    ["0.13.2-beta.10", "0.13.2"],
    ["0.13.2-1", "0.13.2"],
    ["0.13.2-beta.2", "0.13.2-beta.10"],
    ["0.13.2-1", "0.13.2-beta"],
    ["0.13.2-beta", "0.13.2-beta.1"],
  ] as const) {
    test(`${older} predates ${newer}`, () => {
      expect(compareSemver(older, newer)).toBeLessThan(0);
    });
  }
});