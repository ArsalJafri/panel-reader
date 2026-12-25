# Panel Reader

Paste a link to a comic, manga or manhwa and read it as a proper digital comic book.

A small Node server (`server/`) serves the static app in `public/`, fetches pages and keeps
the library in one SQLite file. Page extraction runs in the browser (`public/js/extract/`).
See `docs/CONTRACT.md` for how the parts fit together.

```
npm install
npm run setup      # once: creates .env with the passcode
npm start          # http://localhost:8787
npm test
```

Live at https://panel-reader-02sw.onrender.com (Render, free plan). Every push to `main` deploys.
Check it with `node test/e2e/live.mjs <address>`.

It runs anywhere Node 24 or Docker runs. Settings: `PASSCODE`, `PORT`, `DATA_DIR`.
To move hosts, copy the data folder, or use Export and Import in the app.
