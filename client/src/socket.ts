import { io, Socket } from 'socket.io-client';

let socket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) {
    socket = io({ transports: ['websocket', 'polling'], reconnectionDelayMax: 5000 });
  }
  return socket;
}

export function closeSocket(): void {
  socket?.close();
  socket = null;
}
