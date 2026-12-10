// Komga Lite - user preferences.
// Everything the user chooses is remembered: saved instantly on this device (localStorage) and
// synced in the background to the Komga user that owns the API key (Komga "client settings"),
// so all devices share them. Reader settings and interface size are kept separately for
// touch devices (phones/tablets) and desktops; everything else is shared.
// Reader settings can have a per-library copy; browsing options (infinite scroll) are per library.

const PREFS_LOCAL_KEY = "komga_lite_prefs_v1";
const PREFS_SERVER_KEY = "komgalite.prefs";
const PREFS_SYNC_DELAY_MS = 1500;

const DEVICE_CLASS = window.matchMedia("(hover: none) and (pointer: coarse)").matches ? "touch" : "desktop";
const DEVICE_LABEL = DEVICE_CLASS === "touch" ? "phones & tablets" : "desktop";

const PAGE_SIZES = [20, 40, 80, 120, 240];
const SORT_OPTIONS = [
    "metadata.titleSort,asc", "metadata.titleSort,desc", "lastModified,desc",
    "created,desc", "booksCount,asc", "booksCount,desc"
];

// Every reader option: allowed values (first = label shown in settings) and per-device defaults.
const READER_OPTIONS = {
    mode:          { values: ["paged", "vertical"], touch: "paged", desktop: "paged" },
    spread:        { values: ["off", "landscape", "always"], touch: "off", desktop: "off" },
    fit:           { values: ["height", "width", "screen", "original"], touch: "screen", desktop: "height" },
    direction:     { values: ["ltr", "rtl"], touch: "ltr", desktop: "ltr" },
    verticalWidth: { values: [0, 600, 800, 1000, 1200], touch: 0, desktop: 800 },
    pageGap:       { values: [0, 4, 8, 16, 32], touch: 0, desktop: 8 },
    tapZones:      { values: [true, false], touch: true, desktop: true },
    tapZoneSize:   { values: [20, 28, 35, 45], touch: 28, desktop: 28 },
    swipePages:    { values: [true, false], touch: true, desktop: true },
    swipeClose:    { values: [true, false], touch: true, desktop: true },
    hudOnOpen:     { values: [true, false], touch: true, desktop: true },
    hudAutoHide:   { values: [true, false], touch: false, desktop: false },
    fullscreen:    { values: [true, false], touch: true, desktop: true },
    preload:       { values: [0, 2, 4, 6, 10], touch: 4, desktop: 6 },
    background:    { values: ["black", "gray", "white"], touch: "black", desktop: "black" },
    endOfBook:     { values: ["series", "next"], touch: "series", desktop: "series" }
};

// Browsing options that can be chosen per library (booleans)
const LIBRARY_BROWSE_KEYS = ["infiniteScroll", "continueReading"];

const UI_OPTIONS = {
    scale: { values: ["compact", "normal", "large"], touch: "normal", desktop: "normal" }
};

function defaultsFor(options, deviceClass) {
    const out = {};
    for (const [key, opt] of Object.entries(options)) out[key] = opt[deviceClass];
    return out;
}

function defaultPrefs() {
    return {
        version: 1,
        updatedAt: 0,
        browse: {
            libraryId: "",
            view: "series",          // "series" | "collections"
            collectionId: "",
            collectionName: "",
            status: "",
            search: "",
            sort: SORT_OPTIONS[0],
            size: 40,
            infiniteScroll: false,   // default for libraries without their own choice (and All Libraries)
            continueReading: true
        },
        reader: {
            touch: defaultsFor(READER_OPTIONS, "touch"),
            desktop: defaultsFor(READER_OPTIONS, "desktop")
        },
        ui: {
            touch: defaultsFor(UI_OPTIONS, "touch"),
            desktop: defaultsFor(UI_OPTIONS, "desktop")
        },
        // Optional per-library copies of the reader settings: { [libraryId]: { touch: {...}, desktop: {...} } }
        libraryReader: {},
        // Per-library browsing options: { [libraryId]: { infiniteScroll, continueReading } }.
        // Libraries without their own choice (and "All Libraries") use the values in browse.
        libraryBrowse: {}
    };
}

