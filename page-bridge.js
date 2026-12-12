(() => {
  'use strict';

  if (window.__ytrmPageBridgeLoaded) {
    return;
  }
  window.__ytrmPageBridgeLoaded = true;

  const CHANNEL = 'yt-reels-mode-bridge-v1';
  const currentScript = document.currentScript;
  const BRIDGE_TOKEN = currentScript && currentScript.dataset ? currentScript.dataset.ytrmToken || '' : '';

  const state = {
    player: null,
    originalParent: null,
    originalNextSibling: null,
    originalInlineStyle: null,
    wasSynthetic: false,
    syntheticHost: null,
    attachedListeners: new WeakSet(),
    acquirePromise: null,
    latestMountId: 0,
    isPaginating: false,
    savedScrollY: 0,
    initialHref: window.location.href,
    continuation: {
      token: null,
      apiUrl: null,
      routeHref: '',
      exhausted: false,
    },
  };

  function postToContent(payload) {
    window.postMessage(
      {
        channel: CHANNEL,
        direction: 'to-content',
        token: BRIDGE_TOKEN,
        ...payload,
      },
      window.location.origin
    );
  }

  function emitEvent(eventName, detail) {
    postToContent({
      type: 'event',
      eventName,
      detail,
    });
  }

  function isValidPlayer(el) {
    return Boolean(
      el &&
      typeof el.loadVideoById === 'function' &&
      typeof el.playVideo === 'function' &&
      typeof el.pauseVideo === 'function'
    );
  }

  function findExistingWatchPlayer() {
    const selectors = [
      'ytd-watch-flexy #ytd-player #movie_player',
      'ytd-watch-flexy #movie_player',
      '#ytd-player #movie_player',
      '#player-container-inner #movie_player',
      '#player #movie_player',
    ];
    for (const selector of selectors) {
      const candidate = document.querySelector(selector);
      if (isValidPlayer(candidate)) {
        return candidate;
      }
    }
    const allPlayers = document.querySelectorAll('#movie_player');
    for (const candidate of allPlayers) {
      if (candidate.id !== 'inline-preview-player' && isValidPlayer(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  function ensureSyntheticHost() {
    if (state.syntheticHost && state.syntheticHost.isConnected) {
      return state.syntheticHost;
    }
    const existing = document.getElementById('ytrm-synthetic-host');
    if (existing) {
      state.syntheticHost = existing;
      return existing;
    }
    const host = document.createElement('div');
    host.id = 'ytrm-synthetic-host';
    host.style.position = 'fixed';
    host.style.left = '-99999px';
    host.style.top = '-99999px';
    host.style.width = '640px';
    host.style.height = '360px';
    host.style.opacity = '0';
    host.style.pointerEvents = 'none';
    host.style.overflow = 'hidden';
    document.body.appendChild(host);
    state.syntheticHost = host;
    return host;
  }

  async function createSyntheticPlayer(initialVideoId) {
    const host = ensureSyntheticHost();

    // Strategy 1: Use YouTube's registered <ytd-player> custom element when defined.
    if (window.customElements && typeof window.customElements.get === 'function' && window.customElements.get('ytd-player')) {
      try {
        let ytdPlayer = host.querySelector('ytd-player');
        if (!ytdPlayer) {
          ytdPlayer = document.createElement('ytd-player');
          ytdPlayer.style.width = '100%';
          ytdPlayer.style.height = '100%';
          ytdPlayer.style.display = 'block';
          host.appendChild(ytdPlayer);
        }

        if (typeof ytdPlayer.loadVideoByPlayerVars === 'function' && initialVideoId) {
          ytdPlayer.loadVideoByPlayerVars({ videoId: initialVideoId });
        }

        const deadline = Date.now() + 1800;
        while (Date.now() < deadline) {
          const inner = ytdPlayer.querySelector('#movie_player') || (isValidPlayer(ytdPlayer.player_) ? ytdPlayer.player_ : null);
          if (isValidPlayer(inner)) {
            return inner;
          }
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
      } catch (_) {
        // Fall through to yt.player.Application.create
      }
    }

    // Strategy 2: Directly instantiate YouTube's HTML5 player application.
    try {
      const app = window.yt && window.yt.player && window.yt.player.Application;
      if (app && typeof app.create === 'function') {
        const mount = document.createElement('div');
        mount.id = 'ytrm-player-mount';
        mount.style.width = '100%';
        mount.style.height = '100%';
        host.appendChild(mount);

        const webConfigs = window.ytcfg && typeof window.ytcfg.get === 'function'
          ? window.ytcfg.get('WEB_PLAYER_CONTEXT_CONFIGS')
          : null;
        const watchConfig = webConfigs
          ? (webConfigs.WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_WATCH ||
             webConfigs.WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_CHANNEL_TRAILER ||
             Object.values(webConfigs)[0])
          : null;

        const baseConfig = watchConfig ? { ...watchConfig } : {};
        const args = {
          ...(baseConfig.args || {}),
          video_id: initialVideoId || '',
        };
        app.create(mount, { ...baseConfig, args });

        const deadline = Date.now() + 1800;
        while (Date.now() < deadline) {
          const created = mount.querySelector('#movie_player') || document.querySelector('#ytrm-player-mount .html5-video-player');
          if (isValidPlayer(created)) {
            return created;
          }
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
      }
    } catch (_) {
      // Fall through to inline preview fallback
    }

    // Strategy 3: Inline preview player fallback if present and functional.
    const inlinePlayer = document.querySelector('#inline-preview-player');
    if (isValidPlayer(inlinePlayer)) {
      return inlinePlayer;
    }

    return null;
  }

  function attachPlayerListeners(player) {
    if (!player || state.attachedListeners.has(player)) {
      return;
    }
    state.attachedListeners.add(player);

    if (typeof player.addEventListener === 'function') {
      try {
        player.addEventListener('onStateChange', (playerState) => {
          emitEvent('playerStateChange', { state: playerState });
        });
      } catch (_) {
        // Ignore if native player does not expose Polymer/YT listener
      }
    }
  }

  async function acquirePlayer(initialVideoId) {
    if (state.player && state.player.isConnected && isValidPlayer(state.player)) {
      attachPlayerListeners(state.player);
      return state.player;
    }

    if (state.acquirePromise) {
      return state.acquirePromise;
    }

    state.acquirePromise = (async () => {
      let player = findExistingWatchPlayer();
      let wasSynthetic = false;

      if (!player) {
        player = await createSyntheticPlayer(initialVideoId);
        wasSynthetic = true;
      }

      if (!player) {
        throw new Error('Could not locate or initialize YouTube native #movie_player');
      }

      if (!state.originalParent) {
        state.originalParent = player.parentNode;
        state.originalNextSibling = player.nextSibling;
        state.originalInlineStyle = player.getAttribute('style');
        state.wasSynthetic = wasSynthetic;
      }

      state.player = player;
      attachPlayerListeners(player);
      return player;
    })();

    try {
      return await state.acquirePromise;
    } finally {
      state.acquirePromise = null;
    }
  }

  function moveElementToSlot(el, slot) {
    if (!el || !slot) {
      return;
    }
    if (el.parentNode === slot) {
      return;
    }
    if (typeof slot.moveBefore === 'function') {
      try {
        slot.moveBefore(el, null);
        return;
      } catch (_) {
        // Fallback to appendChild
      }
    }
    slot.appendChild(el);
  }

  function syncPlayerSize(player, slot) {
    if (!player || !slot) {
      return;
    }
    player.style.position = 'relative';
    player.style.width = '100%';
    player.style.height = '100%';
    player.style.maxWidth = '100%';
    player.style.maxHeight = '100%';
    player.style.left = '0';
    player.style.top = '0';

    const rect = slot.getBoundingClientRect();
    if (typeof player.setSize === 'function' && rect.width > 0 && rect.height > 0) {
      try {
        player.setSize(Math.round(rect.width), Math.round(rect.height));
      } catch (_) {
        // Ignore setSize errors
      }
    }
    window.dispatchEvent(new Event('resize'));
  }

  function applyAudioSettings(player, { muted, volume }) {
    if (!player) {
      return;
    }
    try {
      if (typeof volume === 'number' && !Number.isNaN(volume) && typeof player.setVolume === 'function') {
        player.setVolume(Math.max(0, Math.min(100, Math.round(volume))));
      }
      if (typeof muted === 'boolean') {
        if (muted && typeof player.mute === 'function') {
          player.mute();
        } else if (!muted && typeof player.unMute === 'function') {
          player.unMute();
        }
      }
    } catch (_) {
      // Ignore player API errors
    }

    const video = player.querySelector('video');
    if (video) {
      if (typeof volume === 'number' && !Number.isNaN(volume)) {
        video.volume = Math.max(0, Math.min(1, volume / 100));
      }
      if (typeof muted === 'boolean') {
        video.muted = muted;
      }
    }
  }

  async function handleMountAndLoad({ slideIndex, videoId, muted, volume }) {
    const mountId = ++state.latestMountId;
    const slot = document.querySelector(`.ytrm-slide[data-index="${CSS.escape(String(slideIndex))}"] .ytrm-player-slot`);
    if (!slot) {
      throw new Error(`Target slide slot not found for index ${slideIndex}`);
    }

    const player = await acquirePlayer(videoId);
    if (mountId !== state.latestMountId) {
      return { mounted: false, stale: true, videoId };
    }

    moveElementToSlot(player, slot);
    syncPlayerSize(player, slot);

    if (videoId) {
      try {
        player.loadVideoById({ videoId, startSeconds: 0 });
      } catch (_) {
        player.loadVideoById(videoId);
      }
    }

    applyAudioSettings(player, { muted, volume });

    try {
      player.playVideo();
    } catch (_) {
      // Browser autoplay policy fallback handled silently
    }

    // Re-sync size and audio shortly after loadVideoById completes stream setup.
    requestAnimationFrame(() => {
      if (mountId !== state.latestMountId) {
        return;
      }
      syncPlayerSize(player, slot);
      applyAudioSettings(player, { muted, volume });
    });

    return { mounted: true, videoId };
  }

  function handleRestorePlayer({ pauseOnRestore = true } = {}) {
    const player = state.player;
    if (!player) {
      return { restored: false };
    }

    try {
      if (pauseOnRestore) {
        if (state.wasSynthetic && typeof player.stopVideo === 'function') {
          player.stopVideo();
        } else if (typeof player.pauseVideo === 'function') {
          player.pauseVideo();
        }
      }
    } catch (_) {
      // Ignore pause errors
    }

    if (state.originalInlineStyle !== null && state.originalInlineStyle !== undefined) {
      player.setAttribute('style', state.originalInlineStyle);
    } else {
      player.removeAttribute('style');
    }

    if (state.originalParent && state.originalParent.isConnected) {
      try {
        if (state.originalNextSibling && state.originalNextSibling.parentNode === state.originalParent) {
          state.originalParent.insertBefore(player, state.originalNextSibling);
        } else {
          state.originalParent.appendChild(player);
        }
      } catch (_) {
        state.originalParent.appendChild(player);
      }
    } else {
      const fallbackContainer = document.querySelector('#ytd-player #container, #player-container-inner');
      if (fallbackContainer) {
        fallbackContainer.appendChild(player);
      } else {
        ensureSyntheticHost().appendChild(player);
      }
    }

    state.player = null;
    state.originalParent = null;
    state.originalNextSibling = null;
    state.originalInlineStyle = null;
    state.wasSynthetic = false;

    window.dispatchEvent(new Event('resize'));
    return { restored: true };
  }

  function handlePlayerCommand({ command, args }) {
    const player = state.player || findExistingWatchPlayer();
    if (!player) {
      return { ok: false, reason: 'no_player' };
    }

    switch (command) {
      case 'togglePlay': {
        const video = player.querySelector('video');
        const playerState = typeof player.getPlayerState === 'function' ? player.getPlayerState() : null;
        const isPlaying = playerState === 1 || (video && !video.paused && !video.ended);
        if (isPlaying) {
          player.pauseVideo();
        } else {
          player.playVideo();
        }
        return { playing: !isPlaying };
      }
      case 'play':
        player.playVideo();
        return { playing: true };
      case 'pause':
        player.pauseVideo();
        return { playing: false };
      case 'setAudio':
        applyAudioSettings(player, args || {});
        return {
          muted: typeof player.isMuted === 'function' ? player.isMuted() : Boolean(args && args.muted),
          volume: typeof player.getVolume === 'function' ? player.getVolume() : (args && args.volume),
        };
      case 'seekBy': {
        const delta = Number(args && args.delta) || 0;
        const current = typeof player.getCurrentTime === 'function' ? player.getCurrentTime() : 0;
        const duration = typeof player.getDuration === 'function' ? player.getDuration() : Infinity;
        const target = Math.max(0, Math.min(duration || Infinity, current + delta));
        if (typeof player.seekTo === 'function') {
          player.seekTo(target, true);
        }
        return { currentTime: target };
      }
      case 'seekTo': {
        const time = Math.max(0, Number(args && args.time) || 0);
        if (typeof player.seekTo === 'function') {
          player.seekTo(time, true);
        }
        return { currentTime: time };
      }
      case 'resize': {
        const slot = document.querySelector(`.ytrm-slide[data-index="${CSS.escape(String(args && args.slideIndex))}"] .ytrm-player-slot`);
        if (slot) {
          syncPlayerSize(player, slot);
        }
        return { resized: Boolean(slot) };
      }
      default:
        return { ok: false, reason: 'unknown_command' };
    }
  }

  function getCookieValue(name) {
    const cookies = document.cookie ? document.cookie.split('; ') : [];
    const prefix = `${name}=`;
    for (const pair of cookies) {
      if (pair.startsWith(prefix)) {
        return decodeURIComponent(pair.slice(prefix.length));
      }
    }
    return '';
  }

  async function sha1Hex(input) {
    const encoded = new TextEncoder().encode(input);
    const digestBuffer = await window.crypto.subtle.digest('SHA-1', encoded);
    return Array.from(new Uint8Array(digestBuffer))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  }

  async function buildSapisidAuthHeader() {
    if (!window.crypto || !window.crypto.subtle) {
      return null;
    }

    const timestamp = Math.floor(Date.now() / 1000);
    const origin = 'https://www.youtube.com';
    const parts = [];

    const sapisid = getCookieValue('SAPISID');
    const sapisid1p = getCookieValue('__Secure-1PAPISID');
    const sapisid3p = getCookieValue('__Secure-3PAPISID');

    if (sapisid) {
      parts.push(`SAPISIDHASH ${timestamp}_${await sha1Hex(`${timestamp} ${sapisid} ${origin}`)}`);
    } else if (sapisid3p) {
      parts.push(`SAPISIDHASH ${timestamp}_${await sha1Hex(`${timestamp} ${sapisid3p} ${origin}`)}`);
    }
    if (sapisid1p) {
      parts.push(`SAPISID1PHASH ${timestamp}_${await sha1Hex(`${timestamp} ${sapisid1p} ${origin}`)}`);
    }
    if (sapisid3p) {
      parts.push(`SAPISID3PHASH ${timestamp}_${await sha1Hex(`${timestamp} ${sapisid3p} ${origin}`)}`);
    }

    return parts.length > 0 ? parts.join(' ') : null;
  }

  function getInnertubeConfig() {
    const ytcfg = window.ytcfg;
    if (!ytcfg || typeof ytcfg.get !== 'function') {
      return null;
    }
    const apiKey = ytcfg.get('INNERTUBE_API_KEY');
    const context = ytcfg.get('INNERTUBE_CONTEXT');
    if (!apiKey || !context) {
      return null;
    }
    return {
      apiKey,
      context,
      clientName: String(ytcfg.get('INNERTUBE_CLIENT_NAME') || '1'),
      clientVersion: String(ytcfg.get('INNERTUBE_CLIENT_VERSION') || ''),
      sessionIndex: String(ytcfg.get('SESSION_INDEX') || '0'),
    };
  }

  async function callInnertube(endpointPath, bodyPayload, { allowUnauthenticated = false } = {}) {
    const authHeader = await buildSapisidAuthHeader();
    const cfg = getInnertubeConfig();
    if (!cfg || (!authHeader && !allowUnauthenticated)) {
      return { ok: false, reason: 'auth_unavailable' };
    }

    const headers = {
      'Content-Type': 'application/json',
      'X-Origin': 'https://www.youtube.com',
      'X-Youtube-Client-Name': cfg.clientName,
      'X-Youtube-Client-Version': cfg.clientVersion,
      'X-Goog-AuthUser': cfg.sessionIndex,
    };
    if (authHeader) {
      headers.Authorization = authHeader;
    }

    const url = `https://www.youtube.com/youtubei/v1/${endpointPath}?key=${encodeURIComponent(cfg.apiKey)}`;
    const response = await fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({
        context: cfg.context,
        ...bodyPayload,
      }),
    });

    if (!response.ok) {
      return { ok: false, reason: `http_${response.status}` };
    }
    const data = await response.json();
    return { ok: true, data };
  }

  function findFeedCardByVideoId(videoId) {
    const links = document.querySelectorAll(`a[href*="/watch?v=${CSS.escape(videoId)}"]`);
    for (const link of links) {
      if (link.closest('#ytrm-overlay')) {
        continue;
      }
      const card = link.closest(
        'ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-compact-video-renderer, yt-lockup-view-model'
      );
      if (card) {
        return card;
      }
    }
    return null;
  }

  function extractFeedbackTokenDirect(node, depth = 0, visited = new Set()) {
    if (!node || typeof node !== 'object' || depth > 5 || visited.has(node)) {
      return null;
    }
    visited.add(node);
    if (node.feedbackEndpoint && typeof node.feedbackEndpoint.feedbackToken === 'string') {
      return node.feedbackEndpoint.feedbackToken;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = extractFeedbackTokenDirect(item, depth + 1, visited);
        if (found) {
          return found;
        }
      }
      return null;
    }
    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') {
        const found = extractFeedbackTokenDirect(val, depth + 1, visited);
        if (found) {
          return found;
        }
      }
    }
    return null;
  }

  function findFeedbackTokenInData(node, depth = 0, visited = new Set(), isNotInterestedContext = false) {
    if (!node || typeof node !== 'object' || depth > 10 || visited.has(node)) {
      return null;
    }
    visited.add(node);

    const iconType = node.icon && node.icon.iconType;
    const textRuns = node.text && Array.isArray(node.text.runs)
      ? node.text.runs.map((r) => r.text).join('')
      : (node.text && node.text.simpleText) || (node.title && node.title.content) || '';
    const nextContext =
      isNotInterestedContext ||
      iconType === 'NOT_INTERESTED' ||
      /not interested/i.test(textRuns);

    if (nextContext) {
      const directToken = extractFeedbackTokenDirect(node);
      if (directToken) {
        return directToken;
      }
    }

    if (Array.isArray(node)) {
      for (const item of node) {
        const found = findFeedbackTokenInData(item, depth + 1, visited, nextContext);
        if (found) {
          return found;
        }
      }
      return null;
    }

    const traverseKeys = new Set([
      'menu',
      'menuRenderer',
      'items',
      'menuServiceItemRenderer',
      'menuNavigationItemRenderer',
      'toggleMenuServiceItemRenderer',
      'listItemViewModel',
      'rendererContext',
      'commandContext',
      'onTap',
      'tapCommand',
      'innertubeCommand',
      'defaultServiceEndpoint',
      'serviceEndpoint',
      'command',
      'content',
      'data',
    ]);

    for (const key of Object.keys(node)) {
      if (traverseKeys.has(key)) {
        const found = findFeedbackTokenInData(node[key], depth + 1, visited, nextContext);
        if (found) {
          return found;
        }
      }
    }
    return null;
  }

  async function clickCardMenuAction(card, labelPattern) {
    if (!card) {
      return false;
    }
    const menuBtn = card.querySelector(
      'ytd-menu-renderer button, ytd-menu-renderer yt-icon-button#button button, button[aria-label*="Action menu"], button[aria-label*="More actions"]'
    );
    if (!menuBtn) {
      return false;
    }

    menuBtn.click();

    const deadline = Date.now() + 700;
    while (Date.now() < deadline) {
      const items = document.querySelectorAll(
        'tp-yt-iron-dropdown ytd-menu-service-item-renderer, tp-yt-iron-dropdown yt-list-item-view-model'
      );
      for (const item of items) {
        if (item.offsetParent === null) {
          continue;
        }
        const label = (item.textContent || '').trim();
        if (labelPattern.test(label)) {
          item.click();
          return true;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 40));
    }

    // Close popup cleanly if no matching action was found.
    document.body.click();
    return false;
  }

  async function handleWatchLater({ videoId, save }) {
    if (!videoId) {
      return { ok: false, error: 'Missing videoId' };
    }

    const action = save
      ? { addedVideoId: videoId, action: 'ACTION_ADD_VIDEO' }
      : { removedVideoId: videoId, action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID' };

    const result = await callInnertube('browse/edit_playlist', {
      playlistId: 'WL',
      actions: [action],
    });

    if (result.ok && result.data && result.data.status === 'STATUS_SUCCEEDED') {
      return { ok: true, saved: Boolean(save) };
    }

    // Fallback to DOM card Watch Later button or action menu if available
    const card = findFeedCardByVideoId(videoId);
    if (card) {
      const hoveredWatchLater = card.querySelector('ytd-thumbnail-overlay-toggle-button-renderer button');
      if (hoveredWatchLater) {
        hoveredWatchLater.click();
        return { ok: true, saved: Boolean(save), via: 'dom-toggle' };
      }
      if (save) {
        const clicked = await clickCardMenuAction(card, /save to watch later/i);
        if (clicked) {
          return { ok: true, saved: true, via: 'dom-menu' };
        }
      }
    }

    return {
      ok: false,
      error: result.reason === 'auth_unavailable' ? 'Sign in to YouTube to use Watch Later' : (result.reason || 'Watch Later request failed'),
    };
  }

  async function handleNotInterested({ videoId }) {
    if (!videoId) {
      return { ok: false, error: 'Missing videoId' };
    }

    const card = findFeedCardByVideoId(videoId);

    // Try direct Innertube feedback endpoint from Polymer card data first (no popup flicker)
    if (card) {
      const polymerData = card.data || (card.__data && card.__data.data) || null;
      const feedbackToken = findFeedbackTokenInData(polymerData);
      if (feedbackToken) {
        const apiRes = await callInnertube('feedback', {
          feedbackTokens: [feedbackToken],
        });
        if (apiRes.ok) {
          card.style.display = 'none';
          return { ok: true, via: 'innertube' };
        }
      }

      const menuClicked = await clickCardMenuAction(card, /not interested/i);
      if (menuClicked) {
        return { ok: true, via: 'dom-menu' };
      }
    }

    return { ok: false, error: 'Could not locate Not Interested action for this item' };
  }

  function extractText(field) {
    if (!field) {
      return '';
    }
    if (typeof field === 'string') {
      return field.trim();
    }
    if (typeof field.simpleText === 'string') {
      return field.simpleText.trim();
    }
    if (typeof field.content === 'string') {
      return field.content.trim();
    }
    if (Array.isArray(field.runs)) {
      return field.runs.map((r) => r.text || '').join('').trim();
    }
    return '';
  }

  function extractChannelFromEndpoint(run) {
    const cmd = run && run.navigationEndpoint && run.navigationEndpoint.commandMetadata && run.navigationEndpoint.commandMetadata.webCommandMetadata;
    return (cmd && cmd.url) || '';
  }

  function extractContinuationDetails(node, depth = 0, visited = new Set()) {
    if (!node || typeof node !== 'object' || depth > 12 || visited.has(node)) {
      return null;
    }
    visited.add(node);

    const cmd = node.continuationEndpoint && node.continuationEndpoint.continuationCommand;
    if (cmd && typeof cmd.token === 'string' && cmd.token) {
      const webMeta = node.continuationEndpoint.commandMetadata && node.continuationEndpoint.commandMetadata.webCommandMetadata;
      return {
        token: cmd.token,
        apiUrl: (webMeta && webMeta.apiUrl) || null,
      };
    }

    if (Array.isArray(node)) {
      // Search tail items first since continuationItemRenderer usually sits at the end of contents
      for (let i = node.length - 1; i >= 0; i--) {
        const found = extractContinuationDetails(node[i], depth + 1, visited);
        if (found) {
          return found;
        }
      }
      return null;
    }

    const skipKeys = new Set([
      'trackingParams',
      'loggingDirectives',
      'thumbnail',
      'accessibility',
      'playerResponse',
      'responseContext',
      'frameworkUpdates',
      'topbar',
      'header',
      'microformat',
    ]);

    for (const [key, val] of Object.entries(node)) {
      if (skipKeys.has(key) || !val || typeof val !== 'object') {
        continue;
      }
      const found = extractContinuationDetails(val, depth + 1, visited);
      if (found) {
        return found;
      }
    }
    return null;
  }

  function parseClassicVideoRenderer(renderer) {
    if (!renderer || typeof renderer.videoId !== 'string') {
      return null;
    }
    if (renderer.navigationEndpoint && renderer.navigationEndpoint.reelWatchEndpoint) {
      return null;
    }
    const navUrl = renderer.navigationEndpoint &&
      renderer.navigationEndpoint.commandMetadata &&
      renderer.navigationEndpoint.commandMetadata.webCommandMetadata &&
      renderer.navigationEndpoint.commandMetadata.webCommandMetadata.url;
    if (navUrl && navUrl.includes('/shorts/')) {
      return null;
    }

    const ownerRun =
      (renderer.ownerText && renderer.ownerText.runs && renderer.ownerText.runs[0]) ||
      (renderer.shortBylineText && renderer.shortBylineText.runs && renderer.shortBylineText.runs[0]) ||
      (renderer.longBylineText && renderer.longBylineText.runs && renderer.longBylineText.runs[0]) ||
      null;

    return {
      videoId: renderer.videoId,
      title: extractText(renderer.title) || 'YouTube Video',
      channelName: (ownerRun && ownerRun.text) || extractText(renderer.ownerText) || extractText(renderer.shortBylineText) || 'YouTube Channel',
      channelUrl: extractChannelFromEndpoint(ownerRun),
      views: extractText(renderer.shortViewCountText) || extractText(renderer.viewCountText),
      publishedTime: extractText(renderer.publishedTimeText),
    };
  }

  function parseLockupViewModel(lockup) {
    if (!lockup) {
      return null;
    }
    const tapCmd =
      lockup.rendererContext &&
      lockup.rendererContext.commandContext &&
      lockup.rendererContext.commandContext.onTap &&
      lockup.rendererContext.commandContext.onTap.innertubeCommand;

    const watchId = tapCmd && tapCmd.watchEndpoint && tapCmd.watchEndpoint.videoId;
    const videoId =
      (typeof lockup.contentId === 'string' && /^[a-zA-Z0-9_-]{10,12}$/.test(lockup.contentId) ? lockup.contentId : null) ||
      (typeof watchId === 'string' && /^[a-zA-Z0-9_-]{10,12}$/.test(watchId) ? watchId : null);

    if (!videoId) {
      return null;
    }
    if (tapCmd && tapCmd.reelWatchEndpoint) {
      return null;
    }
    const webUrl = tapCmd && tapCmd.commandMetadata && tapCmd.commandMetadata.webCommandMetadata && tapCmd.commandMetadata.webCommandMetadata.url;
    if (webUrl && webUrl.includes('/shorts/')) {
      return null;
    }
    if (lockup.contentType && lockup.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO' && !watchId) {
      return null;
    }

    const meta = lockup.metadata && lockup.metadata.lockupMetadataViewModel;
    const title = extractText(meta && meta.title) || 'YouTube Video';
    const rows =
      (meta &&
        meta.metadata &&
        meta.metadata.contentMetadataViewModel &&
        meta.metadata.contentMetadataViewModel.metadataRows) ||
      [];

    let channelName = 'YouTube Channel';
    let channelUrl = '';
    let views = '';
    let publishedTime = '';

    if (rows[0] && Array.isArray(rows[0].metadataParts) && rows[0].metadataParts[0]) {
      const part0 = rows[0].metadataParts[0];
      channelName = (part0.text && part0.text.content) || channelName;
      const browseUrl =
        part0.text &&
        part0.text.commandRuns &&
        part0.text.commandRuns[0] &&
        part0.text.commandRuns[0].onTap &&
        part0.text.commandRuns[0].onTap.innertubeCommand &&
        part0.text.commandRuns[0].onTap.innertubeCommand.commandMetadata &&
        part0.text.commandRuns[0].onTap.innertubeCommand.commandMetadata.webCommandMetadata &&
        part0.text.commandRuns[0].onTap.innertubeCommand.commandMetadata.webCommandMetadata.url;
      if (browseUrl) {
        channelUrl = browseUrl;
      }
    }

    const metaTexts = [];
    for (let i = 1; i < rows.length; i++) {
      const parts = rows[i] && rows[i].metadataParts;
      if (!Array.isArray(parts)) {
        continue;
      }
      for (const p of parts) {
        const txt = p && p.text && p.text.content ? p.text.content.trim() : '';
        if (txt && txt !== '•') {
          metaTexts.push(txt);
        }
      }
    }
    for (const t of metaTexts) {
      if (!views && /view|watching/i.test(t)) {
        views = t;
      } else if (!publishedTime && /ago|streamed|premiered|live/i.test(t)) {
        publishedTime = t;
      }
    }
    if (!views && metaTexts[0]) {
      views = metaTexts[0];
    }
    if (!publishedTime && metaTexts[1]) {
      publishedTime = metaTexts[1];
    }

    return {
      videoId,
      title,
      channelName,
      channelUrl,
      views,
      publishedTime,
    };
  }

  function parseInnertubeContinuationResponse(data) {
    const items = [];
    const seen = new Set();
    let nextToken = null;
    let nextApiUrl = null;
    const visited = new Set();

    function walk(node, depth = 0) {
      if (!node || typeof node !== 'object' || depth > 16 || visited.has(node)) {
        return;
      }
      visited.add(node);

      if (Array.isArray(node)) {
        for (const el of node) {
          walk(el, depth + 1);
        }
        return;
      }

      if (node.adSlotRenderer || node.reelItemRenderer || node.shortsLockupViewModel) {
        return;
      }

      const classic = node.videoRenderer || node.gridVideoRenderer || node.compactVideoRenderer;
      if (classic) {
        const parsed = parseClassicVideoRenderer(classic);
        if (parsed && !seen.has(parsed.videoId)) {
          seen.add(parsed.videoId);
          items.push(parsed);
        }
      }

      if (node.lockupViewModel) {
        const parsed = parseLockupViewModel(node.lockupViewModel);
        if (parsed && !seen.has(parsed.videoId)) {
          seen.add(parsed.videoId);
          items.push(parsed);
        }
      }

      if (node.continuationItemRenderer) {
        const det = extractContinuationDetails(node.continuationItemRenderer);
        if (det && det.token) {
          nextToken = det.token;
          nextApiUrl = det.apiUrl || nextApiUrl;
        }
      }

      for (const val of Object.values(node)) {
        if (val && typeof val === 'object') {
          walk(val, depth + 1);
        }
      }
    }

    walk(data);
    return { items, nextToken, nextApiUrl };
  }

  function handleResetPagination() {
    state.continuation = {
      token: null,
      apiUrl: null,
      routeHref: window.location.href,
      exhausted: false,
    };
    return { reset: true };
  }

  function getPolymerData(el) {
    if (!el) {
      return null;
    }
    return el.data || (el.__data && el.__data.data) || (el.inst && el.inst.data) || null;
  }

  function findContinuationTokenInDom(activeContainer, continuationEl) {
    const candidates = [
      getPolymerData(continuationEl),
      getPolymerData(activeContainer.querySelector('ytd-rich-grid-renderer, ytd-section-list-renderer, ytd-item-section-renderer, ytd-watch-next-secondary-results-renderer')),
      getPolymerData(activeContainer),
      getPolymerData(document.querySelector('ytd-app')),
    ];
    if (window.location.href === state.initialHref && window.ytInitialData) {
      candidates.push(window.ytInitialData);
    }

    for (const data of candidates) {
      if (!data) {
        continue;
      }
      const found = extractContinuationDetails(data);
      if (found && found.token) {
        return found;
      }
    }
    return null;
  }

  async function handleTriggerPagination() {
    if (state.continuation.routeHref !== window.location.href) {
      handleResetPagination();
    }

    const activeContainer =
      document.querySelector('ytd-browse[page-subtype="home"]:not([hidden])') ||
      document.querySelector('ytd-browse[page-subtype="subscriptions"]:not([hidden])') ||
      document.querySelector('ytd-browse[page-subtype="channels"]:not([hidden])') ||
      document.querySelector('#secondary');

    if (!activeContainer) {
      return { triggered: false };
    }

    const continuation = activeContainer.querySelector(
      'ytd-continuation-item-renderer, yt-continuation-item-renderer'
    );

    if (!state.continuation.token && !state.continuation.exhausted) {
      const found = findContinuationTokenInDom(activeContainer, continuation);
      if (found && found.token) {
        state.continuation.token = found.token;
        state.continuation.apiUrl = found.apiUrl;
      }
    }

    if (state.continuation.token && !state.continuation.exhausted) {
      const apiPath =
        (state.continuation.apiUrl && state.continuation.apiUrl.includes('/next')) ||
        window.location.pathname === '/watch'
          ? 'next'
          : 'browse';

      const apiRes = await callInnertube(
        apiPath,
        { continuation: state.continuation.token },
        { allowUnauthenticated: true }
      );
      if (apiRes.ok && apiRes.data) {
        const { items, nextToken, nextApiUrl } = parseInnertubeContinuationResponse(apiRes.data);
        state.continuation.token = nextToken || null;
        state.continuation.apiUrl = nextApiUrl || state.continuation.apiUrl;
        state.continuation.exhausted = !nextToken;
        if (items.length > 0 || nextToken) {
          return {
            triggered: true,
            via: 'innertube',
            items,
            hasMore: Boolean(nextToken),
          };
        }
      }
    }

    if (!continuation) {
      return { triggered: false, reason: 'no_continuation' };
    }

    try {
      if (typeof continuation.onLoadMore_ === 'function') {
        continuation.onLoadMore_();
      } else if (typeof continuation.loadMore_ === 'function') {
        continuation.loadMore_();
      } else if (typeof continuation.triggerLoad === 'function') {
        continuation.triggerLoad();
      }
      continuation.dispatchEvent(new CustomEvent('yt-load-more-items', { bubbles: true, composed: true }));
      continuation.dispatchEvent(new CustomEvent('iron-viewport-entered', { bubbles: true, composed: true }));
    } catch (_) {
      // Fallback to scroll trigger below
    }

    if (!state.isPaginating) {
      state.savedScrollY = window.scrollY;
    }
    state.isPaginating = true;

    try {
      continuation.scrollIntoView({ behavior: 'instant', block: 'center' });
    } catch (_) {
      window.scrollTo(0, document.documentElement.scrollHeight);
    }
    window.dispatchEvent(new Event('scroll'));

    // Restore background scroll shortly after IntersectionObserver ticks
    setTimeout(() => {
      window.scrollTo(0, state.savedScrollY);
      state.isPaginating = false;
    }, 550);

    return { triggered: true, via: 'dom' };
  }

  window.addEventListener('message', async (event) => {
    if (event.source !== window) {
      return;
    }
    const msg = event.data;
    if (!msg || msg.channel !== CHANNEL || msg.direction !== 'to-page') {
      return;
    }
    if (BRIDGE_TOKEN && msg.token !== BRIDGE_TOKEN) {
      return;
    }

    const { id, action, payload } = msg;
    try {
      let result;
      switch (action) {
        case 'mountAndLoad':
          result = await handleMountAndLoad(payload || {});
          break;
        case 'restorePlayer':
          result = handleRestorePlayer(payload || {});
          break;
        case 'playerCommand':
          result = handlePlayerCommand(payload || {});
          break;
        case 'watchLater':
          result = await handleWatchLater(payload || {});
          break;
        case 'notInterested':
          result = await handleNotInterested(payload || {});
          break;
        case 'resetPagination':
          result = handleResetPagination();
          break;
        case 'triggerPagination':
          result = await handleTriggerPagination();
          break;
        default:
          throw new Error(`Unsupported bridge action: ${action}`);
      }
      postToContent({ type: 'response', id, ok: true, result });
    } catch (err) {
      postToContent({
        type: 'response',
        id,
        ok: false,
        error: err && err.message ? err.message : String(err),
      });
    }
  });

  emitEvent('bridgeReady', { ok: true });
})();
