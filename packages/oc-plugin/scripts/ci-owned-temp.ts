import { randomUUID } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, parse, resolve, sep } from "node:path";

const marker = ".hoorse-temp-owner.json";
const processRun: string = randomUUID();
const minted = new Map<string, string>();

export interface OwnedTemp {
  readonly path: string;
  readonly owner: string;
}

interface Receipt extends OwnedTemp {
  run: string;
  device: string;
  inode: string;
  nonce: string;
}

function ownerFor(receipt: Omit<Receipt, "owner">): string {
  return new Bun.CryptoHasher("sha256")
    .update(
      JSON.stringify([receipt.path, receipt.run, receipt.device, receipt.inode, receipt.nonce]),
    )
    .digest("hex");
}

function refuse(reason: string): never {
  throw new Error(`Temporary cleanup refused: ${reason}`);
}

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function assertNotProtected(path: string): void {
  const protectedPaths = [
    parse(path).root,
    "/tmp",
    tmpdir(),
    process.env.TMPDIR,
    process.env.HOME,
    homedir(),
  ].filter((value): value is string => Boolean(value));
  if (protectedPaths.some((value) => path === resolve(value) || path === canonical(value)))
    refuse("protected root");
}

function assertNoSymlinks(path: string): void {
  let current = parse(path).root;
  for (const part of path.slice(current.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    if (lstatSync(current).isSymbolicLink()) refuse("symlink in cleanup path");
  }
}

// The owner and run receipt bind cleanup to an actual mkdtemp result, not a name prefix or TMPDIR.
export function createOwnedTemp(
  options: {
    parent?: string;
    prefix?: string;
    run?: string;
  } = {},
): OwnedTemp {
  const run = options.run ?? processRun;
  if (!run) refuse("missing run identity");
  const prefix = options.prefix ?? "hoorse-owned-";
  if (!/^[\w.-]+$/.test(prefix) || prefix === "." || prefix === "..")
    refuse("invalid temporary-directory prefix");
  const parent = realpathSync(options.parent ?? tmpdir());
  assertNoSymlinks(parent);
  const path = mkdtempSync(join(parent, prefix));
  if (dirname(path) !== parent || path === parent) refuse("unexpected mkdtemp result");
  assertNotProtected(path);
  assertNoSymlinks(path);
  const stat = lstatSync(path, { bigint: true });
  const identity = {
    path,
    run,
    device: stat.dev.toString(),
    inode: stat.ino.toString(),
    nonce: randomUUID(),
  };
  const owner = ownerFor(identity);
  const receipt: Receipt = { ...identity, owner };
  writeFileSync(join(path, marker), JSON.stringify(receipt), { flag: "wx", mode: 0o600 });
  minted.set(owner, path);
  return Object.freeze({ path, owner });
}

export function assertOwnedTemp(owned: OwnedTemp, run = processRun): string {
  if (!run || !owned.owner || !isAbsolute(owned.path) || resolve(owned.path) !== owned.path)
    refuse("invalid ownership handle");
  const root = owned.path;
  assertNotProtected(root);
  assertNoSymlinks(root);
  if (run === processRun && minted.get(owned.owner) !== root)
    refuse("directory was not minted by this process run");
  const stat = lstatSync(root, { bigint: true });
  if (!stat.isDirectory()) refuse("not a temporary directory");
  const receiptPath = join(root, marker);
  const receiptStat = lstatSync(receiptPath);
  if (!receiptStat.isFile() || receiptStat.isSymbolicLink()) refuse("invalid ownership receipt");
  let receipt: Partial<Receipt>;
  try {
    receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
  } catch {
    refuse("unreadable ownership receipt");
  }
  if (
    !receipt ||
    receipt.path !== root ||
    receipt.owner !== owned.owner ||
    receipt.run !== run ||
    receipt.device !== stat.dev.toString() ||
    receipt.inode !== stat.ino.toString() ||
    typeof receipt.nonce !== "string" ||
    ownerFor(receipt as Receipt) !== owned.owner
  )
    refuse("directory was not created by this run");
  return root;
}

export interface CleanupOptions {
  run?: string;
  // Negative checks always inject a recorder: a broken guard cannot delete a system path.
  remove?: (path: string) => void;
}

export function removeOwnedTemp(owned: OwnedTemp, options: CleanupOptions = {}): void {
  const root = assertOwnedTemp(owned, options.run ?? processRun);
  (options.remove ?? ((path) => rmSync(path, { recursive: true, force: false })))(root);
}

if (import.meta.main) {
  const [command, path, value, run] = process.argv.slice(2);
  try {
    if (command === "run-id") {
      process.stdout.write(`local:${randomUUID()}\n`);
    } else if (!path || !value || !run) {
      throw new Error("Expected create <parent> <prefix> <run> or cleanup <root> <owner> <run>");
    } else if (command === "create") {
      const owned = createOwnedTemp({ parent: path, prefix: value, run });
      process.stdout.write(`${owned.path}\t${owned.owner}\n`);
    } else if (command === "cleanup") {
      removeOwnedTemp({ path, owner: value }, { run });
    } else {
      throw new Error("Unknown owned temporary-directory operation");
    }
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Owned temporary-directory operation failed",
    );
    process.exitCode = 1;
  }
}
