# apps/web

React + Vite + Mantine. Talks only to the server API. Built to `dist/`, which `apps/server`
serves at `/`. (Later: offline snapshot in IndexedDB and the quick-add outbox.)

```sh
npm run build -w @railtally/web   # production build into apps/web/dist
npm run dev -w @railtally/web     # Vite on :5173, API proxied to a server on :8080
```

- `src/theme.ts`: colours (the "quiet green" palette), fonts, component defaults.
- `src/lib/api.ts`: the only place that calls `fetch`. Errors come back as `ApiError`.
- `src/pages/`: one file per screen. Business rules stay in `packages/core`.
