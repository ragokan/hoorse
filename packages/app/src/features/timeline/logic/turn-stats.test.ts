import { describe, expect, test } from "nsh/test";
import type { MessageInfo } from "../../../core/index";
import { deriveTurnStats, TurnStatsAverage } from "./turn-stats";

const user = (created: number) => ({ id: "u", type: "user", text: "go", time: { created } }) as unknown as MessageInfo;
const idle = (created: number) => ({ id: "i", type: "idle", outcome: "succeeded", time: { created } }) as unknown as MessageInfo;
function step(id: string, time: Record<string, number>, tokens: [number, number, number, number, number], cost?: number, variant?: string): MessageInfo {
  const [input, output, reasoning, read, write] = tokens;
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { providerID: "p", id: "m", ...(variant ? { variant } : {}) },
    // Reasoning that streamed as text; a test for hidden reasoning replaces the content.
    content: reasoning > 0 ? [{ type: "reasoning", text: "r".repeat(reasoning * 3) }] : [],
    tokens: { input, output, reasoning, cache: { read, write } },
    ...(cost === undefined ? {} : { cost }),
    time,
    finish: "stop",
  } as unknown as MessageInfo;
}
const round = (value: number | undefined) => (value === undefined ? value : Math.round(value * 1000) / 1000);

describe("deriveTurnStats", () => {
  test("a finished turn: tokens, cache rate, speed over the streamed time, duration from the prompt, time to first token, cost", () => {
    const messages = [
      user(1000),
      step("a1", { created: 1100, firstToken: 1500, streamed: 3500, completed: 3600 }, [100, 40, 10, 300, 100], 0.02),
      idle(4000),
    ];
    const stats = deriveTurnStats(messages, 1000, 4000);
    expect([stats.complete, stats.timing, stats.steps, stats.models]).toEqual([true, "generation", 1, ["p/m"]]);
    expect(stats.values).toEqual({
      input: 100,
      output: 40,
      reasoning: 10,
      cacheRead: 300,
      cacheWrite: 100,
      total: 550,
      cacheRate: 0.6,
      speed: 25,
      duration: 2.6,
      firstToken: 0.4,
      cost: 0.02,
    });
  });

  test("steps add up: tokens over the summed streamed time, duration to the last step, every model named with its variant", () => {
    const messages = [
      user(1000),
      step("a1", { created: 1100, firstToken: 1500, streamed: 3500, completed: 3600 }, [100, 40, 10, 300, 100], 0.02, "high"),
      step("a2", { created: 3700, firstToken: 3800, streamed: 4800, completed: 4900 }, [10, 20, 0, 0, 0], 0.01),
      idle(5000),
    ];
    const stats = deriveTurnStats(messages, 1000, 5000);
    expect(stats.models).toEqual(["p/m · high", "p/m"]);
    expect(round(stats.values.speed)).toBe(round(70 / 3));
    expect([stats.values.duration, stats.values.firstToken, round(stats.values.cost), stats.values.output]).toEqual([3.9, 0.4, 0.03, 60]);
  });

  test("a turn still running has its tokens and no speed or duration; all-zero placeholders are not usage", () => {
    const running = deriveTurnStats([user(1000), step("a1", { created: 1100, firstToken: 1500 }, [100, 40, 10, 0, 0])], 1000);
    expect(running.complete).toBe(false);
    expect([running.values.output, running.values.total, running.values.speed, running.values.duration]).toEqual([40, 150, undefined, undefined]);
    // Every step done but the execution not ended yet (no idle): still the running turn.
    const unended = deriveTurnStats([user(1000), step("a1", { created: 1100, firstToken: 1500, streamed: 3500, completed: 3600 }, [100, 40, 10, 0, 0])], 1000);
    expect([unended.complete, unended.values.speed, unended.values.duration]).toEqual([false, undefined, undefined]);
    const placeholder = deriveTurnStats([user(1000), step("a1", { created: 1100 }, [0, 0, 0, 0, 0])], 1000);
    expect(placeholder.values).toEqual({});
  });

  test("without a first-token time the speed is measured from the step's start, and the turn is marked elapsed", () => {
    const stats = deriveTurnStats([user(1000), step("a1", { created: 1100, streamed: 2100, completed: 2200 }, [5, 10, 0, 0, 0])], 1000, 2500);
    expect([stats.timing, stats.values.speed, stats.values.firstToken]).toEqual(["elapsed", 10, undefined]);
  });

  test("reasoning the provider did not stream as text, or tokens that arrived faster than a provider decodes, are measured from the request, not the first token", () => {
    const hidden = { ...step("a1", { created: 1100, firstToken: 1500, streamed: 3500, completed: 3600 }, [100, 40, 10, 0, 0]), content: [] } as unknown as MessageInfo;
    expect(round(deriveTurnStats([user(1000), hidden, idle(4000)], 1000, 4000).values.speed)).toBe(round(50 / 2.4));
    // 400 tokens in the 100 ms after the first token is a burst (over 3,000 tokens a second), not a decode rate.
    const burst = step("a1", { created: 1100, firstToken: 3400, streamed: 3500, completed: 3600 }, [100, 400, 0, 0, 0]);
    expect(round(deriveTurnStats([user(1000), burst, idle(4000)], 1000, 4000).values.speed)).toBe(round(400 / 2.4));
  });

  test("no output, or a step that never streamed, has no speed", () => {
    const silent = deriveTurnStats([user(1000), step("a1", { created: 1100, firstToken: 1200, streamed: 2200, completed: 2300 }, [5, 0, 0, 0, 0])], 1000, 2500);
    expect(silent.values.speed).toBeUndefined();
    const unstreamed = deriveTurnStats([user(1000), step("a1", { created: 1100, completed: 2300 }, [5, 10, 0, 0, 0])], 1000, 2500);
    expect(unstreamed.values.speed).toBeUndefined();
  });
});

