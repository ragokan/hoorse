import { beforeEach, describe, expect, test } from "nsh/test";
import { Storage } from "nsh";
import { HOST_PASSWORDS_ITEM, ROUTE_HEADERS_ITEM, SECURE_SERVICE, type SecureStoreModule, channelSecureStore, secureStoreFor, secureTokenStore, type PlatformSecureStoreModule } from "../native/secure-token-store";
import { HostRegistry } from "./registry";
import { createEncryptedRoute, describeBackupRouteFailure, planHostRoutes, routedClientOptions, type DirectTcpRoute } from "./routes";
import { HoorseCrypto } from "hoorse-crypto";
import type { E2eePrimitives } from "../client/e2ee";
import type { DaemonTransportFactory } from "../client/daemon-client-transport-types";
import { HostConnection } from "./connection";
import { failedE2eeKnownAnswer } from "../client/e2ee";
import { checkNativeE2eeCrypto, E2eeUnavailableError, e2eePrimitivesOrError, e2eeUnavailableIssue, platformE2eePrimitives, useNativeE2eeCrypto, type NativeE2eeCrypto } from "../native/e2ee-primitives";

function standIn(backend = "keychain") {
  const items = new Map<string, string>();
  const calls: string[] = [];
  const module: SecureStoreModule = {
    async get(service, account) {
      calls.push(`get ${account}`);
      return items.get(`${service}/${account}`) ?? null;
    },
    async set(service, account, value) {
      calls.push(`set ${account}`);
      items.set(`${service}/${account}`, value);
    },
    async delete(service, account) {
      items.delete(`${service}/${account}`);
    },
    backend: () => backend,
  };
  const item = (name: string) => JSON.parse(items.get(name) ?? "null") as Record<string, string> | null;
  return { module, items, calls, item };
}

