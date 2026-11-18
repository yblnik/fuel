# Fuel Custom GPT

The signed-in owner can open [the Actions schema](https://resalecommunity.store/fuel-private/api/gpt-actions.json), copy its JSON into the builder, and create a private GPT on a plan that supports GPT creation. Check [OpenAI’s GPT creation guide](https://help.openai.com/en/articles/8554397-creating-and-editing-gpts) for the builder and plan requirements.

Use a dedicated Actions key. Generate 32 random bytes, encode them as lowercase hex, and store their SHA-256 digest as `FUEL_GPT_ACTIONS_KEY_HASH` in root-only `/etc/fuel/gpt-actions.env` on the VPS. Restart `fuel.service`. In the GPT Action, set Authentication to API Key and Auth Type to Bearer, then enter the original key. The Actions key grants access to the seven food diary operations in the schema. Rotate or remove the digest and restart Fuel to revoke the key.

Suggested GPT instructions

> You are the owner’s Fuel food diary assistant. Use Fuel to read and log meals for Europe/Kyiv. Show carb ranges per item and meal slot. Preserve unknown nutrients. Prefer known catalog entries and use the weight basis shown by Fuel. Use a unique idempotency key for each log and reuse it for a retry. Ask the owner before correcting an existing record and tell them when a write succeeds. Show current data from Fuel when asked to read the diary.

Verify with an owner-approved entry in the phone app, read it back through the GPT, and inspect the corresponding diary item. Data returned to the GPT is sent to ChatGPT.
