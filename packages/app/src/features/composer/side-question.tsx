// /btw: a side question the session's model answers once, without tools, outside its history, shown in a
// temporary side panel tab: "Main chat", "Discarded when closed", "One answer · No tools", the question and its
// answer, with the answer's actions Send to main chat and Copy. Closing a btw tab drops its question. It asks over
// the Core's `HostStore.generate` (`session.generate`).
import { Clipboard, effect, signal, untracked, View, Scroll } from "nsh";
import {
  appActivelyVisible,
  hideSidePanel,
  openInSidePanel,
  registerPanelTabKind,
  type SidePanelScope,
} from "../../app";
import type { HostStore } from "../../core";
import { Button, toast, UiText } from "../../ui";
import { Markdown } from "../timeline";
import { draftForAttachment } from "./draft";

export const BTW_KIND = "btw";

export interface BtwTarget {
  kind: typeof BTW_KIND;
  [field: string]: unknown;
  questionID: string;
}

interface BtwQuestion {
  scope: SidePanelScope;
  hostId: string;
  /** The session the question was asked from: the answer goes back to its composer. */
  sessionId: string;
  host: HostStore;
  prompt: string;
}

export type BtwAnswer = BtwQuestion &
  ({ status: "pending" } | { status: "success"; text: string; unread: boolean } | { status: "error"; message: string });

const answers = signal<ReadonlyMap<string, BtwAnswer>>(new Map());
const requests = new Map<string, AbortController>();
let nextQuestion = 1;
let kindRegistered = false;

// OpenCode's `session.generate` keeps the session's tools in a history call: a bare question can make the
// model call a tool (or answer with reasoning alone), and the response is then a 200 whose `text` is "".
// Frame the question as OpenCode's own /btw does: answer from what the model knows, without tools.
const SIDE_QUESTION_INSTRUCTION =
  "The user is asking a quick side question about the conversation so far.\n\n" +
  "Answer directly and concisely in markdown from what you already know.\n\n" +
  "Do not call any tools and do not take any actions.";

function sideQuestionPrompt(question: string): string {
  return `${SIDE_QUESTION_INSTRUCTION}\n\n${question}`;
}

function setAnswer(questionID: string, answer: BtwAnswer | null) {
  const next = new Map(untracked(answers));
  if (answer) next.set(questionID, answer);
  else next.delete(questionID);
  answers.set(next);
}

/** The question's answer (reactive), or null once its tab closed. */
export function btwAnswer(questionID: string): BtwAnswer | null {
  return answers().get(questionID) ?? null;
}

/** Asks `prompt` beside the session (btwQuestions.ask): opens its tab at once, the answer fills in. */
export function askSideQuestion(question: BtwQuestion): string {
  ensureBtwKind();
  const questionID = `btw_${Date.now().toString(36)}_${nextQuestion++}`;
  ask(questionID, question);
  openInSidePanel({ scope: question.scope, target: { kind: BTW_KIND, questionID } satisfies BtwTarget });
  return questionID;
}

/** Asks the question again after an empty answer or a failure: the panel goes back to "Answering…". */
function retrySideQuestion(questionID: string): void {
  const current = untracked(answers).get(questionID);
  if (!current || current.status === "pending") return;
  requests.get(questionID)?.abort();
  ask(questionID, {
    scope: current.scope,
    hostId: current.hostId,
    sessionId: current.sessionId,
    host: current.host,
    prompt: current.prompt,
  });
}

function ask(questionID: string, question: BtwQuestion) {
  const abort = new AbortController();
  requests.set(questionID, abort);
  setAnswer(questionID, { ...question, status: "pending" });
  const finish = (answer: BtwAnswer) => {
    // A superseded request (Retry, or the tab closed) must not overwrite the answer now showing.
    if (requests.get(questionID) !== abort) return;
    requests.delete(questionID);
    if (!untracked(answers).has(questionID)) return;
    setAnswer(questionID, answer);
  };
  question.host.generate(question.sessionId, sideQuestionPrompt(question.prompt), abort.signal).then(
    (text) => finish({ ...question, status: "success", text, unread: true }),
    (error: unknown) => finish({ ...question, status: "error", message: error instanceof Error ? error.message : String(error) }),
  );
}

/** Drops the question and stops its request (its tab closed). */
export function removeSideQuestion(questionID: string): void {
  requests.get(questionID)?.abort();
  requests.delete(questionID);
  setAnswer(questionID, null);
}

function markRead(questionID: string) {
  const answer = untracked(answers).get(questionID);
  if (answer?.status !== "success" || !answer.unread) return;
  setAnswer(questionID, { ...answer, unread: false });
}

/** The tab kind for `btw`, registered on the first /btw. */
function ensureBtwKind() {
  if (kindRegistered) return;
  kindRegistered = true;
  registerPanelTabKind<BtwTarget>({
    kind: BTW_KIND,
    title: (target) => untracked(answers).get(target.questionID)?.prompt ?? "Side question",
    icon: () => "message-square",
    resourceKey: (target) => target.questionID,
    // Discarded when closed: a question never outlives the app.
    persist: false,
    focusOnOpen: true,
    unread: (target) => {
      const answer = answers().get(target.questionID);
      return answer?.status === "success" && answer.unread;
    },
    beforeClose: ({ target }) => {
      removeSideQuestion(target.questionID);
      return true;
    },
    render: (props) => <SideQuestionPanel scope={props.scope} questionID={props.target().questionID} active={props.active} />,
  });
}

