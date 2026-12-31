#!/usr/bin/env python3
"""Tiny fake Komga server for developing Komga Lite without a real Komga instance.

Serves the files in ../www and a small subset of the Komga REST API with generated data.
Usage: python3 tools/mock_komga.py [port]   (default port 8099)
"""
import json
import mimetypes
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse, parse_qs

TOOLS = Path(__file__).resolve().parent
WWW = TOOLS.parent / "www"

LIBRARIES = [
    {"id": "LIBCOMICS", "name": "Comics"},
    {"id": "LIBMANGA", "name": "Manga"},
    {"id": "LIBWEBTOON", "name": "Webtoons"},
]
WORDS = ["Shadow", "Iron", "Star", "Night", "Crimson", "Silent", "Atomic", "Lost", "Golden", "Wild",
         "Hunter", "Empire", "Saga", "Legacy", "Patrol", "Dawn", "Frontier", "Signal", "Harbor", "Echo"]
TAGS = ["action", "horror", "suspense", "fun", "sci-fi", "fantasy", "noir", "romance"]
AUTHORS = ["Mark Twain", "Ana Silva", "Kenji Sato", "Lucy Moore", "Raj Patel", "Olga Ivanova"]
BASE_DATE = datetime(2024, 1, 1, tzinfo=timezone.utc)

SERIES, BOOKS = [], []
for i in range(150):
    lib = LIBRARIES[i % 3]
    title = f"{WORDS[i % 20]} {WORDS[(i * 7 + 3) % 20]}" + (f" {i}" if i >= 20 else "")
    sid = f"S{i:04d}"
    n_books = 1 if i % 9 == 0 else (i % 7) + 2
    s = {
        "id": sid, "libraryId": lib["id"], "name": title, "booksCount": n_books,
        "url": f"/data/{lib['name']}/{title}",
        "created": (BASE_DATE + timedelta(days=i)).isoformat(),
        "lastModified": (BASE_DATE + timedelta(days=i * 2)).isoformat(),
        "metadata": {"title": title, "titleSort": title, "summary": f"Summary of {title}. " * 3,
                     "status": "ONGOING", "tags": [TAGS[i % 8]], "genres": [], "publisher": "Mock Press",
                     "links": [], "language": "en"},
        "booksMetadata": {"authors": [{"name": AUTHORS[i % 6], "role": "writer"},
                                      {"name": AUTHORS[(i + 2) % 6], "role": "penciller"}],
                          "tags": [TAGS[(i + 3) % 8]], "totalBookCount": n_books},
    }
    SERIES.append(s)
    for n in range(1, n_books + 1):
        kind = "webtoon" if lib["id"] == "LIBWEBTOON" else ("manga" if lib["id"] == "LIBMANGA" else "comic")
        BOOKS.append({
            "id": f"B{i:04d}N{n:02d}", "seriesId": sid, "seriesTitle": title, "libraryId": lib["id"],
            "name": f"{title} #{n}", "number": n, "kind": kind,
            "created": s["created"], "lastModified": s["lastModified"],
            "media": {"status": "READY", "mediaType": "application/zip", "pagesCount": 24 if kind != "webtoon" else 12},
            "metadata": {"title": f"{title} #{n}", "number": str(n), "numberSort": n, "links": []},
            "readProgress": None,
        })

TASKS = []
BOOKS_BY_ID = {b["id"]: b for b in BOOKS}
SERIES_BY_ID = {s["id"]: s for s in SERIES}
COLLECTIONS = [
    {"id": "COL1", "name": "Favorites", "ordered": False, "seriesIds": ["S0000", "S0003", "S0004", "S0010"]},
    {"id": "COL2", "name": "Best of Manga", "ordered": False, "seriesIds": ["S0001", "S0004", "S0007"]},
    {"id": "COL3", "name": "To Read Next", "ordered": True, "seriesIds": ["S0002", "S0005", "S0012", "S0020"]},
]
CLIENT_SETTINGS = {}


def series_with_counts(s):
    books = [b for b in BOOKS if b["seriesId"] == s["id"]]
    read = sum(1 for b in books if b["readProgress"] and b["readProgress"]["completed"])
    inprog = sum(1 for b in books if b["readProgress"] and not b["readProgress"]["completed"])
    return {**s, "booksReadCount": read, "booksInProgressCount": inprog,
            "booksUnreadCount": len(books) - read - inprog}


