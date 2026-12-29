# Panel Reader

Paste a link to a comic, manga or manhwa and read it as a proper digital comic book.

Anyone can read what the owner is reading, and up to three links of their own for seven days.
What a visitor reads stays in their browser. The owner signs in at `/owner` and has a library on
the server.

![The home page: a field for a link, and below it the series being read](docs/images/shelf.jpg)

![Two pages side by side in the reader](docs/images/spread.jpg)

![The home page and a comic page on a phone](docs/images/phone.jpg)

Comic in the reader: [Pepper&Carrot](https://www.peppercarrot.com) by David Revoy, CC BY 4.0.

A small Node server (`server/`) serves the static app in `public/`, fetches pages and keeps
the owner's library in one SQLite file. Images always come straight from their site. Page extraction runs in the browser (`public/js/extract/`).
See `docs/CONTRACT.md` for how the parts fit together.

```
npm install
npm run setup      # once: creates .env with the passcode
npm start          # http://localhost:8787
npm test
```

Live at https://panel-reader-02sw.onrender.com (Render, free plan). Every push to `main` deploys.
Check it with `node test/e2e/live.mjs <address>`.
The host allows 5 GB of traffic a month. `server/limit.js` holds what
visitors may use of it. `npm run usage` adds up the log by site.

It runs anywhere Node 24 or Docker runs. Settings: `PASSCODE`, `PORT`, `DATA_DIR`,
and for a host that loses its disk `LIBRARY_REPO` (`owner/name` of a private GitHub repository
with a `library.json`) and `LIBRARY_TOKEN` (a key with read and write access to its contents only).
An empty `library.json` is `{"version":1,"series":[],"removed":[]}`.
To move hosts, copy the data folder, or use Export and Import in the app.
