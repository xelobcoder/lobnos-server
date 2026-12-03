import KnexConnection from '../../database/KnexConnections';
import { isSuperAdminRole, roleAllowed } from '../../middleware/roles';
import RolesRepository from '../../models/settings/users/RolesRepository';
import {
     AuthorityDecision,
     AuthorityDelegation,
     AuthorityPermission,
     GrantDelegationInput,
     IAuthorityService,
} from '../interfaces/IAuthorityService';

const OWNER_ROLES = ['admin', 'super_admin', 'super-admin'];
const AMOUNT_BOUND_PERMISSIONS: AuthorityPermission[] = ['expense.approve', 'expense.pay', 'purchase_order.pay'];
export const EXPLICIT_BRANCH_SCOPED_PERMISSIONS: AuthorityPermission[] = [
     'expense.pay',
     'expense.reverse',
     'expense.override_approval',
     'expense.override_sod',
     'accounting.daily_close.submit',
     'accounting.daily_close.manager_approve',
     'accounting.daily_close.finalize',
     'accounting.daily_close.view_audit',
     'accounting.financial_correction.execute',
];

export const ACCOUNTING_ROLES = ['admin', 'super_admin', 'super-admin', 'accountant'];

/** Roles that may hand out authority. Deliberately excludes accountant. */
export const OWNER_ONLY_ROLES = ['admin', 'super_admin', 'super-admin'];

export class AuthorityService implements IAuthorityService {
     constructor(private tenantId: number) { }

     private async connection() {
          return KnexConnection(this.tenantId);
     }

     async can(employeeid: number, permission: AuthorityPermission, amount?: number | null, branchid?: number | null): Promise<AuthorityDecision> {
          if (!employeeid) {
               return { allowed: false, reason: 'No employee identified on the request', delegationId: null, source: 'denied' };
          }

          const role = await resolveRole(this.tenantId, employeeid);
          if (isSuperAdminRole(role)) {
               return { allowed: true, reason: 'Granted by role', delegationId: null, source: 'role' };
          }

          const db = await this.connection();
          const delegations = await db('authority_delegations')
               .where({ employeeid, permission, is_active: true })
               .andWhere((builder: any) => builder.whereNull('expires_at').orWhere('expires_at', '>=', new Date()))
               .orderBy('id', 'desc')
               .limit(2);

          if (delegations.length > 1) {
               return { allowed: false, reason: 'Duplicate active authority grants require administrator correction', delegationId: null, source: 'denied' };
          }

          const delegation = delegations[0];

          if (!delegation) {
               if (roleAllowed(role, OWNER_ROLES) && (!EXPLICIT_BRANCH_SCOPED_PERMISSIONS.includes(permission) || permission === 'expense.reverse')) {
                    return { allowed: true, reason: 'Granted by role', delegationId: null, source: 'role' };
               }
               return {
                    allowed: false,
                    reason: `You have not been delegated authority to ${describe(permission)}`,
                    delegationId: null,
                    source: 'denied',
               };
          }

          if (EXPLICIT_BRANCH_SCOPED_PERMISSIONS.includes(permission) && (branchid === null || branchid === undefined)) {
               return { allowed: false, reason: 'A branch is required to check this authority. Verify the expense is assigned to a branch.', delegationId: delegation.id, source: 'denied' };
          }

          if (EXPLICIT_BRANCH_SCOPED_PERMISSIONS.includes(permission) && delegation.branchid === null) {
               return { allowed: false, reason: 'This payment delegation has no branch assigned. Edit it, select the expense branch, and save it again.', delegationId: delegation.id, source: 'denied' };
          }

          if (delegation.branchid !== null && (branchid === null || branchid === undefined)) {
               return { allowed: false, reason: 'A branch is required to check this delegated authority', delegationId: delegation.id, source: 'denied' };
          }
          if (delegation.branchid !== null && branchid !== null && branchid !== undefined && Number(delegation.branchid) !== Number(branchid)) {
               return {
                    allowed: false,
                    reason: `Your delegated authority does not cover branch ${branchid}`,
                    delegationId: delegation.id,
                    source: 'denied',
               };
          }

          if (AMOUNT_BOUND_PERMISSIONS.includes(permission)) {
               if (amount === null || amount === undefined) return { allowed: false, reason: 'A valid amount is required for this authority check', delegationId: delegation.id, source: 'denied' };
               const value = Number(amount);
               const min = delegation.min_amount === null ? null : Number(delegation.min_amount);
               const max = delegation.max_amount === null ? null : Number(delegation.max_amount);

               if (!Number.isFinite(value)) return { allowed: false, reason: 'A valid amount is required for this authority check', delegationId: delegation.id, source: 'denied' };
               if ((min !== null && !Number.isFinite(min)) || (max !== null && !Number.isFinite(max))) return { allowed: false, reason: 'This authority grant has invalid monetary limits', delegationId: delegation.id, source: 'denied' };

               if (min !== null && value < min) {
                    return {
                         allowed: false,
                         reason: `Your delegated authority starts at ${min.toFixed(2)}; this payment is ${value.toFixed(2)}`,
                         delegationId: delegation.id,
                         source: 'denied',
                    };
               }

               if (max !== null && value > max) {
                    return {
                         allowed: false,
                         reason: `Your delegated authority is capped at ${max.toFixed(2)}; this payment is ${value.toFixed(2)}`,
                         delegationId: delegation.id,
                         source: 'denied',
                    };
               }
          }

          return { allowed: true, reason: 'Granted by delegation', delegationId: delegation.id, source: 'delegation' };
     }

