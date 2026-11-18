# Fuel

Fuel is a personal food and training service with one PostgreSQL database shared by the phone app and assistant integrations. Phase 1 supplies the food diary domain and database. The HTTP service currently exposes `/health`.

## Local development

Use Node 22.13 or later in the 22.x series and pnpm 10.34.9.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Tests start a temporary native PostgreSQL server, apply the committed migration, and use synthetic data. They can run without Docker or Railway. The suite checks that the database keeps correction history and rolls back a failed batch with its audit event.

For the HTTP service, copy `.env.example` to `.env` and set `DATABASE_URL` to a PostgreSQL database you control. Then run:

```sh
pnpm build
pnpm db:migrate
pnpm start
```

`GET http://localhost:3000/health` returns `200` when PostgreSQL answers and the diary schema is available. It returns `503` if the database or diary schema is unavailable.

## Diary rules

- Each entry stores a snapshot of its kcal, protein, carbs, and fat. Day and slot totals use current `eaten` and `partially_eaten` entries and include min, max, and midpoint for every nutrient.
- The same `log_food` idempotency key and payload return the original entry IDs across clients. A different key can create another entry. A near-match warning identifies a same-day item within 10% of the previous weight.
- Corrections create a new row that supersedes the previous row. Resolving a pending entry as partial takes the fraction of that pending amount actually eaten.
- Catalog weights use the catalog item's stated basis. A cooked recipe weight requires a measured cooked yield. A fraction of the entire recipe can be logged without a yield. A fraction of a catalog food uses its supplied reference grams or the catalog's unit weight.
- Diary dates use Europe/Kyiv. The optional `eaten_at` preserves a known meal time.

## Railway

Link this private GitHub repository to a Railway service and add Railway Postgres in the same project. Set the Fuel service's `DATABASE_URL` to the Postgres service reference `${{Postgres.DATABASE_URL}}`, using the matching service name. `railway.json` builds the service, runs the migrations before deployment, and checks `/health`.

Personal exports and local environment files are ignored by Git. Keep personal data out of the Phase 2 connector spike.
