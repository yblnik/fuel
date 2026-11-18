import { and, asc, desc, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { Database } from '../db/connect.js';
import { events } from '../db/schema.js';
import { recordEvent } from './audit.js';
import { kyivDate } from './dates.js';
import { DomainError } from './errors.js';
import type { Client } from './model.js';
import { bodyNoteInput, logWorkoutInput, updateTemplateInput, upsertExerciseInput } from './training-contracts.js';
import { bodyNotes, exercises, rotationState, setLogs, workoutSessions, workoutTemplates } from './training-schema.js';

export function createTraining(db: Database, clock: () => Date) {
  return {
    async getNextWorkout() {
      const [rotation] = await db.select().from(rotationState);
      const next = rotation?.next ?? 'A';
      const [template] = await db.select().from(workoutTemplates).where(eq(workoutTemplates.code, next)).orderBy(desc(workoutTemplates.version)).limit(1);
      if (!template) return { next, template: null };
      const ids = template.exercises.map(({ exercise_id }) => exercise_id);
      const [catalog, logs] = await Promise.all([
        db.select().from(exercises).where(inArray(exercises.id, ids)),
        db.select({ ...getTableColumns(setLogs), date: workoutSessions.date }).from(setLogs)
          .innerJoin(workoutSessions, eq(setLogs.session_id, workoutSessions.id))
          .where(and(inArray(setLogs.exercise_id, ids), eq(workoutSessions.status, 'done')))
          .orderBy(desc(workoutSessions.date), desc(workoutSessions.updated_at), asc(setLogs.set_no)),
      ]);
      const items = template.exercises.map((exercise) => {
        const info = catalog.find(({ id }) => id === exercise.exercise_id);
        const last = logs.find(({ exercise_id }) => exercise_id === exercise.exercise_id);
        return {
          ...exercise, name: info?.name ?? 'Exercise', equipment: info?.equipment ?? null,
          last_sets: last ? logs.filter((log) => log.exercise_id === exercise.exercise_id && log.session_id === last.session_id) : [],
        };
      });
      return { next, template: { ...template, exercises: items } };
    },

    async upsertExercise(client: Client, payload: unknown) {
      const { id, ...input } = upsertExerciseInput.parse(payload);
      return db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(5, 1)`);
        const [named] = await tx.select({ id: exercises.id }).from(exercises).where(sql`lower(${exercises.name}) = lower(${input.name})`);
        if (named && named.id !== id) throw new DomainError('conflict', 'This exercise name is already in the catalog.');
        const values = { ...input, equipment: input.equipment ?? null, notes: input.notes ?? null };
        const [exercise] = id ? await tx.update(exercises).set({ ...values, updated_at: sql`now()` }).where(eq(exercises.id, id)).returning()
          : await tx.insert(exercises).values({ ...values, created_by_client: client }).returning();
        if (!exercise) throw new DomainError('not_found', 'Exercise was not found.');
        await recordEvent(tx, client, 'upsert_exercise', payload, [exercise.id]);
        return exercise;
      });
    },

    async updateTemplate(client: Client, payload: unknown) {
      const input = updateTemplateInput.parse(payload);
      return db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(5, ${input.code === 'A' ? 2 : 3}::integer)`);
        const ids = input.exercises.map(({ exercise_id }) => exercise_id);
        if ((await tx.select({ id: exercises.id }).from(exercises).where(inArray(exercises.id, ids))).length !== ids.length) {
          throw new DomainError('not_found', 'An exercise in the template was not found.');
        }
        const [last] = await tx.select({ version: workoutTemplates.version }).from(workoutTemplates)
          .where(eq(workoutTemplates.code, input.code)).orderBy(desc(workoutTemplates.version)).limit(1);
        const [template] = await tx.insert(workoutTemplates).values({ ...input, version: (last?.version ?? 0) + 1, created_by_client: client }).returning();
        if (!template) throw new Error('Workout template write returned no row.');
        await recordEvent(tx, client, 'update_template', input, [template.id]);
        return template;
      });
    },

    async logWorkout(client: Client, payload: unknown) {
      const input = logWorkoutInput.parse(payload);
      const { idempotency_key, session_id, sets, started_at, ...details } = input;
      const times = started_at === undefined ? {} : { started_at: started_at ? new Date(started_at) : null };
      if (times.started_at && kyivDate(times.started_at) !== details.date) {
        throw new DomainError('invalid_input', 'The workout start time must be on its Kyiv diary date.');
      }
      const request_hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      return db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(5, 4)`);
        const [event] = await tx.select().from(events).where(and(eq(events.tool, 'log_workout'), eq(events.idempotency_key, idempotency_key)));
        if (event) {
          if (event.request_hash !== request_hash) throw new DomainError('conflict', 'This idempotency key belongs to another workout.');
          const [session] = await tx.select().from(workoutSessions).where(eq(workoutSessions.id, event.result_ids[0]!));
          if (!session) throw new Error('An audited workout session was not found.');
          return { session, replayed: true };
        }
        const [template] = await tx.select().from(workoutTemplates).where(eq(workoutTemplates.id, details.template_id));
        if (!template) throw new DomainError('not_found', 'Workout template was not found.');
        const expected = new Map(template.exercises.map((exercise) => [exercise.exercise_id, exercise]));
        if (sets.some((set) => !expected.has(set.exercise_id)
          || (expected.get(set.exercise_id)?.seconds_min != null) !== (set.seconds != null))) {
          throw new DomainError('invalid_input', 'Use an exercise and measurement from this template version.');
        }
        const [session] = session_id
          ? await tx.update(workoutSessions).set({ ...details, ...times, notes: details.notes ?? null, updated_at: sql`now()` }).where(and(
            eq(workoutSessions.id, session_id), eq(workoutSessions.template_id, template.id), eq(workoutSessions.status, 'planned'),
          )).returning()
          : await tx.insert(workoutSessions).values({ ...details, ...times, created_by_client: client }).returning();
        if (!session) throw new DomainError('conflict', 'Only a planned workout with this template version can be resolved.');
        const records = sets.length ? await tx.insert(setLogs).values(sets.map((set) => ({ ...set, session_id: session.id, created_by_client: client }))).returning({ id: setLogs.id }) : [];
        if (session.status === 'done') {
          const [latest] = await tx.select({ id: workoutSessions.id }).from(workoutSessions).where(eq(workoutSessions.status, 'done'))
            .orderBy(desc(workoutSessions.date), desc(workoutSessions.updated_at)).limit(1);
          if (latest?.id === session.id) {
            const next = template.code === 'A' ? 'B' : 'A';
            await tx.insert(rotationState).values({ next, created_by_client: client }).onConflictDoUpdate({
              target: rotationState.singleton, set: { next, updated_at: sql`now()` },
            });
          }
        }
        await recordEvent(tx, client, 'log_workout', input, [session.id, ...records.map(({ id }) => id)], { idempotency_key, request_hash });
        return { session, replayed: false };
      });
    },

    async bodyNote(client: Client, payload: unknown) {
      const input = bodyNoteInput.parse(payload);
      const date = input.date ?? kyivDate(clock());
      const note = input.note;
      if (note === undefined) {
        const [row] = await db.select({ note: bodyNotes.note }).from(bodyNotes).where(eq(bodyNotes.date, date));
        return { date, note: row?.note ?? null };
      }
      return db.transaction(async (tx) => {
        const [row] = await tx.insert(bodyNotes).values({ date, note, created_by_client: client }).onConflictDoUpdate({
          target: bodyNotes.date, set: { note, updated_at: sql`now()` },
        }).returning({ id: bodyNotes.id });
        if (!row) throw new Error('Body note write returned no row.');
        await recordEvent(tx, client, 'body_note', { date, note }, [row.id]);
        return { date, note };
      });
    },
  };
}
