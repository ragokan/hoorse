// A turn's token, speed, duration and cost stats, from the messages of one native execution (trigger to idle), with
// OpenCode's SessionTurn speed and duration (@opencode/util session-turn.js).
import { computed } from "nsh";
import { isForkNotice, startsExecution, type AssistantMessage, type MessageInfo, type SessionTimeline } from "../../../core/index";

const STAT_KEYS = [
  "speed",
  "cacheRate",
  "cacheRead",
  "cacheWrite",
  "input",
  "output",
  "reasoning",
  "total",
  "duration",
  "firstToken",
  "cost",
] as const;
export type StatKey = (typeof STAT_KEYS)[number];
export type StatValues = Partial<Record<StatKey, number>>;
export interface TurnStats {
  values: StatValues;
  complete: boolean;
  timing: "generation" | "elapsed";
  models: string[];
  steps: number;
}

export interface AverageStats {
  count: number;
  values: StatValues;
  samples: StatValues;
  elapsedSpeedCount: number;
}

function known(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0;
}

function firstToken(step: AssistantMessage): number | undefined {
  const time = step.time.firstToken;
  return known(time) &&
    time >= step.time.created &&
    (step.time.streamed === undefined || time <= step.time.streamed)
    ? time
    : undefined;
}

function tokenValues(steps: readonly AssistantMessage[], complete: boolean): StatValues {
  const values: StatValues = {};
  const tokens = steps.map((step) => step.tokens);
  if (
    tokens.length &&
    tokens.every(
      (token) =>
        token &&
        [token.input, token.output, token.reasoning, token.cache?.read, token.cache?.write].every(
          known,
        ),
    )
  ) {
    values.input = 0;
    values.output = 0;
    values.reasoning = 0;
    values.cacheRead = 0;
    values.cacheWrite = 0;
    for (const token of tokens) {
      values.input += token!.input!;
      values.output += token!.output!;
      values.reasoning += token!.reasoning!;
      values.cacheRead += token!.cache!.read!;
      values.cacheWrite += token!.cache!.write!;
    }
    values.total =
      values.input + values.output + values.reasoning + values.cacheRead + values.cacheWrite;
    const input = values.input + values.cacheRead + values.cacheWrite;
    if (input > 0) values.cacheRate = values.cacheRead / input;
    // Native placeholders before usage arrives contain all zeroes; they are not live usage.
    if (!complete && values.total === 0) for (const key of STAT_KEYS) delete values[key];
  }
  return values;
}

// OpenCode's SessionTurn (@opencode/util session-turn.js): a turn's speed and duration measured at one of its steps.
// Not vendored, so it lives here.
interface SessionTurnOptions {
  /** `message`'s index in `messages`. */
  index?: number;
  /** A session without idle markers: the turn starts at the nearest input. */
  legacy?: boolean;
}

/** The input that started the turn ending before `end`: the first after the previous idle (the nearest in a legacy session). */
function turnInputIndex(messages: readonly MessageInfo[], end: number, legacy: boolean): number {
  let input = -1;
  for (let index = end - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.type === "idle") return input;
    if (message.type !== "user" && message.type !== "synthetic") continue;
    if (legacy) return index;
    input = index;
  }
  return input;
}

function isLegacyTurn(messages: readonly MessageInfo[]): boolean {
  return !messages.some((message) => message.type === "idle");
}

/** `SessionTurn.duration`: milliseconds from the prompt that started the turn until `message` completed, or 0 while it runs. */
export function sessionTurnDuration(messages: readonly MessageInfo[], message: AssistantMessage, options: SessionTurnOptions = {}): number {
  if (message.time.completed === undefined) return 0;
  const index = options.index ?? messages.findIndex((item) => item.id === message.id);
  const input = messages[turnInputIndex(messages, index === -1 ? messages.length : index, options.legacy ?? isLegacyTurn(messages))];
  return Math.max(0, message.time.completed - (input?.time.created ?? message.time.created));
}

/**
 * `SessionTurn.tokensPerSecond`: output and reasoning tokens per second while the provider streamed them,
 * or undefined until every step has streamed. Each step counts from its first streamed token to the end of
 * the response body (steps from before `time.firstToken` from request dispatch); the steps are aggregated
 * before dividing, so each weighs by its provider-active time.
 */
