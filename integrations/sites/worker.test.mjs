import { afterEach, expect, test, vi } from 'vitest';
import worker from './worker.mjs';

const site = 'https://fuel-site.example';
const api = 'https://resalecommunity.store/fuel-test/api/';
const credential = 'a'.repeat(64);
const env = { FUEL_TEST_API: api, FUEL_TEST_TOKEN: credential };
const diaryRequest = () => new Request(`${site}/diary`, { headers: { 'oai-authenticated-user-id': 'test-owner' } });

afterEach(() => vi.restoreAllMocks());

test('reads the diary with redirect handling supported by Cloudflare Workers', async () => {
  const day = { date: '2026-11-18', slots: [] };
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(day));
  const response = await worker.fetch(diaryRequest(), env);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(day);
  const [url, options] = fetchMock.mock.calls[0];
  expect(String(url)).toBe(`${api}get_day`);
  expect(options.redirect).toBe('manual');
  expect(options.headers.Authorization).toBe(`Bearer ${credential}`);
});

test('rejects an upstream redirect without forwarding the bridge credential', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.redirect('https://different-origin.example/', 302));
  expect((await worker.fetch(diaryRequest(), env)).status).toBe(503);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][1].redirect).toBe('manual');
});
