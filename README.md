# QuietFeed

QuietFeed is a focused discovery and viewing interface for playable video records in the Internet Archive's public movie catalogue. It is designed as an archival video library, not a creator-driven social network or short-form video feed.

## Run locally

No build step, package manager, API key, or account is required.

    git clone https://github.com/rahilanw4r/quietfeed.git
    cd quietfeed
    python -m http.server 8080

Open http://localhost:8080.

## Product model

QuietFeed uses the Internet Archive's `mediatype:movies` catalogue. That catalogue includes feature films, shorts, documentaries, television, educational recordings, animation, historical footage, and other moving-image material. It is not a dedicated short-video platform and does not provide a universal vertical-video feed.

The interface therefore prioritizes:
- Finding films and recordings by title, creator, subject, and description.
- Browsing archive-relevant subjects rather than copying social-video categories.
- Clear item context: creator, date, duration, subjects, and source.
- Stable long-form playback with a direct link to the original Archive item.
- Related catalogue records based on shared subjects, creators, and collections.
- A private saved list and local watch history.

## How it works

1. Search the Internet Archive Advanced Search API, restricted to `mediatype:movies`.
2. Resolve candidate item metadata and available files through the public Metadata API.
3. Prefer browser-compatible MP4/M4V derivatives, then WebM and Ogg video, ranking available derivatives by reported resolution and file size.
4. Stream the selected file directly from the Archive's `/download/{identifier}/{filename}` endpoint using the browser's native video element.
5. Fall back to the Internet Archive embedded player if direct playback fails.
6. Load related items from Archive metadata rather than engagement-based social recommendations.

The default feed is sorted by recently added Archive records. Users can also sort by downloads, publication date, or title. Archive download counts are not presented as views.

## Features

- Search and browse public Internet Archive movie records.
- Archive-oriented subject navigation.
- Sort by recently added, most downloaded, publication date, and title.
- Responsive video discovery grid.
- Native HTML5 playback with an Internet Archive player fallback.
- Related items based on shared catalogue metadata.
- Browser-local saved items and watch history.
- Light and dark appearance.
- No sign-in, analytics, tracking backend, or media rehosting.

## Limitations

- Internet Archive is a preservation library, not a modern creator-first video platform. Metadata quality and availability vary by item.
- Only items with a browser-compatible video derivative are shown. Some records may contain video files that a given browser cannot play directly.
- Playback speed and availability depend on Internet Archive infrastructure, the user's connection, item restrictions, and browser codec support.
- Some items have incomplete titles, dates, creators, descriptions, or thumbnails.
- Related results are metadata-based catalogue matches, not personalized recommendations.
- Saved items and history are stored only in the current browser.

## Privacy

- No registration or sign-in.
- No QuietFeed account system or analytics.
- Saved items, watch history, and appearance preference stay in this browser's local storage.
- Search and media requests go directly from the browser to Internet Archive.

## Keyboard shortcuts

- `/` — focus search
- `Ctrl/⌘ + K` — focus and select search
- `Enter` or `Space` — open a focused video card
- `Esc` — return from the watch page or close the mobile navigation

## References

- [Internet Archive Advanced Search](https://archive.org/advancedsearch.php)
- [Internet Archive Metadata API](https://archive.org/developers/md-read.html)
- [Internet Archive metadata documentation](https://internetarchive.readthedocs.io/en/stable/metadata.html)

## License

MIT. See LICENSE.
