// assets/js/reader.js
// Global variable to track if we're in GitHub Pages environment
let isGitHubPages = false;

// Check if we're running on GitHub Pages
if (typeof window !== 'undefined') {
    isGitHubPages = window.location.hostname.includes('github.io');
}

// ==========================================================================
//  READER SETTINGS — localStorage persistence
// ==========================================================================

const ReaderSettings = {
    KEYS: {
        FONT_SIZE:   'reader_font_size',
        FONT_FAMILY: 'reader_font_family',
        SCROLL_POS:  'reader_scroll_',   // + chapterId suffix
        READ_CHAPTERS: 'reader_read_chapters',
        READING_MODE:  'reader_reading_mode',
    },

    get(key, fallback = null) {
        try { const v = localStorage.getItem(key); return v !== null ? JSON.parse(v) : fallback; }
        catch { return fallback; }
    },

    set(key, value) {
        try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
    },

    // ---- Reading mode (paging via taps) ----
    getReadingMode()    { return this.get(this.KEYS.READING_MODE, false); },
    setReadingMode(on)  { this.set(this.KEYS.READING_MODE, on); },

    // ---- Font size (px) ----
    getFontSize()      { return this.get(this.KEYS.FONT_SIZE, 16); },
    setFontSize(px)    { this.set(this.KEYS.FONT_SIZE, px); },

    // ---- Font family ----
    getFontFamily()    { return this.get(this.KEYS.FONT_FAMILY, 'inter'); },
    setFontFamily(name){ this.set(this.KEYS.FONT_FAMILY, name); },

    // ---- Scroll position per chapter ----
    getScroll(chapterId)   { return this.get(this.KEYS.SCROLL_POS + chapterId, 0); },
    setScroll(chapterId, y){ this.set(this.KEYS.SCROLL_POS + chapterId, y); },

    // ---- Read chapters (Set stored as Array) ----
    getReadChapters()       { return new Set(this.get(this.KEYS.READ_CHAPTERS, [])); },
    markChapterRead(id)     {
        const s = this.getReadChapters();
        s.add(id);
        this.set(this.KEYS.READ_CHAPTERS, [...s]);
    },
    isChapterRead(id)       { return this.getReadChapters().has(id); },
};

// Current chapter being tracked for scroll save
let _currentChapterId = null;
let _scrollSaveTimer  = null;

// Save scroll position (debounced 600ms)
function _onScrollSave() {
    clearTimeout(_scrollSaveTimer);
    _scrollSaveTimer = setTimeout(() => {
        if (_currentChapterId) {
            ReaderSettings.setScroll(_currentChapterId, window.scrollY);
        }
        // Mark as "read" when scrolled past 80%
        if (_mdLineCount > 0 && _currentTopLine / _mdLineCount >= 0.80 && _currentChapterId) {
            ReaderSettings.markChapterRead(_currentChapterId);
            _updateReadDotsInSidebar();
        }
    }, 600);
}

// ==========================================================================
//  MD-LINE BASED PROGRESS
//  Strategy: store raw MD line count after load; on scroll find the topmost
//  visible block-level element via IntersectionObserver, map it to an MD line
//  via a line-index lookup table built at chapter load time.
// ==========================================================================

let _mdLineCount        = 0;       // total lines in current MD source
let _elementLineMap     = [];      // [{el, lineIndex}] sorted by lineIndex
let _elementToLine      = new WeakMap(); // Map<Element, number> for O(1) observer lookup
let _progressObserver   = null;    // IntersectionObserver instance
let _currentTopLine     = 0;       // last known top visible line
let _chapterAbortController = null; // AbortController for race condition prevention

/**
 * Cleans up active chapter resources, observers, and pending timers
 * before switching chapters or re-rendering to prevent memory leaks.
 */
function cleanupChapterLifecycle() {
    // 1. Disconnect and clear progress IntersectionObserver
    if (_progressObserver) {
        try {
            _progressObserver.disconnect();
        } catch (e) {}
        _progressObserver = null;
    }
    _elementLineMap = [];
    _elementToLine = new WeakMap();

    // 2. Disconnect and destroy active TOC HUD instance & observers
    if (window.currentTocHud && typeof window.currentTocHud.destroy === 'function') {
        try {
            window.currentTocHud.destroy();
        } catch (e) {
            console.warn('[cleanupChapterLifecycle] TOC destroy error:', e);
        }
    }

    // 3. Destroy previous highlighter toolbar & engine
    if (window.currentHighlighterToolbar && typeof window.currentHighlighterToolbar.destroy === 'function') {
        try {
            window.currentHighlighterToolbar.destroy();
            window.currentHighlighterToolbar = null;
        } catch (e) {
            console.warn('[cleanupChapterLifecycle] Highlighter destroy error:', e);
        }
    }

    // 4. Clear pending debounced timers
    if (_scrollSaveTimer) {
        clearTimeout(_scrollSaveTimer);
        _scrollSaveTimer = null;
    }
}

/**
 * Safely renders LaTeX math in an element using KaTeX auto-render
 * with strict error isolation so invalid math never breaks page rendering.
 */
function safeRenderMath(element) {
    if (typeof renderMathInElement !== 'function' || !element) return;
    try {
        renderMathInElement(element, {
            delimiters: [
                { left: '$$', right: '$$', display: true },
                { left: '$', right: '$', display: false },
                { left: '\\[', right: '\\]', display: true },
                { left: '\\(', right: '\\)', display: false }
            ],
            throwOnError: false, // Prevents fatal script failure on broken LaTeX
            errorColor: '#e53935'
        });
    } catch (err) {
        console.warn('[KaTeX safeRenderMath warning]:', err);
    }
}

/**
 * Called after a new chapter loads.
 * Receives raw MD text + the rendered content root.
 * Optimized to O(N + M) linear scan to eliminate main thread freeze on large books.
 */
function _initMdProgress(mdText, contentRoot) {
    if (!contentRoot || !mdText) return;

    const mdLines = mdText.split('\n');
    _mdLineCount = mdLines.length;
    _elementLineMap = [];
    _elementToLine = new WeakMap();
    _currentTopLine = 0;

    if (_progressObserver) {
        try { _progressObserver.disconnect(); } catch (e) {}
        _progressObserver = null;
    }

    // 1. Preprocess MD lines once in O(M)
    const processedLines = [];
    for (let i = 0; i < mdLines.length; i++) {
        const stripped = mdLines[i]
            .replace(/^[#*>\-\d.\[\]!`|]+\s*/g, '')
            .replace(/<[^>]*>/g, '') // strip inline HTML tags
            .replace(/[*_~`$]/g, '')  // strip markdown bold/italic/code/math markers
            .trim();
        if (stripped.length >= 3) {
            processedLines.push({
                lineIndex: i,
                lower: stripped.toLowerCase()
            });
        }
    }

    const totalProcessed = processedLines.length;
    if (totalProcessed === 0) return;

    // 2. Select block-level children
    const blocks = contentRoot.querySelectorAll(
        'p, h1, h2, h3, h4, h5, h6, li, tr, details, blockquote, pre, figure, table'
    );

    // 3. Monotonic sequential scan O(N + M)
    let lineCursor = 0;
    blocks.forEach((el) => {
        const rawSnippet = (el.textContent || '').replace(/\s+/g, ' ').trim();
        const snippet = rawSnippet
            .replace(/<[^>]*>/g, '')
            .replace(/[*_~`$]/g, '')
            .slice(0, 60);
        if (!snippet) return;

        const overlapLen = Math.min(snippet.length, 30);
        const needle = snippet.slice(0, Math.min(overlapLen, 20)).toLowerCase();
        if (needle.length < 3) return;

        let foundLine = null;

        // Search forward in local window from cursor
        const windowSize = 150;
        const limit = Math.min(lineCursor + windowSize, totalProcessed);
        for (let j = lineCursor; j < limit; j++) {
            if (processedLines[j].lower.includes(needle)) {
                foundLine = processedLines[j].lineIndex;
                lineCursor = j;
                break;
            }
        }

        // If not found in forward window, search rest of document forward
        if (foundLine === null) {
            for (let j = limit; j < totalProcessed; j++) {
                if (processedLines[j].lower.includes(needle)) {
                    foundLine = processedLines[j].lineIndex;
                    lineCursor = j;
                    break;
                }
            }
        }

        // Fallback: check before cursor if document had out-of-order blocks
        if (foundLine === null) {
            for (let j = 0; j < lineCursor; j++) {
                if (processedLines[j].lower.includes(needle)) {
                    foundLine = processedLines[j].lineIndex;
                    break;
                }
            }
        }

        if (foundLine !== null) {
            _elementLineMap.push({ el, lineIndex: foundLine });
            _elementToLine.set(el, foundLine);
        }
    });

    // Sort by lineIndex ascending
    _elementLineMap.sort((a, b) => a.lineIndex - b.lineIndex);

    // Use IntersectionObserver with O(1) WeakMap lookup for smooth 60 FPS scroll sync
    _progressObserver = new IntersectionObserver((entries) => {
        let minLine = null;
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                const lineIndex = _elementToLine.get(entry.target);
                if (lineIndex !== undefined && (minLine === null || lineIndex < minLine)) {
                    minLine = lineIndex;
                }
            }
        });
        if (minLine !== null) {
            _currentTopLine = minLine;
            _renderProgressBar();
        }
    }, {
        root: null,
        rootMargin: '-40% 0px -40% 0px', // trigger when element is in the middle 20% of viewport
        threshold: 0
    });

    _elementLineMap.forEach(m => _progressObserver.observe(m.el));
    _renderProgressBar();
}

