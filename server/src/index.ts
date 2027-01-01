import http from 'node:http';

import { createApp } from './app';
import { env } from './env';
import { prisma } from './db';
import { setUserEmitter } from './services/notifications.service';
import { setRealtimeEmitters, setTaskRoomEvictor } from './services/realtime.service';
import { createSocketServer, createTaskRoomEvictor } from './sockets';
import { startDeadlineScanner } from './services/deadlineScanner.service';

function main(): void {
  const app = createApp();
  const httpServer = http.createServer(app);
  // Origin allowlist + handshake auth + room handlers live in one factory shared with
  // the tests — production wiring and tested wiring cannot drift.
  const io = createSocketServer(httpServer);

  setUserEmitter((userId, event, payload) => {
    io.to(`user:${userId}`).emit(event, payload);
  });
  setRealtimeEmitters(
    (userId, event, payload) => io.to(`user:${userId}`).emit(event, payload),
    (taskId, event, payload) => io.to(`task:${taskId}`).emit(event, payload),
    (event, payload) => io.emit(event, payload)
  );
  // Losing participant status (rejection / assignee removal / coordinator change)
  // must also revoke LIVE task-room membership, not just future HTTP access.
  setTaskRoomEvictor(createTaskRoomEvictor(io));

  startDeadlineScanner();

  httpServer.listen(env.port, '0.0.0.0', () => {
    console.log(`SDC Workspace server listening on :${env.port} (${env.nodeEnv})`);
  });

  const shutdown = async (): Promise<void> => {
    await io.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

try {
  main();
} catch (e) {
  console.error('Fatal startup error:', e);
  process.exit(1);
}
