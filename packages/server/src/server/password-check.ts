import { timingSafeEqual } from "node:crypto";
import { OpenCodeReadQueue } from "@hoorse/client/opencode/read-queue";

/** `busy`: the password was not checked because too many checks already wait. */
export type PasswordCheckOutcome = "accepted" | "rejected" | "busy";

interface PasswordCheckRequest {
  password: string;
  /** The remote address, or `local` for a Unix socket. Failures back off per peer. */
  peer: string;
}

export interface PasswordCheck {
  check(request: PasswordCheckRequest): Promise<PasswordCheckOutcome>;
}

export interface PasswordCheckClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

// A bcrypt check costs a core for a few hundred milliseconds, and an unknown peer can ask for one
// with a hundred bytes. The password is fixed for the daemon's run, so a password that passed once
// is recognized by a keyed hash without bcrypt; everything else waits for one of two checks and
// for its peer's backoff, and is refused unchecked when too many already wait.
const CONCURRENT_CHECKS = 2;
const WAITING_PER_PEER = 4;
const WAITING_TOTAL = 64;
const FIRST_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
const FORGET_FAILURES_MS = 15 * 60_000;
const TRACKED_PEERS = 1_024;

interface PeerState {
  failures: number;
  lastFailureAt: number;
  waiting: number;
  /** Settles when the peer's latest attempt finishes; a peer's attempts run one at a time. */
  turn: Promise<void>;
}

const realClock: PasswordCheckClock = {
  now: () => performance.now(),
  // A waiting guess must not hold a stopping daemon open.
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()),
};

export function createPasswordCheck(options: {
  verify: (password: string) => Promise<boolean>;
  clock?: PasswordCheckClock;
}): PasswordCheck {
  const { verify } = options;
  const clock = options.clock ?? realClock;
  const key = crypto.getRandomValues(new Uint8Array(32));
  const peers = new Map<string, PeerState>();
  // The queue's waiters are bounded by WAITING_TOTAL; a check is never cancelled in the queue.
  const checkLimit = new OpenCodeReadQueue(CONCURRENT_CHECKS, Number.POSITIVE_INFINITY);
  const never = new AbortController().signal;
  let accepted: Buffer | null = null;
  let waitingTotal = 0;

  function digest(password: string): Buffer {
    return new Bun.CryptoHasher("sha256", key).update(password).digest();
  }

  function isAccepted(passwordDigest: Buffer): boolean {
    return accepted !== null && timingSafeEqual(accepted, passwordDigest);
  }

  function peerState(peer: string): PeerState {
    const existing = peers.get(peer);
    if (existing) {
      if (existing.waiting === 0 && clock.now() - existing.lastFailureAt > FORGET_FAILURES_MS)
        existing.failures = 0;
      return existing;
    }
    if (peers.size >= TRACKED_PEERS) {
      for (const [tracked, state] of peers) {
        if (state.waiting === 0) peers.delete(tracked);
        if (peers.size < TRACKED_PEERS) break;
      }
    }
    const state: PeerState = { failures: 0, lastFailureAt: 0, waiting: 0, turn: Promise.resolve() };
    peers.set(peer, state);
    return state;
  }

  function backoffMs(state: PeerState): number {
    if (state.failures === 0) return 0;
    const delay = Math.min(FIRST_BACKOFF_MS * 2 ** (state.failures - 1), MAX_BACKOFF_MS);
    return Math.max(0, state.lastFailureAt + delay - clock.now());
  }

  async function checkInTurn(
    password: string,
    passwordDigest: Buffer,
    state: PeerState,
  ): Promise<PasswordCheckOutcome> {
    const delay = backoffMs(state);
    if (delay > 0) await clock.sleep(delay);
    // Another connection may have proven this password while this one waited.
    const valid = await checkLimit.run(never, async () => {
      if (isAccepted(passwordDigest)) return true;
      // Recorded before the slot passes on, so the next waiter sees it.
      const verified = await verify(password);
      if (verified) accepted = passwordDigest;
      return verified;
    });
    if (valid) {
      state.failures = 0;
      return "accepted";
    }
    state.failures += 1;
    state.lastFailureAt = clock.now();
    return "rejected";
  }

  async function check({ password, peer }: PasswordCheckRequest): Promise<PasswordCheckOutcome> {
    const passwordDigest = digest(password);
    if (isAccepted(passwordDigest)) return "accepted";
    const state = peerState(peer.toLowerCase().replace(/^::ffff:/, ""));
    if (waitingTotal >= WAITING_TOTAL || state.waiting >= WAITING_PER_PEER) return "busy";

    state.waiting += 1;
    waitingTotal += 1;
    const previousTurn = state.turn;
    let finishTurn!: () => void;
    state.turn = new Promise((resolve) => (finishTurn = resolve));
    try {
      await previousTurn;
      return await checkInTurn(password, passwordDigest, state);
    } finally {
      state.waiting -= 1;
      waitingTotal -= 1;
      finishTurn();
    }
  }

  return { check };
}
