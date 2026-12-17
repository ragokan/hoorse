// The question card (`QuestionFormCard`, `QuestionActions`: a row inside the card on wide layouts, split
// Dismiss | Next on compact), over core's form model (src/core/model/forms.ts: the phases, the answer and the reasons the
// primary action waits, and the draft slot (form-drafts.ts) the answer in progress is seeded from and written to).
// Single-choice options are src/ui's `RadioGroup` (roving tab stop and arrow keys). After
// Next, the next question's first stop takes the focus (`focusOnMount`): the checked radio (else the
// first), the first checkbox, or the text input; NSH focuses a view only once it is laid out, so it is
// focused from its `onLayout` (src/ui's FocusDemo pattern).
import { cleanup, computed, effect, openUrl, Scroll, signal, untracked, View, type ViewRef } from "nsh";
import { isCompact, isNative } from "../../../app";
import { Alert } from "../../../ui/controls/alert";
import { Button } from "../../../ui/controls/button";
import { rowIconHitSlop } from "../../../ui/controls/hit-slop";
import { cx } from "../../../ui/controls/shared";
import { Icon } from "../../../ui/icons/Icon";
import { controlSizing, sizingClass } from "../../../ui/mobile/sizing";
import { type TextSize, UiText } from "../../../ui/text";
import { SHADOW_CLASS, SHADOW_ELEVATION } from "../../../ui/tokens";
import { fontSizes, lineHeightOf } from "../../../ui/appearance";
import {
  errorMessage,
  evaluateForm,
  formFields,
  initialFormDraft,
  setFormText,
  setFormValue,
  toggleFormOption,
  type FormDraft,
  type FormInfo,
  type FormValue,
  type HostStore,
} from "../../../core/index";
import { Markdown } from "../markdown/markdown";
import { BareInput, editingTextEntry } from "../../../ui/controls/inline-input";
import { Pressable } from "../../../ui/controls/pressable";
import { RADIO_OPTION_CLASS, RadioGroup, RadioIndicator, RadioOption } from "../../../ui/controls/radio";
import type { FormDraftSlot } from "./form-drafts";

type Field = FormInfo["fields"][number];
type Phase = "editing" | "replying" | "cancelling" | "done";
type Outcome = "replied" | "cancelled";

interface FormState {
  answer: Record<string, FormValue>;
  fields: Field[];
  values: Record<string, FormValue>;
  texts: Record<string, string>;
  /** The current question's page, kept inside the fields still active. */
  page: number;
  phase: Phase;
  outcome: Outcome | null;
  error: unknown;
  canSubmit: boolean;
}

/**
 * `openSessionForm`: the draft, the phase and the reply of one form. The draft slot is where the answer
 * in progress outlives this model (form-drafts.ts): the model seeds from it once as it opens — a saved
 * draft replaces the defaults whole, so what the user cleared stays cleared — and writes every edit and
 * its page back; the slot is cleared once the host takes the reply or the dismissal. Exported for its
 * unit test (form.test.ts).
 */
