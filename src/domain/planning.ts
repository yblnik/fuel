import { and, asc, between, desc, eq, getTableColumns, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../db/connect.js';
import { foods, groceryItems, groceryLists, mealPlans, recipes } from '../db/schema.js';
import { recordEvent } from './audit.js';
import { requireFood, requireRecipe } from './catalog.js';
import { getPlanInput, groceryListInput, planMealsInput } from './contracts.js';
import { kyivDate } from './dates.js';
import { DomainError } from './errors.js';
import type { Client } from './model.js';

async function groceryItemsFor(db: Database | Transaction, id: string) {
  return db.select({ ...getTableColumns(groceryItems), display_name: sql<string>`coalesce(${foods.name}, ${groceryItems.free_text})` })
    .from(groceryItems).leftJoin(foods, eq(groceryItems.food_id, foods.id)).where(eq(groceryItems.list_id, id))
    .orderBy(asc(groceryItems.created_at), asc(groceryItems.id));
}

type GroceryList = typeof groceryLists.$inferSelect;
type GroceryItem = Awaited<ReturnType<typeof groceryItemsFor>>[number];

function grocerySummary(list: GroceryList, items: GroceryItem[]) {
  const pricedCents = items.reduce((sum, item) => sum + Math.round((item.price_uah ?? 0) * 100), 0);
  return {
    ...list, items, priced_total_uah: pricedCents / 100,
    unpriced_items: items.filter(({ price_uah }) => price_uah == null).length,
    remaining_budget_uah: list.budget_uah == null ? null : (Math.round(list.budget_uah * 100) - pricedCents) / 100,
  };
}

export function createPlanning(db: Database, clock: () => Date) {
  return {
    async getPlan(payload: unknown) {
      const input = getPlanInput.parse(payload);
      const start = input.start ?? kyivDate(clock());
      const end = input.end ?? start;
      const items = await db.select({ ...getTableColumns(mealPlans), display_name: sql<string>`coalesce(${foods.name}, ${recipes.name})` })
        .from(mealPlans).leftJoin(foods, eq(mealPlans.food_id, foods.id)).leftJoin(recipes, eq(mealPlans.recipe_id, recipes.id))
        .where(between(mealPlans.date, start, end))
        .orderBy(asc(mealPlans.date), asc(mealPlans.slot), asc(mealPlans.created_at), asc(mealPlans.id));
      return { start, end, items };
    },

    async planMeals(client: Client, payload: unknown) {
      const { operation: input } = planMealsInput.parse(payload);
      return db.transaction(async (tx) => {
        if (input.action === 'add') {
          for (const item of input.items) {
            if (item.food_id) await requireFood(tx, item.food_id);
            if (item.recipe_id) await requireRecipe(tx, item.recipe_id);
          }
          const items = await tx.insert(mealPlans).values(input.items.map((item) => ({ ...item, created_by_client: client }))).returning();
          await recordEvent(tx, client, 'plan_meals', input, items.map(({ id }) => id));
          return { items, removed_id: null };
        }

        const [previous] = await tx.select().from(mealPlans).where(eq(mealPlans.id, input.id)).for('update');
        if (!previous) throw new DomainError('not_found', 'Planned item was not found.');
        if (input.action === 'remove') {
          await tx.delete(mealPlans).where(eq(mealPlans.id, input.id));
          await recordEvent(tx, client, 'plan_meals', { ...input, previous }, [input.id]);
          return { items: [], removed_id: input.id };
        }
        const items = await tx.update(mealPlans).set({ date: input.date, slot: input.slot ?? previous.slot, updated_at: sql`now()` })
          .where(eq(mealPlans.id, input.id)).returning();
        await recordEvent(tx, client, 'plan_meals', { ...input, previous }, [input.id]);
        return { items, removed_id: null };
      });
    },

    async groceryList(client: Client, payload: unknown) {
      const { operation: input } = groceryListInput.parse(payload);
      if (input.action === 'list') {
        const lists = await db.select().from(groceryLists).orderBy(desc(groceryLists.created_at), asc(groceryLists.id));
        return { lists, list: null };
      }
      if (input.action === 'read') {
        const [list] = await db.select().from(groceryLists).where(eq(groceryLists.id, input.list_id));
        if (!list) throw new DomainError('not_found', 'Grocery list was not found.');
        return { lists: [], list: grocerySummary(list, await groceryItemsFor(db, list.id)) };
      }

      return db.transaction(async (tx) => {
        if (input.action === 'create') {
          const { name, store, budget_uah } = input;
          const [list] = await tx.insert(groceryLists).values({ name, store, budget_uah, created_by_client: client }).returning();
          if (!list) throw new Error('Grocery list write returned no row.');
          await recordEvent(tx, client, 'grocery_list', input, [list.id]);
          return { lists: [], list: grocerySummary(list, []) };
        }

        const [list] = await tx.select().from(groceryLists).where(eq(groceryLists.id, input.list_id)).for('update');
        if (!list) throw new DomainError('not_found', 'Grocery list was not found.');
        if (input.action === 'add') {
          for (const item of input.items) if (item.food_id) await requireFood(tx, item.food_id);
          const items = await tx.insert(groceryItems).values(input.items.map((item) => ({
            ...item, list_id: list.id, created_by_client: client,
          }))).returning({ id: groceryItems.id });
          await recordEvent(tx, client, 'grocery_list', input, [list.id, ...items.map(({ id }) => id)]);
        } else {
          const where = and(eq(groceryItems.list_id, list.id), eq(groceryItems.id, input.item_id));
          const [previous] = await tx.select().from(groceryItems).where(where);
          if (!previous) throw new DomainError('not_found', 'This item was not found in the grocery list.');
          await tx.update(groceryItems).set({ status: input.status, updated_at: sql`now()` }).where(where);
          await recordEvent(tx, client, 'grocery_list', { ...input, previous_status: previous.status }, [list.id, previous.id]);
        }
        return { lists: [], list: grocerySummary(list, await groceryItemsFor(tx, list.id)) };
      });
    },
  };
}