def read_status_of(s):
    c = series_with_counts(s)
    if c["booksReadCount"] == c["booksCount"]:
        return "READ"
    if c["booksReadCount"] == 0 and c["booksInProgressCount"] == 0:
        return "UNREAD"
    return "IN_PROGRESS"


def book_status(b):
    rp = b["readProgress"]
    return "UNREAD" if not rp else ("READ" if rp["completed"] else "IN_PROGRESS")


def match(cond, item, kind):
    if not cond:
        return True
    if "allOf" in cond:
        return all(match(c, item, kind) for c in cond["allOf"])
    if "anyOf" in cond:
        return any(match(c, item, kind) for c in cond["anyOf"])
    (key, spec), = cond.items()
    op, val = spec.get("operator"), spec.get("value")
    if key == "libraryId":
        actual = item["libraryId"]
    elif key == "seriesId":
        actual = item.get("seriesId", item["id"])
    elif key == "readStatus":
        actual = read_status_of(item) if kind == "series" else book_status(item)
    elif key == "tag":
        tags = [t.lower() for t in item["metadata"].get("tags", []) + item.get("booksMetadata", {}).get("tags", [])]
        return (val.lower() in tags) == (op == "is")
    elif key == "collectionId":
        col = next((c for c in COLLECTIONS if c["id"] == val), None)
        return bool(col and item["id"] in col["seriesIds"])
    else:
        return True
    return (actual == val) if op == "is" else (actual != val)