function _renderProgressBar() {
    const bar = document.getElementById('reading-progress-bar');
    if (!bar || _mdLineCount === 0) return;
    const pct = Math.min(100, (_currentTopLine / _mdLineCount) * 100);
    bar.style.width = pct + '%';
}

// Keep this as a no-op fallback so old callers don't break
function _updateProgressBar() { _renderProgressBar(); }

function _updateReadDotsInSidebar() {
    const readSet = ReaderSettings.getReadChapters();
    document.querySelectorAll('[data-chapter-id]').forEach(el => {
        const id = el.dataset.chapterId;
        const existing = el.querySelector('.chapter-read-dot');
        if (readSet.has(id) && !existing) {
            const dot = document.createElement('span');
            dot.className = 'chapter-read-dot';
            dot.title = 'Прочитано';
            el.appendChild(dot);
        }
    });
}

// Apply saved font settings on load
function _applyFontSettings() {
    const size   = ReaderSettings.getFontSize();
    const family = ReaderSettings.getFontFamily();
    document.documentElement.style.setProperty('--reader-font-size', size + 'px');
    // Remove all font-* classes, add current
    document.body.classList.remove(
        'font-inter','font-roboto','font-opensans','font-nunito',
        'font-merriweather','font-lora','font-playfair',
        'font-sourceserif','font-literata','font-mono'
    );
    document.body.classList.add('font-' + family);
}

// ==========================================================================
//  DETAILS DEPTH LABELING — tag each <details> with data-depth
// ==========================================================================

function labelDetailsDepth(root) {
    function walk(el, depth) {
        if (el.tagName === 'DETAILS') {
            el.dataset.depth = Math.min(depth, 5);
            Array.from(el.children).forEach(child => walk(child, depth + 1));
        } else {
            Array.from(el.children).forEach(child => walk(child, depth));
        }
    }
    walk(root, 1);
}

async function loadChapter(bookPath, chapterId, edition) {
    // 1. Abort any previous pending chapter fetch to prevent race conditions
    if (_chapterAbortController) {
        _chapterAbortController.abort();
    }
    _chapterAbortController = new AbortController();
    const signal = _chapterAbortController.signal;

    // 2. Save scroll for previous chapter before switching
    if (_currentChapterId && _currentChapterId !== chapterId) {
        ReaderSettings.setScroll(_currentChapterId, window.scrollY);
    }
    _currentChapterId = chapterId;

    // 3. Clean up active lifecycle resources (observers, toolbars, timers)
    cleanupChapterLifecycle();

    const area = document.getElementById('content-area');
    if (!area) return;
    area.innerHTML = '<p class="loading">Loading content...</p>';

    try {
        let suffix = '';
        if (edition === 'starley') suffix = '-starley';
        if (edition === 'russian') suffix = '-ru';
        if (edition === 'hebrew') suffix = '-he';

        // Определяем родительскую папку для подглав
        let parentFolder = chapterId;
        const subMatch1 = chapterId.match(/^(chapter-\d+)-\d+$/);
        if (subMatch1) {
            parentFolder = subMatch1[1];
        }

        let url = `${BASE_URL}${bookPath}/chapters/${parentFolder}/${chapterId}${suffix}.md`;
        console.log(`[DEBUG] Attempting to load: ${url}`);

        let response = await fetch(url, { signal });

        if (!response.ok) {
            console.warn(`${edition} version not found, falling back to original.`);
            url = `${BASE_URL}${bookPath}/chapters/${parentFolder}/${chapterId}.md`;
            console.log(`[DEBUG] Fallback attempt: ${url}`);
            response = await fetch(url, { signal });
        }

        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status} for URL: ${url}`);
        }

        let md = await response.text();
        if (signal.aborted) return;
        const rawMd = md; // preserve original for line counting

        // --- Protect LaTeX math from marked.js mangling ---
        const mathStore = [];
        function storeMath(tex, display) {
            // Guard: a math expression cannot contain HTML tag structures or attribute assignments
            if (/<[a-z\/][\s\S]*?>/i.test(tex) || /\b(class|loading|src|alt)=/i.test(tex)) {
                return display ? '$$' + tex + '$$' : '$' + tex + '$';
            }
            const id = '\x02MATH' + mathStore.length + '\x03';
            let safeTex = tex;
            safeTex = safeTex.replace(/(?<!\\)%/g, '\\%');
            safeTex = safeTex.replace(/−/g, '-');
            const supMap = {'⁰':'0','¹':'1','²':'2','³':'3','⁴':'4','⁵':'5','⁶':'6','⁷':'7','⁸':'8','⁹':'9','⁻':'-'};
            safeTex = safeTex.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]+/g, m => '^{' + m.split('').map(c => supMap[c]||c).join('') + '}');
            mathStore.push({ id, tex: safeTex, display });
            return id;
        }

        try {
            md = md.replace(/\\\[\s*([\s\S]*?)\s*\\\]/g, (_, tex) => storeMath(tex, true));
            md = md.replace(/\$\$([\s\S]*?)\$\$/g, (_, tex) => storeMath(tex, true));
            md = md.replace(/\\\(\s*([\s\S]*?)\s*\\\)/g, (_, tex) => storeMath(tex, false));
            md = md.replace(/\$([^\n$][^$]*?)\$/g, (_, tex) => storeMath(tex, false));
        } catch (mathErr) {
            console.warn('[Math protection warning]:', mathErr);
        }

        md = md.replace(/\[\[(.*?)\]\]/g, '<span class="oval">$1</span>');
        md = md.replace(/<mark class="m-([^"]+)">/g, '<span class="m-$1">');
        md = md.replace(/<\/mark>/g, '</span>');

        // Определяем родительскую папку для изображений
        // Если chapterId имеет формат "chapter-XX-YY", изображения находятся в "chapter-XX/images"
        let imagesFolder = chapterId;
        const subMatch = chapterId.match(/^(chapter-\d+)-\d+$/);
        if (subMatch) {
            imagesFolder = subMatch[1];
        }

        const relativeImagesDir = `${bookPath}/chapters/${imagesFolder}/images/`;
        let imgBaseUrl = typeof window.getImageUrl === 'function'
            ? window.getImageUrl(relativeImagesDir)
            : `${BASE_URL}${relativeImagesDir}`;
        if (!imgBaseUrl.endsWith('/')) {
            imgBaseUrl += '/';
        }

        marked.setOptions({
            baseUrl: imgBaseUrl
        });
        
        const langMap = { original: 'en', russian: 'ru', starley: 'en', hebrew: 'he' };
        document.documentElement.lang = langMap[edition] || 'en';

        if (edition === 'hebrew') {
            area.className = 'content hebrew-content';
        } else {
            area.className = 'content';
        }
        
        area.innerHTML = _normalizeInteractiveIframeHtml(marked.parse(md));

        // --- Safe Math Rendering (Error Boundary) ---
        try {
            if (mathStore.length > 0) {
                let html = area.innerHTML;
                const hasKatex = typeof katex !== 'undefined' && typeof katex.renderToString === 'function';
                mathStore.forEach(({ id, tex, display }) => {
                    const escaped = id.replace(/\x02/g, '&#x2;').replace(/\x03/g, '&#x3;');
                    [id, escaped].forEach(key => {
                        if (html.includes(key)) {
                            let rendered;
                            if (hasKatex) {
                                try {
                                    rendered = katex.renderToString(tex, {
                                        displayMode: display,
                                        throwOnError: false,
                                        errorColor: '#e53935',
                                    });
                                } catch (e) {
                                    console.warn('[KaTeX Render Warning]:', e, tex);
                                    rendered = `<span class="math-error" style="color:#e53935; font-style:italic;" title="${e.message}">[math error: ${tex}]</span>`;
                                }
                            } else {
                                rendered = `<code class="math-fallback">${display ? '$$' + tex + '$$' : '$' + tex + '$'}</code>`;
                            }
                            html = html.split(key).join(rendered);
                        }
                    });
                });
                area.innerHTML = html;
            }
        } catch (mathErr) {
            console.warn('[KaTeX Error Boundary caught an exception]:', mathErr);
        }

        // Additional safe math pass for unescaped inline/block equations
        safeRenderMath(area);
        
        setTimeout(() => {
            if (signal.aborted) return;

            area.querySelectorAll('img').forEach(img => {
                const rawSrc = img.getAttribute('src');
                let localFallback = '';
                let rawFallback = '';
                if (rawSrc) {
                    const r2Prefix = window.R2_MEDIA_BASE_URL ? window.R2_MEDIA_BASE_URL.replace(/\/$/, '') : '';
                    const fileName = rawSrc.split('?')[0].split('#')[0].split('/').pop();
                    const relativePath = `${bookPath}/chapters/${imagesFolder}/images/${fileName}`;
                    localFallback = (typeof BASE_URL !== 'undefined' ? BASE_URL : './') + relativePath;
                    rawFallback = typeof window.getRawGithubUrl === 'function'
                        ? window.getRawGithubUrl(relativePath)
                        : `https://raw.githubusercontent.com/StarleyBy/Starley-CS-Library/main/${relativePath}`;
                    if (!r2Prefix || !rawSrc.startsWith(r2Prefix)) {
                        if (typeof window.getImageUrl === 'function') {
                            img.src = window.getImageUrl(relativePath);
                        }
                    }
                }
                if (localFallback) img.dataset.fallback = localFallback;
                if (rawFallback) img.dataset.raw = rawFallback;
                img.onerror = function() {
                    if (localFallback && this.src !== localFallback) {
                        this.src = localFallback;
                        return;
                    }
                    if (rawFallback && this.src !== rawFallback) {
                        this.src = rawFallback;
                        return;
                    }
                    this.onerror = null;
                    this.src = 'assets/img/book-placeholder.png';
                    this.classList.add('cover-fallback');
                };
                img.classList.add('med-img');
            });

            labelDetailsDepth(area);
            _initMdProgress(rawMd, area);

            // Connect Clinical Quiz Taxonomy Banners to Book Subsections
            const taxonomyCtx = { bookPath, chapterId, edition };
            if (window.TaxonomyBridge) {
                window.TaxonomyBridge.attachBannersToDetails(area, taxonomyCtx);
            } else {
                setTimeout(() => {
                    if (signal.aborted) return;
                    if (window.TaxonomyBridge) {
                        window.TaxonomyBridge.attachBannersToDetails(area, taxonomyCtx);
                    }
                }, 150);
            }

            // Initialize Media Inspector for Zoomable Images & Interactive Tables
            if (window.MediaInspector) {
                window.MediaInspector.init(area);
            }

            if (!window.location.hash) {
                const saved = ReaderSettings.getScroll(chapterId);
                window.scrollTo(0, saved || 0);
            }

            _updateReadDotsInSidebar();
            _renderBookmarkAnchors();
            _renderBookmarksList();
            _updateBookmarkButtonState();
            _closeSearch();
            _updateProgressBar();

            // Initialize / Refresh Dynamic HUD Table of Contents
            if (typeof window.TocHud !== 'undefined') {
                if (window.currentTocHud) {
                    window.currentTocHud.init();
                } else {
                    window.currentTocHud = new window.TocHud({ container: '#content-area', headerOffset: 80 });
                }
            }

            // Trigger Deep-Link Jump & Pulsing Neon Highlight for Search terms
            _handleDeepLinkJump();

            // Initialize / Refresh Smart Highlighter & Notes Engine
            if (typeof window.HighlighterEngine !== 'undefined') {
                if (window.currentHighlighterToolbar) {
                    window.currentHighlighterToolbar.destroy();
                }
                window.currentHighlighterEngine = new window.HighlighterEngine('#content-area', bookPath, chapterId);
                if (typeof window.HighlightToolbar !== 'undefined') {
                    window.currentHighlighterToolbar = new window.HighlightToolbar(window.currentHighlighterEngine);
                }
                // Save last active edition for My Highlights page context
                try {
                    localStorage.setItem('reader_last_edition', edition || 'original');
                    const hlLink = document.querySelector('a[href^="highlights.html"]');
                    if (hlLink) {
                        hlLink.href = `highlights.html?edition=${edition || 'original'}`;
                    }
                } catch (e) {}
            }

            _handleDeepLinkJump();
            window.dispatchEvent(new CustomEvent('reader:chapterChanged'));
        }, 0);
    } catch (e) {
        if (e.name === 'AbortError' || signal.aborted) {
            console.log(`[loadChapter] Aborted loading chapter: ${chapterId}`);
            return; // Ignore intentional abort without overwriting content with error
        }
        area.innerHTML = `<div class="error">Error loading chapter: ${e.message}</div>`;
        console.error("Failed to load chapter:", e);
    }
}

