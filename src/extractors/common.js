/**
 * Shared extractor plumbing: the word stream every extractor produces, the
 * tokeniser that fills it, and the tiny DOM subset the XML extractors are
 * allowed to use.
 *
 * ## The DOM subset
 *
 * Node has no `DOMParser`, so `docx.js` and `odt.js` never construct one:
 * they take an already-parsed document and touch only these members —
 *
 *   node.nodeType            1 = element, 3 = text, 4 = CDATA
 *   node.localName           element name without its namespace prefix
 *   node.namespaceURI        the URI its prefix is bound to, or null
 *   node.childNodes          array-like, `.length` + index access
 *   node.nodeValue           text content of a text/CDATA node
 *   element.attributes       array-like of { localName, value }
 *   document.documentElement
 *
 * — which the browser's `DOMParser` provides and `test/helpers/xml.js`
 * reimplements in about a hundred lines.
 *
 * ## Why the namespace matters
 *
 * The prefix is up to the file: `w:body` and `decoy:body` have the same local
 * name and differ only in the URI their prefixes are bound to. A document can
 * therefore carry a decoy body, in a namespace of the attacker's choosing,
 * that a word processor is obliged to ignore — and if we matched on local name
 * alone we would compare the decoy while the reader sees the real thing. So
 * elements are matched on (namespace, local name) and never on local name
 * alone. Attributes are still looked up by local name; nothing security-
 * relevant is decided from an attribute.
 */

export const ELEMENT_NODE = 1;
export const TEXT_NODE = 3;
export const CDATA_NODE = 4;

/** @param {object} node @returns {object[]} */
export function children(node) {
  const list = node && node.childNodes;
  if (!list) return [];
  const out = [];
  for (let i = 0; i < list.length; i++) out.push(list[i]);
  return out;
}

/**
 * Attribute lookup by local name, ignoring the namespace prefix.
 * @param {object} element
 * @param {string} localName
 * @returns {string|null}
 */
export function attr(element, localName) {
  const list = element && element.attributes;
  if (!list) return null;
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const name = item.localName || String(item.name || '').split(':').pop();
    if (name === localName) return item.value;
  }
  return null;
}

/** @param {object} node @returns {string} '' for anything that is not an element */
export function tag(node) {
  return node && node.nodeType === ELEMENT_NODE
    ? node.localName || String(node.nodeName || '').split(':').pop()
    : '';
}

/** @param {object} node @returns {string} text of a text/CDATA node, else '' */
export function textOf(node) {
  return node && (node.nodeType === TEXT_NODE || node.nodeType === CDATA_NODE)
    ? node.nodeValue || ''
    : '';
}

/**
 * Is this element in one of the given namespaces?
 * @param {object} node
 * @param {Set<string>} namespaces
 */
export function inNamespace(node, namespaces) {
  return node && node.nodeType === ELEMENT_NODE && namespaces.has(node.namespaceURI);
}

/**
 * The local name of an element, but only if it is in one of the given
 * namespaces — otherwise ''. This is the safe replacement for `tag()` when the
 * name decides what happens to the content.
 *
 * @param {object} node
 * @param {Set<string>} namespaces
 * @returns {string}
 */
export function nameIn(node, namespaces) {
  return inNamespace(node, namespaces) ? node.localName : '';
}

/**
 * Direct child with this namespace and local name.
 *
 * Direct, not descendant: the formats say exactly where the body lives, and
 * searching for it anywhere in the tree is what lets a decoy win.
 *
 * @param {object} node
 * @param {Set<string>} namespaces
 * @param {string} localName
 */
export function childByName(node, namespaces, localName) {
  for (const child of children(node)) {
    if (nameIn(child, namespaces) === localName) return child;
  }
  return null;
}

/**
 * First descendant with this namespace and local name (depth first). Used
 * where the format genuinely allows the element to be nested at any depth.
 *
 * @param {object} node
 * @param {Set<string>} namespaces
 * @param {string} localName
 */
