import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../database/KnexConnections', () => ({ default: vi.fn() }));

import KnexConnection from '../../database/KnexConnections';
import { ExpenseAnalyticsQueries } from './ExpenseAnalyticsQueries';

describe('ExpenseAnalyticsQueries.getExpenseCategoryItemComparison', () => {
     const categoryRows = [{ category_name: 'Supplies', currency: 'GHS', current_paid: '120.00', previous_paid: '80.00' }];
     const itemRows = [{ category_name: 'Supplies', currency: 'GHS', item_name: 'Gloves', current_paid: '120.00', previous_paid: '80.00' }];
     const raw = vi.fn();

     beforeEach(() => {
          raw.mockReset()
               .mockResolvedValueOnce([categoryRows, []])
               .mockResolvedValueOnce([[{ total: 102 }], []])
               .mockResolvedValueOnce([itemRows, []]);
          vi.mocked(KnexConnection).mockResolvedValue({ raw } as unknown as Awaited<ReturnType<typeof KnexConnection>>);
     });

     it('returns paid category and item comparisons for the selected periods and branch', async () => {
          const result = await new ExpenseAnalyticsQueries(7, 4).getExpenseCategoryItemComparison(
               '2026-10-01',
               '2026-10-31',
               '2026-09-01',
               '2026-09-30',
               4
          );

          expect(result).toEqual({
               categories: categoryRows,
               items: itemRows,
               itemPagination: { totalItems: 102, page: 1, pageSize: 100, totalPages: 2 },
          });
          expect(raw).toHaveBeenCalledTimes(3);

          const periods = ['2026-10-01', '2026-10-31', '2026-09-01', '2026-09-30'];
          const [categorySql, categoryBindings] = raw.mock.calls[0];
          expect(categorySql).toContain("ep.status = 'Paid'");
          expect(categorySql).toContain('COALESCE(ep.is_reversed, 0) = 0');
          expect(categorySql).toContain('AND er.branchid = ?');
          expect(categorySql).toContain('ep.payment_date >= ? AND ep.payment_date < DATE_ADD(?, INTERVAL 1 DAY)');
          expect(categorySql).toContain('UPPER(COALESCE(NULLIF(TRIM(ep.currency), \'\'), \'GHS\')) AS currency');
          expect(categorySql).not.toContain('DATE(ep.payment_date)');
          expect(categoryBindings).toEqual([...periods, ...periods, ...periods, 4]);
          expect(categorySql).toContain('GROUP BY er.category, ec.category, UPPER');

          const [countSql, countBindings] = raw.mock.calls[1];
          expect(countSql).toContain('SELECT COUNT(*) AS total FROM');
          expect(countSql).toContain('AND er.branchid = ?');
          expect(countBindings).toEqual([...periods, 4]);

          const [itemSql, itemBindings] = raw.mock.calls[2];
          expect(itemSql).toContain('AS item_name');
          expect(itemSql).toContain('GROUP BY er.category, ec.category, COALESCE(NULLIF(TRIM(er.name)');
          expect(itemSql).toContain('LIMIT ? OFFSET ?');
          expect(itemBindings).toEqual([...periods, ...periods, ...periods, 4, 100, 0]);
     });

     it('rejects invalid item page numbers before querying', async () => {
          await expect(new ExpenseAnalyticsQueries(7).getExpenseCategoryItemComparison(
               '2026-10-01', '2026-10-31', '2026-09-01', '2026-09-30', undefined, 0
          )).rejects.toThrow('Invalid expense item page');
          expect(raw).not.toHaveBeenCalled();
     });

     it('uses the requested page offset while preserving the total item count', async () => {
          raw.mockReset()
               .mockResolvedValueOnce([categoryRows, []])
               .mockResolvedValueOnce([[{ total: 102 }], []])
               .mockResolvedValueOnce([[itemRows[0]], []]);

          const result = await new ExpenseAnalyticsQueries(7).getExpenseCategoryItemComparison(
               '2026-10-01', '2026-10-31', '2026-09-01', '2026-09-30', undefined, 2
          );

          expect(result.itemPagination).toEqual({ totalItems: 102, page: 2, pageSize: 100, totalPages: 2 });
          expect(raw.mock.calls[2][1].slice(-2)).toEqual([100, 100]);
     });

     it('scopes both merchant payment count and result queries to the requested branch', async () => {
          raw.mockReset()
               .mockResolvedValueOnce([[{ total: '1' }], []])
               .mockResolvedValueOnce([[{ payment_id: 8 }], []]);

          const result = await new ExpenseAnalyticsQueries(7, 4).getPaymentsByMerchant(12, 2, 25, 4);

          expect(result).toMatchObject({ total: 1, page: 2, pageSize: 25 });
          expect(raw).toHaveBeenCalledTimes(2);
          expect(raw.mock.calls[0][0]).toContain('AND er.branchid = ?');
          expect(raw.mock.calls[1][0]).toContain('AND er.branchid = ?');
          expect(raw.mock.calls[0][1]).toEqual([12, 4]);
          expect(raw.mock.calls[1][1]).toEqual([12, 4, 25, 25]);
     });
});

describe('ExpenseAnalyticsQueries.getTopExpenseCategories', () => {
     const raw = vi.fn();

     beforeEach(() => {
          raw.mockReset().mockResolvedValue([[], []]);
          vi.mocked(KnexConnection).mockResolvedValue({ raw } as unknown as Awaited<ReturnType<typeof KnexConnection>>);
     });

     it('filters category names in SQL with bound branch, date, and search values', async () => {
          await new ExpenseAnalyticsQueries(7).getTopExpenseCategories(
               '2026-01-01',
               '2026-12-31',
               4,
               '  Supplies '
          );

          const [sql, bindings] = raw.mock.calls[0];
          expect(sql).toContain('AND er.branchid = ?');
          expect(sql).toContain("LOWER(REPLACE(REPLACE(COALESCE(ec.category, 'Uncategorized'), '_', ' '), '-', ' ')) LIKE ?");
          expect(sql).not.toContain('supplies');
          expect(bindings).toEqual(['2026-01-01', '2026-12-31', 4, '%supplies%']);
     });

     it('does not add a category predicate for a blank search', async () => {
          await new ExpenseAnalyticsQueries(7).getTopExpenseCategories(
               '2026-01-01',
               '2026-12-31',
               undefined,
               '   '
          );

          const [sql, bindings] = raw.mock.calls[0];
          expect(sql).not.toContain("LOWER(REPLACE(REPLACE(COALESCE(ec.category, 'Uncategorized'), '_', ' '), '-', ' ')) LIKE ?");
          expect(bindings).toEqual(['2026-01-01', '2026-12-31']);
     });
});
