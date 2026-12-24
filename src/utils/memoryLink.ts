// Hash-based deep links to a single memory: `#/memory/<id>`.
// Hash links need no server rewrite rules and survive the login screen,
// because the fragment stays in the address bar until the app clears it.

const PREFIX = '#/memory/';

/** Returns the memory id in a hash such as `#/memory/abc`, or null. */
export const parseMemoryHash = (hash: string): string | null => {
  if (!hash.startsWith(PREFIX)) return null;
  const raw = hash.slice(PREFIX.length).split(/[/?#]/)[0];
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
};

export const memoryHash = (id: string): string => `${PREFIX}${encodeURIComponent(id)}`;

/** Full shareable URL for a memory, based on the current page address. */
export const memoryLinkUrl = (id: string): string =>
  `${window.location.origin}${window.location.pathname}${window.location.search}${memoryHash(id)}`;

/** Sets the hash for an open memory (adds a history entry so Back closes it). */
export const setMemoryHash = (id: string): void => {
  if (window.location.hash !== memoryHash(id)) window.location.hash = memoryHash(id);
};

/** Removes a memory hash without adding a history entry. */
export const clearMemoryHash = (): void => {
  if (parseMemoryHash(window.location.hash) === null) return;
  window.history.replaceState(
    window.history.state,
    '',
    `${window.location.pathname}${window.location.search}`,
  );
};