// ==========================================================================
//  TYPOGRAPHY PRESETS MANAGER — Anti-CLS & LocalStorage persistence
// ==========================================================================

const TypographyManager = {
    PRESETS: {
        MODERN: 'modern',
        ACADEMIC: 'academic',
        TECHNICAL: 'technical',
        ACCESSIBILITY: 'accessibility'
    },

    currentPreset: 'modern',

    init() {
        const saved = (window.ReaderSettingsManager && window.ReaderSettingsManager.getPreset()) ||
                      ReaderSettings.get('reader_typography_preset', 'modern');
        this.applyPreset(saved, false);
    },

    setPreset(presetId) {
        if (!presetId) return;
        if (presetId === this.currentPreset) {
            this.applyPreset(presetId, false);
            return;
        }
        this.applyPresetWithScrollCompensation(presetId);
    },

    applyPreset(presetId, compensateScroll = true) {
        this.currentPreset = presetId;
        const targets = [
            document.documentElement,
            document.body,
            document.getElementById('main-content'),
            document.querySelector('.reader-layout'),
            document.querySelector('.content-wrapper'),
            document.getElementById('radial-menu-container')
        ];
        targets.forEach(el => {
            if (el) el.setAttribute('data-typography-preset', presetId);
        });

        if (window.ReaderSettingsManager) {
            window.ReaderSettingsManager.savePreset(presetId);
        } else {
            ReaderSettings.set('reader_typography_preset', presetId);
        }

        if (window.RadialMenu) {
            window.RadialMenu.syncActivePresetUI();
        }
    },

    applyPresetWithScrollCompensation(presetId) {
        const contentArea = document.getElementById('content-area') || document.body;
        const blocks = Array.from(contentArea.querySelectorAll('p, h1, h2, h3, h4, blockquote, li, td'));

        let anchorEl = null;
        let oldTop = 0;

        for (const el of blocks) {
            const rect = el.getBoundingClientRect();
            if (rect.top >= 0 && rect.bottom <= window.innerHeight + 100) {
                anchorEl = el;
                oldTop = rect.top;
                break;
            }
        }

        if (!anchorEl && blocks.length > 0) {
            anchorEl = blocks.reduce((prev, curr) => {
                return Math.abs(curr.getBoundingClientRect().top) < Math.abs(prev.getBoundingClientRect().top) ? curr : prev;
            });
            if (anchorEl) oldTop = anchorEl.getBoundingClientRect().top;
        }

        this.applyPreset(presetId, false);

        if (anchorEl) {
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    const newTop = anchorEl.getBoundingClientRect().top;
                    const delta = newTop - oldTop;
                    if (Math.abs(delta) > 0.5) {
                        window.scrollBy({ top: delta, behavior: 'instant' });
                    }
                });
            });
        }
    }
};

window.TypographyManager = TypographyManager;

// ==================== SMART BACK BUTTON & INIT ====================
document.addEventListener('DOMContentLoaded', function() {
    TypographyManager.init();

    document.addEventListener('click', function(e) {
        const backButton = e.target.closest('a[data-back="true"]');
        if (backButton) {
            e.preventDefault();
            e.stopPropagation();
            window.history.back();
        }
    });

    _applyFontSettings();
    window.addEventListener('scroll', _onScrollSave, { passive: true });
    _initRadialMenu();
    _initFavorites();
    _initDisciplineAccentStripe();

    const tocToggleBtn = document.getElementById('toc-toggle');
    if (tocToggleBtn) {
        tocToggleBtn.title = "Toggle Chapter Navigation Sidebar";
        tocToggleBtn.addEventListener('click', function() {
            document.body.classList.toggle('sidebar-open');
        });
    }

    console.log('✅ Smart navigation & Typography Presets active');
});

function _initDisciplineAccentStripe() {
    try {
        const params = new URLSearchParams(window.location.search);
        const themeColor = params.get('theme') || sessionStorage.getItem('activeThemeColor');
        if (themeColor) {
            const stripe = document.getElementById('discipline-accent-stripe');
            if (stripe) {
                stripe.style.backgroundColor = decodeURIComponent(themeColor);
                stripe.style.display = 'block';
            }
        }
    } catch(e) {}
}

function _getCurrentBookPath() {
    const params = new URLSearchParams(window.location.search);
    return params.get('book') || '';
}

function _showReaderToast(message) {
    let toast = document.querySelector('.cs-toast');
    if (!toast) {
        toast = document.createElement('div');
        toast.className = 'cs-toast';
        document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toast._timeout);
    toast._timeout = setTimeout(() => {
        toast.classList.remove('show');
    }, 2200);
}

function _getFavorites() {
    try {
        const favsStr = localStorage.getItem('starley_favorites');
        if (favsStr === null) {
            const oldFavs = JSON.parse(localStorage.getItem('favorites') || '[]');
            localStorage.setItem('starley_favorites', JSON.stringify(oldFavs));
            return oldFavs;
        }
        return JSON.parse(favsStr) || [];
    } catch(e) { return []; }
}

function _isCurrentBookFavorite() {
    const bookPath = _getCurrentBookPath();
    if (!bookPath) return false;
    return _getFavorites().includes(bookPath);
}

