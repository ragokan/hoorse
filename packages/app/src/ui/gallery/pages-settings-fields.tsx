// Gallery page for the settings fields: the TextField boxes the settings pages draw (font family / size, a
// number committed on blur, add host, rename) with their input props, and code text at the code face's weight.
import { signal, View } from "nsh";
import { codeFontWeight, monoFont } from "../appearance/store";
import { TextField } from "../controls/fields";
import { UiText } from "../text";
import { Caption, Row, Section } from "./parts";

function SettingsFields() {
  const fontSize = signal("13");
  const count = signal("10000");
  const committed = signal("10000");
  const host = signal("");
  const name = signal("Fix the composer");
  return (
    <View class="gap-3">
      <Row>
        <TextField chrome="settings" value={fontSize()} onChange={fontSize.set} keyboardType="number-pad" align="right" accessibilityLabel="Code size" class="w-16" testID="field-size" />
      </Row>
      <Row>
        <TextField
          size="sm"
          value={count()}
          onChange={(v) => count.set(v.replace(/[^\d]/g, ""))}
          onBlur={() => committed.set(count())}
          onSubmit={() => committed.set(count())}
          keyboardType="number-pad"
          selectTextOnFocus
          align="right"
          accessibilityLabel="Line count"
          class="w-28"
          testID="field-number"
        />
        <Caption testID="field-committed">{`committed ${committed()}`}</Caption>
      </Row>
      <Row>
        <TextField chrome="sheet" value={host()} onChange={host.set} placeholder="192.168.0.20" keyboardType="url" accessibilityLabel="Host" class="w-[280px]" testID="field-sheet" />
        <TextField chrome="rename" value={name()} onChange={name.set} accessibilityLabel="Session name" class="w-[280px]" testID="field-rename" />
      </Row>
      <Row>
        <TextField chrome="settings" value="read only, full opacity" readonly accessibilityLabel="Read only" class="w-[280px]" testID="field-readonly" />
        <TextField value="disabled, dimmed" disabled size="sm" accessibilityLabel="Disabled" class="w-[280px]" testID="field-disabled" />
      </Row>
    </View>
  );
}

export function SettingsFieldsPage() {
  return (
    <View class="gap-6">
      <Section title="TextField boxes: settings (size), sm (a number), sheet (add host), rename">
        <SettingsFields />
      </Section>
      <Section title="Code text at the code face's weight">
        <Row>
          <UiText size="code" mono testID="mono-sample">
            const amount = cents / 100;
          </UiText>
          <Caption testID="mono-weight">{`${monoFont().family} · weight ${codeFontWeight() ?? "none"}`}</Caption>
        </Row>
      </Section>
    </View>
  );
}