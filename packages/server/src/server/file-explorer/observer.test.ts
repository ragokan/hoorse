import { promises as fileSystem } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { FileObserver, type FileObserverDependencies } from "./observer.js";
import { createLogger } from "../logger.js";

// The runtime's own handle type, already cleared, so the controls schedule nothing.
function inertHandle(): ReturnType<typeof setTimeout> {
  const handle = setTimeout(() => {}, 0);
  clearTimeout(handle);
  return handle;
}

class ObservationControls implements FileObserverDependencies {
  watches = 0;
  closes = 0;
  intervals = 0;
  private change: ((filename: string | null) => void) | null = null;
  private timeouts = new Map<ReturnType<typeof setTimeout>, () => void | Promise<void>>();
  private intervalCallbacks = new Map<ReturnType<typeof setInterval>, () => void | Promise<void>>();

  watchDirectory(_directory: string, onChange: (filename: string | null) => void) {
    this.watches += 1;
    this.change = onChange;
    return { close: () => (this.closes += 1) };
  }

  setTimeout(callback: () => void | Promise<void>): ReturnType<typeof setTimeout> {
    const handle = inertHandle();
    this.timeouts.set(handle, callback);
    return handle;
  }

  clearTimeout(handle: ReturnType<typeof setTimeout>): void {
    this.timeouts.delete(handle);
  }

  setInterval(callback: () => void | Promise<void>): ReturnType<typeof setInterval> {
    const handle = inertHandle();
    this.intervals += 1;
    this.intervalCallbacks.set(handle, callback);
    return handle;
  }

  clearInterval(handle: ReturnType<typeof setInterval>): void {
    this.intervalCallbacks.delete(handle);
  }

  signalFileChange(filename: string | null): void {
    this.change?.(filename);
  }

  async fileChanged(filename: string): Promise<void> {
    this.signalFileChange(filename);
    await this.flushPendingChange();
  }

  async flushPendingChange(): Promise<void> {
    const callbacks = [...this.timeouts.values()];
    this.timeouts.clear();
    for (const callback of callbacks) await callback();
  }

  async tickIntervals(): Promise<void> {
    await Promise.all(
      [...this.intervalCallbacks.values()].map((callback) => Promise.resolve(callback())),
    );
  }
}

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function workspace() {
  const root = await mkdtemp(path.join(os.tmpdir(), "hoorse-file-observer-"));
  roots.push(root);
  await writeFile(path.join(root, "file.txt"), "one", "utf8");
  return root;
}