def paginate(items, qs):
    size = int(qs.get("size", ["20"])[0])
    page = int(qs.get("page", ["0"])[0])
    total = len(items)
    pages = max(1, -(-total // size)) if size else 1
    return {"content": items[page * size:(page + 1) * size], "totalElements": total, "totalPages": pages,
            "number": page, "size": size, "first": page == 0, "last": page >= pages - 1, "empty": not items}


def svg(w, h, label, sub="", hue=210):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">'
            f'<rect width="{w}" height="{h}" fill="hsl({hue},35%,22%)"/>'
            f'<rect x="20" y="20" width="{w - 40}" height="{h - 40}" fill="none" stroke="hsl({hue},60%,60%)" stroke-width="8"/>'
            f'<line x1="0" y1="0" x2="{w}" y2="{h}" stroke="hsl({hue},40%,35%)" stroke-width="4"/>'
            f'<line x1="{w}" y1="0" x2="0" y2="{h}" stroke="hsl({hue},40%,35%)" stroke-width="4"/>'
            f'<text x="50%" y="45%" font-size="{min(w, h) // 8}" fill="#fff" text-anchor="middle" font-family="sans-serif">{label}</text>'
            f'<text x="50%" y="55%" font-size="{min(w, h) // 18}" fill="#ddd" text-anchor="middle" font-family="sans-serif">{sub}</text>'
            f'</svg>').encode()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def send(self, code, body=b"", ctype="application/json"):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b""
        return json.loads(raw) if raw else {}

    def do_GET(self):
        self.route("GET")

    def do_POST(self):
        self.route("POST")

    def do_PATCH(self):
        self.route("PATCH")

    def do_PUT(self):
        self.route("PUT")

    def do_DELETE(self):
        self.route("DELETE")

    def route(self, method):
        url = urlparse(self.path)
        p, qs = url.path, parse_qs(url.query)
        if not p.startswith("/api/"):
            return self.static(p)
        m = lambda pattern: re.fullmatch(pattern, p)

        if method == "GET" and p == "/api/v1/libraries":
            return self.send(200, LIBRARIES)
        if method == "POST" and (r := m(r"/api/v1/libraries/(\w+)/(scan|analyze|metadata/refresh|empty-trash)")):
            if not any(l["id"] == r[1] for l in LIBRARIES):
                return self.send(404, {})
            TASKS.append({"library": r[1], "task": r[2], "deep": qs.get("deep", ["false"])[0] == "true"})
            return self.send(202)
        if method == "GET" and p == "/api/__mock/tasks":  # dev-only: library tasks received so far
            return self.send(200, TASKS)
        if method == "POST" and p == "/api/v1/series/list":
            b = self.body()
            items = [s for s in SERIES if match(b.get("condition"), s, "series")]
            if b.get("fullTextSearch"):
                q = b["fullTextSearch"].lower()
                items = [s for s in items if all(w in s["name"].lower() for w in q.split())]
            sort = qs.get("sort", ["metadata.titleSort,asc"])[0]
            field, _, direction = sort.partition(",")
            keyf = {"metadata.titleSort": lambda s: s["metadata"]["titleSort"].lower(),
                    "booksCount": lambda s: s["booksCount"], "created": lambda s: s["created"],
                    "lastModified": lambda s: s["lastModified"]}.get(field, lambda s: s["name"])
            items = sorted(items, key=keyf, reverse=direction == "desc")
            return self.send(200, paginate([series_with_counts(s) for s in items], qs))
        if method == "GET" and (r := m(r"/api/v1/series/(\w+)")):
            s = SERIES_BY_ID.get(r[1])
            return self.send(200, series_with_counts(s)) if s else self.send(404, {})
        if method == "GET" and (r := m(r"/api/v1/series/(\w+)/thumbnail")):
            s = SERIES_BY_ID.get(r[1])
            return self.send(200, svg(300, 450, s["name"] if s else "?", "series", hash(r[1]) % 360), "image/svg+xml")
        if method in ("POST", "DELETE") and (r := m(r"/api/v1/series/(\w+)/read-progress")):
            for b in BOOKS:
                if b["seriesId"] == r[1]:
                    b["readProgress"] = ({"page": b["media"]["pagesCount"], "completed": True}
                                         if method == "POST" else None)
            return self.send(204)
        if method == "POST" and p == "/api/v1/books/list":
            b = self.body()
            items = [x for x in BOOKS if match(b.get("condition"), x, "book")]
            items = sorted(items, key=lambda x: (x["seriesId"], x["number"]))
            if qs.get("sort", [""])[0].startswith("readProgress.readDate"):
                items = sorted(items, key=lambda x: (x["readProgress"] or {}).get("readDate", ""), reverse=True)
            return self.send(200, paginate(items, qs))
        if method == "GET" and p == "/api/v1/books/ondeck":
            # First unread book of series that have read books and none in progress
            libs = set(qs.get("library_id", []))
            out = []
            for s in SERIES:
                if libs and s["libraryId"] not in libs:
                    continue
                books = [x for x in BOOKS if x["seriesId"] == s["id"]]
                statuses = [book_status(x) for x in books]
                if "READ" in statuses and "IN_PROGRESS" not in statuses and "UNREAD" in statuses:
                    out.append(books[statuses.index("UNREAD")])
            return self.send(200, paginate(out, qs))
        if method == "GET" and (r := m(r"/api/v1/books/(\w+)")):
            b = BOOKS_BY_ID.get(r[1])
            return self.send(200, b) if b else self.send(404, {})
        if method == "GET" and (r := m(r"/api/v1/books/(\w+)/(next|previous)")):
            b = BOOKS_BY_ID.get(r[1])
            siblings = [x for x in BOOKS if b and x["seriesId"] == b["seriesId"]]
            idx = siblings.index(b) + (1 if r[2] == "next" else -1) if b else -1
            return self.send(200, siblings[idx]) if 0 <= idx < len(siblings) else self.send(404, {})
        if method == "GET" and (r := m(r"/api/v1/books/(\w+)/thumbnail")):
            return self.send(200, svg(300, 450, r[1][-3:], "book", hash(r[1]) % 360), "image/svg+xml")
        if method == "GET" and (r := m(r"/api/v1/books/(\w+)/pages")):
            b = BOOKS_BY_ID.get(r[1])
            return self.send(200, [{"number": i + 1, **dict(zip(("width", "height"), self.page_size(b, i + 1)))}
                                   for i in range(b["media"]["pagesCount"])])
        if method == "GET" and (r := m(r"/api/v1/books/(\w+)/pages/(\d+)")):
            b = BOOKS_BY_ID.get(r[1])
            n = int(r[2])
            w, h = self.page_size(b, n)
            return self.send(200, svg(w, h, f"Page {n}", f"{b['kind']} {w}x{h}", (n * 37) % 360), "image/svg+xml")
        if method in ("PATCH", "DELETE") and (r := m(r"/api/v1/books/(\w+)/read-progress")):
            b = BOOKS_BY_ID[r[1]]
            if method == "DELETE":
                b["readProgress"] = None
            else:
                body = self.body()
                b["readProgress"] = {"page": body.get("page", 1), "completed": bool(body.get("completed")),
                                     "readDate": datetime.now(timezone.utc).isoformat()}
            return self.send(204)
        if method == "GET" and p == "/api/v1/collections":
            items = COLLECTIONS
            if "library_id" in qs:
                libs = set(qs["library_id"])
                items = [c for c in items if any(SERIES_BY_ID[s]["libraryId"] in libs for s in c["seriesIds"])]
            return self.send(200, paginate(items, qs))
        if method == "GET" and (r := m(r"/api/v1/collections/(\w+)")):
            col = next((c for c in COLLECTIONS if c["id"] == r[1]), None)
            return self.send(200, col) if col else self.send(404, {})
        if method == "GET" and (r := m(r"/api/v1/collections/(\w+)/thumbnail")):
            return self.send(200, svg(300, 450, "Collection", r[1], 30), "image/svg+xml")
        if method == "GET" and (r := m(r"/api/v1/collections/(\w+)/series")):
            col = next(c for c in COLLECTIONS if c["id"] == r[1])
            return self.send(200, paginate([series_with_counts(SERIES_BY_ID[s]) for s in col["seriesIds"]], qs))
        if method == "PATCH" and (r := m(r"/api/v1/collections/(\w+)")):
            col = next(c for c in COLLECTIONS if c["id"] == r[1])
            col.update({k: v for k, v in self.body().items() if k in ("seriesIds", "name", "ordered")})
            return self.send(204)
        if method == "GET" and p == "/api/v1/client-settings/user/list":
            return self.send(200, CLIENT_SETTINGS)
        if method == "PATCH" and p == "/api/v1/client-settings/user":
            body = self.body()
            if not all(re.fullmatch(r"[a-z](?:[a-z0-9_-]*[a-z0-9])*(?:\.[a-z0-9](?:[a-z0-9_-]*[a-z0-9])*)*", k)
                       and isinstance(v, dict) and str(v.get("value", "")).strip() for k, v in body.items()):
                return self.send(400, {"error": "invalid key or blank value"})
            CLIENT_SETTINGS.update({k: {"value": v["value"]} for k, v in body.items()})
            return self.send(204)
        return self.send(404, {"error": "not mocked", "path": p})

    @staticmethod
    def page_size(book, n):
        if book["kind"] == "webtoon":
            return 800, 3200
        if n % 6 == 0:
            return 2000, 1500  # double-page spread
        return (700, 1050) if n % 2 else (1600, 2400)  # low-res and high-res pages

    def static(self, p):
        if p == "/config.json":  # nginx answers this in production (KOMGA_ALLOW_TASKS)
            return self.send(200, {"tasks": os.environ.get("MOCK_TASKS", "1") != "0"})
        if p.startswith("/__tools/"):  # dev-only test pages
            path = (TOOLS / p[len("/__tools/"):]).resolve()
            if path.is_file() and TOOLS in path.parents:
                return self.send(200, path.read_bytes(), mimetypes.guess_type(path.name)[0] or "text/plain")
            return self.send(404, b"not found", "text/plain")
        path = (WWW / p.lstrip("/")).resolve()
        if p == "/" or not path.is_file() or WWW not in path.parents:
            path = WWW / "index.html"
        ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        body = path.read_bytes()
        # Dev-only: ?__test=name.js runs tools/name.js inside the app page
        test = parse_qs(urlparse(self.path).query).get("__test", [""])[0]
        if path.name == "index.html" and re.fullmatch(r"[\w-]+\.js", test):
            body = body.replace(b"</body>", f'<script src="/__tools/{test}"></script></body>'.encode())
        self.send(200, body, ctype)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8099
    print(f"Mock Komga + Komga Lite on http://127.0.0.1:{port}")
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
