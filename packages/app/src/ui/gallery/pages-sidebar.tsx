// Gallery page for the sidebar round: the inline rename field, the bare input, ProjectIcon's point sizes and a
// ScrollArea without its bar.
import { signal, View } from "nsh";
import { Button } from "../controls/button";
import { BareInput, InlineTextField } from "../controls/inline-input";
import { ScrollArea } from "../controls/layout";
import { ProjectIcon } from "../controls/project-icon";
import { Icon } from "../icons/Icon";
import { UiText } from "../text";
import { Caption, Row, Section } from "./parts";

/**
 * A project favicon as the daemon sends it (`data:image/svg+xml;base64,`): a black mark that its
 * `@media (prefers-color-scheme: dark)` block turns white. The dark app shows the white one.
 */
export const DARK_SCHEME_FAVICON = `data:image/svg+xml;base64,${btoa(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><style>.mark{fill:black}@media (prefers-color-scheme:dark){.mark{fill:white}}</style><rect class="mark" x="4" y="4" width="24" height="24" rx="6"/></svg>',
)}`;

function RenameDemo() {
  const title = signal("Fix the flaky login test");
  const editing = signal(false);
  const outcome = signal("none");
  return (
    <View class="gap-2">
      <View class="h-9 w-[320px] flex-row items-center gap-2 rounded-(--radius-control) bg-surface-sidebar px-3">
        <Icon name="message-square" size={14} color="foreground-muted" />
        <View class="h-5 min-w-0 flex-1 justify-center">
          <If
            when={editing()}
            else={
              <UiText numberOfLines={1} testID="rename-title">
                {title()}
              </UiText>
            }
          >
            <InlineTextField
              initialValue={title()}
              accessibilityLabel="Session title"
              placeholder="Untitled session"
              testID="rename-field"
              onCommit={(text, via) => {
                title.set(text.trim() || title());
                outcome.set(`commit (${via})`);
                editing.set(false);
              }}
              onCancel={() => {
                outcome.set("cancel");
                editing.set(false);
              }}
            />
          </If>
        </View>
      </View>
      <Row>
        <Button size="sm" variant="outline" testID="rename-start" onPress={() => editing.set(true)}>
          Rename
        </Button>
        <Caption testID="rename-outcome">{`outcome: ${outcome()}`}</Caption>
      </Row>
    </View>
  );
}

export function SidebarKitPage() {
  const bare = signal("");
  return (
    <View class="gap-6">
      <Section title="InlineTextField (rename in place: Enter / blur commit, Escape cancels)">
        <RenameDemo />
      </Section>
      <Section title="BareInput (no chrome; the caller draws it)">
        <Row>
          <View class="w-[320px] border-b border-border py-1">
            <BareInput placeholder="Search sessions" accessibilityLabel="Bare input" testID="bare-input" class="w-full" onChange={(e) => bare.set(e.value)} />
          </View>
          <Caption testID="bare-value">{`value: ${bare()}`}</Caption>
        </Row>
      </Section>
      <Section title="ProjectIcon: the initial scales from its tile (12 on 16, 12 on 14, 16 on 24, 20 on 32)">
        <Row>
          <ProjectIcon initial="P" identityKey="local:hoorse" size={16} />
          <ProjectIcon initial="P" identityKey="local:hoorse" size={14} />
          <ProjectIcon initial="N" identityKey="local:nsh" size={24} />
          <ProjectIcon initial="N" identityKey="local:nsh" size={32} />
        </Row>
      </Section>
      <Section title="ProjectIcon: an SVG favicon's prefers-color-scheme rules follow the app (white mark in dark)">
        <Row>
          <View testID="favicon-dark-scheme">
            <ProjectIcon initial="F" identityKey="local:favicon" size={32} iconDataUri={DARK_SCHEME_FAVICON} />
          </View>
          <View testID="favicon-dark-scheme-small">
            <ProjectIcon initial="F" identityKey="local:favicon" size={16} iconDataUri={DARK_SCHEME_FAVICON} />
          </View>
        </Row>
      </Section>
      <Section title="ScrollArea scrollbar={false}">
        <View class="h-24 w-[320px] overflow-hidden rounded-(--radius-legacy-8) border border-border">
          <ScrollArea scrollbar={false} class="flex-1" contentClass="gap-1 p-2" testID="scroll-no-bar">
            {Array.from({ length: 12 }, (_, i) => (
              <UiText size="sm" color="foreground-muted">{`Row ${i + 1}`}</UiText>
            ))}
          </ScrollArea>
        </View>
      </Section>
    </View>
  );
}