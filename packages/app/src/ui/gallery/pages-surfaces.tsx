import { signal, View } from "nsh";
import { IconButton } from "../controls/icon-button";
import { ScrollArea } from "../controls/layout";
import { deriveIdentityColorName, ProjectIcon } from "../controls/project-icon";
import { SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "../controls/settings";
import { MenuItem, MenuSeparator } from "../controls/menu";
import { Tabs, type TabItem } from "../controls/tabs";
import { Button } from "../controls/button";
import { FileIcon } from "../icons/FileIcon";
import { UiText } from "../text";
import { IDENTITY_COLOR_NAMES } from "../tokens";
import { Caption, Row, Section } from "./parts";

export function TabsPage() {
  const tabs = signal<TabItem[]>([
    { id: "agent", label: "Agent", icon: "bot", menu: false, testID: "tab-agent" },
    { id: "side-chat", label: "Side chat", icon: "chat", unread: true, closable: true, testID: "tab-side-chat" },
    { id: "file", label: "Gallery.tsx", leading: <FileIcon fileName="Gallery.tsx" size={14} />, closable: true, testID: "tab-file" },
    { id: "long", label: "a-very-long-file-name-that-gets-cut-off.md", leading: <FileIcon fileName="notes.md" size={14} />, closable: true, testID: "tab-long" },
  ]);
  const selected = signal("agent");
  return (
    <View class="gap-6">
      <Section title="Tabs (side panel tab row)">
        <View class="w-[640px] rounded-lg border border-border bg-surface-sidebar py-1.5">
          <Tabs
            tabs={tabs()}
            selected={selected()}
            onSelect={selected.set}
            onClose={(id) => tabs.set(tabs().filter((t) => t.id !== id))}
            accessibilityLabel="Panel tabs"
            testID="tabs"
            actions={<IconButton icon="plus" size="small" strokeWidth={2.4} accessibilityLabel="New tab" />}
            tabMenuWidth={240}
            tabMenu={(tab) => (
              <>
                <MenuItem label="Copy path" icon="copy" testID="tab-menu-copy" />
                <MenuSeparator />
                <MenuItem label="Close tab" icon="x" testID="tab-menu-close" onSelect={() => tabs.set(tabs().filter((t) => t.id !== tab.id))} />
              </>
            )}
          />
        </View>
        <Caption testID="tabs-value">{`selected: ${selected()} · open: ${tabs().length}`}</Caption>
      </Section>
      <Section title="Status marks on the glyph (StatusIcon: running ring, needs-input alert, failed and attention dots)">
        <StatusTabsDemo />
      </Section>
      <Section title="ScrollArea">
        <View class="w-[420px] flex-row">
          <ScrollArea class="h-40 flex-1 rounded-lg border border-border bg-surface1" contentClass="py-1" testID="scroll-area">
            <Each of={Array.from({ length: 30 }, (_, i) => `Row ${i + 1}`)}>
              {(r) => (
                <View class="px-3 py-1.5">
                  <UiText size="sm">{r()}</UiText>
                </View>
              )}
            </Each>
          </ScrollArea>
        </View>
      </Section>
    </View>
  );
}

/** The panel's session tabs (workspace-tab-presentation.tsx `statusBucket`): each mark, the active one on `surface2`. */
function StatusTabsDemo() {
  const selected = signal("st-running");
  const tabs: TabItem[] = [
    { id: "st-running", label: "Side chat", icon: "opencode", status: "running", closable: true, menu: false, testID: "st-running" },
    { id: "st-needs", label: "Pick a caching strategy", icon: "opencode", status: "needs_input", closable: true, menu: false, testID: "st-needs" },
    { id: "st-failed", label: "Upgrade the ORM", icon: "opencode", status: "failed", closable: true, menu: false, testID: "st-failed" },
    { id: "st-attention", label: "Explain the event bus", icon: "opencode", status: "attention", unread: true, closable: true, menu: false, testID: "st-attention" },
    { id: "st-idle", label: "Draft the update", icon: "opencode", status: null, closable: true, menu: false, testID: "st-idle" },
  ];
  return (
    <View class="w-[900px] rounded-lg border border-border bg-surface-sidebar py-1.5">
      <Tabs tabs={tabs} selected={selected()} onSelect={selected.set} accessibilityLabel="Session tabs" testID="status-tabs" />
    </View>
  );
}

export function SettingsPage() {
  const notify = signal(true);
  const sounds = signal(false);
  const send = signal<"enter" | "mod-enter">("enter");
  return (
    <View class="w-[640px]">
      <SettingsSection title="General" trailing={<Button variant="ghost" size="xs">Reset</Button>}>
        <SettingsCard>
          <SettingsSwitch label="Notifications" hint="Notify when an agent finishes." value={notify()} onChange={notify.set} testID="settings-notify" />
          <SettingsSwitch label="Sounds" value={sounds()} onChange={sounds.set} />
          <SettingsSelect
            label="Send with"
            value={send()}
            options={[
              { label: "Enter", value: "enter" },
              { label: "⌘ Enter", value: "mod-enter" },
            ]}
            onChange={send.set}
            testID="settings-send"
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Advanced">
        <SettingsCard>
          <SettingsRow label="Daemon port" error="Port 0 is not allowed.">
            <UiText size="base" mono>0</UiText>
          </SettingsRow>
          <SettingsRow label="Version" hint="Hoorse nsh">
            <UiText size="base" color="foreground-muted">0.1.0</UiText>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      <Caption testID="settings-value">{`notify: ${notify() ? "on" : "off"} · send: ${send()}`}</Caption>
    </View>
  );
}

const FILES = ["App.tsx", "index.ts", "main.rs", "go.mod", "styles.css", "README.md", "package.json", "Dockerfile", "photo.png", "unknown.xyz", "script.py", "schema.graphql"];

export function IdentityPage() {
  return (
    <View class="gap-6">
      <Section title="ProjectIcon: sizes and identity colors">
        <Row>
          <ProjectIcon initial="P" identityKey="local:hoorse" size={16} />
          <ProjectIcon initial="P" identityKey="local:hoorse" size={20} />
          <ProjectIcon initial="P" identityKey="local:hoorse" size={24} textSize="base" />
          <ProjectIcon initial="P" identityKey="local:hoorse" size={40} textSize="xl" />
          <Caption>{`local:hoorse → ${deriveIdentityColorName("local:hoorse")}`}</Caption>
        </Row>
        <Row>
          <Each of={IDENTITY_COLOR_NAMES as unknown as string[]}>
            {(c) => (
              <View class="items-center gap-1">
                <ProjectIcon initial={c().charAt(0).toUpperCase()} identityKey={c()} color={c() as (typeof IDENTITY_COLOR_NAMES)[number]} size={24} textSize="base" />
                <Caption>{c()}</Caption>
              </View>
            )}
          </Each>
        </Row>
      </Section>
      <Section title="FileIcon (material-icon-theme, chroma 0.65)">
        <Row>
          <Each of={FILES}>
            {(f) => (
              <View class="flex-row items-center gap-1.5">
                <FileIcon fileName={f()} size={16} />
                <UiText size="sm" color="foreground-muted">{f()}</UiText>
              </View>
            )}
          </Each>
        </Row>
      </Section>
    </View>
  );
}