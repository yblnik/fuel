import { z } from 'zod';
import type { Database } from '../db/connect.js';
import { foods } from '../db/schema.js';
import type { MacroAmounts, MacroRanges } from '../domain/contracts.js';
import { DomainError } from '../domain/errors.js';
import { nutrients } from '../domain/macros.js';
import type { Basis } from '../domain/model.js';
import { mealReferences } from './meal-references.js';
import { referenceKey, syrnykyName } from './meal-reference-key.js';

const responseSchema = z.strictObject({
  items: z.array(z.strictObject({
    food: z.string().trim().min(1).max(90),
    grams: z.number().positive().max(3_000).nullable(),
  })).max(6),
});
const completion = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().max(20_000) }) })).min(1),
});
type Profile = MacroAmounts & { basis: Basis };
type CatalogRow = Profile & { id: string; name: string; aliases: string[]; label_confirmed: boolean };
type Item = z.infer<typeof responseSchema>['items'][number];
const instructions = 'List visible or reported food as plain English names, e.g. grilled chicken wings. Estimate edible grams for each item or use null. Avoid repeats. Keep foods named in the note even if the photo resembles something else. Сирники are syrnyky (curd cheese fritters). Report only eaten food and keep stated weights, including raw or dry.';
// Typical portions used when the photo has no usable scale. These weights come
// from the corresponding household portions in the same USDA download.
const standardPortions: Readonly<Record<number, number>> = {
  168927:57, 168928:124, 169249:36, 169757:158, 169836:170, 170093:173, 170317:146,
  170686:168, 171450:85, 171477:86, 171688:182, 173414:28, 173424:50, 173630:85,
  173944:118, 174924:29, 175009:77,
};
const gramsPattern = /(\d+(?:[.,]\d+)?)\s*(?:grams?|g|грам(?:ів|и)?|г)(?=$|[\s,.;:)/])/gi;
const noteSeparators = /[,;\n](?!\d)|\.(?=\s)|\s+(?:and|plus|with|і|та)\s+/i;
const negation = /(?:^|\s)(?:not|no|не|без|instead of)\s+(?:(?:the|any|це)\s+)?$/iu;
const pancakes = /\b(?:pancakes?|crepes?|crêpes?)\b|(?<!\p{L})(?:млинц\p{L}*|панкейк\p{L}*|оладк\p{L}*)(?!\p{L})/iu;

