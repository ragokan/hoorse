import { expect, test } from "bun:test";
import {
  buildSessionNotification,
  buildSessionPushNotification,
  readSessionAttention,
} from "./session-notification";

test("confirmed Claude pool refusal sends a safe usage warning without changing the native failure", () => {
  const event = {
    id: "evt_pool",
    type: "session.execution.failed",
    data: {
      sessionID: "ses_pool",
      error: {
        type: "provider.unknown",
        message:
          "Claude Code process exited with code 75. stderr: All accounts are spent; retry in 3798 seconds\ncat: write error: Broken pipe\n",
      },
    },
  };
  const original = JSON.stringify(event);
  const attention = readSessionAttention(event);
  expect(attention).not.toBeNull();
  if (!attention) throw new Error("Missing failure attention");
  const notification = buildSessionPushNotification({
    serverId: "srv_pool",
    session: { title: "Pool task" },
    attention,
  });
  expect(notification).toEqual({
    title: "Usage limited: Pool task",
    body: "Usage limit reached. Try again after capacity resets.",
    data: { serverId: "srv_pool", sessionID: "ses_pool" },
  });
  expect(attention.type).toBe("session.execution.failed");
  expect(attention.usageLimited).toBe(true);
  expect(attention.detail).toBeUndefined();
  expect(JSON.stringify(event)).toBe(original);
  expect(JSON.stringify(notification)).not.toContain("Broken pipe");
});

test("the structured pool cause survives attention parsing without retaining raw response data", () => {
  const attention = readSessionAttention({
    type: "session.execution.failed",
    data: {
      sessionID: "ses_pool",
      error: {
        type: "provider.rate-limit",
        message: "Provider failure PRIVATE_MESSAGE",
        status: 429,
        response: {
          body: JSON.stringify({
            error: {
              message:
                "cc-proxy: no eligible accounts under the configured pool limits; retry in 120 seconds",
            },
            private: "PRIVATE_BODY",
          }),
        },
        retryAfterMs: 120_000,
      },
    },
  });
  if (!attention) throw new Error("Missing failure attention");
  expect(attention.usageLimited).toBe(true);
  expect(JSON.stringify(attention)).not.toContain("PRIVATE_");
  const input = { serverId: "srv_pool", session: { title: "Pool task" }, attention };
  for (const notification of [
    buildSessionNotification(input),
    buildSessionPushNotification(input),
  ]) {
    expect(notification).toEqual({
      title: "Usage limited: Pool task",
      body: "Usage limit reached. Try again after capacity resets.",
      data: { serverId: "srv_pool", sessionID: "ses_pool" },
    });
    expect(JSON.stringify(notification)).not.toContain("PRIVATE_");
  }
});

test("ordinary quota, throttle and process failures keep their generic error notification", () => {
  for (const error of [
    { type: "provider.quota", message: "Quota exceeded PRIVATE_ERROR", status: 429 },
    { type: "provider.rate-limit", message: "Temporary throttle PRIVATE_ERROR", status: 429 },
    {
      type: "provider.unknown",
      message: "Claude Code process exited with code 75. stderr: PRIVATE_ERROR",
    },
    {
      type: "provider.unknown",
      message:
        "Claude Code process exited with code 75. stderr: All accounts are spent; retry in 3798 seconds\nPRIVATE_ERROR",
    },
    {
      type: "provider.auth",
      message: "cc-proxy: no eligible accounts under the configured pool limits",
      status: 401,
    },
  ]) {
    const attention = readSessionAttention({
      type: "session.execution.failed",
      data: { sessionID: "ses_failure", error },
    });
    if (!attention) throw new Error("Missing failure attention");
    expect(attention.usageLimited).toBeUndefined();
    const input = { serverId: "srv_pool", session: { title: "Ordinary task" }, attention };
    for (const notification of [
      buildSessionNotification(input),
      buildSessionPushNotification(input),
    ]) {
      expect(notification).toEqual({
        title: "Session failed: Ordinary task",
        body: "Encountered an error.",
        data: { serverId: "srv_pool", sessionID: "ses_failure" },
      });
      expect(JSON.stringify(notification)).not.toContain("PRIVATE_ERROR");
    }
  }
});

test("a usage flag cannot relabel success, permissions, or questions", () => {
  expect(
    buildSessionPushNotification({
      serverId: "srv_pool",
      session: { title: "Task" },
      attention: {
        type: "session.execution.succeeded",
        sessionID: "ses_task",
        usageLimited: true,
      },
    }),
  ).toEqual({
    title: "Session completed: Task",
    body: "Session completed.",
    data: { serverId: "srv_pool", sessionID: "ses_task" },
  });
  const permission = readSessionAttention({
    type: "permission.asked",
    data: { sessionID: "ses_task", action: "shell" },
  });
  if (!permission) throw new Error("Missing permission attention");
  expect(
    buildSessionPushNotification({
      serverId: "srv_pool",
      session: { title: "Task" },
      attention: permission,
    }),
  ).toEqual({
    title: "Permission requested: Task",
    body: "Permission requested: shell",
    data: { serverId: "srv_pool", sessionID: "ses_task" },
  });
  const question = readSessionAttention({
    type: "form.created",
    data: { form: { sessionID: "ses_task", title: "PRIVATE_QUESTION" } },
  });
  if (!question) throw new Error("Missing question attention");
  expect(
    buildSessionPushNotification({
      serverId: "srv_pool",
      session: { title: "Task" },
      attention: question,
    }),
  ).toEqual({
    title: "Needs input: Task",
    body: "Question asked.",
    data: { serverId: "srv_pool", sessionID: "ses_task" },
  });
});
