# Fuel

Fuel is a personal food and training service backed by PostgreSQL. Use the [private diary](https://resalecommunity.store/fuel-private/) to log food, move meal plans, record workouts and review glucose history. See [private diary and operations](docs/private-diary.md) for owner access, import and backup procedures. The original [connector guide](docs/connect-assistants.md) covers the separate fictional diary.

## Local development

Use Node 22.13 or later in the 22.x series and pnpm 10.34.9.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Tests start a temporary native PostgreSQL server, apply the committed migration, and use synthetic data. The suite checks that the database keeps correction history and rolls back a failed batch with its audit event.

For the HTTP service, copy `.env.example` to `.env` and set `DATABASE_URL` to a PostgreSQL database you control. Then run:

```sh
pnpm build
pnpm db:migrate
pnpm start
```

`GET http://localhost:3000/health` returns `200` when PostgreSQL answers and the diary schema is available. It returns `503` if the database or diary schema is unavailable.

## Diary rules

- Each entry stores a snapshot of its kcal, protein, carbs, and fat. Day and slot totals use current `eaten` and `partially_eaten` entries. A missing nutrient is unknown. A known subtotal is shown when other entries have values.
- The same `log_food` idempotency key and payload return the original entry IDs across clients. A different key can create another entry. A near-match warning identifies a same-day item within 10% of the previous weight.
- Corrections create a new row that supersedes the previous row. Resolving a pending entry as partial takes the fraction of that pending amount actually eaten.
- Catalog weights use the catalog item's stated basis. For automatic recipe nutrition, use a fraction of the batch or supply a measured cooked yield and the portion weight. An explicit macro estimate can be logged for a portion with an unknown yield.
- Diary dates use Europe/Kyiv. The optional `eaten_at` preserves a known meal time.

## ResaleCommunity VPS

Fuel has its own `fuel.service` systemd unit, Unix user, PostgreSQL role and database. The service connects through the VPS's PostgreSQL Unix socket using peer authentication and listens on `127.0.0.1:8791`. Service environment settings live in `/etc/fuel/fuel.env`.

Deploy the desired commit with `git archive --format=tar --output=fuel-release.tar HEAD`, then upload the archive and `deploy/release-vps.sh` to the ResaleCommunity VPS. Run `bash release-vps.sh <full git SHA> /absolute/path/fuel-release.tar` as the VPS operator. The script uses the shared deployment lock, builds the selected commit, runs migrations, checks health, and restores the previous release if the new service fails to start or answer health checks. Check health on the VPS with `curl -fsS http://127.0.0.1:8791/health`.

Personal exports and local environment files are ignored by Git. Keep personal data out of the Phase 2 connector spike.
