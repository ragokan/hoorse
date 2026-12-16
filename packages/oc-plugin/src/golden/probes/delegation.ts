import {
  hasPendingPoolAdmission,
  hasPoolRecovery,
  loadChain,
} from "../../accounts/claude/auto-resume";
import { boundedAttention, pendingAttention } from "../../delegation/attention-wire";
import { overflowID, overflowRecord } from "../../delegation/attention-overflow";
import { currentRetry, sweepRetry as readSweepRetry } from "../../delegation/cleanup";
import { observedQuestionTarget, recordQuestionTargets } from "../../delegation/question-targets";
import { mutations, roots, values, type Sweep } from "cc-proxy/testing/golden";
import { outcome, storage, type Probe } from "../probe";

const NOW = 1_800_000_000_000;
const notice = {
  kind: "question",
  hostID: "host_1",
  sessionID: "ses_1",
  requestID: "que_1",
  title: "Pick one",
  action: "answer",
  message: "Which?",
  resources: ["a", "b"],
  sessionTitle: "Work",
  humanOnly: false,
  detailsTruncated: false,
  fields: [
    {
      key: "choice",
      type: "select",
      title: "Choice",
      description: "Pick",
      required: true,
      custom: false,
      options: [
        { value: "a", label: "A", description: "first" },
        { value: "b", label: "B" },
      ],
    },
  ],
};
const permission = {
  kind: "permission",
  hostID: "h",
  sessionID: "s",
  requestID: "per_1",
  title: "Run",
};
const proof = [
  { hostID: "host_1", sessionID: "ses_1" },
  { hostID: "h", sessionID: "s" },
];
const targets = {
  generation: 4,
  targets: [
    { formID: "que_1", hostID: "h", sessionID: "s" },
    { formID: "que_2", hostID: "h2", sessionID: "s2", ambiguous: true, route: [] },
  ],
};
const pointer = { scheduleID: "aut_1", inputID: "in_1", busyAt: NOW, wakeID: "w" };
const chain = { generation: "g1", attempts: 2, lastInputID: "in_1", lastBusyAt: NOW };
const long = (n: number) => "x".repeat(n);
const overflow = {
  parentSessionID: "ses_parent",
  destinationHostID: "host_1",
  sessionID: "ses_root",
  episode: 1,
  noticeID: overflowID("ses_parent", "host_1", "ses_root", 1),
  status: "pending",
  resume: true,
  blocked: { kind: "question", hostID: "h", sessionID: "s", requestID: "que_1" },
};
const sweepRetry = {
  attempts: 2,
  failures: 3,
  after: NOW,
  stage: "catalog",
  reason: "service_unavailable",
  problemDeferred: true,
};
const cleanupRetry = { operationID: "op_1", attempts: 2, after: NOW };
/** Key order is not part of a stored row's meaning. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
  return Object.fromEntries(entries.map(([key, item]) => [key, sorted(item)]));
}
/** Identity fields get every value; display text only echoes what it is given. */
const identity =
  /^\[\d+\]\.(kind|hostID|sessionID|requestID)$|fields\[\d+\]\.(key|type)$|options\[\d+\]\.value$/;
const display = /\.(title|message|resources|sessionTitle|description|label)$|resources\[\d+\]$/;
function sweepNotice(path: string): Sweep {
  if (identity.test(path)) return "full";
  return display.test(path) ? "none" : "types";
}

