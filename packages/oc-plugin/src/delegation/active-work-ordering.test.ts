import { expect, test } from "bun:test";
import { makeClient } from "../runtime/own-service";
import { activeWork, working } from "./active-work";

/**
 * `session.active` and the job list are two reads of two things that change on their own. A session
 * is working when it executes (A) or owns a running job (J), and it hands that work over in two
 * ways, each without ever being idle:
 *
 *   start of a job:   executing -> executing and job -> job only   (A true first, then J, A ends)
 *   end of a job:     job only -> job and the wake -> the wake only (J true first, then A, J ends)
 *
 * A read that happens to precede the handoff on one variable and follow it on the other sees both
 * false. These tests hold every read at a barrier and move the world between responses, for every
 * alignment of the handoff with the reads, in every order the implementation may answer them.
 */
interface World {
  A: boolean;
  J: boolean;
}
const startOfJob: World[] = [
  { A: true, J: false },
  { A: true, J: true },
  { A: false, J: true },
];
const endOfJob: World[] = [
  { A: false, J: true },
  { A: true, J: true },
  { A: true, J: false },
];

type Kind = "active" | "jobs";
type Order = "first-requested" | "last-requested";

async function run(handoff: World[], steps: [number, number], order: Order) {
  const pending: { kind: Kind; resolve: (world: World) => void }[] = [];
  const answered: Kind[] = [];
  const client = makeClient({ url: "http://fixture.invalid" });
  client.session.active = () =>
    new Promise((resolve) =>
      pending.push({
        kind: "active",
        resolve: (world) => resolve(world.A ? { s: { type: "running" } } : {}),
      }),
    );
  client.experimental.job.list = () =>
    new Promise((resolve) =>
      pending.push({
        kind: "jobs",
        resolve: (world) =>
          resolve(
            world.J
              ? [
                  {
                    kind: "shell",
                    id: "job",
                    sessionID: "s",
                    status: "running",
                    time: { started: 1 },
                    shellID: "shell",
                    command: "true",
                  },
                ]
              : [],
          ),
      }),
    );
  const reading = activeWork(client);
  const progress = { finished: false };
  const done = reading.then(
    () => (progress.finished = true),
    () => (progress.finished = true),
  );
  let state = 0;
  for (let guard = 0; guard < 50 && !progress.finished; guard++) {
    // Let the implementation reach its next read: it either asks again or is done.
    await Promise.race([done, Bun.sleep(0)]);
    if (pending.length === 0) continue;
    const response = answered.length;
    if (response >= steps[0] && state < 1) state = 1;
    if (response >= steps[1] && state < 2) state = 2;
    const next = pending.splice(order === "first-requested" ? 0 : pending.length - 1, 1)[0];
    answered.push(next.kind);
    next.resolve(handoff[state]);
  }
  return await reading;
}

/** Every alignment of the two steps of a handoff with up to three reads, and then after them. */
const alignments: [number, number][] = [];
for (let first = 0; first <= 3; first++)
  for (let second = first; second <= 3; second++) alignments.push([first, second]);

/** The read orders a caller of `activeWork` could be answered in. */
const orders: Order[] = ["first-requested", "last-requested"];

test.each(orders)(
  "a session handing its execution over to a job is never read as idle (%s)",
  async (order) => {
    for (const steps of alignments) {
      expect(working(await run(startOfJob, steps, order), "s")).toBe(true);
    }
  },
);

test.each(orders)(
  "a session handing a finished job over to its wake is never read as idle (%s)",
  async (order) => {
    for (const steps of alignments) {
      expect(working(await run(endOfJob, steps, order), "s")).toBe(true);
    }
  },
);
