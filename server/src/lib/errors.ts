import { Request, Response, NextFunction, RequestHandler } from 'express';

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function httpError(status: number, message: string): HttpError {
  return new HttpError(status, message);
}

/**
 * Route handler that may be async (returning a Promise) or fully synchronous.
 * Returning a Promise here is the point of `aw` — rejections are captured below and
 * forwarded to the error middleware, so this is deliberately not a void-only
 * `RequestHandler` (which would trip no-misused-promises for every async route).
 */
export type AsyncRouteHandler = (req: Request, res: Response, next: NextFunction) => unknown;

// Wrap async handlers so rejections reach the error middleware.
export function aw(fn: AsyncRouteHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function errorMiddleware(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  // Zod validation errors
  const anyErr = err as { name?: string; issues?: Array<{ message?: string; path?: Array<string | number> }> };
  if (anyErr && anyErr.name === 'ZodError' && Array.isArray(anyErr.issues) && anyErr.issues.length > 0) {
    const issue = anyErr.issues[0];
    const where = issue.path?.length ? ` (${issue.path.join('.')})` : '';
    res.status(400).json({ error: `${issue.message ?? 'Invalid input'}${where}` });
    return;
  }
  console.error('[unhandled error]', err);
  res.status(500).json({ error: 'Internal server error' });
}
