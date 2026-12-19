import { SessionDelivery } from "../index.js";

const cycles = Number(process.argv[2]);
const count = 4096;
for (let index = 0; index <= cycles; index++) {
  const delivery = new SessionDelivery(() => {});
  const source = {};
  delivery.attach(source);
  await delivery.request(source, { type: "ping", requestId: String(index) }, async () => {});
  await delivery.close();
}

Bun.gc(true);
const before = process.memoryUsage().heapUsed;
const held = Array.from({ length: count }, () => new Promise<void>(() => {}));
Bun.gc(true);
const retainedBytes = process.memoryUsage().heapUsed - before;
process.stdout.write(String(retainedBytes));
if (held.length !== count) throw new Error("Promise allocation failed");