export function findDescendant(node, namespaces, localName) {
  for (const child of children(node)) {
    if (nameIn(child, namespaces) === localName) return child;
    const found = findDescendant(child, namespaces, localName);
    if (found) return found;
  }
  return null;
}

/**
 * Every descendant with this namespace and local name, not recursing into a
 * match (a text box inside a text box belongs to the outer one's walk).
 *
 * @param {object} node
 * @param {Set<string>} namespaces
 * @param {string} localName
 * @param {object[]} [out]
 */
export function collectDescendants(node, namespaces, localName, out = []) {
  for (const child of children(node)) {
    if (nameIn(child, namespaces) === localName) out.push(child);
    else collectDescendants(child, namespaces, localName, out);
  }
  return out;
}

/**
 * Does this subtree contain any non-whitespace text?
 *
 * Used before discarding markup we do not understand: dropping an empty
 * wrapper is housekeeping, dropping one with words in it is a hole in the
 * comparison and the user needs to be told.
 *
 * @param {object} node
 * @returns {boolean}
 */
export function hasText(node) {
  for (const child of children(node)) {
    if (textOf(child).trim()) return true;
    if (child.nodeType === ELEMENT_NODE && hasText(child)) return true;
  }
  return false;
}

// ───────────────────────────  tokenising  ───────────────────────────

/**
 * A "word" is either
 *   - a number, keeping its internal separators (`3.1`, `1,000.00`),
 *   - a letter/digit run, keeping internal apostrophes and hyphens
 *     (`don't`, `well-known`), or
 *   - any other single non-space character.
 *
 * Splitting punctuation off into its own token is what makes a redline read
 * the way a lawyer expects: inserting “, provided that” after a word marks the
 * comma and the two new words, and leaves the untouched word alone.
 */
