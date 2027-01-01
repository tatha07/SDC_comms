// Realtime emit registry: services push Socket.IO events without importing the socket
// layer. index.ts wires the emitters at boot.
type EmitToUserFn = (userId: string, event: string, payload: unknown) => void;
type EmitToTaskFn = (taskId: string, event: string, payload: unknown) => void;
type EmitToAllFn = (event: string, payload: unknown) => void;
type EvictFromTaskRoomFn = (taskId: string, userId: string) => Promise<void>;

let emitToUser: EmitToUserFn | null = null;
let emitToTask: EmitToTaskFn | null = null;
let emitToAll: EmitToAllFn | null = null;
let evictFromTaskRoom: EvictFromTaskRoomFn | null = null;

// toAll is optional so pre-existing two-argument wiring (older callers/tests) keeps
// compiling; when omitted, pushToAll is a no-op.
export function setRealtimeEmitters(toUser: EmitToUserFn, toTask: EmitToTaskFn, toAll?: EmitToAllFn): void {
  emitToUser = toUser;
  emitToTask = toTask;
  emitToAll = toAll ?? null;
}

/**
 * Room-eviction hook (wired at boot by src/index.ts, mirrored in the socket tests):
 * drops a user's live sockets from a task room when they may have just lost
 * participant status (assignment rejected/removed, coordinator cleared/changed).
 * The injected implementation re-checks participation against fresh DB state, so
 * users who remain participants under another role (creator, department lead) are
 * kept. Without wiring (plain HTTP unit tests) this is a no-op.
 */
export function setTaskRoomEvictor(fn: EvictFromTaskRoomFn): void {
  evictFromTaskRoom = fn;
}

/** Post-commit, best-effort room revocation — never fails the committed request. */
export function evictUserFromTaskRoom(taskId: string, userId: string): Promise<void> {
  return evictFromTaskRoom ? evictFromTaskRoom(taskId, userId) : Promise.resolve();
}

export function pushToUser(userId: string, event: string, payload: unknown): void {
  emitToUser?.(userId, event, payload);
}

export function pushToTask(taskId: string, event: string, payload: unknown): void {
  emitToTask?.(taskId, event, payload);
}

/** Broadcast to EVERY connected (authenticated) socket — e.g. club-wide-readable list updates. */
export function pushToAll(event: string, payload: unknown): void {
  emitToAll?.(event, payload);
}
