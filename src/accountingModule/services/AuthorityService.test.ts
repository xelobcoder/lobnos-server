import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ role: 'admin', delegations: [] as any[] }));

vi.mock('../../database/KnexConnections', () => ({
     default: vi.fn(async () => (table: string) => {
          if (table !== 'authority_delegations') throw new Error(`Unexpected table ${table}`);
          const builder: any = {
               where: () => builder,
               andWhere: () => builder,
               orderBy: () => builder,
               limit: async (count: number) => mocks.delegations.slice(0, count),
          };
          return builder;
     }),
}));

vi.mock('../../models/settings/users/RolesRepository', () => ({
     default: class RolesRepository {
          async getRoleById() { return { role: mocks.role }; }
     },
}));

import { AuthorityService } from './AuthorityService';

const grant = (overrides: Record<string, unknown> = {}) => ({
     id: 7,
     employeeid: 3,
     permission: 'expense.approve',
     min_amount: 0,
     max_amount: 2000,
     branchid: 4,
     is_active: true,
     expires_at: null,
     ...overrides,
});

describe('AuthorityService explicit delegation precedence', () => {
     it('allows a partial payment within a delegated band below the outstanding balance', async () => {
          mocks.role = 'accountant';
          mocks.delegations = [grant({ permission: 'expense.pay', min_amount: 100, max_amount: 200 })];
          const service = new AuthorityService(3);
          vi.spyOn(service, 'listForEmployee').mockResolvedValue(mocks.delegations);
          await expect(service.canPayUpTo(4, 500, 4)).resolves.toMatchObject({ allowed: true, delegationId: 7 });
          await expect(service.canPayUpTo(4, 50, 4)).resolves.toMatchObject({ allowed: false });
     });
     it('requires an actual amount when checking an amount-bounded delegation', async () => {
          mocks.delegations = [grant({ permission: 'expense.approve', min_amount: null, max_amount: 500 })];
          await expect(new AuthorityService(3).can(4, 'expense.approve', null, 4)).resolves.toMatchObject({ allowed: false, reason: 'A valid amount is required for this authority check' });
     });
     it('rejects a payment delegation without an explicit branch scope', async () => {
          await expect(new AuthorityService(3).grant({
               employeeid: 4,
               permission: 'expense.pay',
               branchid: null,
               grantedBy: 3,
          })).rejects.toThrow('requires an explicit branch');
     });

     it('requires expense reversal delegations to be branch scoped and enforces the granted branch', async () => {
          await expect(new AuthorityService(3).grant({
               employeeid: 4,
               permission: 'expense.reverse',
               branchid: null,
               grantedBy: 3,
          })).rejects.toThrow('requires an explicit branch');
          mocks.role = 'accountant';
          mocks.delegations = [grant({ permission: 'expense.reverse', branchid: 4 })];
          await expect(new AuthorityService(3).can(4, 'expense.reverse', 25, 4)).resolves.toMatchObject({ allowed: true, source: 'delegation' });
          await expect(new AuthorityService(3).can(4, 'expense.reverse', 25, 8)).resolves.toMatchObject({ allowed: false, reason: expect.stringContaining('does not cover branch 8') });
     });

     it('preserves the administrator role for reversals while requiring the operation itself to supply a branch', async () => {
          mocks.role = 'admin';
          mocks.delegations = [];
          await expect(new AuthorityService(3).can(3, 'expense.reverse', 25, 4)).resolves.toMatchObject({ allowed: true, source: 'role' });
     });

     it('identifies an existing branchless payment delegation as the authorization problem', async () => {
          mocks.role = 'accountant';
          mocks.delegations = [grant({ permission: 'expense.pay', branchid: null })];

          await expect(new AuthorityService(3).can(4, 'expense.pay', 200, 8)).resolves.toMatchObject({
               allowed: false,
               reason: expect.stringContaining('has no branch assigned'),
               delegationId: 7,
          });
     });

     it('enforces an explicit Admin approval ceiling before role fallback', async () => {
          mocks.role = 'admin';
          mocks.delegations = [grant()];

          const decision = await new AuthorityService(3).can(3, 'expense.approve', 5550, 4);

          expect(decision.allowed).toBe(false);
          expect(decision.reason).toContain('capped at 2000.00');
          expect(decision.delegationId).toBe(7);
     });

     it.each(['super-admin', 'super_admin', 'superadmin', 'super admin'])('allows super-admin %s to bypass delegated scope and amount limits', async role => {
          mocks.role = role;
          mocks.delegations = [grant({ max_amount: 1, branchid: null }), grant({ id: 8 })];

          await expect(new AuthorityService(3).can(3, 'expense.pay', 999999, null)).resolves.toMatchObject({
               allowed: true,
               source: 'role',
          });
     });

     it('allows Admin role fallback when no explicit approval grant exists', async () => {
          mocks.role = 'admin';
          mocks.delegations = [];

          await expect(new AuthorityService(3).can(3, 'expense.approve', 5550, 4)).resolves.toMatchObject({ allowed: true, source: 'role' });
     });

     it('fails closed when duplicate active grants exist', async () => {
          mocks.role = 'manager';
          mocks.delegations = [grant({ id: 8 }), grant({ id: 7 })];

          await expect(new AuthorityService(3).can(3, 'expense.approve', 100, 4)).resolves.toMatchObject({
               allowed: false,
               reason: expect.stringContaining('Duplicate active authority grants'),
          });
     });

     it('fails closed when a stored monetary limit is malformed', async () => {
          mocks.role = 'manager';
          mocks.delegations = [grant({ max_amount: 'invalid' })];

          await expect(new AuthorityService(3).can(3, 'expense.approve', 100, 4)).resolves.toMatchObject({
               allowed: false,
               reason: expect.stringContaining('invalid monetary limits'),
          });
     });
});
