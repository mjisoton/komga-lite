const PAGE_CACHE_KEY = "komga_lite_pages_v1";
const PAGE_SIZE_KEY = "komga_lite_page_size_v1";
const LIBRARY_KEY = "komga_lite_library_v1";
const STATUS_KEY = "komga_lite_status_v1";
const PLACEHOLDER_SRC = "/placeholder.svg";
const API_TIMEOUT_MS = 4000;
const SEARCH_KEY = "komga_lite_search_v1";

function loadSavedSearchQuery() {
    try {
        return localStorage.getItem(SEARCH_KEY) || "";
    } catch {
        return "";
    }
}

function saveSearchQuery(query) {
    try {
        localStorage.setItem(SEARCH_KEY, query || "");
    } catch {
        // Ignore
    }
}

function loadPageCache() {
    try {
        const raw = localStorage.getItem(PAGE_CACHE_KEY);
        return raw ? JSON.parse(raw) : {};
    } catch {
        return {};
    }
}

function savePageCache(cacheObj) {
    try {
        localStorage.setItem(PAGE_CACHE_KEY, JSON.stringify(cacheObj));
    } catch {
        // Ignore storage quota errors
    }
}

function loadSavedPageSize() {
    try {
        const val = Number(localStorage.getItem(PAGE_SIZE_KEY));
        return [20, 40, 80, 120].includes(val) ? val : 40;
    } catch {
        return 40;
    }
}

function savePageSize(size) {
    try {
        localStorage.setItem(PAGE_SIZE_KEY, String(size));
    } catch {
        // Ignore
    }
}

function loadSavedLibraryId() {
    try {
        return localStorage.getItem(LIBRARY_KEY) || "";
    } catch {
        return "";
    }
}

function saveLibraryId(libId) {
    try {
        localStorage.setItem(LIBRARY_KEY, libId || "");
    } catch {
        // Ignore
    }
}

function loadSavedStatusFilter() {
    try {
        const val = localStorage.getItem(STATUS_KEY) || "";
        return ["", "UNREAD", "IN_PROGRESS", "READ"].includes(val) ? val : "";
    } catch {
        return "";
    }
}

function saveStatusFilter(status) {
    try {
        localStorage.setItem(STATUS_KEY, status || "");
    } catch {
        // Ignore
    }
}

function getSeriesIdFromUrl() {
    const params = new URLSearchParams(window.location.search);
    return (params.get("series") || params.get("s") || "").trim();
}

function setSeriesUrlParam(seriesId) {
    const url = new URL(window.location.href);
    if (seriesId) {
        url.searchParams.set("series", seriesId);
    } else {
        url.searchParams.delete("series");
        url.searchParams.delete("s");
    }
    window.history.replaceState({}, "", url.toString());
}

function getBookIdFromUrl() {
    const params = new URLSearchParams(window.location.search);
    return (params.get("book") || params.get("b") || "").trim();
}

function getIncognitoFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const val = (params.get("incognito") || "").trim().toLowerCase();
    return val === "1" || val === "true" || val === "yes";
}

function setBookUrlParam(bookId, { incognito = false } = {}) {
    const url = new URL(window.location.href);
    if (bookId) {
        url.searchParams.set("book", bookId);
        if (incognito) {
            url.searchParams.set("incognito", "1");
        } else {
            url.searchParams.delete("incognito");
        }
    } else {
        url.searchParams.delete("book");
        url.searchParams.delete("b");
        url.searchParams.delete("incognito");
    }
    window.history.replaceState({}, "", url.toString());
}

function buildSeriesUrl(seriesId) {
    const url = new URL(window.location.href);
    url.searchParams.delete("book");
    url.searchParams.delete("b");
    url.searchParams.delete("incognito");
    url.searchParams.set("series", seriesId);
    return `${url.pathname}${url.search}`;
}

function buildBookUrl(book, { incognito = false } = {}) {
    const url = new URL(window.location.href);
    if (book.seriesId) {
        url.searchParams.set("series", book.seriesId);
    }
    url.searchParams.set("book", book.id);
    if (incognito) {
        url.searchParams.set("incognito", "1");
    } else {
        url.searchParams.delete("incognito");
    }
    return `${url.pathname}${url.search}`;
}

function isPlainLeftClick(e) {
    return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

const state = {
    libraries: [],
    collections: [],
    selectedLibraryId: loadSavedLibraryId(),

statusFilter: loadSavedStatusFilter(),
    searchQuery: loadSavedSearchQuery(),
    sort: "metadata.titleSort,asc",
    page: 0,
    size: loadSavedPageSize(),
    totalPages: 0,
    activeSeries: null,
    modalSeries: null,
    unreachable: false,
    unreachableDetail: "",
    pageCache: loadPageCache(),
    inflightPageRequests: new Map(),
    warmer: {
        running: false,
        generation: 0
    },
    autocomplete: {
        indexByLibrary: new Map(),
        inflightByLibrary: new Map(),
        suggestions: [],
        activeIndex: -1,
        tokenInfo: null
    },
    reader: {
        book: null,
        page: 1,
        totalPages: 1,
        fitMode: "height",
        hudVisible: true,
        incognito: false,
        preloadCache: new Set()
    }
};

// --- Komga Reachability Warning (Deduplicated per Screen) ---
function hasVisibleGridError() {
    const visibleSection = state.activeSeries
        ? document.getElementById("view-books")
        : document.getElementById("view-series");
    if (!visibleSection || visibleSection.classList.contains("hidden")) {
        return false;
    }
    return Boolean(visibleSection.querySelector(".grid-status.error"));
}

function syncConnectionBanner() {
    const banner = document.getElementById("connection-banner");
    const textEl = document.getElementById("connection-banner-text");
    if (!banner || !textEl) return;

    if (!state.unreachable || hasVisibleGridError()) {
        banner.classList.add("hidden");
        return;
    }

    const baseMsg = !navigator.onLine
        ? "No internet connection — Komga instance unreachable."
        : "Komga instance unreachable. Unable to connect to the Komga server.";
    textEl.textContent = state.unreachableDetail ? `${baseMsg} (${state.unreachableDetail})` : baseMsg;
    banner.classList.remove("hidden");
}

function setKomgaUnreachable(isUnreachable, detail = "") {
    state.unreachable = Boolean(isUnreachable);
    state.unreachableDetail = isUnreachable ? detail : "";
    syncConnectionBanner();
}

function getUnreachableMessage(contextText = "Unable to connect to the Komga server.") {
    const base = !navigator.onLine
        ? "No internet connection — Komga instance unreachable."
        : `Komga instance unreachable. ${contextText}`;
    return state.unreachableDetail ? `${base} (${state.unreachableDetail})` : base;
}

function attachImagePlaceholder(imgEl) {
    if (!imgEl) return;
    imgEl.addEventListener("error", () => {
        if (imgEl.dataset.fallbackApplied === "1") return;
        imgEl.dataset.fallbackApplied = "1";
        imgEl.src = PLACEHOLDER_SRC;
    });
}

// --- Dynamic Document Title ---
function updateDocumentTitle() {
    const appName = "Komga Lite";

    if (state.reader.book) {
        const bookTitle = state.reader.book.metadata?.title || state.reader.book.name;
        const inc = state.reader.incognito ? " [Incognito]" : "";
        document.title = `${bookTitle} (${state.reader.page}/${state.reader.totalPages})${inc} — ${appName}`;
        return;
    }

    if (state.activeSeries) {
        const seriesTitle = state.activeSeries.metadata?.title || state.activeSeries.name;
        document.title = `${seriesTitle} — ${appName}`;
        return;
    }

    if (state.searchQuery.trim()) {
        document.title = `Search: ${state.searchQuery.trim()} — ${appName}`;
        return;
    }

    if (state.statusFilter) {
        const labels = { UNREAD: "Unread", IN_PROGRESS: "Reading", READ: "Read" };
        if (labels[state.statusFilter]) {
            document.title = `${labels[state.statusFilter]} — ${appName}`;
            return;
        }
    }

    if (state.selectedLibraryId) {
        const lib = state.libraries.find(l => String(l.id) === String(state.selectedLibraryId));
        if (lib) {
            document.title = `${lib.name} — ${appName}`;
            return;
        }
    }

    document.title = appName;
}

// --- API Helper (Fast Timeout + Reachability Detection) ---
async function api(path, options = {}) {
    const { timeoutMs = API_TIMEOUT_MS, signal: externalSignal, headers, ...fetchOptions } = options;
    const controller = new AbortController();
    let timedOut = false;

    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, timeoutMs);

    if (externalSignal) {
        if (externalSignal.aborted) {
            controller.abort();
        } else {
            externalSignal.addEventListener("abort", () => controller.abort(), { once: true });
        }
    }

    let res;
    try {
        res = await fetch(`/api/v1${path}`, {
            cache: "no-store",
            signal: controller.signal,
            headers: {
                "Content-Type": "application/json",
                ...(headers || {})
            },
            ...fetchOptions
        });
    } catch (err) {
        const reason = timedOut
            ? `Timed out after ${(timeoutMs / 1000).toFixed(0)}s`
            : (err?.message || "Network error");
        setKomgaUnreachable(true, reason);
        throw new Error(`Komga unreachable: ${reason}`);
    } finally {
        clearTimeout(timer);
    }

    if (!res.ok) {
        if (res.status >= 500) {
            setKomgaUnreachable(true, `HTTP ${res.status}`);
        }
        throw new Error(`API ${res.status}: ${res.statusText}`);
    }

    setKomgaUnreachable(false);

    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
}

