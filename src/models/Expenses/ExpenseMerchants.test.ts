import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
     connectionFactory: vi.fn(),
     connection: vi.fn(),
     query: {
          leftJoin: vi.fn(),
          select: vi.fn(),
          whereRaw: vi.fn(),
          orderBy: vi.fn(),
          limit: vi.fn(),
          offset: vi.fn(),
     },
}));

vi.mock('../../database/KnexConnections', () => ({ default: mocks.connectionFactory }));

import ExpenseMerchants from './expenseMerchants';

beforeEach(() => {
     vi.clearAllMocks();
     mocks.connectionFactory.mockResolvedValue(mocks.connection);
     mocks.connection.mockReturnValue(mocks.query);
     mocks.query.leftJoin.mockReturnThis();
     mocks.query.select.mockReturnThis();
     mocks.query.whereRaw.mockReturnThis();
     mocks.query.orderBy.mockReturnThis();
     mocks.query.limit.mockReturnThis();
     mocks.query.offset.mockResolvedValue([{ id: 1, name: 'Grocery Supplier' }]);
});

describe('expense merchant search', () => {
     it('uses bound search and requested pagination', async () => {
          const merchants = new ExpenseMerchants(3);

          await expect(merchants.findAll(25, 2, '  Grocery ')).resolves.toEqual([
               { id: 1, name: 'Grocery Supplier' },
          ]);

          expect(mocks.connectionFactory).toHaveBeenCalledWith(3);
          expect(mocks.query.whereRaw).toHaveBeenCalledWith(
               'LOWER(expense_merchants.name) LIKE ?',
               ['%grocery%']
          );
          expect(mocks.query.limit).toHaveBeenCalledWith(25);
          expect(mocks.query.offset).toHaveBeenCalledWith(25);
     });

     it('keeps the existing unfiltered query when no search is provided', async () => {
          const merchants = new ExpenseMerchants(3);

          await merchants.findAll();

          expect(mocks.query.whereRaw).not.toHaveBeenCalled();
          expect(mocks.query.limit).toHaveBeenCalledWith(10);
          expect(mocks.query.offset).toHaveBeenCalledWith(0);
     });
});
