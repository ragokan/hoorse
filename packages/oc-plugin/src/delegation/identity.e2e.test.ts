import { expect, test } from "bun:test";
import { startService } from "./fixture-service.js";
import { callTool } from "./fixture-tools.js";
import { childTitled, childrenOf, modelRequests, scriptNext, settled } from "./subagent-fixture.js";

/**
 * The tools take a session ID, and a model sometimes passes something else: an ID that names no
 * session, or a child's title. Either must end in an error that says what to pass instead, quickly,
 * without reaching any session, and never as native's bare not-found or schema failure
 * ("Tool.Error", an empty message, "Schema validation failed").
 */

type Service = Awaited<ReturnType<typeof startService>>;

const UNKNOWN_ID = "ses_00000000000000000000000000";
const TITLE = "Research child";

const targets = [
  ["subagent_status", {}],
  ["subagent_wait", {}],
  ["subagent_send", { prompt: "Never delivered" }],
  ["subagent_cancel", {}],
  ["subagent_archive", {}],
  [
    "subagent",
    { agent: "worker", description: "Continue", prompt: "Never delivered", permanent: true },
  ],
] as const;

async function launchChild(service: Service, parentID: string) {
  scriptNext(service, "worker", { text: "First answer" });
  const launched = await callTool(service.client, parentID, "subagent", {
    agent: "worker",
    description: TITLE,
    prompt: "First task",
    permanent: true,
  });
  expect(launched.status).toBe("completed");
  const child = await childTitled(service, parentID, TITLE);
  await settled(service, child.id);
  await settled(service, parentID);
  return child;
}

test("an unknown session ID or a title in place of an ID is refused clearly, reaching no session", async () => {
  const service = await startService({ subagentDepth: 1 });
  try {
    const parent = await service.client.session.create({
      location: { directory: service.directory },
    });
    const child = await launchChild(service, parent.id);
    const requests = modelRequests(service, "worker");
    const history = JSON.stringify(await service.client.session.context({ sessionID: child.id }));

    for (const [sessionID, expected] of [
      [UNKNOWN_ID, `Session ${UNKNOWN_ID} was not found`],
      [TITLE, `"${TITLE}" is not a session ID`],
    ] as const)
      for (const [name, extra] of targets) {
        const started = Date.now();
        const state = await callTool(service.client, parent.id, name, { sessionID, ...extra });
        const label = `${name} with ${sessionID}`;
        expect({ label, status: state.status }).toEqual({ label, status: "error" });
        const message = state.status === "error" ? state.error.message : "";
        expect({ label, message }).toEqual({ label, message: expect.stringContaining(expected) });
        // The message tells the caller what to pass, not only what failed.
        expect(message).toContain("returned by a subagent call");
        expect(Date.now() - started).toBeLessThan(10_000);
      }

    expect((await childrenOf(service, parent.id)).map((entry) => entry.id)).toEqual([child.id]);
    expect(modelRequests(service, "worker")).toBe(requests);
    expect(JSON.stringify(await service.client.session.context({ sessionID: child.id }))).toBe(
      history,
    );
    expect(history).not.toContain("Never delivered");
  } finally {
    await service.close();
  }
}, 90_000);
