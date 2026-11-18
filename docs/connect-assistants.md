# Connect to the Fuel test diary

The test connector stores fictional diary entries in the separate `fuel_spike` database. Each food name starts with `Test ` and entries omit notes. `get_context`, `log_food`, and `get_day` use the same domain functions across both integrations.

## Claude

On Claude web, open **Customize → Connectors → Add custom connector**. Enter `https://resalecommunity.store/fuel-test/mcp` as the URL. Select **No sign in** and set the fixed `Authorization` header to `Bearer` followed by a space and the Claude test key. Enable the connector in the chat and ask Claude to read the test diary or log a fictional meal.

## ChatGPT

Use the private **Fuel Connector** Sites plugin on a supported ChatGPT surface. The plugin forwards tools to the VPS over HTTPS and authenticates with its own runtime secret. The Sites plugin replaces the planned direct write connection and Custom GPT for testing on a personal account. Add the plugin to the conversation and ask it to read the test diary.

## End-to-end check

1. Ask Claude to log 100 g of **Test oats** today with 32 g of carbs and invented values for the other nutrients.
2. Ask ChatGPT to read today's test diary and find **Test oats**. Ask it to log **Test bread** with a new idempotency key.
3. Ask Claude to read today's diary and report the carbs for each item and meal slot. Verify both entries and repeat on the phone where the plugin is available.

## VPS configuration

The VPS runs the Streamable HTTP and REST adapters under `/fuel-test/` behind the existing HTTPS virtual host. `deploy/enable-test-connector.sh` takes two SHA-256 credential digests via stdin, configures the separate database, and enables the Nginx route under the shared deployment lock. Use high-entropy test keys. The Sites Worker is in `integrations/sites/worker.mjs` and needs `FUEL_TEST_API` and the secret `FUEL_TEST_TOKEN` as hosted runtime values.
