const PNG_1X1_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function mockClientMain() {
  document.cookie = 'SAPISID=test_sapisid_cookie_value; path=/';

  window.__mockApiState = {
    loadedVideos: [],
    paginationTriggeredCount: 0,
  };

  window.ytcfg = {
    get(key) {
      const map = {
        INNERTUBE_API_KEY: 'mock_api_key_123',
        INNERTUBE_CLIENT_NAME: '1',
        INNERTUBE_CLIENT_VERSION: '2.20261211.00.00',
        SESSION_INDEX: '0',
        INNERTUBE_CONTEXT: { client: { clientName: 'WEB', clientVersion: '2.20261211.00.00' } },
        WEB_PLAYER_CONTEXT_CONFIGS: {
          WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_WATCH: { args: {} },
        },
      };
      return map[key];
    },
  };

  function createSilentWavUrl(durationSeconds = 2) {
    const sampleRate = 8000;
    const numSamples = sampleRate * durationSeconds;
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);
    const writeStr = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples * 2, true);
    const blob = new Blob([buffer], { type: 'audio/wav' });
    return URL.createObjectURL(blob);
  }

  const mediaUrl = createSilentWavUrl(2);

  function buildNativePlayerElement() {
    const player = document.createElement('div');
    player.id = 'movie_player';
    player.className = 'html5-video-player';

    const video = document.createElement('video');
    video.className = 'html5-main-video';
    video.src = mediaUrl;
    video.playsInline = true;
    player.appendChild(video);

    const stateListeners = new Set();
    let currentState = -1;

    const emitState = (next) => {
      currentState = next;
      for (const cb of stateListeners) {
        try { cb(next); } catch (_) {}
      }
    };

    video.addEventListener('play', () => emitState(1));
    video.addEventListener('pause', () => {
      if (!video.ended) emitState(2);
    });
    video.addEventListener('ended', () => emitState(0));

    player.loadVideoById = (arg) => {
      const videoId = typeof arg === 'string' ? arg : (arg && arg.videoId) || '';
      window.__mockApiState.loadedVideos.push(videoId);
      video.src = mediaUrl;
      video.currentTime = 0;
      video.play().catch(() => {});
    };
    player.playVideo = () => video.play().catch(() => {});
    player.pauseVideo = () => video.pause();
    player.stopVideo = () => {
      video.pause();
      video.currentTime = 0;
    };
    player.mute = () => { video.muted = true; };
    player.unMute = () => { video.muted = false; };
    player.isMuted = () => video.muted;
    player.setVolume = (v) => { video.volume = Math.max(0, Math.min(1, v / 100)); };
    player.getVolume = () => Math.round(video.volume * 100);
    player.seekTo = (t) => { video.currentTime = Math.max(0, Math.min(video.duration || 2, t)); };
    player.getCurrentTime = () => video.currentTime;
    player.getDuration = () => video.duration || 2;
    player.getPlayerState = () => currentState;
    player.setSize = (w, h) => {
      player.dataset.lastSize = w + 'x' + h;
    };
    player.addEventListener = (type, fn) => {
      if (type === 'onStateChange') {
        stateListeners.add(fn);
      } else {
        HTMLElement.prototype.addEventListener.call(player, type, fn);
      }
    };

    return player;
  }

  window.yt = {
    player: {
      Application: {
        create(mount) {
          const p = buildNativePlayerElement();
          mount.appendChild(p);
          return p;
        },
      },
    },
  };

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'textContent') node.textContent = v;
      else if (k === 'className') node.className = v;
      else node.setAttribute(k, v);
    }
    for (const c of children) {
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  }

  function makeClassicCard({ videoId, title, channel, channelUrl, views, time, feedbackToken }) {
    const card = el('ytd-rich-item-renderer');
    card.data = {
      menu: {
        menuRenderer: {
          items: [
            {
              menuServiceItemRenderer: {
                icon: { iconType: 'NOT_INTERESTED' },
                text: { simpleText: 'Not interested' },
                serviceEndpoint: { feedbackEndpoint: { feedbackToken: feedbackToken || 'fb_' + videoId } },
              },
            },
          ],
        },
      },
    };
    const thumb = el('a', { href: '/watch?v=' + videoId });
    const titleLink = el('a', { id: 'video-title-link', href: '/watch?v=' + videoId, textContent: title });
    const chLink = el('a', { href: channelUrl, textContent: channel });
    const chName = el('ytd-channel-name', {}, [el('div', { id: 'text' }, [chLink])]);
    const avatar = el('div', { id: 'avatar-link' }, [
      el('img', { src: 'https://i.ytimg.com/vi/' + videoId + '/maxresdefault.jpg' }),
    ]);
    const metaLine = el('div', { id: 'metadata-line' }, [
      el('span', { textContent: views }),
      el('span', { textContent: time }),
    ]);
    card.appendChild(thumb);
    card.appendChild(titleLink);
    card.appendChild(avatar);
    card.appendChild(chName);
    card.appendChild(metaLine);
    return card;
  }

  function makeModernLockupCard({ videoId, title, channel, channelUrl, views, time }) {
    const wrapper = el('ytd-rich-item-renderer');
    wrapper.data = {
      menu: {
        menuRenderer: {
          items: [
            {
              menuServiceItemRenderer: {
                icon: { iconType: 'NOT_INTERESTED' },
                serviceEndpoint: { feedbackEndpoint: { feedbackToken: 'fb_' + videoId } },
              },
            },
          ],
        },
      },
    };
    const lockup = el('yt-lockup-view-model');
    const link = el('a', { className: 'yt-lockup-metadata-view-model__title', href: '/watch?v=' + videoId }, [
      el('span', { textContent: title }),
    ]);
    const avatar = el('yt-decorated-avatar-view-model', {}, [
      el('img', { className: 'yt-spec-avatar-shape__image', src: 'https://i.ytimg.com/vi/' + videoId + '/maxresdefault.jpg' }),
    ]);
    const row1 = el('div', { className: 'yt-content-metadata-view-model__metadata-row' }, [
      el('a', { href: channelUrl, textContent: channel }),
    ]);
    const row2 = el('div', { className: 'yt-content-metadata-view-model__metadata-row' }, [
      el('span', { className: 'yt-content-metadata-view-model__metadata-text', textContent: views }),
      el('span', { className: 'yt-content-metadata-view-model__metadata-text', textContent: '•' }),
      el('span', { className: 'yt-content-metadata-view-model__metadata-text', textContent: time }),
    ]);
    lockup.appendChild(link);
    lockup.appendChild(avatar);
    lockup.appendChild(row1);
    lockup.appendChild(row2);
    wrapper.appendChild(lockup);
    return wrapper;
  }

  function makeShortCard(shortId) {
    return el('ytd-rich-item-renderer', {}, [
      el('a', { href: '/shorts/' + shortId, textContent: 'Short Video' }),
    ]);
  }

  function makeAdCard() {
    return el('ytd-ad-slot-renderer', {}, [
      el('a', { href: '/watch?v=adVideo12345', textContent: 'Sponsored Ad' }),
    ]);
  }

  function makeCompactWatchCard({ videoId, title, channel, views, time }) {
    return el('ytd-compact-video-renderer', {}, [
      el('a', { href: '/watch?v=' + videoId }, [
        el('span', { id: 'video-title', textContent: title }),
      ]),
      el('ytd-channel-name', {}, [el('div', { id: 'text', textContent: channel })]),
      el('div', { id: 'metadata-line' }, [
        el('span', { textContent: views }),
        el('span', { textContent: time }),
      ]),
    ]);
  }

  const root = document.getElementById('mock-root');

  function renderRoute(pathnameAndQuery) {
    while (root.firstChild) root.removeChild(root.firstChild);
    const url = new URL(pathnameAndQuery, window.location.origin);
    const path = url.pathname;

    if (path === '/' || path === '') {
      const browse = el('ytd-browse', { 'page-subtype': 'home' });
      const grid = el('div', { id: 'contents' }, [
        makeClassicCard({
          videoId: 'vidHome00001',
          title: 'Home Classic Video 1',
          channel: 'Classic Channel',
          channelUrl: '/@classic',
          views: '120K views',
          time: '2 days ago',
        }),
        makeModernLockupCard({
          videoId: 'fallbackVid1',
          title: 'Modern Lockup Video 2',
          channel: 'Modern Creator',
          channelUrl: '/@modern',
          views: '45K views',
          time: '5 hours ago',
        }),
        makeShortCard('shortSkip01'),
        makeAdCard(),
        makeClassicCard({
          videoId: 'vidHome00003',
          title: 'Home Classic Video 3',
          channel: 'Third Channel',
          channelUrl: '/@third',
          views: '9.1K views',
          time: '1 week ago',
        }),
        makeClassicCard({
          videoId: 'vidHome00004',
          title: 'Home Classic Video 4',
          channel: 'Fourth Channel',
          channelUrl: '/@fourth',
          views: '880K views',
          time: '3 weeks ago',
        }),
      ]);

      const continuation = el('yt-continuation-item-renderer');
      let appended = false;
      continuation.onLoadMore_ = () => {
        window.__mockApiState.paginationTriggeredCount += 1;
        if (appended) return;
        appended = true;
        grid.insertBefore(
          makeClassicCard({
            videoId: 'vidHome00005',
            title: 'Paginated Video 5',
            channel: 'Fifth Channel',
            channelUrl: '/@fifth',
            views: '12K views',
            time: '1 day ago',
          }),
          continuation
        );
      };
      grid.appendChild(continuation);
      browse.appendChild(grid);
      root.appendChild(browse);
    } else if (path.startsWith('/feed/subscriptions')) {
      const subCont = el('ytd-continuation-item-renderer');
      const browse = el('ytd-browse', { 'page-subtype': 'subscriptions' }, [
        makeClassicCard({
          videoId: 'vidSub000001',
          title: 'Subscription Video 1',
          channel: 'Sub Channel',
          channelUrl: '/@subchannel',
          views: '10K views',
          time: '1 hour ago',
        }),
        subCont,
      ]);
      browse.data = {
        contents: {
          twoColumnBrowseResultsRenderer: {
            tabs: [
              {
                tabRenderer: {
                  content: {
                    richGridRenderer: {
                      contents: [
                        {
                          continuationItemRenderer: {
                            continuationEndpoint: {
                              commandMetadata: { webCommandMetadata: { apiUrl: '/youtubei/v1/browse' } },
                              continuationCommand: { token: 'sub_cont_page_2' },
                            },
                          },
                        },
                      ],
                    },
                  },
                },
              },
            ],
          },
        },
      };
      root.appendChild(browse);
    } else if (/^\/@[^/]+\/videos\/?$/.test(path)) {
      const browse = el('ytd-browse', { 'page-subtype': 'channels' }, [
        makeClassicCard({
          videoId: 'vidChan00001',
          title: 'Channel Tab Video 1',
          channel: 'Channel Owner',
          channelUrl: '/@testchannel',
          views: '55K views',
          time: '4 days ago',
        }),
      ]);
      root.appendChild(browse);
    } else if (path === '/watch') {
      const flexy = el('ytd-watch-flexy');
      const playerContainerInner = el('div', { id: 'player-container-inner' });
      const ytdPlayer = el('div', { id: 'ytd-player' });
      const container = el('div', { id: 'container' });
      container.appendChild(buildNativePlayerElement());
      ytdPlayer.appendChild(container);
      playerContainerInner.appendChild(ytdPlayer);
      flexy.appendChild(playerContainerInner);

      const secondary = el('div', { id: 'secondary' }, [
        makeCompactWatchCard({
          videoId: 'vidNext00001',
          title: 'Up Next Sidebar Video 1',
          channel: 'Sidebar Creator',
          views: '300K views',
          time: '6 days ago',
        }),
      ]);
      flexy.appendChild(secondary);
      root.appendChild(flexy);
    } else {
      root.appendChild(el('div', { id: 'unsupported-route', textContent: 'Unsupported Route' }));
    }
  }

  window.__mockNavigate = (nextPath) => {
    history.pushState({}, '', nextPath);
    renderRoute(nextPath);
    window.dispatchEvent(new CustomEvent('yt-navigate-finish'));
    window.dispatchEvent(new CustomEvent('yt-page-data-updated'));
  };

  renderRoute(window.location.pathname + window.location.search);
}

