// The A0 contract over the fake Board source: the typed calls, the failure mapping and the device's ref index.
import { describe, expect, test } from "nsh/test";
import { readWork } from "@hoorse/protocol/work";
import { readyFixtureCore, until } from "../../../core/fixtures/test-helpers";
import { fixtureTransport } from "../../../core/fixtures";
import { boardApi, boardFailure } from "../api";
import { sessionsByRef } from "../sessions";
import { BOARD_FIXTURE, installBoardFixture } from "./fixture";

const NOW = Date.parse("2026-12-17T19:00:00.000Z");

async function ready(options: Parameters<typeof installBoardFixture>[1] = {}) {
  const { core, host } = await readyFixtureCore({ now: NOW, streamDelayMs: 1, offlineHost: false });
  installBoardFixture(fixtureTransport(core), { now: NOW, ...options });
  await host.sync();
  await until(() => !!host.session(BOARD_FIXTURE.sessionId), "the Board session");
  return { core, host, api: boardApi(host) };
}

describe("the fake Board source", () => {
  test("answers board.mine, the project (its pull requests inside their issues' cards), an item and the folders", async () => {
    const { core, api } = await ready();
    const mine = await api.mine({ since: NOW - 19 * 3_600_000 });
    expect(mine.login).toBe(BOARD_FIXTURE.login);
    expect(mine.entries.filter((entry) => entry.group === "needs").map((entry) => entry.item.number)).toEqual([702, 1129, 387]);
    expect(mine.repos).toBe(2);
    const project = await api.project({ project: BOARD_FIXTURE.project });
    // #692, #693 and #680 close issues on the project: they are in those cards, not cards of their own.
    expect(project.columns.map((column) => [column.name, column.count])).toEqual([["Triage", 3], ["Todo", 0], ["In Progress", 3], ["Code Review", 4], ["Done", 226]]);
    expect(project.items.some((entry) => entry.item.kind === "pr" && [692, 693, 680].includes(entry.item.number))).toBe(false);
    expect(project.total).toBe(239);
    expect(project.items.filter((entry) => entry.option === "opt_done")).toHaveLength(5);
    expect((await api.project({ project: BOARD_FIXTURE.project, expand: "opt_done" })).items.filter((entry) => entry.option === "opt_done")).toHaveLength(226);
    const item = await api.item({ ref: `${BOARD_FIXTURE.aurora}#691` });
    expect(item.item?.pull?.item.number).toBe(702);
    expect(item.item?.pull?.checkRuns.filter((run) => run.state === "fail")).toHaveLength(1);
    expect((await api.folders({ folders: [BOARD_FIXTURE.folder] })).repos[BOARD_FIXTURE.folder]).toEqual([BOARD_FIXTURE.aurora]);
    const sources = await api.sources();
    expect([sources.project, sources.suggested]).toEqual([null, BOARD_FIXTURE.project]);
    core.dispose();
  });

  test("longTodo adds Backlog and Next Sprint Planning before In Progress and cuts Triage and Backlog at five cards", async () => {
    const { core, api } = await ready({ longTodo: true });
    const project = await api.project({ project: BOARD_FIXTURE.project });
    expect(project.columns.map((column) => [column.name, column.count])).toEqual([["Triage", 7], ["Backlog", 8], ["Next Sprint Planning", 1], ["Todo", 0], ["In Progress", 3], ["Code Review", 4], ["Done", 226]]);
    const shown = (items: typeof project.items, option: string) => items.filter((entry) => entry.option === option).length;
    expect([shown(project.items, "opt_triage"), shown(project.items, "opt_backlog")]).toEqual([5, 5]);
    const whole = await api.project({ project: BOARD_FIXTURE.project, expand: "opt_backlog" });
    expect([shown(whole.items, "opt_triage"), shown(whole.items, "opt_backlog")]).toEqual([5, 8]);
    core.dispose();
  });

  test("board.link writes the Work link, and the device's index lists the session under both refs", async () => {
    const { core, host, api } = await ready();
    const index = sessionsByRef(core);
    expect(index.get(`${BOARD_FIXTURE.aurora}#691`)?.map((session) => [session.sessionId, session.needs.length])).toEqual([[BOARD_FIXTURE.sessionId, 1]]);
    expect(index.get(`${BOARD_FIXTURE.aurora}#702`)?.map((session) => session.sessionId)).toEqual([BOARD_FIXTURE.sessionId]);
    await api.link({ sessionID: BOARD_FIXTURE.sessionId, ref: BOARD_FIXTURE.startRef, kind: "issue", title: "Sign-in: keep the redirect" });
    await until(() => !!readWork(host.session(BOARD_FIXTURE.sessionId)!)?.links.some((link) => link.ref === BOARD_FIXTURE.startRef), "the link");
    expect(sessionsByRef(core).get(BOARD_FIXTURE.startRef.toLowerCase())?.map((session) => session.sessionId)).toEqual([BOARD_FIXTURE.sessionId]);
    core.dispose();
  });

  test("an older host is outdated, a refusal keeps its code", async () => {
    const outdated = await ready({ outdated: true });
    expect(boardFailure(await boardApi(outdated.host).mine({ since: NOW }).catch((error) => error))).toEqual({ kind: "outdated" });
    outdated.core.dispose();
    const { core, api } = await ready({ denyWrites: true });
    const refused = boardFailure(await api.assign({ ref: BOARD_FIXTURE.startRef }).catch((error) => error));
    expect(refused.kind === "refused" && refused.code).toBe("forbidden");
    const stale = boardFailure(await api.saveSources({ sources: { project: BOARD_FIXTURE.project, mine: { assigned: true, authored: true, reviews: true } }, rev: 7 }).catch((error) => error));
    expect(stale.kind === "refused" && stale.code).toBe("stale_rev");
    core.dispose();
  });
});