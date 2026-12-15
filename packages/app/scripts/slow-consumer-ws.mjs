// A throwaway WebSocket server to measure the app's WebSocket sends on a slow network (hosts/ws-backpressure.device.test.ts).
// It is not a daemon and speaks no Hoorse protocol. Node, since its sockets really stop reading while paused.
//   node scripts/slow-consumer-ws.mjs [port=18788] [kibPerSecond=1024]
// It completes the handshake, then reads about kibPerSecond KiB a second and never answers, so the sender's
// buffers fill, as on a slow link. GET /stats answers { totalRead, connections }.
import { createHash } from "node:crypto";
import net from "node:net";

const port = Number(process.argv[2] ?? 18788);
const kibPerSecond = Number(process.argv[3] ?? 1024);
const TICK_MS = 50;
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
let totalRead = 0;
let connections = 0;

net
  .createServer({ pauseOnConnect: false }, (socket) => {
    socket.on("error", () => {});
    socket.setTimeout(120_000, () => socket.destroy());
    let head = Buffer.alloc(0);
    let shaken = false;
    let budget = 0;
    socket.on("data", (chunk) => {
      if (!shaken) {
        head = Buffer.concat([head, chunk]);
        const end = head.indexOf("\r\n\r\n");
        if (end < 0) return;
        const text = head.subarray(0, end).toString("latin1");
        const rest = head.length - end - 4;
        if (text.startsWith("GET /stats")) {
          const body = JSON.stringify({ totalRead, connections });
          socket.end("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n\r\n" + body);
          return;
        }
        const key = /sec-websocket-key: (.+)/i.exec(text)?.[1]?.trim();
        if (!key) return void socket.destroy();
        shaken = true;
        connections++;
        totalRead += rest;
        socket.write(
          "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
            createHash("sha1").update(key + GUID).digest("base64") +
            "\r\n\r\n",
        );
        const pace = setInterval(() => {
          budget = Math.floor((kibPerSecond * 1024 * TICK_MS) / 1000);
          socket.resume();
        }, TICK_MS);
        socket.on("close", () => clearInterval(pace));
        socket.pause();
        return;
      }
      totalRead += chunk.length;
      budget -= chunk.length;
      if (budget <= 0) socket.pause();
    });
  })
  .listen(port, "127.0.0.1", () => console.log("slow consumer on " + port + ", " + kibPerSecond + " KiB/s"));
