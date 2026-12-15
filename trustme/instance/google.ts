// Host-side Google connect flow for Trustme (run by the installer or the account's owner on the
// Trustme host; nothing here runs in the repo or tests against real Google):
//
//   bun trustme/instance/google.ts connect --root ~/.trustme --person <id> [--client <file>]
//   bun trustme/instance/google.ts status  --root ~/.trustme [--person <id>]
//   bun trustme/instance/google.ts disconnect --root ~/.trustme --person <id>
//
// The OAuth client is <root>/google/client.json ({ clientId, clientSecret, redirectUri }, 0600).
// connect prints Google's consent URL, then reads the redirect URL (even if the page fails to
// load) or the code from stdin and writes <root>/google/tokens/<person>.json (0600). Tokens never
// appear in the repo or in command output.
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  authorizeUrl,
  exchangeCode,
  fetchIdentity,
  GoogleAuthError,
  GOOGLE_REQUIRED_SCOPES,
  parseClientConfig,
  randomUrlToken,
  readClientConfig,
  readTokenRecord,
  removeTokenRecord,
  revokeGoogleToken,
  scopesFromToken,
  supportsConnector,
  writeTokenRecord,
  type GoogleClientConfig,
  type GoogleTokenRecord,
} from "../opencode-plugin/src/google/oauth";

const PERSON_ID = /^[a-z0-9-]{1,32}$/;

export interface ConnectBegin {
  state: string;
  verifier: string;
  url: string;
  config: GoogleClientConfig;
}

export function beginConnect(config: GoogleClientConfig): ConnectBegin {
  const state = randomUrlToken();
  const verifier = randomUrlToken();
  return { state, verifier, url: authorizeUrl(config, state, verifier), config };
}

/** The authorization code from a pasted redirect URL (or a bare code), checking state. */
export function parsePastedCode(pasted: string, state: string): string {
  const text = pasted.trim();
  if (!text) throw new GoogleAuthError("state");
  if (/^https?:\/\//i.test(text)) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      throw new GoogleAuthError("state");
    }
    const states = url.searchParams.getAll("state");
    if (states.length !== 1 || states[0] !== state) throw new GoogleAuthError("state");
    if (url.searchParams.has("error")) throw new GoogleAuthError("consent");
    const codes = url.searchParams.getAll("code");
    if (codes.length !== 1 || !codes[0] || codes[0].length > 4096)
      throw new GoogleAuthError("state");
    return codes[0];
  }
  if (!/^[A-Za-z0-9._~+/-]{1,4096}$/.test(text)) throw new GoogleAuthError("state");
  return text;
}

export async function finishConnect(
  googleDir: string,
  personId: string,
  begun: ConnectBegin,
  pasted: string,
  options: { fetchImpl?: typeof fetch; now?: number } = {},
): Promise<GoogleTokenRecord> {
  if (!PERSON_ID.test(personId)) throw new GoogleAuthError("config");
  const code = parsePastedCode(pasted, begun.state);
  const token = await exchangeCode(begun.config, code, begun.verifier, options);
  if (!token.refresh_token) throw new GoogleAuthError("consent");
  const scopes = scopesFromToken(token.scope, GOOGLE_REQUIRED_SCOPES);
  if (!supportsConnector(scopes, "gmail") && !supportsConnector(scopes, "calendar"))
    throw new GoogleAuthError("consent");
  const identity = await fetchIdentity(begun.config, token.access_token, options);
  const now = options.now ?? Date.now();
  const record: GoogleTokenRecord = {
    email: identity.email,
    sub: identity.sub,
    refreshToken: token.refresh_token,
    scopes,
    connectedAt: now,
    refreshTokenExpiresAt:
      token.refresh_token_expires_in === undefined
        ? null
        : now + token.refresh_token_expires_in * 1000,
    redirectUri: begun.config.redirectUri,
  };
  await writeTokenRecord(googleDir, personId, record);
  return record;
}

