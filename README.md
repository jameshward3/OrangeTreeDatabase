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

The OrangeTrees street-grid index can be imported idempotently with
`npm run import:orangetrees-index -- "/path/to/OrangeTrees/Tree Inventory/index.html"`.
Imported points intentionally use `Unknown`, `Needs Review`, and
`awaiting-confirmation`; randomized demo species are never promoted into the
shared inventory.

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

`POST /v1/identify/leaf` accepts a JPEG or PNG leaf image and proxies it to
Pl@ntNet with `organs=leaf`. Configure `PLANTNET_API_KEY` in the private server
environment; the key is never exposed to the browser. If the index is
unavailable, the endpoint fails closed and CanopyQuest records the species as
`Unknown`.

- `GET /v1/trees`
- `GET /v1/trees?includeArchived=true`
- `GET /v1/trees/:id`
- `PUT /v1/trees/:id`
- `DELETE /v1/trees/:id`
- `GET /v1/findings`
- `GET /v1/findings?treeId=ORG-MAIN-000001`
- `POST /v1/findings`
- `PATCH /v1/findings/:id/verification`
- `POST /v1/players`
- `GET /v1/players/:id`
- `GET /v1/players/:id/dashboard`
- `GET /v1/captures?playerId=:id`
- `POST /v1/captures` with an `Idempotency-Key` header
- `GET /v1/leaderboards?period=weekly&metric=xp`

Game records are normalized into durable `players`, `captures`,
`xp_transactions`, `player_quests`, and `player_achievements` tables. Captures
also create a linked finding so OrangeTrees can review them through the
existing findings workflow. The previous tree and finding routes remain
backward compatible.

Public writes are bounded by request-size limits, input validation, CORS, and
per-client rate limits. Submissions outside the City of Orange are rejected;
uncertain GPS, duplicate images, nearby repeats, and impossible movement are
preserved with a `review` status instead of being discarded.
