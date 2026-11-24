# packages/core

**All business rules live here**: cost allocation, status transitions, modifications, lot movements, normalization, validation (zod), computed values. Everything else calls core.

**Pure TypeScript, no Node APIs** (no `fs`, `crypto`, database driver). The web app will import core for offline search and validation, so anything Node-only belongs in `apps/server` or `packages/db`.

| Module             | What                                                                                                                                                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/normalize.ts` | `cleanText` (stored/display values), `normalizeCode` (catalog + road numbers, SKUs), `normalizeName` (reference-list names), `normalizeBarcode` / `isValidGtin` (UPC/EAN/JAN → GTIN-14), `normalizeIdentifier` (picks the rule by identifier kind). Every `*_norm` column comes from these. |