function _toggleFavoriteCurrentBook() {
    const bookPath = _getCurrentBookPath();
    if (!bookPath) {
        _showReaderToast('No active book to favorite');
        return false;
    }
    let favs = _getFavorites();
    let isFav = false;
    if (favs.includes(bookPath)) {
        favs = favs.filter(p => p !== bookPath);
        isFav = false;
        _showReaderToast('Removed from favorites 💔');
    } else {
        favs.push(bookPath);
        isFav = true;
        _showReaderToast('Added to favorites ❤️');
    }
    localStorage.setItem('starley_favorites', JSON.stringify(favs));
    _updateFavoriteButtonsState();
    return isFav;
}

function _updateFavoriteButtonsState() {
    const isFav = _isCurrentBookFavorite();
    const btn = document.getElementById('favorite-toggle');
    if (btn) {
        const icon = btn.querySelector('i');
        if (icon) icon.className = isFav ? 'fas fa-heart' : 'far fa-heart';
        btn.style.color = isFav ? '#e74c3c' : '';
    }
    const curtainFav = document.querySelector('#header-action-curtain [data-curtain-id="favorites"], #header-action-curtain [data-curtain-action="favorites"]');
    if (curtainFav) {
        const icon = curtainFav.querySelector('i');
        if (icon) {
            icon.className = isFav ? 'fas fa-heart text-rose' : 'far fa-heart text-rose';
        }
        curtainFav.classList.toggle('is-favorite', isFav);
        const label = curtainFav.querySelector('span');
        if (label) label.textContent = isFav ? 'Favorited' : 'Favorites';
    }
}

function _initFavorites() {
    const btn = document.getElementById('favorite-toggle');
    if (btn) {
        btn.addEventListener('click', () => {
            _toggleFavoriteCurrentBook();
        });
    }
    _updateFavoriteButtonsState();
}

// ==========================================================================
//  RADIAL MENU IMPLEMENTATION
// ==========================================================================

function _initRadialMenu() {
    const container  = document.getElementById('radial-menu-container');
    const trigger    = document.getElementById('radial-trigger');
    const backdrop   = document.getElementById('radial-backdrop');
    const fontPicker = document.getElementById('font-picker');
    const editionPicker = document.getElementById('edition-picker');

    if (!container || !trigger) return;

    _restoreMenuPosition(container);
    _initDrag(container, trigger);

    trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        if (container.classList.contains('was-dragged')) {
            container.classList.remove('was-dragged');
            return;
        }

        // If in typography submenu state, return to main radial state
        if (window.RadialMenu && window.RadialMenu.currentState === 'TYPOGRAPHY') {
            window.RadialMenu.exitSubmenuState();
            return;
        }

        if (fontPicker)    fontPicker.classList.remove('visible');
        if (editionPicker) editionPicker.classList.remove('visible');
        const opening = !container.classList.contains('open');
        container.classList.toggle('open');
        document.body.classList.toggle('radial-open');
        if (opening) _positionItems(container);
    });

    if (backdrop) {
        backdrop.addEventListener('click', () => {
            _closeMenu();
        });
    }

    document.querySelectorAll('.radial-item').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const action = btn.dataset.action;
            if      (action === 'font-decrease')   { _changeFontSize(-1); }
            else if (action === 'font-increase')   { _changeFontSize(+1); }
            else if (action === 'collapse-all')    { _toggleAllDetails(false); _closeMenu(); }
            else if (action === 'expand-all')      { _toggleAllDetails(true);  _closeMenu(); }
            else if (action === 'scroll-top')      { window.scrollTo({ top: 0, behavior: 'smooth' }); _closeMenu(); }
            else if (action === 'typography-menu' || action === 'font-pick') { 
                if (window.RadialMenu) {
                    window.RadialMenu.enterTypographyState();
                } else if (fontPicker) {
                    fontPicker.classList.toggle('visible'); 
                    if (editionPicker) editionPicker.classList.remove('visible');
                }
            }
            else if (action === 'night-mode')      { _toggleNightMode(); _closeMenu(); }
            else if (action === 'sepia-mode')      { _toggleSepiaMode(); _closeMenu(); }
            else if (action === 'text-width')      { _cycleTextWidth(); }
            else if (action === 'lh-increase')     { _changeLineHeight(+0.15); }
            else if (action === 'lh-decrease')     { _changeLineHeight(-0.15); }
            else if (action === 'reading-mode')    { _toggleReadingMode(); }
            else if (action === 'search-open')     { window.location.href = 'search/index.html'; _closeMenu(); }
            else if (action === 'print-chapter')   { _printChapter(); _closeMenu(); }
        });
    });

    document.querySelectorAll('.radial-item-inner').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const action = btn.dataset.action;
            const params = new URLSearchParams(window.location.search);
            const bookPath = params.get('book');

            if (action === 'go-library') {
                window.location.href = 'index.html';
            } else if (action === 'go-magazine') {
                if (bookPath) window.location.href = `magazine.html?book=${bookPath}`;
                _closeMenu();
            } else if (action === 'go-quiz') {
                if (bookPath) window.location.href = `quiz.html?book=${bookPath}`;
                _closeMenu();
            } else if (action === 'edition-pick') {
                if (editionPicker) {
                    editionPicker.classList.toggle('visible');
                    if (fontPicker)    fontPicker.classList.remove('visible');
                    const cp = document.getElementById('chapter-picker');
                    if (cp) cp.classList.remove('visible');
                    _syncEditionPickerUI();
                }
            } else if (action === 'chapter-pick') {
                const cp = document.getElementById('chapter-picker');
                if (cp) {
                    const opening = !cp.classList.contains('visible');
                    cp.classList.toggle('visible');
                    if (opening) _populateChapterPicker();
                    if (editionPicker) editionPicker.classList.remove('visible');
                    if (fontPicker)    fontPicker.classList.remove('visible');
                }
            } else if (action === 'focus-mode') {
                document.body.classList.toggle('focus-mode');
                _closeMenu();
            } else if (action === 'bookmark-panel') {
                _openBookmarksModal();
                _closeMenu();
            } else if (action === 'open-calc') {
                if (window.StarleyOverlayTools && window.StarleyOverlayTools.MedicalCalc) {
                    window.StarleyOverlayTools.MedicalCalc.show();
                }
                _closeMenu();
            } else if (action === 'open-scratchpad') {
                if (window.StarleyOverlayTools && window.StarleyOverlayTools.Scratchpad) {
                    window.StarleyOverlayTools.Scratchpad.show();
                }
                _closeMenu();
            }
        });
    });

    if (editionPicker) {
        editionPicker.querySelectorAll('.edition-option').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const edition = btn.dataset.edition;
                editionPicker.classList.remove('visible');
                _closeMenu();

                const params = new URLSearchParams(window.location.search);
                const bookPath = params.get('book');

                if (edition === 'magazine') {
                    if (bookPath) {
                        window.location.href = `magazine.html?book=${bookPath}`;
                    }
                    return;
                }

                if (edition === 'quiz') {
                    if (bookPath) {
                        window.location.href = `quiz.html?book=${bookPath}`;
                    }
                    return;
                }

                if (typeof updateUrl === 'function' && _currentChapterId) {
                    updateUrl(bookPath, _currentChapterId, edition);
                }
            });
        });

        // Check if book has magazine or quiz and show buttons
        const params = new URLSearchParams(window.location.search);
        const bookPath = params.get('book');
        if (bookPath) {
            const rawBase = (typeof RAW_CONTENT_BASE_URL !== 'undefined') ? RAW_CONTENT_BASE_URL : (typeof BASE_URL !== 'undefined' ? BASE_URL : './');
            const metadataUrl = `${window.location.hostname.includes('github.io') ? rawBase : (typeof BASE_URL !== 'undefined' ? BASE_URL : './')}${bookPath}/metadata.json?v=${Date.now()}`;
            fetch(metadataUrl).then(r => r.json()).then(data => {
                const book = data[0];
                if (!book) return;

                console.log('[Reader] Detected features for', bookPath, ':', { magazine: !!book.magazine, quiz: !!book.quiz });

                // Magazine visibility
                if (book.magazine) {
                    const magBtn = editionPicker.querySelector('.edition-magazine');
                    if (magBtn) magBtn.style.display = 'block';
                    const headBtn = document.getElementById('mag-header-btn');
                    if (headBtn) {
                        headBtn.style.display = 'inline-flex';
                        headBtn.onclick = () => window.location.href = `magazine.html?book=${bookPath}`;
                    }
                    const radialMagBtn = document.getElementById('radial-mag-btn');
                    if (radialMagBtn) radialMagBtn.style.display = 'flex';
                }

                // Quiz visibility
                if (book.quiz) {
                    const quizBtn = editionPicker.querySelector('.edition-quiz');
                    if (quizBtn) quizBtn.style.display = 'block';
                    
                    const headQuizBtn = document.getElementById('quiz-header-btn'); 
                    if (headQuizBtn) {
                        headQuizBtn.style.display = 'inline-flex';
                        headQuizBtn.onclick = () => window.location.href = `quiz.html?book=${bookPath}`;
                    }
                    const radialQuizBtn = document.getElementById('radial-quiz-btn');
                    if (radialQuizBtn) radialQuizBtn.style.display = 'flex';
                }
            }).catch(err => console.error('Failed to load metadata for feature check:', err));
        }
    }

    // Modular Data-Driven Action Curtain Registry
    window.ACTION_CURTAIN_REGISTRY = [
        { 
            id: 'bookmarks',  
            icon: 'fas fa-bookmark',    
            color: 'text-amber',   
            label: 'Bookmarks',   
            handler: () => _openBookmarksModal() 
        },
        { 
            id: 'favorites',  
            icon: 'fas fa-heart',       
            color: 'text-rose',    
            label: 'Favorites',   
            handler: () => _toggleFavoriteCurrentBook() 
        },
        { 
            id: 'focus',      
            icon: 'fas fa-expand',      
            color: 'text-indigo',  
            label: 'Focus Mode',  
            handler: () => {
                document.body.classList.toggle('focus-mode');
                _showReaderToast(document.body.classList.contains('focus-mode') ? 'Focus Mode Enabled ⛶' : 'Focus Mode Disabled');
            } 
        },
        { 
            id: 'search',     
            icon: 'fas fa-search',      
            color: 'text-sky',     
            label: 'Search',      
            handler: () => window.location.href = 'search/index.html' 
        },
        { 
            id: 'highlights', 
            icon: 'fas fa-highlighter', 
            color: 'text-yellow',  
            label: 'Highlights',  
            handler: () => window.location.href = 'highlights.html' 
        },
        { 
            id: 'magazine',   
            icon: 'fas fa-newspaper',   
            color: 'text-purple',  
            label: 'Magazine',    
            handler: () => {
                const bp = _getCurrentBookPath();
                window.location.href = bp ? `magazine.html?book=${encodeURIComponent(bp)}` : 'magazine.html';
            } 
        },
        { 
            id: 'quiz',       
            icon: 'fas fa-brain',       
            color: 'text-emerald', 
            label: 'Clinical Quiz',        
            handler: () => {
                const bp = _getCurrentBookPath();
                window.location.href = bp ? `quiz.html?book=${encodeURIComponent(bp)}` : 'quiz.html';
            } 
        },
        { 
            id: 'editor',     
            icon: 'fas fa-edit',        
            color: 'text-amber',   
            label: 'Editor',      
            role: 'admin', 
            handler: () => window.location.href = 'editor.html' 
        },
        { 
            id: 'manifest',   
            icon: 'fas fa-sliders-h',   
            color: 'text-rose',    
            label: 'Manifests',   
            role: 'admin', 
            handler: () => window.location.href = 'manifest-editor.html' 
        },
        { 
            id: 'calc',       
            icon: 'fas fa-calculator',  
            color: 'text-blue',     
            label: 'Medical Calc',
            handler: () => window.StarleyOverlayTools?.MedicalCalc?.show() 
        },
        { 
            id: 'scratchpad', 
            icon: 'fas fa-pen-nib',     
            color: 'text-green',    
            label: 'Draw Notes',  
            handler: () => window.StarleyOverlayTools?.Scratchpad?.show() 
        },
        {
            id: 'guidelines',
            icon: 'fas fa-table',
            color: 'text-sky',
            label: 'Guidelines',
            handler: () => {
                if (window.GuidelineTables) window.GuidelineTables.open();
                else window.location.hash = '#guidelines';
            }
        },
        {
            id: 'guideline-editor',
            icon: 'fas fa-sliders',
            color: 'text-teal',
            label: 'Tables Editor',
            role: 'admin',
            handler: () => window.location.href = 'guideline-editor.html'
        }
    ];

    const curtainToggleBtn = document.getElementById('curtain-toggle-btn');
    const actionCurtain = document.getElementById('header-action-curtain');
    const curtainCloseBtn = document.getElementById('curtain-close-btn');

    function renderCurtainChips() {
        const grid = actionCurtain?.querySelector('.curtain-grid');
        if (!grid) return;
        const isAdmin = window.AuthSystem ? window.AuthSystem.isAdmin() : true;
        const items = window.ACTION_CURTAIN_REGISTRY.filter(item => !item.role || (item.role === 'admin' && isAdmin));
        const isFav = _isCurrentBookFavorite();
        const isFocus = document.body.classList.contains('focus-mode');
        const hasBookmarks = typeof _getBookmarks === 'function' ? _getBookmarks().some(b => b.chapterId === _currentChapterId) : false;

        grid.innerHTML = items.map(item => {
            let iconClass = `${item.icon} ${item.color}`;
            let extraClass = '';
            let label = item.label;

            if (item.id === 'favorites') {
                iconClass = isFav ? 'fas fa-heart text-rose' : 'far fa-heart text-rose';
                if (isFav) extraClass = 'is-favorite';
                label = isFav ? 'Favorited' : 'Favorites';
            } else if (item.id === 'focus' && isFocus) {
                extraClass = 'active';
            } else if (item.id === 'bookmarks' && hasBookmarks) {
                extraClass = 'has-bookmarks';
            }

            return `
                <button class="curtain-chip ${extraClass}" data-curtain-id="${item.id}" data-curtain-action="${item.id}">
                    <i class="${iconClass}"></i>
                    <span>${label}</span>
                </button>
            `;
        }).join('');
    }

    function toggleActionCurtain(open) {
        if (!actionCurtain) return;
        const isOpening = typeof open === 'boolean' ? open : !actionCurtain.classList.contains('visible');
        if (isOpening) renderCurtainChips();
        actionCurtain.classList.toggle('visible', isOpening);
    }

    if (curtainToggleBtn) {
        curtainToggleBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleActionCurtain();
        });
    }
    if (curtainCloseBtn) {
        curtainCloseBtn.addEventListener('click', () => toggleActionCurtain(false));
    }
    if (actionCurtain) {
        const backdrop = actionCurtain.querySelector('.curtain-backdrop');
        if (backdrop) backdrop.addEventListener('click', () => toggleActionCurtain(false));

        // Click delegation on curtain grid for instant, robust execution
        const grid = actionCurtain.querySelector('.curtain-grid');
        if (grid) {
            grid.addEventListener('click', (e) => {
                const chip = e.target.closest('.curtain-chip');
                if (!chip) return;
                const id = chip.dataset.curtainId || chip.dataset.curtainAction;
                if (!id) return;
                toggleActionCurtain(false);
                const regItem = window.ACTION_CURTAIN_REGISTRY.find(x => x.id === id);
                if (regItem && typeof regItem.handler === 'function') {
                    regItem.handler();
                }
            });
        }
    }
    if (fontPicker) {
        fontPicker.querySelectorAll('.font-option').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                _setFontFamily(btn.dataset.font);
                fontPicker.classList.remove('visible');
                _closeMenu();
            });
        });
    }

    _syncFontPickerUI();
    _syncEditionPickerUI();
    _applyNightMode();
    _applySepiaMode();
    _applyTextWidth();
    _applyLineHeight();
    _initSearch();
    _initBookmarks();
    _initReadingMode();
    _initTooltips();
}

