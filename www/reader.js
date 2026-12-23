// Komga Lite - comic reader: paged mode (one page at a time) and vertical scroll mode.
// All behaviour comes from Prefs.reader (see settings.js), which is per device type.

const FIT_MODE_LABELS = {
    height: "Fit: Height",
    width: "Fit: Width",
    screen: "Fit: Screen",
    original: "Fit: Original"
};
const SWIPE_MIN_X = 70;
const SWIPE_MIN_DOWN = 95;
const EDGE_TOLERANCE = 3;
const VERTICAL_PROGRESS_DELAY_MS = 800;

const readerEl = (id) => document.getElementById(id);
const pageUrl = (bookId, page) => `/api/v1/books/${bookId}/pages/${page}`;

// ---------- Settings ----------

function applyReaderSettings({ rerender = true } = {}) {
    const s = Prefs.reader;
    const stage = readerEl("reader-stage");
    const reader = readerEl("reader");
    const vertical = s.mode === "vertical";

    stage.classList.toggle("mode-vertical", vertical);
    stage.classList.toggle("mode-paged", !vertical);
    for (const m of Object.keys(FIT_MODE_LABELS)) {
        stage.classList.toggle(`fit-${m}`, !vertical && m === s.fit);
    }
    reader.dataset.bg = s.background;
    reader.style.setProperty("--page-gap", `${s.pageGap}px`);
    reader.style.setProperty("--vertical-width", s.verticalWidth ? `${s.verticalWidth}px` : "100%");

    const fitBtn = readerEl("reader-fit-btn");
    fitBtn.textContent = FIT_MODE_LABELS[s.fit];
    fitBtn.classList.toggle("hidden", vertical);

    // Right-to-left: slider, bottom buttons and two-page spreads follow the reading direction
    const rtl = !vertical && s.direction === "rtl";
    stage.classList.toggle("rtl", rtl);
    readerEl("page-slider").style.direction = rtl ? "rtl" : "ltr";
    readerEl("page-prev").textContent = rtl ? "← Next" : "← Prev";
    readerEl("page-next").textContent = rtl ? "Prev →" : "Next →";

    readerEl("reader-fs-btn").classList.toggle("hidden", !document.fullscreenEnabled);

    if (!rerender || !state.reader.book) return;
    const wasVertical = Boolean(state.reader.strip);
    if (vertical !== wasVertical) {
        teardownVertical();
        renderReaderPage();
    } else if (!vertical) {
        // Spreads switched on/off: show the new layout, otherwise just re-align the page
        if (spreadLayoutNow() !== state.reader.spreadLayout) renderPagedPage();
        else resetStageScroll();
    } else {
        setupVerticalLazyLoading();
    }
}

function cycleFitMode() {
    const modes = Object.keys(FIT_MODE_LABELS);
    const next = modes[(modes.indexOf(Prefs.reader.fit) + 1) % modes.length];
    Prefs.set("reader", { fit: next });
}

// ---------- Open / close ----------

function openReader(book, { incognito = false, pushHistory = true } = {}) {
    const s = Prefs.reader;
    const total = book.media?.pagesCount || 1;
    const savedPage = (!incognito && !book.readProgress?.completed && book.readProgress?.page)
        ? book.readProgress.page
        : 1;

    Prefs.setActiveLibrary(book.libraryId);
    teardownVertical();
    Object.assign(state.reader, {
        book,
        pageSizes: null,
        pageSizesLoading: false,
        spreads: null,
        spreadLayout: false,
        totalPages: total,
        page: Math.min(Math.max(1, savedPage), total),
        incognito,
        completed: book.readProgress?.completed === true,
        lastSavedPage: null,
        endShown: false
    });
    state.reader.preloadCache.clear();

    if (pushHistory && !getBookIdFromUrl()) {
        pushBookUrl(book.id, { incognito });
        state.reader.pushedHistory = true;
    } else {
        setBookUrlParam(book.id, { incognito });
    }

    readerEl("reader-title").textContent = book.metadata?.title || book.name;
    readerEl("reader-incognito-badge").classList.toggle("hidden", !incognito);
    const slider = readerEl("page-slider");
    slider.max = total;
    slider.value = state.reader.page;
    syncMarkButton();
    setHudVisible(s.hudOnOpen);

    readerEl("reader").classList.remove("hidden");
    document.body.style.overflow = "hidden";
    applyReaderSettings({ rerender: false });

    if (incognito) showToast("Opened in Incognito (progress is not tracked)");
    if (s.fullscreen) enterReaderFullscreen();
    renderReaderPage();
}

