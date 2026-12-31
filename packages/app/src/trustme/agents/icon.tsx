// An agent's picture: the face of its state in its colour (face.tsx), or the picture a person uploaded for it.
import { cleanup, type JSX } from "nsh";
import { ResultMarkSlot } from "../../app";
import { type HostStore, projectColorName, projectIdentityKey } from "../../core";
import { appearanceSettings, deriveIdentityColorName, ProjectIcon, type StatusBucket, StatusIndicator } from "../../ui";
import { identityFill, themeColors, themeScheme } from "../../ui/appearance/theme";
import { opaqueStep } from "../../ui/color";
import type { SemanticColors } from "../../ui/tokens";
import { AgentFace } from "./face";
import { agentState, agentStateLabel } from "./status";
import { trustmeAgents } from "./store";
import type { AgentView } from "./types";

type Pictured = Pick<AgentView, "name" | "icon">;

/**
 * The start of the tile the daemon draws for an agent nobody uploaded a picture for: a 256 px RGBA PNG
 * (trustme/daemon/icons.ts). An upload never starts so: the app's picker wraps it in an SVG (project-colour/image.ts).
 */
const DRAWN_TILE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAYAAABccqhm";

/** The picture a person uploaded for the agent; undefined when its face shows. */
export function agentPicture(agent: Pictured): string | undefined {
  const picture = agent.icon?.image ?? agent.icon?.override;
  return picture?.startsWith(DRAWN_TILE) ? undefined : picture;
}

/**
 * A face's body: the colour picked for the agent, else its name's identity colour. Only a colour too close to the page is
 * mixed toward the text: a filled body to 2 : 1 (its features carry the state), Done's thin outline to 3 : 1.
 */
export function faceBody(agent: Pictured, state: StatusBucket, colors: SemanticColors, light: boolean): string {
  const picked = agent.icon?.color;
  const own =
    picked && /^#[0-9a-f]{6}$/i.test(picked)
      ? picked
      : identityFill(projectColorName(picked) ?? deriveIdentityColorName(projectIdentityKey(agent.name)), colors, light);
  return opaqueStep(colors.surface2, own, colors.foreground, state === "done" ? 3 : 2);
}

function Face(props: { agent: Pictured; size: number; state?: StatusBucket }) {
  const state = () => props.state ?? "idle";
  const theme = () => appearanceSettings().theme;
  const colors = () => themeColors(theme());
  return (
    <AgentFace
      state={state()}
      label={props.state && agentStateLabel(props.state)}
      color={faceBody(props.agent, state(), colors(), themeScheme(theme()) === "light")}
      laptop={colors().foregroundMuted}
      size={props.size}
    />
  );
}

/** Without a `state` (a picture picker, an archived agent) the face is the calm one, Idle: filled, so its colour shows. */
export function AgentIcon(props: { agent: Pictured; size: number; state?: StatusBucket }) {
  return (
    <If when={agentPicture(props.agent)} else={<Face agent={props.agent} size={props.size} state={props.state} />}>
      {(picture) => (
        <ProjectIcon
          initial={props.agent.name.trim().charAt(0).toUpperCase() || "?"}
          identityKey={projectIdentityKey(props.agent.name)}
          color={projectColorName(props.agent.icon?.color)}
          size={props.size}
          iconDataUri={picture()}
        />
      )}
    </If>
  );
}

/** A chat's state in its agent's own rows: the agent's face, or the status dot for an agent with an uploaded picture. */
export function ChatStateMark(props: { agent: AgentView | undefined; state: StatusBucket; size: number }) {
  const faced = () => (props.agent && !agentPicture(props.agent) ? props.agent : undefined);
  return (
    <If when={faced()} else={<StatusIndicator bucket={props.state} />}>
      {(agent) => <Face agent={agent()} state={props.state} size={props.size} />}
    </If>
  );
}

/** The Command Center's rows: an agent's folder and its chats show the agent's face instead of the project tile or logo. */
function ResultMark(props: { host: HostStore | undefined; directory: string; sessionId?: string; children: JSX.Element }) {
  const store = props.host && trustmeAgents(props.host);
  if (store) cleanup(store.retain());
  const found = () => {
    const agent = store?.find(props.directory);
    return agent && !agentPicture(agent) ? agent : undefined;
  };
  const state = (host: HostStore, agent: AgentView) => (props.sessionId ? host.sessionStatusModel(props.sessionId).bucket : agentState(host, agent));
  return (
    <If when={found()} else={props.children}>
      {(agent) => <Face agent={agent()} state={state(props.host!, agent())} size={16} />}
    </If>
  );
}

export function registerResultMarks(): () => void {
  return ResultMarkSlot.register(ResultMark);
}