// Merge untrusted stored data over defaults, keeping only known keys with allowed values.
function sanitizePrefs(raw) {
    const prefs = defaultPrefs();
    if (!raw || typeof raw !== "object") return prefs;

    prefs.updatedAt = Number(raw.updatedAt) || 0;

    const b = raw.browse || {};
    const str = (v, max = 500) => (typeof v === "string" ? v.slice(0, max) : "");
    prefs.browse.libraryId = str(b.libraryId, 100);
    prefs.browse.view = b.view === "collections" ? "collections" : "series";
    prefs.browse.collectionId = str(b.collectionId, 100);
    prefs.browse.collectionName = str(b.collectionName, 300);
    prefs.browse.status = ["", "UNREAD", "IN_PROGRESS", "READ"].includes(b.status) ? b.status : "";
    prefs.browse.search = str(b.search, 1000);
    prefs.browse.sort = SORT_OPTIONS.includes(b.sort) ? b.sort : SORT_OPTIONS[0];
    prefs.browse.size = PAGE_SIZES.includes(Number(b.size)) ? Number(b.size) : 40;
    prefs.browse.infiniteScroll = b.infiniteScroll === true;
    prefs.browse.continueReading = b.continueReading !== false;

    for (const deviceClass of ["touch", "desktop"]) {
        for (const [section, options] of [["reader", READER_OPTIONS], ["ui", UI_OPTIONS]]) {
            const src = raw[section]?.[deviceClass] || {};
            for (const [key, opt] of Object.entries(options)) {
                if (opt.values.includes(src[key])) prefs[section][deviceClass][key] = src[key];
            }
        }
    }
    const lr = raw.libraryReader;
    if (lr && typeof lr === "object") {
        for (const [libId, perDevice] of Object.entries(lr).slice(0, 100)) {
            const entry = {};
            for (const deviceClass of ["touch", "desktop"]) {
                const src = perDevice?.[deviceClass];
                if (!src || typeof src !== "object") continue;
                entry[deviceClass] = defaultsFor(READER_OPTIONS, deviceClass);
                for (const [key, opt] of Object.entries(READER_OPTIONS)) {
                    if (opt.values.includes(src[key])) entry[deviceClass][key] = src[key];
                }
            }
            if (Object.keys(entry).length) prefs.libraryReader[libId.slice(0, 100)] = entry;
        }
    }
    const lb = raw.libraryBrowse;
    if (lb && typeof lb === "object") {
        for (const [libId, opts] of Object.entries(lb).slice(0, 100)) {
            const entry = {};
            for (const key of LIBRARY_BROWSE_KEYS) {
                if (typeof opts?.[key] === "boolean") entry[key] = opts[key];
            }
            if (Object.keys(entry).length) prefs.libraryBrowse[libId.slice(0, 100)] = entry;
        }
    }
    return prefs;
}

// One-time import of the settings stored by older Komga Lite versions
function importLegacyPrefs(prefs) {
    try {
        const legacy = {
            libraryId: localStorage.getItem("komga_lite_library_v1"),
            status: localStorage.getItem("komga_lite_status_v1"),
            search: localStorage.getItem("komga_lite_search_v1"),
            size: localStorage.getItem("komga_lite_page_size_v1")
        };
        if (Object.values(legacy).every(v => v === null)) return prefs;
        const merged = sanitizePrefs({
            ...prefs,
            browse: {
                ...prefs.browse,
                ...(legacy.libraryId !== null && { libraryId: legacy.libraryId }),
                ...(legacy.status !== null && { status: legacy.status }),
                ...(legacy.search !== null && { search: legacy.search }),
                ...(legacy.size !== null && { size: Number(legacy.size) })
            }
        });
        ["komga_lite_library_v1", "komga_lite_status_v1", "komga_lite_search_v1", "komga_lite_page_size_v1"]
            .forEach(k => localStorage.removeItem(k));
        return merged;
    } catch {
        return prefs;
    }
}

