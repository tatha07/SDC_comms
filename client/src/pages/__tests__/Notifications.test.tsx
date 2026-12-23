// Notifications page realtime behavior (Phase 4): 'notification:new' events
// must surface instantly without ever duplicating a row — the server may
// re-deliver, and the full refetch that follows replaces the merged list
// with authoritative state (useData's generation guard covers the race).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import Notifications from '../Notifications';
import * as socketIoClient from 'socket.io-client';
import { currentFakeSocket, type SocketIOMock } from '../../test/fakeSocket';
import { apiRoutes, leadUser, notification, renderPage, stubFetch } from '../../test/harness';
import { closeSocket } from '../../socket';

vi.mock('socket.io-client', async () => (await import('../../test/fakeSocket')).createSocketIOMock());

const n1 = notification({ id: 'n-1', title: 'You were assigned a task' });
const n2 = notification({ id: 'n-2', type: 'SUBTASK_SUBMITTED', title: 'Subtask was submitted' });

beforeEach(() => {
  (socketIoClient as unknown as SocketIOMock).sockets.length = 0;
  closeSocket();
});

describe('Notifications page — live notification handling', () => {
  it('appends a live notification exactly once, even when the event is delivered twice', async () => {
    let serverList = [n1]; // authoritative server state (newest first once n2 lands)
    stubFetch(apiRoutes(leadUser, {
      'GET /api/notifications': () => ({ notifications: serverList }),
    }));
    renderPage(<Notifications />);
    expect(await screen.findByText(n1.title)).toBeInTheDocument();
    expect(screen.queryByText(n2.title)).not.toBeInTheDocument();
    const sock = currentFakeSocket(socketIoClient);

    // server persisted n2 and emitted the event
    serverList = [n2, n1];
    act(() => { sock.serverEmit('notification:new', n2); });
    expect(await screen.findByText(n2.title)).toBeInTheDocument();

    // re-delivery of the SAME event (reconnect replay) must not duplicate the row
    act(() => { sock.serverEmit('notification:new', n2); });
    await waitFor(() => { expect(screen.getAllByText(n2.title)).toHaveLength(1); });
    expect(screen.getAllByText(n1.title)).toHaveLength(1);
  });

  it('ignores malformed notification payloads without breaking the page', async () => {
    stubFetch(apiRoutes(leadUser, {
      'GET /api/notifications': { notifications: [n1] },
    }));
    renderPage(<Notifications />);
    expect(await screen.findByText(n1.title)).toBeInTheDocument();
    const sock = currentFakeSocket(socketIoClient);

    act(() => { sock.serverEmit('notification:new', { junk: true }); });
    act(() => { sock.serverEmit('notification:new', null); });

    expect(screen.getByText(n1.title)).toBeInTheDocument();
    await waitFor(() => { expect(screen.getAllByText(n1.title)).toHaveLength(1); });
  });

  it('unmounts cleanly: the notification listener is removed with the page', async () => {
    stubFetch(apiRoutes(leadUser, {
      'GET /api/notifications': { notifications: [n1] },
    }));
    const view = renderPage(<Notifications />);
    expect(await screen.findByText(n1.title)).toBeInTheDocument();
    const sock = currentFakeSocket(socketIoClient);
    expect(sock.listenerCount('notification:new')).toBe(1);

    view.unmount();
    expect(sock.listenerCount('notification:new')).toBe(0);
  });
});
