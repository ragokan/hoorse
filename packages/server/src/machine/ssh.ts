import { createLimit } from "../utils/limit.js";
// One SSH session to a Mac the daemon reads remotely. The remote side runs REMOTE_SCRIPT, a
// fixed loop that answers two fixed words; nothing a client sends reaches a shell.

/** The part of Bun's Subprocess a session uses, so tests can drive one without ssh. */
export type SshChild = Pick<
  Bun.Subprocess<"pipe", "pipe", "pipe">,
  "stdin" | "stdout" | "stderr" | "exited" | "kill"
>;

// bash 3.2 ships on every Mac; /bin/sh can be dash, which has no `read -t`. bash reads a script
// from a pipe a byte at a time, so `read` gets the lines after the loop. The loop ends when the
// daemon closes stdin, after a minute without a request, or on any other word, so a lost
// connection leaves nothing running there. A sample costs about 0.14 s of CPU there, most of it
// top, which alone reports the footprint Activity Monitor shows; -F and -R skip its framework and
// memory-map walks. On a loaded Mac top can wait ten seconds or more on the kernel (it walks
// every process's memory regions, which swap slows), so it runs in the background for at most
// four seconds of the shell's clock (three to four, whole seconds). When it doesn't finish it
// is stopped, its section stays empty (the daemon then reads each process's resident size from
// ps and says so) and the next twenty samples skip it, about a minute at the app's pace.
// Its output goes to a file that is removed as soon as it is read, and on exit.
export const REMOTE_SCRIPT = `exec 2>/dev/null
export LC_ALL=C
skip=0; job=; tmp=
trap '[ -n "$job" ] && kill "$job"; [ -n "$tmp" ] && /bin/rm -f "$tmp"' EXIT
footprints() {
tmp=$(/usr/bin/mktemp -t hoorse) || return 1
/usr/bin/top -l 1 -F -R -n 4096 -stats pid,mem >"$tmp" </dev/null &
job=$!; began=$SECONDS
while kill -0 "$job"; do
if [ $((SECONDS-began)) -ge 4 ]; then kill "$job"; job=; /bin/rm -f "$tmp"; tmp=; skip=20; return 1; fi
/bin/sleep 0.1
done
job=; /bin/cat "$tmp"; /bin/rm -f "$tmp"; tmp=
}
while read -r -t 60 request; do case "$request" in identity) {
echo @@uname; /usr/bin/uname -s
echo @@uuid; /usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice | /usr/bin/grep '"IOPlatformUUID"'
echo @@product; /usr/sbin/ioreg -p IODeviceTree -rd1 -n product | /usr/bin/grep '"product-name"'
echo @@sysctl; /usr/sbin/sysctl hw.model hw.memsize hw.logicalcpu
} </dev/null ;; sample) {
echo @@clock; /bin/date +%s
echo @@sysctl; /usr/sbin/sysctl kern.boottime vm.loadavg vm.swapusage hw.memsize
echo @@vm; /usr/bin/vm_stat
echo @@df; /bin/df -k -P /System/Volumes/Data
echo @@ps; /bin/ps -axww -o pid=,rss=,utime=,stime=,lstart=,comm=
echo @@top; if [ "$skip" -gt 0 ]; then skip=$((skip-1)); else footprints; fi
} </dev/null ;; *) exit 0 ;; esac; echo @@end; done; exit 0
`;

// Keys only, never a prompt. ControlMaster=no shares a master the user already has but never
// becomes one: ControlPersist would outlive the read. The alias's own forwards belong to the
// user's sessions. A sample is about 100 KB of process lines before compression.
const SSH_OPTIONS =
  "BatchMode=yes ConnectTimeout=5 ServerAliveInterval=5 ServerAliveCountMax=2 ControlMaster=no " +
  "ClearAllForwardings=yes PermitLocalCommand=no LogLevel=ERROR Compression=yes";

