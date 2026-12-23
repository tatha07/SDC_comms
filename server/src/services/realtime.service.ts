// Realtime emit registry: services push Socket.IO events without importing the socket
// layer. index.ts wires the emitters at boot.
type EmitToUserFn = (userId: string, event: string, payload: unknown) => void;
type EmitToTaskFn = (taskId: string, event: string, payload: unknown) => void;
type EmitToAllFn = (event: string, payload: unknown) => void;

let emitToUser: EmitToUserFn | null = null;
let emitToTask: EmitToTaskFn | null = null;
let emitToAll: EmitToAllFn | null = null;

// toAll is optional so pre-existing two-argument wiring (older callers/tests) keeps
// compiling; when omitted, pushToAll is a no-op.
export function setRealtimeEmitters(toUser: EmitToUserFn, toTask: EmitToTaskFn, toAll?: EmitToAllFn): void {
  emitToUser = toUser;
  emitToTask = toTask;
  emitToAll = toAll ?? null;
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
