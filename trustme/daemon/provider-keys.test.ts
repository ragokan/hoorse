// Household members may set a provider's key but never read one back. OpenCode answers with
// provider settings and credential values only on `/api/provider`, `/api/config`, `/api/model` (each model
// carries its provider's settings) and its auth and credential routes; the bridge forwards nothing outside its
// allowlist, so none of those may be on it.
import { expect, test } from "bun:test";
import { openCodeRoutes } from "../../packages/protocol/src/opencode-routes";

function bearsKeys(path: string): boolean {
  // The shells OpenCode can run, nothing from the config's providers.
  if (path === "/api/config/shell") return false;
  return /^\/api\/(provider|config|model|auth|credential)(\/|$)/.test(path);
}

test("no route the bridge forwards answers with provider keys", () => {
  expect(bearsKeys("/api/provider")).toBe(true);
  expect(bearsKeys("/api/config")).toBe(true);
  expect(bearsKeys("/api/model")).toBe(true);
  expect(bearsKeys("/api/session/{sessionID}/model")).toBe(false);
  const keyBearing = openCodeRoutes
    .filter((route) => bearsKeys(route.path))
    .map((route) => `${route.method} ${route.path}`);
  expect(keyBearing).toEqual([]);
});