async function openBookById(bookId, { incognito = false } = {}) {
    try {
        const book = await api(`/books/${encodeURIComponent(bookId)}`);
        if (book) {
            if (book.seriesId && (!state.activeSeries || state.activeSeries.id !== book.seriesId)) {
                try {
                    const series = await api(`/series/${encodeURIComponent(book.seriesId)}`);
                    if (series) {
                        state.activeSeries = series;
                        readerEl("view-series").classList.add("hidden");
                        readerEl("view-books").classList.remove("hidden");
                        readerEl("series-title").textContent = series.metadata?.title || series.name;
                        readerEl("series-summary").textContent = series.metadata?.summary || "";
                        renderSeriesInfo(series);
                    }
                } catch {
                    // The reader still works without the series header
                }
            }
            openReader(book, { incognito, pushHistory: false });
            return true;
        }
    } catch {
        if (state.unreachable) {
            state.activeSeries = null;
            readerEl("view-books").classList.add("hidden");
            readerEl("view-series").classList.remove("hidden");
            state.totalPages = 0;
            renderPagination();
            readerEl("series-grid").innerHTML =
                `<div class="grid-status error">${escapeHtml(getUnreachableMessage("Unable to open book right now."))}</div>`;
            syncConnectionBanner();
            return false;
        }
        showToast(`Book "${bookId}" not found`);
    }
    setBookUrlParam("");
    return false;
}

// Close from the UI (button, Esc, swipe). If opening the book added a browser history entry,
// go back instead, so the phone's Back button and the close button behave the same.
function requestCloseReader(options = {}) {
    if (state.reader.pushedHistory && getBookIdFromUrl()) {
        state.reader.pendingCloseOptions = options;
        history.back();
        return;
    }
    closeReader(options);
}

async function closeReader({ returnToBookSeries = false } = {}) {
    const wasIncognito = state.reader.incognito;
    const closedBook = state.reader.book;
    if (!closedBook) return;

    flushVerticalProgress();
    teardownVertical();
    exitReaderFullscreen();
    readerEl("reader").classList.add("hidden");
    document.body.style.overflow = "";
    state.reader.book = null;
    Prefs.setActiveLibrary("");
    state.reader.incognito = false;
    state.reader.pushedHistory = false;
    setBookUrlParam("");

    if (returnToBookSeries && closedBook.seriesId) {
        if (state.activeSeries && state.activeSeries.id === closedBook.seriesId) {
            await openSeries(state.activeSeries, { syncUrl: true });
        } else {
            await openSeriesById(closedBook.seriesId);
        }
        return;
    }

    if (wasIncognito) {
        updateDocumentTitle();
        return;
    }

    if (state.activeSeries) {
        await openSeries(state.activeSeries, { syncUrl: true });
    } else {
        await refreshSeriesList();
    }
}

async function handleEndOfBook() {
    const { book, incognito } = state.reader;
    if (!book) return;
    if (Prefs.reader.endOfBook === "next") {
        try {
            const next = await api(`/books/${book.id}/next`);
            if (next) {
                flushVerticalProgress();
                openReader(next, { incognito, pushHistory: false });
                setBookUrlParam(next.id, { incognito });
                return;
            }
        } catch {
            // 404 = no next book in this series
        }
        showToast("That was the last book of the series");
    }
    requestCloseReader({ returnToBookSeries: true });
}

// ---------- Fullscreen ----------

function syncFullscreenLabel() {
    const btn = readerEl("reader-fs-btn");
    if (btn) btn.classList.toggle("active", Boolean(document.fullscreenElement));
}

async function enterReaderFullscreen() {
    // Whole page (not just #reader) so dialogs and toasts stay visible in fullscreen
    const el = document.documentElement;
    if (!document.fullscreenElement && el.requestFullscreen) {
        try {
            await el.requestFullscreen();
        } catch {
            // Browsers only allow fullscreen after a tap/click; ignore when blocked
        }
    }
    syncFullscreenLabel();
}

