// Headless only (fake.test.ts): one press keeps a value in the secure store and reads it back.
import { mount, Storage, Text } from "nsh";
import { Button } from "nsh/base";
import { HoorseSecureStore } from "hoorse-secure-store";

async function keep() {
  await HoorseSecureStore.set("hoorse-nsh.harness", "fake", "kept");
  await Storage.setItem("fake.read", (await HoorseSecureStore.get("hoorse-nsh.harness", "fake")) ?? "null");
  await Storage.setItem("fake.done", "1");
}

mount(() => (
  <Button testID="keep" onPress={() => void keep()}>
    <Text>Keep</Text>
  </Button>
));
