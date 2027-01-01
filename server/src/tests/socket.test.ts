// Realtime security tests (#12/#14-server): a REAL http+socket.io server is booted on
// an ephemeral port using the same createSocketServer() factory production uses
// (origin allowlist + handshake auth + room handlers), then exercised with the
// reference socket.io-client (server DEV dependency — same library the SPA uses).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import express from 'express';
import cookieSession from 'cookie-session';
import request from 'supertest';
import { io as clientIo, type Socket as ClientSocket } from 'socket.io-client';

import { createApp } from '../app';
import { env } from '../env';
import { buildSessionOptions } from '../lib/session';
import {
  createSocketServer,
  createSocketAuthMiddleware,
  createTaskRoomEvictor,
  buildAllowedOrigins,
  buildSocketOriginCheck,
  type SdcSocket,
} from '../sockets';
import { setTaskRoomEvictor } from '../services/realtime.service';
import { SOCKET_EVENTS } from '../lib/constants';
import { prisma } from '../db';
import { app, resetDb, seedTestUsers, loginAgent } from './helpers';

let httpServer: http.Server;
let sdcIo: ReturnType<typeof createSocketServer>;
let port: number;
let taskId: string;
let member1Cookie: string;
let member2Cookie: string;
const clients: ClientSocket[] = [];

function connect(opts: { cookie?: string; origin?: string; transport?: 'polling' | 'websocket' } = {}): ClientSocket {
  const extraHeaders: Record<string, string> = {};
  if (opts.cookie) extraHeaders.cookie = opts.cookie;
  if (opts.origin) extraHeaders.origin = opts.origin;
  const client = clientIo(`http://127.0.0.1:${port}`, {
    transports: [opts.transport ?? 'polling'],
    extraHeaders,
    reconnection: false,
    timeout: 4000,
  });
  clients.push(client);
  return client;
}

function waitFor<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error(`timeout: ${label}`)), ms)),
  ]);
}

function onceEvent(socket: ClientSocket, event: string): Promise<unknown> {
  return new Promise((resolve) => socket.once(event, (payload: unknown) => resolve(payload)));
}

/** Extract the FULL signed session cookie pair (payload + .sig) from a supertest response. */
function sessionCookieHeader(res: request.Response): string {
  const raw = (res.headers['set-cookie'] as unknown as string[])
    .map((c) => c.split(';')[0])
    .filter((c) => c.startsWith('sdc_session'));
  if (raw.length === 0) throw new Error('no session cookie in response');
  return raw.join('; ');
}

