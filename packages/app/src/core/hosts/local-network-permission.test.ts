// Android Nearby devices permission before a host dial. A fake permission port drives the
// gate, refusal guidance and retry, and the saved-host and Add Host connection paths.
import { afterEach, describe, expect, test } from "nsh/test";
import { deferred, sleep, until } from "../ext/test-support";
import { buildFixture, FakeTransport } from "../fixtures";
import { HostConnection } from "./connection";
import { HostProbeError, probeHost } from "./probe";
import { HostRegistry } from "./registry";
import {
  configureLocalNetworkPermission,
  ensureLocalNetworkPermission,
  endpointHostname,
  LocalNetworkPermissionError,
  type LocalNetworkAlertAction,
  type LocalNetworkAlertOptions,
  type LocalNetworkPermissionPort,
  type LocalNetworkPermissionState,
} from "./local-network-permission";

interface FakeAlert {
  options: LocalNetworkAlertOptions;
  resolve: (action: string | null) => void;
}

class FakePort implements LocalNetworkPermissionPort {
  android = true;
  stateValue: LocalNetworkPermissionState = "default";
  /** Answers the next requests in order (the last one repeats). */
  requestAnswers: LocalNetworkPermissionState[] = ["granted"];
  requests = 0;
  stateChecks = 0;
  alerts: FakeAlert[] = [];
  settingsOpened = 0;
  settingsFails = false;

  isAndroid(): boolean {
    return this.android;
  }
  async state(): Promise<LocalNetworkPermissionState> {
    this.stateChecks += 1;
    return this.stateValue;
  }
  async request(): Promise<LocalNetworkPermissionState> {
    this.requests += 1;
    const answer = this.requestAnswers.length > 1 ? this.requestAnswers.shift()! : this.requestAnswers[0]!;
    return answer;
  }
  alert(options: LocalNetworkAlertOptions): Promise<string | null> {
    return new Promise((resolve) => {
      this.alerts.push({ options, resolve });
    });
  }
  async openSettings(): Promise<void> {
    this.settingsOpened += 1;
    if (this.settingsFails) throw new Error("no settings page");
  }
  /** The user taps the action labelled `label` on the newest alert. */
  choose(label: string): void {
    const alert = this.alerts[this.alerts.length - 1]!;
    const action: LocalNetworkAlertAction | undefined = alert.options.actions.find((a) => a.label === label);
    if (!action) throw new Error("no " + label + " action on the alert");
    alert.resolve(action.id);
  }
}

let restore: (() => void) | null = null;

function usePort(fake = new FakePort()): FakePort {
  restore?.();
  restore = configureLocalNetworkPermission(fake);
  return fake;
}

afterEach(() => {
  restore?.();
  restore = null;
});

describe("endpointHostname", () => {
  test("reads the host out of an endpoint or a URL", () => {
    expect(endpointHostname("10.0.2.2:6797")).toBe("10.0.2.2");
    expect(endpointHostname("computer.local:6797")).toBe("computer.local");
    expect(endpointHostname("[fe80::1]:6797")).toBe("[fe80::1]");
    expect(endpointHostname("ws://192.168.0.2:3737/ws")).toBe("192.168.0.2");
    expect(endpointHostname("wss://example.ts.net:3737/ws")).toBe("example.ts.net");
    expect(endpointHostname("")).toBeNull();
  });
});

