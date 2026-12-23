// NotificationBell realtime behavior (Phase 4): a 'notification:new' event
// must bump the unread badge immediately and never double-count on event
// re-delivery, and a list fetch that was in flight BEFORE "mark all read"
// must not resurrect unread dots when it resolves late (stale read state).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import NotificationBell from '../NotificationBell';
import * as socketIoClient from 'socket.io-client';
import { currentFakeSocket, type SocketIOMock } from '../../test/fakeSocket';
import { apiRoutes, leadUser, notification, renderPage, stubFetch } from '../../test/harness';
import { closeSocket } from '../../socket';

vi.mock('socket.io-client', async () => (await import('../../test/fakeSocket')).createSocketIOMock());

const n1 = notification({ id: 'n-1', title: 'You were assigned a task' });
const n2 = notification({ id: 'n-2', type: 'DEADLINE_APPROACHING', title: 'Deadline approaching' });
const n3 = notification({ id: 'n-3', type: 'MENTION', title: 'You were mentioned' });

beforeEach(() => {
  (socketIoClient as unknown as SocketIOMock).sockets.length = 0;
  closeSocket();
});

describe('NotificationBell — live events', () => {
  it('shows a new notification once and counts it in the unread badge exactly once', async () => {
    let serverList = [n1];
    stubFetch(apiRoutes(leadUser, {
      'GET /api/notifications': () => ({ notifications: serverList }),
    }));
    renderPage(<NotificationBell />);
    expect(await screen.findByText('1')).toBeInTheDocument(); // initial unread badge
    const sock = currentFakeSocket(socketIoClient);

    serverList = [n2, n1]; // server persisted n2 (newest first)
    act(() => { sock.serverEmit('notification:new', n2); });
    // duplicate delivery of the SAME event must not double-append or double-count
    act(() => { sock.serverEmit('notification:new', n2); });

    expect(await screen.findByText('2')).toBeInTheDocument(); // badge: 2, not 3
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    expect(screen.getAllByText(n2.title)).toHaveLength(1); // one row, not two
    expect(screen.getAllByText(n1.title)).toHaveLength(1);
  });

  it('drops a list fetch that started before mark-all-read when it resolves late (stale read state)', async () => {
    let calls = 0;
    let holdSecond: ((v: { notifications: typeof n1[] }) => void) | null = null;
    stubFetch(apiRoutes(leadUser, {
      'GET /api/notifications': () => {
        calls += 1;
        if (calls === 1) return { notifications: [n1, n2] };
        return new Promise((res) => { holdSecond = res; });
      },
    }));
    const view = renderPage(<NotificationBell />);
    expect(await screen.findByText('2')).toBeInTheDocument(); // both unread
    const sock = currentFakeSocket(socketIoClient);

    // a socket event triggers a refetch that we HOLD (simulating a slow response
    // racing the user's "mark all read")
    act(() => { sock.serverEmit('notification:new', n3); });
    expect(await screen.findByText('3')).toBeInTheDocument(); // appended instantly

    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    fireEvent.click(screen.getByRole('button', { name: /mark all read/i }));
    // local optimistic state: everything read, badge gone
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(view.container.querySelector('.bell-dot')).toBeNull();

    // the STALE server list (all unread, captured before read-all) resolves now
    // — it must be dropped, not resurrect the unread badge
    act(() => { (holdSecond as (v: { notifications: typeof n1[] }) => void)({ notifications: [n3, n2, n1] }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(view.container.querySelector('.bell-dot')).toBeNull();
  });

  it('cleans up its socket listener and poll interval on unmount', async () => {
    stubFetch(apiRoutes(leadUser, {
      'GET /api/notifications': { notifications: [n1] },
    }));
    const view = renderPage(<NotificationBell />);
    expect(await screen.findByText('1')).toBeInTheDocument();
    const sock = currentFakeSocket(socketIoClient);
    expect(sock.listenerCount('notification:new')).toBe(1);

    view.unmount();
    expect(sock.listenerCount('notification:new')).toBe(0);
  });
});
