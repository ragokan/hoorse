// Dev entry for tool-details.test.tsx: the expanded details of each kind of tool call, one under another.
import { mount, Scroll, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppearanceProvider } from "../../../ui/appearance";
import { ToolCallDetailsContent } from "../rows/tool-call-details";

function Page() {
  return (
    <View class="flex-1 bg-surface0">
      <Scroll class="flex-1">
        <View class="w-full self-center gap-6 px-4 py-4" style={{ maxWidth: 820 }}>
          <ToolCallDetailsContent toolName="task" detail={{ type: "sub_agent", description: "Find the retry code", host: "build-box", prompt: "Search src for retry loops" }} />
          <ToolCallDetailsContent
            toolName="grep"
            detail={{
              type: "search",
              query: "retry",
              content: "src/a.ts:12: retry()",
            }}
          />
          <ToolCallDetailsContent toolName="notify" detail={{ type: "plain_text", label: "Note", text: "plain-text-body" }} />
          <ToolCallDetailsContent toolName="read" detail={{ type: "read", filePath: "/repo/src/c.ts", content: "const first = 1;\nconst second = 2;", offset: 40 }} />
          <ToolCallDetailsContent toolName="subagent_send" detail={{ type: "unknown", input: { sessionID: "ses_9", prompt: "Hoorse-prompt-body", delivery: "queue" }, output: null }} />
          <ToolCallDetailsContent toolName="custom_tool" detail={{ type: "unknown", input: { alpha: 1 }, output: { beta: "two" } }} />
        </View>
      </Scroll>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Tool detail kinds dev" defaultSize={{ width: 1100, height: 1600 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <Page />
    </AppearanceProvider>
  </Window>
));