describe("FileObserver", () => {
  test("watch failure reports one info polling transition and its active count", async () => {
    const root = await workspace();
    const controls = new ObservationControls();
    controls.watchDirectory = () => {
      throw new Error("private detail");
    };
    const lines: Array<{ level: number; code: string; fallbackActive: number }> = [];
    const logger = createLogger(
      { level: "debug" },
      { write: (line: string) => lines.push(JSON.parse(line)) },
    );
    const observer = new FileObserver(controls);
    const first = await observer.subscribe({ cwd: root, path: "file.txt" }, () => {}, logger);
    const second = await observer.subscribe({ cwd: root, path: "file.txt" }, () => {}, logger);
    expect(lines).toMatchObject([
      { level: 30, code: "files.observation.polling", fallbackActive: 1 },
    ]);
    first.unsubscribe();
    second.unsubscribe();
    expect(lines.at(-1)?.fallbackActive).toBe(0);
    expect(JSON.stringify(lines)).not.toContain("private detail");
  });
  test("shares one parent watcher and publishes each real version once", async () => {
    const root = await workspace();
    const controls = new ObservationControls();
    const observer = new FileObserver(controls);
    const firstUpdates: string[] = [];
    const secondUpdates: string[] = [];
    const first = await observer.subscribe({ cwd: root, path: "file.txt" }, (version) =>
      firstUpdates.push(version.status),
    );
    const second = await observer.subscribe({ cwd: root, path: "file.txt" }, (version) =>
      secondUpdates.push(version.status),
    );

    await writeFile(path.join(root, "file.txt"), "changed content", "utf8");
    await controls.fileChanged("file.txt");
    await controls.fileChanged("file.txt");

    expect(controls.watches).toBe(1);
    expect(firstUpdates).toEqual(["ready"]);
    expect(secondUpdates).toEqual(["ready"]);
    first.unsubscribe();
    expect(controls.closes).toBe(0);
    second.unsubscribe();
    expect(controls.closes).toBe(1);
  });

  test("reports a pending edit to existing listeners when another listener joins", async () => {
    // A missing file keeps its unresolved path, so resolve macOS's symlinked tmpdir to share a watcher.
    const root = await realpath(await workspace());
    const controls = new ObservationControls();
    const observer = new FileObserver(controls);
    const input = { cwd: root, path: "file.txt" };
    const updates: string[] = [];
    const first = await observer.subscribe(input, (version) => updates.push(version.status));

    await unlink(path.join(root, input.path));
    controls.signalFileChange(input.path);
    const newListenerUpdates: string[] = [];
    const second = await observer.subscribe(input, (version) =>
      newListenerUpdates.push(version.status),
    );
    expect(second.initial.status).toBe("missing");

    await controls.flushPendingChange();
    expect(controls.watches).toBe(1);
    expect(updates).toEqual(["missing"]);
    expect(newListenerUpdates).toEqual([]);

    first.unsubscribe();
    second.unsubscribe();
  });

  test("coalesces concurrent subscriptions onto one watcher", async () => {
    const root = await workspace();
    const controls = new ObservationControls();
    const observer = new FileObserver(controls);

    const [first, second] = await Promise.all([
      observer.subscribe({ cwd: root, path: "file.txt" }, () => undefined),
      observer.subscribe({ cwd: root, path: "file.txt" }, () => undefined),
    ]);

    expect(controls.watches).toBe(1);
    first.unsubscribe();
    second.unsubscribe();
    expect(controls.closes).toBe(1);
  });

  test("publishes shared watcher updates in each subscriber's path coordinates", async () => {
    const root = await workspace();
    const aliasParent = await mkdtemp(path.join(os.tmpdir(), "hoorse-file-observer-alias-"));
    roots.push(aliasParent);
    const aliasRoot = path.join(aliasParent, "workspace-link");
    await symlink(root, aliasRoot, "dir");
    const controls = new ObservationControls();
    const observer = new FileObserver(controls);
    const updates: Array<{ cwd: string; path: string }> = [];
    const direct = await observer.subscribe({ cwd: root, path: "file.txt" }, () => undefined);
    const alias = await observer.subscribe({ cwd: aliasRoot, path: "file.txt" }, (version) =>
      updates.push({ cwd: version.cwd, path: version.path }),
    );

    await writeFile(path.join(root, "file.txt"), "changed content", "utf8");
    await controls.fileChanged("file.txt");

    expect(controls.watches).toBe(1);
    expect(updates).toEqual([{ cwd: aliasRoot, path: "file.txt" }]);
    direct.unsubscribe();
    alias.unsubscribe();
  });

  test("idle polling ticks stat unchanged files without opening them", async () => {
    const root = await workspace();
    const controls = new ObservationControls();
    controls.watchDirectory = () => {
      throw new Error("private detail");
    };
    const observer = new FileObserver(controls);
    const updates: string[] = [];
    const subscription = await observer.subscribe({ cwd: root, path: "file.txt" }, (version) =>
      updates.push(version.status),
    );
    expect(controls.intervals).toBe(1);
    const originalOpen = fileSystem.open;
    let opens = 0;
    fileSystem.open = async (...args: Parameters<typeof originalOpen>) => {
      opens += 1;
      return originalOpen(...args);
    };
    try {
      await controls.tickIntervals();
      await controls.tickIntervals();
      expect(opens).toBe(0);
      expect(updates).toEqual([]);
      await writeFile(path.join(root, "file.txt"), "changed content", "utf8");
      await controls.tickIntervals();
      expect(opens).toBe(1);
      expect(updates).toEqual(["ready"]);
    } finally {
      fileSystem.open = originalOpen;
      subscription.unsubscribe();
    }
  });

  test("shares one watcher and one fallback interval across files in a folder", async () => {
    const root = await workspace();
    await writeFile(path.join(root, "other.txt"), "two", "utf8");
    const controls = new ObservationControls();
    const observer = new FileObserver(controls);
    const firstUpdates: string[] = [];
    const secondUpdates: string[] = [];
    const first = await observer.subscribe({ cwd: root, path: "file.txt" }, (version) =>
      firstUpdates.push(version.status),
    );
    const second = await observer.subscribe({ cwd: root, path: "other.txt" }, (version) =>
      secondUpdates.push(version.status),
    );

    expect(controls.watches).toBe(1);
    await writeFile(path.join(root, "file.txt"), "changed", "utf8");
    await controls.fileChanged("file.txt");
    expect(firstUpdates).toEqual(["ready"]);
    expect(secondUpdates).toEqual([]);
    await writeFile(path.join(root, "other.txt"), "changed two", "utf8");
    await controls.fileChanged("other.txt");
    expect(secondUpdates).toEqual(["ready"]);
    first.unsubscribe();
    expect(controls.closes).toBe(0);
    second.unsubscribe();
    expect(controls.closes).toBe(1);

    const fallbacks = new ObservationControls();
    fallbacks.watchDirectory = () => {
      fallbacks.watches += 1;
      throw new Error("private detail");
    };
    const polling = new FileObserver(fallbacks);
    const updates: string[] = [];
    const third = await polling.subscribe({ cwd: root, path: "file.txt" }, (version) =>
      updates.push(version.status),
    );
    const fourth = await polling.subscribe({ cwd: root, path: "other.txt" }, (version) =>
      updates.push(version.status),
    );
    expect(fallbacks.watches).toBe(1);
    expect(fallbacks.intervals).toBe(1);
    await writeFile(path.join(root, "file.txt"), "changed again", "utf8");
    await writeFile(path.join(root, "other.txt"), "changed too", "utf8");
    await fallbacks.tickIntervals();
    expect(updates).toEqual(["ready", "ready"]);
    third.unsubscribe();
    fourth.unsubscribe();
  });

  test("recheckRemoved reports a deleted folder's watched files missing", async () => {
    const root = await realpath(await workspace());
    await mkdir(path.join(root, "docs"));
    await writeFile(path.join(root, "docs", "plan.md"), "plan\n", "utf8");
    const controls = new ObservationControls();
    const observer = new FileObserver(controls);
    const updates: string[] = [];
    const subscription = await observer.subscribe({ cwd: root, path: "docs/plan.md" }, (version) =>
      updates.push(version.status),
    );

    await rm(path.join(root, "docs"), { recursive: true });
    observer.recheckRemoved(path.join(root, "docs"));
    const deadline = Date.now() + 1000;
    while (updates.length === 0 && Date.now() < deadline) await Bun.sleep(5);

    expect(updates).toEqual(["missing"]);
    subscription.unsubscribe();
  });

  // The watcher is on the parent folder, which never hears about its own parent going.
  test("notices a removed ancestor folder on the recheck tick", async () => {
    const root = await realpath(await workspace());
    await mkdir(path.join(root, "docs", "nested"), { recursive: true });
    await writeFile(path.join(root, "docs", "nested", "plan.md"), "plan\n", "utf8");
    const controls = new ObservationControls();
    const observer = new FileObserver(controls);
    const updates: string[] = [];
    const subscription = await observer.subscribe(
      { cwd: root, path: "docs/nested/plan.md" },
      (version) => updates.push(version.status),
    );

    await rm(path.join(root, "docs"), { recursive: true });
    await controls.tickIntervals();

    expect(updates).toEqual(["missing"]);
    subscription.unsubscribe();
  });

  test("keeps watching for a listener that joins as the last one leaves", async () => {
    const root = await realpath(await workspace());
    const input = { cwd: root, path: "file.txt" };
    const controls = new ObservationControls();
    const observer = new FileObserver(controls);
    const leaving = await observer.subscribe(input, () => {});
    const joinedUpdates: string[] = [];
    const originalOpen = fileSystem.open;
    // The last listener leaves while the newcomer reads its first version.
    fileSystem.open = async (...args: Parameters<typeof originalOpen>) => {
      leaving.unsubscribe();
      return originalOpen(...args);
    };
    let joined;
    try {
      joined = await observer.subscribe(input, (version) => joinedUpdates.push(version.status));
    } finally {
      fileSystem.open = originalOpen;
    }
    const laterUpdates: string[] = [];
    const later = await observer.subscribe(input, (version) => laterUpdates.push(version.status));

    await writeFile(path.join(root, input.path), "changed content", "utf8");
    await controls.fileChanged(input.path);
    expect(joinedUpdates).toEqual(["ready"]);

    joined.unsubscribe();
    await unlink(path.join(root, input.path));
    await controls.fileChanged(input.path);
    expect(laterUpdates).toEqual(["ready", "missing"]);
    later.unsubscribe();
    expect(controls.closes).toBe(controls.watches);
  });

  test("publishes deletion without dropping the subscription", async () => {
    const root = await workspace();
    const controls = new ObservationControls();
    const observer = new FileObserver(controls);
    const updates: string[] = [];
    const subscription = await observer.subscribe({ cwd: root, path: "file.txt" }, (version) =>
      updates.push(version.status),
    );

    await unlink(path.join(root, "file.txt"));
    await controls.fileChanged("file.txt");

    expect(updates).toEqual(["missing"]);
    subscription.unsubscribe();
  });
});
