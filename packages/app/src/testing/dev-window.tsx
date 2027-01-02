// The window a demo entry opens: a hidden title bar, the app's appearance, and the core when the page reads one.
import { mount, type JSX } from "nsh";
import { Window } from "nsh/desktop";
import { CoreContext, type Core } from "../core";
import { AppearanceProvider } from "../ui/appearance";

export function mountDev(title: string, width: number, height: number, Page: () => JSX.Element, core: Core | null = null): void {
  mount(() => (
    <Window id="main" title={title} defaultSize={{ width, height }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
      <CoreContext.Provider value={core}>
        <AppearanceProvider>
          <Page />
        </AppearanceProvider>
      </CoreContext.Provider>
    </Window>
  ));
}
