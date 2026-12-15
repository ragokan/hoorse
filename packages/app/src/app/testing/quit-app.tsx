// The fixture for src/app/lifecycle/quit.test.tsx: two quit participants on a bare NSH app. The first one's
// behavior comes from storage at quit time (`probe:quit-mode`): "hang" never settles, "throw" rejects, "slow" waits
// 300 ms; each run counts in `probe:quit-runs`. The second always settles and writes `probe:quit-b`.
import { mount, Storage, Text } from "nsh";
import { onQuitRequest } from "../lifecycle/quit";

const MODE = "probe:quit-mode";
const RUNS = "probe:quit-runs";

onQuitRequest(async () => {
  const runs = Number((await Storage.getItem(RUNS)) ?? "0");
  await Storage.setItem(RUNS, String(runs + 1));
  const mode = await Storage.getItem(MODE);
  if (mode === "hang") await new Promise(() => {});
  if (mode === "throw") throw new Error("the daemon stop failed");
  if (mode === "slow") await new Promise((resolve) => setTimeout(resolve, 300));
});
onQuitRequest(() => Storage.setItem("probe:quit-b", "cleaned"));

mount(() => <Text testID="quit-app">Quit fixture</Text>);
