// Gallery page for the automations / machine / usage / add-project / host-settings round: the host filter,
// a dialog's element props built once and its onDismiss, a popover inside a dialog taking Escape alone, the
// top-anchored panel dialog, the filled pin, the mono field that keeps its size, Kbd colors, head truncation
// and per-option select test ids.
import { type JSX, signal, untracked, View } from "nsh";
import { Button } from "../controls/button";
import { ComboboxPopover } from "../controls/combobox-popover";
import { Dialog, FormDialog } from "../controls/dialog";
import { TextField } from "../controls/fields";
import { ALL_HOSTS, HostFilter, type HostFilterHost, HostStatusDotSlot } from "../controls/host-filter";
import { IconButton } from "../controls/icon-button";
import { SearchInput } from "../controls/inline-input";
import { Kbd } from "../controls/kbd";
import { Menu, MenuItem } from "../controls/menu";
import { PanelDialog, PanelDialogPanel } from "../controls/panel-dialog";
import { Popover } from "../controls/popover";
import { SegmentedControl } from "../controls/segmented";
import { Select } from "../controls/select";
import { Icon } from "../icons/Icon";
import { FileIcon } from "../icons/FileIcon";
import { UiText } from "../text";
import { Caption, Row, Section } from "./parts";

interface DemoHost extends HostFilterHost {
  name: string;
}
const hostStatus = { local: signal("online"), buildbox: signal("connecting"), laptop: signal("offline") };
// Opening the filter retries the offline laptop (retryOfflineHosts); the local host is listed first.
const laptopRetries = signal(0);
const HOSTS: DemoHost[] = [
  { id: "buildbox", name: "Build box", link: { status: () => hostStatus.buildbox() } },
  { id: "local", name: "studio", isLocal: () => true, link: { status: () => hostStatus.local() } },
  { id: "laptop", name: "Old laptop", link: { status: () => hostStatus.laptop(), retry: () => laptopRetries.set(laptopRetries() + 1) } },
];

function HostFilterDemo() {
  const selected = signal(ALL_HOSTS);
  return (
    <Row>
      <HostFilter
        hosts={HOSTS}
        label={(host) => host.name}
        selectedHost={selected()}
        onSelectHost={selected.set}
        triggerTestID="demo-host-filter-trigger"
        testID="demo-host-filter"
        retryOnOpen
      />
      <HostFilter hosts={HOSTS} label={(host) => host.name} selectedHost="buildbox" onSelectHost={() => {}} includeAllHost={false} triggerTestID="demo-host-filter-fixed" testID="demo-host-fixed" />
      <Button variant="outline" size="sm" onPress={() => hostStatus.buildbox.set(hostStatus.buildbox() === "online" ? "connecting" : "online")} testID="demo-host-toggle">
        Toggle Build box
      </Button>
      <Caption testID="demo-host-selected">{`host: ${selected()}`}</Caption>
      <Caption testID="demo-host-retries">{`laptop retries: ${laptopRetries()}`}</Caption>
    </Row>
  );
}

/**
 * The re-target round's shared pieces: a form in a dialog (form-sheet.tsx: the failure, then Cancel and the
 * submit sharing the width; nothing closes it while pending) and the anchorless picker (the host chooser).
 */
function FormAndChooserDemo() {
  const formOpen = signal(false);
  const name = signal("");
  const pending = signal(false);
  const error = signal<string | null>(null);
  const saved = signal("none");
  const chooserOpen = signal(false);
  const chosen = signal("none");
  const submit = () => {
    if (name().trim() === "") {
      error.set("A name is required.");
      return;
    }
    error.set(null);
    pending.set(true);
  };
  return (
    <Row>
      <Button
        variant="outline"
        size="sm"
        onPress={() => {
          name.set("");
          error.set(null);
          pending.set(false);
          formOpen.set(true);
        }}
        testID="demo-form-open"
      >
        Rename host
      </Button>
      <Button variant="outline" size="sm" onPress={() => chooserOpen.set(true)} testID="demo-chooser-open">
        Choose a host
      </Button>
      <Caption testID="demo-form-state">{`saved: ${saved()} · chosen: ${chosen()}`}</Caption>
      <FormDialog
        open={formOpen()}
        onClose={() => formOpen.set(false)}
        title="Rename host"
        maxWidth={420}
        pending={pending()}
        error={error()}
        errorTestID="demo-form-error"
        submit={{ label: "Save", pendingLabel: "Saving...", onPress: submit, testID: "demo-form-submit" }}
        cancel={{ testID: "demo-form-cancel" }}
        testID="demo-form"
      >
        <TextField value={name()} onChange={name.set} placeholder="Host name" accessibilityLabel="Host name" testID="demo-form-name" />
        <If when={pending()}>
          <Button
            variant="ghost"
            size="sm"
            onPress={() => {
              saved.set(name());
              pending.set(false);
              formOpen.set(false);
            }}
            testID="demo-form-finish"
          >
            Finish saving
          </Button>
        </If>
      </FormDialog>
      <ComboboxPopover
        open={chooserOpen()}
        onOpenChange={chooserOpen.set}
        title="Choose a host"
        dialogWidth={640}
        options={HOSTS.map((host) => ({
          value: host.id,
          label: host.name,
          description: host.id,
          leading: <HostStatusDotSlot status={host.link.status()} />,
        }))}
        value={chosen() === "none" ? null : chosen()}
        onSelect={chosen.set}
        searchPlaceholder="Search hosts..."
        searchTestID="demo-chooser-search"
        optionTestID={(value) => `demo-chooser-row-${value}`}
        testID="demo-chooser"
      />
    </Row>
  );
}