describe("host secrets", () => {
  const HOSTS_KEY = "core.hosts.v1";
  const PASSWORDS = `${SECURE_SERVICE}/${HOST_PASSWORDS_ITEM.account}`;
  const HEADERS = `${SECURE_SERVICE}/${ROUTE_HEADERS_ITEM.account}`;
  const KEY = "CzBVep_E6Q4zWH2ix-wRNluApcrvFDleg6jN8hc8YYY";
  const tunnel = createEncryptedRoute({ endpoint: "hoorse.example.com:443", useTls: true, e2eePublicKey: KEY });
  const ACCESS = { "CF-Access-Client-Id": "id.access", "CF-Access-Client-Secret": "access-secret" };

  async function registry(secureStore?: SecureStoreModule | null) {
    const hosts = new HostRegistry({ includeLocal: false, secureStore });
    await hosts.ready;
    return hosts;
  }

  async function savedRows(): Promise<Record<string, unknown>[]> {
    return (JSON.parse((await Storage.getItem(HOSTS_KEY))!) as { remotes: Record<string, unknown>[] }).remotes;
  }

  /** A saved host with a password and a Cloudflare tunnel backup carrying an access token. */
  async function hostWithSecrets(hosts: HostRegistry) {
    const { entry } = await hosts.upsertHost({ serverId: "srv_mini", url: "100.64.0.1:3737", password: "daemon-secret" }, { localServerId: null });
    await hosts.saveBackupRoute(entry.id, tunnel, ACCESS);
    return entry.id;
  }

  describe("host passwords", () => {
    beforeEach(async () => {
      await Storage.clear();
    });

    test("go to the secure store, never to Storage, and read back after a restart", async () => {
      const store = standIn();
      const hosts = await registry(store.module);
      const entry = await hosts.addRemote({ label: "Mini", url: "ws://mini:6767/ws", password: "s3cret" });
      expect(store.item(PASSWORDS)).toEqual({ [entry.id]: "s3cret" });
      expect(await Storage.getItem(HOSTS_KEY)).not.toContain("s3cret");
      expect(await Storage.getItem(HOST_PASSWORDS_ITEM.storageKey)).toBe(null);

      const again = await registry(store.module);
      expect(again.entry(entry.id)!.password).toBe("s3cret");
      await again.updateRemote(entry.id, { password: "n3w" });
      expect(store.item(PASSWORDS)).toEqual({ [entry.id]: "n3w" });
      await again.updateRemote(entry.id, { password: "" });
      expect(store.item(PASSWORDS)).toEqual({});
      await again.updateRemote(entry.id, { password: "back" });
      await again.removeRemote(entry.id);
      expect(store.item(PASSWORDS)).toEqual({});
    });

    test("a password an older build saved on its row moves into the secure store on the first read", async () => {
      const row = { id: "host_mini", kind: "remote", label: "Mini", url: "ws://mini:6767/ws", password: "old" };
      await Storage.setItem(HOSTS_KEY, JSON.stringify({ remotes: [row] }));
      const store = standIn();
      const hosts = await registry(store.module);
      expect(hosts.entry("host_mini")!.password).toBe("old");
      expect(store.item(PASSWORDS)).toEqual({ host_mini: "old" });
      expect("password" in (await savedRows())[0]!).toBe(false);
      // A restart reads the secure store alone.
      store.calls.length = 0;
      const again = await registry(store.module);
      expect(again.entry("host_mini")!.password).toBe("old");
      expect(store.calls).toEqual([`get ${HOST_PASSWORDS_ITEM.account}`, `get ${ROUTE_HEADERS_ITEM.account}`]);
    });

    test("a store that can't be read is never written: the passwords stay on the rows until it reads", async () => {
      const row = { id: "host_mini", kind: "remote", label: "Mini", url: "ws://mini:6767/ws", password: "old" };
      await Storage.setItem(HOSTS_KEY, JSON.stringify({ remotes: [row] }));
      const store = standIn();
      store.items.set(PASSWORDS, JSON.stringify({ host_mini: "older" }));
      const locked: SecureStoreModule = {
        ...store.module,
        get: () => Promise.reject(new Error("Keychain error -25308: User interaction is not allowed.")),
      };
      const hosts = await registry(locked);
      expect(hosts.entry("host_mini")!.password).toBe("old");
      const entry = await hosts.addRemote({ url: "ws://studio:6767/ws", password: "typed" });
      expect(store.calls).toEqual([]);
      expect(store.item(PASSWORDS)).toEqual({ host_mini: "older" });
      expect((await savedRows()).map((saved) => saved.password)).toEqual(["old", "typed"]);

      // Readable again, the next launch moves them: a row's password is the newer one.
      const again = await registry(store.module);
      expect(again.entry(entry.id)!.password).toBe("typed");
      expect(again.entry("host_mini")!.password).toBe("old");
      expect(store.item(PASSWORDS)).toEqual({ host_mini: "old", [entry.id]: "typed" });
      expect((await savedRows()).some((saved) => "password" in saved)).toBe(false);
    });
  });

  describe("route headers", () => {
    beforeEach(async () => {
      await Storage.clear();
    });

    test("go to the secure store as the password does, and read back after a restart", async () => {
      const store = standIn();
      const hosts = await registry(store.module);
      const id = await hostWithSecrets(hosts);
      expect(store.item(HEADERS)).toEqual({ [id]: JSON.stringify({ [tunnel.id]: ACCESS }) });
      expect(store.item(PASSWORDS)).toEqual({ [id]: "daemon-secret" });
      const raw = (await Storage.getItem(HOSTS_KEY))!;
      expect([raw.includes("access-secret"), raw.includes("daemon-secret")]).toEqual([false, false]);
      expect((await savedRows())[0]!.backups).toEqual([tunnel]);

      const again = await registry(store.module);
      expect(again.entry(id)).toMatchObject({ password: "daemon-secret", backups: [tunnel], routeHeaders: { [tunnel.id]: ACCESS } });
      await again.removeBackupRoute(id, tunnel.id);
      expect(store.item(HEADERS)).toEqual({});
    });

    test("a row's headers from an older build move on the first read, kept only for routes that take them", async () => {
      const row = {
        id: "host_a",
        kind: "remote",
        label: "mini",
        url: "ws://100.64.0.1:3737/ws",
        backups: [tunnel],
        routeHeaders: { [tunnel.id]: ACCESS, "e2ee:gone:443": ACCESS },
      };
      await Storage.setItem(HOSTS_KEY, JSON.stringify({ remotes: [row] }));
      const store = standIn();
      const hosts = await registry(store.module);
      expect(hosts.entry("host_a")!.routeHeaders).toEqual({ [tunnel.id]: ACCESS });
      expect(store.item(HEADERS)).toEqual({ host_a: JSON.stringify({ [tunnel.id]: ACCESS }) });
      expect("routeHeaders" in (await savedRows())[0]!).toBe(false);
    });

    test("a failed write fails the save, and Storage never gets the token", async () => {
      const store = standIn();
      const hosts = await registry(store.module);
      const { entry } = await hosts.upsertHost({ serverId: "srv_mini", url: "100.64.0.1:3737" }, { localServerId: null });
      store.module.set = async () => {
        throw new Error("Keychain error -25308: User interaction is not allowed.");
      };
      const failed = await hosts.saveBackupRoute(entry.id, tunnel, ACCESS).then(() => null, (error: Error) => error.message);
      expect(failed).toBe("Keychain error -25308: User interaction is not allowed.");
      expect(await Storage.getItem(HOSTS_KEY)).not.toContain("access-secret");
      expect(await Storage.getItem(ROUTE_HEADERS_ITEM.storageKey)).toBe(null);
    });
  });

  test("without a module each secret keeps its own Storage key, which a later module takes over", async () => {
    await Storage.clear();
    const hosts = await registry(null);
    const id = await hostWithSecrets(hosts);
    expect(JSON.parse((await Storage.getItem(HOST_PASSWORDS_ITEM.storageKey))!)).toEqual({ [id]: "daemon-secret" });
    expect(JSON.parse((await Storage.getItem(ROUTE_HEADERS_ITEM.storageKey))!)).toEqual({ [id]: JSON.stringify({ [tunnel.id]: ACCESS }) });
    const row = (await savedRows())[0]!;
    expect(["password" in row, "routeHeaders" in row]).toEqual([false, false]);

    const store = standIn();
    const secured = await registry(store.module);
    expect(secured.entry(id)).toMatchObject({ password: "daemon-secret", routeHeaders: { [tunnel.id]: ACCESS } });
    expect(store.item(PASSWORDS)).toEqual({ [id]: "daemon-secret" });
    expect(store.item(HEADERS)).toEqual({ [id]: JSON.stringify({ [tunnel.id]: ACCESS }) });
    expect([await Storage.getItem(HOST_PASSWORDS_ITEM.storageKey), await Storage.getItem(ROUTE_HEADERS_ITEM.storageKey)]).toEqual([null, null]);
    await Storage.clear();
  });
});

