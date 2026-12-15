// The Usage feature (features.md §13 Usage): the Usage modal over the current screen, opened by the
// `usage.open` action (the sidebar footer and the Command Center run it), and the sidebar's Usage line
// `<UsageSidebarItem />` for the sidebar to mount. `registerUsageFeature()` registers them; the integrator
// calls it once at startup.
import { registerAction, registerOverlay } from "../../app";
import { UsageModal } from "./modal";
import { closeUsageModal, openUsageModal } from "./state";

export { UsageModal } from "./modal";
export { UsageSidebarItem } from "./sidebar-item";
export { sidebarUsageAverages } from "../../core/stores/usage";
export { openUsageModal, closeUsageModal, usageModalOpen, usageHostSelection, usagePreferences, updateUsagePreferences } from "./state";

let removers: (() => void)[] | null = null;

/** Registers `usage.open` and the Usage modal (an overlay). Returns a remover. */
export function registerUsageFeature(): () => void {
  if (removers) return uninstallUsage;
  removers = [
    registerAction({ id: "usage.open", title: "Usage", shortcut: null, run: () => openUsageModal() }),
    registerOverlay(() => <UsageModal />),
  ];
  return uninstallUsage;
}

export function uninstallUsage(): void {
  for (const remove of (removers ?? []).reverse()) remove();
  removers = null;
  closeUsageModal();
}