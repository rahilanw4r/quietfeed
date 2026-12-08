(() => {
  'use strict';

  const API = 'https://sepiasearch.org/api/v1/search/videos';
  const IA_SEARCH = 'https://archive.org/advancedsearch.php';
  const PAGE_SIZE = 24;
  const $ = (id) => document.getElementById(id);
  const state = {
    view: 'home', query: '', category: '', source: 'all', page: 0,
    results: [], shorts: [], shortIndex: 0, shortTopic: 'all',
    current: null, aspect: '16:9', loading: false, hasMore: true,
    searchMode: false, requestId: 0
  };
  const savedRecords = readStore('quietfeed:saved', []).filter(item => item && typeof item === 'object' && item.id);
  const saved = new Set(savedRecords.map(item => item.id));
  let history = readStore('quietfeed:history', []).filter(item => item && typeof item === 'object' && item.id);
  const library = new Map([...savedRecords, ...history].map(item => [item.id, item]));
  let toastTimer;

  function readStore(key, fallback) {
    try { const value = JSON.parse(localStorage.getItem(key)); return value ?? fallback; }
    catch { return fallback; }
  }
  function writeStore(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch { notify('Browser storage is unavailable.'); }
  }
  function notify(message) {
    const el = $('toast'); el.textContent = message; el.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }
  function escapeHTML(value = '') {
    return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  function formatDuration(seconds) {
    if (!Number.isFinite(Number(seconds)) || Number(seconds) < 0) return '';
    const n = Math.floor(Number(seconds));
    return n >= 3600 ? [Math.floor(n/3600),String(Math.floor(n%3600/60)).padStart(2,'0'),String(n%60).padStart(2,'0')].join(':') : [Math.floor(n/60),String(n%60).padStart(2,'0')].join(':');
  }
  function compact(n) {
    const v = Number(n || 0);
    if (!v) return '';
    return v >= 1e6 ? (v/1e6).toFixed(1).replace(/\.0$/,'')+'M' : v >= 1e3 ? (v/1e3).toFixed(1).replace(/\.0$/,'')+'K' : v.toLocaleString();
  }
  function normalizePeerTube(v) {
    const rawUrl = v.url || v.originalUrl || '';
    let origin = '';
    try { origin = new URL(rawUrl).origin; } catch {}
    if (!origin && v.host) origin = 'https://' + v.host;
    if (!origin && v.embedPath && /^https?:/.test(v.embedPath)) {
      try { origin = new URL(v.embedPath).origin; } catch {}
    }
    const embed = v.embedPath ? (/^https?:/.test(v.embedPath) ? v.embedPath : origin + v.embedPath) : (origin && v.uuid ? origin + '/videos/embed/' + v.uuid : '');
    let thumb = v.thumbnailPath || v.previewPath || '';
    if (thumb && thumb.startsWith('/')) thumb = origin + thumb;
    if (!thumb && origin && v.uuid) thumb = origin + '/lazy-static/thumbnails/' + v.uuid + '.jpg';
    const account = v.account || v.channel || {};
    const creator = account.displayName || account.name || account.host || v.by || 'PeerTube creator';
    return {
      id: 'pt:' + (v.uuid || v.id || rawUrl), source: 'PeerTube',
      title: v.name || v.title || 'Untitled video', creator,
      duration: Number(v.duration || 0), views: Number(v.views || v.viewCount || 0),
      thumbnail: thumb, embed, original: rawUrl || (origin && v.uuid ? origin + '/videos/watch/' + v.uuid : ''),
      description: v.description || '', isLive: Boolean(v.isLive),
      published: v.publishedAt || v.createdAt || '', host: origin,
      short: Number(v.duration || 0) > 0 && Number(v.duration || 0) <= 90
    };
  }
  function isPlayableIAFile(file) {
    const name = (file.name || '').toLowerCase();
    const format = (file.format || '').toLowerCase();
    return name.endsWith('.mp4') && !name.includes('_spectrogram') && !name.includes('_sample') &&
      (format.includes('mpeg4') || format.includes('mpeg-4') || format.includes('mp4') || name.endsWith('.mp4'));
  }
  async function fetchInternetArchive(query, page = 1, category = '') {
    const terms = [query, category].filter(Boolean).join(' ');
    const safeTerms = terms.replace(/[()+"]/g, ' ').trim();
    const q = 'mediatype:movies' + (safeTerms ? ' AND (' + safeTerms.split(/\s+/).map(t => t.replace(/[^\p{L}\p{N}_-]/gu,'')).filter(Boolean).join(' AND ') + ')' : '');
    const params = new URLSearchParams({q, 'fl[]':'identifier,title,creator,year,downloads,description', rows:'10', page:String(page), output:'json', 'sort[]':'downloads desc'});
    const response = await fetch(IA_SEARCH + '?' + params.toString(), {signal: AbortSignal.timeout(14000)});
    if (!response.ok) throw new Error('Internet Archive search returned ' + response.status);
    const data = await response.json();
    const docs = data.response?.docs || [];
    const records = await Promise.all(docs.slice(0, 8).map(async item => {
      try {
        const metaResponse = await fetch('https://archive.org/metadata/' + encodeURIComponent(item.identifier), {signal: AbortSignal.timeout(12000)});
        if (!metaResponse.ok) return null;
        const metadata = await metaResponse.json();
        const files = (metadata.files || []).filter(isPlayableIAFile);
        if (!files.length) return null;
        files.sort((a,b) => {
          const rank = f => (f.name.toLowerCase().includes('_512kb') ? 0 : f.name.toLowerCase().includes('_480p') ? 1 : f.name.toLowerCase().includes('_360p') ? 2 : 3);
          return rank(a)-rank(b);
        });
        const file = files[0];
        const id = item.identifier;
        return {
          id:'ia:' + id, source:'Internet Archive',
          title: item.title || id, creator: Array.isArray(item.creator) ? item.creator[0] : (item.creator || 'Internet Archive'),
          duration: Number(file.length || 0), views:Number(item.downloads || 0),
          thumbnail:'https://archive.org/services/img/' + encodeURIComponent(id),
          stream:'https://archive.org/download/' + encodeURIComponent(id) + '/' + file.name.split('/').map(encodeURIComponent).join('/'),
          original:'https://archive.org/details/' + encodeURIComponent(id),
          description: typeof item.description === 'string' ? item.description.replace(/<[^>]*>/g,' ').slice(0,1200) : '',
          published:item.year || '', isLive:false, short:false
        };
      } catch { return null; }
    }));
    return records.filter(Boolean);
  }
  async function fetchPeerTube({query='', start=0, category='', live=false, shorts=false, sort='-trending'} = {}) {
    const terms = [query, category].filter(Boolean).join(' ').trim() || 'the';
    const params = new URLSearchParams({count:String(PAGE_SIZE), start:String(start), sort, nsfw:'false'});
    if (terms) params.set('search', terms);
    if (live) params.set('isLive','true');
    if (shorts) params.set('durationMax','90');
    const response = await fetch(API + '?' + params.toString(), {signal:AbortSignal.timeout(16000)});
    if (!response.ok) throw new Error('PeerTube index returned ' + response.status);
    const data = await response.json();
    return (data.data || data.items || []).map(normalizePeerTube).filter(v => v.id && v.original);
  }
  function dedupe(list) {
    const seen = new Set();
    return list.filter(v => { if (seen.has(v.id)) return false; seen.add(v.id); return true; });
  }
  function showSkeletons() {
    $('videoGrid').innerHTML = Array.from({length:9}, () => '<div class="video-card skeleton"><div class="thumbnail-wrap"></div><div class="card-details"><div class="source-avatar"></div><div class="card-copy"><div class="card-title"></div><div class="card-creator"></div></div></div></div>').join('');
    $('emptyState').classList.add('hidden'); $('loadMoreWrap').classList.add('hidden');
  }
  function setHeading(title, subtitle, eyebrow = 'THE OPEN VIDEO WEB') {
    $('pageTitle').textContent = title; $('pageSubtitle').textContent = subtitle; $('eyebrow').textContent = eyebrow;
  }
  async function loadFeed({reset=true} = {}) {
    if (state.loading) return;
    state.loading = true;
    const requestId = ++state.requestId;
    if (reset) {
      state.page = 0; state.results = []; state.hasMore = true; showSkeletons();
    }
    const start = state.page * PAGE_SIZE;
    const category = state.category;
    const query = state.query;
    const isLive = state.view === 'live';
    const isHistory = state.view === 'history';
    const isSaved = state.view === 'saved';
    if (isSaved || isHistory) {
      const local = isSaved ? [...saved].map(id => library.get(id)).filter(Boolean) : history;
      state.results = local;
      renderGrid(); state.loading = false; return;
    }
    const ptPromise = fetchPeerTube({query, start, category, live:isLive, sort: '-trending'});
    const iaPromise = (isLive || state.view === 'shorts') ? Promise.resolve([]) : fetchInternetArchive(query, state.page + 1, category);
    const ytPromise = window.QuietFeedYouTube ? window.QuietFeedYouTube.fetchVideos({query: [query, category].filter(Boolean).join(' '), page: state.page + 1, live: isLive, shorts: state.view === 'shorts'}) : Promise.resolve([]);
    const [pt, ia, yt] = await Promise.allSettled([ptPromise, iaPromise, ytPromise]);
    if (requestId !== state.requestId) return;
    let peer = pt.status === 'fulfilled' ? pt.value : [];
    let archive = ia.status === 'fulfilled' ? ia.value : [];
    let youtube = yt.status === 'fulfilled' ? yt.value : [];
    if (state.view === 'shorts') peer = peer.filter(v => v.duration > 0 && v.duration <= 90);
    if (state.view === 'live') peer = peer.filter(v => v.isLive);
    const fresh = dedupe([...youtube, ...peer, ...archive]);
    fresh.forEach(video => library.set(video.id, video));
    state.results = reset ? fresh : dedupe([...state.results, ...fresh]);
    state.hasMore = peer.length >= PAGE_SIZE || archive.length >= 5 || youtube.length >= 20;
    if (pt.status === 'rejected' && ia.status === 'rejected' && yt.status === 'rejected') {
      $('emptyTitle').textContent = 'Sources are temporarily unavailable';
      $('emptyText').textContent = 'The public video indexes did not respond. Check your connection and try again.';
    } else if (!state.results.length) {
      $('emptyTitle').textContent = isLive ? 'No indexed live streams right now' : 'No playable videos found';
      $('emptyText').textContent = 'Try a broader search or another topic. QuietFeed only shows items with a playable source.';
    }
    state.loading = false;
    renderGrid();
  }
  function cardHTML(v) {
    const creator = escapeHTML(v.creator);
    const stats = v.source === 'Internet Archive' ? (v.views ? compact(v.views) + ' downloads' : 'Internet Archive') : (v.views ? compact(v.views) + ' views' : v.source);
    return '<article class="video-card" data-video-id="' + escapeHTML(v.id) + '" tabindex="0" role="button" aria-label="Watch ' + escapeHTML(v.title) + '">' +
      '<div class="thumbnail-wrap"><img loading="lazy" src="' + escapeHTML(v.thumbnail || '') + '" alt="" onerror="this.remove()">' +
      (v.isLive ? '<span class="live-label">LIVE</span>' : (v.duration ? '<span class="duration">' + formatDuration(v.duration) + '</span>' : '')) + '</div>' +
      '<div class="card-details"><div class="source-avatar">' + (v.source === 'PeerTube' ? 'P' : v.source === 'YouTube' ? 'YT' : 'IA') + '</div><div class="card-copy"><p class="card-title">' + escapeHTML(v.title) + '</p><div class="card-creator">' + creator + '</div><div class="card-stats">' + escapeHTML(v.source) + ' · ' + escapeHTML(stats) + '</div></div>' +
      '<button class="card-menu" data-save-id="' + escapeHTML(v.id) + '" aria-label="Save video" title="Save video">' + (saved.has(v.id) ? '♥' : '♡') + '</button></div></article>';
  }
  function renderGrid() {
    let list = state.results;
    if (state.source !== 'all') list = list.filter(v => v.source === state.source);
    $('videoGrid').innerHTML = list.map(cardHTML).join('');
    $('resultCount').textContent = list.length ? list.length + ' videos' : '';
    $('emptyState').classList.toggle('hidden', list.length > 0);
    $('loadMoreWrap').classList.toggle('hidden', !state.hasMore || state.view === 'saved' || state.view === 'history');
    $('filterRow').classList.toggle('hidden', state.view === 'saved' || state.view === 'history');
  }
  function changeView(view) {
    state.requestId++; state.loading = false;
    state.view = view; state.query = ''; state.category = ''; state.source = 'all'; state.searchMode = false;
    $('searchInput').value = ''; $('theater').classList.add('hidden'); $('shortsView').classList.add('hidden'); $('contentView').classList.remove('hidden');
    document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    const headings = {
      home:['Discover','A quieter way to find something worth watching.','THE OPEN VIDEO WEB'],
      live:['Live now','Public streams indexed across the open video web.','HAPPENING NOW'],
      saved:['Saved','Your private watchlist, stored only in this browser.','YOUR LIBRARY'],
      history:['History','Pick up where you left off on this device.','YOUR LIBRARY'],
      shorts:['Shorts','Short videos from public, playable sources.','VERTICAL WATCH']
    };
    const h = headings[view] || headings.home; setHeading(...h);
    $('sourceFilters').querySelectorAll('button').forEach(b => b.classList.toggle('selected', b.dataset.source === 'all'));
    $('sidebar').classList.remove('open');
    if (view === 'shorts') { showShorts(); return; }
    loadFeed({reset:true});
  }
  function openWatch(video) {
    state.current = video; state.aspect = '16:9';
    $('contentView').classList.add('hidden'); $('shortsView').classList.add('hidden'); $('theater').classList.remove('hidden');
    $('watchTitle').textContent = video.title;
    $('watchSource').textContent = video.source + (video.host ? ' · ' + new URL(video.host).hostname : '');
    const stats = video.source === 'Internet Archive' ? compact(video.views) + ' downloads' : (video.views ? compact(video.views) + ' views' : video.source);
    $('watchMeta').textContent = [video.creator, stats, video.duration ? formatDuration(video.duration) : 'Live stream'].filter(Boolean).join(' · ');
    $('watchDescription').textContent = video.description || 'No description provided by the publisher.';
    $('originalLink').href = video.original;
    $('saveCurrent').textContent = saved.has(video.id) ? '♥ Saved' : '♡ Save';
    document.querySelectorAll('.aspect-button').forEach(b => b.classList.toggle('active', b.dataset.aspect === '16:9'));
    mountPlayer(video, $('playerFrame'), false);
    library.set(video.id, video);
    history = [video, ...history.filter(item => item.id !== video.id)].slice(0,100);
    writeStore('quietfeed:history', history);
    renderUpNext();
    window.scrollTo({top:0,behavior:'instant'});
  }
  function mountPlayer(video, container, compactMode) {
    container.innerHTML = '';
    container.classList.toggle('vertical', !compactMode && state.aspect === '9:16');
    if (video.stream) {
      const player = document.createElement('video');
      player.src = video.stream; player.controls = true; player.autoplay = true; player.playsInline = true; player.preload = 'metadata';
      player.onerror = () => playbackFallback(container, video);
      container.appendChild(player);
    } else if (video.embed) {
      const frame = document.createElement('iframe');
      frame.src = video.embed + (video.embed.includes('?') ? '&' : '?') + 'autoplay=1';
      frame.title = video.title; frame.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media; accelerometer; gyroscope';
      frame.allowFullscreen = true; frame.referrerPolicy = 'strict-origin-when-cross-origin';
      container.appendChild(frame);
      const timeout = setTimeout(() => {
        if (frame.isConnected && !frame.dataset.loaded) playbackFallback(container, video);
      }, 12000);
      frame.addEventListener('load', () => { frame.dataset.loaded = '1'; clearTimeout(timeout); });
      frame.addEventListener('error', () => { clearTimeout(timeout); playbackFallback(container, video); });
    } else playbackFallback(container, video);
  }
  function playbackFallback(container, video) {
    container.innerHTML = '<div class="player-placeholder">This source did not load in the embedded player.<br><br><a href="' + escapeHTML(video.original) + '" target="_blank" rel="noopener noreferrer" style="color:white;text-decoration:underline">Open the original video ↗</a></div>';
  }
  function renderUpNext() {
    const list = state.results.filter(v => v.id !== state.current?.id).slice(0,10);
    $('upNextCount').textContent = list.length ? list.length + ' videos' : '';
    $('upNextList').innerHTML = list.map(v => '<div class="next-item" data-next-id="' + escapeHTML(v.id) + '"><div class="next-thumb"><img loading="lazy" src="' + escapeHTML(v.thumbnail) + '" alt=""></div><div class="next-copy"><div class="next-title">' + escapeHTML(v.title) + '</div><div class="next-sub">' + escapeHTML(v.creator) + '</div></div></div>').join('') || '<div class="card-stats">No more videos in this feed.</div>';
  }
  function toggleSave(id) {
    if (saved.has(id)) { saved.delete(id); notify('Removed from saved videos'); }
    else {
      const video = library.get(id) || state.current || state.results.find(item => item.id === id);
      if (!video) return;
      library.set(id, video); saved.add(id); notify('Saved to this browser');
    }
    writeStore('quietfeed:saved', [...saved].map(key => library.get(key)).filter(Boolean));
    if (state.current?.id === id) $('saveCurrent').textContent = saved.has(id) ? '♥ Saved' : '♡ Save';
    if (state.view === 'saved') loadFeed({reset:true});
    else renderGrid();
  }
  async function search(query) {
    const q = query.trim(); if (!q) return;
    state.requestId++; state.loading = false;
    state.view = 'home'; state.query = q; state.category = ''; state.source = 'all';
    $('theater').classList.add('hidden'); $('shortsView').classList.add('hidden'); $('contentView').classList.remove('hidden');
    document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === 'home'));
    setHeading('Search results', 'Public videos matching “' + q + '”.', 'SEARCH THE OPEN WEB');
    $('sidebar').classList.remove('open');
    await loadFeed({reset:true});
  }
  async function showShorts() {
    $('contentView').classList.add('hidden'); $('theater').classList.add('hidden'); $('shortsView').classList.remove('hidden');
    $('shortPlayer').innerHTML = '<div class="short-loading">Finding short videos…</div>';
    try {
      const [peer, youtube] = await Promise.allSettled([
        fetchPeerTube({query:state.shortTopic === 'all' ? '' : state.shortTopic, shorts:true, sort:'-trending'}),
        window.QuietFeedYouTube ? window.QuietFeedYouTube.fetchVideos({query:state.shortTopic === 'all' ? '' : state.shortTopic, shorts:true}) : Promise.resolve([])
      ]);
      const data = [...(peer.status === 'fulfilled' ? peer.value : []), ...(youtube.status === 'fulfilled' ? youtube.value : [])];
      state.shorts = dedupe(data).filter(v => v.duration > 0 && v.duration <= 90);
      state.shortIndex = 0;
      if (!state.shorts.length) {
        $('shortPlayer').innerHTML = '<div class="short-loading">No short videos are indexed for this filter yet.</div>';
        $('shortCounter').textContent = 'Try another topic or check again later'; return;
      }
      renderShort();
    } catch {
      $('shortPlayer').innerHTML = '<div class="short-loading">The short-video index is unavailable. Try again shortly.</div>';
      $('shortCounter').textContent = '';
    }
  }
  function renderShort() {
    const v = state.shorts[state.shortIndex]; if (!v) return;
    $('shortPlayer').innerHTML = '';
    if (v.embed) {
      const f = document.createElement('iframe'); f.src = v.embed + '?autoplay=1'; f.title = v.title;
      f.allow = 'autoplay; fullscreen; picture-in-picture'; f.allowFullscreen = true; f.referrerPolicy = 'strict-origin-when-cross-origin';
      $('shortPlayer').appendChild(f);
    } else if (v.stream) {
      const player = document.createElement('video'); player.src = v.stream; player.autoplay = true; player.controls = true; player.playsInline = true; $('shortPlayer').appendChild(player);
    } else playbackFallback($('shortPlayer'), v);
    const overlay = document.createElement('div'); overlay.className = 'short-overlay';
    overlay.innerHTML = '<h3>' + escapeHTML(v.title) + '</h3><p>' + escapeHTML(v.creator) + ' · ' + escapeHTML(v.source) + '</p>';
    $('shortPlayer').appendChild(overlay);
    $('shortCounter').textContent = (state.shortIndex + 1) + ' / ' + state.shorts.length;
  }
  function stepShort(delta) {
    if (!state.shorts.length) return;
    state.shortIndex = (state.shortIndex + delta + state.shorts.length) % state.shorts.length;
    renderShort();
  }
  function goBack() {
    if (!$('theater').classList.contains('hidden')) {
      $('theater').classList.add('hidden');
      if (state.view === 'shorts') $('shortsView').classList.remove('hidden');
      else $('contentView').classList.remove('hidden');
    } else if (!$('shortsView').classList.contains('hidden')) changeView('home');
    else changeView('home');
  }

  document.addEventListener('click', e => {
    const nav = e.target.closest('[data-view]');
    if (nav) { e.preventDefault(); changeView(nav.dataset.view); return; }
    const topic = e.target.closest('[data-category]');
    if (topic) {
      state.requestId++; state.loading = false;
      state.view='home'; state.category=topic.dataset.category; state.query=''; state.source='all';
      $('theater').classList.add('hidden'); $('shortsView').classList.add('hidden'); $('contentView').classList.remove('hidden');
      setHeading(topic.dataset.category, 'Videos from public sources about ' + topic.dataset.category.toLowerCase() + '.', 'BROWSE TOPICS');
      document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === 'home'));
      loadFeed({reset:true}); $('sidebar').classList.remove('open'); return;
    }
    const saveBtn = e.target.closest('[data-save-id]');
    if (saveBtn) { e.stopPropagation(); toggleSave(saveBtn.dataset.saveId); return; }
    const card = e.target.closest('[data-video-id]');
    if (card) { const v=state.results.find(x=>x.id===card.dataset.videoId); if(v) openWatch(v); return; }
    const next = e.target.closest('[data-next-id]');
    if (next) { const v=state.results.find(x=>x.id===next.dataset.nextId); if(v) openWatch(v); }
  });
  $('searchForm').addEventListener('submit', e => { e.preventDefault(); search($('searchInput').value); });
  $('sourceFilters').addEventListener('click', e => {
    const b=e.target.closest('[data-source]'); if(!b)return;
    state.source=b.dataset.source;
    $('sourceFilters').querySelectorAll('button').forEach(x=>x.classList.toggle('selected',x===b));
    renderGrid();
  });
  $('loadMore').addEventListener('click', async () => { if(state.loading || !state.hasMore)return; state.page++; await loadFeed({reset:false}); });
  $('refreshButton').addEventListener('click', () => state.view === 'shorts' ? showShorts() : loadFeed({reset:true}));
  $('themeToggle').addEventListener('click', () => {
    document.body.classList.toggle('dark'); const dark=document.body.classList.contains('dark');
    localStorage.setItem('quietfeed:theme', dark?'dark':'light');
    $('themeIcon').textContent=dark?'☀':'☾'; $('themeLabel').textContent=dark?'Light appearance':'Dark appearance';
  });
  if (readStore('quietfeed:theme','light') === 'dark') { document.body.classList.add('dark'); $('themeIcon').textContent='☀'; $('themeLabel').textContent='Light appearance'; }
  $('menuToggle').addEventListener('click', () => $('sidebar').classList.toggle('open'));
  $('backButton').addEventListener('click', goBack);
  $('shortsBack').addEventListener('click', () => changeView('home'));
  $('saveCurrent').addEventListener('click', () => state.current && toggleSave(state.current.id));
  document.querySelector('.theater-tools').addEventListener('click', e => {
    const b=e.target.closest('[data-aspect]'); if(!b || !state.current)return;
    state.aspect=b.dataset.aspect;
    document.querySelectorAll('.aspect-button').forEach(x=>x.classList.toggle('active',x===b));
    mountPlayer(state.current,$('playerFrame'),false);
  });
  $('shortPrev').addEventListener('click',()=>stepShort(-1));
  $('shortNext').addEventListener('click',()=>stepShort(1));
  $('shortTopics').addEventListener('click',e=>{
    const b=e.target.closest('[data-short-topic]'); if(!b)return;
    state.shortTopic=b.dataset.shortTopic;
    $('shortTopics').querySelectorAll('button').forEach(x=>x.classList.toggle('selected',x===b));
    showShorts();
  });
  $('emptyAction').addEventListener('click',()=>changeView('home'));
  document.addEventListener('keydown',e=>{
    const tag=document.activeElement?.tagName;
    const typing=tag==='INPUT'||tag==='TEXTAREA'||document.activeElement?.isContentEditable;
    if(e.key==='/'&&!typing){e.preventDefault();$('searchInput').focus();}
    if(e.key==='Escape'){if(!$('sidebar').classList.contains('open'))goBack();else $('sidebar').classList.remove('open');}
    if(!typing && !$('shortsView').classList.contains('hidden')){
      if(e.key==='ArrowDown'||e.key==='ArrowRight'){e.preventDefault();stepShort(1);}
      if(e.key==='ArrowUp'||e.key==='ArrowLeft'){e.preventDefault();stepShort(-1);}
    }
  });

  // The feed is fetched immediately; no sign-in or user action is required.
  loadFeed({reset:true});
})();