function SideQuestionPanel(props: { scope: SidePanelScope; questionID: string; active: () => boolean }) {
  const answer = () => btwAnswer(props.questionID);
  // An answer read while its tab shows and the app is in front is no longer unread.
  effect(() => {
    const current = answer();
    if (props.active() && appActivelyVisible() && current?.status === "success" && current.unread) untracked(() => markRead(props.questionID));
  });
  const parentAvailable = () => {
    const current = answer();
    const parent = current ? current.host.session(current.sessionId) : undefined;
    return !!parent && !parent.time.archived;
  };
  return (
    <View class="flex-1 bg-background" testID="side-session-panel">
      <View class="flex-row items-center justify-between border-b border-border px-3 py-1.5">
        <Button size="sm" variant="ghost" onPress={() => hideSidePanel(props.scope, "sheet")} testID="side-session-main-chat">
          Main chat
        </Button>
        <UiText size="sm" color="foreground-muted">
          Discarded when closed
        </UiText>
      </View>
      <UiText size="sm" color="foreground-muted" class="px-4 py-2.5">
        One answer · No tools
      </UiText>
      <Scroll class="flex-1" contentClass="gap-5 p-4" testID="btw-answer">
        <If when={answer()} else={<UiText size="sm" color="foreground-muted">Opening side conversation…</UiText>}>
          {(current) => (
            <>
              <UiText size="base" weight="semibold" selectable>
                {current().prompt}
              </UiText>
              <If when={current().status === "success" && (current() as { text: string }).text.trim() ? (current() as { text: string }).text : null}>
                {(text) => (
                  <View testID="side-answer">
                    <Markdown text={text()} selectable />
                    <SideAnswerActions
                      hostId={current().hostId}
                      parentSessionID={current().sessionId}
                      source="Side question"
                      question={current().prompt}
                      text={text()}
                      parentAvailable={parentAvailable()}
                    />
                  </View>
                )}
              </If>
              <If when={current().status === "pending"}>
                <UiText size="sm" color="foreground-muted">
                  Answering…
                </UiText>
              </If>
              <If when={current().status === "error" ? (current() as { message: string }).message : null}>
                {(message) => (
                  <UiText size="sm" color="destructive-text" role="alert">
                    {message()}
                  </UiText>
                )}
              </If>
              <If when={current().status === "success" && !(current() as { text: string }).text.trim()}>
                <UiText size="sm" color="foreground-muted">
                  No answer came back.
                </UiText>
              </If>
              <If when={current().status === "error" || (current().status === "success" && !(current() as { text: string }).text.trim())}>
                <View class="flex-row">
                  <Button size="sm" variant="outline" onPress={() => retrySideQuestion(props.questionID)} testID="side-retry">
                    Retry
                  </Button>
                </View>
              </If>
            </>
          )}
        </If>
      </Scroll>
    </View>
  );
}

/**
 * A side answer's actions, shared by the /btw tab and the managed Side chat footer: Send to main chat appends the
 * question and answer ("From <source>") to the main chat's composer draft; Copy puts the answer on the clipboard.
 */
export function SideAnswerActions(props: {
  hostId: string;
  /** The main chat the answer goes back to. */
  parentSessionID: string;
  source: string;
  question: string;
  text: string;
  parentAvailable: boolean;
}) {
  const pending = signal(false);
  const error = signal<string | null>(null);
  const act = async (kind: "copy" | "insert") => {
    pending.set(true);
    error.set(null);
    try {
      if (kind === "copy") await Clipboard.writeText(props.text);
      else {
        const draft = draftForAttachment(props.hostId, props.parentSessionID);
        const previous = draft.text().trimEnd();
        const text = `From ${props.source}\n\n${props.question}\n\n${props.text}`;
        draft.replaceText(previous ? `${previous}\n\n${text}` : text);
        toast.show("Added to main chat composer", { variant: "info" });
      }
    } catch (failure) {
      error.set(failure instanceof Error ? failure.message : String(failure));
    }
    pending.set(false);
  };
  return (
    <View>
      <View class="flex-row flex-wrap gap-2 py-2">
        <Button size="sm" variant="outline" disabled={pending() || !props.parentAvailable} onPress={() => void act("insert")} testID="side-send-to-main">
          Send to main chat
        </Button>
        <Button size="sm" variant="ghost" disabled={pending()} onPress={() => void act("copy")} testID="side-copy">
          Copy
        </Button>
      </View>
      <If when={!props.parentAvailable}>
        <UiText size="base" color="destructive-text">
          The main chat is archived or unavailable
        </UiText>
      </If>
      <If when={error()}>
        {(message) => (
          <UiText size="base" color="destructive-text" role="alert">
            {message()}
          </UiText>
        )}
      </If>
    </View>
  );
}