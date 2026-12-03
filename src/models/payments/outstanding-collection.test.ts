import { afterEach, describe, expect, it, vi } from 'vitest';
import { request, response, type Request, type Response } from 'express';
import { accountingSqlDatabase } from '../../testSupport/accountingSqlDatabase';

const { knexMock } = vi.hoisted(() => ({ knexMock: vi.fn() }));
vi.mock('../../database/KnexConnections', () => ({ default: knexMock }));

import MultiPayment from './multi-payment';
import { withBillingClosure } from '../billing/BillingFinancialGuard';
import { listOutstandingBillsHandler } from '../../controllers/printables/MultiPaymentHamdler';

const databases: ReturnType<typeof accountingSqlDatabase>[] = [];
afterEach(async () => {
     await Promise.all(databases.splice(0).map(f => f.db.destroy()));
     vi.clearAllMocks();
});

function fixture() {
     const f = accountingSqlDatabase();
     databases.push(f);
     f.native.function('CURDATE', () => '2026-12-03');
     f.native.function('DATEDIFF', (end: string, start: string) => Math.round((Date.parse(end) - Date.parse(start)) / 86400000));
     f.native.function('CONCAT_WS', { varargs: true }, (separator: string, ...parts: unknown[]) => parts.filter(part => part != null).join(separator));
     f.native.exec(`
          CREATE TABLE billing(billingid INTEGER PRIMARY KEY, patientid INTEGER, branchid INTEGER, billedon TEXT,
               payable REAL, paid REAL, outstanding REAL, record_validated_and_signed_off INTEGER);
          CREATE TABLE new_patients(patientid INTEGER PRIMARY KEY, firstname TEXT, middlename TEXT, lastname TEXT,
               fullpatientid TEXT, mobile_number TEXT);
          CREATE TABLE financial_record_locks(source_table TEXT, source_ref TEXT, closure_id INTEGER, locked_at TEXT);
          CREATE TABLE financial_day_closures(id INTEGER, branchid INTEGER, financial_date TEXT, status TEXT, finalized_at TEXT, owner_employeeid INTEGER);
          CREATE TABLE financial_historical_locks(id INTEGER, branchid INTEGER, start_date TEXT, end_date TEXT, created_at TEXT, created_by INTEGER);
          INSERT INTO new_patients VALUES (1,'Test',NULL,'Patient','PT1','123');
          INSERT INTO billing VALUES
               (1,1,2,'2026-12-01 10:00:00',12,1,11,0),
               (2,1,2,'2024-12-31 10:00:00',22,2,20,0),
               (3,1,3,'2024-12-31 10:00:00',36,3,33,0),
               (4,1,2,'2026-12-01 11:00:00',44,4,40,1),
               (5,1,2,'2026-11-30 10:00:00',55,5,50,0),
               (6,1,2,'2026-12-02 10:00:00',66,6,60,0),
               (7,1,2,'2026-12-03 10:00:00',84,7,77,NULL),
               (8,1,2,'2026-12-03 11:00:00',96,8,88,0),
               (9,1,2,'2026-12-03 12:00:00',0,0,0,0);
          INSERT INTO financial_historical_locks(id,branchid,start_date,end_date) VALUES (1,2,'2024-01-01','2024-12-31');
          INSERT INTO financial_day_closures(id,branchid,financial_date,status) VALUES
               (1,2,'2026-11-30','finalized'),(2,2,'2026-12-03','draft'),(3,3,'2026-12-01','finalized');
          INSERT INTO financial_record_locks(source_table,source_ref) VALUES ('billing','6'),('dboservices','8');
     `);
     knexMock.mockResolvedValue(f.db);
     return f;
}

describe('cash collection outstanding directory', () => {
     it('excludes each closure type before calculating totals and paginating', async () => {
          const f = fixture();
          const service = new MultiPayment(1);
          const first = await service.listOutstandingBills({ collectibleOnly: true, count: 2, page: 1 });
          const second = await service.listOutstandingBills({ collectibleOnly: true, count: 2, page: 2 });
          expect(first.records.map((row: any) => row.billingid)).toEqual([3, 1]);
          expect(second.records.map((row: any) => row.billingid)).toEqual([7, 8]);
          expect(first.summary).toEqual({ bills: 4, patients: 1, totalOutstanding: 209, totalPaid: 19 });
          expect(second.summary).toEqual(first.summary);

          const bills = await f.db('billing').where('outstanding', '>', 0);
          const statuses = await withBillingClosure(f.db, bills);
          expect(statuses.filter(bill => bill.closed_status === 'OPEN').map(bill => bill.billingid).sort())
               .toEqual([1, 3, 7, 8]);
          expect((await service.listOutstandingBills({ count: 25 })).summary.bills).toBe(8);
     });

     it('applies date and search filters to both the rows and summary', async () => {
          fixture();
          const result = await new MultiPayment(1).listOutstandingBills({
               collectibleOnly: true, startDate: '2026-12-03', endDate: '2026-12-03', search: 'PT1', count: 25,
          });
          expect(result.records.map((row: any) => row.billingid)).toEqual([7, 8]);
          expect(result.summary).toEqual({ bills: 2, patients: 1, totalOutstanding: 165, totalPaid: 15 });
     });

     it('fails rather than presenting an incomplete closure check as an empty or open list', async () => {
          const f = fixture();
          f.native.exec('DROP TABLE financial_historical_locks');
          await expect(new MultiPayment(1).listOutstandingBills({ collectibleOnly: true })).rejects.toThrow();
     });

     it('honors and validates the collectible-only API option', async () => {
          fixture();
          const req: Request = Object.create(request);
          const res: Response = Object.create(response);
          const status = vi.fn().mockReturnThis(), json = vi.fn().mockReturnThis();
          res.status = status;
          res.json = json;
          Object.defineProperty(req, 'query', { configurable: true, value: { tenantId: '1', collectibleOnly: 'true' } });
          await listOutstandingBillsHandler(req, res);
          expect(status).toHaveBeenCalledWith(200);
          expect(json.mock.calls[0][0].data.summary.bills).toBe(4);
          status.mockClear();
          Object.defineProperty(req, 'query', { configurable: true, value: { tenantId: '1', collectibleOnly: 'yes' } });
          await listOutstandingBillsHandler(req, res);
          expect(status).toHaveBeenCalledWith(400);
     });
});
