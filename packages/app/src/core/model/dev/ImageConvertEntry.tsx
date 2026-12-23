// The image converter on this device (image-convert.device.test.ts): a red 64 × 64 BMP becomes a PNG, and bytes with a
// readable header but no picture are refused. The files it drew from are gone.
import fs from "fs/promises";
import { mount, signal, Text, View } from "nsh";
import process from "process";
import { convertImageToPng } from "../image-convert";

/** A 24-bit BMP, all red; `rows` false leaves its pixels out. */
function bmp(edge: number, rows = true): Uint8Array {
  const stride = Math.ceil((edge * 3) / 4) * 4;
  const bytes = Buffer.alloc(54 + (rows ? stride * edge : 0));
  bytes.write("BM", 0, "latin1");
  bytes.writeUInt32LE(54 + stride * edge, 2);
  bytes.writeUInt32LE(54, 10);
  bytes.writeUInt32LE(40, 14);
  bytes.writeInt32LE(edge, 18);
  bytes.writeInt32LE(edge, 22);
  bytes.writeUInt16LE(1, 26);
  bytes.writeUInt16LE(24, 28);
  for (let at = 54; at + 2 < bytes.length; at += 3) bytes[at + 2] = 255;
  return bytes;
}

const results = signal<string[]>([]);
const run = async (name: string, bytes: Uint8Array) => {
  const outcome = await convertImageToPng(bytes, "image/bmp", 1568).then(
    (png) => (Buffer.from(png).subarray(1, 4).toString("latin1") === "PNG" ? "converted" : "not a PNG"),
    () => "refused",
  );
  results.set([...results(), `${name}: ${outcome}`]);
};

mount(() => <View>{results().map((line) => <Text>{line}</Text>)}</View>);
await run("whole", bmp(64));
await run("damaged", bmp(64, false));
// A converter that wrote no file may leave no folder to list: its outcomes above are still the thing to report.
const left = (await fs.readdir(process.dataDir!).catch(() => [])).filter((name) => name.startsWith("converting-"));
results.set([...results(), `files left: ${left.length}`]);
