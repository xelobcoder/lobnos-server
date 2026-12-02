import { NextFunction, Request, Response } from 'express';
import { getAuthUser } from './authority';
import { normalizeRole, roleAllowed } from './roles';
import KnexConnection from '../database/KnexConnections';
import { ultrasoundDepartmentCondition } from '../models/operations/imaging/ImagingResultAuditRepository';

/** Bypass configuration never confers permission or lets callers impersonate staff. */
export function requireLaboratoryWorkflowRole(req: Request, res: Response, next: NextFunction) {
    const actor = getAuthUser(req);
    if (!actor) return res.status(401).json({ status: 'error', message: 'Authentication required' });
    if (Number(req.query.tenantId) !== Number(actor.tenantId) ||
        !roleAllowed(actor.role, ['admin', 'manager', 'scientist', 'head_of_laboratory'])) {
        return res.status(403).json({ status: 'error', message: 'Laboratory workflow access denied' });
    }
    if (actor.branch == null && normalizeRole(actor.role) === 'headoflaboratory') {
        return res.status(403).json({ status: 'error', message: 'A laboratory branch must be assigned' });
    }
    if (req.body) req.body.employeeid = actor.employeeid;
    return next();
}

/** Sonographers may save only ultrasound results through the shared result-entry endpoint. */
export async function requireResultEntryRole(req: Request, res: Response, next: NextFunction) {
    const actor = getAuthUser(req);
    if (!actor) return res.status(401).json({ status: 'error', message: 'Authentication required' });
    if (Number(req.query.tenantId) !== Number(actor.tenantId)) {
        return res.status(403).json({ status: 'error', message: 'Laboratory workflow access denied' });
    }
    if (normalizeRole(actor.role) !== 'sonographer') {
        return requireLaboratoryWorkflowRole(req, res, next);
    }

    const testid = Number(req.body?.testid);
    const ascensionid = Number(req.body?.ascensionid ?? req.body?.ascensionId);
    if (![testid, ascensionid].every(id => Number.isSafeInteger(id) && id > 0)) {
        return res.status(400).json({ status: 'error', message: 'A valid ultrasound test and ordered test are required' });
    }

    try {
        const ultrasound = ultrasoundDepartmentCondition('department.department');
        const db = await KnexConnection(actor.tenantId);
        const order = await db('test_ascension as ta')
            .join('billing as bill', 'bill.billingid', 'ta.billingid')
            .join('test_panels as panel', 'panel.id', 'ta.testid')
            .join('departments as department', 'department.id', 'panel.category')
            .where({ 'ta.id': ascensionid, 'ta.testid': testid })
            .whereRaw(ultrasound.sql, ultrasound.bindings)
            .select('bill.branchid')
            .first();
        if (!order || actor.branch == null || Number(order.branchid) !== Number(actor.branch)) {
            return res.status(403).json({ status: 'error', message: 'Imaging workflow access denied' });
        }
        req.body.employeeid = actor.employeeid;
        return next();
    } catch (error) {
        return next(error);
    }
}

/** Sonographers may validate ultrasound reports only within their assigned branch. */
export async function requireResultValidationRole(req: Request, res: Response, next: NextFunction, ascensionIdOverride?: string) {
    const actor = getAuthUser(req);
    if (!actor) return res.status(401).json({ status: 'error', message: 'Authentication required' });
    if (Number(req.query.tenantId) !== Number(actor.tenantId)) {
        return res.status(403).json({ status: 'error', message: 'Laboratory workflow access denied' });
    }
    if (normalizeRole(actor.role) !== 'sonographer') {
        return requireLaboratoryWorkflowRole(req, res, next);
    }

    const ascensionid = Number(ascensionIdOverride ?? req.query.ascensionid ?? req.body?.ascensionid ?? req.body?.ascensionId);
    if (!Number.isSafeInteger(ascensionid) || ascensionid <= 0) {
        return res.status(400).json({ status: 'error', message: 'A valid ultrasound order is required' });
    }

    try {
        const ultrasound = ultrasoundDepartmentCondition('department.department');
        const db = await KnexConnection(actor.tenantId);
        const order = await db('test_ascension as ta')
            .join('billing as bill', 'bill.billingid', 'ta.billingid')
            .join('test_panels as panel', 'panel.id', 'ta.testid')
            .join('departments as department', 'department.id', 'panel.category')
            .where({ 'ta.id': ascensionid })
            .whereRaw(ultrasound.sql, ultrasound.bindings)
            .select('bill.branchid')
            .first();
        if (!order || actor.branch == null || Number(order.branchid) !== Number(actor.branch)) {
            return res.status(403).json({ status: 'error', message: 'Imaging workflow access denied' });
        }
        if (req.body) req.body.employeeid = actor.employeeid;
        return next();
    } catch (error) {
        return next(error);
    }
}

export function requireResultDeliveryRole(req: Request, res: Response, next: NextFunction) {
    const actor = getAuthUser(req);
    if (!actor) return res.status(401).json({ status: false, message: 'Authentication required' });
    if (!roleAllowed(actor.role, ['admin', 'manager', 'scientist', 'head_of_laboratory', 'sonographer', 'customer service representative'])) return res.status(403).json({ status: false, message: 'Result delivery access denied' });
    if (actor.branch == null && !roleAllowed(actor.role, ['admin', 'manager'])) return res.status(403).json({ status: false, message: 'A branch must be assigned to delivery staff' });
    return next();
}
