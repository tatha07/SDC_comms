// TaskDetail realtime reliability (Phase 4): task:deleted strands no viewer
// (T4), live messages never duplicate — the sender's POST response and the
// room echo deliver the same id (T5), reconnects re-join the room, and every
// socket listener is registered exactly once and cleaned up on unmount
// (StrictMode double-mount safe).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Route, Routes, useNavigate } from 'react-router-dom';
import React from 'react';
import TaskDetail from '../TaskDetail';
import { AuthProvider } from '../../auth';
import { ToastProvider } from '../../components/Toast';
import * as socketIoClient from 'socket.io-client';
import { currentFakeSocket, type SocketIOMock } from '../../test/fakeSocket';
import { apiRoutes, leadUser, message, renderRouted, stubFetch, taskDetail } from '../../test/harness';
import { closeSocket } from '../../socket';
import type { MessageDTO } from '../../types';

vi.mock('socket.io-client', async () => (await import('../../test/fakeSocket')).createSocketIOMock());

const detail = taskDetail();

function detailRoutes(extra: Record<string, unknown> = {}) {
  return apiRoutes(leadUser, {
    [`GET /api/tasks/${detail.id}`]: { task: detail },
    [`GET /api/tasks/${detail.id}/messages`]: { messages: [] },
    [`GET /api/tasks/${detail.id}/activity`]: { activity: [] },
    ...extra,
  });
}

function renderDetailPage() {
  return renderRouted(
    <Routes>
      <Route path="/tasks" element={<div data-testid="tasks-list-page">Tasks list page</div>} />
      <Route path="/tasks/:id" element={<TaskDetail />} />
    </Routes>,
    [`/tasks/${detail.id}`],
  );
}

