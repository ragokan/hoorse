// OpenCodeApi's wire shapes over a recording transport: what each typed helper sends, and how a
// refused call reads (ApiError's status and code).
import { describe, expect, test } from "nsh/test";
import { ApiError, OpenCodeApi } from "./api";
import type { HostTransport, OpenCodeCall, OpenCodeCallResult } from "./transport";

function recording(answer: (call: OpenCodeCall) => OpenCodeCallResult = () => ({ status: 200, headers: {}, body: { encoding: "json", data: { data: [], cursor: {} } } })) {
  const calls: { call: OpenCodeCall; share?: boolean }[] = [];
  const transport = {
    call: async (call: OpenCodeCall, options?: { share?: boolean }) => {
      calls.push({ call, share: options?.share });
      return answer(call);
    },
  } as unknown as HostTransport;
  return { api: new OpenCodeApi(transport), calls };
}

describe("queries", () => {
  test("numbers and booleans go as strings, a null parentID as \"null\", and unset keys not at all", async () => {
    const { api, calls } = recording();
    await api.listSessions({ limit: 0, archived: false, parentID: null, search: "" });
    await api.listSessions({ order: "desc" });
    await api.listMessages("ses_1", { limit: 20, order: "asc" });
    await api.findFiles("/w", "rea", { limit: 5 });
    await api.vcsDiff("/w", { context: 3 });
    expect(calls.map(({ call }) => call.query)).toEqual([
      { limit: "0", archived: "false", parentID: "null", search: "" },
      { order: "desc" },
      { limit: "20", order: "asc" },
      { query: "rea", limit: "5", "location[directory]": "/w" },
      { mode: "working", context: "3", untracked: "files", "location[directory]": "/w" },
    ]);
    expect(calls.every(({ share }) => share === true)).toBe(true);
  });

  test("a write sends its body, is not shared, and sends no empty query", async () => {
    const { api, calls } = recording(() => ({ status: 204, headers: {}, body: { encoding: "none" } as never }));
    await api.updateSession("ses_1", { title: "New" });
    expect(calls).toEqual([{ call: { method: "PATCH", path: "/api/session/ses_1", body: { title: "New" } }, share: undefined }]);
  });
});

describe("refusals", () => {
  const tooLarge = () => ({ status: 413, headers: {}, body: { encoding: "json" as const, data: { message: "Too big" } } });

  test("a 413 reads as too_large for bytes only; any non-2xx keeps its status and the body's message", async () => {
    const { api } = recording(tooLarge);
    const bytes = await api.storedMedia("h").catch((error: unknown) => error);
    const json = await api.native("GET", "/api/x").catch((error: unknown) => error);
    expect(bytes instanceof ApiError).toBe(true);
    expect([(bytes as ApiError).status, (bytes as ApiError).code, (bytes as ApiError).message]).toEqual([413, "too_large", "Too big"]);
    expect([(json as ApiError).status, (json as ApiError).code, (json as ApiError).message]).toEqual([413, undefined, "Too big"]);
  });

  test("a thrown transport error keeps its code, with status 0", async () => {
    const { api } = recording(() => {
      throw Object.assign(new Error("gone"), { code: "connection_lost" });
    });
    const error = (await api.native("GET", "/api/x").catch((e: unknown) => e)) as ApiError;
    expect([error.status, error.code, error.message]).toEqual([0, "connection_lost", "gone"]);
  });
});