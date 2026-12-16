// usage: bun --no-env-file scripts/mac-sign-identity.mjs
//
// Picks the code-signing identity for the Mac builds (the daemon binary and Hoorse.app) and prints
// its SHA-1 on stdout, with a line naming it on stderr. Exits 1 with the reason when there is none.
//
// An ad-hoc signature has no designated requirement but its cdhash, so macOS treats every build as
// a new program and asks for its privacy (TCC) grants and Keychain access again. A certificate's
// requirement names the signing identifier and the certificate, so grants survive an update. That
// is why there is no ad-hoc fallback.
//
// HOORSE_MAC_SIGN_IDENTITY picks one: a SHA-1 from `security find-identity -v -p codesigning`, or
// a name or part of one. Otherwise the type decides: a Developer ID Application identity, else an
// Apple Development one. A renewed certificate sits beside the old one under the same name, which
// makes the name ambiguous to codesign, so the choice is a SHA-1: the certificate that expires
// last. Two different names of the chosen type stop the build, since switching between them would
// reset the grants; set the variable then.
import { X509Certificate } from "node:crypto";
import { fileURLToPath } from "node:url";

export const SIGN_IDENTITY_ENV = "HOORSE_MAC_SIGN_IDENTITY";
const IDENTITY_TYPES = ["Developer ID Application", "Apple Development"];

/** Parses `security find-identity -v -p codesigning` into `{ hash, name }` pairs. */
export function parseFindIdentity(output) {
  const identities = [];
  for (const line of output.split("\n")) {
    const match = /^\s*\d+\)\s+([0-9A-F]{40})\s+"(.*)"\s*$/.exec(line);
    if (match) identities.push({ hash: match[1], name: match[2] });
  }
  return identities;
}

/** Maps SHA-1 to expiry from `security find-certificate -a -Z -p` output. */
export function parseCertificateExpiry(output) {
  const expiry = new Map();
  const blocks = output.split(/^(?=SHA-1 hash:)/m);
  for (const block of blocks) {
    const hash = /^SHA-1 hash:\s*([0-9A-F]{40})/m.exec(block)?.[1];
    const pem = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/.exec(block)?.[0];
    if (!hash || !pem) continue;
    try {
      expiry.set(hash, new Date(new X509Certificate(pem).validTo));
    } catch {
      // A certificate Node can't parse is not one we sign with; its expiry stays unknown.
    }
  }
  return expiry;
}

function latest(candidates) {
  return [...candidates].sort(
    (a, b) => (b.notAfter?.getTime() ?? 0) - (a.notAfter?.getTime() ?? 0),
  )[0];
}

function namesOf(candidates) {
  return [...new Set(candidates.map((identity) => identity.name))];
}

/**
 * Picks one of `identities` (`{ hash, name, notAfter }`, the valid code-signing identities).
 * Throws an Error that says what to do when none fits.
 */
export function pickMacSignIdentity(identities, override) {
  const wanted = override?.trim();
  if (wanted) {
    const byHash = identities.find((identity) => identity.hash === wanted.toUpperCase());
    if (byHash) return byHash;
    const matches = identities.filter((identity) => identity.name.includes(wanted));
    const names = namesOf(matches);
    if (names.length === 1) return latest(matches);
    if (names.length > 1) {
      throw new Error(
        `${SIGN_IDENTITY_ENV}="${wanted}" matches ${names.length} identities (${names.join("; ")}); use a fuller name or the SHA-1 from \`security find-identity -v -p codesigning\``,
      );
    }
    throw new Error(
      `${SIGN_IDENTITY_ENV}="${wanted}" matches no valid code-signing identity in the keychain; \`security find-identity -v -p codesigning\` lists them`,
    );
  }
  for (const type of IDENTITY_TYPES) {
    const matches = identities.filter((identity) => identity.name.startsWith(`${type}:`));
    const names = namesOf(matches);
    if (names.length === 1) return latest(matches);
    if (names.length > 1) {
      throw new Error(
        `the keychain holds ${names.length} ${type} identities (${names.join("; ")}); set ${SIGN_IDENTITY_ENV} to the one that signs Hoorse`,
      );
    }
  }
  throw new Error(
    `no Developer ID Application or Apple Development identity in the keychain, so the Mac build can't be signed. Create one in Xcode (Settings → Accounts → Manage Certificates), or set ${SIGN_IDENTITY_ENV} to an identity from \`security find-identity -v -p codesigning\``,
  );
}

function security(args) {
  const result = Bun.spawnSync(["/usr/bin/security", ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.exitCode !== 0) {
    const stderr = result.stderr.toString().trim();
    throw new Error(
      `Command failed: /usr/bin/security ${args.join(" ")}${stderr ? `\n${stderr}` : ""}`,
    );
  }
  return result.stdout.toString();
}

/** Resolves the identity from the login keychain. Returns `{ hash, name, notAfter }`. */
export function resolveMacSignIdentity(env = process.env) {
  if (process.platform !== "darwin") {
    throw new Error("signing a Mac build needs macOS: codesign and the keychain run only there");
  }
  const identities = parseFindIdentity(security(["find-identity", "-v", "-p", "codesigning"]));
  const expiry = parseCertificateExpiry(security(["find-certificate", "-a", "-Z", "-p"]));
  for (const identity of identities) identity.notAfter = expiry.get(identity.hash);
  return pickMacSignIdentity(identities, env[SIGN_IDENTITY_ENV]);
}

export function describeMacSignIdentity(identity) {
  const expires = identity.notAfter
    ? `, expires ${identity.notAfter.toISOString().slice(0, 10)}`
    : "";
  return `signing with "${identity.name}" (${identity.hash.slice(0, 8)}…${expires})`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const identity = resolveMacSignIdentity();
    process.stderr.write(`${describeMacSignIdentity(identity)}\n`);
    process.stdout.write(`${identity.hash}\n`);
  } catch (error) {
    process.stderr.write(`mac-sign-identity: ${error.message}\n`);
    process.exit(1);
  }
}
