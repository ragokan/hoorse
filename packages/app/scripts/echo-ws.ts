// @ts-nocheck -- Bun script, not app code: `nsh check` typechecks scripts/*.ts, and Bun's types are intentionally not a dependency.
// A throwaway echo WebSocket server (hosts/ws-backpressure.device.test.ts): text, binary and the close code come back.
// The probe requests 64 binary messages of 256 KiB to measure receiving on the device.
//   bun scripts/echo-ws.ts [port=18789]
Bun.serve({
  port: Number(process.argv[2] ?? 18789),
  hostname: "127.0.0.1",
  fetch(request, server) {
    return server.upgrade(request) ? undefined : new Response("echo", { status: 426 });
  },
  websocket: {
    maxPayloadLength: 16 * 1024 * 1024,
    message(socket, message) {
      if (message !== "flood:64:262144") return void socket.send(message);
      const payload = new Uint8Array(256 * 1024);
      for (let i = 0; i < 64; i++) socket.send(payload);
    },
  },
});
console.log("echo on " + (process.argv[2] ?? 18789));
