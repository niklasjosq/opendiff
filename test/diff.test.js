import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DELETE,
  DELETION,
  EQUAL,
  INSERT,
  INSERTION,
  MODIFICATION,
  buildHunks,
  diffWords,
  intern,
  normalizeWord,
} from '../src/diff.js';

const words = (sentence) => (sentence ? sentence.split(' ') : []);

/**
 * Apply an edit script to A and return what it produces. If this does not come
 * back equal to B, the script is wrong no matter how few edits it has.
 */
function applyOps(ops, a, b) {
  const out = [];
  for (const op of ops) {
    if (op.type === EQUAL) out.push(...a.slice(op.aStart, op.aEnd));
    else if (op.type === INSERT) out.push(...b.slice(op.bStart, op.bEnd));
  }
  return out;
}

/** Assert the ops tile both sequences exactly once, in order. */
function assertWellFormed(ops, a, b) {
  let aAt = 0;
  let bAt = 0;
  for (const op of ops) {
    assert.equal(op.aStart, aAt, 'ops must be contiguous in A');
    assert.equal(op.bStart, bAt, 'ops must be contiguous in B');
    assert.ok(op.aEnd >= op.aStart && op.bEnd >= op.bStart, 'ranges must not run backwards');
    if (op.type === EQUAL) {
      assert.equal(op.aEnd - op.aStart, op.bEnd - op.bStart, 'an equal op covers the same count on both sides');
      assert.deepEqual(a.slice(op.aStart, op.aEnd), b.slice(op.bStart, op.bEnd), 'equal ops must be equal');
    }
    if (op.type === INSERT) assert.equal(op.aEnd, op.aStart);
    if (op.type === DELETE) assert.equal(op.bEnd, op.bStart);
    aAt = op.aEnd;
    bAt = op.bEnd;
  }
  assert.equal(aAt, a.length, 'the script must cover all of A');
  assert.equal(bAt, b.length, 'the script must cover all of B');
  assert.deepEqual(applyOps(ops, a, b), b, 'applying the script to A must produce B');
}

/** Optimal edit distance by dynamic programming — the reference to beat. */
function optimalEditDistance(a, b) {
  const rows = a.length + 1;
  const cols = b.length + 1;
  let previous = new Int32Array(cols);
  let current = new Int32Array(cols);
  for (let j = 0; j < cols; j++) previous[j] = j;
  for (let i = 1; i < rows; i++) {
    current[0] = i;
    for (let j = 1; j < cols; j++) {
      current[j] = a[i - 1] === b[j - 1]
        ? previous[j - 1]
        : Math.min(previous[j], current[j - 1]) + 1;
    }
    [previous, current] = [current, previous];
  }
  return previous[cols - 1];
}

const editCount = (ops) =>
  ops.reduce(
    (total, op) => total + (op.type === EQUAL ? 0 : op.aEnd - op.aStart + (op.bEnd - op.bStart)),
    0,
  );

// ───────────────────────────  basics  ───────────────────────────

test('two empty documents are identical', () => {
  const { ops, hunks, stats } = diffWords([], []);
  assert.deepEqual(ops, []);
  assert.deepEqual(hunks, []);
  assert.equal(stats.identical, true);
  assert.equal(stats.changes, 0);
});

test('identical documents produce a single equal op', () => {
  const a = words('The party of the first part shall indemnify the second party');
  const { ops, hunks, stats } = diffWords(a, a.slice());
  assert.equal(ops.length, 1);
  assert.equal(ops[0].type, EQUAL);
  assert.equal(stats.identical, true);
  assertWellFormed(ops, a, a);
});

test('an empty original is a pure insertion', () => {
  const b = words('a wholly new clause');
  const { ops, hunks, stats } = diffWords([], b);
  assert.deepEqual(ops.map((op) => op.type), [INSERT]);
  assert.deepEqual(hunks.map((h) => h.type), [INSERTION]);
  assert.equal(stats.insertedWords, 4);
  assertWellFormed(ops, [], b);
});

test('an empty revision is a pure deletion', () => {
  const a = words('the clause that went away');
  const { ops, hunks, stats } = diffWords(a, []);
  assert.deepEqual(ops.map((op) => op.type), [DELETE]);
  assert.deepEqual(hunks.map((h) => h.type), [DELETION]);
  assert.equal(stats.deletedWords, 5);
  assertWellFormed(ops, a, []);
});

test('documents with nothing in common replace one another', () => {
  const a = words('alpha beta gamma');
  const b = words('delta epsilon zeta');
  const { ops, stats } = diffWords(a, b);
  assertWellFormed(ops, a, b);
  assert.equal(stats.deletedWords, 3);
  assert.equal(stats.insertedWords, 3);
  assert.equal(stats.modifications, 1, 'a wholesale replacement is one modification');
});