function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.add("hidden"), 2400);
}

function updateResultsCount(totalMatching, totalBeforeClientFilter = null) {
    const el = document.getElementById("results-count");
    if (!el) return;
    if (typeof totalBeforeClientFilter === "number" && totalBeforeClientFilter !== totalMatching) {
        el.textContent = `${totalMatching} series (of ${totalBeforeClientFilter})`;
    } else {
        el.textContent = `${totalMatching} series`;
    }
}

function formatDate(isoStr) {
    if (!isoStr) return "";
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return isoStr;
    return d.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric"
    });
}

function getSeriesCreators(series) {
    const list = [
        ...(series.booksMetadata?.authors || []),
        ...(series.metadata?.authors || [])
    ];
    const seen = new Set();
    const names = [];
    for (const entry of list) {
        const name = (typeof entry === "string" ? entry : entry?.name || "").trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            names.push(name);
        }
    }
    return names;
}

function getSeriesTags(series) {
    const list = [
        ...(series.metadata?.tags || []),
        ...(series.booksMetadata?.tags || [])
    ];
    const seen = new Set();
    const tags = [];
    for (const raw of list) {
        const tag = String(raw || "").trim();
        if (!tag) continue;
        const key = tag.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            tags.push(tag);
        }
    }
    return tags;
}

// --- Numeric Comparator Helper ---
function parseNumericExpr(rawVal) {
    const match = String(rawVal).trim().match(/^(>=|<=|>|<|=)?\s*(\d+)$/);
    if (!match) return null;
    const op = match[1] || "=";
    const num = Number(match[2]);
    return { op, num };
}

function compareNumber(actual, expr) {
    if (!expr || typeof actual !== "number") return true;
    switch (expr.op) {
        case ">":  return actual > expr.num;
        case "<":  return actual < expr.num;
        case ">=": return actual >= expr.num;
        case "<=": return actual <= expr.num;
        case "=":
        default:   return actual === expr.num;
    }
}

// --- Search Query Flag Parser ---
function parseSearchInput() {
    const conditions = [];
    const textTokens = [];
    const booksFilters = [];
    const pagesFilters = [];
    const artistSubstrings = [];
    const includeTags = [];
    const excludeTags = [];

    if (state.selectedLibraryId) {
        conditions.push({
            libraryId: { operator: "is", value: state.selectedLibraryId }
        });
    }

    if (state.statusFilter) {
        conditions.push({
            readStatus: { operator: "is", value: state.statusFilter }
        });
    }

    const tokenRegex = /(-?[a-zA-Z]+):(?:"([^"]+)"|(\S+))|(\S+)/g;
    let match;

    while ((match = tokenRegex.exec(state.searchQuery.trim())) !== null) {
        if (match[1]) {
            const rawKey = match[1].toLowerCase();
            const isNegated = rawKey.startsWith("-");
            const key = isNegated ? rawKey.slice(1) : rawKey;
            const val = (match[2] || match[3] || "").trim();

            if (!val) continue;

            switch (key) {
                case "status": {
                    const map = { unread: "UNREAD", read: "READ", reading: "IN_PROGRESS" };
                    if (map[val.toLowerCase()]) {
                        conditions.push({
                            readStatus: {
                                operator: isNegated ? "isNot" : "is",
                                value: map[val.toLowerCase()]
                            }
                        });
                    }
                    break;
                }
                case "tag": {
                    if (isNegated) {
                        excludeTags.push(val.toLowerCase());
                    } else {
                        includeTags.push(val.toLowerCase());
                        conditions.push({ tag: { operator: "is", value: val } });
                    }
                    break;
                }
                case "artist":
                case "author": {
                    artistSubstrings.push(val.toLowerCase());
                    break;
                }
                case "genre":
                    conditions.push({ genre: { operator: isNegated ? "isNot" : "is", value: val } });
                    break;
                case "publisher":
                    conditions.push({ publisher: { operator: isNegated ? "isNot" : "is", value: val } });
                    break;
                case "complete":
                    conditions.push({ complete: { operator: val.toLowerCase() === "true" ? "isTrue" : "isFalse" } });
                    break;
                case "books": {
                    const expr = parseNumericExpr(val);
                    if (expr) booksFilters.push(expr);
                    else textTokens.push(`${match[1]}:${val}`);
                    break;
                }
                case "pages": {
                    const expr = parseNumericExpr(val);
                    if (expr) pagesFilters.push(expr);
                    else textTokens.push(`${match[1]}:${val}`);
                    break;
                }
                default:
                    textTokens.push(`${match[1]}:${val}`);
            }
        } else if (match[4]) {
            textTokens.push(match[4]);
        }
    }

    const payload = {};
    if (conditions.length === 1) {
        payload.condition = conditions[0];
    } else if (conditions.length > 1) {
        payload.condition = { allOf: conditions };
    }

    if (textTokens.length > 0) {
        payload.fullTextSearch = textTokens.join(" ");
    }

    return {
        payload,
        booksFilters,
        pagesFilters,
        artistSubstrings,
        includeTags,
        excludeTags
    };
}

// --- Search Autocomplete (Tags & Authors/Artists) ---
function getAutocompleteScopeKey() {
    return state.selectedLibraryId ? String(state.selectedLibraryId) : "__all__";
}

async function ensureSearchVocabulary() {
    const key = getAutocompleteScopeKey();
    if (state.autocomplete.indexByLibrary.has(key)) {
        return state.autocomplete.indexByLibrary.get(key);
    }
    if (state.autocomplete.inflightByLibrary.has(key)) {
        return state.autocomplete.inflightByLibrary.get(key);
    }

    const promise = (async () => {
        const payload = state.selectedLibraryId
            ? { condition: { libraryId: { operator: "is", value: state.selectedLibraryId } } }
            : {};

        const allSeries = await fetchAllMatchingSeries(payload, "metadata.titleSort,asc");
        const tagMap = new Map();
        const authorMap = new Map();

        for (const s of allSeries) {
            for (const tag of getSeriesTags(s)) {
                const lower = tag.toLowerCase();
                if (!tagMap.has(lower)) tagMap.set(lower, tag);
            }
            for (const creator of getSeriesCreators(s)) {
                const lower = creator.toLowerCase();
                if (!authorMap.has(lower)) authorMap.set(lower, creator);
            }
        }

        const vocab = {
            tags: Array.from(tagMap.values()).sort((a, b) => a.localeCompare(b)),
            authors: Array.from(authorMap.values()).sort((a, b) => a.localeCompare(b))
        };

        state.autocomplete.indexByLibrary.set(key, vocab);
        return vocab;
    })().finally(() => {
        state.autocomplete.inflightByLibrary.delete(key);
    });

    state.autocomplete.inflightByLibrary.set(key, promise);
    return promise;
}

