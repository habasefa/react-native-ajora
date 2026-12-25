import o200k from "js-tiktoken/ranks/o200k_base";

/**
 * Counts tokens exactly as js-tiktoken does for GPT-4o.
 *
 * js-tiktoken keeps its 200k-entry table in JavaScript maps keyed by strings
 * such as "104,101", about 125 MB for each encoder. Only the count is needed
 * here, so the same table is kept once, as raw bytes with a hash index, in
 * about 6 MB.
 */
const TABLE_SIZE = 1 << 19; // Over twice the entries, so probes stay short.
const NO_RANK = 0x7fffffff;

function hash(bytes: Uint8Array, start: number, end: number): number {
  let h = 0x811c9dc5;
  for (let i = start; i < end; i++) {
    h = Math.imul(h ^ bytes[i], 0x01000193);
  }
  return (h ^ (h >>> 15)) & (TABLE_SIZE - 1);
}

function loadRanks(encoded: string) {
  // Each line is "! <first rank> <base64 token> <base64 token> ...".
  const tokens = Buffer.allocUnsafe(encoded.length);
  const ranks: number[] = [];
  const starts: number[] = [0];
  let size = 0;
  // Read in place: splitting would create 200k strings at once.
  let next = 0;
  for (const [entry] of encoded.matchAll(/[^ \n]+/g)) {
    if (entry === "!") next = -1;
    else if (next === -1) next = Number(entry);
    else {
      size += tokens.write(entry, size, "base64");
      starts.push(size);
      ranks.push(next++);
    }
  }

  const bytes = new Uint8Array(tokens.subarray(0, size));
  const offsets = Uint32Array.from(starts);
  const rankOf = Uint32Array.from(ranks);
  const table = new Int32Array(TABLE_SIZE).fill(-1);
  for (let i = 0; i < rankOf.length; i++) {
    let slot = hash(bytes, offsets[i], offsets[i + 1]);
    while (table[slot] !== -1) slot = (slot + 1) & (TABLE_SIZE - 1);
    table[slot] = i;
  }
  return { bytes, offsets, rankOf, table };
}

const { bytes, offsets, rankOf, table } = loadRanks(o200k.bpe_ranks);
const pattern = new RegExp(o200k.pat_str, "gu");

/** The rank of piece[start, end), or NO_RANK when it is not one token. */
function rank(piece: Uint8Array, start: number, end: number): number {
  const length = end - start;
  let slot = hash(piece, start, end);
  for (; table[slot] !== -1; slot = (slot + 1) & (TABLE_SIZE - 1)) {
    const entry = table[slot];
    const from = offsets[entry];
    if (offsets[entry + 1] - from !== length) continue;
    let i = 0;
    while (i < length && bytes[from + i] === piece[start + i]) i++;
    if (i === length) return rankOf[entry];
  }
  return NO_RANK;
}

/** Merge the lowest-ranked neighbours, leftmost first, until none is left. */
function countPiece(piece: Uint8Array): number {
  if (rank(piece, 0, piece.length) !== NO_RANK) return 1;
  // Part i covers piece[edges[i], edges[i + 1]); pairs[i] is the rank of
  // parts i and i + 1 joined.
  const edges = Array.from({ length: piece.length + 1 }, (_, i) => i);
  const pair = (i: number) =>
    i + 2 < edges.length ? rank(piece, edges[i], edges[i + 2]) : NO_RANK;
  const pairs = edges.slice(0, -1).map((_, i) => pair(i));
  for (;;) {
    let best = 0;
    for (let i = 1; i < pairs.length; i++) {
      if (pairs[i] < pairs[best]) best = i;
    }
    if (pairs[best] === NO_RANK) return pairs.length;
    edges.splice(best + 1, 1);
    pairs.splice(best + 1, 1);
    pairs[best] = pair(best);
    if (best > 0) pairs[best - 1] = pair(best - 1);
  }
}

/**
 * Control markers such as "<|endoftext|>" count as ordinary text. js-tiktoken
 * throws on them, so one message that quoted a marker failed its whole chat.
 */
export function countTokens(text: string): number {
  let count = 0;
  for (const [piece] of text.matchAll(pattern)) {
    count += countPiece(Buffer.from(piece));
  }
  return count;
}
