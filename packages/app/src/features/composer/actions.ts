// The composer's actions (message-input.focus,
// message-input.model-toggle, message-input.effort-cycle, message-input.mode-cycle and
// session.interrupt), registered while a composer is mounted. The timeline must not register them.
//
// Pane ownership (session/keyboard.tsx, composer/agent-controls/index.tsx): the model toggle,
// effort and mode cycles, interrupt and the background move act only on the active composer
// (`isActiveComposer`: its pane has the folder's focus while its tab shows) — `active` here.
// ⌘E (message-input.focus) is the exception: the framed main chat always offers it (priority
// 100), a panel session offers it only while its pane is interactive (priority 200, so it wins
// while the panel has the focus), and setting the focus is part of focusing (the main chat takes
// the chat pane's focus, a panel session the panel's). `focusWhen`/`focusPriority` carry that.
import { focusScope, registerActions } from "../../app";

export function registerComposerActions(input: {
  focus: () => void;
  /** ⌘E applies now (default: always). Reactive. */
  focusWhen?: () => boolean;
  /** ⌘E dispatch priority against another mounted composer's (default 0). */
  focusPriority?: number;
  /**
   * This is the active composer now (`isActiveComposer`): its pane has the folder's focus while
   * its tab shows. Gates the model toggle, effort/mode cycles and interrupt. Reactive.
   */
  active?: () => boolean;
  toggleModelPicker: () => void;
  modelPickerOpen?: () => boolean;
  cycleEffort: () => void;
  cycleMode?: () => void;
  interrupt?: () => void;
  canInterrupt?: () => boolean;
}) {
  const active = () => input.active?.() ?? true;
  return registerActions([
    { id: "message-input.focus", when: input.focusWhen, priority: input.focusPriority, run: input.focus },
    {
      id: "message-input.model-toggle",
      when: () =>
        active() &&
        (input.modelPickerOpen === undefined || input.modelPickerOpen() || focusScope() === "message-input"),
      run: input.toggleModelPicker,
    },
    { id: "message-input.effort-cycle", when: active, run: input.cycleEffort },
    ...(input.cycleMode ? [{ id: "message-input.mode-cycle", when: active, run: input.cycleMode }] : []),
    ...(input.interrupt
      ? [
          {
            id: "session.interrupt",
            when: () => active() && (input.canInterrupt?.() ?? true),
            run: input.interrupt,
          },
        ]
      : []),
  ]);
}
