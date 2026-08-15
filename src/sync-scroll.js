/**
 * Anchor-based synchronised scrolling, shared by both view modes.
 *
 * Every run of unchanged text is an *anchor*: a point that exists in both
 * documents, and whose vertical position is therefore known on both sides.
 * Scrolling one column means finding which two anchors the viewport sits
 * between and putting the other column at the same fraction between the
 * matching pair.
 *
 * The obvious alternative — scroll both columns to the same percentage — drifts
 * badly as soon as one document is longer than the other, which is exactly what
 * a revision makes it. Interpolating between anchors keeps the same clause
 * visible on both sides from top to bottom.
 *
 * How anchor positions are *found* differs by mode (flow measures the DOM,
 * layout computes them from page geometry), so the caller supplies that;
 * everything below is mode-independent.
 */

/**
 * @typedef {object} SyncColumn
 * @property {'a'|'b'} side
 * @property {HTMLElement} scroller the element that actually scrolls
 */

/**
 * @param {SyncColumn} columnA
 * @param {SyncColumn} columnB
 * @param {() => {a: ArrayLike<number>, b: ArrayLike<number>}} measureAnchors
 *   offsets, in scroll pixels, of the same anchors in each column
 * @returns {{
 *   invalidate: () => void,
 *   scrollColumn: (column: SyncColumn, top: number, behavior?: string) => void,
 *   project: (from: 'a'|'b', to: 'a'|'b', top: number) => number,
 *   destroy: () => void,
 * }}
 */
export function createSyncScroll(columnA, columnB, measureAnchors) {
  /** @type {{a: Float64Array, b: Float64Array}|null} */
  let table = null;

  /**
   * Moving one column scrolls the other, which fires *its* scroll event, which
   * would scroll the first one back. A short lock breaks the loop.
   *
   * It is held by time rather than by counting echoes: an assignment that
   * happens to land on the value the column already had fires no event at all,
   * and a counter would then stay stuck above zero, silently killing
   * synchronisation for the rest of the session.
   */
  let locked = false;
  let lockTimer = 0;
  const hold = (ms) => {
    locked = true;
    clearTimeout(lockTimer);
    lockTimer = setTimeout(() => {
      locked = false;
    }, ms);
  };
  /** The scroll settled, or the user took over — either way, stop ignoring events. */
  const release = () => {
    locked = false;
    clearTimeout(lockTimer);
  };

  /** Anchor offsets plus a sentinel at each end, forced non-decreasing. */
  const build = () => {
    const raw = measureAnchors();
    const positions = {};
    for (const column of [columnA, columnB]) {
      const source = raw[column.side] || [];
      const list = new Float64Array(source.length + 2);
      list[0] = 0;
      for (let i = 0; i < source.length; i++) list[i + 1] = source[i];
      list[list.length - 1] = Math.max(0, column.scroller.scrollHeight - column.scroller.clientHeight);
      // The search below assumes the anchors are in order; an anchor inside a
      // collapsed element, or one measured before layout settled, would not be.
      for (let i = 1; i < list.length; i++) list[i] = Math.max(list[i], list[i - 1]);
      positions[column.side] = list;
    }
    table = positions;
  };

  /** Map a scroll position on one column to the matching position on the other. */
  const project = (from, to, value) => {
    if (!table) build();
    const source = table[from];
    const target = table[to];
    if (source.length < 2) return value;

    let low = 0;
    let high = source.length - 1;
    while (high - low > 1) {
      const mid = (low + high) >> 1;
      if (source[mid] <= value) low = mid;
      else high = mid;
    }
    const span = source[high] - source[low];
    const fraction = span > 0 ? (value - source[low]) / span : 0;
    return target[low] + (target[high] - target[low]) * fraction;
  };

  const onScroll = (from, to) => () => {
    if (locked) return;
    const value = project(from.side, to.side, from.scroller.scrollTop);
    if (Math.abs(to.scroller.scrollTop - value) < 1) return;
    hold(60);
    to.scroller.scrollTop = value;
  };

  const handlers = [
    [columnA, onScroll(columnA, columnB)],
    [columnB, onScroll(columnB, columnA)],
  ];
  for (const [column, handler] of handlers) {
    column.scroller.addEventListener('scroll', handler, { passive: true });
  }

  // `scrollend` ends the lock as soon as a jump has actually finished, and a
  // wheel or touch means the user has taken over mid-animation; without these
  // the lock would ignore real scrolling for the rest of its timeout.
  const releaseEvents = ['scrollend', 'wheel', 'touchstart', 'pointerdown'];
  for (const column of [columnA, columnB]) {
    for (const type of releaseEvents) {
      column.scroller.addEventListener(type, release, { passive: true });
    }
  }

  return {
    project,
    invalidate() {
      table = null;
    },
    scrollColumn(column, top, behavior = 'smooth') {
      const other = column === columnA ? columnB : columnA;
      const otherTop = project(column.side, other.side, top);
      // A smooth scroll emits events until it settles; hold the lock for the
      // whole animation rather than for a single frame.
      hold(behavior === 'smooth' ? 700 : 60);
      column.scroller.scrollTo({ top, behavior });
      other.scroller.scrollTo({ top: otherTop, behavior });
    },
    destroy() {
      clearTimeout(lockTimer);
      for (const [column, handler] of handlers) {
        column.scroller.removeEventListener('scroll', handler);
        for (const type of releaseEvents) column.scroller.removeEventListener(type, release);
      }
    },
  };
}
