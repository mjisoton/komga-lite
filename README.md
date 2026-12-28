# Komga Lite

A fast, lightweight web interface and comic reader for [Komga](https://komga.org), meant to run next to it as a sidecar container. Dark theme only, built for phones and desktops, installable as a PWA.

**Features:** series and collections browsing per library, powerful search (`tag:"x" -tag:"y" artist:"z" books:>5 pages:<200 status:unread`), read status filters, sorting, a “Continue reading” row, optional infinite scroll (per library), library tasks (scan, deep scan, refresh metadata, analyze, empty trash), reader with paged and vertical (webtoon) modes, two-page spreads, fit modes, right-to-left, incognito reading, mark read/unread, add to collections. Every reader option is configurable, and all your choices are remembered and synced between devices through your Komga account.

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
     image: ghcr.io/mjisoton/komga-lite:latest
     restart: unless-stopped
     environment:
       KOMGA_URL: http://komga:25600
       KOMGA_API_KEY: ${KOMGA_API_KEY}
     ports:
       - "8080:80"
   ```
4. `docker compose up -d` and open `http://localhost:8080`.

Images are built for amd64, arm64 and armv7. Tags: `latest` (newest build from `main`, same as `edge`), `1.2.3` (pin a version). To upgrade: `docker compose pull && docker compose up -d`. To build it yourself instead, replace `image:` with `build: https://github.com/mjisoton/komga-lite.git`. Changes in each version are listed on the [Releases](https://github.com/mjisoton/komga-lite/releases) page.

| Variable | Default | Description |
|---|---|---|
| `KOMGA_API_KEY` | required | Komga API key |
| `KOMGA_URL` | `http://komga:25600` | Address of Komga as seen from the container |
| `KOMGA_ALLOW_TASKS` | `true` | `false` hides the Tasks menu and blocks library tasks (scan, analyze, empty trash...) |

## Security

There is no login: **anyone who can open Komga Lite acts as the API key's Komga user.** Keep it on a private network or behind a VPN / authenticating reverse proxy. The proxy only forwards the Komga calls the app needs (everything else returns 403), and the key never reaches the browser. This includes the library tasks in the **Tasks** menu (scan, deep scan, refresh metadata, analyze, empty trash), which Komga only accepts when the API key belongs to an admin; set `KOMGA_ALLOW_TASKS=false` to block them. For a safer setup, use a Komga user with access to only the libraries you want shared.

## Development

`python3 tools/mock_komga.py` serves the app with a fake Komga on port 8099. `tools/run-browser-tests.sh` runs the browser tests (needs Chromium).

## Releasing

Every push to `main` (such as a merged pull request) publishes the image and creates the next patch release, for example `v1.3.0` → `v1.3.1`. Put `#minor` or `#major` in the pull request title or a commit message to raise that number instead. Release notes list the commits since the previous tag.

Pushing a tag by hand still works (`git tag v2.0.0-rc1 && git push origin v2.0.0-rc1`); tags with a suffix become pre-releases.

## License

MIT
