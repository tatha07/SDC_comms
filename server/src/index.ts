import http from 'node:http';
import { Server as SocketServer, DefaultEventsMap } from 'socket.io';
import cookieSession from 'cookie-session';
import type { Request as Req, Response as Res } from 'express';

import { createApp } from './app';
import { env } from './env';
import { prisma } from './db';
import { setUserEmitter } from './services/notifications.service';
import { setRealtimeEmitters } from './services/realtime.service';
import { registerSocketHandlers, type SocketData } from './sockets';
import { startDeadlineScanner } from './services/deadlineScanner.service';

function main(): void {
  const app = createApp();
  const httpServer = http.createServer(app);
  const io = new SocketServer<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, SocketData>(httpServer, {
    cors: { origin: true, credentials: true },
  });

  // Socket auth: parse the signed session cookie and verify the user.
  io.use((socket, next) => {
    const cookies = socket.handshake.headers.cookie ?? '';
    const fakeReq = {
      headers: { cookie: cookies },
      session: {} as Record<string, unknown>,
    } as unknown as Req;
    const fakeRes = { getHeader: () => [], setHeader: () => undefined } as unknown as Res;
    const mw = cookieSession({ name: 'sdc_session', keys: [env.sessionSecret], sameSite: 'lax', httpOnly: true });
    // cookie-session treats the third argument as Express `next`; our continuation runs
    // once it has parsed the session cookie onto fakeReq.
    const continueAuth = async (): Promise<void> => {
      const user = (fakeReq.session as Record<string, unknown>)?.user as { id?: string } | undefined;
      if (!user?.id) return next(new Error('Unauthorized'));
      const dbUser = await prisma.user.findUnique({ where: { id: user.id } });
      if (!dbUser) return next(new Error('Unauthorized'));
      socket.data.userId = dbUser.id;
      next();
    };
    try {
      mw(fakeReq, fakeRes, () => {
        void continueAuth();
      });
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  registerSocketHandlers(io);

  setUserEmitter((userId, event, payload) => {
    io.to(`user:${userId}`).emit(event, payload);
  });
  setRealtimeEmitters(
    (userId, event, payload) => io.to(`user:${userId}`).emit(event, payload),
    (taskId, event, payload) => io.to(`task:${taskId}`).emit(event, payload)
  );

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
