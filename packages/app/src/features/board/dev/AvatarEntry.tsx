// Dev entry for the Board's avatars: a row of `BoardAvatar` over the fixture host and the fake Board source (dev/fixture.ts), and
// the logins of each `board.avatars` call. Storage "@hoorse:dev/board-avatar" holds JSON { logins, more?, bots? }: logins
// are drawn at once, `more` joins them when "More" is pressed, `bots` are drawn as bots.
//   nsh build src/features/board/dev/AvatarEntry.tsx -o .nsh/board-avatar-out
import { signal, Storage, View } from "nsh";
import { createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import { Pressable, UiText } from "../../../ui";
import { BoardAvatar } from "../avatar";
import { boardAvatars } from "../avatar-store";
import { installBoardFixture } from "./fixture";
import { mountDev } from "../../../testing/dev-window";

export const BOARD_AVATAR_KEY = "@hoorse:dev/board-avatar";

interface Config {
  logins: string[];
  more?: string[];
  bots?: string[];
}

const core = createFixtureCore({ offlineHost: false });
const ready = signal(false);
const config = signal<Config>({ logins: [] });
const shown = signal<string[]>([]);
const calls = signal<string[][]>([]);

async function start() {
  const stored = await Storage.getItem(BOARD_AVATAR_KEY).catch(() => null);
  if (stored) config.set({ ...config(), ...JSON.parse(stored) });
  shown.set(config().logins);
  const host = core.host("local")!;
  while (host.phase() !== "ready") await new Promise((resolve) => setTimeout(resolve, 20));
  const fake = fixtureTransport(core);
  // Counts the calls; answers nothing.
  fake.addRpcHandler((method, input) => {
    if (method === "board.avatars") calls.set([...calls(), (input as { logins: string[] }).logins]);
    return undefined;
  });
  installBoardFixture(fake);
  await host.sync();
  ready.set(true);
}
void start();

function Page() {
  return (
    <View class="flex-1 gap-2 bg-surface0 p-4" testID="board-avatar-dev">
      <If when={ready()}>
        <View class="flex-row items-center gap-2">
          {shown().map((login) => (
            <BoardAvatar login={login} size={26} bot={config().bots?.includes(login)} testID={`avatar-${login}`} />
          ))}
        </View>
        <Pressable testID="avatar-more" onPress={() => shown.set([...shown(), ...(config().more ?? [])])}>
          <UiText>More</UiText>
        </Pressable>
        {/* How many of the shown people the store holds an image for: the avatars draw it over their initial. */}
        <UiText testID="avatar-images">{`images ${shown().filter((login) => !config().bots?.includes(login) && boardAvatars.image(login)).length}`}</UiText>
        <UiText testID="avatar-calls">{JSON.stringify(calls())}</UiText>
      </If>
    </View>
  );
}

mountDev("Board avatars dev", 600, 300, Page, core);
