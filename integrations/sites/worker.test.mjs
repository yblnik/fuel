import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from './worker.mjs';

const site = 'https://fuel-site.example';
const api = 'https://resalecommunity.store/fuel-test/api/';
const credential = 'a'.repeat(64);
const env = { FUEL_TEST_API: api, FUEL_TEST_TOKEN: credential };
const diaryRequest = () => new Request(`${site}/diary`, { headers: { 'oai-authenticated-user-id': 'test-owner' } });

test('reads the diary with redirect handling supported by Cloudflare Workers', async (t) => {
  const day = { date: '2026-11-18', slots: [] };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), `${api}get_day`);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.Authorization, `Bearer ${credential}`);
    return Response.json(day);
  });
  const response = await worker.fetch(diaryRequest(), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), day);
});

test('rejects an upstream redirect without forwarding the bridge credential', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.redirect, 'manual');
    return Response.redirect('https://different-origin.example/', 302);
  });
  assert.equal((await worker.fetch(diaryRequest(), env)).status, 503);
  assert.equal(fetchMock.mock.callCount(), 1);
});