export function createFormModel(
  form: FormInfo,
  host: Pick<HostStore, "replyForm" | "cancelForm">,
  writable: () => boolean,
  slot: FormDraftSlot,
) {
  const saved = slot.read();
  const draft = signal<FormDraft>(
    saved ? { values: { ...saved.values }, texts: { ...saved.texts } } : initialFormDraft(form),
  );
  const page = signal(saved?.page ?? 0);
  const phase = signal<Phase>("editing");
  const outcome = signal<Outcome | null>(null);
  const error = signal<unknown>(null);
  let closed = false;
  cleanup(() => (closed = true));
  const state = computed((): FormState => {
    const evaluated = evaluateForm(form, draft());
    return {
      answer: evaluated.answer,
      fields: evaluated.fields,
      values: draft().values,
      texts: draft().texts,
      page: Math.min(page(), Math.max(0, evaluated.fields.length - 1)),
      phase: phase(),
      outcome: outcome(),
      error: error(),
      canSubmit: writable() && phase() === "editing" && evaluated.valid,
    };
  });
  const editable = () => !closed && phase() === "editing";
  const known = (key: string) => form.fields.some((field) => field.key === key);
  const send = async (action: "reply" | "cancel") => {
    if (!editable() || !writable() || (action === "reply" && !state().canSubmit)) return;
    const answer = state().answer;
    phase.set(action === "reply" ? "replying" : "cancelling");
    error.set(null);
    try {
      if (action === "reply") await host.replyForm(form, answer);
      else await host.cancelForm(form);
      slot.clear();
      if (closed) return;
      phase.set("done");
      outcome.set(action === "reply" ? "replied" : "cancelled");
    } catch (cause) {
      if (closed) return;
      phase.set("editing");
      error.set(action === "reply" ? new Error("Could not send your response. Try again.") : cause);
    }
  };
  /** Writes the answer in progress (and the page) to the slot, where it outlives this model. */
  function save() {
    slot.write({ values: { ...draft().values }, texts: { ...draft().texts }, page: page() });
  }
  return {
    state,
    setValue(key: string, value: FormValue | undefined) {
      if (!editable() || !known(key)) return;
      draft.set(setFormValue(draft(), key, value));
      save();
      error.set(null);
    },
    setPage(next: number) {
      if (!editable()) return;
      page.set(next);
    },
    toggleOption(key: string, index: number) {
      if (!editable()) return;
      draft.set(toggleFormOption(form, draft(), key, index));
      save();
      error.set(null);
    },
    setText(key: string, text: string) {
      if (!editable()) return;
      draft.set(setFormText(form, draft(), key, text));
      save();
      error.set(null);
    },
    submit: () => send("reply"),
    cancel: () => send("cancel"),
  };
}
type Model = ReturnType<typeof createFormModel>;

function fieldTitle(field: Field) {
  return "title" in field ? (field.title ?? field.key) : field.key;
}

function fieldQuestion(field: Field): string {
  return ("description" in field ? field.description : undefined) || fieldTitle(field);
}

function answered(field: Field, state: FormState) {
  const value = state.answer[field.key];
  return value !== undefined && value !== "" && (!Array.isArray(value) || value.length > 0) && (field.type !== "external" || value === true);
}

/** What a field still needs before its page can be left. */
function missing(field: Field, state: FormState): string {
  const custom = "custom" in field && field.custom;
  if (field.type === "external") return "Open the link and confirm you completed the step.";
  if (field.type === "number" || field.type === "integer") {
    if (state.texts[field.key]?.trim()) return field.type === "integer" ? "Enter a whole number." : "Enter a valid number.";
    return "Enter a number to continue.";
  }
  if (field.type === "multiselect") return custom ? "Choose at least one option or type your own answer." : "Choose at least one option.";
  if (field.type === "string" && field.options?.length) return custom ? "Choose an option or type your own answer." : "Choose an option.";
  return "Type an answer to continue.";
}

/** Why the primary action is unavailable, or what became of it. */
function actionStatus(input: { state: FormState; field: Field | undefined; index: number; last: boolean; writable: boolean }): string | undefined {
  const { state, field, index, last, writable } = input;
  if (state.phase === "replying") return "Sending your answer…";
  if (state.phase === "cancelling") return "Dismissing the question…";
  if (state.phase === "done") return state.outcome === "cancelled" ? "Question dismissed." : "Answer sent.";
  if (!writable) return "Reconnect to the host to answer.";
  if (!field) return undefined;
  const needsAnswer = (candidate: Field) => (candidate.type === "external" || ("required" in candidate && candidate.required)) && !answered(candidate, state);
  if (needsAnswer(field)) return missing(field, state);
  if (!last || state.canSubmit) return undefined;
  const blocker = state.fields.findIndex((candidate, at) => at !== index && needsAnswer(candidate));
  if (blocker >= 0) return `Question ${blocker + 1} still needs an answer.`;
  return field.type === "number" || field.type === "integer" ? missing(field, state) : "Check your answers before submitting.";
}

/** An external step always needs its confirmation; other fields when they are required. */
function needsAnswer(field: Field): boolean {
  return field.type === "external" || Boolean((field as { required?: boolean }).required);
}

function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

