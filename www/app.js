const PAGE_CACHE_KEY = "komga_lite_pages_v1";
const PLACEHOLDER_SRC = "/placeholder.svg";
const API_TIMEOUT_MS = 4000;

// Browsing choices are remembered through Prefs (settings.js)
function saveSearchQuery(query) { Prefs.set("browse", { search: query || "" }); }
function savePageSize(size) { Prefs.set("browse", { size }); }
function saveLibraryId(libId) { Prefs.set("browse", { libraryId: libId || "" }); }
function saveStatusFilter(status) { Prefs.set("browse", { status: status || "" }); }
// Infinite scroll is chosen per library
function syncSearchClearButton() {
    document.getElementById("search-clear-btn")
        .classList.toggle("hidden", !document.getElementById("search-input").value);
}
function isInfiniteScroll() { return Prefs.browseFor(state.selectedLibraryId).infiniteScroll; }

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
    window.history.replaceState(window.history.state, "", url.toString());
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
    window.history.replaceState(window.history.state, "", url.toString());
}

function getCollectionIdFromUrl() {
    return (new URLSearchParams(window.location.search).get("collection") || "").trim();
}

// Adds a browser history entry (so Back returns to the previous screen). kind: "series" | "book" | "collection"
function pushAppUrl(kind, changes) {
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries(changes)) {
        if (value) url.searchParams.set(key, value);
        else url.searchParams.delete(key);
    }
    window.history.pushState({ kl: kind }, "", url.toString());
}

function pushBookUrl(bookId, { incognito = false } = {}) {
    pushAppUrl("book", { book: bookId, incognito: incognito ? "1" : "" });
}

