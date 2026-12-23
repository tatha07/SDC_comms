// Socket reliability (Phase 4): task-room membership must be tracked so that
// every (re)connect re-emits `task:join` — the server requires an explicit
// join per connection and otherwise the client silently stops receiving
// task events after any reconnect.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as socketIoClient from 'socket.io-client';
import { closeSocket, getSocket, joinTaskRoom, leaveTaskRoom } from '../../socket';
import { currentFakeSocket, type SocketIOMock } from '../fakeSocket';

vi.mock('socket.io-client', async () => (await import('../fakeSocket')).createSocketIOMock());

function mockRegistry(): SocketIOMock {
  return socketIoClient as unknown as SocketIOMock;
}

function joinedIds(sock: ReturnType<typeof currentFakeSocket>): string[] {
  return sock.emits
    .filter((e) => e.event === 'task:join')
    .map((e) => (e.args[0] as { taskId: string }).taskId);
}

beforeEach(() => {
  // Fresh fake-socket registry + fresh singleton per test.
  mockRegistry().sockets.length = 0;
  closeSocket();
});

describe('socket singleton + room tracking', () => {
  it('returns one shared socket instance until closeSocket', () => {
    const a = getSocket();
    const b = getSocket();
    expect(a).toBe(b);
    closeSocket();
    expect(getSocket()).not.toBe(a);
  });

  it('joins on joinTaskRoom and records the join emit with an ack callback', () => {
    const ack = vi.fn();
    joinTaskRoom('t-1', ack);
    const sock = currentFakeSocket(socketIoClient);
    const join = sock.emits.find((e) => e.event === 'task:join');
    expect(join).toBeDefined();
    expect(join?.args[0]).toEqual({ taskId: 't-1' });
    expect(typeof join?.args[1]).toBe('function');
    // the ack is invoked with the server's response shape
    (join?.args[1] as (r: { ok: boolean }) => void)({ ok: true });
    expect(ack).toHaveBeenCalledWith({ ok: true });
  });

  it('re-emits task:join for every tracked room on each connect (reconnect resubscribes)', () => {
    joinTaskRoom('t-1');
    joinTaskRoom('t-2');
    const sock = currentFakeSocket(socketIoClient);
    sock.emits.length = 0; // discard the direct join emits; watch reconnects only
    sock.serverEmit('connect');
    expect(joinedIds(sock)).toEqual(['t-1', 't-2']);
    // a second reconnect repeats the joins (server-side room join is idempotent)
    sock.serverEmit('connect');
    expect(joinedIds(sock)).toEqual(['t-1', 't-2', 't-1', 't-2']);
  });

  it('stops re-joining a room after leaveTaskRoom', () => {
    joinTaskRoom('t-1');
    const sock = currentFakeSocket(socketIoClient);
    leaveTaskRoom('t-1');
    expect(sock.emits.some((e) => e.event === 'task:leave')).toBe(true);
    sock.emits.length = 0;
    sock.serverEmit('connect');
    expect(joinedIds(sock)).toEqual([]);
  });

  it('closeSocket clears room tracking so the next connection joins nothing', () => {
    joinTaskRoom('t-1');
    closeSocket();
    getSocket(); // fresh singleton — must not inherit the old room tracking
    const sock = currentFakeSocket(socketIoClient);
    sock.serverEmit('connect');
    expect(joinedIds(sock)).toEqual([]);
  });

  it('stays silent on connect_error (no unhandled connection errors)', () => {
    getSocket();
    const sock = currentFakeSocket(socketIoClient);
    expect(() => sock.serverEmit('connect_error', new Error('transport close'))).not.toThrow();
  });
});
