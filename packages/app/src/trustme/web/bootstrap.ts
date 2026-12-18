// The Trustme web shell's bootstrap (INTERFACES.md §2): the daemon serves this JSON at the site's
// own origin behind the Access check, so the browser needs no pairing: the daemon key authenticates
// the encrypted route and the person view is this page's own. The page only reads what it is given.
import { decodeDaemonPublicKey } from "../../core/client/e2ee";

/** The signed-in person, as POST /trustme/bootstrap.json carries them (§2 PersonView). */
export interface TrustmePersonView {
  id: string;
  name: string;
  /** A data:image/... URL, at most 96 KB. */
  avatar?: string;
  seesAll: boolean;
}

/** GET /trustme/bootstrap.json (INTERFACES.md §2). */
export interface TrustmeBootstrap {
  serverId: string;
  /** The daemon's static key, in the pairing payload's encoded form. */
  e2eePublicKey: string;
  daemonVersion: string;
  me: TrustmePersonView;
}

export const BOOTSTRAP_PATH = "/trustme/bootstrap.json";

export class BootstrapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BootstrapError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The bootstrap JSON as the contract defines it; throws BootstrapError on anything else. */
export function parseBootstrap(value: unknown): TrustmeBootstrap {
  if (!isRecord(value)) throw new BootstrapError("The host's bootstrap is not an object.");
  const { serverId, e2eePublicKey, daemonVersion, me } = value;
  if (typeof serverId !== "string" || !serverId) throw new BootstrapError("The host's bootstrap has no serverId.");
  if (typeof e2eePublicKey !== "string" || !e2eePublicKey) throw new BootstrapError("The host's bootstrap has no daemon key.");
  try {
    decodeDaemonPublicKey(e2eePublicKey);
  } catch {
    throw new BootstrapError("The host's bootstrap has an invalid daemon key.");
  }
  if (typeof daemonVersion !== "string") throw new BootstrapError("The host's bootstrap has no daemonVersion.");
  if (!isRecord(me) || typeof me.id !== "string" || !me.id || typeof me.name !== "string" || typeof me.seesAll !== "boolean") {
    throw new BootstrapError("The host's bootstrap has no valid person.");
  }
  if (me.avatar !== undefined && typeof me.avatar !== "string") throw new BootstrapError("The host's bootstrap has an invalid avatar.");
  return {
    serverId,
    e2eePublicKey,
    daemonVersion,
    me: {
      id: me.id,
      name: me.name,
      seesAll: me.seesAll,
      ...(typeof me.avatar === "string" ? { avatar: me.avatar } : {}),
    },
  };
}

export interface FetchBootstrapOptions {
  fetch?: typeof fetch;
  /** Defaults to the contract's same-origin path. */
  url?: string;
}

/**
 * The page asks for the bootstrap as it parses (trustme/web/static/trustme-early.js) and keeps the pending response here:
 * this app runs in a realm the player creates after the 10 MB runtime has arrived, 2 to 3 seconds later on a cold load.
 */
const EARLY_BOOTSTRAP_KEY = "__trustmeBootstrap";

type EarlyHolder = { [EARLY_BOOTSTRAP_KEY]?: Promise<Response> };

/** The page's early read, once: a later read (a reconnect, a sign-in) asks the host again. */
function takeEarlyRead(): Promise<Response> | undefined {
  const page = (globalThis as { parent?: EarlyHolder }).parent;
  for (const holder of [globalThis as EarlyHolder, page]) {
    try {
      const read = holder?.[EARLY_BOOTSTRAP_KEY];
      if (read) {
        delete holder[EARLY_BOOTSTRAP_KEY];
        return read;
      }
    } catch {
      // A cross-origin parent: the page is not Trustme's own.
    }
  }
  return undefined;
}

async function readBootstrap(response: Response): Promise<TrustmeBootstrap> {
  if (!response.ok) throw new BootstrapError(`The host refused its bootstrap (HTTP ${response.status}).`);
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new BootstrapError("The host's bootstrap is not JSON.");
  }
  return parseBootstrap(body);
}

/**
 * Reads the bootstrap the shell was served with. A failed or invalid response throws. The page's early read is taken
 * when there is one; if it failed, the host is asked again.
 */
export async function fetchBootstrap(options: FetchBootstrapOptions = {}): Promise<TrustmeBootstrap> {
  if (!options.fetch && options.url === undefined) {
    const early = takeEarlyRead();
    if (early) {
      try {
        return await readBootstrap(await early);
      } catch {
        // Fall through: the error worth reporting is the one from asking again.
      }
    }
  }
  const request = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await request(options.url ?? BOOTSTRAP_PATH, {
      method: "GET",
      headers: { accept: "application/json" },
      credentials: "same-origin",
    });
  } catch (error) {
    throw new BootstrapError(`The host could not be asked who you are: ${error instanceof Error ? error.message : String(error)}`);
  }
  return readBootstrap(response);
}
