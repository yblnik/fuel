import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, jsonb, numeric, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { auditFields } from '../db/audit-fields.js';

export const equipmentNames = ['machine', 'cable', 'dumbbell', 'barbell', 'bodyweight'] as const;
export const workoutCodes = ['A', 'B'] as const;
export const workoutStatuses = ['planned', 'done', 'skipped'] as const;

export type TemplateExercise = {
  exercise_id: string; sets: number; rep_min?: number; rep_max?: number; per_side: boolean;
  seconds_min?: number; seconds_max?: number; notes?: string;
};

export const equipment = pgEnum('exercise_equipment', equipmentNames);
export const workoutCode = pgEnum('workout_code', workoutCodes);
export const workoutStatus = pgEnum('workout_status', workoutStatuses);

export const exercises = pgTable('exercises', {
  ...auditFields(), name: text().notNull(), equipment: equipment(), notes: text(),
  aliases: text().array().default(sql`'{}'`).notNull(),
}, (table) => [uniqueIndex('exercise_unique_name').on(sql`lower(${table.name})`)]);

export const workoutTemplates = pgTable('workout_templates', {
  ...auditFields(), code: workoutCode().notNull(), version: integer().notNull(), exercises: jsonb().$type<TemplateExercise[]>().notNull(),
}, (table) => [uniqueIndex('workout_template_version').on(table.code, table.version)]);

export const rotationState = pgTable('rotation_state', {
  ...auditFields(), singleton: boolean().default(true).unique().notNull(), next: workoutCode().notNull(),
}, (table) => [check('rotation_singleton', sql`${table.singleton}`)]);

export const workoutSessions = pgTable('workout_sessions', {
  ...auditFields(), date: date().notNull(), template_id: uuid().notNull().references(() => workoutTemplates.id), status: workoutStatus().notNull(), notes: text(),
  started_at: timestamp({ withTimezone: true }),
}, (table) => [index('workout_session_date').on(table.date)]);

export const setLogs = pgTable('set_logs', {
  ...auditFields(), session_id: uuid().notNull().references(() => workoutSessions.id), exercise_id: uuid().notNull().references(() => exercises.id),
  set_no: integer().notNull(), weight_kg: numeric({ mode: 'number' }), reps: integer(), seconds: integer(), rpe: numeric({ mode: 'number' }), note: text(),
}, (table) => [uniqueIndex('workout_exercise_set_number').on(table.session_id, table.exercise_id, table.set_no)]);

export const bodyNotes = pgTable('body_notes', { ...auditFields(), date: date().notNull().unique(), note: text() });
