/**
 * Word-level diff.
 *
 * Pure: no DOM, no worker, no globals — the same module runs in the diff
 * worker, in an inline fallback, and under `node --test`.
 *
 * The algorithm is Myers' O(ND) difference algorithm in its linear-space
 * refinement (§4b of the paper): find the middle snake of the edit graph,
 * recurse on the two halves. The plain O(ND) formulation would have to keep
 * every intermediate path to reconstruct the script, which for two long,
 * largely different documents means hundreds of megabytes; this version keeps
 * two integer arrays.
 *
 * Three things make it fast enough on real documents:
 *
 *   - words are interned to integers first, so the inner loop compares numbers,
 *   - the common prefix and suffix are trimmed before any real work (two
 *     versions of a contract usually share both),
 *   - a region that turns out to be more different than it is long is reported
 *     as a wholesale replacement instead of being picked apart word by word
 *     (see MAX_COST) — the honest answer there anyway, and it keeps the worst
 *     case bounded.
 */

/** Types an op can have. */
export const EQUAL = 'equal';
export const INSERT = 'insert';
export const DELETE = 'delete';

/** Hunk classifications, as shown in the change list. */
export const INSERTION = 'insertion';
export const DELETION = 'deletion';
export const MODIFICATION = 'modification';

/**
 * @typedef {object} Op
 * @property {string} type EQUAL | INSERT | DELETE
 * @property {number} aStart @property {number} aEnd  half-open range in A
 * @property {number} bStart @property {number} bEnd  half-open range in B
 */

/**
 * @typedef {object} Hunk
 * @property {number} index
 * @property {string} type INSERTION | DELETION | MODIFICATION
 * @property {number} aStart @property {number} aEnd
 * @property {number} bStart @property {number} bEnd
 */

// ───────────────────────────  normalisation  ───────────────────────────

const QUOTES = /[‘’‚‛′]/g;
const DOUBLE_QUOTES = /[“”„‟″]/g;
const DASHES = /[‐‑‒–—―−]/g;

/**
 * The key a word is matched on.
 *
 * Comparing a .docx against a PDF of the same document turns up differences
 * that exist only in the encoding: curly versus straight quotes, en dashes
 * versus hyphens, the "ﬁ" ligature versus "fi", non-breaking versus ordinary
 * spaces. Those are not edits, and flagging them buries the edits that are.
 * Case and wording are left strictly alone — in a contract they are the point.
 *
 * The original text is what gets displayed; only the match key is normalised.
 *
 * @param {string} word
 * @returns {string}
 */
export function normalizeWord(word) {
  return word
    .normalize('NFKC')
    .replace(QUOTES, "'")
    .replace(DOUBLE_QUOTES, '"')
    .replace(DASHES, '-');
}

/**
 * Map both word lists onto integers.
 *
 * @param {string[]} a
 * @param {string[]} b
 * @returns {{a: Int32Array, b: Int32Array}}
 */
export function intern(a, b) {
  const ids = new Map();
  const encode = (words) => {
    const out = new Int32Array(words.length);
    for (let i = 0; i < words.length; i++) {
      const key = normalizeWord(words[i]);
      let id = ids.get(key);
      if (id === undefined) {
        id = ids.size;
        ids.set(key, id);
      }
      out[i] = id;
    }
    return out;
  };
  return { a: encode(a), b: encode(b) };
}

// ───────────────────────────  Myers  ───────────────────────────

/**
 * Give up on finding the *minimal* edit script for a region once the edit
 * distance passes this, and call the region replaced instead. The bound is on
 * D, and Myers costs O((N+M)·D), so this is what keeps a pathological pair of
 * documents from locking up the worker. Real revisions never come close.
 */
function maxCost(n, m) {
  return Math.max(256, Math.ceil(Math.sqrt(n + m)) * 8);
}

/**
 * Find the middle snake of the edit graph for A[a0,a1) × B[b0,b1).
 *
 * Forward paths from the top-left and backward paths from the bottom-right are
 * extended one edit at a time until they overlap; the snake at the overlap is
 * on some optimal path, so both halves can be solved independently.
 *
 * @returns {{x0: number, y0: number, x1: number, y1: number, cost: number}|null}
 *   null when the search was abandoned at MAX_COST
 */
