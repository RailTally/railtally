# apps/server

HTTP API (Hono), the MCP endpoint at `/mcp` (later), `/healthz`, and serving the built web app (later). Thin: routes validate input and call `packages/core`.

```sh
npm start -w @railtally/server        # or: node apps/server/src/main.ts
```

## Configuration (environment variables)

| Variable                             | Default          | Notes                                                                                                                                                                        |
| ------------------------------------ | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RAILTALLY_DATA_DIR`                 | `./data`         | Database, attachments, backups. **Must be local disk**: the server refuses network shares (NFS/SMB/UNC), FUSE/9P mounts and cloud-sync folders (Dropbox, OneDrive, iCloud…). |
| `RAILTALLY_BACKUP_DIR`               | `<data>/backups` | Pre-migration backups. May be a network share.                                                                                                                               |
| `RAILTALLY_HOST`                     | `127.0.0.1`      | The Docker image sets `0.0.0.0`.                                                                                                                                             |
| `RAILTALLY_PORT`                     | `8080`           |                                                                                                                                                                              |
| `RAILTALLY_ALLOW_UNSAFE_DB_LOCATION` | `0`              | `1` skips the storage safety check. Only if you're sure.                                                                                                                     |

## Startup

1. Validate configuration and the data folder (exit 1 with a clear message if wrong).
2. Listen. `/healthz` answers **503 `starting`**.
3. Open the database and run migrations, backing up first if the database already has data.
4. `/healthz` → **200 `ready`**, or **503 `failed`** if step 3 failed (so health-gated auto-updates roll back).

Migrations run synchronously, so requests made during step 3 wait rather than see `starting`.
