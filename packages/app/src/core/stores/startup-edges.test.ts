// Startup sync reads session edges only while something retains host.edges(): sync and
// edges.changed do nothing without a holder, and a hold reads once then re-reads per event.
import { describe, expect, test } from "nsh/test";
import { createFixtureCore, fixtureIds, fixtureTransport } from "../fixtures";
import { sleep, until } from "../fixtures/test-helpers";

describe("demand-driven session edges", () => {
  test("sync and edges.changed never read edges without a holder; a hold reads once and on change", async () => {
    const core = createFixtureCore({ offlineHost: false, streamDelayMs: 1 });
    const host = core.host("local")!;
    const fake = fixtureTransport(core);
    const edgeReads = () => fake.calls.filter((call) => call.path === "/api/rpc/opencode-improved/edges.list").length;
    try {
      await until(() => host.phase() === "ready" && !host.foldersLoading() && host.projects().length > 0, "the initial sync");
      expect(edgeReads()).toBe(0);
      fake.emit("rpc.opencode-improved.edges.changed", {});
      await sleep(20);
      expect(edgeReads()).toBe(0);

      const release = host.retainEdges();
      try {
        await until(() => edgeReads() === 1, "the retained read");
        await until(() => host.edges().edges.length === 2, "the fixture edges");
      } finally {
        release();
      }
      fake.emit("rpc.opencode-improved.edges.changed", {});
      await sleep(20);
      expect(edgeReads()).toBe(1);

      let secondRelease: (() => void) | undefined;
      try {
        // A second hold of an already-retained read does not read again.
        const releaseOne = host.retainEdges();
        await until(() => edgeReads() === 2, "the next hold to read once");
        const releaseTwo = host.retainEdges();
        secondRelease = releaseTwo;
        await sleep(20);
        expect(edgeReads()).toBe(2);

        fake.data.edges.push({ parentSessionID: fixtureIds.parent, sessionID: fixtureIds.notes, operationID: "op_extra" });
        fake.emit("rpc.opencode-improved.edges.changed", {});
        await until(() => edgeReads() === 3, "the re-read while retained");
        await until(() => host.edges().edges.length === 3, "the updated edges");

        releaseOne();
        releaseTwo();
        secondRelease = undefined;
        await sleep(20);
        expect(edgeReads()).toBe(3);
        fake.emit("rpc.opencode-improved.edges.changed", {});
        await sleep(20);
        expect(edgeReads()).toBe(3);
      } finally {
        secondRelease?.();
      }
    } finally {
      host.dispose();
      core.dispose();
    }
  });
});