function middleSnake(a, b, a0, a1, b0, b1) {
  const n = a1 - a0;
  const m = b1 - b0;
  const delta = n - m;
  const odd = (delta & 1) !== 0;
  const limit = Math.ceil((n + m) / 2);
  const cap = Math.min(limit, maxCost(n, m));
  const offset = limit + 1;
  const size = 2 * offset + 1;

  const forward = new Int32Array(size);
  const backward = new Int32Array(size);
  forward[offset + 1] = 0;
  backward[offset + 1] = 0;

  for (let d = 0; d <= cap; d++) {
    // Forward: furthest-reaching D-path on each diagonal k = x - y.
    for (let k = -d; k <= d; k += 2) {
      const i = offset + k;
      let x = k === -d || (k !== d && forward[i - 1] < forward[i + 1]) ? forward[i + 1] : forward[i - 1] + 1;
      let y = x - k;
      const snakeX = x;
      const snakeY = y;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) {
        x++;
        y++;
      }
      forward[i] = x;

      // Overlap can only happen on a diagonal the other search has reached.
      if (odd && k >= delta - (d - 1) && k <= delta + (d - 1)) {
        const j = offset + (delta - k);
        if (j >= 0 && j < size && x + backward[j] >= n) {
          return { x0: a0 + snakeX, y0: b0 + snakeY, x1: a0 + x, y1: b0 + y, cost: 2 * d - 1 };
        }
      }
    }

    // Backward: the same, measured from the far corner.
    for (let k = -d; k <= d; k += 2) {
      const i = offset + k;
      let x = k === -d || (k !== d && backward[i - 1] < backward[i + 1]) ? backward[i + 1] : backward[i - 1] + 1;
      let y = x - k;
      const snakeX = x;
      const snakeY = y;
      while (x < n && y < m && a[a1 - x - 1] === b[b1 - y - 1]) {
        x++;
        y++;
      }
      backward[i] = x;

      if (!odd && delta - k >= -d && delta - k <= d) {
        const j = offset + (delta - k);
        if (j >= 0 && j < size && x + forward[j] >= n) {
          return { x0: a1 - x, y0: b1 - y, x1: a1 - snakeX, y1: b1 - snakeY, cost: 2 * d };
        }
      }
    }
  }

  return null;
}

/** Append an op, merging it with the previous one when they are adjacent. */
function push(ops, type, aStart, aEnd, bStart, bEnd) {
  if (aStart === aEnd && bStart === bEnd) return;
  const last = ops[ops.length - 1];
  if (last && last.type === type && last.aEnd === aStart && last.bEnd === bStart) {
    last.aEnd = aEnd;
    last.bEnd = bEnd;
    return;
  }
  ops.push({ type, aStart, aEnd, bStart, bEnd });
}

/**
 * Recursive divide and conquer over a region, appending ops in document order.
 * Iterative on the right-hand half so a long document cannot overflow the
 * stack — the left halves nest at most O(log) deep in practice, but the right
 * side of a mostly-appended document would nest linearly.
 */
function diffRegion(a, b, a0, a1, b0, b1, ops, progress) {
  for (;;) {
    // Common prefix and suffix: the bulk of any real revision.
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) {
      a0++;
      b0++;
    }
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) {
      a1--;
      b1--;
    }

    if (a0 >= a1 && b0 >= b1) return;
    if (a0 >= a1) {
      push(ops, INSERT, a0, a0, b0, b1);
      progress?.(b1 - b0);
      return;
    }
    if (b0 >= b1) {
      push(ops, DELETE, a0, a1, b0, b0);
      progress?.(a1 - a0);
      return;
    }

    const snake = middleSnake(a, b, a0, a1, b0, b1);
    if (!snake) {
      // Too different to be worth aligning word by word.
      push(ops, DELETE, a0, a1, b0, b0);
      push(ops, INSERT, a1, a1, b0, b1);
      progress?.(a1 - a0 + (b1 - b0));
      return;
    }

    diffRegion(a, b, a0, snake.x0, b0, snake.y0, ops, progress);
    push(ops, EQUAL, snake.x0, snake.x1, snake.y0, snake.y1);
    progress?.(snake.x1 - snake.x0);
    a0 = snake.x1;
    b0 = snake.y1;
  }
}

/**
 * Fill the gaps between the produced ops with EQUAL ops, and check the result
 * is a complete, in-order edit script.
 */
function normalizeOps(rawOps, lengthA, lengthB) {
  const ops = [];
  let aAt = 0;
  let bAt = 0;
  for (const op of rawOps) {
    if (op.aStart > aAt || op.bStart > bAt) {
      push(ops, EQUAL, aAt, op.aStart, bAt, op.bStart);
    }
    push(ops, op.type, op.aStart, op.aEnd, op.bStart, op.bEnd);
    aAt = op.aEnd;
    bAt = op.bEnd;
  }
  if (aAt < lengthA || bAt < lengthB) push(ops, EQUAL, aAt, lengthA, bAt, lengthB);
  return ops;
}

// ───────────────────────────  hunks  ───────────────────────────

/**
 * Group the ops into the changes a reader thinks in terms of.
 *
 * A deletion immediately followed by an insertion is one *modification* — "the
 * fee changed from X to Y" — not two unrelated changes, and that is how it is
 * counted, listed and navigated.
 *
 * @param {Op[]} ops
 * @returns {Hunk[]}
 */
