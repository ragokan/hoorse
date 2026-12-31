// Steps the Git screen tests share.
import { type App, open } from "nsh/test";
import { FOLDERS } from "../../../core/fixtures";

/** The idle session with its side panel saved closed, so Changes opens in the wide, two-pane column. */
export async function openChanges(): Promise<App> {
  const panel = { tabs: [], activeTabId: "files", previewTabId: null, open: false };
  const app = await open("./Entry.tsx", {
    clock: {},
    platform: "macos",
    width: 1440,
    height: 900,
    storage: {
      "@hoorse:app/last-route": JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" }),
      "@hoorse:app/side-panel": JSON.stringify({ version: 1, width: 780, panels: { [`local\u0000${FOLDERS.aurora}\u0000ses_fx_idle`]: panel } }),
    },
  });
  await app.waitFor("id:composer-diff-stat-pill", { timeout: 15000 });
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:git-file-list");
  return app;
}

export interface Reads {
  seq: number;
  counts: { repos: number; status: number; commits: number; diff: number };
  bytes: { repos: number; status: number; commits: number };
}

const seen = new WeakMap<App, number>();

/** What the fixture has read for this app's Git views, asked now. */
export async function reads(app: App): Promise<Reads> {
  const stored = () => JSON.parse(app.storage()["@hoorse:git-dev/reads"] ?? "null") as Reads | null;
  await app.host.send("git.reads");
  await app.waitUntil(() => (stored()?.seq ?? 0) > (seen.get(app) ?? 0));
  const value = stored()!;
  seen.set(app, value.seq);
  return value;
}
