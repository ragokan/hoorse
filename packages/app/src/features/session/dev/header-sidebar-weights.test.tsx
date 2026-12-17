// The reading weights: the session header title draws 550; its subtitle, the sidebar row's title
// and folder/branch line, the nav rows and the host callout draw at book (400), on the Mac and on Android. Phones draw
// text 50 heavier (the phone idiom; code is unchanged), so the Android values below are the Mac's plus 50.
//   nsh test src/features/session/dev/header-sidebar-weights.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "../../../../dev/FixtureApp.tsx";
const ROUTE = "@hoorse:app/last-route";
const SESSION = JSON.stringify({ kind: "session", sessionId: "ses_fx_idle", hostId: "local" });

async function openSession(platform: "android" | "macos", width: number): Promise<App> {
  const app = await open(ENTRY, {
    platform,
    width,
    height: platform === "android" ? 850 : 800,
    colorScheme: "dark",
    storage: { [ROUTE]: SESSION },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10000 });
  await app.waitFor("id:sidebar-session-row-ses_fx_idle", { timeout: 10000 });
  return app;
}

for (const [platform, width] of [["android", 384], ["macos", 1280]] as const) {
  const w = (mac: number) => (platform === "android" ? mac + 50 : mac);
  test(`${platform}: header title ${w(550)}, subtitle, row title and folder ${w(400)}`, async () => {
    const app = await openSession(platform, width);
    expect(app.spanStyle("id:session-header >> text:Explain the event bus >> nth=0").fontWeight).toBe(w(550));
    expect(app.spanStyle("id:workspace-header-subtitle >> text:aurora >> nth=0").fontWeight).toBe(w(400));
    expect(app.spanStyle("id:sidebar-session-row-ses_fx_idle >> text:Explain the event bus >> nth=0").fontWeight).toBe(w(400));
    expect(app.spanStyle("id:sidebar-workspace-project >> text:Aurora >> nth=0").fontWeight).toBe(w(400));
    expect(app.spanStyle("id:sidebar-workspace-branch >> text:main >> nth=0").fontWeight).toBe(w(400));
    app.dispose();
  });

  test(`${platform}: the sidebar's nav rows draw at ${w(400)}`, async () => {
    const app = await openSession(platform, width);
    for (const [id, label] of [["sidebar-new-agent", "New session"], ["sidebar-history", "History"], ["sidebar-automations", "Automations"], ["sidebar-machine", "Machine"]]) {
      expect([label, app.spanStyle(`id:${id} >> text:${label} >> nth=0`).fontWeight]).toEqual([label, w(400)]);
    }
    app.dispose();
  });

  test(`${platform}: the sidebar's status group headings draw at ${w(450)}`, async () => {
    const app = await openSession(platform, width);
    expect(app.spanStyle("id:sidebar-status-group-needs_input >> text:Needs You >> nth=0").fontWeight).toBe(w(450));
    app.dispose();
  });

  test(`${platform}: a row's meta line draws its host, separator, folder and branch at one weight (${w(400)}) and one size`, async () => {
    const app = await openSession(platform, width);
    const row = "id:sidebar-session-row-ses_fx_remote_a";
    await app.waitFor(`${row} >> id:host-badge-buildbox`, { timeout: 10000 });
    const style = (selector: string) => {
      const span = app.spanStyle(`${row} >> ${selector} >> nth=0`);
      return [span.fontWeight, span.fontSize];
    };
    const host = style("id:host-badge-buildbox >> text:Build box");
    expect(host[0]).toBe(w(400));
    expect(style("id:sidebar-workspace-project >> text:ingest")).toEqual(host);
    expect(style("text:·")).toEqual(host);
    // The age on the title line takes the row's book weight too.
    expect(app.spanStyle(`${row} >> id:sidebar-workspace-timestamp >> text:/\\w/ >> nth=0`).fontWeight).toBe(w(400));
    app.dispose();
  });
}
