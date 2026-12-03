import { sql } from 'drizzle-orm';
import { check, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const siteOwners = sqliteTable('site_owners', {
  account: text().primaryKey().notNull(),
  owner: text().notNull().unique(),
});

export const trackingState = sqliteTable('tracking_state', {
  owner: text().primaryKey(),
  version: integer().notNull(),
  presets: text().notNull(),
  recent: text().notNull(),
  hiddenTags: text('hidden_tags').notNull().default('[]'),
  resume: text(),
  carry: integer().notNull(),
  lastBoundary: integer('last_boundary'),
}, t => [check('valid_version', sql`${t.version} >= 0`)]);

export const intervals = sqliteTable('intervals', {
  owner: text().notNull(),
  id: text().notNull(),
  kind: text({ enum: ['task', 'interrupt'] }).notNull(),
  content: text().notNull(),
  start: integer().notNull(),
  end: integer(),
}, t => [
  primaryKey({ columns: [t.owner, t.id] }),
  uniqueIndex('one_active_interval').on(t.owner).where(sql`${t.end} IS NULL`),
  check('interval_kind', sql`${t.kind} IN ('task', 'interrupt')`),
  check('positive_interval', sql`${t.end} IS NULL OR ${t.end} > ${t.start}`),
]);

export const operations = sqliteTable('operations', {
  owner: text().notNull(),
  opId: text('op_id').notNull(),
  outcome: text({ enum: ['applied', 'unapplied'] }).notNull(),
  baseVersion: integer('base_version'),
  command: text(),
  recordedAt: integer('recorded_at').notNull().default(0),
  issuedCursor: integer('issued_cursor').notNull().default(0),
}, t => [
  primaryKey({ columns: [t.owner, t.opId] }),
  uniqueIndex('one_operation_per_version').on(t.owner, t.baseVersion),
  check('receipt_shape', sql`
    (${t.outcome} = 'unapplied' AND ${t.baseVersion} IS NULL AND ${t.command} IS NULL)
    OR (${t.outcome} = 'applied' AND ${t.baseVersion} IS NOT NULL AND ${t.baseVersion} >= 0
      AND ${t.command} IS NOT NULL AND json_valid(${t.command}))
  `),
]);

export const receiptArchive = sqliteTable('receipt_archive', {
  owner: text().primaryKey().notNull(),
  retired: integer().notNull(),
  applied: integer().notNull(),
});