export function sessionTurnTokensPerSecond(
  messages: readonly MessageInfo[],
  message: AssistantMessage,
  options: SessionTurnOptions = {},
): number | undefined {
  const index = options.index ?? messages.findIndex((item) => item.id === message.id);
  const end = index === -1 ? messages.length : index + 1;
  const start = turnInputIndex(messages, end, options.legacy ?? isLegacyTurn(messages));
  const steps = messages.slice(start + 1, end).filter((item): item is AssistantMessage => item.type === "assistant");
  const durations = steps.flatMap((step) =>
    step.time.streamed === undefined ? [] : [Math.max(0, step.time.streamed - (step.time.firstToken ?? step.time.created))],
  );
  if (steps.length === 0 || durations.length !== steps.length) return undefined;
  const output = steps.reduce((total, step) => total + (step.tokens?.output ?? 0) + (step.tokens?.reasoning ?? 0), 0);
  const total = durations.reduce((sum, value) => sum + value, 0);
  if (output <= 0 || total <= 0) return undefined;
  return output / (total / 1_000);
}

/** All messages in one native execution (trigger through idle); every assistant step counts, not just
 * the final text. Token accounting matches context-window/usage.ts: output and reasoning are separate,
 * and total includes cache reads/writes. Repeated context in subsequent steps is deliberately counted
 * again. Speed and duration are OpenCode's SessionTurn, measured at the execution's last step.
 */
export function deriveTurnStats(
  messages: readonly MessageInfo[],
  started?: number,
  ended?: number,
): TurnStats {
  const steps = messages.filter((message): message is AssistantMessage => message.type === "assistant");
  const complete =
    known(ended) && steps.length > 0 && steps.every((step) => known(step.time.completed));
  const values = tokenValues(steps, complete);
  const starts = steps.map(firstToken);
  const timing = starts.every(known) ? "generation" : "elapsed";
  if (complete) {
    // The execution holds no earlier idle, so OpenCode's turn starts at its first input.
    const last = steps.at(-1)!;
    const options = { index: messages.lastIndexOf(last), legacy: false };
    const speed = values.output === undefined ? undefined : sessionTurnTokensPerSecond(messages, last, options);
    if (speed !== undefined) values.speed = speed;
    if (known(started)) values.duration = sessionTurnDuration(messages, last, options) / 1000;
  }
  const first = starts.findIndex(known);
  if (first !== -1) values.firstToken = (starts[first]! - steps[first]!.time.created) / 1000;
  if (steps.length && steps.every((step) => known(step.cost)))
    values.cost = steps.reduce((total, step) => total + step.cost!, 0);
  return {
    values,
    complete,
    timing,
    steps: steps.length,
    models: [
      ...new Set(
        steps.map(
          ({ model }) =>
            `${model.providerID}/${model.id}${model.variant ? ` · ${model.variant}` : ""}`,
        ),
      ),
    ],
  };
}

/** O(number of metrics) replacement: a streaming step never re-scans completed history. */
export class TurnStatsAverage {
  private sums: StatValues = {};
  private samples: StatValues = {};
  private count = 0;
  private elapsedSpeedCount = 0;

  private update(stats: TurnStats, sign: number) {
    if (!stats.complete) return;
    this.count += sign;
    if (stats.values.speed !== undefined && stats.timing === "elapsed")
      this.elapsedSpeedCount += sign;
    for (const key of STAT_KEYS) {
      const value = stats.values[key];
      if (value === undefined) continue;
      this.sums[key] = (this.sums[key] ?? 0) + value * sign;
      this.samples[key] = (this.samples[key] ?? 0) + sign;
    }
  }
  add(stats: TurnStats) {
    this.update(stats, 1);
  }
  remove(stats: TurnStats) {
    this.update(stats, -1);
  }
  snapshot(): AverageStats {
    const values: StatValues = {};
    const samples: StatValues = {};
    for (const key of STAT_KEYS) {
      const count = this.samples[key] ?? 0;
      if (!count) continue;
      values[key] = this.sums[key]! / count;
      samples[key] = count;
    }
    return { count: this.count, values, samples, elapsedSpeedCount: this.elapsedSpeedCount };
  }
}

export interface TurnStatsSnapshot {
  turn: TurnStats | undefined;
  average: AverageStats;
  hasOlder: boolean;
  partial: boolean;
}

interface Execution {
  ids: string[];
  /** The execution's messages, its idle included. */
  messages: MessageInfo[];
  started?: number;
  ended?: number;
  partial: boolean;
  stats: TurnStats;
}

/**
 * The executions of the loaded messages and their stats (`createTurnStatsSource`), recomputed when
 * the messages change. An execution whose steps are the same message objects keeps its stats.
 */
