// The phone's kept-page store inside the app (cache/tail-storage.ts), for the device test
// (tail-storage.device.test.ts). Each launch reads the page the last launch kept, keeps this launch's,
// and shows what it found in one line: whether the app has a data folder, the page budget, whether the
// previous launch's page was read back, and how many chat-page keys NSH Storage holds.
import fs from "fs/promises";
import { mount, signal, Storage, Text, View } from "nsh";
import process from "process";
import { createTailStore, type CachedSession } from "./tail-store";
import { deviceTailStorage } from "./tail-storage";

const PAGE = {
  info: { id: "ses_device_proof", title: "Device proof", location: { directory: "/work" }, time: { created: 1, updated: 5 } },
  messages: [{ id: "msg_device_proof", type: "user", text: "kept on the phone", time: { created: 1 } }],
  inbox: [],
  hasOlder: false,
} as unknown as CachedSession;

const line = signal("tails: starting");

async function probe() {
  const device = deviceTailStorage();
  if (!device) return line.set("tails: none");
  const folder = `${process.dataDir}/opencode-tails`;
  // Files the earlier launches left in the folder, counted before this launch writes its own.
  const files = (await fs.readdir(folder).catch(() => [] as string[])).length;
  const seen = (await createTailStore({ storage: device.storage, key: "device-proof" }).get(PAGE.info.id, PAGE.info.time.updated)) !== null;
  await createTailStore({ storage: device.storage, key: "device-proof" }).put([PAGE]);
  // A store of its own, as a later run would open: it reads what this launch kept.
  const roundtrip = (await createTailStore({ storage: deviceTailStorage()!.storage, key: "device-proof" }).get(PAGE.info.id, PAGE.info.time.updated)) !== null;
  // The budget is a function once the files can fall back to Storage; before that it is a number.
  const budget: unknown = device.chars;
  const chars = typeof budget === "function" ? (budget as () => number)() : budget;
  const keys = (await Storage.keys()).filter((key) => key.startsWith("opencode-tails:")).length;
  line.set(`tails: data=${process.dataDir !== null} chars=${chars} filesBefore=${files} seen=${seen} roundtrip=${roundtrip} storageKeys=${keys}`);
}

function Probe() {
  void probe().catch((error: unknown) => line.set(`tails: error ${String(error)}`));
  return (
    <View testID="tail-probe">
      <Text testID="tail-line">{line()}</Text>
    </View>
  );
}

mount(() => <Probe />);