function _initReadingMode() {
    const active = ReaderSettings.getReadingMode();
    if (active) {
        document.body.classList.add('reading-mode-active');
        _attachReadingModeListeners();
    }
    _syncReadingModeUI();
}

function _toggleReadingMode() {
    const active = !document.body.classList.contains('reading-mode-active');
    document.body.classList.toggle('reading-mode-active', active);
    ReaderSettings.setReadingMode(active);
    
    if (active) {
        _attachReadingModeListeners();
    } else {
        _detachReadingModeListeners();
    }
    _syncReadingModeUI();
    _closeMenu();
}

function _syncReadingModeUI() {
    const active = document.body.classList.contains('reading-mode-active');
    const btn = document.querySelector('[data-action="reading-mode"]');
    if (btn) {
        btn.classList.toggle('active', active);
        btn.style.boxShadow = active ? '0 0 15px rgba(255, 210, 0, 0.8), inset 0 0 5px white' : '';
    }
}

function _handlePageTap(e) {
    if (e.target.closest('button, a, summary, input, .radial-item, #radial-trigger')) return;
    
    const x = e.clientX;
    const y = e.clientY;
    const w = window.innerWidth;
    const h = window.innerHeight;

    if (y < h * 0.7) return;

    const overlap = 40; 
    const scrollAmount = h - overlap;

    if (x < w * 0.4) {
        window.scrollBy({ top: -scrollAmount, behavior: 'smooth' });
        _showTapFeedback('back');
    } else if (x > w * 0.6) {
        window.scrollBy({ top: scrollAmount, behavior: 'smooth' });
        _showTapFeedback('forward');
    }
}

function _attachReadingModeListeners() {
    document.addEventListener('pointerup', _handlePageTap);
}

function _detachReadingModeListeners() {
    document.removeEventListener('pointerup', _handlePageTap);
}

function _showTapFeedback(dir) {
    const feedback = document.createElement('div');
    feedback.style.position = 'fixed';
    feedback.style.bottom = '20px';
    feedback.style.padding = '10px 20px';
    feedback.style.background = 'rgba(0,0,0,0.5)';
    feedback.style.color = 'white';
    feedback.style.borderRadius = '20px';
    feedback.style.pointerEvents = 'none';
    feedback.style.zIndex = '3000';
    feedback.style.transition = 'opacity 0.5s ease, transform 0.5s ease';
    feedback.style.fontSize = '0.8rem';
    feedback.style.opacity = '1';
    
    if (dir === 'back') {
        feedback.style.left = '20px';
        feedback.textContent = '← Назад';
    } else {
        feedback.style.right = '20px';
        feedback.textContent = 'Вперед →';
    }
    
    document.body.appendChild(feedback);
    setTimeout(() => {
        feedback.style.opacity = '0';
        feedback.style.transform = 'translateY(-20px)';
        setTimeout(() => feedback.remove(), 500);
    }, 500);
}

