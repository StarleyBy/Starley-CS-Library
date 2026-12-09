/**
 * tests/unit/slides-player.test.mjs
 * Unit-тесты плеера презентаций (slides.html, slides.js, slides.css) и валидатора презентаций.
 * Без внешних зависимостей.
 */
import fs from 'node:fs';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const helpers = require('../../assets/js/slides.js');

console.log('🧪 Starting Slides Player Unit Tests...');

// 1. Проверка структуры файлов
const html = fs.readFileSync('slides.html', 'utf8');
const css = fs.readFileSync('assets/css/slides.css', 'utf8');
const js = fs.readFileSync('assets/js/slides.js', 'utf8');
const indexJson = JSON.parse(fs.readFileSync('data/presentations/presentations-index.json', 'utf8'));

assert.ok(html.includes('assets/css/slides.css'), 'slides.html подключает slides.css');
assert.ok(html.includes('assets/js/slides.js'), 'slides.html подключает slides.js');
assert.ok(!/https?:\/\/cdn/i.test(html), 'slides.html не зависит от внешних CDN (100% офлайн PWA)');
assert.ok(Array.isArray(indexJson.presentations), 'presentations-index.json содержит массив presentations');
console.log('  ✅ PASS: структура файлов и офлайн-независимость');

// 2. Проверка адаптивности, тем и доступности в CSS
assert.ok(css.includes('[data-theme="oled"]') && css.includes('[data-theme="light"]'), 'Поддерживаются темы Dark / OLED / Light');
assert.ok(css.includes('min-height: 44px') && css.includes('min-width: 44px'), 'Кнопки имеют тап-зоны >= 44px');
assert.ok(css.includes('@media (max-width: 960px)') && css.includes('orientation: landscape'), 'Есть адаптивные правила для портретного и ландшафтного экранов');
assert.ok(css.includes('slide-dimmed') && css.includes('slide-contrast'), 'Есть режимы Dimmer и Contrast Boost');
console.log('  ✅ PASS: темы, тап-зоны и адаптация под разные экраны');

// 3. Проверка чистой логики JS
assert.strictEqual(helpers.clampZoom(0.2), 1, 'Минимальный зум ограничен 1');
assert.strictEqual(helpers.clampZoom(10), 5, 'Максимальный зум ограничен 5');
assert.strictEqual(helpers.clampZoom(2.5), 2.5, 'Промежуточный зум сохраняется');

assert.strictEqual(
  helpers.normalizeDeckPath('books/lectures/demo'),
  'books/lectures/demo/slides/deck.json',
  'normalizeDeckPath добавляет /slides/deck.json'
);
assert.strictEqual(
  helpers.normalizeDeckPath('books/lectures/demo', './custom/deck.json'),
  'custom/deck.json',
  'normalizeDeckPath уважает явный deckPath'
);

assert.strictEqual(
  helpers.resolveDeckAssetUrl('books/lectures/demo', 'slides/images/slide-001.webp'),
  './books/lectures/demo/slides/images/slide-001.webp',
  'resolveDeckAssetUrl строит локальный путь без window.getImageUrl'
);
assert.strictEqual(
  helpers.resolveDeckAssetUrl('books/lectures/demo', 'assets/interactive/iabp-atlas.html?embed=1'),
  'assets/interactive/iabp-atlas.html?embed=1',
  'resolveDeckAssetUrl сохраняет assets/ пути'
);

const sections = [
  { id: 'intro', title: 'Intro', startSlide: 1 },
  { id: 'tech', title: 'Technique', startSlide: 5 },
  { id: 'summary', title: 'Summary', startSlide: 12 }
];
assert.strictEqual(helpers.computeSectionForSlide(sections, 1).id, 'intro');
assert.strictEqual(helpers.computeSectionForSlide(sections, 4).id, 'intro');
assert.strictEqual(helpers.computeSectionForSlide(sections, 5).id, 'tech');
assert.strictEqual(helpers.computeSectionForSlide(sections, 15).id, 'summary');