     async grant(input: GrantDelegationInput): Promise<AuthorityDelegation> {
          this.validateBranchScope(input.permission, input.branchid);
          const db = await this.connection();
          this.validateLimits(input.minAmount, input.maxAmount);
          return db.transaction(async (trx) => {
               const active = await trx('authority_delegations').where({ employeeid: input.employeeid, permission: input.permission, is_active: true }).forUpdate();
               if (active.length > 1) throw new Error('Duplicate active authority grants require administrator correction');
               if (active.length === 1) await trx('authority_delegations').where({ id: active[0].id }).update({ is_active: false, revoked_by: input.grantedBy, revoked_at: new Date() });
               const [id] = await trx('authority_delegations').insert({
                    employeeid: input.employeeid,
                    permission: input.permission,
                    min_amount: input.minAmount ?? null,
                    max_amount: input.maxAmount ?? null,
                    branchid: input.branchid ?? null,
                    is_active: true,
                    granted_by: input.grantedBy,
                    granted_at: new Date(),
                    expires_at: input.expiresAt ? new Date(input.expiresAt) : null,
                    notes: input.notes ?? null,
                    replaces_delegation_id: active[0]?.id ?? null,
               });
               return trx('authority_delegations').where({ id }).first();
          });
     }

     async canPayUpTo(employeeid: number, outstanding: number, branchid: number): Promise<AuthorityDecision> {
          if (!Number.isFinite(outstanding) || outstanding < 0.01) return { allowed: false, reason: 'There is no outstanding amount to pay', delegationId: null, source: 'denied' };
          const full = await this.can(employeeid, 'expense.pay', outstanding, branchid);
          if (full.allowed) return full;
          const grants = await this.listForEmployee(employeeid);
          for (const grant of grants) {
               if (grant.permission !== 'expense.pay' || !grant.is_active) continue;
               const minimum = grant.min_amount == null ? 0.01 : Math.max(0.01, Number(grant.min_amount));
               if (!Number.isFinite(minimum) || minimum > outstanding) continue;
               const partial = await this.can(employeeid, 'expense.pay', minimum, branchid);
               if (partial.allowed) return partial;
          }
          return full;
     }

     async revise(id: number, input: Pick<GrantDelegationInput, 'minAmount' | 'maxAmount' | 'branchid' | 'expiresAt' | 'notes' | 'grantedBy'>): Promise<AuthorityDelegation> {
          const db = await this.connection();
          this.validateLimits(input.minAmount, input.maxAmount);
          return db.transaction(async (trx) => {
               const current = await trx('authority_delegations').where({ id, is_active: true }).forUpdate().first();
               if (!current) throw new Error('Active authority delegation not found');
               const branchid = input.branchid ?? current.branchid ?? null;
               this.validateBranchScope(current.permission, branchid);
               await trx('authority_delegations').where({ id }).update({ is_active: false, revoked_by: input.grantedBy, revoked_at: new Date() });
               const [newId] = await trx('authority_delegations').insert({
                    employeeid: current.employeeid,
                    permission: current.permission,
                    min_amount: input.minAmount ?? null,
                    max_amount: input.maxAmount ?? null,
                    branchid,
                    is_active: true,
                    granted_by: input.grantedBy,
                    granted_at: new Date(),
                    notes: input.notes ?? null,
                    replaces_delegation_id: id,
               });
               return trx('authority_delegations').where({ id: newId }).first();
          });
     }

