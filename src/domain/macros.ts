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
  return forNutrients((key) => ({ min: amounts[key] * multiplier, max: amounts[key] * multiplier }));
}

export function scaleMacros(ranges: MacroRanges, multiplier: number): MacroRanges {
  return forNutrients((key) => ({ min: ranges[key].min * multiplier, max: ranges[key].max * multiplier }));
}

export function addMacros(ingredients: MacroAmounts[]): MacroAmounts {
  return forNutrients((key) => ingredients.reduce((sum, ingredient) => sum + ingredient[key], 0));
}

function roundForDisplay(value: number) {
  return Math.round(value * 100) / 100;
}

export function summarizeMacros(entries: MacroRanges[]) {
  return forNutrients((key) => {
    const { min, max } = entries.reduce((sum, entry) => ({
      min: sum.min + entry[key].min,
      max: sum.max + entry[key].max,
    }), { min: 0, max: 0 });

    return { min: roundForDisplay(min), max: roundForDisplay(max), midpoint: roundForDisplay((min + max) / 2) };
  });
}

export function macroColumns(macros: MacroRanges) {
  return {
    kcal_min: macros.kcal.min,
    kcal_max: macros.kcal.max,
    protein_min: macros.protein.min,
    protein_max: macros.protein.max,
    carbs_min: macros.carbs.min,
    carbs_max: macros.carbs.max,
    fat_min: macros.fat.min,
    fat_max: macros.fat.max,
  };
}