/** Logs in via the API and returns the cookie pair to present at a socket handshake. */
async function loginCookie(email: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email, password: 'password123' });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status}`);
  return sessionCookieHeader(res);
}

/** Mint a signed session cookie for an ARBITRARY session payload (no login needed). */
async function mintCookie(sessionUser: { id: string }): Promise<string> {
  const e = express();
  e.use(cookieSession(buildSessionOptions(env.nodeEnv, env.sessionSecret)));
  e.get('/mint', (req, res) => {
    req.session!.user = sessionUser;
    res.json({ ok: true });
  });
  const res = await request(e).get('/mint');
  return sessionCookieHeader(res);
}

function fakeSocketWithCookie(cookie: string): SdcSocket {
  return {
    handshake: { headers: { cookie } },
    data: {},
  } as unknown as SdcSocket;
}

beforeAll(async () => {
  await resetDb();
  const ids = await seedTestUsers();

  // A task in the Technical department, assigned to member1 (participant) — member2
  // (core member, not assigned) is NOT a participant.
  const dept = await prisma.department.findUniqueOrThrow({ where: { slug: 'technical' } });
  const lead = await loginAgent('lead@test.dev');
  const created = await lead
    .post('/api/tasks')
    .send({
      title: 'Socket security test task',
      description: '',
      departmentId: dept.id,
      assigneeIds: [ids['member1@test.dev']],
    });
  if (created.status !== 200 && created.status !== 201) {
    throw new Error(`task creation failed: ${created.status} ${JSON.stringify(created.body)}`);
  }
  taskId = created.body.task.id;

  member1Cookie = await loginCookie('member1@test.dev');
  member2Cookie = await loginCookie('member2@test.dev');

  httpServer = http.createServer(createApp());
  sdcIo = createSocketServer(httpServer);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const address = httpServer.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  port = address.port;
});

afterAll(async () => {
  for (const c of clients) c.disconnect();
  await sdcIo.close();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe('socket handshake authentication (#12)', () => {
  it('rejects a connection with NO cookie (connect_error Unauthorized)', async () => {
    const client = connect();
    const err = await waitFor(onceEvent(client, 'connect_error'), 5000, 'connect_error');
    expect((err as Error).message).toBe('Unauthorized');
  });

  it('rejects a TAMPERED session cookie', async () => {
    // Swap the payload for a different valid-looking one while keeping the original
    // signature — the signature check must fail.
    const parts = member1Cookie.split('; ');
    const payloadCookie = parts.find((p) => p.startsWith('sdc_session='))!;
    const sigCookie = parts.find((p) => p.startsWith('sdc_session.sig='))!;
    const forgedPayload = Buffer.from(JSON.stringify({ user: { id: 'attacker' } })).toString('base64');
    const tampered = `${payloadCookie.split('=')[0]}=${forgedPayload}; ${sigCookie}`;
    const client = connect({ cookie: tampered });
    const err = await waitFor(onceEvent(client, 'connect_error'), 5000, 'connect_error');
    expect((err as Error).message).toBe('Unauthorized');
  });

  it('rejects a session cookie whose user no longer exists', async () => {
    const cookie = await mintCookie({ id: 'user-that-was-deleted' });
    const client = connect({ cookie });
    const err = await waitFor(onceEvent(client, 'connect_error'), 5000, 'connect_error');
    expect((err as Error).message).toBe('Unauthorized');
  });

  it('connects with a VALID session cookie (polling)', async () => {
    const client = connect({ cookie: member1Cookie });
    await waitFor(onceEvent(client, 'connect'), 5000, 'connect');
    expect(client.connected).toBe(true);
  });

  it('connects with a valid session cookie over the WEBSOCKET transport too', async () => {
    const client = connect({ cookie: member1Cookie, transport: 'websocket' });
    await waitFor(onceEvent(client, 'connect'), 5000, 'connect');
    expect(client.connected).toBe(true);
  });

  it('the extracted auth middleware NEVER leaves a handshake pending (S4)', async () => {
    // DB lookup fails (rejects) — the old code dropped the rejection (`void`) and never
    // called next(); the handshake hung forever. Now next(Error) must always fire.
    const cookie = await mintCookie({ id: 'u1' });
    const socket = fakeSocketWithCookie(cookie);
    const mw = createSocketAuthMiddleware(() => Promise.reject(new Error('db down')));
    const nextCalls: Array<Error | undefined> = [];
    mw(socket, (err?: Error) => nextCalls.push(err));
    await new Promise((r) => setTimeout(r, 50));
    expect(nextCalls).toHaveLength(1);
    expect(nextCalls[0]).toBeInstanceOf(Error);
    expect(nextCalls[0]?.message).toBe('Unauthorized');
  });

  it('auth middleware unit paths: no cookie / no session user / verified user', async () => {
    const mw = createSocketAuthMiddleware((id) => Promise.resolve({ id }));

    // no cookie at all
    const s1 = fakeSocketWithCookie('');
    const n1: Array<Error | undefined> = [];
    mw(s1, (err?: Error) => n1.push(err));
    await new Promise((r) => setTimeout(r, 25));
    expect(n1).toHaveLength(1);
    expect(n1[0]).toBeInstanceOf(Error);

    // valid cookie, no user in the session payload
    const emptyCookie = await mintCookie({} as { id: string });
    const s2 = fakeSocketWithCookie(emptyCookie);
    const n2: Array<Error | undefined> = [];
    mw(s2, (err?: Error) => n2.push(err));
    await new Promise((r) => setTimeout(r, 25));
    expect(n2).toHaveLength(1);
    expect(n2[0]).toBeInstanceOf(Error);

    // valid cookie + existing user → next() WITHOUT error, userId stamped
    const okCookie = await mintCookie({ id: 'user-ok' });
    const s3 = fakeSocketWithCookie(okCookie);
    const n3: Array<Error | undefined> = [];
    mw(s3, (err?: Error) => n3.push(err));
    await new Promise((r) => setTimeout(r, 25));
    expect(n3).toHaveLength(1);
    expect(n3[0]).toBeUndefined();
    expect(s3.data.userId).toBe('user-ok');
  });
});

describe('handshake origin allowlist (S3)', () => {
  it('REJECTS an untrusted Origin header — the handshake fails', async () => {
    const client = connect({ cookie: member1Cookie, origin: 'https://evil.example' });
    const err = await waitFor(onceEvent(client, 'connect_error'), 5000, 'connect_error');
    expect(err).toBeTruthy();
    expect(client.connected).toBe(false);
  });

  it('rejects an untrusted Origin over the websocket transport too (upgrade aborted)', async () => {
    const client = connect({ cookie: member1Cookie, origin: 'https://evil.example', transport: 'websocket' });
    const err = await waitFor(onceEvent(client, 'connect_error'), 5000, 'connect_error');
    expect(err).toBeTruthy();
    expect(client.connected).toBe(false);
  });

  it('ACCEPTS an allowlisted dev origin (vite dev server 5173)', async () => {
    const client = connect({ cookie: member1Cookie, origin: 'http://localhost:5173' });
    await waitFor(onceEvent(client, 'connect'), 5000, 'connect');
    expect(client.connected).toBe(true);
  });

  it('ACCEPTS a request with NO Origin header (same-origin polling)', async () => {
    const client = connect({ cookie: member1Cookie });
    await waitFor(onceEvent(client, 'connect'), 5000, 'connect');
    expect(client.connected).toBe(true);
  });

  it('origin matching normalizes case and trailing slashes', () => {
    expect(buildAllowedOrigins('production', ['https://App.Example.com/'], 'https://api.example.com')).toContain(
      'https://app.example.com'
    );
    const check = buildSocketOriginCheck(['https://app.example.com']);
    const seen: Array<string | boolean | null | undefined> = [];
    const cb = (err: Error | null, allow?: boolean | string): void => {
      seen.push(err ? null : allow);
    };
    check('HTTPS://APP.EXAMPLE.COM///', cb); // normalized → allowed
    check('https://app.example.com.evil.net', cb); // suffix trick → rejected
    expect(seen[0]).toBe('HTTPS://APP.EXAMPLE.COM///');
    expect(seen[1]).toBeNull();
  });

  it('production allowlist = CORS_ORIGINS + APP_URL only (no dev localhost entries)', () => {
    const allowed = buildAllowedOrigins('production', ['https://workspace.example.com'], 'https://sdc.example.com');
    expect(allowed).toEqual(['https://workspace.example.com', 'https://sdc.example.com']);
    expect(allowed.some((o) => o.includes('localhost'))).toBe(false);
  });

  it('production allowlist omits APP_URL entirely when it was not explicitly set (no localhost default leak)', () => {
    // Regression (code review P3): an unset APP_URL defaulted to http://localhost:3000,
    // which must never end up on the production allowlist implicitly.
    const allowed = buildAllowedOrigins('production', ['https://workspace.example.com'], 'http://localhost:3000', false);
    expect(allowed).toEqual(['https://workspace.example.com']);
    expect(allowed.some((o) => o.includes('localhost'))).toBe(false);
  });

  it('dev allowlist includes the documented local dev origins', () => {
    const allowed = buildAllowedOrigins('development', [], 'http://localhost:3000');
    for (const origin of [
      'http://localhost:3000',
      'http://localhost:5173',
      'http://localhost:4173',
      'http://127.0.0.1:3000',
      'http://127.0.0.1:5173',
      'http://127.0.0.1:4173',
    ]) {
      expect(allowed).toContain(origin);
    }
  });
});

describe('task room authorization (#14-server)', () => {
  it('a NON-participant gets ack {ok:false} and never receives task messages', async () => {
    const client = connect({ cookie: member2Cookie });
    await waitFor(onceEvent(client, 'connect'), 5000, 'connect');

    const ack = waitFor(
      new Promise<{ ok: boolean }>((resolve) =>
        client.emit(SOCKET_EVENTS.TASK_JOIN, { taskId }, (response: { ok: boolean }) => resolve(response))
      ),
      5000,
      'task:join ack'
    );
    expect(await ack).toEqual({ ok: false });

    // Even if the room receives an event, the outsider is not in it.
    sdcIo.to(`task:${taskId}`).emit(SOCKET_EVENTS.TASK_MESSAGE_NEW, { message: { id: 'm-leak' } });
    let leaked = false;
    client.on(SOCKET_EVENTS.TASK_MESSAGE_NEW, () => {
      leaked = true;
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(leaked).toBe(false);
  });

  it('a participant (assignee) gets ack {ok:true} and receives the room event live', async () => {
    const client = connect({ cookie: member1Cookie });
    await waitFor(onceEvent(client, 'connect'), 5000, 'connect');

    const ack = waitFor(
      new Promise<{ ok: boolean }>((resolve) =>
        client.emit(SOCKET_EVENTS.TASK_JOIN, { taskId }, (response: { ok: boolean }) => resolve(response))
      ),
      5000,
      'task:join ack'
    );
    expect(await ack).toEqual({ ok: true });

    const received = onceEvent(client, SOCKET_EVENTS.TASK_MESSAGE_NEW);
    // let the join settle before emitting
    await new Promise((r) => setTimeout(r, 100));
    sdcIo.to(`task:${taskId}`).emit(SOCKET_EVENTS.TASK_MESSAGE_NEW, { message: { id: 'm-live' } });
    const payload = (await waitFor(received, 5000, 'task:message:new')) as { message: { id: string } };
    expect(payload.message.id).toBe('m-live');
  });
});

describe('room revocation on losing participant status (live eviction)', () => {
  it('rejecting an assignment evicts the rejecter’s LIVE sockets from the task room — other participants keep receiving', async () => {
    // Wire the production eviction hook (same as src/index.ts does at boot).
    setTaskRoomEvictor(createTaskRoomEvictor(sdcIo));

    // Fresh task (member1 + member2 assigned) so no other test’s room state is touched.
    const dept = await prisma.department.findUniqueOrThrow({ where: { slug: 'technical' } });
    const m1row = await prisma.user.findUniqueOrThrow({ where: { email: 'member1@test.dev' } });
    const m2row = await prisma.user.findUniqueOrThrow({ where: { email: 'member2@test.dev' } });
    const lead = await loginAgent('lead@test.dev');
    const created = await lead.post('/api/tasks').send({
      title: 'Live eviction test task',
      description: '',
      departmentId: dept.id,
      assigneeIds: [m1row.id, m2row.id],
    });
    expect(created.status).toBe(200);
    const evictTaskId: string = created.body.task.id;

    // Both members join the discussion room.
    const c1 = connect({ cookie: member1Cookie });
    await waitFor(onceEvent(c1, 'connect'), 5000, 'connect');
    const c2 = connect({ cookie: member2Cookie });
    await waitFor(onceEvent(c2, 'connect'), 5000, 'connect');
    for (const c of [c1, c2]) {
      const ack = waitFor(
        new Promise<{ ok: boolean }>((resolve) =>
          c.emit(SOCKET_EVENTS.TASK_JOIN, { taskId: evictTaskId }, (response: { ok: boolean }) => resolve(response))
        ),
        5000,
        'task:join ack'
      );
      expect(await ack).toEqual({ ok: true });
    }
    // let the joins settle
    await new Promise((r) => setTimeout(r, 150));

    // member1 rejects their assignment over HTTP — the room must revoke them live.
    const m1 = await loginAgent('member1@test.dev');
    const res = await m1.post(`/api/tasks/${evictTaskId}/reject`).send({ reason: 'leaving this task' });
    expect(res.status).toBe(200);

    // The eviction hook is fire-and-forget post-commit. Instead of a fixed sleep
    // (flake-prone on a loaded CI runner), PROBE until the split is observed: each
    // round emits a fresh message to the room; c2 must receive it, and once the
    // eviction lands c1 no longer does. Deadline-bounded: ~10s.
    let lastLeakId: string | null = null;
    c1.on(SOCKET_EVENTS.TASK_MESSAGE_NEW, (p: unknown) => {
      lastLeakId = (p as { message: { id: string } }).message.id;
    });
    const deadline = Date.now() + 10_000;
    let evicted = false;
    while (Date.now() < deadline) {
      const probeId = `m-probe-${Date.now()}`;
      const got = onceEvent(c2, SOCKET_EVENTS.TASK_MESSAGE_NEW);
      sdcIo.to(`task:${evictTaskId}`).emit(SOCKET_EVENTS.TASK_MESSAGE_NEW, { message: { id: probeId } });
      const payload = (await waitFor(got, 2000, 'member2 receives probe')) as { message: { id: string } };
      expect(payload.message.id).toBe(probeId);
      await new Promise((r) => setTimeout(r, 150)); // give c1's (non-)delivery a moment
      if (lastLeakId !== probeId) {
        evicted = true;
        break;
      }
    }
    expect(evicted).toBe(true);

    // Final confirmation on a fresh probe: c2 receives, c1 does not.
    let leaked = false;
    c1.on(SOCKET_EVENTS.TASK_MESSAGE_NEW, () => {
      leaked = true;
    });
    const stillReceives = onceEvent(c2, SOCKET_EVENTS.TASK_MESSAGE_NEW);
    sdcIo.to(`task:${evictTaskId}`).emit(SOCKET_EVENTS.TASK_MESSAGE_NEW, { message: { id: 'm-after-reject' } });
    const payload = (await waitFor(stillReceives, 5000, 'member2 still receives')) as { message: { id: string } };
    expect(payload.message.id).toBe('m-after-reject');
    await new Promise((r) => setTimeout(r, 400));
    expect(leaked).toBe(false);

    // Re-joining is refused too (join-time check now says no — consistent with HTTP 403).
    const reack = waitFor(
      new Promise<{ ok: boolean }>((resolve) =>
        c1.emit(SOCKET_EVENTS.TASK_JOIN, { taskId: evictTaskId }, (response: { ok: boolean }) => resolve(response))
      ),
      5000,
      'task:join re-ack'
    );
    expect(await reack).toEqual({ ok: false });
  });
});
