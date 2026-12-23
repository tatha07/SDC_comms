// TaskDetail realtime reliability (Phase 4): task:deleted strands no viewer
// (T4), live messages never duplicate — the sender's POST response and the
// room echo deliver the same id (T5), reconnects re-join the room, and every
// socket listener is registered exactly once and cleaned up on unmount
// (StrictMode double-mount safe).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Route, Routes } from 'react-router-dom';
import React from 'react';
import TaskDetail from '../TaskDetail';
import { AuthProvider } from '../../auth';
import { ToastProvider } from '../../components/Toast';
import * as socketIoClient from 'socket.io-client';
import { currentFakeSocket, type SocketIOMock } from '../../test/fakeSocket';
import { apiRoutes, leadUser, message, renderRouted, stubFetch, taskDetail } from '../../test/harness';
import { closeSocket } from '../../socket';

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
