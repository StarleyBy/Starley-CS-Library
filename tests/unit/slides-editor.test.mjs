/**
 * tests/unit/slides-editor.test.mjs
 * Unit-тесты редактора презентаций (slides-editor.html, slides-editor.js, slides-editor.css, server.js API).
 * Без внешних зависимостей.
 */
import fs from 'node:fs';
import assert from 'node:assert';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const helpers = require('../../assets/js/slides-editor.js');

console.log('🧪 Starting Slides Editor Unit Tests...');

const html = fs.readFileSync('slides-editor.html', 'utf8');
const css = fs.readFileSync('assets/css/slides-editor.css', 'utf8');
const js = fs.readFileSync('assets/js/slides-editor.js', 'utf8');
const srv = fs.readFileSync('server.js', 'utf8');

// 1. Offline PWA & structure
assert.ok(!/https?:\/\/cdn/i.test(html), 'slides-editor.html не зависит от внешних CDN');
assert.ok(html.includes('assets/js/slides-editor.js') && html.includes('assets/css/slides-editor.css'), 'Подключены ресурсы редактора');
assert.ok(html.includes('assets/js/auth.js'), 'Подключён контроль доступа auth.js');
assert.ok(css.includes('@media (max-width: 1100px)') && css.includes('@media (max-width: 720px)'), 'Есть адаптация под планшеты и смартфоны');
console.log('  ✅ PASS: структура редактора, офлайн-независимость и адаптивность');

// 2. Pure helper logic
const empty = helpers.createEmptyDeck('My New Lecture!', 'icu');
assert.strictEqual(empty.id, 'my-new-lecture');
assert.strictEqual(empty.category, 'icu');
assert.strictEqual(empty.slides.length, 1);

assert.strictEqual(
  helpers.defaultDeckPath('aortic-valve', 'cardiac_surgery'),
  'books/presentations/cardiac-surgery/aortic-valve/slides/deck.json'
);
assert.strictEqual(
  helpers.defaultDeckPath('shock', 'icu'),
  'books/presentations/icu/shock/slides/deck.json'
);

const reindexed = helpers.reindexSlides([{ title: 'A' }, { title: 'B', index: 9 }]);
assert.strictEqual(reindexed[0].index, 1);
assert.strictEqual(reindexed[1].index, 2);

assert.deepStrictEqual(helpers.parseCsvList('TGA, ТМА , '), ['TGA', 'ТМА']);
assert.deepStrictEqual(helpers.parseLines('Line 1\n\nLine 2\r\n'), ['Line 1', 'Line 2']);
console.log('  ✅ PASS: чистая логика helpers (createEmptyDeck, defaultDeckPath, reindexSlides)');

// 3. Security & Server API
assert.ok(js.includes('AbortController'), 'Используется AbortController');
assert.ok(!js.includes('.innerHTML ='), 'В slides-editor.js нет прямого присваивания innerHTML');
assert.ok(srv.includes('/api/save-presentation') && srv.includes('403 Forbidden path'), 'В server.js есть защищённый /api/save-presentation');
console.log('  ✅ PASS: безопасность клиента и серверного API');

console.log('ALL SLIDES EDITOR UNIT TESTS PASSED');
