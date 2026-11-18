import { z } from 'zod';
import { equipmentNames, workoutCodes, workoutStatuses } from './training-schema.js';

const id = z.uuid();
const name = z.string().trim().min(1).max(200);
const note = z.string().trim().max(4_000);
const reps = z.number().int().positive().max(1_000);
const seconds = z.number().int().positive().max(86_400);

export const upsertExerciseInput = z.strictObject({
  id: id.optional(), name, equipment: z.enum(equipmentNames).nullish(), notes: note.nullish(), aliases: z.array(name).max(30).default([]),
});
export const templateExercise = z.strictObject({
  exercise_id: id, sets: z.number().int().min(1).max(100), per_side: z.boolean().default(false),
  rep_min: reps.optional(), rep_max: reps.optional(), seconds_min: seconds.optional(), seconds_max: seconds.optional(), notes: note.optional(),
}).refine((item) => {
  const repsValid = item.rep_min != null && item.rep_max != null && item.rep_min <= item.rep_max;
  const timeValid = item.seconds_min != null && item.seconds_max != null && item.seconds_min <= item.seconds_max;
  return (repsValid && item.seconds_min == null && item.seconds_max == null)
    || (timeValid && item.rep_min == null && item.rep_max == null);
}, { message: 'Use one ordered reps or seconds range.' });

export const updateTemplateInput = z.strictObject({ code: z.enum(workoutCodes), exercises: z.array(templateExercise).min(1).max(50) })
  .refine(({ exercises }) => new Set(exercises.map(({ exercise_id }) => exercise_id)).size === exercises.length, { message: 'Each exercise can occur once per template.' });

const loggedSet = z.strictObject({
  exercise_id: id, set_no: z.number().int().min(1).max(100), weight_kg: z.number().nonnegative().max(2_000).nullish(),
  reps: reps.nullish(), seconds: seconds.nullish(), rpe: z.number().min(1).max(10).nullish(), note: note.nullish(),
}).refine((set) => (set.reps != null) !== (set.seconds != null), { message: 'Enter either reps or seconds for each set.' });

export const logWorkoutInput = z.strictObject({
  idempotency_key: z.string().trim().min(1).max(200), session_id: id.optional(), template_id: id,
  date: z.iso.date(), started_at: z.iso.datetime({ offset: true }).nullish(),
  status: z.enum(workoutStatuses), notes: note.nullish(), sets: z.array(loggedSet).max(200).default([]),
}).refine((input) => (input.status === 'done' || !input.sets.length)
  && new Set(input.sets.map(({ exercise_id, set_no }) => `${exercise_id}:${set_no}`)).size === input.sets.length,
{ message: 'Log a single result per set on a completed workout.' });

export const bodyNoteInput = z.strictObject({ date: z.iso.date().optional(), note: note.nullable().optional() });
