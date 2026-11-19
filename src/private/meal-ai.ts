import { request } from 'node:http';
import { z } from 'zod';

export const localMealAi = {
  id: 'local', connected: true,
  models: [{ id: 'qwen3.5-0.8b', label: 'Qwen3.5 0.8B', efforts: ['standard', 'detailed'] }],
};
export const defaultMealAi = { provider: 'local', model: 'qwen3.5-0.8b', effort: 'standard' };
const model = z.object({ id: z.string(), label: z.string(), efforts: z.array(z.string()).min(1) });
export const subscriptionStatus = z.object({
  status: z.enum(['ready', 'disconnected', 'limit', 'credits', 'offline']),
  models: z.array(model),
});
const chatMealResult = z.object({ result: z.string().max(20_000) });
const socketPath = process.env.FUEL_CODEX_SOCKET ?? '/run/fuel-codex/estimate.sock';

export type SubscriptionCode = z.infer<typeof subscriptionStatus>['status'];
export class SubscriptionError extends Error {
  constructor(readonly code: Exclude<SubscriptionCode, 'ready'>) {
    super(code);
  }
}

function callWorker(path: string, timeout: number, input?: unknown) {
  return new Promise<unknown>((resolve, reject) => {
    const body = input ? JSON.stringify(input) : undefined;
    const call = request({
      socketPath, path, method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(timeout),
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {},
    }, response => {
      response.setEncoding('utf8');
      let data = '';
      response.on('data', chunk => {
        data += chunk;
        if (data.length > 24_000) call.destroy(new Error('Meal worker response too large.'));
      });
      response.once('error', reject);
      response.once('end', () => {
        try { resolve(JSON.parse(data) as unknown); } catch (error) { reject(error); }
      });
    });
    call.once('error', reject);
    call.end(body);
  });
}

export async function mealAiOptions() {
  const fallback = { status: 'offline', models: [] } as const;
  const data = await callWorker('/status', 4800).then(value => subscriptionStatus.parse(value)).catch(() => fallback);
  return {
    default: defaultMealAi, enabled: false,
    providers: [localMealAi, { id: 'openai', connected: data.status === 'ready', status: data.status, models: data.models }],
  };
}

export async function observeSubscription(input: { note: string; photo?: Buffer; model: string; effort: string }) {
  const response = await callWorker('/estimate', 135_000, {
    note: input.note, photo: input.photo?.toString('base64'), model: input.model, effort: input.effort,
  }).catch(() => { throw new SubscriptionError('offline'); });
  const result = chatMealResult.safeParse(response);
  if (result.success) return result.data.result;
  const failure = subscriptionStatus.shape.status.safeParse(
    response && typeof response === 'object' && 'status' in response ? response.status : undefined,
  );
  throw new SubscriptionError(failure.success && failure.data !== 'ready' ? failure.data : 'offline');
}
