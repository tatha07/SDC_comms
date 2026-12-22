import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';

/** Generic data hook with manual refresh support. Pass null to skip loading. */
export function useData<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(path !== null);
  const [tick, setTick] = useState(0);
  const alive = useRef(true);

  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    if (path === null) return;
    setLoading(true);
    setError(null);
    api.get<T>(path)
      .then((d) => { if (alive.current) { setData(d); setLoading(false); } })
      .catch((e: Error) => { if (alive.current) { setError(e.message); setLoading(false); } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, tick, ...deps]);

  return { data, error, loading, refresh, setData };
}

/** Interval-based refresh helper (e.g. notification badge polling). */
export function useInterval(cb: () => void, ms: number) {
  const ref = useRef(cb);
  // Keep the ref up to date from an effect (not during render) so the
  // render stays pure; effects re-run when the callback identity changes.
  useEffect(() => {
    ref.current = cb;
  }, [cb]);
  useEffect(() => {
    const id = setInterval(() => ref.current(), ms);
    return () => clearInterval(id);
  }, [ms]);
}