describe("host e2ee", () => {
  const KEY = "CzBVep_E6Q4zWH2ix-wRNluApcrvFDleg6jN8hc8YYY";
  const route = createEncryptedRoute({ endpoint: "100.64.0.1:3737", useTls: false, e2eePublicKey: KEY });
  const plain: DirectTcpRoute = { id: "direct:192.168.0.211:3737", type: "directTcp", endpoint: "192.168.0.211:3737", useTls: false };

  function recorder() {
    const seen: E2eePrimitives[] = [];
    const encrypt = (inner: DaemonTransportFactory, _key: Uint8Array, options: { primitives: E2eePrimitives }) => {
      seen.push(options.primitives);
      return inner;
    };
    return { seen, encrypt };
  }

  describe("the encrypted routes' crypto", () => {
    test("encrypted routes use the module the app handed over", () => {
      const { seen, encrypt } = recorder();
      try {
        useNativeE2eeCrypto(HoorseCrypto);
        expect(platformE2eePrimitives()).toBe(HoorseCrypto);
        planHostRoutes({ routes: [route] }, { encrypt });
        // A route platform's own primitives still win.
        const injected = { name: "injected" } as unknown as E2eePrimitives;
        planHostRoutes({ routes: [route] }, { encrypt, e2eePrimitives: injected });
        expect(seen.length).toBe(2);
        expect(seen[0]).toBe(HoorseCrypto);
        expect(seen[1]).toBe(injected);
      } finally {
        useNativeE2eeCrypto(null);
      }
    });

    test("without the module an encrypted route is left out and says why; a plain one still dials", () => {
      useNativeE2eeCrypto(null);
      const { seen, encrypt } = recorder();
      const plan = planHostRoutes({ routes: [plain, route] }, { encrypt });
      // Its place keeps its id: the plain primary, and no backup-1.
      expect(plan.routes.map((planned) => planned.id)).toEqual(["primary"]);
      expect(seen).toEqual([]);
      expect(plan.unavailable instanceof E2eeUnavailableError).toBe(true);
      expect(typeof plan.transportFactoryForRoute(plan.routes[0]!)).toBe("function");
      expect(e2eeUnavailableIssue()).toBe("This app has no device encryption module, so encrypted addresses can't connect.");
    });

    test("a host with only encrypted addresses can't plan: the reason is its connection error", () => {
      useNativeE2eeCrypto(null);
      const { encrypt } = recorder();
      let error: unknown = null;
      try {
        routedClientOptions({ routes: [route] }, { encrypt });
      } catch (caught) {
        error = caught;
      }
      expect(error instanceof E2eeUnavailableError).toBe(true);
      expect((error as Error).message).toBe("This app has no device encryption module, so encrypted addresses can't connect.");
      expect(describeBackupRouteFailure(error)).toBe("This app has no device encryption module, so encrypted addresses can't connect.");
    });

    test("a saved host with only encrypted addresses shows the reason as its error and doesn't dial", async () => {
      useNativeE2eeCrypto(null);
      await Storage.clear();
      await Storage.setItem(
        "core.hosts.v1",
        JSON.stringify({ remotes: [{ id: "host_e", kind: "remote", label: "mini", url: "ws://192.168.0.211:3737/ws", e2eePublicKey: KEY }] }),
      );
      const registry = new HostRegistry({ includeLocal: false });
      await registry.ready;
      const link = new HostConnection(() => registry.entry("host_e")!, registry);
      try {
        await expect(link.connect()).rejects.toThrow("This app has no device encryption module, so encrypted addresses can't connect.");
        expect(link.status()).toBe("error");
        expect(link.error()).toBe("This app has no device encryption module, so encrypted addresses can't connect.");
        expect(link.daemonClient()).toBe(null);
      } finally {
        await link.close();
        await Storage.clear();
      }
    });

    test("with the module, nothing is said beside an encrypted address", () => {
      try {
        useNativeE2eeCrypto(HoorseCrypto);
        expect(e2eeUnavailableIssue()).toBe(null);
      } finally {
        useNativeE2eeCrypto(null);
      }
    });
  });
});

