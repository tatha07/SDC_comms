import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';

/** Generic data hook with manual refresh support. Pass null to skip loading. */
export function useData<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(path !== null);
  const [tick, setTick] = useState(0);
  const alive = useRef(true);
  // Request generation: bumped on EVERY effect run (path/deps/tick change).
  // Only the run that owns the current generation may commit state, so a slow
  // response for a superseded query (older filter, previous task id, …) can
  // never resolve late and overwrite the newer result. The bump also happens
  // when the new path is null — a query that is no longer wanted must not
  // commit either.
  const generation = useRef(0);

  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    const gen = ++generation.current;
    // path → null while a previous request is still in flight: that request's commit
    // is (correctly) dropped by the generation guard, so settle loading here too —
    // otherwise a consumer could observe a stuck spinner for a query nobody wants.
    if (path === null) { setLoading(false); return; }
    setLoading(true);
    setError(null);
    api.get<T>(path)
      .then((d) => {
        if (alive.current && gen === generation.current) { setData(d); setLoading(false); }
      })
      .catch((e: Error) => {
        if (alive.current && gen === generation.current) { setError(e.message); setLoading(false); }
      });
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
