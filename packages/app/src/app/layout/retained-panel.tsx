// A panel kept mounted while hidden tells what it holds whether it shows. The sidebar stays mounted
// while the phone's drawer is closed or the desktop sidebar is collapsed (Shell's `SidebarFrame` marks it).
import { context, effect, type JSX, untracked } from "nsh";
import { whileAppDataActive, type DataDemandOptions, type DataRetainable } from "../window/data-demand";

const RetainedPanelActive = context<() => boolean>(() => true);

/** The panel holding this component shows (tracked; true outside a retained panel). */
export function useRetainedPanelActive(): () => boolean {
  return RetainedPanelActive();
}

/** Its children's panel shows while `active` holds and the panel around it shows. */
export function RetainedPanelActivity(props: { active: boolean; children?: JSX.Element }): JSX.Element {
  const parent = RetainedPanelActive();
  return <RetainedPanelActive.Provider value={() => parent() && props.active}>{props.children}</RetainedPanelActive.Provider>;
}

const answered = new WeakSet<DataRetainable>();

/**
 * One read for a source nothing has shown yet, held until its first answer (`isAnswered`, tracked:
 * data or a failure), so its figure is ready when a hidden panel is first shown. An answer, even a
 * failed one, ends it for good. Call it in an owner: the answer's watch stops with it.
 */
function retainUntilAnswered(resource: DataRetainable, isAnswered: () => boolean): (() => void) | undefined {
  if (answered.has(resource) || untracked(isAnswered)) return undefined;
  const release = resource.retain();
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    release();
  };
  effect(() => {
    if (!isAnswered() || done) return;
    answered.add(resource);
    untracked(finish);
  });
  return finish;
}

/**
 * Keeps `resource`'s reads running while its figure is on screen: the app seen (`options` as
 * `whileAppDataActive`'s) and the panel holding it shown. A hidden panel's source reads once, when it
 * has never been read, and shows the last reading until the panel is shown again, which reads once
 * more. `isAnswered` (tracked) says the source has data or failed. Call it in a component body.
 */
export function useRetainedRead(resource: DataRetainable, isAnswered: () => boolean, options: DataDemandOptions = {}): void {
  const shown = useRetainedPanelActive();
  const enabled = () => options.when?.() ?? true;
  whileAppDataActive(
    () => {
      answered.add(resource);
      return resource.retain();
    },
    { ...options, when: () => enabled() && shown() },
  );
  whileAppDataActive(() => retainUntilAnswered(resource, isAnswered), { ...options, when: () => enabled() && !shown() });
}