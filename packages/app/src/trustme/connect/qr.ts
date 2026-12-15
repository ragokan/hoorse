// A QR code for the sign-in link (Add a device). Byte mode, error correction M, versions 1-6 (up to 106 bytes), which is
// ample for `<scheme>://signin?code=…`. Follows ISO/IEC 18004: data and Reed-Solomon codewords, function patterns, the
// mask with the lowest penalty. The app has no QR encoder of its own, and this one is small enough not to need a dependency.

const ECC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4];
const MAX_VERSION = 6;
/** The format bits' error-correction level M. */
const LEVEL_M_BITS = 0;

function rawModules(version: number): number {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    result -= (25 * align - 10) * align - 55;
  }
  return result;
}

function dataCodewords(version: number): number {
  return Math.floor(rawModules(version) / 8) - ECC_PER_BLOCK[version]! * BLOCKS[version]!;
}

function gfMultiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function divisorOf(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMultiply(result[j]!, root);
      if (j + 1 < result.length) result[j]! ^= result[j + 1]!;
    }
    root = gfMultiply(root, 2);
  }
  return result;
}

function remainderOf(data: readonly number[], divisor: readonly number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0);
  for (const byte of data) {
    const factor = byte ^ result.shift()!;
    result.push(0);
    divisor.forEach((coefficient, i) => {
      result[i]! ^= gfMultiply(coefficient, factor);
    });
  }
  return result;
}

function appendBits(bits: number[], value: number, count: number): void {
  for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1);
}

function dataBits(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [];
  appendBits(bits, 0b0100, 4);
  appendBits(bits, bytes.length, 8);
  for (const byte of bytes) appendBits(bits, byte, 8);
  const capacity = dataCodewords(version) * 8;
  appendBits(bits, 0, Math.min(4, capacity - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) appendBits(bits, pad, 8);
  return bits;
}

function interleave(data: readonly number[], version: number): number[] {
  const blocks = BLOCKS[version]!;
  const eccLength = ECC_PER_BLOCK[version]!;
  const raw = Math.floor(rawModules(version) / 8);
  const short = blocks - (raw % blocks);
  const shortLength = Math.floor(raw / blocks);
  const divisor = divisorOf(eccLength);
  const parts: number[][] = [];
  for (let i = 0, k = 0; i < blocks; i++) {
    const length = shortLength - eccLength + (i < short ? 0 : 1);
    const chunk = data.slice(k, k + length);
    k += length;
    const ecc = remainderOf(chunk, divisor);
    if (i < short) chunk.push(0);
    parts.push([...chunk, ...ecc]);
  }
  const out: number[] = [];
  for (let i = 0; i < parts[0]!.length; i++) {
    parts.forEach((part, j) => {
      if (i !== shortLength - eccLength || j >= short) out.push(part[i]!);
    });
  }
  return out;
}

class Grid {
  readonly size: number;
  readonly modules: boolean[][];
  private readonly reserved: boolean[][];

  constructor(readonly version: number) {
    this.size = version * 4 + 17;
    this.modules = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.reserved = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.drawPatterns();
  }

  private set(x: number, y: number, dark: boolean): void {
    this.modules[y]![x] = dark;
    this.reserved[y]![x] = true;
  }

  private finder(cx: number, cy: number): void {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        const x = cx + dx;
        const y = cy + dy;
        if (x >= 0 && x < this.size && y >= 0 && y < this.size) this.set(x, y, distance !== 2 && distance !== 4);
      }
    }
  }

  private alignment(cx: number, cy: number): void {
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) this.set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }

  private drawPatterns(): void {
    for (let i = 0; i < this.size; i++) {
      this.set(6, i, i % 2 === 0);
      this.set(i, 6, i % 2 === 0);
    }
    this.finder(3, 3);
    this.finder(this.size - 4, 3);
    this.finder(3, this.size - 4);
    const positions = this.alignmentPositions();
    positions.forEach((x, i) => {
      positions.forEach((y, j) => {
        const corner = (i === 0 && j === 0) || (i === 0 && j === positions.length - 1) || (i === positions.length - 1 && j === 0);
        if (!corner) this.alignment(x, y);
      });
    });
    this.format(0);
  }

  private alignmentPositions(): number[] {
    if (this.version === 1) return [];
    const count = Math.floor(this.version / 7) + 2;
    const step = Math.ceil((this.version * 4 + 4) / (count * 2 - 2)) * 2;
    const positions = [6];
    for (let position = this.size - 7; positions.length < count; position -= step) positions.splice(1, 0, position);
    return positions;
  }

  /** Writes the format information (level M, `mask`) into both copies. */
  format(mask: number): void {
    const data = (LEVEL_M_BITS << 3) | mask;
    let remainder = data;
    for (let i = 0; i < 10; i++) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
    const bits = ((data << 10) | remainder) ^ 0x5412;
    const bit = (i: number) => ((bits >>> i) & 1) !== 0;
    for (let i = 0; i <= 5; i++) this.set(8, i, bit(i));
    this.set(8, 7, bit(6));
    this.set(8, 8, bit(7));
    this.set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) this.set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) this.set(this.size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) this.set(8, this.size - 15 + i, bit(i));
    this.set(8, this.size - 8, true);
  }

  place(codewords: readonly number[]): void {
    let i = 0;
    for (let right = this.size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vertical = 0; vertical < this.size; vertical++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? this.size - 1 - vertical : vertical;
          if (!this.reserved[y]![x] && i < codewords.length * 8) {
            this.modules[y]![x] = ((codewords[i >>> 3]! >>> (7 - (i & 7))) & 1) !== 0;
            i++;
          }
        }
      }
    }
  }

  mask(pattern: number): void {
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (this.reserved[y]![x] || !maskApplies(pattern, x, y)) continue;
        this.modules[y]![x] = !this.modules[y]![x];
      }
    }
  }

  penalty(): number {
    return runPenalty(this.modules) + blockPenalty(this.modules) + finderPenalty(this.modules) + balancePenalty(this.modules);
  }
}

