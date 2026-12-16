import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ArkErrors } from "arktype/runtime";
import * as claude from "#aot/src/accounts/claude/claude.schema.js";
import * as annotations from "#aot/src/annotations/annotations.schema.js";
import * as config from "#aot/src/config/config.schema.js";
import * as delegation from "#aot/src/delegation/delegation.schema.js";
import * as peers from "#aot/src/peers/peers.schema.js";
import * as runtime from "#aot/src/runtime/runtime.schema.js";

interface Validator {
  (value: unknown): unknown;
  allows(value: unknown): boolean;
}

/** An array that carries an object's keys: only the narrow on `object` refuses it. */
const array = (keys: object) => Object.assign([], keys);

/**
 * Every Type the plugin reads through `.allows()`, with values only one of its narrows refuses, and
 * one it accepts. With undeclared keys deleted, ArkType 3.0.4 turns a narrow written after an
 * object's keys into a morph, and `.allows()` skips morphs, in that object and in everything that
 * holds it. ProviderFailure and QuestionTarget keep their narrows through their own `"+"`.
 */
const allowed: Record<string, [Validator, refused: unknown[], accepted: unknown]> = {
  ConfigDocument: [config.ConfigDocument, [[]], {}],
  KeepSaved: [config.KeepSaved, [array({ keep: true })], { keep: true }],
  SecretValue: [config.SecretValue, [array({ value: "s" })], { value: "s" }],
  SecretRemove: [config.SecretRemove, [array({ remove: true })], { remove: true }],
  PluginStatuses: [runtime.PluginStatuses, [{ data: {} }], { data: [] }],
  DeclaredPlugin: [runtime.DeclaredPlugin, [{ id: 1 }], { id: "p" }],
  FailedImport: [
    runtime.FailedImport,
    [{ id: "p", state: { status: "failed" }, source: { type: "local", path: "/p" } }],
    { state: { status: "failed" }, source: { type: "local", path: "/p" } },
  ],
  ServerInfo: [runtime.ServerInfo, [array({ pid: 1 })], { pid: 1 }],
  NativeErrorBody: [runtime.NativeErrorBody, [[]], {}],
  NativeErrorData: [runtime.NativeErrorData, [[]], {}],
  NativeEventEnvelope: [
    runtime.NativeEventEnvelope,
    [{ type: "t", data: [] }, array({ type: "t", data: {} })],
    { type: "t", data: {} },
  ],
  QuestionTarget: [
    delegation.QuestionTarget,
    [{ formID: "f", hostID: "h", sessionID: "s", route: ["r"] }],
    { formID: "f", hostID: "h", sessionID: "s", route: [] },
  ],
  Generation: [delegation.Generation, [Number.NaN], 1],
  AttentionId: [delegation.AttentionId, ["", "x".repeat(129)], "x"],
  NoticeField: [
    delegation.NoticeField,
    [{ key: "k", type: "x".repeat(33) }],
    { key: "k", type: "t" },
  ],
  NoticeOption: [
    delegation.NoticeOption,
    [{ value: "x".repeat(257), label: "l" }],
    { value: "v", label: "l" },
  ],
  PendingNotice: [
    delegation.PendingNotice,
    [{ kind: "question", hostID: "h", sessionID: "s", requestID: "", title: "t" }],
    { kind: "question", hostID: "h", sessionID: "s", requestID: "r", title: "t" },
  ],
  AttentionOwner: [
    delegation.AttentionOwner,
    [{ hostID: "h", sessionID: "" }],
    { hostID: "h", sessionID: "s" },
  ],
  AnnotationOwner: [
    annotations.AnnotationOwner,
    [array({ v: 1, sessionID: "s" })],
    { v: 1, sessionID: "s" },
  ],
  ProviderFailure: [
    claude.ProviderFailure,
    [
      { type: null, message: "m" },
      { type: "provider.other", message: "m" },
    ],
    { type: "provider.unknown", message: "m" },
  ],
  FailureResponse: [claude.FailureResponse, [[]], {}],
  Delay: [claude.Delay, [-1, 1.5], 0],
  SwitchEvent: [
    claude.SwitchEvent,
    [{ type: "session.switch", sessionKey: 1 }],
    { type: "session.switch", sessionKey: "k" },
  ],
  PoolPointer: [
    claude.PoolPointer,
    [{ scheduleID: "x", inputID: "i", busyAt: 1 }],
    { scheduleID: "aut_1", inputID: "i", busyAt: 1 },
  ],
  PoolChain: [
    claude.PoolChain,
    [{ generation: "g", attempts: -1 }],
    { generation: "g", attempts: 0 },
  ],
  SendRow: [peers.SendRow, [array({ id: "i", at: 1 })], { id: "i", at: 1 }],
};

test("every Type read through .allows() keeps its narrows", () => {
  for (const [name, [validator, refused, accepted]] of Object.entries(allowed)) {
    for (const value of refused) {
      expect({ name, value, called: validator(value) instanceof ArkErrors }).toMatchObject({
        called: true,
      });
      expect({ name, value, allows: validator.allows(value) }).toMatchObject({ allows: false });
    }
    expect({ name, allows: validator.allows(accepted) }).toMatchObject({ allows: true });
  }
});

test("each .allows() call in src reads a Type the test above covers", () => {
  const src = resolve(import.meta.dir);
  const called = new Set<string>();
  for (const entry of readdirSync(src, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue;
    const file = join(entry.parentPath, entry.name);
    if (file.includes("/golden/")) continue;
    for (const [, name] of readFileSync(file, "utf8").matchAll(/\b([A-Z]\w*)\.allows\(/g))
      called.add(name!);
  }
  expect([...called].filter((name) => !(name in allowed)).sort()).toEqual([]);
});
