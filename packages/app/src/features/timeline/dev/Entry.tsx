// Throwaway dev entry for the timeline package: pages of the timeline's parts over the fixture Core
// (core's fixtures with this package's media session and the ext fixtures: dev/fixture.ts).
//   nsh build src/features/timeline/dev/Entry.tsx -o .nsh/timeline-out
import { cleanup, mount, signal, Storage, Text, untracked, View, type ViewRef } from "nsh";
import { Scroll } from "nsh";
import { Window } from "nsh/desktop";
import { AppearanceProvider } from "../../../ui/appearance";
import { FOLDERS, fixtureIds, fixtureTransport } from "../../../core/fixtures/index";
import { Markdown } from "../markdown/markdown";
import { AgentStreamView } from "../stream/agent-stream-view";
import { readingPositionKey, rememberReadingPosition } from "../stream/reading-memory";
import { PendingInputs } from "../cards/pending-inputs";
import { AssistantMessage } from "../rows/messages";
import { TimelineLightbox } from "../rows/lightbox";
import { createTimelineViewState, TimelineContext, type TimelineEnvironment } from "../view-state";
import { ToastHost } from "../../../ui/controls/toast";
import type { FormInfo } from "../../../core";
import { configureDesktopEditors, configureDesktopFileBridge, configureDownloads, configureHosts, isMacOS } from "../../../app";
import { BOLD_CODE_SAMPLE, FILE_LINKS_SAMPLE, HTML_SAMPLE, KNOWN_SESSION_MENTION, MARKDOWN_SAMPLE, REPLY_IMAGE_ROW_SAMPLE, REPLY_IMAGES_SAMPLE } from "./samples";
import { createTimelineFixture, LIVE_SHELL, TIMELINE_FIXTURE_IDS } from "./fixture";

type Page = "markdown" | "timeline" | "live" | "cards" | "media" | "queued" | "shell" | "links" | "images";
const PAGES: Page[] = ["markdown", "timeline", "live", "cards", "media", "queued", "shell", "links", "images"];
const page = signal<Page>("markdown");
const disclosureFixture = signal(false);
void Storage.getItem("dev-disclosure-fixture").then((value) => disclosureFixture.set(value === "true"));
const restoreFixture = signal<string | null>(null);
void Storage.getItem("dev-restore-fixture").then((value) => {
  if (!value) return;
  rememberReadingPosition(readingPositionKey("local", fixtureIds.longTimeline), { row: "missing-older-message", message: null, offset: 0 });
  restoreFixture.set(value);
});
/** The last file or session a row asked to open (tests read it). */
const opened = signal("");

const { core } = createTimelineFixture();
/** The last permission or form reply the fixture host received (tests read it). */
const replied = signal("");
/** Replies fail with a 500 while set (the cards' failure states). */
const failReplies = signal(false);
/** Every permission or form reply the fixture host was sent, the failed ones too (tests read it). */
const replyAttempts = signal(0);
/** Older message pages (a read with a cursor) fail while set (`TimelineSyncErrorCallout`). */
const failOlder = signal(false);
/** The initial history page (a read with no cursor) is slow while set (cold Find). */
const slowHistory = signal(false);
const missingTitleLookups = signal(0);
/** What the links page's stubbed Finder and editor launches were asked (tests read it). */
const launched = signal<string[]>([]);
{
  const transport = fixtureTransport(core);
  const known = transport.sessions.get(fixtureIds.longTimeline)!;
  transport.sessions.set(KNOWN_SESSION_MENTION, { ...known, id: KNOWN_SESSION_MENTION });
  const findFiles = transport.getDirectorySuggestions.bind(transport);
  transport.getDirectorySuggestions = (input) => {
    if (input.query === "stream-missing-file.ts") missingTitleLookups.update((count) => count + 1);
    return findFiles(input);
  };
  const call = transport.call.bind(transport);
  transport.call = async (input) => {
    const reply = /\/(permission|form)\/[^/]+(\/reply)?$/.test(input.path) && input.method !== "GET";
    if (reply) replyAttempts.update((count) => count + 1);
    if (reply && failReplies()) throw new Error("The host is busy.");
    const older = input.method === "GET" && !!input.query?.cursor && /\/message$/.test(input.path);
    if (older && failOlder()) throw new Error("History page unavailable");
    const initial = input.method === "GET" && !input.query?.cursor && /\/message$/.test(input.path);
    if (initial && restoreFixture() === "error") throw new Error("Initial history unavailable");
    if (initial && (slowHistory() || restoreFixture() === "slow"))
      await new Promise((resolve) => setTimeout(resolve, 1500));
    const result = await call(input);
    if (reply) replied.set(`replied: ${input.method} ${input.path} ${JSON.stringify(input.body ?? null)}`);
    return result;
  };
}

