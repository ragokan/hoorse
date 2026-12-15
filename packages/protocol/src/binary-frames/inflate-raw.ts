import { InflateError } from "./compressed-text.js";

/**
 * Raw DEFLATE (RFC 1951) decoder for compressed text frames (`compressed-text.ts`), with a preset
 * dictionary. It runs on the phone's JS thread, where Hermes has no inflate of its own: the
 * per-symbol loop keeps its state in locals and decodes each code with one table lookup.
 */

const LENGTH_BASE = new Uint16Array([
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
  163, 195, 227, 258,
]);
const LENGTH_EXTRA = new Uint8Array([
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
]);
const DISTANCE_BASE = new Uint16Array([
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
  3073, 4097, 6145, 8193, 12289, 16385, 24577,
]);
const DISTANCE_EXTRA = new Uint8Array([
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
]);
/** Code length symbols 16, 17 and 18 repeat a length this many times plus their extra bits. */
const REPEAT_BASE = [3, 3, 11];
const REPEAT_EXTRA = [2, 3, 7];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface Table {
  /** Indexed by the next input bits; each entry is `symbol << 4 | codeLength`, 0 if no code. */
  entries: Uint16Array;
  mask: number;
}

function buildTable(lengths: Uint8Array, count: number): Table {
  let max = 0;
  const counts = new Uint16Array(16);
  for (let i = 0; i < count; i++) {
    const length = lengths[i]!;
    counts[length]!++;
    if (length > max) max = length;
  }
  counts[0] = 0;
  const next = new Uint16Array(16);
  let code = 0;
  for (let bits = 1; bits <= 15; bits++) {
    code = (code + counts[bits - 1]!) << 1;
    next[bits] = code;
  }
  const size = 1 << max;
  const entries = new Uint16Array(size);
  for (let symbol = 0; symbol < count; symbol++) {
    const length = lengths[symbol]!;
    if (length === 0) continue;
    const assigned = next[length]!++;
    if (assigned >= 1 << length) throw new InflateError("Oversubscribed Huffman code");
    let reversed = 0;
    for (let i = 0; i < length; i++) reversed |= ((assigned >> i) & 1) << (length - 1 - i);
    const entry = (symbol << 4) | length;
    for (let index = reversed; index < size; index += 1 << length) entries[index] = entry;
  }
  return { entries, mask: size - 1 };
}

let fixed: [Table, Table] | null = null;
function fixedTables(): [Table, Table] {
  if (!fixed) {
    const lengths = new Uint8Array(288);
    lengths.fill(8, 0, 144);
    lengths.fill(9, 144, 256);
    lengths.fill(7, 256, 280);
    lengths.fill(8, 280, 288);
    fixed = [buildTable(lengths, 288), buildTable(new Uint8Array(30).fill(5), 30)];
  }
  return fixed;
}

class Decoder {
  out: Uint8Array;
  o: number;
  /** Where this frame's output starts, after the dictionary. */
  readonly start: number;
  ip = 0;
  bitBuffer = 0;
  bitCount = 0;

  constructor(
    readonly input: Uint8Array,
    dictionary: Uint8Array,
    readonly maxOutput: number,
  ) {
    // DEFLATE expands at most 1032 times, so a frame's stated length is allocated once, and a
    // header that overstates it cannot make the decoder allocate much more than its input.
    this.out = new Uint8Array(
      dictionary.length + Math.min(maxOutput, Math.max(1024, input.length * 1032)),
    );
    this.out.set(dictionary, 0);
    this.start = dictionary.length;
    this.o = dictionary.length;
  }

  /** Reads `bits` (at most 24) bits. Past the end of input it reads zeros; `checkInput` catches that. */
  take(bits: number): number {
    while (this.bitCount < bits) {
      this.bitBuffer |= this.input[this.ip++]! << this.bitCount;
      this.bitCount += 8;
    }
    const value = this.bitBuffer & ((1 << bits) - 1);
    this.bitBuffer >>>= bits;
    this.bitCount -= bits;
    return value;
  }

  checkInput(): void {
    if (this.ip - (this.bitCount >> 3) > this.input.length)
      throw new InflateError("Truncated input");
  }

  reserve(needed: number): void {
    if (needed <= this.out.length) return;
    if (needed - this.start > this.maxOutput) throw new InflateError("Inflated frame is too large");
    const capacity = Math.min(Math.max(needed, this.out.length * 2), this.start + this.maxOutput);
    const next = new Uint8Array(capacity);
    next.set(this.out.subarray(0, this.o));
    this.out = next;
  }

  stored(): void {
    // Drop to a byte boundary, then LEN and NLEN.
    this.ip -= this.bitCount >> 3;
    this.bitBuffer = 0;
    this.bitCount = 0;
    const { input, ip } = this;
    if (ip + 4 > input.length) throw new InflateError("Truncated stored block");
    const length = input[ip]! | (input[ip + 1]! << 8);
    if ((length ^ 0xffff) !== (input[ip + 2]! | (input[ip + 3]! << 8)))
      throw new InflateError("Corrupt stored block length");
    if (ip + 4 + length > input.length) throw new InflateError("Truncated stored block");
    this.reserve(this.o + length);
    this.out.set(input.subarray(ip + 4, ip + 4 + length), this.o);
    this.o += length;
    this.ip = ip + 4 + length;
  }

