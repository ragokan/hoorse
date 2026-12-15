// An agent's picture is its project icon (the Hoorse project icon model): the override image or a generated initial.
import { projectColorName, projectIdentityKey } from "../../core";
import { ProjectIcon } from "../../ui";
import type { AgentView } from "./types";

export function AgentIcon(props: { agent: AgentView; size: number }) {
  const initial = () => props.agent.name.trim().charAt(0).toUpperCase() || "?";
  return (
    <ProjectIcon
      initial={initial()}
      identityKey={projectIdentityKey(props.agent.name)}
      color={projectColorName(props.agent.icon?.color)}
      size={props.size}
      iconDataUri={props.agent.icon?.image ?? props.agent.icon?.override}
    />
  );
}
