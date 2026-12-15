import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { AppearanceProvider } from "../appearance";
import { Gallery } from "./Gallery";

mount(() => (
  <Window id="main" title="Hoorse UI" defaultSize={{ width: 1200, height: 800 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <Gallery />
    </AppearanceProvider>
  </Window>
));