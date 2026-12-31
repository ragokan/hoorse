// A request waiting for a person: the real email or event, what happens after a yes, and two equal answers. One card for the
// chat (above its message field) and the Dashboard. A press counts only on a card that has stood still in the window: a
// request answered elsewhere leaves, and the one that takes its place must not get the press meant for it.
import { cleanup, computed, effect, signal, untracked, View, type JSX, type ViewRef } from "nsh";
import { isCompact } from "../../app/platform/form-factor";
import { appActive, isNative } from "../../app";
import { errorMessage, type FormInfo, type HostStore, type PermissionDecision, type PermissionRequest } from "../../core";
import { formDraftSlot } from "../../features/timeline/cards/form-drafts";
import { createFormModel, QuestionFormCard } from "../../features/timeline/cards/question-form-card";
import { Markdown } from "../../features/timeline/markdown/markdown";
import { Alert, Button, Pressable, Spinner, UiText } from "../../ui";
import { BareInput, editingTextEntry, proseSpellCheck } from "../../ui/controls/inline-input";
import { personById, trustmePeople } from "../people/store";
import { dayParts, people, rawText, readWish, reveal, type Address, type Email, type Event, type Wish } from "./content";
import { questionWords, trustmeRequests } from "./store";
import { listed } from "./words";

/** How long a card stands still before its buttons take a press. */
const SETTLE_MS = 400;
/** How often its place is read: nothing reports a move that comes from around it (a list that shifts, a scroll). */
const LOOK_MS = 100;

/** `of`: the id of what it asks. `steady` answers for the moment of the press, so call it first and wait for it. */
function Card(props: { of: string; testID: string; label: string; title: JSX.Element; children?: (steady: () => Promise<boolean>) => JSX.Element }) {
  let view: ViewRef | null = null;
  let place = "";
  let movedAt = Date.now();
  const moved = () => (movedAt = Date.now());
  const look = async () => {
    const at = await view?.measure();
    const now = at ? [at.pagePosition.x, at.pagePosition.y, at.bounds.size.width, at.bounds.size.height].map(Math.round).join() : "";
    if (now && now === place) return;
    place = now;
    moved();
  };
  const steady = async () => {
    const pressedAt = Date.now();
    await look();
    return pressedAt - movedAt >= SETTLE_MS;
  };
  effect(() => {
    void props.of;
    moved();
  });
  const looking = setInterval(() => untracked(appActive) && void look(), LOOK_MS);
  cleanup(() => clearInterval(looking));
  return (
    <View
      ref={(node) => (view = node)}
      class="gap-3 rounded-(--radius-container) border border-accent-bright/40 bg-surface1 p-3.5 md:p-[18px]"
      role="group"
      accessibilityLabel={props.label}
      testID={props.testID}
      onLayout={moved}
    >
      {props.title}
      {untracked(() => props.children?.(steady))}
    </View>
  );
}

const Title = (props: { children: string }) => (
  <UiText size="xl" weight="semibold" leading="xl" role="header" testID="trustme-request-title" selectable>
    {props.children}
  </UiText>
);

function Plain(props: { children: JSX.Element; muted?: boolean; testID?: string }) {
  return (
    <UiText size="lg" color={props.muted ? "foreground-muted" : "foreground"} leading="lg" testID={props.testID} selectable>
      {props.children}
    </UiText>
  );
}

const Sheet = (props: { children: JSX.Element; testID: string }) => (
  <View class="gap-2 rounded-(--radius-control) border border-border bg-surface0 px-3.5 py-3 md:px-4" testID={props.testID}>
    {props.children}
  </View>
);

/** One of the email's address lines; every address stands in full. */
function Line(props: { label: string; children: JSX.Element }) {
  return (
    <View class="flex-row gap-3">
      <UiText size="lg" leading="lg" color="foreground-muted" class="w-12 shrink-0">
        {props.label}
      </UiText>
      <View class="min-w-0 flex-1 gap-0.5">{props.children}</View>
    </View>
  );
}

const Person = (props: { name?: string; address?: string }) => (
  <View class="min-w-0 max-w-full flex-row flex-wrap gap-x-2">
    <If when={props.name}>
      <UiText size="lg" leading="lg" weight="semibold" class="min-w-0 shrink" selectable>
        {props.name!}
      </UiText>
    </If>
    <If when={props.address}>
      <UiText size="lg" leading="lg" color={props.name ? "foreground-secondary" : "foreground"} class="min-w-0 shrink" selectable>
        {props.address!}
      </UiText>
    </If>
  </View>
);