async function exitReaderFullscreen() {
    if (document.fullscreenElement && document.exitFullscreen) {
        try {
            await document.exitFullscreen();
        } catch {
            // Ignore
        }
    }
    syncFullscreenLabel();
}

// ---------- Rendering ----------

function renderReaderPage() {
    if (!state.reader.book) return;
    if (Prefs.reader.mode === "vertical") {
        if (!state.reader.strip) buildVerticalStrip();
        else scrollToVerticalPage(state.reader.page);
    } else {
        renderPagedPage();
    }
}

function updatePageIndicator(lastShown = state.reader.page) {
    const { page, totalPages } = state.reader;
    readerEl("page-slider").value = page;
    const shown = lastShown > page ? `${page}–${lastShown}` : `${page}`;
    readerEl("page-indicator").textContent = `${shown} / ${totalPages}`;
    // The corner badge pads to the width of the total (09/70, 008/120) so it doesn't change size
    const pad = (n) => String(n).padStart(String(totalPages).length, "0");
    const badge = lastShown > page ? `${pad(page)}–${pad(lastShown)}` : pad(page);
    readerEl("reader-page-badge").textContent = `${badge}/${totalPages}`;
    updateDocumentTitle();
}

function resetStageScroll() {
    const stage = readerEl("reader-stage");
    stage.scrollTop = 0;
    // Right-to-left readers start on the right side of a page that is wider than the screen
    stage.scrollLeft = Prefs.reader.direction === "rtl" ? stage.scrollWidth : 0;
}

// ---------- Two-page spreads ----------
// Page 1 (the cover) and wide pages are shown alone; other pages are paired in order.

function spreadsActive() {
    const s = Prefs.reader;
    if (s.mode !== "paged" || s.spread === "off") return false;
    return s.spread === "always" || window.innerWidth > window.innerHeight;
}

// True when pages are being paired right now (spreads wanted and page sizes known)
function spreadLayoutNow() {
    return spreadsActive() && Boolean(state.reader.spreads);
}

// Page sizes tell which pages are already double-width. Until they arrive, pages are shown alone.
async function loadPageSizes(book) {
    if (state.reader.pageSizes || state.reader.pageSizesLoading) return;
    state.reader.pageSizesLoading = true;
    try {
        const pages = await api(`/books/${book.id}/pages`);
        if (state.reader.book?.id !== book.id) return;
        state.reader.pageSizes = new Map((Array.isArray(pages) ? pages : []).map(p => [p.number, p]));
        state.reader.spreads = buildSpreads();
        if (spreadsActive() && Prefs.reader.mode === "paged") renderPagedPage();
    } catch {
        // Single pages keep working
    } finally {
        if (state.reader.book?.id === book.id) state.reader.pageSizesLoading = false;
    }
}

function buildSpreads() {
    const { totalPages, pageSizes } = state.reader;
    const wide = (n) => {
        const p = pageSizes.get(n);
        return Boolean(p && p.width > p.height);
    };
    const spreads = [];
    let n = 1;
    while (n <= totalPages) {
        if (n === 1 || n === totalPages || wide(n) || wide(n + 1)) {
            spreads.push([n]);
            n += 1;
        } else {
            spreads.push([n, n + 1]);
            n += 2;
        }
    }
    return spreads;
}

// The page(s) shown together with `page`
function pagesShownWith(page) {
    if (!spreadsActive()) return [page];
    if (!state.reader.spreads) {
        loadPageSizes(state.reader.book);
        return [page];
    }
    return state.reader.spreads.find(sp => sp.includes(page)) || [page];
}

