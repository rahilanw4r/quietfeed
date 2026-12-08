(() => {
  'use strict';

  const SEARCH_API = 'https://archive.org/advancedsearch.php';
  const META_API = 'https://archive.org/metadata/';
  const PAGE_SIZE = 24;
  const $ = id => document.getElementById(id);
  const state = {
    view: 'home', query: '', category: '', page: 1,
    results: [], current: null, related: [], relatedRequest: 0,
    loading: false, hasMore: true, requestId: 0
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
    if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text);
    const parts = text.split(':').map(Number);
    if (parts.some(part => !Number.isFinite(part))) return 0;
    return parts.reduce((total, part) => total * 60 + part, 0);
  }
  function compact(value) {
    const n = Number(value || 0);
    return n >= 1e6 ? (n/1e6).toFixed(1).replace(/\.0$/,'') + 'M' : n >= 1e3 ? (n/1e3).toFixed(1).replace(/\.0$/,'') + 'K' : n ? n.toLocaleString() : '';
  }
  function searchQueries() {
    const clean = [state.query, state.category].filter(Boolean).join(' ')
      .normalize('NFKC').replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!clean) return ['mediatype:movies'];
    // Generic words describe the request, not the film title.
    const tokens = clean.split(/\s+/).filter(token =>
      !/^(the|a|an|movie|movies|film|films|video|videos|full|watch|online)$/i.test(token)
    ).slice(0, 8);
    if (!tokens.length) return ['mediatype:movies'];
    const phrase = '"' + tokens.join(' ').replace(/"/g, '') + '"';
    const tokenOr = tokens.map(token => 'title:' + token).join(' OR ');
    const tokenAnd = tokens.map(token => 'title:' + token).join(' AND ');
    const broadFields = ['title','creator','subject','description','identifier']
      .flatMap(field => tokens.map(token => field + ':' + token));
    // Run progressively broader searches, while keeping every pass within
    // the movie catalogue and deduplicating identifiers downstream.
    return [...new Set([
      'mediatype:movies AND title:' + phrase,
      'mediatype:movies AND (' + tokenAnd + ')',
      'mediatype:movies AND (' + tokenOr + ')',
      'mediatype:movies AND (' + broadFields.join(' OR ') + ')'
    ])];
  }
  function playableFiles(files) {
    return (files || []).filter(file => {
      const name = String(file.name || '').toLowerCase();
      const format = String(file.format || '').toLowerCase();
      return !file.private && /\.(mp4|m4v|webm|ogv)$/.test(name) &&
        !/(sample|spectrogram|thumbnail|_thumb|_small)/.test(name) &&
        !/(metadata|item tile|spectrogram|thumbnail)/.test(format);
    }).sort((a,b) => {
      const codecRank = file => /\.(mp4|m4v)$/i.test(file.name || '') ? 0 : /\.webm$/i.test(file.name || '') ? 1 : 2;
      const quality = file => {
        const name = String(file.name || '').toLowerCase();
        const named = name.match(/(?:^|[_-])(2160|1440|1080|720|480|360)p(?:[_-]|\.)/);
        if (named) return Number(named[1]);
        const width = Number(file.width || 0);
        const height = Number(file.height || 0);
        if (width && height) return Math.round(Math.sqrt(width * height));
        const bitrate = name.match(/_(\d+)kb(?:ps)?\./);
        return bitrate ? Number(bitrate[1]) / 2.5 : 0;
      };
      return codecRank(a) - codecRank(b) ||
        quality(b) - quality(a) ||
        Number(b.size || 0) - Number(a.size || 0);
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
  function fallbackArchiveItem(item) {
    if (item.mediatype && !String(item.mediatype).toLowerCase().includes('movies')) return null;
    const asList = value => (Array.isArray(value) ? value : value ? [value] : []).map(v => String(v).trim()).filter(Boolean);
    const identifier = String(item.identifier || '');
    if (!identifier) return null;
    return {
      id:'ia:' + identifier, source:'Internet Archive',
      identifier, title:item.title || identifier,
      creator:Array.isArray(item.creator) ? item.creator.join(', ') : (item.creator || 'Unknown creator'),
      duration:parseDuration(item.runtime || 0),
      views:Number(item.downloads || 0),
      thumbnail:'https://archive.org/services/img/' + encodeURIComponent(identifier),
      thumbnailFallback:'',
      accessRestricted:Boolean(item.accessRestricted),
      stream:'',
      original:'https://archive.org/details/' + encodeURIComponent(identifier),
      description:String(item.description || '').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').slice(0,1800),
      published:item.year || item.date || item.publicdate || '',
      license:'',
      subjects:asList(item.subject).slice(0,16),
      collections:asList(item.collection).slice(0,8),
      mediatype:['movies'],
      language:[],
      date:item.date || item.year || '',
      format:'Archive player',
      fileSize:0,
      isLive:false
    };
  }
  async function resolveItem(item) {
    try {
      const response = await fetch(META_API + encodeURIComponent(item.identifier), {signal:AbortSignal.timeout(10000)});
      if (!response.ok) return fallbackArchiveItem({...item, accessRestricted:response.status === 401 || response.status === 403});
      const record = await response.json();
      if (!record.metadata) return fallbackArchiveItem(item);
      const files = Array.isArray(record.files) ? record.files : [];
      const restrictedVideoFiles = files.some(candidate => candidate.private &&
        /\.(mp4|m4v|webm|ogv|ogg|avi|mkv|mov|mpeg|mpg|m2v|flv|wmv|ts|m2ts|3gp)$/i.test(String(candidate.name || '')));
      const directFile = playableFiles(files)[0] || null;
      // Internet Archive movie items can contain formats browsers cannot play
      // natively. Keep the catalogue record and use Archive's own embedded player.
      const archiveVideoFile = files.find(candidate =>
        !candidate.private && /\.(mp4|m4v|webm|ogv|ogg|avi|mkv|mov|mpeg|mpg|m2v|flv|wmv|ts|m2ts|3gp)$/i.test(String(candidate.name || '')) &&
        !/(sample|spectrogram|thumbnail|_thumb|_small)/i.test(String(candidate.name || ''))
      );
      if (!directFile && !archiveVideoFile && String(record.metadata.mediatype || '').toLowerCase() !== 'movies') return null;
      const file = directFile || archiveVideoFile;
      const meta = record.metadata;
      const imageFiles = files.filter(candidate => {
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
      const thumbnail = bestThumbnail ? fileURL(item.identifier, bestThumbnail.name) : fallbackThumbnail;
      const creator = meta.creator || meta.contributor || 'Unknown creator';
      const asList = value => (Array.isArray(value) ? value : value ? [value] : []).map(v => String(v).trim()).filter(Boolean);
      const directPlayback = Boolean(directFile);
      return {
        id:'ia:' + item.identifier, source:'Internet Archive',
        identifier:item.identifier, title:item.title || meta.title || item.identifier,
        creator:Array.isArray(creator) ? creator.join(', ') : creator,
        duration:parseDuration((file && file.length) || meta.runtime || 0),
        views:Number(item.downloads || 0),
        thumbnail, thumbnailFallback:bestThumbnail ? fallbackThumbnail : '',
        accessRestricted:Boolean((restrictedVideoFiles && !directFile) || meta['access-restricted-item'] || meta.access === 'restricted' || meta.access_restricted === true),
        stream:directPlayback ? fileURL(item.identifier, directFile.name) : '',
        original:'https://archive.org/details/' + encodeURIComponent(item.identifier),
        description:String(item.description || meta.description || '').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').slice(0,1800),
        published:item.year || meta.year || meta.date || '',
        license:meta.licenseurl || meta.rights || '',
        subjects:asList(meta.subject).slice(0,16),
        collections:asList(meta.collection).slice(0,8),
        mediatype:asList(meta.mediatype),
        language:asList(meta.language).slice(0,5),
        date:meta.date || meta.year || '',
        format:directPlayback ? (directFile.format || directFile.name.split('.').pop().toUpperCase()) : 'Archive player',
        fileSize:Number((file && file.size) || 0),
        isLive:false
      };
    } catch { return fallbackArchiveItem(item); }
  }
  async function fetchArchivePage(page) {
    const queries = searchQueries();
    const searches = await Promise.all(queries.map(async (query, index) => {
      const params = new URLSearchParams();
      params.set('q', query);
      ['identifier','title','creator','year','downloads','description','subject','publicdate','mediatype','format','date','runtime','collection'].forEach(field => params.append('fl[]', field));
      params.set('rows', '30');
      params.set('page', String(page));
      params.set('output', 'json');
      try {
        const response = await fetch(SEARCH_API + '?' + params.toString(), {signal:AbortSignal.timeout(18000)});
        if (!response.ok) return {index, docs:[], total:0, failed:true};
        const data = await response.json();
        return {index, docs:data.response?.docs || [], total:Number(data.response?.numFound || 0)};
      } catch {
        return {index, docs:[], total:0, failed:true};
      }
    }));
    if (searches.every(batch => batch.failed)) throw new Error('All Internet Archive search queries failed.');
    const unique = new Map();
    searches.sort((a,b) => a.index - b.index).forEach(batch => {
      batch.docs.forEach(doc => {
        if (!doc.identifier) return;
        const existing = unique.get(doc.identifier);
        if (!existing) unique.set(doc.identifier, {...doc, _searchRank:batch.index});
        else existing._searchRank = Math.min(existing._searchRank, batch.index);
      });
    });
    const normalized = cleanSearchText(state.query);
    const docs = [...unique.values()].sort((a,b) =>
      titleMatchScore(b.title, normalized) - titleMatchScore(a.title, normalized) ||
      a._searchRank - b._searchRank ||
      Number(b.downloads || 0) - Number(a.downloads || 0)
    ).slice(0, 36);
    const videos = await withLimit(docs, 12, async doc => {
      const video = await resolveItem(doc);
      return video ? {...video, _searchRank:doc._searchRank} : null;
    });
    videos.sort((a,b) =>
      titleMatchScore(b.title, normalized) - titleMatchScore(a.title, normalized) ||
      a._searchRank - b._searchRank ||
      b.views - a.views
    );
    return {videos, total:Math.max(0,...searches.map(batch => batch.total)), rawCount:docs.length};
  }
  function cleanSearchText(value) {
    return String(value || '').normalize('NFKC').toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu,' ').replace(/\s+/g,' ').trim();
  }
  function titleMatchScore(title, query) {
    const normalized = cleanSearchText(query);
    const words = normalized.split(/\s+/).filter(word =>
      word && !/^(the|a|an|movie|movies|film|films|video|videos|full|watch|online)$/i.test(word)
    );
    const phrase = words.join(' ');
    if (!phrase) return 0;
    const candidate = cleanSearchText(title);
    if (candidate === phrase) return 1000;
    if (candidate.startsWith(phrase)) return 850;
    if (candidate.includes(phrase)) return 750;
    const hits = words.filter(word => candidate.includes(word)).length;
    return words.length ? Math.round(hits / words.length * 600) : 0;
  }
  function showSkeletons() {
    $('videoGrid').innerHTML = Array.from({length:9}, () => '<div class="video-card skeleton"><div class="thumbnail-wrap"></div><div class="card-details"><div class="source-avatar"></div><div class="card-copy"><div class="card-title"></div><div class="card-creator"></div></div></div></div>').join('');
    $('emptyState').classList.add('hidden');
    $('loadMoreWrap').classList.add('hidden');
  }
  function heading(title, subtitle, eyebrow='INTERNET ARCHIVE VIDEO LIBRARY') {
    $('pageTitle').textContent = title;
    $('pageSubtitle').textContent = subtitle;
  }
  function renderCard(video) {
    const stats = video.views ? compact(video.views) + ' downloads' : 'Internet Archive';
    return '<article class="video-card" data-video-id="' + esc(video.id) + '" tabindex="0" role="button" aria-label="Watch ' + esc(video.title) + '">' +
      '<div class="thumbnail-wrap"><img loading="lazy" decoding="async" src="' + esc(video.thumbnail) + '"' + (video.thumbnailFallback ? ' data-fallback="' + esc(video.thumbnailFallback) + '"' : '') + ' alt="" onerror="if(this.dataset.fallback){this.src=this.dataset.fallback;delete this.dataset.fallback}else{this.remove()}">' +
      (video.duration ? '<span class="duration">' + duration(video.duration) + '</span>' : '') + (video.accessRestricted ? '<span class="access-label">SIGN-IN REQUIRED</span>' : '') + '</div>' +
      '<div class="card-details"><div class="source-avatar">IA</div><div class="card-copy"><p class="card-title">' + esc(video.title) + '</p><div class="card-creator">' + esc(video.creator) + '</div><div class="card-stats">' + stats + (video.published ? ' · ' + esc(video.published) : '') + '</div></div>' +
      '<button class="card-menu" data-save-id="' + esc(video.id) + '" aria-label="Save video" title="Save video">' + (saved.has(video.id) ? '♥' : '♡') + '</button></div></article>';
  }
  function renderGrid() {
    const list = state.results;
    $('videoGrid').innerHTML = list.map(renderCard).join('');
    $('emptyState').classList.toggle('hidden', list.length > 0);
    $('loadMoreWrap').classList.toggle('hidden', !state.hasMore || state.view === 'saved' || state.view === 'history');
  }
  async function loadFeed({reset=true}={}) {
    if (state.loading) return;
    state.loading = true;
    const requestId = ++state.requestId;
    const loadButton = $('loadMore');
    if (loadButton) {
      loadButton.disabled = true;
      loadButton.textContent = 'Loading…';
    }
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
      if (loadButton) { loadButton.disabled = false; loadButton.textContent = 'Load more'; }
      return;
    }
    try {
      const additions = [];
      let scannedPages = 0;
      let total = 0;
      // Some Archive search pages contain metadata records with no browser-playable
      // file. Keep advancing until we find a useful batch or reach the catalogue end.
      while (state.hasMore && additions.length < PAGE_SIZE && scannedPages < 2) {
        const page = state.page;
        const result = await fetchArchivePage(page);
        if (requestId !== state.requestId) return;
        total = result.total;
        result.videos.forEach(video => library.set(video.id, video));
        const known = new Set([...state.results, ...additions].map(video => video.id));
        additions.push(...result.videos.filter(video => !known.has(video.id)));
        state.page = page + 1;
        state.hasMore = result.rawCount > 0 && page * PAGE_SIZE < total;
        scannedPages++;
        if (!result.rawCount) state.hasMore = false;
      }
      if (requestId !== state.requestId) return;
      state.results = reset ? additions : [...state.results, ...additions];
      if (!state.results.length) {
        $('emptyTitle').textContent = 'No videos found';
        $('emptyText').textContent = total
          ? 'These Archive records could not be opened as videos. Try another search.'
          : 'No Internet Archive movie records matched this search. Try a broader title or topic.';
      }
    } catch (error) {
      if (requestId !== state.requestId) return;
      if (reset || !state.results.length) {
        $('emptyTitle').textContent = 'Internet Archive is temporarily unavailable';
        $('emptyText').textContent = 'The Archive search service did not respond. Check your connection and retry.';
      } else notify('Could not load more videos. Try again.');
    } finally {
      if (requestId === state.requestId) {
        state.loading = false;
        if (loadButton) { loadButton.disabled = false; loadButton.textContent = 'Load more'; }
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
      $('upNextList').innerHTML = items.map(v => '<button type="button" class="next-item" data-next-id="' + esc(v.id) + '"><span class="next-thumb"><img loading="lazy" decoding="async" src="' + esc(v.thumbnail) + '"' + (v.thumbnailFallback ? ' data-fallback="' + esc(v.thumbnailFallback) + '"' : '') + ' alt="" onerror="if(this.dataset.fallback){this.src=this.dataset.fallback;delete this.dataset.fallback}else{this.remove()}"></span><span class="next-copy"><span class="next-title">' + esc(v.title) + '</span><span class="next-sub">' + esc(v.creator) + '</span><span class="next-reason">' + esc(v.relatedReason) + '</span></span></button>').join('') || '<div class="related-status">No close catalogue matches were found for this item.</div>';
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
    params.set('rows', '18');
    params.set('page', '1');
    params.set('output', 'json');
    params.append('sort[]', 'downloads desc');
    const response = await fetch(SEARCH_API + '?' + params.toString(), {signal:AbortSignal.timeout(18000)});
    if (!response.ok) throw new Error('Related Archive search failed');
    const data = await response.json();
    const docs = (data.response?.docs || []).filter(item => item.identifier !== video.identifier);
    const candidates = await withLimit(docs, 6, resolveItem);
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
    if (video.accessRestricted) {
      const message = document.createElement('div');
      message.className = 'player-placeholder';
      message.textContent = 'This item has restricted video files. Sign in or request access on Internet Archive if the item owner permits it.';
      container.appendChild(message);
      const accessLink = document.createElement('a');
      accessLink.href = video.original;
      accessLink.target = '_blank';
      accessLink.rel = 'noopener noreferrer';
      accessLink.textContent = 'Open item on Internet Archive ↗';
      accessLink.className = 'archive-fallback-link';
      container.appendChild(accessLink);
      return;
    }
    if (!video.stream) { playbackFallback(container, video); return; }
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
    $('theater').classList.remove('hidden');
    $('watchTitle').textContent = video.title;
    $('watchSource').textContent = 'INTERNET ARCHIVE · ' + (video.format || 'VIDEO');
    $('watchMeta').textContent = [video.creator, video.views ? compact(video.views) + ' downloads' : '', video.duration ? duration(video.duration) : '', video.published].filter(Boolean).join(' · ');
    $('watchDescription').textContent = (video.accessRestricted ? 'This item appears to contain access-restricted video files. QuietFeed cannot bypass Internet Archive sign-in or permissions. Open the original Archive item and sign in if you are authorized.\\n\\n' : '') + (video.description || 'No description supplied for this Archive item.');
    $('watchSubjects').innerHTML = (video.subjects || []).slice(0,12).map(subject => '<span class="subject-tag">' + esc(subject) + '</span>').join('');
    $('originalLink').href = video.original;
    $('originalLink').textContent = video.accessRestricted ? 'Sign in / view on Archive ↗' : '↗ Original source';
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
    $('searchInput').value = '';
    $('theater').classList.add('hidden');
    $('contentView').classList.remove('hidden');
    document.querySelectorAll('.nav-item,.mobile-nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    const titles = {
      home:['Discover','Explore films, documentaries, animation, educational recordings and historical footage.','THE INTERNET ARCHIVE'],
      saved:['Saved','Your private watchlist, stored only in this browser.','YOUR LIBRARY'],
      history:['History','Items you have opened on this device.','YOUR LIBRARY']
    };
    heading(...(titles[view] || titles.home));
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
    $('contentView').classList.remove('hidden');
    document.querySelectorAll('.nav-item,.mobile-nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === 'home'));
    heading('Search results', 'Matches from the Internet Archive catalogue for “' + value + '”.', 'INTERNET ARCHIVE');
    await loadFeed({reset:true});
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
    const save = event.target.closest('[data-save-id]');
    if (save) { event.stopPropagation(); toggleSave(save.dataset.saveId); return; }
    const card = event.target.closest('[data-video-id]');
    if (card) { const video = state.results.find(v => v.id === card.dataset.videoId); if (video) openWatch(video); return; }
    const next = event.target.closest('[data-next-id]');
    if (next) { const video = state.related.find(v => v.id === next.dataset.nextId) || state.results.find(v => v.id === next.dataset.nextId); if (video) openWatch(video); }
  });
  $('searchForm').addEventListener('submit', event => { event.preventDefault(); search($('searchInput').value); });
  $('loadMore').addEventListener('click', () => {
    if (state.loading || !state.hasMore) return;
    loadFeed({reset:false});
  });
  $('refreshButton').addEventListener('click', () => loadFeed({reset:true}));
  function syncThemeControl() {
    const dark = document.body.classList.contains('dark');
    $('themeIcon').textContent = dark ? '☀' : '☾';
    $('themeToggle').title = dark ? 'Switch to light appearance' : 'Switch to dark appearance';
    $('themeToggle').setAttribute('aria-label', $('themeToggle').title);
  }
  $('themeToggle').addEventListener('click', () => {
    document.body.classList.toggle('dark');
    localStorage.setItem('quietfeed:theme', document.body.classList.contains('dark') ? 'dark' : 'light');
    syncThemeControl();
  });
  if (readStore('quietfeed:theme','light') === 'dark') document.body.classList.add('dark');
  syncThemeControl();
  $('backButton').addEventListener('click', goBack);
  $('saveCurrent').addEventListener('click', () => state.current && toggleSave(state.current.id));
  $('emptyAction').addEventListener('click', () => changeView('home'));
  document.addEventListener('keydown', event => {
    const tag = document.activeElement?.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable;
    if (event.key === '/' && !typing) { event.preventDefault(); $('searchInput').focus(); }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); $('searchInput').focus(); $('searchInput').select(); }
    if (event.key === 'Escape') {
      if (!$('theater').classList.contains('hidden')) goBack();
    }
    if (!typing && (event.key === 'Enter' || event.key === ' ') && event.target.closest('.video-card') && !event.target.closest('button')) {
      event.preventDefault();
      const card = event.target.closest('.video-card');
      const video = state.results.find(item => item.id === card.dataset.videoId);
      if (video) openWatch(video);
    }
  });

  // QuietFeed now searches and plays Internet Archive items only.
  loadFeed({reset:true});
})();