const Addresses = (props: { label: string; list: readonly Address[] }) => (
  <If when={props.list.length > 0}>
    <Line label={props.label}>{props.list.map((entry) => <Person name={entry.name} address={entry.address} />)}</Line>
  </If>
);

/** Something one press away: the exact input behind a request. */
function Exactly(props: { label: string; text: string; open?: boolean }) {
  const open = signal(untracked(() => props.open === true));
  return (
    <View class="gap-2">
      <Pressable
        role="button"
        class="min-h-11 justify-center self-start pointer-fine:min-h-8"
        accessibilityLabel={props.label}
        accessibilityState={{ expanded: open() }}
        testID="trustme-request-details-toggle"
        onPress={() => open.set(!open())}
      >
        <UiText size="base" color="accent-bright">
          {open() ? "Hide the details" : props.label}
        </UiText>
      </Pressable>
      <If when={open()}>
        <View class="rounded-(--radius-control) border border-border bg-surface0 px-4 py-3">
          <UiText size="code" mono leading="code" testID="trustme-request-details" selectable>
            {props.text}
          </UiText>
        </View>
      </If>
    </View>
  );
}

const Holds = (props: { what: string; list: readonly string[] }) => (
  <If when={props.list.length > 0}>
    <View>
      <Plain muted>{props.what}</Plain>
      {props.list.map((entry) => (
        <Plain>{entry}</Plain>
      ))}
    </View>
  </If>
);

function EmailView(props: { email: Email; from: { name: string; address?: string } }) {
  return (
    <Sheet testID="trustme-request-email">
      <View class="gap-1 border-b border-border pb-2">
        <Addresses label="To" list={props.email.to} />
        <Addresses label="Cc" list={props.email.cc} />
        <Addresses label="Bcc" list={props.email.bcc} />
        <Line label="From">
          <Person name={props.from.name} address={props.from.address} />
        </Line>
      </View>
      <UiText size="lg" leading="lg" weight="semibold" selectable>
        {props.email.subject || "No subject"}
      </UiText>
      <If when={props.email.replyTo}>
        <Plain muted testID="trustme-request-reply">
          {"This answers an earlier email, which can’t be shown here. Its id is " + props.email.replyTo! + "."}
        </Plain>
      </If>
      <View class="gap-1.5" testID="trustme-request-body">
        {(props.email.body || "This email has no text.").split(/\n\s*\n/).map((paragraph) => (
          <Plain>{paragraph}</Plain>
        ))}
      </View>
      <If when={props.email.formatted}>
        {(formatted) => (
          <View class="gap-1.5 border-t border-border pt-2" testID="trustme-request-formatted">
            <Plain>Most mail apps show this version instead:</Plain>
            <Plain>{formatted().same ? "The same words, with formatting." : formatted().words || "Nothing that can be read as words."}</Plain>
            <Holds what="Links and addresses in it:" list={formatted().links} />
            <Holds what="Pictures it loads:" list={formatted().pictures} />
            <If when={!formatted().same}>
              <Plain muted>It can look different from this. What is sent stands in full below.</Plain>
            </If>
          </View>
        )}
      </If>
    </Sheet>
  );
}

function EventView(props: { event: Event }) {
  const event = () => props.event;
  return (
    <Sheet testID="trustme-request-event">
      <View class="flex-row gap-5">
        <View class="items-center">
          <Plain>{dayParts(event().start)[0]}</Plain>
          <UiText style={{ fontSize: 38, lineHeight: 42 }} weight="bold" testID="trustme-request-day">
            {dayParts(event().start)[1]}
          </UiText>
          <Plain>{dayParts(event().start)[2]}</Plain>
        </View>
        <View class="min-w-0 flex-1">
          <UiText size="xl" leading="xl" weight="semibold" selectable>
            {event().title}
          </UiText>
          <Plain testID="trustme-request-when">{event().time}</Plain>
          <If when={event().zone}>
            <Plain muted>{event().zone!}</Plain>
          </If>
          <If when={event().place}>
            <Plain>{event().place!}</Plain>
          </If>
          <If when={event().notes}>
            <Plain muted>{event().notes!}</Plain>
          </If>
        </View>
      </View>
      <Addresses label="With" list={event().guests} />
      <If when={event().calendar}>
        <Line label="In">
          <Person address={"The calendar " + event().calendar!} />
        </Line>
      </If>
    </Sheet>
  );
}

