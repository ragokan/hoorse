// The agents' sheets, rendered once in the overlay layer: agent settings (sharing is one of its tabs) and the new agent dialog.
import { registerOverlay } from "../../app";
import { TrustmeNewAgentHost } from "./new-agent/dialog";
import { TrustmeSettingsHost } from "./settings/sheet";

export function registerAgentOverlays(): () => void {
  return registerOverlay(() => (
    <>
      <TrustmeSettingsHost />
      <TrustmeNewAgentHost />
    </>
  ));
}
