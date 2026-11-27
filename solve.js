// A fast, byte-exact reimplementation of makefun-diff 1.0.0's line diff.
//
// run(input) takes { old, new } (two texts) and returns the same patch
// string makefun-diff 1.0.0 returns, for every input. The semantics are
// the reference's own (see the competition's write-up): lines are cut
// after every "\n" (a "\r" belongs to its line, a last line without a
// "\n" is still a line, and a line's trailing "\n" — or its absence —
// is part of its identity); the edit script keeps the longest common
// prefix, then the longest common suffix of the rest, and between them
// follows Myers's greedy search, where on each diagonal the path that
// reaches furthest into the old text wins and a tie goes to the
// deletion; the patch prints a header, then hunks with up to 3 kept
// lines of context, merging change runs at most 6 kept lines apart,
// deletions before insertions inside a run, and a "%" line after any
// printed line that ends its text without a newline.
//
// Where the speed comes from: the reference carries a linked list of
// path components for every frontier point and clones it at every
// step. Here the lines of both texts are interned to integer ids once
// (so equality is an integer compare), the search runs on Int32Array
// frontiers, one snapshot row per edit count d is kept, and the
// winning path is recovered afterwards by walking the snapshots
// backwards, re-applying the same furthest-x / deletion-tie rule to
// decide each step's predecessor. No path objects, no per-step
// cloning, nothing cached between calls.

const KEEP = 0;
const DEL = 1;
const INS = 2;
const CONTEXT = 3;

/**
 * Split a text into lines and give each line an integer id.
 * The id is 2 * internId(content) + (line ends with "\n" ? 1 : 0),
 * where internId numbers the distinct contents of the OLD text.
 * The new text only looks contents up: a line whose content never
 * occurs in the old text gets the sentinel id -1. That is safe
 * because ids are only ever compared across the two texts (prefix
 * and suffix scans, and the search's snakes), never within one text:
 * -1 can never equal an old line's id (all >= 0), and two new lines
 * sharing -1 are never compared with each other. Two lines, one from
 * each text, share an id exactly when the reference calls them equal.
 */
function internOld(text, intern) {
  const parts = text.split('\n');
  if (text === '') return { parts, count: 0, endsNl: false, ids: new Int32Array(0) };
  const endsNl = text.charCodeAt(text.length - 1) === 10;
  const count = endsNl ? parts.length - 1 : parts.length;
  const ids = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const content = parts[i];
    let id = intern.get(content);
    if (id === undefined) {
      id = intern.size;
      intern.set(content, id);
    }
    ids[i] = id * 2 + (i < count - 1 || endsNl ? 1 : 0);
  }
  return { parts, count, endsNl, ids };
}

function internNew(text, intern) {
  const parts = text.split('\n');
  if (text === '') return { parts, count: 0, endsNl: false, ids: new Int32Array(0) };
  const endsNl = text.charCodeAt(text.length - 1) === 10;
  const count = endsNl ? parts.length - 1 : parts.length;
  const ids = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const id = intern.get(parts[i]);
    ids[i] = id === undefined ? -1 : id * 2 + (i < count - 1 || endsNl ? 1 : 0);
  }
  return { parts, count, endsNl, ids };
}

/**
 * The edit runs of the middle slices A[a0..a1) and B[b0..b1) (integer
 * line ids), appended to the run lists via addRun(kind, count).
 * Reproduces the reference's greedy Myers search exactly.
 */
