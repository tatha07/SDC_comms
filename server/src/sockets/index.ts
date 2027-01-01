import http from 'node:http';
import { Server as SocketServer, Socket, DefaultEventsMap } from 'socket.io';
import cookieSession from 'cookie-session';
import type { Request as Req, Response as Res } from 'express';

import { env, normalizeOrigin } from '../env';
import { buildSessionOptions } from '../lib/session';
import { prisma } from '../db';
import { SOCKET_EVENTS } from '../lib/constants';
import { isTaskParticipant } from '../lib/participants';
import type { AuthUser } from '../lib/auth-middleware';

/** Per-socket session data; `userId` is set by the auth middleware below. */
export interface SocketData {
  userId?: string;
}

type SdcIoServer = SocketServer<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, SocketData>;
export type SdcSocket = Socket<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, SocketData>;

type JoinAck = (response: { ok: boolean }) => void;

// ---------------------------------------------------------------------------
// Handshake origin allowlist (S3)
// ---------------------------------------------------------------------------

/**
 * Origins the Socket.IO handshake may come from.
 *  - production: CORS_ORIGINS (required, validated at boot) + APP_URL — but APP_URL only
 *    when it was EXPLICITLY set (an unset APP_URL must not smuggle its localhost dev
 *    default onto the production allowlist).
 *  - dev/test: APP_URL + any CORS_ORIGINS extras + the documented local dev origins
 *    (vite dev 5173, vite preview 4173, one-origin 3000 — plus their 127.0.0.1 forms).
 * Everything is normalized (lowercase, trailing slash stripped) for exact matching.
 */
export function buildAllowedOrigins(
  nodeEnv: string,
  corsOrigins: string[],
  appUrl: string,
  appUrlExplicit = true,
): string[] {
  const local = [
    'http://localhost:3000',
    'http://localhost:5173',
    'http://localhost:4173',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:5173',
    'http://127.0.0.1:4173',
  ];
  const wanted =
    nodeEnv === 'production'
      ? [...corsOrigins, ...(appUrlExplicit ? [appUrl] : [])]
      : [...corsOrigins, appUrl, ...local];
  return [...new Set(wanted.map(normalizeOrigin))];
}

/** Origin-check function passed to the cors middleware used by engine.io. */
export type OriginCheckFn = (
  origin: string | undefined,
  callback: (err: Error | null, allow?: boolean | string) => void
) => void;

/**
 * Exact-match origin check after normalization. Semantics (via the `cors` package):
 *  - no Origin header → same-origin request (browsers omit it on same-origin GET/polling)
 *    → ACCEPTED; nothing to check, cookie still required by the auth middleware.
 *  - allowlisted origin → accepted and REFLECTED (callback with the origin string) so
 *    Access-Control-Allow-Origin is the exact origin — required for `credentials: true`.
 *  - anything else → callback with an Error → the handshake is REJECTED (HTTP error for
 *    polling, aborted upgrade for websocket). Unknown sites can no longer open
 *    authenticated sockets.
 */
export function buildSocketOriginCheck(allowedOrigins: string[]): OriginCheckFn {
  const allowed = new Set(allowedOrigins);
  return (origin, callback) => {
    if (!origin) return callback(null, true);
    if (allowed.has(normalizeOrigin(origin))) return callback(null, origin);
    callback(new Error(`Origin not allowed: ${origin}`));
  };
}

// ---------------------------------------------------------------------------
// Handshake authentication (S4)
// ---------------------------------------------------------------------------

/** Looks the session user up in the DB; injectable so the middleware is unit-testable. */
export type SocketUserLookup = (id: string) => Promise<{ id: string } | null>;

const defaultLookupUser: SocketUserLookup = (id) =>
  prisma.user.findUnique({ where: { id }, select: { id: true } });

export type SocketNext = (err?: Error) => void;

/**
 * Socket auth middleware: parses the signed session cookie (shared config from
 * lib/session.ts) and verifies the user still exists in the DB.
 *
 * S4 fix: the original wired an async DB lookup as `void continueAuth()` — a rejection
 * was unhandled and `next` was never called, leaving the handshake pending forever.
 * Every path here terminates the handshake exactly once via finish():
 * synchronous throw, missing/invalid session, unknown user, or DB failure all end in
 * next(new Error('Unauthorized')); only a verified user gets next().
 */
export function createSocketAuthMiddleware(lookupUser: SocketUserLookup = defaultLookupUser) {
  return (socket: SdcSocket, next: SocketNext): void => {
    const finish = (ok: boolean, reason: string): void => {
      if (!ok) {
        // Suspicious-activity log (S8): reason only — never cookie contents or secrets.
        console.warn(`[security] socket handshake rejected (${reason})`);
      }
      next(ok ? undefined : new Error('Unauthorized'));
    };

    const cookies = socket.handshake.headers.cookie ?? '';
    const fakeReq = {
      headers: { cookie: cookies },
      session: {} as Record<string, unknown>,
    } as unknown as Req;
    const fakeRes = { getHeader: () => [], setHeader: () => undefined } as unknown as Res;
    // Same options object shape as the HTTP app (lib/session.ts) — no drift (S2).
    const mw = cookieSession(buildSessionOptions(env.nodeEnv, env.sessionSecret));

    const continueAuth = async (): Promise<void> => {
      const user = (fakeReq.session as Record<string, unknown>)?.user as { id?: string } | undefined;
      if (!user?.id) return finish(false, 'no-session-user');
      let dbUser: { id: string } | null;
      try {
        dbUser = await lookupUser(user.id);
      } catch {
        return finish(false, 'user-lookup-error');
      }
      if (!dbUser) return finish(false, 'unknown-user');
      socket.data.userId = dbUser.id;
      finish(true, '');
    };

    try {
      // cookie-session treats the third argument as Express `next`; our continuation runs
      // once it has parsed the session cookie onto fakeReq. Both the try/catch (sync
      // throw inside mw()) and the .catch (async rejection inside continueAuth()) funnel
      // into finish — the handshake can never hang (S4).
      mw(fakeReq, fakeRes, () => {
        continueAuth().catch(() => finish(false, 'auth-continuation-error'));
      });
    } catch {
      finish(false, 'cookie-parse-error');
    }
  };
}

