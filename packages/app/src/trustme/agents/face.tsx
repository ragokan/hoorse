// An agent's face: one character whose ears, eyes and stance say what the agent is doing, its body in the agent's colour.
// The drawings are the maintainer's, on a 24 grid. The shape carries the state (never the colour alone) and the label names
// it. An SVG image per layer: only Working has two, so its eyes can move without drawing the rest again.
import { computed, createMotion, Easing, Image, View } from "nsh";
import { contrastRatio } from "../../ui/color";
import { indicatorPhase, playOnSharedClock, type StatusBucket, whileIndicatorShown } from "../../ui";

type Face = "needs" | "review" | "failed" | "working" | "waiting" | "idle" | "done";

/** The face of each state. Unknown (the host is away) has the calm one: its label and the words beside it say so. */
const FACE_OF: Record<StatusBucket, Face> = {
  needs_input: "needs",
  usage_limited: "needs",
  attention: "review",
  failed: "failed",
  running: "working",
  waiting: "waiting",
  idle: "idle",
  done: "done",
  unknown: "idle",
};

const EAR = "M5.7 10.6Q3.9 5 6.9 1.2Q10.5 4.4 10.5 10.2Z";
const HEAD = "M7 8.6Q12 6.7 17 8.6C19.2 9.6 20.8 13.2 20.8 17Q20.8 22.4 16.2 22.4H7.8Q3.2 22.4 3.2 17C3.2 13.2 4.8 9.6 7 8.6Z";
const OUTLINE =
  "M5.7 10.4Q4.4 5.2 6.9 2Q9.6 4.4 10 7.8Q12 7.3 14 7.8Q14.4 4.4 17.1 2Q19.6 5.2 18.3 10.4Q20.4 13.4 20.4 17Q20.4 21.8 16.2 21.8H7.8Q3.6 21.8 3.6 17Q3.6 13.4 5.7 10.4Z";
/** The laptop with its round mark cut out. */
const LAPTOP = "M1.8 24V18.6Q1.8 17 3.4 17H20.6Q22.2 17 22.2 18.6V24ZM13.1 20.6A1.1 1.1 0 1 0 10.9 20.6A1.1 1.1 0 1 0 13.1 20.6Z";
const TIPPED = 'transform="rotate(9 12 21)"';
/** From this size the face has nostrils. */
const NOSTRILS_FROM = 30;
const EYE = 1.75;

const ears = (left: number, right: number) =>
  `<path d="${EAR}" transform="rotate(${-left} 8.2 10)"/><path d="${EAR}" transform="translate(24 0) scale(-1 1) rotate(${-right} 8.2 10)"/>`;
const lop = (d: string) => `<path d="${d}"/><path d="${d}" transform="translate(24 0) scale(-1 1)"/>`;
const eyes = (dx: number, y: number, r = EYE) => `<circle cx="${8.4 + dx}" cy="${y}" r="${r}"/><circle cx="${15.6 + dx}" cy="${y}" r="${r}"/>`;
const both = (d: string) => `<path d="${d}"/><path d="${d}" transform="translate(7.2 0)"/>`;
const strokes = (color: string, width: number, content: string) =>
  `<g fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${content}</g>`;

/** The dark and the white the features are drawn in; Needs you has both (dark pupils in white eyes). */
const DARK = "#131313";
const WHITE = "#ffffff";

/** The feature colour that reads on a body: dark on a light one, white on a deep one. At least 4.3 : 1 on any colour. */
export function featureColor(body: string): string {
  return contrastRatio(body, DARK) >= contrastRatio(body, WHITE) ? DARK : WHITE;
}

