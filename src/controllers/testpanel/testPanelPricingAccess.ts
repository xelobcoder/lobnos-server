import { Request, Response } from 'express';
import KnexConnection from '../../database/KnexConnections';
import { getAuthUser } from '../../middleware/authority';
import { normalizeRole, roleAllowed } from '../../middleware/roles';
import RolesAuditRepository from '../../models/settings/users/RolesAuditRepository';

function readPermissions(value: unknown): Record<string, any> {
     const parsed: unknown = typeof value === 'string' ? (value.trim() ? JSON.parse(value) : {}) : value;
     if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Stored staff permissions must be an object');
     }
     return parsed as Record<string, any>;
}

function hasFacilityContext(req: Request, res: Response, tenantId: number) {
     if (Number(req.query.tenantId) === tenantId) return true;
     res.status(403).json({ status: 'error', statusCode: 403, message: 'Authenticated facility context required' });
     return false;
}

async function isCurrentAdministrator(db: any, actor: { employeeid: number; role: string }) {
     const current = await db('roles')
          .select('role', 'activation')
          .where({ employeeid: actor.employeeid })
          .first();
     return !!current
          && Number(current.activation) === 1
          && normalizeRole(current.role) === normalizeRole(actor.role)
          && roleAllowed(current.role, ['admin']);
}

export async function getTestPanelPricingAccess(req: Request, res: Response) {
     const actor = getAuthUser(req);
     if (!actor) return res.status(401).json({ status: 'error', statusCode: 401, message: 'Authentication required' });
     if (!hasFacilityContext(req, res, actor.tenantId)) return;
     try {
          const db = await KnexConnection(actor.tenantId);
          if (!await isCurrentAdministrator(db, actor)) {
               return res.status(403).json({ status: 'error', statusCode: 403, message: 'Only administrators may delegate test price access' });
          }
          const people = await db('roles as staff')
               .leftJoin('branch', 'branch.branchid', 'staff.branch')
               .select(
                    'staff.employeeid',
                    'staff.username',
                    'staff.role',
                    'staff.branch',
                    'branch.name as branchName',
                    'staff.activation',
                    'staff.platform_support',
                    'staff.permissions',
               )
               .orderBy('username');
          const result = people
               .filter((person: any) => Number(person.platform_support) !== 1
                    && !['admin', 'superadmin'].includes(normalizeRole(person.role)))
               .map((person: any) => ({
                    employeeid: Number(person.employeeid),
                    username: person.username,
                    role: person.role,
                    branch: person.branch,
                    branchName: person.branchName,
                    active: Number(person.activation) === 1,
                    managePricing: readPermissions(person.permissions).testPanelPricing?.manage === true,
               }));
          return res.json({ status: 'success', statusCode: 200, result });
     } catch (error) {
          console.error('Unable to load test-panel pricing access:', error);
          return res.status(500).json({ status: 'error', statusCode: 500, message: 'Unable to load pricing access' });
     }
}

export async function updateTestPanelPricingAccess(
     req: Request<{}, {}, { employeeid?: number | string; managePricing?: boolean }>,
     res: Response,
) {
     const actor = getAuthUser(req);
     if (!actor) return res.status(401).json({ status: 'error', statusCode: 401, message: 'Authentication required' });
     if (!hasFacilityContext(req, res, actor.tenantId)) return;
     const employeeid = Number(req.body?.employeeid);
     const managePricing = req.body?.managePricing;
     if (!Number.isSafeInteger(employeeid) || employeeid <= 0) {
          return res.status(400).json({ status: 'error', statusCode: 400, message: 'A valid employee ID is required' });
     }
     if (typeof managePricing !== 'boolean') {
          return res.status(400).json({ status: 'error', statusCode: 400, message: 'Pricing access must be enabled or disabled' });
     }

     try {
          const db = await KnexConnection(actor.tenantId);
          if (!await isCurrentAdministrator(db, actor)) {
               return res.status(403).json({ status: 'error', statusCode: 403, message: 'Only administrators may delegate test price access' });
          }
          const result = await db.transaction(async trx => {
               const target = await trx('roles')
                    .select('employeeid', 'role', 'platform_support', 'permissions')
                    .where({ employeeid })
                    .forUpdate()
                    .first();
               if (!target) return 'not-found';
               if (Number(target.platform_support) === 1
                    || ['admin', 'superadmin'].includes(normalizeRole(target.role))) return 'protected';

               const oldPermissions = readPermissions(target.permissions);
               const nextPermissions = {
                    ...oldPermissions,
                    testPanelPricing: { ...oldPermissions.testPanelPricing, manage: managePricing },
               };
               await trx('roles').where({ employeeid }).update({ permissions: JSON.stringify(nextPermissions) });
               const updated = await trx('roles')
                    .select('employeeid', 'username', 'role', 'branch', 'activation', 'permissions')
                    .where({ employeeid })
                    .first();
               await RolesAuditRepository.insertAudit({
                    tenantId: actor.tenantId,
                    action: 'UPDATE',
                    employeeid,
                    actorEmployeeid: actor.employeeid,
                    oldData: RolesAuditRepository.sanitizeRoleRow(target),
                    newData: RolesAuditRepository.sanitizeRoleRow(updated),
                    trx,
               });
               return 'updated';
          });
          if (result === 'not-found') {
               return res.status(404).json({ status: 'error', statusCode: 404, message: 'Staff account not found' });
          }
          if (result === 'protected') {
               return res.status(403).json({ status: 'error', statusCode: 403, message: 'Administrator accounts cannot receive delegated pricing access' });
          }
          return res.json({ status: 'success', statusCode: 200, message: 'Test-panel pricing access updated' });
     } catch (error) {
          console.error('Unable to update test-panel pricing access:', error);
          return res.status(500).json({ status: 'error', statusCode: 500, message: 'Unable to update pricing access' });
     }
}
