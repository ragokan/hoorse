// The plugin options Trustme's instance config passes (trustme/instance/config.ts). Everything is
// optional so the plugin still loads in a test or a bare checkout; tool calls refuse clearly when
// the host config a tool needs is missing.
import { join } from "node:path";

export interface TrustmeToolsOptions {
  /** The Trustme instance root, e.g. ~/.trustme. */
  root?: string;
  /** Person id of the browser's owner; Ardia tools run only in turns by this person. */
  browserPerson?: string;
  /** The ardia command (default: <ardiaHome>/.local/bin/ardia). */
  ardiaBinary?: string;
  /** The owner's login home, passed to ardia children as HOME. */
  ardiaHome?: string;
  /** agents.json (default: <root>/daemon/agents.json). */
  agentsFile?: string;
  /** trustme-agents.json (default: $OPENCODE_CONFIG_DIR/trustme-agents.json). */
  settingsFile?: string;
  /** Google host config and tokens (default: <root>/google). */
  googleDir?: string;
  /** The provider whose image models image generation uses; every other provider's image models are hidden. */
  imageProvider?: string;
  /** Quiet time before a chat's automatic memory check (default 3 minutes); tests shorten it. */
  memoryQuietMs?: number;
  /** Where agent folders live (default <root>/agents). */
  agentsDir?: string;
}

/** Where agent folders are: the computers' rules (src/sandbox) hold each agent to its own. */
function parseSandbox(
  raw: Record<string, unknown>,
  root: string | undefined,
): Pick<TrustmeToolsOptions, "agentsDir"> {
  const agentsDir =
    nonEmpty(raw.agentsDir) ?? (root === undefined ? undefined : join(root, "agents"));
  return agentsDir === undefined ? {} : { agentsDir };
}

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

export function parseOptions(raw: Readonly<Record<string, unknown>>): TrustmeToolsOptions {
  const root = nonEmpty(raw.root);
  const ardiaHome = nonEmpty(raw.ardiaHome);
  const ardiaBinary =
    nonEmpty(raw.ardiaBinary) ??
    (ardiaHome === undefined ? undefined : join(ardiaHome, ".local", "bin", "ardia"));
  const configDir = nonEmpty(process.env.OPENCODE_CONFIG_DIR);
  const settingsFile =
    nonEmpty(raw.settingsFile) ??
    (configDir === undefined ? undefined : join(configDir, "trustme-agents.json"));
  const agentsFile =
    nonEmpty(raw.agentsFile) ??
    (root === undefined ? undefined : join(root, "daemon", "agents.json"));
  const googleDir =
    nonEmpty(raw.googleDir) ?? (root === undefined ? undefined : join(root, "google"));
  const browserPerson = nonEmpty(raw.browserPerson);
  const imageProvider = nonEmpty(raw.imageProvider);
  const memoryQuietMs =
    typeof raw.memoryQuietMs === "number" && raw.memoryQuietMs >= 0 ? raw.memoryQuietMs : undefined;
  const sandbox = parseSandbox(raw, root);
  return {
    ...(root === undefined ? {} : { root }),
    ...(browserPerson === undefined ? {} : { browserPerson }),
    ...(ardiaBinary === undefined ? {} : { ardiaBinary }),
    ...(ardiaHome === undefined ? {} : { ardiaHome }),
    ...(agentsFile === undefined ? {} : { agentsFile }),
    ...(settingsFile === undefined ? {} : { settingsFile }),
    ...(googleDir === undefined ? {} : { googleDir }),
    ...(imageProvider === undefined ? {} : { imageProvider }),
    ...(memoryQuietMs === undefined ? {} : { memoryQuietMs }),
    ...sandbox,
  };
}
