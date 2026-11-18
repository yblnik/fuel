import { and, asc, between, eq, inArray, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/connect.js';
import { foodEntries, foods, profileKv, recipes, workoutSessions } from '../db/schema.js';
import { activeEntries } from '../domain/diary.js';
import { presentEntry } from '../domain/entry.js';
import { DomainError } from '../domain/errors.js';
import { summarizeMacros } from '../domain/macros.js';
import { countedStatuses } from '../domain/model.js';
import { convert, coverage, day, hour, kyiv, mgPerMmol, minute, readingsBetween, round, startOfDate } from './values.js';
import type { Reading } from './values.js';

const warning = 'Recorded glucose reflects food, insulin and other factors. Fuel has no pump data. Sensor warm-up cannot be identified reliably from these records.';
const minimumCoverage = 70;
const minimumMeals = 3;
const preferredRange = z.object({ low: z.number().positive(), high: z.number().positive() }).refine(({ low, high }) => low < high);
const preferenceUnit = z.enum(['mmol/L', 'mg/dL']);
type Unit = z.infer<typeof preferenceUnit>;
type Range = { low: number; high: number };
export const period = { start: z.iso.date(), end: z.iso.date() };
function validPeriod({ start, end }: { start: string; end: string }) {
  return end >= start && Date.parse(end) - Date.parse(start) < 90 * day;
}
export const analysisInput = z.strictObject(period).refine(validPeriod, 'Use an ordered date range of up to 90 days.');
export const glucoseInput = z.strictObject({ ...period, include_points: z.boolean().default(false), dataset: z.enum(['personal','sandbox']).default('personal') })
  .refine(validPeriod, 'Use an ordered date range of up to 90 days.')
  .refine(({ start,end,include_points }) => !include_points || Date.parse(end) - Date.parse(start) < 7 * day, 'Request points for up to seven days.');
export const mealInput = z.strictObject({ entry_id: z.uuid() });
export const compareInput = z.strictObject({ ...period, food_ids: z.array(z.uuid()).max(15).default([]), recipe_ids: z.array(z.uuid()).max(15).default([]) })
  .refine(validPeriod, 'Use an ordered date range of up to 90 days.');

const exactBounds = (start: string, end: string) => [startOfDate(start), startOfDate(new Date(Date.parse(end) + day).toISOString().slice(0,10))] as const;
const mean = (values: number[]) => values.length ? values.reduce((sum,value)=>sum+value,0) / values.length : null;
function ranges(data: Reading[], target: Range) {
  if (!data.length) return { below: null, within: null, above: null };
  const below = data.filter((row) => row.mgdl / mgPerMmol < target.low).length;
  const above = data.filter((row) => row.mgdl / mgPerMmol > target.high).length;
  return { below: round(100 * below / data.length), within: round(100 * (data.length - below - above) / data.length), above: round(100 * above / data.length) };
}
function summary(readings: Reading[], start: Date, end: Date, unit: Unit, target: Range) {
  const average = mean(readings.map((row) => row.mgdl));
  const variance = average == null ? null : mean(readings.map((row) => (row.mgdl - average) ** 2));
  return {
    n: readings.length, coverage_pct: coverage(readings, +start, +end), average: average == null ? null : convert(average,unit),
    coefficient_of_variation_pct: average == null || variance == null ? null : round(100 * Math.sqrt(variance) / average),
    reading_share_pct: ranges(readings,target),
  };
}
const points = (readings: Reading[], unit: Unit) => readings.map(({ ts,source,mgdl,trend }) => ({ ts: ts.toISOString(), source, value: convert(mgdl,unit), trend }));

async function preferences(db: Database) {
  const rows = await db.select({ key: profileKv.key, value: profileKv.value }).from(profileKv)
    .where(inArray(profileKv.key,['glucose_unit','glucose_range_mmol_l']));
  const map = new Map(rows.map(({ key,value })=>[key,value]));
  return {
    unit: preferenceUnit.safeParse(map.get('glucose_unit')).data ?? 'mmol/L' as const,
    target: preferredRange.safeParse(map.get('glucose_range_mmol_l')).data ?? { low: 3.9, high: 10 },
  };
}

async function selectedMeals(db: Database, start: string, end: string) {
  const rows = await db.select({ entry: foodEntries, food: foods.name, recipe: recipes.name })
    .from(foodEntries).leftJoin(foods,eq(foods.id,foodEntries.food_id)).leftJoin(recipes,eq(recipes.id,foodEntries.recipe_id))
    .where(and(between(foodEntries.date,start,end), isNotNull(foodEntries.eaten_at), inArray(foodEntries.status,[...countedStatuses]),activeEntries(db)))
    .orderBy(asc(foodEntries.eaten_at));
  type Entry = typeof rows[number];
  type Group = { start: number; date: string; last: number; entries: Entry[] };
  const groups: Group[] = [];
  const slots = new Map<string,Group>();
  for (const row of rows) {
    const ts = +row.entry.eaten_at!;
    const key = row.entry.date + ':' + row.entry.slot;
    const current = slots.get(key);
    if (current && ts - current.start <= 30 * minute) {
      current.entries.push(row);
      current.last = ts;
    } else {
      const group = { start:ts,last:ts,date:row.entry.date,entries:[row] };
      groups.push(group);
      slots.set(key,group);
    }
  }
  return groups.map((group,index) => ({
    ...group, id: group.entries[0]!.entry.id,
    overlapping: (index > 0 && group.start - groups[index-1]!.last < 2 * hour)
      || (index < groups.length - 1 && groups[index+1]!.start - group.start < 5 * hour),
  }));
}
type Meal = Awaited<ReturnType<typeof selectedMeals>>[number];
type Workouts = Awaited<ReturnType<typeof completedWorkouts>>;
function completedWorkouts(db: Database,start: string,end: string) {
  return db.select({ date: workoutSessions.date, started_at: workoutSessions.started_at }).from(workoutSessions)
    .where(and(between(workoutSessions.date,start,end),eq(workoutSessions.status,'done')));
}

function sliceReadings(readings: Reading[], start: number, end: number) {
  return readings.filter((row) => +row.ts >= start && +row.ts < end);
}
function closest(readings: Reading[], timestamp: number) {
  let closest: Reading | undefined;
  for (const reading of readings) {
    const delta = Math.abs(+reading.ts - timestamp);
    if (delta <= 5 * minute && (!closest || delta < Math.abs(+closest.ts - timestamp))) closest = reading;
  }
  return closest?.mgdl ?? null;
}

function metrics(meal: Meal, readings: Reading[], workouts: Workouts, target: Range) {
  const { start,date } = meal;
  const before = sliceReadings(readings,start-15*minute,start).map((row)=>row.mgdl).sort((a,b)=>a-b);
  const middle = Math.floor(before.length/2);
  const baseline = before.length < 2 ? null : before.length % 2 ? before[middle]! : (before[middle-1]!+before[middle]!)/2;
  const curve = sliceReadings(readings,start,start+5*hour);
  const firstFour = sliceReadings(curve,start,start+4*hour);
  const coverage_pct = coverage(firstFour,start,start+4*hour);
  const coverage_5h_pct = coverage(curve,start,start+5*hour);
  const peakWindow = coverage_5h_pct >= minimumCoverage ? curve : firstFour;
  const peak = coverage_pct >= minimumCoverage
    ? peakWindow.reduce<Reading | null>((high,row) => !high || row.mgdl > high.mgdl ? row : high,null) : null;
  const back = baseline == null || !peak ? null : curve.find((row) => +row.ts > +peak.ts && row.mgdl <= baseline) ?? null;
  const workoutNear = workouts.some((row) => row.started_at && Math.abs(+row.started_at - start) <= 2*hour);
  const workoutUnknown = workouts.some((row) => row.date === date && !row.started_at);
  const warnings = [
    ...(meal.overlapping ? ['overlapping_meal'] : []),
    ...(workoutNear ? ['workout_within_two_hours'] : []),
    ...(workoutUnknown ? ['workout_time_unknown'] : []),
    ...(coverage_pct < minimumCoverage || coverage_5h_pct < minimumCoverage ? ['data_gaps'] : []),
    ...(baseline == null ? ['missing_baseline'] : []),
  ];
  return {
    baseline, peak: peak?.mgdl ?? null, minutes_to_peak: peak ? round((+peak.ts-start)/minute) : null,
    rise: peak == null || baseline == null ? null : peak.mgdl - baseline,
    value_at_2h: closest(curve,start+2*hour), value_at_3h: closest(curve,start+3*hour),
    minutes_back_to_baseline: back ? round((+back.ts-start)/minute) : null,
    coverage_pct, coverage_5h_pct, n: firstFour.length, time_in_range_pct: ranges(firstFour,target).within,
    warnings, overlapping_meal: meal.overlapping, curve,
  };
}
type Metrics = ReturnType<typeof metrics>;
function qualified(metrics: Metrics): metrics is Metrics & { rise: number; minutes_to_peak: number } {
  return metrics.rise != null && metrics.minutes_to_peak != null && !metrics.warnings.some((flag) => ['overlapping_meal','workout_within_two_hours','workout_time_unknown'].includes(flag));
}
function datasetInfo(target: Range,unit: Unit) {
  return { warning, unit, target_mmol_l: target };
}
function prev(date: string) { return new Date(Date.parse(date)-day).toISOString().slice(0,10); }
function next(date: string) { return new Date(Date.parse(date)+day).toISOString().slice(0,10); }
async function acrossMeals(db: Database, start: string, end: string, settings: Awaited<ReturnType<typeof preferences>>) {
  const [from,to] = exactBounds(start,end);
  const [meals,glucose,workouts] = await Promise.all([
    selectedMeals(db,prev(start),next(end)),readingsBetween(db,new Date(+from-15*minute),new Date(+to+5*hour)),completedWorkouts(db,prev(start),next(end)),
  ]);
  const measured = meals.filter((meal)=>meal.date >= start && meal.date <= end)
    .map((meal)=>({ meal, response:metrics(meal,glucose,workouts,settings.target) }));
  return { measured, glucose, workouts, from, to };
}

export function createGlucose(db: Database) {
  return {
    async getGlucose(payload: unknown) {
      const {start,end,include_points,dataset} = glucoseInput.parse(payload);
      const [from,to] = exactBounds(start,end);
      const [{ unit,target },readings] = await Promise.all([preferences(db),readingsBetween(db,from,to,dataset==='sandbox')]);
      return {
        start,end,dataset,...datasetInfo(target,unit),summary:summary(readings,from,to,unit,target),
        points:include_points ? points(readings,unit) : [],
      };
    },
    async getMealResponse(payload: unknown) {
      const { entry_id } = mealInput.parse(payload);
      const [entry] = await db.select({ date:foodEntries.date,eaten_at:foodEntries.eaten_at }).from(foodEntries)
        .where(and(eq(foodEntries.id,entry_id),activeEntries(db),inArray(foodEntries.status,[...countedStatuses])));
      if (!entry) throw new DomainError('not_found','An active eaten entry was not found.');
      if (!entry.eaten_at) throw new DomainError('invalid_input','Add the time eaten before viewing a meal response.');
      const settings = await preferences(db);
      const { measured } = await acrossMeals(db,entry.date,entry.date,settings);
      const match = measured.find(({meal})=>meal.entries.some((row)=>row.entry.id===entry_id));
      if (!match) throw new DomainError('not_found','A timed meal was not found.');
      const { meal,response:{curve,baseline,peak,rise,value_at_2h,value_at_3h,...stats} } = match;
      const value = (mg: number | null) => mg == null ? null : convert(mg,settings.unit);
      return {
        ...datasetInfo(settings.target,settings.unit), id:meal.id, start_ts:new Date(meal.start).toISOString(),
        items:meal.entries.map((row)=>({id:row.entry.id,name:row.food ?? row.recipe ?? row.entry.free_text ?? ''})),
        macros:summarizeMacros(meal.entries.map((row)=>presentEntry(row.entry).macros)),
        baseline:value(baseline),peak:value(peak),rise:value(rise),value_at_2h:value(value_at_2h),value_at_3h:value(value_at_3h),
        ...stats,curve:points(curve,settings.unit),
      };
    },
    async compare(payload: unknown, scorecard: boolean) {
      const {start,end,food_ids,recipe_ids} = compareInput.parse(payload);
      const settings = await preferences(db);
      const { measured } = await acrossMeals(db,start,end,settings);
      const filter = new Set([...food_ids,...recipe_ids]);
      const bySubject = new Map<string, { name:string; type:'food'|'recipe'; all:Metrics[] }>();
      for (const {meal,response} of measured) {
        const added = new Set<string>();
        for (const {entry,food,recipe} of meal.entries) {
          const id = entry.food_id ?? entry.recipe_id;
          const name = food ?? recipe;
          if (!id || !name || added.has(id) || (filter.size && !filter.has(id))) continue;
          added.add(id);
          let group = bySubject.get(id);
          if (!group) {
            group = { name,type:entry.food_id ? 'food' : 'recipe',all:[] };
            bySubject.set(id,group);
          }
          group.all.push(response);
        }
      }
      const entries = [...bySubject].map(([id,{name,type,all}])=>{
        const suitable = all.filter(qualified);
        const n = suitable.length;
        const rise = n >= minimumMeals ? mean(suitable.map((row)=>row.rise)) : null;
        const peak = n >= minimumMeals ? mean(suitable.map((row)=>row.minutes_to_peak)) : null;
        const classes = suitable.map((row)=>row.minutes_to_peak>=180 && row.rise>=1.5*mgPerMmol && row.coverage_5h_pct>=minimumCoverage
          ? 'late_rise' as const : row.coverage_5h_pct < minimumCoverage ? 'mixed' as const
            : row.rise>=3*mgPerMmol ? 'big_rise' as const : row.rise<1.5*mgPerMmol ? 'steady' as const : 'mixed' as const);
        const category = !scorecard || n < minimumMeals ? null : classes.find((choice)=>classes.filter((row)=>row===choice).length/n>=2/3) ?? 'mixed';
        return {
          id,name,type,n,total_meals:all.length,coverage_pct:round(mean(all.map((row)=>row.coverage_pct)) ?? 0),
          mean_rise:rise == null ? null : convert(rise,settings.unit), mean_minutes_to_peak:peak == null ? null : round(peak),
          time_in_range_pct:n>=minimumMeals ? round(mean(suitable.map((row)=>row.time_in_range_pct ?? 0)) ?? 0) : null,
          category, confidence:n<minimumMeals ? 'insufficient' as const : n>=8 ? 'higher' as const : 'limited' as const,
        };
      });
      return {
        ...datasetInfo(settings.target,settings.unit),start,end,minimum_meals:minimumMeals,entries,
        methodology: 'Comparisons use meals with a baseline and at least 70% coverage in the first four hours. Overlapping meals and nearby or untimed same-day workouts are excluded. Values describe recorded meals, which may contain other foods.',
      };
    },
    async patterns(payload: unknown) {
      const {start,end} = analysisInput.parse(payload);
      const settings = await preferences(db);
      const { measured,glucose,workouts,from,to } = await acrossMeals(db,start,end,settings);
      const ranked = measured.flatMap(({meal,response})=>qualified(response) ? [{meal,response}] : []);
      const workoutDays = new Set(workouts.map((row)=>row.date));
      const hourly = new Intl.DateTimeFormat('en-GB',{timeZone:kyiv,hour:'numeric',hourCycle:'h23'});
      const dateFormat = new Intl.DateTimeFormat('sv-SE',{timeZone:kyiv,year:'numeric',month:'2-digit',day:'2-digit'});
      const relevant = sliceReadings(glucose,+from,+to);
      const nights = relevant.filter((row)=>Number(hourly.format(row.ts))<6);
      const numberOfNights = new Set(nights.map((row)=>dateFormat.format(row.ts))).size;
      const days = Math.round((Date.parse(end)-Date.parse(start))/day)+1;
      const group = (name: string, matches: typeof ranked) => {
        const average = matches.length >= minimumMeals ? mean(matches.map(({response})=>response.rise)) : null;
        return { name,n:matches.length,coverage_pct:round(mean(matches.map(({response})=>response.coverage_pct)) ?? 0),
          mean_rise:average == null ? null : convert(average,settings.unit) };
      };
      return {
        ...datasetInfo(settings.target,settings.unit),start,end,minimum_meals:minimumMeals,n:ranked.length,
        coverage_pct:coverage(relevant,+from,+to),
        biggest_rises:ranked.length < minimumMeals ? [] : [...ranked].sort((a,b)=>b.response.rise-a.response.rise).slice(0,5)
          .map(({meal,response})=>({entry_id:meal.id,date:meal.date,rise:convert(response.rise,settings.unit),coverage_pct:response.coverage_pct})),
        groups:[
          group('training_day',ranked.filter(({meal})=>workoutDays.has(meal.date))),
          group('no_workout_logged',ranked.filter(({meal})=>!workoutDays.has(meal.date))),
          group('late_peak_with_fat_at_least_30g',ranked.filter(({meal,response})=>response.minutes_to_peak>=180
            && response.coverage_5h_pct>=minimumCoverage && (summarizeMacros(meal.entries.map((row)=>presentEntry(row.entry).macros)).fat.min ?? 0)>=30)),
        ],
        overnight:{n:numberOfNights,readings:nights.length,coverage_pct:Math.min(100,round(nights.length/(72*days)*100)),
          average:numberOfNights>=minimumMeals ? convert(mean(nights.map((row)=>row.mgdl))!,settings.unit) : null},
      };
    },
  };
}
