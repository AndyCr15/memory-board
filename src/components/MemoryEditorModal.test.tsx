// =============================================================================
// MemoryEditorModal – backdrop autosave
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryEditorModal } from './MemoryEditorModal';
import { isViableDraft } from '../editor/editorConfig';
import { MEMORY_THEME_OPTIONS, THEME_CLASSES } from '../types/memory';

vi.mock('../services/apiService', () => ({
  MAX_ATTACHMENT_BYTES: 1_048_576,
  apiService: {
    saveMemory: vi.fn().mockResolvedValue(undefined),
    uploadAttachment: vi.fn(),
  },
}));

describe('isViableDraft', () => {
  it('accepts a non-empty title', () => {
    expect(isViableDraft('Hello', '', 0)).toBe(true);
  });

  it('accepts body text even when the title is blank', () => {
    expect(isViableDraft('  ', 'some body', 0)).toBe(true);
  });

  it('rejects a completely empty note', () => {
    expect(isViableDraft('', '', 0)).toBe(false);
    expect(isViableDraft('   ', '   ', 0)).toBe(false);
  });
});

describe('MemoryEditorModal backdrop click', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const renderEditor = (
    onSave = vi.fn().mockResolvedValue(undefined),
    onClose = vi.fn(),
  ) => {
    render(
      <MemoryEditorModal
        memory={null}
        nextOrderIndex={0}
        existingTags={['typescript']}
        onSave={onSave}
        onClose={onClose}
      />,
    );
    return { onSave, onClose };
  };

  it('invokes onSave when the backdrop is clicked and a title is present', async () => {
    const { onSave, onClose } = renderEditor();

    const title = await screen.findByPlaceholderText('Memory title…');
    fireEvent.change(title, { target: { value: 'Autosaved note' } });

    await waitFor(() => {
      expect(document.querySelector('.ProseMirror')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('editor-backdrop'));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(onSave.mock.calls[0][0].title).toBe('Autosaved note');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes without saving when the draft is empty', async () => {
    const { onSave, onClose } = renderEditor();

    await screen.findByPlaceholderText('Memory title…');
    fireEvent.click(screen.getByTestId('editor-backdrop'));

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(onSave).not.toHaveBeenCalled();
  });

  it('starts a new memory with the board filter tags', async () => {
    render(
      <MemoryEditorModal
        memory={null}
        nextOrderIndex={0}
        existingTags={['coffee', 'clean']}
        initialTags={['coffee', 'clean']}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByRole('button', { name: 'Remove tag coffee' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove tag clean' })).toBeTruthy();
  });

  it('keeps an existing memory’s tags when filters are also selected', async () => {
    render(
      <MemoryEditorModal
        memory={{
          id: 'mem-1',
          title: 'Descaling',
          contentHtml: '<p>Steps</p>',
          contentText: 'Steps',
          tags: ['delonghi'],
          colorTheme: 'note-paper',
          isPinned: false,
          orderIndex: 0,
          attachments: [],
          createdAt: 1,
          updatedAt: 1,
        }}
        nextOrderIndex={1}
        existingTags={['delonghi', 'coffee']}
        initialTags={['coffee']}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByRole('button', { name: 'Remove tag delonghi' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove tag coffee' })).toBeNull();
  });

  it('offers the new themes in the small-screen dropdown', async () => {
    renderEditor();
    const picker = await screen.findByRole('combobox', { name: 'Choose card theme' });
    expect(picker).toHaveTextContent('🌿 Health and wellbeing');
    expect(picker).toHaveTextContent('💷 Financial');
  });

  it('offers every theme, including cycling, for a new memory', async () => {
    renderEditor();
    await screen.findByPlaceholderText('Memory title…');

    for (const theme of MEMORY_THEME_OPTIONS) {
      expect(screen.getByRole('button', { name: THEME_CLASSES[theme].label })).toBeTruthy();
    }
  });

  it('closes the inline link prompt on Escape without closing the editor', async () => {
    const { onClose } = renderEditor();
    await screen.findByPlaceholderText('Memory title…');

    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    expect(screen.getByLabelText('Link URL')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByLabelText('Link URL')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('confirms before discarding unsaved edits on Escape', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { onClose } = renderEditor();

    const title = await screen.findByPlaceholderText('Memory title…');
    fireEvent.change(title, { target: { value: 'Unsaved work' } });

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    confirmSpy.mockReturnValue(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    confirmSpy.mockRestore();
  });

  it('rejects saving a completely empty draft', async () => {
    const { onSave } = renderEditor();
    await screen.findByPlaceholderText('Memory title…');

    fireEvent.click(screen.getByRole('button', { name: /Save Memory/i }));
    expect(onSave).not.toHaveBeenCalled();
    expect(await screen.findByText(/enter a title or some content/i)).toBeTruthy();
  });
});