function OptionContent(props: { label: string; description?: string; selected: boolean; multiple: boolean }) {
  return (
    <>
      <RadioIndicator checked={props.selected} kind={props.multiple ? "checkbox" : "radio"} />
      <View class="flex-1 gap-1">
        {/* The label always reads in the normal foreground; only the description is muted, so an unchosen choice does not look disabled. */}
        <Markdown text={props.label} compact plain selectable={false} />
        {props.description ? (
          <View testID="question-form-option-description">
            {/* The chosen row's accent fill (8 %) dims the muted text under AA on the Monokai themes: it takes the next step up. */}
            <Markdown text={props.description} compact muted={props.selected ? "secondary" : true} />
          </View>
        ) : null}
      </View>
    </>
  );
}

/**
 * Focuses `ref()` once it is laid out, when asked to (a view not on screen takes no focus). The views forward
 * their `ref` through a function, never `ref={undefined}`: the web host fails to mount a view given an
 * explicit undefined ref.
 */
function focusWhenLaidOut(focus: boolean, ref: () => ViewRef | undefined) {
  let done = !focus;
  return () => {
    if (done) return;
    done = true;
    ref()?.focus();
  };
}

interface OptionProps {
  label: string;
  description?: string;
  selected: boolean;
  multiple: boolean;
  disabled: boolean;
  testID?: string;
  onPress: () => void;
  ref?: (node: ViewRef) => void;
  onLayout?: () => void;
}

/** One choice: a radio (in a `RadioGroup`) or a checkbox, its Markdown label and description. */
function Option(props: OptionProps) {
  if (!props.multiple)
    return (
      <RadioOption
        class={RADIO_OPTION_CLASS}
        checked={props.selected}
        disabled={props.disabled}
        accessibilityLabel={props.label}
        testID={props.testID ?? "question-form-option"}
        ref={(node) => props.ref?.(node)}
        onLayout={props.onLayout}
        onSelect={props.onPress}
      >
        {/* A radio can't uncheck itself; re-pressing clears the answer, so the checked option's
            content takes that press. */}
        <View class="flex-1 flex-row items-start gap-3" onPress={props.selected && !props.disabled ? props.onPress : undefined}>
          <OptionContent label={props.label} description={props.description} selected={props.selected} multiple={false} />
        </View>
      </RadioOption>
    );
  return (
    <Pressable
      class={RADIO_OPTION_CLASS}
      role="checkbox"
      selected={props.selected}
      disabled={props.disabled}
      accessibilityLabel={props.label}
      testID={props.testID ?? "question-form-option"}
      ref={(node) => props.ref?.(node)}
      onLayout={props.onLayout}
      onPress={props.onPress}
    >
      <View class="flex-1 flex-row items-start gap-3">
        <OptionContent label={props.label} description={props.description} selected={props.selected} multiple />
      </View>
    </Pressable>
  );
}

type InputField = Exclude<Field, { type: "boolean" | "external" }>;
function hasTextInput(field: Field): field is InputField {
  if (field.type === "external" || field.type === "boolean") return false;
  if (field.type === "integer" || field.type === "number") return true;
  if (field.type !== "string" && field.type !== "multiselect") return true;
  return !field.options?.length || !!field.custom;
}

function FieldInput(props: {
  field: InputField;
  text: string;
  disabled: boolean;
  onChange: (text: string) => void;
  onSubmit: () => void;
  ref?: (node: ViewRef) => void;
  onLayout?: () => void;
}) {
  const placeholder = () => {
    const field = props.field;
    if (field.type === "multiselect") return "Other…";
    if (field.type === "string") return field.placeholder ?? (field.options?.length ? "Other…" : "Type your answer…");
    return "Enter a number";
  };
  return (
    <BareInput
      {...editingTextEntry(isNative)}
      value={props.text}
      placeholder={placeholder()}
      readonly={props.disabled}
      keyboardType={props.field.type === "number" || props.field.type === "integer" ? "numeric" : "default"}
      accessibilityLabel={fieldQuestion(props.field)}
      // The mockup's `.other`: 44 tall, radius 8, 14 in (13 inside the hairline), `surface2`; the accent hairline once it
      // holds text (it adds to the chosen option).
      class={cx("h-11 rounded-(--radius-control) border bg-surface2 px-[13px]", props.text.length ? "border-border-accent" : "border-transparent")}
      accessibilityState={{ selected: props.text.length > 0 }}
      testID="question-form-input"
      ref={(node) => props.ref?.(node)}
      onLayout={props.onLayout}
      onChange={(event) => props.onChange(event.value)}
      onSubmit={() => props.onSubmit()}
    />
  );
}

