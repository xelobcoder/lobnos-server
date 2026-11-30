import type { NextFunction, Request, Response } from 'express';
import { customError } from '../hooks/helper';
import { ExpenseWorkflowService } from '../models/Expenses/ExpenseWorkflowService';
import { getAuthUser } from './authority';
import { roleAllowed } from './roles';

type ExpenseAnalyticsControls = {
     accountant_analytics_enabled?: boolean | number | string | null;
} | null | undefined;

type ControlsLookup = (tenantId: number, branchid: number | null) => Promise<ExpenseAnalyticsControls>;

const isEnabled = (value: boolean | number | string | null | undefined) =>
     value === true || value === 1 || value === '1';

export function createExpenseAnalyticsAccessMiddleware(
     getControls: ControlsLookup = (tenantId, branchid) => new ExpenseWorkflowService(tenantId).controls(branchid)
) {
     return async (request: Request, response: Response, next: NextFunction): Promise<void> => {
          const actor = getAuthUser(request);
          if (!actor) {
               customError('Authentication required', 401, response);
               return;
          }

          request.query.tenantId = String(actor.tenantId);
          if (roleAllowed(actor.role, ['admin', 'super-admin'])) {
               next();
               return;
          }

          if (!roleAllowed(actor.role, ['accountant'])) {
               customError('Expense analytics access is restricted to administrators and accountants', 403, response);
               return;
          }

          if (actor.branch === null || !Number.isSafeInteger(actor.branch) || actor.branch <= 0) {
               customError('A valid branch assignment is required for accountant expense analytics', 403, response);
               return;
          }

          try {
               const settings = await getControls(actor.tenantId, actor.branch);
               if (!isEnabled(settings?.accountant_analytics_enabled)) {
                    customError('An administrator must enable accountant expense analytics in Expense Controls', 403, response);
                    return;
               }

               request.query.branchid = String(actor.branch);
               next();
          } catch (error) {
               console.error('[ExpenseAnalyticsAccess]', error);
               customError('Unable to verify expense analytics access', 503, response);
          }
     };
}

export const requireExpenseAnalyticsAccess = createExpenseAnalyticsAccessMiddleware();
