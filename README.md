# QuietFeed

QuietFeed is a minimal, account-free video discovery and watching website. It discovers public videos automatically; it is not a link-pasting application.

## Run locally

No build step, package manager, API key, or account is required.

    git clone https://github.com/rahilanw4r/quietfeed.git
    cd quietfeed
    python -m http.server 8080

Open http://localhost:8080. You can also serve the repository with any static web host.

## Public sources

- **YouTube (Invidious community instances)** — anonymous best-effort trending and keyword search, short-duration discovery, and YouTube's privacy-enhanced embed player. This relies on independently operated public instances; availability, CORS, indexing, and rate limits vary. It is not an official YouTube API integration.
- **PeerTube / SepiaSearch** — public federated video discovery, search, trending-sorted results, short-duration filtering, and live-video filtering. Playback uses the originating PeerTube instance's public embed player.
- **Internet Archive** — public movie metadata search followed by an item metadata lookup. QuietFeed only adds items for which it finds an MP4 file and uses the Archive's public download URL for HTML5 playback.

No account is required. Saved videos, watch history, and the theme preference are stored in the current browser's local storage. They are not synchronized between devices.

## Platform coverage and honest limitations

QuietFeed separates feed discovery from embedding. A platform can allow an individual public post to be embedded without exposing a searchable public feed.

- **YouTube:** anonymous discovery currently uses community-operated Invidious instances as a best-effort provider. The official YouTube Data API is the more stable integration path, but requires a developer API key and has quota limits.
- **Twitch:** public live-stream discovery through the official Helix API requires an app or user access token. A static anonymous site cannot safely mint an app token because that requires a client secret.
- **X:** recent post search requires X developer credentials. It is not an anonymous public video-search API.
- **Instagram and Facebook:** public post/video embedding is possible through Meta's oEmbed APIs, but oEmbed resolves a known public URL; it does not discover a global searchable video feed.
- **TikTok:** public video embeds resolve known videos; there is no unrestricted anonymous global discovery API suitable for this static site.
- **Kick:** no stable, documented anonymous global discovery API is integrated. Unofficial endpoints are deliberately not treated as a dependable provider.

QuietFeed currently provides automatic feeds from YouTube (best-effort community index), PeerTube, and Internet Archive. It does not label the other services as active feeds until a supported discovery integration exists.

PeerTube is federated: results depend on the SepiaSearch index and the availability, embed policy, and media configuration of each originating instance. Some instances can become unavailable or refuse embedding. When the embed fails, the watch view offers the original source link. Internet Archive availability and MP4 derivatives also depend on each item's metadata and files.

Shorts are selected from PeerTube videos with a duration of 90 seconds or less. The source API does not provide a reliable, universal portrait-orientation flag, so the feed cannot guarantee every result was originally filmed vertically. The 9:16 theater option changes the viewing frame; it does not transcode the source video.

View counts are shown only when the source supplies them. Internet Archive exposes download counts, which are labelled as downloads rather than views.

## Privacy

- No registration or sign-in.
- No QuietFeed account system or analytics.
- Saved and history data remain in browser local storage.
- Search requests go directly from the browser to PeerTube's SepiaSearch index, public Invidious instances, and Internet Archive.
- External video embeds and media hosts may receive normal connection metadata from your browser.

## Deployment

The repository includes a GitHub Pages workflow. Enable GitHub Pages in repository settings and select GitHub Actions as the build/deployment source. Every push to main will publish the static site.

## Keyboard shortcuts

- / — focus search
- ↑ / ↓ or ← / → — previous/next short
- Esc — return from the theater view

## License

MIT. See LICENSE.
