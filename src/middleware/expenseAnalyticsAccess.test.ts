import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import type { AuthUser } from './authority';
import { createExpenseAnalyticsAccessMiddleware } from './expenseAnalyticsAccess';

const accountant: AuthUser = {
     employeeid: 25,
     email: 'accountant@example.com',
     role: 'accountant',
     branch: 4,
     tenantId: 7,
};

function requestFor(authUser?: AuthUser): Request {
     return {
          authUser,
          query: { tenantId: '999', branchid: '999' },
     } as unknown as Request;
}

function responseFor() {
     const response = {
          status: vi.fn(),
          send: vi.fn(),
     };
     response.status.mockReturnValue(response);
     return response as unknown as Response & { status: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn> };
}

describe('expense analytics access', () => {
     it('requires an authenticated employee', async () => {
          const getControls = vi.fn();
          const middleware = createExpenseAnalyticsAccessMiddleware(getControls);
          const response = responseFor();
          const next = vi.fn();

          await middleware(requestFor(), response, next);

          expect(response.status).toHaveBeenCalledWith(401);
          expect(getControls).not.toHaveBeenCalled();
          expect(next).not.toHaveBeenCalled();
     });

     it('allows an enabled accountant and binds requests to their tenant and branch', async () => {
          const getControls = vi.fn().mockResolvedValue({ accountant_analytics_enabled: 1 });
          const middleware = createExpenseAnalyticsAccessMiddleware(getControls);
          const request = requestFor(accountant);
          const response = responseFor();
          const next = vi.fn();

          await middleware(request, response, next);

          expect(getControls).toHaveBeenCalledWith(accountant.tenantId, accountant.branch);
          expect(request.query).toMatchObject({ tenantId: '7', branchid: '4' });
          expect(next).toHaveBeenCalledOnce();
     });

     it('denies accountants until an administrator enables analytics', async () => {
          const middleware = createExpenseAnalyticsAccessMiddleware(async () => ({ accountant_analytics_enabled: 0 }));
          const response = responseFor();
          const next = vi.fn();

          await middleware(requestFor(accountant), response, next);

          expect(response.status).toHaveBeenCalledWith(403);
          expect(response.send).toHaveBeenCalled();
          expect(next).not.toHaveBeenCalled();
     });

     it.each([null, 0])('denies accountants without a positive branch assignment (%s)', async (branch) => {
          const getControls = vi.fn().mockResolvedValue({ accountant_analytics_enabled: 1 });
          const middleware = createExpenseAnalyticsAccessMiddleware(getControls);
          const response = responseFor();
          const next = vi.fn();

          await middleware(requestFor({ ...accountant, branch }), response, next);

          expect(response.status).toHaveBeenCalledWith(403);
          expect(getControls).not.toHaveBeenCalled();
          expect(next).not.toHaveBeenCalled();
     });

     it('allows administrators without the accountant setting and forces the authenticated tenant', async () => {
          const getControls = vi.fn();
          const middleware = createExpenseAnalyticsAccessMiddleware(getControls);
          const request = requestFor({ ...accountant, role: 'Super Admin' });
          const response = responseFor();
          const next = vi.fn();

          await middleware(request, response, next);

          expect(request.query.tenantId).toBe('7');
          expect(request.query.branchid).toBe('999');
          expect(getControls).not.toHaveBeenCalled();
          expect(next).toHaveBeenCalledOnce();
     });

     it('rejects other roles and reports settings lookup failures', async () => {
          const deniedResponse = responseFor();
          const deniedNext = vi.fn();
          const denied = createExpenseAnalyticsAccessMiddleware(async () => undefined);
          await denied(requestFor({ ...accountant, role: 'manager' }), deniedResponse, deniedNext);
          expect(deniedResponse.status).toHaveBeenCalledWith(403);
          expect(deniedNext).not.toHaveBeenCalled();

          const failedResponse = responseFor();
          const failedNext = vi.fn();
          const failed = createExpenseAnalyticsAccessMiddleware(async () => { throw new Error('database unavailable'); });
          await failed(requestFor(accountant), failedResponse, failedNext);
          expect(failedResponse.status).toHaveBeenCalledWith(503);
          expect(failedNext).not.toHaveBeenCalled();
     });
});
