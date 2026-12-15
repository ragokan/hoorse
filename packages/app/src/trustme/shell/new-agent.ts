// "New agent": the sidebar's row calls openNewAgent(). The creation dialog (agent settings track) registers itself
// with setNewAgentOpener; until it does, the row tells the person it is not available yet.
import { toast } from "../../ui";

let opener: (() => void) | null = null;

/** The creation dialog's entry; returns what puts the stub back. */
export function setNewAgentOpener(open: () => void): () => void {
  opener = open;
  return () => {
    if (opener === open) opener = null;
  };
}

export function openNewAgent(): void {
  if (opener) opener();
  else toast.show("Creating agents is not available in this version yet.", { variant: "info", testID: "trustme-new-agent-stub" });
}