function middleRuns(A, a0, a1, B, b0, b1, addRun) {
  const aLen = a1 - a0;
  const bLen = b1 - b0;
  if (aLen === 0) {
    if (bLen > 0) addRun(INS, bLen);
    return;
  }
  if (bLen === 0) {
    addRun(DEL, aLen);
    return;
  }

  // The frontier after d edits, kept for every d so the winning path
  // can be walked backwards afterwards. All rows live in one flat
  // typed array: row d starts at offset d * (d + 5) / 2 and holds the
  // d + 1 reachable diagonals in slot j = (k + d) / 2 — the furthest
  // number of old lines a path of d edits consumes on diagonal k
  // (after its snake), stored as that number plus one, so 0 marks
  // "no such path" — plus one guard slot at index d + 1 that always
  // holds 0, so the step loop can read the insertion predecessor at
  // slot j unconditionally (at j = d that read lands on the previous
  // row's guard). When both middles fit in a Uint16 (the stored
  // maximum is aLen + 1), the buffer is a Uint16Array and the rows
  // take half the memory traffic; larger middles use an Int32Array
  // with the same encoding. The buffer is sized for capD rows and
  // doubled (contents copied) when the search runs past it, so
  // allocation happens a handful of times, not once per row.
  const Am = A.subarray(a0, a1);
  const Bm = B.subarray(b0, b1);
  const SnapArr = aLen <= 65534 && bLen <= 65534 ? Uint16Array : Int32Array;
  let capD = 2048;
  let snap = new SnapArr((capD * (capD + 5)) / 2 + capD + 2);
  {
    // d = 0: the snake from the start, no edits yet.
    let x = 0;
    while (x < aLen && x < bLen && Am[x] === Bm[x]) x++;
    snap[0] = x + 1;
    snap[1] = 0;
    if (x >= aLen && x >= bLen) {
      addRun(KEEP, x);
      return;
    }
  }
  let D = -1;
  let endK = 0;
  const maxD = aLen + bLen;
  for (let d = 1; d <= maxD && D < 0; d++) {
    if (d > capD) {
      capD = Math.max(d, capD * 2);
      const grown = new SnapArr((capD * (capD + 5)) / 2 + capD + 2);
      grown.set(snap);
      snap = grown;
    }
    const prevOff = ((d - 1) * (d + 4)) / 2;
    const curOff = (d * (d + 5)) / 2;
    // Predecessors in the previous row: the deletion's path sits on
    // diagonal k - 1 (slot j - 1), the insertion's on k + 1 (slot j).
    // The slot read as one step's vIns is the next step's vDel, so it
    // is carried over instead of read twice. The forward pass only
    // needs each step's furthest reach: with both moves valid that is
    // the larger of the two candidates' reaches — the same value the
    // reference's comparison (deletion reach against insertion reach
    // minus one, in stored terms) picks; which predecessor won is
    // re-derived from the stored rows during the backtrack.
    let vDel = 0;
    for (let k = -d, j = 0; k <= d; k += 2, j++) {
      const vIns = snap[prevOff + j];
      // A move is a candidate only when it stays inside both texts:
      // the deletion needs one more old line, the insertion one more
      // new line. In stored (x + 1) terms the deletion candidate's
      // reach is vDel itself — the predecessor's stored reach is its
      // x plus one, which is exactly where one more old line lands —
      // valid while vDel <= aLen; the insertion candidate's reach is
      // vIns - 1, valid while its new position vIns - 2 - k < bLen.
      let x = -1;
      if (vDel > 0 && vDel <= aLen) x = vDel;
      const xi = vIns - 1;
      if (xi >= 0 && xi - 1 - k < bLen && xi > x) x = xi;
      if (x < 0) {
        snap[curOff + j] = 0;
        vDel = vIns;
        continue;
      }
      let y = x - k;
      const xLim = aLen < bLen + k ? aLen : bLen + k;
      while (x < xLim && Am[x] === Bm[y]) {
        x++;
        y++;
      }
      snap[curOff + j] = x + 1;
      vDel = vIns;
      if (x >= aLen && y >= bLen) {
        D = d;
        endK = k;
        break;
      }
    }
    snap[curOff + d + 1] = 0;
  }
  if (D < 0) throw new Error('diff: the search ended without reaching both ends');

  // Walk the snapshots backwards from (aLen, bLen), re-deciding each
  // step's predecessor with the same rule the forward pass used, and
  // collect (snake length, edit kind) pairs in reverse order.
  const revKeep = new Int32Array(D);
  const revEdit = new Int32Array(D);
  let x = aLen;
  let y = bLen;
  let k = endK;
  for (let d = D, t = 0; d >= 1; d--, t++) {
    const prevOff = ((d - 1) * (d + 4)) / 2;
    const j = (k + d) / 2;
    const vDel = (j > 0 ? snap[prevOff + j - 1] : 0) - 1;
    const vIns = (k < d ? snap[prevOff + j] : 0) - 1;
    const canDel = vDel >= 0 && vDel < aLen;
    const canIns = vIns >= 0 && vIns - 1 - k < bLen;
    let x0;
    let isDel;
    if (canDel && (!canIns || vDel >= vIns - 1)) {
      isDel = true;
      x0 = vDel + 1;
    } else {
      isDel = false;
      x0 = vIns;
    }
    const y0 = x0 - k;
    revKeep[t] = x - x0;
    revEdit[t] = isDel ? DEL : INS;
    if (isDel) {
      x = x0 - 1;
      y = y0;
      k -= 1;
    } else {
      x = x0;
      y = y0 - 1;
      k += 1;
    }
  }
  // (x, y) is now the end of the d = 0 snake: x kept lines lead.
  if (x > 0) addRun(KEEP, x);
  for (let t = D - 1; t >= 0; t--) {
    addRun(revEdit[t], 1);
    if (revKeep[t] > 0) addRun(KEEP, revKeep[t]);
  }
}

