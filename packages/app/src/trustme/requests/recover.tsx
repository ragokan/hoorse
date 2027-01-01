// When a request that could not be read is read again: the host is back, its event stream is, or the person is back in the app.
import { effect, untracked } from "nsh";
import { appActive, registerService } from "../../app";
import { useCore } from "../../core";
import { trustmeHost } from "../people/host";
import { trustmeRequests } from "./store";

function RequestRecovery() {
  const core = useCore();
  effect(() => {
    const host = trustmeHost(core);
    if (!host?.connected() || !appActive()) return;
    const recover = () => untracked(() => void trustmeRequests(host).recover());
    recover();
    return host.events.subscribe((frame) => {
      if (frame.type === "reset" || frame.type === "resumed") recover();
    });
  });
  return null;
}

export function registerRequestRecovery(): () => void {
  return registerService(() => <RequestRecovery />);
}
