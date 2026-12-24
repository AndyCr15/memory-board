// =============================================================================
// Memory Board – TagInput
//
// Chip list + text field with an autocomplete dropdown of existing tags.
//
// Selection uses `mousedown` + `preventDefault()` so the input does not blur
// (which would close the menu) before the suggestion is applied.  Duplicates
// are rejected by the parent `onAddTag` handler.
// =============================================================================

import React, { useMemo } from 'react';

export const normalizeTag = (raw: string): string =>
  raw.trim().toLowerCase().replace(/\s+/g, '-');

interface TagInputProps {
  tags: string[];
  /** Controlled buffer for the text field (parent reads this on autosave). */
  inputValue: string;
  onInputChange: (value: string) => void;
  existingTags: string[];
  onAddTag: (raw: string) => void;
  onRemoveTag: (tag: string) => void;
}

export const TagInput: React.FC<TagInputProps> = ({
  tags,
  inputValue,
  onInputChange,
  existingTags,
  onAddTag,
  onRemoveTag,
}) => {

  // Alphabetical, unselected tags, filtered by what is typed (prefix-insensitive
  // to the leading '#'). Shown as clickable chips under the field.
  const suggestions = useMemo(() => {
    const query = normalizeTag(inputValue.replace(/^#/, ''));
    return [...new Set(existingTags)]
      .filter((t) => !tags.includes(t) && (!query || t.includes(query)))
      .sort((a, b) => a.localeCompare(b));
  }, [existingTags, tags, inputValue]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      if (inputValue.trim()) onAddTag(inputValue);
    } else if (e.key === 'Backspace' && !inputValue && tags.length > 0) {
      onRemoveTag(tags[tags.length - 1]);
    }
  };

  const handleSuggestionMouseDown = (
    e: React.MouseEvent<HTMLButtonElement>,
    tag: string,
  ) => {
    // preventDefault stops the input from blurring, so the menu stays open
    // and the field keeps focus after the tag is appended.
    e.preventDefault();
    onAddTag(tag);
  };

  return (
    <div>
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">
        Tags
      </p>
      <div className="flex flex-wrap gap-1.5 mb-2">
        {tags.map((tag) => (
          <span
            key={tag}
            className="flex items-center gap-1 px-2.5 py-0.5 bg-indigo-100 text-indigo-700 rounded-full text-xs font-medium"
          >
            #{tag}
            <button
              type="button"
              onClick={() => onRemoveTag(tag)}
              className="hover:text-indigo-900 leading-none"
              aria-label={`Remove tag ${tag}`}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <input
        type="text"
        value={inputValue}
        onChange={(e) => onInputChange(e.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={() => {
          if (inputValue.trim()) onAddTag(inputValue);
        }}
        placeholder="Add a tag… (Enter or comma to confirm)"
        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300 transition"
        autoComplete="off"
        aria-label="Add a tag"
      />
      {suggestions.length > 0 && (
        <div
          className="flex flex-wrap gap-1.5 mt-2 max-h-28 overflow-y-auto"
          aria-label="Existing tags"
        >
          {suggestions.map((tag) => (
            <button
              key={tag}
              type="button"
              onMouseDown={(e) => handleSuggestionMouseDown(e, tag)}
              onClick={(e) => {
                // Keyboard activation (Enter/Space) fires click without mousedown.
                if (e.detail === 0) onAddTag(tag);
              }}
              className="px-2.5 py-0.5 rounded-full text-xs font-medium border border-gray-200 bg-gray-50 text-gray-600 hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-700 transition-colors"
            >
              #{tag}
            </button>
          ))}
        </div>
      )}
      {suggestions.length === 0 && inputValue.trim() && (
        <p className="mt-2 text-xs text-gray-400">No matching tags. Press Enter to add a new one.</p>
      )}
    </div>
  );
};
