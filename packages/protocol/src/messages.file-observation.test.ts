import { describe, expect, test } from "bun:test";
import {
  FileSubscribeRequestSchema,
  FileSubscribeResponseSchema,
  FileUpdateSchema,
} from "./messages.js";

describe("file observation messages", () => {
  test("parses subscription and version update messages", () => {
    expect(
      FileSubscribeRequestSchema.assert({
        type: "fs.file.subscribe.request",
        cwd: "/workspace",
        path: "file.ts",
        subscriptionId: "subscription-1",
        requestId: "request-1",
      }).subscriptionId,
    ).toBe("subscription-1");
    expect(
      FileSubscribeResponseSchema.assert({
        type: "fs.file.subscribe.response",
        payload: {
          subscriptionId: "subscription-1",
          initial: {
            status: "ready",
            kind: "text",
            mimeType: "text/plain",
            cwd: "/workspace",
            path: "file.ts",
            size: 12,
            modifiedAt: "2026-07-18T00:00:00.000Z",
          },
          requestId: "request-1",
        },
      }).payload.initial.status,
    ).toBe("ready");
    expect(
      FileUpdateSchema.assert({
        type: "fs.file.update",
        payload: {
          subscriptionId: "subscription-1",
          version: { status: "missing", cwd: "/workspace", path: "file.ts" },
        },
      }).payload.version.status,
    ).toBe("missing");
  });
});
