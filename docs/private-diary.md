# Fuel private diary

Open [Fuel](https://resalecommunity.store/fuel-private/) and enter the owner's access key. Use the browser's add-to-home-screen option to install the web app. Use the Diary, Plan, and Gym tabs for the main workflows. The date and recorded meal times use Europe/Kyiv.

## Assistant access

Add `https://resalecommunity.store/fuel-private/mcp` as a custom connector in Claude. During OAuth approval, Fuel asks for the owner's Fuel access key. Claude receives data returned by its Fuel tool calls. Keep the [fictional connector site](https://fuel-connector.romanbarabanchik.chatgpt.site) for testing.

The signed-in owner can view the [OpenAPI schema](https://resalecommunity.store/fuel-private/api/openapi.json). The [Custom GPT setup](custom-gpt.md) uses a separate credential limited to food diary tools.

## Data

Download the complete JSON export or the diary CSV from the bottom of the Diary screen. JSON includes the catalog, recipes, meal plans, workouts, glucose records and audit history. The CSV includes diary history and identifies voided and superseded entries. Undo restores the state before the latest food log, correction, or status change. Imported history is outside the undo operation.

For a one-time legacy import, build the release, run `node dist/import/run.js --dry-run --file PATH`, and pass the original file on stdin to `node dist/import/run.js` as the VPS `fuel` user. The commit runs against the private `fuel` database over its PostgreSQL Unix socket. A source fingerprint prevents a duplicate import.

## Glucose

In the Glucose panel, open Dexcom connection to upload an English [Clarity CSV](https://www.dexcom.com/en-ie/faqs/can-i-export-raw-data). Choose the time zone used in the export. Fuel ignores metadata and user-entered events. The importer reports duplicate rows and unreadable or ambiguous timestamps. Fuel stores numeric readings and leaves censored high and low readings as gaps.

For the official API, [register a developer app](https://developer.dexcom.com/docs/dexcom/scopes-access) with callback URI `https://resalecommunity.store/fuel-private/dexcom/callback`. Set `DEXCOM_REGION` (start with `sandbox`), `DEXCOM_CLIENT_ID`, `DEXCOM_CLIENT_SECRET`, and a randomly generated, 64-character lowercase hex `DEXCOM_ENCRYPTION_KEY` in root-only `/etc/fuel/dexcom.env`. Restart `fuel.service`. Under Dexcom connection, choose Connect Dexcom and select **Sandbox User - G7**. The sandbox dataset can be queried explicitly through `get_glucose` with `dataset: "sandbox"`. [Dexcom sandbox accounts](https://developer.dexcom.com/docs/dexcom/sandbox-data)

For real data, use an approved production app and the account’s region. The user or authorized account holder completes consent on Dexcom. The service reads glucose only. Fuel describes recorded readings and their gaps. Meal response needs an actual time eaten and uses available sensor readings. Fuel stores no pump data. Glucose exported through assistant tools goes to that assistant. [Dexcom authentication](https://developer.dexcom.com/docs/dexcom/authentication) · [API delays and regions](https://developer.dexcom.com/docs/dexcomv3/endpoint-overview)

The background timer runs a scheduled sync every 30 minutes when configured. With the same service environment, `node dist/glucose/sync.js 30` backfills 30 days in bounded API requests. Use the Glucose panel to delete the stored personal readings and stop automatic sync. Old backups age out on the configured retention schedule. Provider authorization can be revoked in Dexcom account permissions.

## Existing VPS operations

`fuel.service` runs on the shared ResaleCommunity VPS. `deploy/release-vps.sh` builds the pinned commit and manages the service and migrations. The private Nginx snippet routes `/fuel-private/` to the loopback service. Owner key setup requires only its SHA-256 digest on the server.

`fuel-backup.timer` runs nightly around 03:20 Kyiv time. The archive stays on the VPS in the root-only `/var/lib/fuel-backup` directory. Files older than 14 days are pruned after a successful dump. A full restore uses `pg_restore` to an isolated database. Session and provider credentials are excluded. `fuel-health.timer` checks PostgreSQL, the public sign-in page and anonymous API denial every five minutes. Inspect failures with `journalctl -u fuel-health.service -u fuel-backup.service -u fuel-dexcom.service`.