function getActiveSearchToken(inputEl) {
    const caret = typeof inputEl.selectionStart === "number" ? inputEl.selectionStart : inputEl.value.length;
    const fullVal = inputEl.value;
    const beforeCaret = fullVal.slice(0, caret);
    const tokenMatch = beforeCaret.match(/(?:^|\s)((-?[a-zA-Z]+):(?:"([^"]*)|(\S*)))?$/);
    if (!tokenMatch || !tokenMatch[2]) return null;

    const rawKey = tokenMatch[2].toLowerCase();
    const isNegated = rawKey.startsWith("-");
    const key = isNegated ? rawKey.slice(1) : rawKey;

    if (!["tag", "artist", "author"].includes(key)) return null;

    const fullToken = tokenMatch[1];
    const start = beforeCaret.length - fullToken.length;
    const hasOpeningQuote = typeof tokenMatch[3] === "string";

    let end = caret;
    let query = (tokenMatch[3] ?? tokenMatch[4] ?? "").toLowerCase();

    if (hasOpeningQuote) {
        const afterCaret = fullVal.slice(caret);
        const closingQuoteIdx = afterCaret.indexOf('"');
        if (closingQuoteIdx !== -1) {
            end = caret + closingQuoteIdx + 1;
            query = `${tokenMatch[3]}${afterCaret.slice(0, closingQuoteIdx)}`.toLowerCase();
        }
    }

    return {
        start,
        end,
        prefix: `${isNegated ? "-" : ""}${key}:`,
        kind: key === "tag" ? "tag" : "author",
        hasOpeningQuote,
        query
    };
}

function closeAutocomplete() {
    state.autocomplete.suggestions = [];
    state.autocomplete.activeIndex = -1;
    state.autocomplete.tokenInfo = null;
    const listEl = document.getElementById("search-autocomplete");
    if (listEl) {
        listEl.innerHTML = "";
        listEl.classList.add("hidden");
    }
}

function applyAutocompleteSuggestion(value) {
    const inputEl = document.getElementById("search-input");
    const token = state.autocomplete.tokenInfo;
    if (!inputEl || !token) return;

    const needsQuotes = /\s/.test(value) || token.hasOpeningQuote;
    const formattedVal = needsQuotes ? `"${value}"` : value;
    const replacement = `${token.prefix}${formattedVal} `;

    const currentVal = inputEl.value;
    const nextVal = currentVal.slice(0, token.start) + replacement + currentVal.slice(token.end);
    inputEl.value = nextVal;

    const nextCaret = token.start + replacement.length;
    inputEl.setSelectionRange(nextCaret, nextCaret);
    inputEl.focus();

    closeAutocomplete();

    state.searchQuery = nextVal;
saveSearchQuery(nextVal);    
state.page = 0;
    showSeriesView({ syncUrl: true });
    loadSeries();
}

function renderAutocompleteSuggestions() {
    const listEl = document.getElementById("search-autocomplete");
    const { suggestions, activeIndex, tokenInfo } = state.autocomplete;

    if (!tokenInfo || !suggestions.length) {
        closeAutocomplete();
        return;
    }

    listEl.innerHTML = "";
    suggestions.forEach((item, idx) => {
        const div = document.createElement("div");
        div.className = `autocomplete-item${idx === activeIndex ? " active" : ""}`;
        div.innerHTML = `
            <span>${escapeHtml(item)}</span>
            <span class="autocomplete-kind">${tokenInfo.kind}</span>
        `;
        div.onmousedown = (e) => {
            e.preventDefault();
            applyAutocompleteSuggestion(item);
        };
        listEl.appendChild(div);
    });

    listEl.classList.remove("hidden");
}

async function updateAutocomplete(inputEl) {
    const token = getActiveSearchToken(inputEl);
    if (!token) {
        closeAutocomplete();
        return;
    }

    try {
        const vocab = await ensureSearchVocabulary();
        const currentToken = getActiveSearchToken(inputEl);
        if (!currentToken) {
            closeAutocomplete();
            return;
        }

        const pool = currentToken.kind === "tag" ? vocab.tags : vocab.authors;
        const matches = pool
            .filter(entry => entry.toLowerCase().includes(currentToken.query))
            .slice(0, 10);

        state.autocomplete.tokenInfo = currentToken;
        state.autocomplete.suggestions = matches;
        state.autocomplete.activeIndex = matches.length ? 0 : -1;
        renderAutocompleteSuggestions();
    } catch {
        closeAutocomplete();
    }
}

// --- Clear All App Caches ---
async function clearAllAppCaches() {
    state.warmer.generation++;
    state.warmer.running = false;

    state.pageCache = {};
    state.inflightPageRequests.clear();
    try {
        localStorage.removeItem(PAGE_CACHE_KEY);
    } catch {
        // Ignore storage errors
    }

    state.autocomplete.indexByLibrary.clear();
    state.autocomplete.inflightByLibrary.clear();
    closeAutocomplete();

    state.reader.preloadCache.clear();

    if ("serviceWorker" in navigator && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({ type: "CLEAR_SHELL_CACHE" });
    }

    showToast("All caches cleared");

    if (state.reader.book) {
        renderReaderPage();
    } else if (state.activeSeries) {
        await openSeries(state.activeSeries, { syncUrl: false });
    } else {
        await loadSeries();
    }

    const searchInput = document.getElementById("search-input");
    if (searchInput && document.activeElement === searchInput) {
        updateAutocomplete(searchInput);
    }

    startBackgroundPageCacheWarmer();
}

// --- Fetch All Pages of Series When Client-Side Filtering or Pre-Warming Is Needed ---
async function fetchAllMatchingSeries(payload = {}, sort = state.sort) {
    const pageSize = 500;
    let currentPage = 0;
    let totalPages = 1;
    const allSeries = [];

    while (currentPage < totalPages) {
        const data = await api(
            `/series/list?page=${currentPage}&size=${pageSize}&sort=${encodeURIComponent(sort)}`,
            {
                method: "POST",
                body: JSON.stringify(payload),
                timeoutMs: 8000
            }
        );

        const content = data?.content || [];
        allSeries.push(...content);
        totalPages = typeof data?.totalPages === "number" ? data.totalPages : 1;
        currentPage++;
    }

    return allSeries;
}

// --- Fetch Books in Bulk for Fast Page-Count Aggregation ---
async function fetchAllBooksBulk(payload = {}) {
    const pageSize = 500;
    let currentPage = 0;
    let totalPages = 1;
    const allBooks = [];

    while (currentPage < totalPages) {
        const data = await api(
            `/books/list?page=${currentPage}&size=${pageSize}`,
            {
                method: "POST",
                body: JSON.stringify(payload),
                timeoutMs: 8000
            }
        );

        const content = data?.content || [];
        allBooks.push(...content);
        totalPages = typeof data?.totalPages === "number" ? data.totalPages : 1;
        currentPage++;
    }

    return allBooks;
}

// --- Cached & Deduplicated Series Page Count Resolver ---
function getSeriesCacheKey(series) {
    return `${series.id}:${series.lastModified || ""}`;
}

function getCachedSeriesPages(series) {
    const cacheKey = getSeriesCacheKey(series);
    const cached = state.pageCache[series.id];
    if (cached && cached.key === cacheKey && typeof cached.pages === "number") {
        return cached.pages;
    }
    return null;
}

async function getSeriesTotalPages(series, { persist = true } = {}) {
    const cachedPages = getCachedSeriesPages(series);
    if (cachedPages !== null) {
        return cachedPages;
    }

    const cacheKey = getSeriesCacheKey(series);
    if (state.inflightPageRequests.has(cacheKey)) {
        return state.inflightPageRequests.get(cacheKey);
    }

    const promise = (async () => {
        try {
            const limit = series.booksCount === 1 ? 1 : 500;
            const data = await api(`/books/list?size=${limit}`, {
                method: "POST",
                body: JSON.stringify({
                    condition: { seriesId: { operator: "is", value: series.id } }
                })
            });

            const books = data?.content || [];
            const totalPages = books.reduce((sum, b) => sum + (b.media?.pagesCount || 0), 0);

            state.pageCache[series.id] = { key: cacheKey, pages: totalPages };
            if (persist) {
                savePageCache(state.pageCache);
            }

            return totalPages;
        } finally {
            state.inflightPageRequests.delete(cacheKey);
        }
    })();

    state.inflightPageRequests.set(cacheKey, promise);
    return promise;
}

