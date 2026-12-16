import { describe, expect, it } from "bun:test";
import { renderDaemonService } from "./service.js";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { waitFor } from "../../../../../test-utils/bun.js";
import { processOutput, spawnTestProcess } from "../../../tests/helpers/cleanup.ts";

describe("daemon service definitions", () => {
  const options = {
    binary: '/opt/Hoorse & "tools"/hoorse',
    home: "/tmp/hoorse $100%/home",
    path: "/usr/bin:/opt/agents/bin",
  };
  it("collects private bounded timestamped manager output", () => {
    const service = renderDaemonService(options);
    expect(service).toContain("--hoorse-role=manager-output");
    expect(service).toContain("<key>StandardOutPath</key><string>/dev/null</string>");
    expect(service).toContain("<key>StandardErrorPath</key><string>/dev/null</string>");
    expect(service).toContain("<key>Umask</key><integer>63</integer>");
  });
  it("prints a launchd agent with literal paths and provider PATH", () => {
    const service = renderDaemonService(options);
    expect(service).toContain("<key>Label</key><string>com.ragokan.hoorse.daemon</string>");
    expect(service).toContain("/opt/Hoorse &amp; &quot;tools&quot;/hoorse");
    expect(service).toContain("daemon run --home");
    expect(service).toContain("<key>PATH</key><string>/usr/bin:/opt/agents/bin</string>");
    expect(service).toContain("<key>BUN_CONFIG_CONNECT_ATTEMPT_DELAY_MS</key><string>0</string>");
    expect(service).toContain("<string>/tmp/hoorse $100%/home</string>");
  });
  it("rejects relative paths and control characters", () => {
    expect(() => renderDaemonService({ ...options, binary: "hoorse" })).toThrow();
    expect(() => renderDaemonService({ ...options, home: "/tmp/a\nb" })).toThrow();
  });

  // The fixture and its collector start from source under the CLI's ArkType preload, and a loaded
  // host can delay either by seconds: the 1 s default flaked. Each wait gets 30 s; the test 90 s.
  it("runs the printed command with literal paths, a private collector and unchanged PID", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hoorse-manager-command-"));
    const home = path.join(root, `home $100% & ' "`);
    const binary = path.join(root, `hoorse $literal% & ' ".ts`);
    const pid = path.join(root, "manager.pid");
    const stopped = path.join(root, "stopped");
    const entry = path.resolve(
      import.meta.dirname,
      "../../../../server/scripts/manager-output-entrypoint.ts",
    );
    await writeFile(
      binary,
      `#!${process.execPath}\nimport {writeFileSync} from 'node:fs';\nif (process.argv[2] === '--hoorse-role=manager-output') {process.argv.splice(2,1);await import(${JSON.stringify(entry)});} else {\nif (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(['daemon','run','--home',${JSON.stringify(home)}])) process.exit(8);\nwriteFileSync(${JSON.stringify(pid)},String(process.pid));console.log('[DaemonRunner] Starting fixture');console.error('Error: opaque-manager-secret');console.error('');console.error('UNRECOGNIZED_SETTING=opaque-env-secret');console.error('');\nprocess.on('SIGTERM',() => {writeFileSync(${JSON.stringify(stopped)},'done');process.exit(0);});setInterval(() => {},1000);}`,
      { mode: 0o700 },
    );
    const service = renderDaemonService({ binary, home, path: process.env.PATH! });
    const args = [
      ...service
        .match(/<key>ProgramArguments<\/key><array>(.*?)<\/array>/)![1]!
        .matchAll(/<string>(.*?)<\/string>/g),
    ].map((match) =>
      match[1]!
        .replaceAll("&quot;", '"')
        .replaceAll("&apos;", "'")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&"),
    );
    const [command, ...rest] = args;
    const child = spawnTestProcess(command!, rest, {
      env: { PATH: process.env.PATH },
      stdio: ["ignore", "ignore", "pipe"],
    });
    const exited = processOutput(child);
    try {
      await waitFor(async () => expect(Number(await readFile(pid, "utf8"))).toBe(child.pid!), {
        timeout: 30_000,
      });
      const file = path.join(home, "manager-logs/output.log");
      await waitFor(
        async () => expect(await readFile(file, "utf8")).toContain('"kind":"exception"'),
        { timeout: 30_000 },
      );
      const text = await readFile(file, "utf8");
      expect(text).not.toContain("opaque-manager-secret");
      expect(text).not.toContain("opaque-env-secret");
      expect(JSON.parse(text.split("\n")[0]!).time).toBeGreaterThan(0);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect((await stat(path.dirname(file))).mode & 0o777).toBe(0o700);
      child.kill("SIGTERM");
      expect((await exited).exitCode).toBe(0);
      expect(await readFile(stopped, "utf8")).toBe("done");
    } finally {
      child.kill();
      await exited;
      await rm(root, { recursive: true, force: true });
    }
  }, 90_000);
});
