// Each shared text input beside the real shortcuts that yield to typing (focus-scope.test.tsx): the runs of
// Interrupt (Escape Escape) and Previous session (Cmd+[) are read back as `interrupt:<n>` and `previous:<n>`.
import { mount, signal, View } from "nsh";
import { ActionKeymap, focusScope, focusScopeHold, registerAction } from "../../../app/actions/registry";
import { UiText } from "../../text";
import { SearchField, TextField } from "../fields";
import { BareInput, SearchInput } from "../inline-input";
import { Pressable } from "../pressable";

function Demo() {
  const interrupted = signal(0);
  const previous = signal(0);
  const closed = signal(0);
  const settings = signal(0);
  const inSettings = signal(false);
  const shown = signal(true);
  const composer = focusScopeHold("message-input");
  const search = signal("");
  registerAction({ id: "session.interrupt", run: () => interrupted.set(interrupted() + 1) });
  registerAction({ id: "session.navigate.previous", run: () => previous.set(previous() + 1) });
  registerAction({ id: "settings.close", when: () => inSettings(), run: () => settings.set(settings() + 1) });
  return (
    <View class="flex-1 gap-3 bg-surface0 p-4">
      <ActionKeymap />
      <TextField testID="text-field" placeholder="Text field" />
      <SearchField testID="search-field" value={search()} onChange={(value) => search.set(value)} placeholder="Search field" />
      <SearchInput testID="search-input" placeholder="Search input" />
      <BareInput testID="bare-input" placeholder="Bare input" onEscape={() => closed.set(closed() + 1)} />
      {/* As the composer's editor does: its own scope while it has the focus. */}
      <BareInput testID="composer-like" placeholder="Composer" onFocus={() => composer.focus()} onBlur={() => composer.blur()} />
      <If when={shown()}>
        <TextField testID="leaving-field" placeholder="Leaves on Enter" submitBehavior="submit" onSubmit={() => shown.set(false)} />
      </If>
      <Pressable testID="open-settings" onPress={() => inSettings.set(true)}>
        <UiText>Open settings</UiText>
      </Pressable>
      <Pressable testID="neutral" onPress={() => {}}>
        <UiText>Neutral</UiText>
      </Pressable>
      <UiText>{"scope:" + focusScope()}</UiText>
      <UiText>{"interrupt:" + interrupted()}</UiText>
      <UiText>{"previous:" + previous()}</UiText>
      <UiText>{"closed:" + closed()}</UiText>
      <UiText>{"settings:" + settings()}</UiText>
    </View>
  );
}

mount(() => <Demo />);
