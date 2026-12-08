(() => {
  'use strict';

  const SEARCH_API = 'https://archive.org/advancedsearch.php';
  const META_API = 'https://archive.org/metadata/';
  const PAGE_SIZE = 18;
  const $ = id => document.getElementById(id);
  const state = {
    view: 'home', query: '', category: '', sort: 'downloads desc', page: 1,
    results: [], shorts: [], shortIndex: 0, shortTopic: 'all',
    current: null, related: [], relatedRequest: 0, loading: false, hasMore: true, requestId: 0
  };
  const savedRecords = readStore('quietfeed:saved', []).filter(v => v && v.id && v.id.startsWith('ia:')).map(v => ({...v, identifier:v.identifier || v.id.slice(3)}));
  const saved = new Set(savedRecords.map(v => v.id));
  let history = readStore('quietfeed:history', []).filter(v => v && v.id && v.id.startsWith('ia:')).map(v => ({...v, identifier:v.identifier || v.id.slice(3)}));
  const library = new Map([...savedRecords, ...history].map(v => [v.id, v]));
  let toastTimer;

  function readStore(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  }
  function writeStore(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { notify('Browser storage is unavailable.'); }
  }
  function notify(message) {
    $('toast').textContent = message;
    $('toast').classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('toast').classList.remove('show'), 2400);
  }
  function esc(value = '') {
    return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  function duration(value) {
    const n = Math.max(0, Math.floor(Number(value) || 0));
    if (!n) return '';
    return n >= 3600 ? [Math.floor(n/3600),String(Math.floor(n%3600/60)).padStart(2,'0'),String(n%60).padStart(2,'0')].join(':') : [Math.floor(n/60),String(n%60).padStart(2,'0')].join(':');
  }
  function parseDuration(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    const text = String(value || '').trim();
    if (!text) return 0;
    if (/^\\d+(?:\\.\\d+)?$/.test(text)) return Number(text);
    const parts = text.split(':').map(Number);
    if (parts.some(part => !Number.isFinite(part))) return 0;
    return parts.reduce((total, part) => total * 60 + part, 0);
  }
  function compact(value) {
    const n = Number(value || 0);
    return n >= 1e6 ? (n/1e6).toFixed(1).replace(/\.0$/,'') + 'M' : n >= 1e3 ? (n/1e3).toFixed(1).replace(/\.0$/,'') + 'K' : n ? n.toLocaleString() : '';
  }
  function queryForSearch() {
    const term = [state.query, state.category].filter(Boolean).join(' ').trim();
    if (!term) return 'mediatype:movies';
    // Match the full phrase and, separately, records containing every search
    // word in the same metadata field. This avoids brittle exact-phrase-only search.
    const clean = term.normalize('NFKC')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!clean) return 'mediatype:movies';
    const phrase = '"' + clean + '"';
    const tokens = clean.split(/\s+/).filter(Boolean).slice(0, 8);
    const fields = ['title','creator','subject','description'];
    const clauses = [];
    fields.forEach(field => {
      clauses.push(field + ':' + phrase);
      if (tokens.length > 1) {
        clauses.push(field + ':(' + tokens.map(token => '"' + token + '"').join(' AND ') + ')');
      }
    });
    return 'mediatype:movies AND (' + clauses.join(' OR ') + ')';
  }
  function playableFiles(files) {
    return (files || []).filter(file => {
      const name = String(file.name || '').toLowerCase();
      const format = String(file.format || '').toLowerCase();
      return !file.private && (/\.(mp4|webm|ogv)$/.test(name)) &&
        !/(sample|spectrogram|thumbnail|_thumb|_small)/.test(name) &&
        !/(metadata|item tile|h.264 ia|mpeg4 derived)/.test(format);
    }).sort((a,b) => {
      const rank = file => {
        const n = String(file.name || '').toLowerCase();
        const f = String(file.format || '').toLowerCase();
        if (n.endsWith('_512kb.mp4')) return 0;
        if (n.endsWith('_480p.mp4')) return 1;
        if (n.endsWith('_360p.mp4')) return 2;
        if (n.endsWith('.mp4') && (f.includes('mpeg4') || f.includes('mpeg-4'))) return 3;
        if (n.endsWith('.mp4')) return 4;
        if (n.endsWith('.webm')) return 5;
        return 6;
      };
      return rank(a)-rank(b) || Number(b.size || 0)-Number(a.size || 0);
    });
  }
  function fileURL(identifier, filename) {
    return 'https://archive.org/download/' + encodeURIComponent(identifier) + '/' + filename.split('/').map(encodeURIComponent).join('/');
  }
  async function withLimit(items, limit, worker) {
    const out = new Array(items.length);
    let cursor = 0;
    async function run() {
      while (cursor < items.length) {
        const index = cursor++;
        try { out[index] = await worker(items[index], index); } catch { out[index] = null; }
      }
    }
    await Promise.all(Array.from({length:Math.min(limit,items.length)}, run));
    return out.filter(Boolean);
  }
  async function resolveItem(item) {
    try {
      const response = await fetch(META_API + encodeURIComponent(item.identifier), {signal:AbortSignal.timeout(14000)});
      if (!response.ok) return null;
      const record = await response.json();
      if (!record.metadata || !Array.isArray(record.files)) return null;
      const file = playableFiles(record.files)[0];
      if (!file) return null;
      const meta = record.metadata;
      // Prefer the item's best available poster/thumbnail file over the
      // generic services/img endpoint, which can be too small when enlarged.
      const imageFiles = (record.files || []).filter(candidate => {
        const name = String(candidate.name || '').toLowerCase();
        return !candidate.private &&
          /\.(jpe?g|png|webp)$/i.test(name) &&
          !/(spectrogram|waveform|\.thumbs\/|sample|icon|logo)/i.test(name) &&
          /(?:__ia_thumb|_itemimage|_thumb|thumbnail|poster|cover)/i.test(name);
      });
      const thumbnailRank = candidate => {
        const name = String(candidate.name || '').toLowerCase();
        if (/_itemimage\.(jpe?g|png|webp)$/.test(name)) return 0;
        if (/(?:^|\/)poster\.(jpe?g|png|webp)$/.test(name)) return 1;
        if (/(?:^|\/)cover\.(jpe?g|png|webp)$/.test(name)) return 2;
        if (/_thumb\.(jpe?g|png|webp)$/.test(name) && name !== '__ia_thumb.jpg') return 3;
        if (name === '__ia_thumb.jpg') return 4;
        if (/thumbnail\.(jpe?g|png|webp)$/.test(name)) return 5;
        return 6;
      };
      imageFiles.sort((a,b) =>
        thumbnailRank(a) - thumbnailRank(b) ||
        (Number(b.width || 0) * Number(b.height || 0)) - (Number(a.width || 0) * Number(a.height || 0)) ||
        Number(b.size || 0) - Number(a.size || 0)
      );
      const fallbackThumbnail = 'https://archive.org/services/img/' + encodeURIComponent(item.identifier);
      const bestThumbnail = imageFiles[0];
      const thumbnail = bestThumbnail
        ? fileURL(item.identifier, bestThumbnail.name)
        : fallbackThumbnail;
      const creator = meta.creator || meta.contributor || 'Unknown creator';
      const asList = value => (Array.isArray(value) ? value : value ? [value] : []).map(v => String(v).trim()).filter(Boolean);
      return {
        id:'ia:' + item.identifier, source:'Internet Archive',
        identifier:item.identifier, title:item.title || meta.title || item.identifier,
        creator:Array.isArray(creator) ? creator.join(', ') : creator,
        duration:parseDuration(file.length || meta.runtime || 0),
        views:Number(item.downloads || 0),
        thumbnail, thumbnailFallback:bestThumbnail ? fallbackThumbnail : '',
        stream:fileURL(item.identifier, file.name),
        original:'https://archive.org/details/' + encodeURIComponent(item.identifier),
        description:String(item.description || meta.description || '').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').slice(0,1800),
        published:item.year || meta.year || meta.date || '',
        license:meta.licenseurl || meta.rights || '',
        subjects:asList(meta.subject).slice(0,16),
        collections:asList(meta.collection).slice(0,8),
        mediatype:asList(meta.mediatype),
        language:asList(meta.language).slice(0,5),
        date:meta.date || meta.year || '',
        format:file.format || file.name.split('.').pop().toUpperCase(),
        fileSize:Number(file.size || 0),
        isLive:false, short:false
      };
    } catch { return null; }
  }
  async function fetchArchivePage(page) {
    const params = new URLSearchParams();
    params.set('q', queryForSearch());
    ['identifier','title','creator','year','downloads','description','subject','publicdate'].forEach(field => params.append('fl[]', field));
    params.set('rows', String(PAGE_SIZE));
    params.set('page', String(page));
    params.set('output','json');
    if (!state.query && !state.category) params.append('sort[]', 'downloads desc');
    const response = await fetch(SEARCH_API + '?' + params.toString(), {signal:AbortSignal.timeout(18000)});
    if (!response.ok) throw new Error('Internet Archive search returned ' + response.status);
    const data = await response.json();
    const docs = data.response?.docs || [];
    const videos = await withLimit(docs, 5, resolveItem);
    return {videos, total:Number(data.response?.numFound || 0), rawCount:docs.length};
  }
  function showSkeletons() {
    $('videoGrid').innerHTML = Array.from({length:9}, () => '<div class="video-card skeleton"><div class="thumbnail-wrap"></div><div class="card-details"><div class="source-avatar"></div><div class="card-copy"><div class="card-title"></div><div class="card-creator"></div></div></div></div>').join('');
    $('emptyState').classList.add('hidden');
    $('loadMoreWrap').classList.add('hidden');
  }
  function heading(title, subtitle, eyebrow='INTERNET ARCHIVE VIDEO LIBRARY') {
    $('pageTitle').textContent = title;
    $('pageSubtitle').textContent = subtitle;
    $('eyebrow').textContent = eyebrow;
  }
  function renderCard(video) {
    const stats = video.views ? compact(video.views) + ' downloads' : 'Internet Archive';
    return '<article class="video-card" data-video-id="' + esc(video.id) + '" tabindex="0" role="button" aria-label="Watch ' + esc(video.title) + '">' +
      '<div class="thumbnail-wrap"><img loading="lazy" decoding="async" src="' + esc(video.thumbnail) + '"' + (video.thumbnailFallback ? ' data-fallback="' + esc(video.thumbnailFallback) + '"' : '') + ' alt="" onerror="if(this.dataset.fallback){this.src=this.dataset.fallback;delete this.dataset.fallback}else{this.remove()}">' +
      (video.duration ? '<span class="duration">' + duration(video.duration) + '</span>' : '') + '</div>' +
      '<div class="card-details"><div class="source-avatar">IA</div><div class="card-copy"><p class="card-title">' + esc(video.title) + '</p><div class="card-creator">' + esc(video.creator) + '</div><div class="card-stats">' + stats + (video.published ? ' · ' + esc(video.published) : '') + '</div></div>' +
      '<button class="card-menu" data-save-id="' + esc(video.id) + '" aria-label="Save video" title="Save video">' + (saved.has(video.id) ? '♥' : '♡') + '</button></div></article>';
  }
  function renderGrid() {
    const list = state.results;
    $('videoGrid').innerHTML = list.map(renderCard).join('');
    $('resultCount').textContent = list.length ? list.length + (list.length === 1 ? ' playable video' : ' playable videos') : '';
    $('emptyState').classList.toggle('hidden', list.length > 0);
    $('loadMoreWrap').classList.toggle('hidden', !state.hasMore || state.view === 'saved' || state.view === 'history');
    $('filterRow').classList.toggle('hidden', state.view === 'saved' || state.view === 'history');
  }
  async function loadFeed({reset=true}={}) {
    if (state.loading) return;
    state.loading = true;
    const requestId = ++state.requestId;
    if (reset) {
      state.page = 1;
      state.results = [];
      state.hasMore = true;
      showSkeletons();
    }
    if (state.view === 'saved' || state.view === 'history') {
      state.results = state.view === 'saved' ? [...saved].map(id => library.get(id)).filter(Boolean) : history;
      state.hasMore = false;
      state.loading = false;
      renderGrid();
      return;
    }
    try {
      const result = await fetchArchivePage(state.page);
      if (requestId !== state.requestId) return;
      result.videos.forEach(video => library.set(video.id, video));
      state.results = reset ? result.videos : [...state.results, ...result.videos.filter(v => !state.results.some(old => old.id === v.id))];
      state.hasMore = state.page * PAGE_SIZE < result.total && result.rawCount === PAGE_SIZE;
      $('emptyTitle').textContent = 'No playable videos found';
      $('emptyText').textContent = result.rawCount
        ? 'The matching Archive items did not contain a browser-playable video file. Try another search.'
        : 'No Internet Archive movie records matched this search. Try a broader title or topic.';
    } catch (error) {
      if (requestId !== state.requestId) return;
      $('emptyTitle').textContent = 'Internet Archive is temporarily unavailable';
      $('emptyText').textContent = 'The Archive search service did not respond. Check your connection and retry.';
      state.hasMore = false;
    } finally {
      if (requestId === state.requestId) {
        state.loading = false;
        renderGrid();
      }
    }
  }
  function renderUpNext() {
    const current = state.current;
    if (!current) return;
    const request = ++state.relatedRequest;
    $('upNextCount').textContent = '';
    $('upNextList').innerHTML = '<div class="related-status">Searching the Archive catalogue for shared subjects and creators…</div>';
    fetchRelated(current).then(items => {
      if (request !== state.relatedRequest || state.current?.id !== current.id) return;
      state.related = items;
      $('upNextCount').textContent = items.length ? items.length + ' items' : '';
      $('upNextList').innerHTML = items.map(v => '<div class="next-item" data-next-id="' + esc(v.id) + '"><div class="next-thumb"><img loading="lazy" decoding="async" src="' + esc(v.thumbnail) + '"' + (v.thumbnailFallback ? ' data-fallback="' + esc(v.thumbnailFallback) + '"' : '') + ' alt="" onerror="if(this.dataset.fallback){this.src=this.dataset.fallback;delete this.dataset.fallback}else{this.remove()}"></div><div class="next-copy"><div class="next-title">' + esc(v.title) + '</div><div class="next-sub">' + esc(v.creator) + '</div><div class="next-reason">' + esc(v.relatedReason) + '</div></div></div>').join('') || '<div class="related-status">No close catalogue matches were found for this item.</div>';
    }).catch(() => {
      if (request === state.relatedRequest) $('upNextList').innerHTML = '<div class="related-status">Related items could not be loaded right now.</div>';
    });
  }
  function archiveTerm(value) {
    return String(value || '').normalize('NFKC')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ').trim().slice(0, 100);
  }
  async function fetchRelated(video) {
    const subjects = (video.subjects || []).map(archiveTerm).filter(v => v.length > 2).slice(0, 5);
    const creator = archiveTerm(video.creator);
    const collections = (video.collections || []).map(archiveTerm).filter(Boolean).slice(0, 2);
    const clauses = subjects.map(term => 'subject:"' + term + '"');
    if (creator && creator !== 'Unknown creator' && creator.length > 2) clauses.push('creator:"' + creator + '"');
    if (!clauses.length && collections.length) collections.forEach(term => clauses.push('collection:"' + term + '"'));
    if (!clauses.length) return [];
    const params = new URLSearchParams();
    params.set('q', 'mediatype:movies AND (' + clauses.join(' OR ') + ')');
    ['identifier','title','creator','year','downloads','description','subject','collection','publicdate'].forEach(field => params.append('fl[]', field));
    params.set('rows', '36');
    params.set('page', '1');
    params.set('output', 'json');
    params.append('sort[]', 'downloads desc');
    const response = await fetch(SEARCH_API + '?' + params.toString(), {signal:AbortSignal.timeout(18000)});
    if (!response.ok) throw new Error('Related Archive search failed');
    const data = await response.json();
    const docs = (data.response?.docs || []).filter(item => item.identifier !== video.identifier);
    const candidates = await withLimit(docs, 4, resolveItem);
    const targetSubjects = new Set(subjects.map(v => v.toLowerCase()));
    const targetCreator = String(video.creator || '').toLowerCase();
    const targetCollections = new Set(collections.map(v => v.toLowerCase()));
    return candidates.map(item => {
      const shared = (item.subjects || []).filter(s => targetSubjects.has(archiveTerm(s).toLowerCase()));
      const sameCreator = item.creator && item.creator.toLowerCase() === targetCreator;
      const sameCollection = (item.collections || []).some(c => targetCollections.has(archiveTerm(c).toLowerCase()));
      const score = shared.length * 3 + (sameCreator ? 4 : 0) + (sameCollection ? 2 : 0);
      const reason = sameCreator ? 'Same creator' : shared.length ? 'Shared subject: ' + shared.slice(0,2).join(', ') : sameCollection ? 'Same Archive collection' : 'Related catalogue record';
      return {...item, relatedScore:score, relatedReason:reason};
    }).sort((a,b) => b.relatedScore-a.relatedScore || b.views-a.views).slice(0,8);
  }
  function mountPlayer(video, container) {
    container.innerHTML = '';
    container.classList.remove('vertical');
    const player = document.createElement('video');
    player.controls = true;
    player.autoplay = true;
    player.playsInline = true;
    player.preload = 'metadata';
    player.poster = video.thumbnail || '';
    const source = document.createElement('source');
    source.src = video.stream;
    source.type = /\.webm$/i.test(video.stream) ? 'video/webm' : /\.ogv$/i.test(video.stream) ? 'video/ogg' : 'video/mp4';
    player.appendChild(source);
    player.onerror = () => playbackFallback(container, video);
    container.appendChild(player);
  }
  function playbackFallback(container, video) {
    container.innerHTML = '';
    const frame = document.createElement('iframe');
    frame.src = 'https://archive.org/embed/' + encodeURIComponent(video.identifier);
    frame.title = video.title + ' — Internet Archive player';
    frame.allow = 'autoplay; fullscreen; picture-in-picture';
    frame.allowFullscreen = true;
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    container.appendChild(frame);
    const link = document.createElement('a');
    link.href = video.original;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'Open item on Internet Archive ↗';
    link.className = 'archive-fallback-link';
    container.appendChild(link);
  }
  function openWatch(video) {
    state.current = video;
    $('contentView').classList.add('hidden');
    $('shortsView').classList.add('hidden');
    $('theater').classList.remove('hidden');
    $('watchTitle').textContent = video.title;
    $('watchSource').textContent = 'INTERNET ARCHIVE · ' + (video.format || 'VIDEO');
    $('watchMeta').textContent = [video.creator, video.views ? compact(video.views) + ' downloads' : '', video.duration ? duration(video.duration) : '', video.published].filter(Boolean).join(' · ');
    $('watchDescription').textContent = video.description || 'No description supplied for this Archive item.';
    $('watchSubjects').innerHTML = (video.subjects || []).slice(0,12).map(subject => '<span class="subject-tag">' + esc(subject) + '</span>').join('');
    $('originalLink').href = video.original;
    $('saveCurrent').textContent = saved.has(video.id) ? '♥ Saved' : '♡ Save';
    document.querySelectorAll('.aspect-button').forEach(b => b.classList.toggle('active', b.dataset.aspect === '16:9'));
    mountPlayer(video, $('playerFrame'));
    library.set(video.id, video);
    history = [video, ...history.filter(item => item.id !== video.id)].slice(0,100);
    writeStore('quietfeed:history', history);
    renderUpNext();
    window.scrollTo({top:0,behavior:'instant'});
  }
  function toggleSave(id) {
    if (saved.has(id)) { saved.delete(id); notify('Removed from saved videos'); }
    else {
      const video = library.get(id) || state.results.find(item => item.id === id);
      if (!video) return;
      library.set(id, video);
      saved.add(id);
      notify('Saved to this browser');
    }
    writeStore('quietfeed:saved', [...saved].map(key => library.get(key)).filter(Boolean));
    if (state.current?.id === id) $('saveCurrent').textContent = saved.has(id) ? '♥ Saved' : '♡ Save';
    if (state.view === 'saved') loadFeed({reset:true}); else renderGrid();
  }
  function changeView(view) {
    state.requestId++;
    state.loading = false;
    state.view = view;
    state.query = '';
    state.category = '';
    state.sort = 'downloads desc';
    $('searchInput').value = '';
    $('theater').classList.add('hidden');
    $('shortsView').classList.add('hidden');
    $('contentView').classList.remove('hidden');
    document.querySelectorAll('.nav-item,.mobile-nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    const titles = {
      home:['Discover','Explore playable films, documentaries, animation and rare footage.','THE INTERNET ARCHIVE'],
      shorts:['Short videos','Short-form videos found in the Internet Archive catalog.','ARCHIVE CLIPS'],
      saved:['Saved','Your private watchlist, stored only in this browser.','YOUR LIBRARY'],
      history:['History','Continue watching items opened on this device.','YOUR LIBRARY']
    };
    heading(...(titles[view] || titles.home));
    $('sidebar').classList.remove('open');
    document.body.classList.remove('menu-open');
    $('menuToggle').setAttribute('aria-expanded','false');
    if (view === 'shorts') { showShorts(); return; }
    loadFeed({reset:true});
  }
  async function search(query) {
    const value = query.trim();
    if (!value) return;
    state.requestId++;
    state.loading = false;
    state.view = 'home';
    state.query = value;
    state.category = '';
    $('theater').classList.add('hidden');
    $('shortsView').classList.add('hidden');
    $('contentView').classList.remove('hidden');
    document.querySelectorAll('.nav-item,.mobile-nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === 'home'));
    heading('Search results', 'Matches from the Internet Archive catalogue for “' + value + '”.', 'INTERNET ARCHIVE');
    $('sidebar').classList.remove('open');
    document.body.classList.remove('menu-open');
    $('menuToggle').setAttribute('aria-expanded','false');
    await loadFeed({reset:true});
  }
  async function showShorts() {
    $('contentView').classList.add('hidden');
    $('theater').classList.add('hidden');
    $('shortsView').classList.remove('hidden');
    $('shortPlayer').innerHTML = '<div class="short-loading">Finding short videos in the Archive…</div>';
    const prior = state.query;
    state.query = state.shortTopic === 'all' ? '' : state.shortTopic;
    state.category = '';
    try {
      const result = await fetchArchivePage(1);
      state.shorts = result.videos.filter(v => v.duration > 0 && v.duration <= 90);
      state.shortIndex = 0;
      if (!state.shorts.length) {
        $('shortPlayer').innerHTML = '<div class="short-loading">No short playable videos were found for this topic. The Archive is primarily a long-form collection.</div>';
        $('shortCounter').textContent = 'Try another topic';
      } else renderShort();
    } catch {
      $('shortPlayer').innerHTML = '<div class="short-loading">Internet Archive is temporarily unavailable.</div>';
      $('shortCounter').textContent = '';
    } finally { state.query = prior; }
  }
  function renderShort() {
    const video = state.shorts[state.shortIndex];
    if (!video) return;
    $('shortPlayer').innerHTML = '';
    const player = document.createElement('video');
    player.src = video.stream;
    player.controls = true;
    player.autoplay = true;
    player.playsInline = true;
    player.poster = video.thumbnail;
    player.onerror = () => playbackFallback($('shortPlayer'), video);
    $('shortPlayer').appendChild(player);
    const overlay = document.createElement('div');
    overlay.className = 'short-overlay';
    overlay.innerHTML = '<h3>' + esc(video.title) + '</h3><p>' + esc(video.creator) + ' · Internet Archive</p>';
    $('shortPlayer').appendChild(overlay);
    $('shortCounter').textContent = (state.shortIndex + 1) + ' / ' + state.shorts.length;
  }
  function playbackShortFallback(video) {
    $('shortPlayer').innerHTML = '<div class="short-loading">Could not play this file. <a href="' + esc(video.original) + '" target="_blank" rel="noopener noreferrer">Open on Internet Archive</a></div>';
  }
  function stepShort(delta) {
    if (!state.shorts.length) return;
    state.shortIndex = (state.shortIndex + delta + state.shorts.length) % state.shorts.length;
    renderShort();
  }
  function goBack() {
    if (!$('theater').classList.contains('hidden')) {
      $('theater').classList.add('hidden');
      $('contentView').classList.remove('hidden');
    } else changeView('home');
  }

  document.addEventListener('click', event => {
    const nav = event.target.closest('[data-view]');
    if (nav) { event.preventDefault(); changeView(nav.dataset.view); return; }
    const topic = event.target.closest('[data-category]');
    if (topic) {
      state.requestId++;
      state.loading = false;
      state.view = 'home';
      state.category = topic.dataset.category;
      state.query = '';
      $('theater').classList.add('hidden');
      $('shortsView').classList.add('hidden');
      $('contentView').classList.remove('hidden');
      heading(topic.dataset.category, 'Videos and films from the Archive related to ' + topic.dataset.category.toLowerCase() + '.', 'BROWSE ARCHIVE TOPICS');
      document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === 'home'));
      $('sidebar').classList.remove('open');
      document.body.classList.remove('menu-open');
      $('menuToggle').setAttribute('aria-expanded','false');
      document.querySelectorAll('.mobile-nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === 'home'));
      loadFeed({reset:true});
      return;
    }
    const save = event.target.closest('[data-save-id]');
    if (save) { event.stopPropagation(); toggleSave(save.dataset.saveId); return; }
    const card = event.target.closest('[data-video-id]');
    if (card) { const video = state.results.find(v => v.id === card.dataset.videoId); if (video) openWatch(video); return; }
    const next = event.target.closest('[data-next-id]');
    if (next) { const video = state.related.find(v => v.id === next.dataset.nextId) || state.results.find(v => v.id === next.dataset.nextId); if (video) openWatch(video); }
  });
  $('searchForm').addEventListener('submit', event => { event.preventDefault(); search($('searchInput').value); });
  $('loadMore').addEventListener('click', async () => {
    if (state.loading || !state.hasMore) return;
    state.page++;
    await loadFeed({reset:false});
  });
  $('refreshButton').addEventListener('click', () => state.view === 'shorts' ? showShorts() : loadFeed({reset:true}));
  $('themeToggle').addEventListener('click', () => {
    document.body.classList.toggle('dark');
    const dark = document.body.classList.contains('dark');
    localStorage.setItem('quietfeed:theme', dark ? 'dark' : 'light');
    $('themeIcon').textContent = dark ? '☀' : '☾';
    $('themeLabel').textContent = dark ? 'Light appearance' : 'Dark appearance';
  });
  if (readStore('quietfeed:theme','light') === 'dark') {
    document.body.classList.add('dark');
    $('themeIcon').textContent = '☀';
    $('themeLabel').textContent = 'Light appearance';
  }
  $('menuToggle').addEventListener('click', () => {
    const open = $('sidebar').classList.toggle('open');
    document.body.classList.toggle('menu-open', open);
    $('menuToggle').setAttribute('aria-expanded', String(open));
  });
  $('sidebarBackdrop').addEventListener('click', () => {
    $('sidebar').classList.remove('open');
    document.body.classList.remove('menu-open');
    $('menuToggle').setAttribute('aria-expanded','false');
  });
  $('backButton').addEventListener('click', goBack);
  $('shortsBack').addEventListener('click', () => changeView('home'));
  $('saveCurrent').addEventListener('click', () => state.current && toggleSave(state.current.id));
  // Internet Archive items use their original playback aspect ratio; no artificial crop mode.
  $('shortPrev').addEventListener('click', () => stepShort(-1));
  $('shortNext').addEventListener('click', () => stepShort(1));
  $('shortTopics').addEventListener('click', event => {
    const button = event.target.closest('[data-short-topic]');
    if (!button) return;
    state.shortTopic = button.dataset.shortTopic;
    $('shortTopics').querySelectorAll('button').forEach(item => item.classList.toggle('selected', item === button));
    showShorts();
  });
  $('emptyAction').addEventListener('click', () => changeView('home'));
  document.addEventListener('keydown', event => {
    const tag = document.activeElement?.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable;
    if (event.key === '/' && !typing) { event.preventDefault(); $('searchInput').focus(); }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); $('searchInput').focus(); $('searchInput').select(); }
    if (event.key === 'Escape') {
      if ($('sidebar').classList.contains('open')) {
        $('sidebar').classList.remove('open');
        document.body.classList.remove('menu-open');
        $('menuToggle').setAttribute('aria-expanded','false');
      }
      else if (!$('theater').classList.contains('hidden')) goBack();
    }
    if (!typing && !$('shortsView').classList.contains('hidden')) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowRight') { event.preventDefault(); stepShort(1); }
      if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') { event.preventDefault(); stepShort(-1); }
    }
  });

  // QuietFeed now searches and plays Internet Archive items only.
  loadFeed({reset:true});
})();