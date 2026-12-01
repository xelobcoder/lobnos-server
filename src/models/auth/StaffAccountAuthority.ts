import { canManageStaffAccountRole, isSuperAdminRole, normalizeRole } from '../../middleware/roles';

export async function assertCanManageStaffAccount(db: any, actorRole: string, employeeid: number) {
     const target = await db('roles')
          .select('employeeid', 'role', 'platform_support')
          .where({ employeeid })
          .first();
     if (!target) throw Object.assign(new Error('Employee not found'), { statusCode: 404 });
     if (Number(target.platform_support) === 1) {
          throw Object.assign(new Error('The platform manages this developer account'), { statusCode: 403 });
     }

     const assignments = await db('staff_role_access').where({ employeeid }).select('role');
     const targetRoles = [target.role, ...assignments.map((assignment: any) => assignment.role)];
     if (targetRoles.some(isSuperAdminRole) && !isSuperAdminRole(actorRole)) {
          throw Object.assign(new Error('Only a platform administrator may change this account'), { statusCode: 403 });
     }
     if (targetRoles.some(role => normalizeRole(role) === 'admin')
          && !['admin', 'superadmin'].includes(normalizeRole(actorRole))) {
          throw Object.assign(new Error('Only an administrator may change this account'), { statusCode: 403 });
     }
     if (targetRoles.some(role => !canManageStaffAccountRole(actorRole, role))) {
          throw Object.assign(new Error('You do not have permission to change this staff account'), { statusCode: 403 });
     }

     return target;
}
