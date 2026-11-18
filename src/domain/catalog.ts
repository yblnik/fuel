import { eq, inArray, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../db/connect.js';
import { foods, recipes } from '../db/schema.js';
import { recordEvent } from './audit.js';
import { getRecipeInput, upsertFoodInput, upsertRecipeInput } from './contracts.js';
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
      kcal: food.kcal * multiplier,
      protein: food.protein * multiplier,
      carbs: food.carbs * multiplier,
      fat: food.fat * multiplier,
    };
  }));
}

export async function requireRecipe(db: Database | Transaction, id: string) {
  const [recipe] = await db.select().from(recipes).where(eq(recipes.id, id));
  if (!recipe) throw new DomainError('not_found', 'Recipe was not found.');
  return { ...recipe, macros_per_batch: await recipeMacros(db, recipe.ingredients) };
}

export function createCatalog(db: Database) {
  return {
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
