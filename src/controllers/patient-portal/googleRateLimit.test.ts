import express from 'express';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configuration } from '../../hooks/configuration';
import { configureTransport } from '../../security/transport';
import { accountingSqlDatabase } from '../../testSupport/accountingSqlDatabase';
import { ensurePortalLoginAttemptSecurity, verifyPortalPassword } from '../../models/auth/LoginAttemptSecurity';
import { createRateLimiter } from '../../middleware/rateLimiter';
import { createGoogleRateLimits } from './googleRateLimit';

const original = { ...configuration };
afterEach(() => {
     Object.assign(configuration, original);
     vi.unstubAllEnvs();
     vi.useRealTimers();
});

function invoke(middleware: any, req: any) {
     let status = 200;
     let body: any;
     const headers: Record<string, string> = {};
     let passed = false;
     const res = {
          setHeader: (name: string, value: string) => { headers[name] = value; },
          status: (value: number) => { status = value; return res; },
          json: (value: any) => { body = value; return res; },
     };
     middleware(req, res, () => { passed = true; });
     return { status, body, headers, passed };
}
const request = (patientid = 21, tenantId = 4, path = '/google/link/start') => ({
     path, ip: '192.0.2.10', socket: { remoteAddress: '192.0.2.10' },
     authUser: { role: 'patient', patientid, tenantId },
     body: { patientid: 999, tenantId: 999 },
});

