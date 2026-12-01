import { beforeEach, describe, expect, it, vi } from 'vitest';

const { assertRecordMutable } = vi.hoisted(() => ({ assertRecordMutable: vi.fn() }));
vi.mock('../../database/KnexConnections', () => ({ default: vi.fn() }));
vi.mock('./payrollReversalTablesInit', () => ({ ensurePayrollReversalTables: vi.fn() }));
vi.mock('../../accountingModule/services/FinancialFinalizationGuard', () => ({
     FinancialFinalizationGuard: class {
          assertRecordMutable = assertRecordMutable;
     },
}));

import KnexConnection from '../../database/KnexConnections';
import { PayrollReversalService } from './PayrollReversalService';

describe('PayrollReversalService', () => {
     beforeEach(() => {
          vi.clearAllMocks();
     });

     it('refuses to reverse a payroll period already included in a finalized close', async () => {
          const periodQuery = {
               where: vi.fn().mockReturnThis(),
               forUpdate: vi.fn().mockReturnThis(),
               first: vi.fn().mockResolvedValue({ id: 21, status: 'paid' }),
          };
          const errorQuery = { insert: vi.fn().mockResolvedValue([1]) };
          const trx = vi.fn((table: string) => table === 'payroll_periods' ? periodQuery : errorQuery);
          const connection = Object.assign(
               vi.fn((table: string) => table === 'payroll_periods' ? periodQuery : errorQuery),
               {
                    transaction: vi.fn(async (callback: (trx: any) => Promise<unknown>) => callback(trx)),
                    fn: { now: vi.fn(() => new Date()) },
               },
          );
          vi.mocked(KnexConnection).mockResolvedValue(connection as any);
          assertRecordMutable.mockRejectedValueOnce(new Error(
               'Transaction failed: UPDATE expensesrecord SET approved = 2 WHERE id = 298 - FINANCIAL_RECORD_FINALIZED',
          ));

          await expect(new PayrollReversalService(1).reversePayrollPeriod({
               payroll_period_id: 21,
               reversed_by: 7,
               branchid: 3,
               reason: 'Period closed',
          })).rejects.toMatchObject({
               name: 'AccountingError',
               code: 'FINANCIAL_RECORD_FINALIZED',
               statusCode: 409,
               message: 'This payroll period cannot be reversed because one or more linked financial records are in a finalized close. Finalized financial records are immutable.',
          });

          expect(assertRecordMutable).toHaveBeenCalledWith('payroll_periods', 21);
          expect(errorQuery.insert).toHaveBeenCalledWith(expect.objectContaining({
               error_type: 'PAYROLL_REVERSAL_FAILED',
               error_message: 'This payroll period cannot be reversed because one or more linked financial records are in a finalized close. Finalized financial records are immutable.',
          }));
     });
});
