import { NextFunction, Request, Response } from 'express';
import { effectiveTenantId } from '../../hooks/configuration';
import { createRateLimiter } from '../../middleware/rateLimiter';

/**
 * Next may proxy many patients through one IP. Keep a generous source ceiling and a
 * process-wide ceiling for unauthenticated traffic, then isolate authenticated limits
 * by the verified tenant and patient rather than by a shared proxy address.
 */
export function createGoogleRateLimits(options: { sourceMax?: number; globalMax?: number; patientMax?: number } = {}) {
     // Express matches these routes case-insensitively and accepts a trailing slash.
     const pathKey = (req: Request) => req.path.toLowerCase().replace(/\/+$/, '');
     const source = createRateLimiter({ windowMs: 60_000, max: options.sourceMax ?? 300, pathKey });
     const global = createRateLimiter({ windowMs: 60_000, max: options.globalMax ?? 1200, key: () => 'google', pathKey });
     const perPatient = createRateLimiter({
          windowMs: 15 * 60_000, max: options.patientMax ?? 10, pathKey,
          key: req => {
               const user = (req as any).authUser;
               return `${effectiveTenantId(Number(user.tenantId))}:${Number(user.patientid)}`;
          },
     });
     const patient = (req: Request, res: Response, next: NextFunction) => {
          const user = (req as any).authUser;
          if (user?.role !== 'patient' || !Number.isSafeInteger(user.tenantId) || user.tenantId <= 0 ||
               !Number.isSafeInteger(user.patientid) || user.patientid <= 0) {
               return res.status(403).json({ status: 'error', statusCode: 403, message: 'Patient portal access only' });
          }
          return perPatient(req, res, next);
     };
     return { source, global, patient };
}