describe("deriveTurnStats with steps that are missing something", () => {
  const done = { created: 1100, firstToken: 1200, streamed: 2200, completed: 2300 };
  const stats = (steps: MessageInfo[]) => deriveTurnStats([user(1000), ...steps], 1000, 5000);

  test("one step that never streamed leaves the turn without a speed; one not completed leaves it unfinished", () => {
    expect(stats([step("a1", done, [5, 10, 0, 0, 0]), step("a2", { created: 2400, completed: 2500 }, [5, 10, 0, 0, 0])]).values.speed).toBeUndefined();
    const open = stats([step("a1", done, [5, 10, 0, 0, 0]), step("a2", { created: 2400, firstToken: 2500, streamed: 3500 }, [5, 10, 0, 0, 0])]);
    expect([open.complete, open.values.speed, open.values.duration]).toEqual([false, undefined, undefined]);
  });

  test("a first token before its step began, or after it streamed, is no first token; one step without it makes the turn elapsed", () => {
    for (const odd of [{ created: 1100, firstToken: 1000, streamed: 2200, completed: 2300 }, { created: 1100, firstToken: 2300, streamed: 2200, completed: 2300 }]) {
      const result = stats([step("a1", odd, [5, 10, 0, 0, 0])]);
      expect([result.timing, result.values.firstToken]).toEqual(["elapsed", undefined]);
    }
    const mixed = stats([step("a1", done, [5, 10, 0, 0, 0]), step("a2", { created: 2400, streamed: 3400, completed: 3500 }, [5, 10, 0, 0, 0])]);
    expect([mixed.timing, mixed.values.firstToken]).toEqual(["elapsed", 0.1]);
  });

  test("no start time, no duration (the rest is unchanged); a step without a cost leaves the turn without one", () => {
    const noStart = deriveTurnStats([user(1000), step("a1", done, [5, 10, 0, 0, 0], 0.01)], undefined, 5000);
    expect([noStart.values.duration, noStart.values.speed, noStart.values.cost]).toEqual([undefined, 10, 0.01]);
    const partial = stats([step("a1", done, [5, 10, 0, 0, 0], 0.01), step("a2", { ...done, created: 2400, firstToken: 2500, streamed: 3500, completed: 3600 }, [5, 10, 0, 0, 0])]);
    expect(partial.values.cost).toBeUndefined();
  });

  test("a model used by several steps is named once", () => {
    const result = stats([step("a1", done, [5, 10, 0, 0, 0]), step("a2", { ...done, created: 2400, firstToken: 2500, streamed: 3500, completed: 3600 }, [5, 10, 0, 0, 0])]);
    expect(result.models).toEqual(["p/m"]);
  });
});

describe("TurnStatsAverage", () => {
  const turn = (speed: number, elapsed = false) => ({
    values: { speed, output: speed * 2 },
    complete: true,
    timing: elapsed ? ("elapsed" as const) : ("generation" as const),
    models: [],
    steps: 1,
  });

  test("averages each stat over the turns that have it; an unfinished turn counts for nothing; remove undoes add", () => {
    const average = new TurnStatsAverage();
    average.add(turn(10));
    average.add(turn(30, true));
    average.add({ ...turn(999), complete: false });
    average.add({ values: { output: 100 }, complete: true, timing: "generation", models: [], steps: 1 });
    const snapshot = average.snapshot();
    expect([snapshot.count, snapshot.values.speed, snapshot.samples.speed, snapshot.values.output, snapshot.samples.output, snapshot.elapsedSpeedCount]).toEqual([3, 20, 2, (20 + 60 + 100) / 3, 3, 1]);
    average.remove(turn(30, true));
    const after = average.snapshot();
    expect([after.count, after.values.speed, after.samples.speed, after.elapsedSpeedCount]).toEqual([2, 10, 1, 0]);
    average.remove(turn(10));
    average.remove({ values: { output: 100 }, complete: true, timing: "generation", models: [], steps: 1 });
    expect(average.snapshot()).toEqual({ count: 0, values: {}, samples: {}, elapsedSpeedCount: 0 });
  });
});
