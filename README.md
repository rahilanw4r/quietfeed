# QuietFeed

QuietFeed is an account-free video discovery and watching website powered exclusively by the Internet Archive. Search the Archive's public movie catalog, browse topics, and watch playable files directly in the site.

## Run locally

No build step, package manager, API key, or account is required.

    git clone https://github.com/rahilanw4r/quietfeed.git
    cd quietfeed
    python -m http.server 8080

Open http://localhost:8080. You can also serve the repository with any static web host.

## How discovery and playback work

1. QuietFeed searches the Internet Archive Advanced Search API, restricted to `mediatype:movies`.
2. It requests each candidate item's public metadata and checks the available file list.
3. It only displays an item after finding a browser-playable MP4, WebM, or Ogg video file.
4. The watch page streams that file from the Archive's public `/download/{identifier}/{filename}` endpoint using the browser's native HTML5 video player.
5. Thumbnails use the Archive's public item image service; the original item page remains available as a fallback.

Search supports item titles, creators, descriptions, and subjects. Browse topics use the same Archive metadata index. The home feed defaults to most-downloaded items; sorting also supports recently added, release date, and title. Pagination fetches more catalog records as needed.

The app reads public metadata only. It does not scrape third-party platforms, proxy media, rehost videos, or require an Internet Archive account.

## Features

- Automatic Internet Archive video discovery on page load.
- Search by title, creator-related metadata, description, and subject.
- Topic browsing, sorting, and pagination.
- Native in-page video playback for supported files.
- Up next recommendations from the current result set.
- Browser-local saved videos and watch history.
- Light and dark appearance.
- Responsive desktop and mobile layout.
- No login, account system, analytics, or QuietFeed backend.

## Important limitations

- **The catalog is not equivalent to YouTube.** The Internet Archive is a preservation library, not a modern creator-first social video network. Search quality, upload recency, metadata completeness, and available genres vary significantly.
- **Only playable items appear.** An Archive record may contain a video in an unsupported format, a restricted file, or no direct browser-playable derivative. QuietFeed skips records for which it cannot identify a supported file.
- **Playback depends on the Archive.** Files are streamed directly from Internet Archive servers. Network congestion, item restrictions, deleted files, browser codec support, and Archive service availability can affect playback.
- **Download counts are not views.** QuietFeed labels the Archive's download metric as downloads.
- **Short clips are best-effort.** The Shorts/Short videos section filters catalog entries to clips of 90 seconds or less. The Archive does not provide a reliable universal vertical-video feed, so this is not a TikTok-style recommendation system.
- **No live streams.** Internet Archive catalog videos are not a live-stream source, so the former Live section and other-platform feeds have been removed.

## Privacy

- No registration or sign-in.
- No QuietFeed account system or analytics.
- Saved videos, watch history, and theme preference stay in this browser's local storage.
- Search and metadata requests go directly from the browser to Internet Archive.
- The Archive receives normal connection metadata when you search or stream its content.

## Deployment

The repository includes a GitHub Pages workflow. Enable GitHub Pages in repository settings and select GitHub Actions as the build/deployment source. Every push to main will publish the static site.

## Keyboard shortcuts

- `/` — focus search
- `↑` / `↓` or `←` / `→` — previous/next short clip
- `Esc` — return from the theater view

## References

- [Internet Archive Advanced Search](https://archive.org/advancedsearch.php)
- [Internet Archive Metadata API](https://archive.org/developers/md-read.html)
- [Internet Archive file and item documentation](https://internetarchive.readthedocs.io/en/stable/metadata.html)

## License

MIT. See LICENSE.
