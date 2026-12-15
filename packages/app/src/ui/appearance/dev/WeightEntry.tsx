// The app's weights: a text without one at the platform's regular weight, in the
// page and in its overlays, the `UiText` weights (book is 450), and code.
//   nsh test src/ui/appearance/dev/font-weight.test.tsx
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppearanceProvider, codeFontStyle } from "../index";
import { Button } from "../../controls/button";
import { Dialog } from "../../controls/dialog";
import { Menu, MenuItem } from "../../controls/menu";
import { Popover } from "../../controls/popover";
import { BookTextProvider, COMPOSER_TEXT_WEIGHT_CLASS, scopedInputWeightClass, textRole, UiText } from "../../text";
import { TextField } from "../../controls/fields";

function Page() {
  const dialog = signal(false);
  return (
    <View class="flex-1 gap-2 bg-surface0 p-6">
      <Text class="text-foreground">Plain page text</Text>
      <UiText>Normal text</UiText>
      <UiText weight="book">Book text</UiText>
      <Text class={`text-foreground ${COMPOSER_TEXT_WEIGHT_CLASS}`}>Composer text</Text>
      <BookTextProvider>
        <Text class={`text-foreground ${scopedInputWeightClass()}`}>Scoped input text</Text>
        <TextField testID="scoped-input" defaultValue="Scoped field text" placeholder="Scoped field" />
      </BookTextProvider>
      <UiText weight="medium">Medium text</UiText>
      <UiText weight="semibold">Semibold text</UiText>
      <UiText weight="bold">Bold text</UiText>
      <UiText mono>Mono text</UiText>
      <UiText mono weight="bold">Mono bold text</UiText>
      <UiText size="lg" tracking="tight">Tight text</UiText>
      <UiText {...textRole("title")}>Role title</UiText>
      <Button variant="default" size="sm">Primary label</Button>
      <Button variant="secondary" size="sm">Secondary label</Button>
      <Button variant="secondary" size="xs">Tight label</Button>
      <Text class="font-mono text-foreground" style={codeFontStyle()}>Code text</Text>
      <Popover trigger={<Button variant="outline" size="sm" testID="popover-trigger">Popover</Button>} class="w-[260px] p-3">
        <Text class="text-foreground">Plain popover text</Text>
      </Popover>
      <Menu trigger={<Button variant="outline" size="sm" testID="menu-trigger">Menu</Button>}>
        <MenuItem label="Menu entry" onSelect={() => undefined} />
      </Menu>
      <Button variant="outline" size="sm" onPress={() => dialog.set(true)} testID="dialog-open">Dialog</Button>
      <Dialog open={dialog()} onClose={() => dialog.set(false)} title="A dialog">
        <Text class="text-foreground">Plain dialog text</Text>
      </Dialog>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Weights" defaultSize={{ width: 900, height: 700 }}>
    <AppearanceProvider>
      <Page />
    </AppearanceProvider>
  </Window>
));