/** Said when a subagent asks: its request shows in the chat it works for. */
const By = (props: { host: HostStore; sessionId: string; agentName: string }) => (
  <If when={props.host.session(props.sessionId)?.parentID}>
    <Plain muted testID="trustme-request-by">
      {"Asked by a helper working for " + props.agentName + "."}
    </Plain>
  </If>
);

const TITLES: Partial<Record<Wish["kind"], string>> = { email: "Send this email?", event: "Add this to the calendar?", draft: "Send an email it has written?" };

export function RequestCard(props: { host: HostStore; agentName: string; request: PermissionRequest; writable: boolean }) {
  const requests = trustmeRequests(props.host);
  const store = trustmePeople(props.host);
  cleanup(store.retain());
  const issue = signal<string | undefined>(undefined);
  let gone = false;
  cleanup(() => (gone = true));
  const content = () => requests.content(props.request);
  const wish = computed(() => readWish(props.request, content().input));
  const title = () => {
    const value = wish();
    return value.kind === "other" ? value.title : value.kind === "email" && value.email.replyTo ? "Send this reply?" : TITLES[value.kind]!;
  };
  const mine = () => content().author !== undefined && content().author === store.data()?.me;
  /** Whose Google account it is: the person whose message the turn answers, or the one the helper's settings name. */
  const owner = () => (content().author ? (personById(store.data(), content().author)?.name ?? content().author!) : undefined);
  const unknown = () => content().authorUnknown === true;
  const account = () => (mine() ? "your Google account" : owner() ? owner() + "’s Google account" : "the Google account set for " + props.agentName);
  const from = () => (mine() ? { name: "You", address: content().address } : { name: unknown() ? "This app can’t tell" : (owner() ?? account().replace(/^./, (first) => first.toUpperCase())) });
  const whose = (what: string) => (mine() ? "your " + what : owner() ? owner() + "’s " + what : "the " + what + " of " + account());
  const whoseUnknown = () => (unknown() ? " This app can’t tell whose Google account it uses." : "");
  const then = () => {
    const value = wish();
    const from = unknown() ? "" : " from " + whose("address");
    if (value.kind === "email") {
      const { to, cc, bcc } = value.email;
      return "If you say yes, " + props.agentName + " sends it" + from + " to " + people([...to, ...cc, ...bcc]) + "." + whoseUnknown();
    }
    if (value.kind === "event") return "If you say yes, it goes in " + (value.event.calendar ? "the calendar " + value.event.calendar + (unknown() ? "" : ", using " + account()) : unknown() ? "the main calendar" : whose("calendar")) + (value.event.guests.length ? ", with " + people(value.event.guests) + " as " + (value.event.guests.length > 1 ? "guests" : "a guest") : "") + "." + whoseUnknown();
    if (value.kind === "draft") return "If you say yes, " + props.agentName + " sends it" + from + "." + whoseUnknown();
    return "If you say yes, " + props.agentName + " does this once.";
  };
  const labels = (): [no: string, yes: string] => {
    const action = props.request.action;
    return action.startsWith("gmail_send") ? ["Don’t send", "Send email"] : action === "calendar_create_event" ? ["Don’t add", "Add to calendar"] : ["Don’t allow", "Allow"];
  };
  const unread = () => content().phase !== "ready";
  const answering = () => requests.answering(props.request.id);
  const answer = async (decision: PermissionDecision, steady: () => Promise<boolean>) => {
    const { request } = props;
    if (!props.writable || (decision !== "reject" && unread()) || !(await steady()) || gone || props.request.id !== request.id) return;
    issue.set(undefined);
    try {
      await requests.answer(request, decision);
    } catch (error) {
      if (!gone) issue.set("Your answer wasn’t sent. " + (errorMessage(error) || "Please try again."));
    }
  };
  const remembered = () => {
    const save = props.request.save;
    if (!save?.length) return undefined;
    return save.includes("*") ? "everything of this kind" : listed(save.map(reveal));
  };
  const button = (decision: PermissionDecision, label: string, steady: () => Promise<boolean>) => (
    <Button
      class={"min-h-[46px] flex-1" + (decision === "once" ? "" : " border-foreground-muted/70")}
      labelSize="lg"
      labelWeight="semibold"
      variant={decision === "once" ? "default" : "outline"}
      leftIcon={decision === "once" ? "check" : "x"}
      loading={answering() === decision}
      disabled={!props.writable || answering() !== undefined || (decision !== "reject" && unread())}
      testID={"trustme-request-" + (decision === "once" ? "yes" : "no")}
      onPress={() => void answer(decision, steady)}
    >
      {label}
    </Button>
  );
  return (
    <Card of={props.request.id} testID={"trustme-request-" + props.request.id} label={title()} title={<Title>{title()}</Title>}>
      {(steady) => (
        <>
          <By host={props.host} sessionId={props.request.sessionID} agentName={props.agentName} />
          <If when={props.request.message}>
            <Plain>{reveal(props.request.message!)}</Plain>
          </If>
          <If when={content().phase === "loading"}>
            <View class="flex-row items-center gap-2" testID="trustme-request-loading">
              <Spinner size={18} />
              <Plain>Getting what it wants to do…</Plain>
            </View>
          </If>
          <If when={content().phase === "failed"}>
            <View class="gap-2" testID="trustme-request-failed">
              <Alert variant="error" description={"This can’t be shown right now, so you can’t say yes to it yet." + (props.request.resources.length ? " It is about: " + props.request.resources.map(reveal).join(", ") + "." : "")} />
              <Button size="sm" variant="outline" class="self-start" testID="trustme-request-retry" onPress={() => requests.retry(props.request)}>
                Try again
              </Button>
            </View>
          </If>
          <If when={content().phase === "ready"}>
            <WishView wish={wish()} from={from()} whose={unknown() ? "Gmail" : whose("Gmail")} text={rawText(props.request, content().input)} known={/^(gmail_send|calendar_create)/.test(props.request.action)} />
            <Plain testID="trustme-request-then">{then()}</Plain>
          </If>
          <If when={issue()}>{(text) => <Alert variant="error" description={text()} testID="trustme-request-issue" />}</If>
          <If when={!props.writable}>
            <Plain>You can answer when your host is back.</Plain>
          </If>
          <View class="flex-row gap-2.5">
            {button("reject", labels()[0], steady)}
            {button("once", labels()[1], steady)}
          </View>
          <If when={remembered()}>
            {(what) => (
              <View class="flex-row flex-wrap items-center gap-x-2">
                <Button
                  variant="ghost"
                  size="sm"
                  loading={answering() === "always"}
                  disabled={!props.writable || answering() !== undefined || unread()}
                  testID="trustme-request-always"
                  onPress={() => void answer("always", steady)}
                >
                  Always allow
                </Button>
                <UiText size="base" color="foreground-muted" class="min-w-0 shrink" selectable>
                  {"It won’t ask again for " + what() + "."}
                </UiText>
              </View>
            )}
          </If>
        </>
      )}
    </Card>
  );
}