async function filterSeriesByPages(seriesList, pagesFilters) {
    if (!pagesFilters.length || !seriesList.length) return seriesList;

    const concurrency = 6;
    const results = new Array(seriesList.length);
    let idx = 0;

    async function worker() {
        while (idx < seriesList.length) {
            const currentIdx = idx++;
            const s = seriesList[currentIdx];
            const totalPages = await getSeriesTotalPages(s, { persist: false });
            const matches = pagesFilters.every(expr => compareNumber(totalPages, expr));
            results[currentIdx] = matches ? { series: s, totalPages } : null;
        }
    }

    const workers = Array.from({ length: Math.min(concurrency, seriesList.length) }, worker);
    await Promise.all(workers);
    savePageCache(state.pageCache);

    return results.filter(Boolean);
}

// --- Bulk Background Cache Pre-Warmer ---
function startBackgroundPageCacheWarmer() {
    const gen = ++state.warmer.generation;

    setTimeout(async () => {
        if (state.warmer.running || gen !== state.warmer.generation) return;
        state.warmer.running = true;

        try {
            const allSeries = await fetchAllMatchingSeries({}, "lastModified,desc");
            if (gen !== state.warmer.generation) return;

            const seriesById = new Map();
            let hasUncached = false;

            for (const s of allSeries) {
                seriesById.set(s.id, s);
                if (getCachedSeriesPages(s) === null) {
                    hasUncached = true;
                }
            }

            if (!hasUncached) return;

            const allBooks = await fetchAllBooksBulk({});
            if (gen !== state.warmer.generation) return;

            const pageSumsBySeriesId = new Map();
            for (const b of allBooks) {
                if (!b.seriesId) continue;
                const prev = pageSumsBySeriesId.get(b.seriesId) || 0;
                pageSumsBySeriesId.set(b.seriesId, prev + (b.media?.pagesCount || 0));
            }

            let updated = 0;
            for (const [seriesId, s] of seriesById.entries()) {
                const totalPages = pageSumsBySeriesId.get(seriesId) ?? 0;
                state.pageCache[seriesId] = {
                    key: getSeriesCacheKey(s),
                    pages: totalPages
                };
                updated++;
            }

            if (updated > 0) {
                savePageCache(state.pageCache);
            }
        } catch {
            // Ignore background warmer errors
        } finally {
            if (gen === state.warmer.generation) {
                state.warmer.running = false;
            }
        }
    }, 1500);
}

// --- Collections ---
async function loadCollections() {
    const data = await api("/collections?size=500");
    state.collections = Array.isArray(data) ? data : (data?.content || []);
}

async function openCollectionModal(series) {
    state.modalSeries = series;
    const title = series.metadata?.title || series.name;
    document.getElementById("collection-modal-series").textContent = `Series: ${title}`;
    const listEl = document.getElementById("collection-list");
    listEl.innerHTML = `<p class="muted">Loading collections...</p>`;
    document.getElementById("collection-modal").classList.remove("hidden");

    try {
        await loadCollections();
        renderCollectionChecklist(series.id);
    } catch (err) {
        listEl.innerHTML = `<p class="muted">Failed to load collections: ${escapeHtml(err.message)}</p>`;
    }
}

function renderCollectionChecklist(seriesId) {
    const listEl = document.getElementById("collection-list");
    if (!state.collections.length) {
        listEl.innerHTML = `<p class="muted">No collections found on your Komga instance.</p>`;
        return;
    }

    listEl.innerHTML = "";
    for (const col of state.collections) {
        const ids = Array.isArray(col.seriesIds) ? col.seriesIds : [];
        const checked = ids.includes(seriesId);

        const row = document.createElement("label");
        row.className = "collection-item";
        row.innerHTML = `
            <span>${escapeHtml(col.name)} <span class="muted">(${ids.length})</span></span>
            <input type="checkbox" data-col-id="${escapeHtml(col.id)}" ${checked ? "checked" : ""}>
        `;
        listEl.appendChild(row);
    }
}

function closeCollectionModal() {
    state.modalSeries = null;
    document.getElementById("collection-modal").classList.add("hidden");
}

async function saveCollectionMembership() {
    const series = state.modalSeries;
    if (!series) return;

    const checkboxes = Array.from(document.querySelectorAll("#collection-list input[type='checkbox']"));
    const updates = [];

    for (const cb of checkboxes) {
        const colId = cb.dataset.colId;
        const col = state.collections.find(c => c.id === colId);
        if (!col) continue;

        const currentIds = Array.isArray(col.seriesIds) ? [...col.seriesIds] : [];
        const hasSeries = currentIds.includes(series.id);
        const shouldHave = cb.checked;

        if (shouldHave && !hasSeries) {
            updates.push(
                api(`/collections/${col.id}`, {
                    method: "PATCH",
                    body: JSON.stringify({
                        seriesIds: [...currentIds, series.id]
                    })
                })
            );
        } else if (!shouldHave && hasSeries) {
            updates.push(
                api(`/collections/${col.id}`, {
                    method: "PATCH",
                    body: JSON.stringify({
                        seriesIds: currentIds.filter(id => id !== series.id)
                    })
                })
            );
        }
    }

    if (updates.length > 0) {
        await Promise.all(updates);
        await loadCollections();
        showToast("Collections updated");
    }
    closeCollectionModal();
}

// --- Help Modal ---
function openHelpModal() {
    document.getElementById("help-modal").classList.remove("hidden");
}

function closeHelpModal() {
    document.getElementById("help-modal").classList.add("hidden");
}

// --- Libraries ---
async function loadLibraries() {
    try {
        state.libraries = await api("/libraries");
    } catch {
        state.libraries = [];
    }

    const container = document.getElementById("library-tabs");
    container.innerHTML = "";

    const savedId = String(state.selectedLibraryId || "");
    const matchedLib = state.libraries.find(l => String(l.id) === savedId);

    if (savedId && state.libraries.length > 0 && !matchedLib) {
        state.selectedLibraryId = "";
        saveLibraryId("");
    } else if (matchedLib) {
        state.selectedLibraryId = String(matchedLib.id);
    }

    const allTab = document.createElement("button");
    allTab.className = `tab${state.selectedLibraryId === "" ? " active" : ""}`;
    allTab.textContent = "All Libraries";
    allTab.onclick = () => selectLibrary("", allTab);
    container.appendChild(allTab);

    for (const lib of state.libraries) {
        const libIdStr = String(lib.id);
        const btn = document.createElement("button");
        btn.className = `tab${state.selectedLibraryId === libIdStr ? " active" : ""}`;
        btn.textContent = lib.name;
        btn.onclick = () => selectLibrary(libIdStr, btn);
        container.appendChild(btn);
    }
}

function selectLibrary(libId, tabEl) {
    const normalizedId = libId ? String(libId) : "";
    state.selectedLibraryId = normalizedId;
    saveLibraryId(normalizedId);
    state.page = 0;
    document.querySelectorAll("#library-tabs .tab").forEach(t => t.classList.remove("active"));
    tabEl.classList.add("active");
    showSeriesView({ syncUrl: true });
    loadSeries();
}

function syncStatusPillsUI() {
    document.querySelectorAll("#status-filters .pill").forEach(p => {
        p.classList.toggle("active", p.dataset.status === state.statusFilter);
    });
}