describe("ensureLocalNetworkPermission", () => {
  test("skips loopback endpoints without touching the permission", async () => {
    const fake = usePort();
    for (const endpoint of ["LOCALhost:6797", "127.0.0.1:6797", "127.2.3.4:6797", "[::1]:6797", "ws://[::1]:3737/ws", "ws://localhost:3737/ws"]) {
      await ensureLocalNetworkPermission(endpoint);
    }
    expect([fake.stateChecks, fake.requests]).toEqual([0, 0]);
  });

  test("skips when this is not Android", async () => {
    const fake = usePort();
    fake.android = false;
    await ensureLocalNetworkPermission("10.0.2.2:6797");
    expect([fake.stateChecks, fake.requests]).toEqual([0, 0]);
  });

  for (const state of ["granted", "undeclared"] as const) {
    test(`an existing ${state} permission needs no prompt`, async () => {
      const fake = usePort();
      fake.stateValue = state;
      await ensureLocalNetworkPermission("192.168.0.2:6797");
      expect(fake.requests).toBe(0);
    });
  }

  test("an unavailable prompt does not allow the dial and shows guidance", async () => {
    const fake = usePort();
    fake.stateValue = "unavailable";
    fake.requestAnswers = ["unavailable"];
    let clients = 0;
    await expect(
      probeHost({ url: "ws://192.168.0.2:3737/ws" }, {
        createClient: () => {
          clients += 1;
          throw new Error("must not be built");
        },
      }),
    ).rejects.toThrow(LocalNetworkPermissionError);
    expect([fake.stateChecks, fake.requests, clients]).toEqual([2, 1, 0]);
    expect(fake.alerts[0]?.options.title).toBe("Allow local network access");
    fake.choose("Cancel");
  });

  for (const permission of ["granted", "undeclared"] as const) {
    test(`an unavailable request honors a fresh ${permission} state`, async () => {
      const fake = usePort();
      fake.request = async () => {
        fake.requests += 1;
        fake.stateValue = permission;
        return "unavailable";
      };
      await ensureLocalNetworkPermission("192.168.0.2:6797");
      expect([fake.stateChecks, fake.requests, fake.alerts.length]).toEqual([2, 1, 0]);
    });
  }

  test("requests access for LAN, tailnet, mDNS and link-local endpoints", async () => {
    const fake = usePort();
    for (const endpoint of ["10.0.2.2:6797", "100.64.0.1:6797", "computer.local:6797", "[fe80::1]:6797", "ws://192.168.0.5:3737/ws"]) {
      await ensureLocalNetworkPermission(endpoint);
    }
    expect(fake.requests).toBe(5);
  });

  test("gates non-empty endpoints that URL cannot parse, including a link-local zone ID", async () => {
    const fake = usePort();
    for (const endpoint of ["http://[fe80::1%en0]:6797", "ws://[malformed"]) {
      expect(endpointHostname(endpoint)).toBeNull();
      await ensureLocalNetworkPermission(endpoint);
    }
    await ensureLocalNetworkPermission("  ");
    expect([fake.stateChecks, fake.requests]).toEqual([2, 2]);
  });

  test("an unavailable request leaves the next connection free to ask", async () => {
    const fake = usePort();
    fake.requestAnswers = ["unavailable", "granted"];
    await expect(ensureLocalNetworkPermission("10.0.2.2:6797")).rejects.toThrow(LocalNetworkPermissionError);
    fake.choose("Cancel");
    await ensureLocalNetworkPermission("10.0.2.2:6797");
    expect(fake.requests).toBe(2);
    expect(fake.alerts).toHaveLength(1);
  });

  test("concurrent requests coalesce into one prompt", async () => {
    const fake = usePort();
    await Promise.all([ensureLocalNetworkPermission("10.0.2.2:6797"), ensureLocalNetworkPermission("192.168.0.2:6797")]);
    expect(fake.requests).toBe(1);
  });

  test("a refusal fails with the guidance alert (Retry and Open settings) and does not prompt-loop", async () => {
    const fake = usePort();
    fake.requestAnswers = ["denied"];
    const refusal: unknown = await ensureLocalNetworkPermission("10.0.2.2:6797").then(
      () => null,
      (error: unknown) => error,
    );
    expect(refusal instanceof LocalNetworkPermissionError).toBe(true);
    expect((refusal as Error).message.includes("Allow Nearby devices")).toBe(true);
    await expect(ensureLocalNetworkPermission("10.0.2.2:6797")).rejects.toThrow(LocalNetworkPermissionError);
    expect(fake.requests).toBe(1);
    expect(fake.alerts).toHaveLength(1);
    const shown = fake.alerts[0]!.options;
    expect(shown.title).toBe("Allow local network access");
    expect(shown.description).toBe(
      "Allow Nearby devices in Android settings so Hoorse can connect to your computer on the local network, then retry the connection.",
    );
    expect(shown.actions.map((a) => a.label)).toEqual(["Cancel", "Retry", "Open settings"]);
    fake.choose("Open settings");
    await until(() => fake.settingsOpened === 1, "settings to open");
    fake.choose("Cancel");
  });

  test("Retry asks again, and a grant after it lets the next connect through", async () => {
    const fake = usePort();
    fake.requestAnswers = ["denied", "granted"];
    await expect(ensureLocalNetworkPermission("10.0.2.2:6797")).rejects.toThrow(LocalNetworkPermissionError);
    fake.choose("Retry");
    await until(() => fake.requests === 2, "the Retry request");
    fake.stateValue = "granted";
    await ensureLocalNetworkPermission("10.0.2.2:6797");
    expect(fake.requests).toBe(2);
    expect(fake.alerts).toHaveLength(1);
  });

  test("when settings cannot open, the guidance says to open them by hand", async () => {
    const fake = usePort();
    fake.requestAnswers = ["denied"];
    fake.settingsFails = true;
    await expect(ensureLocalNetworkPermission("10.0.2.2:6797")).rejects.toThrow(LocalNetworkPermissionError);
    fake.choose("Open settings");
    await until(() => fake.alerts.length === 2, "the settings error alert");
    const shown = fake.alerts[1]!.options;
    expect(shown.title).toBe("Error");
    expect(shown.description).toBe("Unable to open Android settings. Open Hoorse app permissions from Android Settings.");
    fake.choose("OK");
  });

  test("detects a revocation after a grant", async () => {
    const fake = usePort();
    fake.stateValue = "granted";
    await ensureLocalNetworkPermission("10.0.2.2:6797");
    fake.stateValue = "default";
    fake.requestAnswers = ["denied"];
    await expect(ensureLocalNetworkPermission("10.0.2.2:6797")).rejects.toThrow(LocalNetworkPermissionError);
    expect(fake.requests).toBe(1);
    fake.choose("Cancel");
  });

  test("an explicit retryAfterDenial asks again after a denial", async () => {
    const fake = usePort();
    fake.requestAnswers = ["denied", "granted"];
    await expect(ensureLocalNetworkPermission("10.0.2.2:6797")).rejects.toThrow(LocalNetworkPermissionError);
    await ensureLocalNetworkPermission("10.0.2.2:6797", { retryAfterDenial: true });
    expect(fake.requests).toBe(2);
    fake.choose("Cancel");
  });
});

