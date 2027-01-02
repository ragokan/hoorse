import { expect, test } from "bun:test";
import { startService, type Fixture } from "./fixture-service.js";
import { record } from "./fixture-rpc.js";
import { callTool, scriptedCall } from "./fixture-tools.js";
import {
  activeIDs,
  archiveTree,
  archivedAt,
  childTitled,
  expectIdleWithJob,
  holdingJob,
  inspect,
  modelRequests,
  rootSession,
  runningJobs,
  scriptNext,
  settled,
} from "./subagent-fixture.js";
import { eventually } from "../../test-utils/fixtures";

/**
 * A child that started a background job and ended its turn is idle to `session.active`: native
 * wakes it only when the job finishes. Reading that map alone, archive inspection would offer such
 * a child as finished while its job is still working.
 */

/** Script the worker's first turn to start `job` and end its turn, then answer once. */
function startsJob(service: Fixture, job: ReturnType<typeof holdingJob>) {
  scriptNext(service, "worker", { toolCalls: [scriptedCall("shell", job.args)] });
  service.worker[modelRequests(service, "worker") + 1] = { text: "Child finished" };
}

test("archive inspection lists a child that only waits for a job as running", async () => {
  const service = await startService({ subagentDepth: 1 });
  try {
    const parent = await rootSession(service);
    const job = holdingJob(service, "inspect");
    startsJob(service, job);
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Inspected job holder",
      prompt: "Start the job",
    });
    const child = await childTitled(service, parent.id, "Inspected job holder");
    await settled(service, child.id);
    await settled(service, parent.id);
    await expectIdleWithJob(service, child.id);
    const inspected = async () => {
      const result = await inspect(service, child.id);
      const sessions = record(result.inspection).sessions;
      if (!Array.isArray(sessions)) throw new Error("Expected inspected sessions");
      return sessions.map(record).find((item) => record(item.session).id === child.id)?.running;
    };
    expect(await inspected()).toBe(true);

    await job.release();
    await eventually(async () => expect(await inspected()).toBe(false), 20_000);
  } finally {
    await service.close();
  }
}, 60_000);

test("a manual archive cancels the tree's background jobs, so none wakes an archived chat", async () => {
  const service = await startService({ subagentDepth: 1 });
  try {
    const parent = await rootSession(service);
    const parentJob = holdingJob(service, "archived-parent");
    await callTool(service.client, parent.id, "shell", parentJob.args);
    const childJob = holdingJob(service, "archived-child");
    startsJob(service, childJob);
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Archived job holder",
      prompt: "Start the job",
    });
    const child = await childTitled(service, parent.id, "Archived job holder");
    await settled(service, child.id);
    await settled(service, parent.id);
    // The parent's own shell, and the child's report, which OpenCode holds until the child's shell ends.
    expect(await runningJobs(service, parent.id)).toHaveLength(2);
    expect(await runningJobs(service, child.id)).toHaveLength(1);

    const requests = service.model.requests.length;
    await expect(archiveTree(service, parent.id)).resolves.toMatchObject({ status: "archived" });
    expect(await runningJobs(service, parent.id)).toEqual([]);
    expect(await runningJobs(service, child.id)).toEqual([]);

    // A job left running would end now and start a turn in its archived session. Cancelling one
    // wakes the session too, so the archive itself must not reach the model either.
    await parentJob.release();
    await childJob.release();
    await Bun.sleep(2_000);
    expect(service.model.requests).toHaveLength(requests);
    expect(await activeIDs(service)).toEqual([]);
    expect(await archivedAt(service, parent.id)).toBeNumber();
    expect(await archivedAt(service, child.id)).toBeNumber();
  } finally {
    await service.close();
  }
}, 60_000);
