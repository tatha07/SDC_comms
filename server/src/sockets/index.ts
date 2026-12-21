import { Server as SocketServer, Socket } from 'socket.io';

// === AGENT backend-platform: implement per docs/CONTRACT.md ===
// - on connection: join room user:{socket.data.userId}
// - 'task:join' {taskId}: verify participant (src/lib/participants.ts) then join room
//   `task:{taskId}`; ack {ok:true|false}
// - 'task:leave' {taskId}: leave room
// Use SOCKET_EVENTS constants from src/lib/constants.ts.

export function registerSocketHandlers(io: SocketServer): void {
  io.on('connection', (socket: Socket) => {
    const userId = socket.data.userId as string;
    if (userId) socket.join(`user:${userId}`);
  });
}
