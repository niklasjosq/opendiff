import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { t } from '../src/i18n.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => readFile(join(ROOT, file), 'utf8');

/** The one address all the discovery metadata has to agree on. */
const SITE = 'https://hegemann-technologies.github.io/redline/';

/** Crude but sufficient: the visible text a crawler would take from the HTML. */
function visibleText(html) {
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<svg[\s\S]*?<\/svg>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, ' ');
  return stripped.replace(/\s+/g, ' ').trim();
}

test('the page says what it is without running any JavaScript', async () => {
  // Search engines render JavaScript; most of the crawlers that feed answering
  // assistants do not. A page whose copy only appears after `app.js` has run is
  // a blank page to them.
  const text = visibleText(await read('index.html'));

  assert.ok(text.length > 400, `only ${text.length} characters of text in the HTML`);
  for (const phrase of [
    'Compare two versions of a document',
    'Word, OpenDocument, PDF, plain text or Markdown',
    'never leave this device',
    'Hegemann Technologies',
  ]) {
    assert.ok(text.includes(phrase), `the static HTML does not contain “${phrase}”`);
  }
});

test('the static copy and the string table say the same thing', async () => {
  // The copy lives in two places on purpose — see the comment in index.html —
  // so it has to be kept identical, or the page will flicker into different
  // wording on load and the indexed text will not be the text people see.
  const html = await read('index.html');
  const text = visibleText(html);

  for (const key of ['app.tagline', 'app.sub', 'app.privacy', 'app.maker', 'drop.formats']) {
    assert.ok(text.includes(t(key)), `index.html is missing the ${key} copy: “${t(key)}”`);
  }
  assert.ok(
    html.includes(`<h1 class="intake__title">${t('app.tagline')}</h1>`),
    'the <h1> must carry the tagline verbatim',
  );
});

test('the description tags are present and not truncated by search engines', async () => {
  const html = await read('index.html');
  const description = /<meta name="description" content="([^"]+)"/.exec(html);
  assert.ok(description, 'no meta description');
  // Long descriptions are cut in results; short ones waste the slot.
  assert.ok(description[1].length > 70 && description[1].length < 330, `description is ${description[1].length} characters`);

  const title = /<title>([^<]+)<\/title>/.exec(html);
  assert.ok(title, 'no <title>');
  assert.ok(title[1].length < 70, `title is ${title[1].length} characters, which search results will cut`);
  assert.ok(/redline/.test(title[1]), 'the title should lead with the product name');

  // `app.js` sets document.title on load. If it set anything else, the title in
  // search results would not be the title anyone sees.
  assert.equal(t('app.documentTitle'), title[1], 'the runtime title differs from the <title> tag');
});

test('every copy of the site address agrees', async () => {
  // A stale URL in one of these is the classic way link previews and sitemaps
  // quietly break after a project moves.
  const html = await read('index.html');
  const canonical = /<link rel="canonical" href="([^"]+)"/.exec(html);
  assert.ok(canonical, 'no canonical link');
  assert.equal(canonical[1], SITE);

  for (const property of ['og:url']) {
    const found = new RegExp(`property="${property}" content="([^"]+)"`).exec(html);
    assert.ok(found, `no ${property}`);
    assert.equal(found[1], SITE, `${property} disagrees with the canonical link`);
  }

  const robots = await read('robots.txt');
  assert.ok(robots.includes(`Sitemap: ${SITE}sitemap.xml`), 'robots.txt points somewhere else');

  const sitemap = await read('sitemap.xml');
  assert.ok(sitemap.includes(`<loc>${SITE}</loc>`), 'sitemap.xml points somewhere else');

  const llms = await read('llms.txt');
  assert.ok(llms.includes(SITE), 'llms.txt points somewhere else');
});

test('the link preview image exists and is the size the platforms want', async () => {
  const html = await read('index.html');
  const image = /property="og:image" content="([^"]+)"/.exec(html);
  assert.ok(image, 'no og:image');
  assert.ok(image[1].startsWith(SITE), 'og:image must be an absolute URL on this site');

  const path = image[1].slice(SITE.length);
  const bytes = await readFile(join(ROOT, path));
  // PNG header: width and height are big-endian 32-bit at offsets 16 and 20.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(16), 1200, 'og:image should be 1200px wide');
  assert.equal(view.getUint32(20), 630, 'og:image should be 630px tall');
  assert.equal(/property="og:image:width" content="(\d+)"/.exec(html)[1], '1200');
  assert.equal(/property="og:image:height" content="(\d+)"/.exec(html)[1], '630');
});

test('the structured data is valid JSON and describes this app', async () => {
  const html = await read('index.html');
  const block = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(block, 'no JSON-LD block');

  const data = JSON.parse(block[1]); // throws if the markup is malformed
  assert.equal(data['@context'], 'https://schema.org');

  const types = data['@graph'].map((node) => node['@type']);
  assert.ok(types.includes('SoftwareApplication'), 'no SoftwareApplication node');
  assert.ok(types.includes('FAQPage'), 'no FAQPage node');

  const app = data['@graph'].find((node) => node['@type'] === 'SoftwareApplication');
  assert.equal(app.url, SITE);
  assert.equal(app.isAccessibleForFree, true);
  assert.ok(app.description.length > 100, 'the structured description should be a real description');

  // Google requires a name and an answer on every FAQ entry.
  const faq = data['@graph'].find((node) => node['@type'] === 'FAQPage');
  assert.ok(faq.mainEntity.length >= 3, 'a FAQPage with one question is not worth marking up');
  for (const question of faq.mainEntity) {
    assert.equal(question['@type'], 'Question');
    assert.ok(question.name.trim().endsWith('?'), `not a question: “${question.name}”`);
    assert.equal(question.acceptedAnswer['@type'], 'Answer');
    assert.ok(question.acceptedAnswer.text.length > 40, `answer too thin: “${question.name}”`);
  }
});

test('robots.txt welcomes the crawlers that feed answering assistants', async () => {
  const robots = await read('robots.txt');
  for (const agent of ['GPTBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended', 'CCBot']) {
    assert.match(robots, new RegExp(`^User-agent: ${agent}$`, 'm'), `${agent} is not named`);
  }
  // Every group must allow the app itself: a lone "Disallow:" line under a
  // named agent would quietly exclude it.
  const groups = robots.split(/\n(?=User-agent:)/).filter((g) => g.startsWith('User-agent:'));
  assert.ok(groups.length >= 6);
  for (const group of groups) {
    const agent = group.match(/User-agent: (\S+)/)[1];
    assert.match(group, /^Allow: \/$/m, `${agent} is not allowed the site root`);
    // A crawler that matches its own group ignores the "*" group entirely, so
    // each group has to carry the exclusions itself.
    assert.match(group, /^Disallow: \/test\/$/m, `${agent} would crawl the test fixtures`);
  }
});

test('llms.txt follows the convention and answers the obvious questions', async () => {
  const llms = await read('llms.txt');
  assert.match(llms, /^# redline/, 'llms.txt should start with an H1 naming the project');
  assert.match(llms, /^> /m, 'llms.txt should carry a blockquote summary under the title');
  for (const topic of ['upload', 'format', 'Scanned', 'offline', 'Apache-2.0']) {
    assert.ok(new RegExp(topic, 'i').test(llms), `llms.txt never mentions ${topic}`);
  }
});
