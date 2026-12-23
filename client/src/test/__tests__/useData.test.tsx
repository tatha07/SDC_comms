// useData stale-response prevention (Phase 4): when the query changes while an
// older request is still in flight (department/status/search/project filters,
// task id changes), the older response must never overwrite the newer one,
// and `loading` must stay true until the CURRENT request settles.
// T1 covers the path changing; T8 covers the deps array changing (the
// DepartmentDetail / TaskDetail [id] pattern) — both dep kinds of the brief.
import { describe, it, expect } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { useData } from '../../hooks';
import { stubFetch } from '../harness';

interface Payload { label: string }

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** Renders useData's committed state so tests can drive path/dep transitions. */
function Probe({ path, dep }: { path: string | null; dep?: string }) {
  const { data, error, loading } = useData<Payload>(path, dep !== undefined ? [dep] : []);
  return (
    <div>
      <div data-testid="label">{data ? data.label : 'none'}</div>
      <div data-testid="error">{error ?? 'no-error'}</div>
      <div data-testid="loading">{loading ? 'loading' : 'idle'}</div>
    </div>
  );
}

async function flushLater() {
  // one macrotask ⇒ every pending promise chain of the stubbed fetch settles
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

describe('useData — stale response prevention', () => {
  it('T1: drops the stale response when the path changes mid-flight (filter race)', async () => {
    const a = deferred<Payload>();
    const b = deferred<Payload>();
    stubFetch({
      'GET /api/tasks?departmentId=d-tech': () => a.promise,
      'GET /api/tasks?departmentId=d-design': () => b.promise,
    });
    const view = render(<Probe path="/api/tasks?departmentId=d-tech" />);
    expect(screen.getByTestId('loading')).toHaveTextContent('loading');

    // user flips the department filter while the first query is still pending
    view.rerender(<Probe path="/api/tasks?departmentId=d-design" />);
    expect(screen.getByTestId('loading')).toHaveTextContent('loading');

    // the NEWER request settles first…
    await act(async () => { b.resolve({ label: 'design-list' }); });
    expect(screen.getByTestId('label')).toHaveTextContent('design-list');
    expect(screen.getByTestId('loading')).toHaveTextContent('idle');

    // …then the stale response for the OLD filter arrives late and must be ignored
    await act(async () => { a.resolve({ label: 'tech-list-stale' }); });
    await flushLater();
    expect(screen.getByTestId('label')).toHaveTextContent('design-list');
    expect(screen.getByTestId('error')).toHaveTextContent('no-error');
    expect(screen.getByTestId('loading')).toHaveTextContent('idle');
  });

  it('T8: drops the stale response when a dep changes with the same path (task-id style deps)', async () => {
    const first = deferred<Payload>();
    const second = deferred<Payload>();
    const gates = [first.promise, second.promise];
    let call = 0;
    stubFetch({
      'GET /api/tasks': () => gates[Math.min(call++, gates.length - 1)],
    });
    const view = render(<Probe path="/api/tasks" dep="dept-a" />);
    expect(screen.getByTestId('loading')).toHaveTextContent('loading');

    // same path, different dep ⇒ refetch (the DepartmentDetail `[dept?.id]` pattern)
    view.rerender(<Probe path="/api/tasks" dep="dept-b" />);

    await act(async () => { second.resolve({ label: 'dept-b' }); });
    expect(screen.getByTestId('label')).toHaveTextContent('dept-b');
    expect(screen.getByTestId('loading')).toHaveTextContent('idle');

    await act(async () => { first.resolve({ label: 'dept-a-stale' }); });
    await flushLater();
    expect(screen.getByTestId('label')).toHaveTextContent('dept-b');
    expect(screen.getByTestId('loading')).toHaveTextContent('idle');
  });

  it('drops a stale FAILURE when a newer request already succeeded', async () => {
    const a = deferred<Payload>();
    const b = deferred<Payload>();
    stubFetch({
      'GET /api/a': () => a.promise,
      'GET /api/b': () => b.promise,
    });
    const view = render(<Probe path="/api/a" />);
    view.rerender(<Probe path="/api/b" />);
    await act(async () => { b.resolve({ label: 'B' }); });
    expect(screen.getByTestId('label')).toHaveTextContent('B');

    await act(async () => { a.reject(new Error('stale request failed')); });
    await flushLater();
    // the superseded failure must not raise an error banner for the current view
    expect(screen.getByTestId('label')).toHaveTextContent('B');
    expect(screen.getByTestId('error')).toHaveTextContent('no-error');
    expect(screen.getByTestId('loading')).toHaveTextContent('idle');
  });
});