// ---------------------------------------------------------------------------
// Server factory — shared verbatim by production (src/index.ts) and the tests
// ---------------------------------------------------------------------------

/**
 * Builds the Socket.IO server exactly the way production boots it: origin allowlist
 * (S3), handshake auth (S4), and room handlers. Tests import this instead of
 * duplicating the wiring, so what they exercise IS the production configuration.
 */
export function createSocketServer(httpServer: http.Server): SdcIoServer {
  const io: SdcIoServer = new SocketServer(httpServer, {
    cors: {
      origin: buildSocketOriginCheck(buildAllowedOrigins(env.nodeEnv, env.corsOrigins, env.appUrl, env.appUrlExplicit)),
      credentials: true,
    },
  });
  io.use(createSocketAuthMiddleware());
  registerSocketHandlers(io);
  return io;
}

// ---------------------------------------------------------------------------
// Room handlers
// ---------------------------------------------------------------------------

function extractTaskId(payload: unknown): string | null {
  const taskId = (payload as { taskId?: unknown } | null | undefined)?.taskId;
  return typeof taskId === 'string' && taskId.length > 0 ? taskId : null;
}

/** `task:join` — join a task room only after a server-side participant check. */
async function handleTaskJoin(socket: SdcSocket, payload: unknown, ack: unknown): Promise<void> {
  const respond: JoinAck | null = typeof ack === 'function' ? (ack as JoinAck) : null;
  try {
    const taskId = extractTaskId(payload);
    const userId = socket.data.userId;
    if (!taskId || !userId) {
      respond?.({ ok: false });
      return;
    }
    const dbUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, departmentId: true },
    });
    if (!dbUser) {
      respond?.({ ok: false });
      return;
    }
    const user = { id: dbUser.id, role: dbUser.role, departmentId: dbUser.departmentId } as AuthUser;
    const allowed = await isTaskParticipant(user, taskId);
    // join/leave return `Promise<void> | void` in socket.io typings — the void operator
    // marks the fire-and-forget room operation as deliberately un-awaited.
    if (allowed) void socket.join(`task:${taskId}`);
    respond?.({ ok: allowed });
  } catch {
    respond?.({ ok: false });
  }
}

/**
 * Socket.IO wiring: every authenticated socket joins its personal `user:{id}` room
 * at connect (notification fan-out). Task rooms are entered on demand via
 * `task:join` and only after a participant check, keeping discussions private.
 * `socket.data.userId` is set by the auth middleware above.
 */
export function registerSocketHandlers(io: SdcIoServer): void {
  io.on('connection', (socket: SdcSocket) => {
    const userId = socket.data.userId;
    if (userId) void socket.join(`user:${userId}`);

    socket.on(SOCKET_EVENTS.TASK_JOIN, (payload: unknown, ack?: unknown) => {
      void handleTaskJoin(socket, payload, ack);
    });

    socket.on(SOCKET_EVENTS.TASK_LEAVE, (payload: unknown) => {
      const taskId = extractTaskId(payload);
      if (taskId) void socket.leave(`task:${taskId}`);
    });
  });
}

// ---------------------------------------------------------------------------
// Room revocation — losing participant status must revoke LIVE room membership
// ---------------------------------------------------------------------------

/**
 * Builds the room-eviction hook wired into realtime.service at boot (src/index.ts).
 * `task:join` authorizes ONCE at join time; without revocation a just-rejected
 * assignee keeps receiving the discussion on an already-open socket until
 * disconnect (DECISIONS.md #8: rejected assignees lose access). This closes that
 * gap: after a mutation that may drop a user's participant status, the route calls
 * the hook, which re-checks participation against FRESH DB state and removes every
 * live socket of that user from the room. Users who remain participants under
 * another capacity (creator, department lead) are re-checked and kept.
 */
export function createTaskRoomEvictor(io: SdcIoServer): (taskId: string, userId: string) => Promise<void> {
  return async (taskId: string, userId: string): Promise<void> => {
    const room = `task:${taskId}`;
    const sockets = await io.in(room).fetchSockets();
    const mine = sockets.filter((s) => s.data.userId === userId);
    if (mine.length === 0) return;

    const dbUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, departmentId: true },
    });
    let allowed = false;
    if (dbUser) {
      const user = { id: dbUser.id, role: dbUser.role, departmentId: dbUser.departmentId } as AuthUser;
      allowed = await isTaskParticipant(user, taskId);
    }
    if (allowed) return;
    for (const s of mine) s.leave(room);
  };
}
