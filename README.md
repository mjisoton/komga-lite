# Komga Lite

A fast, lightweight web interface and comic reader for [Komga](https://komga.org), meant to run next to it as a sidecar container. Dark theme only, built for phones and desktops, installable as a PWA.

**Features:** series and collections browsing per library, powerful search (`tag:"x" -tag:"y" artist:"z" books:>5 pages:<200 status:unread`), read status filters, sorting, optional infinite scroll (per library), library tasks (scan, deep scan, refresh metadata, analyze, empty trash), reader with paged and vertical (webtoon) modes, fit modes, right-to-left, incognito reading, mark read/unread, add to collections. Every reader option is configurable, and all your choices are remembered and synced between devices through your Komga account.

It is plain HTML/JS served by nginx (about 12 MB of RAM, no build step).

## Setup

1. In Komga, create an API key: **Account settings → API Keys** (Komga 1.11 or newer).
2. Create a `.env` file next to your compose file:
   ```
   KOMGA_API_KEY=your-key-here
   ```
3. Add the service (see [docker-compose.example.yml](docker-compose.example.yml)):
   ```yaml
   komga-lite:
     build: https://github.com/mjisoton/komga-lite.git
     restart: unless-stopped
     environment:
       KOMGA_URL: http://komga:25600
       KOMGA_API_KEY: ${KOMGA_API_KEY}
     ports:
       - "8080:80"
   ```
4. `docker compose up -d --build` and open `http://localhost:8080`.

| Variable | Default | Description |
|---|---|---|
| `KOMGA_API_KEY` | required | Komga API key |
| `KOMGA_URL` | `http://komga:25600` | Address of Komga as seen from the container |

## Security

There is no login: **anyone who can open Komga Lite acts as the API key's Komga user.** Keep it on a private network or behind a VPN / authenticating reverse proxy. The proxy only forwards the Komga calls the app needs (everything else returns 403), and the key never reaches the browser. This includes the library tasks in the **Tasks** menu (scan, deep scan, refresh metadata, analyze, empty trash), which Komga only accepts when the API key belongs to an admin. For a safer setup, use a Komga user with access to only the libraries you want shared.

## Development

`python3 tools/mock_komga.py` serves the app with a fake Komga on port 8099. `tools/run-browser-tests.sh` runs the browser tests (needs Chromium).

## License

MIT
