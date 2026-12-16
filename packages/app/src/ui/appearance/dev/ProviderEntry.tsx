// The appearance provider's first paint, for provider.test.tsx: a page under AppearanceProvider.
//   nsh test src/ui/appearance/dev/provider.test.tsx
import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { UiText } from "../../text";
import { AppearanceProvider } from "../index";

mount(() => (
  <Window id="main" title="Provider" defaultSize={{ width: 900, height: 700 }}>
    <AppearanceProvider>
      <UiText>Provider ready</UiText>
    </AppearanceProvider>
  </Window>
));
