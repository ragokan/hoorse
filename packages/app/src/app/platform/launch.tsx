// The launch surface (native-splash/): on iOS and Android the app's launch screen (nsh.json
// `launchScreen`, black with the logo) stays up until the first screen worth seeing is drawn. NSH
// hands over from the system's launch screen at the app's first frame and has no API to hold it, so
// a cover that looks exactly like the launch screen sits over the app while anything holds the launch
// (the startup splash restoring the last route), and fades out a frame after the last hold lets go, or
// when the 5 s cap runs out. The Mac and the web have no launch screen and draw no cover.
import { cleanup, createAnimatedValue, Easing, effect, Image, signal, untracked, View } from "nsh";
import splashIcon from "../../../assets/images/splash-icon-3x.png";
import { isAndroid, isNative } from "./form-factor";

/** native-splash/index.ts CAP_MS: a screen that never lets go can't keep the launch up longer. */
export const LAUNCH_CAP_MS = 5_000;
/** The fade out: iOS's splash fade (FADE_MS 150), Android's LaunchScreen exit (EXIT_MS 200). */
export const LAUNCH_EXIT_MS = isAndroid ? 200 : 150;
/** nsh.json `launchScreen.image` is drawn for 3x screens: the 600 px PNG shows at 200 pt. */
export const LAUNCH_IMAGE_SIZE = 200;

export interface LaunchHoldPort {
  hide(): void;
  /** Runs `callback` after the next frame, once the committed screen has been drawn. */
  afterNextFrame(callback: () => void): void;
  startTimer(callback: () => void, ms: number): void;
}

/**
 * native-splash/internal/controller.ts: the launch ends once, after a frame passes with nothing
 * holding it (a screen replacing a holding screen in the same commit takes over), or at the cap.
 */
export function createLaunchHold(port: LaunchHoldPort, options: { capMs: number }) {
  let holds = 0;
  let hidden = false;
  let checkScheduled = false;
  const hide = () => {
    if (hidden) return;
    hidden = true;
    port.hide();
  };
  const hideIfReleased = () => {
    checkScheduled = false;
    if (holds === 0) hide();
  };
  port.startTimer(hide, options.capMs);
  return {
    /** Keeps the launch up until the returned release runs. Holds after the end do nothing. */
    hold(): () => void {
      if (hidden) return () => undefined;
      holds += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds -= 1;
        if (holds > 0 || hidden || checkScheduled) return;
        checkScheduled = true;
        port.afterNextFrame(hideIfReleased);
      };
    },
  };
}

const ended = signal(!isNative);
let controller: ReturnType<typeof createLaunchHold> | null = null;
let releaseFirstCommit: (() => void) | null = null;

function launch() {
  if (!controller && isNative) {
    controller = createLaunchHold(
      {
        hide: () => ended.set(true),
        afterNextFrame: (callback) => void requestAnimationFrame(() => callback()),
        startTimer: (callback, ms) => void setTimeout(callback, ms),
      },
      { capMs: LAUNCH_CAP_MS },
    );
    // `keepNativeSplash`: the app's own first commit holds until the root has mounted.
    releaseFirstCommit = controller.hold();
  }
  return controller;
}

/** The launch is over (`useNativeSplashEnded`): nothing holds it, or the cap ran out. Reactive; always true off iOS and Android. */
export function launchEnded(): boolean {
  return ended();
}

/**
 * Keeps the launch cover up while the calling component lives (`useNativeSplashHold(true)`): for a
 * screen whose content the app can still show from its own storage. A screen that waits on a host
 * lets the launch end and shows its own loading state.
 */
export function holdLaunch(): void {
  const release = launch()?.hold();
  if (release) cleanup(release);
}

/**
 * The cover over the app (Android's LaunchScreen): the launch screen's background and image, until
 * the launch ends, then a fade. The shell renders it last, above everything.
 */
export function LaunchCover() {
  const hold = launch();
  if (!hold) return <></>;
  const opacity = createAnimatedValue(untracked(ended) ? 0 : 1);
  const gone = signal(untracked(ended));
  // The root has committed: its first frame ends the app's own hold.
  requestAnimationFrame(() => {
    releaseFirstCommit?.();
    releaseFirstCommit = null;
  });
  let leaving = false;
  const leave = () => {
    if (leaving) return;
    leaving = true;
    void opacity.timing(0, { duration: LAUNCH_EXIT_MS, easing: Easing.out(Easing.ease) }).then(() => gone.set(true));
  };
  effect(() => {
    if (ended()) untracked(leave);
  });
  return (
    <If when={!gone()}>
      <View
        // nsh.json `launchScreen.background` (#000000, both appearances): the palette's black.
        class="absolute inset-0 items-center justify-center bg-palette-black"
        style={{ opacity, pointerEvents: ended() ? "none" : "auto" }}
        accessibilityElementsHidden
        testID="launch-cover"
      >
        <Image
          src={splashIcon}
          fadeDuration={0}
          style={{ width: LAUNCH_IMAGE_SIZE, height: LAUNCH_IMAGE_SIZE, objectFit: "contain" }}
        />
      </View>
    </If>
  );
}