const REMOTE_SHELL = "/bin/bash --noprofile --norc -s";

export function spawnSsh(destination: string): SshChild {
  const options = SSH_OPTIONS.split(" ").flatMap((option) => ["-o", option]);
  return Bun.spawn({
    cmd: ["/usr/bin/ssh", "-T", "-x", "-a", ...options, "--", destination, REMOTE_SHELL],
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
}

const END = "\n@@end\n";

export class SshSession {
  private output = "";
  private errors = "";
  private waiting: ((answer: string | Error) => void) | undefined;
  private readonly queue = createLimit(1);
  private failure: Error | undefined;

  constructor(
    private readonly destination: string,
    private readonly child: SshChild,
    private readonly timeoutMs: number,
  ) {
    void read(child.stdout, (text) => this.receive(text));
    const drained = read(child.stderr, (text) => (this.errors = (this.errors + text).slice(-4096)));
    void Promise.all([child.exited, drained]).then(([code]) =>
      this.fail(exitReason(destination, code, this.errors)),
    );
    this.write(REMOTE_SCRIPT);
  }

  get isOpen(): boolean {
    return !this.failure;
  }

  /** Requests run one at a time; each answer ends at the script's end marker. */
  request(command: "identity" | "sample"): Promise<string> {
    return this.queue(() => this.send(command));
  }

  /** Close stdin so the remote loop ends, and kill our ssh if it outlives two seconds. */
  close(reason: string): void {
    if (this.failure) return;
    this.fail(reason);
    try {
      // A pending end rejects for the same reason a synchronous one throws.
      void Promise.resolve(this.child.stdin.end()).catch(() => undefined);
    } catch {
      // ssh already exited and closed its end of the pipe.
    }
    const timer = setTimeout(() => this.child.kill(), 2000);
    void this.child.exited.then(() => clearTimeout(timer));
  }

  private send(command: string): Promise<string> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const seconds = Math.ceil(this.timeoutMs / 1000);
      const reason = `${this.destination} did not answer within ${seconds} s`;
      const timer = setTimeout(() => this.close(reason), this.timeoutMs);
      this.waiting = (answer) => {
        clearTimeout(timer);
        if (answer instanceof Error) reject(answer);
        else resolve(answer);
      };
      this.write(command + "\n");
    });
  }

  private write(text: string) {
    const lost = () => this.close(`Lost the SSH session to ${this.destination}`);
    try {
      // A pending write or flush returns a promise that rejects when the pipe breaks.
      void Promise.resolve(this.child.stdin.write(text)).catch(lost);
      void Promise.resolve(this.child.stdin.flush()).catch(lost);
    } catch {
      lost();
    }
  }

  private receive(text: string) {
    this.output += text;
    const end = this.output.indexOf(END);
    if (end < 0) return;
    const answer = this.output.slice(0, end + 1);
    this.output = this.output.slice(end + END.length);
    this.settle(answer);
  }

  private fail(reason: string) {
    if (this.failure) return;
    this.failure = new Error(reason);
    this.settle(this.failure);
  }

  private settle(answer: string | Error) {
    const waiting = this.waiting;
    this.waiting = undefined;
    waiting?.(answer);
  }
}

async function read(stream: ReadableStream<Uint8Array>, onText: (text: string) => void) {
  const decoder = new TextDecoder();
  try {
    for await (const chunk of stream) onText(decoder.decode(chunk, { stream: true }));
  } catch {
    // A killed ssh can end its pipes with an error; exited reports the outcome.
  }
}

/** ssh's last error line, which names the cause: a timeout, a refused key, an unknown host. */
export function exitReason(destination: string, code: number, stderr: string): string {
  const line = stderr
    .trim()
    .split("\n")
    .at(-1)
    ?.trim()
    .replace(/^ssh:\s*/, "");
  return line
    ? `${destination}: ${line.slice(0, 200)}`
    : `Lost the SSH session to ${destination} (exit ${code})`;
}
