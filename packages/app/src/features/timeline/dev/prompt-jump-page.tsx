// The Jump to earlier prompt picker over a session of `total` prompts, the newest first in the list (the
// index holds them oldest first, as the chat does). PromptJumpEntry (150) and PromptJumpLongEntry (1,000) mount it.
import { signal, Text, View } from "nsh";
import type { ChatPromptIndex } from "../outline/model";
import { PromptJumpPicker } from "../outline/jump-picker";
import { mountDev } from "../../../testing/dev-window";

const TOPICS = ["dashboard", "login flow", "changelog", "jitter chart", "sidebar filter"];

export function promptIndex(total: number): ChatPromptIndex {
  return {
    epoch: `prompt-jump-${total}`,
    prompts: Array.from({ length: total }, (_, i) => {
      const n = i + 1;
      const text = `prompt ${n} of ${total}: ${TOPICS[i % TOPICS.length]} work, then check the results and write a short summary of what changed.`;
      return {
        messageID: `msg_${String(n).padStart(6, "0")}`,
        timestamp: new Date(Date.UTC(2026, 11, 1) + n * 60_000).toISOString(),
        preview: text.slice(0, 120),
        text,
      };
    }),
  };
}

function Page(props: { total: number }) {
  const index = promptIndex(props.total);
  const jumped = signal("none");
  const closed = signal(false);
  return (
    <View class="flex-1 bg-surface0">
      <PromptJumpPicker
        index={index}
        loading={false}
        failed={false}
        retry={() => {}}
        jump={(messageID) => jumped.set(messageID)}
        onClose={() => closed.set(true)}
      />
      <View testID="prompt-jump-result" class="absolute bottom-2 left-2">
        <Text class="text-foreground-muted">{`jumped ${jumped()}`}</Text>
        <Text class="text-foreground-muted">{closed() ? "closed" : "open"}</Text>
      </View>
    </View>
  );
}

/** Mounts the page over `total` prompts in a window of `size` points. */
export function mountPromptJump(total: number, size = { width: 1100, height: 900 }) {
  mountDev("Prompt jump dev", size.width, size.height, () => <Page total={total} />);
}
