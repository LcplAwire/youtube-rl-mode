import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test } from '@playwright/test';
import { installYouTubeMocks } from '../helpers/mock-youtube.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(__dirname, '../..');

async function launchWithExtension() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ytrm-pw-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: process.env.PW_HEADLESS !== '0',
    args: [
      `--disable-extensions-except=${extPath}`,
      `--load-extension=${extPath}`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  });

  const mocks = await installYouTubeMocks(context);
  const page = context.pages()[0] || (await context.newPage());

  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const cleanup = async () => {
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  };

  return { context, page, mocks, pageErrors, cleanup };
}

test.describe('YouTube Reels Mode MV3 Extension', () => {
  test('shows/hides toggle pill across SPA routes and filters ads/shorts', async () => {
    const { page, pageErrors, cleanup } = await launchWithExtension();
    try {
      await page.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded' });

      const toggleBtn = page.locator('#ytrm-toggle-btn');
      await expect(toggleBtn).toBeVisible();

      // Switch to Subscriptions
      await page.evaluate(() => window.__mockNavigate('/feed/subscriptions'));
      await expect(toggleBtn).toBeVisible();

      // Switch to Channel Videos tab
      await page.evaluate(() => window.__mockNavigate('/@testchannel/videos'));
      await expect(toggleBtn).toBeVisible();

      // Switch to Watch Page
      await page.evaluate(() => window.__mockNavigate('/watch?v=abc12345678'));
      await expect(toggleBtn).toBeVisible();

      // Switch to unsupported Shorts route -> toggle must hide
      await page.evaluate(() => window.__mockNavigate('/shorts/shortSkip01'));
      await expect(toggleBtn).toBeHidden();

      // Return to Home and open Reels Mode
      await page.evaluate(() => window.__mockNavigate('/'));
      await expect(toggleBtn).toBeVisible();
      await toggleBtn.click();

      const overlay = page.locator('#ytrm-overlay');
      await expect(overlay).toBeVisible();

      // Should scrape 4 initial valid videos + 1 paginated video (excluding shortSkip01 and adVideo12345)
      const slides = overlay.locator('.ytrm-slide');
      await expect(slides).toHaveCount(5);
      await expect(overlay.locator('.ytrm-slide[data-video-id="shortSkip01"]')).toHaveCount(0);
      await expect(overlay.locator('.ytrm-slide[data-video-id="adVideo12345"]')).toHaveCount(0);

      // Verify classic + modern yt-lockup-view-model metadata extraction
      await expect(slides.nth(0).locator('.ytrm-title')).toHaveText('Home Classic Video 1');
      await expect(slides.nth(0).locator('.ytrm-channel-link')).toHaveText('Classic Channel');
      await expect(slides.nth(1).locator('.ytrm-title')).toHaveText('Modern Lockup Video 2');
      await expect(slides.nth(1).locator('.ytrm-channel-link')).toHaveText('Modern Creator');
      await expect(slides.nth(1).locator('.ytrm-subline')).toContainText('45K views');

      // Thumbnail 404 fallback check on fallbackVid1
      await expect(slides.nth(1).locator('.ytrm-poster')).toHaveAttribute(
        'src',
        'https://i.ytimg.com/vi/fallbackVid1/hqdefault.jpg'
      );

      expect(pageErrors).toEqual([]);
    } finally {
      await cleanup();
    }
  });

  test('reparents singleton #movie_player across slides and restores DOM on Escape', async () => {
    const { page, pageErrors, cleanup } = await launchWithExtension();
    try {
      await page.goto('https://www.youtube.com/watch?v=watchOrigin1', {
        waitUntil: 'domcontentloaded',
      });

      await page.locator('#ytrm-toggle-btn').click();
      const overlay = page.locator('#ytrm-overlay');
      await expect(overlay).toBeVisible();

      // Exactly one #movie_player and one <video> in the entire document
      await expect(page.locator('#movie_player')).toHaveCount(1);
      await expect(page.locator('video')).toHaveCount(1);
      await expect(overlay.locator('.ytrm-slide[data-index="0"] .ytrm-player-slot #movie_player')).toHaveCount(1);

      // Press Escape -> #movie_player restored back to original #container on watch page
      await page.keyboard.press('Escape');
      await expect(overlay).toHaveCount(0);
      await expect(page.locator('#ytd-player #container #movie_player')).toHaveCount(1);

      const overflow = await page.evaluate(() => document.documentElement.style.overflow);
      expect(overflow).toBe('');
      expect(pageErrors).toEqual([]);
    } finally {
      await cleanup();
    }
  });

  test('supports keyboard navigation, mute persistence across reload, and pagination', async () => {
    const { page, pageErrors, cleanup } = await launchWithExtension();
    try {
      await page.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded' });
      await page.locator('#ytrm-toggle-btn').click();

      const overlay = page.locator('#ytrm-overlay');
      await expect(overlay).toBeVisible();
      await expect(overlay.locator('.ytrm-counter-pill')).toHaveText('1 / 5');

      // Toggle Mute with 'M'
      await page.keyboard.press('m');
      await expect(overlay.locator('.ytrm-slide[data-index="0"] .ytrm-mute-btn')).toHaveClass(/ytrm-active/);

      // Navigate to Slide 2 with ArrowDown -> player reparents
      await page.keyboard.press('ArrowDown');
      await expect(overlay.locator('.ytrm-slide[data-index="1"] .ytrm-player-slot #movie_player')).toHaveCount(1);
      await expect(overlay.locator('.ytrm-counter-pill')).toHaveText('2 / 5');

      // Mute state persists on Slide 2
      const mutedAfterSlide = await page.evaluate(() => document.querySelector('#movie_player video')?.muted);
      expect(mutedAfterSlide).toBe(true);

      // Navigate up with 'K'
      await page.keyboard.press('k');
      await expect(overlay.locator('.ytrm-slide[data-index="0"] .ytrm-player-slot #movie_player')).toHaveCount(1);

      // Reload page and confirm mute preference persisted via chrome.storage.local
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('#ytrm-toggle-btn').click();
      await expect(page.locator('#ytrm-overlay .ytrm-slide[data-index="0"] .ytrm-mute-btn')).toHaveClass(/ytrm-active/);

      expect(pageErrors).toEqual([]);
    } finally {
      await cleanup();
    }
  });

  test('triggers Watch Later (SAPISIDHASH) and Not Interested slide removal', async () => {
    const { page, mocks, pageErrors, cleanup } = await launchWithExtension();
    try {
      await page.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded' });
      await page.locator('#ytrm-toggle-btn').click();

      const overlay = page.locator('#ytrm-overlay');
      await expect(overlay).toBeVisible();

      // Watch Later on Slide 0
      const wlBtn = overlay.locator('.ytrm-slide[data-index="0"] .ytrm-wl-btn');
      await wlBtn.click();
      await expect(wlBtn).toHaveClass(/ytrm-saved/);

      const wlCall = mocks.apiCalls.find((c) => c.pathname === '/youtubei/v1/browse/edit_playlist');
      expect(wlCall).toBeTruthy();
      expect(wlCall.headers.authorization).toMatch(/^SAPISIDHASH \d+_[0-9a-f]{40}$/);
      expect(wlCall.body.playlistId).toBe('WL');
      expect(wlCall.body.actions[0].addedVideoId).toBe('vidHome00001');

      // Not Interested on Slide 0 -> removes slide and advances to next video
      const niBtn = overlay.locator('.ytrm-slide[data-index="0"] .ytrm-ni-btn');
      await niBtn.click();

      await expect(overlay.locator('.ytrm-slide[data-video-id="vidHome00001"]')).toHaveCount(0);
      await expect(overlay.locator('.ytrm-slide[data-index="0"]')).toHaveAttribute('data-video-id', 'fallbackVid1');

      const fbCall = mocks.apiCalls.find((c) => c.pathname === '/youtubei/v1/feedback');
      expect(fbCall).toBeTruthy();
      expect(fbCall.body.feedbackTokens).toEqual(['fb_vidHome00001']);

      expect(pageErrors).toEqual([]);
    } finally {
      await cleanup();
    }
  });

  test('omits pfp avatars, paginates via Innertube, and deloads posters 5+ slides away', async () => {
    const { page, mocks, pageErrors, cleanup } = await launchWithExtension();
    try {
      await page.goto('https://www.youtube.com/feed/subscriptions', {
        waitUntil: 'domcontentloaded',
      });
      await page.locator('#ytrm-toggle-btn').click();

      const overlay = page.locator('#ytrm-overlay');
      await expect(overlay).toBeVisible();

      // Avatar PFP is removed from slide metadata
      await expect(overlay.locator('.ytrm-avatar-wrap')).toHaveCount(0);
      await expect(overlay.locator('.ytrm-avatar')).toHaveCount(0);

      // Slide 0 triggers initial Innertube continuation (since 0 >= 1 - 5) -> 9 videos total
      await expect(overlay.locator('.ytrm-slide')).toHaveCount(9);

      // While at Slide 0: slides 1..5 have poster src loaded, slide 7 (> 5 away) is deloaded
      await expect(overlay.locator('.ytrm-slide[data-index="5"] .ytrm-poster')).toHaveAttribute('src', /^https:\/\/i\.ytimg\.com\/vi\/subContVid06\//);
      const slide7SrcAtStart = await overlay.locator('.ytrm-slide[data-index="7"] .ytrm-poster').getAttribute('src');
      expect(slide7SrcAtStart).toBeNull();

      // Scroll down to Slide 6 -> triggers second Innertube continuation (page 3 -> 10 videos)
      // and deloads Slide 0 (>= 5 behind) while keeping Slide 9 loaded
      await overlay.locator('.ytrm-slide[data-index="6"]').scrollIntoViewIfNeeded();
      await expect(overlay.locator('.ytrm-slide[data-index="6"] .ytrm-player-slot #movie_player')).toHaveCount(1);
      await expect(overlay.locator('.ytrm-slide')).toHaveCount(10);

      const slide0SrcAfterScroll = await overlay.locator('.ytrm-slide[data-index="0"] .ytrm-poster').getAttribute('src');
      expect(slide0SrcAfterScroll).toBeNull();
      await expect(overlay.locator('.ytrm-slide[data-index="9"] .ytrm-poster')).toHaveAttribute('src', /^https:\/\/i\.ytimg\.com\/vi\/subContVid10\//);

      const browseCalls = mocks.apiCalls.filter((c) => c.pathname === '/youtubei/v1/browse');
      expect(browseCalls.map((c) => c.body.continuation)).toEqual(['sub_cont_page_2', 'sub_cont_page_3']);
      expect(pageErrors).toEqual([]);
    } finally {
      await cleanup();
    }
  });
});
