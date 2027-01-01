// A startup model probe that cc-proxy fails, or that outruns the plugin's setup. The list itself is
// in models.test.ts.
import { expect, test } from "bun:test";
import { until } from "./isolated";
import {
  catalog,
  connections,
  expectCatalog,
  integration,
  launchesWithoutProxy,
  setSavedCatalog,
  start,
  type Service,
} from "./models-fixture";

// Model probes are the launches without a routing marker, so cc-proxy sees them without --session.
async function probes(service: Service) {
  return (await service.records(".proxy")).filter((record) => !record.argv.includes("--session"))
    .length;
}

async function connectionProblems(service: Service) {
  return (await integration(service)).filter((connection) => connection.status !== undefined);
}

test("a startup probe that cc-proxy fails is left to the next start, without a connection switch", async () => {
  const service = await start();
  try {
    await expectCatalog(service);
    const before = { probes: await probes(service), connections: await connections(service) };
    await Bun.write(service.env.S1_FAIL_PROBES, "1");
    await service.restart((database) => setSavedCatalog(database, undefined));
    // OpenCode activates a Location, and with it the startup probe, on its first request.
    await until(async () => {
      await catalog(service);
      return (await Bun.file(service.env.S1_FAIL_PROBES).text()) === "0";
    });
    // A retry would fail the same way: OpenCode reports the failure on the connection and nothing probes again.
    await until(async () => (await connectionProblems(service)).length > 0);
    expect(await catalog(service)).toEqual([]);
    expect({ probes: await probes(service), connections: await connections(service) }).toEqual({
      probes: before.probes + 1,
      connections: before.connections,
    });
    await service.restart();
    await expectCatalog(service);
    expect(await launchesWithoutProxy(service)).toBe(0);
  } finally {
    await service.cleanup();
  }
}, 180_000);

test("a startup probe that outran setup's ccProxyPath with no saved list probes again through cc-proxy", async () => {
  // The launcher gives up before the slowed setup publishes ccProxyPath.
  const service = await start({
    OPENCODE_IMPROVED_CC_PROXY_WAIT_MS: "300",
    S1_SETUP_DELAY_MS: "2000",
  });
  try {
    await expectCatalog(service);
    await service.restart((database) => setSavedCatalog(database, undefined));
    await expectCatalog(service);
    // The one launch that missed the path fell back to `cc-proxy` by name: the PATH shadow.
    expect(await launchesWithoutProxy(service)).toBe(1);
    // With a saved list the same miss is left to the next start, so no switch hides the models.
    const before = await connections(service);
    await service.restart();
    await expectCatalog(service);
    await until(async () => (await launchesWithoutProxy(service)) === 2);
    await expectCatalog(service);
    expect(await connections(service)).toEqual(before);
  } finally {
    await service.cleanup();
  }
}, 180_000);
