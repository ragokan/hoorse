// Gallery page for the timeline round: the lightbox (a single image, a failed one, a gallery whose toolbar
// keeps paging under a resting pointer), a List scrolled to a text range deep in a long row, and the focus
// moves of a question card (Next focuses the next question's first stop; checkboxes take Tab, Space, Return).
import { List, type ListRef, signal, Text, type TextLayoutLine, untracked, View, type ViewRef } from "nsh";
import { Button } from "../controls/button";
import { Lightbox, type LightboxSource } from "../controls/lightbox";
import { Pressable } from "../controls/pressable";
import { RADIO_OPTION_CLASS, RadioGroup, RadioIndicator, RadioOption } from "../controls/radio";
import { revealTextRange, textRangeLineBounds } from "../controls/text-range";
import { textSize, UiText } from "../text";
import { SAMPLE_ART_COLORS as c } from "../tokens";
import { Caption, Row, Section } from "./parts";

const svg = (width: number, height: number, body: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`)}`;
const PICTURES = [
  svg(640, 400, `<rect width="640" height="400" fill="${c.number}"/><circle cx="320" cy="200" r="120" fill="${c.function}"/>`),
  svg(400, 600, `<rect width="400" height="600" fill="${c.class}"/><rect x="80" y="120" width="240" height="360" rx="24" fill="${c.tag}"/>`),
  null,
  svg(800, 300, `<rect width="800" height="300" fill="${c.string}"/><path d="M0 300 L400 60 L800 300 Z" fill="${c.keyword}"/>`),
];

function LightboxDemo() {
  const single = signal<LightboxSource | null>(null);
  const page = signal<number | null>(null);
  const saves = signal(0);
  const pageSource = (): LightboxSource | null => {
    const index = page();
    if (index === null) return null;
    const uri = PICTURES[index];
    return uri ? { type: "uri", uri } : { type: "too-large" };
  };
  return (
    <Row>
      <Button variant="outline" size="sm" onPress={() => single.set({ type: "uri", uri: PICTURES[0]! })} testID="demo-lightbox-single">
        One image
      </Button>
      <Button variant="outline" size="sm" onPress={() => single.set({ type: "failed" })} testID="demo-lightbox-failed">
        A failed image
      </Button>
      <Button variant="outline" size="sm" onPress={() => page.set(0)} testID="demo-lightbox-gallery">
        A gallery of 4
      </Button>
      <Caption testID="demo-lightbox-state">{`lightbox: ${page() !== null ? `page ${page()! + 1}` : single() ? "single" : "closed"} · saves ${saves()}`}</Caption>
      <Lightbox source={single()} onClose={() => single.set(null)} testID="demo-single-lightbox" />
      <Lightbox
        source={pageSource()}
        onClose={() => page.set(null)}
        gallery={
          page() === null
            ? undefined
            : {
                index: page()!,
                count: PICTURES.length,
                onNavigate: (direction) => page.set(Math.min(PICTURES.length - 1, Math.max(0, page()! + direction))),
                onSave: () => saves.set(saves() + 1),
              }
        }
      />
    </Row>
  );
}

const LONG_ROW = Array.from({ length: 60 }, (_, i) => (i === 50 ? "Line 50 holds the needle we look for" : `Line ${i} of a long agent message`)).join("\n");
const NEEDLE = LONG_ROW.indexOf("needle");
const REVEAL_ROWS = ["Row 0", "Row 1", "Row 2", LONG_ROW, "Row 4", "Row 5"];
const LONG_INDEX = 3;

function RevealDemo() {
  let list: ListRef | undefined;
  let text: ViewRef | undefined;
  const lines = signal<TextLayoutLine[]>([]);
  const where = signal("needle: not looked for");
  let pending = false;
  // Where the needle's line sits in the list's viewport, in percent (0 its top, 100 its bottom).
  const report = async () => {
    const box = textRangeLineBounds(untracked(lines), NEEDLE, NEEDLE + 6, LONG_ROW);
    const [t, l] = await Promise.all([text?.measure(), list?.measure()]);
    if (!box || !t || !l) return where.set("needle: not laid out");
    const middle = t.pagePosition.y + box.origin.y + box.size.height / 2 - l.pagePosition.y;
    where.set(`needle at ${Math.round((middle / l.bounds.size.height) * 100)}%`);
  };
  const reveal = async () => {
    if (!list || !text || !untracked(lines).length) return;
    pending = false;
    await revealTextRange({ list, text, lines: untracked(lines), start: NEEDLE, end: NEEDLE + 6, content: LONG_ROW });
    await report();
  };
  return (
    <View class="gap-2">
      <Row>
        <Button
          variant="outline"
          size="sm"
          onPress={() => {
            list?.scrollToIndex({ index: LONG_INDEX, viewPosition: 0.3, animated: false });
            void report();
          }}
          testID="demo-reveal-row"
        >
          Scroll to the row
        </Button>
        <Button
          variant="outline"
          size="sm"
          onPress={() => {
            pending = true;
            list?.scrollToIndex({ index: LONG_INDEX, viewPosition: 0, animated: false });
            void reveal();
          }}
          testID="demo-reveal-needle"
        >
          Reveal the needle
        </Button>
        <Caption testID="demo-reveal-where">{where()}</Caption>
      </Row>
      <View class="h-[240px] w-[480px] overflow-hidden rounded-(--radius-legacy-8) border border-border">
        <List ref={(node) => (list = node)} each={REVEAL_ROWS} keyExtractor={(row) => row.slice(0, 12)} estimatedItemSize={40} class="flex-1" testID="demo-reveal-list">
          {(row, index) => (
            <View class="border-b border-border px-3 py-2">
              <Text
                ref={index() === LONG_INDEX ? (node) => (text = node) : undefined}
                onTextLayout={
                  index() === LONG_INDEX
                    ? (e) => {
                        lines.set(e.lines);
                        if (pending) void reveal();
                      }
                    : undefined
                }
                class={`${textSize.sm} text-foreground`}
              >
                {row()}
              </Text>
            </View>
          )}
        </List>
      </View>
    </View>
  );
}

const COLORS = ["Red", "Green", "Blue"];
const TOPPINGS = ["Cheese", "Olives", "Basil"];

/** Two questions; Next and Back focus the shown question's first stop. */
function FocusDemo() {
  const question = signal(0);
  const navigated = signal(false);
  const color = signal("Green");
  const toppings = signal<string[]>([]);
  const go = (next: number) => {
    navigated.set(true);
    question.set(next);
  };
  return (
    <View class="w-[360px] gap-2">
      <Each of={[question()]} key={(index) => String(index)}>
        {(index) =>
          index() === 0 ? (
            <ColorQuestion color={color()} onSelect={color.set} focusOnMount={untracked(navigated)} />
          ) : (
            <ToppingsQuestion
              toppings={toppings()}
              onToggle={(name) => toppings.set(toppings().includes(name) ? toppings().filter((t) => t !== name) : [...toppings(), name])}
              focusOnMount={untracked(navigated)}
            />
          )
        }
      </Each>
      <Row>
        <Button size="sm" variant="outline" onPress={() => go(question() === 0 ? 1 : 0)} testID="demo-question-next">
          {question() === 0 ? "Next" : "Back"}
        </Button>
        <Caption testID="demo-question-answers">{`color ${color()} · toppings ${toppings().join(", ") || "none"}`}</Caption>
      </Row>
    </View>
  );
}

/** Focuses `ref()` once it is laid out, when asked to (the view must be on screen to take the focus). */
function focusWhenLaidOut(focus: boolean, ref: () => ViewRef | undefined) {
  let done = !focus;
  return () => {
    if (done) return;
    done = true;
    ref()?.focus();
  };
}

function ColorQuestion(props: { color: string; onSelect: (color: string) => void; focusOnMount: boolean }) {
  let checked: ViewRef | undefined;
  const focus = focusWhenLaidOut(props.focusOnMount, () => checked);
  return (
    <RadioGroup class="gap-1" axis="vertical" accessibilityLabel="Pick a color">
      <Each of={COLORS}>
        {(name) => (
          <RadioOption
            class={RADIO_OPTION_CLASS}
            checked={props.color === name()}
            accessibilityLabel={name()}
            ref={(node: ViewRef) => {
              if (untracked(() => props.color) === name()) checked = node;
            }}
            onLayout={() => {
              if (untracked(() => props.color) === name()) focus();
            }}
            onSelect={() => props.onSelect(name())}
            testID={`demo-color-${name().toLowerCase()}`}
          >
            <View class="flex-row items-center gap-2">
              <RadioIndicator checked={props.color === name()} kind="radio" />
              <UiText>{name()}</UiText>
            </View>
          </RadioOption>
        )}
      </Each>
    </RadioGroup>
  );
}

function ToppingsQuestion(props: { toppings: string[]; onToggle: (name: string) => void; focusOnMount: boolean }) {
  let first: ViewRef | undefined;
  const focus = focusWhenLaidOut(props.focusOnMount, () => first);
  return (
    <View class="gap-1">
      <Each of={TOPPINGS}>
        {(name, index) => (
          <Pressable
            class={RADIO_OPTION_CLASS}
            role="checkbox"
            selected={props.toppings.includes(name())}
            accessibilityLabel={name()}
            ref={index() === 0 ? (node: ViewRef) => (first = node) : undefined}
            onLayout={index() === 0 ? focus : undefined}
            onPress={() => props.onToggle(name())}
            testID={`demo-topping-${name().toLowerCase()}`}
          >
            <View class="flex-row items-center gap-2">
              <RadioIndicator checked={props.toppings.includes(name())} kind="checkbox" />
              <UiText>{name()}</UiText>
            </View>
          </Pressable>
        )}
      </Each>
    </View>
  );
}

export function LightboxKitPage() {
  return (
    <View class="gap-6">
      <Section title="Lightbox: one image, a failed one, a gallery (toolbar, i / n, arrow keys, Save image)">
        <LightboxDemo />
      </Section>
      <Section title="revealTextRange: a List scrolled to a text range deep in a long row (find in chat)">
        <RevealDemo />
      </Section>
      <Section title="Focus: Next focuses the next question's first stop; checkboxes take Tab, Space and Return">
        <FocusDemo />
      </Section>
    </View>
  );
}