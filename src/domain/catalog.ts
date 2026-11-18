import { eq, inArray, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../db/connect.js';
import { foods, recipes } from '../db/schema.js';
import { recordEvent } from './audit.js';
import { getRecipeInput, searchFoodsInput, upsertFoodInput, upsertRecipeInput } from './contracts.js';
import { DomainError } from './errors.js';
import { addMacros } from './macros.js';
import type { Client, RecipeIngredient } from './model.js';

export async function requireFood(db: Database | Transaction, id: string) {
  const [food] = await db.select().from(foods).where(eq(foods.id, id));
  if (!food) throw new DomainError('not_found', 'Food was not found.');
  return food;
}

async function recipeMacros(db: Database | Transaction, ingredients: RecipeIngredient[]) {
  const ids = [...new Set(ingredients.map(({ food_id }) => food_id))];
  const catalog = new Map((await db.select().from(foods).where(inArray(foods.id, ids))).map((food) => [food.id, food]));
  return addMacros(ingredients.map(({ food_id, grams, basis }) => {
    const food = catalog.get(food_id);
    if (!food) throw new DomainError('not_found', 'A recipe ingredient was not found.');
    if (food.basis !== basis) {
      throw new DomainError('invalid_input', `Use the ingredient's catalog weight basis (${food.basis}).`);
    }
    const multiplier = grams / 100;
    return {
      kcal: food.kcal == null ? null : food.kcal * multiplier,
      protein: food.protein == null ? null : food.protein * multiplier,
      carbs: food.carbs == null ? null : food.carbs * multiplier,
      fat: food.fat == null ? null : food.fat * multiplier,
    };
  }));
}

export async function requireRecipe(db: Database | Transaction, id: string) {
  const [recipe] = await db.select().from(recipes).where(eq(recipes.id, id));
  if (!recipe) throw new DomainError('not_found', 'Recipe was not found.');
  return { ...recipe, macros_per_batch: recipe.draft ? { kcal: null, protein: null, carbs: null, fat: null } : await recipeMacros(db, recipe.ingredients) };
}

function searchable(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/['’ʼ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function trigrams(value: string) {
  const letters = Array.from(` ${value} `);
  return new Set(letters.slice(0, -2).map((letter, i) => letter + letters[i + 1] + letters[i + 2]));
}

function searchScore(name: string, query: string, queryTrigrams: Set<string>) {
  if (name === query) return 4;
  if (name.startsWith(query)) return 3;
  if (name.includes(query)) return 2;
  if (query.length < 3) return 0;
  const candidate = trigrams(name);
  const matching = [...queryTrigrams].filter((part) => candidate.has(part)).length;
  const score = 2 * matching / (queryTrigrams.size + candidate.size);
  return score >= 0.3 ? score : 0;
}

export function createCatalog(db: Database) {
  return {
    async searchRecipes(payload: unknown) {
      const input = searchFoodsInput.parse(payload);
      const query = searchable(input.query);
      if (!query) return { recipes: [] };
      const queryTrigrams = trigrams(query);
      const rows = await db.select({ id: recipes.id, name: recipes.name, draft: recipes.draft, cooked_yield_g: recipes.cooked_yield_g }).from(recipes);
      const results = rows.map((recipe) => ({ recipe, score: searchScore(searchable(recipe.name), query, queryTrigrams) }))
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score || a.recipe.name.localeCompare(b.recipe.name, 'uk') || a.recipe.id.localeCompare(b.recipe.id));
      return { recipes: results.slice(0, input.limit).map(({ recipe }) => recipe) };
    },

    async searchFoods(payload: unknown) {
      const input = searchFoodsInput.parse(payload);
      const query = searchable(input.query);
      if (!query) return { foods: [] };
      const queryTrigrams = trigrams(query);
      const results = (await db.select().from(foods)).map((food) => {
        const names = [food.name, ...food.aliases, `${food.brand ?? ''} ${food.name}`];
        const score = Math.max(...names.map((name) => searchScore(searchable(name), query, queryTrigrams)));
        return { food, score };
      }).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score
        || a.food.name.localeCompare(b.food.name, 'uk') || a.food.id.localeCompare(b.food.id));
      return { foods: results.slice(0, input.limit).map(({ food }) => food) };
    },

    async upsertFood(client: Client, payload: unknown) {
      const input = upsertFoodInput.parse(payload);
      const { id, macros_per_100g, ...details } = input;
      const values = {
        ...details,
        ...macros_per_100g,
        brand: details.brand ?? null,
        store: details.store ?? null,
        unit_name: details.unit_name ?? null,
        unit_grams: details.unit_grams ?? null,
        notes: details.notes ?? null,
      };
      return db.transaction(async (tx) => {
        let rows: (typeof foods.$inferSelect)[];
        if (id) {
          const [previous] = await tx.select().from(foods).where(eq(foods.id, id)).for('update');
          if (!previous) throw new DomainError('not_found', 'Food was not found.');
          if (previous.basis !== values.basis) {
            throw new DomainError('invalid_input', 'Create a separate food for a different weight basis.');
          }
          rows = await tx.update(foods).set({ ...values, updated_at: sql`now()` }).where(eq(foods.id, id)).returning();
        } else {
          rows = await tx.insert(foods).values({ ...values, created_by_client: client }).returning();
        }
        const [food] = rows;
        if (!food) throw new Error('Food write returned no row.');
        await recordEvent(tx, client, 'upsert_food', input, [food.id]);
        return food;
      });
    },

    async getRecipe(payload: unknown) {
      const { recipe_id } = getRecipeInput.parse(payload);
      return requireRecipe(db, recipe_id);
    },

    async upsertRecipe(client: Client, payload: unknown) {
      const input = upsertRecipeInput.parse(payload);
      const { id, ...details } = input;
      const values = {
        ...details,
        cooked_yield_g: details.cooked_yield_g ?? null,
        method: details.method ?? null,
        notes: details.notes ?? null,
        draft: false,
      };
      return db.transaction(async (tx) => {
        const macros_per_batch = await recipeMacros(tx, values.ingredients);
        const [recipe] = id
          ? await tx.update(recipes).set({ ...values, updated_at: sql`now()`, version: sql`${recipes.version} + 1` })
            .where(eq(recipes.id, id)).returning()
          : await tx.insert(recipes).values({ ...values, created_by_client: client }).returning();
        if (!recipe) throw new DomainError('not_found', 'Recipe was not found.');
        await recordEvent(tx, client, 'upsert_recipe', input, [recipe.id]);
        return { ...recipe, macros_per_batch };
      });
    },
  };
}