/** makefun-diff 1.0.0's patch of input.old into input.new. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff: the input is { old, new }, two strings');
  }
  const intern = new Map();
  const a = internOld(input.old, intern);
  const b = internNew(input.new, intern);
  const n = a.count;
  const m = b.count;
  const A = a.ids;
  const B = b.ids;

  // The longest common prefix, then the longest common suffix of the rest.
  let prefix = 0;
  const pMax = n < m ? n : m;
  while (prefix < pMax && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;

  // The edit runs, as parallel kind/count lists, same-kind neighbours merged.
  const runKind = [];
  const runCount = [];
  const addRun = (kind, count) => {
    if (count <= 0) return;
    const last = runKind.length - 1;
    if (last >= 0 && runKind[last] === kind) runCount[last] += count;
    else {
      runKind.push(kind);
      runCount.push(count);
    }
  };
  addRun(KEEP, prefix);
  middleRuns(A, prefix, n - suffix, B, prefix, m - suffix, addRun);
  addRun(KEEP, suffix);

  // The change runs: stretches of deletions and insertions between two
  // kept lines, each located at old line o and new line p.
  const chO = [];
  const chP = [];
  const chD = [];
  const chI = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let r = 0; r < runKind.length; r++) {
    const kind = runKind[r];
    const count = runCount[r];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = chO.length - 1;
    if (c < 0 || chO[c] + chD[c] !== o || chP[c] + chI[c] !== p) {
      chO.push(o);
      chP.push(p);
      chD.push(0);
      chI.push(0);
      c++;
    }
    if (kind === DEL) {
      chD[c] += count;
      o += count;
      deleted += count;
    } else {
      chI[c] += count;
      p += count;
      inserted += count;
    }
  }

  // Group the changes into hunks: runs at most 2 * CONTEXT kept lines
  // apart (measured on the old side) share a hunk.
  const hunkFirst = [];
  const hunkLast = [];
  for (let c = 0; c < chO.length; c++) {
    const h = hunkFirst.length - 1;
    if (h >= 0) {
      const prev = hunkLast[h];
      if (chO[c] - (chO[prev] + chD[prev]) <= 2 * CONTEXT) {
        hunkLast[h] = c;
        continue;
      }
    }
    hunkFirst.push(c);
    hunkLast.push(c);
  }

  const aParts = a.parts;
  const bParts = b.parts;
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunkFirst.length} deleted=${deleted} inserted=${inserted}\n`];
  const pushLine = (op, parts, endsNl, count, idx) => {
    const line = parts[idx];
    if (idx < count - 1 || endsNl) out.push(op, line, '\n');
    else out.push(op, line, '\n%\n');
  };
  for (let h = 0; h < hunkFirst.length; h++) {
    const first = hunkFirst[h];
    const last = hunkLast[h];
    const oldStart = Math.max(0, chO[first] - CONTEXT);
    const newStart = chP[first] - (chO[first] - oldStart);
    const after = Math.min(CONTEXT, n - (chO[last] + chD[last]));
    const oldEnd = chO[last] + chD[last] + after;
    const newEnd = chP[last] + chI[last] + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let c = first; c <= last; c++) {
      for (; at < chO[c]; at++) pushLine('=', aParts, a.endsNl, n, at);
      for (let i = 0; i < chD[c]; i++) pushLine('-', aParts, a.endsNl, n, chO[c] + i);
      for (let i = 0; i < chI[c]; i++) pushLine('+', bParts, b.endsNl, m, chP[c] + i);
      at = chO[c] + chD[c];
    }
    for (; at < oldEnd; at++) pushLine('=', aParts, a.endsNl, n, at);
  }
  return out.join('');
}
