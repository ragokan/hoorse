// The sidebar status dot's colour per bucket (marks.tsx `dotColor`): needs input and usage limited orange,
// failed red, ready green, working and waiting cyan, idle yellow, done and unknown dim.
//   nsh test src/features/sidebar/marks.test.ts
import { expect, test } from "nsh/test";
import { dotColor } from "./components/marks";

test("each status bucket draws its dot colour", () => {
  expect({
    needs_input: dotColor("needs_input"),
    usage_limited: dotColor("usage_limited"),
    failed: dotColor("failed"),
    attention: dotColor("attention"),
    running: dotColor("running"),
    waiting: dotColor("waiting"),
    idle: dotColor("idle"),
    done: dotColor("done"),
    unknown: dotColor("unknown"),
  }).toEqual({
    needs_input: "status-dot-warning",
    usage_limited: "status-dot-warning",
    failed: "status-dot-danger",
    attention: "status-dot-success",
    running: "status-dot-running",
    waiting: "status-dot-waiting",
    idle: "status-idle",
    done: "foreground-muted",
    unknown: "foreground-muted",
  });
});
