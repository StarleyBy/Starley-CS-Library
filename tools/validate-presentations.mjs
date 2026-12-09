#!/usr/bin/env node
/**
 * tools/validate-presentations.mjs
 * Валидатор реестра презентаций (data/presentations/presentations-index.json)
 * и манифестов deck.json. Без внешних зависимостей.
 *
 * Использование:
 *   node tools/validate-presentations.mjs
 *   node tools/validate-presentations.mjs --json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INDEX_PATH = path.join(ROOT, 'data', 'presentations', 'presentations-index.json');
const AS_JSON = process.argv.includes('--json');

const errors = [];
const warnings = [];
const addError = (file, msg) => errors.push({ file, msg });
const addWarning = (file, msg) => warnings.push({ file, msg });

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

if (!fs.existsSync(INDEX_PATH)) {
  addError('data/presentations/presentations-index.json', 'Файл реестра презентаций не найден');
} else {
  let indexData;
  try {
    indexData = readJson(INDEX_PATH);
  } catch (err) {
    addError('data/presentations/presentations-index.json', `Ошибка JSON: ${err.message}`);
  }

  if (indexData) {
    if (!Array.isArray(indexData.presentations)) {
      addError('data/presentations/presentations-index.json', 'Поле presentations должно быть массивом');
    } else {
      const seenIds = new Set();
      for (const item of indexData.presentations) {
        const ref = `presentations-index:${item.id || '?'}`;
        if (!item.id || typeof item.id !== 'string') {
          addError(ref, 'Отсутствует строковый id презентации');
          continue;
        }
        if (seenIds.has(item.id)) addError(ref, `Дубликат id презентации: ${item.id}`);
        seenIds.add(item.id);

        if (!item.title) addError(ref, 'Отсутствует title');
        const deckRel = String(item.deckPath || (item.bookPath ? `${item.bookPath}/slides/deck.json` : '')).replace(/^\.?\//, '');
        if (!deckRel) {
          addError(ref, 'Не указан deckPath или bookPath');
          continue;
        }
        const deckAbs = path.join(ROOT, deckRel);
        if (!fs.existsSync(deckAbs)) {
          addError(deckRel, 'Файл deck.json не найден на диске');
          continue;
        }

        let deck;
        try {
          deck = readJson(deckAbs);
        } catch (err) {
          addError(deckRel, `Ошибка JSON: ${err.message}`);
          continue;
        }

        if (!Array.isArray(deck.slides) || deck.slides.length === 0) {
          addError(deckRel, 'Массив slides пуст или отсутствует');
          continue;
        }
        if (item.slideCount !== undefined && Number(item.slideCount) !== deck.slides.length) {
          addWarning(deckRel, `slideCount в реестре (${item.slideCount}) не совпадает с числом слайдов (${deck.slides.length})`);
        }

        const baseDir = path.dirname(path.dirname(deckAbs)); // <bookPath> (родитель slides/)
        const altBaseDir = item.bookPath ? path.join(ROOT, item.bookPath) : baseDir;

        deck.slides.forEach((s, idx) => {
          const slideNo = idx + 1;
          const type = s.type || (s.iframeUrl ? 'iframe' : (s.src ? 'image' : 'html'));
          if (type === 'image') {
            if (!s.src) addError(deckRel, `Слайд #${slideNo}: type=image без поля src`);
            else if (!/^https?:\/\//i.test(s.src)) {
              const p1 = path.join(altBaseDir, s.src);
              const p2 = path.join(path.dirname(deckAbs), s.src);
              if (!fs.existsSync(p1) && !fs.existsSync(p2)) {
                addWarning(deckRel, `Слайд #${slideNo}: локальный файл изображения не найден (${s.src})`);
              }
            }
          } else if (type === 'html' && s.src && !/^https?:\/\//i.test(s.src)) {
            const p1 = path.join(altBaseDir, s.src);
            const p2 = path.join(path.dirname(deckAbs), s.src);
            if (!fs.existsSync(p1) && !fs.existsSync(p2)) {
              addWarning(deckRel, `Слайд #${slideNo}: локальный файл иллюстрации не найден (${s.src})`);
            }
          } else if (type === 'iframe') {
            if (!s.iframeUrl) addError(deckRel, `Слайд #${slideNo}: type=iframe без поля iframeUrl`);
            else {
              const cleanUrl = s.iframeUrl.split('?')[0];
              if (!/^https?:\/\//i.test(cleanUrl) && !fs.existsSync(path.join(ROOT, cleanUrl))) {
                addError(deckRel, `Слайд #${slideNo}: iframeUrl указывает на несуществующий файл (${cleanUrl})`);
              }
            }
          }
        });

        for (const sec of deck.sections || []) {
          const st = Number(sec.startSlide);
          if (!Number.isFinite(st) || st < 1 || st > deck.slides.length) {
            addError(deckRel, `Секция "${sec.id || sec.title}": некорректный startSlide=${sec.startSlide}`);
          }
        }
      }
    }
  }
}

if (AS_JSON) {
  console.log(JSON.stringify({ ok: errors.length === 0, errors, warnings }, null, 2));
} else {
  for (const e of errors) console.error(`ERROR  ${e.file}  ${e.msg}`);
  for (const w of warnings) console.warn(`WARN   ${w.file}  ${w.msg}`);
  console.log(`Проверка презентаций: ${errors.length} error(s), ${warnings.length} warning(s)`);
}

process.exitCode = errors.length > 0 ? 1 : 0;
