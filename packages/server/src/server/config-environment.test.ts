import { expect, test } from "bun:test";
import { daemonLaunchEnvironment } from "./config-environment.js";

test("daemon launches disable the Happy Eyeballs delay unless the caller set one", () => {
  expect(
    daemonLaunchEnvironment({ env: {}, home: "/home", mode: "managed" })
      .BUN_CONFIG_CONNECT_ATTEMPT_DELAY_MS,
  ).toBe("0");
  expect(
    daemonLaunchEnvironment({
      env: { BUN_CONFIG_CONNECT_ATTEMPT_DELAY_MS: "25" },
      home: "/home",
      mode: "deployment",
    }).BUN_CONFIG_CONNECT_ATTEMPT_DELAY_MS,
  ).toBe("25");
});
