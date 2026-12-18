import { expect, test } from "bun:test";
import { DEFAULT_BOARD_SOURCES } from "./board.js";
import { openCodeRpcMethods } from "./opencode-rpc-methods.js";

test("the Board's methods are control-folder calls: reads need session.read, writes session.write, sources session.manage", () => {
  const board = Object.fromEntries(
    Object.entries(openCodeRpcMethods).filter(([name]) => name.startsWith("board.")),
  );
  expect(board).toEqual({
    "board.mine": { permissions: ["session.read"], folder: "control", timeoutMs: 30_000 },
    "board.project": { permissions: ["session.read"], folder: "control", timeoutMs: 60_000 },
    "board.item": { permissions: ["session.read"], folder: "control", timeoutMs: 20_000 },
    "board.folders": { permissions: ["session.read"], folder: "control", timeoutMs: 20_000 },
    "board.sources.get": { permissions: ["session.read"], folder: "control" },
    "board.sources.set": { permissions: ["session.manage"], folder: "control" },
    "board.status.set": { permissions: ["session.write"], folder: "control", timeoutMs: 20_000 },
    "board.assign": { permissions: ["session.write"], folder: "control", timeoutMs: 20_000 },
    "board.subscribe": { permissions: ["session.write"], folder: "control", timeoutMs: 20_000 },
    "board.link": { permissions: ["session.write"], folder: "control", timeoutMs: 10_000 },
    "board.items": { permissions: ["session.read"], folder: "control", timeoutMs: 30_000 },
    "board.pulls": { permissions: ["session.read"], folder: "control", timeoutMs: 45_000 },
    "board.avatars": { permissions: ["session.read"], folder: "control", timeoutMs: 20_000 },
  });
});

test("the app reads the plugin's Board contract through the protocol package: one project or none, every item kind on", () => {
  expect(DEFAULT_BOARD_SOURCES).toEqual({
    v: 1,
    rev: 0,
    project: null,
    mine: { assigned: true, authored: true, reviews: true },
    repos: null,
  });
});
