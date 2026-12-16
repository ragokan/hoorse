import { signal, View } from "nsh";
import { Button } from "../controls/button";
import { ConfirmDialogHost, confirmDialog, Dialog } from "../controls/dialog";
import { TextField } from "../controls/fields";
import { IconButton } from "../controls/icon-button";
import { ContextMenu, Menu, MenuItem, MenuLabel, MenuSeparator, Submenu } from "../controls/menu";
import { HoverCard, Popover } from "../controls/popover";
import { toast } from "../controls/toast";
import { Icon } from "../icons/Icon";
import { UiText } from "../text";
import { Caption, Row, Section } from "./parts";

export function MenusPage() {
  const last = signal("none");
  const sort = signal("recent");
  const wrap = signal(true);
  return (
    <View class="gap-6">
      <Section title="Menu">
        <Row>
          <Menu trigger={<Button variant="outline" size="sm" trailing={<Icon name="chevron-down" size={14} color="foreground" />} testID="menu-trigger">Actions</Button>} testID="menu" contentTestID="menu-content">
            <MenuLabel label="Session" />
            <MenuItem label="New session" icon="plus" shortcut={["mod", "n"]} onSelect={() => last.set("new")} testID="menu-new" />
            <MenuItem label="Rename" icon="pencil" description="Change the title" onSelect={() => last.set("rename")} testID="menu-rename" />
            <MenuItem label="Archive" icon="archive" disabled />
            <MenuItem label="Syncing" pending />
            <MenuSeparator />
            <Submenu label="Sort by" icon="chevron-down" value={sort()} indicator testID="menu-sort">
              <Each of={["recent", "name", "status"]}>
                {(s) => <MenuItem label={s()} checkColumn selected={sort() === s()} onSelect={() => sort.set(s())} testID={`sort-${s()}`} />}
              </Each>
            </Submenu>
            <MenuItem label="Wrap lines" selected={wrap()} keepOpen onSelect={() => wrap.set(!wrap())} testID="menu-wrap" />
            <MenuSeparator />
            <MenuItem label="Delete" icon="trash" destructive onSelect={() => last.set("delete")} testID="menu-delete" />
          </Menu>
          <Menu trigger={<IconButton icon="dots" accessibilityLabel="More" testID="menu-more" />} align="end">
            <MenuItem label="Copy path" icon="copy" onSelect={() => last.set("copy")} />
            <MenuItem label="Reveal in Finder" icon="folder-open" onSelect={() => last.set("reveal")} />
          </Menu>
          <Caption testID="menu-last">{`last: ${last()} · sort: ${sort()} · wrap: ${wrap() ? "on" : "off"}`}</Caption>
        </Row>
      </Section>
      <Section title="ContextMenu (right click)">
        <ContextMenu
          testID="ctx-menu"
          contentTestID="ctx-menu-content"
          items={
            <>
              <MenuItem label="Open" icon="external-link" onSelect={() => last.set("ctx-open")} testID="ctx-open" />
              <MenuItem label="Duplicate" icon="copy" onSelect={() => last.set("ctx-duplicate")} />
              <MenuSeparator />
              <MenuItem label="Remove" icon="trash" destructive onSelect={() => last.set("ctx-remove")} testID="ctx-remove" />
            </>
          }
        >
          <View class="h-24 w-[360px] items-center justify-center rounded-(--radius-legacy-8) border border-dashed border-border" testID="ctx-area">
            <UiText size="sm" color="foreground-muted">Right-click here</UiText>
          </View>
        </ContextMenu>
        <ContextMenu
          width={240}
          testID="ctx-menu-wide"
          items={
            <>
              <MenuItem label="Reveal in Finder" icon="folder-open" testID="ctx-wide-reveal" onSelect={() => last.set("ctx-reveal")} />
              <MenuItem label="Copy relative path" icon="copy" />
            </>
          }
        >
          <View class="h-12 w-[360px] items-center justify-center rounded-(--radius-legacy-8) border border-dashed border-border" testID="ctx-area-wide">
            <UiText size="sm" color="foreground-muted">Right-click: width 240</UiText>
          </View>
        </ContextMenu>
      </Section>
    </View>
  );
}

export function OverlaysPage() {
  const dialogOpen = signal(false);
  const confirmed = signal("none");
  return (
    <View class="gap-6">
      <Section title="Popover and HoverCard">
        <Row>
          <Popover trigger={<Button variant="outline" size="sm" testID="popover-trigger">Popover</Button>} class="w-[260px] gap-2 p-3" testID="popover">
            <UiText size="base" weight="medium">Branch details</UiText>
            <UiText size="sm" color="foreground-muted">3 commits ahead of origin/main.</UiText>
          </Popover>
          <HoverCard trigger={<View class="rounded-(--radius-small) border border-border px-2 py-1" testID="hovercard-trigger"><UiText size="sm">Hover card</UiText></View>} class="w-[240px] p-3">
            <UiText size="sm" color="foreground-muted">Shown on hover; closes after 100 ms.</UiText>
          </HoverCard>
        </Row>
      </Section>
      <Section title="Dialog, confirm, sheet">
        <Row>
          <Button variant="secondary" size="sm" onPress={() => dialogOpen.set(true)} testID="dialog-open">Open dialog</Button>
          <Button
            variant="destructive"
            size="sm"
            testID="confirm-open"
            onPress={async () => {
              const ok = await confirmDialog({ title: "Delete session?", message: "This removes the session and its history. It cannot be undone.", confirmLabel: "Delete", destructive: true });
              confirmed.set(ok ? "confirmed" : "cancelled");
            }}
          >
            Confirm…
          </Button>
          <Caption testID="confirm-value">{`confirm: ${confirmed()}`}</Caption>
        </Row>
      </Section>
      <Section title="Toast">
        <Row>
          <Button variant="outline" size="sm" onPress={() => toast.show("Session renamed")} testID="toast-default">Default</Button>
          <Button variant="outline" size="sm" onPress={() => toast.show("Daemon restarted", { variant: "info" })}>Info</Button>
          <Button variant="outline" size="sm" onPress={() => toast.copied("path")} testID="toast-copied">Copied</Button>
          <Button variant="outline" size="sm" onPress={() => toast.show("Usage limited", { variant: "warning" })}>Warning</Button>
          <Button variant="outline" size="sm" onPress={() => toast.error("Failed to connect")} testID="toast-error">Error</Button>
        </Row>
      </Section>
      <Dialog
        open={dialogOpen()}
        onClose={() => dialogOpen.set(false)}
        title="Add host"
        subtitle="Connect to a daemon on another machine."
        testID="dialog"
        footer={
          <>
            <Button variant="ghost" size="sm">Help</Button>
            <View class="flex-row gap-2">
              <Button variant="secondary" size="sm" onPress={() => dialogOpen.set(false)} testID="dialog-cancel">Cancel</Button>
              <Button size="sm" onPress={() => dialogOpen.set(false)}>Connect</Button>
            </View>
          </>
        }
      >
        <TextField placeholder="hostname:port" accessibilityLabel="Host" />
        <UiText size="sm" color="foreground-muted">The daemon must be reachable over the network.</UiText>
      </Dialog>
      <ConfirmDialogHost />
    </View>
  );
}