// --- Series List ---
async function loadSeries() {
    const grid = document.getElementById("series-grid");
    grid.innerHTML = `<div class="grid-status">Loading series...</div>`;
    syncConnectionBanner();
    updateResultsCount(0);
    updateDocumentTitle();

    try {
        const {
            payload,
            booksFilters,
            pagesFilters,
            artistSubstrings,
            includeTags,
            excludeTags
        } = parseSearchInput();

        const hasCustomClientFilter =
            booksFilters.length > 0 ||
            pagesFilters.length > 0 ||
            artistSubstrings.length > 0 ||
            excludeTags.length > 0;

        let items;

        if (hasCustomClientFilter) {
            const allSeries = await fetchAllMatchingSeries(payload, state.sort);
            const totalFetched = allSeries.length;
            items = allSeries.map(s => ({ series: s, totalPages: getCachedSeriesPages(s) }));

            if (artistSubstrings.length > 0) {
                items = items.filter(({ series }) => {
                    const creatorsLower = getSeriesCreators(series).map(c => c.toLowerCase());
                    return artistSubstrings.every(needle =>
                        creatorsLower.some(creator => creator.includes(needle))
                    );
                });
            }

            if (includeTags.length > 0 || excludeTags.length > 0) {
                items = items.filter(({ series }) => {
                    const tagsLower = getSeriesTags(series).map(t => t.toLowerCase());
                    const hasAllIncluded = includeTags.every(req => tagsLower.includes(req));
                    const hasNoExcluded = excludeTags.every(excl => !tagsLower.includes(excl));
                    return hasAllIncluded && hasNoExcluded;
                });
            }

            if (booksFilters.length > 0) {
                items = items.filter(({ series }) =>
                    booksFilters.every(expr => compareNumber(series.booksCount, expr))
                );
            }

            if (pagesFilters.length > 0) {
                const needsFetchCount = items.filter(({ series }) => getCachedSeriesPages(series) === null).length;
                if (needsFetchCount > 0) {
                    grid.innerHTML = `<div class="grid-status">Calculating page counts for ${needsFetchCount} uncached series...</div>`;
                }
                items = await filterSeriesByPages(
                    items.map(i => i.series),
                    pagesFilters
                );
            }

            updateResultsCount(items.length, totalFetched);
            state.totalPages = Math.max(1, Math.ceil(items.length / state.size));
            const start = state.page * state.size;
            renderSeriesGrid(items.slice(start, start + state.size));
        } else {
            const data = await api(
                `/series/list?page=${state.page}&size=${state.size}&sort=${encodeURIComponent(state.sort)}`,
                {
                    method: "POST",
                    body: JSON.stringify(payload)
                }
            );
            items = (data.content || []).map(s => ({ series: s, totalPages: getCachedSeriesPages(s) }));
            const totalElements = typeof data.totalElements === "number" ? data.totalElements : items.length;
            updateResultsCount(totalElements);
            state.totalPages = data.totalPages || 0;
            renderSeriesGrid(items);
        }

        renderPagination();
        syncConnectionBanner();
    } catch {
        state.totalPages = 0;
        renderPagination();
        grid.innerHTML = `<div class="grid-status error">${escapeHtml(getUnreachableMessage("Unable to load series right now."))}</div>`;
        syncConnectionBanner();
    }
}

function renderSeriesGrid(items) {
    const grid = document.getElementById("series-grid");
    grid.innerHTML = "";

    if (!items.length) {
        grid.innerHTML = `<div class="grid-status">No series matched your filters.</div>`;
        return;
    }

    for (const { series: s, totalPages } of items) {
        const card = document.createElement("div");
        card.className = "card";

        const isRead = s.booksUnreadCount === 0 && s.booksCount > 0;
        const isUnread = s.booksUnreadCount === s.booksCount;
        let badgeHtml = `<span class="badge">${s.booksUnreadCount} / ${s.booksCount}</span>`;
        if (isRead) badgeHtml = `<span class="badge read">Read</span>`;
        else if (isUnread) badgeHtml = `<span class="badge unread">${s.booksCount}</span>`;

        const title = s.metadata?.title || s.name;
        const isSingleBook = s.booksCount === 1;
        const pagesText = typeof totalPages === "number" ? ` • ${totalPages} pages` : "";
        const seriesHref = buildSeriesUrl(s.id);

        card.innerHTML = `
            <a class="thumb-wrap" href="${escapeHtml(seriesHref)}">
                <img src="/api/v1/series/${s.id}/thumbnail" loading="lazy" alt="">
                ${badgeHtml}
            </a>
            <div class="card-body">
                <a class="card-title" href="${escapeHtml(seriesHref)}" title="${escapeHtml(title)}">${escapeHtml(title)}</a>
                <div class="card-sub">${s.booksCount} ${s.booksCount === 1 ? "issue" : "issues"}${pagesText}</div>
                <div class="card-actions">
                    ${isSingleBook ? `<button data-action="read-now">Read</button>` : `<button data-action="open">Issues</button>`}
                    <button data-action="unread">Unread</button>
                </div>
            </div>
        `;

        attachImagePlaceholder(card.querySelector(".thumb-wrap img"));

        card.querySelector(".thumb-wrap").addEventListener("click", (e) => {
            if (!isPlainLeftClick(e)) return;
            e.preventDefault();
            openSeries(s);
        });

        card.querySelector(".card-title").addEventListener("click", (e) => {
            if (!isPlainLeftClick(e)) return;
            e.preventDefault();
            openSeries(s);
        });

        const primaryBtn = card.querySelector("[data-action='read-now'], [data-action='open']");
        primaryBtn.onclick = async () => {
            if (isSingleBook) {
                try {
                    const booksData = await api("/books/list?size=1", {
                        method: "POST",
                        body: JSON.stringify({ condition: { seriesId: { operator: "is", value: s.id } } })
                    });
                    if (booksData.content.length) {
                        openReader(booksData.content[0], { incognito: false });
                    }
                } catch {
                    showToast("Komga instance unreachable");
                }
            } else {
                openSeries(s);
            }
        };

        card.querySelector("[data-action='unread']").onclick = async () => {
            try {
                await api(`/series/${s.id}/read-progress`, { method: "DELETE" });
                showToast(`Marked "${title}" unread`);
                loadSeries();
            } catch {
                showToast("Komga instance unreachable");
            }
        };

        grid.appendChild(card);
    }
}

function renderPagination() {
    const el = document.getElementById("pagination");
    if (state.totalPages <= 1) {
        el.innerHTML = "";
        return;
    }

    el.innerHTML = `
        <button class="btn" id="prev-page" ${state.page === 0 ? "disabled" : ""}>← Prev</button>
        <span class="muted">Page ${state.page + 1} of ${state.totalPages}</span>
        <button class="btn" id="next-page" ${state.page + 1 >= state.totalPages ? "disabled" : ""}>Next →</button>
    `;

    document.getElementById("prev-page").onclick = () => {
        if (state.page > 0) {
            state.page--;
            loadSeries();
            window.scrollTo({ top: 0, behavior: "smooth" });
        }
    };
    document.getElementById("next-page").onclick = () => {
        if (state.page + 1 < state.totalPages) {
            state.page++;
            loadSeries();
            window.scrollTo({ top: 0, behavior: "smooth" });
        }
    };
}

// --- Series Detail & Books ---
function showSeriesView({ syncUrl = true } = {}) {
    state.activeSeries = null;
    if (syncUrl) setSeriesUrlParam("");
    document.getElementById("view-books").classList.add("hidden");
    document.getElementById("view-series").classList.remove("hidden");
    syncConnectionBanner();
    updateDocumentTitle();
}

function applyQuickSearchFlag(flagStr) {
    state.searchQuery = flagStr;
saveSearchQuery(flagStr);   
 state.page = 0;
    document.getElementById("search-input").value = flagStr;
    showSeriesView({ syncUrl: true });
    loadSeries();
}

function renderSeriesInfo(series) {
    const infoEl = document.getElementById("series-info");
    const creators = getSeriesCreators(series);
    const tags = getSeriesTags(series);
    const createdStr = formatDate(series.created);
    const modifiedStr = formatDate(series.lastModified);

    if (!creators.length && !tags.length && !createdStr && !modifiedStr) {
        infoEl.classList.add("hidden");
        infoEl.innerHTML = "";
        return;
    }

    const rows = [];

    if (creators.length > 0) {
        const chips = creators
            .map(name => `<button type="button" class="meta-chip artist" data-filter-type="artist" data-filter-val="${escapeHtml(name)}">${escapeHtml(name)}</button>`)
            .join("");
        rows.push(`
            <div class="series-info-row">
                <span class="series-info-label">Artist(s):</span>
                <div class="chip-list">${chips}</div>
            </div>
        `);
    }

    if (tags.length > 0) {
        const chips = tags
            .map(tag => `<button type="button" class="meta-chip" data-filter-type="tag" data-filter-val="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`)
            .join("");
        rows.push(`
            <div class="series-info-row">
                <span class="series-info-label">Tag(s):</span>
                <div class="chip-list">${chips}</div>
            </div>
        `);
    }

    if (createdStr || modifiedStr) {
        const parts = [];
        if (createdStr) parts.push(`<span>Created: <strong>${escapeHtml(createdStr)}</strong></span>`);
        if (modifiedStr) parts.push(`<span>Modified: <strong>${escapeHtml(modifiedStr)}</strong></span>`);
        rows.push(`<div class="info-dates">${parts.join("")}</div>`);
    }

    infoEl.innerHTML = rows.join("");
    infoEl.classList.remove("hidden");

    infoEl.querySelectorAll(".meta-chip").forEach(btn => {
        btn.onclick = () => {
            const type = btn.dataset.filterType;
            const val = btn.dataset.filterVal;
            applyQuickSearchFlag(`${type}:"${val}"`);
        };
    });
}

