// A throwaway entry for the core's live smoke test (core-smoke.test.tsx): connects to the local
// daemon through createCore and reports counts only. Read-only: it lists, never writes.
import { computed, effect, signal } from "nsh";
import { useCore } from "../core";
import { SmokeLine, mountSmoke, smokeSkip } from "./harness";
import { createSidebarModel, sessionTree } from "../stores/sidebar";
import { describeCompactTimeAgo } from "../time";
import { DEFAULT_USAGE_PREFERENCES } from "../ext/usage/preferences";
import { claudePool } from "../ext/usage/store";
import { hostClaudePool, sidebarUsageAverages } from "../stores/usage";

const TIMEOUT_MS = 20_000;

function Report() {
  const core = useCore();
  const sidebar = createSidebarModel(core);
  const timedOut = signal(false);
  setTimeout(() => timedOut.set(true), TIMEOUT_MS);
  // Files through the real connection, read-only: list a session's folder, find in it, watch a file.
  const files = signal<string | null>(null);
  const usage = signal<string | null>(null);
  const composer = signal<string | null>(null);
  const git = signal<string | null>(null);
  let filesStarted = false;
  effect(() => {
    const host = core.host("local");
    if (filesStarted || !host || host.phase() !== "ready") return;
    const folder = host.sessions().find((session) => !session.parentID)?.location.directory;
    if (!folder) return files.set("none");
    filesStarted = true;
    void (async () => {
      const step = async <T,>(run: () => Promise<T>, show: (value: T) => string) => {
        try {
          return show(await run());
        } catch (error) {
          return `error(${(error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ")})`;
        }
      };
      const listing = await host.files.list(folder, ".").catch(() => null);
      const firstFile = listing?.entries.find((entry) => entry.kind === "file");
      const parts = [
        `list:${listing ? listing.entries.length : "error"}`,
        `find:${await step(() => host.files.find(folder, "re", { limit: 5 }), (found) => String(found.length))}`,
        `watch:${
          firstFile
            ? await step(
                () => host.files.watch(folder, firstFile.path, () => {}),
                (watch) => {
                  watch.stop();
                  return watch.initial.status;
                },
              )
            : "none"
        }`,
      ];
      files.set(parts.join("/"));
      // The sidebar Usage row's read (the cc-proxy pool): read-only.
      const release = claudePool(host).retain();
      for (let waited = 0; waited < 6000 && hostClaudePool(host).phase === "loading"; waited += 100)
        await new Promise((resolve) => setTimeout(resolve, 100));
      const averages = sidebarUsageAverages(host, DEFAULT_USAGE_PREFERENCES);
      usage.set(averages.length ? averages.map((average) => `${average.sourceId}:${average.percentText}`).join(",") : "none");
      release();
      // The composer's and Add project's reads: commands, skills, fs.find, folder suggestions and
      // the folder's location. Read-only.
      composer.set(
        [
          `cmds:${await step(() => host.listCommands(folder), (rows) => String(rows.length))}`,
          `skills:${await step(() => host.listSkills(folder), (rows) => String(rows.length))}`,
          `fsfind:${await step(() => host.findFiles(folder, "re", { limit: 5 }), (rows) => String(rows.length))}`,
          // An absolute query searches the parent (the home-wide name search can hit the daemon's 2 s cap).
          `dirs:${await step(
            () => host.suggestDirectories(folder.slice(0, folder.lastIndexOf("/") + 4), { limit: 30 }),
            (rows) => (rows.includes(folder) ? `found${rows.length}` : `missing${rows.length}`),
          )}`,
          `resolve:${await step(() => host.resolveProjectFolder(folder), (resolved) => (resolved.directory ? "ok" : "empty"))}`,
          // The local entry's serverId (recorded from discovery), and no auth failure on the local link.
          `sid:${core.registry.entry("local")?.serverId === host.serverId() ? "ok" : "missing"}`,
          `auth:${host.link.authFailure?.() ?? "none"}`,
        ].join("/"),
      );
      // Read-only git for the folder: native VCS in the daemon's shape, and whether it takes the
      // query core sent before (untracked=true).
      git.set(
        [
          `info:${await step(() => host.git.info(folder), (info) => info.provider ?? "none")}`,
          `diff:${await step(
            () => host.git.diff(folder),
            (rows) => (rows.every((row) => typeof row.patch === "string" && typeof row.additions === "number") ? String(rows.length) : "shape"),
          )}`,
          `oldq:${await host.api
            .native("GET", "/api/vcs/diff", { dir: folder, query: { mode: "working", context: "3", untracked: "true" } })
            .then(
              () => "accepted",
              (error: unknown) => (/untracked/i.test(error instanceof Error ? error.message : String(error)) ? "refused" : "error"),
            )}`,
          // A session the daemon does not have: the timeline's notFound (read-only GETs).
          `gone:${await (async () => {
            const missing = host.openSession(`ses_${"0".repeat(12)}HoorseSmokeGone`);
            for (let tries = 0; tries < 200 && missing.state() === "loading"; tries++) await new Promise((resolve) => setTimeout(resolve, 25));
            const result = missing.notFound() ? "yes" : `no(${missing.state()}:${(missing.error() ?? "").replace(/\s+/g, " ")})`;
            missing.release();
            return result;
          })()}`,
        ].join("/"),
      );
    })();
  });
  const report = computed((): { done: boolean; text: string } => {
    const host = core.host("local");
    const early = smokeSkip("SMOKE", host);
    if (!host || early) return { done: true, text: early! };
    const status = host.link.status();
    if (host.phase() !== "ready") {
      if (timedOut()) return { done: true, text: `SMOKE_SKIP timed out (${status}/${host.phase()})` };
      return { done: false, text: `connecting (${status}/${host.phase()})` };
    }
    if (files() === null || usage() === null || composer() === null || git() === null) {
      if (timedOut()) return { done: true, text: "SMOKE_SKIP timed out (files/usage)" };
      return { done: false, text: "reading files and usage" };
    }
    const projects = sidebar.projects().filter((project) => project.serverId === "local");
    const rows = projects.reduce((sum, project) => sum + project.nodes.length, 0);
    const buckets = new Map<string, number>();
    for (const project of projects)
      for (const node of project.nodes) {
        const bucket = sidebar.bucket(node);
        buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1);
      }
    const newest = host.sessions()[0];
    const roots = sessionTree([host]);
    const count = (nodes: readonly { children: readonly unknown[] }[]): number =>
      nodes.reduce((sum, node) => sum + 1 + count(node.children as never), 0);
    const fields = [
      `server=${host.link.serverInfo()?.serverId ?? "?"}`,
      `folders=${projects.length}`,
      `sessions=${host.sessions().length}`,
      `rows=${rows}`,
      `roots=${roots.length}`,
      `listed=${count(roots)}`,
      `children=${host.sessions().filter((session) => session.parentID).length}`,
      `archived=${host.sessions().filter((session) => session.time.archived).length}`,
      `projects=${host.projects().length}`,
      `control=${host.controlFolder() ? "yes" : "no"}`,
      `local=${host.isLocal() ? "yes" : "no"}`,
      `jobs=${host.runningJobs().length}`,
      `files=${files()}`,
      `avail=${host.availability()}`,
      `mismatch=${host.versionMismatch() ? "yes" : "no"}`,
      `usage=${usage()}`,
      `composer=${composer()}`,
      `git=${git()}`,
      `statuses=${[...buckets].map(([key, count]) => `${key}:${count}`).join(",")}`,
      `newest=${newest ? describeCompactTimeAgo(newest.time.updated).label : "none"}`,
    ];
    return { done: true, text: `SMOKE_OK ${fields.join(" ")}` };
  });
  return <SmokeLine done={report().done} text={report().text} />;
}

mountSmoke(Report);