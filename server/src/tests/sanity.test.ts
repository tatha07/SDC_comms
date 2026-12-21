import { describe, it, expect } from 'vitest';
import { app, request } from './helpers';

describe('harness sanity', () => {
  it('GET /api/health responds ok', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, name: 'SDC Workspace API' });
  });
});