const TOKEN_RE = /\p{N}+(?:[.,]\p{N}+)*|[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*|[^\s]/gu;

/**
 * Split text into tokens, keeping the whitespace that preceded each one so the
 * paragraph can be rebuilt character for character, and each token's offset so
 * the PDF extractor can work out where on the page it sits.
 *
 * @param {string} text
 * @returns {Array<{text: string, pre: string, index: number}>}
 */
export function tokenize(text) {
  const out = [];
  let last = 0;
  TOKEN_RE.lastIndex = 0;
  for (let match = TOKEN_RE.exec(text); match; match = TOKEN_RE.exec(text)) {
    out.push({ text: match[0], pre: text.slice(last, match.index), index: match.index });
    last = match.index + match[0].length;
  }
  return out;
}

// ───────────────────────────  word stream  ───────────────────────────

/**
 * @typedef {object} Word
 * @property {string} text     the token itself
 * @property {string} pre      whitespace that came before it in its paragraph
 * @property {number} para     index into `paragraphs`
 * @property {number} [page]   1-based; PDF only
 * @property {number} [x]      PDF user-space coordinates of the word box
 * @property {number} [y]
 * @property {number} [width]
 * @property {number} [height]
 */

/**
 * @typedef {object} Paragraph
 * @property {number} index
 * @property {string} kind   'p' | 'h' | 'li' | 'cell'
 * @property {number} [page]
 * @property {number} start  index of its first word
 * @property {number} end    index just past its last word
 */

/**
 * @typedef {object} Extraction
 * @property {string} format
 * @property {Word[]} words
 * @property {Paragraph[]} paragraphs
 * @property {Array<{code: string, params?: object}>} warnings
 * @property {number} [pageCount]
 * @property {boolean} [trackedChanges]
 * @property {boolean} [textLayerEmpty]
 */

/**
 * Accumulates paragraphs of text and turns them into the word stream every
 * renderer and the differ consume.
 *
 * Extractors that have coordinates (PDF) push words directly with
 * `addWord()`; the XML ones append text with `addText()` and let the stream
 * tokenise at the end of each paragraph, which is the only way to get spacing
 * right when a single word is split across several runs — Word does that all
 * the time.
 */
export class WordStream {
  /** @param {string} format */
  constructor(format) {
    this.format = format;
    /** @type {Word[]} */
    this.words = [];
    /** @type {Paragraph[]} */
    this.paragraphs = [];
    /** @type {Array<{code: string, params?: object}>} */
    this.warnings = [];
    this.open = null;
    this.buffer = '';
  }

  /**
   * @param {string} [kind] 'p' | 'h' | 'li' | 'cell'
   * @param {{page?: number}} [meta]
   */
  startParagraph(kind = 'p', meta = {}) {
    this.endParagraph();
    this.open = {
      index: this.paragraphs.length,
      kind,
      start: this.words.length,
      end: this.words.length,
      ...meta,
    };
    this.buffer = '';
    return this.open;
  }

  /** @param {string} text */
  addText(text) {
    if (!this.open) this.startParagraph();
    this.buffer += text;
  }

  /**
   * Push a word that already knows where it is on the page.
   * @param {Word} word
   */
  addWord(word) {
    if (!this.open) this.startParagraph();
    this.words.push({ pre: '', ...word, para: this.open.index });
    this.open.end = this.words.length;
  }

  endParagraph() {
    if (!this.open) return;
    if (this.buffer) {
      for (const token of tokenize(this.buffer)) {
        this.words.push({ text: token.text, pre: token.pre, para: this.open.index });
      }
      this.open.end = this.words.length;
      this.buffer = '';
    }
    // Keep empty paragraphs: they are the blank lines between clauses, and
    // dropping them would make the two columns drift apart visually.
    this.paragraphs.push(this.open);
    this.open = null;
  }

  /** @param {string} code @param {object} [params] */
  warn(code, params) {
    if (!this.warnings.some((w) => w.code === code)) this.warnings.push({ code, params });
  }

  /**
   * @param {Partial<Extraction>} [extra]
   * @returns {Extraction}
   */
  finish(extra = {}) {
    this.endParagraph();
    // Trailing empty paragraphs are an artefact of how documents are saved,
    // not content; they would show up as spurious trailing changes.
    while (this.paragraphs.length) {
      const last = this.paragraphs[this.paragraphs.length - 1];
      if (last.end > last.start) break;
      this.paragraphs.pop();
    }
    return {
      format: this.format,
      words: this.words,
      paragraphs: this.paragraphs,
      warnings: this.warnings,
      ...extra,
    };
  }
}

/**
 * Rebuild a paragraph's original text from its words.
 * @param {Extraction} extraction
 * @param {Paragraph} paragraph
 * @returns {string}
 */
export function paragraphText(extraction, paragraph) {
  let out = '';
  for (let i = paragraph.start; i < paragraph.end; i++) {
    out += extraction.words[i].pre + extraction.words[i].text;
  }
  return out;
}

/**
 * Whole-document plain text, one paragraph per line — used by the report and
 * by tests that want to assert on what was extracted.
 * @param {Extraction} extraction
 * @returns {string}
 */
export function plainText(extraction) {
  return extraction.paragraphs.map((p) => paragraphText(extraction, p).trim()).join('\n');
}

/**
 * Join a range of words back into readable text.
 *
 * The first word of a paragraph carries no leading whitespace — it did not
 * need any, being at the start of its own line — so a range that crosses a
 * paragraph boundary needs a separator putting back, or it reads as
 * "…consent.6 Governing law".
 *
 * @param {Extraction} extraction
 * @param {number} start inclusive
 * @param {number} end exclusive
 * @returns {string}
 */
export function joinWords(extraction, start, end) {
  let out = '';
  for (let i = start; i < end; i++) {
    const word = extraction.words[i];
    if (i === start) {
      out += word.text;
      continue;
    }
    const previous = extraction.words[i - 1];
    out += (word.pre || (word.para !== previous.para ? ' ' : '')) + word.text;
  }
  return out;
}
