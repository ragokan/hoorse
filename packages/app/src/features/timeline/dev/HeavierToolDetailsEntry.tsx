// Dev entry for session-heavier-weights.test.tsx: a tool call's detail sections as the session stream draws them (inside
// `HeavierTextProvider`): a tool's JSON input and output, a script and its output, a fetch's result, a generated image's
// prompt and an error. Each section's code takes the heavier face (semibold at least), not the regular one.
import { mount, Scroll, View } from "nsh";
import { Window } from "nsh/desktop";
import { HeavierTextProvider } from "../../../ui";
import { AppearanceProvider } from "../../../ui/appearance";
import { ToolCallDetailsContent } from "../rows/tool-call-details";

function Page() {
  return (
    <View class="flex-1 bg-surface0">
      <Scroll class="flex-1">
        <View class="w-full self-center gap-6 px-4 py-4" style={{ maxWidth: 820 }}>
          <ToolCallDetailsContent
            toolName="execute"
            detail={{
              type: "unknown",
              input: { query: "heavier-input" },
              output: { rows: "heavier-output" },
              script: { code: "heavier-script-code", output: "heavier-script-output" },
            }}
            errorText="heavier-error-text"
          />
          <ToolCallDetailsContent toolName="webfetch" detail={{ type: "fetch", url: "https://example.com/heavier", result: "heavier-fetch-result" }} />
          <ToolCallDetailsContent
            toolName="image"
            detail={{ type: "generated_media", media: "image", phase: "saved", paths: ["heavier-media-path.png"], prompt: "heavier-media-prompt", output: "heavier-media-output" }}
          />
        </View>
      </Scroll>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Heavier tool details dev" defaultSize={{ width: 1100, height: 1200 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <HeavierTextProvider>
        <Page />
      </HeavierTextProvider>
    </AppearanceProvider>
  </Window>
));
