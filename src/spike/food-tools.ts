import {
  correctEntryInput, dayNoteInput, groceryListInput, handoffNoteInput, logFoodInput,
  setPreferenceInput, upsertFoodInput, upsertRecipeInput,
} from '../domain/contracts.js';
import { DomainError } from '../domain/errors.js';
import type { createFuel } from '../domain/fuel.js';
import type { Client } from '../domain/model.js';
import { spikeTools } from './contracts.js';
import type { SpikeTool } from './contracts.js';

export const diaryInstructions = 'Call get_context first. Log only the amount actually eaten. Use corrections for existing entries. Keep raw, dry, cooked, and drained weights distinct. Report carbs per entry and meal slot, use ranges for estimates, and only mark labels confirmed when you have the actual label. Fuel shows diary data and never gives insulin-dosing advice.';
export const testInstructions = `${diaryInstructions} Use fictional data only. Start new food, recipe, grocery list, free-text item names and notes with “Test ”. Use test_ keys for preferences.`;

type Fuel = ReturnType<typeof createFuel>;

function requireFictionalName(value: string | undefined | null) {
  if (value != null && !value.startsWith('Test ')) {
    throw new DomainError('invalid_input', 'Use a fictional name or note starting with “Test ”.');
  }
}

function validateTestWrite(name: SpikeTool, input: unknown) {
  switch (name) {
    case 'log_food':
      for (const entry of logFoodInput.parse(input).entries) {
        requireFictionalName(entry.free_text);
        requireFictionalName(entry.note);
      }
      break;
    case 'correct_entry': {
      const { changes } = correctEntryInput.parse(input);
      requireFictionalName(changes.free_text);
      requireFictionalName(changes.note);
      break;
    }
    case 'upsert_food': {
      const food = upsertFoodInput.parse(input);
      requireFictionalName(food.name);
      requireFictionalName(food.notes);
      break;
    }
    case 'upsert_recipe': {
      const recipe = upsertRecipeInput.parse(input);
      requireFictionalName(recipe.name);
      requireFictionalName(recipe.notes);
      break;
    }
    case 'handoff_note':
      requireFictionalName(handoffNoteInput.parse(input).note);
      break;
    case 'day_note':
      requireFictionalName(dayNoteInput.parse(input).note);
      break;
    case 'grocery_list': {
      const { operation: inputValue } = groceryListInput.parse(input);
      if (inputValue.action === 'create') requireFictionalName(inputValue.name);
      if (inputValue.action === 'add') for (const item of inputValue.items) requireFictionalName(item.free_text);
      break;
    }
    case 'set_preference':
      if (!setPreferenceInput.parse(input).key.startsWith('test_')) {
        throw new DomainError('invalid_input', 'Use a fictional preference with a test_ key.');
      }
      break;
  }
}

type Operation = (fuel: Fuel, client: Client, input: unknown, instructions: string) => Promise<unknown>;

const operations = {
  get_context: async (fuel, _client, _input, instructions) => ({ ...await fuel.getContext(), instructions }),
  get_day: (fuel, _client, input) => fuel.getDay(input),
  get_range: (fuel, _client, input) => fuel.getRange(input),
  log_food: (fuel, client, input) => fuel.logFood(client, input),
  correct_entry: (fuel, client, input) => fuel.correctEntry(client, input),
  set_entry_status: (fuel, client, input) => fuel.setEntryStatus(client, input),
  handoff_note: (fuel, client, input) => fuel.handoffNote(client, input),
  day_note: (fuel, client, input) => fuel.dayNote(client, input),
  search_foods: (fuel, _client, input) => fuel.searchFoods(input),
  upsert_food: (fuel, client, input) => fuel.upsertFood(client, input),
  get_recipe: (fuel, _client, input) => fuel.getRecipe(input),
  upsert_recipe: (fuel, client, input) => fuel.upsertRecipe(client, input),
  get_plan: (fuel, _client, input) => fuel.getPlan(input),
  plan_meals: (fuel, client, input) => fuel.planMeals(client, input),
  grocery_list: (fuel, client, input) => fuel.groceryList(client, input),
  set_preference: (fuel, client, input) => fuel.setPreference(client, input),
} satisfies Record<SpikeTool, Operation>;

export async function callFoodTool(fuel: Fuel, client: Client, name: SpikeTool, payload: unknown, sandbox: boolean) {
  const { inputSchema, outputSchema } = spikeTools[name];
  const input = inputSchema.parse(payload);
  if (sandbox) validateTestWrite(name, input);
  const result = await operations[name](fuel, client, input, sandbox ? testInstructions : diaryInstructions);
  return outputSchema.parse(JSON.parse(JSON.stringify(result)));
}