export const delegationProbes: Record<string, Probe> = {
  "attention.pending": {
    cases: () => [
      ...mutations("notice", [notice, permission], 6, sweepNotice),
      ...roots,
      ...values("long", [notice], [0, "title"], [long(201), "😀".repeat(101)]),
      ...values("long", [notice], [0, "message"], [long(1025)]),
      ...values("long", [notice], [0, "resources"], [Array(9).fill("r"), [long(513)], ["a", 1]]),
      ...values("long", [notice], [0, "hostID"], [long(128), long(129)]),
      ...values("long", [notice], [0, "fields", 0, "key"], [long(129)]),
      ...values("long", [notice], [0, "fields", 0, "type"], [long(33)]),
      ...values(
        "long",
        [notice],
        [0, "fields", 0, "options"],
        [
          Array.from({ length: 25 }, (_, i) => ({ value: `v${i}`, label: "L" })),
          [{ value: long(257), label: "x" }],
          [{ value: "v", label: long(300), description: long(600) }],
          Array.from({ length: 24 }, (_, i) => ({
            value: `v${i}`,
            label: long(250),
            description: long(500),
          })),
        ],
      ),
      [
        "many fields",
        [
          {
            ...notice,
            fields: Array.from({ length: 17 }, (_, i) => ({ key: `k${i}`, type: "text" })),
          },
        ],
      ],
      [
        "many notices",
        Array.from({ length: 130 }, (_, i) => ({ ...permission, requestID: `p${i}` })),
      ],
    ],
    run: (value) => pendingAttention(value),
  },
  "attention.bounded": {
    cases: () => [
      ...mutations("proof", proof).map(([label, p]): [string, unknown] => [
        label,
        { value: [notice, permission], proof: p },
      ]),
      ...mutations("value", [notice, permission], 4, sweepNotice).map(
        ([label, v]): [string, unknown] => [label, { value: v, proof }],
      ),
      [
        "many notices",
        {
          value: Array.from({ length: 130 }, (_, i) => ({ ...permission, requestID: `p${i}` })),
          proof,
        },
      ],
      ["root", { value: undefined, proof: undefined }],
    ],
    run: (input) => {
      const { value, proof: owners } = input as { value: unknown; proof: unknown };
      return boundedAttention(value, owners);
    },
  },
  "overflow.record": {
    cases: () => [
      ...mutations("overflow", overflow),
      ...roots,
      ...values("overflow", overflow, ["episode"], [2, 0, 2 ** 53, 2 ** 53 + 2]),
      ...values("overflow", overflow, ["status"], ["admitted", "resolved", "cancelled", "other"]),
      ...values("overflow", overflow, ["parentSessionID"], ["ses_other"]),
      ...values("overflow", overflow, ["blocked"], [null, [], { kind: "permission" }]),
      ...values("overflow", overflow, ["blocked", "hostID"], [long(128), long(129)]),
      ...values("overflow", overflow, ["blocked", "kind"], ["permission", "form"]),
      ["array record", Object.assign([], overflow)],
    ],
    run: (value) => sorted(overflowRecord(value, "ses_parent", "host_1", "ses_root")),
  },
  "cleanup.sweepRetry": {
    cases: () => [
      ...mutations("retry", sweepRetry),
      ...roots,
      ...values("retry", sweepRetry, ["stage"], ["service", "active", "events", ["service"]]),
      ...values("retry", sweepRetry, ["attempts"], [0, 2 ** 53, 5, "2"]),
      ...values("retry", sweepRetry, ["failures"], [0, 2 ** 53, 5, "3"]),
      ...values("retry", sweepRetry, ["after"], [Infinity, -1, "1"]),
      ...values("retry", sweepRetry, ["problemDeferred"], [false, "true"]),
      ["array retry", Object.assign([], sweepRetry)],
    ],
    run: (value) => sorted(readSweepRetry(value)),
  },
  "cleanup.retry": {
    cases: () => [
      ...mutations("retry", cleanupRetry),
      ...roots,
      ...values("retry", cleanupRetry, ["operationID"], ["op_2"]),
      ...values("retry", cleanupRetry, ["attempts"], [0, 2 ** 53, 5, "2"]),
      ...values("retry", cleanupRetry, ["after"], [Infinity, -1, "1"]),
      ["array retry", Object.assign([], cleanupRetry)],
    ],
    run: (value) => sorted(currentRetry(value, "op_1")),
  },
  "questionTargets.read": {
    cases: () => [
      ...mutations("targets", targets, 4, (path) =>
        /\.(formID|hostID|sessionID)$/.test(path) ? "none" : "types",
      ),
      ...roots,
      ...values("targets", targets, ["targets", 0, "route"], [[], ["x"], "x"]),
      ...values("targets", targets, ["generation"], [Infinity, 5, 6]),
      [
        "many targets",
        {
          generation: 1,
          targets: Array.from({ length: 130 }, (_, i) => ({
            formID: `q${i}`,
            hostID: "h",
            sessionID: "s",
          })),
        },
      ],
    ],
    run: async (value) => {
      const fake = storage({ "delegation/question-targets/root": value });
      const found = await outcome(() => observedQuestionTarget(fake as never, "root", "que_2"));
      const first = await outcome(() => observedQuestionTarget(fake as never, "root", "que_1"));
      await recordQuestionTargets(fake as never, "root", 5, [], false);
      return { found, first, writes: fake.writes };
    },
  },
  "autoResume.pointer": {
    cases: () => [
      ...mutations("pointer", pointer),
      ...roots,
      ...values("pointer", pointer, ["scheduleID"], ["", "aut_", "x_1"]),
      ...values("pointer", pointer, ["cancelled"], [true, false, 1]),
      ...values("pointer", pointer, ["released"], [true, 1]),
      ["array pointer", Object.assign([], pointer)],
    ],
    run: async (value) => {
      const fake = storage({ "claude/auto-resume/ses_1": value });
      return {
        recovery: await hasPoolRecovery(fake as never, "ses_1"),
        admission: await hasPendingPoolAdmission(fake as never, "ses_1"),
      };
    },
  },
  "autoResume.chain": {
    cases: () => [
      ...mutations("chain", chain, 4, (path) =>
        /^(lastInputID|lastBusyAt)$/.test(path) ? "none" : "types",
      ),
      ...roots,
      ...values("chain", chain, ["attempts"], [0, 2 ** 53, -1, 1.5, "2"]),
    ],
    run: async (value) => {
      const fake = storage({ "claude/auto-resume-chain/ses_1": value });
      return loadChain(fake as never, "ses_1");
    },
  },
};
