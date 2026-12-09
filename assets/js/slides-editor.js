/**
 * assets/js/slides-editor.js
 * Bilingual (EN/RU) Presentation & Deck Editor for Starley Medical Library.
 */
(function (globalScope) {
    'use strict';

    const RUBRIC_FOLDER_MAP = {
        cardiac_surgery: 'cardiac-surgery',
        icu: 'icu',
        cardiology: 'cardiology',
        cardiac_echo: 'cardiac-echo',
        ecg: 'ecg',
        anatomy: 'anatomy',
        thoracic_surgery: 'thoracic-surgery',
        cardiovascular_system: 'cardiovascular-system',
        drugs: 'drugs',
        guidelines: 'guidelines',
        summary: 'summary',
        work: 'work'
    };

    function createEmptyDeck(id, category) {
        const cleanId = String(id || 'new-lecture').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'new-lecture';
        const cat = category || 'cardiac_surgery';
        return {
            id: cleanId,
            title: 'New Presentation',
            titleRu: 'Новая презентация',
            subtitle: '',
            subtitleRu: '',
            authors: ['Starley Medical Library'],
            category: cat,
            keywords: [],
            sourceType: 'library',
            aspectRatio: '16:9',
            sources: [],
            sections: [
                { id: 'intro', title: 'Introduction', titleRu: 'Введение', startSlide: 1 }
            ],
            slides: [
                {
                    index: 1,
                    type: 'html',
                    sectionId: 'intro',
                    title: 'Title Slide',
                    titleRu: 'Титульный слайд',
                    subtitle: '',
                    subtitleRu: '',
                    bullets: ['Key clinical point 1'],
                    bulletsRu: ['Ключевой клинический тезис 1'],
                    notes: '',
                    notesRu: '',
                    refs: []
                }
            ]
        };
    }

    function defaultDeckPath(id, category) {
        const folder = RUBRIC_FOLDER_MAP[category] || 'summary';
        const slug = String(id || 'new-lecture').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'new-lecture';
        return `books/presentations/${folder}/${slug}/slides/deck.json`;
    }

    function reindexSlides(slides) {
        return (slides || []).map((s, idx) => ({ ...s, index: idx + 1 }));
    }

    function parseCsvList(str) {
        return String(str || '').split(',').map(x => x.trim()).filter(Boolean);
    }

    function parseLines(str) {
        return String(str || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    }

    const SlidesEditorHelpers = {
        RUBRIC_FOLDER_MAP,
        createEmptyDeck,
        defaultDeckPath,
        reindexSlides,
        parseCsvList,
        parseLines
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = SlidesEditorHelpers;
    }
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        return;
    }
    window.SlidesEditorHelpers = SlidesEditorHelpers;

    const H = window.SlidesHelpers;
    const THEMES = ['dark', 'oled', 'light'];

    const state = {
        lang: 'en',
        theme: 'dark',
        previewCardMode: false,
        indexEntries: [],
        deck: null,
        deckPath: '',
        tags: [],
        activeSlideIdx: 0,
        books: [],
        chaptersCache: new Map(),
        interactiveWidgets: [],
        abortController: null
    };

    const dom = {};

    function cacheDom() {
        const ids = [
            'se-status-pill', 'se-deck-select', 'se-btn-new-deck', 'se-import-file',
            'se-btn-lang', 'se-btn-theme', 'se-btn-save', 'se-btn-download-deck',
            'se-btn-open-player', 'se-meta-id', 'se-meta-category', 'se-meta-title',
            'se-meta-title-ru', 'se-meta-sub', 'se-meta-sub-ru', 'se-meta-keywords',
            'se-meta-tags', 'se-meta-source-type', 'se-meta-deck-path',
            'se-sections-count', 'se-sections-list', 'se-btn-add-section',
            'se-slides-count', 'se-btn-add-html', 'se-btn-add-img', 'se-btn-add-iframe',
            'se-slides-list', 'se-active-slide-badge', 'se-btn-slide-up',
            'se-btn-slide-down', 'se-btn-slide-dup', 'se-btn-slide-del',
            'se-slide-type', 'se-slide-section', 'se-group-image', 'se-group-iframe', 'se-group-html',
            'se-slide-src', 'se-slide-src-ru', 'se-slide-thumb', 'se-slide-thumb-ru',
            'se-html-src', 'se-html-src-ru', 'se-slide-formula', 'se-slide-formula-ru',
            'se-slide-caption', 'se-slide-caption-ru', 'se-slide-table', 'se-slide-table-ru',
            'se-interactive-preset', 'se-slide-iframe', 'se-slide-title',
            'se-slide-title-ru', 'se-slide-sub', 'se-slide-sub-ru', 'se-slide-bullets',
            'se-slide-bullets-ru', 'se-slide-callout', 'se-slide-callout-ru',
            'se-slide-notes', 'se-slide-notes-ru', 'se-btn-add-ref', 'se-pick-book',
            'se-pick-chapter', 'se-btn-insert-chapter', 'se-refs-list',
            'se-prev-card-toggle', 'se-prev-deck-title', 'se-prev-canvas',
            'se-prev-section', 'se-prev-slide-title', 'se-prev-bullets',
            'se-prev-notes', 'se-prev-refs'
        ];
        for (const id of ids) dom[id] = document.getElementById(id);
    }

    function setStatus(text, tone) {
        if (!dom['se-status-pill']) return;
        dom['se-status-pill'].textContent = text;
        dom['se-status-pill'].className = 'se-status-pill' + (tone ? ` is-${tone}` : '');
    }

    function pickLang(obj, enKey, ruKey) {
        if (!obj) return '';
        return state.lang === 'ru' ? (obj[ruKey] || obj[enKey] || '') : (obj[enKey] || obj[ruKey] || '');
    }

    function populateRubricSelect() {
        const frag = document.createDocumentFragment();
        const rubrics = H ? H.LIBRARY_RUBRICS : [];
        for (const r of rubrics) {
            const opt = document.createElement('option');
            opt.value = r.id;
            opt.textContent = `${r.en} / ${r.ru}`;
            frag.appendChild(opt);
        }
        dom['se-meta-category'].replaceChildren(frag);
    }

    async function loadRegistryAndResources() {
        try {
            const resp = await fetch('./data/presentations/presentations-index.json', { cache: 'no-cache' });
            if (resp.ok) {
                const data = await resp.json();
                state.indexEntries = Array.isArray(data.presentations) ? data.presentations : [];
            }
        } catch {
            state.indexEntries = [];
        }
        renderDeckSelector();

        // Optional helpers: library books & interactive widgets
        fetch('./library.json', { cache: 'no-cache' })
            .then(r => (r.ok ? r.json() : null))
            .then(lib => {
                if (!lib || !Array.isArray(lib.categories)) return;
                state.books = [];
                for (const c of lib.categories) {
                    for (const b of c.books || []) {
                        state.books.push({ path: `${c.path}/${b.folder}`, label: `${c.title}: ${b.folder}` });
                    }
                }
                const frag = document.createDocumentFragment();
                const def = document.createElement('option');
                def.value = '';
                def.textContent = 'Pick book...';
                frag.appendChild(def);
                for (const bk of state.books) {
                    const opt = document.createElement('option');
                    opt.value = bk.path;
                    opt.textContent = bk.label;
                    frag.appendChild(opt);
                }
                dom['se-pick-book'].replaceChildren(frag);
            })
            .catch(() => {});

        fetch('./data/interactive/interactive-index.json', { cache: 'no-cache' })
            .then(r => (r.ok ? r.json() : null))
            .then(list => {
                if (!Array.isArray(list)) return;
                state.interactiveWidgets = list;
                const frag = document.createDocumentFragment();
                const def = document.createElement('option');
                def.value = '';
                def.textContent = 'Choose registered widget...';
                frag.appendChild(def);
                for (const w of list) {
                    const opt = document.createElement('option');
                    opt.value = `${w.path}?embed=1`;
                    opt.textContent = `${w.titleEn} (${w.id})`;
                    frag.appendChild(opt);
                }
                dom['se-interactive-preset'].replaceChildren(frag);
            })
            .catch(() => {});
    }

    function renderDeckSelector() {
        const frag = document.createDocumentFragment();
        if (state.indexEntries.length === 0) {
            const opt = document.createElement('option');
            opt.value = '';
            opt.textContent = 'No registered decks';
            frag.appendChild(opt);
        } else {
            for (const item of state.indexEntries) {
                const opt = document.createElement('option');
                opt.value = item.id;
                opt.textContent = pickLang(item, 'title', 'titleRu') || item.id;
                frag.appendChild(opt);
            }
        }
        dom['se-deck-select'].replaceChildren(frag);
        if (state.deck) dom['se-deck-select'].value = state.deck.id;
    }

    async function openDeckById(deckId) {
        const entry = state.indexEntries.find(e => e.id === deckId) || state.indexEntries[0];
        if (!entry) {
            loadDeckObject(createEmptyDeck('new-lecture', 'cardiac_surgery'), defaultDeckPath('new-lecture', 'cardiac_surgery'), []);
            return;
        }
        const deckPath = H ? H.normalizeDeckPath(entry.bookPath, entry.deckPath) : entry.deckPath;
        setStatus('Loading...', '');
        try {
            const resp = await fetch(`./${deckPath}`, { cache: 'no-cache' });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const raw = await resp.json();
            loadDeckObject(raw, deckPath, entry.tags || raw.tags || []);
            setStatus('Loaded', 'ok');
        } catch (err) {
            setStatus(`Load failed: ${err.message}`, 'err');
        }
    }

    function loadDeckObject(rawDeck, deckPath, tags) {
        const norm = H ? H.normalizeDeckData(rawDeck, rawDeck.id) : rawDeck;
        norm.sources = Array.isArray(rawDeck.sources) ? rawDeck.sources : [];
        norm.authors = Array.isArray(rawDeck.authors) ? rawDeck.authors : ['Starley Medical Library'];
        norm.sourceType = rawDeck.sourceType || 'library';
        norm.category = H ? H.normalizeRubricId(rawDeck.category) : (rawDeck.category || 'summary');
        norm.keywords = Array.isArray(rawDeck.keywords) ? rawDeck.keywords : [];
        norm.slides = reindexSlides(norm.slides);

        state.deck = norm;
        state.deckPath = deckPath || defaultDeckPath(norm.id, norm.category);
        state.tags = Array.isArray(tags) ? tags : [];
        state.activeSlideIdx = 0;

        syncMetaInputs();
        renderSectionsList();
        renderSlidesList();
        syncSlideInputs();
        renderLivePreview();
        if (dom['se-deck-select']) dom['se-deck-select'].value = norm.id;
        updatePlayerLink();
    }

    function updatePlayerLink() {
        if (!dom['se-btn-open-player'] || !state.deck) return;
        const slideNo = state.activeSlideIdx + 1;
        dom['se-btn-open-player'].href = `slides.html?deck=${encodeURIComponent(state.deck.id)}&slide=${slideNo}`;
    }

    function syncMetaInputs() {
        const d = state.deck;
        if (!d) return;
        dom['se-meta-id'].value = d.id || '';
        dom['se-meta-category'].value = d.category || 'cardiac_surgery';
        dom['se-meta-title'].value = d.title || '';
        dom['se-meta-title-ru'].value = d.titleRu || '';
        dom['se-meta-sub'].value = d.subtitle || '';
        dom['se-meta-sub-ru'].value = d.subtitleRu || '';
        dom['se-meta-keywords'].value = (d.keywords || []).join(', ');
        dom['se-meta-tags'].value = (state.tags || []).join(', ');
        dom['se-meta-source-type'].value = d.sourceType || 'library';
        dom['se-meta-deck-path'].value = state.deckPath || '';
        document.documentElement.dataset.rubric = d.category;
    }

    function renderSectionsList() {
        const secs = state.deck ? state.deck.sections : [];
        dom['se-sections-count'].textContent = String(secs.length);
        const frag = document.createDocumentFragment();
        secs.forEach((sec, idx) => {
            const row = document.createElement('div');
            row.className = 'se-mini-row';

            const inEn = document.createElement('input');
            inEn.className = 'se-input';
            inEn.placeholder = 'Title EN';
            inEn.value = sec.title || '';
            inEn.addEventListener('input', () => {
                sec.title = inEn.value;
                renderSlideSectionSelect();
                renderLivePreview();
            });

            const inRu = document.createElement('input');
            inRu.className = 'se-input';
            inRu.placeholder = 'Title RU';
            inRu.value = sec.titleRu || '';
            inRu.addEventListener('input', () => {
                sec.titleRu = inRu.value;
                renderSlideSectionSelect();
                renderLivePreview();
            });

            const inStart = document.createElement('input');
            inStart.className = 'se-input se-mono';
            inStart.type = 'number';
            inStart.min = '1';
            inStart.style.width = '64px';
            inStart.value = String(sec.startSlide || 1);
            inStart.title = 'Start Slide';
            inStart.addEventListener('input', () => {
                sec.startSlide = Math.max(1, Number(inStart.value) || 1);
                renderLivePreview();
            });

            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'sl-btn sl-btn-icon se-btn-danger';
            del.textContent = '✕';
            del.title = 'Remove section';
            del.addEventListener('click', () => {
                state.deck.sections.splice(idx, 1);
                renderSectionsList();
                renderSlideSectionSelect();
                renderLivePreview();
            });

            row.append(inEn, inRu, inStart, del);
            frag.appendChild(row);
        });
        dom['se-sections-list'].replaceChildren(frag);
        renderSlideSectionSelect();
    }

    function renderSlideSectionSelect() {
        const secs = state.deck ? state.deck.sections : [];
        const frag = document.createDocumentFragment();
        const empty = document.createElement('option');
        empty.value = '';
        empty.textContent = '— Auto by slide number —';
        frag.appendChild(empty);
        for (const s of secs) {
            const opt = document.createElement('option');
            opt.value = s.id;
            opt.textContent = `${pickLang(s, 'title', 'titleRu') || s.id} (from #${s.startSlide})`;
            frag.appendChild(opt);
        }
        dom['se-slide-section'].replaceChildren(frag);
        const cur = getActiveSlide();
        if (cur) dom['se-slide-section'].value = cur.sectionId || '';
    }

    function getActiveSlide() {
        if (!state.deck || !state.deck.slides.length) return null;
        if (state.activeSlideIdx >= state.deck.slides.length) {
            state.activeSlideIdx = state.deck.slides.length - 1;
        }
        return state.deck.slides[state.activeSlideIdx];
    }

    function renderSlidesList() {
        const slides = state.deck ? state.deck.slides : [];
        dom['se-slides-count'].textContent = String(slides.length);
        const frag = document.createDocumentFragment();
        slides.forEach((s, idx) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `se-slide-item${idx === state.activeSlideIdx ? ' active' : ''}`;
            btn.addEventListener('click', () => {
                state.activeSlideIdx = idx;
                renderSlidesList();
                syncSlideInputs();
                renderLivePreview();
                updatePlayerLink();
            });

            const num = document.createElement('span');
            num.className = 'se-slide-num';
            num.textContent = String(idx + 1);

            const tag = document.createElement('span');
            tag.className = 'se-slide-type-tag';
            tag.textContent = s.type === 'iframe' ? 'SIM' : (s.type === 'image' ? 'IMG' : 'TXT');

            const ttl = document.createElement('span');
            ttl.className = 'se-slide-item-title';
            ttl.textContent = pickLang(s, 'title', 'titleRu') || `Slide ${idx + 1}`;

            btn.append(num, tag, ttl);
            frag.appendChild(btn);
        });
        dom['se-slides-list'].replaceChildren(frag);
    }

    function syncSlideInputs() {
        const s = getActiveSlide();
        if (!s) return;
        dom['se-active-slide-badge'].textContent = `Slide #${state.activeSlideIdx + 1} / ${state.deck.slides.length}`;
        dom['se-slide-type'].value = s.type || 'html';
        dom['se-slide-section'].value = s.sectionId || '';
        dom['se-slide-src'].value = s.src || '';
        dom['se-slide-src-ru'].value = s.srcRu || '';
        dom['se-slide-thumb'].value = s.thumb || '';
        dom['se-slide-thumb-ru'].value = s.thumbRu || '';
        dom['se-slide-iframe'].value = s.iframeUrl || '';
        dom['se-slide-title'].value = s.title || '';
        dom['se-slide-title-ru'].value = s.titleRu || '';
        dom['se-slide-sub'].value = s.subtitle || '';
        dom['se-slide-sub-ru'].value = s.subtitleRu || '';
        dom['se-slide-bullets'].value = Array.isArray(s.bullets) ? s.bullets.join('\n') : '';
        dom['se-slide-bullets-ru'].value = Array.isArray(s.bulletsRu) ? s.bulletsRu.join('\n') : '';
        dom['se-slide-callout'].value = s.callout || '';
        dom['se-slide-callout-ru'].value = s.calloutRu || '';
        dom['se-slide-notes'].value = s.notes || '';
        dom['se-slide-notes-ru'].value = s.notesRu || '';
        if (dom['se-slide-formula']) dom['se-slide-formula'].value = s.formula || '';
        if (dom['se-slide-formula-ru']) dom['se-slide-formula-ru'].value = s.formulaRu || '';
        if (dom['se-html-src']) dom['se-html-src'].value = s.src || '';
        if (dom['se-html-src-ru']) dom['se-html-src-ru'].value = s.srcRu || '';
        if (dom['se-slide-caption']) dom['se-slide-caption'].value = s.caption || '';
        if (dom['se-slide-caption-ru']) dom['se-slide-caption-ru'].value = s.captionRu || '';
        if (dom['se-slide-table']) {
            dom['se-slide-table'].value = s.table ? JSON.stringify(s.table, null, 2) : '';
            dom['se-slide-table'].style.borderColor = '';
        }
        if (dom['se-slide-table-ru']) {
            dom['se-slide-table-ru'].value = s.tableRu ? JSON.stringify(s.tableRu, null, 2) : '';
            dom['se-slide-table-ru'].style.borderColor = '';
        }

        const effectiveType = s.type || 'html';
        dom['se-group-image'].classList.toggle('hidden', effectiveType !== 'image');
        dom['se-group-iframe'].classList.toggle('hidden', effectiveType !== 'iframe');
        if (dom['se-group-html']) dom['se-group-html'].classList.toggle('hidden', effectiveType !== 'html');

        dom['se-btn-slide-up'].disabled = state.activeSlideIdx <= 0;
        dom['se-btn-slide-down'].disabled = state.activeSlideIdx >= state.deck.slides.length - 1;
        dom['se-btn-slide-del'].disabled = state.deck.slides.length <= 1;

        renderRefsList();
    }

    function renderRefsList() {
        const s = getActiveSlide();
        const refs = s && Array.isArray(s.refs) ? s.refs : [];
        const frag = document.createDocumentFragment();
        refs.forEach((r, idx) => {
            const row = document.createElement('div');
            row.className = 'se-mini-row-ref';

            const inEn = document.createElement('input');
            inEn.className = 'se-input';
            inEn.placeholder = 'Label EN';
            inEn.value = r.label || '';
            inEn.addEventListener('input', () => { r.label = inEn.value; renderLivePreview(); });

            const inRu = document.createElement('input');
            inRu.className = 'se-input';
            inRu.placeholder = 'Label RU';
            inRu.value = r.labelRu || '';
            inRu.addEventListener('input', () => { r.labelRu = inRu.value; renderLivePreview(); });

            const inHref = document.createElement('input');
            inHref.className = 'se-input se-mono';
            inHref.placeholder = 'reader.html?...';
            inHref.value = r.href || '';
            inHref.addEventListener('input', () => { r.href = inHref.value; renderLivePreview(); });

            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'sl-btn sl-btn-icon se-btn-danger';
            del.textContent = '✕';
            del.addEventListener('click', () => {
                s.refs.splice(idx, 1);
                renderRefsList();
                renderLivePreview();
            });

            row.append(inEn, inRu, inHref, del);
            frag.appendChild(row);
        });
        dom['se-refs-list'].replaceChildren(frag);
    }

    function renderLivePreview() {
        if (!state.deck) return;
        const d = state.deck;
        const s = getActiveSlide();
        if (!s) return;

        const deckTitle = pickLang(d, 'title', 'titleRu');
        dom['se-prev-deck-title'].replaceChildren();
        const parts = H ? H.splitTitleByKeywords(deckTitle, d.keywords) : [{ text: deckTitle, highlight: false }];
        for (const p of parts) {
            if (p.highlight) {
                const m = document.createElement('mark');
                m.className = 'kw-highlight';
                m.textContent = p.text;
                dom['se-prev-deck-title'].appendChild(m);
            } else {
                dom['se-prev-deck-title'].appendChild(document.createTextNode(p.text));
            }
        }

        const bullets = state.lang === 'ru' ? (s.bulletsRu || s.bullets) : (s.bullets || s.bulletsRu);
        const hasBullets = Array.isArray(bullets) && bullets.length > 0;
        dom['se-prev-card-toggle'].classList.toggle('hidden', !(s.type === 'image' && hasBullets));

        const canvas = dom['se-prev-canvas'];
        canvas.replaceChildren();
        const deckBase = state.deckPath.replace(/\/slides\/deck\.json$/, '').replace(/\/deck\.json$/, '');

        if (s.type === 'image' && !(state.previewCardMode && hasBullets)) {
            const img = document.createElement('img');
            img.className = 'slide-img';
            const srcVal = pickLang(s, 'src', 'srcRu') || s.src;
            img.src = H ? H.resolveDeckAssetUrl(deckBase, srcVal) : srcVal;
            img.alt = pickLang(s, 'title', 'titleRu') || 'Slide preview';
            canvas.appendChild(img);
        } else if (s.type === 'iframe' && s.iframeUrl) {
            const iframe = document.createElement('iframe');
            iframe.className = 'slide-iframe';
            const sep = s.iframeUrl.includes('?') ? '&' : '?';
            iframe.src = `${s.iframeUrl}${sep}lang=${state.lang}`;
            canvas.appendChild(iframe);
        } else if (H && typeof H.buildHtmlSlideCard === 'function') {
            canvas.appendChild(H.buildHtmlSlideCard(s, state.activeSlideIdx + 1, state.lang, deckBase));
        } else {
            const card = document.createElement('article');
            card.className = 'slide-html-card';
            const h2 = document.createElement('h2');
            h2.className = 'slide-html-title';
            h2.textContent = pickLang(s, 'title', 'titleRu') || `Slide ${state.activeSlideIdx + 1}`;
            card.appendChild(h2);
            canvas.appendChild(card);
        }

        const sec = H ? H.computeSectionForSlide(d.sections, state.activeSlideIdx + 1) : null;
        dom['se-prev-section'].textContent = sec ? pickLang(sec, 'title', 'titleRu') : '';
        dom['se-prev-slide-title'].textContent = pickLang(s, 'title', 'titleRu') || `Slide ${state.activeSlideIdx + 1}`;

        dom['se-prev-bullets'].replaceChildren();
        if (s.type === 'image' && hasBullets && !state.previewCardMode) {
            dom['se-prev-bullets'].classList.remove('hidden');
            for (const b of bullets) {
                const li = document.createElement('li');
                li.textContent = String(b);
                dom['se-prev-bullets'].appendChild(li);
            }
        } else {
            dom['se-prev-bullets'].classList.add('hidden');
        }

        const notes = pickLang(s, 'notes', 'notesRu');
        dom['se-prev-notes'].textContent = notes || '—';

        dom['se-prev-refs'].replaceChildren();
        if (Array.isArray(s.refs) && s.refs.length > 0) {
            dom['se-prev-refs'].classList.remove('hidden');
            for (const r of s.refs) {
                const a = document.createElement('a');
                a.className = 'notes-ref-link';
                a.href = r.href || '#';
                a.target = '_blank';
                a.textContent = pickLang(r, 'label', 'labelRu') || r.href;
                dom['se-prev-refs'].appendChild(a);
            }
        } else {
            dom['se-prev-refs'].classList.add('hidden');
        }
    }

    async function savePresentationLocally() {
        if (!state.deck) return;
        const deckToSave = {
            ...state.deck,
            slides: reindexSlides(state.deck.slides)
        };
        const registryEntry = {
            id: deckToSave.id,
            title: deckToSave.title,
            titleRu: deckToSave.titleRu,
            category: deckToSave.category,
            keywords: deckToSave.keywords || [],
            sourceType: deckToSave.sourceType || 'library',
            bookPath: state.deckPath.replace(/\/slides\/deck\.json$/, '').replace(/\/deck\.json$/, ''),
            deckPath: state.deckPath,
            slideCount: deckToSave.slides.length,
            languages: ['en', 'ru'],
            tags: state.tags || []
        };

        setStatus('Saving...', '');
        try {
            const resp = await fetch('/api/save-presentation', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    deckPath: state.deckPath,
                    bookPath: registryEntry.bookPath,
                    deck: deckToSave,
                    registryEntry
                })
            });
            const res = await resp.json();
            if (!resp.ok || !res.success) throw new Error(res.error || `HTTP ${resp.status}`);

            const idxPos = state.indexEntries.findIndex(e => e.id === registryEntry.id);
            if (idxPos >= 0) state.indexEntries[idxPos] = registryEntry;
            else state.indexEntries.push(registryEntry);
            renderDeckSelector();

            const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            setStatus(`Saved ${now}`, 'ok');
        } catch (err) {
            setStatus('Use ⬇ deck.json (static host)', 'err');
            console.warn('[SlidesEditor] Local save unavailable:', err);
        }
    }

    function downloadDeckJson() {
        if (!state.deck) return;
        const payload = JSON.stringify({ ...state.deck, slides: reindexSlides(state.deck.slides) }, null, 2) + '\n';
        const blob = new Blob([payload], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${state.deck.id || 'deck'}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }

    function addSlide(type) {
        if (!state.deck) return;
        const nextNum = state.deck.slides.length + 1;
        const baseSlide = {
            index: nextNum,
            type,
            sectionId: state.deck.sections[0]?.id || '',
            title: `Slide ${nextNum}`,
            titleRu: `Слайд ${nextNum}`,
            subtitle: '',
            subtitleRu: '',
            bullets: type === 'html' ? ['Key clinical point'] : [],
            bulletsRu: type === 'html' ? ['Ключевой клинический тезис'] : [],
            callout: '',
            calloutRu: '',
            notes: '',
            notesRu: '',
            refs: []
        };
        if (type === 'image') {
            baseSlide.src = `slides/images/slide-${String(nextNum).padStart(3, '0')}.webp`;
            baseSlide.thumb = `slides/images/thumb-${String(nextNum).padStart(3, '0')}.webp`;
        } else if (type === 'iframe') {
            baseSlide.iframeUrl = state.interactiveWidgets[0]
                ? `${state.interactiveWidgets[0].path}?embed=1`
                : 'assets/interactive/iabp-atlas.html?embed=1';
        }
        state.deck.slides.splice(state.activeSlideIdx + 1, 0, baseSlide);
        state.deck.slides = reindexSlides(state.deck.slides);
        state.activeSlideIdx = state.activeSlideIdx + 1;
        renderSlidesList();
        syncSlideInputs();
        renderLivePreview();
        setStatus('Modified*', '');
    }

    function bindEvents() {
        if (state.abortController) state.abortController.abort();
        state.abortController = new AbortController();
        const { signal } = state.abortController;

        // Mobile tabs
        document.querySelectorAll('.se-mob-tab').forEach(tab => {
            tab.addEventListener('click', () => {
                const pane = tab.dataset.pane;
                document.querySelector('.se-workbench').dataset.activePane = pane;
                document.querySelectorAll('.se-mob-tab').forEach(t => t.classList.toggle('active', t === tab));
            }, { signal });
        });

        dom['se-deck-select'].addEventListener('change', () => openDeckById(dom['se-deck-select'].value), { signal });
        dom['se-btn-new-deck'].addEventListener('click', () => {
            const slug = prompt('New deck ID (latin slug, e.g. aortic-stenosis-2026):', 'new-lecture');
            if (!slug) return;
            const cat = dom['se-meta-category'].value || 'cardiac_surgery';
            const fresh = createEmptyDeck(slug, cat);
            loadDeckObject(fresh, defaultDeckPath(fresh.id, cat), []);
            setStatus('New Draft*', '');
        }, { signal });

        dom['se-import-file'].addEventListener('change', (e) => {
            const file = e.target.files && e.target.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                try {
                    const raw = JSON.parse(String(reader.result));
                    loadDeckObject(raw, defaultDeckPath(raw.id, raw.category), raw.tags || []);
                    setStatus('Imported*', '');
                } catch (err) {
                    setStatus(`Invalid JSON: ${err.message}`, 'err');
                }
            };
            reader.readAsText(file);
        }, { signal });

        dom['se-btn-lang'].addEventListener('click', () => {
            state.lang = state.lang === 'en' ? 'ru' : 'en';
            dom['se-btn-lang'].textContent = state.lang.toUpperCase();
            renderDeckSelector();
            renderSectionsList();
            renderSlidesList();
            renderLivePreview();
        }, { signal });

        dom['se-btn-theme'].addEventListener('click', () => {
            const idx = (THEMES.indexOf(state.theme) + 1) % THEMES.length;
            state.theme = THEMES[idx];
            document.documentElement.setAttribute('data-theme', state.theme);
        }, { signal });

        dom['se-prev-card-toggle'].addEventListener('click', () => {
            state.previewCardMode = !state.previewCardMode;
            dom['se-prev-card-toggle'].setAttribute('aria-pressed', String(state.previewCardMode));
            renderLivePreview();
        }, { signal });

        dom['se-btn-save'].addEventListener('click', savePresentationLocally, { signal });
        dom['se-btn-download-deck'].addEventListener('click', downloadDeckJson, { signal });

        // Deck metadata inputs
        const markDirty = () => setStatus('Modified*', '');
        dom['se-meta-id'].addEventListener('input', () => {
            if (!state.deck) return;
            state.deck.id = dom['se-meta-id'].value.trim();
            updatePlayerLink();
            markDirty();
        }, { signal });
        dom['se-meta-category'].addEventListener('change', () => {
            if (!state.deck) return;
            state.deck.category = dom['se-meta-category'].value;
            document.documentElement.dataset.rubric = state.deck.category;
            renderLivePreview();
            markDirty();
        }, { signal });
        dom['se-meta-title'].addEventListener('input', () => { state.deck.title = dom['se-meta-title'].value; renderLivePreview(); markDirty(); }, { signal });
        dom['se-meta-title-ru'].addEventListener('input', () => { state.deck.titleRu = dom['se-meta-title-ru'].value; renderLivePreview(); markDirty(); }, { signal });
        dom['se-meta-sub'].addEventListener('input', () => { state.deck.subtitle = dom['se-meta-sub'].value; markDirty(); }, { signal });
        dom['se-meta-sub-ru'].addEventListener('input', () => { state.deck.subtitleRu = dom['se-meta-sub-ru'].value; markDirty(); }, { signal });
        dom['se-meta-keywords'].addEventListener('input', () => { state.deck.keywords = parseCsvList(dom['se-meta-keywords'].value); renderLivePreview(); markDirty(); }, { signal });
        dom['se-meta-tags'].addEventListener('input', () => { state.tags = parseCsvList(dom['se-meta-tags'].value); markDirty(); }, { signal });
        dom['se-meta-source-type'].addEventListener('change', () => { state.deck.sourceType = dom['se-meta-source-type'].value; markDirty(); }, { signal });
        dom['se-meta-deck-path'].addEventListener('input', () => { state.deckPath = dom['se-meta-deck-path'].value.trim(); renderLivePreview(); markDirty(); }, { signal });

        dom['se-btn-add-section'].addEventListener('click', () => {
            if (!state.deck) return;
            const n = state.deck.sections.length + 1;
            state.deck.sections.push({
                id: `sec_${n}`,
                title: `Section ${n}`,
                titleRu: `Раздел ${n}`,
                startSlide: state.activeSlideIdx + 1
            });
            renderSectionsList();
            renderLivePreview();
            markDirty();
        }, { signal });

        // Slide list actions
        dom['se-btn-add-html'].addEventListener('click', () => addSlide('html'), { signal });
        dom['se-btn-add-img'].addEventListener('click', () => addSlide('image'), { signal });
        dom['se-btn-add-iframe'].addEventListener('click', () => addSlide('iframe'), { signal });

        dom['se-btn-slide-up'].addEventListener('click', () => {
            if (state.activeSlideIdx <= 0) return;
            const arr = state.deck.slides;
            [arr[state.activeSlideIdx - 1], arr[state.activeSlideIdx]] = [arr[state.activeSlideIdx], arr[state.activeSlideIdx - 1]];
            state.activeSlideIdx--;
            state.deck.slides = reindexSlides(arr);
            renderSlidesList();
            syncSlideInputs();
            renderLivePreview();
            markDirty();
        }, { signal });

        dom['se-btn-slide-down'].addEventListener('click', () => {
            const arr = state.deck.slides;
            if (state.activeSlideIdx >= arr.length - 1) return;
            [arr[state.activeSlideIdx], arr[state.activeSlideIdx + 1]] = [arr[state.activeSlideIdx + 1], arr[state.activeSlideIdx]];
            state.activeSlideIdx++;
            state.deck.slides = reindexSlides(arr);
            renderSlidesList();
            syncSlideInputs();
            renderLivePreview();
            markDirty();
        }, { signal });

        dom['se-btn-slide-dup'].addEventListener('click', () => {
            const s = getActiveSlide();
            if (!s) return;
            const clone = JSON.parse(JSON.stringify(s));
            state.deck.slides.splice(state.activeSlideIdx + 1, 0, clone);
            state.deck.slides = reindexSlides(state.deck.slides);
            state.activeSlideIdx++;
            renderSlidesList();
            syncSlideInputs();
            renderLivePreview();
            markDirty();
        }, { signal });

        dom['se-btn-slide-del'].addEventListener('click', () => {
            if (!state.deck || state.deck.slides.length <= 1) return;
            state.deck.slides.splice(state.activeSlideIdx, 1);
            state.deck.slides = reindexSlides(state.deck.slides);
            if (state.activeSlideIdx >= state.deck.slides.length) state.activeSlideIdx = state.deck.slides.length - 1;
            renderSlidesList();
            syncSlideInputs();
            renderLivePreview();
            markDirty();
        }, { signal });

        // Active slide fields
        const bindSlideField = (elId, prop, transform, rebuildList) => {
            dom[elId].addEventListener('input', () => {
                const s = getActiveSlide();
                if (!s) return;
                s[prop] = transform ? transform(dom[elId].value) : dom[elId].value;
                if (rebuildList) renderSlidesList();
                renderLivePreview();
                markDirty();
            }, { signal });
        };

        dom['se-slide-type'].addEventListener('change', () => {
            const s = getActiveSlide();
            if (!s) return;
            s.type = dom['se-slide-type'].value;
            populateForm();
            renderSlidesList();
            renderLivePreview();
            markDirty();
        }, { signal });

        dom['se-slide-section'].addEventListener('change', () => {
            const s = getActiveSlide();
            if (!s) return;
            s.sectionId = dom['se-slide-section'].value;
            renderLivePreview();
            markDirty();
        }, { signal });

        dom['se-interactive-preset'].addEventListener('change', () => {
            if (!dom['se-interactive-preset'].value) return;
            dom['se-slide-iframe'].value = dom['se-interactive-preset'].value;
            const s = getActiveSlide();
            if (s) s.iframeUrl = dom['se-slide-iframe'].value;
            renderLivePreview();
            markDirty();
        }, { signal });

        bindSlideField('se-slide-src', 'src');
        bindSlideField('se-slide-src-ru', 'srcRu');
        bindSlideField('se-slide-thumb', 'thumb');
        bindSlideField('se-slide-thumb-ru', 'thumbRu');
        bindSlideField('se-slide-iframe', 'iframeUrl');
        bindSlideField('se-slide-title', 'title', null, true);
        bindSlideField('se-slide-title-ru', 'titleRu', null, true);
        bindSlideField('se-slide-sub', 'subtitle');
        bindSlideField('se-slide-sub-ru', 'subtitleRu');
        bindSlideField('se-slide-bullets', 'bullets', parseLines);
        bindSlideField('se-slide-bullets-ru', 'bulletsRu', parseLines);
        bindSlideField('se-slide-callout', 'callout');
        bindSlideField('se-slide-callout-ru', 'calloutRu');
        bindSlideField('se-slide-formula', 'formula');
        bindSlideField('se-slide-formula-ru', 'formulaRu');
        bindSlideField('se-html-src', 'src');
        bindSlideField('se-html-src-ru', 'srcRu');
        bindSlideField('se-slide-caption', 'caption');
        bindSlideField('se-slide-caption-ru', 'captionRu');

        const bindTableField = (id, key) => {
            if (!dom[id]) return;
            dom[id].addEventListener('input', () => {
                const s = getActiveSlide();
                if (!s) return;
                const raw = dom[id].value.trim();
                if (!raw) {
                    delete s[key];
                    dom[id].style.borderColor = '';
                    renderLivePreview();
                    markDirty();
                    return;
                }
                try {
                    const parsed = JSON.parse(raw);
                    if (parsed && typeof parsed === 'object') {
                        s[key] = parsed;
                        dom[id].style.borderColor = '';
                        renderLivePreview();
                        markDirty();
                    }
                } catch {
                    dom[id].style.borderColor = '#ef4444';
                }
            }, { signal });
        };
        bindTableField('se-slide-table', 'table');
        bindTableField('se-slide-table-ru', 'tableRu');

        bindSlideField('se-slide-notes', 'notes');
        bindSlideField('se-slide-notes-ru', 'notesRu');

        // Clinical Refs & Book/Chapter Picker
        dom['se-btn-add-ref'].addEventListener('click', () => {
            const s = getActiveSlide();
            if (!s) return;
            if (!Array.isArray(s.refs)) s.refs = [];
            s.refs.push({ label: 'Reference', labelRu: 'Источник', href: 'reader.html' });
            renderRefsList();
            renderLivePreview();
            markDirty();
        }, { signal });

        dom['se-pick-book'].addEventListener('change', async () => {
            const bookPath = dom['se-pick-book'].value;
            dom['se-pick-chapter'].disabled = true;
            dom['se-btn-insert-chapter'].disabled = true;
            if (!bookPath) return;

            let meta = state.chaptersCache.get(bookPath);
            if (!meta) {
                try {
                    const r = await fetch(`./${bookPath}/metadata.json`, { cache: 'no-cache' });
                    if (r.ok) {
                        const raw = await r.json();
                        meta = Array.isArray(raw) ? raw[0] : raw;
                        state.chaptersCache.set(bookPath, meta);
                    }
                } catch { /* ignore */ }
            }
            if (!meta || !Array.isArray(meta.chapters)) return;

            const frag = document.createDocumentFragment();
            for (const ch of meta.chapters) {
                const opt = document.createElement('option');
                opt.value = ch.file.replace(/\.md$/, '');
                opt.dataset.titleEn = ch.title || opt.value;
                opt.dataset.titleRu = ch.russian || ch.title || opt.value;
                opt.textContent = ch.title || opt.value;
                frag.appendChild(opt);
            }
            dom['se-pick-chapter'].replaceChildren(frag);
            dom['se-pick-chapter'].disabled = false;
            dom['se-btn-insert-chapter'].disabled = false;
        }, { signal });

        dom['se-btn-insert-chapter'].addEventListener('click', () => {
            const s = getActiveSlide();
            const bookPath = dom['se-pick-book'].value;
            const selOpt = dom['se-pick-chapter'].selectedOptions[0];
            if (!s || !bookPath || !selOpt) return;
            if (!Array.isArray(s.refs)) s.refs = [];
            const bookName = bookPath.split('/').pop();
            s.refs.push({
                label: `${bookName} — ${selOpt.dataset.titleEn}`,
                labelRu: `${bookName} — ${selOpt.dataset.titleRu}`,
                href: `reader.html?book=${bookPath}&chapter=${selOpt.value}`
            });
            renderRefsList();
            renderLivePreview();
            markDirty();
        }, { signal });
    }

    document.addEventListener('DOMContentLoaded', async () => {
        if (!document.getElementById('slides-editor-app')) return;
        cacheDom();
        populateRubricSelect();
        bindEvents();
        await loadRegistryAndResources();
        const params = new URLSearchParams(window.location.search);
        await openDeckById(params.get('deck'));
    });
})(typeof window !== 'undefined' ? window : globalThis);
