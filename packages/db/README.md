# packages/db

Drizzle table definitions (a direct translation of [`docs/data-model.md`](../../docs/data-model.md)), forward-only migrations, and the pre-migration backup. The seed loader comes later.

| Path                    | What                                                       |
| ----------------------- | ---------------------------------------------------------- |
| `src/schema/`           | One file per data-model section                            |
| `src/schema/helpers.ts` | Standard/reference columns and automatic CHECK constraints |
| `src/client.ts`         | `openDatabase(path)`: WAL, foreign keys, busy timeout      |
| `src/migrate.ts`        | `runMigrations(db, { backupDir })`                         |
| `migrations/`           | Generated SQL. Never edit one that has shipped.            |
| `test/`                 | Migration and constraint tests                             |

```ts
import { openDatabase, runMigrations } from '@railtally/db';

const db = openDatabase('/data/railtally.sqlite');
runMigrations(db, { backupDir: '/data/backups' });
```
