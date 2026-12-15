import type { Plugin } from "@opencode/plugin";
import { Effect } from "effect";
import { diagnosticReason } from "../runtime/problems";
import { budgetMessages } from "./messages";

/**
 * Claude Code keeps its own history and resends it each step, so claude-agent's requests are not
 * edited here at all: it resumes Claude only while each step's history hashes the same as the last
 * step's, and any change to an image's bytes, even a smaller encoding, would restart every
 * session that already has one. cc-proxy's upstream transport and the remote pool relay
 * (src/media/upstream.ts) downscale and budget those requests instead.
 *
 * A request a provider refuses as too large is not retried here: since OpenCode 2.4.6 core
 * classifies those refusals as payload-too-large, learns a lower inline-media bound, trims older
 * media and retries before it compacts, and does not call the `retry` hook for them. This budget is
 * the proactive half, so that a request rarely gets refused.
 */
const CLAUDE = "claude-agent";

export async function registerImageBudget(ctx: Plugin.Context) {
  for (const kind of ["context", "compaction", "generate"] as const)
    await ctx.session.hook(kind, async (event) => {
      if (event.model.providerID === CLAUDE) return;
      try {
        await budgetMessages(event.messages);
      } catch (error) {
        Effect.runSync(
          Effect.logWarning({ code: "media.budget_failed", kind, reason: diagnosticReason(error) }),
        );
      }
    });
}