function WishView(props: { wish: Wish; from: { name: string; address?: string }; whose: string; text: string; known: boolean }) {
  const of = <K extends Wish["kind"]>(kind: K) => (props.wish.kind === kind ? (props.wish as Extract<Wish, { kind: K }>) : undefined);
  return (
    <>
      <If when={of("email")}>
        {(wish) => (
          <>
            <EmailView email={wish().email} from={props.from} />
            <Exactly label="Show exactly what is sent" text={props.text} open={wish().email.formatted?.same === false} />
          </>
        )}
      </If>
      <If when={of("event")}>{(wish) => (
          <>
            <EventView event={wish().event} />
            <Exactly label="Show exactly what is sent" text={props.text} />
          </>
        )}
      </If>
      <If when={of("draft")}>
        <Sheet testID="trustme-request-draft">
          <UiText size="lg" leading="lg">
            {"The email is a draft in " + props.whose + ". It can’t be shown here, so read it there before you say yes."}
          </UiText>
        </Sheet>
        <Exactly label="Show the details" text={props.text} />
      </If>
      <If when={of("other")}>
        {(wish) => (
          <>
            <If when={props.known}>
              <Plain>This couldn’t be laid out as usual. Here is everything it says.</Plain>
            </If>
            <If when={wish().rows}>
              {(rows) => (
                <Sheet testID="trustme-request-rows">
                  {rows().map(([name, value]) => (
                    <View class="flex-row flex-wrap gap-x-3">
                      <UiText size="lg" leading="lg" color="foreground-muted">
                        {name}
                      </UiText>
                      <UiText size="lg" leading="lg" class="min-w-0 shrink" selectable>
                        {value}
                      </UiText>
                    </View>
                  ))}
                </Sheet>
              )}
            </If>
            <Exactly label="Show the details" text={props.text} open={!wish().rows} />
          </>
        )}
      </If>
    </>
  );
}

