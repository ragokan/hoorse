// An agent's picture: its project icon (the override image, or its initial on its colour).
import { projectColorName, projectIdentityKey } from "../../core";
import { ProjectIcon } from "../../ui";
import type { DashboardAgent } from "./agents";

export function AgentPicture(props: { agent: DashboardAgent; size: number }) {
  const initial = () => props.agent.name.trim().charAt(0).toUpperCase() || "?";
  return (
    <ProjectIcon
      initial={initial()}
      identityKey={projectIdentityKey(props.agent.name)}
      color={projectColorName(props.agent.icon?.color)}
      size={props.size}
      iconDataUri={props.agent.icon?.override}
    />
  );
}
