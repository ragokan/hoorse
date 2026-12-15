// The fixture app plus a probe of what the shell reads from the platform: whether the app counts as
// visible and focused, and whether the folder picker is offered. For src/app/web.test.tsx, which
// opens it as a browser (`platform: "web"`), where there are no windows.
import { mount, Text } from "nsh";
import { createFixtureCore } from "../../core/fixtures";
import { folderPickerAvailable } from "../desktop/folder-picker";
import { HoorseApp } from "../root";
import { appVisible, mainWindowFocused } from "../window/activity";

mount(() => (
  <HoorseApp core={createFixtureCore()}>
    <Text testID="web-probe">
      {`visible:${appVisible()} focused:${mainWindowFocused()} picker:${folderPickerAvailable()}`}
    </Text>
  </HoorseApp>
));