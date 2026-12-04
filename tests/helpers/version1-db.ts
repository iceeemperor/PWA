import { openDB } from 'idb';

/** Builds the stage 1 database exactly as stage 1 did (version 1: todos, queue, meta) and fills it. */
export async function seedVersion1(name: string, data: { todos: object[]; queue: object[]; meta: Record<string, unknown> }) {
  const db = await openDB(name, 1, {
    upgrade(d) {
      d.createObjectStore('todos', { keyPath: 'id' });
      d.createObjectStore('queue', { keyPath: 'seq', autoIncrement: true });
      d.createObjectStore('meta');
    },
  });
  for (const t of data.todos) await db.put('todos', t);
  for (const q of data.queue) await db.put('queue', q);
  for (const [k, v] of Object.entries(data.meta)) await db.put('meta', v, k);
  return db;
}

/**
 * Builds the stage 2 database exactly as stage 2 did (version 2: todos, events, queue, meta, every store created only
 * if missing) and fills it.
 */
export async function seedVersion2(
  name: string,
  data: { todos: object[]; events: object[]; queue: object[]; meta: Record<string, unknown> },
) {
  const db = await openDB(name, 2, {
    upgrade(d) {
      for (const t of ['todos', 'events']) if (!d.objectStoreNames.contains(t)) d.createObjectStore(t, { keyPath: 'id' });
      if (!d.objectStoreNames.contains('queue')) d.createObjectStore('queue', { keyPath: 'seq', autoIncrement: true });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
    },
  });
  for (const t of data.todos) await db.put('todos', t);
  for (const e of data.events) await db.put('events', e);
  for (const q of data.queue) await db.put('queue', q);
  for (const [k, v] of Object.entries(data.meta)) await db.put('meta', v, k);
  return db;
}

/**
 * Builds the stage 3 database exactly as stage 3 did (version 3: todos, events, event_overrides, queue, meta, every
 * store created only if missing) and fills it.
 */
export async function seedVersion3(
  name: string,
  data: { todos: object[]; events: object[]; event_overrides: object[]; queue: object[]; meta: Record<string, unknown> },
) {
  const db = await openDB(name, 3, {
    upgrade(d) {
      for (const t of ['todos', 'events', 'event_overrides']) if (!d.objectStoreNames.contains(t)) d.createObjectStore(t, { keyPath: 'id' });
      if (!d.objectStoreNames.contains('queue')) d.createObjectStore('queue', { keyPath: 'seq', autoIncrement: true });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
    },
  });
  for (const t of data.todos) await db.put('todos', t);
  for (const e of data.events) await db.put('events', e);
  for (const o of data.event_overrides) await db.put('event_overrides', o);
  for (const q of data.queue) await db.put('queue', q);
  for (const [k, v] of Object.entries(data.meta)) await db.put('meta', v, k);
  return db;
}

/**
 * Builds the stage 4 database exactly as stage 4 did (version 4: todos, events, event_overrides, notes, queue, meta,
 * every store created only if missing) and fills it.
 */
export async function seedVersion4(
  name: string,
  data: { todos: object[]; events: object[]; event_overrides: object[]; notes: object[]; queue: object[]; meta: Record<string, unknown> },
) {
  const db = await openDB(name, 4, {
    upgrade(d) {
      for (const t of ['todos', 'events', 'event_overrides', 'notes']) if (!d.objectStoreNames.contains(t)) d.createObjectStore(t, { keyPath: 'id' });
      if (!d.objectStoreNames.contains('queue')) d.createObjectStore('queue', { keyPath: 'seq', autoIncrement: true });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
    },
  });
  for (const t of data.todos) await db.put('todos', t);
  for (const e of data.events) await db.put('events', e);
  for (const o of data.event_overrides) await db.put('event_overrides', o);
  for (const n of data.notes) await db.put('notes', n);
  for (const q of data.queue) await db.put('queue', q);
  for (const [k, v] of Object.entries(data.meta)) await db.put('meta', v, k);
  return db;
}

/**
 * Builds the stage 5 database exactly as stage 5 did (version 5: todos, notes, journal, events, event_overrides, queue,
 * meta, every store created only if missing) and fills it.
 */
export async function seedVersion5(
  name: string,
  data: {
    todos: object[]; notes: object[]; journal: object[]; events: object[]; event_overrides: object[]; queue: object[];
    meta: Record<string, unknown>;
  },
) {
  const db = await openDB(name, 5, {
    upgrade(d) {
      for (const t of ['todos', 'notes', 'journal', 'events', 'event_overrides']) if (!d.objectStoreNames.contains(t)) d.createObjectStore(t, { keyPath: 'id' });
      if (!d.objectStoreNames.contains('queue')) d.createObjectStore('queue', { keyPath: 'seq', autoIncrement: true });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
    },
  });
  for (const t of ['todos', 'notes', 'journal', 'events', 'event_overrides', 'queue'] as const) for (const r of data[t]) await db.put(t, r);
  for (const [k, v] of Object.entries(data.meta)) await db.put('meta', v, k);
  return db;
}
