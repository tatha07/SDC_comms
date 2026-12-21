// Realtime emit registry: services push Socket.IO events without importing the socket
// layer. index.ts wires the emitters at boot.
type EmitToUserFn = (userId: string, event: string, payload: unknown) => void;
type EmitToTaskFn = (taskId: string, event: string, payload: unknown) => void;

let emitToUser: EmitToUserFn | null = null;
let emitToTask: EmitToTaskFn | null = null;

export function setRealtimeEmitters(toUser: EmitToUserFn, toTask: EmitToTaskFn): void {
  emitToUser = toUser;
  emitToTask = toTask;
}

export function pushToUser(userId: string, event: string, payload: unknown): void {
  emitToUser?.(userId, event, payload);
}

export function pushToTask(taskId: string, event: string, payload: unknown): void {
  emitToTask?.(taskId, event, payload);
}