  dynamicTables(): [Table, Table] {
    const literalCount = this.take(5) + 257;
    const distanceCount = this.take(5) + 1;
    const codeLengthCount = this.take(4) + 4;
    if (literalCount > 286 || distanceCount > 30) throw new InflateError("Bad code counts");
    const codeLengths = new Uint8Array(19);
    for (let i = 0; i < codeLengthCount; i++) codeLengths[CODE_LENGTH_ORDER[i]!] = this.take(3);
    const codeTable = buildTable(codeLengths, 19);
    const total = literalCount + distanceCount;
    const lengths = new Uint8Array(total);
    for (let i = 0; i < total;) {
      while (this.bitCount < 7) {
        this.bitBuffer |= this.input[this.ip++]! << this.bitCount;
        this.bitCount += 8;
      }
      const entry = codeTable.entries[this.bitBuffer & codeTable.mask]!;
      if (entry === 0) throw new InflateError("Bad code length code");
      this.take(entry & 15);
      const symbol = entry >> 4;
      if (symbol < 16) {
        lengths[i++] = symbol;
        continue;
      }
      if (symbol === 16 && i === 0) throw new InflateError("Repeat with no previous length");
      const value = symbol === 16 ? lengths[i - 1]! : 0;
      const repeat = REPEAT_BASE[symbol - 16]! + this.take(REPEAT_EXTRA[symbol - 16]!);
      if (i + repeat > total) throw new InflateError("Code lengths overflow");
      lengths.fill(value, i, i + repeat);
      i += repeat;
    }
    this.checkInput();
    if (lengths[256] === 0) throw new InflateError("Missing end-of-block code");
    return [
      buildTable(lengths.subarray(0, literalCount), literalCount),
      buildTable(lengths.subarray(literalCount), distanceCount),
    ];
  }

  /** Decodes one Huffman block. The hot loop: state stays in locals until the block ends. */
  codes([literal, distance]: [Table, Table]): void {
    const { input } = this;
    const inputLength = input.length;
    const literalEntries = literal.entries;
    const literalMask = literal.mask;
    const distanceEntries = distance.entries;
    const distanceMask = distance.mask;
    let { out, o, ip, bitBuffer, bitCount } = this;
    for (;;) {
      // A truncated stream reads zeros; stop once that consumed bytes the input doesn't have.
      if (ip - (bitCount >> 3) > inputLength) throw new InflateError("Truncated input");
      while (bitCount < 24) {
        bitBuffer |= input[ip++]! << bitCount;
        bitCount += 8;
      }
      const entry = literalEntries[bitBuffer & literalMask]!;
      if (entry === 0) throw new InflateError("Bad literal/length code");
      bitBuffer >>>= entry & 15;
      bitCount -= entry & 15;
      const symbol = entry >> 4;
      if (symbol < 256) {
        if (o >= out.length) out = this.grow(out, o, o + 1);
        out[o++] = symbol;
        continue;
      }
      if (symbol === 256) break;
      if (symbol > 285) throw new InflateError("Bad length symbol");
      const lengthExtra = LENGTH_EXTRA[symbol - 257]!;
      const length = LENGTH_BASE[symbol - 257]! + (bitBuffer & ((1 << lengthExtra) - 1));
      bitBuffer >>>= lengthExtra;
      bitCount -= lengthExtra;
      while (bitCount < 24) {
        bitBuffer |= input[ip++]! << bitCount;
        bitCount += 8;
      }
      const distanceEntry = distanceEntries[bitBuffer & distanceMask]!;
      if (distanceEntry === 0 || distanceEntry >> 4 > 29)
        throw new InflateError("Bad distance code");
      bitBuffer >>>= distanceEntry & 15;
      bitCount -= distanceEntry & 15;
      const distanceExtra = DISTANCE_EXTRA[distanceEntry >> 4]!;
      // A 15-bit distance code and 13 extra bits can outrun the 24 bits loaded above.
      while (bitCount < distanceExtra) {
        bitBuffer |= input[ip++]! << bitCount;
        bitCount += 8;
      }
      const back = DISTANCE_BASE[distanceEntry >> 4]! + (bitBuffer & ((1 << distanceExtra) - 1));
      bitBuffer >>>= distanceExtra;
      bitCount -= distanceExtra;
      if (back > o) throw new InflateError("Distance before the dictionary");
      if (o + length > out.length) out = this.grow(out, o, o + length);
      if (back >= length) out.copyWithin(o, o - back, o - back + length);
      else for (let k = 0; k < length; k++) out[o + k] = out[o + k - back]!;
      o += length;
    }
    Object.assign(this, { out, o, ip, bitBuffer, bitCount });
  }

  grow(out: Uint8Array, o: number, needed: number): Uint8Array {
    this.out = out;
    this.o = o;
    this.reserve(needed);
    return this.out;
  }
}

/**
 * Decodes raw DEFLATE blocks that may refer back into `dictionary`, up to a final block or to the
 * end of `input`, which must then fall on a block's byte boundary, as after a sync flush. Throws
 * `InflateError` on malformed or truncated input, or output past `maxOutput` bytes.
 */
export function inflateRaw(
  input: Uint8Array,
  dictionary: Uint8Array,
  maxOutput: number,
): Uint8Array {
  const decoder = new Decoder(input, dictionary, maxOutput);
  let final = 0;
  let consumed = 0;
  do {
    final = decoder.take(1);
    const type = decoder.take(2);
    if (type === 0) decoder.stored();
    else if (type === 1) decoder.codes(fixedTables());
    else if (type === 2) decoder.codes(decoder.dynamicTables());
    else throw new InflateError("Reserved block type");
    decoder.checkInput();
    consumed = decoder.ip - (decoder.bitCount >> 3);
  } while (final === 0 && consumed < input.length);
  if (final === 0 && (decoder.bitCount & 7) !== 0)
    throw new InflateError("Input ends inside a block");
  if (decoder.o - dictionary.length > maxOutput)
    throw new InflateError("Inflated frame is too large");
  return decoder.out.subarray(dictionary.length, decoder.o);
}
