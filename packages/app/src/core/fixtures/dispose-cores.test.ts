// disposeFixtureCores, the afterEach of the Core tests: it disposes every fixture Core made since
// its last call.
//   nsh test src/core/fixtures/dispose-cores.test.ts
import { expect, test } from "nsh/test";
import { createFixtureCore, disposeFixtureCores } from "./index";

test("disposes every fixture Core made since its last call", () => {
  const one = createFixtureCore({ offlineHost: false });
  const two = createFixtureCore();
  expect([one.hosts().length, two.hosts().length]).toEqual([1, 2]);
  disposeFixtureCores();
  expect([one.hosts().length, two.hosts().length]).toEqual([0, 0]);
});
