import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OwnServiceError, ownService } from "./own-service";
import { registrationFile } from "./registration-file";

test("reads the registration under XDG_STATE_HOME, treating an empty value as unset", () => {
  expect(registrationFile({ XDG_STATE_HOME: "/state" }, "/home/u")).toBe(
    "/state/opencode/service.json",
  );
  expect(registrationFile({}, "/home/u")).toBe("/home/u/.local/state/opencode/service.json");
  // OpenCode 2.4.3 registers under ~/.local/state when the variable is empty; a relative
  // "opencode/service.json" would read whatever the plugin's working directory holds.
  expect(registrationFile({ XDG_STATE_HOME: "" }, "/home/u")).toBe(
    "/home/u/.local/state/opencode/service.json",
  );
});

test("a registration that starts with a byte-order mark is read, not unavailable", async () => {
  const state = await mkdtemp(join(tmpdir(), "service-bom-"));
  const saved = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = state;
  try {
    await mkdir(join(state, "opencode"));
    const registration = { url: "http://127.0.0.1:9/", pid: process.pid + 1 };
    await Bun.write(join(state, "opencode/service.json"), "\ufeff" + JSON.stringify(registration));
    // Parsed, so it is a registration for another process rather than no registration.
    const error = await ownService().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(OwnServiceError);
    expect((error as OwnServiceError).code).toBe("service_owner_mismatch");
  } finally {
    if (saved === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = saved;
    await rm(state, { recursive: true, force: true });
  }
});
