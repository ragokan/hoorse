// The app's WebSocket sends and receives on a slow network, on the device (hosts/websocket.ts and the transport,
// client/daemon-client-websocket-transport.ts), for the device test (ws-backpressure.device.test.ts). It dials the
// throwaway servers on the Mac the emulator runs on, through the emulator's loopback (adb reverse, which keeps
// Android's local-network permission out of it). scripts/slow-consumer-ws.mjs reads at about 256 KiB a second;
// scripts/echo-ws.ts echoes and sends a fixed batch on request. The probe runs the real transport three ways:
//   global   the global WebSocket (what a host with one address used before; the web's today)
//   native   nativeWebSocketFactory(url), the app's factory for such a host
//   headers  nativeWebSocketFactory(url, { headers }), the app's factory for a route with headers
// and measures, five times each: a burst of 16 MiB of sends not waited for (accepted, refused, the most
// buffered), an upload of 4 MiB each send waited for (time, the most buffered, setTimeout calls), a flood
// of 16 MiB from the server (time), and how late a 16 ms timer is while they run (the UI's frame time); and
// once each, a slow upload of 10 MiB, each send waited for, long enough for the buffers on the way to fill.
import { mount, signal, Text, View } from "nsh";
import { createWebSocketTransportFactory, defaultWebSocketFactory } from "../client/daemon-client-websocket-transport";
import type { DaemonTransport, WebSocketFactory, WebSocketLike } from "../client/daemon-client-transport-types";
import { nativeWebSocketFactory } from "./websocket";

const HOST = "127.0.0.1";
const SLOW_URL = `ws://${HOST}:18788/`;
const ECHO_URL = `ws://${HOST}:18789/`;
const MIB = 1024 * 1024;
const REPS = 5;
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
const sleep = (ms: number) => new Promise<void>((resolve) => realSetTimeout(resolve, ms));
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const lines = signal<string[]>(["wsbp: starting"]);
const show = (line: string) => lines.set([...lines(), line]);

const VARIANTS: { name: string; make: (url: string) => WebSocketLike }[] = [
  { name: "global", make: (url) => defaultWebSocketFactory(url) },
  { name: "native", make: (url) => (nativeWebSocketFactory as WebSocketFactory)(url) },
  { name: "headers", make: (url) => (nativeWebSocketFactory as WebSocketFactory)(url, { headers: { "X-Probe": "1" } }) },
];

/** How late a 16 ms timer fires, while it runs. */
function lagMeter() {
  const lags: number[] = [];
  let last = now();
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    const at = now();
    lags.push(Math.max(0, at - last - 16));
    last = at;
    realSetTimeout(tick, 16);
  };
  realSetTimeout(tick, 16);
  return {
    stop() {
      stopped = true;
      lags.sort((a, b) => a - b);
      return { max: lags[lags.length - 1] ?? 0, p50: lags[Math.floor(lags.length / 2)] ?? 0 };
    },
  };
}

/** Counts the setTimeout calls made while `run` runs (the lag meter and sleeps use the real one); -1 where the global cannot be replaced. */
async function countTimers<T>(run: () => Promise<T>): Promise<{ result: T; timers: number }> {
  const original = globalThis.setTimeout;
  let timers = 0;
  try {
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      timers++;
      return original(...args);
    }) as typeof setTimeout;
  } catch {
    return { result: await run(), timers: -1 };
  }
  try {
    return { result: await run(), timers };
  } finally {
    globalThis.setTimeout = original;
  }
}

interface Dialed {
  ws: WebSocketLike;
  transport: DaemonTransport;
}

async function dial(make: (url: string) => WebSocketLike, url: string): Promise<Dialed> {
  const ws = make(url);
  const transport = createWebSocketTransportFactory(() => ws)({ url });
  let opened = false;
  const seen: string[] = [];
  transport.onOpen(() => (opened = true));
  transport.onError((event) => seen.push("error " + String((event as { message?: unknown } | undefined)?.message ?? event)));
  transport.onClose((event) => seen.push("close " + String((event as { code?: unknown } | undefined)?.code)));
  for (let waited = 0; !opened && waited < 10_000; waited += 10) await sleep(10);
  if (!opened) throw new Error(`did not open ${url} (readyState ${ws.readyState}; ${seen.join(", ") || "no event"})`);
  return { ws, transport };
}

async function smoke(make: (url: string) => WebSocketLike): Promise<string> {
  const { transport } = await dial(make, ECHO_URL);
  const got: { text?: string; bytes?: number } = {};
  let closeCode: unknown;
  transport.onMessage((data, isBinary) => {
    if (isBinary) got.bytes = (data as ArrayBuffer | Uint8Array).byteLength;
    else got.text = String(data);
  });
  transport.onClose((event) => (closeCode = (event as { code?: number } | undefined)?.code));
  await transport.send("hello");
  await transport.send(new Uint8Array(1024));
  for (let waited = 0; (got.text === undefined || got.bytes === undefined) && waited < 3000; waited += 10) await sleep(10);
  transport.close(1000, "done");
  for (let waited = 0; closeCode === undefined && waited < 3000; waited += 10) await sleep(10);
  return got.text === "hello" && got.bytes === 1024 && closeCode === 1000 ? "ok" : `bad(text=${got.text} bytes=${got.bytes} close=${String(closeCode)})`;
}

