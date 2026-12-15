import { execFileSync } from "node:child_process";

let hostName: string | undefined;

// The kernel hostname comes from DHCP/reverse DNS and can be "UNKNOWN"; ComputerName is the
// name the user gave the Mac.
export function getHostName(): string {
  hostName ??= execFileSync("/usr/sbin/scutil", ["--get", "ComputerName"], {
    encoding: "utf8",
  }).trim();
  return hostName;
}
