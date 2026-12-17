// Inputs and the outputs the Zod schemas gave for them, for the app's active validators.
// Each case is [label, input, expected]; expected is the
// `signature` of what parsing returned, or "reject". A signature names every own key in order, keeps
// an own `undefined`, tells -0 and NaN apart and marks a class instance (a null-prototype object counts
// as a plain one: only the validator's copy of a record had a prototype).
export type Case = [label: string, input: () => unknown, expected: string];

export function signature(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "number") return Object.is(value, -0) ? "-0" : Number.isNaN(value) ? "NaN" : String(value);
  if (value === null || typeof value !== "object") return typeof value + ":" + String(value);
  if (Array.isArray(value)) return "[" + Array.from(value, signature).join(",") + "]";
  const prototype = Object.getPrototypeOf(value);
  const tag = prototype === null || prototype === Object.prototype ? "" : "class";
  const record = value as Record<string, unknown>;
  return tag + "{" + Object.keys(record).map((key) => JSON.stringify(key) + ":" + signature(record[key])).join(",") + "}";
}

const json = (text: string): unknown => JSON.parse(text);
// A record with an own `__proto__` key: only JSON.parse (or defineProperty) makes one, as a body does.
const proto = (value: unknown, rest: Record<string, unknown> = {}): unknown =>
  json(JSON.stringify(rest).replace(/\}$/, (rest && Object.keys(rest).length ? "," : "") + '"__proto__": ' + JSON.stringify(value) + "}"));
const job = (kind: unknown, extra: Record<string, unknown> = {}) => ({
  id: "j1",
  sessionID: "s1",
  status: "running",
  time: { started: 1 },
  kind,
  ...extra,
});
const shell = (extra: Record<string, unknown> = {}) => job("shell", { shellID: "sh", command: "ls", ...extra });
const meter = { percent: 23, limited: false, resetsAt: 1 };
const goData = {
  workspace: { id: "w", name: "X", usageURL: "u" },
  budgets: [],
  go: { rolling: meter, weekly: meter, monthly: meter },
};
const serverBase = {
  enabled: true,
  source: "folder",
  canSet: true,
  canReset: true,
  canReconnect: true,
  reason: null,
  connection: null,
};
const server = (extra: Record<string, unknown> = {}) => ({ ...serverBase, ...extra });
const policy = (extra: Record<string, unknown> = {}) => ({ directory: "/d", revision: "r", overrides: {}, servers: {}, ...extra });
const note = { v: 1, sessionID: "s", rev: 0 };

