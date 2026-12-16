import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createLogger } from "../logger.js";
import { describe, expect, test } from "bun:test";

import { PRIVATE_FILE_MODE } from "../private-files.js";
import { createPushNotifications } from "./index.js";
import { PushTokenStore } from "./token-store.js";

const MODE_MASK = 0o777;
const PERMISSIVE_FILE_MODE = 0o644;

function modeOf(filePath: string): number {
  return statSync(filePath).mode & MODE_MASK;
}

describe("PushTokenStore file permissions", () => {
  test("persists push tokens with private permissions", () => {
    const home = mkdtempSync(path.join(tmpdir(), "hoorse-push-tokens-"));
    const tokenPath = path.join(home, "push-tokens.json");
    try {
      const pushNotifications = createPushNotifications({
        logger: createLogger({ level: "silent" }),
        filePath: tokenPath,
      });

      pushNotifications.renew("ExponentPushToken[test]");

      expect(modeOf(tokenPath)).toBe(PRIVATE_FILE_MODE);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("repairs existing push token file permissions when loading", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "hoorse-push-tokens-"));
    const tokenPath = path.join(home, "push-tokens.json");
    try {
      writeFileSync(
        tokenPath,
        JSON.stringify({
          subscriptions: [
            { token: "ExponentPushToken[test]", expiresAt: "2099-01-01T00:00:00.000Z" },
          ],
        }),
      );
      chmodSync(tokenPath, PERMISSIVE_FILE_MODE);

      const deliveries: string[][] = [];
      const pushNotifications = createPushNotifications({
        logger: createLogger({ level: "silent" }),
        filePath: tokenPath,
        deliver: async (tokens) => {
          deliveries.push(tokens);
        },
      });
      await pushNotifications.send({ title: "Agent finished", body: "Done" });

      expect(deliveries).toEqual([["ExponentPushToken[test]"]]);
      expect(modeOf(tokenPath)).toBe(PRIVATE_FILE_MODE);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("PushTokenStore persistence", () => {
  test("does not apply a revocation until the updated subscriptions are durable", () => {
    let rejectWrites = false;
    let persisted = "";
    const store = new PushTokenStore(
      createLogger({ level: "silent" }),
      path.join(tmpdir(), `missing-push-token-store-${process.pid}`, "push-tokens.json"),
      () => Date.parse("2026-08-10T00:00:00.000Z"),
      48 * 60 * 60 * 1000,
      (_filePath, payload) => {
        if (rejectWrites) throw new Error("disk full");
        persisted = String(payload);
      },
    );

    store.renewToken("ExponentPushToken[test]");
    rejectWrites = true;

    expect(() => store.revokeToken("ExponentPushToken[test]")).toThrow("disk full");
    expect(store.getActiveTokens()).toEqual(["ExponentPushToken[test]"]);
    expect(JSON.parse(persisted)).toEqual({
      subscriptions: [
        {
          token: "ExponentPushToken[test]",
          expiresAt: "2026-08-12T00:00:00.000Z",
        },
      ],
    });

    rejectWrites = false;
    store.revokeToken("ExponentPushToken[test]");
    expect(store.getActiveTokens()).toEqual([]);
    expect(JSON.parse(persisted)).toEqual({ subscriptions: [] });
  });
});

describe("PushTokenStore owners", () => {
  test("keeps each token's person across restarts and lists tokens by person", () => {
    const home = mkdtempSync(path.join(tmpdir(), "hoorse-push-owners-"));
    const tokenPath = path.join(home, "push-tokens.json");
    try {
      const store = new PushTokenStore(
        createLogger({ level: "silent" }),
        tokenPath,
        () => 1_000,
        60_000,
      );
      store.renewToken("ExponentPushToken[sam]", "sam");
      store.renewToken("ExponentPushToken[owner]");
      // A token that changes hands takes its new person at once.
      store.renewToken("ExponentPushToken[moved]", "alex");
      store.renewToken("ExponentPushToken[moved]", "sam");
      const reloaded = new PushTokenStore(
        createLogger({ level: "silent" }),
        tokenPath,
        () => 2_000,
        60_000,
      );
      expect(reloaded.getActiveTokens().sort()).toEqual([
        "ExponentPushToken[moved]",
        "ExponentPushToken[owner]",
        "ExponentPushToken[sam]",
      ]);
      expect(reloaded.getActiveTokens((principal) => principal === "sam").sort()).toEqual([
        "ExponentPushToken[moved]",
        "ExponentPushToken[sam]",
      ]);
      expect(reloaded.getActiveTokens((principal) => principal === "alex")).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