async function burst(make: (url: string) => WebSocketLike) {
  const { ws, transport } = await dial(make, SLOW_URL);
  const lag = lagMeter();
  const chunk = new Uint8Array(512 * 1024);
  let accepted = 0;
  let refused = 0;
  let peak = 0;
  for (let i = 0; i < 32; i++) {
    try {
      // As the client sends a session message: not waited for.
      void Promise.resolve(transport.send(chunk)).catch(() => {});
      accepted++;
    } catch {
      refused++;
    }
    peak = Math.max(peak, ws.bufferedAmount ?? 0);
  }
  await sleep(2000);
  const left = ws.bufferedAmount ?? 0;
  const stats = lag.stop();
  transport.close(1000, "done");
  return { accepted, refused, peak, left, lagMax: stats.max, lagP50: stats.p50 };
}

async function upload(make: (url: string) => WebSocketLike, chunks = 4) {
  const { ws, transport } = await dial(make, SLOW_URL);
  const lag = lagMeter();
  const chunk = new Uint8Array(MIB);
  let peak = 0;
  const started = now();
  const { timers } = await countTimers(async () => {
    for (let i = 0; i < chunks; i++) {
      await transport.send(chunk);
      peak = Math.max(peak, ws.bufferedAmount ?? 0);
    }
  });
  const ms = now() - started;
  const stats = lag.stop();
  transport.close(1000, "done");
  return { ms, peak, timers, lagMax: stats.max, lagP50: stats.p50 };
}

async function flood(make: (url: string) => WebSocketLike) {
  const { transport } = await dial(make, ECHO_URL);
  const lag = lagMeter();
  let count = 0;
  let bytes = 0;
  transport.onMessage((data) => {
    count++;
    bytes += (data as ArrayBuffer | Uint8Array).byteLength;
  });
  const started = now();
  await transport.send("flood:64:262144");
  for (let waited = 0; count < 64 && waited < 30_000; waited += 5) await sleep(5);
  const ms = now() - started;
  const stats = lag.stop();
  transport.close(1000, "done");
  return { ms, count, bytes, lagMax: stats.max, lagP50: stats.p50 };
}

async function probe() {
  const results = new Map<
    string,
    {
      smoke: string;
      bursts: Awaited<ReturnType<typeof burst>>[];
      uploads: Awaited<ReturnType<typeof upload>>[];
      floods: Awaited<ReturnType<typeof flood>>[];
      slow?: Awaited<ReturnType<typeof upload>>;
    }
  >();
  for (const variant of VARIANTS) results.set(variant.name, { smoke: await smoke(variant.make), bursts: [], uploads: [], floods: [] });
  for (let rep = 0; rep < REPS; rep++) {
    for (const variant of VARIANTS) {
      const into = results.get(variant.name)!;
      into.bursts.push(await burst(variant.make));
      into.uploads.push(await upload(variant.make));
      into.floods.push(await flood(variant.make));
    }
  }
  for (const variant of VARIANTS) results.get(variant.name)!.slow = await upload(variant.make, 10);
  const f = (values: number[]) => median(values).toFixed(1);
  for (const variant of VARIANTS) {
    const r = results.get(variant.name)!;
    show(
      `wsbp: ${variant.name} smoke=${r.smoke}` +
        ` burstAccepted=${median(r.bursts.map((x) => x.accepted))} burstRefused=${median(r.bursts.map((x) => x.refused))} burstPeakBytes=${median(r.bursts.map((x) => x.peak))} burstLeftBytes=${median(r.bursts.map((x) => x.left))}` +
        ` burstLagMaxMs=${f(r.bursts.map((x) => x.lagMax))} burstLagP50Ms=${f(r.bursts.map((x) => x.lagP50))}` +
        ` uploadMs=${f(r.uploads.map((x) => x.ms))} uploadPeakBytes=${median(r.uploads.map((x) => x.peak))} uploadTimers=${median(r.uploads.map((x) => x.timers))}` +
        ` uploadLagMaxMs=${f(r.uploads.map((x) => x.lagMax))} uploadLagP50Ms=${f(r.uploads.map((x) => x.lagP50))}` +
        ` floodMs=${f(r.floods.map((x) => x.ms))} floodMessages=${median(r.floods.map((x) => x.count))} floodLagMaxMs=${f(r.floods.map((x) => x.lagMax))} floodLagP50Ms=${f(r.floods.map((x) => x.lagP50))}` +
        ` slowUploadMs=${r.slow!.ms.toFixed(0)} slowUploadPeakBytes=${r.slow!.peak} slowUploadTimers=${r.slow!.timers} slowUploadLagMaxMs=${r.slow!.lagMax.toFixed(1)} slowUploadLagP50Ms=${r.slow!.lagP50.toFixed(1)}`,
    );
  }
  show("wsbp: done");
}

function Probe() {
  void probe().catch((error: unknown) => show(`wsbp: error ${String(error)}`));
  return (
    <View testID="ws-backpressure-probe">
      {lines().map((line, index) => (
        <Text testID={`ws-backpressure-line-${index}`}>{line}</Text>
      ))}
    </View>
  );
}

mount(() => <Probe />);
