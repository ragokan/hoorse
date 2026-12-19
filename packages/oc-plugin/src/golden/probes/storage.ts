import type { JsonValue } from "@opencode/client";
import { poolRetryDelay } from "../../accounts/claude/quota-delay";
import { readAnnotation, readSideChats } from "../../annotations/record";
import { agent, keepSaved, secret, selection, server } from "../../config/validate";
import { modelName } from "../../config/values";
import { readEdge } from "../../delegation/state";
import { readPair } from "../../peers/state";
import { mutations, roots, values } from "cc-proxy/testing/golden";
import { memoryStorage } from "../../runtime/fixtures/storage";
import type { Probe } from "../probe";

const NOW = 1_800_000_000_000;
const HASH = "a".repeat(64);
const edge = {
  version: 1,
  parentSessionID: "ses_parent",
  messageID: "msg_1",
  callID: "call_1",
  sessionID: "ses_child",
  operationID: "op_1",
  inputDigest: HASH,
  inputID: "in_1",
  logicalDepth: 2,
  group: "g",
  kind: "native",
  createdAt: NOW,
};
const pair = {
  count: 2,
  users: [{ id: "msg_a", at: NOW }, null],
  slot: 1,
  rotated: false,
};
const annotation = {
  v: 1,
  sessionID: "ses_1",
  rev: 4,
  sideChats: ["ses_2", "ses_3"],
  unread: { at: NOW },
};
const agentEdit = {
  model: { providerID: "anthropic", model: "claude-opus-5-5", variant: "high" },
  system: "Be brief.",
  description: "Reviewer",
  mode: "subagent",
  hidden: false,
  color: "#A0b1C2",
  steps: 12,
  disabled: false,
  permissions: [{ action: "edit", resource: "*", effect: "ask" }],
  requestHeaders: { "x-a": "1" },
};
const localServer = {
  type: "local",
  command: ["node", "server.js"],
  cwd: "/tmp",
  environment: { A: "1" },
  disabled: false,
  timeout: { startup: 1000, catalog: 2000, execution: 3000 },
};
const remoteServer = {
  type: "remote",
  url: "https://mcp.example.invalid/sse",
  headers: { Authorization: { keep: true } },
  oauth: true,
  disabled: true,
  timeout: { startup: 5 },
};
const rateLimited = {
  type: "provider.rate-limit",
  status: 429,
  message: "cc-proxy: all accounts are spent; retry in 120 seconds",
  response: {
    body: JSON.stringify({
      type: "error",
      error: {
        type: "rate_limit_error",
        message:
          "cc-proxy: no eligible accounts under the configured pool limits until 2020-01-01T00:00:00Z",
      },
    }),
  },
  retryAfterMs: 5000,
};

function annotationSession(value: JsonValue | undefined) {
  return {
    id: "ses_1",
    metadata: value === undefined ? undefined : { "opencode-improved": value },
  };
}