async function openSeriesById(seriesId) {
    try {
        const series = await api(`/series/${encodeURIComponent(seriesId)}`);
        if (series) {
            await openSeries(series, { syncUrl: true });
            return true;
        }
    } catch {
        if (state.unreachable) {
            state.activeSeries = null;
            document.getElementById("view-books").classList.add("hidden");
            document.getElementById("view-series").classList.remove("hidden");
            state.totalPages = 0;
            renderPagination();
            document.getElementById("series-grid").innerHTML =
                `<div class="grid-status error">${escapeHtml(getUnreachableMessage("Unable to load series right now."))}</div>`;
            syncConnectionBanner();
            return false;
        }
        showToast(`Series "${seriesId}" not found`);
    }
    setSeriesUrlParam("");
    return false;
}

async function openSeries(series, { syncUrl = true } = {}) {
    state.activeSeries = series;
    if (syncUrl) setSeriesUrlParam(series.id);
    document.getElementById("view-series").classList.add("hidden");
    document.getElementById("view-books").classList.remove("hidden");
    updateDocumentTitle();

    const title = series.metadata?.title || series.name;
    document.getElementById("series-title").textContent = title;
    document.getElementById("series-summary").textContent = series.metadata?.summary || "";
    renderSeriesInfo(series);

    const booksGrid = document.getElementById("books-grid");
    booksGrid.innerHTML = `<div class="grid-status">Loading books...</div>`;
    syncConnectionBanner();

    try {
        const data = await api("/books/list?size=500&sort=metadata.numberSort,asc", {
            method: "POST",
            body: JSON.stringify({
                condition: { seriesId: { operator: "is", value: series.id } }
            })
        });

        const books = data.content || [];
        const sumPages = books.reduce((acc, b) => acc + (b.media?.pagesCount || 0), 0);
        if (series.id) {
            state.pageCache[series.id] = { key: getSeriesCacheKey(series), pages: sumPages };
            savePageCache(state.pageCache);
        }

        document.getElementById("series-meta").textContent = `${books.length} issues • ${sumPages} total pages`;
        renderBooksGrid(books);
        syncConnectionBanner();
    } catch {
        document.getElementById("series-meta").textContent = "";
        booksGrid.innerHTML = `<div class="grid-status error">${escapeHtml(getUnreachableMessage("Unable to load books right now."))}</div>`;
        syncConnectionBanner();
    }
}

function renderBooksGrid(books) {
    const grid = document.getElementById("books-grid");
    grid.innerHTML = "";

    if (!books.length) {
        grid.innerHTML = `<div class="grid-status">No books found in this series.</div>`;
        return;
    }

    for (const b of books) {
        const card = document.createElement("div");
        card.className = "card";

        const total = b.media?.pagesCount || 1;
        const progress = b.readProgress;
        const isCompleted = progress?.completed === true;
        const currentPage = progress?.page || 0;
        const pct = isCompleted ? 100 : Math.round((currentPage / total) * 100);

        let badgeHtml = `<span class="badge unread">Unread</span>`;
        if (isCompleted) badgeHtml = `<span class="badge read">Read</span>`;
        else if (currentPage > 0) badgeHtml = `<span class="badge">${currentPage} / ${total}</span>`;

        const title = b.metadata?.title || b.name;
        const num = b.metadata?.number ? `#${b.metadata.number}` : "";
        const bookHref = buildBookUrl(b, { incognito: false });
        const incognitoHref = buildBookUrl(b, { incognito: true });

        const firstLink = Array.isArray(b.metadata?.links)
            ? b.metadata.links.find(l => l && typeof l.url === "string" && l.url.trim())
            : null;
        const linkUrl = firstLink ? firstLink.url.trim() : "";
        const linkBtnHtml = linkUrl
            ? `<a href="${escapeHtml(linkUrl)}" target="_blank" rel="noopener noreferrer" data-action="open-link" title="${escapeHtml(linkUrl)}" aria-label="Open external link"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></a>`
            : "";

        card.innerHTML = `
            <a class="thumb-wrap" href="${escapeHtml(bookHref)}">
                <img src="/api/v1/books/${b.id}/thumbnail" loading="lazy" alt="">
                ${badgeHtml}
                ${pct > 0 && !isCompleted ? `<div class="progress-bar" style="width:${pct}%"></div>` : ""}
            </a>
            <div class="card-body">
                <a class="card-title" href="${escapeHtml(bookHref)}" title="${escapeHtml(title)}">${escapeHtml(num ? `${num} — ${title}` : title)}</a>
                <div class="card-sub">${total} pages</div>
                <div class="card-actions">
                    <button data-action="read-book">${currentPage > 0 && !isCompleted ? "Resume" : "Read"}</button>
                    <a href="${escapeHtml(incognitoHref)}" data-action="incognito" title="Read without updating read status or page progress">Incognito</a>
                    <button data-action="mark-unread">Unread</button>
                    ${linkBtnHtml}
                </div>
            </div>
        `;

        attachImagePlaceholder(card.querySelector(".thumb-wrap img"));

        card.querySelector(".thumb-wrap").addEventListener("click", (e) => {
            if (!isPlainLeftClick(e)) return;
            e.preventDefault();
            openReader(b, { incognito: false });
        });

        card.querySelector(".card-title").addEventListener("click", (e) => {
            if (!isPlainLeftClick(e)) return;
            e.preventDefault();
            openReader(b, { incognito: false });
        });

        card.querySelector("[data-action='read-book']").onclick = () => openReader(b, { incognito: false });

        card.querySelector("[data-action='incognito']").addEventListener("click", (e) => {
            if (!isPlainLeftClick(e)) return;
            e.preventDefault();
            openReader(b, { incognito: true });
        });

        const linkBtn = card.querySelector("[data-action='open-link']");
        if (linkBtn) {
            linkBtn.addEventListener("click", (e) => {
                e.stopPropagation();
            });
        }

        card.querySelector("[data-action='mark-unread']").onclick = async () => {
            try {
                await api(`/books/${b.id}/read-progress`, { method: "DELETE" });
                showToast(`Marked "${title}" unread`);
                if (state.activeSeries) openSeries(state.activeSeries, { syncUrl: false });
            } catch {
                showToast("Komga instance unreachable");
            }
        };

        grid.appendChild(card);
    }
}

// --- Fullscreen & CBZ Reader ---
function syncFullscreenLabel() {
    const btn = document.getElementById("reader-fs-btn");
    if (!btn) return;
    btn.textContent = document.fullscreenElement ? "Exit Fullscreen" : "Fullscreen";
}

