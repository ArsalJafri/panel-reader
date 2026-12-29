# Contract between the parts

Plain JS ES modules with JSDoc types, no runtime dependencies, no build step, Node 24. Dev
dependencies: `linkedom` (DOM for tests) and `playwright-core` (drives installed Chrome).

| Part | Owns |
| --- | --- |
| extract | `public/js/extract/**`, `test/extract*.test.js`, `test/fixtures/**` |
| server | `server/**`, `scripts/**`, `Dockerfile`, `.dockerignore`, `test/server*.test.js` |
| reader | `public/js/reader/**`, `public/css/reader.css`, `test/reader*.test.js` |
| shell | `public/index.html`, `public/js/{main,api}.js`, `public/js/views/**`, `public/css/{base,shell}.css`, icons, manifest, `test/shell*.test.js` |

`public/css/tokens.css` is shared: read it, do not change it.

## Types

```js
/** @typedef {{src:string, width:number|null, height:number|null}} Page   src is absolute */
/** @typedef {{url:string, label:string, number:number|null}} Chapter     label e.g. "Chapter 2: Heaps" */
/** @typedef {'spread'|'strip'} Mode */
/** @typedef {'rtl'|'ltr'} Direction */
/** @typedef {{
 *   url:string, kind:'chapter'|'series'|'unreadable',
 *   seriesTitle:string, seriesUrl:string|null, label:string, number:number|null,
 *   coverUrl:string|null, pages:Page[], chapters:Chapter[],
 *   prevUrl:string|null, nextUrl:string|null,
 *   reason:null|'no-images'|'needs-javascript'|'login'|'challenge'
 * }} Extracted   chapters are in reading order, oldest first, without duplicates */
```

## extract: `public/js/extract/index.js`

```js
extractPage(html, url, {parse}?) => Extracted
// parse(html) => Document; defaults to the browser's DOMParser
openLink(url, {fetchPage, parse}?) => Promise<{series:NewSeries, chapter:Extracted|null}>
// Series link: chapter is null. Chapter link: also finds the series and its chapter list,
// fetching seriesUrl when the chapter page has no list. Throws LinkError {reason, url}.
loadChapter(url, {fetchPage, parse}?) => Promise<Extracted>    // throws LinkError
guessReading({pages, url, title}) => {mode:Mode, direction:Direction}
normalizeUrl(input) => string   // adds https://, drops #fragment; throws LinkError 'bad-link'
```

`fetchPage(url) => Promise<{html, finalUrl}>` is injected. LinkError reasons: those of
Extracted plus `bad-link`, `not-found`, `blocked`, `unreachable`, and `webtoon` for webtoons.com,
which is refused before anything is fetched.

`NewSeries = {sourceUrl, title, coverUrl, mode, direction, chapters:Chapter[]}`

## server: HTTP API

`server/index.js` starts it; `server/app.js` exports `createApp({passcode, dataDir, fetch?, lookup?})`
returning an `http.Server`, so tests can inject both. Storage sits behind `server/store.js`
(`node:sqlite`), the only file that knows about the database.

JSON in and out except where noted. Anyone may use `GET /api/page`, `/api/picks`,
`POST /api/links`, `POST /api/session` and `GET /api/health`. Every other `/api/*` route is the owner's and needs the session cookie, else 401. Errors: `{error:'<code>'}` with a
fitting status. Any path that is not a file and not `/api/*` returns `index.html`.