export const suites: Record<string, Case[]> = {
  // `jobUpdate`: an `experimental.job.updated` event's data.
  job: [
    ["shell", () => ({ info: shell() }), "{\"id\":string:j1,\"sessionID\":string:s1,\"status\":string:running,\"time\":{\"started\":1},\"kind\":string:shell,\"shellID\":string:sh,\"command\":string:ls}"],
    ["shell with title and completed", () => ({ info: shell({ title: "t", time: { started: 1, completed: 2 } }) }), "{\"id\":string:j1,\"sessionID\":string:s1,\"title\":string:t,\"status\":string:running,\"time\":{\"started\":1,\"completed\":2},\"kind\":string:shell,\"shellID\":string:sh,\"command\":string:ls}"],
    ["undeclared keys are dropped", () => ({ info: shell({ extra: 1, time: { started: 1, extra: 2 } }), other: true }), "{\"id\":string:j1,\"sessionID\":string:s1,\"status\":string:running,\"time\":{\"started\":1},\"kind\":string:shell,\"shellID\":string:sh,\"command\":string:ls}"],
    ["own undefined title is kept", () => ({ info: shell({ title: undefined }) }), "{\"id\":string:j1,\"sessionID\":string:s1,\"title\":undefined,\"status\":string:running,\"time\":{\"started\":1},\"kind\":string:shell,\"shellID\":string:sh,\"command\":string:ls}"],
    ["own undefined completed is kept", () => ({ info: shell({ time: { started: 1, completed: undefined } }) }), "{\"id\":string:j1,\"sessionID\":string:s1,\"status\":string:running,\"time\":{\"started\":1,\"completed\":undefined},\"kind\":string:shell,\"shellID\":string:sh,\"command\":string:ls}"],
    ["subagent", () => ({ info: job("subagent", { childSessionID: "c", agent: "a", description: "d" }) }), "{\"id\":string:j1,\"sessionID\":string:s1,\"status\":string:running,\"time\":{\"started\":1},\"kind\":string:subagent,\"childSessionID\":string:c,\"agent\":string:a,\"description\":string:d}"],
    ["image", () => ({ info: job("image", { path: "p", model: "m" }) }), "{\"id\":string:j1,\"sessionID\":string:s1,\"status\":string:running,\"time\":{\"started\":1},\"kind\":string:image,\"path\":string:p,\"model\":string:m}"],
    ["video", () => ({ info: job("video", { path: "p" }) }), "{\"id\":string:j1,\"sessionID\":string:s1,\"status\":string:running,\"time\":{\"started\":1},\"kind\":string:video,\"path\":string:p}"],
    // OpenCode 2.6.0's live progress (not a Zod-era case): kept, its undeclared keys dropped.
    ["video with progress", () => ({ info: job("video", { path: "p", progress: { progress: 3, total: 8, message: "Rendering", extra: 1 } }) }), "{\"id\":string:j1,\"sessionID\":string:s1,\"status\":string:running,\"time\":{\"started\":1},\"progress\":{\"progress\":3,\"total\":8,\"message\":string:Rendering},\"kind\":string:video,\"path\":string:p}"],
    ["progress a string", () => ({ info: job("video", { path: "p", progress: { progress: "x" } }) }), "reject"],
    ["codemode", () => ({ info: job("codemode") }), "{\"id\":string:j1,\"sessionID\":string:s1,\"status\":string:running,\"time\":{\"started\":1},\"kind\":string:codemode}"],
    ["codemode drops another kind's keys", () => ({ info: job("codemode", { shellID: "sh" }) }), "{\"id\":string:j1,\"sessionID\":string:s1,\"status\":string:running,\"time\":{\"started\":1},\"kind\":string:codemode}"],
    ["keys in another order", () => ({ info: { time: { started: 1 }, kind: "codemode", status: "running", sessionID: "s1", id: "j1" } }), "{\"id\":string:j1,\"sessionID\":string:s1,\"status\":string:running,\"time\":{\"started\":1},\"kind\":string:codemode}"],
    ["unknown kind", () => ({ info: job("other", { shellID: "sh", command: "ls" }) }), "reject"],
    ["missing kind", () => ({ info: { id: "j", sessionID: "s", status: "running", time: { started: 1 } } }), "reject"],
    ["kind number", () => ({ info: job(1) }), "reject"],
    ["missing shellID", () => ({ info: job("shell", { command: "ls" }) }), "reject"],
    ["bad status", () => ({ info: shell({ status: "done" }) }), "reject"],
    ["status number", () => ({ info: shell({ status: 1 }) }), "reject"],
    ["started NaN", () => ({ info: shell({ time: { started: NaN } }) }), "reject"],
    ["started Infinity", () => ({ info: shell({ time: { started: Infinity } }) }), "reject"],
    ["started -0", () => ({ info: shell({ time: { started: -0 } }) }), "{\"id\":string:j1,\"sessionID\":string:s1,\"status\":string:running,\"time\":{\"started\":-0},\"kind\":string:shell,\"shellID\":string:sh,\"command\":string:ls}"],
    ["started string", () => ({ info: shell({ time: { started: "1" } }) }), "reject"],
    ["time missing", () => ({ info: { id: "j", sessionID: "s", status: "running", kind: "shell", shellID: "sh", command: "ls" } }), "reject"],
    ["time array", () => ({ info: shell({ time: [] }) }), "reject"],
    ["time null", () => ({ info: shell({ time: null }) }), "reject"],
    ["id number", () => ({ info: { ...shell(), id: 1 } }), "reject"],
    ["info missing", () => ({}), "reject"],
    ["info null", () => ({ info: null }), "reject"],
    ["info array", () => ({ info: [] }), "reject"],
    ["info string", () => ({ info: "x" }), "reject"],
    ["undeclared __proto__ key", () => json('{"info": {"id": "j1", "sessionID": "s1", "status": "running", "time": {"started": 1}, "kind": "codemode", "__proto__": {"x": 1}}}'), "{\"id\":string:j1,\"sessionID\":string:s1,\"status\":string:running,\"time\":{\"started\":1},\"kind\":string:codemode}"],
    ["data null", () => null, "reject"],
    ["data array", () => [], "reject"],
    ["data string", () => "x", "reject"],
    ["data undefined", () => undefined, "reject"],
    ["__proto__ in time", () => ({ info: shell({ time: proto({ x: 1 }, { started: 1 }) }) }), "{\"id\":string:j1,\"sessionID\":string:s1,\"status\":string:running,\"time\":{\"started\":1},\"kind\":string:shell,\"shellID\":string:sh,\"command\":string:ls}"],
    ["__proto__ in the payload", () => proto({ polluted: true }, { info: shell() }), "{\"id\":string:j1,\"sessionID\":string:s1,\"status\":string:running,\"time\":{\"started\":1},\"kind\":string:shell,\"shellID\":string:sh,\"command\":string:ls}"],
  ],

  // `parseOpenCodeUsage`: one usage.limits reply (the go windows it keeps are loose objects).
  usage: [
    ["go", () => ({ location: { directory: "/d" }, data: goData }), "{\"kind\":string:go,\"go\":{\"rolling\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"weekly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"monthly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1}}}"],
    ["extra keys are kept in the go windows", () => ({ location: { directory: "/d", x: 1 }, data: { ...goData, extra: 1, workspace: { ...goData.workspace, y: 2 }, go: { ...goData.go, z: 3, rolling: { ...meter, q: 4 } }, budgets: [{ a: 1 }] }, extra: true }), "{\"kind\":string:go,\"go\":{\"rolling\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1,\"q\":4},\"weekly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"monthly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"z\":3}}"],
    ["data null is hidden", () => ({ location: { directory: "/d" }, data: null }), "{\"kind\":string:hidden}"],
    ["no go is hidden", () => ({ data: { workspace: { id: "w", usageURL: "u" }, budgets: [] } }), "{\"kind\":string:hidden}"],
    ["no location", () => ({ data: goData }), "{\"kind\":string:go,\"go\":{\"rolling\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"weekly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"monthly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1}}}"],
    ["own undefined location", () => ({ location: undefined, data: goData }), "{\"kind\":string:go,\"go\":{\"rolling\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"weekly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"monthly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1}}}"],
    ["empty location", () => ({ location: {}, data: goData }), "{\"kind\":string:go,\"go\":{\"rolling\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"weekly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"monthly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1}}}"],
    ["own undefined directory", () => ({ location: { directory: undefined }, data: goData }), "{\"kind\":string:go,\"go\":{\"rolling\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"weekly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"monthly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1}}}"],
    ["directory number", () => ({ location: { directory: 1 }, data: goData }), "reject"],
    ["location array", () => ({ location: [], data: goData }), "reject"],
    ["location function", () => ({ location: () => 1, data: goData }), "reject"],
    ["location null", () => ({ location: null, data: goData }), "reject"],
    ["own undefined monthly", () => ({ data: { ...goData, go: { rolling: meter, weekly: meter, monthly: undefined } } }), "{\"kind\":string:go,\"go\":{\"rolling\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"weekly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"monthly\":undefined}}"],
    ["own undefined workspace name", () => ({ data: { ...goData, workspace: { id: "w", name: undefined, usageURL: "u" } } }), "{\"kind\":string:go,\"go\":{\"rolling\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"weekly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"monthly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1}}}"],
    ["budgets with an object", () => ({ data: { ...goData, budgets: [{}] } }), "{\"kind\":string:go,\"go\":{\"rolling\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"weekly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"monthly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1}}}"],
    ["budgets with a Date", () => ({ data: { ...goData, budgets: [new Date(0)] } }), "{\"kind\":string:go,\"go\":{\"rolling\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"weekly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"monthly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1}}}"],
    ["budgets with a primitive", () => ({ data: { ...goData, budgets: [1] } }), "reject"],
    ["budgets with null", () => ({ data: { ...goData, budgets: [null] } }), "reject"],
    ["budgets with an array", () => ({ data: { ...goData, budgets: [[]] } }), "reject"],
    ["budgets with a function", () => ({ data: { ...goData, budgets: [() => 1] } }), "reject"],
    ["budgets not an array", () => ({ data: { ...goData, budgets: {} } }), "reject"],
    ["budgets missing", () => ({ data: { workspace: goData.workspace, go: goData.go } }), "reject"],
    ["percent a string", () => ({ data: { ...goData, go: { rolling: { ...meter, percent: "x" }, weekly: meter } } }), "reject"],
    ["limited a number", () => ({ data: { ...goData, go: { rolling: { ...meter, limited: 0 }, weekly: meter } } }), "reject"],
    ["percent NaN", () => ({ data: { ...goData, go: { rolling: { ...meter, percent: NaN }, weekly: meter } } }), "reject"],
    ["percent Infinity", () => ({ data: { ...goData, go: { rolling: { ...meter, percent: Infinity }, weekly: meter } } }), "reject"],
    ["percent -0", () => ({ data: { ...goData, go: { rolling: { ...meter, percent: -0 }, weekly: meter } } }), "{\"kind\":string:go,\"go\":{\"rolling\":{\"percent\":-0,\"limited\":boolean:false,\"resetsAt\":1},\"weekly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1}}}"],
    ["missing resetsAt", () => ({ data: { ...goData, go: { rolling: { percent: 1, limited: false }, weekly: meter } } }), "reject"],
    ["missing weekly", () => ({ data: { ...goData, go: { rolling: meter } } }), "reject"],
    ["go null", () => ({ data: { ...goData, go: null } }), "reject"],
    ["workspace array", () => ({ data: { ...goData, workspace: [] } }), "reject"],
    ["workspace without usageURL", () => ({ data: { ...goData, workspace: { id: "w" } } }), "reject"],
    ["data missing", () => ({}), "reject"],
    ["data array", () => ({ data: [] }), "reject"],
    ["reply null", () => null, "reject"],
    ["reply array", () => [], "reject"],
    ["reply string", () => "x", "reject"],
    ["reply undefined", () => undefined, "reject"],
    ["reply number", () => 1, "reject"],
    ["__proto__ in go", () => ({ data: { ...goData, go: proto({ polluted: true }, goData.go) } }), "{\"kind\":string:go,\"go\":{\"rolling\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"weekly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"monthly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1}}}"],
    ["__proto__ in a meter", () => ({ data: { ...goData, go: { rolling: proto({ polluted: true }, meter), weekly: meter } } }), "{\"kind\":string:go,\"go\":{\"rolling\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"weekly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1}}}"],
    ["__proto__ in the reply, data, workspace and a budget", () => proto({ polluted: true }, { data: proto({ polluted: true }, { ...goData, workspace: proto({ polluted: true }, goData.workspace), budgets: [proto({ polluted: true })] }) }), "{\"kind\":string:go,\"go\":{\"rolling\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"weekly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1},\"monthly\":{\"percent\":23,\"limited\":boolean:false,\"resetsAt\":1}}}"],
  ],

  // The old usage-preferences schema let bad fields fall back one by one.
  preferences: [
    ["empty", () => ({}), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["full", () => ({ displayAs: "remaining", pins: [{ sourceId: "claude", windowId: "7d" }], serverId: "s" }), "{\"displayAs\":string:remaining,\"pins\":[{\"sourceId\":string:claude,\"windowId\":string:7d}],\"serverId\":string:s}"],
    ["displayAs used", () => ({ displayAs: "used" }), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["displayAs unknown", () => ({ displayAs: "x" }), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["own undefined displayAs", () => ({ displayAs: undefined }), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["displayAs null", () => ({ displayAs: null }), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["pins null", () => ({ pins: null }), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["pins missing", () => ({ serverId: "s" }), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":string:s}"],
    ["own undefined pins", () => ({ pins: undefined }), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["pins empty", () => ({ pins: [] }), "{\"displayAs\":string:used,\"pins\":[],\"serverId\":object:null}"],
    ["pins of every shape", () => ({ pins: [{ sourceId: "claude", windowId: "7d" }, { sourceId: "azure", windowId: "30d" }, { sourceId: "claude", windowId: "30d" }, { sourceId: "azure", windowId: "5h" }, null, "x", 1, { sourceId: "opencode", windowId: "5h", extra: 1 }, { sourceId: "opendesign", windowId: "7d" }, { sourceId: "azure", windowId: "24h" }, { sourceId: "opencode" }, { windowId: "5h" }, []] }), "{\"displayAs\":string:used,\"pins\":[{\"sourceId\":string:claude,\"windowId\":string:7d},{\"sourceId\":string:opencode,\"windowId\":string:5h},{\"sourceId\":string:opendesign,\"windowId\":string:7d}],\"serverId\":object:null}"],
    ["pins a string", () => ({ pins: "x" }), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["pins an object", () => ({ pins: { sourceId: "claude", windowId: "7d" } }), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["pins array-like", () => ({ pins: { length: 1, 0: { sourceId: "claude", windowId: "5h" } } }), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["pins sparse", () => ({ pins: [, { sourceId: "claude", windowId: "5h" }] }), "{\"displayAs\":string:used,\"pins\":[{\"sourceId\":string:claude,\"windowId\":string:5h}],\"serverId\":object:null}"],
    ["serverId null", () => ({ serverId: null }), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["serverId number", () => ({ serverId: 1 }), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["serverId empty", () => ({ serverId: "" }), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":string:}"],
    ["own undefined serverId", () => ({ serverId: undefined }), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["undeclared keys are dropped", () => ({ displayAs: "remaining", x: 1, y: 2 }), "{\"displayAs\":string:remaining,\"pins\":object:null,\"serverId\":object:null}"],
    ["keys in another order", () => ({ serverId: "s", pins: null, displayAs: "remaining" }), "{\"displayAs\":string:remaining,\"pins\":object:null,\"serverId\":string:s}"],
    ["one bad field keeps the others", () => ({ displayAs: "x", pins: [{ sourceId: "claude", windowId: "5h" }], serverId: 1 }), "{\"displayAs\":string:used,\"pins\":[{\"sourceId\":string:claude,\"windowId\":string:5h}],\"serverId\":object:null}"],
    ["null", () => null, "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["array", () => [], "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["array with a field", () => Object.assign([], { displayAs: "remaining" }), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["string", () => "x", "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["undefined", () => undefined, "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["number", () => 1, "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["boolean", () => true, "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["Date", () => new Date(0), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["function", () => () => 1, "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":object:null}"],
    ["__proto__ in the stored object", () => proto({ displayAs: "remaining" }, { serverId: "s" }), "{\"displayAs\":string:used,\"pins\":object:null,\"serverId\":string:s}"],
    ["__proto__ in a pin", () => ({ pins: [proto({ polluted: true }, { sourceId: "claude", windowId: "5h" })] }), "{\"displayAs\":string:used,\"pins\":[{\"sourceId\":string:claude,\"windowId\":string:5h}],\"serverId\":object:null}"],
    ["__proto__ as the pin", () => ({ pins: [proto({ sourceId: "claude", windowId: "5h" })] }), "{\"displayAs\":string:used,\"pins\":[],\"serverId\":object:null}"],
  ],

  // The MCP folder policy (`mcp.folder.get`, `.set`, `.reset`).
  folder: [
    ["policy", () => policy({ overrides: { a: true }, servers: { x: server() } }), "{\"directory\":string:/d,\"revision\":string:r,\"overrides\":{\"a\":boolean:true},\"servers\":{\"x\":{\"enabled\":boolean:true,\"source\":string:folder,\"canSet\":boolean:true,\"canReset\":boolean:true,\"canReconnect\":boolean:true,\"reason\":object:null,\"connection\":object:null}}}"],
    ["empty records", () => policy(), "{\"directory\":string:/d,\"revision\":string:r,\"overrides\":{},\"servers\":{}}"],
    ["undeclared keys are dropped", () => policy({ overrides: { a: true }, servers: { x: server({ extra: 1 }) }, extra: 1 }), "{\"directory\":string:/d,\"revision\":string:r,\"overrides\":{\"a\":boolean:true},\"servers\":{\"x\":{\"enabled\":boolean:true,\"source\":string:folder,\"canSet\":boolean:true,\"canReset\":boolean:true,\"canReconnect\":boolean:true,\"reason\":object:null,\"connection\":object:null}}}"],
    ["connection object", () => policy({ servers: { x: server({ connection: { status: "connected", extra: 1 } }) } }), "{\"directory\":string:/d,\"revision\":string:r,\"overrides\":{},\"servers\":{\"x\":{\"enabled\":boolean:true,\"source\":string:folder,\"canSet\":boolean:true,\"canReset\":boolean:true,\"canReconnect\":boolean:true,\"reason\":object:null,\"connection\":{\"status\":string:connected,\"extra\":1}}}}"],
    ["own undefined connection", () => policy({ servers: { x: server({ connection: undefined }) } }), "{\"directory\":string:/d,\"revision\":string:r,\"overrides\":{},\"servers\":{\"x\":{\"enabled\":boolean:true,\"source\":string:folder,\"canSet\":boolean:true,\"canReset\":boolean:true,\"canReconnect\":boolean:true,\"reason\":object:null,\"connection\":undefined}}}"],
    ["connection missing", () => policy({ servers: { x: (() => { const { connection: _, ...rest } = serverBase; return rest; })() } }), "reject"],
    ["reason string", () => policy({ servers: { x: server({ reason: "control_folder_refused" }) } }), "{\"directory\":string:/d,\"revision\":string:r,\"overrides\":{},\"servers\":{\"x\":{\"enabled\":boolean:true,\"source\":string:folder,\"canSet\":boolean:true,\"canReset\":boolean:true,\"canReconnect\":boolean:true,\"reason\":string:control_folder_refused,\"connection\":object:null}}}"],
    ["own undefined reason", () => policy({ servers: { x: server({ reason: undefined }) } }), "reject"],
    ["reason missing", () => policy({ servers: { x: (() => { const { reason: _, ...rest } = serverBase; return rest; })() } }), "reject"],
    ["every source", () => policy({ servers: { a: server({ source: "control" }), b: server({ source: "default" }) } }), "{\"directory\":string:/d,\"revision\":string:r,\"overrides\":{},\"servers\":{\"a\":{\"enabled\":boolean:true,\"source\":string:control,\"canSet\":boolean:true,\"canReset\":boolean:true,\"canReconnect\":boolean:true,\"reason\":object:null,\"connection\":object:null},\"b\":{\"enabled\":boolean:true,\"source\":string:default,\"canSet\":boolean:true,\"canReset\":boolean:true,\"canReconnect\":boolean:true,\"reason\":object:null,\"connection\":object:null}}}"],
    ["bad source", () => policy({ servers: { x: server({ source: "other" }) } }), "reject"],
    ["overrides not a boolean", () => policy({ overrides: { a: 1 } }), "reject"],
    ["overrides an array", () => policy({ overrides: [] }), "reject"],
    ["overrides array of booleans", () => policy({ overrides: [true] }), "reject"],
    ["overrides null", () => policy({ overrides: null }), "reject"],
    ["servers an array", () => policy({ servers: [] }), "reject"],
    ["servers null", () => policy({ servers: null }), "reject"],
    ["server null", () => policy({ servers: { x: null } }), "reject"],
    ["server an array", () => policy({ servers: { x: [] } }), "reject"],
    ["server missing a flag", () => policy({ servers: { x: server({ canReconnect: undefined }) } }), "reject"],
    ["missing directory", () => ({ revision: "r", overrides: {}, servers: {} }), "reject"],
    ["directory a number", () => policy({ directory: 1 }), "reject"],
    ["missing revision", () => ({ directory: "/d", overrides: {}, servers: {} }), "reject"],
    ["null-prototype records", () => policy({ overrides: Object.assign(Object.create(null), { a: true }), servers: Object.assign(Object.create(null), { x: server() }) }), "{\"directory\":string:/d,\"revision\":string:r,\"overrides\":{\"a\":boolean:true},\"servers\":{\"x\":{\"enabled\":boolean:true,\"source\":string:folder,\"canSet\":boolean:true,\"canReset\":boolean:true,\"canReconnect\":boolean:true,\"reason\":object:null,\"connection\":object:null}}}"],
    ["__proto__ server", () => policy({ servers: json('{"__proto__": ' + JSON.stringify(serverBase) + "}") }), "{\"directory\":string:/d,\"revision\":string:r,\"overrides\":{},\"servers\":{}}"],
    ["null", () => null, "reject"],
    ["array", () => [], "reject"],
    ["undefined", () => undefined, "reject"],
    ["string", () => "x", "reject"],
    ["__proto__ in overrides", () => policy({ overrides: proto(true, { a: false }) }), "{\"directory\":string:/d,\"revision\":string:r,\"overrides\":{\"a\":boolean:false},\"servers\":{}}"],
    ["__proto__ in overrides alone", () => policy({ overrides: proto(true) }), "{\"directory\":string:/d,\"revision\":string:r,\"overrides\":{},\"servers\":{}}"],
    ["__proto__ server beside another", () => policy({ servers: proto(serverBase, { a: serverBase }) }), "{\"directory\":string:/d,\"revision\":string:r,\"overrides\":{},\"servers\":{\"a\":{\"enabled\":boolean:true,\"source\":string:folder,\"canSet\":boolean:true,\"canReset\":boolean:true,\"canReconnect\":boolean:true,\"reason\":object:null,\"connection\":object:null}}}"],
    ["__proto__ in a server", () => policy({ servers: { x: proto({ polluted: true }, serverBase) } }), "{\"directory\":string:/d,\"revision\":string:r,\"overrides\":{},\"servers\":{\"x\":{\"enabled\":boolean:true,\"source\":string:folder,\"canSet\":boolean:true,\"canReset\":boolean:true,\"canReconnect\":boolean:true,\"reason\":object:null,\"connection\":object:null}}}"],
    ["__proto__ in a connection", () => policy({ servers: { x: server({ connection: proto({ polluted: true }, { status: "connected" }) }) } }), "{\"directory\":string:/d,\"revision\":string:r,\"overrides\":{},\"servers\":{\"x\":{\"enabled\":boolean:true,\"source\":string:folder,\"canSet\":boolean:true,\"canReset\":boolean:true,\"canReconnect\":boolean:true,\"reason\":object:null,\"connection\":{\"status\":string:connected,\"__proto__\":{\"polluted\":boolean:true}}}}}"],
    ["__proto__ in the policy", () => proto({ polluted: true }, policy()), "{\"directory\":string:/d,\"revision\":string:r,\"overrides\":{},\"servers\":{}}"],
  ],

  // `readSideChats`: a session's `opencode-improved` annotation, read for session "s".
  annotation: [
    ["record", () => ({ ...note, rev: 3, sideChats: ["c"] }), "{\"rev\":3,\"sessionIDs\":[string:c]}"],
    ["no sideChats", () => note, "{\"rev\":0,\"sessionIDs\":[]}"],
    ["own undefined sideChats", () => ({ ...note, sideChats: undefined }), "{\"rev\":0,\"sessionIDs\":[]}"],
    ["empty sideChats", () => ({ ...note, sideChats: [] }), "{\"rev\":0,\"sessionIDs\":[]}"],
    ["empty id", () => ({ ...note, sideChats: [""] }), "reject"],
    ["astral id", () => ({ ...note, sideChats: ["\u{1F600}"] }), "{\"rev\":0,\"sessionIDs\":[string:😀]}"],
    ["lone surrogate id", () => ({ ...note, sideChats: ["\uD800"] }), "{\"rev\":0,\"sessionIDs\":[string:\ud800]}"],
    ["sideChats a string", () => ({ ...note, sideChats: "c" }), "reject"],
    ["sideChats with a number", () => ({ ...note, sideChats: [1] }), "reject"],
    ["undeclared keys are dropped", () => ({ ...note, unread: { at: 1 }, x: 1 }), "{\"rev\":0,\"sessionIDs\":[]}"],
    ["v 2", () => ({ ...note, v: 2 }), "reject"],
    ["v a string", () => ({ ...note, v: "1" }), "reject"],
    ["rev negative", () => ({ ...note, rev: -1 }), "reject"],
    ["rev fractional", () => ({ ...note, rev: 1.5 }), "reject"],
    ["rev NaN", () => ({ ...note, rev: NaN }), "reject"],
    ["rev Infinity", () => ({ ...note, rev: Infinity }), "reject"],
    ["rev -0", () => ({ ...note, rev: -0 }), "{\"rev\":-0,\"sessionIDs\":[]}"],
    ["rev 2^53", () => ({ ...note, rev: 2 ** 53 }), "reject"],
    ["rev max safe", () => ({ ...note, rev: Number.MAX_SAFE_INTEGER }), "{\"rev\":9007199254740991,\"sessionIDs\":[]}"],
    ["rev a string", () => ({ ...note, rev: "1" }), "reject"],
    ["rev missing", () => ({ v: 1, sessionID: "s" }), "reject"],
    ["another session's copy", () => ({ ...note, sessionID: "other", sideChats: ["c"] }), "{\"rev\":0,\"sessionIDs\":[]}"],
    ["another session's bad copy", () => ({ ...note, sessionID: "other", rev: -1 }), "{\"rev\":0,\"sessionIDs\":[]}"],
    ["null", () => null, "{\"rev\":0,\"sessionIDs\":[]}"],
    ["array", () => [], "{\"rev\":0,\"sessionIDs\":[]}"],
    ["string", () => "x", "{\"rev\":0,\"sessionIDs\":[]}"],
    ["number", () => 1, "{\"rev\":0,\"sessionIDs\":[]}"],
    ["__proto__ in the record", () => proto({ polluted: true }, { ...note, sideChats: ["c"] }), "{\"rev\":0,\"sessionIDs\":[string:c]}"],
  ],

  // `closeSideChat`: `sessions.archive`'s reply.
  archived: [
    ["archived", () => ({ status: "archived", sessionIDs: ["a"] }), "{\"status\":string:archived,\"sessionIDs\":[string:a]}"],
    ["no sessions", () => ({ status: "archived", sessionIDs: [] }), "{\"status\":string:archived,\"sessionIDs\":[]}"],
    ["undeclared keys are dropped", () => ({ status: "archived", sessionIDs: ["a"], x: 1 }), "{\"status\":string:archived,\"sessionIDs\":[string:a]}"],
    ["bad status", () => ({ status: "x", sessionIDs: [] }), "reject"],
    ["sessionIDs a string", () => ({ status: "archived", sessionIDs: "a" }), "reject"],
    ["sessionIDs with a number", () => ({ status: "archived", sessionIDs: [1] }), "reject"],
    ["sessionIDs missing", () => ({ status: "archived" }), "reject"],
    ["empty", () => ({}), "reject"],
    ["null", () => null, "reject"],
    ["array", () => [], "reject"],
    ["undefined", () => undefined, "reject"],
    ["__proto__ in the reply", () => proto({ polluted: true }, { status: "archived", sessionIDs: ["a"] }), "{\"status\":string:archived,\"sessionIDs\":[string:a]}"],
  ],
};
