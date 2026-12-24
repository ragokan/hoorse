// The GenUI tool-part renderer: replays a render_spec call's spec (including earlier patches under
// the same title) or a show_widget/edit_widget call's latest widget HTML from the session's stored
// tool calls, then draws it. Loaded lazily by slot.tsx on the first GenUI tool part.
import { computed, View, type JSX } from "nsh";
import { isRecord } from "@hoorse/protocol/guards";
import {
  genuiToolName,
  specOfCall,
  widgetAfter,
  widgetSuperseded,
  type GenuiSpec,
  type GenuiTickInput,
  type StoredGenuiCall,
} from "@hoorse/protocol/trustme/genui";
import { useTimeline } from "../../features/timeline/view-state";
import { UiText } from "../../ui";
import { RenderSpecCard } from "./components";
import type { GenuiSlotProps } from "./contract";
import { requestTick, watchGenuiTicks } from "./ticks";
import { WidgetCard } from "./WidgetCard";

function parseIds(props: GenuiSlotProps): { messageId: string; partId: string } {
  const marker = ":tool:";
  const at = props.itemId.indexOf(marker);
  if (at < 0) return { messageId: props.messageId ?? "", partId: props.itemId };
  return {
    messageId: props.messageId ?? props.itemId.slice(0, at),
    partId: props.itemId.slice(at + marker.length),
  };
}

function titleFromInput(input: unknown): string {
  return isRecord(input) && typeof input.title === "string" ? input.title : "";
}

export function GenuiTool(props: GenuiSlotProps): JSX.Element {
  const env = useTimeline();
  watchGenuiTicks(env.host);
  const ids = () => parseIds(props);

  // The session's stored GenUI calls, oldest first, with the live call appended if its message has
  // not caught up with the running tool part yet.
  const calls = (): StoredGenuiCall[] => {
    const list: StoredGenuiCall[] = [];
    for (const message of env.timeline.messages()) {
      if (message.type !== "assistant") continue;
      for (const part of message.content) {
        if (part.type !== "tool") continue;
        const kind = genuiToolName(part.name);
        if (!kind || kind === "read_me") continue;
        const state = part.state;
        if (!isRecord(state) || state.status === "streaming" || !isRecord(state.input)) continue;
        list.push({
          name: part.name,
          toolUseId: part.id,
          input: state.input,
          messageId: message.id,
          failed: state.status === "error",
        });
      }
    }
    const partId = ids().partId;
    if (!list.some((call) => call.toolUseId === partId) && isRecord(props.args)) {
      list.push({
        name: props.toolName,
        toolUseId: partId,
        input: props.args,
        messageId: ids().messageId,
        failed: props.status === "failed",
      });
    }
    return list;
  };

  const messageMetadata = () => {
    const messageId = ids().messageId;
    const message = env.timeline.messages().find((item) => item.id === messageId);
    return message?.metadata;
  };
  const sendMessage = async (text: string) => {
    await env.host.sendPrompt(env.timeline.sessionID, { text, files: [] });
  };
  const onTick = (input: GenuiTickInput) => requestTick(env.host, input);

  if (props.toolName === "render_spec") {
    const title = () => titleFromInput(calls().find((entry) => entry.toolUseId === ids().partId)?.input ?? props.args);
    const failed = () => props.status === "failed";
    // Replayed on every timeline update, into a new object each time: only a changed spec draws the card again, or its open
    // tabs and focused fields would reset while the agent goes on writing.
    const spec = computed((): GenuiSpec | undefined => specOfCall(calls(), ids().partId), {
      equals: (before, after) => JSON.stringify(before) === JSON.stringify(after),
    });
    const hasSpec = () => Object.keys(spec()?.elements ?? {}).length > 0;
    return (
      <View>
        <If
          when={!failed() && hasSpec()}
          else={
            <View class="my-2" testID={`genui-spec-note-${ids().partId}`}>
              <UiText size="sm" color="foreground-muted">
                {failed() ? "This card had a problem and was not shown." : "This card is still being drawn."}
              </UiText>
            </View>
          }
        >
          <Each of={[spec()!]}>
            {(shown) => (
              <RenderSpecCard
                title={title()}
                spec={shown()}
                sessionId={env.timeline.sessionID}
                partId={ids().partId}
                messageId={ids().messageId}
                metadata={messageMetadata}
                onSendMessage={sendMessage}
                onTick={onTick}
              />
            )}
          </Each>
        </If>
      </View>
    );
  }

  // show_widget / edit_widget: the widget after this call, or the failed-update note for an edit
  // that did not apply. A widget replaced by a later call of the same title in the same answer is hidden.
  const widget = computed((): { title: string; html: string; kind: "show" | "edit"; hidden: boolean } => {
    const list = calls();
    const partId = ids().partId;
    const call = list.find((entry) => entry.toolUseId === partId);
    const input = call?.input ?? props.args;
    const kind = props.toolName === "edit_widget" ? "edit" : "show";
    const code = widgetAfter(list, partId);
    const fallback = kind === "show" && isRecord(input) && typeof input.html === "string" ? input.html : "";
    return {
      title: titleFromInput(input),
      html: code ?? fallback,
      kind,
      hidden: widgetSuperseded(list, partId),
    };
  });
  return (
    <View>
      <If when={!widget().hidden}>
        <WidgetCard
          title={widget().title}
          html={widget().html}
          kind={widget().kind}
          status={props.status}
          sessionId={env.timeline.sessionID}
          hostId={env.host.id}
          partId={ids().partId}
        />
      </If>
    </View>
  );
}
