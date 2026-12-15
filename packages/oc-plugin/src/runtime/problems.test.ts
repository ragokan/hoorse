import { expect, test } from "bun:test";
import { diagnosticReason, reportProblem, reportProblemOnce } from "./problems";
import { captureProblems } from "./fixtures/problems";

test("diagnostic reasons are allowlisted and never retain arbitrary error fields", () => {
  expect(
    diagnosticReason(Object.assign(new Error("private URL and token"), { code: "EACCES" })),
  ).toBe("EACCES");
  expect(diagnosticReason({ _tag: "ServiceUnavailableError" })).toBe("ServiceUnavailableError");
  expect(
    diagnosticReason(
      new Error("private outer message", {
        cause: { code: "ECONNREFUSED", message: "private upstream" },
      }),
    ),
  ).toBe("ECONNREFUSED");
  for (const value of [
    new Error("secret"),
    { code: "secret" },
    { _tag: "secret" },
    { type: "secret" },
    { name: "secret" },
    null,
    "secret",
  ])
    expect(diagnosticReason(value)).toBe("unknown_error");
});

test("the process keeps only the latest hundred problems", () => {
  const problems = captureProblems();
  reportProblem({ code: "old", message: "Old warning" });
  for (let index = 0; index < 100; index++)
    reportProblem({ code: "bounded", message: "Bounded warning" });
  expect(problems()).toHaveLength(100);
  expect(problems().some((problem) => problem.code === "old")).toBe(false);
});

test("a problem reported once stays one problem for its quiet period, however often it is met", () => {
  const problems = captureProblems();
  const problem = { code: "peer_incompatible", message: "Peer A is on an older policy" };
  expect(reportProblemOnce(problem, 60_000)).toMatchObject(problem);
  for (let pass = 0; pass < 5; pass++) expect(reportProblemOnce(problem, 60_000)).toBeUndefined();
  expect(problems()).toHaveLength(1);
});

test("a different message, code or directory is a different problem", () => {
  const problems = captureProblems();
  reportProblemOnce({ code: "peer_incompatible", message: "Peer A" }, 60_000);
  reportProblemOnce({ code: "peer_incompatible", message: "Peer B" }, 60_000);
  reportProblemOnce({ code: "other", message: "Peer A" }, 60_000);
  reportProblemOnce({ code: "peer_incompatible", message: "Peer A", directory: "/d" }, 60_000);
  expect(problems()).toHaveLength(4);
});

test("it is reported again once its quiet period has passed", () => {
  const problems = captureProblems();
  const problem = { code: "peer_incompatible", message: "Peer A" };
  reportProblemOnce(problem, 60_000);
  problems()[0]!.at = new Date(Date.now() - 61_000).toISOString();
  expect(reportProblemOnce(problem, 60_000)).toBeDefined();
  expect(problems()).toHaveLength(2);
});
