import { expect, test } from "bun:test";
import { marker, stripMarkers } from "./marker";

const route = {
  sessionID: "ses_你好;<>/",
  parentID: "parent",
  forkOf: "fork",
  utility: false,
  generation: 3,
};

test("routing markers round-trip safe IDs and strip every duplicate in argv and title frames", () => {
  const token = marker(route);
  expect(token).not.toContain(route.sessionID);
  const input = JSON.stringify({
    request: { systemPrompt: `Title${token}\nInstructions${token}` },
  });
  expect(stripMarkers([`--system-prompt=${token}`, "", "unchanged"], input)).toEqual({
    routing: route,
    argv: ["--system-prompt=", "", "unchanged"],
    initialize: JSON.stringify({ request: { systemPrompt: "Title\nInstructions" } }),
  });
  expect(
    stripMarkers([], marker({ sessionID: "child", utility: true, generation: 0 })).routing,
  ).toEqual({ sessionID: "child", utility: true, generation: 0 });
});

test("conflicting session, parent, fork, utility and generation markers are rejected", () => {
  for (const patch of [
    { sessionID: "other" },
    { parentID: "other" },
    { forkOf: "other" },
    { utility: true },
    { generation: 4 },
  ])
    expect(() => stripMarkers([marker(route)], marker({ ...route, ...patch }))).toThrow(
      "Conflicting cc-proxy routing markers",
    );
});

test("unrelated text is retained and bounded canonical IDs and generations are validated", () => {
  const text = "instructions <cc-proxy:v2:s=unknown> <unrelated>";
  expect(stripMarkers([text], text)).toEqual({
    argv: [text],
    initialize: text,
    routing: undefined,
  });
  for (const sessionID of ["", "a".repeat(1025), "new\nline"])
    expect(() => marker({ ...route, sessionID })).toThrow("routing ID");
  expect(() => marker({ ...route, generation: -1 })).toThrow("generation");
  expect(() => stripMarkers([], "<cc-proxy:v1:s=YQ_;p=;f=;u=0;g=0>")).toThrow("routing");
  expect(() => stripMarkers([], "<cc-proxy:v1:s=YQ;p=;f=;u=0;g=9007199254740992>")).toThrow(
    "generation",
  );
});
