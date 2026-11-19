import type { Transaction } from '../db/connect.js';
import type { foodEntries } from '../db/schema.js';
import { requireFood, requireRecipe } from './catalog.js';
import { foodEntryInput, macroRanges } from './contracts.js';
import type { FoodEntryInput, MacroRanges } from './contracts.js';
import { DomainError } from './errors.js';
import { exactMacros, macroColumns, scaleMacros } from './macros.js';
import type { Basis } from './model.js';

export type EntryRow = typeof foodEntries.$inferSelect;

function range(min: number | null, max: number | null, estimate?: number) {
  return min == null || max == null ? null : { min, max, ...(estimate == null ? {} : { estimate }) };
}

export function presentEntry(row: EntryRow) {
  const {
    kcal_min, kcal_max, protein_min, protein_max, carbs_min, carbs_max, fat_min, fat_max, macro_estimates, ...entry
  } = row;
  return {
    ...entry,
    created_at: entry.created_at.toISOString(),
    updated_at: entry.updated_at.toISOString(),
    eaten_at: entry.eaten_at?.toISOString() ?? null,
    macros: {
      kcal: range(kcal_min, kcal_max, macro_estimates?.kcal),
      protein: range(protein_min, protein_max, macro_estimates?.protein),
      carbs: range(carbs_min, carbs_max, macro_estimates?.carbs),
      fat: range(fat_min, fat_max, macro_estimates?.fat),
    },
  };
}

function resolveWeight(input: FoodEntryInput, defaultPortion: number | null = null) {
  if (input.grams != null) return { portion_grams: null, effective_grams: input.grams };
  const portion_grams = input.portion_grams ?? defaultPortion;
  return {
    portion_grams,
    effective_grams: portion_grams == null ? null : portion_grams * input.portion_fraction!,
  };
}

async function calculateEntry(db: Transaction, input: FoodEntryInput) {
  if (input.food_id) {
    const food = await requireFood(db, input.food_id);
    if (input.basis && food.basis !== input.basis) {
      throw new DomainError('invalid_input', `Use the catalog basis (${food.basis}) or define a recipe with a measured cooked yield.`);
    }
    const weight = resolveWeight(input, food.unit_grams);
    if (weight.effective_grams == null) {
      throw new DomainError('invalid_input', 'Provide the reference grams for a fraction of this food.');
    }
    return {
      ...weight, basis: food.basis, macros: input.macros ?? exactMacros(food, weight.effective_grams / 100),
    };
  }

  if (input.recipe_id) {
    const recipe = await requireRecipe(db, input.recipe_id);
    if (recipe.draft && !input.macros) throw new DomainError('invalid_input', 'Complete the draft recipe or provide macro ranges for this entry.');
    if (input.basis && input.basis !== 'cooked') {
      throw new DomainError('invalid_input', 'Recipe portion weights use the cooked basis.');
    }
    const weight = resolveWeight(input, recipe.cooked_yield_g);
    if (input.macros) return { ...weight, basis: 'cooked' as const, macros: input.macros };
    let multiplier = input.portion_fraction;
    if (input.grams != null || input.portion_grams != null) {
      if (recipe.cooked_yield_g == null || weight.effective_grams == null) {
        throw new DomainError('invalid_input', 'Set the recipe’s measured cooked yield before logging a weight.');
      }
      multiplier = weight.effective_grams / recipe.cooked_yield_g;
    }
    return {
      ...weight, basis: 'cooked' as const, macros: exactMacros(recipe.macros_per_batch, multiplier!),
    };
  }

  return { ...resolveWeight(input), basis: input.basis ?? null, macros: input.macros! };
}

function historicalEntry(input: FoodEntryInput, previous: EntryRow, replaceMacros: boolean) {
  if (input.food_id !== previous.food_id || input.recipe_id !== previous.recipe_id || input.free_text !== previous.free_text
    || input.basis !== previous.basis || (replaceMacros && input.macros == null)) return;

  const weight = resolveWeight(input);
  let multiplier: number;
  if (previous.effective_grams != null && weight.effective_grams != null) {
    multiplier = weight.effective_grams / previous.effective_grams;
  } else if (previous.effective_grams == null && weight.effective_grams == null
    && previous.portion_fraction != null && input.portion_fraction != null) {
    multiplier = input.portion_fraction / previous.portion_fraction;
  } else {
    if (previous.macros_overridden && !replaceMacros) {
      throw new DomainError('invalid_input', 'Provide updated macro ranges or a reference weight to convert this estimate.');
    }
    return;
  }

  return {
    ...weight,
    basis: previous.basis,
    macros: replaceMacros ? input.macros! : scaleMacros(presentEntry(previous).macros, multiplier),
    macros_overridden: replaceMacros || previous.macros_overridden,
  };
}

export async function materializeEntry(db: Transaction, input: FoodEntryInput, previous?: EntryRow, replaceMacros = false) {
  const saved = previous && historicalEntry(input, previous, replaceMacros);
  const { basis, macros, portion_grams, effective_grams } = saved ?? await calculateEntry(db, input);
  macroRanges.parse(macros);
  return {
    date: input.date,
    slot: input.slot,
    food_id: input.food_id ?? null,
    recipe_id: input.recipe_id ?? null,
    free_text: input.free_text ?? null,
    grams: input.grams ?? null,
    portion_fraction: input.portion_fraction ?? null,
    portion_grams,
    effective_grams,
    basis,
    ...macroColumns(macros),
    macros_overridden: saved?.macros_overridden ?? (input.macros != null),
    confidence: input.confidence,
    status: input.status,
    eaten_at: input.eaten_at == null ? null : new Date(input.eaten_at),
    note: input.note ?? null,
  };
}

type EntryPatch = Partial<Omit<FoodEntryInput, 'basis' | 'macros'>> & { basis?: Basis | null; macros?: MacroRanges | null };

export function applyEntryPatch(previous: EntryRow, changes: EntryPatch) {
  const subjectChanged = [changes.food_id, changes.recipe_id, changes.free_text].some((value) => value != null)
    && (changes.food_id ?? changes.recipe_id ?? changes.free_text) !== (previous.food_id ?? previous.recipe_id ?? previous.free_text);
  const nextAmount = changes.grams != null
    ? { portion_fraction: null, portion_grams: null }
    : changes.portion_fraction != null ? { grams: null } : {};
  return foodEntryInput.parse({
    date: previous.date,
    slot: previous.slot,
    food_id: subjectChanged ? null : previous.food_id,
    recipe_id: subjectChanged ? null : previous.recipe_id,
    free_text: subjectChanged ? null : previous.free_text,
    grams: previous.grams,
    portion_fraction: previous.portion_fraction,
    portion_grams: subjectChanged ? null : previous.portion_grams,
    basis: subjectChanged ? null : previous.basis,
    macros: !subjectChanged && previous.macros_overridden ? presentEntry(previous).macros : null,
    confidence: previous.confidence,
    status: previous.status,
    eaten_at: previous.eaten_at?.toISOString(),
    note: previous.note,
    ...nextAmount,
    ...changes,
  });
}
