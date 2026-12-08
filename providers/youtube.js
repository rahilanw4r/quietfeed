(() => {
  'use strict';
  const INSTANCES_API = 'https://api.invidious.io/instances.json?sort_by=api';
  const FALLBACKS = [
    'https://inv.nadeko.net',
    'https://invidious.nerdvpn.de',
    'https://invidious.privacyredirect.com',
    'https://inv.tux.pizza'
  ];
  let cachedInstances = null;
  let cachedAt = 0;

  async function instances() {
    if (cachedInstances && Date.now() - cachedAt < 30 * 60 * 1000) return cachedInstances;
    let hosts = [];
    try {
      const response = await fetch(INSTANCES_API, { signal: AbortSignal.timeout(5000) });
      if (response.ok) {
        const rows = await response.json();
        hosts = rows.filter(row => row[1]?.api && row[1]?.type === 'https' && row[1]?.cors)
          .map(row => 'https://' + row[0]).slice(0, 12);
      }
    } catch {}
    cachedInstances = [...new Set([...hosts, ...FALLBACKS])].slice(0, 12);
    cachedAt = Date.now();
    return cachedInstances;
  }

  function normalize(item) {
    if (!item || !item.videoId) return null;
    const thumb = (item.videoThumbnails || []).find(x => /maxres|high|medium/.test(x.quality || '')) ||
      (item.videoThumbnails || []).at(-1);
    return {
      id: 'yt:' + item.videoId,
      source: 'YouTube',
      title: item.title || 'Untitled video',
      creator: item.author || 'YouTube creator',
      duration: Number(item.lengthSeconds || 0),
      views: Number(item.viewCount || 0),
      thumbnail: thumb?.url || 'https://i.ytimg.com/vi/' + item.videoId + '/hqdefault.jpg',
      embed: 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(item.videoId),
      original: 'https://www.youtube.com/watch?v=' + encodeURIComponent(item.videoId),
      description: item.description || '',
      published: item.publishedText || '',
      isLive: Boolean(item.liveNow),
      short: Number(item.lengthSeconds || 0) > 0 && Number(item.lengthSeconds || 0) <= 90,
      host: 'https://www.youtube.com'
    };
  }

  async function requestFrom(host, path) {
    const response = await fetch(host + path, { signal: AbortSignal.timeout(9000) });
    if (!response.ok) throw new Error('YouTube community index returned ' + response.status);
    const data = await response.json();
    if (!Array.isArray(data)) throw new Error('Unexpected YouTube index response');
    return data;
  }

  async function fetchVideos({ query = '', page = 1, live = false, shorts = false } = {}) {
    const hosts = await instances();
    const path = query.trim()
      ? '/api/v1/search?' + new URLSearchParams({ q: query.trim(), type: 'video', page: String(page) })
      : '/api/v1/trending?' + new URLSearchParams({ type: 'Default', page: String(page) });
    let lastError;
    for (const host of hosts) {
      try {
        const data = await requestFrom(host, path);
        let videos = data.map(normalize).filter(Boolean);
        if (live) videos = videos.filter(video => video.isLive);
        if (shorts) videos = videos.filter(video => video.short);
        return videos;
      } catch (error) { lastError = error; }
    }
    throw lastError || new Error('No public YouTube community index is available');
  }

  window.QuietFeedYouTube = { fetchVideos };
})();