const builds = { subtitle: signal(0), actions: signal(0), footer: signal(0) };
/** Counts how many times it is made: a dialog's element props must be made once per opening. */
function Built(props: { slot: keyof typeof builds; children?: JSX.Element }) {
  const count = builds[props.slot];
  // Untracked: whatever computation makes it must not start following the count.
  count.set(untracked(() => count()) + 1);
  return <View>{props.children}</View>;
}

function DialogDemo() {
  const open = signal(false);
  const pop = signal(false);
  const display = signal<"used" | "remaining">("used");
  const dismissed = signal(0);
  const closedAt = signal(0);
  const dismissDelay = signal(-1);
  return (
    <Row>
      <Button
        variant="outline"
        size="sm"
        onPress={() => {
          for (const count of Object.values(builds)) count.set(0);
          open.set(true);
        }}
        testID="demo-dialog-open"
      >
        Open dialog
      </Button>
      <Caption testID="demo-dialog-builds">{`builds: subtitle ${builds.subtitle()} · actions ${builds.actions()} · footer ${builds.footer()}`}</Caption>
      <Caption testID="demo-dialog-dismissed">{`dismissed ${dismissed()}`}</Caption>
      <Caption testID="demo-dialog-delay">{`dismiss delay ${dismissDelay()} ms`}</Caption>
      <Dialog
        open={open()}
        onClose={() => {
          closedAt.set(Date.now());
          open.set(false);
        }}
        onDismiss={() => {
          dismissDelay.set(Date.now() - closedAt());
          dismissed.set(dismissed() + 1);
        }}
        title="Usage"
        subtitle={
          <Built slot="subtitle">
            <UiText size="sm" color="foreground-muted">
              A subtitle element
            </UiText>
          </Built>
        }
        actions={
          <Built slot="actions">
            <Popover
              open={pop()}
              onOpenChange={pop.set}
              align="end"
              class="w-[340px] p-3"
              trigger={<IconButton icon="settings" size="small" accessibilityLabel="Settings" tooltip="Settings" expanded={pop()} hasPopup testID="demo-dialog-options" />}
            >
              <View class="gap-2" testID="demo-dialog-options-surface">
                <UiText size="sm" color="foreground-muted">
                  Percentages
                </UiText>
                <SegmentedControl
                  size="sm"
                  options={[
                    { value: "used", label: "Used", testID: "demo-display-used" },
                    { value: "remaining", label: "Remaining", testID: "demo-display-remaining" },
                  ]}
                  value={display()}
                  onChange={display.set}
                />
              </View>
            </Popover>
          </Built>
        }
        footer={
          <Built slot="footer">
            <Button
              size="sm"
              onPress={() => {
                closedAt.set(Date.now());
                open.set(false);
              }}
              testID="demo-dialog-done"
            >
              Done
            </Button>
          </Built>
        }
        testID="demo-dialog"
      >
        <UiText testID="demo-dialog-body">{`Showing ${display()}`}</UiText>
      </Dialog>
    </Row>
  );
}

