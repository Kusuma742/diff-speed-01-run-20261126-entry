// diff-speed: a fast drop-in for makefun-diff 1.0.0.
//
// The same patch, faster. Three ideas carry the speed:
//
// 1. Lines are interned once. Each text is cut after every '\n' (a last line
//    with no '\n' is a line too) and every distinct line string gets one
//    integer id from a shared map, so every later comparison is one integer
//    compare instead of a string compare, and newline presence is a property
//    of the id, looked up once.
// 2. The Myers search runs over Int32Array V-vectors, one snapshot per edit
//    distance, with no path object per cell. V[d][k] holds the furthest old
//    position reached (plus one; zero means no path), and the edit script is
//    recovered by backtracking the snapshots, mirroring the forward choice
//    (deletion wins ties) at each step.
// 3. The patch is assembled with a single join: op and line are pushed as
//    separate pieces, so no per-line string is ever built.
//
// The rule itself is makefun-diff's: common line prefix, then common suffix,
// then Myers's greedy search between them (furthest-reaching path per
// diagonal, deletion preferred on ties, no move past either end, no
// edge-diagonal pruning, every equal-lines run followed as far as it goes,
// first path to reach both ends wins), then hunks of up to 3 kept lines
// around each change run, runs at most 6 kept lines apart sharing a hunk.

const KEEP = 0;
const DEL = 1;
const INS = 2;

/** Kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** A text's line ids: cut after every '\n', interning each line string. */
function tokenize(text, map, lines, bare) {
  const ids = [];
  const n = text.length;
  let start = 0;
  while (start < n) {
    const nl = text.indexOf('\n', start);
    const end = nl === -1 ? n : nl + 1;
    const s = text.slice(start, end);
    let id = map.get(s);
    if (id === undefined) {
      id = lines.length;
      map.set(s, id);
      lines.push(s);
      bare.push(s.charCodeAt(s.length - 1) === 10 ? 0 : 1);
    }
    ids.push(id);
    start = end;
  }
  return Int32Array.from(ids);
}

/**
 * The edit script of id array a into id array b as [kind, count] runs in
 * order (KEEP / DEL / INS), by makefun-diff's Myers rule.
 */
function diffOps(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0) return m === 0 ? [] : [[INS, m]];
  if (m === 0) return [[DEL, n]];

  // V snapshots: hist[d] is Int32Array(2d + 5), diagonal k at index k + d + 2,
  // holding the furthest old position reached plus one (0 = no path). Two pad
  // slots on each side always read as no path, so the search loop needs no
  // bounds checks at the edges, and the diagonal index runs alongside k.
  const hist = [];
  // d = 0: the equal-lines run from the start on diagonal 0.
  let x = 0;
  const lim0 = n < m ? n : m;
  while (x < lim0 && a[x] === b[x]) x++;
  const v0 = new Int32Array(5);
  v0[2] = x + 1;
  hist[0] = v0;
  if (x >= n && x >= m) return [[KEEP, x]];

  let D = -1;
  let kEnd = 0;
  for (let d = 1; d <= n + m; d++) {
    const vd = new Int32Array(2 * d + 5);
    const vp = hist[d - 1];
    let done = false;
    // k runs -d..d in steps of 2; j = k + d + 2 is vd's index, so the
    // deletion source (diagonal k - 1) sits at vp[j - 2] and the insertion
    // source (diagonal k + 1) at vp[j]. u and v hold the stored values
    // (old position plus one; 0 = no path), so the deletion's reach is u
    // itself and the insertion's is v - 1. The insertion source of one
    // cell is the deletion source of the next, so u is carried over.
    let u = vp[0];
    for (let k = -d, j = 2; k <= d; k += 2, j += 2) {
      const v = vp[j];
      const canDel = u !== 0 && u <= n;
      const canIns = v !== 0 && v - k - 2 < m;
      if (!canDel && !canIns) {
        u = v;
        continue;
      }
      // Furthest into the old text; the deletion when both reach one point.
      const xs = (canDel ? u : -2) >= (canIns ? v - 1 : -2) ? u : v - 1;
      // The run of equal lines from (xs, xs - k): it stops at whichever
      // text ends first, so one limit covers both bounds.
      const lim = n < m + k ? n : m + k;
      let xe = xs;
      while (xe < lim && a[xe] === b[xe - k]) xe++;
      vd[j] = xe + 1;
      u = v;
      if (xe >= n && xe - k >= m) {
        D = d;
        kEnd = k;
        done = true;
        break;
      }
    }
    hist[d] = vd;
    if (done) break;
  }

  // Backtrack from (n, m): at each d the snapshot of d - 1 names the edit
  // the forward search took, and the lines between its landing point and
  // the current point are the equal-lines run it followed.
  const rev = [];
  let rk = -1;
  let rc = 0;
  const pushR = (kind, count) => {
    if (count <= 0) return;
    if (kind === rk) rc += count;
    else {
      if (rk >= 0) rev.push([rk, rc]);
      rk = kind;
      rc = count;
    }
  };
  let cx = n;
  let ck = kEnd;
  for (let d = D; d >= 1; d--) {
    const vp = hist[d - 1];
    const u = vp[ck + d];
    const v = vp[ck + d + 2];
    const canDel = u !== 0 && u <= n;
    const canIns = v !== 0 && v - ck - 2 < m;
    let px;
    let isDel;
    if ((canDel ? u : -2) >= (canIns ? v - 1 : -2)) {
      px = u - 1;
      isDel = true;
    } else {
      px = v - 1;
      isDel = false;
    }
    pushR(KEEP, cx - (isDel ? px + 1 : px));
    pushR(isDel ? DEL : INS, 1);
    cx = px;
    ck = isDel ? ck - 1 : ck + 1;
  }
  pushR(KEEP, cx);
  if (rk >= 0) rev.push([rk, rc]);
  rev.reverse();
  return rev;
}

/** make.fun's own patch of two texts, as one string. */
function diffPatch(oldText, newText) {
  const map = new Map();
  const lines = [];
  const bare = [];
  const a = tokenize(oldText, map, lines, bare);
  const b = tokenize(newText, map, lines, bare);
  const n = a.length;
  const m = b.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const ops = diffOps(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix));

  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line p.
  const changes = [];
  let o = prefix;
  let p = prefix;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < ops.length; i++) {
    const kind = ops[i][0];
    const count = ops[i][1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes.length ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DEL) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks.length ? hunks[hunks.length - 1] : undefined;
    const prev = h ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  const emit = (op, id) => {
    out.push(op, lines[id]);
    if (bare[id]) out.push('\n%\n');
  };
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) emit('=', a[at]);
      for (let j = 0; j < c.dels; j++) emit('-', a[c.o + j]);
      for (let j = 0; j < c.ins; j++) emit('+', b[c.p + j]);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) emit('=', a[at]);
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  return diffPatch(input.old, input.new);
}