function maskApplies(pattern: number, x: number, y: number): boolean {
  switch (pattern) {
    case 0:
      return (x + y) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (x + y) % 3 === 0;
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

function lines(modules: readonly (readonly boolean[])[]): boolean[][] {
  const size = modules.length;
  const columns = Array.from({ length: size }, (_, x) => modules.map((row) => row[x]!));
  return [...modules.map((row) => [...row]), ...columns];
}

function runPenalty(modules: readonly (readonly boolean[])[]): number {
  let total = 0;
  for (const line of lines(modules)) {
    let run = 1;
    for (let i = 1; i <= line.length; i++) {
      if (i < line.length && line[i] === line[i - 1]) {
        run++;
        continue;
      }
      if (run >= 5) total += 3 + (run - 5);
      run = 1;
    }
  }
  return total;
}

function blockPenalty(modules: readonly (readonly boolean[])[]): number {
  let total = 0;
  for (let y = 0; y < modules.length - 1; y++) {
    for (let x = 0; x < modules.length - 1; x++) {
      const color = modules[y]![x];
      if (color === modules[y]![x + 1] && color === modules[y + 1]![x] && color === modules[y + 1]![x + 1]) total += 3;
    }
  }
  return total;
}

const FINDER_LIKE = [true, false, true, true, true, false, true, false, false, false, false];

function finderPenalty(modules: readonly (readonly boolean[])[]): number {
  let total = 0;
  for (const line of lines(modules)) {
    for (let i = 0; i + FINDER_LIKE.length <= line.length; i++) {
      const forward = FINDER_LIKE.every((dark, k) => line[i + k] === dark);
      const backward = FINDER_LIKE.every((dark, k) => line[i + FINDER_LIKE.length - 1 - k] === dark);
      if (forward || backward) total += 40;
    }
  }
  return total;
}

function balancePenalty(modules: readonly (readonly boolean[])[]): number {
  const total = modules.length * modules.length;
  const dark = modules.reduce((sum, row) => sum + row.filter(Boolean).length, 0);
  return Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10;
}

/** The text's QR code as rows of dark (true) and light modules, without the quiet zone. Throws when it doesn't fit. */
export function qrModules(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= MAX_VERSION && bytes.length > dataCodewords(version) - 2) version++;
  if (version > MAX_VERSION) throw new Error("That text is too long for the code.");
  const grid = new Grid(version);
  grid.place(interleave(dataBytes(dataBits(bytes, version)), version));
  let best = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  for (let pattern = 0; pattern < 8; pattern++) {
    grid.format(pattern);
    grid.mask(pattern);
    const penalty = grid.penalty();
    if (penalty < bestPenalty) {
      best = pattern;
      bestPenalty = penalty;
    }
    grid.mask(pattern);
  }
  grid.format(best);
  grid.mask(best);
  return grid.modules;
}

function dataBytes(bits: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < bits.length; i += 8) out.push(bits.slice(i, i + 8).reduce((byte, bit) => (byte << 1) | bit, 0));
  return out;
}

/** The dark modules as horizontal bars `{ x, y, length }`, so a drawing needs a View per run of modules, not per module. */
export function qrBars(modules: readonly (readonly boolean[])[]): { x: number; y: number; length: number }[] {
  const bars: { x: number; y: number; length: number }[] = [];
  modules.forEach((row, y) => {
    let start = -1;
    for (let x = 0; x <= row.length; x++) {
      const dark = x < row.length && row[x] === true;
      if (dark && start < 0) start = x;
      if (!dark && start >= 0) {
        bars.push({ x: start, y, length: x - start });
        start = -1;
      }
    }
  });
  return bars;
}
