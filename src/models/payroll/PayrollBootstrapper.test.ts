import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accountingSqlDatabase } from '../../testSupport/accountingSqlDatabase';
import { ensurePayrollMobileMoneyNetwork } from './PayrollBootstrapper';

let db: any;

beforeEach(() => {
     ({ db } = accountingSqlDatabase());
});

afterEach(async () => {
     await db.destroy();
});

describe('payroll payout schema bootstrap', () => {
     it('adds the mobile money network field to existing compensation tables idempotently', async () => {
          await db.schema.createTable('payroll_employee_compensation', (table: any) => {
               table.increments('id').primary();
               table.string('mobile_money_number');
          });

          await ensurePayrollMobileMoneyNetwork(db);
          await ensurePayrollMobileMoneyNetwork(db);

          expect(await db.schema.hasColumn('payroll_employee_compensation', 'mobile_money_network')).toBe(true);
     });

     it('does not require a compensation table before payroll bootstrap', async () => {
          await expect(ensurePayrollMobileMoneyNetwork(db)).resolves.toBeUndefined();
     });
});
