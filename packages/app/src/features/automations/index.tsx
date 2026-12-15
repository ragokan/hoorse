// The Automations feature (features.md §13): the `automations` and `host-automations` routes. The
// integrator calls `registerAutomationsFeature()` once at startup.
import { registerScreen } from "../../app";
import { AutomationsScreen } from "./screen";

export { AutomationsScreen, type AutomationsScreenProps } from "./screen";
export { AutomationDetail } from "./detail";
export { AutomationListRow } from "./row";

/** Registers the two Automations screens; returns a function that removes them. */
export function registerAutomationsFeature(): () => void {
  const removers = [
    // `/automations?status` and `/h/[serverId]/automations?status&sessionID` (app/automations.tsx,
    // app/h/[serverId]/automations.tsx): each param is part of the route, so a change makes a new screen.
    registerScreen("automations", (props) => <AutomationsScreen initialStatus={props.route.status} />),
    registerScreen("host-automations", (props) => (
      <AutomationsScreen serverId={props.route.hostId} sessionID={props.route.sessionId} initialStatus={props.route.status} />
    )),
  ];
  return () => removers.forEach((remove) => remove());
}
