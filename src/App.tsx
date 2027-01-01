// =============================================================================
// Memory Board – Root Application Component
//
// State ownership:
//   memories[]     – hydrated from the PHP API via apiService, with IndexedDB fallback.
//   detailMemory   – the memory shown in the read-only MemoryDetailModal (null = hidden).
//   editorOpen     – whether the MemoryEditorModal is visible.
//   editingMemory  – the memory being edited (null = create new).
//   sortMode       – board sort order; switches to 'custom' after a drag-reorder.
//   searchQuery    – full-text search string.
//   activeTagFilters – multi-select tag filter array.
//
// Modal transitions:
//   Card click → detailMemory = memory     (open detail view)
//   Detail "Edit" → detailMemory = null,   (close detail, open editor)
//                   editorOpen = true
//   Detail "×" / Esc → detailMemory = null (close detail)
//   Editor save/close → editorOpen = false (close editor)
// =============================================================================

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Board, filterMemories, sortMemories } from './components/Board';
import { FilterBar } from './components/FilterBar';
import { SettingsMenu } from './components/SettingsMenu';
import { EditTagsModal } from './components/EditTagsModal';
import { ApiTokensModal } from './components/ApiTokensModal';
import { MemoryEditorModal } from './components/MemoryEditorModal';
import { TrashView } from './components/TrashView';
import { MemoryDetailModal } from './components/MemoryDetailModal';
import { updateMemoryOrder } from './services/database';
import { apiService } from './services/apiService';
import { exportBackup, importBackup } from './services/exportImportService';
import type { Memory, SortMode } from './types/memory';
import { parseMemoryHash, setMemoryHash, clearMemoryHash } from './utils/memoryLink';
import { markdownToMemoryDraft } from './services/markdownService';
import { timed } from './utils/perfLog';

