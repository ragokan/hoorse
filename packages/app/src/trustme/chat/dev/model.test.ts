import { describe, expect, test } from "nsh/test";
import type { SessionInfo } from "../../../core";
import { agentChats, chatTitle, folderName, NEW_CHAT_TITLE, pastChatDate, pastChats } from "../model";

const FOLDER = "/Users/someone/agents/harbor";

function session(id: string, patch: Partial<SessionInfo> & { created?: number } = {}): SessionInfo {
  const { created = 1_000, ...rest } = patch;
  return {
    id,
    projectID: "prj",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created, updated: created },
    location: { directory: FOLDER },
    title: id,
    ...rest,
  } as SessionInfo;
}

describe("agent chats", () => {
  test("the main conversation is not a chat; the others follow their start, oldest first", () => {
    const sessions = [session("main", { created: 1 }), session("late", { created: 30 }), session("early", { created: 10 })];
    expect(agentChats(sessions, FOLDER, { mainSessionId: "main" }).map((s) => s.id)).toEqual(["early", "late"]);
  });

  test("subagents, archived sessions and other folders are left out", () => {
    const sessions = [
      session("child", { parentID: "main" }),
      session("archived", { time: { created: 2, updated: 2, archived: 3 } }),
      session("elsewhere", { location: { directory: "/Users/someone/agents/other" } }),
      session("chat"),
    ];
    expect(agentChats(sessions, FOLDER, { mainSessionId: "main" }).map((s) => s.id)).toEqual(["chat"]);
  });

  test("a trailing slash names the same folder", () => {
    expect(agentChats([session("chat")], FOLDER + "/", { mainSessionId: "main" }).map((s) => s.id)).toEqual(["chat"]);
  });

  test("the chat on screen is listed even before the catalog has it", () => {
    const current = session("fresh", { created: 5 });
    expect(agentChats([session("main", { created: 1 })], FOLDER, { mainSessionId: "main", current }).map((s) => s.id)).toEqual(["fresh"]);
  });

  test("the main conversation on screen is never listed as a chat", () => {
    const main = session("main", { created: 1 });
    expect(agentChats([main], FOLDER, { mainSessionId: "main", current: main })).toEqual([]);
  });

  test("a chat's label is its title, or New chat until one exists", () => {
    expect(chatTitle({ title: "Packing list" })).toBe("Packing list");
    expect(chatTitle({ title: "  " })).toBe(NEW_CHAT_TITLE);
    expect(chatTitle(undefined)).toBe(NEW_CHAT_TITLE);
  });

  test("a folder's name is its last segment", () => {
    expect(folderName(FOLDER + "/")).toBe("harbor");
    expect(folderName(null)).toBe("");
  });
});

describe("past chats", () => {
  const archived = (id: string, updated: number, patch: Partial<SessionInfo> = {}) =>
    session(id, { time: { created: 1, updated, archived: updated + 1 }, ...patch });

  test("the folder's archived top-level sessions, the latest activity first", () => {
    const list = [
      archived("old", 10),
      archived("new", 30),
      archived("child", 40, { parentID: "old" }),
      archived("elsewhere", 50, { location: { directory: "/Users/someone/agents/other" } } as Partial<SessionInfo>),
      archived("main", 60),
    ];
    expect(pastChats(list, FOLDER, "main").map((s) => s.id)).toEqual(["new", "old"]);
  });

  test("an imported chat sorts and dates by when it ended, not by its import", () => {
    const imported = session("imported", { time: { created: 1, updated: 900, archived: 20 } });
    const closed = session("closed", { time: { created: 1, updated: 40, archived: 50 } });
    expect(pastChats([imported, closed], FOLDER).map((s) => s.id)).toEqual(["closed", "imported"]);
    const now = new Date(2026, 11, 16, 12).getTime();
    const ended = new Date(2026, 11, 9, 17).getTime();
    expect(pastChatDate({ time: { created: 0, updated: now, archived: ended } }, now)).toBe("Dec 9");
  });

  test("nothing until the archive is read", () => {
    expect(pastChats(undefined, FOLDER)).toEqual([]);
  });

  test("a past chat's day carries the year only when it is not this year's", () => {
    const now = new Date(2026, 11, 16, 12).getTime();
    expect(pastChatDate({ time: { created: 0, updated: new Date(2026, 11, 6, 9).getTime() } }, now)).toBe("Dec 6");
    expect(pastChatDate({ time: { created: 0, updated: new Date(2025, 10, 27, 9).getTime() } }, now)).toBe("Nov 27, 2025");
  });
});
