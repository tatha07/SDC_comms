// Deterministic in-memory socket.io-client mock for component tests.
// Test files install it with:
//   vi.mock('socket.io-client', async () => (await import('<path>/fakeSocket')).createSocketIOMock());
// and then grab the live socket via the exported helper `currentFakeSocket(io)`.
// No network, no timers: server→client events are delivered explicitly with
// `serverEmit`, client→server emits are recorded for assertions.

type Handler = (...args: never[]) => void;

export interface SocketEmitRecord { event: string; args: unknown[] }

export interface FakeSocket {
  on(event: string, handler: Handler): void;
  off(event?: string, handler?: Handler): void;
  emit(event: string, ...args: unknown[]): void;
  close(): void;
  /** Test-only: deliver a server→client event to every registered handler. */
  serverEmit(event: string, ...args: unknown[]): void;
  /** Test-only: recorded client→server emits (ack callbacks included in args). */
  emits: SocketEmitRecord[];
  /** Test-only: live registrations for an event (double-registration checks). */
  listenerCount(event: string): number;
}

export function createFakeSocket(): FakeSocket {
  const handlers = new Map<string, Set<Handler>>();
  const emits: SocketEmitRecord[] = [];
  return {
    on(event, handler) {
      const set = handlers.get(event) ?? new Set<Handler>();
      set.add(handler);
      handlers.set(event, set);
    },
    off(event, handler) {
      if (event === undefined) { handlers.clear(); return; }
      if (handler === undefined) { handlers.delete(event); return; }
      handlers.get(event)?.delete(handler);
    },
    emit(event, ...args) {
      emits.push({ event, args });
    },
    close() { /* connection lifecycle is not modelled */ },
    serverEmit(event, ...args) {
      // Copy so handlers may unregister (off) while the event is dispatched.
      for (const h of [...(handlers.get(event) ?? [])]) h(...(args as never[]));
    },
    emits,
    listenerCount(event) {
      return handlers.get(event)?.size ?? 0;
    },
  };
}

export interface SocketIOMock {
  /** Stand-in for socket.io-client's `io()` — creates and registers a fake socket. */
  io: (...args: unknown[]) => FakeSocket;
  /** Every socket created so far (getSocket() is a singleton ⇒ the last is live). */
  sockets: FakeSocket[];
  /** Structural stand-in for the `Socket` named export (type-only in src code). */
  Socket: unknown;
}

export function createSocketIOMock(): SocketIOMock {
  const sockets: FakeSocket[] = [];
  return {
    io: () => {
      const s = createFakeSocket();
      sockets.push(s);
      return s;
    },
    sockets,
    Socket: class MockSocket { /* shape only */ },
  };
}

/**
 * Returns the most recently created fake socket — the one the socket.ts
 * singleton is holding after the latest `getSocket()` call.
 */
export function currentFakeSocket(ioFn: unknown): FakeSocket {
  const mock = ioFn as SocketIOMock;
  const last = mock.sockets[mock.sockets.length - 1];
  if (!last) throw new Error('No fake socket created yet — call getSocket() first');
  return last;
}