describe("e2ee primitives", () => {
  const RUST = "RustCrypto (x25519-dalek 2, chacha20poly1305 0.10)";

  /** `hoorse-crypto`, as an object whose calls a test can change. */
  const asNative = (name: unknown, overrides: Partial<NativeE2eeCrypto> = {}): NativeE2eeCrypto => ({
    x25519PublicKey: (secret) => HoorseCrypto.x25519PublicKey(secret),
    x25519SharedSecret: (secret, peer) => HoorseCrypto.x25519SharedSecret(secret, peer),
    chacha20Poly1305Seal: (key, nonce, ad, plaintext) => HoorseCrypto.chacha20Poly1305Seal(key, nonce, ad, plaintext),
    chacha20Poly1305Open: (key, nonce, ad, sealed) => HoorseCrypto.chacha20Poly1305Open(key, nonce, ad, sealed),
    providerName: () => name as string,
    ...overrides,
  });

  function thrown(run: () => unknown): unknown {
    try {
      run();
    } catch (error) {
      return error;
    }
    return null;
  }

  describe("hoorse-crypto in NSH", () => {
    test("gives every known answer", () => {
      expect(failedE2eeKnownAnswer(HoorseCrypto)).toBe(null);
    });
  });

  describe("checkNativeE2eeCrypto", () => {
    test("a module that gives every answer is used, named by its provider", () => {
      const lines: string[] = [];
      expect(checkNativeE2eeCrypto(HoorseCrypto, (line) => lines.push(line))).toBe(HoorseCrypto);
      expect(lines).toEqual([`[e2ee] encrypted routes use native crypto (${RUST})`]);
    });

    test("no module: encrypted routes are unavailable, with the reason, said once", () => {
      const lines: string[] = [];
      const error = thrown(() => checkNativeE2eeCrypto(null, (line) => lines.push(line))) as E2eeUnavailableError;
      expect(error instanceof E2eeUnavailableError).toBe(true);
      expect(error.reason).toBe("module_missing");
      expect(error.message).toBe("This app has no device encryption module, so encrypted addresses can't connect.");
      expect(lines).toEqual(["[e2ee] encrypted routes are unavailable: this build has no native crypto module"]);
    });

    test("one wrong answer turns encrypted routes off; the line names the check, never the bytes", () => {
      const lines: string[] = [];
      const wrong = asNative("Conscrypt", {
        chacha20Poly1305Seal: (key, nonce, ad, plaintext) => {
          const out = HoorseCrypto.chacha20Poly1305Seal(key, nonce, ad, plaintext);
          out[0] = out[0]! ^ 1;
          return out;
        },
      });
      const error = thrown(() => checkNativeE2eeCrypto(wrong, (line) => lines.push(line))) as E2eeUnavailableError;
      expect(error.reason).toBe("known_answer_failed");
      expect(error.message).toBe("This device's encryption failed its self-check, so encrypted addresses can't connect.");
      expect(lines.length).toBe(1);
      expect(lines[0]!.startsWith('[e2ee] encrypted routes are off: Conscrypt failed "')).toBe(true);
      expect(lines[0]!.endsWith(`"${error.check}"`)).toBe(true);
    });

    test("a provider name that isn't plain is replaced", () => {
      const lines: string[] = [];
      checkNativeE2eeCrypto(asNative("<script>\n"), (line) => lines.push(line));
      checkNativeE2eeCrypto(
        asNative("x", {
          providerName: () => {
            throw new Error("secret");
          },
        }),
        (line) => lines.push(line),
      );
      expect(lines).toEqual([
        "[e2ee] encrypted routes use native crypto (unnamed provider)",
        "[e2ee] encrypted routes use native crypto (unnamed provider)",
      ]);
    });
  });

  describe("platformE2eePrimitives", () => {
    test("checks the module handed over once; without one it throws, the same error each time", () => {
      let checks = 0;
      const module = asNative(RUST, {
        x25519PublicKey: (secret) => {
          checks++;
          return HoorseCrypto.x25519PublicKey(secret);
        },
      });
      try {
        useNativeE2eeCrypto(module);
        expect(platformE2eePrimitives()).toBe(module);
        const after = checks;
        expect(platformE2eePrimitives()).toBe(module);
        expect(checks).toBe(after);
        useNativeE2eeCrypto(null);
        const missing = e2eePrimitivesOrError();
        expect(missing instanceof E2eeUnavailableError && missing.reason).toBe("module_missing");
        expect(thrown(() => platformE2eePrimitives())).toBe(missing);
      } finally {
        useNativeE2eeCrypto(null);
      }
    });
  });
});