/** A form with one link step (type "external") on the long chat, as OpenCode's form tool asks it. */
function askLinkStep(url: string) {
  const transport = fixtureTransport(core);
  const form = { id: "frm_fx_link", sessionID: fixtureIds.longTimeline, title: "Sign in", fields: [{ key: "auth", type: "external", url }] } as FormInfo;
  transport.forms = [...transport.forms, form];
  transport.emit("form.created", { form });
}

function Nav() {
  return (
    <View class="h-9 flex-row items-center gap-2 border-b border-border px-20">
      {PAGES.map((id) => (
        <View testID={`nav-${id}`} class="rounded-(--radius-small) px-2 py-1 hover:bg-surface2" onPress={() => page.set(id)}>
          <Text class="text-foreground">{id}</Text>
        </View>
      ))}
      <View testID="dev-fail-older" class="rounded-(--radius-small) bg-surface2 px-2 py-1" onPress={() => failOlder.set(!failOlder())}>
        <Text class="text-foreground">{failOlder() ? "Older pages fail" : "Older pages load"}</Text>
      </View>
      <View testID="dev-slow-history" class="rounded-(--radius-small) bg-surface2 px-2 py-1" onPress={() => slowHistory.set(!slowHistory())}>
        <Text class="text-foreground">{slowHistory() ? "History slow" : "History fast"}</Text>
      </View>
      <Text class="ml-auto text-foreground-muted" testID="dev-opened">
        {opened()}
      </Text>
    </View>
  );
}

function MarkdownPage() {
  return (
    <Scroll class="flex-1" testID="page-markdown">
      <View class="w-full self-center px-4 py-4" style={{ maxWidth: 820 }}>
        <Markdown text={MARKDOWN_SAMPLE} />
        <View class="mt-4" testID="markdown-compact">
          <Markdown text="- A compact item" compact />
        </View>
        <View class="mt-4" testID="markdown-bold-code">
          <Markdown text={BOLD_CODE_SAMPLE} />
        </View>
        <View class="mt-4" testID="markdown-html">
          <Markdown text={HTML_SAMPLE} />
        </View>
      </View>
    </Scroll>
  );
}

/** A session's timeline over the fixture host (as the session screen builds it). */
function TimelinePage(props: { sessionID: string; testID: string; children?: unknown }) {
  const host = core.host("local")!;
  const timeline = host.openSession(props.sessionID);
  cleanup(() => timeline.release());
  const env: TimelineEnvironment = {
    host,
    timeline,
    view: createTimelineViewState(),
    cwd: () => host.session(props.sessionID)?.location.directory,
    writable: () => true,
    openFile: (path, lines) => opened.set(openedFile(path, lines)),
    openSession: (id) => opened.set(`session:${id}`),
  };
  return (
    <View class="flex-1" testID={props.testID}>
      {props.children as never}
      {props.testID === "page-timeline" && disclosureFixture()
        ? <DisclosureScrollFixture env={env} />
        : null}
      <AgentStreamView env={env} />
    </View>
  );
}

/** Lets the test deliver a drag between the disclosure's toggle and its next measurement reply. */
function DisclosureScrollFixture(props: { env: TimelineEnvironment }) {
  let trigger: ViewRef | undefined;
  let finishMeasure: (() => void) | undefined;
  const expanded = signal(false);
  const start = () => {
    const view = trigger;
    if (!view) return;
    const released = new Promise<void>((resolve) => { finishMeasure = resolve; });
    props.env.view.requestDisclosureHold({
      trigger: {
        ...view,
        measure: async () => {
          const changed = expanded();
          if (changed) await released;
          const box = await view.measure();
          return box && changed ? { ...box, pagePosition: { ...box.pagePosition, y: box.pagePosition.y + 120 } } : box;
        },
      },
      edge: "top",
      apply: () => expanded.set(true),
    });
  };
  return (
    <View class="h-8 flex-row items-center gap-4 px-4">
      <View ref={(node) => (trigger = node)} onPress={start} testID="dev-disclosure-hold">
        <Text class="text-foreground">{expanded() ? "Disclosure applied" : "Hold test disclosure"}</Text>
      </View>
      <Text class="text-foreground" testID="dev-disclosure-measured" onPress={() => finishMeasure?.()}>
        Release disclosure measurement
      </Text>
    </View>
  );
}

