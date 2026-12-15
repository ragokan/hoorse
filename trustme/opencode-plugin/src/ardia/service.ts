// One Ardia session per OpenCode session: an `ardia mcp --namespace trustme --session <id>`
// child started on the first call, every command going through its browser_act tool. The session
// opens its own background tab (open about:blank) before its first command so Ardia never falls
// back to the owner's active tab, and reopens one after a command that may have closed it.
import { mkdir, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ArdiaError,
  ardiaReachable,
  ardiaRunningPid,
  childEnv,
  closeAllArdia,
  fileExists,
  quitArdia,
  runCli,
  startArdia,
  type ArdiaConfig,
  type CliResult,
} from "./cli";
import { connectMcp, type McpClient, type McpToolResult } from "./mcp";

export const DEFAULT_GRACE_MS = 60_000;
const START_TIMEOUT_MS = 30_000;
const POLL_MS = 250;
const GONE = /\((?:daemon_unreachable|connection_lost|socket_refused)\)/;
const TAB_GONE = /\(tab_gone\)|This session's tab \[t\d+\] is gone/;
const TAB_LINE = /^(\u2192| ) \[(t\d+)\]/u;
const OWN_TAB = / \(opened by this session(?:; in use by session [^()]*)?\)$/;

export interface ActInput {
  readonly command: string;
  readonly args: readonly string[];
  readonly stdin?: string;
  readonly full?: boolean;
  readonly maxOutput?: number;
}

export interface TabInfo {
  readonly own: boolean;
  readonly current: boolean;
}

/** "→ [t2] Title - url (opened by this session)": a tab counts as its own only when every line says so. */
export function parseTabList(text: string): Map<string, TabInfo> {
  const tabs = new Map<string, TabInfo>();
  for (const line of text.split("\n")) {
    const match = TAB_LINE.exec(line);
    if (!match) continue;
    const id = match[2]!;
    const seen = tabs.get(id) ?? { own: true, current: true };
    tabs.set(id, {
      own: seen.own && OWN_TAB.test(line),
      current: seen.current && match[1] === "\u2192",
    });
  }
  return tabs;
}

const hasOwnCurrent = (tabs: ReadonlyMap<string, TabInfo>) =>
  [...tabs.values()].some((tab) => tab.own && tab.current);

const textOf = (result: McpToolResult) =>
  (result.content ?? []).map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("\n");

function mayDropTab(input: ActInput) {
  const drops = (words: readonly unknown[]) =>
    words[0] === "close" || (words[0] === "tab" && words[1] === "close");
  if (input.command !== "batch") return drops([input.command, ...input.args]);
  return (input.stdin ?? "").split("\n").some((line) => {
    try {
      const words: unknown = JSON.parse(line);
      return Array.isArray(words) && drops(words);
    } catch {
      return false;
    }
  });
}

export const newSessionId = () => "t" + crypto.randomUUID().replaceAll("-", "").slice(0, 24);