function ExternalField(props: { field: Extract<Field, { type: "external" }>; disabled: boolean; checked: boolean; onToggle: () => void }) {
  const failure = signal<unknown>(undefined);
  const supported = () => isHttpUrl(props.field.url);
  return (
    <>
      <UiText size="base" color="foreground-muted" selectable>
        {supported() ? new URL(props.field.url).origin : "Unsupported link. Only HTTP and HTTPS links can be opened."}
      </UiText>
      <Button
        variant="outline"
        disabled={props.disabled || !supported()}
        onPress={() => {
          if (!supported()) return;
          Promise.resolve(openUrl(props.field.url)).catch((error: unknown) => failure.set(error));
        }}
      >
        Open link
      </Button>
      <Option label="I completed this step" selected={props.checked} multiple disabled={props.disabled} onPress={props.onToggle} />
      {failure() ? <Alert variant="error" description={errorMessage(failure())} /> : null}
    </>
  );
}

/** The current question's controls: its options, a checkbox, a link step or a text input. */
function FormFieldView(props: { field: Field; model: Model; disabled: boolean; focusOnMount: boolean; onNext: () => void }) {
  const state = () => props.model.state();
  const value = () => state().values[props.field.key];
  const options = () => (props.field.type === "string" || props.field.type === "multiselect" ? (props.field.options ?? []) : []);
  const multiple = () => props.field.type === "multiselect";
  const selected = (option: string) => (Array.isArray(value()) ? (value() as string[]).includes(option) : value() === option);
  // `firstTab`: the first checkbox, or the checked radio (else the first); without options, the input.
  const firstTab = untracked(() => (multiple() ? 0 : Math.max(0, options().findIndex((option) => selected(option.value)))));
  const hasOptions = untracked(() => options().length > 0);
  let firstStop: ViewRef | undefined;
  const focusFirstStop = focusWhenLaidOut(untracked(() => props.focusOnMount), () => firstStop);
  const stopProps = (index: number) =>
    index === firstTab ? { ref: (node: ViewRef) => (firstStop = node), onLayout: focusFirstStop } : {};
  // The mockup's `.opts`: 2 apart, 6 past the card's inset on each side; 12 above the actions (`pb-1` and the card's 8).
  return (
    <View class="gap-2 pb-1">
      {options().length ? (
        multiple() ? (
          <View class="-mx-1.5 gap-0.5">
            {options().map((option, index) => (
              <Option
                label={option.label}
                description={option.description}
                selected={selected(option.value)}
                multiple
                disabled={props.disabled}
                {...stopProps(index)}
                onPress={() => props.model.toggleOption(props.field.key, index)}
              />
            ))}
          </View>
        ) : (
          <RadioGroup class="-mx-1.5 gap-0.5" axis="vertical" accessibilityLabel={fieldQuestion(props.field)}>
            {options().map((option, index) => (
              <Option
                label={option.label}
                description={option.description}
                selected={selected(option.value)}
                multiple={false}
                disabled={props.disabled}
                {...stopProps(index)}
                onPress={() => props.model.toggleOption(props.field.key, index)}
              />
            ))}
          </RadioGroup>
        )
      ) : null}
      {props.field.type === "boolean" ? (
        <Option
          label={props.field.title ?? props.field.key}
          selected={value() === true}
          multiple
          disabled={props.disabled}
          onPress={() => props.model.setValue(props.field.key, value() !== true)}
        />
      ) : null}
      {props.field.type === "external" ? (
        <ExternalField
          field={props.field}
          disabled={props.disabled}
          checked={value() === true}
          onToggle={() => props.model.setValue(props.field.key, value() !== true)}
        />
      ) : null}
      {hasTextInput(props.field) ? (
        <FieldInput
          field={props.field}
          text={state().texts[props.field.key] ?? ""}
          disabled={props.disabled}
          {...(hasOptions ? {} : { ref: (node: ViewRef) => (firstStop = node), onLayout: focusFirstStop })}
          onChange={(text) => props.model.setText(props.field.key, text)}
          onSubmit={props.onNext}
        />
      ) : null}
    </View>
  );
}