/** A question with one answer to pick or write shows its choices as buttons; any other keeps the full form. */
export function QuestionCard(props: { host: HostStore; agentName: string; form: FormInfo; writable: boolean }) {
  const field = untracked(() => (props.form.fields.length === 1 ? props.form.fields[0] : undefined));
  if (field?.type !== "string" || field.hidden) return <QuestionFormCard form={props.form} host={props.host} draft={formDraftSlot(props.host.id, props.form)} writable={props.writable} />;
  const model = untracked(() => createFormModel(props.form, props.host, () => props.writable, formDraftSlot(props.host.id, props.form)));
  const state = () => model.state();
  const idle = () => props.writable && state().phase === "editing";
  const own = () => state().texts[field.key] ?? "";
  const { words, more } = questionWords(props.form);
  const options = field.options ?? [];
  const choose = async (value: string, steady: () => Promise<boolean>) => {
    if (!idle() || !(await steady()) || !idle()) return;
    model.setText(field.key, "");
    model.setValue(field.key, value);
    void model.submit();
  };
  const leave = async (steady: () => Promise<boolean>) => {
    if ((await steady()) && idle()) void model.cancel();
  };
  const sendOwn = () => {
    if (!idle() || !own().trim()) return;
    model.setValue(field.key, undefined);
    void model.submit();
  };
  return (
    <Card of={props.form.id} testID={"trustme-question-" + props.form.id} label={words} title={/[*_`#[\n]/.test(words) ? <Markdown text={words} compact="question" /> : <Title>{words}</Title>}>
      {(steady) => (
        <>
          <By host={props.host} sessionId={props.form.sessionID} agentName={props.agentName} />
          <If when={more}>
            <Plain muted>{more!}</Plain>
          </If>
          <If when={options.length > 0}>
            <View class="flex-row flex-wrap gap-2">
              {options.map((option) => (
                <Pressable
                  role="button"
                  class="min-h-[66px] justify-center gap-0.5 rounded-(--radius-container) border border-foreground-muted/70 px-3.5 py-2.5 hover:bg-surface2 active:bg-surface2 disabled:opacity-50"
                  style={{ flexGrow: 1, flexBasis: isCompact() ? 140 : 220 }}
                  disabled={!idle()}
                  accessibilityLabel={option.label + (option.description ? ", " + option.description : "")}
                  testID={"trustme-question-choice-" + option.value}
                  onPress={() => void choose(option.value, steady)}
                >
                  <UiText size="lg" leading="lg" weight="semibold">
                    {option.label}
                  </UiText>
                  <If when={option.description}>
                    <UiText size="base" leading="base" color="foreground-secondary">
                      {option.description!}
                    </UiText>
                  </If>
                </Pressable>
              ))}
            </View>
          </If>
          <If when={!options.length || field.custom}>
            <View class="flex-row gap-2">
              <BareInput
                {...editingTextEntry(isNative)}
                spellCheck={proseSpellCheck(isNative)}
                class="h-11 min-w-0 flex-1 rounded-(--radius-control) border border-border-accent bg-surface0 px-3.5"
                value={own()}
                placeholder={field.placeholder ?? (options.length ? "Something else" : "Your answer")}
                accessibilityLabel={options.length ? "Your own answer" : words}
                readonly={!idle()}
                testID="trustme-question-own"
                onChange={(event) => model.setText(field.key, event.value)}
                onSubmit={sendOwn}
              />
              <Button leftIcon="arrow-up" variant="secondary" class="w-11 px-0" accessibilityLabel="Send your answer" disabled={!idle() || !own().trim()} testID="trustme-question-send" onPress={sendOwn} />
            </View>
          </If>
          <If when={state().error}>{(error) => <Alert variant="error" description={errorMessage(error())} />}</If>
          <Button size="sm" variant="ghost" class="self-start" disabled={!idle()} testID="trustme-question-skip" onPress={() => void leave(steady)}>
            Don’t answer
          </Button>
        </>
      )}
    </Card>
  );
}