function openedFile(path: string, lines?: { lineStart?: number; lineEnd?: number }): string {
  return `file:${path}${lines?.lineStart ? `:${lines.lineStart}` : ""}`;
}

/** A reply in a session of harbor-api, whose folder holds a dispatch backoff file: its inline code links files. */
function LinksPage() {
  const streamStep = signal(0);
  const streamSettled = signal(false);
  // The Mac app's Finder and editors, on this Mac's own host, recording what they are asked to open.
  const record = (entry: string) => launched.set([...untracked(launched), entry]);
  configureHosts({
    hostIds: () => ["local"],
    registryLoaded: () => true,
    ready: async () => {},
    anyHostOnline: () => true,
    firstOnlineHostId: () => "local",
    hostIdForServerId: () => null,
    sessionFolder: () => null,
    isLocalHost: () => true,
  });
  cleanup(configureDesktopEditors({ available: isMacOS, home: () => "/Users/demo", pathExists: async () => true, spawnDetached: ({ command, args }) => record([command, ...args].join(" ")) }));
  cleanup(configureDesktopFileBridge({ revealPath: async (path) => record(`reveal ${path}`) }));
  const host = core.host("local")!;
  const timeline = host.openSession(fixtureIds.needsPermission);
  cleanup(() => timeline.release());
  const env: TimelineEnvironment = {
    host,
    timeline,
    view: createTimelineViewState(),
    cwd: () => FOLDERS.harbor,
    writable: () => true,
    openFile: (path, lines) => opened.set(openedFile(path, lines)),
    openSession: (id) => opened.set(`session:${id}`),
  };
  return (
    <TimelineContext.Provider value={env}>
      <Scroll class="flex-1" testID="page-links">
        <View class="w-full self-center px-4 py-4" style={{ maxWidth: 820 }}>
          <AssistantMessage itemId="links" message={FILE_LINKS_SAMPLE} phase="complete" />
          <Text testID="dev-link-stream-next" onPress={() => streamStep.update((step) => step + 1)}>
            Stream next token
          </Text>
          <Text testID="dev-link-stream-settle" onPress={() => streamSettled.set(true)}>
            Settle the reply
          </Text>
          <Text>{`Missing title lookups: ${missingTitleLookups()}`}</Text>
          <Text>{`launched:${launched().join("|")}`}</Text>
          <Markdown text="Only [the guide](https://example.com/guide) here." folderRoot={FOLDERS.harbor} testID="web-only-reply" />
          <If when={streamStep() > 0}>
            <Markdown
              text={`See \`stream-missing-file.ts\` and [the stream helper](src/dispatch/backoff.ts).\n\nStream step ${streamStep()}.`}
              folderRoot={FOLDERS.harbor}
              streaming={!streamSettled()}
            />
          </If>
        </View>
      </Scroll>
      <ToastHost />
    </TimelineContext.Provider>
  );
}