function renderPagedPage() {
    const { book, totalPages } = state.reader;
    const pages = pagesShownWith(state.reader.page);
    const page = pages[0];
    const last = pages[pages.length - 1];
    state.reader.page = page;
    state.reader.spreadLayout = spreadLayoutNow();

    const img = readerEl("reader-img");
    img.classList.remove("hidden");
    img.dataset.fallbackApplied = "0";
    img.src = pageUrl(book.id, page);
    // Wider pages need the real size before scrolling to the right edge (right-to-left)
    img.onload = () => { if (Prefs.reader.direction === "rtl") resetStageScroll(); };

    const img2 = readerEl("reader-img2");
    img2.classList.toggle("hidden", pages.length < 2);
    if (pages.length === 2) {
        img2.dataset.fallbackApplied = "0";
        img2.src = pageUrl(book.id, last);
    } else {
        img2.removeAttribute("src");
    }
    readerEl("reader-stage").classList.toggle("spread", pages.length === 2);

    resetStageScroll();
    updatePageIndicator(last);
    // The last page shown counts as read, so the final spread completes the book
    saveProgress(last);

    const ahead = Prefs.reader.preload;
    for (let p = page - 1; p <= Math.min(totalPages, last + ahead); p++) {
        if (p < 1 || pages.includes(p) || state.reader.preloadCache.has(p)) continue;
        const pre = new Image();
        pre.src = pageUrl(book.id, p);
        state.reader.preloadCache.add(p);
    }
}

function saveProgress(page) {
    const { book, totalPages, incognito } = state.reader;
    if (!book || incognito || state.reader.lastSavedPage === page) return;
    state.reader.lastSavedPage = page;
    const completed = page >= totalPages;
    if (completed && !state.reader.completed) {
        state.reader.completed = true;
        syncMarkButton();
    }
    api(`/books/${book.id}/read-progress`, {
        method: "PATCH",
        body: JSON.stringify({ page, completed })
    }).catch(() => {});
}

function turnPage(delta) {
    if (!state.reader.book) return;
    if (Prefs.reader.mode === "vertical") {
        scrollVerticalByScreen(delta);
        return;
    }
    // Step over the whole spread on screen (renderPagedPage aligns to the spread of the new page)
    const shown = pagesShownWith(state.reader.page);
    const next = delta > 0 ? shown[shown.length - 1] + 1 : shown[0] - 1;
    if (next >= 1 && next <= state.reader.totalPages) {
        state.reader.page = next;
        renderPagedPage();
        if (Prefs.reader.hudAutoHide && state.reader.hudVisible) setHudVisible(false);
    } else if (next > state.reader.totalPages) {
        handleEndOfBook();
    }
}

// "Forward"/"back" in screen terms, honouring right-to-left reading
function turnPageTowards(side) {
    const rtl = Prefs.reader.mode === "paged" && Prefs.reader.direction === "rtl";
    const forward = side === "right" ? !rtl : rtl;
    turnPage(forward ? 1 : -1);
}

// ---------- Vertical scroll mode ----------

async function buildVerticalStrip() {
    const { book, totalPages } = state.reader;
    const stage = readerEl("reader-stage");
    readerEl("reader-img").classList.add("hidden");
    readerEl("reader-img").removeAttribute("src");
    readerEl("reader-img2").classList.add("hidden");
    readerEl("reader-img2").removeAttribute("src");
    stage.classList.remove("spread");
    state.reader.spreadLayout = false;

    const strip = document.createElement("div");
    strip.className = "reader-strip";
    strip.id = "reader-strip";
    state.reader.strip = strip;
    state.reader.stripImgs = [];

    // Page sizes let every page reserve its exact height before it loads, so scrolling never jumps
    let sizes = [];
    try {
        const pages = await api(`/books/${book.id}/pages`);
        if (Array.isArray(pages)) sizes = pages;
    } catch {
        // Unknown sizes: fall back to a typical comic page ratio
    }
    if (state.reader.strip !== strip) return; // reader closed or mode changed meanwhile

    for (let p = 1; p <= totalPages; p++) {
        const img = document.createElement("img");
        const size = sizes[p - 1];
        img.width = size?.width || 1000;
        img.height = size?.height || 1500;
        img.alt = `Page ${p}`;
        img.decoding = "async";
        img.dataset.page = String(p);
        attachImagePlaceholder(img);
        strip.appendChild(img);
        state.reader.stripImgs.push(img);
    }

    const end = document.createElement("div");
    end.className = "reader-strip-end";
    end.innerHTML = `
        <p class="muted">End of book</p>
        <div class="reader-strip-end-actions">
            <button class="btn" type="button" data-end="series">Back to series</button>
            <button class="btn primary" type="button" data-end="next">Next book</button>
        </div>`;
    end.addEventListener("click", async (e) => {
        const action = e.target.closest("button")?.dataset.end;
        if (!action) return;
        e.stopPropagation();
        if (action === "series") {
            requestCloseReader({ returnToBookSeries: true });
            return;
        }
        try {
            const next = await api(`/books/${state.reader.book.id}/next`);
            if (next) {
                flushVerticalProgress();
                openReader(next, { incognito: state.reader.incognito, pushHistory: false });
                setBookUrlParam(next.id, { incognito: state.reader.incognito });
                return;
            }
        } catch {
            // no next book
        }
        showToast("That was the last book of the series");
    });
    strip.appendChild(end);

    stage.appendChild(strip);
    setupVerticalLazyLoading();
    scrollToVerticalPage(state.reader.page);
    updatePageIndicator();
    stage.addEventListener("scroll", onVerticalScroll, { passive: true });
}

