// A short and a long menu for menu-grabber.test.tsx: on a phone the menus
// present as sheets, the long one's items scroll inside it.
import { mount, platform, View, windowSize } from "nsh";
import { AppearanceProvider } from "../../appearance";
import { menuPresentsAsPopup } from "../../mobile/presentation";
import { UiText } from "../../text";
import { Button } from "../button";
import { ContextMenu, Menu, MenuItem } from "../menu";

function Demo() {
  return (
    <View class="flex-1 gap-3 bg-surface0 p-4">
      <UiText size="sm" color="foreground-muted" testID="menu-grabber-probe">
        {`os:${platform.os} desktop:${platform.desktop} idiom:${platform.idiom} w:${Math.round(windowSize().width)} popup:${menuPresentsAsPopup("sheet")}`}
      </UiText>
      <Menu
        trigger={
          <Button variant="outline" size="sm" testID="short-menu-trigger">
            Short menu
          </Button>
        }
        sheetTitle="Session actions"
        testID="short-menu"
        compactMode="sheet"
        contentTestID="short-menu-content"
      >
        <MenuItem label="Rename" icon="pencil" testID="short-item-rename" />
        <MenuItem label="Archive" icon="archive" testID="short-item-archive" />
        <MenuItem label="Delete" icon="trash" destructive testID="short-item-delete" />
      </Menu>
      <Menu
        trigger={
          <Button variant="outline" size="sm" testID="long-menu-trigger">
            Long menu
          </Button>
        }
        sheetTitle="Long actions"
        testID="long-menu"
        compactMode="sheet"
        contentTestID="long-menu-content"
      >
        {Array.from({ length: 30 }, (_, i) => (
          <MenuItem label={`Item ${i + 1}`} testID={`long-item-${i}`} />
        ))}
      </Menu>
      <Menu
        trigger={
          <Button variant="outline" size="sm" testID="plain-menu-trigger">
            Plain menu
          </Button>
        }
        sheetTitle="Plain actions"
        testID="plain-menu"
        contentTestID="plain-menu-content"
      >
        <MenuItem label="Rename" icon="pencil" testID="plain-item-rename" />
      </Menu>
      <ContextMenu
        testID="ctx-menu"
        contentTestID="ctx-menu-content"
        sheetTitle="File actions"
        items={
          <>
            <MenuItem label="Open" icon="external-link" testID="ctx-item-open" />
            <MenuItem label="Duplicate" icon="copy" testID="ctx-item-duplicate" />
          </>
        }
      >
        <View class="h-12 w-[240px] items-center justify-center rounded-(--radius-legacy-8) border border-dashed border-border" testID="ctx-area">
          <UiText size="sm" color="foreground-muted">
            Hold here
          </UiText>
        </View>
      </ContextMenu>
    </View>
  );
}

mount(() => (
  <AppearanceProvider>
    <Demo />
  </AppearanceProvider>
));