function drawing(face: Face, body: string, laptop: string, nostrils: boolean): string {
  const ink = featureColor(body);
  const nose = nostrils ? `<g fill="${ink}" opacity=".4"><circle cx="10.3" cy="19.6" r=".7"/><circle cx="13.7" cy="19.6" r=".7"/></g>` : "";
  switch (face) {
    case "needs":
      return `<g fill="${body}">${ears(-2, -2)}<path d="${HEAD}"/></g><g fill="${WHITE}">${eyes(0, 14, 3.3)}</g><g fill="${DARK}">${eyes(0, 13.8, 1.7)}</g>${nose}`;
    case "review":
      return `<g fill="${body}">${ears(-2, -2)}<path d="${HEAD}"/></g>${strokes(ink, 2, both("M6 15.6L8.4 12.5L10.8 15.6"))}${nose}`;
    case "failed":
      return `<g ${TIPPED}><g fill="${body}">${lop("M8 8.2Q2.2 8.6 .2 16.4Q5.4 16.6 8.6 12.6Z")}<path d="${HEAD}"/></g>${strokes(ink, 2, both("M6.5 12.4L10.3 16.2M10.3 12.4L6.5 16.2"))}${nose}</g>`;
    case "working":
      // The head ends above the laptop, so what is behind the face shows in the gap whatever its colour.
      return `<clipPath id="c"><path d="M0 0H24V15.8H0Z"/></clipPath><g fill="${body}" clip-path="url(#c)">${ears(12, 12)}<path d="${HEAD}"/></g><path fill="${laptop}" fill-rule="evenodd" d="${LAPTOP}"/>`;
    case "waiting":
      return `<g fill="${body}">${ears(2, 66)}<path d="${HEAD}"/></g><g fill="${ink}">${eyes(2.1, 14)}</g>${nose}`;
    case "idle":
      return `<g fill="${body}" transform="translate(0 4.9) scale(1 .78)">${lop("M9.4 7.8Q4.6 3.4 .4 6.6Q2.2 11.8 7.4 12.4Z")}<path d="${HEAD}"/></g>${strokes(ink, 1.7, both("M6.6 15.8Q8.4 17.6 10.2 15.8"))}${nose}`;
    case "done":
      return strokes(body, 1.7, `<path d="${OUTLINE}"/>${both("M6.8 14.6H10")}`);
  }
}

/** The grid with half a unit around it: a turned ear and a tipped head reach past 24. */
const GRID = 25;
const image = (content: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="-.5 -.5 ${GRID} ${GRID}">${content}</svg>`)}`;

export function AgentFace(props: {
  state: StatusBucket;
  /** The body: a hex colour. */
  color: string;
  /** Working's laptop: a hex colour. */
  laptop: string;
  size: number;
  /** The state in words; without it the face is decoration and hidden from screen readers. */
  label?: string;
}) {
  const face = () => FACE_OF[props.state];
  const source = computed(() => image(drawing(face(), props.color, props.laptop, props.size >= NOSTRILS_FROM)));
  const box = () => ({ width: props.size, height: props.size });
  return (
    <View
      class="shrink-0"
      style={box()}
      role="image"
      accessibilityLabel={props.label}
      accessibilityElementsHidden={!props.label}
      testID={"agent-face-" + face()}
    >
      <Image src={source()} style={box()} />
      <If when={face() === "working"}>
        <ReadingEyes color={props.color} size={props.size} />
      </If>
    </View>
  );
}

/** Working's eyes hold left, middle and right for 600 ms each: a whole number of the indicators' 1/30 s steps. */
const READING_PERIOD = 1800;
const READING = [-1.1, 0, 1.1] as const;

/** They move as one layer on the clock the other indicators share, and rest while the app is in the background. */
function ReadingEyes(props: { color: string; size: number }) {
  const motion = createMotion();
  whileIndicatorShown(() => {
    const at = (step: number) => (READING[step % READING.length]! * props.size) / GRID;
    const { step, remainingMs } = indicatorPhase(Date.now(), READING_PERIOD, READING.length);
    return playOnSharedClock(motion, remainingMs, { translateX: [at(step), at(step)] }, {
      keyframes: { translateX: [at(step + 1), at(step + 2), at(step + 3), at(step + 1)] },
      duration: READING_PERIOD,
      easing: Easing.steps(1, "end"),
      frameRate: 30,
    });
  });
  return (
    <View class="absolute" style={{ left: 0, top: 0, width: props.size, height: props.size, transform: motion.transform }}>
      <Image src={image(`<g fill="${featureColor(props.color)}">${eyes(0, 13.2)}</g>`)} style={{ width: props.size, height: props.size }} />
    </View>
  );
}