function setupVerticalLazyLoading() {
    const { strip, stripImgs, book } = state.reader;
    if (!strip) return;
    state.reader.observer?.disconnect();
    // Load pages within N screens of the visible area ("Pages to load ahead" setting)
    const screens = Math.max(1, Prefs.reader.preload / 2);
    const observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const img = entry.target;
            img.src = pageUrl(book.id, img.dataset.page);
            observer.unobserve(img);
        }
    }, { root: readerEl("reader-stage"), rootMargin: `${screens * 100}% 0px` });
    stripImgs.forEach(img => { if (!img.getAttribute("src")) observer.observe(img); });
    state.reader.observer = observer;
}

function scrollToVerticalPage(page) {
    const img = state.reader.stripImgs?.[page - 1];
    if (!img) return;
    readerEl("reader-stage").scrollTop = page === 1 ? 0 : img.offsetTop;
    state.reader.page = page;
    updatePageIndicator();
}

function scrollVerticalByScreen(direction) {
    const stage = readerEl("reader-stage");
    stage.scrollBy({ top: direction * stage.clientHeight * 0.85, behavior: "smooth" });
}

function onVerticalScroll() {
    if (state.reader.scrollRaf) return;
    state.reader.scrollRaf = requestAnimationFrame(() => {
        state.reader.scrollRaf = null;
        const { stripImgs, totalPages } = state.reader;
        if (!stripImgs?.length) return;
        const stage = readerEl("reader-stage");
        const marker = stage.scrollTop + stage.clientHeight / 3;

        // Binary search for the last page whose top is above the marker line
        let lo = 0, hi = stripImgs.length - 1, current = 0;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (stripImgs[mid].offsetTop <= marker) { current = mid; lo = mid + 1; } else { hi = mid - 1; }
        }
        let page = current + 1;
        const lastImg = stripImgs[stripImgs.length - 1];
        if (stage.scrollTop + stage.clientHeight >= lastImg.offsetTop + lastImg.offsetHeight - 4) page = totalPages;

        if (page !== state.reader.page) {
            state.reader.page = page;
            updatePageIndicator();
            if (Prefs.reader.hudAutoHide && state.reader.hudVisible) setHudVisible(false);
            clearTimeout(state.reader.progressTimer);
            state.reader.progressTimer = setTimeout(() => saveProgress(state.reader.page), VERTICAL_PROGRESS_DELAY_MS);
        }
    });
}

function flushVerticalProgress() {
    if (!state.reader.progressTimer) return;
    clearTimeout(state.reader.progressTimer);
    state.reader.progressTimer = null;
    saveProgress(state.reader.page);
}

function teardownVertical() {
    const stage = readerEl("reader-stage");
    stage.removeEventListener("scroll", onVerticalScroll);
    state.reader.observer?.disconnect();
    state.reader.observer = null;
    clearTimeout(state.reader.progressTimer);
    state.reader.progressTimer = null;
    if (state.reader.scrollRaf) cancelAnimationFrame(state.reader.scrollRaf);
    state.reader.scrollRaf = null;
    state.reader.strip?.remove();
    state.reader.strip = null;
    state.reader.stripImgs = null;
}

// ---------- Toolbars & read status ----------

function setHudVisible(visible) {
    state.reader.hudVisible = visible;
    readerEl("reader-hud-top").classList.toggle("hud-hidden", !visible);
    readerEl("reader-hud-bottom").classList.toggle("hud-hidden", !visible);
    // Takes over from the bottom toolbar's page number
    readerEl("reader-page-badge").classList.toggle("hidden", visible);
}