function setCollectionUrlParam(collectionId) {
    const url = new URL(window.location.href);
    if (collectionId) url.searchParams.set("collection", collectionId);
    else url.searchParams.delete("collection");
    window.history.replaceState(window.history.state, "", url.toString());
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
    selectedLibraryId: Prefs.browse.libraryId,
    statusFilter: Prefs.browse.status,
    searchQuery: Prefs.browse.search,
    sort: Prefs.browse.sort,
    size: Prefs.browse.size,
    view: Prefs.browse.view,                  // "series" | "collections"
    collectionId: Prefs.browse.view === "collections" ? Prefs.browse.collectionId : "",
    collectionName: Prefs.browse.collectionName,
    page: 0,
    totalPages: 0,
    seriesLoadGen: 0,
    loadingMore: false,
    clientItems: null,
    listScrollY: 0,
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
        hudVisible: true,
        incognito: false,
        completed: false,
        lastSavedPage: null,
        preloadCache: new Set(),
        strip: null,
        stripImgs: null,
        observer: null,
        progressTimer: null,
        scrollRaf: null,
        pushedHistory: false,
        pendingCloseOptions: null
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

    if (state.view === "collections") {
        document.title = state.collectionId
            ? `${state.collectionName || "Collection"} — ${appName}`
            : `Collections — ${appName}`;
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
    const method = (fetchOptions.method || "GET").toUpperCase();
    if (method !== "GET" && !path.endsWith("/list")) allSeriesCache.clear();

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

async function copyToClipboard(text) {
    // navigator.clipboard only exists on HTTPS or localhost
    if (navigator.clipboard) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            // fall through to the legacy method
        }
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    return copied;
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

    if (state.view === "collections" && state.collectionId) {
        conditions.push({
            collectionId: { operator: "is", value: state.collectionId }
        });
    }

    const tokenRegex = /(-?[a-zA-Z]+):(?:"([^"]*)"|(\S+))|(\S+)/g;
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

const VOCAB_KEY = "komga_lite_vocab_v1";
const VOCAB_TTL_MS = 24 * 60 * 60 * 1000;
const WARM_KEY = "komga_lite_warm_v1";
const WARM_INTERVAL_MS = 12 * 60 * 60 * 1000;

function loadStoredVocab(key) {
    try {
        const entry = JSON.parse(localStorage.getItem(VOCAB_KEY) || "{}")[key];
        return entry && Date.now() - entry.ts < VOCAB_TTL_MS ? entry.vocab : null;
    } catch { return null; }
}

function storeVocab(key, vocab) {
    try {
        const all = JSON.parse(localStorage.getItem(VOCAB_KEY) || "{}");
        all[key] = { ts: Date.now(), vocab };
        localStorage.setItem(VOCAB_KEY, JSON.stringify(all));
    } catch { /* storage full: just refetch next time */ }
}

async function ensureSearchVocabulary() {
    const key = getAutocompleteScopeKey();
    if (state.autocomplete.indexByLibrary.has(key)) {
        return state.autocomplete.indexByLibrary.get(key);
    }
    if (state.autocomplete.inflightByLibrary.has(key)) {
        return state.autocomplete.inflightByLibrary.get(key);
    }

    const stored = loadStoredVocab(key);
    if (stored) {
        state.autocomplete.indexByLibrary.set(key, stored);
        return stored;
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
        storeVocab(key, vocab);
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
    syncSearchClearButton();

    const nextCaret = token.start + replacement.length;
    inputEl.setSelectionRange(nextCaret, nextCaret);
    inputEl.focus();

    closeAutocomplete();

    state.searchQuery = nextVal.trim();
    saveSearchQuery(state.searchQuery);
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
            .filter(entry => entry.toLowerCase().includes(currentToken.query.trim()))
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

    allSeriesCache.clear();
    try { localStorage.removeItem(VOCAB_KEY); localStorage.removeItem(WARM_KEY); } catch { /* ignore */ }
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
        await reloadCurrentView();
    }

    const searchInput = document.getElementById("search-input");
    if (searchInput && document.activeElement === searchInput) {
        updateAutocomplete(searchInput);
    }

    startBackgroundPageCacheWarmer();
}

// --- Fetch All Pages of Series When Client-Side Filtering or Pre-Warming Is Needed ---
const ALL_SERIES_TTL_MS = 5 * 60 * 1000;
const allSeriesCache = new Map(); // key -> { ts, promise }

function fetchAllMatchingSeries(payload = {}, sort = state.sort) {
    const key = `${sort}|${JSON.stringify(payload)}`;
    const hit = allSeriesCache.get(key);
    if (hit && Date.now() - hit.ts < ALL_SERIES_TTL_MS) return hit.promise;
    const promise = fetchAllMatchingSeriesUncached(payload, sort);
    allSeriesCache.set(key, { ts: Date.now(), promise });
    promise.catch(() => allSeriesCache.delete(key));
    return promise;
}

async function fetchAllMatchingSeriesUncached(payload, sort) {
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
    try {
        if (Date.now() - Number(localStorage.getItem(WARM_KEY) || 0) < WARM_INTERVAL_MS) return;
    } catch { /* ignore */ }

    setTimeout(async () => {
        if (state.warmer.running || gen !== state.warmer.generation) return;
        state.warmer.running = true;

        try {
            const allSeries = await fetchAllMatchingSeries({}, "metadata.titleSort,asc");
            if (gen !== state.warmer.generation) return;

            const seriesById = new Map();
            let hasUncached = false;

            for (const s of allSeries) {
                seriesById.set(s.id, s);
                if (getCachedSeriesPages(s) === null) {
                    hasUncached = true;
                }
            }

            if (!hasUncached) {
                localStorage.setItem(WARM_KEY, String(Date.now()));
                return;
            }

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
            localStorage.setItem(WARM_KEY, String(Date.now()));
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

// Badge on the "+ Collection" button: how many collections already hold the open series
function syncCollectionIndicator() {
    const button = document.getElementById("series-add-collection");
    const badge = document.getElementById("series-collection-count");
    const seriesId = state.activeSeries?.id;
    const names = state.collections
        .filter(col => Array.isArray(col.seriesIds) && col.seriesIds.includes(seriesId))
        .map(col => col.name);
    badge.textContent = names.length;
    badge.classList.toggle("hidden", !names.length);
    button.title = names.length ? `In: ${names.join(", ")}` : "";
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
        syncCollectionIndicator();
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
        syncCollectionIndicator();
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
async function loadLibraries(prefetched) {
    try {
        const libs = await (prefetched || api("/libraries"));
        state.libraries = Array.isArray(libs) ? libs : [];
    } catch {
        state.libraries = [];
    }

    const savedId = String(state.selectedLibraryId || "");
    const matchedLib = state.libraries.find(l => String(l.id) === savedId);
    if (savedId && state.libraries.length > 0 && !matchedLib) {
        state.selectedLibraryId = "";
        saveLibraryId("");
    }
    renderLibraryTabs();
}

function renderLibraryTabs() {
    const container = document.getElementById("library-tabs");
    container.innerHTML = "";
    const tabs = [{ id: "", name: "All Libraries" }, ...state.libraries];
    for (const lib of tabs) {
        const libIdStr = String(lib.id);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `tab${state.selectedLibraryId === libIdStr ? " active" : ""}`;
        btn.textContent = lib.name;
        btn.onclick = () => selectLibrary(libIdStr);
        container.appendChild(btn);
    }
    container.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function selectLibrary(libId) {
    state.selectedLibraryId = libId ? String(libId) : "";
    saveLibraryId(state.selectedLibraryId);
    state.page = 0;
    // Collections belong to libraries: switching library goes back to the collection list
    if (state.collectionId) setCollection(null);
    renderLibraryTabs();
    showSeriesView({ syncUrl: true });
    reloadCurrentView();
}

// --- Library tasks (scan, analyze, ...) ---
// Komga queues these and answers at once (202), then runs them in the background, so the app
// stays usable however long they take. Komga only accepts them from admin users.
const LIBRARY_TASKS = [
    { id: "scan", label: "Scan library files", desc: "Find new, changed and removed files", path: "scan" },
    { id: "deep-scan", label: "Deep scan", desc: "Re-check every file, even unchanged ones (slower)", path: "scan?deep=true" },
    { id: "refresh", label: "Refresh metadata", desc: "Re-read metadata from files and sidecars", path: "metadata/refresh" },
    { id: "analyze", label: "Analyze", desc: "Re-read page counts and file contents (slow)", path: "analyze" },
    { id: "empty-trash", label: "Empty trash", desc: "Remove books and series whose files are gone", path: "empty-trash", confirm: true }
];
let opsConfirmTask = "";

function opsTargetLibraries() {
    return state.selectedLibraryId
        ? state.libraries.filter(l => String(l.id) === state.selectedLibraryId)
        : state.libraries;
}

function renderOpsMenu() {
    const libs = opsTargetLibraries();
    const target = state.selectedLibraryId
        ? libraryName(state.selectedLibraryId)
        : `All libraries (${libs.length})`;
    document.getElementById("ops-menu").innerHTML = `
        <div class="ops-menu-title">${escapeHtml(target)}</div>
        ${LIBRARY_TASKS.map(t => {
            const confirming = opsConfirmTask === t.id;
            return `
            <button type="button" role="menuitem" class="ops-item${t.confirm ? " danger" : ""}${confirming ? " confirming" : ""}" data-task="${t.id}" ${libs.length ? "" : "disabled"}>
                <span class="ops-item-label">${escapeHtml(confirming ? `Click again to ${t.label.toLowerCase()}` : t.label)}</span>
                <span class="ops-item-desc">${escapeHtml(t.desc)}</span>
            </button>`;
        }).join("")}
        <div class="ops-menu-note">Runs on the Komga server in the background.</div>`;
}

function isOpsMenuOpen() {
    return !document.getElementById("ops-menu").classList.contains("hidden");
}

function setOpsMenuOpen(open) {
    opsConfirmTask = "";
    if (open) renderOpsMenu();
    document.getElementById("ops-menu").classList.toggle("hidden", !open);
    document.getElementById("ops-btn").setAttribute("aria-expanded", String(open));
    if (open) document.querySelector("#ops-menu .ops-item")?.focus();
}

async function runLibraryTask(taskId) {
    const task = LIBRARY_TASKS.find(t => t.id === taskId);
    const libs = opsTargetLibraries();
    if (!task || !libs.length) return;
    if (task.confirm && opsConfirmTask !== task.id) {
        opsConfirmTask = task.id;
        renderOpsMenu();
        document.querySelector(`#ops-menu [data-task="${task.id}"]`)?.focus();
        return;
    }
    setOpsMenuOpen(false);

    const results = await Promise.allSettled(libs.map(lib =>
        api(`/libraries/${encodeURIComponent(lib.id)}/${task.path}`, { method: "POST", timeoutMs: 10000 })));
    const failed = results.filter(r => r.status === "rejected");
    const target = libs.length === 1 ? libs[0].name : `${libs.length} libraries`;
    if (!failed.length) {
        showToast(`${task.label}: started for ${target}. Komga runs it in the background.`);
    } else if (failed.some(r => /^API 403\b/.test(r.reason?.message || ""))) {
        showToast(`${task.label}: Komga refused. The API key's user must be a Komga admin.`);
    } else if (failed.length < results.length) {
        showToast(`${task.label}: started for ${results.length - failed.length} of ${libs.length} libraries.`);
    } else {
        showToast(`${task.label}: could not reach Komga.`);
    }
}

function syncStatusPillsUI() {
    document.querySelectorAll("#status-filters .pill").forEach(p => {
        p.classList.toggle("active", p.dataset.status === state.statusFilter);
    });
}

// --- Series / Collections view switching ---
function isCollectionList() {
    return state.view === "collections" && !state.collectionId;
}

function syncViewUI() {
    document.querySelectorAll("#view-toggle .seg").forEach(btn => {
        btn.classList.toggle("active", btn.dataset.view === state.view);
    });
    document.getElementById("view-series").classList.toggle("is-collection-list", isCollectionList());
    const banner = document.getElementById("collection-banner");
    banner.classList.toggle("hidden", !(state.view === "collections" && state.collectionId));
    document.getElementById("collection-banner-name").textContent = state.collectionName || "Collection";
    document.getElementById("sort-select").value = state.sort;
    document.getElementById("page-size-select").value = String(state.size);
    syncStatusPillsUI();
}

function setView(view) {
    if (state.view === view && !state.collectionId) return;
    state.view = view;
    setCollection(null, { reload: false });
    Prefs.set("browse", { view });
    state.page = 0;
    syncViewUI();
    showSeriesView({ syncUrl: true });
    reloadCurrentView();
}

// Enter (collection object) or leave (null) a collection
function setCollection(col, { reload = false } = {}) {
    state.collectionId = col ? col.id : "";
    state.collectionName = col ? col.name : "";
    Prefs.set("browse", { collectionId: state.collectionId, collectionName: state.collectionName });
    setCollectionUrlParam(state.collectionId);
    state.page = 0;
    syncViewUI();
    if (reload) reloadCurrentView();
}

function openCollection(col) {
    state.listScrollY = 0;
    pushAppUrl("collection", { collection: col.id });
    setCollection(col, { reload: true });
    window.scrollTo(0, 0);
}

async function openCollectionById(collectionId) {
    try {
        const col = await api(`/collections/${encodeURIComponent(collectionId)}`);
        if (col) {
            state.view = "collections";
            Prefs.set("browse", { view: "collections" });
            setCollection(col, { reload: true });
            return;
        }
    } catch {
        // fall through
    }
    setCollection(null, { reload: true });
}

function leaveCollection() {
    if (window.history.state?.kl === "collection") {
        window.history.back(); // popstate handler leaves the collection
        return;
    }
    setCollection(null, { reload: true });
}

function reloadCurrentView(options = {}) {
    return isCollectionList() ? loadCollectionsList() : loadSeries(options);
}

async function loadCollectionsList() {
    const grid = document.getElementById("series-grid");
    const gen = ++state.seriesLoadGen;
    loadContinueReading(); // hides the row
    grid.innerHTML = `<div class="grid-status">Loading collections...</div>`;
    document.getElementById("results-count").textContent = "";
    state.totalPages = 0;
    renderPagination();
    updateDocumentTitle();

    try {
        const libParam = state.selectedLibraryId ? `&library_id=${encodeURIComponent(state.selectedLibraryId)}` : "";
        const data = await api(`/collections?size=500${libParam}`);
        if (gen !== state.seriesLoadGen) return;
        const cols = Array.isArray(data) ? data : (data?.content || []);
        document.getElementById("results-count").textContent = `${cols.length} ${cols.length === 1 ? "collection" : "collections"}`;
        renderCollectionsGrid(cols);
        syncConnectionBanner();
    } catch {
        if (gen !== state.seriesLoadGen) return;
        grid.innerHTML = `<div class="grid-status error">${escapeHtml(getUnreachableMessage("Unable to load collections right now."))}</div>`;
        syncConnectionBanner();
    }
}

function renderCollectionsGrid(cols) {
    const grid = document.getElementById("series-grid");
    grid.innerHTML = "";
    if (!cols.length) {
        grid.innerHTML = `<div class="grid-status">No collections in ${state.selectedLibraryId ? "this library" : "your libraries"}.</div>`;
        return;
    }
    for (const col of cols) {
        const count = Array.isArray(col.seriesIds) ? col.seriesIds.length : 0;
        const href = `?collection=${encodeURIComponent(col.id)}`;
        const card = document.createElement("div");
        card.className = "card collection-card";
        card.innerHTML = `
            <a class="thumb-wrap" href="${escapeHtml(href)}">
                <img src="/api/v1/collections/${encodeURIComponent(col.id)}/thumbnail" loading="lazy" alt="">
                <span class="badge">${count}</span>
            </a>
            <div class="card-body">
                <a class="card-title" href="${escapeHtml(href)}" title="${escapeHtml(col.name)}">${escapeHtml(col.name)}</a>
                <div class="card-sub">${count} series${col.ordered ? " • ordered" : ""}</div>
            </div>
        `;
        attachImagePlaceholder(card.querySelector("img"));
        card.querySelectorAll("a").forEach(a => a.addEventListener("click", (e) => {
            if (!isPlainLeftClick(e)) return;
            e.preventDefault();
            openCollection(col);
        }));
        grid.appendChild(card);
    }
}

// --- Series List ---
// options.append: add the next page below (infinite scroll)
// options.upToCurrentPage: reload everything shown so far in one go (keeps scroll position when coming back)
async function loadSeries({ append = false, upToCurrentPage = false } = {}) {
    const grid = document.getElementById("series-grid");
    const infinite = isInfiniteScroll();
    const gen = append ? state.seriesLoadGen : ++state.seriesLoadGen;
    // Loaded alongside the list and awaited, so restored scroll positions account for the row
    const continueRow = append ? null : loadContinueReading();

    if (!append && !upToCurrentPage) {
        grid.innerHTML = `<div class="grid-status">Loading series...</div>`;
        updateResultsCount(0);
    }
    syncConnectionBanner();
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

        if (hasCustomClientFilter) {
            if (!append || !state.clientItems) {
                const allSeries = await fetchAllMatchingSeries(payload, state.sort);
                if (gen !== state.seriesLoadGen) return;
                let items = allSeries.map(s => ({ series: s, totalPages: getCachedSeriesPages(s) }));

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
                    if (needsFetchCount > 0 && !append) {
                        grid.innerHTML = `<div class="grid-status">Calculating page counts for ${needsFetchCount} uncached series...</div>`;
                    }
                    items = await filterSeriesByPages(items.map(i => i.series), pagesFilters);
                    if (gen !== state.seriesLoadGen) return;
                }

                state.clientItems = { items, totalFetched: allSeries.length };
            }

            const { items, totalFetched } = state.clientItems;
            updateResultsCount(items.length, totalFetched);
            state.totalPages = Math.max(1, Math.ceil(items.length / state.size));
            state.page = Math.min(state.page, state.totalPages - 1);
            const end = (state.page + 1) * state.size;
            const start = append ? state.page * state.size : (infinite ? 0 : state.page * state.size);
            renderSeriesGrid(items.slice(start, end), { append });
        } else {
            state.clientItems = null;
            let page = state.page;
            let size = state.size;
            if (infinite && !append) {
                // Infinite scroll: everything up to the current page in one request (max 500)
                size = Math.min(500, (state.page + 1) * state.size);
                state.page = Math.max(0, Math.floor(size / state.size) - 1);
                page = 0;
            }
            const data = await api(
                `/series/list?page=${page}&size=${size}&sort=${encodeURIComponent(state.sort)}`,
                {
                    method: "POST",
                    body: JSON.stringify(payload)
                }
            );
            if (gen !== state.seriesLoadGen) return;
            const items = (data.content || []).map(s => ({ series: s, totalPages: getCachedSeriesPages(s) }));
            const totalElements = typeof data.totalElements === "number" ? data.totalElements : items.length;
            updateResultsCount(totalElements);
            state.totalPages = Math.max(1, Math.ceil(totalElements / state.size));
            renderSeriesGrid(items, { append });
        }

        await continueRow;
        renderPagination();
        syncConnectionBanner();
    } catch {
        if (gen !== state.seriesLoadGen) return;
        if (append) {
            state.page = Math.max(0, state.page - 1);
            renderPagination();
            showToast("Komga instance unreachable");
            return;
        }
        state.totalPages = 0;
        renderPagination();
        grid.innerHTML = `<div class="grid-status error">${escapeHtml(getUnreachableMessage("Unable to load series right now."))}</div>`;
        syncConnectionBanner();
    }
}

// --- Continue reading row ---
// Books in progress (most recently read first), then the next book of series already started.
const CONTINUE_MAX = 12;
let continueGen = 0;
let continueBooks = new Map();

function shouldShowContinueRow() {
    return state.view === "series" && !state.collectionId
        && !state.searchQuery.trim() && !state.statusFilter
        && (state.page === 0 || isInfiniteScroll())
        && Prefs.browseFor(state.selectedLibraryId).continueReading;
}

// Never throws; hides the row when there is nothing to show or Komga can't be reached
async function loadContinueReading() {
    const section = document.getElementById("continue-row");
    const gen = ++continueGen;
    if (!shouldShowContinueRow()) {
        section.classList.add("hidden");
        return;
    }
    const lib = state.selectedLibraryId;
    const conditions = [{ readStatus: { operator: "is", value: "IN_PROGRESS" } }];
    if (lib) conditions.push({ libraryId: { operator: "is", value: lib } });
    try {
        const [inProgress, onDeck] = await Promise.all([
            api(`/books/list?size=${CONTINUE_MAX}&sort=${encodeURIComponent("readProgress.readDate,desc")}`, {
                method: "POST",
                body: JSON.stringify({ condition: { allOf: conditions } })
            }),
            api(`/books/ondeck?size=${CONTINUE_MAX}${lib ? `&library_id=${encodeURIComponent(lib)}` : ""}`).catch(() => null)
        ]);
        if (gen !== continueGen) return;
        const books = [];
        const seen = new Set();
        for (const b of [...(inProgress?.content || []), ...(onDeck?.content || [])]) {
            if (!b?.id || seen.has(b.id) || books.length >= CONTINUE_MAX) continue;
            seen.add(b.id);
            books.push(b);
        }
        renderContinueRow(books);
    } catch {
        if (gen === continueGen) section.classList.add("hidden");
    }
}

function renderContinueRow(books) {
    continueBooks = new Map(books.map(b => [String(b.id), b]));
    document.getElementById("continue-row").classList.toggle("hidden", !books.length);
    const strip = document.getElementById("continue-strip");
    strip.innerHTML = books.map(b => {
        const total = b.media?.pagesCount || 1;
        const page = b.readProgress && !b.readProgress.completed ? (b.readProgress.page || 0) : 0;
        const pct = Math.round((page / total) * 100);
        const series = b.seriesTitle || b.metadata?.title || b.name;
        const num = b.metadata?.number ? `#${b.metadata.number}` : (b.metadata?.title || b.name);
        const sub = page > 0 ? `${num} · ${page}/${total}` : `${num} · Next`;
        return `
            <a class="continue-card" href="${escapeHtml(buildBookUrl(b))}" data-book="${escapeHtml(b.id)}" title="${escapeHtml(`${series} — ${b.metadata?.title || b.name}`)}">
                <span class="continue-thumb">
                    <img src="/api/v1/books/${encodeURIComponent(b.id)}/thumbnail" loading="lazy" alt="">
                    ${pct > 0 ? `<span class="progress-bar" style="width:${pct}%"></span>` : ""}
                </span>
                <span class="continue-title">${escapeHtml(series)}</span>
                <span class="continue-sub">${escapeHtml(sub)}</span>
            </a>`;
    }).join("");
    strip.querySelectorAll("img").forEach(attachImagePlaceholder);
}

// Back to the list after reading: refresh read badges and return to the same scroll position
async function refreshSeriesList() {
    const y = state.listScrollY;
    showSeriesView({ syncUrl: false });
    await reloadCurrentView({ upToCurrentPage: true });
    window.scrollTo(0, y);
}

function rememberListScroll() {
    if (!document.getElementById("view-series").classList.contains("hidden")) {
        state.listScrollY = window.scrollY;
    }
}

function renderSeriesGrid(items, { append = false } = {}) {
    const grid = document.getElementById("series-grid");
    if (!append) grid.innerHTML = "";

    if (!items.length && !append) {
        grid.innerHTML = `<div class="grid-status">No series matched your filters.</div>`;
        return;
    }

    const fragment = document.createDocumentFragment();
    for (const { series: s, totalPages } of items) {
        const card = document.createElement("div");
        card.className = "card";

        const isRead = s.booksUnreadCount === 0 && s.booksInProgressCount === 0 && s.booksCount > 0;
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

        const openThisSeries = (e) => {
            if (e && !isPlainLeftClick(e)) return;
            e?.preventDefault();
            openSeries(s, { push: true });
        };
        card.querySelector(".thumb-wrap").addEventListener("click", openThisSeries);
        card.querySelector(".card-title").addEventListener("click", openThisSeries);

        const primaryBtn = card.querySelector("[data-action='read-now'], [data-action='open']");
        primaryBtn.onclick = async () => {
            if (!isSingleBook) {
                openSeries(s, { push: true });
                return;
            }
            try {
                const booksData = await api("/books/list?size=1", {
                    method: "POST",
                    body: JSON.stringify({ condition: { seriesId: { operator: "is", value: s.id } } })
                });
                if (booksData.content.length) {
                    rememberListScroll();
                    openReader(booksData.content[0], { incognito: false });
                }
            } catch {
                showToast("Komga instance unreachable");
            }
        };

        card.querySelector("[data-action='unread']").onclick = async () => {
            try {
                await api(`/series/${s.id}/read-progress`, { method: "DELETE" });
                showToast(`Marked "${title}" unread`);
                rememberListScroll();
                refreshSeriesList();
            } catch {
                showToast("Komga instance unreachable");
            }
        };

        fragment.appendChild(card);
    }
    grid.appendChild(fragment);
}

// --- Pagination / Infinite Scroll ---
let infiniteObserver = null;

function renderPagination() {
    const el = document.getElementById("pagination");
    infiniteObserver?.disconnect();
    infiniteObserver = null;

    if (state.totalPages <= 1 || isCollectionList()) {
        el.innerHTML = "";
        return;
    }

    if (isInfiniteScroll()) {
        if (state.page + 1 >= state.totalPages) {
            el.innerHTML = "";
            return;
        }
        el.innerHTML = `<div id="infinite-sentinel" class="infinite-sentinel muted">Loading more...</div>`;
        infiniteObserver = new IntersectionObserver((entries) => {
            if (entries.some(e => e.isIntersecting)) loadMoreSeries();
        }, { rootMargin: "1200px 0px" });
        infiniteObserver.observe(document.getElementById("infinite-sentinel"));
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

async function loadMoreSeries() {
    if (state.loadingMore || state.page + 1 >= state.totalPages) return;
    if (document.getElementById("view-series").classList.contains("hidden")) return;
    state.loadingMore = true;
    try {
        state.page++;
        await loadSeries({ append: true });
    } finally {
        state.loadingMore = false;
    }
    // Large screens: keep loading while the end of the list is still visible
    const sentinel = document.getElementById("infinite-sentinel");
    if (sentinel && sentinel.getBoundingClientRect().top < window.innerHeight + 1200) {
        loadMoreSeries();
    }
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

// Clicking a tag/artist chip searches all series (outside any collection)
function applyQuickSearchFlag(flagStr) {
    state.searchQuery = flagStr;
    saveSearchQuery(flagStr);
    state.page = 0;
    state.listScrollY = 0;
    document.getElementById("search-input").value = flagStr;
    syncSearchClearButton();
    if (state.view !== "series") {
        state.view = "series";
        Prefs.set("browse", { view: "series" });
        setCollection(null);
    }
    showSeriesView({ syncUrl: true });
    loadSeries();
    window.scrollTo(0, 0);
}

function renderSeriesInfo(series) {
    const infoEl = document.getElementById("series-info");
    const creators = getSeriesCreators(series);
    const tags = getSeriesTags(series);
    const createdStr = formatDate(series.created);
    const modifiedStr = formatDate(series.lastModified);
    // Komga only sends the path to administrators (empty for other users)
    const path = series.url || "";

    if (!creators.length && !tags.length && !createdStr && !modifiedStr && !path) {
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

    if (path) {
        rows.push(`
            <div class="series-info-row">
                <span class="series-info-label">Path:</span>
                <button type="button" class="series-path" title="Click to copy the path">${escapeHtml(path)}</button>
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

    const pathBtn = infoEl.querySelector(".series-path");
    if (pathBtn) {
        pathBtn.onclick = async () => {
            const copied = await copyToClipboard(path);
            showToast(copied ? "Path copied" : "Could not copy the path");
        };
    }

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

// push: add a history entry so the phone's Back button returns to the list
async function openSeries(series, { syncUrl = true, push = false } = {}) {
    const fromList = !document.getElementById("view-series").classList.contains("hidden");
    if (fromList) rememberListScroll();
    state.activeSeries = series;
    if (push && getSeriesIdFromUrl() !== series.id) pushAppUrl("series", { series: series.id, book: "", incognito: "" });
    else if (syncUrl) setSeriesUrlParam(series.id);
    if (fromList) window.scrollTo(0, 0);
    document.getElementById("view-series").classList.add("hidden");
    document.getElementById("view-books").classList.remove("hidden");
    updateDocumentTitle();

    const title = series.metadata?.title || series.name;
    document.getElementById("series-title").textContent = title;
    document.getElementById("series-summary").textContent = series.metadata?.summary || "";
    renderSeriesInfo(series);
    syncCollectionIndicator(); // from the last known list, then refreshed
    loadCollections().then(syncCollectionIndicator).catch(() => {});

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

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

// --- Settings Modal ---
const READER_SETTING_FIELDS = [
    { key: "mode", label: "Reading mode", options: { paged: "Paged (one page at a time)", vertical: "Vertical scroll (webtoon)" } },
    { key: "fit", label: "Page fit", when: r => r.mode === "paged",
      options: { height: "Fit height", width: "Fit width", screen: "Fit screen (whole page)", original: "Original size" } },
    { key: "direction", label: "Reading direction", when: r => r.mode === "paged",
      options: { ltr: "Left to right", rtl: "Right to left (manga)" } },
    { key: "spread", label: "Two pages side by side", when: r => r.mode === "paged",
      options: { off: "Off", landscape: "When the screen is wider than tall", always: "Always" } },
    { key: "verticalWidth", label: "Page width", when: r => r.mode === "vertical",
      options: { 0: "Full width", 600: "600 px", 800: "800 px", 1000: "1000 px", 1200: "1200 px" } },
    { key: "pageGap", label: "Gap between pages", when: r => r.mode === "vertical",
      options: { 0: "None", 4: "4 px", 8: "8 px", 16: "16 px", 32: "32 px" } },
    { key: "tapZones", label: "Tap left/right side to turn pages", type: "bool" },
    { key: "tapZoneSize", label: "Tap area size", when: r => r.tapZones,
      options: { 20: "Small (20%)", 28: "Medium (28%)", 35: "Large (35%)", 45: "Huge (45%)" } },
    { key: "swipePages", label: "Swipe to turn pages", type: "bool", when: r => r.mode === "paged" },
    { key: "swipeClose", label: "Swipe down to close", type: "bool" },
    { key: "hudOnOpen", label: "Show toolbars when opening a book", type: "bool" },
    { key: "hudAutoHide", label: "Hide toolbars when turning pages", type: "bool" },
    { key: "fullscreen", label: "Open books in fullscreen", type: "bool", when: () => document.fullscreenEnabled },
    { key: "preload", label: "Pages to load ahead", options: { 0: "None", 2: "2", 4: "4", 6: "6", 10: "10" } },
    { key: "background", label: "Background", options: { black: "Black", gray: "Dark gray", white: "White" } },
    { key: "endOfBook", label: "At the end of a book", options: { series: "Return to the series", next: "Open the next book" } }
];

function settingRowHtml(section, field, current) {
    const id = `set-${section}-${field.key}`;
    if (field.type === "bool") {
        return `
            <label class="setting-row" for="${id}">
                <span>${escapeHtml(field.label)}</span>
                <input type="checkbox" class="switch" id="${id}" data-section="${section}" data-key="${field.key}" ${current ? "checked" : ""}>
            </label>`;
    }
    const opts = Object.entries(field.options)
        .map(([v, label]) => `<option value="${escapeHtml(v)}" ${String(current) === v ? "selected" : ""}>${escapeHtml(label)}</option>`)
        .join("");
    return `
        <label class="setting-row" for="${id}">
            <span>${escapeHtml(field.label)}</span>
            <select id="${id}" data-section="${section}" data-key="${field.key}">${opts}</select>
        </label>`;
}

// Library the settings modal is about: the open book's, the open series', or the selected tab's ("" = All Libraries)
function settingsLibraryId() {
    if (state.reader.book) return String(state.reader.book.libraryId || "");
    if (state.activeSeries) return String(state.activeSeries.libraryId || "");
    return state.selectedLibraryId || "";
}

function libraryName(libId) {
    return state.libraries.find(l => String(l.id) === String(libId))?.name || "this library";
}

function libraryToggleHtml(name) {
    return `
        <label class="setting-row" for="set-library-reader">
            <span>Separate reader settings for <strong>${escapeHtml(name)}</strong>
                <small class="muted">${Prefs.hasLibraryReader ? "Only used in this library" : "Off: shared with libraries that have no settings of their own"}</small></span>
            <input type="checkbox" class="switch" id="set-library-reader" ${Prefs.hasLibraryReader ? "checked" : ""}>
        </label>`;
}

// Settings follow what is on screen: inside a library (or one of its series/books) the reader and
// browsing options of that library; in "All Libraries" only the global interface options.
function renderSettingsModal() {
    const libId = settingsLibraryId();
    Prefs.setActiveLibrary(libId);
    const syncText = {
        synced: "Settings are saved to your Komga account and shared by all your devices.",
        pending: "Settings are saved on this device and will sync with your Komga account.",
        offline: "Komga is unreachable: settings are saved on this device and will sync later.",
        "local-only": "Your Komga version cannot store settings: they are saved on this device only."
    }[Prefs.syncState];

    const name = libId ? libraryName(libId) : "All Libraries";
    document.getElementById("settings-title").innerHTML = `Settings <span class="muted">· ${escapeHtml(name)}</span>`;

    let sections;
    if (libId) {
        const r = Prefs.reader;
        sections = `
        <section class="settings-section">
            <h3>Reader <span class="muted">· ${escapeHtml(DEVICE_LABEL)}</span></h3>
            ${libraryToggleHtml(name)}
            ${READER_SETTING_FIELDS.filter(f => !f.when || f.when(r)).map(f => settingRowHtml("reader", f, r[f.key])).join("")}
        </section>
        <section class="settings-section">
            <h3>Browsing</h3>
            ${settingRowHtml("libraryBrowse", { key: "infiniteScroll", label: "Infinite scroll (instead of pages)", type: "bool" }, Prefs.browseFor(libId).infiniteScroll)}
            ${settingRowHtml("libraryBrowse", { key: "continueReading", label: "Show “Continue reading”", type: "bool" }, Prefs.browseFor(libId).continueReading)}
        </section>
        <p class="muted settings-sync">Interface options apply to every library: open Settings from “All Libraries” to change them.</p>`;
    } else {
        sections = `
        <section class="settings-section">
            <h3>Interface <span class="muted">· ${escapeHtml(DEVICE_LABEL)}</span></h3>
            ${settingRowHtml("ui", { key: "scale", label: "Interface size", options: { compact: "Compact", normal: "Normal", large: "Large" } }, Prefs.ui.scale)}
        </section>
        <p class="muted settings-sync">Reader and browsing options are set per library: open Settings from a library tab to change them.</p>`;
    }
    document.getElementById("settings-body").innerHTML = `
        ${sections}
        <p class="muted settings-sync">${escapeHtml(syncText)}</p>
    `;
}

function openSettingsModal() {
    renderSettingsModal();
    document.getElementById("settings-modal").classList.remove("hidden");
}

function closeSettingsModal() {
    document.getElementById("settings-modal").classList.add("hidden");
}

function onSettingChanged(e) {
    const el = e.target;
    if (el.id === "set-library-reader") {
        Prefs.setLibraryReader(el.checked);
        renderSettingsModal();
        return;
    }
    const { section, key } = el.dataset;
    if (!section || !key) return;
    let value;
    if (el.type === "checkbox") {
        value = el.checked;
    } else {
        const options = section === "reader" ? READER_OPTIONS : section === "ui" ? UI_OPTIONS : null;
        const allowed = options?.[key]?.values || [];
        value = allowed.find(v => String(v) === el.value) ?? el.value;
    }
    Prefs.set(section, { [key]: value });
    renderSettingsModal();
    document.getElementById(el.id)?.focus();
}

function applyUiScale() {
    document.documentElement.dataset.scale = Prefs.ui.scale;
}

// --- Routing (browser Back/Forward and links) ---
async function routeFromUrl({ initial = false } = {}) {
    const bookId = getBookIdFromUrl();
    if (bookId) {
        if (!state.reader.book || state.reader.book.id !== bookId) {
            await openBookById(bookId, { incognito: getIncognitoFromUrl() });
        }
        return;
    }

    if (state.reader.book) {
        const options = state.reader.pendingCloseOptions || {};
        state.reader.pendingCloseOptions = null;
        await closeReader(options);
        return;
    }

    const seriesId = getSeriesIdFromUrl();
    if (seriesId) {
        if (!state.activeSeries || state.activeSeries.id !== seriesId) await openSeriesById(seriesId);
        return;
    }

    const wasInSeries = Boolean(state.activeSeries);
    const collectionId = getCollectionIdFromUrl();
    if (!initial && collectionId !== state.collectionId) {
        showSeriesView({ syncUrl: false });
        if (collectionId) await openCollectionById(collectionId);
        else setCollection(null, { reload: true });
        return;
    }

    if (wasInSeries) {
        await refreshSeriesList();
    } else if (initial) {
        showSeriesView({ syncUrl: false });
        await reloadCurrentView();
    }
}

function goBackFromSeries() {
    if (window.history.state?.kl === "series") {
        window.history.back(); // popstate -> routeFromUrl -> list at the same scroll position
        return;
    }
    refreshSeriesList();
}

// Copy remembered choices into the controls (used at startup and when another device's settings arrive)
function applyBrowsePrefsToState() {
    const b = Prefs.browse;
    state.selectedLibraryId = b.libraryId;
    state.statusFilter = b.status;
    state.searchQuery = b.search.trim();
    state.sort = b.sort;
    state.size = b.size;
    state.view = b.view;
    state.collectionId = b.view === "collections" ? b.collectionId : "";
    state.collectionName = b.collectionName;
    document.getElementById("search-input").value = state.searchQuery;
    syncSearchClearButton();
    syncViewUI();
}

// --- Event Wiring ---
document.addEventListener("DOMContentLoaded", async () => {
    applyUiScale();
    initReader();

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
            await reloadCurrentView();
        }
    }

    window.addEventListener("offline", () => setKomgaUnreachable(true));
    window.addEventListener("online", retryConnection);
    document.getElementById("connection-retry-btn").onclick = retryConnection;

    // Start: settings from Komga and the library list load in parallel
    const serverPrefs = Prefs.loadFromServer();
    const libraries = api("/libraries").catch(() => []);
    if (await serverPrefs) {
        applyUiScale();
        applyReaderSettings({ rerender: false });
    }
    applyBrowsePrefsToState();
    await loadLibraries(libraries);

    // A remembered collection is restored into the URL so Back/refresh keep it
    const urlCollection = getCollectionIdFromUrl();
    if (urlCollection) {
        state.view = "collections";
        if (urlCollection !== state.collectionId) {
            state.collectionId = urlCollection;
            api(`/collections/${encodeURIComponent(urlCollection)}`).then(col => {
                if (col?.name) {
                    state.collectionName = col.name;
                    Prefs.set("browse", { view: "collections", collectionId: col.id, collectionName: col.name });
                    syncViewUI();
                }
            }).catch(() => {});
        }
        syncViewUI();
    } else if (state.collectionId) {
        setCollectionUrlParam(state.collectionId);
    }

    await routeFromUrl({ initial: true });
    startBackgroundPageCacheWarmer();

    window.addEventListener("popstate", () => routeFromUrl());

    // Reload the list when infinite scroll is switched for the library being shown
    // (switching library reloads the list by itself)
    const browseSnapshot = () => ({ libraryId: state.selectedLibraryId, ...Prefs.browseFor(state.selectedLibraryId) });
    let lastBrowse = browseSnapshot();
    Prefs.onChange((prefs, source) => {
        if (source === "sync") return;
        applyUiScale();
        const now = browseSnapshot();
        const sameLibrary = now.libraryId === lastBrowse.libraryId;
        const infiniteChanged = sameLibrary && now.infiniteScroll !== lastBrowse.infiniteScroll;
        const continueChanged = sameLibrary && now.continueReading !== lastBrowse.continueReading;
        lastBrowse = now;
        if (infiniteChanged) {
            state.page = 0;
            if (!state.activeSeries) reloadCurrentView();
        } else if (continueChanged && !state.activeSeries) {
            loadContinueReading();
        }
    });

    document.getElementById("home-btn").onclick = () => {
        state.searchQuery = "";
        saveSearchQuery("");
        state.statusFilter = "";
        saveStatusFilter("");
        state.page = 0;
        state.view = "series";
        Prefs.set("browse", { view: "series" });
        setCollection(null);
        document.getElementById("search-input").value = "";
        syncSearchClearButton();
        closeAutocomplete();
        syncViewUI();
        showSeriesView({ syncUrl: true });
        loadSeries();
        window.scrollTo(0, 0);
    };

    // Series / Collections toggle
    document.querySelectorAll("#view-toggle .seg").forEach(btn => {
        btn.onclick = () => setView(btn.dataset.view);
    });
    document.getElementById("collection-back").onclick = leaveCollection;

    // Search Input & Autocomplete
    const searchInput = document.getElementById("search-input");
    let searchTimer;

    searchInput.addEventListener("input", (e) => {
        clearTimeout(searchTimer);
        updateAutocomplete(searchInput);
        searchTimer = setTimeout(() => {
            state.searchQuery = e.target.value.trim();
            saveSearchQuery(state.searchQuery);
            state.page = 0;
            // Searching from the collection list searches series
            if (isCollectionList()) {
                state.view = "series";
                Prefs.set("browse", { view: "series" });
                syncViewUI();
            }
            showSeriesView({ syncUrl: true });
            loadSeries();
        }, 320);
    });

    searchInput.addEventListener("focus", () => updateAutocomplete(searchInput));
    searchInput.addEventListener("blur", () => setTimeout(closeAutocomplete, 120));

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

    // Clear button inside the search field (works the same in every browser)
    searchInput.addEventListener("input", syncSearchClearButton);
    syncSearchClearButton();
    document.getElementById("search-clear-btn").onclick = () => {
        searchInput.value = "";
        searchInput.dispatchEvent(new Event("input", { bubbles: true }));
        searchInput.focus();
    };

    // Series page: click the title to copy it
    document.getElementById("series-title").addEventListener("click", async (e) => {
        const copied = await copyToClipboard(e.currentTarget.textContent);
        showToast(copied ? "Title copied" : "Could not copy the title");
    });

    // Continue reading: open the book in place (links still work with middle-click / new tab)
    document.getElementById("continue-strip").addEventListener("click", (e) => {
        const card = e.target.closest(".continue-card");
        const book = card && continueBooks.get(card.dataset.book);
        if (!book || !isPlainLeftClick(e)) return;
        e.preventDefault();
        rememberListScroll();
        openReader(book, { incognito: false });
    });

    // Library tasks menu (hidden when the server sets KOMGA_ALLOW_TASKS=false)
    fetch("/config.json", { cache: "no-store" })
        .then(res => (res.ok ? res.json() : null))
        .then(cfg => {
            if (cfg?.tasks === false) document.querySelector(".ops-wrap").classList.add("hidden");
        })
        .catch(() => {});
    document.getElementById("ops-btn").onclick = (e) => {
        e.stopPropagation();
        setOpsMenuOpen(!isOpsMenuOpen());
    };
    document.getElementById("ops-menu").onclick = (e) => {
        e.stopPropagation();
        const item = e.target.closest(".ops-item");
        if (item && !item.disabled) runLibraryTask(item.dataset.task);
    };
    document.addEventListener("click", () => { if (isOpsMenuOpen()) setOpsMenuOpen(false); });

    // Help, Settings & Cache Controls
    document.getElementById("search-help-btn").onclick = openHelpModal;
    document.getElementById("settings-btn").onclick = () => openSettingsModal();
    document.getElementById("clear-cache-btn").onclick = () => clearAllAppCaches();
    document.getElementById("help-modal-close").onclick = closeHelpModal;
    document.getElementById("help-modal-ok").onclick = closeHelpModal;
    document.getElementById("help-modal").onclick = (e) => {
        if (e.target.id === "help-modal") closeHelpModal();
    };

    document.getElementById("settings-body").addEventListener("change", onSettingChanged);
    document.getElementById("settings-close").onclick = closeSettingsModal;
    document.getElementById("settings-done").onclick = closeSettingsModal;
    document.getElementById("settings-reset").onclick = () => {
        Prefs.resetDevice();
        renderSettingsModal();
        showToast("Reader & interface settings reset for this device");
    };
    document.getElementById("settings-modal").onclick = (e) => {
        if (e.target.id === "settings-modal") closeSettingsModal();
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

    // Sort & page size
    document.getElementById("sort-select").onchange = (e) => {
        state.sort = e.target.value;
        Prefs.set("browse", { sort: state.sort });
        state.page = 0;
        loadSeries();
    };
    document.getElementById("page-size-select").onchange = (e) => {
        state.size = Number(e.target.value);
        savePageSize(state.size);
        state.page = 0;
        loadSeries();
    };

    // Series Detail Controls
    document.getElementById("back-to-series").onclick = goBackFromSeries;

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

    // Escape closes the top-most dialog
    document.addEventListener("keydown", (e) => {
        if (e.key !== "Escape") return;
        if (isOpsMenuOpen()) {
            e.stopImmediatePropagation();
            setOpsMenuOpen(false);
            document.getElementById("ops-btn").focus();
        } else if (!document.getElementById("settings-modal").classList.contains("hidden")) {
            e.stopImmediatePropagation();
            closeSettingsModal();
        } else if (!document.getElementById("help-modal").classList.contains("hidden")) {
            closeHelpModal();
        } else if (!document.getElementById("collection-modal").classList.contains("hidden")) {
            closeCollectionModal();
        }
    }, true);
});