| Route | Does |
| --- | --- |
| `GET /api/health` | `{ok:true}`, no cookie needed |
| `GET /api/session` | `{ok:true}` or 401 |
| `POST /api/session` `{passcode}` | sets the cookie, one year; 401 `wrong-passcode`, or 429 `slow-down` after many wrong ones. The right passcode always works |
| `DELETE /api/session` | clears it |
| `GET /api/page?url=` | the page body as `text/plain`, charset kept, header `x-final-url`, compressed when the browser takes gzip. Visitors need an `x-pass` header with a pass for that site, unless it is the site of a pick. Errors for visitors only: 403 `no-pass`, 429 `slow-down`, 429 `busy-today`. For all: 400 `bad-link`, 404 `not-found`, 403 `blocked`, 424 `unreachable` |
| `GET /api/picks` | `{series:[Pick]}`: the series the owner has started, most recent first |
| `GET /api/picks/:id` | Pick with `chapters` |
| `POST /api/links` `{url, keep}` | `{pass}` for the site of that link: for 7 days with `keep:true`, else for 10 minutes to look at it. 429 `links-used` after 3 kept a day, `tries-used` after 10 looked at, `busy-today` |
| `GET /api/series` | `{series:[SeriesSummary], kept}`, most recently read or added first. `kept` is `saved`, `failing` while the last save did not get through, or `none` without a repository |
| `POST /api/series` NewSeries | creates, or on the same `sourceUrl` refreshes cover and chapters and keeps the saved title, mode, direction, offset and progress. Returns Series |
| `GET /api/series/:id` | Series |
| `PATCH /api/series/:id` | any of `{title, coverUrl, mode, direction, offset}`. Returns Series |
| `DELETE /api/series/:id` | 204 |
| `PUT /api/series/:id/progress` | `{chapterUrl, page, pageCount, updatedAt?}`; page is 0-based, `updatedAt` is when it was read, by the server's clock. Older than what is known changes nothing. 204 |
| `GET /api/export` | the whole library as a downloadable JSON file, `{version:1, series:[Series], removed:[{sourceUrl, removedAt}]}` |
| `POST /api/import` | that same file; merges by sourceUrl; the newer progress, settings or removal wins. `{imported:n}` |

```js
SeriesSummary = {id, sourceUrl, title, coverUrl, mode, direction, offset, chapterCount,
                 addedAt, changedAt, lastReadAt, last:null|Progress}
Series = SeriesSummary & {chapters:Chapter[], progress:Progress[]}
Pick = {id, sourceUrl, title, coverUrl, mode, direction, offset, chapterCount, at:null|Chapter}   // at: where the owner is
Progress = {chapterUrl, page, pageCount, finished, updatedAt}   // times are ISO strings
```

`changedAt` is when title, cover or settings were last changed; until then it equals `addedAt`.

`offset` is 0 or 1: 1 pairs the first two pages instead of showing the first alone.

### Surviving a wiped server

This is about the owner's library; what a visitor reads never reaches the server.
A free host loses the disk on every sleep, restart and deploy, so each device keeps a copy of
the library and puts it back. Every signed-in response carries `x-library`, a random id made
with the database: a new id means a new, empty database. A device that sees an id it does not
know imports its copy before anything else. Series ids are derived from `sourceUrl`, so they
are the same after a restore. A copy is never replaced from a server it was not restored to.

That copy is gone too when a private window is closed. So `server/vault.js` keeps the library in
`library.json` of a private GitHub repository, in the export format. It is read before the first
library request is answered, once more a minute later (the server before may still have been
saving), and written a minute after a change and on SIGTERM. When someone else
wrote in between, both are merged as on import. While it cannot be read, library requests answer
503 `library-unreachable` without `x-library`: an empty library is never shown in its place.

Outbound requests must never reach a private network: http and https only, and every hop of a
redirect is resolved, checked against private, loopback, link-local and metadata ranges
(IPv4, IPv6 and mapped forms), and connected to at the address that was checked.

## reader: `public/js/reader/index.js`

```js
createReader(root, {
  series,                       // Series
  chapterUrl, startPage,        // startPage is 0-based
  loadChapter,                  // (url) => Promise<Extracted>
  onProgress,                   // ({chapterUrl, page, pageCount}) debounced by the reader
  onChapter,                    // (chapterUrl) after moving to another chapter
  onSettings,                   // ({mode?, direction?, offset?})
  onExit,                       // ()
}) => {destroy()}
```

Pure layout logic lives in `public/js/reader/layout.js`, with no DOM, so tests can cover it.

## shell

`api.js` answers the owner from the server, and a visitor from `visitor.js`: at most three series
of their own in IndexedDB, each with its pass, and their place in the picks. A pass reads
`<until>|<host>|<signature>` (`server/pass.js`); a series is gone once its pass has run out.
Chapters it got from another site bring a pass for that site, which counts as a new link. Whoever has a copy of the server's library on
the device is the owner: signing in makes it, signing out deletes it. The two never mix.

Routes, using the History API: `/` library, `/owner` the passcode, linked from nowhere, `/s/:id` series, `/s/:id/read?c=<chapterUrl>&p=<n>`
reader (p is 1-based in the URL). `public/js/api.js` is the only file that calls `fetch`. An
address of the form `/#key=<passcode>` signs in once and is then removed from the URL.
