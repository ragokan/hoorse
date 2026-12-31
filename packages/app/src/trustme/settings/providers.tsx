// Settings › Providers & Google, providers: the keys the instance's models and image generation run on. A key is
// write-only: it goes to the daemon on save, and only "Key saved" comes back. The AI Gateway (the instance's `aigateway`
// provider, image generation) holds its provider keys itself, so its row says it needs none and offers no key field. Testing a provider makes one real call.
import { cleanup, signal, View } from "nsh";
import { type HostStore, useCore } from "../../core";
import { Alert, Button, confirmDialog, FormField, SettingsCard, SettingsRow, SettingsSection, StatusBadge, TextField, toast, UiText } from "../../ui";
import { trustmeHost } from "../people/host";
import { lastTestLine, providerCopy } from "./format";
import { GoogleSection } from "./google";
import { trustmeSettings, type TrustmeSettingsStore } from "./store";
import type { ProviderView } from "@hoorse/protocol/trustme/views";

function KeyForm(props: { provider: () => ProviderView; store: TrustmeSettingsStore; onDone: () => void }) {
  const key = signal("");
  const pending = signal(false);
  const error = signal<string | null>(null);
  const id = () => props.provider().id;
  async function save() {
    const apiKey = key().trim();
    if (!apiKey || pending()) return;
    pending.set(true);
    error.set(null);
    try {
      await props.store.saveKey(id(), apiKey);
      key.set("");
      toast.show("Key saved");
      props.onDone();
    } catch (err) {
      error.set(err instanceof Error ? err.message : "Could not save the key.");
    } finally {
      pending.set(false);
    }
  }
  return (
    <View class="gap-3 px-4 pb-4" testID={`provider-form-${id()}`}>
      <FormField label={`New key for ${providerCopy(id()).title}`}>
        <TextField
          value={key()}
          onChange={(value) => key.set(value)}
          placeholder="Paste the key"
          masked
          autoCapitalize="none"
          autoCorrect={false}
          testID={`provider-key-${id()}`}
        />
      </FormField>
      <UiText size="base" color="foreground-muted">
        The key is saved on the host. It is never shown again.
      </UiText>
      <If when={error()}>
        <Alert variant="error" size="sm" description={error() ?? ""} />
      </If>
      <View class="flex-row gap-2">
        <Button variant="default" size="sm" loading={pending()} disabled={key().trim() === "" || pending()} testID={`provider-save-${id()}`} onPress={() => void save()}>
          Save key
        </Button>
        <Button variant="ghost" size="sm" disabled={pending()} testID={`provider-cancel-${id()}`} onPress={props.onDone}>
          Cancel
        </Button>
      </View>
    </View>
  );
}

type TestState = { kind: "idle" } | { kind: "running" } | { kind: "done"; ok: boolean; error?: string } | { kind: "failed"; message: string };

function testLine(state: TestState, provider: ProviderView): { text: string; destructive: boolean } {
  if (state.kind === "running") return { text: "Testing…", destructive: false };
  if (state.kind === "failed") return { text: `Couldn't run the test: ${state.message}`, destructive: true };
  if (state.kind === "done") {
    return state.ok ? { text: "Works: the provider answered.", destructive: false } : { text: `Failed: ${state.error ?? "no reason given"}`, destructive: true };
  }
  return { text: lastTestLine(provider.lastTest), destructive: false };
}

/** The row's badge: whether its key is saved, or, for one that needs none, whether the host has it set up. */
function keyBadge(provider: ProviderView): { label: string; variant: "success" | "muted" } {
  if (!provider.needsKey) return provider.configured ? { label: "No key needed", variant: "success" } : { label: "Not set up", variant: "muted" };
  return provider.configured ? { label: "Key saved", variant: "success" } : { label: "No key", variant: "muted" };
}

function ProviderRow(props: { provider: () => ProviderView; store: TrustmeSettingsStore }) {
  const editing = signal(false);
  const test = signal<TestState>({ kind: "idle" });
  const copy = () => providerCopy(props.provider().id);

  async function runTest() {
    if (props.provider().costsMoney) {
      const ok = await confirmDialog({
        title: `Test ${copy().title}?`,
        message: "This test makes one real call, and the provider bills it.",
        confirmLabel: "Test",
      });
      if (!ok) return;
    }
    test.set({ kind: "running" });
    try {
      test.set({ kind: "done", ...(await props.store.test(props.provider().id)) });
    } catch (err) {
      test.set({ kind: "failed", message: err instanceof Error ? err.message : "Test failed." });
    }
  }

  return (
    <View testID={`provider-${props.provider().id}`}>
      <SettingsRow label={copy().title} hint={copy().purpose} testID={`provider-row-${props.provider().id}`}>
        <StatusBadge label={keyBadge(props.provider()).label} variant={keyBadge(props.provider()).variant} />
      </SettingsRow>
      <View class="flex-row flex-wrap items-center justify-between gap-2 px-4 pb-4">
        <UiText size="base" color={testLine(test(), props.provider()).destructive ? "destructive" : "foreground-muted"} testID={`provider-test-line-${props.provider().id}`}>
          {testLine(test(), props.provider()).text}
        </UiText>
        <View class="flex-row gap-2">
          <Button variant="outline" size="sm" disabled={!props.provider().configured || test().kind === "running"} testID={`provider-test-${props.provider().id}`} onPress={() => void runTest()}>
            Test
          </Button>
          <If when={props.provider().needsKey}>
            <Button variant="default" size="sm" testID={`provider-set-${props.provider().id}`} onPress={() => editing.set(!editing())}>
              {props.provider().configured ? "Replace key" : "Set key"}
            </Button>
          </If>
        </View>
      </View>
      <If when={editing() && props.provider().needsKey}>
        <KeyForm provider={props.provider} store={props.store} onDone={() => editing.set(false)} />
      </If>
    </View>
  );
}

function ProvidersForm(props: { host: HostStore }) {
  const store = trustmeSettings(props.host);
  cleanup(store.retain());
  const providers = () => store.providers.data();
  return (
    <View class="gap-6" testID="providers-page">
      <SettingsSection title="Model providers" testID="providers-section">
        <SettingsCard>
          <If when={providers() !== undefined} else={<UiText size="base" color="foreground-muted" testID="providers-loading">Loading…</UiText>}>
            <Each of={providers() ?? []} key={(provider) => provider.id}>
              {(provider) => <ProviderRow provider={provider} store={store} />}
            </Each>
          </If>
        </SettingsCard>
      </SettingsSection>
      <GoogleSection host={props.host} />
    </View>
  );
}

export function ProvidersPage() {
  const core = useCore();
  const host = () => trustmeHost(core);
  return (
    <If when={host()} else={<UiText color="foreground-muted">Trustme is not connected yet.</UiText>}>
      {(connected) => <ProvidersForm host={connected()} />}
    </If>
  );
}