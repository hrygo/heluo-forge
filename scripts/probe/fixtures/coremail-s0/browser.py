"""Observe the pinned DSH client lifecycle in a fresh Chromium context."""

import json
import sys
from pathlib import Path
from time import monotonic
from urllib.parse import urlsplit

try:
    from playwright.sync_api import sync_playwright
except ModuleNotFoundError:
    sys.exit("Coremail browser probe: playwright-required")


MARKER = "data-forge-coremail-s0"
PHASES = (
    ("inert", None, []),
    ("enabled", "active", [None]),
    ("withdrawn", None, [None, "active"]),
    ("reenabled", "active", [None, "active", None]),
    ("withdrawn-again", None, [None, "active", None, "active"]),
    ("compensated", None, [None, "active", None, "active"]),
)


def wait_on_page(page, predicate):
    deadline = monotonic() + 8
    while not predicate():
        if monotonic() >= deadline:
            raise TimeoutError
        page.wait_for_timeout(30)


def main():
    chromium, checkpoints, *options = sys.argv[1:]
    phases = PHASES
    if options == ["--peer-withdrawal"]:
        phases = PHASES[:2] + (("peer-withdrawn", "active", [None]),) + PHASES[2:]
    checkpoints = Path(checkpoints)
    url = urlsplit(sys.stdin.readline().strip())
    if url.scheme != "http" or url.hostname != "127.0.0.1" or url.port is None:
        sys.exit("Coremail browser probe: loopback-required")
    origin = (url.scheme, url.netloc)
    stage = "launch"
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                executable_path=chromium,
                headless=True,
                chromium_sandbox=True,
                timeout=10_000,
            )
            try:
                page = browser.new_page(service_workers="block")
                page.route(
                    "**/*",
                    lambda route: route.continue_()
                    if urlsplit(route.request.url)[:2] == origin else route.abort(),
                )
                saw_stream = False

                def watch_stream(response):
                    nonlocal saw_stream
                    if response.ok and response.headers.get("content-type", "").startswith("text/event-stream"):
                        saw_stream = True

                page.on("response", watch_stream)
                page.add_init_script(
                    """(() => {
                        const attribute = 'data-forge-coremail-s0';
                        window.__forgeS0Changes = [];
                        new MutationObserver((items) => {
                            for (const item of items) window.__forgeS0Changes.push(item.oldValue);
                        }).observe(document, {
                            attributes: true, attributeOldValue: true,
                            attributeFilter: [attribute], subtree: true,
                        });
                    })();"""
                )
                stage = "client-ready"
                page.goto(url.geturl(), wait_until="domcontentloaded", timeout=8_000)
                page.wait_for_function("Boolean(window.__ModuleLoader__)", timeout=8_000)
                wait_on_page(page, lambda: saw_stream)
                document_start = page.evaluate("performance.timeOrigin")
                evidence = []
                for phase, attribute, changes in phases:
                    stage = f"{phase}-checkpoint"
                    ready = checkpoints / f"{phase}.ready"
                    wait_on_page(page, ready.is_file)
                    stage = f"{phase}-effect"
                    expected = {
                        "documentStart": document_start,
                        "marker": MARKER,
                        "attribute": attribute,
                        "changes": changes,
                    }
                    wait_on_page(page, lambda: page.evaluate(
                        """({ documentStart, marker, attribute, changes }) =>
                            performance.timeOrigin === documentStart &&
                            document.body?.getAttribute(marker) === attribute &&
                            JSON.stringify(window.__forgeS0Changes) === JSON.stringify(changes)""",
                        expected,
                    ))
                    evidence.append({"phase": phase, "effectActive": attribute is not None})
                    (checkpoints / f"{phase}.ack").touch()
                print(json.dumps({
                    "chromium": browser.version,
                    "sameDocument": True,
                    "eventStream": True,
                    "phases": evidence,
                }))
            finally:
                browser.close()
    except Exception:
        # The launch URL carries the ephemeral DSH token. Neither it nor
        # Playwright's navigation diagnostics belong in the probe report.
        sys.exit(f"Coremail browser probe: {stage}")


if __name__ == "__main__":
    main()
