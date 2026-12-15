import { signal, View } from "nsh";
import { DropdownTrigger, Combobox, Select, type SelectOption } from "../controls/select";
import { FormField, SearchField, TextField } from "../controls/fields";
import { IconButton } from "../controls/icon-button";
import { SegmentedControl } from "../controls/segmented";
import { Menu, MenuItem } from "../controls/menu";
import { Icon } from "../icons/Icon";
import { UiText } from "../text";
import { Caption, Row, Section } from "./parts";

export function FieldsPage() {
  const name = signal("");
  const search = signal("");
  const notes = signal("Multi-line\ntext");
  const mode = signal<"build" | "plan" | "ask">("build");
  const view = signal<"list" | "grid">("list");
  return (
    <View class="gap-6">
      <Section title="TextField: sizes and states">
        <View class="w-[420px] gap-3">
          <TextField size="xs" placeholder="xs field" accessibilityLabel="xs field" />
          <TextField size="sm" placeholder="sm field" accessibilityLabel="sm field" />
          <TextField value={name()} onChange={name.set} placeholder="md field (type here)" accessibilityLabel="Name" testID="field-name" />
          <TextField
            placeholder="With icons"
            accessibilityLabel="With icons"
            leading={<Icon name="globe" size={16} color="foreground-muted" />}
            trailing={<IconButton icon="x" size="small" accessibilityLabel="Clear" />}
          />
          <TextField value="secret" masked accessibilityLabel="Password" />
          <TextField value="Disabled" disabled accessibilityLabel="Disabled" />
          <TextField value="const x = 1;" mono accessibilityLabel="Code" />
          <Caption testID="field-name-echo">{`name: ${name()}`}</Caption>
        </View>
      </Section>
      <Section title="FormField, multiline TextField, SearchField">
        <View class="w-[420px] gap-4">
          <FormField label="Host" hint="A hostname or IP address.">
            <TextField placeholder="localhost" accessibilityLabel="Host" />
          </FormField>
          <FormField label="Port" error="Port must be a number.">
            <TextField value="abc" accessibilityLabel="Port" />
          </FormField>
          <TextField multiline value={notes()} onChange={notes.set} accessibilityLabel="Notes" />
          <SearchField value={search()} onChange={search.set} placeholder="Search projects" testID="search" clearTestID="search-clear" />
        </View>
      </Section>
      <Section title="SegmentedControl">
        <SegmentedControl
          options={[
            { value: "build", label: "Build", icon: "wrench", testID: "seg-build" },
            { value: "plan", label: "Plan", icon: "list-tree", testID: "seg-plan" },
            { value: "ask", label: "Ask", testID: "seg-ask" },
          ]}
          value={mode()}
          onChange={mode.set}
          testID="seg-mode"
        />
        <Row>
          <SegmentedControl size="xs" options={[{ value: "list", label: "List" }, { value: "grid", label: "Grid" }]} value={view()} onChange={view.set} />
          <SegmentedControl
            size="sm"
            options={[
              { value: "list", label: "List", icon: "list-tree" },
              { value: "grid", label: "Grid", icon: "sidebar" },
            ]}
            value={view()}
            onChange={view.set}
          />
          <Caption testID="seg-value">{`mode: ${mode()}`}</Caption>
        </Row>
      </Section>
    </View>
  );
}

const MODELS: SelectOption[] = [
  { value: "opus", label: "Claude Opus", description: "Most capable", group: "Anthropic" },
  { value: "sonnet", label: "Claude Sonnet", description: "Balanced", group: "Anthropic" },
  { value: "gpt", label: "GPT-5", group: "OpenAI" },
  { value: "gemini", label: "Gemini Pro", group: "Google", disabled: true },
];

const DIRS: SelectOption[] = [
  { value: "src", label: "src", icon: "folder" },
  { value: "docs", label: "docs", icon: "folder" },
  { value: "readme", label: "README.md", icon: "file" },
  { value: "pkg", label: "package.json", icon: "file" },
];

export function SelectsPage() {
  const model = signal<string | null>("sonnet");
  const empty = signal<string | null>(null);
  const dirs = signal<string[]>([]);
  const branch = signal("main");
  return (
    <View class="gap-6">
      <Section title="Select (field trigger)">
        <View class="w-[360px] gap-3">
          <FormField label="Model">
            <Select options={MODELS} value={model()} onChange={model.set} accessibilityLabel="Model" testID="select-model" />
          </FormField>
          <Select options={MODELS} value={empty()} onChange={empty.set} placeholder="Choose a model" size="sm" accessibilityLabel="Model (sm)" searchable searchTestID="select-sm-search" testID="select-sm" />
          <Select options={MODELS} value={null} onChange={() => {}} placeholder="Loading…" loading accessibilityLabel="Loading" />
          <Select options={MODELS} value="opus" onChange={() => {}} disabled accessibilityLabel="Disabled" />
          <Caption testID="select-value">{`model: ${model() ?? "none"} · sm: ${empty() ?? "none"}`}</Caption>
        </View>
      </Section>
      <Section title="Combobox (multiple)">
        <View class="w-[360px] gap-3">
          <Combobox options={DIRS} value={dirs()} onChange={dirs.set} multiple placeholder="Add paths…" accessibilityLabel="Paths" testID="combo" inputTestID="combo-input" />
          <Caption testID="combo-value">{`paths: ${dirs().join(", ") || "none"}`}</Caption>
        </View>
      </Section>
      <Section title="DropdownTrigger">
        <Row>
          <Menu trigger={<DropdownTrigger label={branch()} leading={<Icon name="git-branch" size={14} color="foreground-muted" />} />} testID="branch-menu">
            <Each of={["main", "develop", "feature/ui"]}>
              {(b) => <MenuItem label={b()} role="menuitemradio" selected={branch() === b()} onSelect={() => branch.set(b())} testID={`branch-${b()}`} />}
            </Each>
          </Menu>
          <DropdownTrigger label="xs trigger" size="xs" />
          <DropdownTrigger label="md trigger" size="md" />
          <DropdownTrigger label="Disabled" disabled />
          <UiText size="sm" color="foreground-muted" testID="branch-value">{`branch: ${branch()}`}</UiText>
        </Row>
      </Section>
    </View>
  );
}