     async revoke(id: number, revokedBy: number): Promise<void> {
          const db = await this.connection();
          await db('authority_delegations')
               .where({ id })
               .update({ is_active: false, revoked_by: revokedBy, revoked_at: new Date() });
     }

     async listForEmployee(employeeid: number): Promise<AuthorityDelegation[]> {
          const db = await this.connection();
          return db('authority_delegations').where({ employeeid }).orderBy('id', 'desc');
     }

     async list(filters: { permission?: AuthorityPermission; activeOnly?: boolean } = {}): Promise<AuthorityDelegation[]> {
          const db = await this.connection();
          const query = db('authority_delegations as d')
               .leftJoin('roles as r', 'd.employeeid', 'r.employeeid')
               .select('d.*', 'r.username', 'r.role')
               .orderBy('d.id', 'desc');
          if (filters.permission) query.where('d.permission', filters.permission);
          if (filters.activeOnly !== false) query.where('d.is_active', true);

          return query;
     }

     private validateLimits(minAmount?: number | null, maxAmount?: number | null): void {
          if (minAmount !== null && minAmount !== undefined && (!Number.isFinite(Number(minAmount)) || Number(minAmount) < 0)) throw new Error('Minimum amount must be a valid non-negative number');
          if (maxAmount !== null && maxAmount !== undefined && (!Number.isFinite(Number(maxAmount)) || Number(maxAmount) < 0)) throw new Error('Maximum amount must be a valid non-negative number');
          if (minAmount !== null && minAmount !== undefined && maxAmount !== null && maxAmount !== undefined && Number(minAmount) > Number(maxAmount)) throw new Error('The lower limit cannot exceed the upper limit');
     }

     private validateBranchScope(permission: AuthorityPermission, branchid?: number | null): void {
          if (EXPLICIT_BRANCH_SCOPED_PERMISSIONS.includes(permission) && (!Number.isSafeInteger(Number(branchid)) || Number(branchid) <= 0)) {
               throw new Error(`The ${permission} authority requires an explicit branch. Select the branch this permission should cover.`);
          }
          if (branchid !== null && branchid !== undefined && (!Number.isSafeInteger(Number(branchid)) || Number(branchid) <= 0)) {
               throw new Error('Branch must be a valid positive ID');
          }
     }
}

export async function ensureAuthorityTable(tenantId: number): Promise<void> {
     const knex = await KnexConnection(tenantId);
     if (!(await knex.schema.hasTable('authority_delegations'))) await knex.schema.createTable('authority_delegations', (table) => {
          table.increments('id').primary().unsigned();
          table.integer('employeeid').unsigned().notNullable();
          table.string('permission', 60).notNullable();
          table.decimal('min_amount', 14, 2).nullable();
          table.decimal('max_amount', 14, 2).nullable();
          table.integer('branchid').unsigned().nullable();
          table.boolean('is_active').notNullable().defaultTo(true);
          table.integer('granted_by').unsigned().nullable();
          table.datetime('granted_at').notNullable().defaultTo(knex.fn.now());
          table.integer('revoked_by').unsigned().nullable();
          table.datetime('revoked_at').nullable();
          table.datetime('expires_at').nullable();
          table.string('notes', 255).nullable();
          table.integer('replaces_delegation_id').unsigned().nullable();
          table.index(['employeeid', 'permission', 'is_active'], 'idx_authority_lookup');
     });
     if (!(await knex.schema.hasColumn('authority_delegations', 'replaces_delegation_id'))) {
          await knex.schema.alterTable('authority_delegations', (table) => table.integer('replaces_delegation_id').unsigned().nullable());
     }
}

async function resolveRole(tenantId: number, employeeid: number): Promise<string> {
     try {
          const row = await new RolesRepository(tenantId).getRoleById(employeeid);
          return row?.role ? String(row.role).toLowerCase().trim() : '';
     } catch {
          return '';
     }
}

function describe(permission: AuthorityPermission): string {
     return permission.replace(/\./g, ' ').replace(/_/g, ' ');
}
