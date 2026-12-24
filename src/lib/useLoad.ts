'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Loads data on mount and whenever `deps` change (compared by value);
 * exposes loading, error and reload. The latest `load` is always used.
 *
 * `stale`: `data` was loaded for other `deps` (the previous filter or page). Show it inside `Results`, which
 * blocks it. A failed load drops such data, so old rows are never left under a new filter.
 */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]): { data: T | null; error: unknown; loading: boolean; stale: boolean; reload: () => void } {
  const key = JSON.stringify(deps);
  /** `key` and `error` belong to the last answered load; `dataKey` to the load that gave `data`. */
  const [result, setResult] = useState<{ key: string; dataKey: string; data: T | null; error: unknown }>({ key, dataKey: key, data: null, error: null });
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);

  useEffect(() => {
    loadRef.current = load;
  });

  useEffect(() => {
    let cancelled = false;
    // An async request: these state changes describe its lifecycle.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    loadRef.current()
      .then((data) => { if (!cancelled) setResult({ key, dataKey: key, data, error: null }); })
      .catch((error: unknown) => { if (!cancelled) setResult((was) => ({ key, dataKey: key, data: was.dataKey === key ? was.data : null, error })); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [key, tick]);

  return {
    data: result.data,
    error: result.key === key ? result.error : null,
    // Also true in the render between a change of `deps` and the start of its request.
    loading: loading || result.key !== key,
    stale: result.data !== null && result.dataKey !== key,
    reload: () => setTick((t) => t + 1),
  };
}