describe("secure token store", () => {
  const ITEM = HOST_PASSWORDS_ITEM;
  const KEY = ITEM.storageKey;
  const SECURE = `${SECURE_SERVICE}/${ITEM.account}`;

  describe("secureTokenStore", () => {
    test("the first read moves Storage's map into the secure store, then Storage's copy goes", async () => {
      await Storage.clear();
      await Storage.setItem(KEY, JSON.stringify({ host_a: "secret-a", host_b: "secret-b" }));
      const store = standIn();
      expect(await secureTokenStore(store.module, ITEM).read()).toEqual({
        host_a: "secret-a",
        host_b: "secret-b",
      });
      expect(JSON.parse(store.items.get(SECURE)!)).toEqual({
        host_a: "secret-a",
        host_b: "secret-b",
      });
      expect(await Storage.getItem(KEY)).toBe(null);
      // A restart reads the secure store alone.
      const again = secureTokenStore(store.module, ITEM);
      expect(await again.read()).toEqual({ host_a: "secret-a", host_b: "secret-b" });
    });

    test("a write goes to the secure store; Storage never sees a secret", async () => {
      await Storage.clear();
      const store = standIn();
      const secrets = secureTokenStore(store.module, ITEM);
      await secrets.write({ host_a: "secret-a" });
      expect(JSON.parse(store.items.get(SECURE)!)).toEqual({ host_a: "secret-a" });
      expect(await Storage.getItem(KEY)).toBe(null);
      await secrets.write({});
      expect(JSON.parse(store.items.get(SECURE)!)).toEqual({});
    });

    test("a failed move keeps Storage's copy, so nothing is lost", async () => {
      await Storage.clear();
      await Storage.setItem(KEY, JSON.stringify({ host_a: "t" }));
      const store = standIn();
      store.module.set = async () => {
        throw new Error("Keychain error -25308: User interaction is not allowed.");
      };
      const failed = await secureTokenStore(store.module, ITEM)
        .read()
        .then(
          () => null,
          (error: Error) => error,
        );
      expect(failed?.message).toBe("Keychain error -25308: User interaction is not allowed.");
      expect(await Storage.getItem(KEY)).toBe(JSON.stringify({ host_a: "t" }));
      await Storage.clear();
    });

    test("a build without the Keychain entitlement (-34018) keeps the map in Storage, saying so once", async () => {
      await Storage.clear();
      await Storage.setItem(KEY, JSON.stringify({ host_a: "t" }));
      const store = standIn();
      store.module.get = async () => {
        store.calls.push("get");
        throw new Error("Keychain error -34018: A required entitlement is not present.");
      };
      const lines: string[] = [];
      const secrets = secureTokenStore(store.module, ITEM, (line) => lines.push(line));
      expect(await secrets.read()).toEqual({ host_a: "t" });
      await secrets.write({ host_a: "t", host_b: "u" });
      expect(await secrets.read()).toEqual({ host_a: "t", host_b: "u" });
      expect(await Storage.getItem(KEY)).toBe(JSON.stringify({ host_a: "t", host_b: "u" }));
      expect(store.calls).toEqual(["get"]);
      expect(lines).toEqual([
        "[tokens] this build has no Keychain entitlement (Error: Keychain error -34018: A required entitlement is not present.): tokens stay in Storage",
      ]);
      await Storage.clear();
    });

    test("no backend on this platform: Storage, as before", async () => {
      await Storage.clear();
      const store = standIn("none");
      const secrets = secureTokenStore(store.module, ITEM);
      await secrets.write({ host_a: "t" });
      expect(store.calls).toEqual([]);
      expect(await Storage.getItem(KEY)).toBe(JSON.stringify({ host_a: "t" }));
      await Storage.clear();
    });
  });

  describe("channelSecureStore", () => {
    test("the beta's services are its own: a host saved there is not Hoorse's, nor read from it", async () => {
      await Storage.clear();
      const store = standIn();
      // Hoorse (stable) saved a host's password and a route's headers.
      const hoorse = secureTokenStore(channelSecureStore(store.module, "stable"), HOST_PASSWORDS_ITEM);
      const hoorseHeaders = secureTokenStore(channelSecureStore(store.module, "stable"), ROUTE_HEADERS_ITEM);
      await hoorse.write({ host_a: "hoorse-secret" });
      await hoorseHeaders.write({ host_a: '{"CF-Access-Client-Id":"hoorse"}' });
      expect([...store.items.keys()].sort()).toEqual([
        `${SECURE_SERVICE}/${HOST_PASSWORDS_ITEM.account}`,
        `${SECURE_SERVICE}/${ROUTE_HEADERS_ITEM.account}`,
      ]);
      const before = new Map(store.items);

      // The beta over the same Keychain starts empty (its own services).
      const beta = secureTokenStore(channelSecureStore(store.module, "beta"), HOST_PASSWORDS_ITEM);
      const betaHeaders = secureTokenStore(channelSecureStore(store.module, "beta"), ROUTE_HEADERS_ITEM);
      expect(await beta.read()).toEqual({});
      expect(await betaHeaders.read()).toEqual({});

      // What the beta saves, and what it saves over the same host id, leaves Hoorse's items alone.
      await beta.write({ host_a: "beta-secret", host_b: "beta-only" });
      await betaHeaders.write({ host_a: '{"CF-Access-Client-Id":"beta"}' });
      for (const [key, value] of before) expect(store.items.get(key)).toBe(value);
      expect(store.items.get(`${SECURE_SERVICE}-beta/${HOST_PASSWORDS_ITEM.account}`)).toBe(
        JSON.stringify({ host_a: "beta-secret", host_b: "beta-only" }),
      );
      expect(await hoorse.read()).toEqual({ host_a: "hoorse-secret" });
      expect(await beta.read()).toEqual({ host_a: "beta-secret", host_b: "beta-only" });
    });

    test("delete and backend go through with the channel's service", async () => {
      const store = standIn("android-keystore");
      store.items.set("hoorse-beta/a", "x");
      store.items.set("hoorse/a", "y");
      const beta = channelSecureStore(store.module, "beta");
      expect(beta.backend()).toBe("android-keystore");
      await beta.delete("hoorse", "a");
      expect([...store.items.entries()]).toEqual([["hoorse/a", "y"]]);
    });
  });

  describe("secureStoreFor", () => {
    const module = (builtFor: string, backend = "keychain"): PlatformSecureStoreModule => ({
      ...standIn(backend).module,
      builtFor: () => builtFor,
    });

    test("the module of the device the app runs on", () => {
      const ios = module("ios");
      expect(secureStoreFor(ios, "ios")).toBe(ios);
      const android = module("android", "android-keystore");
      expect(secureStoreFor(android, "android")).toBe(android);
      const mac = module("macos");
      expect(secureStoreFor(mac, "macos")).toBe(mac);
    });

    test("a channel other than stable's gets the module with that channel's services", async () => {
      const mac = module("macos");
      const beta = secureStoreFor(mac, "macos", "beta");
      expect(beta).not.toBe(mac);
      await beta?.set("hoorse", "a", "v");
      expect(await mac.get("hoorse-beta", "a")).toBe("v");
      expect(await mac.get("hoorse", "a")).toBe(null);
      expect(secureStoreFor(mac, "macos", "stable")).toBe(mac);
    });

    test("not the Mac's build playing a device (nsh test headless), nor one without a backend", () => {
      expect(secureStoreFor(module("macos"), "ios")).toBe(null);
      expect(secureStoreFor(module("macos"), "android")).toBe(null);
      expect(secureStoreFor(module("linux", "none"), "linux")).toBe(null);
      expect(secureStoreFor(null, "ios")).toBe(null);
      const throwing = {
        ...module("ios"),
        builtFor: () => {
          throw new Error("no");
        },
      };
      expect(secureStoreFor(throwing, "ios")).toBe(null);
    });
  });
});
