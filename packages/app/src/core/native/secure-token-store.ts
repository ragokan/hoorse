// Core's one secure store: the platform's secure storage for every secret core keeps, the Keychain
// on iOS and macOS and an AndroidKeyStore key on Android (native/hoorse-secure-store, whose items are
// readable after the first unlock, on this device only). Each secret map is one item (`SecureItem`),
// so a `TokenStore` read or write is one call: `HOST_PASSWORDS_ITEM` and `ROUTE_HEADERS_ITEM`, the
// saved hosts' passwords and their routes' private headers (a Cloudflare Access token;
// hosts/registry.ts).
//
// It replaces `storageTokenStore(item.storageKey)`, which keeps a map in NSH's plain storage.json.
// On the first read, a map still in Storage moves into the secure store, and Storage's copy is
// removed only after the secure store holds it. A module with no backend here ("none": the web,
// Linux, Windows) leaves the map in Storage, as before, and so does a build the Keychain refuses for
// a missing entitlement (-34018): NSH's iOS development hosts carry none (cli.md, "all but the
// entitlements"), only signed packages do.
import { platform, Storage } from "nsh";
import { isRecord } from "@hoorse/protocol/guards";
import { APP_CHANNEL, type AppChannel } from "./app-channel";

/** Where one secret map is kept: `{ key: text }`. */
export interface TokenStore {
  read(): Promise<Record<string, string>>;
  write(next: Record<string, string>): Promise<void>;
}

/** The map under `key` in NSH's Storage (plain JSON in the app's storage.json: no encryption). */
export function storageTokenStore(key: string): TokenStore {
  return {
    async read() {
      const text = await Storage.getItem(key);
      if (!text) return {};
      const tokens = tokensOf(text);
      if (!tokens) console.warn(`[core] the secrets saved under ${key} couldn't be read`);
      return tokens ?? {};
    },
    async write(next) {
      await Storage.setItem(key, JSON.stringify(next));
    },
  };
}

/** The `hoorse-secure-store` nshm's module (`HoorseSecureStore`), or a stand-in for tests. */
export interface SecureStoreModule {
  get(service: string, account: string): Promise<string | null>;
  set(service: string, account: string, value: string): Promise<void>;
  delete(service: string, account: string): Promise<void>;
  /** `"keychain"`, `"android-keystore"` or `"none"`. */
  backend(): string;
}

/** The nshm's module as it is linked: it also names the system it was built for. */
export interface PlatformSecureStoreModule extends SecureStoreModule {
  /** `"ios"`, `"macos"`, `"android"`, …: Rust's `std::env::consts::OS` for the module's build. */
  builtFor(): string;
}

/**
 * `module` with every Keychain service of the channel's own: the beta saves under `<service>-beta`
 * (`hoorse-beta`), so a host added there can never read or overwrite what Hoorse
 * saved, nor the other way round. The stable channel gets `module` itself: its names stay as they
 * were, or Hoorse would lose the secrets it saved.
 */
export function channelSecureStore(
  module: SecureStoreModule,
  channel: AppChannel,
): SecureStoreModule {
  if (channel === "stable") return module;
  const named = (service: string) => `${service}-${channel}`;
  return {
    get: (service, account) => module.get(named(service), account),
    set: (service, account, value) => module.set(named(service), account, value),
    delete: (service, account) => module.delete(named(service), account),
    backend: () => module.backend(),
  };
}

/**
 * `module` (named for `channel`, as `channelSecureStore` does) when it was built for the platform the
 * app runs as and has a backend there, else null, and the tokens stay in Storage. `nsh test`'s headless runner links the Mac's build and plays iOS by
 * default, so a mismatch is a test, and the Mac's Keychain is not the device's. (Headless runs that
 * play macOS match; the module's fake keeps their values in memory, native/hoorse-secure-store/src/fake.rs.)
 */
export function secureStoreFor(
  module: PlatformSecureStoreModule | null | undefined,
  os: string = platform.os,
  channel: AppChannel = APP_CHANNEL,
): SecureStoreModule | null {
  if (!module) return null;
  try {
    return module.builtFor() === os && module.backend() !== "none"
      ? channelSecureStore(module, channel)
      : null;
  } catch {
    return null;
  }
}

/** The Keychain items' service: every secret core keeps. */
export const SECURE_SERVICE = "hoorse";

/** One secret map: its item in the secure store, and its Storage key where there is none. */
export interface SecureItem {
  readonly account: string;
  readonly storageKey: string;
}

/** The saved hosts' passwords by host id (hosts/registry.ts). */
export const HOST_PASSWORDS_ITEM: SecureItem = {
  account: "host-passwords.v1",
  storageKey: "core.hostPasswords.v1",
};
/** The saved hosts' route headers by host id, each host's `RouteHeaders` as JSON (hosts/registry.ts). */
export const ROUTE_HEADERS_ITEM: SecureItem = {
  account: "route-headers.v1",
  storageKey: "core.routeHeaders.v1",
};

function tokensOf(text: string | null): Record<string, string> | null {
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

/** errSecMissingEntitlement: the build has no Keychain of its own. */
const MISSING_ENTITLEMENT = "-34018";

/** `item`'s map in `module`'s secure store (Storage where the module has no backend). */
export function secureTokenStore(
  module: SecureStoreModule,
  item: SecureItem,
  log: (line: string) => void = console.warn,
): TokenStore {
  const { account, storageKey } = item;
  const plain = storageTokenStore(storageKey);
  if (module.backend() === "none") return plain;
  let keychainless = false;
  /** `call` on the secure store; Storage's `instead` from the first missing-entitlement refusal on. */
  async function secure<T>(call: () => Promise<T>, instead: () => Promise<T>): Promise<T> {
    if (keychainless) return instead();
    try {
      return await call();
    } catch (error) {
      if (!String(error).includes(MISSING_ENTITLEMENT)) throw error;
      keychainless = true;
      log(
        `[tokens] this build has no Keychain entitlement (${String(error)}): tokens stay in Storage`,
      );
      return instead();
    }
  }
  return {
    read: () => secure(read, () => plain.read()),
    write: (next) =>
      secure(
        () => module.set(SECURE_SERVICE, account, JSON.stringify(next)),
        () => plain.write(next),
      ),
  };

  async function read(): Promise<Record<string, string>> {
    const kept = await module.get(SECURE_SERVICE, account);
    const tokens = tokensOf(kept);
    if (tokens) return tokens;
    // Nothing (or nothing readable) in the secure store: move what Storage still holds.
    const legacy = tokensOf(await Storage.getItem(storageKey));
    if (legacy) {
      await module.set(SECURE_SERVICE, account, JSON.stringify(legacy));
      await Storage.removeItem(storageKey);
      return legacy;
    }
    return {};
  }
}
