// What session.questions-card.test.tsx and session.questions-scroll.test.tsx share.
import { type App, open } from "nsh/test";

export const ROUTE_KEY = "@hoorse:dev/session-route";
export const FIXTURE_KEY = "@hoorse:dev/session-fixture";
export const ANDROID = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
export const MAC = { platform: "macos" as const, width: 1280, height: 900 };
export const IPAD = { platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } };

/** A question the fixture asks a minute in (`askQuestion`), on a manual clock: after every wait before it. */
export const ASK_AFTER = 60_000;

export const CARD = "id:question-form-card";

export async function session(size: typeof ANDROID | typeof MAC | typeof IPAD, route: string, fixture: object = {}, clock?: object): Promise<App> {
  const app = await open("./Entry.tsx", {
    ...size,
    ...(clock ? { clock } : {}),
    storage: { [ROUTE_KEY]: route, [FIXTURE_KEY]: JSON.stringify(fixture) },
  });
  await app.waitFor("id:session-screen", { timeout: 10_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  return app;
}

export const box = (app: App, selector: string) => app.layout(selector)!;
export const bottom = (layout: { y: number; height: number }) => layout.y + layout.height;
