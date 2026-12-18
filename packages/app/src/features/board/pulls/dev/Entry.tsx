// Dev entry for the pull request pipeline over the Board fixture (dev/fixture-pulls.ts). Storage "@hoorse:dev/board-pulls"
// holds JSON { variant }: "derived" (default) | "saved" (a saved list with a repository GitHub doesn't know) | "outdated" |
// "gh". A card press writes the ref to a probe; "@hoorse:dev/board-pulls-reads" counts the board.pulls calls.
import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import { isCompact } from "../../../../app";
import { CoreContext } from "../../../../core";
import { createFixtureCore, fixtureTransport } from "../../../../core/fixtures";
import { AppearanceProvider } from "../../../../ui/appearance";
import { UiText } from "../../../../ui";
import { installBoardFixture } from "../../dev/fixture";
import { PULLS_FIXTURE } from "../../dev/fixture-pulls";
import { PullsView } from "../view";

export const PULLS_DEV_KEY = "@hoorse:dev/board-pulls";
export const PULLS_READS_KEY = "@hoorse:dev/board-pulls-reads";

const core = createFixtureCore({ offlineHost: false });
const ready = signal(false);
const opened = signal<string | null>(null);

async function start() {
  const stored = await Storage.getItem(PULLS_DEV_KEY).catch(() => null);
  const variant = (stored ? (JSON.parse(stored) as { variant?: string }).variant : undefined) ?? "derived";
  const host = core.host("local")!;
  while (host.phase() !== "ready") await new Promise((resolve) => setTimeout(resolve, 20));
  const fake = fixtureTransport(core);
  let reads = 0;
  fake.addRpcHandler((method) => {
    if (method === "board.pulls") void Storage.setItem(PULLS_READS_KEY, String(++reads));
    return undefined;
  });
  installBoardFixture(fake, {
    ...(variant === "saved"
      ? {
          sources: {
            repos: [
              { repo: PULLS_FIXTURE.aurora, prs: "all" as const },
              { repo: "northwind/gone", prs: "all" as const },
            ],
          },
        }
      : {}),
    ...(variant === "outdated" ? { outdated: true } : {}),
    ...(variant === "gh" ? { gh: "signed-out" as const } : {}),
  });
  await host.sync();
  ready.set(true);
}
void start();

function Page() {
  return (
    <View class="min-h-0 flex-1 flex-col bg-surface0" testID="pulls-dev-page">
      <View class="h-[52px] shrink-0 flex-row items-center border-b border-border-over-page px-4">
        <View class="min-w-0 flex-col">
          <UiText size="base" weight="bold">
            Board
          </UiText>
          <UiText size="xs" color="foreground-muted">
            Open pull requests by stage
          </UiText>
        </View>
      </View>
      <If when={ready()}>
        <PullsView hostId="local" compact={isCompact()} onOpenItem={(ref) => opened.set(ref)} />
      </If>
      <If when={opened()}>
        {(ref) => (
          <View class="absolute bottom-2 left-2 rounded-(--radius-control) bg-surface2 px-2 py-1">
            <UiText size="xs" color="foreground" testID="pulls-opened">
              {ref()}
            </UiText>
          </View>
        )}
      </If>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Board pull requests dev" defaultSize={{ width: 1440, height: 900 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <CoreContext.Provider value={core}>
      <AppearanceProvider>
        <Page />
      </AppearanceProvider>
    </CoreContext.Provider>
  </Window>
));