async function enterReaderFullscreen() {
    const readerEl = document.getElementById("reader");
    if (!document.fullscreenElement && readerEl.requestFullscreen) {
        try {
            await readerEl.requestFullscreen();
        } catch {
            // Fallback gracefully if fullscreen is blocked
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

function openReader(book, { incognito = false } = {}) {
    const total = book.media?.pagesCount || 1;
    const savedPage = (!incognito && !book.readProgress?.completed && book.readProgress?.page)
        ? book.readProgress.page
        : 1;

    state.reader.book = book;
    state.reader.totalPages = total;
    state.reader.page = Math.min(Math.max(1, savedPage), total);
    state.reader.incognito = incognito;
    state.reader.preloadCache.clear();

    setBookUrlParam(book.id, { incognito });

    const title = book.metadata?.title || book.name;
    document.getElementById("reader-title").textContent = title;
    document.getElementById("reader-incognito-badge").classList.toggle("hidden", !incognito);

    const slider = document.getElementById("page-slider");
    slider.max = total;
    slider.value = state.reader.page;

    document.getElementById("reader").classList.remove("hidden");
    document.body.style.overflow = "hidden";

    if (incognito) {
        showToast("Opened in Incognito (progress is not tracked)");
    }

    enterReaderFullscreen();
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
                        document.getElementById("view-series").classList.add("hidden");
                        document.getElementById("view-books").classList.remove("hidden");
                        document.getElementById("series-title").textContent = series.metadata?.title || series.name;
                        document.getElementById("series-summary").textContent = series.metadata?.summary || "";
                        renderSeriesInfo(series);
                    }
                } catch {
                    // Ignore series prefetch errors
                }
            }
            openReader(book, { incognito });
            return true;
        }
    } catch {
        if (state.unreachable) {
            state.activeSeries = null;
            document.getElementById("view-books").classList.add("hidden");
            document.getElementById("view-series").classList.remove("hidden");
            state.totalPages = 0;
            renderPagination();
            document.getElementById("series-grid").innerHTML =
                `<div class="grid-status error">${escapeHtml(getUnreachableMessage("Unable to open book right now."))}</div>`;
            syncConnectionBanner();
            return false;
        }
        showToast(`Book "${bookId}" not found`);
    }
    setBookUrlParam("");
    return false;
}

async function closeReader({ returnToBookSeries = false } = {}) {
    const wasIncognito = state.reader.incognito;
    const closedBook = state.reader.book;

    exitReaderFullscreen();
    document.getElementById("reader").classList.add("hidden");
    document.body.style.overflow = "";
    state.reader.book = null;
    state.reader.incognito = false;

    setBookUrlParam("");

    if (returnToBookSeries && closedBook?.seriesId) {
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
        await loadSeries();
    }
}

function renderReaderPage() {
    const { book, page, totalPages, incognito } = state.reader;
    if (!book) return;

    const img = document.getElementById("reader-img");
    const stage = document.getElementById("reader-stage");

    img.dataset.fallbackApplied = "0";
    img.src = `/api/v1/books/${book.id}/pages/${page}`;
    stage.scrollTop = 0;
    stage.scrollLeft = 0;
    document.getElementById("page-slider").value = page;
    document.getElementById("page-indicator").textContent = `${page} / ${totalPages}`;
    updateDocumentTitle();

    if (!incognito) {
        const completed = page >= totalPages;
        api(`/books/${book.id}/read-progress`, {
            method: "PATCH",
            body: JSON.stringify({ page, completed })
        }).catch(() => {});
    }

for (let offset = 1; offset <= 10; offset++) {
        const nextP = page + offset;
        if (nextP <= totalPages && !state.reader.preloadCache.has(nextP)) {
            const pre = new Image();
            pre.src = `/api/v1/books/${book.id}/pages/${nextP}`;
            state.reader.preloadCache.add(nextP);
        }
    }
}

// --- Reader Gesture Helpers ---
const TAP_ZONE_RATIO = 0.28;
const SWIPE_MIN_X = 70;
const SWIPE_MIN_DOWN = 95;
const EDGE_TOLERANCE = 3;

// Which sides of the page are already fully visible (nothing left to scroll in that direction)
function getStageScrollEdges(stage) {
    const maxX = stage.scrollWidth - stage.clientWidth;
    const maxY = stage.scrollHeight - stage.clientHeight;
    return {
        left: stage.scrollLeft <= EDGE_TOLERANCE,
        right: stage.scrollLeft >= maxX - EDGE_TOLERANCE,
        top: stage.scrollTop <= EDGE_TOLERANCE,
        bottom: stage.scrollTop >= maxY - EDGE_TOLERANCE
    };
}

// Decide what a one-finger swipe does. "edges" = scroll edges at the moment the finger touched down:
// a swipe only turns the page if the page was already scrolled to that edge, otherwise it just scrolls.
function decideSwipeAction(dx, dy, edges) {
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    if (absX >= SWIPE_MIN_X && absX > absY * 1.35) {
        if (dx < 0 && edges.right) return "next";
        if (dx > 0 && edges.left) return "prev";
        return null;
    }
    if (dy >= SWIPE_MIN_DOWN && absY > absX * 1.35 && edges.top) {
        return "close";
    }
    return null;
}

function getTapZone(x, width) {
    if (x < width * TAP_ZONE_RATIO) return "prev";
    if (x > width * (1 - TAP_ZONE_RATIO)) return "next";
    return "middle";
}

function isPinchZoomed() {
    return Boolean(window.visualViewport && window.visualViewport.scale > 1.01);
}

const FIT_MODE_LABELS = {
    height: "Fit: Height",
    width: "Fit: Width",
    screen: "Fit: Screen",
    original: "Fit: Original"
};

function applyReaderFitMode(mode) {
    if (!FIT_MODE_LABELS[mode]) mode = "height";
    state.reader.fitMode = mode;
    const stage = document.getElementById("reader-stage");
    for (const m of Object.keys(FIT_MODE_LABELS)) {
        stage.classList.toggle(`fit-${m}`, m === mode);
    }
    document.getElementById("reader-fit-btn").textContent = FIT_MODE_LABELS[mode];
    stage.scrollTop = 0;
    stage.scrollLeft = 0;
}

function turnPage(delta) {
    const next = state.reader.page + delta;
    if (next >= 1 && next <= state.reader.totalPages) {
        state.reader.page = next;
        renderReaderPage();
    } else if (next > state.reader.totalPages) {
        closeReader({ returnToBookSeries: true });
    }
}

function toggleReaderHud() {
    state.reader.hudVisible = !state.reader.hudVisible;
    document.getElementById("reader-hud-top").classList.toggle("hud-hidden", !state.reader.hudVisible);
    document.getElementById("reader-hud-bottom").classList.toggle("hud-hidden", !state.reader.hudVisible);
}

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

