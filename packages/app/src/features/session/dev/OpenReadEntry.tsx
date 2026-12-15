// Probes for acknowledging the open chat (open-session-read.tsx) in the fixture app: the session
// feature registered, the views the host was sent, and controls for the route, a later completion
// and the host's link. For open-read.test.tsx.
import { mount, signal, Text, untracked, View } from "nsh";
import { navigate, HoorseApp } from "../../../app";
import { fixtureIds, fixtureLink, fixtureTransport } from "../../../core/fixtures";
import { createFixtureCore } from "../../../core/fixtures";
import { Button } from "../../../ui";
import { registerSessionFeature } from "..";

const core = createFixtureCore();
const fake = fixtureTransport(core);
const link = fixtureLink(core);
const views = signal<string[]>([]);
fake.addRoute((call) => {
  const match = /^\/api\/session\/([^/]+)\/view$/.exec(call.path);
  if (call.method === "POST" && match) views.set([...untracked(views), `${match[1]}@${(call.body as { idle: number }).idle}`]);
  return undefined;
});

/** `id` finishes again (its replica record), later than it was viewed. */
function finish(id: string) {
  const r = untracked(() => core.host("local"))!;
  const info = r.session(id)!;
  const idle = Math.max(info.time.idle ?? 0, info.time.viewed ?? 0) + 1000;
  r.upsertSession({ ...info, time: { ...info.time, idle, updated: idle } });
}

registerSessionFeature(core);

mount(() => (
  <HoorseApp core={core}>
    <View class="absolute bottom-2 left-2 gap-1 bg-surface1 p-2">
      <Text testID="views">{`views:${views().join(",")}`}</Text>
      <Button testID="finish-review" onPress={() => finish(fixtureIds.readyToReview)}>Finish review</Button>
      <Button testID="finish-failed" onPress={() => finish(fixtureIds.failed)}>Finish failed</Button>
      <Button testID="go-failed" onPress={() => navigate({ kind: "session", hostId: "local", sessionId: fixtureIds.failed })}>Failed</Button>
      <Button testID="go-review" onPress={() => navigate({ kind: "session", hostId: "local", sessionId: fixtureIds.readyToReview })}>Review</Button>
      <Button testID="go-history" onPress={() => navigate({ kind: "history" })}>History</Button>
      <Button testID="offline" onPress={() => link.setStatus("offline")}>Offline</Button>
      <Button testID="online" onPress={() => link.setStatus("online")}>Online</Button>
    </View>
  </HoorseApp>
));