function _positionItems(container) {
    const R_OUTER = 95;
    const R_INNER = 52;
    const rect   = container.getBoundingClientRect();
    const cx     = rect.left + rect.width  / 2;
    const cy     = rect.top  + rect.height / 2;
    const normX  = cx / window.innerWidth;
    const normY  = cy / window.innerHeight;

    let startAngleDeg;
    if      (normX > 0.6 && normY > 0.6) startAngleDeg = 135;
    else if (normX < 0.4 && normY > 0.6) startAngleDeg = 45;
    else if (normX > 0.6 && normY < 0.4) startAngleDeg = 225;
    else if (normX < 0.4 && normY < 0.4) startAngleDeg = 315;
    else if (normX > 0.6)                startAngleDeg = 180;
    else if (normX < 0.4)                startAngleDeg = 0;
    else if (normY > 0.6)                startAngleDeg = 90;
    else                                 startAngleDeg = 270;

    const startRad = startAngleDeg * Math.PI / 180;
    const outerItems = Array.from(container.querySelectorAll('.radial-item')).filter(el => getComputedStyle(el).display !== 'none');
    const stepOuter  = (2 * Math.PI) / outerItems.length;

    outerItems.forEach((item, i) => {
        const angle = startRad + i * stepOuter;
        const tx = Math.round(Math.cos(angle) * R_OUTER);
        const ty = Math.round(-Math.sin(angle) * R_OUTER);
        const t  = `translate(${tx}px, ${ty}px)`;
        item.style.setProperty('--item-translate', t);
        item.style.transform = `${t} scale(1)`;
        item.style.transitionDelay = (i * 0.03) + 's';
    });

    const innerItems = Array.from(container.querySelectorAll('.radial-item-inner')).filter(el => getComputedStyle(el).display !== 'none');
    const stepInner  = (2 * Math.PI) / innerItems.length;
    const startInner = startRad + stepInner / 2;

    innerItems.forEach((item, i) => {
        const angle = startInner + i * stepInner;
        const tx = Math.round(Math.cos(angle) * R_INNER);
        const ty = Math.round(-Math.sin(angle) * R_INNER);
        const t  = `translate(${tx}px, ${ty}px)`;
        item.style.setProperty('--inner-translate', t);
        item.style.transform = `${t} scale(1)`;
        item.style.transitionDelay = (i * 0.03 + 0.05) + 's';
    });
}

const _TIP_COLORS = {
    'ri-teal': '#26d0ce', 'ri-green': '#56ab2f', 'ri-orange': '#f7971e',
    'ri-blue': '#2196f3', 'ri-red': '#e53935', 'ri-purple': '#7b1fa2',
    'ri-pink': '#e91e8c', 'ri-indigo': '#3949ab',
    'rii-gray': '#78909c', 'rii-blue': '#29b6f6', 'rii-indigo':'#5c6bc0',
    'rii-amber': '#f9a825', 'rii-green': '#66bb6a',
};

let _tipEl = null, _tipTimer = null;

function _initTooltips() {
    _tipEl = document.getElementById('radial-tip-layer');
    if (!_tipEl) return;
    document.querySelectorAll('.radial-item, .radial-item-inner').forEach(btn => {
        if (!btn.dataset.tooltip) return;
        btn.addEventListener('pointerenter', () => {
            clearTimeout(_tipTimer);
            if (!btn._isTouch) _tipTimer = setTimeout(() => _showTip(btn), 320);
        });
        btn.addEventListener('pointerdown', (e) => {
            btn._isTouch = (e.pointerType === 'touch');
            clearTimeout(_tipTimer);
            _hideTip();
        });
        btn.addEventListener('pointerleave', () => _hideTip());
        btn.addEventListener('pointercancel', () => _hideTip());
        btn.addEventListener('click', () => _hideTip());
    });
}

function _showTip(btn) {
    if (!_tipEl) return;
    const colorClass = Array.from(btn.classList).find(c => c in _TIP_COLORS);
    const color = colorClass ? _TIP_COLORS[colorClass] : '#4caf50';
    _tipEl.textContent = btn.dataset.tooltip;
    _tipEl.style.borderBottomColor = color;
    _tipEl.style.left = '-9999px';
    _tipEl.style.top  = '0px';
    void _tipEl.offsetWidth;
    const r = btn.getBoundingClientRect();
    let left = r.left + r.width / 2;
    let top = r.top - _tipEl.offsetHeight - 8;
    left = Math.max(_tipEl.offsetWidth / 2 + 4, Math.min(window.innerWidth - _tipEl.offsetWidth / 2 - 4, left));
    _tipEl.style.left = left + 'px';
    _tipEl.style.top  = top  + 'px';
    _tipEl.classList.add('visible');
}

function _hideTip() { clearTimeout(_tipTimer); if (_tipEl) _tipEl.classList.remove('visible'); }

function _initDrag(container, handle) {
    let dragging = false, moved = false, lastX = 0, lastY = 0;
    handle.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        handle.setPointerCapture(e.pointerId);
        dragging = true; moved = false;
        lastX = e.clientX; lastY = e.clientY;
        const rect = container.getBoundingClientRect();
        container.style.left = rect.left + 'px';
        container.style.top = rect.top + 'px';
        container.style.right = 'auto'; container.style.bottom = 'auto';
        container.classList.add('dragging');
    });
    handle.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const dx = e.clientX - lastX, dy = e.clientY - lastY;
        lastX = e.clientX; lastY = e.clientY;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
        if (!moved) return;
        const rect = container.getBoundingClientRect();
        container.style.left = Math.max(0, Math.min(window.innerWidth - 56, rect.left + dx)) + 'px';
        container.style.top = Math.max(0, Math.min(window.innerHeight - 56, rect.top + dy)) + 'px';
    });
    handle.addEventListener('pointerup', () => {
        if (!dragging) return; dragging = false;
        container.classList.remove('dragging');
        if (moved) {
            container.classList.add('was-dragged');
            ReaderSettings.set('reader_menu_left', parseFloat(container.style.left) || 0);
            ReaderSettings.set('reader_menu_top',  parseFloat(container.style.top)  || 0);
        }
    });
    handle.addEventListener('pointercancel', () => { dragging = false; container.classList.remove('dragging'); });
}

function _restoreMenuPosition(container) {
    const left = ReaderSettings.get('reader_menu_left', null), top = ReaderSettings.get('reader_menu_top', null);
    if (left !== null && top !== null) {
        const vw = window.innerWidth, vh = window.innerHeight;
        container.style.left = Math.max(8, Math.min(vw - 64, left)) + 'px';
        container.style.top = Math.max(8, Math.min(vh - 64, top)) + 'px';
        container.style.right = 'auto'; container.style.bottom = 'auto';
    }
}

function _closeMenu() {
    ['radial-menu-container','edition-picker','font-picker','chapter-picker'].forEach(id => {
        document.getElementById(id)?.classList.remove('open', 'visible');
    });
    if (window.RadialMenu) {
        window.RadialMenu.exitSubmenuState();
    }
    document.body.classList.remove('radial-open');
    _hideTip();
}

function _populateChapterPicker() {
    const list = document.getElementById('chapter-picker-list');
    if (!list) return;
    list.innerHTML = '';
    const params = new URLSearchParams(window.location.search), bookPath = params.get('book');
    const bookKey = (bookPath || '').split('/').pop().toLowerCase();
    if (bookKey) document.body.dataset.book = bookKey;
    const rawBase = (typeof RAW_CONTENT_BASE_URL !== 'undefined') ? RAW_CONTENT_BASE_URL : (typeof BASE_URL !== 'undefined' ? BASE_URL : './');
    const metadataUrl = `${window.location.hostname.includes('github.io') ? rawBase : (typeof BASE_URL !== 'undefined' ? BASE_URL : './')}${bookPath}/metadata.json?v=${Date.now()}`;
    fetch(metadataUrl).then(r => r.json()).then(data => {
        const bookMeta = data[0], allChapters = [...bookMeta.chapters, ...(bookMeta.appendices || [])];
        const currentEdition = params.get('edition') || 'original';
        allChapters.forEach(ch => {
            const chId = ch.file.replace('.md', ''), isActive = (chId === _currentChapterId), hasSubs = ch.subchapters && ch.subchapters.length > 0;
            const isChildActive = hasSubs && ch.subchapters.some(sub => sub.file.replace('.md', '') === _currentChapterId);
            const isSectionActive = isActive || isChildActive;
            const btn = document.createElement('button');
            btn.className = 'chapter-picker-item' + (isActive && !hasSubs ? ' active' : '') + (hasSubs ? ' has-subchapters' : '') + (isChildActive ? ' expanded' : '');
            btn.dataset.chapterId = chId;
            const displayTitle = (currentEdition === 'russian' && ch.russian) ? ch.russian : ch.title;
            btn.innerHTML = displayTitle;
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (!hasSubs) { _closeMenu(); if (typeof updateUrl === 'function') updateUrl(bookPath, chId, params.get('edition')||'original'); }
                else { btn.classList.toggle('expanded'); const sub = btn.nextElementSibling; if (sub) sub.style.display = sub.style.display === 'none' ? 'block' : 'none'; }
            });
            list.appendChild(btn);
            if (hasSubs) {
                const subDiv = document.createElement('div');
                subDiv.className = 'subchapter-picker';
                subDiv.dataset.parentId = chId;
                subDiv.style.display = isSectionActive ? 'block' : 'none';
                ch.subchapters.forEach(sub => {
                    const subId = sub.file.replace('.md', ''), isSubActive = (subId === _currentChapterId);
                    const subBtn = document.createElement('button');
                    subBtn.className = 'chapter-picker-item subchapter' + (isSubActive ? ' active' : '');
                    subBtn.dataset.chapterId = subId;
                    subBtn.dataset.parentId = chId;
                    const displaySubTitle = (currentEdition === 'russian' && sub.russian) ? sub.russian : sub.title;
                    subBtn.innerHTML = displaySubTitle;
                    subBtn.addEventListener('click', (e) => { e.stopPropagation(); _closeMenu(); if (typeof updateUrl === 'function') updateUrl(bookPath, subId, params.get('edition')||'original'); });
                    subDiv.appendChild(subBtn);
                });
                list.appendChild(subDiv);
            }
        });
    }).catch(err => console.error(err));
}