export const storageProbes: Record<string, Probe> = {
  "delegation.readEdge": {
    cases: () => [
      ...mutations("edge", edge, 4, (path) =>
        /^(kind|logicalDepth|createdAt|version|group|inputDigest)$/.test(path) ? "types" : "none",
      ),
      ...roots,
      ...values("edge", edge, ["group"], [null, "", "x"]),
      ...values("edge", edge, ["version"], [2, "1"]),
    ],
    run: (value) => readEdge(value),
  },
  "peers.readPair": {
    cases: () => [
      ...mutations("pair", pair, 4, (path) =>
        /^(count|slot|rotated)$/.test(path) ? "types" : "full",
      ),
      ...roots,
    ],
    run: (value: JsonValue | undefined) =>
      readPair(
        {
          storage: {
            ...memoryStorage(),
            get: async (key) => (key === "k" ? structuredClone(value) : undefined),
          },
        },
        "k",
      ),
  },
  "annotations.read": {
    cases: () => [
      ...mutations("full", annotation, 4, (path) =>
        /^(v|unread|unread\.at)$/.test(path) ? "types" : "none",
      ),
      ...roots,
      ...values("full", annotation, ["rev"], [0, 1.5, -1, 2 ** 53]),
      ...values("full", annotation, ["sideChats"], [[], ["a", "a"], ["", "b"], [1]]),
      ...values("full", annotation, ["sessionID"], ["ses_other"]),
    ],
    run: (value: JsonValue | undefined) => readAnnotation(annotationSession(value)),
  },
  "annotations.sideChats": {
    cases: () => [...mutations("full", annotation, 4, "none"), ...roots],
    run: (value: JsonValue | undefined) => readSideChats(annotationSession(value)),
  },
  "config.agent": {
    cases: () => [
      ...mutations("agent", agentEdit, 4, "types"),
      ...roots,
      ...values("agent", agentEdit, ["mode"], ["primary", "all", "other"]),
      ...values("agent", agentEdit, ["color"], ["#abc", "#GGGGGG", "abcdef"]),
      ...values("agent", agentEdit, ["steps"], [1, 0]),
      ...values("agent", agentEdit, ["model"], ["a/b", "a/b#c", "ab", "a/b#c#d", "/b", "a#b/c"]),
      ...values("agent", agentEdit, ["permissions", 0, "effect"], ["allow", "deny", "never"]),
    ],
    run: (value) => agent(value),
  },
  "config.selection": {
    cases: () => [
      ...mutations("object", { providerID: "openai", model: "gpt-5", variant: "high" }, 4, "none"),
      ...mutations("id form", { providerID: "openai", id: "gpt-5" }, 4, "none"),
      ...roots,
      ...values("string", "x", [], ["a/b", "a/b#c", "a/b/c", "a", "a/b#", "a/#c"]),
    ],
    run: (value) => selection(value),
  },
  "config.modelName": {
    cases: () => [
      ...mutations("object", { providerID: "openai", model: "gpt-5", variant: "high" }, 4, "none"),
      ...mutations("id form", { providerID: "openai", id: "gpt-5" }, 4, "none"),
      ...roots,
    ],
    run: (value) => modelName(value),
  },
  "config.secret": {
    cases: () => [
      ...mutations("keep", { keep: true }),
      ...mutations("value", { value: "s3cret" }),
      ...mutations("remove", { remove: true }),
      ...roots,
    ],
    run: async (value) => ({
      saved: await secret(value, "old"),
      unsaved: await Promise.resolve()
        .then(() => secret(value, undefined))
        .catch((error: Error) => `throws ${error.message}`),
      keep: keepSaved(value),
    }),
  },
  "config.server": {
    cases: () => [
      ...mutations("local", localServer, 4, (path) => (/[.[]/.test(path) ? "none" : "types")),
      ...mutations("remote", remoteServer, 4, (path) => (/[.[]/.test(path) ? "none" : "types")),
      ...roots,
      ...values(
        "remote",
        remoteServer,
        ["url"],
        ["ftp://x", "http://x", "not a url", { keep: true }],
      ),
      ...values("local", localServer, ["timeout", "startup"], [1, 0, 1.5]),
    ],
    run: (value) => server(value),
  },
  "claude.poolRetryDelay": {
    cases: () => [
      ...mutations("response", rateLimited),
      ...roots,
      ...values(
        "message",
        { type: "provider.unknown", message: "" },
        ["message"],
        [
          "cc-proxy: all accounts are spent",
          "cc-proxy: all accounts are spent; retry in 9 seconds",
          "cc-proxy: all accounts are spent until 2020-01-01T00:00:00.5Z",
          "Claude Code process exited with code 75. stderr: All accounts are spent; retry in 7 seconds\ncat: write error: Broken pipe\n",
          "API Error: 429 cc-proxy: all accounts are spent; retry in 3 seconds",
          'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"cc-proxy: all accounts are spent; retry in 4 seconds"}}',
          "API Error: 500 cc-proxy: all accounts are spent; retry in 3 seconds",
          "something else",
        ],
      ),
    ],
    run: (value) => poolRetryDelay(value),
  },
};
