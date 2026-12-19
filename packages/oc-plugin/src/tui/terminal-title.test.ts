import { expect, test } from "bun:test";
import {
  plainTerminalTitles,
  routeTitle,
  stripTitlePrefix,
  type TitleRoute,
  type TitleSource,
} from "./terminal-title";

class FakeRenderer {
  isDestroyed = false;
  titles: string[] = [];
  setTerminalTitle(title: string) {
    this.titles.push(title);
  }
}

function source(
  route: TitleRoute,
  sessionTitle?: string,
  toggle = "Disable terminal title",
): TitleSource {
  return {
    keymap: {
      commands: () => [{ id: "app.exit" }, { id: "terminal.title.toggle", title: toggle }],
    },
    ui: { router: { current: () => route } },
    data: { session: { get: (id) => (id === "ses_1" ? { title: sessionTitle } : undefined) } },
  };
}

const session: TitleRoute = { type: "session", sessionID: "ses_1" };

test("strips the OC prefix from session and plugin titles only", () => {
  const renderer = new FakeRenderer();
  stripTitlePrefix(renderer);
  for (const title of ["OC | Fix the build", "OC | dashboard", "OpenCode", "", "Docs OC | x"])
    renderer.setTerminalTitle(title);
  expect(renderer.titles).toEqual(["Fix the build", "dashboard", "OpenCode", "", "Docs OC | x"]);
});

test("cleanup restores the prototype method", () => {
  const renderer = new FakeRenderer();
  const restore = stripTitlePrefix(renderer);
  expect(Object.hasOwn(renderer, "setTerminalTitle")).toBe(true);
  restore();
  expect(Object.hasOwn(renderer, "setTerminalTitle")).toBe(false);
  renderer.setTerminalTitle("OC | kept");
  expect(renderer.titles).toEqual(["OC | kept"]);
});

test("cleanup leaves a later wrapper in place", () => {
  const renderer = new FakeRenderer();
  const restore = stripTitlePrefix(renderer);
  const later = (title: string) => renderer.titles.push(`later:${title}`);
  renderer.setTerminalTitle = later;
  restore();
  expect(Object.getOwnPropertyDescriptor(renderer, "setTerminalTitle")?.value).toBe(later);
});

test("routeTitle mirrors the titles OpenCode prefixes", () => {
  expect(routeTitle(source(session, "Fix the build"))).toBe("Fix the build");
  expect(routeTitle(source(session, "x".repeat(41)))).toBe(`${"x".repeat(37)}…`);
  expect(routeTitle(source(session, "a\u001b]0;b\u0007c"))).toBe("a ]0;b c");
  expect(routeTitle(source({ type: "plugin", name: "dashboard" }))).toBe("dashboard");
});

test("routeTitle skips routes OpenCode titles plain OpenCode, and disabled titles", () => {
  expect(routeTitle(source({ type: "home" }))).toBeUndefined();
  expect(routeTitle(source(session))).toBeUndefined();
  expect(routeTitle(source(session, ""))).toBeUndefined();
  expect(routeTitle(source(session, "New session - 2026-12-10T09:00:00.000Z"))).toBeUndefined();
  expect(routeTitle(source(session, "Child session - 2026-12-10T09:00:00.000Z"))).toBeUndefined();
  expect(routeTitle(source({ type: "session", sessionID: "ses_missing" }))).toBeUndefined();
  expect(routeTitle(source(session, "Fix the build", "Enable terminal title"))).toBeUndefined();
});

test("plainTerminalTitles rewrites the title set before it loaded", () => {
  const renderer = new FakeRenderer();
  plainTerminalTitles(renderer, source(session, "Fix the build"));
  renderer.setTerminalTitle("OC | Renamed");
  expect(renderer.titles).toEqual(["Fix the build", "Renamed"]);

  const destroyed = new FakeRenderer();
  destroyed.isDestroyed = true;
  plainTerminalTitles(destroyed, source(session, "Fix the build"));
  expect(destroyed.titles).toEqual([]);
});