function _syncEditionPickerUI() {
    const current = (new URLSearchParams(window.location.search)).get('edition') || 'original';
    document.querySelectorAll('.edition-option').forEach(btn => btn.classList.toggle('active', btn.dataset.edition === current));
    const btn = document.querySelector('[data-action="edition-pick"]');
    if (btn) btn.textContent = { original:'EN', russian:'RU', starley:'STL', hebrew:'HE' }[current] || 'EN';
}

function _changeFontSize(delta) {
    const next = Math.min(24, Math.max(12, ReaderSettings.getFontSize() + delta));
    ReaderSettings.setFontSize(next); document.documentElement.style.setProperty('--reader-font-size', next + 'px');
}

function _setFontFamily(name) {
    ReaderSettings.setFontFamily(name);
    document.body.classList.remove('font-inter','font-roboto','font-opensans','font-nunito','font-merriweather','font-lora','font-playfair','font-sourceserif','font-literata','font-mono');
    document.body.classList.add('font-' + name); _syncFontPickerUI();
}

function _syncFontPickerUI() {
    const current = ReaderSettings.getFontFamily();
    document.querySelectorAll('.font-option').forEach(btn => btn.classList.toggle('active', btn.dataset.font === current));
}

function _toggleNightMode() {
    const on = document.body.classList.toggle('night-mode'); ReaderSettings.set('reader_night_mode', on);
    const btn = document.querySelector('[data-action="night-mode"]'); if (btn) btn.textContent = on ? '☀' : '☾';
}

function _applyNightMode() {
    if (ReaderSettings.get('reader_night_mode', false)) {
        document.body.classList.add('night-mode');
        const btn = document.querySelector('[data-action="night-mode"]'); if (btn) btn.textContent = '☀';
    }
}

function _cycleTextWidth() {
    const widths = ['narrow', 'medium', 'wide'], current = ReaderSettings.get('reader_text_width', 'wide');
    const next = widths[(widths.indexOf(current) + 1) % widths.length];
    ReaderSettings.set('reader_text_width', next); _applyTextWidth();
}

function _applyTextWidth() {
    const val = ReaderSettings.get('reader_text_width', 'wide');
    document.body.classList.remove('tw-narrow', 'tw-medium', 'tw-wide'); document.body.classList.add('tw-' + val);
}

function _changeLineHeight(delta) {
    const next = Math.round(Math.min(2.4, Math.max(1.2, ReaderSettings.getLineHeight() + delta)) * 100) / 100;
    ReaderSettings.set('reader_line_height', next); _applyLineHeight();
}

ReaderSettings.getLineHeight = function() { return this.get('reader_line_height', 1.65); };
function _applyLineHeight() { document.documentElement.style.setProperty('--reader-line-height', ReaderSettings.getLineHeight()); }

function _printChapter() {
    const area = document.getElementById('content-area'); if (area) area.querySelectorAll('details').forEach(d => d.open = true);
    const wasNight = document.body.classList.contains('night-mode'), wasSepia = document.body.classList.contains('sepia-mode');
    document.body.classList.remove('night-mode', 'sepia-mode'); window.print();
    setTimeout(() => { if (wasNight) document.body.classList.add('night-mode'); if (wasSepia) document.body.classList.add('sepia-mode'); }, 500);
}

function _toggleAllDetails(open) { document.getElementById('content-area')?.querySelectorAll('details').forEach(d => d.open = open); }

function _toggleSepiaMode() {
    const on = document.body.classList.toggle('sepia-mode'); if (on) document.body.classList.remove('night-mode');
    ReaderSettings.set('reader_sepia_mode', on); _syncThemeButtons();
}
function _applySepiaMode() { if (ReaderSettings.get('reader_sepia_mode', false)) { document.body.classList.add('sepia-mode'); document.body.classList.remove('night-mode'); _syncThemeButtons(); } }
function _syncThemeButtons() {
    const n = document.body.classList.contains('night-mode'), s = document.body.classList.contains('sepia-mode');
    const nb = document.querySelector('[data-action="night-mode"]'), sb = document.querySelector('[data-action="sepia-mode"]');
    if (nb) nb.textContent = n ? '☀' : '☾'; if (sb) sb.style.opacity = s ? '1' : '0.7';
}

function _initSearch() {
    const input = document.getElementById('search-input'); if (!input) return;
    let timer = null; input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => _runSearch(input.value.trim()), 180); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.shiftKey ? _searchStep(-1) : _searchStep(+1); else if (e.key === 'Escape') _closeSearch(); });
    document.getElementById('search-next')?.addEventListener('click', () => _searchStep(+1));
    document.getElementById('search-prev')?.addEventListener('click', () => _searchStep(-1));
    document.getElementById('search-close')?.addEventListener('click', () => _closeSearch());
    document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'f') { e.preventDefault(); _openSearch(); } });
}

