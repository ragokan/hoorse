// Android's Back for what a sheet or a panel dialog holds. NSH gives the press to the window on top, so while one is
// open no `BackHandler` listener runs: the content gives its step back to the sheet or dialog around it.
import { context, signal } from "nsh";
import { BackHandler } from "nsh/mobile";

type Step = () => void;

interface ModalBack {
  take(step: Step): () => void;
}

const Around = context<ModalBack | null>(null);

/** Wraps a sheet's or dialog's content; its `value` is a `createModalBack()`. */
export const ModalBackProvider = Around.Provider;

/** A sheet's or dialog's side: `step()` is its content's newest step back, if any (reactive). */
export function createModalBack() {
  const steps = signal<Step[]>([]);
  return {
    step: () => steps().at(-1),
    take(step: Step) {
      steps.update((all) => [...all, step]);
      return () => steps.update((all) => all.filter((other) => other !== step));
    },
  };
}

/** Call in a component's body: the function returned takes Back until its own return is called. */
export function useBack(): (step: Step) => () => void {
  const around = Around();
  return (step) =>
    around
      ? around.take(step)
      : BackHandler.on("press", () => {
          step();
          return true;
        });
}