function toggleReaderHud() {
    setHudVisible(!state.reader.hudVisible);
}

function syncMarkButton() {
    const btn = readerEl("reader-mark-btn");
    const done = state.reader.completed;
    btn.textContent = done ? "Mark unread" : "Mark read";
    btn.classList.toggle("primary", !done);
}

async function toggleReadStatus() {
    const b = state.reader.book;
    if (!b) return;
    try {
        if (state.reader.completed) {
            await api(`/books/${b.id}/read-progress`, { method: "DELETE" });
            state.reader.completed = false;
            showToast("Marked as unread");
        } else {
            await api(`/books/${b.id}/read-progress`, {
                method: "PATCH",
                body: JSON.stringify({ page: state.reader.totalPages, completed: true })
            });
            state.reader.completed = true;
            showToast("Marked as read");
        }
        state.reader.lastSavedPage = null;
        syncMarkButton();
    } catch {
        showToast("Komga instance unreachable");
    }
}

// ---------- Gestures ----------

// Which sides of the page are already fully visible (nothing left to scroll in that direction)
function getStageScrollEdges(stage) {
    const maxX = stage.scrollWidth - stage.clientWidth;
    const maxY = stage.scrollHeight - stage.clientHeight;
    // Right-to-left scroll containers report negative scrollLeft in some browsers
    const x = Math.abs(stage.scrollLeft);
    return {
        left: x <= EDGE_TOLERANCE,
        right: x >= maxX - EDGE_TOLERANCE,
        top: stage.scrollTop <= EDGE_TOLERANCE,
        bottom: stage.scrollTop >= maxY - EDGE_TOLERANCE
    };
}

// What a one-finger swipe means. "edges" = scroll edges when the finger touched down:
// a sideways swipe only counts if the page was already scrolled to that edge, otherwise it just scrolls.
// Returns "swipe-left" (finger moved left), "swipe-right", "close" or null.
function decideSwipeAction(dx, dy, edges) {
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    if (absX >= SWIPE_MIN_X && absX > absY * 1.35) {
        if (dx < 0 && edges.right) return "swipe-left";
        if (dx > 0 && edges.left) return "swipe-right";
        return null;
    }
    if (dy >= SWIPE_MIN_DOWN && absY > absX * 1.35 && edges.top) return "close";
    return null;
}

function getTapZone(x, width) {
    if (!Prefs.reader.tapZones) return "middle";
    const ratio = Prefs.reader.tapZoneSize / 100;
    if (x < width * ratio) return "left";
    if (x > width * (1 - ratio)) return "right";
    return "middle";
}

function isPinchZoomed() {
    return Boolean(window.visualViewport && window.visualViewport.scale > 1.01);
}

function handleSwipe(action) {
    const s = Prefs.reader;
    if (action === "close") {
        if (s.swipeClose) requestCloseReader();
        return false;
    }
    if (s.mode === "vertical" || !s.swipePages) return false;
    // Finger moving left reveals what is on the right
    turnPageTowards(action === "swipe-left" ? "right" : "left");
    return true;
}

function handleTap(x) {
    const zone = getTapZone(x, window.innerWidth);
    if (zone === "middle") {
        toggleReaderHud();
    } else if (Prefs.reader.mode === "vertical") {
        scrollVerticalByScreen(zone === "right" ? 1 : -1);
    } else {
        turnPageTowards(zone);
    }
}

// ---------- Keyboard ----------

function handleReaderKey(e) {
    if (!state.reader.book || e.altKey || e.ctrlKey || e.metaKey) return;
    if (!readerEl("settings-modal").classList.contains("hidden")) return;
    const vertical = Prefs.reader.mode === "vertical";
    const stage = readerEl("reader-stage");

    switch (e.key) {
        case "ArrowRight":
            e.preventDefault();
            if (vertical) scrollVerticalByScreen(1); else turnPageTowards("right");
            break;
        case "ArrowLeft":
            e.preventDefault();
            if (vertical) scrollVerticalByScreen(-1); else turnPageTowards("left");
            break;
        case " ":
        case "PageDown":
            e.preventDefault();
            // Read the rest of a tall page first, then go to the next one
            if (vertical || !getStageScrollEdges(stage).bottom) scrollVerticalByScreen(e.shiftKey ? -1 : 1);
            else turnPage(e.shiftKey ? -1 : 1);
            break;
        case "PageUp":
            e.preventDefault();
            if (vertical || !getStageScrollEdges(stage).top) scrollVerticalByScreen(-1);
            else turnPage(-1);
            break;
        case "ArrowDown":
        case "ArrowUp":
            e.preventDefault();
            stage.scrollBy({ top: (e.key === "ArrowDown" ? 1 : -1) * stage.clientHeight * 0.15 });
            break;
        case "Escape":
            if (!document.fullscreenElement) requestCloseReader();
            break;
        case "f":
            if (!vertical) cycleFitMode();
            break;
    }
}