// ───────────────────────────  realistic edits  ───────────────────────────

test('a changed amount is one modification, not a rewritten clause', () => {
  const a = words('The Client shall pay a fee of EUR 4,500 per month');
  const b = words('The Client shall pay a fee of EUR 5,200 per month');
  const { ops, hunks, stats } = diffWords(a, b);
  assertWellFormed(ops, a, b);
  assert.equal(hunks.length, 1);
  assert.equal(hunks[0].type, MODIFICATION);
  assert.equal(stats.deletedWords, 1);
  assert.equal(stats.insertedWords, 1);
  assert.deepEqual(a.slice(hunks[0].aStart, hunks[0].aEnd), ['4,500']);
  assert.deepEqual(b.slice(hunks[0].bStart, hunks[0].bEnd), ['5,200']);
});

test('inserted words in the middle of a sentence are an insertion', () => {
  const a = words('terminate this Agreement for material breach');
  const b = words('terminate this Agreement immediately for material breach');
  const { ops, hunks } = diffWords(a, b);
  assertWellFormed(ops, a, b);
  assert.deepEqual(hunks.map((h) => h.type), [INSERTION]);
  assert.deepEqual(b.slice(hunks[0].bStart, hunks[0].bEnd), ['immediately']);
});

test('separate edits stay separate changes', () => {
  const a = words('one two three four five six seven eight nine ten');
  const b = words('one CHANGED three four five six seven eight ALSO ten');
  const { ops, hunks } = diffWords(a, b);
  assertWellFormed(ops, a, b);
  assert.equal(hunks.length, 2);
  assert.deepEqual(hunks.map((h) => h.type), [MODIFICATION, MODIFICATION]);
});

test('adjacent deletions and insertions merge into one hunk', () => {
  // A deletion running straight into an insertion is one change to a reader.
  const a = words('the fee is ten euro per month');
  const b = words('the fee is twenty euro per month');
  const { hunks } = diffWords(a, b);
  assert.equal(hunks.length, 1);
  assert.equal(hunks[0].type, MODIFICATION);
});

test('an edit separated by a single equal word is two hunks', () => {
  const a = words('alpha X beta');
  const b = words('gamma X delta');
  const { hunks } = diffWords(a, b);
  assert.equal(hunks.length, 2, 'no tolerance for equal gaps: one shared word splits the change');
});

test('hunks are indexed in document order', () => {
  const a = words('a b c d e f g h');
  const b = words('a X c d Y f g Z');
  const { hunks } = diffWords(a, b);
  assert.deepEqual(hunks.map((h) => h.index), [0, 1, 2]);
  for (let i = 1; i < hunks.length; i++) {
    assert.ok(hunks[i].aStart >= hunks[i - 1].aEnd, 'hunks must not overlap');
  }
});

test('a moved clause reads as a deletion and an insertion', () => {
  // Myers has no notion of a move, and neither does a redline: the clause is
  // gone from one place and new in another.
  const a = words('clause one clause two clause three');
  const b = words('clause three clause one clause two');
  const { ops, hunks } = diffWords(a, b);
  assertWellFormed(ops, a, b);
  assert.ok(hunks.length >= 1);
});

// ───────────────────────────  normalisation  ───────────────────────────

test('typographic variants are not changes', () => {
  assert.equal(normalizeWord('“quoted”'), '"quoted"');
  assert.equal(normalizeWord('don’t'), "don't");
  assert.equal(normalizeWord('1–2'), '1-2');
  assert.equal(normalizeWord('ﬁnal'), 'final');

  const { stats } = diffWords(['“Agreement”', 'don’t', 'ﬁne'], ['"Agreement"', "don't", 'fine']);
  assert.equal(stats.identical, true);
});

test('case and wording are never normalised away', () => {
  assert.notEqual(normalizeWord('Agreement'), normalizeWord('agreement'));
  assert.equal(diffWords(['Agreement'], ['agreement']).stats.identical, false);
});

test('interning maps equal words to equal ids across both sides', () => {
  const { a, b } = intern(['fee', 'per', 'fee'], ['fee', 'month']);
  assert.equal(a[0], a[2]);
  assert.equal(a[0], b[0]);
  assert.notEqual(a[1], b[1]);
  assert.ok(a instanceof Int32Array && b instanceof Int32Array);
});

test('accepts pre-interned input', () => {
  const { a, b } = intern(words('one two three'), words('one four three'));
  const { hunks } = diffWords(a, b);
  assert.deepEqual(hunks.map((h) => h.type), [MODIFICATION]);
});

// ───────────────────────────  hunks in isolation  ───────────────────────────