export class BrowserSession {
  readonly id = newSessionId();
  private readonly dir: string;
  private held = false;
  private ready = false;
  private hasTab = false;
  private readonly lifetime = new AbortController();
  private closing: Promise<void> | undefined;
  private client: McpClient | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly service: ArdiaService,
    private readonly config: ArdiaConfig,
  ) {
    this.dir = join(config.runDir, this.id);
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => null);
    return next;
  }

  private signalFor(caller: AbortSignal | undefined): AbortSignal {
    return caller ? AbortSignal.any([this.lifetime.signal, caller]) : this.lifetime.signal;
  }

  private async workdir(): Promise<string> {
    this.lifetime.signal.throwIfAborted();
    await mkdir(join(this.dir, "out"), { recursive: true, mode: 0o700 });
    await mkdir(join(this.dir, "uploads"), { recursive: true, mode: 0o700 });
    return this.dir;
  }

  workdirPath(): string {
    return this.dir;
  }

  private async attach(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    await this.workdir();
    if (!this.held) {
      this.held = true;
      this.service.hold();
    }
    if (!this.ready) {
      await this.service.ensure(signal);
      this.ready = true;
    }
    signal.throwIfAborted();
  }

  private async connect(signal: AbortSignal): Promise<McpClient> {
    if (this.config.binary === undefined) throw new ArdiaError("not_installed");
    try {
      return await connectMcp(
        [this.config.binary, "mcp", "--namespace", this.config.namespace, "--session", this.id],
        childEnv(this.config.home, this.dir),
        this.dir,
        signal,
      );
    } catch (error) {
      if (error instanceof ArdiaError) throw error;
      throw new ArdiaError("call");
    }
  }

  private async disconnect(): Promise<void> {
    const old = this.client;
    this.client = undefined;
    await old?.close().catch(() => null);
  }

  private call(current: McpClient, input: ActInput, signal: AbortSignal) {
    return current.callTool(
      "browser_act",
      {
        command: input.command,
        args: [...input.args],
        ...(input.stdin === undefined ? {} : { stdin: input.stdin }),
        ...(input.full === undefined ? {} : { full: input.full }),
        ...(input.maxOutput === undefined ? {} : { maxOutput: input.maxOutput }),
      },
      { timeoutMs: this.config.callTimeoutMs, signal },
    );
  }

  private async listTabs(current: McpClient, signal: AbortSignal) {
    const listed = await this.call(current, { command: "tab", args: ["list"] }, signal);
    if (listed.isError) throw new ArdiaError("call");
    return parseTabList(textOf(listed));
  }

  private async ensureTab(current: McpClient, signal: AbortSignal): Promise<void> {
    if (this.hasTab) return;
    const opened = await this.call(current, { command: "open", args: ["about:blank"] }, signal);
    if (opened.isError) throw new ArdiaError("no_tab");
    this.hasTab = true;
  }

  private async upstream<T>(
    label: string,
    signal: AbortSignal,
    work: (current: McpClient) => Promise<T>,
  ): Promise<T> {
    await this.attach(signal);
    this.client ??= await this.connect(signal);
    try {
      return await work(this.client);
    } catch (error) {
      if (error instanceof ArdiaError && error.reason === "no_tab") throw error;
      this.hasTab = false;
      if (signal.aborted) throw new ArdiaError("ended");
      await this.disconnect();
      this.ready = false;
      void label;
      throw new ArdiaError("call");
    }
  }

  act(input: ActInput, caller?: AbortSignal): Promise<McpToolResult> {
    return this.serial(() => {
      const signal = this.signalFor(caller);
      return this.upstream(input.command, signal, async (current) => {
        await this.ensureTab(current, signal);
        const result = await this.call(current, input, signal);
        const said = textOf(result);
        if (result.isError && GONE.test(said)) {
          this.ready = false;
          this.hasTab = false;
        } else if (result.isError && TAB_GONE.test(said)) {
          this.hasTab = false;
        } else if (mayDropTab(input)) {
          const tabs = await this.listTabs(current, signal).catch(() => null);
          if (tabs === null || !hasOwnCurrent(tabs)) this.hasTab = false;
        }
        return result;
      });
    });
  }

  tabs(caller?: AbortSignal): Promise<Map<string, TabInfo>> {
    return this.serial(() => {
      const signal = this.signalFor(caller);
      return this.upstream("tab list", signal, async (current) => {
        await this.ensureTab(current, signal);
        return this.listTabs(current, signal);
      });
    });
  }

  cli(args: readonly string[], caller?: AbortSignal): Promise<CliResult> {
    return this.serial(async () => {
      const signal = this.signalFor(caller);
      await this.attach(signal);
      const result = await runCli(
        this.config,
        ["browse", "--namespace", this.config.namespace, "--session", this.id, ...args],
        { dir: this.dir, signal },
      );
      if (signal.aborted) throw new ArdiaError("ended");
      if (result.code === 2) this.ready = false;
      return result;
    });
  }

  close(): Promise<void> {
    this.lifetime.abort(new ArdiaError("ended"));
    this.closing ??= this.serial(async () => {
      if (this.client) {
        await this.client
          .callTool("browser_act", { command: "close", args: [] }, { timeoutMs: 5_000 })
          .catch(() => null);
        await this.disconnect();
      }
      if (this.held) {
        this.held = false;
        this.service.release();
      }
      await rm(this.dir, { recursive: true, force: true }).catch(() => null);
    });
    return this.closing;
  }
}

export class ArdiaService {
  private readonly sessions = new Map<string, BrowserSession>();
  private active = 0;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private readonly marker: string;

  constructor(
    readonly config: ArdiaConfig,
    private readonly graceMs: number = DEFAULT_GRACE_MS,
  ) {
    this.marker = join(config.runDir, "ardia-started");
  }

  session(key: string): BrowserSession {
    let session = this.sessions.get(key);
    if (!session) {
      session = new BrowserSession(this, this.config);
      this.sessions.set(key, session);
    }
    return session;
  }

  hold(): void {
    this.active++;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
    if (this.active === 0 && !this.closed) this.scheduleIdle();
  }

  private scheduleIdle(): void {
    if (this.idleTimer) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      void this.cleanup();
    }, this.graceMs);
    this.idleTimer.unref?.();
  }

  private async cleanup(): Promise<void> {
    if (this.active > 0) return;
    if (this.config.binary === undefined) return;
    if (await ardiaReachable(this.config)) await closeAllArdia(this.config);
    if (!(await fileExists(this.marker))) return;
    const pid = await ardiaRunningPid(this.config);
    if (pid !== undefined) {
      quitArdia(pid);
      await unlink(this.marker).catch(() => null);
    }
  }

  async ensure(signal: AbortSignal): Promise<void> {
    if (await ardiaReachable(this.config, signal)) return;
    if (this.config.binary === undefined || !(await fileExists(this.config.binary)))
      throw new ArdiaError("not_installed");
    if ((await ardiaRunningPid(this.config)) !== undefined) throw new ArdiaError("no_control");
    if (!(await startArdia(this.config))) throw new ArdiaError("start_failed");
    await mkdir(this.config.runDir, { recursive: true, mode: 0o700 });
    await writeFile(this.marker, new Date().toISOString() + "\n", { mode: 0o600 }).catch(
      () => null,
    );
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      if (await ardiaReachable(this.config, signal)) return;
      await Bun.sleep(POLL_MS);
    }
    const reason: "no_control" | "start_failed" =
      (await ardiaRunningPid(this.config)) === undefined ? "start_failed" : "no_control";
    throw new ArdiaError(reason);
  }

  async closeSession(key: string): Promise<void> {
    const session = this.sessions.get(key);
    if (!session) return;
    this.sessions.delete(key);
    await session.close();
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(sessions.map((session) => session.close()));
    await this.cleanup();
  }
}