/**
 * Tabs, one per question, with a check on answered ones; hidden for a lone question. Wide layouts show titled tabs that wrap
 * onto further rows when a form has too many for one, each the mockup's chip (`.chip`) at the Mac's 28 pt target: 28 tall and
 * radius 8, its padding less the hairline, the label at `compact` (an earlier 15, at most 2 under: 14), the presses landing up to
 * 44 touch-sized; a tab is at least 72 wide and at most 320, a really long title cut there, and the rows sit a press pitch
 * apart (6 on a pointer, 16 on touch, so two rows' 44 pt press areas meet but do not overlap). Compact layouts show the same
 * titled tabs in one horizontal strip that scrolls sideways, its active tab revealed as you move between them (14 pt label,
 * 8 pt of hit slop above and below: 44 pressed). The accessible name says "Question N of M" either way.
 */
function QuestionNav(props: { questions: Field[]; activeIndex: number; isAnswered: (index: number) => boolean; disabled: boolean; onSelect: (index: number) => void }) {
  const tabViews = new Map<number, ViewRef>();
  // Keep the active tab in view as the page moves (the compact strip scrolls sideways; the wide row wraps, so nothing to scroll).
  effect(() => {
    const active = props.activeIndex;
    if (isCompact()) tabViews.get(active)?.reveal({ horizontal: "nearest", animated: false });
  });
  const tabs = () =>
    props.questions.map((question, index) => {
      const active = () => index === props.activeIndex;
      return (
        <Pressable
          ref={(node: ViewRef) => {
            if (node) tabViews.set(index, node);
          }}
          class={cx(
            "flex-row items-center gap-1.5 border bg-surface1 hover:bg-surface2 active:opacity-90",
            navTabClass(),
            active() ? "border-border-accent bg-surface2" : "border-border",
          )}
          hitSlop={navHitSlop()}
          role="tab"
          selected={active()}
          disabled={props.disabled}
          accessibilityLabel={`Question ${index + 1} of ${props.questions.length}`}
          testID={`question-form-question-nav-${index + 1}`}
          onPress={() => props.onSelect(index)}
        >
          {props.isAnswered(index) ? (
            <Icon
              name="check"
              size={14}
              color={active() ? "foreground" : "foreground-muted"}
              testID={`question-form-question-nav-${index + 1}-check`}
            />
          ) : null}
          <UiText
            control
            weight="book"
            size="compact"
            color={active() ? "foreground" : "foreground-secondary"}
            class="min-w-0 shrink"
            numberOfLines={1}
          >
            {fieldTitle(question)}
          </UiText>
        </Pressable>
      );
    });
  return (
    <>
      {props.questions.length > 1 ? (
        <If
          when={isCompact()}
          else={
            <View
              class={cx("flex-row flex-wrap items-center gap-x-1.5", sizingClass("gap-y", { touch: 16, pointer: 6 }))}
              role="tablist"
              testID="question-form-question-nav"
            >
              {tabs()}
            </View>
          }
        >
          <Scroll horizontal scrollbar={false} class="w-full" contentClass="flex-row items-center gap-1.5 pr-1" testID="question-form-question-nav-scroll">
            <View class="flex-row items-center gap-1.5" role="tablist" testID="question-form-question-nav">
              {tabs()}
            </View>
          </Scroll>
        </If>
      ) : null}
    </>
  );
}

function fieldQuestionText(form: FormInfo, field: Field | undefined) {
  let question = form.title ?? "";
  if (field && field.type !== "external") {
    question = field.description ?? field.title ?? form.title ?? field.key;
    if (form.title && form.metadata?.kind !== "question" && question !== form.title) question = `${form.title}\n\n${question}`;
  }
  return question;
}

/** The reason's size: the mockup's 12 (`.qhint`), 12.5 touch-sized. */
const statusSize = (): TextSize => (controlSizing() === "touch" ? "note" : "sm");

