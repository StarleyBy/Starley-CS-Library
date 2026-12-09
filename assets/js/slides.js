/**
 * assets/js/slides.js
 * Adaptive offline-capable presentation player for Starley Medical Library.
 * Supports image slides (Cloudflare R2 + local fallback), structured HTML slides,
 * and embedded interactive iframes with pinch/wheel zoom, swipe, keyboard shortcuts,
 * Dark/OLED/Light themes, dimmer, contrast boost, and EN/RU bilingual notes.
 */
(function (globalScope) {
    'use strict';

    const I18N = {
        en: {
            presentations: 'Presentations',
            librarySubtitle: 'Starley Medical Library',
            searchPlaceholder: 'Search presentations...',
            allCategories: 'All',
            emptyTitle: 'No presentations published yet',
            emptyDesc: 'Use Slide-Master to import a PPTX/PDF lecture or synthesize a deck from library chapters.',
            backToLibrary: 'Back to Library',
            loading: 'Loading presentation...',
            loadErrorTitle: 'Could not load presentation',
            loadErrorDesc: 'Check network connection or verify the deck manifest exists.',
            retry: 'Retry',
            allDecks: 'All Presentations',
            allSlides: 'All Slides',
            noNotes: 'No speaker notes for this slide.',
            slidesWord: 'slides',
            references: 'Clinical Links',
            previous: 'Previous',
            next: 'Next'
        },
        ru: {
            presentations: 'Презентации',
            librarySubtitle: 'Starley Medical Library',
            searchPlaceholder: 'Поиск презентаций...',
            allCategories: 'Все',
            emptyTitle: 'Презентации пока не добавлены',
            emptyDesc: 'Используйте агента «Слайд-Мастер» для импорта PPTX/PDF или сборки лекции из глав библиотеки.',
            backToLibrary: 'В библиотеку',
            loading: 'Загрузка презентации...',
            loadErrorTitle: 'Не удалось загрузить презентацию',
            loadErrorDesc: 'Проверьте подключение к сети или наличие файла deck.json.',
            retry: 'Повторить',
            allDecks: 'Все презентации',
            allSlides: 'Все слайды',
            noNotes: 'Заметки лектора для этого слайда отсутствуют.',
            slidesWord: 'слайдов',
            references: 'Ссылки на материалы',
            previous: 'Назад',
            next: 'Далее'
        }
    };

    const THEMES = ['dark', 'oled', 'light'];
    const MIN_ZOOM = 1;
    const MAX_ZOOM = 5;

    const LIBRARY_RUBRICS = [
        { id: 'cardiac_surgery', en: 'Cardiac Surgery', ru: 'Кардиохирургия' },
        { id: 'icu', en: 'Intensive therapy', ru: 'Интенсивная терапия' },
        { id: 'cardiology', en: 'Cardiology', ru: 'Кардиология' },
        { id: 'cardiac_echo', en: 'Cardiac Echo', ru: 'ЭхоКГ' },
        { id: 'ecg', en: 'ECG', ru: 'ЭКГ' },
        { id: 'anatomy', en: 'Anatomy', ru: 'Анатомия' },
        { id: 'thoracic_surgery', en: 'Thoracic Surgery', ru: 'Торакальная хирургия' },
        { id: 'cardiovascular_system', en: 'Cardiovascular System', ru: 'Сердечно-сосудистая система' },
        { id: 'drugs', en: 'Drugs', ru: 'Фармакология' },
        { id: 'guidelines', en: 'Guidelines', ru: 'Гайдлайны' },
        { id: 'summary', en: 'Summary', ru: 'Конспекты и алгоритмы' },
        { id: 'work', en: 'Service', ru: 'Служебные' }
    ];

    function normalizeRubricId(cat) {
        const raw = String(cat || '').trim().toLowerCase();
        if (raw === 'cardiac echo') return 'cardiac_echo';
        return raw || 'summary';
    }

    function getRubricMeta(catId, lang) {
        const norm = normalizeRubricId(catId);
        const found = LIBRARY_RUBRICS.find(r => r.id === norm);
        if (found) return lang === 'ru' ? found.ru : found.en;
        return norm.replace(/_/g, ' ');
    }

    const DEFAULT_ACRONYM_RE = /\b(d-TGA|ccTGA|l-TGA|TGA|ТМА|IABP|ВАБК|ECMO|ЭКМО|TAVI|TAVR|SAVR|CABG|АКШ|LVAD|ACHD|LVOTO|ASO|ASD|VSD|ДМЖП|ДМПП|TOF|AVR|MVR)\b/g;

    function splitTitleByKeywords(text, explicitKeywords) {
        const str = String(text || '');
        if (!str) return [{ text: '', highlight: false }];
        let regex = null;
        if (Array.isArray(explicitKeywords) && explicitKeywords.length > 0) {
            const escaped = explicitKeywords
                .map(k => String(k || '').trim())
                .filter(Boolean)
                .sort((a, b) => b.length - a.length)
                .map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
            if (escaped.length > 0) {
                regex = new RegExp(`(${escaped.join('|')})`, 'gi');
            }
        }
        if (!regex) {
            regex = new RegExp(DEFAULT_ACRONYM_RE.source, 'g');
        }
        const parts = [];
        let lastIndex = 0;
        let match;
        while ((match = regex.exec(str)) !== null) {
            if (match[0].length === 0) {
                regex.lastIndex++;
                continue;
            }
            if (match.index > lastIndex) {
                parts.push({ text: str.slice(lastIndex, match.index), highlight: false });
            }
            parts.push({ text: match[0], highlight: true });
            lastIndex = regex.lastIndex;
        }
        if (lastIndex < str.length) {
            parts.push({ text: str.slice(lastIndex), highlight: false });
        }
        return parts.length > 0 ? parts : [{ text: str, highlight: false }];
    }

    function renderHighlightedText(targetEl, text, explicitKeywords) {
        targetEl.replaceChildren();
        const parts = splitTitleByKeywords(text, explicitKeywords);
        for (const p of parts) {
            if (p.highlight) {
                const mark = document.createElement('mark');
                mark.className = 'kw-highlight';
                mark.textContent = p.text;
                targetEl.appendChild(mark);
            } else {
                targetEl.appendChild(document.createTextNode(p.text));
            }
        }
    }

    function clampZoom(z) {
        if (!Number.isFinite(z)) return MIN_ZOOM;
        return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
    }

    function normalizeDeckPath(bookPath, deckPath) {
        if (deckPath) return String(deckPath).replace(/^\.?\//, '');
        if (!bookPath) return '';
        const clean = String(bookPath).replace(/^\.?\//, '').replace(/\/+$/, '');
        return clean.endsWith('.json') ? clean : `${clean}/slides/deck.json`;
    }

    function resolveDeckAssetUrl(deckBasePath, assetSrc) {
        if (!assetSrc) return '';
        const raw = String(assetSrc).trim();
        if (/^(https?:)?\/\//i.test(raw) || raw.startsWith('data:')) return raw;
        if (raw.startsWith('assets/')) return raw;

        const base = String(deckBasePath || '').replace(/^\.?\//, '').replace(/\/+$/, '');
        const rel = raw.replace(/^\.?\//, '');
        const fullRel = base ? `${base}/${rel}` : rel;

        if (typeof globalScope.getImageUrl === 'function') {
            return globalScope.getImageUrl(fullRel);
        }
        return `./${fullRel}`;
    }

    function resolveLocalFallbackUrl(deckBasePath, assetSrc) {
        if (!assetSrc) return '';
        const raw = String(assetSrc).trim();
        if (/^(https?:)?\/\//i.test(raw) || raw.startsWith('assets/')) return raw;
        const base = String(deckBasePath || '').replace(/^\.?\//, '').replace(/\/+$/, '');
        const rel = raw.replace(/^\.?\//, '');
        return `./${base ? `${base}/${rel}` : rel}`;
    }

    function computeSectionForSlide(sections, slideNumber) {
        if (!Array.isArray(sections) || sections.length === 0) return null;
        let current = null;
        for (const sec of sections) {
            if (Number(sec.startSlide) <= slideNumber) {
                if (!current || Number(sec.startSlide) >= Number(current.startSlide)) {
                    current = sec;
                }
            }
        }
        return current || sections[0];
    }

    function normalizeDeckData(raw, fallbackId) {
        if (!raw || typeof raw !== 'object' || !Array.isArray(raw.slides)) {
            throw new Error('Invalid deck manifest: slides array is missing');
        }
        return {
            id: String(raw.id || fallbackId || 'deck'),
            title: String(raw.title || 'Presentation'),
            titleRu: String(raw.titleRu || raw.title || 'Презентация'),
            subtitle: String(raw.subtitle || ''),
            subtitleRu: String(raw.subtitleRu || raw.subtitle || ''),
            category: normalizeRubricId(raw.category),
            keywords: Array.isArray(raw.keywords) ? raw.keywords : [],
            aspectRatio: String(raw.aspectRatio || '16:9'),
            sections: Array.isArray(raw.sections) ? raw.sections : [],
            slides: raw.slides.map((s, i) => ({
                ...s,
                index: Number.isFinite(Number(s.index)) ? Number(s.index) : i + 1,
                type: s.type || (s.iframeUrl ? 'iframe' : (s.src ? 'image' : 'html'))
            }))
        };
    }

    function classifyClinicalBadge(text, header = '') {
        const s = String(text || '').trim();
        const h = String(header || '').trim().toLowerCase();
        const isCorCol = /^(cor|class|класс)$/.test(h);
        const isLoeCol = /^(loe|level|уровень)$/.test(h);
        if (/^(?:class\s*)?i$/i.test(s) && (isCorCol || /^class\s*i$/i.test(s) || s === 'I')) return 'cor-1';
        if (/^(?:class\s*)?iia$/i.test(s)) return 'cor-2a';
        if (/^(?:class\s*)?iib$/i.test(s)) return 'cor-2b';
        if (/^(?:class\s*)?iii(?:\s*[:(-].*)?$/i.test(s) && (isCorCol || /^class\s*iii/i.test(s) || /^iii(?:\s*[:(-]|$)/i.test(s))) return 'cor-3';
        if (isLoeCol || /^[abc](?:-(?:r|nr|ld|eo))?$/i.test(s) && isLoeCol) return 'loe';
        if (/^[abc]-(?:r|nr|ld|eo)$/i.test(s)) return 'loe';
        return '';
    }

    function pickFieldByLang(obj, enKey, ruKey, lang) {
        if (!obj) return '';
        const en = obj[enKey];
        const ru = obj[ruKey];
        const has = v => v !== undefined && v !== null && String(v).trim() !== '';
        if (lang === 'ru') return has(ru) ? ru : (has(en) ? en : '');
        return has(en) ? en : (has(ru) ? ru : '');
    }

    function buildHtmlSlideCard(slide, slideNum, lang = 'en', deckBasePath = '') {
        const card = document.createElement('article');
        card.className = 'slide-html-card';

        const h2 = document.createElement('h2');
        h2.className = 'slide-html-title';
        h2.textContent = pickFieldByLang(slide, 'title', 'titleRu', lang) || `Slide ${slideNum}`;
        card.appendChild(h2);

        const sub = pickFieldByLang(slide, 'subtitle', 'subtitleRu', lang);
        if (sub) {
            const p = document.createElement('p');
            p.className = 'slide-html-subtitle';
            p.textContent = sub;
            card.appendChild(p);
        }

        const formula = pickFieldByLang(slide, 'formula', 'formulaRu', lang);
        if (formula) {
            const fbox = document.createElement('div');
            fbox.className = 'slide-html-formula';
            fbox.textContent = formula;
            card.appendChild(fbox);
        }

        const figSrc = slide.type === 'html' ? pickFieldByLang(slide, 'src', 'srcRu', lang) : '';
        const bullets = lang === 'ru'
            ? (Array.isArray(slide.bulletsRu) && slide.bulletsRu.length ? slide.bulletsRu : slide.bullets)
            : (Array.isArray(slide.bullets) && slide.bullets.length ? slide.bullets : slide.bulletsRu);
        const hasBullets = Array.isArray(bullets) && bullets.length > 0;
        const tbl = lang === 'ru'
            ? (slide.tableRu || slide.table)
            : (slide.table || slide.tableRu);
        const hasTable = tbl && (Array.isArray(tbl.headers) || Array.isArray(tbl.rows));

        const main = document.createElement('div');
        main.className = figSrc ? 'slide-html-main has-figure' : 'slide-html-main';

        const contentCol = document.createElement('div');
        contentCol.className = 'slide-html-content';

        if (hasBullets) {
            const ul = document.createElement('ul');
            ul.className = 'slide-html-bullets';
            for (const b of bullets) {
                const li = document.createElement('li');
                li.textContent = String(b);
                ul.appendChild(li);
            }
            contentCol.appendChild(ul);
        }

        if (hasTable) {
            const wrap = document.createElement('div');
            wrap.className = 'slide-html-table-wrap';
            const tableEl = document.createElement('table');
            tableEl.className = 'slide-html-table';
            const headers = Array.isArray(tbl.headers) ? tbl.headers : [];
            if (headers.length > 0) {
                const thead = document.createElement('thead');
                const tr = document.createElement('tr');
                for (const h of headers) {
                    const th = document.createElement('th');
                    th.textContent = String(h);
                    tr.appendChild(th);
                }
                thead.appendChild(tr);
                tableEl.appendChild(thead);
            }
            if (Array.isArray(tbl.rows) && tbl.rows.length > 0) {
                const tbody = document.createElement('tbody');
                for (const row of tbl.rows) {
                    if (!Array.isArray(row)) continue;
                    const tr = document.createElement('tr');
                    row.forEach((cell, cIdx) => {
                        const td = document.createElement('td');
                        const cellStr = String(cell ?? '');
                        const badgeCls = classifyClinicalBadge(cellStr, headers[cIdx] || '');
                        if (badgeCls) {
                            const pill = document.createElement('span');
                            pill.className = `cor-pill ${badgeCls}`;
                            pill.textContent = cellStr;
                            td.className = 'is-badge-cell';
                            td.appendChild(pill);
                        } else {
                            td.textContent = cellStr;
                        }
                        tr.appendChild(td);
                    });
                    tbody.appendChild(tr);
                }
                tableEl.appendChild(tbody);
            }
            wrap.appendChild(tableEl);
            contentCol.appendChild(wrap);
        }

        main.appendChild(contentCol);

        if (figSrc) {
            const fig = document.createElement('figure');
            fig.className = 'slide-html-figure';
            const img = document.createElement('img');
            img.className = 'slide-inline-img';
            img.alt = pickFieldByLang(slide, 'caption', 'captionRu', lang) || pickFieldByLang(slide, 'title', 'titleRu', lang) || `Slide ${slideNum}`;
            img.draggable = false;
            img.loading = 'lazy';
            const primarySrc = resolveDeckAssetUrl(deckBasePath, figSrc);
            const fallbackSrc = resolveLocalFallbackUrl(deckBasePath, figSrc);
            img.src = primarySrc;
            img.addEventListener('error', () => {
                if (fallbackSrc && img.dataset.fallbackTried !== '1' && img.src !== fallbackSrc) {
                    img.dataset.fallbackTried = '1';
                    img.src = fallbackSrc;
                }
            });
            fig.appendChild(img);
            const cap = pickFieldByLang(slide, 'caption', 'captionRu', lang);
            if (cap) {
                const fc = document.createElement('figcaption');
                fc.className = 'slide-html-caption';
                fc.textContent = cap;
                fig.appendChild(fc);
            }
            main.appendChild(fig);
        }

        card.appendChild(main);

        const callout = pickFieldByLang(slide, 'callout', 'calloutRu', lang);
        if (callout) {
            const box = document.createElement('div');
            box.className = 'slide-html-callout';
            box.textContent = callout;
            card.appendChild(box);
        }
        return card;
    }

    const SlidesHelpers = {
        clampZoom,
        normalizeDeckPath,
        resolveDeckAssetUrl,
        resolveLocalFallbackUrl,
        computeSectionForSlide,
        normalizeDeckData,
        normalizeRubricId,
        getRubricMeta,
        splitTitleByKeywords,
        classifyClinicalBadge,
        buildHtmlSlideCard,
        LIBRARY_RUBRICS
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = SlidesHelpers;
    }
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        return;
    }
    window.SlidesHelpers = SlidesHelpers;

    // ── Application State ─────────────────────────────────────────────────────
    const state = {
        mode: 'hub', // 'hub' | 'player'
        lang: 'en',
        theme: 'dark',
        dimmed: false,
        contrast: false,
        cardMode: false,
        notesOpen: true,
        gridOpen: false,
        chromeHidden: false,
        decks: [],
        activeCategory: 'all',
        searchQuery: '',
        deck: null,
        deckBasePath: '',
        currentSlide: 1,
        zoom: 1,
        tx: 0,
        ty: 0,
        abortController: null
    };

    const dom = {};

    function cacheDom() {
        const ids = [
            'btn-back', 'deck-title', 'deck-subtitle', 'btn-lang', 'btn-card-mode', 'btn-theme',
            'btn-dimmer', 'btn-contrast', 'btn-grid', 'btn-notes', 'btn-fullscreen',
            'slide-counter', 'slides-hub', 'hub-search', 'hub-categories', 'hub-grid',
            'hub-empty', 'hub-empty-title', 'hub-empty-desc', 'slides-player',
            'slide-stage', 'slide-viewport', 'slide-transform-layer', 'btn-prev-slide',
            'btn-next-slide', 'zoom-toolbar', 'btn-zoom-out', 'zoom-level', 'btn-zoom-in',
            'btn-zoom-reset', 'section-bar', 'section-chips', 'progress-track',
            'progress-fill', 'notes-panel', 'notes-section-badge', 'notes-slide-title',
            'notes-bullets', 'notes-body', 'notes-refs', 'grid-overlay', 'grid-title', 'btn-grid-close',
            'grid-list', 'slides-status', 'status-spinner', 'status-title', 'status-desc',
            'status-actions', 'btn-retry', 'btn-status-hub'
        ];
        for (const id of ids) dom[id] = document.getElementById(id);
    }

    function t(key) {
        return (I18N[state.lang] && I18N[state.lang][key]) || I18N.en[key] || key;
    }

    function pickLang(obj, enKey, ruKey) {
        if (!obj) return '';
        if (state.lang === 'ru') return obj[ruKey] || obj[enKey] || '';
        return obj[enKey] || obj[ruKey] || '';
    }

    // ── Preferences & Persistence ─────────────────────────────────────────────
    function loadPreferences() {
        try {
            const params = new URLSearchParams(window.location.search);
            const urlLang = params.get('lang');
            const savedLang = localStorage.getItem('starley_slides_lang') || localStorage.getItem('preferredLang');
            if (urlLang === 'ru' || urlLang === 'en') {
                state.lang = urlLang;
            } else if (savedLang && savedLang.toLowerCase().startsWith('ru')) {
                state.lang = 'ru';
            }

            const savedTheme = localStorage.getItem('starley_slides_theme');
            if (THEMES.includes(savedTheme)) state.theme = savedTheme;

            const savedNotes = localStorage.getItem('starley_slides_notes');
            if (savedNotes === 'false') state.notesOpen = false;
        } catch {
            // Storage disabled
        }
        applyTheme();
        applyNotesVisibility();
        updateLangButton();
    }

    function applyTheme() {
        document.documentElement.setAttribute('data-theme', state.theme);
        document.documentElement.lang = state.lang;
        const themeMeta = document.querySelector('meta[name="theme-color"]');
        if (themeMeta) {
            themeMeta.content = state.theme === 'light' ? '#f1f5f9' : (state.theme === 'oled' ? '#000000' : '#0b0f17');
        }
        if (dom['btn-theme']) {
            dom['btn-theme'].title = `Theme: ${state.theme.toUpperCase()}`;
        }
    }

    function cycleTheme() {
        const idx = (THEMES.indexOf(state.theme) + 1) % THEMES.length;
        state.theme = THEMES[idx];
        try { localStorage.setItem('starley_slides_theme', state.theme); } catch { /* ignore */ }
        applyTheme();
    }

    function updateLangButton() {
        if (dom['btn-lang']) dom['btn-lang'].textContent = state.lang.toUpperCase();
    }

    function toggleLanguage() {
        state.lang = state.lang === 'en' ? 'ru' : 'en';
        try { localStorage.setItem('starley_slides_lang', state.lang); } catch { /* ignore */ }
        updateLangButton();
        applyTheme();
        if (state.mode === 'hub') {
            renderHub();
        } else if (state.deck) {
            renderHeaderTitles();
            renderSections();
            renderSlide(state.currentSlide);
            if (state.gridOpen) renderGrid();
        }
    }

    function applyNotesVisibility() {
        document.body.classList.toggle('notes-collapsed', !state.notesOpen);
        document.body.classList.toggle('force-notes-landscape', state.notesOpen);
        if (dom['btn-notes']) {
            dom['btn-notes'].setAttribute('aria-expanded', state.notesOpen ? 'true' : 'false');
            dom['btn-notes'].classList.toggle('player-only-active', state.notesOpen);
        }
    }

    function toggleNotes() {
        state.notesOpen = !state.notesOpen;
        try { localStorage.setItem('starley_slides_notes', String(state.notesOpen)); } catch { /* ignore */ }
        applyNotesVisibility();
    }

    function toggleDimmer() {
        state.dimmed = !state.dimmed;
        document.body.classList.toggle('slide-dimmed', state.dimmed);
        if (dom['btn-dimmer']) dom['btn-dimmer'].setAttribute('aria-pressed', String(state.dimmed));
    }

    function toggleContrast() {
        state.contrast = !state.contrast;
        document.body.classList.toggle('slide-contrast', state.contrast);
        if (dom['btn-contrast']) dom['btn-contrast'].setAttribute('aria-pressed', String(state.contrast));
    }

    function toggleCardMode() {
        state.cardMode = !state.cardMode;
        if (dom['btn-card-mode']) dom['btn-card-mode'].setAttribute('aria-pressed', String(state.cardMode));
        if (state.mode === 'player' && state.deck) {
            resetZoom();
            renderSlide(state.currentSlide);
        }
    }

    // ── Status Overlay ────────────────────────────────────────────────────────
    function showStatus(loading, titleText, descText, showActions) {
        dom['slides-status'].classList.remove('hidden');
        dom['status-spinner'].classList.toggle('hidden', !loading);
        dom['status-title'].textContent = titleText;
        dom['status-desc'].textContent = descText || '';
        dom['status-actions'].classList.toggle('hidden', !showActions);
    }

    function hideStatus() {
        dom['slides-status'].classList.add('hidden');
    }

    // ── Hub View ──────────────────────────────────────────────────────────────
    async function loadHub() {
        state.mode = 'hub';
        document.body.classList.add('mode-hub');
        document.body.classList.remove('mode-player');
        dom['slides-player'].classList.add('hidden');
        dom['slides-hub'].classList.remove('hidden');

        showStatus(true, t('loading'), '', false);
        try {
            const resp = await fetch('./data/presentations/presentations-index.json', { cache: 'no-cache' });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const data = await resp.json();
            state.decks = Array.isArray(data.presentations) ? data.presentations : [];
            hideStatus();
            renderHub();
        } catch (err) {
            console.warn('[Slides] Could not load presentations-index.json:', err);
            state.decks = [];
            hideStatus();
            renderHub();
        }
    }

    function renderHub() {
        document.documentElement.removeAttribute('data-rubric');
        dom['deck-title'].textContent = t('presentations');
        dom['deck-subtitle'].textContent = t('librarySubtitle');
        dom['hub-search'].placeholder = t('searchPlaceholder');
        dom['hub-empty-title'].textContent = t('emptyTitle');
        dom['hub-empty-desc'].textContent = t('emptyDesc');

        const categories = [
            { id: 'all', label: t('allCategories'), count: state.decks.length },
            ...LIBRARY_RUBRICS.map(r => ({
                id: r.id,
                label: state.lang === 'ru' ? r.ru : r.en,
                count: state.decks.filter(d => normalizeRubricId(d.category) === r.id).length
            }))
        ];
        const catFrag = document.createDocumentFragment();
        for (const cat of categories) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `hub-cat-chip${state.activeCategory === cat.id ? ' active' : ''}${cat.count === 0 && cat.id !== 'all' ? ' is-empty' : ''}`;
            if (cat.id !== 'all') btn.dataset.rubric = cat.id;
            const dot = document.createElement('span');
            dot.className = 'hub-cat-dot';
            const lbl = document.createElement('span');
            lbl.textContent = `${cat.label} (${cat.count})`;
            btn.append(dot, lbl);
            btn.addEventListener('click', () => {
                state.activeCategory = cat.id;
                renderHub();
            });
            catFrag.appendChild(btn);
        }
        dom['hub-categories'].replaceChildren(catFrag);

        const q = state.searchQuery.trim().toLowerCase();
        const filtered = state.decks.filter(d => {
            if (state.activeCategory !== 'all' && normalizeRubricId(d.category) !== state.activeCategory) return false;
            if (!q) return true;
            const hay = [d.title, d.titleRu, d.category, getRubricMeta(d.category, 'en'), getRubricMeta(d.category, 'ru'), ...(d.tags || [])].join(' ').toLowerCase();
            return hay.includes(q);
        });

        dom['hub-grid'].replaceChildren();
        if (filtered.length === 0) {
            dom['hub-empty'].classList.remove('hidden');
            return;
        }
        dom['hub-empty'].classList.add('hidden');

        // Group filtered decks by rubric order
        const grouped = new Map();
        for (const item of filtered) {
            const rid = normalizeRubricId(item.category);
            if (!grouped.has(rid)) grouped.set(rid, []);
            grouped.get(rid).push(item);
        }

        const frag = document.createDocumentFragment();
        const orderedRubrics = [
            ...LIBRARY_RUBRICS.map(r => r.id).filter(id => grouped.has(id)),
            ...[...grouped.keys()].filter(id => !LIBRARY_RUBRICS.some(r => r.id === id))
        ];

        for (const rid of orderedRubrics) {
            const section = document.createElement('section');
            section.className = 'hub-rubric';
            section.dataset.rubric = rid;

            const heading = document.createElement('h2');
            heading.className = 'hub-rubric-title';
            const rDot = document.createElement('span');
            rDot.className = 'hub-cat-dot';
            const rTitle = document.createElement('span');
            rTitle.textContent = getRubricMeta(rid, state.lang);
            heading.append(rDot, rTitle);
            section.appendChild(heading);

            const grid = document.createElement('div');
            grid.className = 'hub-rubric-grid';

            for (const item of grouped.get(rid)) {
                const card = document.createElement('a');
                card.className = 'hub-card';
                card.dataset.rubric = rid;
                card.href = `slides.html?deck=${encodeURIComponent(item.id)}`;

                const meta = document.createElement('div');
                meta.className = 'hub-card-meta';
                const langSpan = document.createElement('span');
                langSpan.textContent = Array.isArray(item.languages) && item.languages.length
                    ? item.languages.map(l => l.toUpperCase()).join(' / ')
                    : String(item.sourceType || 'deck').toUpperCase();
                const countSpan = document.createElement('span');
                countSpan.textContent = `${item.slideCount || '?'} ${t('slidesWord')}`;
                meta.append(langSpan, countSpan);

                const titleEl = document.createElement('h3');
                titleEl.className = 'hub-card-title';
                renderHighlightedText(titleEl, pickLang(item, 'title', 'titleRu'), item.keywords);

                card.append(meta, titleEl);

                if (Array.isArray(item.tags) && item.tags.length > 0) {
                    const tagsEl = document.createElement('div');
                    tagsEl.className = 'hub-card-tags';
                    for (const tag of item.tags.slice(0, 5)) {
                        const chip = document.createElement('span');
                        chip.className = 'hub-tag';
                        chip.textContent = `#${tag}`;
                        tagsEl.appendChild(chip);
                    }
                    card.appendChild(tagsEl);
                }
                grid.appendChild(card);
            }
            section.appendChild(grid);
            frag.appendChild(section);
        }
        dom['hub-grid'].appendChild(frag);
    }

    // ── Deck Loading ──────────────────────────────────────────────────────────
    async function loadDeck(deckId, bookParam, initialSlide) {
        state.mode = 'player';
        document.body.classList.add('mode-player');
        document.body.classList.remove('mode-hub');
        dom['slides-hub'].classList.add('hidden');
        dom['slides-player'].classList.remove('hidden');

        showStatus(true, t('loading'), '', false);

        try {
            let deckJsonPath = '';
            let bookBase = '';

            if (deckId) {
                const idxResp = await fetch('./data/presentations/presentations-index.json', { cache: 'no-cache' });
                if (idxResp.ok) {
                    const idxData = await idxResp.json();
                    const found = (idxData.presentations || []).find(p => p.id === deckId);
                    if (found) {
                        deckJsonPath = normalizeDeckPath(found.bookPath, found.deckPath);
                        bookBase = found.bookPath || deckJsonPath.replace(/\/slides\/deck\.json$/, '').replace(/\/deck\.json$/, '');
                    }
                }
                if (!deckJsonPath) {
                    deckJsonPath = `books/lectures/${deckId}/slides/deck.json`;
                    bookBase = `books/lectures/${deckId}`;
                }
            } else if (bookParam) {
                deckJsonPath = normalizeDeckPath(bookParam);
                bookBase = bookParam.replace(/\/+$/, '').replace(/\/slides\/deck\.json$/, '').replace(/\/deck\.json$/, '');
            }

            const resp = await fetch(`./${deckJsonPath}`, { cache: 'no-cache' });
            if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${deckJsonPath}`);
            const rawDeck = await resp.json();

            state.deck = normalizeDeckData(rawDeck, deckId || bookParam);
            state.deckBasePath = rawDeck.assetBasePath || bookBase;

            let start = Number(initialSlide);
            if (!Number.isFinite(start) || start < 1) {
                try {
                    const saved = Number(localStorage.getItem(`starley_slides_progress_${state.deck.id}`));
                    if (Number.isFinite(saved) && saved >= 1) start = saved;
                } catch { /* ignore */ }
            }
            if (!Number.isFinite(start) || start < 1 || start > state.deck.slides.length) {
                start = 1;
            }

            hideStatus();
            renderHeaderTitles();
            renderSections();
            goToSlide(start, false);
        } catch (err) {
            console.error('[Slides] Failed to load deck:', err);
            dom['btn-retry'].textContent = t('retry');
            dom['btn-status-hub'].textContent = t('allDecks');
            showStatus(false, t('loadErrorTitle'), `${t('loadErrorDesc')} (${err.message})`, true);
        }
    }

    function renderHeaderTitles() {
        if (!state.deck) return;
        const title = pickLang(state.deck, 'title', 'titleRu');
        const sub = pickLang(state.deck, 'subtitle', 'subtitleRu');
        if (state.deck.category) {
            document.documentElement.dataset.rubric = normalizeRubricId(state.deck.category);
        }
        renderHighlightedText(dom['deck-title'], title, state.deck.keywords);
        dom['deck-subtitle'].textContent = sub || t('librarySubtitle');
        document.title = `${title} — Starley Medical Library`;
        const editLink = document.getElementById('btn-open-editor');
        if (editLink) editLink.href = `slides-editor.html?deck=${encodeURIComponent(state.deck.id)}`;
    }

    function renderSections() {
        if (!state.deck) return;
        const frag = document.createDocumentFragment();
        for (const sec of state.deck.sections) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'section-chip';
            btn.dataset.startSlide = String(sec.startSlide);
            btn.textContent = pickLang(sec, 'title', 'titleRu');
            btn.addEventListener('click', () => goToSlide(Number(sec.startSlide)));
            frag.appendChild(btn);
        }
        dom['section-chips'].replaceChildren(frag);
        dom['section-bar'].classList.toggle('hidden', state.deck.slides.length <= 1);
    }

    // ── Slide Rendering & Navigation ──────────────────────────────────────────
    function goToSlide(num, updateUrl = true) {
        if (!state.deck || state.deck.slides.length === 0) return;
        const total = state.deck.slides.length;
        const target = Math.min(total, Math.max(1, Math.round(num)));
        state.currentSlide = target;
        resetZoom();
        renderSlide(target);

        try {
            localStorage.setItem(`starley_slides_progress_${state.deck.id}`, String(target));
        } catch { /* ignore */ }

        if (updateUrl && window.history && window.history.replaceState) {
            const url = new URL(window.location.href);
            url.searchParams.set('slide', String(target));
            window.history.replaceState(null, '', url.toString());
        }
    }

    function renderSlide(slideNum) {
        const slide = state.deck.slides[slideNum - 1];
        const total = state.deck.slides.length;
        if (!slide) return;

        dom['slide-counter'].textContent = `${slideNum} / ${total}`;
        dom['btn-prev-slide'].disabled = slideNum <= 1;
        dom['btn-next-slide'].disabled = slideNum >= total;

        const pct = total > 1 ? ((slideNum - 1) / (total - 1)) * 100 : 100;
        dom['progress-fill'].style.width = `${pct}%`;
        dom['progress-track'].setAttribute('aria-valuemax', String(total));
        dom['progress-track'].setAttribute('aria-valuenow', String(slideNum));

        // Update active section chip
        const sec = computeSectionForSlide(state.deck.sections, slideNum);
        dom['section-chips'].querySelectorAll('.section-chip').forEach(chip => {
            const active = sec && Number(chip.dataset.startSlide) === Number(sec.startSlide);
            chip.classList.toggle('active', Boolean(active));
        });

        // Build slide content safely
        const layer = dom['slide-transform-layer'];
        layer.replaceChildren();

        const bullets = state.lang === 'ru'
            ? (slide.bulletsRu || slide.bullets)
            : (slide.bullets || slide.bulletsRu);
        const hasBullets = Array.isArray(bullets) && bullets.length > 0;
        if (dom['btn-card-mode']) {
            dom['btn-card-mode'].classList.toggle('hidden', !(slide.type === 'image' && hasBullets));
        }

        const renderHtmlCard = () => {
            layer.appendChild(buildHtmlSlideCard(slide, slideNum, state.lang, state.deckBasePath));
        };

        if (slide.type === 'image' && !(state.cardMode && hasBullets)) {
            const slideSrc = pickLang(slide, 'src', 'srcRu') || slide.src;
            const frame = document.createElement('div');
            frame.className = 'slide-media-frame';
            const img = document.createElement('img');
            img.className = 'slide-img';
            img.alt = pickLang(slide, 'title', 'titleRu') || `Slide ${slideNum}`;
            img.draggable = false;
            const primarySrc = resolveDeckAssetUrl(state.deckBasePath, slideSrc);
            const localFallback = resolveLocalFallbackUrl(state.deckBasePath, slideSrc);
            img.src = primarySrc;
            img.addEventListener('error', () => {
                if (localFallback && img.dataset.fallbackTried !== '1' && img.src !== localFallback) {
                    img.dataset.fallbackTried = '1';
                    img.src = localFallback;
                }
            });
            frame.appendChild(img);
            layer.appendChild(frame);
        } else if (slide.type === 'iframe' && slide.iframeUrl) {
            const iframe = document.createElement('iframe');
            iframe.className = 'slide-iframe';
            const sep = slide.iframeUrl.includes('?') ? '&' : '?';
            iframe.src = `${slide.iframeUrl}${sep}lang=${state.lang}`;
            iframe.title = pickLang(slide, 'title', 'titleRu') || `Interactive Slide ${slideNum}`;
            iframe.loading = 'lazy';
            layer.appendChild(iframe);
        } else {
            renderHtmlCard();
        }

        // Preload adjacent image slide for instant swipe
        preloadNeighbor(slideNum + 1);
        preloadNeighbor(slideNum - 1);

        // Render Speaker Notes & Refs
        dom['notes-section-badge'].textContent = sec ? pickLang(sec, 'title', 'titleRu') : '';
        dom['notes-slide-title'].textContent = pickLang(slide, 'title', 'titleRu') || `Slide ${slideNum}`;

        if (dom['notes-bullets']) {
            dom['notes-bullets'].replaceChildren();
            if (slide.type === 'image' && hasBullets && !state.cardMode) {
                dom['notes-bullets'].classList.remove('hidden');
                for (const b of bullets) {
                    const li = document.createElement('li');
                    li.textContent = String(b);
                    dom['notes-bullets'].appendChild(li);
                }
            } else {
                dom['notes-bullets'].classList.add('hidden');
            }
        }

        const notesText = pickLang(slide, 'notes', 'notesRu');
        dom['notes-body'].classList.toggle('notes-empty', !notesText && !(hasBullets && slide.type === 'image'));
        dom['notes-body'].textContent = notesText || (hasBullets && slide.type === 'image' ? '' : t('noNotes'));

        const refsEl = dom['notes-refs'];
        refsEl.replaceChildren();
        if (Array.isArray(slide.refs) && slide.refs.length > 0) {
            refsEl.classList.remove('hidden');
            for (const ref of slide.refs) {
                const a = document.createElement('a');
                a.className = 'notes-ref-link';
                a.href = ref.href || '#';
                a.textContent = pickLang(ref, 'label', 'labelRu') || ref.href;
                refsEl.appendChild(a);
            }
        } else {
            refsEl.classList.add('hidden');
        }
    }

    function preloadNeighbor(slideNum) {
        if (!state.deck || slideNum < 1 || slideNum > state.deck.slides.length) return;
        const s = state.deck.slides[slideNum - 1];
        if (s && s.type === 'image' && s.src) {
            const img = new Image();
            img.src = resolveDeckAssetUrl(state.deckBasePath, s.src);
        }
    }

    // ── Grid Overview ─────────────────────────────────────────────────────────
    function openGrid() {
        if (!state.deck) return;
        state.gridOpen = true;
        dom['grid-title'].textContent = t('allSlides');
        dom['grid-overlay'].classList.remove('hidden');
        dom['btn-grid'].setAttribute('aria-expanded', 'true');
        renderGrid();
    }

    function closeGrid() {
        state.gridOpen = false;
        dom['grid-overlay'].classList.add('hidden');
        dom['btn-grid'].setAttribute('aria-expanded', 'false');
    }

    function renderGrid() {
        if (!state.deck) return;
        const frag = document.createDocumentFragment();
        state.deck.slides.forEach((slide, idx) => {
            const num = idx + 1;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `grid-item${num === state.currentSlide ? ' active' : ''}`;
            btn.addEventListener('click', () => {
                closeGrid();
                goToSlide(num);
            });

            if (slide.type === 'image' && (slide.thumb || slide.thumbRu || slide.src || slide.srcRu)) {
                const thumbSrc = pickLang(slide, 'thumb', 'thumbRu') || pickLang(slide, 'src', 'srcRu') || slide.thumb || slide.src;
                const img = document.createElement('img');
                img.className = 'grid-thumb';
                img.loading = 'lazy';
                img.alt = `Slide ${num}`;
                img.src = resolveDeckAssetUrl(state.deckBasePath, thumbSrc);
                btn.appendChild(img);
            } else {
                const ph = document.createElement('div');
                ph.className = 'grid-thumb-placeholder';
                ph.textContent = slide.type === 'iframe' ? `🎛️ #${num}` : `#${num}`;
                btn.appendChild(ph);
            }

            const title = document.createElement('span');
            title.className = 'grid-item-title';
            title.textContent = `${num}. ${pickLang(slide, 'title', 'titleRu') || `Slide ${num}`}`;
            btn.appendChild(title);
            frag.appendChild(btn);
        });
        dom['grid-list'].replaceChildren(frag);
    }

    // ── Zoom & Pan Engine ─────────────────────────────────────────────────────
    function applyTransform() {
        dom['slide-transform-layer'].style.transform = `translate3d(${state.tx}px, ${state.ty}px, 0) scale(${state.zoom})`;
        dom['zoom-level'].textContent = `${Math.round(state.zoom * 100)}%`;
    }

    function resetZoom() {
        state.zoom = 1;
        state.tx = 0;
        state.ty = 0;
        applyTransform();
    }

    function zoomAt(targetScale, originX, originY) {
        const nextScale = clampZoom(targetScale);
        if (nextScale <= 1.01) {
            resetZoom();
            return;
        }
        const rect = dom['slide-viewport'].getBoundingClientRect();
        const cx = Number.isFinite(originX) ? originX - rect.left : rect.width / 2;
        const cy = Number.isFinite(originY) ? originY - rect.top : rect.height / 2;
        const ratio = nextScale / state.zoom;

        state.tx = cx - (cx - state.tx) * ratio;
        state.ty = cy - (cy - state.ty) * ratio;
        state.zoom = nextScale;
        applyTransform();
    }

    // ── Fullscreen ────────────────────────────────────────────────────────────
    function toggleFullscreen() {
        const root = document.documentElement;
        if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
            document.body.classList.remove('css-fullscreen');
        } else if (root.requestFullscreen) {
            root.requestFullscreen().catch(() => {
                document.body.classList.toggle('css-fullscreen');
            });
        } else {
            document.body.classList.toggle('css-fullscreen');
        }
    }

    // ── Events & Gestures ─────────────────────────────────────────────────────
    function bindEvents() {
        if (state.abortController) state.abortController.abort();
        state.abortController = new AbortController();
        const { signal } = state.abortController;

        dom['btn-back'].addEventListener('click', () => {
            if (state.mode === 'player' && new URLSearchParams(window.location.search).get('from') !== 'library') {
                window.location.href = 'slides.html';
            } else {
                window.location.href = 'index.html';
            }
        }, { signal });

        dom['btn-lang'].addEventListener('click', toggleLanguage, { signal });
        if (dom['btn-card-mode']) dom['btn-card-mode'].addEventListener('click', toggleCardMode, { signal });
        dom['btn-theme'].addEventListener('click', cycleTheme, { signal });
        dom['btn-dimmer'].addEventListener('click', toggleDimmer, { signal });
        dom['btn-contrast'].addEventListener('click', toggleContrast, { signal });
        dom['btn-notes'].addEventListener('click', toggleNotes, { signal });
        dom['btn-grid'].addEventListener('click', () => (state.gridOpen ? closeGrid() : openGrid()), { signal });
        dom['btn-grid-close'].addEventListener('click', closeGrid, { signal });
        dom['btn-fullscreen'].addEventListener('click', toggleFullscreen, { signal });
        dom['btn-prev-slide'].addEventListener('click', () => goToSlide(state.currentSlide - 1), { signal });
        dom['btn-next-slide'].addEventListener('click', () => goToSlide(state.currentSlide + 1), { signal });

        dom['btn-zoom-in'].addEventListener('click', () => zoomAt(state.zoom * 1.35), { signal });
        dom['btn-zoom-out'].addEventListener('click', () => zoomAt(state.zoom / 1.35), { signal });
        dom['btn-zoom-reset'].addEventListener('click', resetZoom, { signal });

        dom['btn-retry'].addEventListener('click', () => window.location.reload(), { signal });

        dom['hub-search'].addEventListener('input', (e) => {
            state.searchQuery = e.target.value;
            renderHub();
        }, { signal });

        dom['progress-track'].addEventListener('click', (e) => {
            if (!state.deck || state.deck.slides.length <= 1) return;
            const rect = dom['progress-track'].getBoundingClientRect();
            const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
            const slideNum = Math.round(ratio * (state.deck.slides.length - 1)) + 1;
            goToSlide(slideNum);
        }, { signal });

        // Wheel zoom
        dom['slide-viewport'].addEventListener('wheel', (e) => {
            if (state.mode !== 'player') return;
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.18 : 0.85;
            zoomAt(state.zoom * factor, e.clientX, e.clientY);
        }, { passive: false, signal });

        // Double click / double tap zoom
        dom['slide-viewport'].addEventListener('dblclick', (e) => {
            if (state.mode !== 'player') return;
            if (state.zoom > 1.05) resetZoom();
            else zoomAt(2.5, e.clientX, e.clientY);
        }, { signal });

        // Touch swipe & pinch
        let touchMode = null; // 'swipe' | 'pan' | 'pinch'
        let startX = 0, startY = 0, startTx = 0, startTy = 0;
        let pinchDist = 0, pinchScale = 1;

        dom['slide-viewport'].addEventListener('touchstart', (e) => {
            if (state.mode !== 'player') return;
            if (e.touches.length === 2) {
                touchMode = 'pinch';
                pinchDist = Math.hypot(
                    e.touches[0].clientX - e.touches[1].clientX,
                    e.touches[0].clientY - e.touches[1].clientY
                );
                pinchScale = state.zoom;
            } else if (e.touches.length === 1) {
                startX = e.touches[0].clientX;
                startY = e.touches[0].clientY;
                startTx = state.tx;
                startTy = state.ty;
                touchMode = state.zoom > 1.05 ? 'pan' : 'swipe';
            }
        }, { passive: true, signal });

        dom['slide-viewport'].addEventListener('touchmove', (e) => {
            if (touchMode === 'pinch' && e.touches.length === 2 && pinchDist > 0) {
                e.preventDefault();
                const dist = Math.hypot(
                    e.touches[0].clientX - e.touches[1].clientX,
                    e.touches[0].clientY - e.touches[1].clientY
                );
                const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
                const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
                zoomAt(pinchScale * (dist / pinchDist), midX, midY);
            } else if (touchMode === 'pan' && e.touches.length === 1) {
                e.preventDefault();
                state.tx = startTx + (e.touches[0].clientX - startX);
                state.ty = startTy + (e.touches[0].clientY - startY);
                applyTransform();
            }
        }, { passive: false, signal });

        dom['slide-viewport'].addEventListener('touchend', (e) => {
            if (touchMode === 'swipe' && e.changedTouches.length === 1) {
                const dx = e.changedTouches[0].clientX - startX;
                const dy = e.changedTouches[0].clientY - startY;
                if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                    if (dx < 0) goToSlide(state.currentSlide + 1);
                    else goToSlide(state.currentSlide - 1);
                }
            }
            touchMode = null;
        }, { passive: true, signal });

        // Mouse drag when zoomed
        let mouseDragging = false, mStartX = 0, mStartY = 0, mTx = 0, mTy = 0;
        dom['slide-viewport'].addEventListener('mousedown', (e) => {
            if (state.mode !== 'player' || state.zoom <= 1.05 || e.button !== 0) return;
            mouseDragging = true;
            mStartX = e.clientX;
            mStartY = e.clientY;
            mTx = state.tx;
            mTy = state.ty;
        }, { signal });

        window.addEventListener('mousemove', (e) => {
            if (!mouseDragging) return;
            state.tx = mTx + (e.clientX - mStartX);
            state.ty = mTy + (e.clientY - mStartY);
            applyTransform();
        }, { signal });

        window.addEventListener('mouseup', () => { mouseDragging = false; }, { signal });

        // Keyboard shortcuts
        window.addEventListener('keydown', (e) => {
            if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
            if (state.mode !== 'player') return;

            if (e.key === 'Escape') {
                if (state.gridOpen) { closeGrid(); return; }
                if (state.zoom > 1.05) { resetZoom(); return; }
                if (document.body.classList.contains('css-fullscreen')) {
                    document.body.classList.remove('css-fullscreen');
                    return;
                }
            }
            if (state.gridOpen) return;

            switch (e.key) {
                case 'ArrowRight':
                case 'PageDown':
                case ' ':
                    e.preventDefault();
                    goToSlide(state.currentSlide + 1);
                    break;
                case 'ArrowLeft':
                case 'PageUp':
                    e.preventDefault();
                    goToSlide(state.currentSlide - 1);
                    break;
                case 'Home':
                    e.preventDefault();
                    goToSlide(1);
                    break;
                case 'End':
                    e.preventDefault();
                    if (state.deck) goToSlide(state.deck.slides.length);
                    break;
                case 'f':
                case 'F':
                    toggleFullscreen();
                    break;
                case 'g':
                case 'G':
                    openGrid();
                    break;
                case 'n':
                case 'N':
                    toggleNotes();
                    break;
                case 'c':
                case 'C':
                    toggleContrast();
                    break;
                case 'd':
                case 'D':
                    toggleDimmer();
                    break;
                case 't':
                case 'T':
                    toggleCardMode();
                    break;
            }
        }, { signal });
    }

    // ── Boot ──────────────────────────────────────────────────────────────────
    document.addEventListener('DOMContentLoaded', () => {
        if (!document.getElementById('slides-app')) return;
        cacheDom();
        loadPreferences();
        bindEvents();

        const params = new URLSearchParams(window.location.search);
        const deckId = params.get('deck');
        const bookParam = params.get('book');
        const slideParam = params.get('slide');

        if (deckId || bookParam) {
            loadDeck(deckId, bookParam, slideParam);
        } else {
            loadHub();
        }
    });
})(typeof window !== 'undefined' ? window : globalThis);
