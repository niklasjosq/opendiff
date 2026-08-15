/**
 * Diff worker.
 *
 * Comparing two long documents takes long enough to freeze a tab, and a frozen
 * tab during a "Comparing…" spinner looks exactly like a crash. Running the
 * diff here keeps the progress bar moving and the window responsive.
 *
 * The protocol is one request, many progress messages, one reply:
 *
 *   → { id, a: Int32Array, b: Int32Array }   interned words, transferred
 *   ← { id, type: 'progress', fraction }
 *   ← { id, type: 'result', ops, hunks, stats }
 *   ← { id, type: 'error', message, stack }
 *
 * Words are interned on the main thread so the arrays can be *transferred*
 * rather than copied: two 100,000-word documents move as 800 KB of buffer with
 * no structured clone of a string array.
 *
 * `app.js` falls back to running `diffWords` inline if this worker cannot be
 * constructed, so nothing here is load-bearing for correctness.
 */

import { diffWords } from './diff.js';

self.addEventListener('message', (event) => {
  const { id, a, b } = event.data || {};
  try {
    const result = diffWords(a, b, {
      onProgress: (fraction) => self.postMessage({ id, type: 'progress', fraction }),
    });
    self.postMessage({ id, type: 'result', ...result });
  } catch (error) {
    self.postMessage({
      id,
      type: 'error',
      message: error && error.message ? error.message : String(error),
      stack: error && error.stack ? error.stack : '',
    });
  }
});
