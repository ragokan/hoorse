// Unit tests of the pasted-session parser and lookup (logic/session-id.ts). The NSH app has no web address
// of its own, so app-address cases pass one.
//   nsh test src/features/palette/logic/session-id.test.ts
import { expect, test } from "nsh/test";
import type { SessionInfo } from "../../../core";
import {
  parseSessionIdQuery,
  resolveSessionIdLookup,
  sameSessionIdQuery,
  sessionIdHosts,
  sessionIdNotice,
  type AppAddress,
  type SessionIdHost,
  type SessionIdQuery,
} from "./session-id";

// OpenCode's generated shape (`ses_` and 26 base62 characters) and a fixture's longer hex ID.
const ID = "ses_dc3a145dbffep3gixHZdhNevce";
const FIXTURE_ID = `ses_${"0123456789abcdef".repeat(2)}`;
const LONGEST_ID = `ses_${"a".repeat(252)}`;
const WEB: AppAddress = { protocol: "http:", host: "localhost:8081" };
const anyHost = (sessionID: string): SessionIdQuery => ({ sessionID, serverId: null });

function session(id = ID): SessionInfo {
  return { id, title: "Found by ID", location: { directory: "/work/app" }, time: { created: 1, updated: 2 } } as SessionInfo;
}

test("takes an ID, a mention, an OpenCode link and a Hoorse link, alone in the query", () => {
  const cases: [string, SessionIdQuery][] = [
    [ID, anyHost(ID)],
    [FIXTURE_ID, anyHost(FIXTURE_ID)],
    [`  ${ID}\n`, anyHost(ID)],
    [`@session:${ID}`, anyHost(ID)],
    [`opencode://session/${ID}`, anyHost(ID)],
    [`opencode://session/${ID}/`, anyHost(ID)],
    [`OPENCODE://session/${ID}`, anyHost(ID)],
    [`opencode://session/%73${ID.slice(1)}`, anyHost(ID)],
    [`hoorse://h/srv_example0001/s/${ID}`, { sessionID: ID, serverId: "srv_example0001" }],
    [`hoorse-beta://h/srv_one/s/${ID}/`, { sessionID: ID, serverId: "srv_one" }],
    [`hoorse://h/srv%20one/s/${ID}`, { sessionID: ID, serverId: "srv one" }],
    [`hoorse://h/srv%2541/s/${ID}`, { sessionID: ID, serverId: "srv%41" }],
    [LONGEST_ID, anyHost(LONGEST_ID)],
  ];
  for (const [text, expected] of cases) expect(parseSessionIdQuery(text)).toEqual(expected);
});

test("the app's own address counts only where the app has one; NSH has none", () => {
  const link = `http://localhost:8081/h/srv_one/s/${ID}`;
  expect(parseSessionIdQuery(link, WEB)).toEqual({ sessionID: ID, serverId: "srv_one" });
  expect(parseSessionIdQuery(`${link}?archived=1`, WEB)).toEqual({ sessionID: ID, serverId: "srv_one" });
  expect(parseSessionIdQuery(link)).toBeNull();
  expect(parseSessionIdQuery(`https://hoorse.example/h/srv_one/s/${ID}`, WEB)).toBeNull();
});

test("refuses partial IDs, text around a reference and links the URL parser would repair", () => {
  for (const text of [
    "",
    "ses_",
    "ses_dc3a145dbffep3g",
    `${ID}!`,
    `open ${ID}`,
    "msg_dc3a145dbffep3gixHZdhNevce",
    "SES_dc3a145dbffep3gixHZdhNevce",
    "@session:",
    `@session: ${ID}`,
    `opencode://sessions/${ID}`,
    `opencode://session/${ID}/messages`,
    `opencode://session/${ID}?x=1`,
    `opencode://session/${ID}#top`,
    `hoorse://h/srv_one/f/${ID}`,
    `hoorse://h//s/${ID}`,
    `hoorse://h/srv_one/s/${ID}?archived=1`,
    `hoorse://me@h/srv_one/s/${ID}`,
    `hoorse://h/srv_one/s/${ID}%2Fmessages`,
    `opencode://session/%2573${ID.slice(1)}`,
    `${LONGEST_ID}a`,
    `hoorse://h/srv_one/s/${ID.slice(0, 9)}\r${ID.slice(9)}`,
    `hoorse://h/x/../srv_one/s/${ID}`,
    `hoorse://h/ünï/s/${ID}`,
  ])
    expect(parseSessionIdQuery(text)).toBeNull();
});

test("compares queries by session and host", () => {
  expect(sameSessionIdQuery(anyHost(ID), anyHost(ID))).toBe(true);
  expect(sameSessionIdQuery(anyHost(ID), { sessionID: ID, serverId: "srv_one" })).toBe(false);
  expect(sameSessionIdQuery(null, null)).toBe(true);
  expect(sameSessionIdQuery(anyHost(ID), null)).toBe(false);
});

test("lookup: per-host matches in host order; offline hosts skipped; the notices", () => {
  const first: SessionIdHost = { serverId: "srv_one", label: "Mac mini", online: true };
  const second: SessionIdHost = { serverId: "srv_two", label: "MacBook Air", online: true };
  expect(sessionIdHosts(anyHost(ID), [first, second])).toEqual([first, second]);
  expect(sessionIdHosts({ sessionID: ID, serverId: "srv_two" }, [first, second])).toEqual([second]);

  const both = resolveSessionIdLookup(anyHost(ID), [first, second], [
    { status: "found", session: session() },
    { status: "found", session: session() },
  ]);
  expect(both.matches.map((match) => [match.serverId, match.label])).toEqual([
    ["srv_one", "Mac mini"],
    ["srv_two", "MacBook Air"],
  ]);
  expect(sessionIdNotice(both)).toBeNull();

  const away = resolveSessionIdLookup(anyHost(ID), [first, { ...second, online: false }], [
    { status: "missing" },
    { status: "found", session: session() },
  ]);
  expect(away.matches).toEqual([]);
  expect(away.hosts).toEqual(["Mac mini"]);
  expect(sessionIdNotice(away)).toBe("No session with this ID on Mac mini.");

  const pending = resolveSessionIdLookup(anyHost(ID), [first], [{ status: "pending" }]);
  expect(sessionIdNotice(pending)).toBe("Looking up the session...");
  const none = resolveSessionIdLookup(anyHost(ID), [first, second], [{ status: "missing" }, { status: "missing" }]);
  expect(sessionIdNotice(none)).toBe("No session with this ID on your hosts.");
  const unsaved = resolveSessionIdLookup({ sessionID: ID, serverId: "srv_gone" }, [], []);
  expect(sessionIdNotice(unsaved)).toBe("This link's host isn't saved on this device.");
  const refused = resolveSessionIdLookup(anyHost(ID), [first, second], [
    { status: "failed", message: "Native read refused" },
    { status: "found", session: session() },
  ]);
  expect(refused.matches.length).toBe(1);
  expect(sessionIdNotice(refused)).toBe("Couldn't look up the session on Mac mini: Native read refused");
});