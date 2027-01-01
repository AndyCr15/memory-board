// =============================================================================
// Tenant-partitioned IndexedDB – isolation & guest stub
// =============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import { database } from './database';
import { tenantDatabaseName } from '../db/database';
import type { Memory } from '../types/memory';

const memory = (id: string, title: string): Memory => ({
  id,
  title,
  contentHtml: `<p>${title}</p>`,
  contentText: title,
  tags: [],
  colorTheme: 'note-paper',
  isPinned: false,
  orderIndex: 0,
  attachments: [],
  createdAt: 1,
  updatedAt: 1,
});

describe('database.switchTenant', () => {
  afterEach(async () => {
    await database.switchTenant(null);
    await Dexie.delete(tenantDatabaseName(1));
    await Dexie.delete(tenantDatabaseName(2));
  });

  it('writes to distinct database instances for tenant 1 and tenant 2', async () => {
    await database.switchTenant(1);
    await database.putMemory(memory('a', 'Alice note'));

    await database.switchTenant(2);
    await database.putMemory(memory('b', 'Bob note'));

    await database.switchTenant(1);
    const alice = await database.getAllMemories();
    expect(alice.map((m) => m.title)).toEqual(['Alice note']);
    expect(alice.some((m) => m.id === 'b')).toBe(false);

    await database.switchTenant(2);
    const bob = await database.getAllMemories();
    expect(bob.map((m) => m.title)).toEqual(['Bob note']);
    expect(bob.some((m) => m.id === 'a')).toBe(false);
  });

  it('does not wipe tenant 1 when switching away and back', async () => {
    await database.switchTenant(1);
    await database.putMemory(memory('keep', 'Persisted'));

    await database.switchTenant(2);
    await database.clearLocalData();

    await database.switchTenant(1);
    const restored = await database.getAllMemories();
    expect(restored).toHaveLength(1);
    expect(restored[0].title).toBe('Persisted');
  });

  it('guest mode (null tenant) returns empty data and ignores writes', async () => {
    await database.switchTenant(1);
    await database.putMemory(memory('hidden', 'Should not leak'));

    await database.switchTenant(null);
    expect(database.activeTenantId).toBeNull();
    expect(await database.getAllMemories()).toEqual([]);

    await database.putMemory(memory('guest', 'Dropped'));
    expect(await database.getAllMemories()).toEqual([]);

    await database.switchTenant(1);
    const stillThere = await database.getAllMemories();
    expect(stillThere.map((m) => m.id)).toEqual(['hidden']);
  });
});

describe('database.putMemoriesBulk', () => {
  afterEach(async () => {
    await database.switchTenant(null);
    await Dexie.delete(tenantDatabaseName(1));
  });

  it('writes multiple entries in a single IndexedDB transaction', async () => {
    await database.switchTenant(1);

    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction');
    await expect(
      database.putMemoriesBulk([memory('bulk-b', 'Beta'), memory('bulk-a', 'Alpha')]),
    ).resolves.toBeUndefined();

    const readwriteCalls = spy.mock.calls.filter(([, mode]) => mode === 'readwrite');
    expect(readwriteCalls.length).toBe(1);

    const stored = await database.getAllMemories();
    expect(stored.map((m) => m.id).sort()).toEqual(['bulk-a', 'bulk-b']);
    spy.mockRestore();
  });
});

describe('database trash and broken cache', () => {
  afterEach(async () => {
    await database.switchTenant(null);
    await Dexie.delete(tenantDatabaseName(1));
  });

  it('keeps a trashed memory out of the board cache and out of a later replace', async () => {
    await database.switchTenant(1);
    await database.putMemory(memory('keep', 'On the board'));
    await database.putMemory(memory('gone', 'In trash'));
    await database.markMemoryDeleted('gone', 99);

    expect((await database.getAllMemories()).map((item) => item.id)).toEqual(['keep']);
    expect((await database.getTrashedMemories()).map((item) => item.id)).toEqual(['gone']);

    await database.replaceAllMemories([memory('keep', 'On the board')]);
    expect((await database.getTrashedMemories()).map((item) => item.id)).toEqual(['gone']);
  });

  it('deletes the tenant database and opens a fresh one', async () => {
    await database.switchTenant(1);
    await database.putMemory(memory('stale', 'Broken'));
    await database.resetBrokenCache();
    expect(await database.getAllMemories()).toEqual([]);
    await database.putMemory(memory('fresh', 'After reset'));
    expect((await database.getAllMemories()).map((item) => item.id)).toEqual(['fresh']);
  });

  it('preserves pending offline upserts and deletes when replacing from server', async () => {
    await database.switchTenant(1);
    await database.putMemory(memory('offline-new', 'Created offline'));
    await database.markPendingSync('offline-new', 'upsert', 10);

    await database.putMemory(memory('offline-edit', 'Edited offline'));
    await database.markPendingSync('offline-edit', 'upsert', 10);

    await database.putMemory(memory('offline-del', 'Deleted offline'));
    await database.markMemoryDeleted('offline-del', 20);
    await database.markPendingSync('offline-del', 'delete', 20);

    await database.replaceAllMemories([
      memory('server-only', 'From server'),
      memory('offline-edit', 'Older server copy'),
      memory('offline-del', 'Still active on server'),
    ]);

    const active = await database.getAllMemories();
    const byId = new Map(active.map((m) => [m.id, m.title]));
    expect(byId.get('server-only')).toBe('From server');
    expect(byId.get('offline-new')).toBe('Created offline');
    expect(byId.get('offline-edit')).toBe('Edited offline');
    expect(byId.has('offline-del')).toBe(false);

    await database.clearPendingSync('offline-edit');
    await database.replaceAllMemories([memory('offline-edit', 'Synced server copy')]);
    expect((await database.getAllMemories()).find((m) => m.id === 'offline-edit')?.title)
      .toBe('Synced server copy');
  });

  it('preserves cached full contentHtml when refreshing with matching summary rows', async () => {
    await database.switchTenant(1);
    await database.putMemory({
      ...memory('full-1', 'With HTML'),
      contentHtml: '<p>Full body</p>',
      isSummary: false,
      updatedAt: 50,
    });

    await database.replaceAllMemories([
      {
        ...memory('full-1', 'With HTML'),
        contentHtml: '',
        isSummary: true,
        updatedAt: 50,
      },
      {
        ...memory('sum-2', 'Never opened'),
        contentHtml: '',
        isSummary: true,
        updatedAt: 60,
      },
    ]);

    const rows = await database.getAllMemories();
    const byId = new Map(rows.map((m) => [m.id, m]));
    expect(byId.get('full-1')?.contentHtml).toBe('<p>Full body</p>');
    expect(byId.get('full-1')?.isSummary).toBe(false);
    expect(byId.get('sum-2')?.isSummary).toBe(true);
  });
});