function statusLineHeight() {
  return lineHeightOf(fontSizes()[statusSize()], "ui");
}

/**
 * A question tab's box (`QuestionNav`): 28 tall, radius 8, between 72 and 320 wide, its sides padded 10 on touch (the border
 * inside), the label `compact` (14 on touch, 14.5 with a pointer). Wide layouts wrap; compact layouts keep their natural width
 * in the one horizontal strip. The slop brings a press to the 44 pt floor on touch.
 */
function navTabClass(): string {
  return cx(
    "min-h-7 min-w-[72px] max-w-[320px] rounded-(--radius-control)",
    isCompact() ? "shrink-0 px-[10px]" : cx("shrink", sizingClass("px", { touch: 10, pointer: 9 })),
  );
}
/** The tabs' gap (`gap-x-1.5`): a tab's press area takes at most half of it toward a neighbour, so two never overlap. */
const NAV_TAB_GAP = 6;
/** A tab's press area: 44 tall on touch (8 pt of slop above and below), the sides half the gap out; the Mac's pointer has none. */
const navHitSlop = () => rowIconHitSlop(28, NAV_TAB_GAP);

type ActionsLayout = "split" | "row";

/** What the card's actions show: the phase, the labels, the reason and the two actions. */
interface QuestionActionsView {
  phase: Phase;
  outcome: Outcome | null;
  label: "Submit" | "Next";
  primaryDisabled: boolean;
  dismissDisabled: boolean;
  status: string | undefined;
  onPrimary(): void;
  onDismiss(): void;
}

/**
 * `QuestionActions`: the row of buttons and what it says, at the card's bottom: `row` on wide layouts (the buttons their own
 * width, at the start), `split` on compact (Dismiss and Next share the width 1 : 1.4, the reason centered under them).
 * The buttons stay the same views until the question settles (`Button`'s `loading` swaps only the glyph for a spinner
 * while it sends): a ternary on the view would build them again at every change, the keyboard focus going with them.
 */
function QuestionActions(props: { view: () => QuestionActionsView; layout: () => ActionsLayout }) {
  const view = () => props.view();
  // The pending cards' button sizing: 30 pt (`xs`) with a pointer; 32 pt (`sm`) wherever touch is the sizing, with
  // the Button's own 6 pt vertical hit slop for the 44 pt press area and the label a step down the ladder
  // (`compact`, 14 pt; the glyph is `sm`'s 14 pt). A wide touch layout (an iPad) takes touch sizing too.
  const cardButtonSize = () => (controlSizing() === "pointer" ? "xs" : "sm");
  const cardButtonLabelSize = () => (controlSizing() === "pointer" ? undefined : "compact");
  const done = computed(() => view().phase === "done");
  // The reason keeps its own line under the buttons while it shows (`statusSlot`, the mockup's `.qhint`), so a
  // reason that goes away once an option is chosen does not move the buttons; with none, the line takes no space.
  const status = () => (
    <If when={view().status}>
      {(text) => (
        <View class={cx("justify-center", props.layout() === "split" && "items-center")} style={{ minHeight: statusLineHeight() }}>
          <UiText size={statusSize()} color="foreground-muted" class={cx("px-1", props.layout() === "split" && "text-center")} testID="question-form-status">
            {text()}
          </UiText>
        </View>
      )}
    </If>
  );
  return (
    <If
      when={!done()}
      else={
        <View class="flex-row items-center gap-2 px-1" testID="question-form-settled">
          <Icon name={view().outcome === "cancelled" ? "x" : "check"} size={14} color="foreground-muted" />
          <UiText size="sm" color="foreground-muted" class="px-1">
            {view().status ?? ""}
          </UiText>
        </View>
      }
    >
      <View class="flex-row items-center justify-start gap-2" testID="question-form-actions">
        <Button
          variant="outline"
          size={cardButtonSize()}
          labelSize={cardButtonLabelSize()}
          leftIcon="x"
          class={props.layout() === "split" ? "flex-1" : undefined}
          loading={view().phase === "cancelling"}
          disabled={view().dismissDisabled}
          accessibilityLabel="Dismiss"
          testID="question-form-dismiss"
          onPress={() => view().onDismiss()}
        >
          Dismiss
        </Button>
        <Button
          variant="default"
          // The card's 550, as Dismiss: its fill marks the primary (the user: two weights per card).
          labelWeight="medium"
          size={cardButtonSize()}
          labelSize={cardButtonLabelSize()}
          leftIcon="check"
          style={props.layout() === "split" ? { flexGrow: 1.4, flexBasis: 0 } : undefined}
          loading={view().phase === "replying"}
          disabled={view().primaryDisabled}
          accessibilityLabel={view().label}
          testID="question-form-primary-action"
          onPress={() => view().onPrimary()}
        >
          {view().label}
        </Button>
      </View>
      {/* The reason follows the buttons, centred under split buttons (the mockup's `.qhint`). */}
      {status()}
    </If>
  );
}

