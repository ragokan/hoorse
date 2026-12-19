import type { Plugin } from "@opencode/plugin";
import { setupClaude } from "./setup";
import { createCleanup } from "../../runtime/cleanup";

export async function registerClaude(ctx: Plugin.Context, close?: Plugin.Cleanup) {
  const release = await setupClaude(ctx);
  const cleanup = createCleanup();
  if (close) cleanup.add(close);
  cleanup.add(release);
  return () => cleanup.close();
}