const App: React.FC = () => {
  // ---- Core state ---------------------------------------------------------
  const [memories, setMemories] = useState<Memory[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [globalError, setGlobalError] = useState<string | null>(null);

  // ---- Detail modal state -------------------------------------------------
  const [detailMemory, setDetailMemory] = useState<Memory | null>(null);

  // ---- Editor modal state -------------------------------------------------
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingMemory, setEditingMemory] = useState<Memory | null>(null);

  // ---- Board state --------------------------------------------------------
  const [sortMode, setSortMode] = useState<SortMode>('custom');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTagFilters, setActiveTagFilters] = useState<string[]>([]);
  const [trashOpen, setTrashOpen] = useState(false);
  const [trash, setTrash] = useState<Memory[]>([]);
  const [editTagsOpen, setEditTagsOpen] = useState(false);
  const [apiTokensOpen, setApiTokensOpen] = useState(false);
  const [sessionUsername, setSessionUsername] = useState<string | null>(
    apiService.currentUsername,
  );

  // ---- Load from API (IndexedDB fallback) ---------------------------------

  const loadMemories = useCallback(async () => {
    try {
      setIsLoading(true);
      const loaded = await timed('load: getMemories total', () =>
        apiService.getMemories({ summary: true }),
      );
      setMemories(loaded.filter((memory) => memory.deletedAt == null));
      try {
        setTrash(await timed('load: getTrash total', () => apiService.getTrash()));
      } catch (trashError) {
        console.warn('Unable to load Trash', trashError);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setGlobalError(`Failed to load memories: ${message}`);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMemories();
  }, [loadMemories]);

  // Retry any offline saves/deletes automatically when the browser reconnects.
  useEffect(() => {
    const onOnline = () => {
      void apiService.syncPendingChanges().then((synced) => {
        if (synced > 0) void loadMemories();
      });
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [loadMemories]);

  useEffect(() => {
    return apiService.subscribe(() => {
      const name = apiService.currentUsername;
      setSessionUsername(name);
      if (!name) {
        setMemories([]);
        setTrash([]);
        setTrashOpen(false);
        setDetailMemory(null);
        setEditorOpen(false);
        setEditingMemory(null);
        return;
      }
      void loadMemories();
    });
  }, [loadMemories]);

  // ---- Deep links (#/memory/<id>) -----------------------------------------
  // The linked id waits here until the user is signed in and memories have
  // loaded, so a link opened while logged out opens after login.
  const [linkedMemoryId, setLinkedMemoryId] = useState<string | null>(() =>
    parseMemoryHash(window.location.hash),
  );

  useEffect(() => {
    const onHashChange = () => {
      const id = parseMemoryHash(window.location.hash);
      setLinkedMemoryId(id);
      if (!id) setDetailMemory(null); // Back button closes the detail view
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (!linkedMemoryId || !sessionUsername || isLoading) return;
    const found = memories.find((memory) => memory.id === linkedMemoryId);
    if (found) {
      setDetailMemory(found);
      if (found.isSummary) {
        void apiService.getMemory(found.id).then((full) => {
          if (!full) return;
          setMemories((prev) => prev.map((m) => (m.id === full.id ? full : m)));
          setDetailMemory((current) => (current?.id === full.id ? full : current));
        });
      }
    } else {
      const inTrash = trash.some((memory) => memory.id === linkedMemoryId);
      setGlobalError(
        inTrash
          ? 'The linked memory is in Trash. Restore it to view it.'
          : 'The linked memory could not be found. It may have been deleted.',
      );
      clearMemoryHash();
    }
    setLinkedMemoryId(null);
  }, [linkedMemoryId, sessionUsername, isLoading, memories, trash]);

  // ---- CRUD handlers ------------------------------------------------------

  const handleSaveMemory = useCallback(
    async (saved: Memory) => {
      // Optimistic save: show the change and close the editor immediately,
      // then upload in the background. apiService.saveMemory always writes the
      // IndexedDB copy; it resolves false if the server did not accept it.
      setMemories((prev) =>
        prev.some((m) => m.id === saved.id)
          ? prev.map((m) => (m.id === saved.id ? saved : m))
          : [...prev, saved],
      );
      setEditorOpen(false);
      setEditingMemory(null);

      const name = saved.title || 'Untitled';
      void timed('save: background upload', () => apiService.saveMemory(saved))
        .then((synced) => {
          if (!synced) {
            setGlobalError(
              `"${name}" was saved on this device but could not be uploaded to the server. ` +
                'It will be lost on other devices until you save it again.',
            );
          }
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          setGlobalError(`Saving "${name}" failed: ${message}`);
        });
    },
    [],
  );

  const handleDeleteMemory = useCallback((id: string) => {
    setMemories((prev) => {
      const removed = prev.find((memory) => memory.id === id);
      if (removed) {
        setTrash((current) => [
          { ...removed, deletedAt: Date.now() },
          ...current.filter((memory) => memory.id !== id),
        ]);
      }
      return prev.filter((memory) => memory.id !== id);
    });
    setDetailMemory((current) => (current?.id === id ? null : current));
  }, []);

  const handlePinToggle = useCallback((updated: Memory, synced = true) => {
    setMemories((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
    if (!synced) {
      setGlobalError(
        `"${updated.title || 'Untitled'}" was ${updated.isPinned ? 'pinned' : 'unpinned'} on this device only; the server could not be reached.`,
      );
    }
  }, []);

  const handleReorder = useCallback(async (reordered: Memory[]) => {
    // Assign sequential orderIndex values from the new array order
    const withIndex = reordered.map((m, i) => ({ ...m, orderIndex: i }));
    setMemories((prev) => {
      // Merge: re-indexed cards + any cards not in the reordered set (filtered out)
      const map = new Map(withIndex.map((m) => [m.id, m]));
      return prev.map((m) => map.get(m.id) ?? m);
    });
    setSortMode('custom');

    const updates = withIndex.map((m) => ({ id: m.id, orderIndex: m.orderIndex }));
    try {
      await apiService.reorderMemories(updates);
      await updateMemoryOrder(updates);
    } catch (err) {
      setGlobalError(`Reorder failed: ${String(err)}`);
    }
  }, []);

  // ---- Detail modal helpers -----------------------------------------------

  const ensureFullMemory = useCallback(async (memory: Memory): Promise<Memory> => {
    if (!memory.isSummary) return memory;
    const full = await apiService.getMemory(memory.id);
    if (!full) return memory;
    setMemories((prev) => prev.map((m) => (m.id === full.id ? full : m)));
    return full;
  }, []);

  /** Opens the read-only detail view for a card click. */
  const handleViewMemory = useCallback((memory: Memory) => {
    setDetailMemory(memory);
    setMemoryHash(memory.id);
    if (memory.isSummary) {
      void ensureFullMemory(memory).then((full) => {
        setDetailMemory((current) => (current?.id === full.id ? full : current));
      });
    }
  }, [ensureFullMemory]);

  /** Called by MemoryDetailModal's 'close' event → clears detailMemory. */
  const handleDetailClose = useCallback(() => {
    setDetailMemory(null);
    clearMemoryHash();
  }, []);

  /**
   * Called when the user clicks "Edit" inside MemoryDetailModal.
   * The detail modal closes itself (via dialog.close() → close event → handleDetailClose),
   * so here we only need to open the editor.  React 18 batches both state
   * changes into a single render cycle.
   */
  const handleEditFromDetail = useCallback((memory: Memory) => {
    void ensureFullMemory(memory).then((full) => {
      setEditingMemory(full);
      setEditorOpen(true);
    });
  }, [ensureFullMemory]);

  // ---- Editor helpers -----------------------------------------------------

  const openEditorFor = (memory?: Memory) => {
    if (!memory) {
      setEditingMemory(null);
      setEditorOpen(true);
      return;
    }
    if (memory.isSummary) {
      void ensureFullMemory(memory).then((full) => {
        setEditingMemory(full);
        setEditorOpen(true);
      });
      return;
    }
    setEditingMemory(memory);
    setEditorOpen(true);
  };

  // ---- Export / Import ----------------------------------------------------

  const handleExport = async () => {
    try {
      setGlobalError(null);
      await exportBackup();
    } catch (err) {
      setGlobalError(`Export failed: ${String(err)}`);
    }
  };

  const handleImport = async (file: File) => {
    try {
      setGlobalError(null);
      const { count, skippedCount } = await importBackup(file);
      await loadMemories();
      window.alert(
        `Import finished: ${count} added, ${skippedCount} identical duplicates skipped`,
      );
    } catch (err) {
      setGlobalError(`Import failed: ${String(err)}`);
    }
  };

  /** Opens an unsaved draft from a .md file in the editor for review. */
  const handleImportMarkdown = async (file: File) => {
    try {
      setGlobalError(null);
      if (file.size > 2 * 1024 * 1024) throw new Error('File is larger than 2 MB.');
      const draft = markdownToMemoryDraft(await file.text(), file.name, memories.length);
      setTrashOpen(false);
      openEditorFor(draft);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setGlobalError(`Markdown import failed: ${message}`);
    }
  };

  // ---- Derived values -----------------------------------------------------

  /** Unique sorted list of all tags across all memories. */
  const allTags = useMemo(
    () => Array.from(new Set(memories.flatMap((m) => m.tags))).sort(),
    [memories],
  );

  /** Count of cards currently visible after filters (for the FilterBar). */
  const filteredCount = useMemo(() => {
    const sorted = sortMemories(memories, sortMode);
    return filterMemories(sorted, searchQuery, activeTagFilters).length;
  }, [memories, sortMode, searchQuery, activeTagFilters]);

  // ---- Render -------------------------------------------------------------

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-indigo-50/30">
      {/* ------------------------------------------------------------------ */}
      {/* Header                                                              */}
      {/* ------------------------------------------------------------------ */}
      <header className="bg-white/80 backdrop-blur-md border-b border-gray-200 shadow-sm sticky top-0 z-30">
        <div className="w-full max-w-[1920px] mx-auto px-6 py-4 flex items-center justify-between gap-4">
          {/* Logotype */}
          <div className="flex items-center gap-2">
            <span className="text-2xl">🧠</span>
            <span className="text-xl font-bold tracking-tight text-gray-800">
              Memory Board
            </span>
          </div>

          {/* Memory count badge */}
          <span className="text-xs text-gray-400 font-medium hidden sm:block">
            {memories.length} {memories.length === 1 ? 'memory' : 'memories'}
          </span>

          {/* Session + new memory */}
          <div className="flex items-center gap-3">
            {sessionUsername && (
              <span className="text-sm text-gray-600 hidden sm:inline">
                Signed in as <strong className="font-semibold text-gray-800">{sessionUsername}</strong>
              </span>
            )}
            <button
              type="button"
              onClick={() => setTrashOpen((open) => !open)}
              className={`text-sm font-medium px-3 py-1.5 rounded-lg transition-colors ${
                trashOpen
                  ? 'bg-gray-800 text-white'
                  : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
              }`}
              aria-pressed={trashOpen}
            >
              Trash{trash.length > 0 ? ` (${trash.length})` : ''}
            </button>
            <button
              onClick={() => openEditorFor()}
              className="flex items-center gap-2 bg-indigo-500 hover:bg-indigo-600 active:bg-indigo-700 text-white font-semibold px-4 py-2 rounded-xl transition-colors shadow-sm text-sm"
            >
              <span className="text-base leading-none">+</span>
              New Memory
            </button>
            <SettingsMenu
              onImport={(file) => { void handleImport(file); }}
              onImportMarkdown={(file) => { void handleImportMarkdown(file); }}
              onExport={() => { void handleExport(); }}
              onEditTags={() => setEditTagsOpen(true)}
              onApiTokens={() => setApiTokensOpen(true)}
              onLogout={() => { void apiService.logout(); }}
            />
          </div>
        </div>
      </header>

      {/* ------------------------------------------------------------------ */}
      {/* Main content                                                        */}
      {/* ------------------------------------------------------------------ */}
      <main className="w-full max-w-[1920px] mx-auto px-6 py-6">
        {/* Global error banner */}
        {globalError && (
          <div
            role="alert"
            className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 w-[min(640px,calc(100%-2rem))] px-4 py-3 bg-red-50 border border-red-200 rounded-xl shadow-lg text-sm text-red-700 flex items-center gap-3"
          >
            <span className="text-base">⚠️</span>
            <span className="flex-1">{globalError}</span>
            <button
              onClick={() => setGlobalError(null)}
              className="text-red-400 hover:text-red-600"
            >
              ×
            </button>
          </div>
        )}

        {trashOpen ? (
          <TrashView
            memories={trash}
            onClose={() => setTrashOpen(false)}
            onRestore={(memory) => {
              void (async () => {
                try {
                  await apiService.restoreMemory(memory.id);
                  setTrash((current) => current.filter((item) => item.id !== memory.id));
                  await loadMemories();
                } catch (err) {
                  const message = err instanceof Error ? err.message : String(err);
                  setGlobalError(`Restore failed: ${message}`);
                }
              })();
            }}
            onDeletePermanent={(memory) => {
              const name = memory.title || 'this memory';
              if (!window.confirm(`Delete "${name}" permanently? This cannot be undone.`)) return;
              void (async () => {
                try {
                  await apiService.permanentlyDeleteMemory(memory.id);
                  setTrash((current) => current.filter((item) => item.id !== memory.id));
                } catch (err) {
                  const message = err instanceof Error ? err.message : String(err);
                  setGlobalError(`Delete failed: ${message}`);
                }
              })();
            }}
            onEmpty={() => {
              if (!window.confirm('Empty Trash? Every memory in Trash will be permanently deleted.')) return;
              void (async () => {
                try {
                  await apiService.emptyTrash();
                  setTrash([]);
                } catch (err) {
                  const message = err instanceof Error ? err.message : String(err);
                  setGlobalError(`Empty Trash failed: ${message}`);
                }
              })();
            }}
          />
        ) : (
        <>
        {/* Filter controls */}
        <FilterBar
          sortMode={sortMode}
          onSortChange={setSortMode}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          allTags={allTags}
          activeTagFilters={activeTagFilters}
          onTagFilterChange={setActiveTagFilters}
          totalCount={memories.length}
          filteredCount={filteredCount}
        />

        {/* Board grid */}
        {isLoading ? (
          <div className="flex flex-col items-center justify-center h-64 gap-3 text-gray-400">
            <div className="w-10 h-10 border-4 border-indigo-200 border-t-indigo-500 rounded-full animate-spin" />
            <p className="text-sm">Loading memories…</p>
          </div>
        ) : (
          <Board
            memories={memories}
            sortMode={sortMode}
            searchQuery={searchQuery}
            activeTagFilters={activeTagFilters}
            onView={handleViewMemory}
            onEdit={openEditorFor}
            onDelete={handleDeleteMemory}
            onPin={handlePinToggle}
            onReorder={handleReorder}
            onSortChange={setSortMode}
          />
        )}
        </>
        )}
      </main>

      {/* ------------------------------------------------------------------ */}
      {/* Detail modal – read-only inspection view                            */}
      {/* ------------------------------------------------------------------ */}
      {detailMemory && (
        <MemoryDetailModal
          memory={detailMemory}
          onClose={handleDetailClose}
          onEdit={handleEditFromDetail}
        />
      )}

      {/* ------------------------------------------------------------------ */}
      {/* Editor modal – create / update                                      */}
      {/* ------------------------------------------------------------------ */}
      {editTagsOpen && (
        <EditTagsModal
          tags={allTags}
          onClose={() => setEditTagsOpen(false)}
          onRename={async (from, to) => {
            await apiService.renameTag(from, to);
            setActiveTagFilters((current) => [...new Set(current.map((tag) => (tag === from ? to : tag)))]);
            await loadMemories();
          }}
        />
      )}

      {apiTokensOpen && (
        <ApiTokensModal onClose={() => setApiTokensOpen(false)} />
      )}

      {editorOpen && (
        <MemoryEditorModal
          memory={editingMemory}
          nextOrderIndex={memories.length}
          existingTags={allTags}
          initialTags={activeTagFilters}
          onSave={handleSaveMemory}
          onClose={() => {
            setEditorOpen(false);
            setEditingMemory(null);
          }}
        />
      )}
    </div>
  );
};

export default App;
