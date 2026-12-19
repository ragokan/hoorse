import { createPendingInputsRpc } from "./sessions/pending";
import { createMessageIndexRpc } from "./messages/register";
import { Plugin, type Rpc } from "@opencode/plugin";
import type { RpcHandlers, RpcRegistration } from "@opencode/plugin/promise/rpc";
import { registerClaude } from "./accounts/claude/register";
import { createClaudeAutoResumeRpc } from "./accounts/claude/auto-resume";
import { reportProxyActivationFailure, startProxyLifecycle } from "./accounts/claude/lifecycle";
import { createCcProxyRpc } from "./accounts/claude/proxy-rpc";
import { createAnnotationsRpc } from "./annotations/register";
import { createMarksRpc } from "./annotations/marks";
import { registerDelegationCatalog, type DelegationCatalog } from "./delegation-catalog/register";
import { createFolderMcp } from "./mcp/register";
import { registerBundledSkills } from "./skills/register";
import { registerImageBudget } from "./media/register";
import { registerModelFallback } from "./model-fallback/register";
import { createProjectsRpc } from "./projects/register";
import { createUsageSidebarRpc } from "./usage-sidebar/register";
import { createWorkStateRpc } from "./work/register";
import { createWorkSearchRpc } from "./work/search-register";
import { createBoardRpc } from "./board/register";
import { createCatalogRpc } from "./catalog/register";
import { createConfigRpc } from "./config/register";
import { createInfoRpc } from "./info/register";
import { createDelegation } from "./delegation/tools";
import { registerSendWithSubagent } from "./delegation/send-hide";
import { createPeerTools } from "./peers/tools";
import { registerWorkGuidance } from "./work/guidance";
import { registerWorkRootOnly } from "./work/root-only";
import { createWorkTools } from "./work/tools";
import { startBoardRefresh } from "./board/refresh";
import { startWatchPoller } from "./work/watch-poller";
import { startPeerCleanup } from "./peers/cleanup";
import { createCleanup } from "./runtime/cleanup";
import { fiberFailureProblems, setFiberFailureReporter } from "./runtime/fiber-failures";
import { pluginService } from "./runtime/service";
import { reportOwnServiceHealth } from "./runtime/own-service-health";

export { shutdownPluginService } from "./runtime/service";

export interface RpcContribution {
  methods: Rpc.PortableDefinition["methods"];
  handlers: RpcHandlers<Rpc.PortableDefinition>;
  events?: Rpc.PortableDefinition["events"];
  onRegistered?: (registration: RpcRegistration<Rpc.PortableDefinition>) => void | Promise<void>;
}

export interface SetupContributions {
  delegation?: DelegationCatalog;
  rpc?: readonly RpcContribution[];
}

export async function setup(ctx: Plugin.Context, contributions: SetupContributions = {}) {
  if (pluginService().closed) throw new Error("Plugin service is shut down");
  // Process-owned: Location cleanup below never stops the proxy.
  void startProxyLifecycle(ctx.options, { context: ctx }).catch(reportProxyActivationFailure);
  const cleanup = createCleanup();
  try {
    cleanup.add(setFiberFailureReporter(fiberFailureProblems()));
    reportOwnServiceHealth(ctx);
    const delegation: DelegationCatalog = contributions.delegation ?? (await createDelegation(ctx));
    cleanup.add(() => delegation.close?.());
    const tools = [...delegation.tools, ...createPeerTools(ctx), ...createWorkTools(ctx)];
    // First: the guidance reads the tools this leaves.
    cleanup.add(await registerWorkRootOnly(ctx));
    cleanup.add(await registerWorkGuidance(ctx));
    cleanup.add(await registerSendWithSubagent(ctx));
    const catalog = await registerDelegationCatalog(ctx, { ...delegation, tools });
    cleanup.add(() => catalog.close());
    // Like the catalog transform, unloading the plugin disposes this registration.
    const mcp = await createFolderMcp(ctx);
    cleanup.add(() => mcp.close());
    const info = createInfoRpc();
    const ccProxy = createCcProxyRpc(ctx);
    cleanup.add(() => ccProxy.close());
    const annotations = await createAnnotationsRpc(ctx);
    cleanup.add(() => annotations.close());
    const marks = createMarksRpc(ctx);
    cleanup.add(() => marks.close());
    const areas: RpcContribution[] = [
      createMessageIndexRpc(),
      createPendingInputsRpc(),
      createClaudeAutoResumeRpc(ctx),
      ccProxy,
      mcp,
      createCatalogRpc(ctx),
      await createConfigRpc(ctx),
      info,
      annotations,
      marks,
      ...(delegation.rpc === undefined ? [] : [delegation.rpc]),
      await createProjectsRpc(ctx),
      createUsageSidebarRpc(ctx),
      createWorkStateRpc(ctx),
      createWorkSearchRpc(ctx),
      createBoardRpc(ctx),
      ...(contributions.rpc ?? []),
    ];
    const definition: Rpc.PortableDefinition = {
      id: "opencode-improved",
      methods: {},
      events: {},
    };
    const handlers: RpcHandlers<Rpc.PortableDefinition> = {};
    for (const area of areas) {
      Object.assign(definition.methods, area.methods);
      Object.assign(definition.events, area.events);
      Object.assign(handlers, area.handlers);
    }
    await registerBundledSkills(ctx);
    await registerImageBudget(ctx);
    await registerModelFallback(ctx);
    startPeerCleanup(ctx);
    cleanup.add(startWatchPoller(ctx));
    startBoardRefresh(ctx);
    // Native registration replaces an ID's entire map, so every domain shares this registration.
    const registration = await ctx.rpc.register(definition, handlers);
    for (const area of areas) await area.onRegistered?.(registration);
    return await registerClaude(ctx, () => cleanup.close());
  } catch (error) {
    return cleanup.closeOnFailure(error, "Plugin setup and cleanup failed");
  }
}

export default Plugin.define({ id: "opencode-improved", setup });
