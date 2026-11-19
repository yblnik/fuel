import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/connect.js';
import { mealAiConnections } from '../db/schema.js';

export const cloudProvider = z.enum(['openai', 'anthropic']);
type CloudProvider = z.infer<typeof cloudProvider>;
const providerId = z.enum(['local', ...cloudProvider.options]);
const standardEfforts = ['low', 'medium', 'high'];
const extendedEfforts = [...standardEfforts, 'xhigh', 'max'];
const models = {
  local: [{ id: 'qwen3.5-0.8b', label: 'Qwen3.5 0.8B', efforts: ['standard'] }],
  openai: [
    { id: 'gpt-5.4-mini', label: 'GPT-5.4 mini', efforts: ['none', ...standardEfforts, 'xhigh'] },
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: extendedEfforts },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', efforts: extendedEfforts },
  ],
  anthropic: [
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', efforts: extendedEfforts },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', efforts: extendedEfforts },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: extendedEfforts },
  ],
};

export const mealAiSelection = z.object({
  provider: providerId,
  model: z.string(),
  effort: z.string(),
}).refine(({ provider, model, effort }) =>
  models[provider].some(option => option.id === model && option.efforts.includes(effort)));

export type MealAiSelection = z.infer<typeof mealAiSelection>;
export type CloudMealAi = { provider: CloudProvider; model: string; effort: string; apiKey: string };
export const defaultMealAi = { provider: 'local', model: 'qwen3.5-0.8b', effort: 'standard' } as const;

function secret() {
  const value = process.env.FUEL_AI_SECRET_KEY;
  return value && /^[a-f0-9]{64}$/i.test(value) ? Buffer.from(value, 'hex') : undefined;
}

export class MealAiError extends Error {
  constructor(readonly code: 'ai_not_connected' | 'ai_key_rejected' | 'ai_rate_limited' | 'ai_failed') {
    super(code);
  }
}

export async function mealAiOptions(db: Database) {
  const enabled = Boolean(secret());
  const saved = enabled ? await db.select({ provider: mealAiConnections.provider }).from(mealAiConnections) : [];
  return {
    default: defaultMealAi,
    providers: providerId.options.map(id => ({
      id, models: models[id], connected: id === 'local' || saved.some(row => row.provider === id),
    })),
    enabled,
  };
}

export async function setMealAiKey(db: Database, provider: CloudProvider, apiKey: string | null) {
  if (apiKey === null) {
    await db.delete(mealAiConnections).where(eq(mealAiConnections.provider, provider));
    return;
  }
  const key = secret();
  if (!key) throw new MealAiError('ai_failed');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(provider));
  const encrypted = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()]);
  const credential = [iv, cipher.getAuthTag(), encrypted].map(part => part.toString('base64url')).join('.');
  await db.insert(mealAiConnections).values({ provider, credential })
    .onConflictDoUpdate({ target: mealAiConnections.provider, set: { credential } });
}

export async function cloudMealAi(db: Database, selection: MealAiSelection): Promise<CloudMealAi | undefined> {
  if (selection.provider === 'local') return;
  const key = secret();
  if (!key) throw new MealAiError('ai_not_connected');
  const [saved] = await db.select({ credential: mealAiConnections.credential }).from(mealAiConnections)
    .where(eq(mealAiConnections.provider, selection.provider));
  if (!saved) throw new MealAiError('ai_not_connected');
  try {
    const [iv, tag, encrypted] = saved.credential.split('.').map(part => Buffer.from(part, 'base64url'));
    const decipher = createDecipheriv('aes-256-gcm', key, iv!);
    decipher.setAAD(Buffer.from(selection.provider));
    decipher.setAuthTag(tag!);
    const apiKey = Buffer.concat([decipher.update(encrypted!), decipher.final()]).toString('utf8');
    return { ...selection, provider: selection.provider, apiKey };
  } catch {
    throw new MealAiError('ai_key_rejected');
  }
}

const cloudSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['food', 'grams'],
        properties: { food: { type: 'string' }, grams: { type: ['number', 'null'] } },
      },
    },
  },
};
const textValue = z.string().max(20_000);
const openAiResponse = z.object({
  status: z.literal('completed'),
  output: z.array(z.object({
    type: z.string(),
    content: z.array(z.object({ type: z.string(), text: textValue.optional() })).optional(),
  })),
});
const claudeResponse = z.object({
  stop_reason: z.literal('end_turn'),
  content: z.array(z.object({ type: z.string(), text: textValue.optional() })),
});

export async function observeCloudMeal(engine: CloudMealAi, prompt: string, photo: Buffer | undefined, request: typeof fetch) {
  const image = photo?.toString('base64');
  const openai = engine.provider === 'openai';
  const response = await request(openai ? 'https://api.openai.com/v1/responses' : 'https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: openai ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + engine.apiKey }
      : { 'Content-Type': 'application/json', 'x-api-key': engine.apiKey, 'anthropic-version': '2023-06-01' },
    redirect: 'error',
    signal: AbortSignal.timeout(145_000),
    body: JSON.stringify(openai ? {
      model: engine.model, store: false, max_output_tokens: 8192,
      reasoning: { effort: engine.effort },
      text: { format: { type: 'json_schema', name: 'meal_estimate', strict: true, schema: cloudSchema } },
      input: [{ role: 'user', content: [
        { type: 'input_text', text: prompt },
        ...(image ? [{ type: 'input_image', image_url: 'data:image/jpeg;base64,' + image }] : []),
      ] }],
    } : {
      model: engine.model, max_tokens: 8192, thinking: { type: 'adaptive' },
      output_config: { effort: engine.effort, format: { type: 'json_schema', schema: cloudSchema } },
      messages: [{ role: 'user', content: [
        ...(image ? [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } }] : []),
        { type: 'text', text: prompt },
      ] }],
    }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) throw new MealAiError('ai_key_rejected');
    if (response.status === 429) throw new MealAiError('ai_rate_limited');
    throw new MealAiError('ai_failed');
  }
  const raw: unknown = await response.json();
  const result = openai
    ? openAiResponse.parse(raw).output.filter(item => item.type === 'message')
      .flatMap(item => item.content ?? []).find(item => item.type === 'output_text')
    : claudeResponse.parse(raw).content.find(item => item.type === 'text');
  if (!result?.text) throw new MealAiError('ai_failed');
  return JSON.parse(result.text) as unknown;
}
