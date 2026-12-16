// Registers the sidebar feature into the shell (src/app/README.md): its component in the sidebar
// slot. The session jump and row actions (Cmd+1…9, Cmd+[ / ], archive, rename, mark done, new
// session) and the Dock badge live with the mounted sidebar (Sidebar → createSidebarState,
// registerSidebarActions); the shell keeps it mounted while the column is collapsed or hidden.
// Call `registerSidebarFeature()` once at startup; it returns a function that removes it.
import { trustme } from "#trustme";
import { SidebarSlot } from "../../app";
import { Sidebar } from "./components/Sidebar";

const trustmeSidebar = trustme?.registerSidebar ?? null;

export function registerSidebarFeature(): () => void {
  // Trustme's sidebar lists agents instead of sessions.
  if (trustmeSidebar) return trustmeSidebar();
  return SidebarSlot.register(Sidebar);
}
/** The former name, still imported by src/features/palette/dev/Entry.tsx. */
export const registerSidebar = registerSidebarFeature;
