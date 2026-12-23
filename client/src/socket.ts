import { io, Socket } from 'socket.io-client';

let socket: Socket | null = null;

/**
 * Task rooms this client has joined. Socket.IO auto-reconnect establishes a
 * brand-new server-side socket that is in NO rooms — the server requires an
 * explicit `task:join` per connection — so every tracked room is re-joined on
 * each (re)connect or TaskDetail silently stops receiving messages/updates.
 */
const joinedTaskRooms = new Set<string>();

type JoinAck = (ack: { ok: boolean }) => void;

function createSocket(): Socket {
  const s = io({ transports: ['websocket', 'polling'], reconnectionDelayMax: 5000 });
  // Initial connect AND every reconnect: re-emit task:join for all tracked
  // rooms. Emits made while disconnected are buffered by socket.io and flushed
  // on connect, so a duplicate join here is possible but harmless (the server
  // room join is idempotent).
  s.on('connect', () => {
    for (const taskId of joinedTaskRooms) {
      s.emit('task:join', { taskId }, () => undefined);
    }
  });
  // Connection failures surface through the HTTP polling fallbacks; swallow
  // socket.io's error stream so reconnects stay silent (no unhandled errors).
  s.on('connect_error', () => undefined);
  return s;
}

export function getSocket(): Socket {
  if (!socket) {
    socket = createSocket();
  }
  return socket;
}

/** Join a task room and keep it tracked across reconnects. */
export function joinTaskRoom(taskId: string, onAck?: JoinAck): void {
  joinedTaskRooms.add(taskId);
  getSocket().emit('task:join', { taskId }, onAck ?? (() => undefined));
}

/** Leave a task room and stop re-joining it on reconnect. */
export function leaveTaskRoom(taskId: string): void {
  joinedTaskRooms.delete(taskId);
  getSocket().emit('task:leave', { taskId });
}

export function closeSocket(): void {
  socket?.close();
  socket = null;
  joinedTaskRooms.clear();
}
