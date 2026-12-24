// Lightweight timing logs for diagnosing slow saves/loads.
// Output goes to the browser console with a "[perf]" prefix.
// Disable with: localStorage.setItem('memoryboard.perf', 'off')

const enabled = (): boolean => {
  try {
    return localStorage.getItem('memoryboard.perf') !== 'off';
  } catch {
    return true;
  }
};

/** Times an async step and logs `[perf] label: 123 ms (extra)`. */
export const timed = async <T>(
  label: string,
  fn: () => Promise<T>,
  extra?: (result: T) => string,
): Promise<T> => {
  const start = performance.now();
  try {
    const result = await fn();
    if (enabled()) {
      const ms = Math.round(performance.now() - start);
      console.info(`[perf] ${label}: ${ms} ms${extra ? ` (${extra(result)})` : ''}`);
    }
    return result;
  } catch (err) {
    if (enabled()) {
      console.info(`[perf] ${label}: FAILED after ${Math.round(performance.now() - start)} ms`);
    }
    throw err;
  }
};

export const perfInfo = (message: string): void => {
  if (enabled()) console.info(`[perf] ${message}`);
};

export const kb = (chars: number): string => `${(chars / 1024).toFixed(1)} KB`;
