// The new agent dialog: name, picture, model and optional instructions. The daemon makes the agent with the caller as
// its owner (`trustme.agent.create`); the dialog then opens its conversation.
import { signal, View } from "nsh";
import { isCompact } from "../../../app";
import type { HostStore } from "../../../core";
import { FormDialog, FormField, TextField } from "../../../ui";
import { openAgentSession } from "../open";
import type { PictureChoice } from "../settings/draft";
import { AGENT_COLORS, DEFAULT_APPEARANCE } from "../settings/appearance";
import { loadModelChoices, ModelFields } from "../settings/general";
import { DEFAULT_MODEL_ID } from "../settings/model-options";
import { PicturePicker } from "../settings/picture";
import { createAgent, refreshAgents } from "../settings/rpc";
import type { CreateAgentInput } from "../settings/types";

interface NewAgentTarget {
  id: number;
  host: HostStore;
}
let nextId = 1;
const target = signal<NewAgentTarget | null>(null);
const open = signal(false);

/**
 * Opens the new agent dialog on a host (the sidebar's New agent row).
 * @public
 */
export function openNewAgent(host: HostStore): void {
  target.set({ id: nextId++, host });
  open.set(true);
}

export function TrustmeNewAgentHost() {
  return (
    <Each of={target() ? [target()!] : []} key={(value) => String(value.id)}>
      {(value) => (
        <NewAgentDialog
          host={value().host}
          open={open()}
          onClose={() => open.set(false)}
          onDismiss={() => {
            if (target()?.id === value().id) target.set(null);
          }}
        />
      )}
    </Each>
  );
}

/** A colour from the name, so two agents made without picking one don't look alike. */
function colorFor(name: string): string {
  let hash = 0;
  for (const character of name) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return AGENT_COLORS[hash % AGENT_COLORS.length]!;
}

function NewAgentDialog(props: { host: HostStore; open: boolean; onClose: () => void; onDismiss: () => void }) {
  const name = signal("");
  const picture = signal<PictureChoice | null>(null);
  const modelId = signal(DEFAULT_MODEL_ID);
  const variant = signal("high");
  const instructions = signal("");
  const saving = signal(false);
  const error = signal<string | null>(null);
  const choices = loadModelChoices(props.host, undefined);
  const create = () => {
    if (saving() || !name().trim()) return;
    saving.set(true);
    error.set(null);
    void (async () => {
      try {
        const pick: PictureChoice = picture() ?? { kind: "glyph", glyph: DEFAULT_APPEARANCE.glyph, color: colorFor(name().trim()) };
        const input: CreateAgentInput = {
          name: name().trim(),
          model: variant() ? `${modelId()}#${variant()}` : modelId(),
          ...(pick.kind === "glyph" ? { icon: pick.glyph, color: pick.color } : { image: pick.image }),
          ...(instructions().trim() ? { instructions: instructions() } : {}),
        };
        const agent = await createAgent(props.host.api, input);
        await refreshAgents(props.host);
        props.onClose();
        await openAgentSession(props.host, agent);
      } catch (failure) {
        error.set(failure instanceof Error && failure.message ? failure.message : "Could not make the helper.");
      } finally {
        saving.set(false);
      }
    })();
  };
  return (
    <FormDialog
      open={props.open}
      onClose={props.onClose}
      onDismiss={props.onDismiss}
      title="New helper"
      subtitle="You will own it. You can share it later."
      maxWidth={560}
      snapPoints={["90%"]}
      pending={saving()}
      error={error()}
      errorTestID="trustme-new-agent-error"
      cancel={{ testID: "trustme-new-agent-cancel" }}
      submit={{ label: "Create helper", pendingLabel: "Creating...", onPress: create, disabled: !name().trim(), testID: "trustme-new-agent-create" }}
      testID="trustme-new-agent-dialog"
    >
      <View class="gap-4">
        <FormField label="Name">
          <TextField
            size={isCompact() ? "md" : "sm"}
            testID="trustme-new-agent-name"
            accessibilityLabel="Helper name"
            defaultValue=""
            onChange={(value) => name.set(value)}
            placeholder="Garden helper"
            maxLength={60}
            autoFocus
            disabled={saving()}
          />
        </FormField>
        <FormField label="Picture">
          <PicturePicker
            source={{ name: name() || "New helper", appearance: { glyph: DEFAULT_APPEARANCE.glyph, color: picture() ? DEFAULT_APPEARANCE.color : colorFor(name().trim() || "New helper") } }}
            value={picture()}
            onChange={(value) => picture.set(value)}
            testID="trustme-new-agent-picture"
          />
        </FormField>
        <ModelFields
          choices={choices()}
          modelId={modelId()}
          variant={variant()}
          onModel={(id) => modelId.set(id)}
          onVariant={(value) => variant.set(value)}
          testID="trustme-new-agent"
        />
        <FormField label="Instructions (optional)" hint="What this helper is for. You can change it later in its settings.">
          <TextField
            multiline
            testID="trustme-new-agent-instructions"
            accessibilityLabel="Instructions"
            defaultValue=""
            onChange={(value) => instructions.set(value)}
            style={{ minHeight: 120 }}
            disabled={saving()}
          />
        </FormField>
      </View>
    </FormDialog>
  );
}