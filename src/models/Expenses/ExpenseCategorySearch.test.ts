import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ promisifyQuery: vi.fn() }));

vi.mock('../../hooks/helper', () => ({ promisifyQuery: mocks.promisifyQuery }));
vi.mock('../../database/KnexConnections', () => ({ default: vi.fn() }));
vi.mock('../../accountingModule/services/FinancialFinalizationGuard', () => ({
     FinancialFinalizationGuard: class { assertRecordMutable = vi.fn(); assertDateOpen = vi.fn(); },
}));

import Expenses from './ExpenseService';
import { getAllExpenseCategoryQuery } from './queries';

beforeEach(() => {
     vi.clearAllMocks();
     mocks.promisifyQuery.mockResolvedValue([{ id: 1, category: 'supplier_payments' }]);
});

describe('expense category search', () => {
     it('matches underscore and hyphen category names using a bound search value', async () => {
          const expenses = new Expenses(7, 4, 3);

          await expect(expenses.searchExpenseCategories(' Supplier-Payment ')).resolves.toEqual([
               { id: 1, category: 'supplier_payments' },
          ]);

          expect(mocks.promisifyQuery).toHaveBeenCalledWith(
               3,
               "SELECT * FROM `dboexpensecategory` WHERE LOWER(REPLACE(REPLACE(category, '_', ' '), '-', ' ')) LIKE ? ORDER BY category",
               ['%supplier payment%']
          );
     });

     it('keeps the existing unfiltered category query for blank searches', async () => {
          const expenses = new Expenses(7, 4, 3);

          await expenses.searchExpenseCategories('   ');

          expect(mocks.promisifyQuery).toHaveBeenCalledWith(3, getAllExpenseCategoryQuery);
     });
});