const normalized = helpers.normalizeDeckData({
  id: 'test-deck',
  title: 'Test Deck',
  slides: [
    { src: 'slides/images/s1.webp' },
    { iframeUrl: 'assets/interactive/iabp-atlas.html?embed=1' },
    { bullets: ['Point 1'] }
  ]
});
assert.strictEqual(normalized.slides[0].type, 'image');
assert.strictEqual(normalized.slides[1].type, 'iframe');
assert.strictEqual(normalized.slides[2].type, 'html');
assert.strictEqual(normalized.slides[2].index, 3);
assert.strictEqual(helpers.normalizeRubricId('cardiac echo'), 'cardiac_echo', 'normalizeRubricId нормализует cardiac echo');
assert.strictEqual(helpers.getRubricMeta('cardiac_surgery', 'ru'), 'Кардиохирургия', 'getRubricMeta возвращает RU название рубрики');
assert.strictEqual(helpers.getRubricMeta('icu', 'en'), 'Intensive therapy', 'getRubricMeta возвращает EN название рубрики');
assert.ok(Array.isArray(helpers.LIBRARY_RUBRICS) && helpers.LIBRARY_RUBRICS.length >= 10, 'LIBRARY_RUBRICS содержит рубрики библиотеки');
assert.ok(css.includes('[data-rubric="cardiac_surgery"]') && css.includes('.kw-highlight'), 'CSS содержит цвета рубрик и подсветку ключевых слов');
const kwParts = helpers.splitTitleByKeywords('Transposition of the Great Arteries (TGA): Overview', ['TGA']);
assert.ok(kwParts.some(p => p.highlight && p.text === 'TGA'), 'splitTitleByKeywords выделяет ключевое слово TGA');
const autoParts = helpers.splitTitleByKeywords('d-TGA vs ccTGA Surgery');
assert.ok(autoParts.filter(p => p.highlight).length === 2, 'splitTitleByKeywords авто-находит клинические аббревиатуры');
assert.strictEqual(helpers.classifyClinicalBadge('I', 'COR'), 'cor-1', 'COR I -> cor-1');
assert.strictEqual(helpers.classifyClinicalBadge('IIa', 'COR'), 'cor-2a', 'COR IIa -> cor-2a');
assert.strictEqual(helpers.classifyClinicalBadge('IIb', 'COR'), 'cor-2b', 'COR IIb -> cor-2b');
assert.strictEqual(helpers.classifyClinicalBadge('III: Harm', 'COR'), 'cor-3', 'COR III: Harm -> cor-3');
assert.strictEqual(helpers.classifyClinicalBadge('B', 'LOE'), 'loe', 'LOE B -> loe');
assert.strictEqual(typeof helpers.buildHtmlSlideCard, 'function', 'buildHtmlSlideCard экспортируется как shared helper');
const htmlWithFig = helpers.normalizeDeckData({
  id: 'html-fig',
  title: 'Mitral',
  slides: [{ type: 'html', src: 'slides/images/fig.webp', table: { headers: ['H'], rows: [['R']] } }]
});
assert.strictEqual(htmlWithFig.slides[0].type, 'html', 'Явный type=html сохраняется даже при наличии src');
console.log('  ✅ PASS: логика helpers (зум, пути, секции, рубрики, ключевые слова, COR/LOE бейджи, нормализация deck.json)');

// 4. Проверка безопасности и управления слушателями
assert.ok(js.includes('AbortController'), 'Используется AbortController для очистки слушателей');
assert.ok(!js.includes('.innerHTML ='), 'В slides.js нет прямого присваивания innerHTML (XSS-безопасность)');

// 5. Проверка валидатора презентаций
const valOut = execSync('node tools/validate-presentations.mjs', { encoding: 'utf8' });
assert.ok(valOut.includes('0 error(s)'), 'tools/validate-presentations.mjs проходит с 0 ошибок');
console.log('  ✅ PASS: безопасность и валидатор презентаций');

console.log('ALL SLIDES PLAYER UNIT TESTS PASSED');
