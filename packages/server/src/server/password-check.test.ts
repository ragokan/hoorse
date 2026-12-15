import { describe, expect, test } from "bun:test";

import { hashDaemonPassword, isBearerTokenValidAsync } from "./auth.js";
import {
  createPasswordCheck,
  type PasswordCheckClock,
  type PasswordCheckOutcome,
} from "./password-check.js";

interface ManualClock extends PasswordCheckClock {
  sleeps: number[];
  advance(ms: number): void;
}

/** Time moves only when a test advances it; a sleep ends once the clock passes its deadline. */
function createManualClock(): ManualClock {
  let now = 0;
  const sleepers: Array<{ until: number; wake: () => void }> = [];
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => now,
    sleep(ms) {
      sleeps.push(ms);
      return new Promise((resolve) => sleepers.push({ until: now + ms, wake: resolve }));
    },
    advance(ms) {
      now += ms;
      for (const sleeper of sleepers.filter(({ until }) => until <= now)) {
        sleepers.splice(sleepers.indexOf(sleeper), 1);
        sleeper.wake();
      }
    },
  };
}

interface HeldVerifier {
  verify: (password: string) => Promise<boolean>;
  calls: string[];
  running: () => number;
  maxRunning: () => number;
  /** Ends the oldest running check with whether its password is `correct`. */
  finishNext: () => Promise<void>;
}

function createHeldVerifier(correct: string): HeldVerifier {
  const calls: string[] = [];
  const held: Array<{ password: string; finish: (ok: boolean) => void }> = [];
  let maxRunning = 0;
  return {
    calls,
    running: () => held.length,
    maxRunning: () => maxRunning,
    verify(password) {
      calls.push(password);
      return new Promise((resolve) => {
        held.push({ password, finish: resolve });
        maxRunning = Math.max(maxRunning, held.length);
      });
    },
    async finishNext() {
      const next = held.shift();
      if (!next) throw new Error("no password check is running");
      next.finish(next.password === correct);
      await settle();
    },
  };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
}

function track(outcome: Promise<PasswordCheckOutcome>): { value: PasswordCheckOutcome | null } {
  const result: { value: PasswordCheckOutcome | null } = { value: null };
  void outcome.then((value) => (result.value = value));
  return result;
}

describe("daemon password check", () => {
  test("recognizes an accepted password again without bcrypt", async () => {
    const hash = hashDaemonPassword("correct-password");
    const calls: string[] = [];
    const check = createPasswordCheck({
      verify: (password) => {
        calls.push(password);
        return isBearerTokenValidAsync({ password: hash, token: password });
      },
      clock: createManualClock(),
    });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(await check.check({ password: "correct-password", peer: "10.0.0.2" })).toBe(
        "accepted",
      );
    }
    expect(await check.check({ password: "correct-password", peer: "10.0.0.3" })).toBe("accepted");
    expect(await check.check({ password: "wrong-password", peer: "10.0.0.4" })).toBe("rejected");
    expect(calls).toEqual(["correct-password", "wrong-password"]);
  }, 20_000);

  test("runs at most two bcrypt checks at once", async () => {
    const verifier = createHeldVerifier("correct-password");
    const check = createPasswordCheck({ verify: verifier.verify, clock: createManualClock() });
    const outcomes = Array.from({ length: 6 }, (_, index) =>
      track(check.check({ password: `guess-${index}`, peer: `10.0.0.${index + 1}` })),
    );
    await settle();
    expect(verifier.running()).toBe(2);

    for (let finished = 0; finished < 6; finished += 1) await verifier.finishNext();
    expect(verifier.maxRunning()).toBe(2);
    expect(verifier.calls).toEqual([
      "guess-0",
      "guess-1",
      "guess-2",
      "guess-3",
      "guess-4",
      "guess-5",
    ]);
    expect(outcomes.map(({ value }) => value)).toEqual(Array.from({ length: 6 }, () => "rejected"));
  });

  test("backs a peer off after each failure, doubling up to 30 seconds", async () => {
    const clock = createManualClock();
    const verifier = createHeldVerifier("correct-password");
    const check = createPasswordCheck({ verify: verifier.verify, clock });

    const delays: number[] = [];
    for (let attempt = 0; attempt < 7; attempt += 1) {
      const outcome = track(check.check({ password: `guess-${attempt}`, peer: "10.0.0.9" }));
      await settle();
      const sleptBefore = clock.sleeps.length;
      delays.push(sleptBefore === 0 ? 0 : clock.sleeps[sleptBefore - 1]!);
      if (verifier.running() === 0) clock.advance(clock.sleeps.at(-1)!);
      await settle();
      expect(verifier.running()).toBe(1);
      await verifier.finishNext();
      expect(outcome.value).toBe("rejected");
      clock.sleeps.length = 0;
    }
    expect(delays).toEqual([0, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000]);

    // Another peer is not slowed by this one's failures.
    const other = track(check.check({ password: "correct-password", peer: "10.0.0.10" }));
    await settle();
    expect(clock.sleeps).toEqual([]);
    await verifier.finishNext();
    expect(other.value).toBe("accepted");
  });

  test("forgets a peer's failures after 15 minutes", async () => {
    const clock = createManualClock();
    const verifier = createHeldVerifier("correct-password");
    const check = createPasswordCheck({ verify: verifier.verify, clock });

    const first = track(check.check({ password: "guess-0", peer: "10.0.0.9" }));
    await settle();
    await verifier.finishNext();
    expect(first.value).toBe("rejected");

    clock.advance(15 * 60_000 + 1);
    const later = track(check.check({ password: "guess-1", peer: "10.0.0.9" }));
    await settle();
    expect(clock.sleeps).toEqual([]);
    await verifier.finishNext();
    expect(later.value).toBe("rejected");
  });

  test("refuses a peer's fifth waiting attempt and every attempt past 64 waiting", async () => {
    const verifier = createHeldVerifier("correct-password");
    const check = createPasswordCheck({ verify: verifier.verify, clock: createManualClock() });

    const samePeer = Array.from({ length: 6 }, (_, index) =>
      track(check.check({ password: `guess-${index}`, peer: "::ffff:10.0.0.9" })),
    );
    // The IPv4-mapped form is the same peer.
    const mapped = track(check.check({ password: "guess-mapped", peer: "10.0.0.9" }));
    await settle();
    expect(samePeer.map(({ value }) => value)).toEqual([null, null, null, null, "busy", "busy"]);
    expect(mapped.value).toBe("busy");

    const others = Array.from({ length: 61 }, (_, index) =>
      track(check.check({ password: `other-${index}`, peer: `10.1.0.${index}` })),
    );
    await settle();
    expect(others.filter(({ value }) => value === "busy")).toHaveLength(1);
    expect(verifier.calls).toHaveLength(2);
  });

  test("admits a waiting attempt whose password another connection proved meanwhile", async () => {
    const verifier = createHeldVerifier("correct-password");
    const check = createPasswordCheck({ verify: verifier.verify, clock: createManualClock() });

    const outcomes = Array.from({ length: 3 }, (_, index) =>
      track(check.check({ password: "correct-password", peer: `10.0.0.${index + 1}` })),
    );
    await settle();
    await verifier.finishNext();
    await verifier.finishNext();
    expect(outcomes.map(({ value }) => value)).toEqual(["accepted", "accepted", "accepted"]);
    expect(verifier.calls).toHaveLength(2);
  });
});