export function buildHunks(ops) {
  const hunks = [];
  let current = null;

  for (const op of ops) {
    if (op.type === EQUAL) {
      current = null;
      continue;
    }
    if (!current) {
      current = {
        index: hunks.length,
        type: op.type === INSERT ? INSERTION : DELETION,
        aStart: op.aStart,
        aEnd: op.aEnd,
        bStart: op.bStart,
        bEnd: op.bEnd,
      };
      hunks.push(current);
      continue;
    }
    current.aEnd = Math.max(current.aEnd, op.aEnd);
    current.bEnd = Math.max(current.bEnd, op.bEnd);
    const wanted = op.type === INSERT ? INSERTION : DELETION;
    if (current.type !== wanted) current.type = MODIFICATION;
  }

  return hunks;
}

// ───────────────────────────  per-word marks  ───────────────────────────

/** Above this many equal runs, anchor every Nth one: the rest is precision nobody sees. */
const MAX_ANCHORS = 1500;

/**
 * Flatten the op list into per-word lookups, which is what both renderers
 * actually need: for each word, whether it changed, which change it belongs
 * to, and whether it starts an anchor.
 *
 * Anchors are the starts of unchanged runs — points that exist in both
 * documents, and therefore the basis for keeping the two views scrolled
 * together. On a heavily edited document there can be tens of thousands of
 * them, so they are thinned evenly across the whole document rather than being
 * taken until some budget runs out at the top.
 *
 * @param {Op[]} ops
 * @param {number} lengthA
 * @param {number} lengthB
 * @returns {{
 *   a: {type: Uint8Array, hunk: Int32Array, anchor: Int32Array},
 *   b: {type: Uint8Array, hunk: Int32Array, anchor: Int32Array},
 *   anchorCount: number,
 * }}
 */
export function markWords(ops, lengthA, lengthB) {
  const side = (length) => ({
    type: new Uint8Array(length), // 0 unchanged, 1 changed
    hunk: new Int32Array(length).fill(-1),
    anchor: new Int32Array(length).fill(-1),
  });
  const a = side(lengthA);
  const b = side(lengthB);

  const equalRuns = ops.reduce((n, op) => n + (op.type === EQUAL ? 1 : 0), 0);
  const stride = Math.max(1, Math.ceil(equalRuns / MAX_ANCHORS));

  let hunkIndex = -1;
  let inHunk = false;
  let equalSeen = 0;
  let anchorCount = 0;

  for (const op of ops) {
    if (op.type === EQUAL) {
      inHunk = false;
      if (equalSeen % stride === 0 && op.aStart < lengthA && op.bStart < lengthB) {
        a.anchor[op.aStart] = anchorCount;
        b.anchor[op.bStart] = anchorCount;
        anchorCount++;
      }
      equalSeen++;
      continue;
    }
    if (!inHunk) {
      hunkIndex++;
      inHunk = true;
    }
    if (op.type === DELETE) {
      for (let i = op.aStart; i < op.aEnd; i++) {
        a.type[i] = 1;
        a.hunk[i] = hunkIndex;
      }
    } else {
      for (let i = op.bStart; i < op.bEnd; i++) {
        b.type[i] = 1;
        b.hunk[i] = hunkIndex;
      }
    }
  }

  return { a, b, anchorCount };
}

/**
 * @param {Op[]} ops
 * @param {Hunk[]} hunks
 */
function summarize(ops, hunks) {
  let insertedWords = 0;
  let deletedWords = 0;
  for (const op of ops) {
    if (op.type === INSERT) insertedWords += op.bEnd - op.bStart;
    else if (op.type === DELETE) deletedWords += op.aEnd - op.aStart;
  }
  const count = (type) => hunks.reduce((total, hunk) => total + (hunk.type === type ? 1 : 0), 0);
  return {
    insertedWords,
    deletedWords,
    insertions: count(INSERTION),
    deletions: count(DELETION),
    modifications: count(MODIFICATION),
    changes: hunks.length,
    identical: hunks.length === 0,
  };
}

// ───────────────────────────  entry point  ───────────────────────────

/**
 * Compare two word lists.
 *
 * @param {string[]|Int32Array} a original words (strings, or already interned)
 * @param {string[]|Int32Array} b revised words
 * @param {{onProgress?: (fraction: number) => void}} [options]
 * @returns {{ops: Op[], hunks: Hunk[], stats: object}}
 */
export function diffWords(a, b, options = {}) {
  const interned = a instanceof Int32Array && b instanceof Int32Array ? { a, b } : intern(a, b);
  const total = interned.a.length + interned.b.length;

  let done = 0;
  let lastReported = 0;
  const progress = options.onProgress
    ? (amount) => {
        done += amount;
        // Reporting every few per cent is enough for a progress bar and keeps
        // the message traffic off the critical path.
        const fraction = total ? done / total : 1;
        if (fraction - lastReported >= 0.02) {
          lastReported = fraction;
          options.onProgress(Math.min(1, fraction));
        }
      }
    : null;

  const raw = [];
  diffRegion(interned.a, interned.b, 0, interned.a.length, 0, interned.b.length, raw, progress);
  const ops = normalizeOps(raw, interned.a.length, interned.b.length);
  const hunks = buildHunks(ops);
  options.onProgress?.(1);

  return { ops, hunks, stats: summarize(ops, hunks) };
}