/** Promise with an external resolve — lets a stubbed fetch hang mid-flight. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

async function flushLater() {
  // one macrotask ⇒ every pending promise chain of the stubbed fetch settles
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

beforeEach(() => {
  (socketIoClient as unknown as SocketIOMock).sockets.length = 0;
  closeSocket();
});

describe('TaskDetail — task:deleted (T4)', () => {
  it('toasts, navigates back to /tasks and leaves the room when the task is deleted', async () => {
    stubFetch(detailRoutes());
    renderDetailPage();
    expect(await screen.findByText(detail.title)).toBeInTheDocument();
    const sock = currentFakeSocket(socketIoClient);

    act(() => { sock.serverEmit('task:deleted', { taskId: detail.id }); });

    expect(await screen.findByText('This task was deleted')).toBeInTheDocument();
    expect(await screen.findByTestId('tasks-list-page')).toBeInTheDocument();
    // the room was left on unmount — no lingering membership
    const leaves = sock.emits.filter((e) =>
      e.event === 'task:leave' && (e.args[0] as { taskId: string }).taskId === detail.id);
    expect(leaves).toHaveLength(1);
  });

  it('keeps the page mounted for deletions of other tasks (id guard)', async () => {
    stubFetch(detailRoutes());
    renderDetailPage();
    expect(await screen.findByText(detail.title)).toBeInTheDocument();
    const sock = currentFakeSocket(socketIoClient);

    act(() => { sock.serverEmit('task:deleted', { taskId: 't-someone-else' }); });

    expect(screen.queryByText('This task was deleted')).not.toBeInTheDocument();
    expect(screen.getByText(detail.title)).toBeInTheDocument();
  });

  it('does not crash on further socket events after deletion navigation (guarded state)', async () => {
    stubFetch(detailRoutes());
    renderDetailPage();
    expect(await screen.findByText(detail.title)).toBeInTheDocument();
    const sock = currentFakeSocket(socketIoClient);
    act(() => { sock.serverEmit('task:deleted', { taskId: detail.id }); });
    expect(await screen.findByTestId('tasks-list-page')).toBeInTheDocument();

    // late events for the dead task must be harmless no-ops
    expect(() => {
      act(() => {
        sock.serverEmit('task:update', { taskId: detail.id, status: 'COMPLETED', updatedAt: '2026-01-01T10:00:00.000Z' });
        sock.serverEmit('task:message:new', { message: message() });
      });
    }).not.toThrow();
    expect(screen.getByTestId('tasks-list-page')).toBeInTheDocument();
  });
});

describe('TaskDetail — realtime message duplication (T5)', () => {
  it('renders exactly one entry when the POST response is echoed by the socket — even twice', async () => {
    const sent = message({ id: 'm-live', body: 'Live hello' });
    stubFetch(detailRoutes({
      [`POST /api/tasks/${detail.id}/messages`]: { message: sent },
    }));
    renderDetailPage();
    expect(await screen.findByText(detail.title)).toBeInTheDocument();
    const sock = currentFakeSocket(socketIoClient);

    // open the discussion tab
    fireEvent.click(screen.getByRole('button', { name: 'Discussion' }));
    expect(await screen.findByText('No messages yet')).toBeInTheDocument();

    // send: the POST response appends the message…
    fireEvent.change(screen.getByPlaceholderText(/Write a message/), { target: { value: sent.body } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    expect(await screen.findByText(sent.body)).toBeInTheDocument();

    // …and the server echoes the SAME message id to the whole room (sender included)
    act(() => { sock.serverEmit('task:message:new', { message: sent }); });
    // re-delivery of the same event must not add a second copy either
    act(() => { sock.serverEmit('task:message:new', { message: sent }); });

    expect(screen.getAllByText(sent.body)).toHaveLength(1);
  });
});

describe('TaskDetail — listener hygiene + reconnect rejoin', () => {
  it('StrictMode double-mount leaves exactly one registration per event and unmount cleans up', async () => {
    stubFetch(detailRoutes());
    const view = render(
      <React.StrictMode>
        <MemoryRouter initialEntries={[`/tasks/${detail.id}`]}>
          <ToastProvider>
            <AuthProvider>
              <Routes>
                <Route path="/tasks" element={<div>tasks</div>} />
                <Route path="/tasks/:id" element={<TaskDetail />} />
              </Routes>
            </AuthProvider>
          </ToastProvider>
        </MemoryRouter>
      </React.StrictMode>,
    );
    expect(await screen.findByText(detail.title)).toBeInTheDocument();
    const sock = currentFakeSocket(socketIoClient);

    // one live registration per event despite the StrictMode mount→unmount→mount
    expect(sock.listenerCount('task:message:new')).toBe(1);
    expect(sock.listenerCount('task:update')).toBe(1);
    expect(sock.listenerCount('task:deleted')).toBe(1);
    // the room ends up joined (join → leave → join in dev double-invoke)
    expect(sock.emits.filter((e) => e.event === 'task:join')).toHaveLength(2);
    expect(sock.emits.filter((e) => e.event === 'task:leave')).toHaveLength(1);

    view.unmount();
    expect(sock.listenerCount('task:message:new')).toBe(0);
    expect(sock.listenerCount('task:update')).toBe(0);
    expect(sock.listenerCount('task:deleted')).toBe(0);
    expect(sock.emits.filter((e) => e.event === 'task:leave')).toHaveLength(2);
  });

  it('rejoins the task room after a reconnect so updates resume', async () => {
    stubFetch(detailRoutes());
    renderDetailPage();
    expect(await screen.findByText(detail.title)).toBeInTheDocument();
    const sock = currentFakeSocket(socketIoClient);
    sock.emits.length = 0;

    // network blink: socket.io reconnects → server-side socket is in no rooms
    act(() => { sock.serverEmit('connect'); });

    const rejoins = sock.emits.filter((e) => e.event === 'task:join')
      .map((e) => (e.args[0] as { taskId: string }).taskId);
    expect(rejoins).toEqual([detail.id]);
  });
});

describe('TaskDetail — discussion tab stale-response guard (M7)', () => {
  // Navigating task A → task B reuses this page component with a new :id.
  // loadMessages used to have no generation guard, so a slow GET /messages for
  // A could commit after B's and paint A's private conversation under B's
  // title. These tests drive that race through the real router (deferred
  // fetch stubs — the same approach useData.test.tsx uses for the hook).
  const taskA = taskDetail({ id: 't-a', title: 'Task A — wire the decoder' });
  const taskB = taskDetail({ id: 't-b', title: 'Task B — polish the footer' });
  const msgA = message({ id: 'm-a', taskId: taskA.id, body: 'SECRET: task A private note' });
  const msgB = message({ id: 'm-b', taskId: taskB.id, body: 'Task B: visible reply' });

  /** Button outside the Routes that navigates — drives the :id param change. */
  function NavButton({ to }: { to: string }) {
    const nav = useNavigate();
    return <button type="button" onClick={() => nav(to)}>{to}</button>;
  }

  function renderTwoTaskPage() {
    return renderRouted(
      <>
        <NavButton to={`/tasks/${taskB.id}`} />
        <Routes>
          <Route path="/tasks/:id" element={<TaskDetail />} />
        </Routes>
      </>,
      [`/tasks/${taskA.id}`],
    );
  }

  function twoTaskRoutes(a: Promise<{ messages: MessageDTO[] }>, b: Promise<{ messages: MessageDTO[] }>) {
    return apiRoutes(leadUser, {
      [`GET /api/tasks/${taskA.id}`]: { task: taskA },
      [`GET /api/tasks/${taskA.id}/messages`]: () => a,
      [`GET /api/tasks/${taskB.id}`]: { task: taskB },
      [`GET /api/tasks/${taskB.id}/messages`]: () => b,
    });
  }

  /** Opens the discussion tab and waits until its request is visibly in flight. */
  async function openDiscussion() {
    fireEvent.click(screen.getByRole('button', { name: 'Discussion' }));
    expect(await screen.findByText('Loading discussion…')).toBeInTheDocument();
  }

  it("drops the previous task's late messages response once the new task's discussion has loaded", async () => {
    const a = deferred<{ messages: MessageDTO[] }>();
    const b = deferred<{ messages: MessageDTO[] }>();
    stubFetch(twoTaskRoutes(a.promise, b.promise));
    renderTwoTaskPage();
    expect(await screen.findByText(taskA.title)).toBeInTheDocument();

    // open A's discussion — its messages request hangs on the deferred…
    await openDiscussion();

    // …then navigate to task B: same component, new :id; tab state resets
    fireEvent.click(screen.getByRole('button', { name: `/tasks/${taskB.id}` }));
    expect(await screen.findByText(taskB.title)).toBeInTheDocument();

    // re-open the discussion for B — a fresh load (new generation) starts
    await openDiscussion();

    // B's response lands first…
    await act(async () => { b.resolve({ messages: [msgB] }); });
    expect(await screen.findByText(msgB.body)).toBeInTheDocument();
    expect(screen.queryByText('Loading discussion…')).not.toBeInTheDocument();

    // …then A's slow response arrives late and must be dropped entirely:
    // A's private conversation can never paint under B's title
    await act(async () => { a.resolve({ messages: [msgA] }); });
    await flushLater();
    expect(screen.queryByText(msgA.body)).not.toBeInTheDocument();
    expect(screen.getByText(msgB.body)).toBeInTheDocument();
  });

  it("keeps the new task's loading state when the previous task's response lands mid-flight", async () => {
    const a = deferred<{ messages: MessageDTO[] }>();
    const b = deferred<{ messages: MessageDTO[] }>();
    stubFetch(twoTaskRoutes(a.promise, b.promise));
    renderTwoTaskPage();
    expect(await screen.findByText(taskA.title)).toBeInTheDocument();
    await openDiscussion();

    fireEvent.click(screen.getByRole('button', { name: `/tasks/${taskB.id}` }));
    expect(await screen.findByText(taskB.title)).toBeInTheDocument();
    await openDiscussion();

    // A's response arrives while B's is STILL pending: the superseded run must
    // neither paint its messages nor settle the loading flag (guarded finally)
    await act(async () => { a.resolve({ messages: [msgA] }); });
    await flushLater();
    expect(screen.queryByText(msgA.body)).not.toBeInTheDocument();
    expect(screen.getByText('Loading discussion…')).toBeInTheDocument();

    // B's own response then commits normally
    await act(async () => { b.resolve({ messages: [msgB] }); });
    expect(await screen.findByText(msgB.body)).toBeInTheDocument();
    expect(screen.queryByText('Loading discussion…')).not.toBeInTheDocument();
    expect(screen.queryByText(msgA.body)).not.toBeInTheDocument();
  });

  it("drops the previous task's response that lands after navigation but BEFORE the new task's discussion is opened", async () => {
    // The [id] reset effect used not to bump the generation, so a response for
    // task A that landed while task B was on the OVERVIEW tab (its discussion
    // not yet opened, no fresh load started) still owned the current
    // generation and committed — painting A's conversation under B as soon as
    // the tab opened, and leaving it there even if B's own load then failed.
    const a = deferred<{ messages: MessageDTO[] }>();
    const b = deferred<{ messages: MessageDTO[] }>();
    stubFetch(twoTaskRoutes(a.promise, b.promise));
    renderTwoTaskPage();
    expect(await screen.findByText(taskA.title)).toBeInTheDocument();

    // open A's discussion — its messages request hangs on the deferred…
    await openDiscussion();

    // …then navigate to task B and STAY on the overview tab: no fresh
    // discussion load starts, so only the [id] reset can invalidate A's run
    fireEvent.click(screen.getByRole('button', { name: `/tasks/${taskB.id}` }));
    expect(await screen.findByText(taskB.title)).toBeInTheDocument();

    // A's slow response lands while B's discussion has never been opened —
    // it must be dropped: nothing of A's may exist anywhere in the document
    await act(async () => { a.resolve({ messages: [msgA] }); });
    await flushLater();
    expect(screen.queryByText(msgA.body)).not.toBeInTheDocument();

    // opening B's discussion now must start from a clean slate…
    await openDiscussion();
    expect(screen.getByText('Loading discussion…')).toBeInTheDocument();
    expect(screen.queryByText(msgA.body)).not.toBeInTheDocument();

    // …and B's own response commits normally
    await act(async () => { b.resolve({ messages: [msgB] }); });
    expect(await screen.findByText(msgB.body)).toBeInTheDocument();
    expect(screen.queryByText(msgA.body)).not.toBeInTheDocument();
  });
});