test('buildHunks classifies each run of changes', () => {
  const hunks = buildHunks([
    { type: EQUAL, aStart: 0, aEnd: 2, bStart: 0, bEnd: 2 },
    { type: DELETE, aStart: 2, aEnd: 4, bStart: 2, bEnd: 2 },
    { type: EQUAL, aStart: 4, aEnd: 5, bStart: 2, bEnd: 3 },
    { type: INSERT, aStart: 5, aEnd: 5, bStart: 3, bEnd: 6 },
    { type: EQUAL, aStart: 5, aEnd: 6, bStart: 6, bEnd: 7 },
    { type: DELETE, aStart: 6, aEnd: 7, bStart: 7, bEnd: 7 },
    { type: INSERT, aStart: 7, aEnd: 7, bStart: 7, bEnd: 9 },
  ]);
  assert.deepEqual(hunks.map((h) => h.type), [DELETION, INSERTION, MODIFICATION]);
  assert.deepEqual(hunks[2], { index: 2, type: MODIFICATION, aStart: 6, aEnd: 7, bStart: 7, bEnd: 9 });
});

// ───────────────────────────  progress  ───────────────────────────

test('reports progress that only ever moves forward and ends at 1', () => {
  const a = Array.from({ length: 4000 }, (unused, i) => `word${i}`);
  const b = a.map((word, i) => (i % 50 === 0 ? `${word}-changed` : word));
  const seen = [];
  diffWords(a, b, { onProgress: (f) => seen.push(f) });
  assert.ok(seen.length > 1, 'progress should be reported more than once');
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] >= seen[i - 1], 'progress must not go backwards');
  assert.equal(seen.at(-1), 1);
  assert.ok(seen.every((f) => f >= 0 && f <= 1));
});

// ───────────────────────────  scale  ───────────────────────────

test('handles a long document with scattered edits quickly', () => {
  const a = Array.from({ length: 60000 }, (unused, i) => `w${i % 5000}`);
  const b = a.slice();
  for (let i = 500; i < b.length; i += 5000) b[i] = 'CHANGED';
  const started = Date.now();
  const { ops, stats } = diffWords(a, b);
  const elapsed = Date.now() - started;
  assert.equal(stats.changes, 12);
  assert.ok(elapsed < 4000, `took ${elapsed}ms`);
  assert.equal(ops.reduce((n, op) => n + (op.type === EQUAL ? op.aEnd - op.aStart : 0), 0), a.length - 12);
});

test('gives up gracefully on two documents that share nothing', () => {
  // Worst case for Myers: maximal edit distance. The cost bound must turn this
  // into a wholesale replacement instead of an unbounded search.
  const a = Array.from({ length: 20000 }, (unused, i) => `a${i}`);
  const b = Array.from({ length: 20000 }, (unused, i) => `b${i}`);
  const started = Date.now();
  const { ops, stats } = diffWords(a, b);
  const elapsed = Date.now() - started;
  assertWellFormed(ops, a, b);
  assert.equal(stats.identical, false);
  assert.ok(elapsed < 4000, `took ${elapsed}ms`);
});

// ───────────────────────────  fuzz  ───────────────────────────

/** Deterministic PRNG (mulberry32) — a failing seed can be replayed exactly. */
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('fuzz: the script is always valid and always minimal', () => {
  // A small alphabet makes accidental matches — and therefore hard alignment
  // choices — common, which is where an off-by-one in the middle snake shows.
  const alphabet = 'abcde'.split('');
  for (let seed = 1; seed <= 400; seed++) {
    const random = prng(seed);
    const make = () =>
      Array.from({ length: Math.floor(random() * 14) }, () => alphabet[Math.floor(random() * alphabet.length)]);
    const a = make();
    const b = make();

    const { ops } = diffWords(a, b);
    assertWellFormed(ops, a, b);
    assert.equal(
      editCount(ops),
      optimalEditDistance(a, b),
      `seed ${seed}: not minimal for ${JSON.stringify(a)} → ${JSON.stringify(b)}`,
    );
  }
});

test('fuzz: realistic revisions of a longer document stay minimal', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const random = prng(seed * 7919);
    const a = Array.from({ length: 200 + Math.floor(random() * 200) }, (unused, i) => `w${i % 90}`);
    const b = [];
    for (const word of a) {
      const roll = random();
      if (roll < 0.04) continue; // delete
      if (roll < 0.08) b.push('inserted'); // insert before
      b.push(roll < 0.12 ? 'replaced' : word);
    }
    const { ops } = diffWords(a, b);
    assertWellFormed(ops, a, b);
    assert.equal(editCount(ops), optimalEditDistance(a, b), `seed ${seed}: not minimal`);
  }
});