/** A reply's images in a harbor-api session: folder reads, a missing file and a held remote image. */
function ImagesPage() {
  const host = core.host("local")!;
  const timeline = host.openSession(fixtureIds.needsPermission);
  cleanup(() => timeline.release());
  const view = createTimelineViewState();
  cleanup(configureDownloads({
    directory: "/fixture/downloads",
    saveFile: async ({ directory, fileName }) => `${directory}/${fileName}`,
    fs: {
      mkdir: async () => {},
      writeFile: async (path, bytes) => Storage.setItem("dev-image-save", JSON.stringify({ path, size: bytes.byteLength })),
    },
  }));
  const streamedImage = signal("");
  const imageBurst = () => streamedImage.set(
    Array.from({ length: 12 }, (_, index) => `![Burst image ${index}](test/fixtures/burst-${index}.png)`).join("\n\n"),
  );
  const transport = fixtureTransport(core);
  const fixtureImages = transport.data.binaryFiles!;
  const readFile = transport.readFile.bind(transport);
  let reads = 0;
  let active = 0;
  let peak = 0;
  for (let index = 0; index < 12; index++) {
    fixtureImages[`${FOLDERS.harbor}/test/fixtures/burst-${index}.png`] = fixtureImages[`${FOLDERS.harbor}/test/fixtures/logo.png`]!;
  }
  transport.readFile = async (cwd, path, maxBytes) => {
    if (!path.includes("/burst-")) return readFile(cwd, path, maxBytes);
    reads++;
    peak = Math.max(peak, ++active);
    try {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return await readFile(cwd, path, maxBytes);
    } finally {
      active--;
      void Storage.setItem("dev-image-reads", JSON.stringify({ reads, active, peak }));
    }
  };
  cleanup(() => { transport.readFile = readFile; });
  const env: TimelineEnvironment = {
    host,
    timeline,
    view,
    cwd: () => FOLDERS.harbor,
    writable: () => true,
    openFile: (path, lines) => opened.set(openedFile(path, lines)),
  };
  return (
    <TimelineContext.Provider value={env}>
      <Scroll class="flex-1" testID="page-images">
        <View class="w-full self-center px-4 py-4" style={{ maxWidth: 820 }}>
          <View class="flex-row gap-4">
            <Text testID="dev-html-image" onPress={() => streamedImage.set('<img src="https://html.example.com/image.png" alt="Remote HTML">')}>
              Show HTML image
            </Text>
            <Text testID="dev-stream-remote-image" onPress={() => streamedImage.set("![Remote stream](https://stream.example.com/image.png)")}>
              Stream remote image
            </Text>
            <Text testID="dev-stream-local-image" onPress={() => streamedImage.set("![Streamed logo](test/fixtures/logo.png)")}>
              Stream local image
            </Text>
            <Text testID="dev-stream-linked-image" onPress={() => streamedImage.set("[![Linked chart](test/fixtures/logo.png)](https://linked.example.com/chart)")}>
              Stream linked image
            </Text>
            <Text testID="dev-stream-image-burst" onPress={imageBurst}>Stream image burst</Text>
          </View>
          <Markdown text={`Image report…\n\n${streamedImage()}`} streaming testID="streaming-image-reply" />
          {streamedImage().startsWith("<img")
            ? <Markdown text={streamedImage()} testID="html-image-reply" />
            : null}
          <AssistantMessage itemId="reply-images" message={REPLY_IMAGES_SAMPLE} phase="complete" />
          <View testID="reply-image-row">
            <Markdown text={REPLY_IMAGE_ROW_SAMPLE} />
          </View>
        </View>
      </Scroll>
      <TimelineLightbox state={view.lightbox()} onClose={view.closeLightbox} onNavigate={view.navigateLightbox} />
      <ToastHost />
    </TimelineContext.Provider>
  );
}

/** The pending permission and question cards of three fixture sessions, as the transcript's end shows them on a wide layout. */
function CardsPage() {
  const host = core.host("local")!;
  const sessions = [fixtureIds.needsPermission, fixtureIds.longTimeline, fixtureIds.needsAnswer];
  const timelines = sessions.map((id) => host.openSession(id));
  cleanup(() => timelines.forEach((timeline) => timeline.release()));
  return (
    <View class="flex-1" testID="page-cards">
      <View class="h-9 flex-row items-center gap-2 px-4">
        <View testID="dev-fail-replies" class="rounded-(--radius-small) bg-surface2 px-2 py-1" onPress={() => failReplies.set(!failReplies())}>
          <Text class="text-foreground">{failReplies() ? "Replies fail" : "Replies succeed"}</Text>
        </View>
        {[["dev-ask-link-step", "https://auth.example/login?next=%2Fhome"], ["dev-ask-bad-link-step", "ftp://files.example/key"]].map(([testID, url]) => (
          <View testID={testID} class="rounded-(--radius-small) bg-surface2 px-2 py-1" onPress={() => askLinkStep(url!)}>
            <Text class="text-foreground">{testID === "dev-ask-link-step" ? "Ask a link step" : "Ask a bad link"}</Text>
          </View>
        ))}
        <Text class="text-foreground-muted" testID="dev-replied" style={{ numberOfLines: 1 }}>
          {replied()}
        </Text>
        <Text class="text-foreground-muted" testID="dev-reply-attempts">
          {`reply attempts: ${replyAttempts()}`}
        </Text>
      </View>
      <Scroll class="flex-1">
        <View class="w-full max-w-(--content-max-width) gap-2 self-center px-4 py-4">
          {timelines.map((timeline) => (
            <PendingInputs host={host} timeline={timeline} writable />
          ))}
        </View>
      </Scroll>
    </View>
  );
}