// --- Event Wiring ---
document.addEventListener("DOMContentLoaded", async () => {
    attachImagePlaceholder(document.getElementById("reader-img"));

    if ("serviceWorker" in navigator) {
        navigator.serviceWorker.register("/sw.js").catch(() => {});
    }

    async function retryConnection() {
        setKomgaUnreachable(false);
        await loadLibraries();
        const bookId = getBookIdFromUrl();
        if (bookId && !state.reader.book) {
            await openBookById(bookId, { incognito: getIncognitoFromUrl() });
            return;
        }
        const seriesId = getSeriesIdFromUrl();
        if (seriesId && !state.activeSeries) {
            await openSeriesById(seriesId);
            return;
        }
        if (state.activeSeries) {
            await openSeries(state.activeSeries, { syncUrl: false });
        } else if (!state.reader.book) {
            await loadSeries();
        }
    }

    window.addEventListener("offline", () => {
        setKomgaUnreachable(true);
    });

    window.addEventListener("online", retryConnection);
    document.getElementById("connection-retry-btn").onclick = retryConnection;

    const pageSizeSelect = document.getElementById("page-size-select");
    pageSizeSelect.value = String(state.size);
    pageSizeSelect.onchange = (e) => {
        state.size = Number(e.target.value);
        savePageSize(state.size);
        state.page = 0;
        loadSeries();
    };

    syncStatusPillsUI();
    await loadLibraries();

    async function routeFromUrl() {
        const bookId = getBookIdFromUrl();
        if (bookId) {
            await openBookById(bookId, { incognito: getIncognitoFromUrl() });
            return;
        }

        if (state.reader.book) {
            await closeReader();
        }

        const seriesId = getSeriesIdFromUrl();
        if (seriesId) {
            await openSeriesById(seriesId);
        } else {
            await loadSeries();
        }
    }

    await routeFromUrl();
    startBackgroundPageCacheWarmer();

    window.addEventListener("popstate", () => {
        routeFromUrl();
    });

    document.addEventListener("fullscreenchange", syncFullscreenLabel);

    document.getElementById("home-btn").onclick = () => {
        state.searchQuery = "";
saveSearchQuery("");    
    state.statusFilter = "";
        saveStatusFilter("");
saveStatusFilter("");     
   state.page = 0;
        document.getElementById("search-input").value = "";
        closeAutocomplete();
        syncStatusPillsUI();
        showSeriesView({ syncUrl: true });
        loadSeries();
    };

    // Search Input & Autocomplete
    const searchInput = document.getElementById("search-input");
searchInput.value = state.searchQuery;    
let searchTimer;

    searchInput.addEventListener("input", (e) => {
        clearTimeout(searchTimer);
        updateAutocomplete(searchInput);
        searchTimer = setTimeout(() => {
        
state.searchQuery = e.target.value;
            saveSearchQuery(state.searchQuery);
            state.page = 0;
            showSeriesView({ syncUrl: true });
            loadSeries();
        }, 320);
    });

    searchInput.addEventListener("focus", () => {
        updateAutocomplete(searchInput);
    });

    searchInput.addEventListener("blur", () => {
        setTimeout(closeAutocomplete, 120);
    });

    searchInput.addEventListener("keydown", (e) => {
        const listEl = document.getElementById("search-autocomplete");
        const isOpen = listEl && !listEl.classList.contains("hidden");
        const { suggestions, activeIndex } = state.autocomplete;

        if (!isOpen || !suggestions.length) {
            if (e.key === "Escape") closeAutocomplete();
            return;
        }

        if (e.key === "ArrowDown") {
            e.preventDefault();
            state.autocomplete.activeIndex = (activeIndex + 1) % suggestions.length;
            renderAutocompleteSuggestions();
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            state.autocomplete.activeIndex = (activeIndex - 1 + suggestions.length) % suggestions.length;
            renderAutocompleteSuggestions();
        } else if (e.key === "Enter" || e.key === "Tab") {
            e.preventDefault();
            const chosen = suggestions[activeIndex >= 0 ? activeIndex : 0];
            if (chosen) applyAutocompleteSuggestion(chosen);
        } else if (e.key === "Escape") {
            e.preventDefault();
            closeAutocomplete();
        }
    });

    // Help & Cache Controls
    document.getElementById("search-help-btn").onclick = openHelpModal;
    document.getElementById("clear-cache-btn").onclick = () => {
        clearAllAppCaches();
    };
    document.getElementById("help-modal-close").onclick = closeHelpModal;
    document.getElementById("help-modal-ok").onclick = closeHelpModal;
    document.getElementById("help-modal").onclick = (e) => {
        if (e.target.id === "help-modal") closeHelpModal();
    };

    // Status Pills
    document.querySelectorAll("#status-filters .pill").forEach(btn => {
        btn.onclick = () => {
            state.statusFilter = btn.dataset.status;
            saveStatusFilter(state.statusFilter);
            syncStatusPillsUI();
            state.page = 0;
            loadSeries();
        };
    });

    // Sort
    document.getElementById("sort-select").onchange = (e) => {
        state.sort = e.target.value;
        state.page = 0;
        loadSeries();
    };

    // Series Detail Controls
    document.getElementById("back-to-series").onclick = () => {
        showSeriesView({ syncUrl: true });
        loadSeries();
    };

    document.getElementById("series-add-collection").onclick = () => {
        if (state.activeSeries) openCollectionModal(state.activeSeries);
    };

    document.getElementById("series-mark-read").onclick = async () => {
        if (!state.activeSeries) return;
        try {
            await api(`/series/${state.activeSeries.id}/read-progress`, { method: "POST" });
            showToast("Series marked as read");
            openSeries(state.activeSeries, { syncUrl: false });
        } catch {
            showToast("Komga instance unreachable");
        }
    };

    document.getElementById("series-mark-unread").onclick = async () => {
        if (!state.activeSeries) return;
        try {
            await api(`/series/${state.activeSeries.id}/read-progress`, { method: "DELETE" });
            showToast("Series marked as unread");
            openSeries(state.activeSeries, { syncUrl: false });
        } catch {
            showToast("Komga instance unreachable");
        }
    };

    // Collection Modal Controls
    document.getElementById("collection-modal-close").onclick = closeCollectionModal;
    document.getElementById("collection-cancel").onclick = closeCollectionModal;
    document.getElementById("collection-save").onclick = async () => {
        try {
            await saveCollectionMembership();
        } catch {
            showToast("Komga instance unreachable");
        }
    };
    document.getElementById("collection-refresh").onclick = async () => {
        if (!state.modalSeries) return;
        await loadCollections();
        renderCollectionChecklist(state.modalSeries.id);
    };
    document.getElementById("collection-modal").onclick = (e) => {
        if (e.target.id === "collection-modal") closeCollectionModal();
    };

    // Reader Controls
    document.getElementById("reader-close").onclick = () => closeReader();
    document.getElementById("page-prev").onclick = () => turnPage(-1);
    document.getElementById("page-next").onclick = () => turnPage(1);

    // Reader taps & gestures. Taps: left side = previous, right side = next, middle = toggle toolbars.
    // Swipes are edge-aware so they never fight with scrolling a page that is bigger than the screen.
    const readerStage = document.getElementById("reader-stage");
    let touchStart = null;
    let suppressNextClick = false;

    readerStage.addEventListener("touchstart", (e) => {
        if (!state.reader.book || e.touches.length !== 1 || isPinchZoomed()) {
            touchStart = null;
            return;
        }
        const t = e.touches[0];
        touchStart = { x: t.clientX, y: t.clientY, edges: getStageScrollEdges(readerStage) };
    }, { passive: true });

    readerStage.addEventListener("touchmove", (e) => {
        // A second finger means pinch/zoom - never treat it as a swipe
        if (e.touches.length > 1) touchStart = null;
    }, { passive: true });

    readerStage.addEventListener("touchend", (e) => {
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
        if (action === "next") turnPage(1);
        else if (action === "prev") turnPage(-1);
        else if (action === "close") closeReader();
    }, { passive: true });

    readerStage.addEventListener("touchcancel", () => { touchStart = null; }, { passive: true });

    readerStage.addEventListener("click", (e) => {
        if (!state.reader.book) return;
        if (suppressNextClick) {
            suppressNextClick = false;
            return;
        }
        const zone = getTapZone(e.clientX, window.innerWidth);
        if (zone === "prev") turnPage(-1);
        else if (zone === "next") turnPage(1);
        else toggleReaderHud();
    });

    // Desktop: arrow cursors hint that the sides of the page turn pages
    readerStage.addEventListener("mousemove", (e) => {
        const zone = getTapZone(e.clientX, window.innerWidth);
        readerStage.style.cursor = zone === "prev" ? "w-resize" : zone === "next" ? "e-resize" : "";
    });

    document.getElementById("reader-fs-btn").onclick = async () => {
        if (document.fullscreenElement) await exitReaderFullscreen();
        else await enterReaderFullscreen();
    };

    document.getElementById("page-slider").oninput = (e) => {
        state.reader.page = Number(e.target.value);
        renderReaderPage();
    };

    document.getElementById("reader-fit-btn").onclick = () => {
        const modes = Object.keys(FIT_MODE_LABELS);
        const next = modes[(modes.indexOf(state.reader.fitMode) + 1) % modes.length];
        applyReaderFitMode(next);
    };
    applyReaderFitMode(state.reader.fitMode);

    document.getElementById("reader-mark-read").onclick = async () => {
        const b = state.reader.book;
        if (!b) return;
        try {
            await api(`/books/${b.id}/read-progress`, {
                method: "PATCH",
                body: JSON.stringify({ page: state.reader.totalPages, completed: true })
            });
            showToast("Marked issue as read");
        } catch {
            showToast("Komga instance unreachable");
        }
    };

    document.getElementById("reader-mark-unread").onclick = async () => {
        const b = state.reader.book;
        if (!b) return;
        try {
            await api(`/books/${b.id}/read-progress`, { method: "DELETE" });
            showToast("Marked issue as unread");
        } catch {
            showToast("Komga instance unreachable");
        }
    };

    // Global Keyboard Shortcuts
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
            if (!document.getElementById("help-modal").classList.contains("hidden")) {
                closeHelpModal();
                return;
            }
            if (!document.getElementById("collection-modal").classList.contains("hidden")) {
                closeCollectionModal();
                return;
            }
        }
        if (!state.reader.book) return;
        if (e.key === "ArrowRight" || e.key === " ") {
            e.preventDefault();
            turnPage(1);
        } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            turnPage(-1);
        } else if (e.key === "Escape" && !document.fullscreenElement) {
            closeReader();
        }
    });


});