describe('Google-specific rate limits', () => {
     it('allows more than ten public requests from one proxy, but enforces source and global ceilings', () => {
          const limits = createGoogleRateLimits();
          const req = request(21, 4, '/public/google/start');
          for (let i = 0; i < 300; i++) {
               expect(invoke(limits.source, req).passed).toBe(true);
               expect(invoke(limits.global, req).passed).toBe(true);
          }
          const denied = invoke(limits.source, req);
          expect(denied).toMatchObject({ status: 429, body: { code: 'RATE_LIMITED' } });
          expect(Number(denied.headers['Retry-After'])).toBeGreaterThan(0);

          const bounded = createGoogleRateLimits({ sourceMax: 10, globalMax: 2 });
          for (const ip of ['192.0.2.1', '192.0.2.2']) {
               expect(invoke(bounded.source, { ...req, ip }).passed).toBe(true);
               expect(invoke(bounded.global, { ...req, ip }).passed).toBe(true);
          }
          expect(invoke(bounded.global, { ...req, ip: '192.0.2.3' }).status).toBe(429);
     });

     it('isolates authenticated patients and tenants sharing the same proxy, including single-tenant aliases', () => {
          configuration.isMultiTenant = true;
          const limits = createGoogleRateLimits();
          for (let patient = 1; patient <= 20; patient++) {
               const req = request(patient);
               expect(invoke(limits.source, req).passed).toBe(true);
               expect(invoke(limits.global, req).passed).toBe(true);
               expect(invoke(limits.patient, req).passed).toBe(true);
          }
          for (let i = 0; i < 9; i++) expect(invoke(limits.patient, request(1)).passed).toBe(true);
          expect(invoke(limits.patient, request(1)).status).toBe(429);
          expect(invoke(limits.patient, request(2)).passed).toBe(true);
          expect(invoke(limits.patient, request(1, 5)).passed).toBe(true);
          expect(invoke(limits.patient, { ...request(), authUser: { role: 'staff', tenantId: 4, patientid: 21 } }).status).toBe(403);
          expect(invoke(limits.patient, { ...request(), authUser: null }).status).toBe(403);

          configuration.isMultiTenant = false;
          configuration.defaultTenantId = 3;
          const single = createGoogleRateLimits({ patientMax: 1 });
          expect(invoke(single.patient, request(21, 4)).passed).toBe(true);
          expect(invoke(single.patient, request(21, 5)).status).toBe(429);
     });

     it('resets the source and per-patient windows independently', () => {
          vi.useFakeTimers();
          const limits = createGoogleRateLimits({ sourceMax: 1, patientMax: 1 });
          const req = request();
          expect(invoke(limits.source, req).passed).toBe(true);
          expect(invoke(limits.patient, req).passed).toBe(true);
          expect(invoke(limits.source, req).status).toBe(429);
          expect(invoke(limits.patient, req).status).toBe(429);
          vi.advanceTimersByTime(60_001);
          expect(invoke(limits.source, req).passed).toBe(true);
          expect(invoke(limits.patient, req).status).toBe(429);
          vi.advanceTimersByTime(14 * 60_000);
          expect(invoke(limits.patient, req).passed).toBe(true);
     });

     it('shares each bucket across case and trailing-slash variants of a route', () => {
          const limits = createGoogleRateLimits({ sourceMax: 1, globalMax: 1, patientMax: 1 });
          const normal = request(21, 4, '/api/v1/patient-portal/google/link/start');
          const variant = request(21, 4, '/API/V1/PATIENT-PORTAL/GOOGLE/LINK/START/');
          for (const limiter of [limits.source, limits.global, limits.patient]) {
               expect(invoke(limiter, normal).passed).toBe(true);
               expect(invoke(limiter, variant).status).toBe(429);
          }
     });

     it('leaves the existing default limiter behavior unchanged for other endpoints', () => {
          const limiter = createRateLimiter({ windowMs: 60_000, max: 1 });
          expect(invoke(limiter, request(21, 4, '/other')).passed).toBe(true);
          expect(invoke(limiter, request(21, 4, '/OTHER/')).passed).toBe(true);
          expect(invoke(limiter, request(21, 4, '/other')).status).toBe(429);
     });

     it('does not trust forged forwarded IPs from an untrusted peer', async () => {
          vi.stubEnv('HTTPS_REQUIRED', 'false');
          vi.stubEnv('PLS_ENCRYPTION_REQUIRED', 'false');
          vi.stubEnv('HTTPS_TRUSTED_PROXIES', '192.0.2.99');
          const app = express();
          configureTransport(app);
          const limits = createGoogleRateLimits({ sourceMax: 2 });
          app.post('/google', limits.source, (_req, res) => res.sendStatus(204));
          const server = app.listen(0, '127.0.0.1');
          await once(server, 'listening');
          try {
               const url = `http://127.0.0.1:${(server.address() as any).port}/google`;
               for (let i = 1; i <= 3; i++) {
                    const res = await fetch(url, { method: 'POST', headers: { 'X-Forwarded-For': `198.51.100.${i}` } });
                    expect(res.status).toBe(i < 3 ? 204 : 429);
               }
          } finally {
               await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
          }
     });

     it('keeps the persistent patient password cooldown across link and unlink attempts', async () => {
          const first = accountingSqlDatabase();
          const second = accountingSqlDatabase();
          try {
               await ensurePortalLoginAttemptSecurity(first.db);
               await ensurePortalLoginAttemptSecurity(second.db);
               const attempt = (db: typeof first.db, id: number, passwordMatches: boolean) =>
                    db.transaction(trx => verifyPortalPassword(trx, 'patient', id, async () => passwordMatches, 1_000_000));
               // Link and unlink both call authenticate(), which uses this same patient counter.
               for (let i = 0; i < 4; i++) expect(await attempt(first.db, 21, false)).toEqual({ matched: false, retryAfter: undefined });
               expect(await attempt(first.db, 21, false)).toMatchObject({ matched: false, retryAfter: 60 });
               expect(await attempt(first.db, 21, true)).toMatchObject({ matched: false, retryAfter: 60 });
               expect(await attempt(first.db, 22, true)).toMatchObject({ matched: true });
               expect(await attempt(second.db, 21, true)).toMatchObject({ matched: true });
          } finally { await first.db.destroy(); await second.db.destroy(); }
     });
});
