// The Trustme runtime: what index.ts loads once a Trustme build starts (notifying the shared hooks), and what
// Trustme tests import directly (test runs resolve #trustme to off.ts). Kept tiny: the Dashboard screen is its own
// dynamic import (dashboard/register.tsx) on first use.
import { CODING_CHROME, ComposerDockSlot, householdChrome, SessionChatHeaderSlot, SidebarSlot, windowless } from "../../app";
import type { Core } from "../../core";
import { TRUSTME_CHROME } from "../chrome";
import { registerDashboardScreen } from "../dashboard/register";
import { registerUserMessageAuthor } from "../people/author";
import { ChatRequests } from "../requests/dock";
import { registerRequestRecovery } from "../requests/recover";
import { registerAgentRead } from "../shell/read";
import { AgentChatHeader, registerHeaderLeading } from "./header";
import { registerResultMarks } from "./icon";
import { registerSettingsNavigation } from "../../features/settings/navigation";
import { trustmeSettingsNav } from "../settings/nav";
import { registerTrustmeSettings } from "../settings/register";
import { registerDrawerBack } from "../web/drawer-back";
import { registerPageColor } from "../web/page-color";
import { takeAgentModel } from "./settings/chat-model";
import { registerAgentOverlays } from "./overlays";
import { TrustmeSidebar } from "./sidebar";
import { trustmeAgents } from "./store";

export interface TrustmeRuntime {
  registerTrustme(core: Core): () => void;
  registerTrustmeSidebar(): () => void;
  agentTitle(hostId: string, directory: string | undefined, sessionId?: string): string | null;
}

let currentCore: Core | null = null;

export function registerTrustme(core: Core): () => void {
  currentCore = core;
  householdChrome.set({
    ...TRUSTME_CHROME,
    chatRestored: takeAgentModel,
    composerPlaceholder: (hostId, directory) => {
      const name = agentTitle(hostId, directory);
      return name ? "Message " + name : TRUSTME_CHROME.composerPlaceholder(hostId, directory);
    },
  });
  const disposers = [
    registerDashboardScreen(),
    registerUserMessageAuthor(),
    registerHeaderLeading(),
    registerResultMarks(),
    registerAgentOverlays(),
    registerAgentRead(),
    registerRequestRecovery(),
    registerTrustmeSettings(),
    registerSettingsNavigation(trustmeSettingsNav),
    SessionChatHeaderSlot.register(AgentChatHeader),
    ComposerDockSlot.register(ChatRequests),
    // In a browser the page's bars follow the app's theme (web/page-color.tsx) and Back closes the drawer (web/drawer-back.tsx).
    ...(windowless ? [registerPageColor(), registerDrawerBack()] : []),
  ];
  return () => {
    if (currentCore === core) currentCore = null;
    householdChrome.set(CODING_CHROME);
    for (const dispose of disposers.reverse()) dispose();
  };
}

export function registerTrustmeSidebar(): () => void {
  return SidebarSlot.register(TrustmeSidebar);
}

/** The agent's name for its main conversation (or a session in its folder until the main id is known). */
export function agentTitle(hostId: string, directory: string | undefined, sessionId?: string): string | null {
  const core = currentCore;
  if (!core || !directory) return null;
  const host = core.host(hostId);
  if (!host) return null;
  const agent = trustmeAgents(host).find(directory);
  if (!agent) return null;
  if (sessionId && agent.mainSessionId && agent.mainSessionId !== sessionId) return null;
  return agent.name;
}

