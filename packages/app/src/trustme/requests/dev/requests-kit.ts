// What the requests*.test.tsx files share: the household's windows and routes, and what they read of the screen.
import { type App } from "nsh/test";
import { SESSIONS, type HouseholdScenario } from "./household";

export const ENTRY = "./Entry.tsx";
export const MAC = { platform: "macos" as const, width: 1200, height: 900 };
export const PHONE = { platform: "android" as const, width: 393, height: 852 };

export const at = (route: object, scenario: HouseholdScenario = "default", window: typeof MAC | typeof PHONE = MAC) => ({
  ...window,
  storage: { "@hoorse:app/last-route": JSON.stringify(route), "@hoorse:dev/trustme-household": scenario },
});

export const chat = (who: keyof typeof SESSIONS) => ({ kind: "session", hostId: "local", sessionId: SESSIONS[who] });
export const HOME = { kind: "dashboard" };
export const replies = (app: App) => JSON.parse(app.storage()["@hoorse:dev/trustme-replies"] ?? "[]") as Record<string, unknown>[];
export const textOf = (app: App, target: string) => app.texts(target).join("");

/** A card takes a press once it has stood still for a moment. */
export const settle = (app: App) => app.wait(700);

export const card = (id: string) => "id:trustme-request-" + id;
export const YES = "id:trustme-request-yes";
export const NO = "id:trustme-request-no";
