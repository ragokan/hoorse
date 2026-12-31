import { expect } from "bun:test";
import type { FakeGhReply } from "./fake-gh.js";

export const LOGGED_IN = { "auth status": { stdout: "Logged in to github.com\n" } } as const;

/** The GraphQL answer for one item, Acme/Widget#12. */
export function graphql(
  reply: { title?: string; typename?: string; draft?: boolean } = {},
): Record<string, FakeGhReply> {
  return {
    "api graphql": {
      stdout: JSON.stringify({
        data: {
          repository: {
            nameWithOwner: "Acme/Widget",
            issueOrPullRequest: {
              __typename: reply.typename ?? "PullRequest",
              title: reply.title ?? "Add the card",
              url: "https://github.com/Acme/Widget/pull/12",
              state: "OPEN",
              isDraft: reply.draft ?? false,
              merged: false,
            },
          },
        },
      }),
    },
  };
}

interface ToolState {
  status: string;
  content?: readonly { type: string; text?: string }[];
}

/** The JSON a completed tool call answered. */
export function output(state: ToolState): Record<string, unknown> {
  expect(state.status).toBe("completed");
  const [part] = state.content ?? [];
  if (part?.type !== "text") throw new Error("Missing result");
  return JSON.parse(part.text ?? "{}");
}

export function refusal(state: ToolState, text: string) {
  expect(state.status).toBe("error");
  expect(JSON.stringify(state)).toContain(text);
}
