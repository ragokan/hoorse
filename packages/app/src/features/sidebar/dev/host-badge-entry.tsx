// Renders the sidebar's host badge (sidebar/components/marks.tsx) and the host page's
// (features/hosts/pages.tsx) for every host colour, with a picker swatch like Settings' ColorSwatch:
// list.test.tsx reads the drawn colours from it.
import { mount, View } from "nsh";
import { HOST_COLORS, type HostColor } from "../../../core";
import { AppearanceProvider } from "../../../ui/appearance/provider";
import { HostBadge as HostPageBadge } from "../../hosts/pages";
import { HostBadge as SidebarHostBadge } from "../components/marks";

mount(() => (
  <AppearanceProvider>
    <View class="flex-1 gap-2 p-4">
      {HOST_COLORS.map((color: HostColor) => (
        <View class="flex-row items-center gap-2">
          <View testID={`swatch-${color}`} class={`size-4 rounded-(--radius-round) border border-border${color === "none" ? "" : ` bg-identity-fg-${color}`}`} />
          <SidebarHostBadge badge={{ hostId: `side-${color}`, label: `side-${color}`, color, showLabel: true }} />
          <SidebarHostBadge badge={{ hostId: `side-icon-${color}`, label: `side-icon-${color}`, color, showLabel: false }} />
          <HostPageBadge hostId={`page-${color}`} label={`page-${color}`} color={color} showLabel={true} />
          <HostPageBadge hostId={`page-icon-${color}`} label={`page-icon-${color}`} color={color} showLabel={false} />
        </View>
      ))}
    </View>
  </AppearanceProvider>
));
