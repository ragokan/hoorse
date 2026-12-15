// The settings sheet's General tab (also the model fields of the new agent dialog): name, picture, model and thinking.
import { signal, View, type Accessor } from "nsh";
import { isCompact } from "../../../app";
import type { HostStore } from "../../../core";
import { FormField, Select, TextField, UiText } from "../../../ui";
import { choicesFromCatalog, FALLBACK_MODELS, withCurrent, type ModelChoice } from "./model-options";
import { Segments } from "./segments";
import { PicturePicker, type PictureSource } from "./picture";
import type { PictureChoice } from "./draft";

/** The instance's models for a folder; its own list until the catalog answers, and when it can't. */
export function loadModelChoices(host: HostStore, directory: string | undefined): Accessor<readonly ModelChoice[]> {
  const choices = signal<readonly ModelChoice[]>(FALLBACK_MODELS);
  if (directory) {
    void host.api
      .models(directory)
      .then((catalog) => choices.set(choicesFromCatalog(catalog)))
      .catch(() => undefined);
  }
  return choices;
}

export function ModelFields(props: {
  choices: readonly ModelChoice[];
  modelId: string;
  variant: string;
  onModel: (id: string) => void;
  onVariant: (variant: string) => void;
  testID: string;
}) {
  const current = () => props.choices.find((choice) => choice.id === props.modelId);
  const levels = () => current()?.variants ?? [];
  return (
    <View class="gap-3">
      <FormField label="Model">
        <Select
          options={props.choices.map((choice) => ({ value: choice.id, label: choice.label }))}
          value={props.modelId}
          onChange={(id) => {
            props.onModel(id);
            const next = props.choices.find((choice) => choice.id === id);
            if (next && props.variant && !next.variants.includes(props.variant)) props.onVariant(next.variants.includes("high") ? "high" : (next.variants[0] ?? ""));
          }}
          accessibilityLabel="Model"
          title="Model"
          size="md"
          testID={`${props.testID}-model`}
        />
      </FormField>
      <If when={levels().length > 0}>
        <FormField label="Thinking">
          <Segments
            label="Thinking"
            value={props.variant || "default"}
            options={[{ value: "default", label: "Default" }, ...levels().map((level) => ({ value: level, label: level, testID: `${props.testID}-thinking-${level}` }))]}
            onChange={(level) => props.onVariant(level === "default" ? "" : level)}
            testID={`${props.testID}-thinking`}
          />
        </FormField>
      </If>
    </View>
  );
}

export function GeneralTab(props: {
  host: HostStore;
  directory: string;
  source: PictureSource;
  name: Accessor<string>;
  onName: (name: string) => void;
  picture: Accessor<PictureChoice | null>;
  onPicture: (picture: PictureChoice) => void;
  model: { modelId: Accessor<string>; variant: Accessor<string>; onModel: (id: string) => void; onVariant: (variant: string) => void };
  disabled: boolean;
}) {
  const choices = loadModelChoices(props.host, props.directory);
  const shown = () => withCurrent(choices(), props.model.modelId());
  return (
    <View class="gap-4" testID="trustme-settings-general">
      <FormField label="Name">
        <TextField
          size={isCompact() ? "md" : "sm"}
          testID="trustme-settings-name"
          accessibilityLabel="Agent name"
          defaultValue={props.name()}
          onChange={props.onName}
          maxLength={60}
          disabled={props.disabled}
        />
      </FormField>
      <FormField label="Picture">
        <PicturePicker source={props.source} value={props.picture()} onChange={props.onPicture} testID="trustme-settings-picture" />
      </FormField>
      <ModelFields
        choices={shown()}
        modelId={props.model.modelId()}
        variant={props.model.variant()}
        onModel={props.model.onModel}
        onVariant={props.model.onVariant}
        testID="trustme-settings"
      />
      <UiText size="sm" color="foreground-muted">
        The model and thinking level apply from the agent's next turn.
      </UiText>
    </View>
  );
}