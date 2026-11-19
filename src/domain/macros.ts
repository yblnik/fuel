import type { MacroAmounts, MacroRanges } from './contracts.js';

export const nutrients = ['kcal', 'protein', 'carbs', 'fat'] as const;
type Nutrient = (typeof nutrients)[number];

function forNutrients<T>(getValue: (nutrient: Nutrient) => T): Record<Nutrient, T> {
  return {
    kcal: getValue('kcal'),
    protein: getValue('protein'),
    carbs: getValue('carbs'),
    fat: getValue('fat'),
  };
}

export function exactMacros(amounts: MacroAmounts, multiplier = 1): MacroRanges {
  return forNutrients((key) => {
    const amount = amounts[key];
    return amount == null ? null : { min: amount * multiplier, max: amount * multiplier };
  });
}

export function scaleMacros(ranges: MacroRanges, multiplier: number): MacroRanges {
  return forNutrients((key) => {
    const range = ranges[key];
    return range ? {
      min: range.min * multiplier, max: range.max * multiplier,
      ...(range.estimate == null ? {} : { estimate: range.estimate * multiplier }),
    } : null;
  });
}

export function addMacros(ingredients: MacroAmounts[]): MacroAmounts {
  return forNutrients((key) => ingredients.reduce<number | null>((sum, ingredient) => {
    const amount = ingredient[key];
    return sum == null || amount == null ? null : sum + amount;
  }, 0));
}

function roundForDisplay(value: number) {
  return Math.round(value * 100) / 100;
}

export function summarizeMacros(entries: MacroRanges[]) {
  return forNutrients((key) => {
    const known = entries.flatMap((entry) => entry[key] ? [entry[key]] : []);
    const min = known.reduce((sum, range) => sum + range.min, 0);
    const max = known.reduce((sum, range) => sum + range.max, 0);
    const estimate = known.some(range => range.estimate != null)
      ? roundForDisplay(known.reduce((sum, range) => sum + (range.estimate ?? (range.min + range.max) / 2), 0)) : undefined;
    const subtotal = {
      min: roundForDisplay(min), max: roundForDisplay(max), midpoint: roundForDisplay((min + max) / 2),
      ...(estimate == null ? {} : { estimate }),
    };
    return known.length === entries.length ? subtotal : {
      min: null, max: null, midpoint: null, missing_entries: entries.length - known.length, known_subtotal: known.length ? subtotal : null,
    };
  });
}

export function macroColumns(macros: MacroRanges) {
  const estimates: Partial<Record<Nutrient, number>> = {};
  for (const key of nutrients) {
    const value = macros[key]?.estimate;
    if (value != null) estimates[key] = value;
  }
  return {
    kcal_min: macros.kcal?.min ?? null,
    kcal_max: macros.kcal?.max ?? null,
    protein_min: macros.protein?.min ?? null,
    protein_max: macros.protein?.max ?? null,
    carbs_min: macros.carbs?.min ?? null,
    carbs_max: macros.carbs?.max ?? null,
    fat_min: macros.fat?.min ?? null,
    fat_max: macros.fat?.max ?? null,
    macro_estimates: Object.keys(estimates).length ? estimates : null,
  };
}