function buildMockYouTubeHtml() {
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8" />',
    '<title>YouTube Mock SPA</title>',
    '<style>body { margin: 0; background: #0f0f0f; color: #fff; font-family: sans-serif; } [hidden] { display: none !important; }</style>',
    '</head>',
    '<body>',
    '<div id="mock-root"></div>',
    `<script>(${mockClientMain.toString()})();</script>`,
    '</body>',
    '</html>',
  ].join('\n');
}

export async function installYouTubeMocks(context) {
  const apiCalls = [];
  const html = buildMockYouTubeHtml();
  const pngBuffer = Buffer.from(PNG_1X1_BASE64, 'base64');

  await context.route('https://www.youtube.com/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());

    if (url.pathname.startsWith('/youtubei/v1/')) {
      const body = req.postDataJSON();
      apiCalls.push({
        pathname: url.pathname,
        headers: req.headers(),
        body,
      });

      if (url.pathname === '/youtubei/v1/browse' && body && body.continuation === 'sub_cont_page_2') {
        const items = [];
        for (let i = 2; i <= 9; i++) {
          items.push({
            richItemRenderer: {
              content: {
                lockupViewModel: {
                  contentId: `subContVid0${i}`,
                  contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
                  metadata: {
                    lockupMetadataViewModel: {
                      title: { content: `Continuation Sub Video ${i}` },
                      metadata: {
                        contentMetadataViewModel: {
                          metadataRows: [
                            { metadataParts: [{ text: { content: `Sub Creator ${i}` } }] },
                            { metadataParts: [{ text: { content: `${i}0K views` } }, { text: { content: `${i} days ago` } }] },
                          ],
                        },
                      },
                    },
                  },
                },
              },
            },
          });
        }
        items.push({
          continuationItemRenderer: {
            continuationEndpoint: {
              commandMetadata: { webCommandMetadata: { apiUrl: '/youtubei/v1/browse' } },
              continuationCommand: { token: 'sub_cont_page_3' },
            },
          },
        });
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            onResponseReceivedActions: [
              { appendContinuationItemsAction: { continuationItems: items } },
            ],
          }),
        });
        return;
      }

      if (url.pathname === '/youtubei/v1/browse' && body && body.continuation === 'sub_cont_page_3') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            onResponseReceivedActions: [
              {
                appendContinuationItemsAction: {
                  continuationItems: [
                    {
                      richItemRenderer: {
                        content: {
                          videoRenderer: {
                            videoId: 'subContVid10',
                            title: { simpleText: 'Continuation Sub Video 10' },
                            ownerText: { runs: [{ text: 'Sub Creator 10' }] },
                            shortViewCountText: { simpleText: '99K views' },
                            publishedTimeText: { simpleText: '2 weeks ago' },
                          },
                        },
                      },
                    },
                  ],
                },
              },
            ],
          }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'STATUS_SUCCEEDED' }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      headers: {
        'Content-Security-Policy': "require-trusted-types-for 'script';",
      },
      body: html,
    });
  });

  await context.route('https://i.ytimg.com/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/fallbackVid1/maxresdefault.jpg')) {
      await route.fulfill({ status: 404, body: '' });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: pngBuffer,
    });
  });

  return { apiCalls };
}