const Prefs = (() => {
    let prefs = defaultPrefs();
    let syncTimer = null;
    let activeLibraryId = "";   // library of the open book (or the one shown in Settings), for per-library settings
    let syncState = "pending";  // "pending" | "synced" | "local-only" | "offline"
    const listeners = new Set();

    try {
        const raw = localStorage.getItem(PREFS_LOCAL_KEY);
        prefs = raw ? sanitizePrefs(JSON.parse(raw)) : importLegacyPrefs(defaultPrefs());
    } catch {
        prefs = defaultPrefs();
    }

    function saveLocal() {
        try {
            localStorage.setItem(PREFS_LOCAL_KEY, JSON.stringify(prefs));
        } catch {
            // Storage full or disabled - preferences still work for this session
        }
    }

    function notify(source) {
        listeners.forEach(fn => {
            try { fn(prefs, source); } catch { /* listener errors must not break saving */ }
        });
    }

    async function pushToServer({ keepalive = false } = {}) {
        clearTimeout(syncTimer);
        syncTimer = null;
        if (syncState === "local-only") return;
        try {
            const res = await fetch("/api/v1/client-settings/user", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ [PREFS_SERVER_KEY]: { value: JSON.stringify(prefs) } }),
                keepalive
            });
            if (res.ok) syncState = "synced";
            else if (res.status === 404 || res.status === 405 || res.status === 403) syncState = "local-only";
            else syncState = "offline";
        } catch {
            syncState = "offline";
        }
        notify("sync");
    }

    function scheduleSync() {
        clearTimeout(syncTimer);
        syncTimer = setTimeout(pushToServer, PREFS_SYNC_DELAY_MS);
    }

    // Flush pending changes when the app is hidden/closed (e.g. switching apps on a phone)
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden" && syncTimer) pushToServer({ keepalive: true });
    });

    return {
        get all() { return prefs; },
        get browse() { return prefs.browse; },
        get reader() { return prefs.libraryReader[activeLibraryId]?.[DEVICE_CLASS] || prefs.reader[DEVICE_CLASS]; },
        get activeLibraryId() { return activeLibraryId; },
        // Browsing options of a library ("" = All Libraries)
        browseFor(libraryId) {
            const own = libraryId ? prefs.libraryBrowse[String(libraryId)] : null;
            const out = {};
            for (const key of LIBRARY_BROWSE_KEYS) out[key] = own?.[key] ?? prefs.browse[key];
            return out;
        },
        get hasLibraryReader() { return Boolean(prefs.libraryReader[activeLibraryId]?.[DEVICE_CLASS]); },
        setActiveLibrary(id) { activeLibraryId = id ? String(id) : ""; },

        // Turn per-library reader settings on (copy of the current ones) or off (back to the defaults)
        setLibraryReader(enabled) {
            if (!activeLibraryId) return;
            const entry = prefs.libraryReader[activeLibraryId] || {};
            if (enabled) entry[DEVICE_CLASS] = { ...prefs.reader[DEVICE_CLASS] };
            else delete entry[DEVICE_CLASS];
            if (Object.keys(entry).length) prefs.libraryReader[activeLibraryId] = entry;
            else delete prefs.libraryReader[activeLibraryId];
            prefs.updatedAt = Date.now();
            saveLocal();
            scheduleSync();
            notify("local");
        },
        get ui() { return prefs.ui[DEVICE_CLASS]; },
        get syncState() { return syncState; },

        // Update one section, e.g. Prefs.set("browse", { sort: "..." }) or Prefs.set("reader", { fit: "width" }).
        // "libraryBrowse" changes the browsing options of the active library.
        set(section, changes) {
            if (section === "libraryBrowse") {
                if (!activeLibraryId) return;
                const current = this.browseFor(activeLibraryId);
                if (Object.entries(changes).every(([k, v]) => current[k] === v)) return;
                prefs.libraryBrowse[activeLibraryId] ||= {};
            }
            const target = section === "browse" ? prefs.browse
                : section === "libraryBrowse" ? prefs.libraryBrowse[activeLibraryId]
                : section === "reader" ? (prefs.libraryReader[activeLibraryId]?.[DEVICE_CLASS] || prefs.reader[DEVICE_CLASS])
                : prefs[section]?.[DEVICE_CLASS];
            if (!target) return;
            let changed = false;
            for (const [k, v] of Object.entries(changes)) {
                if (target[k] !== v) {
                    target[k] = v;
                    changed = true;
                }
            }
            if (!changed) return;
            prefs = sanitizePrefs({ ...prefs, updatedAt: Date.now() });
            saveLocal();
            scheduleSync();
            notify("local");
        },

        resetDevice() {
            const defaults = defaultPrefs();
            prefs.reader[DEVICE_CLASS] = defaults.reader[DEVICE_CLASS];
            for (const libId of Object.keys(prefs.libraryReader)) delete prefs.libraryReader[libId][DEVICE_CLASS];
            prefs.ui[DEVICE_CLASS] = defaults.ui[DEVICE_CLASS];
            prefs = sanitizePrefs({ ...prefs, updatedAt: Date.now() });
            saveLocal();
            scheduleSync();
            notify("local");
        },

        // Load the copy stored in Komga. The newest copy wins. Returns true if prefs changed.
        async loadFromServer(timeoutMs = 2500) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            try {
                const res = await fetch("/api/v1/client-settings/user/list", {
                    cache: "no-store",
                    signal: controller.signal
                });
                if (!res.ok) {
                    syncState = (res.status === 404 || res.status === 403) ? "local-only" : "offline";
                    return false;
                }
                const all = await res.json();
                const stored = all?.[PREFS_SERVER_KEY]?.value;
                syncState = "synced";
                if (!stored) {
                    if (prefs.updatedAt > 0) scheduleSync();
                    return false;
                }
                const remote = sanitizePrefs(JSON.parse(stored));
                if (remote.updatedAt > prefs.updatedAt) {
                    prefs = remote;
                    saveLocal();
                    notify("server");
                    return true;
                }
                if (remote.updatedAt < prefs.updatedAt) scheduleSync();
                return false;
            } catch {
                syncState = "offline";
                return false;
            } finally {
                clearTimeout(timer);
            }
        },

        onChange(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        }
    };
})();
