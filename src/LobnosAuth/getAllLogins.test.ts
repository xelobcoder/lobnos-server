import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
     paginationQuery: vi.fn(),
     formatLoginUsername: vi.fn(),
}));

vi.mock('../hooks/helper', () => ({
     customError: vi.fn(),
     responseError: vi.fn(),
     paginationQuery: mocks.paginationQuery,
     promisifyQuery: vi.fn(),
}));
vi.mock('../LobnosAuth/user', () => ({ default: class User {} }));
vi.mock('../models/operations/types', () => ({ OperationsFailures: {} }));
vi.mock('../hooks/logger', () => ({ default: { error: vi.fn() } }));
vi.mock('../models/settings/users/RolesRepository', () => ({ default: class RolesRepository {} }));
vi.mock('../models/settings/users/RolesAuditRepository', () => ({ default: class RolesAuditRepository {} }));
vi.mock('../database/TiifuWorkingClass', () => ({ TiifuWorkingClass: class TiifuWorkingClass {} }));
vi.mock('../database/KnexConnections', () => ({ default: vi.fn() }));
vi.mock('../models/application/notifications/services/NotificationDispatcher', () => ({
     NotificationDispatcher: { dispatch: vi.fn() },
}));
vi.mock('../models/auth/TenantLoginUsername', () => ({
     formatTenantLoginUsername: mocks.formatLoginUsername,
}));
vi.mock('../middleware/authority', () => ({ getAuthUser: vi.fn() }));

import { getAllLogins } from './createAccount';

describe('staff directory filters', () => {
     beforeEach(() => {
          vi.clearAllMocks();
          mocks.paginationQuery.mockResolvedValue([{ employeeid: 42, mobile: '0201234567' }]);
          mocks.formatLoginUsername.mockResolvedValue('PLS123S42');
     });

     it('filters by name, email, role, and mobile using bound values and a safe sort direction', async () => {
          const result = await getAllLogins(7, {
               name: 'Ama',
               email: 'example.test',
               role: 'scient',
               contact: '0201',
               sortby: 'DESC; DROP TABLE roles' as any,
               page: 2,
               count: 10,
          });

          const [pagination, query, values, tenantId] = mocks.paginationQuery.mock.calls[0];
          expect(query).toContain('rl.mobile');
          expect(query).toContain('rl.role LIKE ?');
          expect(query).toContain('ORDER BY rl.employeeid DESC LIMIT ? OFFSET ?');
          expect(query).not.toContain('DROP TABLE');
          expect(pagination).toEqual({ count: 10, page: 2 });
          expect(values).toEqual(['%Ama%', '%example.test%', '%scient%', '%0201%']);
          expect(tenantId).toBe(7);
          expect(result[0]).toMatchObject({ mobile: '0201234567', loginUsername: 'PLS123S42' });
     });
});
