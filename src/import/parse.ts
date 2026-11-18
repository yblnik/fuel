import type { MacroAmounts, MacroRanges } from '../domain/contracts.js';
import type { Basis } from '../domain/model.js';

type Range = NonNullable<MacroRanges['kcal']>;
type Day = { date: string; macros: MacroRanges; note: string; line: number };
type Catalog = { name: string; basis: Basis; nutrients: MacroAmounts; unit_name?: string; unit_grams?: number; source: 'label' | 'label_comparable' | 'estimate'; notes?: string };
type Exercise = { name: string; sets: number; per_side: boolean; rep_min?: number; rep_max?: number; seconds_min?: number; seconds_max?: number; notes?: string };

const months: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
const number = '[0-9]+(?:\\.[0-9]+)?';
const numericRange = new RegExp(`^[~≈]?\\s*(${number})(?:\\s*[-–—]\\s*(${number}))?$`);

export function recoveredRange(value: string | undefined): Range | null {
  const match = value?.trim().replaceAll(',', '').match(numericRange);
  if (!match) return null;
  const min = Number(match[1]);
  const max = Number(match[2] ?? match[1]);
  return min <= max ? { min, max } : null;
}

function getDate(value: string, year: string) {
  const match = value.toLowerCase().match(/^([a-z]{3})\s+(\d{1,2})$/);
  const month = match?.[1] && months[match[1]];
  return month ? `${year}-${month}-${match![2]!.padStart(2, '0')}` : null;
}

function sections(source: string) {
  let section = '';
  let subsection = '';
  return source.split(/\r?\n/).map((text, i) => {
    if (text.startsWith('## ')) {
      section = text.slice(3).trim();
      subsection = '';
    }
    if (text.startsWith('### ')) subsection = text.slice(4).trim();
    const cells = text.trim().startsWith('|') ? text.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim()) : [];
    return { text, line: i + 1, section, subsection, cells };
  });
}

function exercise(name: string, prescription: string): Exercise | null {
  const interval = /^(\d+)\s*[×x]\s*(\d+)(?:\s*[–—-]\s*(\d+))?(.*)$/i.exec(prescription);
  if (interval) {
    const sets = Number(interval[1]);
    const min = Number(interval[2]);
    const max = Number(interval[3] ?? interval[2]);
    const timed = /\b(?:s|sec|seconds?)\b/i.test(interval[4] ?? '');
    return { name, sets, per_side: /\bper (?:side|arm|leg)\b/i.test(prescription),
      ...(timed ? { seconds_min: min, seconds_max: max } : { rep_min: min, rep_max: max }) };
  }
  const rounds = /^(\d+) rounds? of (.*\breps)$/i.exec(prescription);
  if (rounds) {
    const reps = (rounds[2]?.match(/\d+/g) ?? []).reduce((sum, value) => sum + Number(value), 0);
    if (reps > 0) return { name, sets: Number(rounds[1]), per_side: false, rep_min: reps, rep_max: reps, notes: prescription };
  }
  return null;
}

const unknown = { kcal: null, protein: null, carbs: null, fat: null };

function catalogFrom(rows: ReturnType<typeof sections>) {
  const result: Catalog[] = [];
  const products = rows.find(({ section, cells }) => section === 'Recipes and repeat foods' && cells[0] === 'Repeat store products')?.cells[1] ?? '';
  for (const product of products.split(';').map((value) => value.trim()).filter(Boolean)) {
    const pack = /\s+\d+\s*×\s*(\d+)\s*g\b/i.exec(product);
    const calories = /\b([\d.]+)\s*kcal\s*\/\s*100\s*g/i.exec(product);
    const name = product.split(/\s+\d+\s*(?:×|g\b)/i)[0]?.replace(/[.。]$/, '').trim();
    if (!name) continue;
    const raw = /patty|patties/i.test(name) && rows.some(({ text }) => /\braw patty\b/i.test(text));
    result.push({ name, basis: raw ? 'raw' : 'as_sold', nutrients: { ...unknown, kcal: calories ? Number(calories[1]) : null },
      source: calories ? 'label' : 'estimate', notes: product, ...(pack ? { unit_name: 'piece', unit_grams: Number(pack[1]) } : {}) });
  }
  const shake = rows.find(({ cells }) => cells[0] === 'Usual whey shake')?.cells[1] ?? '';
  const whey = /^\d+ g (.+?) and \d+ ml/i.exec(shake);
  const wheyLabel = /(\d+) kcal and (\d+) g protein per (\d+) g/i.exec(shake);
  if (whey?.[1] && wheyLabel) {
    const unit_grams = Number(wheyLabel[3]);
    result.push({ name: whey[1], basis: 'dry', source: 'label', unit_grams, unit_name: 'serving',
      nutrients: { ...unknown, kcal: Number(wheyLabel[1]) * 100 / unit_grams, protein: Number(wheyLabel[2]) * 100 / unit_grams } });
  }
  const comparable = rows.find(({ text }) => /Polmlek Cheder slices.*comparable Polmlek label/i.test(text));
  if (comparable) result.push({ name: 'Polmlek Cheder', basis: 'as_sold', nutrients: unknown, source: 'label_comparable',
    notes: 'The export records that a comparable label was used. Exact product macros were not recovered.' });
  return result;
}

