let hostName: string | undefined;

// The kernel hostname comes from DHCP/reverse DNS and can be "UNKNOWN"; ComputerName is the
// name the user gave the Mac.
export function getHostName(): string {
  if (hostName === undefined) {
    const result = Bun.spawnSync(["/usr/sbin/scutil", "--get", "ComputerName"]);
    if (result.exitCode !== 0) {
      throw new Error(
        `Command failed: /usr/sbin/scutil --get ComputerName\n${result.stderr.toString()}`,
      );
    }
    hostName = result.stdout.toString().trim();
  }
  return hostName;
}