function LivePage() {
  // A prompt is the real flow: the fixture host delivers it, then streams the reply (a shell call, text).
  const prompt = () => void core.host("local")!.sendPrompt(fixtureIds.idle, { text: "Run the suite again." });
  const stream = (options: { tool?: boolean; fail?: boolean }) => void fixtureTransport(core).streamTurn(fixtureIds.idle, options);
  // Holds turns after their start until released (FakeTransport.holdTurns): a test sees the turn
  // working however fast the machine streams the rest.
  let release: (() => void) | null = null;
  const hold = () => {
    release ??= fixtureTransport(core).holdTurns();
  };
  const releaseTurns = () => {
    release?.();
    release = null;
  };
  return (
    <TimelinePage sessionID={fixtureIds.idle} testID="page-live">
      <View class="h-9 flex-row items-center gap-2 px-4">
        <View testID="dev-hold-turns" class="rounded-(--radius-small) bg-surface2 px-2 py-1" onPress={hold}>
          <Text class="text-foreground">Hold turns</Text>
        </View>
        <View testID="dev-release-turns" class="rounded-(--radius-small) bg-surface2 px-2 py-1" onPress={releaseTurns}>
          <Text class="text-foreground">Release turns</Text>
        </View>
        <View testID="dev-stream" class="rounded-(--radius-small) bg-surface2 px-2 py-1" onPress={prompt}>
          <Text class="text-foreground">Send a prompt</Text>
        </View>
        <View testID="dev-stream-fail" class="rounded-(--radius-small) bg-surface2 px-2 py-1" onPress={() => stream({ tool: false, fail: true })}>
          <Text class="text-foreground">Stream a failure</Text>
        </View>
      </View>
    </TimelinePage>
  );
}

/** A running command (its output file grows on "Print a line") in a turn that is still working. */
function ShellPage() {
  let lines = 0;
  const append = (count: number) => {
    const shell = fixtureTransport(core).shells.get(LIVE_SHELL.id)!;
    for (let index = 0; index < count; index++) shell.output += `jitter.test.ts: line ${++lines}\n`;
  };
  return (
    <TimelinePage sessionID={TIMELINE_FIXTURE_IDS.liveShell} testID="page-shell">
      <View class="h-9 flex-row items-center gap-2 px-4">
        <View testID="dev-shell-append" class="rounded-(--radius-small) bg-surface2 px-2 py-1" onPress={() => append(1)}>
          <Text class="text-foreground">Print a line</Text>
        </View>
        <View testID="dev-shell-flood" class="rounded-(--radius-small) bg-surface2 px-2 py-1" onPress={() => append(40)}>
          <Text class="text-foreground">Print 40 lines</Text>
        </View>
      </View>
    </TimelinePage>
  );
}

mount(() => (
  <Window id="main" title="Timeline dev" defaultSize={{ width: 1100, height: 900 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <View class="flex-1 bg-surface0">
        <Nav />
        <If when={page() === "markdown"}>
          <MarkdownPage />
        </If>
        <If when={page() === "timeline"}>
          <TimelinePage sessionID={fixtureIds.longTimeline} testID="page-timeline" />
        </If>
        <If when={page() === "live"}>
          <LivePage />
        </If>
        <If when={page() === "cards"}>
          <CardsPage />
        </If>
        <If when={page() === "media"}>
          <TimelinePage sessionID={TIMELINE_FIXTURE_IDS.media} testID="page-media" />
        </If>
        <If when={page() === "queued"}>
          <TimelinePage sessionID={fixtureIds.working} testID="page-queued" />
        </If>
        <If when={page() === "shell"}>
          <ShellPage />
        </If>
        <If when={page() === "links"}>
          <LinksPage />
        </If>
        <If when={page() === "images"}>
          <ImagesPage />
        </If>
      </View>
    </AppearanceProvider>
  </Window>
));