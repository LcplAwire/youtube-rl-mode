(() => {
  'use strict';

  if (window.__ytrmContentInitialized) {
    return;
  }
  window.__ytrmContentInitialized = true;

  const CHANNEL = 'yt-reels-mode-bridge-v1';
  const STORAGE_KEY = 'ytrm_settings';
  const DEFAULT_SETTINGS = {
    autoAdvance: true,
    muted: false,
    volume: 100,
  };

  const bridgeToken = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const pendingRequests = new Map();
  let nextRequestId = 1;
  let bridgeInjected = false;
  let bridgeReadyPromise = null;

  const state = {
    isOpen: false,
    feedContext: null,
    settings: { ...DEFAULT_SETTINGS },
    videos: [],
    seenVideoIds: new Set(),
    savedWatchLater: new Set(),
    activeIndex: -1,
    endedHandledIndex: -1,
    suppressVolumeSyncUntil: 0,
    lastPaginationTriggerAt: 0,
    isFetchingMore: false,
    paginationExhausted: false,
    paginationRetryTimer: null,
    savedDocOverflow: '',
    overlayEl: null,
    scrollerEl: null,
    counterEl: null,
    toastEl: null,
    toastTimer: null,
    toggleBtnEl: null,
    intersectionObserver: null,
    feedMutationObserver: null,
    rafId: null,
    trackedVideoEl: null,
    videoListenersCleanup: null,
    keydownHandler: null,
    resizeHandler: null,
    routeCheckTimer: null,
  };

  /* -------------------------------------------------------------------------- */
  /* Trusted-Types-Safe DOM & SVG Helpers                                       */
  /* -------------------------------------------------------------------------- */

  function createEl(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null) {
        continue;
      }
      if (key === 'className') {
        node.className = value;
      } else if (key === 'textContent') {
        node.textContent = value;
      } else if (key === 'dataset' && typeof value === 'object') {
        for (const [dKey, dVal] of Object.entries(value)) {
          node.dataset[dKey] = String(dVal);
        }
      } else {
        node.setAttribute(key, String(value));
      }
    }
    for (const child of children) {
      if (child === null || child === undefined) {
        continue;
      }
      if (typeof child === 'string') {
        node.appendChild(document.createTextNode(child));
      } else {
        node.appendChild(child);
      }
    }
    return node;
  }

  function createSvg(viewBox, width, height, shapes, extraClass = '') {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', viewBox);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    if (extraClass) {
      svg.setAttribute('class', extraClass);
    }
    for (const shape of shapes) {
      const el = document.createElementNS(svgNS, shape.tag || 'path');
      for (const [k, v] of Object.entries(shape)) {
        if (k !== 'tag') {
          el.setAttribute(k, String(v));
        }
      }
      svg.appendChild(el);
    }
    return svg;
  }

  const ICONS = {
    reels: () =>
      createSvg(
        '0 0 24 24',
        18,
        18,
        [
          {
            d: 'M17 3H7a4 4 0 0 0-4 4v10a4 4 0 0 0 4 4h10a4 4 0 0 0 4-4V7a4 4 0 0 0-4-4Zm-6.5 12.2V8.8l5.5 3.2-5.5 3.2Z',
          },
        ],
        'ytrm-toggle-icon'
      ),
    play: () =>
      createSvg('0 0 24 24', 18, 18, [
        { d: 'M8 5.14v14l11-7-11-7Z' },
      ]),
    pause: () =>
      createSvg('0 0 24 24', 18, 18, [
        { d: 'M6 5h4v14H6V5Zm8 0h4v14h-4V5Z' },
      ]),
    plus: () =>
      createSvg('0 0 24 24', 22, 22, [
        { d: 'M19 11h-6V5h-2v6H5v2h6v6h2v-6h6v-2Z' },
      ]),
    check: () =>
      createSvg('0 0 24 24', 22, 22, [
        { d: 'M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17Z' },
      ]),
    notInterested: () =>
      createSvg('0 0 24 24', 22, 22, [
        {
          d: 'M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm0 18a8 8 0 0 1-6.32-12.9l11.22 11.22A7.94 7.94 0 0 1 12 20Zm6.32-3.1L7.1 5.68A8 8 0 0 1 18.32 16.9Z',
        },
      ]),
    autoAdvance: () =>
      createSvg('0 0 24 24', 22, 22, [
        {
          d: 'M12 5V2L7 6l5 4V7a5 5 0 1 1-4.9 6H5.08A7 7 0 1 0 12 5Z',
        },
      ]),
    volumeOn: () =>
      createSvg('0 0 24 24', 22, 22, [
        {
          d: 'M3 9v6h4l5 5V4L7 9H3Zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02ZM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77Z',
        },
      ]),
    volumeOff: () =>
      createSvg('0 0 24 24', 22, 22, [
        {
          d: 'M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63Zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71ZM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3ZM12 4 9.91 6.09 12 8.18V4Z',
        },
      ]),
    chevronUp: () =>
      createSvg('0 0 24 24', 18, 18, [
        { d: 'M7.41 15.41 12 10.83l4.59 4.58L18 14l-6-6-6 6 1.41 1.41Z' },
      ]),
    chevronDown: () =>
      createSvg('0 0 24 24', 18, 18, [
        { d: 'M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41Z' },
      ]),
    close: () =>
      createSvg('0 0 24 24', 16, 16, [
        {
          d: 'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12 19 6.41Z',
        },
      ]),
    external: () =>
      createSvg('0 0 24 24', 14, 14, [
        {
          d: 'M14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7Zm5 16H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7h-2v7Z',
        },
      ]),
  };

  /* -------------------------------------------------------------------------- */
  /* Settings Persistence (chrome.storage.local)                                */
  /* -------------------------------------------------------------------------- */

  async function loadSettings() {
    try {
      const stored = await chrome.storage.local.get(STORAGE_KEY);
      if (stored && stored[STORAGE_KEY]) {
        state.settings = {
          ...DEFAULT_SETTINGS,
          ...stored[STORAGE_KEY],
        };
      }
    } catch (_) {
      state.settings = { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings() {
    try {
      chrome.storage.local.set({ [STORAGE_KEY]: { ...state.settings } });
    } catch (_) {
      // Ignore storage write failure in restricted contexts
    }
  }

  /* -------------------------------------------------------------------------- */
  /* Page Bridge Communication (MAIN World)                                     */
  /* -------------------------------------------------------------------------- */

  function ensureBridge() {
    if (bridgeReadyPromise) {
      return bridgeReadyPromise;
    }

    bridgeReadyPromise = new Promise((resolve, reject) => {
      if (bridgeInjected) {
        resolve();
        return;
      }

      const script = document.createElement('script');
      script.src = chrome.runtime.getURL('page-bridge.js');
      script.dataset.ytrmToken = bridgeToken;
      script.async = false;

      const timeout = setTimeout(() => {
        resolve();
      }, 1500);

      script.addEventListener('load', () => {
        bridgeInjected = true;
        clearTimeout(timeout);
        resolve();
      });

      script.addEventListener('error', () => {
        clearTimeout(timeout);
        reject(new Error('Failed to load page-bridge.js'));
      });

      (document.head || document.documentElement).appendChild(script);
    });

    return bridgeReadyPromise;
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) {
      return;
    }
    const msg = event.data;
    if (!msg || msg.channel !== CHANNEL || msg.direction !== 'to-content') {
      return;
    }
    if (msg.token && msg.token !== bridgeToken) {
      return;
    }

    if (msg.type === 'response' && msg.id !== undefined) {
      const pending = pendingRequests.get(msg.id);
      if (pending) {
        pendingRequests.delete(msg.id);
        clearTimeout(pending.timer);
        if (msg.ok) {
          pending.resolve(msg.result);
        } else {
          pending.reject(new Error(msg.error || 'Bridge error'));
        }
      }
      return;
    }

    if (msg.type === 'event' && msg.eventName === 'playerStateChange') {
      if (state.isOpen && msg.detail && msg.detail.state === 0) {
        handleVideoEnded();
      }
    }
  });

  async function bridgeRequest(action, payload = {}, timeoutMs = 6000) {
    await ensureBridge();
    const id = nextRequestId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRequests.delete(id);
        reject(new Error(`Bridge timeout for action: ${action}`));
      }, timeoutMs);

      pendingRequests.set(id, { resolve, reject, timer });

      window.postMessage(
        {
          channel: CHANNEL,
          direction: 'to-page',
          token: bridgeToken,
          id,
          action,
          payload,
        },
        window.location.origin
      );
    });
  }

  /* -------------------------------------------------------------------------- */
  /* Route Detection & Toggle Button                                            */
  /* -------------------------------------------------------------------------- */

  function detectFeedContext() {
    const path = window.location.pathname;

    if (path === '/' || path === '') {
      const container = document.querySelector('ytd-browse[page-subtype="home"]:not([hidden])');
      if (container) {
        return { type: 'home', label: 'Home Feed', container };
      }
    }

    if (path.startsWith('/feed/subscriptions')) {
      const container = document.querySelector('ytd-browse[page-subtype="subscriptions"]:not([hidden])');
      if (container) {
        return { type: 'subscriptions', label: 'Subscriptions', container };
      }
    }

    if (/^\/(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)\/videos\/?$/.test(path)) {
      const container = document.querySelector('ytd-browse[page-subtype="channels"]:not([hidden])');
      if (container) {
        return { type: 'channel', label: 'Channel Videos', container };
      }
    }

    if (path === '/watch') {
      const container = document.querySelector('#secondary');
      if (container) {
        return { type: 'watch', label: 'Up Next', container };
      }
    }

    return null;
  }

  function ensureToggleButton() {
    if (state.toggleBtnEl && state.toggleBtnEl.isConnected) {
      return state.toggleBtnEl;
    }

    const btn = createEl(
      'button',
      {
        id: 'ytrm-toggle-btn',
        type: 'button',
        className: 'ytrm-hidden',
        title: 'Launch Reels Mode',
      },
      [
        ICONS.reels(),
        createEl('span', { textContent: 'Reels Mode' }),
      ]
    );

    btn.addEventListener('click', () => {
      if (state.isOpen) {
        exitReelsMode();
      } else {
        openReelsMode();
      }
    });

    document.body.appendChild(btn);
    state.toggleBtnEl = btn;
    return btn;
  }

  function updateToggleVisibility() {
    const btn = ensureToggleButton();
    const ctx = detectFeedContext();
    state.feedContext = ctx;

    if (ctx && !state.isOpen) {
      btn.classList.remove('ytrm-hidden');
    } else {
      btn.classList.add('ytrm-hidden');
    }
  }

  function scheduleRouteRefresh() {
    clearTimeout(state.routeCheckTimer);
    updateToggleVisibility();
    // Polymer often stamps ytd-browse / #secondary slightly after yt-navigate-finish
    state.routeCheckTimer = setTimeout(() => {
      updateToggleVisibility();
    }, 350);
  }

  /* -------------------------------------------------------------------------- */
  /* Feed DOM Scraper                                                           */
  /* -------------------------------------------------------------------------- */

  function extractVideoIdFromUrl(href) {
    if (!href || href.includes('/shorts/')) {
      return null;
    }
    try {
      const url = new URL(href, window.location.origin);
      if (url.pathname === '/watch') {
        const v = url.searchParams.get('v');
        if (v && /^[a-zA-Z0-9_-]{10,12}$/.test(v)) {
          return v;
        }
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  function isAdOrShortCard(card) {
    if (!card || card.hasAttribute('hidden') || card.closest('[hidden]') || card.style.display === 'none') {
      return true;
    }
    if (
      card.matches(
        'ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-promoted-sparkles-web-renderer, ytd-reel-item-renderer'
      )
    ) {
      return true;
    }
    if (
      card.querySelector(
        'ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-promoted-sparkles-web-renderer, ad-badge-view-model, [overlay-style="SHORTS"], a[href*="/shorts/"]'
      )
    ) {
      return true;
    }
    return false;
  }

  function getFirstNonEmptyText(root, selectors) {
    for (const sel of selectors) {
      const el = root.querySelector(sel);
      if (el) {
        const txt = (el.textContent || '').trim();
        if (txt) {
          return txt;
        }
      }
    }
    return '';
  }

  function scrapeCardMetadata(card) {
    if (isAdOrShortCard(card)) {
      return null;
    }

    const watchLinks = card.querySelectorAll('a[href*="/watch?v="]');
    let videoId = null;
    let primaryLink = null;
    for (const link of watchLinks) {
      const candidateId = extractVideoIdFromUrl(link.getAttribute('href'));
      if (candidateId) {
        videoId = candidateId;
        primaryLink = link;
        break;
      }
    }

    if (!videoId) {
      return null;
    }

    let title = getFirstNonEmptyText(card, [
      '#video-title',
      'a#video-title-link',
      'a.yt-lockup-metadata-view-model__title',
      '.yt-lockup-metadata-view-model__title span',
      '.yt-lockup-metadata-view-model-wiz__title span',
      'h3 a[href*="/watch?v="]',
      'h3',
    ]);
    if (!title && primaryLink) {
      title = (primaryLink.getAttribute('title') || primaryLink.getAttribute('aria-label') || primaryLink.textContent || '').trim();
    }
    if (!title) {
      title = 'YouTube Video';
    }

    const channelLinkEl = card.querySelector(
      'ytd-channel-name a, #channel-name a, .yt-content-metadata-view-model__metadata-row a, .yt-content-metadata-view-model-wiz__metadata-row a, a[href^="/@"], a[href^="/channel/"], a[href^="/c/"], a[href^="/user/"]'
    );
    const channelName =
      getFirstNonEmptyText(card, [
        'ytd-channel-name #text',
        'ytd-channel-name a',
        '#channel-name #text',
        '.yt-content-metadata-view-model__metadata-row a',
        '.yt-content-metadata-view-model-wiz__metadata-row a',
        '.yt-content-metadata-view-model__metadata-row:first-child .yt-content-metadata-view-model__metadata-text',
      ]) ||
      (channelLinkEl ? (channelLinkEl.textContent || '').trim() : '') ||
      'YouTube Channel';

    const channelUrl = channelLinkEl ? channelLinkEl.getAttribute('href') || '' : '';

    const avatarImg = card.querySelector(
      '#avatar-link img, #channel-thumbnail img, yt-decorated-avatar-view-model img, yt-avatar-shape img, .yt-spec-avatar-shape__image, #avatar img'
    );
    const avatarUrl =
      avatarImg && avatarImg.getAttribute('src') && avatarImg.getAttribute('src').startsWith('http')
        ? avatarImg.getAttribute('src')
        : '';

    const metaSpans = card.querySelectorAll(
      '#metadata-line span, .inline-metadata-item, .yt-content-metadata-view-model__metadata-text, .yt-content-metadata-view-model-wiz__metadata-text'
    );
    const metaTexts = [];
    for (const span of metaSpans) {
      const t = (span.textContent || '').trim();
      if (t && t !== '•' && t !== channelName && !metaTexts.includes(t)) {
        metaTexts.push(t);
      }
    }

    let views = '';
    let publishedTime = '';
    for (const text of metaTexts) {
      if (!views && /view|watching/i.test(text)) {
        views = text;
      } else if (!publishedTime && /ago|streamed|premiered|live/i.test(text)) {
        publishedTime = text;
      }
    }
    if (!views && metaTexts.length > 0 && metaTexts[0] !== channelName) {
      views = metaTexts[0];
    }
    if (!publishedTime && metaTexts.length > 1) {
      publishedTime = metaTexts[1];
    }

    return {
      videoId,
      title,
      channelName,
      channelUrl,
      avatarUrl,
      views,
      publishedTime,
      thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`,
      fallbackThumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    };
  }

  function scrapeNewVideos(container) {
    if (!container) {
      return [];
    }

    const cardSelector =
      'ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-compact-video-renderer, yt-lockup-view-model';
    const cards = container.querySelectorAll(cardSelector);
    const added = [];

    for (const card of cards) {
      if (
        card.matches('yt-lockup-view-model') &&
        card.parentElement &&
        card.parentElement.closest('ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-compact-video-renderer')
      ) {
        continue;
      }

      const item = scrapeCardMetadata(card);
      if (!item || state.seenVideoIds.has(item.videoId)) {
        continue;
      }
      state.seenVideoIds.add(item.videoId);
      state.videos.push(item);
      added.push(item);
    }

    return added;
  }

  /* -------------------------------------------------------------------------- */
  /* UI Builders & Controls                                                     */
  /* -------------------------------------------------------------------------- */

  function formatTimecode(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) {
      return '0:00';
    }
    const total = Math.floor(seconds);
    const hours = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const secStr = String(secs).padStart(2, '0');
    if (hours > 0) {
      return `${hours}:${String(mins).padStart(2, '0')}:${secStr}`;
    }
    return `${mins}:${secStr}`;
  }

  function showToast(message) {
    if (!state.toastEl) {
      return;
    }
    state.toastEl.textContent = message;
    state.toastEl.classList.add('ytrm-toast-visible');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      if (state.toastEl) {
        state.toastEl.classList.remove('ytrm-toast-visible');
      }
    }, 2200);
  }

  function updateCounter() {
    if (!state.counterEl) {
      return;
    }
    const total = state.videos.length;
    const current = total === 0 ? 0 : Math.max(1, state.activeIndex + 1);
    state.counterEl.textContent = `${current} / ${total}`;
  }

  function syncAllRailButtons() {
    if (!state.scrollerEl) {
      return;
    }
    const autoButtons = state.scrollerEl.querySelectorAll('.ytrm-auto-btn');
    for (const btn of autoButtons) {
      btn.classList.toggle('ytrm-active', state.settings.autoAdvance);
      const label = btn.parentElement && btn.parentElement.querySelector('.ytrm-rail-label');
      if (label) {
        label.textContent = state.settings.autoAdvance ? 'Auto: ON' : 'Auto: OFF';
      }
    }

    const muteButtons = state.scrollerEl.querySelectorAll('.ytrm-mute-btn');
    for (const btn of muteButtons) {
      btn.classList.toggle('ytrm-active', state.settings.muted);
      while (btn.firstChild) {
        btn.removeChild(btn.firstChild);
      }
      btn.appendChild(state.settings.muted ? ICONS.volumeOff() : ICONS.volumeOn());
      const label = btn.parentElement && btn.parentElement.querySelector('.ytrm-rail-label');
      if (label) {
        label.textContent = state.settings.muted ? 'Muted' : 'Sound';
      }
    }
  }

  function setSlidePlayButtonState(slideEl, isPlaying) {
    if (!slideEl) {
      return;
    }
    const playBtn = slideEl.querySelector('.ytrm-play-btn');
    if (!playBtn) {
      return;
    }
    const nextState = isPlaying ? '1' : '0';
    if (playBtn.dataset.playing === nextState) {
      return;
    }
    playBtn.dataset.playing = nextState;
    while (playBtn.firstChild) {
      playBtn.removeChild(playBtn.firstChild);
    }
    playBtn.appendChild(isPlaying ? ICONS.pause() : ICONS.play());
    playBtn.setAttribute('aria-label', isPlaying ? 'Pause' : 'Play');
  }

  function buildSlideElement(video, index) {
    const posterImg = createEl('img', {
      className: 'ytrm-poster',
      alt: video.title,
      loading: 'lazy',
      decoding: 'async',
      dataset: {
        primarySrc: video.thumbnailUrl,
        fallbackSrc: video.fallbackThumbnailUrl,
      },
    });
    if (index <= 5) {
      posterImg.src = video.thumbnailUrl;
    }

    const swapToFallback = () => {
      if (!posterImg.getAttribute('src') || posterImg.dataset.fallbackApplied) {
        return;
      }
      posterImg.dataset.fallbackApplied = '1';
      posterImg.src = video.fallbackThumbnailUrl;
    };

    posterImg.addEventListener('error', swapToFallback);
    posterImg.addEventListener('load', () => {
      if (!posterImg.getAttribute('src')) {
        return;
      }
      if (posterImg.naturalWidth > 0 && posterImg.naturalWidth <= 120) {
        swapToFallback();
      }
    });

    const playerSlot = createEl('div', { className: 'ytrm-player-slot' });
    const stage = createEl('div', { className: 'ytrm-stage' }, [posterImg, playerSlot]);

    // Custom Scrubber & Timecode Bar
    const playBtn = createEl(
      'button',
      {
        className: 'ytrm-play-btn',
        type: 'button',
        'aria-label': 'Play or Pause',
      },
      [ICONS.play()]
    );
    playBtn.addEventListener('click', () => {
      bridgeRequest('playerCommand', { command: 'togglePlay' }).catch(() => {});
    });

    const bufferedBar = createEl('div', { className: 'ytrm-scrubber-buffered' });
    const fillBar = createEl('div', { className: 'ytrm-scrubber-fill' });
    const rail = createEl('div', { className: 'ytrm-scrubber-rail' }, [bufferedBar, fillBar]);
    const thumb = createEl('div', { className: 'ytrm-scrubber-thumb' });
    const track = createEl('div', { className: 'ytrm-scrubber-track' }, [rail, thumb]);
    const timecode = createEl('span', { className: 'ytrm-timecode', textContent: '0:00 / 0:00' });

    let isDragging = false;
    const seekFromPointer = (clientX) => {
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) {
        return;
      }
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const activeVideo = getActiveVideoElement();
      const duration = activeVideo && Number.isFinite(activeVideo.duration) ? activeVideo.duration : 0;
      const pct = `${(ratio * 100).toFixed(2)}%`;
      fillBar.style.width = pct;
      thumb.style.left = pct;
      if (duration > 0) {
        const targetTime = ratio * duration;
        timecode.textContent = `${formatTimecode(targetTime)} / ${formatTimecode(duration)}`;
        bridgeRequest('playerCommand', { command: 'seekTo', args: { time: targetTime } }).catch(() => {});
      }
    };

    track.addEventListener('pointerdown', (e) => {
      isDragging = true;
      track.classList.add('ytrm-dragging');
      track.setPointerCapture(e.pointerId);
      seekFromPointer(e.clientX);
    });
    track.addEventListener('pointermove', (e) => {
      if (!isDragging) {
        return;
      }
      seekFromPointer(e.clientX);
    });
    const endDrag = (e) => {
      if (!isDragging) {
        return;
      }
      isDragging = false;
      track.classList.remove('ytrm-dragging');
      try {
        track.releasePointerCapture(e.pointerId);
      } catch (_) {
        // Ignore if not captured
      }
    };
    track.addEventListener('pointerup', endDrag);
    track.addEventListener('pointercancel', endDrag);

    const scrubberBar = createEl('div', { className: 'ytrm-scrubber-bar' }, [
      playBtn,
      track,
      timecode,
    ]);

    // Metadata Footer
    const channelNode = video.channelUrl
      ? createEl('a', {
          className: 'ytrm-channel-link',
          href: video.channelUrl,
          textContent: video.channelName,
        })
      : createEl('span', {
          className: 'ytrm-channel-link',
          textContent: video.channelName,
        });

    if (video.channelUrl) {
      channelNode.addEventListener('click', async (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        await exitReelsMode();
        window.location.assign(channelNode.href);
      });
    }

    const sublineChildren = [channelNode];
    if (video.views) {
      sublineChildren.push(createEl('span', { textContent: '•' }));
      sublineChildren.push(createEl('span', { textContent: video.views }));
    }
    if (video.publishedTime) {
      sublineChildren.push(createEl('span', { textContent: '•' }));
      sublineChildren.push(createEl('span', { textContent: video.publishedTime }));
    }

    const metaText = createEl('div', { className: 'ytrm-meta-text' }, [
      createEl('h2', { className: 'ytrm-title', textContent: video.title }),
      createEl('div', { className: 'ytrm-subline' }, sublineChildren),
    ]);

    const watchLink = createEl(
      'a',
      {
        className: 'ytrm-watch-link',
        href: `/watch?v=${encodeURIComponent(video.videoId)}`,
      },
      [createEl('span', { textContent: 'Open Watch Page' }), ICONS.external()]
    );
    watchLink.addEventListener('click', async (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      await exitReelsMode();
      window.location.assign(watchLink.href);
    });

    const metaRow = createEl('div', { className: 'ytrm-meta' }, [
      createEl('div', { className: 'ytrm-meta-left' }, [metaText]),
      watchLink,
    ]);

    const theaterCol = createEl('div', { className: 'ytrm-theater-col' }, [
      stage,
      scrubberBar,
      metaRow,
    ]);

    // Quick Action Rail
    const isSaved = state.savedWatchLater.has(video.videoId);
    const wlBtn = createEl(
      'button',
      {
        className: `ytrm-rail-btn ytrm-wl-btn${isSaved ? ' ytrm-saved' : ''}`,
        type: 'button',
        title: 'Save to Watch Later',
      },
      [isSaved ? ICONS.check() : ICONS.plus()]
    );
    const wlLabel = createEl('span', {
      className: 'ytrm-rail-label',
      textContent: isSaved ? 'Saved' : 'Watch Later',
    });
    wlBtn.addEventListener('click', async () => {
      const wantSave = !state.savedWatchLater.has(video.videoId);
      wlBtn.disabled = true;
      try {
        const res = await bridgeRequest('watchLater', {
          videoId: video.videoId,
          save: wantSave,
        });
        if (res && res.ok) {
          if (wantSave) {
            state.savedWatchLater.add(video.videoId);
          } else {
            state.savedWatchLater.delete(video.videoId);
          }
          while (wlBtn.firstChild) {
            wlBtn.removeChild(wlBtn.firstChild);
          }
          wlBtn.appendChild(wantSave ? ICONS.check() : ICONS.plus());
          wlBtn.classList.toggle('ytrm-saved', wantSave);
          wlLabel.textContent = wantSave ? 'Saved' : 'Watch Later';
          showToast(wantSave ? 'Saved to Watch Later' : 'Removed from Watch Later');
        } else {
          showToast((res && res.error) || 'Unable to update Watch Later');
        }
      } catch (err) {
        showToast(err.message || 'Watch Later action failed');
      } finally {
        wlBtn.disabled = false;
      }
    });

    const niBtn = createEl(
      'button',
      {
        className: 'ytrm-rail-btn ytrm-danger ytrm-ni-btn',
        type: 'button',
        title: 'Not Interested',
      },
      [ICONS.notInterested()]
    );
    niBtn.addEventListener('click', () => {
      handleNotInterestedClick(video.videoId, slideEl);
    });

    const autoBtn = createEl(
      'button',
      {
        className: `ytrm-rail-btn ytrm-auto-btn${state.settings.autoAdvance ? ' ytrm-active' : ''}`,
        type: 'button',
        title: 'Toggle Auto-Advance',
      },
      [ICONS.autoAdvance()]
    );
    const autoLabel = createEl('span', {
      className: 'ytrm-rail-label',
      textContent: state.settings.autoAdvance ? 'Auto: ON' : 'Auto: OFF',
    });
    autoBtn.addEventListener('click', () => {
      toggleAutoAdvance();
    });

    const muteBtn = createEl(
      'button',
      {
        className: `ytrm-rail-btn ytrm-mute-btn${state.settings.muted ? ' ytrm-active' : ''}`,
        type: 'button',
        title: 'Mute / Unmute (M)',
      },
      [state.settings.muted ? ICONS.volumeOff() : ICONS.volumeOn()]
    );
    const muteLabel = createEl('span', {
      className: 'ytrm-rail-label',
      textContent: state.settings.muted ? 'Muted' : 'Sound',
    });
    muteBtn.addEventListener('click', () => {
      toggleMute();
    });

    const prevBtn = createEl(
      'button',
      {
        className: 'ytrm-nav-btn',
        type: 'button',
        title: 'Previous Video (K / Up)',
        'aria-label': 'Previous Video',
      },
      [ICONS.chevronUp()]
    );
    prevBtn.addEventListener('click', () => navigateRelative(-1));

    const nextBtn = createEl(
      'button',
      {
        className: 'ytrm-nav-btn',
        type: 'button',
        title: 'Next Video (J / Down)',
        'aria-label': 'Next Video',
      },
      [ICONS.chevronDown()]
    );
    nextBtn.addEventListener('click', () => navigateRelative(1));

    const actionRail = createEl('div', { className: 'ytrm-action-rail' }, [
      createEl('div', { className: 'ytrm-rail-item' }, [wlBtn, wlLabel]),
      createEl('div', { className: 'ytrm-rail-item' }, [niBtn, createEl('span', { className: 'ytrm-rail-label', textContent: 'Not Int.' })]),
      createEl('div', { className: 'ytrm-rail-item' }, [autoBtn, autoLabel]),
      createEl('div', { className: 'ytrm-rail-item' }, [muteBtn, muteLabel]),
      createEl('div', { className: 'ytrm-nav-pair' }, [prevBtn, nextBtn]),
    ]);

    const slideBody = createEl('div', { className: 'ytrm-slide-body' }, [
      theaterCol,
      actionRail,
    ]);

    const slideEl = createEl(
      'section',
      {
        className: 'ytrm-slide',
        dataset: {
          videoId: video.videoId,
          index: String(index),
        },
      },
      [slideBody]
    );

    return slideEl;
  }

  /* -------------------------------------------------------------------------- */
  /* Playback, Scrubber Sync & Audio Persistence                                */
  /* -------------------------------------------------------------------------- */

  function getActiveVideoElement() {
    if (!state.overlayEl) {
      return null;
    }
    return state.overlayEl.querySelector('#movie_player video') || state.overlayEl.querySelector('video');
  }

  function updateActiveScrubber() {
    if (!state.isOpen || state.activeIndex < 0 || !state.scrollerEl) {
      return;
    }
    const slideEl = state.scrollerEl.querySelector(`.ytrm-slide[data-index="${state.activeIndex}"]`);
    if (!slideEl) {
      return;
    }

    const video = getActiveVideoElement();
    if (!video) {
      return;
    }

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const current = Number.isFinite(video.currentTime) ? video.currentTime : 0;

    const track = slideEl.querySelector('.ytrm-scrubber-track');
    const isDragging = track && track.classList.contains('ytrm-dragging');

    if (!isDragging) {
      const ratio = duration > 0 ? Math.max(0, Math.min(1, current / duration)) : 0;
      const pct = `${(ratio * 100).toFixed(2)}%`;

      const fillBar = slideEl.querySelector('.ytrm-scrubber-fill');
      const thumb = slideEl.querySelector('.ytrm-scrubber-thumb');
      const timecode = slideEl.querySelector('.ytrm-timecode');

      if (fillBar) {
        fillBar.style.width = pct;
      }
      if (thumb) {
        thumb.style.left = pct;
      }
      if (timecode) {
        timecode.textContent = `${formatTimecode(current)} / ${formatTimecode(duration)}`;
      }
    }

    const bufferedBar = slideEl.querySelector('.ytrm-scrubber-buffered');
    if (bufferedBar && duration > 0 && video.buffered && video.buffered.length > 0) {
      const bufEnd = video.buffered.end(video.buffered.length - 1);
      const bufPct = `${(Math.max(0, Math.min(1, bufEnd / duration)) * 100).toFixed(2)}%`;
      bufferedBar.style.width = bufPct;
    }

    setSlidePlayButtonState(slideEl, !video.paused && !video.ended);
  }

  function startScrubberLoop() {
    cancelAnimationFrame(state.rafId);
    const tick = () => {
      if (!state.isOpen) {
        return;
      }
      bindActiveVideoEvents();
      updateActiveScrubber();
      state.rafId = requestAnimationFrame(tick);
    };
    state.rafId = requestAnimationFrame(tick);
  }

  function bindActiveVideoEvents() {
    const video = getActiveVideoElement();
    if (!video || video === state.trackedVideoEl) {
      return;
    }

    if (state.videoListenersCleanup) {
      state.videoListenersCleanup();
      state.videoListenersCleanup = null;
    }

    const onEnded = () => {
      handleVideoEnded();
    };

    const onVolumeChange = () => {
      if (Date.now() < state.suppressVolumeSyncUntil) {
        return;
      }
      const nextMuted = Boolean(video.muted);
      const nextVolume = Math.round((video.volume ?? 1) * 100);
      if (nextMuted !== state.settings.muted || nextVolume !== state.settings.volume) {
        state.settings.muted = nextMuted;
        state.settings.volume = nextVolume;
        saveSettings();
        syncAllRailButtons();
      }
    };

    const onLoadedMetadata = () => {
      state.suppressVolumeSyncUntil = Date.now() + 350;
      bridgeRequest('playerCommand', {
        command: 'setAudio',
        args: {
          muted: state.settings.muted,
          volume: state.settings.volume,
        },
      }).catch(() => {});
      updateActiveScrubber();
    };

    const onTimeUpdate = () => updateActiveScrubber();

    video.addEventListener('ended', onEnded);
    video.addEventListener('volumechange', onVolumeChange);
    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('timeupdate', onTimeUpdate);

    state.trackedVideoEl = video;
    state.videoListenersCleanup = () => {
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('volumechange', onVolumeChange);
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('timeupdate', onTimeUpdate);
      state.trackedVideoEl = null;
    };
  }

  function handleVideoEnded() {
    if (!state.isOpen || state.activeIndex < 0) {
      return;
    }
    if (state.endedHandledIndex === state.activeIndex) {
      return;
    }
    state.endedHandledIndex = state.activeIndex;

    if (state.settings.autoAdvance) {
      navigateRelative(1);
    }
  }

  function toggleAutoAdvance() {
    state.settings.autoAdvance = !state.settings.autoAdvance;
    saveSettings();
    syncAllRailButtons();
    showToast(state.settings.autoAdvance ? 'Auto-Advance: ON' : 'Auto-Advance: OFF');
  }

  function toggleMute() {
    state.settings.muted = !state.settings.muted;
    saveSettings();
    syncAllRailButtons();
    state.suppressVolumeSyncUntil = Date.now() + 300;
    bridgeRequest('playerCommand', {
      command: 'setAudio',
      args: {
        muted: state.settings.muted,
        volume: state.settings.volume,
      },
    }).catch(() => {});
    showToast(state.settings.muted ? 'Muted' : 'Unmuted');
  }

  /* -------------------------------------------------------------------------- */
  /* Slide Activation, Pagination & Removal                                     */
  /* -------------------------------------------------------------------------- */

  function navigateToIndex(targetIndex) {
    if (!state.scrollerEl || targetIndex < 0 || targetIndex >= state.videos.length) {
      return;
    }
    const targetSlide = state.scrollerEl.querySelector(`.ytrm-slide[data-index="${targetIndex}"]`);
    if (targetSlide) {
      targetSlide.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function navigateRelative(delta) {
    if (!state.scrollerEl) {
      return;
    }
    const nextIndex = Math.max(0, Math.min(state.videos.length - 1, state.activeIndex + delta));
    if (nextIndex !== state.activeIndex) {
      navigateToIndex(nextIndex);
    } else if (delta > 0 && state.scrollerEl) {
      state.scrollerEl.scrollBy({ top: window.innerHeight, behavior: 'smooth' });
    }
  }

  function updateSlideMediaWindow(activeIndex) {
    if (!state.scrollerEl) {
      return;
    }
    const slides = state.scrollerEl.querySelectorAll('.ytrm-slide');
    for (const slideEl of slides) {
      const idx = Number(slideEl.dataset.index);
      const poster = slideEl.querySelector('.ytrm-poster');
      if (!poster || Number.isNaN(idx)) {
        continue;
      }

      const delta = idx - activeIndex;
      const shouldKeepLoaded = delta >= -4 && delta <= 5;
      if (shouldKeepLoaded) {
        const desiredSrc = poster.dataset.fallbackApplied
          ? poster.dataset.fallbackSrc
          : poster.dataset.primarySrc;
        if (desiredSrc && poster.getAttribute('src') !== desiredSrc) {
          poster.loading = delta >= 0 ? 'eager' : 'lazy';
          poster.setAttribute('src', desiredSrc);
          if (delta > 0 && typeof poster.decode === 'function') {
            poster.decode().catch(() => {});
          }
        }
      } else if (poster.hasAttribute('src')) {
        poster.removeAttribute('src');
      }
    }
  }

  function ingestBridgePaginationItems(items) {
    if (!Array.isArray(items) || items.length === 0) {
      return 0;
    }
    const added = [];
    for (const raw of items) {
      if (!raw || !raw.videoId || state.seenVideoIds.has(raw.videoId)) {
        continue;
      }
      state.seenVideoIds.add(raw.videoId);
      const normalized = {
        videoId: raw.videoId,
        title: raw.title || 'YouTube Video',
        channelName: raw.channelName || 'YouTube Channel',
        channelUrl: raw.channelUrl || '',
        avatarUrl: '',
        views: raw.views || '',
        publishedTime: raw.publishedTime || '',
        thumbnailUrl: `https://i.ytimg.com/vi/${raw.videoId}/maxresdefault.jpg`,
        fallbackThumbnailUrl: `https://i.ytimg.com/vi/${raw.videoId}/hqdefault.jpg`,
      };
      state.videos.push(normalized);
      added.push(normalized);
    }
    if (added.length > 0) {
      appendVideosToScroller(added);
    }
    return added.length;
  }

  function schedulePaginationRetry(delayMs = 950) {
    clearTimeout(state.paginationRetryTimer);
    if (!state.isOpen || state.paginationExhausted) {
      return;
    }
    state.paginationRetryTimer = setTimeout(() => {
      state.paginationRetryTimer = null;
      if (state.isOpen && state.activeIndex >= state.videos.length - 5) {
        maybePaginate(state.activeIndex);
      }
    }, delayMs);
  }

  async function maybePaginate(activeIndex) {
    if (!state.isOpen || state.paginationExhausted) {
      return;
    }
    if (activeIndex < state.videos.length - 5) {
      return;
    }
    if (state.isFetchingMore) {
      schedulePaginationRetry(600);
      return;
    }
    const now = Date.now();
    const elapsed = now - state.lastPaginationTriggerAt;
    if (elapsed < 900) {
      schedulePaginationRetry(950 - elapsed);
      return;
    }
    clearTimeout(state.paginationRetryTimer);
    state.paginationRetryTimer = null;
    state.lastPaginationTriggerAt = now;
    state.isFetchingMore = true;

    try {
      const res = await bridgeRequest('triggerPagination');
      if (res && res.via === 'innertube') {
        if (res.hasMore === false) {
          state.paginationExhausted = true;
        }
        if (Array.isArray(res.items) && res.items.length > 0) {
          const addedCount = ingestBridgePaginationItems(res.items);
          if (state.activeIndex >= 0) {
            updateSlideMediaWindow(state.activeIndex);
          }
          if (addedCount === 0 && res.hasMore) {
            schedulePaginationRetry(250);
          }
        } else if (res.hasMore) {
          schedulePaginationRetry(250);
        }
      }
    } catch (_) {
      // Ignore transient pagination failure
    } finally {
      state.isFetchingMore = false;
    }
  }

  async function activateSlide(index) {
    if (!state.isOpen || index < 0 || index >= state.videos.length) {
      return;
    }
    if (state.activeIndex === index) {
      return;
    }

    state.activeIndex = index;
    state.endedHandledIndex = -1;
    updateCounter();
    updateSlideMediaWindow(index);

    const video = state.videos[index];
    state.suppressVolumeSyncUntil = Date.now() + 700;

    try {
      await bridgeRequest('mountAndLoad', {
        slideIndex: index,
        videoId: video.videoId,
        muted: state.settings.muted,
        volume: state.settings.volume,
      });
      bindActiveVideoEvents();
    } catch (err) {
      showToast('Unable to initialize YouTube player');
    }

    // Trigger pagination when within 5 slides of the end
    maybePaginate(index);
  }

  function setupSlideObserver() {
    if (state.intersectionObserver) {
      state.intersectionObserver.disconnect();
    }
    state.intersectionObserver = new IntersectionObserver(
      (entries) => {
        if (!state.isOpen) {
          return;
        }
        let bestEntry = null;
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.7) {
            if (!bestEntry || entry.intersectionRatio > bestEntry.intersectionRatio) {
              bestEntry = entry;
            }
          }
        }
        if (bestEntry) {
          const idx = Number(bestEntry.target.dataset.index);
          if (!Number.isNaN(idx)) {
            activateSlide(idx);
          }
        }
      },
      {
        root: state.scrollerEl,
        threshold: [0.7],
      }
    );

    const slides = state.scrollerEl.querySelectorAll('.ytrm-slide');
    for (const slide of slides) {
      state.intersectionObserver.observe(slide);
    }
  }

  function appendVideosToScroller(newVideos) {
    if (!state.scrollerEl || newVideos.length === 0) {
      return;
    }
    const emptyNotice = state.scrollerEl.querySelector('.ytrm-empty');
    if (emptyNotice && emptyNotice.parentNode) {
      emptyNotice.parentNode.removeChild(emptyNotice);
    }

    const startIndex = state.videos.length - newVideos.length;
    const fragment = document.createDocumentFragment();

    newVideos.forEach((video, offset) => {
      const slideEl = buildSlideElement(video, startIndex + offset);
      fragment.appendChild(slideEl);
      if (state.intersectionObserver) {
        state.intersectionObserver.observe(slideEl);
      }
    });

    state.scrollerEl.appendChild(fragment);
    updateCounter();

    if (state.activeIndex === -1 && state.videos.length > 0) {
      activateSlide(0);
    }
  }

  function setupFeedMutationObserver() {
    if (state.feedMutationObserver) {
      state.feedMutationObserver.disconnect();
    }
    if (!state.feedContext || !state.feedContext.container) {
      return;
    }

    let pendingFrame = false;
    state.feedMutationObserver = new MutationObserver(() => {
      if (!state.isOpen || pendingFrame) {
        return;
      }
      pendingFrame = true;
      requestAnimationFrame(() => {
        pendingFrame = false;
        if (!state.isOpen || !state.feedContext) {
          return;
        }
        const newlyScraped = scrapeNewVideos(state.feedContext.container);
        if (newlyScraped.length > 0) {
          appendVideosToScroller(newlyScraped);
        }
      });
    });

    state.feedMutationObserver.observe(state.feedContext.container, {
      childList: true,
      subtree: true,
    });
  }

  async function handleNotInterestedClick(videoId, slideEl) {
    // Trigger native menu/Innertube feedback in background
    bridgeRequest('notInterested', { videoId }).catch(() => {});
    showToast('Marked Not Interested');

    const removedIndex = state.videos.findIndex((v) => v.videoId === videoId);
    if (removedIndex === -1) {
      return;
    }

    const wasActive = removedIndex === state.activeIndex;
    if (wasActive) {
      // Detach player back safely before removing slide DOM
      await bridgeRequest('restorePlayer', { pauseOnRestore: true }).catch(() => {});
    }

    slideEl.classList.add('ytrm-slide-removing');

    setTimeout(() => {
      if (!state.isOpen || !state.scrollerEl) {
        return;
      }
      if (slideEl.parentNode) {
        slideEl.parentNode.removeChild(slideEl);
      }

      state.videos.splice(removedIndex, 1);

      const remainingSlides = state.scrollerEl.querySelectorAll('.ytrm-slide');
      remainingSlides.forEach((el, idx) => {
        el.dataset.index = String(idx);
      });

      if (state.videos.length === 0) {
        exitReelsMode();
        return;
      }

      const nextActive = Math.min(removedIndex, state.videos.length - 1);
      state.activeIndex = -1;
      updateCounter();

      const targetSlide = state.scrollerEl.querySelector(`.ytrm-slide[data-index="${nextActive}"]`);
      if (targetSlide) {
        targetSlide.scrollIntoView({ behavior: 'auto', block: 'start' });
        activateSlide(nextActive);
      }
    }, 260);
  }

  /* -------------------------------------------------------------------------- */
  /* Keyboard Shortcuts (Active Only While Overlay Is Open)                     */
  /* -------------------------------------------------------------------------- */

  function attachOverlayListeners() {
    state.keydownHandler = (e) => {
      if (!state.isOpen) {
        return;
      }
      const target = e.target;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      switch (e.code) {
        case 'ArrowDown':
        case 'KeyJ':
          e.preventDefault();
          e.stopPropagation();
          navigateRelative(1);
          break;
        case 'ArrowUp':
        case 'KeyK':
          e.preventDefault();
          e.stopPropagation();
          navigateRelative(-1);
          break;
        case 'Space':
          e.preventDefault();
          e.stopPropagation();
          bridgeRequest('playerCommand', { command: 'togglePlay' }).catch(() => {});
          break;
        case 'KeyM':
          e.preventDefault();
          e.stopPropagation();
          toggleMute();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          e.stopPropagation();
          bridgeRequest('playerCommand', { command: 'seekBy', args: { delta: -5 } }).catch(() => {});
          break;
        case 'ArrowRight':
          e.preventDefault();
          e.stopPropagation();
          bridgeRequest('playerCommand', { command: 'seekBy', args: { delta: 5 } }).catch(() => {});
          break;
        case 'Escape':
          e.preventDefault();
          e.stopPropagation();
          exitReelsMode();
          break;
        default:
          break;
      }
    };

    state.resizeHandler = () => {
      if (state.isOpen && state.activeIndex >= 0) {
        bridgeRequest('playerCommand', {
          command: 'resize',
          args: { slideIndex: state.activeIndex },
        }).catch(() => {});
      }
    };

    window.addEventListener('keydown', state.keydownHandler, true);
    window.addEventListener('resize', state.resizeHandler);
  }

  function detachOverlayListeners() {
    if (state.keydownHandler) {
      window.removeEventListener('keydown', state.keydownHandler, true);
      state.keydownHandler = null;
    }
    if (state.resizeHandler) {
      window.removeEventListener('resize', state.resizeHandler);
      state.resizeHandler = null;
    }
  }

  /* -------------------------------------------------------------------------- */
  /* Open & Exit Reels Mode                                                     */
  /* -------------------------------------------------------------------------- */

  async function openReelsMode() {
    if (state.isOpen) {
      return;
    }

    const ctx = detectFeedContext();
    if (!ctx) {
      return;
    }

    state.feedContext = ctx;
    state.videos = [];
    state.seenVideoIds.clear();
    state.activeIndex = -1;
    state.endedHandledIndex = -1;
    state.isFetchingMore = false;
    state.paginationExhausted = false;
    clearTimeout(state.paginationRetryTimer);
    state.paginationRetryTimer = null;
    state.lastPaginationTriggerAt = 0;

    await loadSettings();
    await ensureBridge();
    bridgeRequest('resetPagination').catch(() => {});

    scrapeNewVideos(ctx.container);

    state.isOpen = true;
    state.savedDocOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    updateToggleVisibility();

    const counterPill = createEl('div', {
      className: 'ytrm-counter-pill',
      textContent: '0 / 0',
    });

    const closeBtn = createEl(
      'button',
      {
        id: 'ytrm-close-btn',
        type: 'button',
        title: 'Exit Reels Mode (Esc)',
      },
      [ICONS.close(), createEl('span', { textContent: 'Exit (Esc)' })]
    );
    closeBtn.addEventListener('click', () => exitReelsMode());

    const topbar = createEl('header', { id: 'ytrm-topbar' }, [
      createEl('div', { className: 'ytrm-topbar-left' }, [
        createEl('span', { className: 'ytrm-brand-dot' }),
        createEl('span', { className: 'ytrm-brand-title', textContent: 'Reels Mode' }),
        createEl('span', { className: 'ytrm-feed-badge', textContent: ctx.label }),
      ]),
      createEl('div', { className: 'ytrm-topbar-right' }, [counterPill, closeBtn]),
    ]);

    const scroller = createEl('main', { id: 'ytrm-scroller' });
    const toast = createEl('div', { id: 'ytrm-toast', role: 'status', 'aria-live': 'polite' });
    const overlay = createEl('div', { id: 'ytrm-overlay' }, [topbar, scroller, toast]);

    state.overlayEl = overlay;
    state.scrollerEl = scroller;
    state.counterEl = counterPill;
    state.toastEl = toast;

    if (state.videos.length === 0) {
      scroller.appendChild(
        createEl('div', { className: 'ytrm-empty' }, [
          createEl('div', { className: 'ytrm-empty-title', textContent: 'No standard videos found in this feed' }),
          createEl('div', {
            className: 'ytrm-empty-desc',
            textContent: 'Scroll the YouTube feed or switch to Home, Subscriptions, Channel Videos, or a Watch page to load videos.',
          }),
        ])
      );
    } else {
      const fragment = document.createDocumentFragment();
      state.videos.forEach((video, idx) => {
        fragment.appendChild(buildSlideElement(video, idx));
      });
      scroller.appendChild(fragment);
    }

    document.body.appendChild(overlay);
    updateCounter();
    attachOverlayListeners();
    setupSlideObserver();
    setupFeedMutationObserver();
    startScrubberLoop();

    if (state.videos.length > 0) {
      activateSlide(0);
    }
  }

  async function exitReelsMode() {
    if (!state.isOpen) {
      return;
    }

    state.isOpen = false;
    cancelAnimationFrame(state.rafId);
    state.rafId = null;

    if (state.videoListenersCleanup) {
      state.videoListenersCleanup();
      state.videoListenersCleanup = null;
    }

    if (state.intersectionObserver) {
      state.intersectionObserver.disconnect();
      state.intersectionObserver = null;
    }

    if (state.feedMutationObserver) {
      state.feedMutationObserver.disconnect();
      state.feedMutationObserver = null;
    }

    detachOverlayListeners();

    try {
      await bridgeRequest('restorePlayer', { pauseOnRestore: true });
    } catch (_) {
      // Continue cleanup even if player was absent
    }

    document.documentElement.style.overflow = state.savedDocOverflow || '';

    if (state.overlayEl && state.overlayEl.parentNode) {
      state.overlayEl.parentNode.removeChild(state.overlayEl);
    }

    state.overlayEl = null;
    state.scrollerEl = null;
    state.counterEl = null;
    state.toastEl = null;
    state.activeIndex = -1;
    state.endedHandledIndex = -1;
    clearTimeout(state.toastTimer);
    clearTimeout(state.paginationRetryTimer);
    state.paginationRetryTimer = null;

    updateToggleVisibility();
  }

  /* -------------------------------------------------------------------------- */
  /* SPA Navigation Hooks                                                       */
  /* -------------------------------------------------------------------------- */

  function onYouTubeNavigate() {
    if (state.isOpen) {
      exitReelsMode();
    }
    scheduleRouteRefresh();
  }

  window.addEventListener('yt-navigate-finish', onYouTubeNavigate);
  window.addEventListener('yt-page-data-updated', scheduleRouteRefresh);
  window.addEventListener('popstate', onYouTubeNavigate);

  // Initial mount
  loadSettings().then(() => {
    scheduleRouteRefresh();
  });
})();
