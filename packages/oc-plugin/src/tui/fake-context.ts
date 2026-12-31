import type { Node } from "./fake-dom";

/** The theme tokens the sidebar draws with, each its own name. */
export const theme = {
  text: {
    base: "base",
    muted: "muted",
    feedback: {
      warning: { base: "warning" },
      error: { base: "error" },
      success: { base: "success" },
    },
  },
  border: { base: "border" },
  background: { action: { primary: { hovered: "hovered" } } },
};

export interface Claim {
  placement: string;
  render: (input: { sessionID: string }) => (() => Node[]) | null;
}

/** `ui.slot`, and the claims made through it. */
export function fakeSlots() {
  const claims: Claim[] = [];
  const slot = (claim: Pick<Claim, "render">) => {
    claims.push({ placement: "prepend" in claim ? "prepend" : "append", render: claim.render });
    return () => {};
  };
  return { claims, slot };
}