export interface QuestionFormCardProps {
  form: FormInfo;
  host: HostStore;
  /** Where the answer in progress outlives this card (form-drafts.ts). */
  draft: FormDraftSlot;
  writable: boolean;
}

export function QuestionFormCard(props: QuestionFormCardProps) {
  const model = createFormModel(props.form, props.host, () => props.writable, props.draft);
  const state = () => model.state();
  // `go(next, focus)`: Next moves the focus to the next question's first stop; the tabs don't. The page
  // itself lives in the model (and its draft slot), so a remounted card opens where the user left it.
  const navigated = signal(false);
  const go = (next: number, focus = false) => {
    navigated.set(focus);
    model.setPage(next);
  };
  const index = () => state().page;
  const field = () => state().fields[index()];
  const disabled = () => !props.writable || state().phase !== "editing";
  const last = () => index() === state().fields.length - 1;
  const primaryDisabled = () =>
    disabled() || (last() ? !state().canSubmit : !field() || (needsAnswer(field()!) && !answered(field()!, state())));
  const next = () => {
    if (primaryDisabled()) return;
    if (last()) void model.submit();
    else go(index() + 1, true);
  };
  const dismiss = () => void model.cancel();
  const status = () => actionStatus({ state: state(), field: field(), index: index(), last: last(), writable: props.writable });
  const fieldKey = computed(() => field()?.key ?? "");
  // What the actions show (`QuestionActionsView`).
  const view = computed(
    (): QuestionActionsView => ({
      phase: state().phase,
      outcome: state().outcome,
      label: last() ? "Submit" : "Next",
      primaryDisabled: Boolean(primaryDisabled()),
      dismissDisabled: disabled(),
      status: status(),
      onPrimary: next,
      onDismiss: dismiss,
    }),
  );
  return (
    // 13 above, 15 at the sides and under (inside the 1 pt ring), sections 8 apart; the bottom matches the side padding.
    <View
      class={cx(
        "gap-2 rounded-(--radius-container) border border-border-accent-over-page bg-surface1 px-[15px] pt-[13px] pb-[15px] md:rounded-(--radius-container)",
        SHADOW_CLASS.lg,
      )}
      android={{ elevation: SHADOW_ELEVATION.lg }}
      testID="question-form-card"
    >
      <QuestionNav
        questions={state().fields}
        activeIndex={index()}
        isAnswered={(at) => answered(state().fields[at]!, state())}
        disabled={disabled()}
        onSelect={(at) => go(at)}
      />
      <View class="flex-1 flex-row items-center gap-2 pb-1">
        <View class="flex-1" testID="question-form-current-question">
          <Markdown text={fieldQuestionText(props.form, field())} compact="question" />
        </View>
      </View>
      {/* One view per question, handed its field untracked: `state()` makes the
          field again on every edit, and the view's choices of what to show (ternaries) would follow it and build
          their branch again, the input and the options losing the focus at the first key. */}
      <Each of={fieldKey() ? [fieldKey()] : []} key={(key) => key}>
        {() => <FormFieldView field={untracked(field)!} model={model} disabled={disabled()} focusOnMount={untracked(navigated)} onNext={next} />}
      </Each>
      {state().error ? <Alert variant="error" size="sm" description={errorMessage(state().error)} /> : null}
      <QuestionActions view={view} layout={() => (isCompact() ? "split" : "row")} />
    </View>
  );
}