/** Test hook: full turn-stats rebuilds (a stats input changed, not just streamed text). */
export const turnStatsWork = { rebuilds: 0 };

/** Whether a replaced message keeps every field the turn statistics read (streamed text only). */
function sameStatsInput(previous: readonly MessageInfo[], next: readonly MessageInfo[]): boolean {
  if (previous.length !== next.length) return false;
  for (let index = 0; index < next.length; index++) {
    const before = previous[index]!;
    const after = next[index]!;
    if (before === after) continue;
    if (before.type !== after.type || before.id !== after.id) return false;
    if (before.type === "assistant" && after.type === "assistant") {
      if (
        before.time !== after.time ||
        before.tokens !== after.tokens ||
        before.cost !== after.cost ||
        before.model !== after.model ||
        before.finish !== after.finish ||
        before.retry !== after.retry ||
        before.error !== after.error ||
        before.metadata !== after.metadata
      )
        return false;
    } else if (before.type === "idle" && after.type === "idle") {
      if (before.time !== after.time || before.outcome !== after.outcome || before.error !== after.error) return false;
    } else if (before.type === "synthetic" && after.type === "synthetic") {
      if (before.time !== after.time || before.metadata !== after.metadata) return false;
    } else if (before.time !== after.time) return false;
  }
  return true;
}

export function createTurnStats(timeline: SessionTimeline) {
  let previous = new Map<string, Execution>();
  let previousState: { byMessage: Map<string, Execution>; average: AverageStats } | null = null;
  let previousMessages: readonly MessageInfo[] | null = null;
  let previousSession = "";
  let previousFork: number | undefined;
  const state = computed(() => {
    const messages: readonly MessageInfo[] = timeline.messages();
    const info = timeline.info();
    const sessionID = info?.id ?? "";
    const forkedAt = info?.fork ? info.time.created : undefined;
    if (
      previousState &&
      previousMessages &&
      sessionID === previousSession &&
      forkedAt === previousFork &&
      sameStatsInput(previousMessages, messages)
    )
      return previousState;
    previousMessages = messages;
    previousSession = sessionID;
    previousFork = forkedAt;
    turnStatsWork.rebuilds++;
    const byMessage = new Map<string, Execution>();
    const executions: Execution[] = [];
    let execution: Execution | undefined;
    const begin = (started?: number) => {
      execution = { ids: [], messages: [], started, partial: started === undefined, stats: deriveTurnStats([]) };
      executions.push(execution);
    };
    for (const message of messages) {
      if (isForkNotice(message, sessionID)) continue;
      if (execution && forkedAt !== undefined && (execution.started ?? 0) < forkedAt && message.time.created >= forkedAt) execution = undefined;
      if (!execution && startsExecution(message, sessionID)) begin(message.time.created);
      if (!execution && message.type === "assistant") begin();
      if (!execution) continue;
      execution.ids.push(message.id);
      execution.messages.push(message);
      byMessage.set(message.id, execution);
      if (message.type === "idle") {
        execution.ended = message.time.created;
        execution = undefined;
      }
    }
    const average = new TurnStatsAverage();
    for (const item of executions) {
      const before = previous.get(item.ids[0] ?? "");
      const same =
        before &&
        before.started === item.started &&
        before.ended === item.ended &&
        before.partial === item.partial &&
        before.messages.length === item.messages.length &&
        before.messages.every((message, index) => message === item.messages[index]);
      item.stats = same ? before.stats : deriveTurnStats(item.messages, item.started, item.ended);
      if (item.partial) item.stats = { ...item.stats, complete: false };
      average.add(item.stats);
    }
    previous = new Map(executions.map((item) => [item.ids[0] ?? "", item]));
    previousState = { byMessage, average: average.snapshot() };
    return previousState;
  });
  return {
    /** Whether the message belongs to an execution (its footer offers stats). */
    has: (messageId: string) => state().byMessage.has(messageId),
    /** The turn's duration (input to its last step's completion, SessionTurn.duration) in milliseconds; undefined while it runs or unknown. */
    durationMs(messageId: string): number | undefined {
      const seconds = state().byMessage.get(messageId)?.stats.values.duration;
      return seconds === undefined ? undefined : Math.round(seconds * 1000);
    },
    snapshot(messageId: string): TurnStatsSnapshot {
      const execution = state().byMessage.get(messageId);
      return { turn: execution?.stats, average: state().average, hasOlder: timeline.hasOlder(), partial: execution?.partial ?? false };
    },
  };
}

export type TurnStatsSource = ReturnType<typeof createTurnStats>;