function PanelDialogDemo() {
  const open = signal(false);
  const dismissed = signal(0);
  return (
    <Row>
      <Button variant="outline" size="sm" onPress={() => open.set(true)} testID="demo-panel-open">
        Open panel
      </Button>
      <Caption testID="demo-panel-dismissed">{`panel dismissed ${dismissed()}`}</Caption>
      <PanelDialog open={open()} accessibilityLabel="Choose host" onClose={() => open.set(false)} onDismiss={() => dismissed.set(dismissed() + 1)} testID="demo-panel-layer" backdropTestID="demo-panel-backdrop">
        <PanelDialogPanel testID="demo-panel" accessibilityLabel="Choose host">
          <View class="shrink-0 gap-3 border-b border-border p-4">
            <UiText size="base" weight="medium">
              Choose host
            </UiText>
          </View>
          <View class="p-2">
            <Each of={HOSTS}>
              {(host) => (
                <View class="rounded-md px-3 py-2">
                  <UiText>{host().name}</UiText>
                </View>
              )}
            </Each>
          </View>
        </PanelDialogPanel>
      </PanelDialog>
    </Row>
  );
}

const LONG_MENU_ITEMS = Array.from({ length: 30 }, (_, i) => `Folder ${i + 1}`);

/** Menu maxHeight, a popover Escape doesn't close, a find field that keeps its focus on return, a dialog's search row. */
function MorePropsDemo() {
  const picked = signal("none");
  const stickyOpen = signal(false);
  const cancels = signal(0);
  const submits = signal(0);
  const blurs = signal(0);
  const searchOpen = signal(false);
  const query = signal("");
  const SHORTCUTS = ["New session", "Open settings", "Toggle sidebar", "Find in chat"];
  return (
    <View class="gap-3">
      <Row>
        <Menu
          maxHeight={160}
          minWidth={200}
          testID="demo-long-menu"
          trigger={
            <Button variant="outline" size="sm" testID="demo-long-menu-trigger">
              Long menu
            </Button>
          }
        >
          <Each of={LONG_MENU_ITEMS}>
            {(label, index) => <MenuItem label={label()} onSelect={() => picked.set(label())} testID={`demo-long-item-${index()}`} />}
          </Each>
        </Menu>
        <Caption testID="demo-long-picked">{`picked ${picked()}`}</Caption>
      </Row>
      <Row>
        {/* A narrow end-aligned menu: min 148, max 176; long names end in "…". */}
        <Menu
          align="end"
          minWidth={148}
          maxWidth={176}
          testID="demo-editor-menu"
          trigger={
            <Button variant="outline" size="sm" testID="demo-editor-menu-trigger">
              Editor menu (max 176)
            </Button>
          }
        >
          <MenuItem label="Cursor" leading={<Icon name="code" size={16} color="foreground-muted" />} testID="demo-editor-item-0" />
          <MenuItem
            label="Zed Preview - Nightly Build Channel (a long editor name)"
            leading={<Icon name="code" size={16} color="foreground-muted" />}
            trailing={<Icon name="check" size={16} color="foreground-muted" testID="demo-editor-check" />}
            testID="demo-editor-item-1"
          />
        </Menu>
      </Row>
      <Row>
        <Popover
          open={stickyOpen()}
          onOpenChange={stickyOpen.set}
          closeOnEscape={false}
          onCancel={() => cancels.set(cancels() + 1)}
          class="w-[220px] gap-2 p-3"
          testID="demo-sticky"
          trigger={
            <Button variant="outline" size="sm" testID="demo-sticky-trigger">
              Escape-proof popover
            </Button>
          }
        >
          <View class="gap-2" testID="demo-sticky-surface">
            <UiText size="sm">Escape is heard, not obeyed.</UiText>
            <Button size="sm" onPress={() => stickyOpen.set(false)} testID="demo-sticky-close">
              Close
            </Button>
          </View>
        </Popover>
        <Caption testID="demo-sticky-cancels">{`cancels ${cancels()}`}</Caption>
      </Row>
      <Row>
        <View class="w-[220px]">
          <TextField
            placeholder="Find"
            size="sm"
            submitBehavior="submit"
            onSubmit={() => submits.set(submits() + 1)}
            onBlur={() => blurs.set(blurs() + 1)}
            testID="demo-find-field"
          />
        </View>
        <Caption testID="demo-find-caption">{`submits ${submits()} · blurs ${blurs()}`}</Caption>
        <Button
          variant="ghost"
          size="sm"
          accessibilityHint="Puts this follow-up ahead of queued prompts"
          testID="demo-hint-button"
        >
          With a hint
        </Button>
      </Row>
      <Row>
        <Button variant="outline" size="sm" onPress={() => searchOpen.set(true)} testID="demo-search-dialog-open">
          Dialog with search
        </Button>
        <Dialog
          open={searchOpen()}
          onClose={() => searchOpen.set(false)}
          title="Keyboard shortcuts"
          search={<SearchInput variant="sheet" placeholder="Search shortcuts" value={query()} onChange={(e) => query.set(e.value)} onEscape={() => searchOpen.set(false)} testID="demo-search-input" rowTestID="demo-search-row" />}
          flush
          testID="demo-search-dialog"
        >
          <View class="py-2" testID="demo-search-list">
            <Each of={SHORTCUTS.filter((s) => s.toLowerCase().includes(query().toLowerCase()))}>
              {(s) => (
                <View class="px-6 py-2">
                  <UiText>{s()}</UiText>
                </View>
              )}
            </Each>
          </View>
        </Dialog>
      </Row>
    </View>
  );
}
export function HostsKitPage() {
  const mono = signal("*/5 * * * *");
  const pick = signal("a");
  return (
    <View class="gap-6">
      <Section title="HostFilter and HostDot (online, connecting, offline)">
        <HostFilterDemo />
      </Section>
      <Section title="FormDialog (failure, Cancel and Save sharing the width, held open while pending) and the anchorless picker dialog">
        <FormAndChooserDemo />
      </Section>
      <Section title="Dialog: element props built once, onDismiss after the close, a popover in it takes Escape alone">
        <DialogDemo />
      </Section>
      <Section title="PanelDialog: the top-anchored picker panel (backdrop closes, Escape is the content's)">
        <PanelDialogDemo />
      </Section>
      <Section title="Menu maxHeight, Popover closeOnEscape / onCancel, TextField submitBehavior, Button accessibilityHint, Dialog search">
        <MorePropsDemo />
      </Section>
      <Section title="Icon filled (the pinned pin) and the runtime file icons">
        <Row>
          <View testID="demo-pin-filled">
            <Icon name="pin" size={24} filled />
          </View>
          <View testID="demo-pin-outline">
            <Icon name="pin" size={24} color="foreground-muted" />
          </View>
          <Icon name="pin" size={12} filled />
          <Icon name="pin" size={12} color="foreground-muted" />
          <Each of={["runtime.bun", "runtime.node", "runtime.deno", "runtime.py", "runtime.go", "runtime.rs", "runtime.dockerfile"]}>
            {(name) => <FileIcon fileName={name()} size={24} />}
          </Each>
        </Row>
      </Section>
      <Section title={'TextField mono (code size), Kbd colors'}>
        <Row>
          <TextField value={mono()} onChange={mono.set} mono accessibilityLabel="Mono" class="w-[220px]" testID="demo-mono-true" />
          <TextField value={mono()} onChange={mono.set} accessibilityLabel="Plain" class="w-[220px]" testID="demo-mono-none" />
        </Row>
        <Row>
          <View testID="demo-kbd-muted">
            <Kbd keys={["Enter"]} />
          </View>
          <View testID="demo-kbd-foreground">
            <Kbd keys={["Enter"]} color="foreground" />
          </View>
          <Kbd chord={[["mod", "k"], ["mod", "s"]]} color="foreground" />
        </Row>
      </Section>
      <Section title="UiText ellipsizeMode (head keeps a path's end), role">
        <View class="w-[220px] gap-1">
          <UiText size="sm" color="foreground-muted" numberOfLines={1} ellipsizeMode="head" testID="demo-ellipsis-head">
            ~/projects/hoorse/src/features/host-settings/projects.tsx
          </UiText>
          <UiText size="sm" color="foreground-muted" numberOfLines={1} ellipsizeMode="middle" testID="demo-ellipsis-middle">
            ~/projects/hoorse/src/features/host-settings/projects.tsx
          </UiText>
          <UiText size="sm" color="foreground-muted" numberOfLines={1} testID="demo-ellipsis-tail">
            ~/projects/hoorse/src/features/host-settings/projects.tsx
          </UiText>
          <UiText size="base" weight="medium" role="header" testID="demo-role-header">
            A heading
          </UiText>
        </View>
      </Section>
      <Section title="Select: per-option testID">
        <Select
          options={[
            { value: "a", label: "Alpha", testID: "demo-option-alpha" },
            { value: "b", label: "Beta", testID: "demo-option-beta" },
          ]}
          value={pick()}
          onChange={pick.set}
          accessibilityLabel="Per-option ids"
          testID="demo-option-select"
        />
        <Caption testID="demo-option-picked">{`picked ${pick()}`}</Caption>
      </Section>
    </View>
  );
}