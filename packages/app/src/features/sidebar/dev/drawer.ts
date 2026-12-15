// The drawer on a phone, for the device tests. A closed drawer stays mounted, drawn left of the window, and `shows` still
// says yes for its controls (so does their layout: their x stays 8), so what tells open from closed is the sessions list,
// whose rows are laid out in the window when the drawer is open and a drawer's width to the left of it when it is closed.
import type { App } from "nsh/test";

const ROW = "id:sidebar-session-row-ses_fx_working";

/** The x of the list's first row once two reads agree, so a drawer still sliding is not taken for open or closed. */
async function settledX(app: App): Promise<number> {
  let last: number | undefined;
  await app.waitUntil(() => {
    const x = app.layout(ROW)?.x;
    const settled = x !== undefined && x === last;
    last = x;
    return settled;
  }, { timeout: 10_000 });
  return last!;
}

/** Open the drawer as a user does, with the header's menu button, unless it is open (a wide layout never closes it). */
export async function openDrawer(app: App) {
  await app.waitFor(ROW, { timeout: 15_000 });
  if ((await settledX(app)) >= 0) return;
  await app.press("id:header-menu-button");
  await app.waitUntil(() => (app.layout(ROW)?.x ?? -1) >= 0, { timeout: 10_000 });
  await settledX(app);
}
