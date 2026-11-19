# Fuel private diary

Open [Fuel](https://resalecommunity.store/fuel-private/) and enter the owner password. Fuel keeps a private device session for up to 14 days. Use **Settings → Lock Fuel** to end that session. Repeated incorrect guesses temporarily block new unlock attempts.

On Android, unlock the site and choose **Settings → Install on Android** to get the signed APK. Open the download to install Fuel. On iPhone, open Fuel in Safari and select **Share → Add to Home Screen**. The Today, Plan, Gym, and Glucose tabs share the same diary. The date and recorded meal times use Europe/Kyiv.

## Photo logging

Tap **Quick add** to take or choose a photo. Add any food names, weights or preparation details you know, then request an estimate. A short note also works on its own. Use the pencil next to an estimated food to change its name, weight or nutrition. Changing the name looks up nutrition for the corrected food. You can also use the pencil on a saved diary entry. Fuel saves the approved entries and nutrition ranges.

By default, the VPS processes photos in memory with its local llama.cpp service. Expand **Meal AI** to change the effort or select **ChatGPT via Codex** after the one-time account connection. Both options return the estimate in Fuel. Fuel remembers the selection on this device.

The meal prompt gives the note priority, includes built-in toppings with the dish, separates standalone sides, and asks for the edible portion. A trailing gram correction such as `25*` on a new line updates the last clearly stated weight. ChatGPT supplies a most likely value for each nutrient when the catalog and published references lack a match. Fuel shows those values before and after saving and adds them to the totals. A reference match uses the most likely portion weight. Older entries with only a range use its midpoint. Open **Nutrition details** to see the ranges.

The personal Codex worker uses the official CLI and a dedicated account on the VPS. It checks the available subscription allowance and accepts requests only when Codex reports no spendable credits. Requests using it send the submitted photo and note to OpenAI. The worker has no diary database access. [Codex authentication](https://learn.chatgpt.com/docs/auth)

Macronutrients use matching catalog entries or published references. Fuel shows the source for classic syrnyky and recognizes the dish separately from plain pancakes. Fuel marks typical servings and leaves unknown nutrients blank. The Android camera uses a temporary capture cache before the app resizes the image for upload. [USDA FoodData Central](https://fdc.nal.usda.gov/download-datasets/) · [Znaimo recipe card 6.10](https://znaimo.gov.ua/media/%D0%94%D0%BE%D0%BA%D1%83%D0%BC%D0%B5%D0%BD%D1%82%D0%B8/%D0%A2%D0%B5%D1%85%D0%BA%D0%B0%D1%80%D1%82%D0%B8/%D0%9A%D0%B0%D1%82%D0%B5%D0%B3%D0%BE%D1%80%D1%96%D1%8F%20%D1%81%D1%82%D1%80%D0%B0%D0%B2%20%D0%B7%20%D0%BA%D0%B8%D1%81%D0%BB%D0%BE%D0%BC%D0%BE%D0%BB%D0%BE%D1%87%D0%BD%D0%BE%D0%B3%D0%BE%20%D1%81%D0%B8%D1%80%D1%83%20%D0%A2%D0%9A%206.1-6.23.pdf)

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

For owner password setup, derive a 32-byte scrypt verifier from `<password>:<existing owner key SHA-256>` with a fresh 16-byte salt, using Node's default scrypt parameters. Pass `<salt hex>:<digest hex>` on stdin to `deploy/enable-owner-password.sh`. The privately stored owner key remains the approval credential for Claude OAuth. Password changes invalidate existing browser and Android sessions.

The Android app packages the interface locally and uses the private HTTPS API for diary data. From the repository, run `pnpm build` and then use Gradle 8.14 or later with `gradle -p android assembleRelease` and Android SDK 36. Set `FUEL_ANDROID_STORE` and `FUEL_ANDROID_STORE_PASSWORD` for a signed release with the `fuel` key alias. Keep the signing key for future sideloaded updates. The signed APK is served from `/opt/fuel/mobile/Fuel-Android.apk` after owner unlock.

`fuel-backup.timer` runs nightly around 03:20 Kyiv time. The archive stays on the VPS in the root-only `/var/lib/fuel-backup` directory. Files older than 14 days are pruned after a successful dump. A full restore uses `pg_restore` to an isolated database. Session and provider credentials are excluded. `fuel-health.timer` checks PostgreSQL, the public sign-in page and anonymous API denial every five minutes. Inspect failures with `journalctl -u fuel-health.service -u fuel-backup.service -u fuel-dexcom.service`.
