# YouTube Reels Mode (Manifest V3 Chrome Extension)

A zero-dependency Chrome Extension (Manifest V3) that adds a **Reels Mode** toggle to YouTube, transforming supported video feeds into a full-screen, vertical scroll-snapping discovery experience with **16:9 widescreen framing** and **YouTube's native `#movie_player` HTML5 engine**.

## Project Structure

```text
youtube-rl-mode/
├── manifest.json          # MV3 config, storage permission, web_accessible_resources
├── styles.css             # Scoped (ytrm-) overlay, 16:9 theater framing, scroll-snap, action rail
├── page-bridge.js         # MAIN-world bridge for native #movie_player API & Innertube/menu actions
├── content.js             # Route observer, DOM scraper, IntersectionObserver, UI controller
└── README.md              # Installation instructions & architecture notes
```

## Installation (`chrome://extensions`)

1. Open Google Chrome (or any Chromium-based browser) and navigate to `chrome://extensions`.
2. Enable **Developer mode** using the toggle in the top-right corner.
3. Click **Load unpacked** and select this repository folder (`youtube-rl-mode`).
4. Navigate to [youtube.com](https://www.youtube.com/).
5. Click the **Reels Mode** floating pill button in the bottom-right corner on any supported feed:
   - **Home Feed** (`/`)
   - **Subscriptions Feed** (`/feed/subscriptions`)
   - **Channel Videos Tab** (`/@*/videos`, `/channel/*/videos`, `/c/*/videos`, `/user/*/videos`)
   - **Watch Page "Up Next" Sidebar** (`/watch`)

## Architecture Notes

### 1. Single-Player Reparenting (`#movie_player`)
Instead of creating multiple `<video>` elements or `<iframe>` embeds, Reels Mode uses a virtual slide track where inactive slides display high-resolution thumbnails (`maxresdefault.jpg` with automatic fallback to `hqdefault.jpg`). An `IntersectionObserver` (`threshold: 0.7`) tracks the active slide inside `#ytrm-scroller` and communicates with `page-bridge.js` (injected into the `MAIN` world via `web_accessible_resources`) to:
- Locate YouTube's existing `#movie_player` (or initialize a native `<ytd-player>` / `yt.player.Application` instance when starting from a browse feed where no watch player is mounted yet).
- Reparent `#movie_player` directly into the active slide's `.ytrm-player-slot`.
- Call `loadVideoById(...)`, resize the player cleanly to the 16:9 container, and restore saved mute/volume preferences.
- On exit (`Esc` or Close button), restore `#movie_player` back to its original parent node and sibling position in YouTube's DOM, pause/stop playback cleanly, and restore `document.documentElement.style.overflow`.

### 2. Trusted Types CSP Compliance
YouTube enforces strict `TrustedHTML` Content Security Policy rules. All UI elements and SVG icons in `content.js` and `page-bridge.js` are constructed exclusively with `document.createElement`, `document.createElementNS`, `textContent`, `setAttribute`, and `appendChild`—with zero usage of `.innerHTML`, `.outerHTML`, or `insertAdjacentHTML`.

### 3. Infinite Feed Scraping & Pagination
`content.js` scrapes unique standard videos (skipping `/shorts/` and ad slots) from the active feed container and watches for newly loaded cards with a `MutationObserver`. When scrolling within 3 slides of the end, `page-bridge.js` triggers YouTube's `yt-continuation-item-renderer` in the background to append new videos seamlessly.

### 4. Native Actions & Persistence
- **Watch Later (`+` / `✓`)**: Uses Innertube `/youtubei/v1/browse/edit_playlist` (`playlistId: 'WL'`) signed with `SAPISIDHASH`, with DOM menu fallback.
- **Not Interested**: Uses the feed card's Polymer `feedbackEndpoint` via `/youtubei/v1/feedback` (or delegates to the underlying card's native action menu) and animates the slide out of the feed.
- **Preferences**: Auto-Advance and Mute/Volume settings are persisted across slides and sessions in `chrome.storage.local` under `ytrm_settings`.

## Keyboard Shortcuts (Active While Reels Mode Is Open)

| Key | Action |
| :--- | :--- |
| `ArrowDown` / `J` | Snap to next video |
| `ArrowUp` / `K` | Snap to previous video |
| `Space` | Play / Pause toggle |
| `M` | Toggle Mute |
| `ArrowLeft` / `ArrowRight` | Seek `-5s` / `+5s` |
| `Escape` | Exit Reels Mode & restore YouTube DOM |

## Automated Testing

A self-contained test harness lives in `tests/` (keeping the extension root zero-dependency):

- **Static checks** (manifest, syntax, Trusted Types CSP compliance, `ytrm-` CSS scoping):
  ```bash
  node tests/static-checks.mjs
  ```
- **Playwright E2E tests** (Chromium + mock YouTube SPA with `require-trusted-types-for 'script'` CSP):
  ```bash
  cd tests
  npm install
  npx playwright install chromium
  npm test
  ```