function comparisonKey(text: string) {
  return text.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function portion(grams: number | null, measured: boolean, standard?: number) {
  if (grams == null) return standard == null ? null : {
    grams: standard, min: Math.max(1, Math.round(standard / 2)), max: Math.round(standard * 2),
    measured: false, typical: true,
  };
  const rounded = Math.max(1, Math.round(grams));
  return measured ? { grams, min: grams, max: grams, measured: true, typical: false }
    : { grams: rounded, min: Math.max(1, Math.round(rounded * 0.65)), max: Math.max(1, Math.round(rounded * 1.35)), measured: false, typical: false };
}

function matchedFood(item: Item, catalog: CatalogRow[]) {
  const name = comparisonKey(item.food);
  const product = catalog.find((row) => [row.name, ...row.aliases].some((alias) => comparisonKey(alias) === name));
  const key = referenceKey(item.food);
  const reference = key ? mealReferences[key] : undefined;
  if (product && (!reference || product.basis === reference.basis) && nutrients.some((key) => product[key] != null)) return {
    profile: product, label: product.name, source: product.label_confirmed ? 'label' : 'catalog', id: product.id, standard: undefined,
  };
  return reference ? {
    profile: reference, label: reference.name, source: 'reference', id: null,
    standard: reference.standard ?? (reference.fdc_id == null ? undefined : standardPortions[reference.fdc_id]),
  } : null;
}

function statedItems(note: string, catalog: CatalogRow[]) {
  return note.split(noteSeparators).flatMap((part) => {
    if (/\b(not|never|skip(?:ped)?|half|quarter|third)\b|(?:^|\s)не\s|половин|%/i.test(part)) return [];
    const [match, ...extra] = part.matchAll(gramsPattern);
    if (!match || extra.length) return [];
    const grams = Number(match[1]!.replace(',', '.'));
    const food = part.replace(match[0], ' ').trim()
      .replace(/^(?:i (?:ate|had)|(?:a portion )?of|only)\s+/i, '').replace(/\b(?:only|weighed|was)\b/gi, '').trim()
      .replace(/^of\s+/i, '').replace(/[:.()]+$/g, '').trim();
    if (!food || food.length > 90 || grams <= 0 || grams > 3000) return [];
    const item = { food, grams };
    return matchedFood(item, catalog) ? [item] : [];
  });
}

function positiveMatch(part: string, pattern: RegExp) {
  const match = pattern.exec(part);
  return match && !negation.test(part.slice(0, match.index)) ? match[0] : null;
}

function preferNamedDish(note: string, detected: Item[], stated: Item[]) {
  const phrases = note.split(noteSeparators);
  const named = phrases.map(part => positiveMatch(part, syrnykyName)).find(Boolean);
  if (!named) return detected;
  const separatelyNamed = phrases.some(part => !syrnykyName.test(part) && positiveMatch(part, pancakes));
  const syrnyky = detected.find(item => syrnykyName.test(item.food));
  const mistaken = separatelyNamed ? undefined : detected.find(item => pancakes.test(item.food));
  const weight = syrnyky?.grams ?? mistaken?.grams ?? null;
  const remaining = detected.filter(item => !syrnykyName.test(item.food) && (separatelyNamed || !pancakes.test(item.food)));
  if (stated.some(item => syrnykyName.test(item.food))) return remaining;
  return [{ food: /\p{Script=Cyrillic}/u.test(named) ? 'Сирники' : 'Syrnyky', grams: weight }, ...remaining];
}

function groupKey(item: Item) {
  const reference = referenceKey(item.food);
  return reference?.match(/^(chicken|pasta|egg|potato|ground_beef|white_rice|salmon|buckwheat|pork_tenderloin)_/)?.[1]
    ?? reference ?? comparisonKey(item.food);
}

function macroRanges(profile: Profile | undefined, amount: ReturnType<typeof portion>): MacroRanges {
  const range = (key: keyof MacroAmounts) => {
    const value = profile?.[key];
    if (value == null || amount == null) return null;
    return { min: Math.round(value * amount.min) / 100, max: Math.round(value * amount.max) / 100 };
  };
  return { kcal: range('kcal'), protein: range('protein'), carbs: range('carbs'), fat: range('fat') };
}

export function parseChatEstimate(result: string) {
  const json = result.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
  try {
    const parsed = responseSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data.items : null;
  } catch {
    return null;
  }
}

function mealCatalog(db: Database) {
  return db.select({
    id: foods.id, name: foods.name, aliases: foods.aliases, basis: foods.basis,
    kcal: foods.kcal, carbs: foods.carbs, fat: foods.fat, protein: foods.protein, label_confirmed: foods.label_confirmed,
  }).from(foods);
}

function estimateItem(item: Item, catalog: CatalogRow[], measured: boolean, allowTypical: boolean) {
  const match = matchedFood(item, catalog);
  const amount = portion(item.grams, measured, allowTypical ? match?.standard : undefined);
  return {
    name: match?.id ? match.label : item.food,
    amount, basis: match?.profile.basis ?? null, reference: match?.label ?? null,
    source: match?.source ?? null, food_id: match?.id ?? null,
    macros: macroRanges(match?.profile, amount),
  };
}

export async function correctEstimatedItem(db: Database, input: { name: string; grams: number | null; measured: boolean }) {
  return estimateItem({ food: input.name, grams: input.grams }, await mealCatalog(db), input.measured, false);
}

export async function estimateMeal(db: Database, input: {
  note: string; lang?: 'en' | 'uk'; photo?: Buffer; detected?: Item[]; effort?: 'standard' | 'detailed';
  observe?: () => Promise<Item[]>;
},
  request = fetch) {
  const catalog = await mealCatalog(db);
  const stated = statedItems(input.note, catalog);
  const measured = new Map(stated.map((item) => [groupKey(item), item]));
  const onlyStated = stated.length > 0 && /\b(?:ate|had) only\b|\bonly(?=[.!;]|$)|\b(?:skip(?:ped)?|did not eat) (?:the )?(?:sides|rest)\b|(?:^|\s)(?:з’їв|з'їв) (?:лише|тільки)\s/i.test(input.note);
  const detected = onlyStated ? [] : input.detected ?? await (input.observe ? input.observe() : observeMeal(input, request));
  const seen = new Set<string>();
  const candidates = preferNamedDish(input.note, detected, stated);
  const unique = [...stated, ...candidates.filter((item) => !measured.has(groupKey(item)))].filter((item) => {
    const key = comparisonKey(item.food);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!unique.length) throw new DomainError('invalid_input', 'No food was identified. Try another photo or add a short note.');
  return { items: unique.map(item => estimateItem(item, catalog, measured.get(groupKey(item)) === item, true)) };
}

async function observeMeal(input: { note: string; photo?: Buffer; effort?: 'standard' | 'detailed' }, request: typeof fetch) {
  const detailed = input.effort === 'detailed';
  const detail = ' Identify visible sides separately. Prefer recognizable names such as cooked white rice or grilled chicken wings, and account for bones or peels when estimating edible weight.';
  const prompt = instructions + (detailed ? detail : '') + '\nUser note: ' + JSON.stringify(input.note);
  const response = await request('http://127.0.0.1:8814/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(88_000),
    body: JSON.stringify({
      max_tokens: detailed ? 290 : 190,
      temperature: 0.22,
      top_p: 0.86,
      repeat_penalty: 1.13,
      chat_template_kwargs: { enable_thinking: false },
      response_format: { type: 'json_schema', schema: responseSchema.toJSONSchema() },
      messages: [
        { role: 'user', content: [
          { type: 'text', text: prompt },
          ...(input.photo ? [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + input.photo.toString('base64') } }] : []),
        ] },
      ],
    }),
  });
  if (!response.ok) throw new Error('Meal vision service did not return an estimate.');
  const { choices } = completion.parse(await response.json());
  return responseSchema.parse(JSON.parse(choices[0]!.message.content)).items;
}