describe("a host connection", () => {
  test("a saved host with an unparseable primary still checks permission before the fallback dial", async () => {
    const fake = usePort();
    fake.requestAnswers = ["denied"];
    const registry = new HostRegistry({ persist: false, includeLocal: false });
    const { entry } = await registry.upsertHost({ serverId: "srv_lan", url: "192.168.0.2:1" }, { localServerId: null });
    let dials = 0;
    const connection = new HostConnection(() => ({ ...entry, url: "ws://[fe80::1%en0]:3737/ws" }), registry, {
      createTransport: () => {
        dials += 1;
        return new FakeTransport(buildFixture());
      },
    });
    try {
      await expect(connection.connect()).rejects.toThrow(LocalNetworkPermissionError);
      expect(fake.requests).toBe(1);
      expect(dials).toBe(0);
      fake.choose("Cancel");
    } finally {
      await connection.close();
    }
  });

  test("a refused LAN host never builds a client, and reads the guidance as its error", async () => {
    const fake = usePort();
    fake.requestAnswers = ["denied"];
    const registry = new HostRegistry({ persist: false, includeLocal: false });
    const { entry } = await registry.upsertHost({ serverId: "srv_lan", url: "192.168.0.2:1" }, { localServerId: null });
    const transports: FakeTransport[] = [];
    const connection = new HostConnection(() => registry.entry(entry.id)!, registry, {
      createTransport: () => {
        const transport = new FakeTransport(buildFixture());
        transports.push(transport);
        return transport;
      },
    });
    const attempt = connection.connect();
    void attempt.catch(() => {});
    await until(() => fake.alerts.length > 0 || transports.length > 0, "the permission check or dial");
    expect(transports).toHaveLength(0);
    await expect(attempt).rejects.toThrow(LocalNetworkPermissionError);
    expect(connection.status()).toBe("error");
    expect(connection.error()).toContain("Allow Nearby devices");
    fake.choose("Cancel");
    await connection.close();
  });

  test("a lost prompt result does not hold a saved connection or become a late denial", async () => {
    const fake = usePort();
    const prompt = deferred<LocalNetworkPermissionState>();
    fake.request = () => {
      fake.requests += 1;
      return fake.requests === 1 ? prompt.promise : Promise.resolve("granted");
    };
    const registry = new HostRegistry({ persist: false, includeLocal: false });
    const { entry } = await registry.upsertHost({ serverId: "srv_lan", url: "192.168.0.2:1" }, { localServerId: null });
    let dials = 0;
    const connection = new HostConnection(() => registry.entry(entry.id)!, registry, {
      createTransport: () => {
        dials += 1;
        return new FakeTransport(buildFixture());
      },
    });
    // Shorten the shared request deadline for this connect only; later retries use normal timers.
    const schedule = globalThis.setTimeout;
    let attempt: Promise<void>;
    try {
      globalThis.setTimeout = (handler, delay, ...args) => schedule(handler, Math.min(delay ?? 0, 30), ...args);
      attempt = connection.connect();
    } finally {
      globalThis.setTimeout = schedule;
    }
    try {
      await expect(attempt).rejects.toThrow("Timed out waiting for Nearby devices permission");
      expect([fake.requests, dials]).toEqual([1, 0]);
      prompt.resolve("denied");
      void connection.connect().catch(() => {});
      await until(() => dials === 1, "the next connection to dial");
      expect([fake.requests, fake.alerts.length]).toEqual([2, 0]);
    } finally {
      await connection.close();
      prompt.resolve("denied");
    }
  });

  test("only an explicit probe retry asks again after a denial", async () => {
    const fake = usePort();
    fake.requestAnswers = ["denied", "denied"];
    const input = { url: "ws://192.168.0.2:3737/ws" };
    let clients = 0;
    const deps = {
      createClient: () => {
        clients += 1;
        throw new Error("must not be built");
      },
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(probeHost(input, deps)).rejects.toThrow(LocalNetworkPermissionError);
    }
    expect(fake.requests).toBe(1);
    fake.choose("Cancel");
    await expect(probeHost({ ...input, retryAfterDenial: true }, deps)).rejects.toThrow(LocalNetworkPermissionError);
    expect(fake.requests).toBe(2);
    expect(clients).toBe(0);
    fake.choose("Cancel");
  });

  for (const stop of ["time out", "abort"] as const) {
    test(`a probe can ${stop} before the permission prompt answers and never dials later`, async () => {
      const fake = usePort();
      const prompt = deferred<LocalNetworkPermissionState>();
      fake.request = () => {
        fake.requests += 1;
        return prompt.promise;
      };
      let clients = 0;
      const controller = new AbortController();
      const cancelled = new Error("Cancelled host probe");
      const result = probeHost(
        { url: "ws://192.168.0.2:3737/ws", timeoutMs: stop === "time out" ? 30 : 1000, signal: controller.signal },
        {
          createClient: () => {
            clients += 1;
            throw new Error("must not be built");
          },
        },
      ).then(() => null, (error: unknown) => error);
      await until(() => fake.requests === 1, "the permission prompt to start");
      if (stop === "abort") controller.abort(cancelled);
      const unanswered = new Error("The probe was still waiting for permission");
      const outcome = await Promise.race([result, sleep(250).then(() => unanswered)]);
      prompt.resolve("granted");
      await result;
      await sleep(0);
      if (stop === "abort") expect(outcome).toBe(cancelled);
      else {
        expect(outcome).not.toBe(unanswered);
        expect(outcome instanceof HostProbeError).toBe(true);
        expect((outcome as Error).message).toBe("Connection timed out");
      }
      expect(clients).toBe(0);
    });
  }

  test("a closed connection does not dial when the system prompt later grants access", async () => {
    const fake = usePort();
    let grant: (state: LocalNetworkPermissionState) => void = () => {};
    fake.request = () => new Promise((resolve) => { grant = resolve; });
    const registry = new HostRegistry({ persist: false, includeLocal: false });
    const { entry } = await registry.upsertHost({ serverId: "srv_lan", url: "192.168.0.2:1" }, { localServerId: null });
    let dials = 0;
    const connection = new HostConnection(() => registry.entry(entry.id)!, registry, {
      createTransport: () => {
        dials += 1;
        return new FakeTransport(buildFixture());
      },
    });
    const attempt = connection.connect();
    await until(() => fake.stateChecks === 1, "the permission check to start");
    await connection.close();
    grant("granted");
    await expect(attempt).rejects.toThrow("Connection closed.");
    expect(dials).toBe(0);
  });
});
