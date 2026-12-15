// Toggle harness for draft prompt release: a session Composer (or the New session screen) behind
// a switch, so a test can unmount it and then try to send its draft from outside the mount.
// Storage "@hoorse:dev/draft-toggle-route" picks the screen: "session" (default) or "new".
// Every host call (method, path) is recorded in Storage "@hoorse:dev/draft-toggle-calls".
import { mount, signal, Storage, Text, View } from "nsh";
import { navigate, HoorseApp, registerScreen, type ScreenProps } from "../../../app";
import { Button } from "../../../ui";
import { type Core, type OpenCodeCall } from "../../../core";
import { createFixtureCore, fixtureIds, fixtureTransport, FOLDERS } from "../../../core/fixtures";
import { Composer } from "..";
import { draftForAttachment, newSessionDraft } from "../draft";
import { NewSessionScreen } from "../../new-session/NewSessionScreen";

export const ROUTE_KEY = "@hoorse:dev/draft-toggle-route";
export const CALLS_KEY = "@hoorse:dev/draft-toggle-calls";
const NEW_DRAFT_ID = "toggle-new";

function recordCalls(core: Core) {
  const transport = fixtureTransport(core);
  const call = transport.call.bind(transport);
  const log: unknown[] = [];
  transport.call = async (input: OpenCodeCall) => {
    if (!(input.method === "GET" && input.path.startsWith("/api/rpc"))) {
      log.push({ method: input.method, path: input.path });
      void Storage.setItem(CALLS_KEY, JSON.stringify(log.slice(-120)));
    }
    return call(input);
  };
}

function sendOutcome(ok: boolean, draft: ReturnType<typeof draftForAttachment>): string {
  const submission = draft.submission();
  const detail =
    submission.kind === "failed" ? String(((submission.error as Error)?.message ?? submission.error) as string) : submission.kind;
  return `send=${ok} ${detail}`;
}

function ToggleSessionScreen(props: ScreenProps<"session">) {
  const shown = signal(true);
  const result = signal("");
  const sendDraft = async () => {
    const draft = draftForAttachment(props.route.hostId, props.route.sessionId);
    result.set(sendOutcome(await draft.send(), draft));
  };
  return (
    <View class="flex-1 gap-2 p-4">
      <Button testID="draft-toggle" variant="outline" onPress={() => shown.update((value) => !value)}>
        Toggle composer
      </Button>
      <Button testID="draft-send" variant="outline" onPress={() => void sendDraft()}>
        Send draft
      </Button>
      <Text testID="draft-send-result">{result()}</Text>
      <If when={shown()}>
        <Composer hostId={props.route.hostId} sessionId={props.route.sessionId} />
      </If>
    </View>
  );
}

function ToggleNewSessionScreen(props: ScreenProps<"new">) {
  // The wrapper holds the draft the screen will adopt (sessionDraft returns the one instance), so
  // the test can try sending it after the screen unmounts without adopting it again.
  const drafts = newSessionDraft(props.route.draftHostId ?? props.route.hostId, async () => undefined, NEW_DRAFT_ID);
  const shown = signal(true);
  const result = signal("");
  const sendDraft = async () => {
    result.set(sendOutcome(await drafts.model.send(), drafts.model));
  };
  return (
    <View class="flex-1 gap-2 p-4">
      <Button testID="draft-toggle" variant="outline" onPress={() => shown.update((value) => !value)}>
        Toggle new session screen
      </Button>
      <Button testID="draft-send" variant="outline" onPress={() => void sendDraft()}>
        Send draft
      </Button>
      <Text testID="draft-send-result">{result()}</Text>
      <Text testID="new-draft-ready">{drafts.model.canSend() ? "draft-ready" : "draft-waiting"}</Text>
      <If when={shown()}>
        <NewSessionScreen route={props.route} />
      </If>
    </View>
  );
}

const core = createFixtureCore();
recordCalls(core);
registerScreen("session", ToggleSessionScreen);
registerScreen("new", ToggleNewSessionScreen);

const ready = signal(false);
void Storage.getItem(ROUTE_KEY)
  .catch(() => null)
  .then((value) => {
    ready.set(true);
    if (value === "new") {
      navigate({ kind: "new", hostId: "local", folder: FOLDERS.harbor, draftId: NEW_DRAFT_ID }, { replace: true });
    } else {
      navigate({ kind: "session", hostId: "local", sessionId: fixtureIds.idle }, { replace: true });
    }
  });

mount(() => (
  <HoorseApp core={core}>
    <If when={!ready()}>
      <View />
    </If>
  </HoorseApp>
));
