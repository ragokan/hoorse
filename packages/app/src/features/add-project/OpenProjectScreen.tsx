// The Open project screen: the logo, any host's connection error, and one tile: Add a project (the
// Add project flow, then New session in the folder).
// It has a compact layout for xs < 600 pt and a wide layout for md >= 600 pt.
import { effect, untracked, View } from "nsh";
import { isCompact, MenuHeader, setSidebarOpen } from "../../app";
import { APP_NAME } from "../../core/native/app-channel";
import { useCore, type HostStore } from "../../core";
import { BookTextProvider, Icon, Pressable, ScrollArea, UiText, type ColorToken, type IconName } from "../../ui";
import { hostLabel } from "../hosts";
import { openAddProject } from "./flow-store";

export function OpenProjectScreen() {
  const core = useCore();
  // The source opens the sidebar here only on wide layouts (openDesktopAgentList).
  effect(() => {
    if (!isCompact()) untracked(() => setSidebarOpen(true));
  });

  return (
    <BookTextProvider>
    <View class="flex-1 select-none bg-surface0" testID="open-project-screen">
      <MenuHeader borderless />
      <ScrollArea class="flex-1" contentClass="grow">
        <View class="relative grow shrink-0 items-center justify-start p-6 pt-12 md:justify-center md:pt-6" testID="open-project-content">
          <View class="mb-8">
            <Icon name="hoorse-logo" size={52} accessibilityLabel={APP_NAME} />
          </View>
          <Each of={core.hosts()} key={(host: HostStore) => host.id}>
            {(host: () => HostStore) => <HostError host={host()} />}
          </Each>
          <View class="mt-6 w-full max-w-[452px] flex-row flex-wrap justify-start gap-3 md:mt-12" testID="open-project-tiles">
            <HomeTile
              icon="folder-open"
              iconColor="accent"
              title="Add a project"
              description="Open a folder on your machine"
              onPress={() => openAddProject()}
              testID="open-project-submit"
            />
          </View>
        </View>
      </ScrollArea>
    </View>
    </BookTextProvider>
  );
}

function HostError(props: { host: HostStore }) {
  const error = () => props.host.link.error();
  return (
    <If when={error()}>
      {(message: () => string) => (
        <UiText
          role="alert"
          size="base"
          color="destructive-text"
          class="max-w-[452px] text-center"
          testID={`open-project-host-error-${props.host.id}`}
        >
          {`${hostLabel(props.host)}: ${message()}`}
        </UiText>
      )}
    </If>
  );
}

function HomeTile(props: {
  icon: IconName;
  iconColor: ColorToken;
  title: string;
  description: string;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable
      onPress={() => props.onPress()}
      accessibilityLabel={props.title}
      class="min-h-0 w-full gap-3 rounded-(--radius-container) border border-border-over-page bg-surface1 p-4 hover:bg-surface2 active:opacity-[0.85] md:min-h-[132px] md:w-[220px]"
      testID={props.testID}
    >
      <Icon name={props.icon} size={20} color={props.iconColor} />
      <View class="gap-1">
        <UiText size="base">{props.title}</UiText>
        <UiText size="base" color="foreground-muted" leading="base">
          {props.description}
        </UiText>
      </View>
    </Pressable>
  );
}