export function parseExport(source: string) {
  const rows = sections(source);
  const year = source.match(/### October (20\d{2})/)?.[1];
  if (!year || !rows.some(({ section }) => section === 'Food diary')) throw new Error('The source is not the expected Fuel Markdown export.');
  const days = new Map<string, Day>();
  const skipped: Array<{ category: string; line: number }> = [];
  const conditional: Array<Day & { name: string }> = [];
  for (const row of rows.filter(({ section, cells }) => section === 'Food diary' && cells.length > 1)) {
    const [label = '', ...values] = row.cells;
    if (!/^[A-Za-z]{3}\s+\d/.test(label)) continue;
    const forecast = /^(.*?)\s+with\s+(.+)$/.exec(label);
    const date = getDate(forecast?.[1] ?? label, year);
    if (!date) { skipped.push({ category: 'overlapping_date_range', line: row.line }); continue; }
    const weekly = /weekly macro recap/i.test(row.subsection);
    const macros: MacroRanges = weekly ? { kcal: null, protein: recoveredRange(values[0]), carbs: recoveredRange(values[1]), fat: null }
      : { kcal: recoveredRange(values[0]), protein: recoveredRange(values[1]), carbs: recoveredRange(values[2]), fat: recoveredRange(values[3]) };
    if (!Object.values(macros).some(Boolean)) { skipped.push({ category: 'day_without_macros', line: row.line }); continue; }
    const day = { date, macros, note: values[4] ?? '', line: row.line };
    if (forecast?.[2]) { conditional.push({ ...day, name: forecast[2] }); continue; }
    const prior = days.get(date);
    if (prior) {
      for (const key of Object.keys(macros) as Array<keyof MacroRanges>) macros[key] ??= prior.macros[key];
      skipped.push({ category: 'overlapping_daily_recap_merged', line: prior.line });
    }
    days.set(date, day);
  }

  const pending = conditional.flatMap((scenario) => {
    const day = days.get(scenario.date);
    const grams = /\b(\d+) g\b/i.exec(scenario.note)?.[1];
    if (!day || !grams) { skipped.push({ category: 'conditional_without_baseline_or_weight', line: scenario.line }); return []; }
    const delta = (key: keyof MacroRanges): Range | null => {
      const first = day.macros[key];
      const later = scenario.macros[key];
      return first && later ? { min: Math.max(0, later.min - first.max), max: Math.max(0, later.max - first.min) } : null;
    };
    return [{ date: day.date, name: scenario.name, grams: Number(grams), note: scenario.note, macros: { kcal: delta('kcal'), protein: delta('protein'), carbs: delta('carbs'), fat: delta('fat') } }];
  });

  const recipes = rows.filter(({ section, cells }) => section === 'Recipes and repeat foods' && cells[1] && !/^Item$|^---$|^Repeat store products$/.test(cells[0] ?? ''))
    .map(({ cells }) => ({ name: cells[0]!, method: cells[1]! }));
  const prefixes: Record<string, string> = { 'Regular foods': 'regular_foods', Sauces: 'sauces', 'School food': 'school_food',
    'Kitchen equipment mentioned': 'kitchen_equipment', 'Logging details matter': 'logging_rules' };
  const preferences = rows.flatMap(({ section, text }) => {
    if (section !== 'Food and training preferences') return [];
    const match = /^\s*-\s*([^:]+):\s*(.+)$/u.exec(text);
    const key = match?.[1] && prefixes[match[1]];
    return key && match?.[2] ? [{ key, value: match[2] }] : [];
  });

  const workouts = (['A', 'B'] as const).map((code) => {
    const exercises: Exercise[] = [];
    for (const row of rows.filter(({ section, subsection }) => section === 'Gym and schedule' && subsection === `Workout ${code}`)) {
      const [name, prescription] = row.cells;
      if (name && prescription && name !== 'Exercise' && !name.startsWith('-')) {
        const parsed = exercise(name, prescription);
        if (parsed) exercises.push(parsed);
        else skipped.push({ category: 'unknown_workout_prescription', line: row.line });
      }
      const addition = /added ([\p{L}\s-]+?)\s+(\d+\s*×\s*\d+(?:[–-]\d+)?)\s+and\s+mentioned\s+(.+?)\.?$/iu.exec(row.text);
      if (addition?.[1] && addition[2]) {
        const item = exercise(addition[1], addition[2]);
        if (item) exercises.push({ ...item, notes: addition[3] });
      }
    }
    return { code, exercises };
  });
  if (!days.size || workouts.some(({ exercises }) => !exercises.length)) throw new Error('Required diary or workout sections could not be parsed.');
  return { year, days: [...days.values()].sort((x, y) => x.date.localeCompare(y.date)), pending, recipes, preferences, catalog: catalogFrom(rows), workouts, skipped };
}
