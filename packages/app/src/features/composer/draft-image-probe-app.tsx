// A draft with a 3 MiB image on the device (draft.ts, draft-images.ts), for the device test
// (draft-image.device.test.ts). It measures, five times over: attaching the image (to its file and short
// preview, or to the checkpoint), the checkpoint write per keystroke while typing, and the restart (the
// draft reopened from Storage and the data folder): the time to the hydrated draft and to its preview.
// The line it shows carries the medians and what the live draft and Storage hold.
import { mount, signal, Storage, Text, View } from "nsh";
import { preparePromptFiles } from "../../core/model/prompt-files";
import { DRAFT_STORAGE_PREFIX, openComposerDraft, resetComposerDrafts, type Admit } from "./draft";

const SIZE = 3 * 1024 * 1024;
const REPS = 5;
const TYPED = 20;
const refuse: Admit = async () => {
  throw new Error("not sent");
};
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const line = signal("draftimg: starting");

async function probe() {
  const data = Uint8Array.from({ length: SIZE }, (_, index) => (index * 7919 + (index >> 8)) & 255);
  const [prepared] = await preparePromptFiles(
    [{ fileName: "shot.png", mimeType: "image/png", readBytes: async () => data }],
    async ({ fileName }) => ({ path: "/uploads/" + fileName }),
  );
  const attach: number[] = [];
  const typing: number[] = [];
  const hydrated: number[] = [];
  const preview: number[] = [];
  let storedBytes = 0;
  let liveUriChars = 0;
  let restoredUriChars = 0;
  for (let rep = 0; rep < REPS; rep++) {
    const key = "device-probe-" + rep;
    const draft = openComposerDraft({ sessionID: "ses_device_probe", draftKey: key, prompt: refuse });
    await draft.ready;
    const file = { ...prepared!, id: prepared!.id + "-" + rep };
    let t = now();
    draft.addFiles([file]);
    await draft.flush();
    attach.push(now() - t);
    await sleep(50);
    liveUriChars = draft.files()[0]?.previewUri?.length ?? 0;
    const perKey: number[] = [];
    for (let i = 1; i <= TYPED; i++) {
      draft.setText("x".repeat(i));
      t = now();
      await draft.flush();
      perKey.push(now() - t);
    }
    typing.push(median(perKey));
    storedBytes = ((await Storage.getItem(DRAFT_STORAGE_PREFIX + key)) ?? "").length;
    // The restart: nothing live, the draft reopened from Storage and the data folder.
    resetComposerDrafts();
    t = now();
    const again = openComposerDraft({ sessionID: "ses_device_probe", draftKey: key, prompt: refuse });
    await again.ready;
    hydrated.push(now() - t);
    for (let waited = 0; !again.files()[0]?.previewUri && waited < 4000; waited += 5) await sleep(5);
    preview.push(again.files()[0]?.previewUri ? now() - t : -1);
    restoredUriChars = again.files()[0]?.previewUri?.length ?? 0;
    again.close({ discard: true });
    await sleep(50);
  }
  const f = (values: number[]) => median(values).toFixed(1);
  line.set(
    `draftimg: done attachMs=${f(attach)} typingMs=${f(typing)} hydratedMs=${f(hydrated)} previewMs=${f(preview)} storedBytes=${storedBytes} liveUriChars=${liveUriChars} restoredUriChars=${restoredUriChars}`,
  );
}

function Probe() {
  void probe().catch((error: unknown) => line.set(`draftimg: error ${String(error)}`));
  return (
    <View testID="draft-image-probe">
      <Text testID="draft-image-line">{line()}</Text>
    </View>
  );
}

mount(() => <Probe />);
