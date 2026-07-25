# OrangeTreeDatabase

The shared source of truth for the Orange Township tree inventory. `OrangeTrees`
reads and edits tree records through this API, while `CanopyQuest` reads the same
records and contributes field findings.

## Data flow

- `OrangeTrees` → `/v1/trees` for inventory reads and edits
- `CanopyQuest` → `/v1/trees` for map/game context
- `CanopyQuest` → `/v1/findings` for observations, verifications, and issues
- Neon Postgres, connected through Vercel Marketplace, holds the combined record

The GitHub repository stores the service code. Vercel hosts the API functions,
and the connected Postgres integration stores data durably between invocations.

## Run locally

```bash
cp .env.example .env
npm install
npm start
```

The default API is `http://localhost:8787`. Check it with `GET /health`.

## Production configuration

Deploy the repository as a Vercel project, install the Neon integration from the
Vercel Marketplace, and connect it to the project. Neon injects `DATABASE_URL`.

Also set:

- `ALLOWED_ORIGINS` to the exact public origins that host the two portals
- `WRITE_TOKEN` to a strong secret if writes are routed through a trusted proxy

Do not place `WRITE_TOKEN` in public browser JavaScript. For public write access,
add portal authentication or a server-side proxy before enabling the token.

## API

- `GET /v1/trees`
- `GET /v1/trees?includeArchived=true`
- `GET /v1/trees/:id`
- `PUT /v1/trees/:id`
- `DELETE /v1/trees/:id`
- `GET /v1/findings`
- `GET /v1/findings?treeId=ORG-MAIN-000001`
- `POST /v1/findings`
