// Dev entry for the Project view over the Board fixture (northwind/projects/1, Aurora v2). Storage
// "@hoorse:dev/board-project" holds JSON { variant }: "team" (default) | "mine" | "scope" | "outdated" | "gh".
// The surface draws a simple Board header above the view; a card press writes the ref to a probe.
import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import { isCompact } from "../../../../app";
import { CoreContext } from "../../../../core";
import { createFixtureCore, fixtureTransport } from "../../../../core/fixtures";
import { AppearanceProvider } from "../../../../ui/appearance";
import { UiText } from "../../../../ui";
import { BOARD_FIXTURE, installBoardFixture } from "../../dev/fixture";
import { ProjectView } from "../view";

export const PROJECT_DEV_KEY = "@hoorse:dev/board-project";

const core = createFixtureCore({ offlineHost: false });
const ready = signal(false);
const opened = signal<string | null>(null);
const config = signal<{ variant: string }>({ variant: "team" });

async function start() {
  const stored = await Storage.getItem(PROJECT_DEV_KEY).catch(() => null);
  if (stored) config.set({ ...config(), ...JSON.parse(stored) });
  const host = core.host("local")!;
  while (host.phase() !== "ready") await new Promise((resolve) => setTimeout(resolve, 20));
  const fake = fixtureTransport(core);
  const variant = config().variant;
  installBoardFixture(fake, {
    ...(variant === "scope" ? { scope: "missing" as const } : {}),
    ...(variant === "outdated" ? { outdated: true } : {}),
    ...(variant === "gh" ? { gh: "signed-out" as const } : {}),
  });
  await host.sync();
  ready.set(true);
}
void start();

function Page() {
  return (
    <View class="min-h-0 flex-1 flex-col bg-surface0" testID="project-dev-page">
      <View class="h-[52px] shrink-0 flex-row items-center border-b border-border-over-page px-4">
        <View class="min-w-0 flex-col">
          <UiText size="base" weight="bold">
            Board
          </UiText>
          <UiText size="xs" color="foreground-muted">
            Aurora v2 · northwind
          </UiText>
        </View>
      </View>
      <If when={ready()}>
        <ProjectView
          hostId="local"
          project={BOARD_FIXTURE.project}
          compact={isCompact()}
          onOpenItem={(ref) => opened.set(ref)}
          onOpenSources={() => {}}
        />
      </If>
      <If when={opened()}>
        {(ref) => (
          <View class="absolute bottom-2 left-2 rounded-(--radius-control) bg-surface2 px-2 py-1">
            <UiText size="xs" color="foreground" testID="project-opened">
              {ref()}
            </UiText>
          </View>
        )}
      </If>
    </View>
  );
}

mount(() => (
  <Window
    id="main"
    title="Board Project dev"
    defaultSize={{ width: 1440, height: 900 }}
    titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}
  >
    <CoreContext.Provider value={core}>
      <AppearanceProvider>
        <Page />
      </AppearanceProvider>
    </CoreContext.Provider>
  </Window>
));