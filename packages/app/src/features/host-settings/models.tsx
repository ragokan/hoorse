// Host › Models (models/settings-page.tsx ModelsSettingsPage): the control folder's selectable models,
// grouped by provider, with their id, thinking levels and limits. Over `modelsSettings(host)`.
import { List, View } from "nsh";
import type { HostStore } from "../../core";
import { modelLimits, modelsSettings, modelVariantsLabel, retainWhileMounted, settingsError, type ModelGroup } from "../../core/ext";
import { SettingsInfoTip } from "../hosts/pages";
import { Alert, Button, SettingsCard, SettingsRow, SettingsSection, UiText } from "../../ui";
import { useHost } from "./shared";

const MODELS_INFO =
  "Available models from this host’s OpenCode catalog and global config. Models disabled in config or from excluded providers are not listed.";

export function ModelsPage(props: { hostId?: string }) {
  const host = useHost(props.hostId);
  return <If when={host()}>{(current) => <ModelsContent host={current()} />}</If>;
}

function ModelsContent(props: { host: HostStore }) {
  const models = retainWhileMounted(modelsSettings(props.host));
  const state = () => models.state();
  return (
    <View testID="host-settings-models">
      <SettingsSection title="Models" info={<SettingsInfoTip title="Models" info={MODELS_INFO} />}>
        <If when={state().phase === "error"}>
          <Alert variant="error" title="Could not load models" description={settingsError((state() as { error: unknown }).error)} testID="models-error">
            <Button variant="outline" onPress={() => void models.refresh()}>
              Retry
            </Button>
          </Alert>
        </If>
        <If when={state().phase === "disconnected"}>
          <Alert title="Host is offline" description="Models will appear when this host reconnects" testID="models-offline" />
        </If>
        <If when={state().phase === "loading" && !state().data}>
          <UiText size="sm" color="foreground-muted" class="mt-1">
            Loading models…
          </UiText>
        </If>
        <Each of={state().data ?? []} key={(group) => group.id}>
          {(group) => <ProviderGroup group={group()} />}
        </Each>
        <If when={state().phase === "ready" && (state().data ?? []).length === 0}>
          <SettingsRow label="No available models" />
        </If>
      </SettingsSection>
    </View>
  );
}

function ProviderGroup(props: { group: ModelGroup }) {
  return (
    <SettingsSection title={props.group.name} testID={`model-provider-${props.group.id}`}>
      <SettingsCard>
        <List viewport="parent" each={props.group.models} keyExtractor={(model) => `${model.providerID}/${model.id}`} estimatedItemSize={96}>
          {(model, index) => (
            <View class={index() === 0 ? undefined : "border-t border-border"}>
            <SettingsRow
              class="border-t-0"
              label={model().name}
              hint={
                <View class="gap-1">
                  <UiText size="sm" color="foreground-muted" class="mt-1">{`${model().providerID}/${model().id}`}</UiText>
                  <UiText size="sm" color="foreground-muted" class="mt-1">
                    {`Variants: ${modelVariantsLabel(model()) ?? "None"}`}
                  </UiText>
                  <If when={modelLimits(model()).length > 0}>
                    <UiText size="sm" color="foreground-muted" class="mt-1">
                      {modelLimits(model()).join(" · ")}
                    </UiText>
                  </If>
                </View>
              }
              testID={`model-${model().providerID}-${model().id}`}
            />
            </View>
          )}
        </List>
      </SettingsCard>
    </SettingsSection>
  );
}