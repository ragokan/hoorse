// Assign slow files first instead of round-robin by filename. Each file still runs alone in
// its own slotted Bun process, so test hooks and private service lifetimes do not change.
export function balanceFiles(files: string[], timings: Record<string, number>, count: number) {
  if (!Number.isInteger(count) || count < 1 || count > files.length) {
    throw new Error(`Expected 1..${files.length} nonempty shards, got ${count}`);
  }
  if (new Set(files).size !== files.length) throw new Error("Duplicate test file");
  const weight = (file: string) => {
    const value = timings[file] ?? 10;
    if (!Number.isFinite(value) || value <= 0) throw new Error(`Invalid timing for ${file}`);
    return value;
  };
  const shards = Array.from({ length: count }, () => ({ files: [] as string[], seconds: 0 }));
  for (const file of [...files].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b))) {
    const shard = shards.reduce((left, right) => (right.seconds < left.seconds ? right : left));
    shard.files.push(file);
    shard.seconds += weight(file);
  }
  return shards.map((shard) => shard.files);
}
