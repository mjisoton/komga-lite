const CACHE_NAME = "komga-lite-shell-v11";
const SHELL_ASSETS = [
    "/",
    "/index.html",
    "/style.css?v=10",
    "/settings.js?v=10",
    "/app.js?v=10",
    "/reader.js?v=10",
    "/manifest.webmanifest",
    "/placeholder.svg",
    "/favicon.ico",
    "/icons/icon.svg",
    "/icons/icon-192.png",
    "/icons/icon-512.png"
];

self.addEventListener("install", (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS))
    );
    self.skipWaiting();
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(
                keys
                    .filter((key) => key !== CACHE_NAME)
                    .map((key) => caches.delete(key))
            )
        )
    );
    self.clients.claim();
});

self.addEventListener("message", (event) => {
    if (event.data && event.data.type === "CLEAR_SHELL_CACHE") {
        event.waitUntil(
            caches.delete(CACHE_NAME).then(() => caches.open(CACHE_NAME).then((c) => c.addAll(SHELL_ASSETS)))
        );
    }
});

self.addEventListener("fetch", (event) => {
    const req = event.request;
    if (req.method !== "GET") return;

    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;

    // Never cache API calls, Komga media endpoints or server options; let the app handle unreachable errors
    if (url.pathname.startsWith("/api/") || url.pathname === "/config.json") {
        return;
    }

    // Navigation requests: try network first, fall back to cached index.html
    if (req.mode === "navigate") {
        event.respondWith(
            fetch(req)
                .then((res) => {
                    if (res && res.ok) {
                        const copy = res.clone();
                        caches.open(CACHE_NAME).then((c) => c.put("/index.html", copy)).catch(() => {});
                    }
                    return res;
                })
                .catch(async () => {
                    const cachedIndex = await caches.match("/index.html");
                    return cachedIndex || caches.match("/");
                })
        );
        return;
    }

    // Static assets & placeholder: cache-first with background refresh
    event.respondWith(
        caches.match(req).then((cached) => {
            const networkFetch = fetch(req)
                .then((res) => {
                    if (res && res.ok) {
                        const copy = res.clone();
                        caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
                    }
                    return res;
                })
                .catch(() => null);

            if (cached) {
                event.waitUntil(networkFetch);
                return cached;
            }
            return networkFetch.then((res) => res || caches.match("/placeholder.svg"));
        })
    );
});
