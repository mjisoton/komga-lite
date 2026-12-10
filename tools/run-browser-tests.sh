#!/bin/sh
# Runs the browser tests in headless Chromium against the mock Komga server.
# Usage: tools/run-browser-tests.sh [test-file ...]   (default: all *-test.html in tools/)
cd "$(dirname "$0")/.." || exit 1
PORT=8099
DEBUG_PORT=9229
TESTS=${*:-$(cd tools && ls *-test.html)}
BROWSER=$(command -v chromium-browser || command -v chromium || command -v google-chrome)
[ -n "$BROWSER" ] || { echo "Chromium not found"; exit 1; }

status=0
for t in $TESTS; do
    python3 -I tools/mock_komga.py $PORT >/dev/null 2>&1 &
    MOCK=$!
    PROFILE=$(mktemp -d)
    sleep 1
    "$BROWSER" --headless=new --disable-gpu --no-first-run --user-data-dir="$PROFILE" --touch-events=enabled \
        --window-size=1400,1000 --remote-debugging-port=$DEBUG_PORT "http://127.0.0.1:$PORT/__tools/$t" >/dev/null 2>&1 &
    CHROME=$!
    result=""
    for _ in $(seq 1 120); do
        sleep 1
        result=$(curl -s "http://127.0.0.1:$DEBUG_PORT/json" | python3 -c '
import json, sys
for p in json.load(sys.stdin):
    if p.get("type") == "page" and p["title"].startswith(("PASSED", "FAILED")):
        print(p["title"]); break' 2>/dev/null)
        [ -n "$result" ] && break
    done
    kill $CHROME $MOCK 2>/dev/null
    wait $CHROME $MOCK 2>/dev/null
    rm -rf "$PROFILE"
    echo "=== $t"
    if [ -z "$result" ]; then echo "TIMEOUT"; status=1; continue; fi
    echo "$result" | sed 's/ || /\n/g' | tail -n +2
    case "$result" in FAILED*) status=1 ;; esac
done
exit $status