// ---------- Wiring ----------

function initReader() {
    const stage = readerEl("reader-stage");
    attachImagePlaceholder(readerEl("reader-img"));
    attachImagePlaceholder(readerEl("reader-img2"));

    // "When wider than tall": rotating the phone or resizing the window switches between one and two pages
    let resizeRaf = null;
    window.addEventListener("resize", () => {
        cancelAnimationFrame(resizeRaf);
        resizeRaf = requestAnimationFrame(() => {
            if (state.reader.book && Prefs.reader.mode === "paged" && spreadLayoutNow() !== state.reader.spreadLayout) {
                renderPagedPage();
            }
        });
    });

    readerEl("reader-close").onclick = () => requestCloseReader();
    readerEl("page-prev").onclick = () => turnPageTowards("left");
    readerEl("page-next").onclick = () => turnPageTowards("right");
    readerEl("reader-fit-btn").onclick = cycleFitMode;
    readerEl("reader-mark-btn").onclick = toggleReadStatus;
    readerEl("reader-settings-btn").onclick = () => openSettingsModal();
    readerEl("reader-fs-btn").onclick = async () => {
        if (document.fullscreenElement) await exitReaderFullscreen();
        else await enterReaderFullscreen();
    };
    document.addEventListener("fullscreenchange", syncFullscreenLabel);

    readerEl("page-slider").oninput = (e) => {
        const page = Number(e.target.value);
        if (Prefs.reader.mode === "vertical") {
            scrollToVerticalPage(page);
        } else {
            state.reader.page = page;
            renderPagedPage();
        }
    };

    let touchStart = null;
    let suppressNextClick = false;

    stage.addEventListener("touchstart", (e) => {
        if (!state.reader.book || e.touches.length !== 1 || isPinchZoomed()) {
            touchStart = null;
            return;
        }
        const t = e.touches[0];
        touchStart = { x: t.clientX, y: t.clientY, edges: getStageScrollEdges(stage) };
    }, { passive: true });

    stage.addEventListener("touchmove", (e) => {
        if (e.touches.length > 1) touchStart = null; // pinch zoom, never a swipe
    }, { passive: true });

    stage.addEventListener("touchend", (e) => {
        if (!touchStart || !state.reader.book || e.changedTouches.length !== 1) {
            touchStart = null;
            return;
        }
        const t = e.changedTouches[0];
        const action = decideSwipeAction(t.clientX - touchStart.x, t.clientY - touchStart.y, touchStart.edges);
        touchStart = null;
        if (!action) return;
        suppressNextClick = true;
        setTimeout(() => { suppressNextClick = false; }, 250);
        handleSwipe(action);
    }, { passive: true });

    stage.addEventListener("touchcancel", () => { touchStart = null; }, { passive: true });

    stage.addEventListener("click", (e) => {
        if (!state.reader.book || e.target.closest(".reader-strip-end")) return;
        if (suppressNextClick) {
            suppressNextClick = false;
            return;
        }
        handleTap(e.clientX);
    });

    // Desktop: arrow cursors hint that the sides turn pages
    stage.addEventListener("mousemove", (e) => {
        const zone = getTapZone(e.clientX, window.innerWidth);
        stage.style.cursor = zone === "left" ? "w-resize" : zone === "right" ? "e-resize" : "";
    });

    document.addEventListener("keydown", handleReaderKey);

    Prefs.onChange((prefs, source) => {
        if (source !== "sync") applyReaderSettings();
    });
    applyReaderSettings({ rerender: false });
}
