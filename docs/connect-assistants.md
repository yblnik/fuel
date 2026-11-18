# Connect to the Fuel test diary

The test connector uses the separate `fuel_spike` database. Start fictional food, recipe, and grocery list names, free-text items, and notes with `Test `. Use `test_` keys for preferences. Both integrations use the same food tools and database.

## Claude

On Claude web, open **Customize → Connectors → Add custom connector**. Enter `https://resalecommunity.store/fuel-test/mcp` as the URL. Choose **Sign in now** and **Register automatically** if Claude asks how to register the OAuth client. Click **Allow Claude** in the private Fuel Connector page that opens, using the same browser. Then enable the connector in the chat and ask Claude to read the test diary or log a fictional meal.

## ChatGPT

Use the private **Fuel Connector** Sites plugin on a supported ChatGPT surface. Add it to a new conversation and ask it to read the test diary. You can also open the private Fuel Site and use **Read today’s diary**. In the ChatGPT desktop in-app browser, that page also exposes the read action as a site tool on supported versions. Keep the page open to use it from Work.

## End-to-end check

1. Ask Claude to log 100 g of **Test oats** today with 32 g of carbs and invented values for the other nutrients.
2. Ask ChatGPT to read today's test diary and find **Test oats**. Ask it to log **Test bread** with a new idempotency key.
3. Ask Claude to read today's diary and report the carbs for each item and meal slot. Verify both entries and repeat on the phone where the plugin is available.

## Food tools

- `get_context` returns the diary, pending items, meal plan, shared handoff, and preferences. `get_day` and `get_range` include carbs per item and slot, and any notes for the requested date.
- `log_food` takes an idempotency key. `correct_entry` preserves the original entry, and `set_entry_status` resolves planned or pending portions. The diary totals include eaten and partially eaten active entries.
- `search_foods` searches names, brands, and Ukrainian and English aliases. `upsert_food` records per-100 g macros and weight basis. `upsert_recipe` and `get_recipe` return macros calculated from ingredients.
- `get_plan` reads an inclusive date range. `plan_meals` takes `operation.action` of `add`, `move`, or `remove`. Moving a meal plan item updates the plan and creates an audit event.
- `grocery_list` takes `operation.action` of `list`, `read`, `create`, `add`, or `set_status`. `price_uah` is the total price for a line. Unpriced items are counted separately.
- `handoff_note` and `day_note` read or save notes. `set_preference` stores a JSON value visible through `get_context`.

## VPS configuration

The VPS runs the Streamable HTTP and REST adapters under `/fuel-test/` behind the existing HTTPS virtual host. `deploy/enable-test-connector.sh` takes two SHA-256 credential digests via stdin and the private Site’s HTTPS `/claude-approval` URL as an argument. OAuth clients, grants, and tokens use the separate test database. The Sites Worker is in `integrations/sites/worker.mjs` and needs `FUEL_TEST_API` and the secret `FUEL_TEST_TOKEN` as hosted runtime values. Generate the Site’s tool catalog with `pnpm exec tsx integrations/sites/catalog.ts` and insert it at the `FUEL_CATALOG` marker when building the Worker.
