// A list above an anchor (anchor-room.test.tsx): the anchor's bottom stays 300 pt above the window's, and it grows
// upward; the list of 40 rows stops at the room `anchorRoom` measures above it.
import { mount, safeArea, Scroll, signal, Text, View } from "nsh";
import { anchorRoom } from "../anchor-room";
import { Pressable } from "../pressable";

function Demo() {
  const open = signal(true);
  const tall = signal(false);
  const room = anchorRoom(open);
  return (
    <View class="flex-1 bg-surface0">
      <View class="absolute gap-3" style={{ left: 20, top: 400 }}>
        <Pressable onPress={() => tall.set(!tall())} testID="grow">
          <Text class="text-foreground">Grow</Text>
        </Pressable>
        <Pressable onPress={() => open.set(!open())} testID="toggle">
          <Text class="text-foreground">Toggle</Text>
        </Pressable>
        <Text class="text-foreground" testID="room">{`room:${room.maxHeight() ?? "none"} safe:${safeArea().top}`}</Text>
      </View>
      <View class="absolute bg-surface2" style={{ left: 40, bottom: 300, width: 300, height: tall() ? 160 : 60 }} testID="anchor">
        <If when={open()}>
          <room.Probe />
          <View class="absolute inset-x-0 bottom-full mb-3 overflow-hidden bg-surface1" style={{ maxHeight: room.maxHeight() ?? 1000 }} testID="list">
            <Scroll class="shrink">
              <Each of={Array.from({ length: 40 }, (_, i) => i)}>
                {(row) => <Text class="h-9 text-foreground">{`Row ${row() + 1}`}</Text>}
              </Each>
            </Scroll>
          </View>
        </If>
      </View>
    </View>
  );
}

mount(() => <Demo />);