export async function statusFor(
  googleDir: string,
  personId?: string,
): Promise<Array<{ personId: string; record: GoogleTokenRecord | undefined }>> {
  if (personId !== undefined) {
    if (!PERSON_ID.test(personId)) throw new GoogleAuthError("config");
    return [{ personId, record: await readTokenRecord(googleDir, personId) }];
  }
  let entries: string[];
  try {
    entries = await readdir(join(googleDir, "tokens"));
  } catch {
    return [];
  }
  const people = entries
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -5))
    .filter((id) => PERSON_ID.test(id))
    .sort();
  const rows: Array<{ personId: string; record: GoogleTokenRecord | undefined }> = [];
  for (const id of people)
    rows.push({ personId: id, record: await readTokenRecord(googleDir, id) });
  return rows;
}

export async function disconnectGoogle(
  googleDir: string,
  personId: string,
  options: { fetchImpl?: typeof fetch; client?: GoogleClientConfig } = {},
): Promise<"revoked" | "not_connected"> {
  if (!PERSON_ID.test(personId)) throw new GoogleAuthError("config");
  const record = await readTokenRecord(googleDir, personId);
  if (!record) return "not_connected";
  const config = options.client ?? (await readClientConfig(googleDir));
  await revokeGoogleToken(config, record.refreshToken, options);
  await removeTokenRecord(googleDir, personId);
  return "revoked";
}

function parseConfigText(raw: string): GoogleClientConfig {
  try {
    return parseClientConfig(JSON.parse(raw) as unknown);
  } catch (error) {
    if (error instanceof GoogleAuthError) throw error;
    throw new GoogleAuthError("config");
  }
}

async function readClientFile(path: string): Promise<GoogleClientConfig> {
  return parseConfigText(await readFile(path, "utf8"));
}

const describe = (record: GoogleTokenRecord | undefined) => {
  if (!record) return "not connected";
  const grants = [
    supportsConnector(record.scopes, "gmail") ? "gmail" : undefined,
    supportsConnector(record.scopes, "calendar") ? "calendar" : undefined,
  ].filter((value): value is string => value !== undefined);
  return (
    record.email +
    " (grants: " +
    (grants.length > 0 ? grants.join(", ") : "none") +
    "; connected " +
    new Date(record.connectedAt).toISOString() +
    ")"
  );
};

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const flag = (name: string) => {
    const at = args.indexOf("--" + name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const root = flag("root");
  const person = flag("person");
  if (command !== "connect" && command !== "status" && command !== "disconnect") {
    console.error(
      "usage: bun trustme/instance/google.ts connect|status|disconnect --root <dir> [--person <id>] [--client <file>]",
    );
    process.exit(2);
  }
  if (!root) {
    console.error("--root is required");
    process.exit(2);
  }
  const googleDir = join(resolve(root), "google");
  try {
    if (command === "status") {
      const rows = await statusFor(googleDir, person);
      if (rows.length === 0) console.log("No Google connections.");
      for (const row of rows) console.log(row.personId + ": " + describe(row.record));
      return;
    }
    if (!person) {
      console.error("--person is required");
      process.exit(2);
    }
    if (command === "disconnect") {
      const outcome = await disconnectGoogle(googleDir, person);
      console.log(
        outcome === "revoked" ? "Disconnected " + person + "." : person + " was not connected.",
      );
      return;
    }
    const clientFlag = flag("client");
    const config = clientFlag
      ? await readClientFile(resolve(clientFlag))
      : await readClientConfig(googleDir);
    const begun = beginConnect(config);
    console.log(
      "Open this URL in a browser, approve access, then paste the address it redirected to",
    );
    console.log("(or just the code) below. The page itself does not need to load.");
    console.log("");
    console.log(begun.url);
    console.log("");
    const readline = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await readline.question("Redirect URL or code: ");
      const record = await finishConnect(googleDir, person, begun, answer);
      console.log("Connected " + person + " as " + record.email + ".");
    } finally {
      readline.close();
    }
  } catch (error) {
    if (error instanceof GoogleAuthError) {
      console.error("Google connect failed: " + error.reason);
    } else {
      console.error(
        "Google connect failed: " + (error instanceof Error ? error.message : "unknown"),
      );
    }
    process.exit(1);
  }
}

if (import.meta.main) await main();