function _openSearch() {
    const p = document.getElementById('search-panel'), i = document.getElementById('search-input'); if (!p) return;
    p.style.display = 'block'; p.offsetHeight; p.classList.add('open'); setTimeout(() => { i?.focus(); i?.select(); }, 60);
}
function _closeSearch() {
    const p = document.getElementById('search-panel'); if (!p) return; p.classList.remove('open'); setTimeout(() => p.style.display = 'none', 280);
    _clearSearchHighlights(); const i = document.getElementById('search-input'), c = document.getElementById('search-count'); if (i) i.value = ''; if (c) c.textContent = '';
}
function _runSearch(q) {
    _clearSearchHighlights(); _searchMatches = []; if (!q || q.length < 2) { document.getElementById('search-count').textContent = ''; return; }
    const a = document.getElementById('content-area'); if (!a) return; a.querySelectorAll('details').forEach(d => d.open = true);
    _highlightTextNodes(a, new RegExp(q.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&'), 'gi'));
    _searchMatches = Array.from(a.querySelectorAll('.search-highlight'));
    document.getElementById('search-count').textContent = _searchMatches.length ? '1 / ' + _searchMatches.length : 'no results';
    if (_searchMatches.length) { _searchCurrent = 0; _activateMatch(0, false); }
}

function _highlightTextNodes(root, regex) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n => ['SCRIPT','STYLE','INPUT','TEXTAREA'].includes(n.parentElement?.tagName) || n.parentElement?.classList.contains('search-highlight') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
    const nodes = []; let n; while (n = walker.nextNode()) nodes.push(n);
    nodes.forEach(node => {
        const text = node.textContent; if (!regex.test(text)) return; regex.lastIndex = 0;
        const frag = document.createDocumentFragment(); let last = 0, m;
        while (m = regex.exec(text)) {
            if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
            const s = document.createElement('span'); s.className = 'search-highlight'; s.textContent = m[0]; frag.appendChild(s); last = m.index + m[0].length;
        }
        if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
        node.parentNode.replaceChild(frag, node);
    });
}
function _clearSearchHighlights() { document.getElementById('content-area')?.querySelectorAll('.search-highlight').forEach(s => s.parentNode.replaceChild(document.createTextNode(s.textContent), s)); document.getElementById('content-area')?.normalize(); }
function _searchStep(dir) { if (!_searchMatches.length) return; _searchCurrent = (_searchCurrent + dir + _searchMatches.length) % _searchMatches.length; _activateMatch(_searchCurrent, true); }
function _activateMatch(idx, upd) {
    _searchMatches.forEach(m => m.classList.remove('search-current')); const el = _searchMatches[idx]; if (!el) return; el.classList.add('search-current');
    let p = el.parentElement; while (p && p.id !== 'content-area') { if (p.tagName === 'DETAILS') p.open = true; p = p.parentElement; }
    el.scrollIntoView({ behavior: 'smooth', block: 'center' }); if (upd) document.getElementById('search-count').textContent = (idx + 1) + ' / ' + _searchMatches.length;
}

function _initBookmarks() {
    const t = document.getElementById('bookmark-toggle'), m = document.getElementById('bookmarks-modal');
    if (!m) return;
    if (t) t.addEventListener('click', () => _openBookmarksModal());
    document.getElementById('bookmarks-modal-close')?.addEventListener('click', () => _closeBookmarksModal());
    m.querySelector('.bm-modal-backdrop')?.addEventListener('click', () => _closeBookmarksModal());
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && m.style.display !== 'none') _closeBookmarksModal(); });
    document.getElementById('bookmarks-clear')?.addEventListener('click', () => {
        if (confirm('Clear all bookmarks for this chapter?')) {
            _saveBookmarks(_getBookmarks().filter(b => b.chapterId !== _currentChapterId));
            _renderBookmarksList();
            _renderBookmarkAnchors();
            _updateBookmarkButtonState();
            _showReaderToast('Закладки главы очищены');
        }
    });
    let lastTap = 0;
    document.addEventListener('touchend', (e) => {
        const now = Date.now();
        if (now - lastTap < 350) _handleBookmarkTap(e.target);
        lastTap = now;
    }, { passive: true });
    document.addEventListener('dblclick', (e) => _handleBookmarkTap(e.target));
    _renderBookmarkAnchors();
    _updateBookmarkButtonState();
}
function _handleBookmarkTap(target) { const a = document.getElementById('content-area'); if (!a) return; let el = target; while (el && el !== a) { if (['P','H1','H2','H3','H4','H5','LI','TD','BLOCKQUOTE'].includes(el.tagName)) { _toggleBookmark(el); return; } el = el.parentElement; } }
function _openBookmarksModal() { const m = document.getElementById('bookmarks-modal'); if (!m) return; _renderBookmarksList(); m.style.display = 'flex'; document.body.style.overflow = 'hidden'; }
function _closeBookmarksModal() { const m = document.getElementById('bookmarks-modal'); if (m) m.style.display = 'none'; document.body.style.overflow = ''; }
function _getBookmarks() { return ReaderSettings.get('reader_bookmarks', []); }
function _saveBookmarks(l) { ReaderSettings.set('reader_bookmarks', l); }
function _toggleBookmark(el) {
    const text = el.textContent.trim().slice(0, 80), id = (_currentChapterId||'unknown') + '::' + btoa(encodeURIComponent(text)).slice(0, 24);
    let b = _getBookmarks(); const idx = b.findIndex(x => x.id === id);
    if (idx >= 0) {
        b.splice(idx, 1);
        el.querySelector('.bm-anchor')?.remove();
        _flashElement(el, '#fee2e2');
        _showReaderToast('Закладка удалена 🔖');
    }
    else {
        b.push({ id, chapterId: _currentChapterId, text, timestamp: Date.now() });
        const a = document.createElement('span');
        a.className = 'bm-anchor';
        a.dataset.bmId = id;
        el.prepend(a);
        _flashElement(el, '#fef3c7');
        _showReaderToast('Закладка добавлена 🔖');
    }
    _saveBookmarks(b); _renderBookmarksList(); _updateBookmarkButtonState();
}
function _renderBookmarksList() {
    const l = document.getElementById('bookmarks-list'); if (!l) return; const b = _getBookmarks().filter(x => x.chapterId === _currentChapterId); l.innerHTML = '';
    if (!b.length) { l.innerHTML = '<div class="bm-empty">No bookmarks yet. Double-click or double-tap any paragraph to bookmark.</div>'; return; }
    b.forEach(x => {
        const i = document.createElement('div'); i.className = 'bm-item'; i.innerHTML = `<span class="bm-item-icon">🔖</span><span class="bm-item-text">${_escHtml(x.text)}</span><button class="bm-item-del" data-id="${x.id}">✕</button>`;
        i.querySelector('.bm-item-text').addEventListener('click', () => { _closeBookmarksModal(); setTimeout(() => _scrollToBookmark(x.id), 120); });
        i.querySelector('.bm-item-del').addEventListener('click', (e) => { e.stopPropagation(); _removeBookmarkById(x.id); }); l.appendChild(i);
    });
}
function _renderBookmarkAnchors() {
    const a = document.getElementById('content-area'); if (!a) return; a.querySelectorAll('.bm-anchor').forEach(x => x.remove());
    const b = _getBookmarks().filter(x => x.chapterId === _currentChapterId); if (!b.length) return;
    a.querySelectorAll('p, h1, h2, h3, h4, h5, li, td, blockquote').forEach(el => {
        const text = el.textContent.trim().slice(0, 80), id = (_currentChapterId||'unknown') + '::' + btoa(encodeURIComponent(text)).slice(0, 24);
        if (b.find(x => x.id === id) && !el.querySelector('.bm-anchor')) { const an = document.createElement('span'); an.className = 'bm-anchor'; an.dataset.bmId = id; el.prepend(an); }
    });
}
function _scrollToBookmark(id) { const a = document.querySelector(`.bm-anchor[data-bm-id="${id}"]`); if (a) { a.scrollIntoView({ behavior: 'smooth', block: 'center' }); _flashElement(a.parentElement, '#fef3c7'); } }
function _removeBookmarkById(id) { let b = _getBookmarks(); b = b.filter(x => x.id !== id); _saveBookmarks(b); document.querySelector(`.bm-anchor[data-bm-id="${id}"]`)?.remove(); _renderBookmarksList(); _updateBookmarkButtonState(); }
function _updateBookmarkButtonState() {
    const hasBm = _getBookmarks().some(x => x.chapterId === _currentChapterId);
    const b = document.getElementById('bookmark-toggle');
    if (b) b.classList.toggle('has-bookmarks', hasBm);
    const cb = document.querySelector('#header-action-curtain [data-curtain-id="bookmarks"], #header-action-curtain [data-curtain-action="bookmarks"]');
    if (cb) cb.classList.toggle('has-bookmarks', hasBm);
}
function _flashElement(el, c) { if (!el) return; const p = el.style.transition; el.style.transition = 'background 0.15s'; el.style.background = c; setTimeout(() => { el.style.background = ''; setTimeout(() => el.style.transition = p, 300); }, 400); }
function _escHtml(s) { return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

function _handleDeepLinkJump() {
    const urlParams = new URLSearchParams(window.location.search);
    const paraId = urlParams.get('para');
    const searchTerm = urlParams.get('hl') || urlParams.get('highlight') || urlParams.get('phrase');
    const hash = window.location.hash ? window.location.hash.slice(1) : null;

    let targetEl = null;

    if (paraId) {
        targetEl = document.getElementById(paraId);
    }
    if (!targetEl && hash) {
        targetEl = document.getElementById(hash);
    }

    if (!targetEl && searchTerm) {
        const cleanTerm = searchTerm.toLowerCase().trim();
        const blocks = Array.from(document.querySelectorAll('#content-area p, #content-area li, #content-area blockquote, #content-area h1, #content-area h2, #content-area h3, #content-area td'));
        
        targetEl = blocks.find(b => (b.textContent || '').toLowerCase().includes(cleanTerm));
        if (!targetEl) {
            const terms = cleanTerm.split(/\s+/).filter(t => t.length > 2);
            if (terms.length > 0) {
                targetEl = blocks.find(b => {
                    const txt = (b.textContent || '').toLowerCase();
                    return terms.every(t => txt.includes(t));
                });
            }
        }
    }

    if (targetEl) {
        // Expand all parent <details> collapsibles so target element is visible
        let parent = targetEl.parentElement;
        while (parent && parent.id !== 'content-area') {
            if (parent.tagName === 'DETAILS') {
                parent.open = true;
            }
            parent = parent.parentElement;
        }

        setTimeout(() => {
            targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
            targetEl.classList.add('flash-highlight-active');
            setTimeout(() => {
                targetEl.classList.remove('flash-highlight-active');
            }, 2500);
        }, 300);
    }
}

/**
 * Normalizes relative interactive widget iframe src paths (e.g. ../../../../assets/interactive/...)
 * so they resolve relative to the application root (BASE_URL) under GitHub Pages subpaths.
 */
function _normalizeInteractiveIframeHtml(html) {
    const basePrefix = typeof BASE_URL !== 'undefined' ? BASE_URL : './';
    return String(html || '').replace(
        /(<iframe\b[^>]*\bsrc\s*=\s*["'])(?:(?:\.\/|\.\.\/)+)assets\/interactive\//gi,
        `$1${basePrefix}assets/interactive/`
    );
}

// Auto-resize embedded interactive iframes (e.g. IABP Atlas)
if (typeof window !== 'undefined') {
    window.addEventListener('message', (e) => {
        if (e.data && typeof e.data.iabpHeight === 'number') {
            const frames = document.querySelectorAll('#content-area iframe, .iabp-frame');
            frames.forEach(f => {
                f.style.height = `${Math.ceil(e.data.iabpHeight) + 12}px`;
            });
        }
    });
}

// Expose core reader APIs globally
if (typeof window !== 'undefined') {
    window.loadChapter = loadChapter;
    window.cleanupChapterLifecycle = cleanupChapterLifecycle;
    window.safeRenderMath = safeRenderMath;
    window._normalizeInteractiveIframeHtml = _normalizeInteractiveIframeHtml;
}

