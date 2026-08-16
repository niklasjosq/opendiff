/**
 * Test-only XML parser.
 *
 * Node has no `DOMParser`, so the .docx/.odt extractors are written against a
 * documented subset of the DOM (see `src/extractors/common.js`) rather than
 * against a full implementation. This builds exactly that subset, which is
 * what lets those extractors be tested under `node --test` while the browser
 * hands them a real `Document`.
 *
 * It is not a conforming XML parser and does not try to be: no DTDs, no
 * validation, no attribute namespaces (the extractors look attributes up by
 * local name). It handles what office XML actually contains — elements,
 * attributes, text, CDATA, comments, processing instructions, character and
 * the five built-in entity references.
 *
 * It does resolve *element* namespaces, because the extractors depend on them:
 * a `<decoy:body>` planted before the real `<w:body>` is distinguishable only
 * by the URI its prefix is bound to, and getting that wrong is what lets a
 * crafted document substitute the text being compared.
 */

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_NODE = 4;

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Expand character references and the five predefined entities. */
function decodeEntities(text) {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body) => {
    if (body[0] === '#') {
      const value =
        body[1] === 'x' || body[1] === 'X'
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(value) && value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : match;
    }
    return NAMED_ENTITIES[body] ?? match;
  });
}

const localOf = (qualifiedName) => qualifiedName.split(':').pop();
const prefixOf = (qualifiedName) =>
  qualifiedName.includes(':') ? qualifiedName.slice(0, qualifiedName.indexOf(':')) : '';

class Node {
  constructor(nodeType) {
    this.nodeType = nodeType;
    this.childNodes = [];
  }
}

class TextNode extends Node {
  constructor(value, nodeType = TEXT_NODE) {
    super(nodeType);
    this.nodeValue = value;
  }
}

class Element extends Node {
  constructor(qualifiedName, attributes, namespaceURI) {
    super(ELEMENT_NODE);
    this.nodeName = qualifiedName;
    this.localName = localOf(qualifiedName);
    this.namespaceURI = namespaceURI;
    this.attributes = attributes;
  }
}

/**
 * Resolve the namespace declarations on one element against those in force
 * around it.
 *
 * The prefix in the file is arbitrary — `w:body` and `decoy:body` differ only
 * by the URI their prefixes are bound to, and telling them apart is the whole
 * point of tracking this. Scopes inherit through the prototype chain, so a
 * lookup walks outwards for free.
 */
function scopeFor(parentScope, attributes) {
  let scope = parentScope;
  for (const attribute of attributes) {
    if (attribute.name === 'xmlns') {
      if (scope === parentScope) scope = Object.create(parentScope);
      scope[''] = attribute.value;
    } else if (attribute.name.startsWith('xmlns:')) {
      if (scope === parentScope) scope = Object.create(parentScope);
      scope[attribute.name.slice(6)] = attribute.value;
    }
  }
  return scope;
}

/**
 * @param {string} source
 * @returns {{documentElement: Element, childNodes: Node[], nodeType: 9}}
 */
export function parseXml(source) {
  const root = { nodeType: 9, childNodes: [], documentElement: null };
  const stack = [root];
  /** Namespace scopes, one per open element, parallel to `stack`. */
  const scopes = [Object.create(null)];
  let pos = 0;

  const fail = (message) => {
    throw new Error(`${message} at offset ${pos}`);
  };

  while (pos < source.length) {
    const lt = source.indexOf('<', pos);

    if (lt === -1) {
      appendText(stack, source.slice(pos));
      break;
    }
    if (lt > pos) appendText(stack, source.slice(pos, lt));

    // ---- comments, CDATA, doctype, processing instructions ----------------
    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt);
      if (end === -1) fail('unterminated comment');
      pos = end + 3;
      continue;
    }
    if (source.startsWith('<![CDATA[', lt)) {
      const end = source.indexOf(']]>', lt);
      if (end === -1) fail('unterminated CDATA section');
      stack[stack.length - 1].childNodes.push(new TextNode(source.slice(lt + 9, end), CDATA_NODE));
      pos = end + 3;
      continue;
    }
    if (source.startsWith('<?', lt)) {
      const end = source.indexOf('?>', lt);
      if (end === -1) fail('unterminated processing instruction');
      pos = end + 2;
      continue;
    }
    if (source.startsWith('<!', lt)) {
      const end = source.indexOf('>', lt);
      if (end === -1) fail('unterminated declaration');
      pos = end + 1;
      continue;
    }

    // ---- closing tag -------------------------------------------------------
    if (source[lt + 1] === '/') {
      const end = source.indexOf('>', lt);
      if (end === -1) fail('unterminated closing tag');
      const name = source.slice(lt + 2, end).trim();
      const open = stack[stack.length - 1];
      if (stack.length < 2) fail(`unexpected </${name}>`);
      if (open.nodeName !== name) fail(`</${name}> closes <${open.nodeName}>`);
      stack.pop();
      scopes.pop();
      pos = end + 1;
      continue;
    }

    // ---- opening tag -------------------------------------------------------
    const end = findTagEnd(source, lt);
    if (end === -1) fail('unterminated tag');
    const raw = source.slice(lt + 1, end);
    const selfClosing = raw.endsWith('/');
    const inner = selfClosing ? raw.slice(0, -1) : raw;

    const nameMatch = /^[^\s/>]+/.exec(inner);
    if (!nameMatch) fail('tag without a name');
    const qualifiedName = nameMatch[0];
    const attributes = parseAttributes(inner.slice(qualifiedName.length));
    const scope = scopeFor(scopes[scopes.length - 1], attributes);
    // An undeclared prefix leaves the element in no namespace, which is what
    // the extractors need in order to refuse it.
    const namespaceURI = scope[prefixOf(qualifiedName)] ?? null;
    const element = new Element(qualifiedName, attributes, namespaceURI);

    stack[stack.length - 1].childNodes.push(element);
    if (stack.length === 1) root.documentElement = root.documentElement || element;
    if (!selfClosing) {
      stack.push(element);
      scopes.push(scope);
    }
    pos = end + 1;
  }

  if (stack.length !== 1) throw new Error(`unclosed <${stack[stack.length - 1].nodeName}>`);
  return root;
}

/** Find the `>` that ends a tag, ignoring any inside quoted attribute values. */
function findTagEnd(source, start) {
  let quote = null;
  for (let i = start + 1; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

const ATTRIBUTE_RE = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

function parseAttributes(source) {
  const attributes = [];
  ATTRIBUTE_RE.lastIndex = 0;
  for (let match = ATTRIBUTE_RE.exec(source); match; match = ATTRIBUTE_RE.exec(source)) {
    const value = match[3] !== undefined ? match[3] : match[4];
    attributes.push({
      name: match[1],
      localName: localOf(match[1]),
      value: decodeEntities(value),
    });
  }
  return attributes;
}

function appendText(stack, raw) {
  const parent = stack[stack.length - 1];
  // Whitespace between elements at document level is not content.
  if (stack.length === 1 && !raw.trim()) return;
  if (stack.length === 1) return;
  parent.childNodes.push(new TextNode(decodeEntities(raw)));
}
