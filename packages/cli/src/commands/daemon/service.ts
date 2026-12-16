import { Command } from "commander";
import path from "node:path";

interface DaemonServiceOptions {
  binary: string;
  home: string;
  path: string;
}

function xml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function renderDaemonService(options: DaemonServiceOptions): string {
  if (!path.isAbsolute(options.binary) || !path.isAbsolute(options.home)) {
    throw new Error("Service binary and home must be absolute paths");
  }
  if (
    [options.binary, options.home, options.path].some((value) =>
      Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127),
    )
  ) {
    throw new Error("Service values cannot contain control characters");
  }
  // Process substitution keeps the manager's PID through both execs; a pipeline would hand launchd
  // its shell or reader instead. Native/PTYS keep their existing survival policy.
  const script =
    'umask 077; exec "$0" daemon run --home "$1" > >("$0" --hoorse-role=manager-output "$1") 2>&1';
  const args = ["/bin/bash", "-c", script, options.binary, options.home];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.ragokan.hoorse.daemon</string>
<key>ProgramArguments</key><array>${args.map((arg) => `<string>${xml(arg)}</string>`).join("")}</array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(options.path)}</string><key>BUN_CONFIG_CONNECT_ATTEMPT_DELAY_MS</key><string>0</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>5</integer>
<key>Umask</key><integer>63</integer>
<key>StandardOutPath</key><string>/dev/null</string>
<key>StandardErrorPath</key><string>/dev/null</string>
</dict></plist>
`;
}

export function daemonServiceCommand(): Command {
  return new Command("service")
    .description("Print a launchd agent (does not install or start it)")
    .requiredOption("--binary <path>", "Absolute installed Hoorse binary path")
    .option("--home <path>", "Absolute daemon home (required)")
    .option("--path <path>", "PATH for daemon subprocesses", process.env.PATH ?? "/usr/bin:/bin")
    .action((_options: unknown, command: Command) => {
      const options = command.optsWithGlobals<DaemonServiceOptions>();
      if (typeof options.home !== "string") throw new Error("Service generation requires --home");
      process.stdout.write(renderDaemonService(options));
    });
}
