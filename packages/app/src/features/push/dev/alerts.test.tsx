// The Board's alerts in the app (PLAN-v2 §1.10) over the fixture Core and the fake Board source: a push tap on the
// phone opens the item's sheet over the Board, and Android Back closes it onto the list; a desktop alert shows once
// and its press opens the item's page. Unit cases (the tap's data, the deep link) are push.test.ts's and routes.test.ts's.
//   nsh test src/features/push/dev/alerts.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { ALERT_KEY, PRESS_KEY, TAP_KEY } from "./Entry";

const ENTRY = "./Entry.tsx";
const REF = "northwind/aurora#702";
const PHONE = { platform: "android" as const, width: 390, height: 844 };
const MAC = { platform: "macos" as const, width: 1440, height: 900 };
const LAST_ROUTE = { "@hoorse:app/last-route": JSON.stringify({ kind: "history" }) };

type Route = { kind: string; item?: string };
const history = (app: App): Route[] => JSON.parse(app.storage()["@hoorse:dev/push-history"] ?? "[]") as Route[];
const current = (app: App): Route | undefined => history(app).at(-1);
const shown = (app: App): { id: string; title: string; body?: string }[] => JSON.parse(app.storage()["@hoorse:dev/shown"] ?? "[]");

const alert = (board: string, id = "alert-1", serverId = "srv_fixture") =>
  JSON.stringify({
    id,
    notification: {
      title: "Checks failed on your pull request",
      body: `#702 Move the product into apps/web (#691) · aurora`,
      data: { serverId, board },
    },
  });

test("phone: a Board push tap at launch opens the item's sheet over the Board once startup settles; Back closes it onto the list", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: { ...LAST_ROUTE, [TAP_KEY]: JSON.stringify({ serverId: "srv_fixture", board: REF }) } });
  await app.waitFor("id:board-item-sheet", { timeout: 30_000 });
  // The restored route stays under the Board, for Back; no startup splash is left in the history.
  expect(current(app)).toEqual({ kind: "board", item: REF });
  expect(history(app).map((route) => route.kind)).toEqual(["history", "board"]);
  await app.back();
  await app.waitFor("id:board-item-sheet", { state: "gone" });
  await app.waitUntil(() => current(app)?.kind === "board" && !current(app)?.item);
  expect(history(app)).toEqual([{ kind: "history" }, { kind: "board" }]);
  // The next Back goes back down the route history.
  await app.back();
  await app.waitUntil(() => current(app)?.kind === "history");
});

test("Mac: a Board alert from the reader host shows once, and its press opens the item's page", async () => {
  using app = await open(ENTRY, { ...MAC, storage: { ...LAST_ROUTE, [ALERT_KEY]: alert(REF), [PRESS_KEY]: "1" } });
  await app.waitUntil(() => shown(app).length > 0, { timeout: 30_000 });
  await app.waitFor("id:board-item-slot", { timeout: 20_000 });
  expect(current(app)).toEqual({ kind: "board", item: REF });
  await app.wait(300);
  const list = shown(app);
  expect(list).toHaveLength(1);
  expect(list[0]).toEqual({
    id: `board:${JSON.stringify(["local", REF, "alert-1"])}`,
    title: "Checks failed on your pull request",
    body: "#702 Move the product into apps/web (#691) · aurora",
  });
});

test("Mac: with Notify off, or from another server, a Board alert shows nothing", async () => {
  using off = await open(ENTRY, { ...MAC, storage: { ...LAST_ROUTE, [ALERT_KEY]: alert(REF), "@hoorse:board": JSON.stringify({ notify: false }) } });
  await off.waitFor("id:sidebar-machine", { timeout: 30_000 });
  await off.wait(1_000);
  expect(shown(off)).toEqual([]);
  using other = await open(ENTRY, { ...MAC, storage: { ...LAST_ROUTE, [ALERT_KEY]: alert(REF, "alert-2", "srv_other") } });
  await other.waitFor("id:sidebar-machine", { timeout: 30_000 });
  await other.wait(1_000);
  expect(shown(other)).toEqual([]);
});
