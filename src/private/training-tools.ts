import { z } from 'zod';
import type { Database } from '../db/connect.js';
import type { Client } from '../domain/model.js';
import { createCatalog } from '../domain/catalog.js';
import { searchFoodsInput } from '../domain/contracts.js';
import { createDiary, undoInput } from '../domain/diary.js';
import { glucoseTools } from '../glucose/tools.js';
import { bodyNoteInput, logWorkoutInput, templateExercise, updateTemplateInput, upsertExerciseInput } from '../domain/training-contracts.js';
import { createTraining } from '../domain/training.js';
import { equipmentNames, workoutCodes, workoutStatuses } from '../domain/training-schema.js';
import { spikeTools } from '../spike/contracts.js';

const identifiers = { id: z.uuid(), created_at: z.string(), updated_at: z.string() };
const template = z.object({ ...identifiers, code: z.enum(workoutCodes), version: z.number().int(), exercises: z.array(templateExercise) });
const equipment = z.enum(equipmentNames).nullable();
const lastSet = z.object({ set_no: z.number().int(), weight_kg: z.number().nullable(), reps: z.number().nullable(), seconds: z.number().nullable(), date: z.iso.date() });
const nextWorkout = z.object({ next: z.enum(workoutCodes), template: template.extend({
  exercises: z.array(templateExercise.safeExtend({ name: z.string(), equipment, last_sets: z.array(lastSet) })),
}).nullable() });
const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const trainingTools = {
  undo_last: {
    description: 'Undo the most recent diary log, entry correction, or status change. Ask for confirmation and reuse the same idempotency key when retrying.',
    inputSchema: undoInput, outputSchema: z.object({ undone: z.boolean(), entry_ids: z.array(z.uuid()) }),
    annotations: { ...write, destructiveHint: true, idempotentHint: true },
  },
  search_recipes: {
    description: 'Find recipes by name. Drafts need verified ingredients and yield before automatic nutrition is available.',
    inputSchema: searchFoodsInput,
    outputSchema: z.object({ recipes: z.array(z.object({ id: z.uuid(), name: z.string(), draft: z.boolean(), cooked_yield_g: z.number().nullable() })) }),
    annotations: { ...write, readOnlyHint: true },
  },
  get_next_workout: {
    description: 'Read the next workout and previous logged sets for its exercises.', inputSchema: z.strictObject({}), outputSchema: nextWorkout,
    annotations: { ...write, readOnlyHint: true },
  },
  upsert_exercise: {
    description: 'Create or edit an exercise in the catalog. Provide the existing ID when editing.', inputSchema: upsertExerciseInput,
    outputSchema: z.object({ ...identifiers, name: z.string(), equipment, aliases: z.array(z.string()), notes: z.string().nullable() }), annotations: write,
  },
  update_template: {
    description: 'Create the next immutable version of workout A or B.', inputSchema: updateTemplateInput, outputSchema: template, annotations: write,
  },
  log_workout: {
    description: 'Log or resolve a workout and its sets. Reuse the same key when retrying. The latest completed workout advances the A/B rotation.',
    inputSchema: logWorkoutInput, outputSchema: z.object({ replayed: z.boolean(), session: z.object({ ...identifiers, date: z.iso.date(),
      template_id: z.uuid(), status: z.enum(workoutStatuses), notes: z.string().nullable(), started_at: z.string().nullable(),
    }) }), annotations: { ...write, idempotentHint: true },
  },
  body_note: {
    description: 'Read or save a plain-text body note. Use null to clear it. Fuel does not interpret these notes.', inputSchema: bodyNoteInput,
    outputSchema: z.object({ date: z.iso.date(), note: z.string().nullable() }), annotations: { ...write, destructiveHint: true },
  },
};

export const privateTools = {
  ...spikeTools,
  ...trainingTools,
  ...glucoseTools,
  log_food: { ...spikeTools.log_food, description: 'Log food entries with the amount actually eaten. Use a catalog food, a recipe, or free text. Reuse the same idempotency key when retrying.' },
  set_preference: { ...spikeTools.set_preference, description: 'Save a JSON preference under a key. Call get_context to read preferences.' },
  get_context: { ...spikeTools.get_context, outputSchema: spikeTools.get_context.outputSchema.extend({ next_workout: nextWorkout }) },
};

export type PrivateTool = keyof typeof privateTools;
export type TrainingTool = keyof typeof trainingTools;

export function privateCatalog() {
  return (Object.keys(privateTools) as PrivateTool[]).map((name) => {
    const { description, inputSchema, outputSchema } = privateTools[name];
    return { name, description, inputSchema: inputSchema.toJSONSchema({ io: 'input' }), outputSchema: outputSchema.toJSONSchema() };
  });
}

export function callTrainingTool(db: Database, client: Client, name: TrainingTool, input: unknown) {
  const training = createTraining(db, () => new Date());
  switch (name) {
    case 'undo_last': return createDiary(db, () => new Date()).undoLast(client, input);
    case 'search_recipes': return createCatalog(db).searchRecipes(input);
    case 'get_next_workout':
      trainingTools.get_next_workout.inputSchema.parse(input);
      return training.getNextWorkout();
    case 'upsert_exercise': return training.upsertExercise(client, input);
    case 'update_template': return training.updateTemplate(client, input);
    case 'log_workout': return training.logWorkout(client, input);
    case 'body_note': return training.bodyNote(client, input);
  }
}
