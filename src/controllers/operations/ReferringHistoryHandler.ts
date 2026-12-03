import { Request, Response, NextFunction } from 'express';
import KnexConnection from '../../database/KnexConnections';
import { getAuthUser } from '../../middleware/authority';
import { roleAllowed } from '../../middleware/roles';
import { readReferringHistory } from '../../models/billing/ReferringHistory';
import { ultrasoundDepartmentCondition } from '../../models/operations/imaging/ImagingResultAuditRepository';

export async function getReferringHistory(req: Request, res: Response, next: NextFunction) {
    const actor = getAuthUser(req);
    if (!actor) return res.status(401).json({ status: 'error', statusCode: 401, message: 'Authentication required' });
    if (Number(req.query.tenantId) !== actor.tenantId || actor.branch == null ||
        !roleAllowed(actor.role, ['admin', 'manager', 'scientist', 'head_of_laboratory', 'sonographer'])) {
        return res.status(403).json({ status: 'error', statusCode: 403, message: 'Imaging workflow access denied' });
    }
    const ascensionid = Number(req.params.ascensionid);
    if (!Number.isSafeInteger(ascensionid) || ascensionid <= 0) {
        return res.status(400).json({ status: 'error', statusCode: 400, message: 'Invalid ultrasound order' });
    }
    try {
        const db = await KnexConnection(actor.tenantId);
        const ultrasound = ultrasoundDepartmentCondition('department.department');
        const row = await db('test_ascension as ta')
            .join('billing as bill', 'bill.billingid', 'ta.billingid')
            .join('test_panels as panel', 'panel.id', 'ta.testid')
            .join('departments as department', 'department.id', 'panel.category')
            .leftJoin('order_referring_history as history', 'history.ascensionid', 'ta.id')
            .where({ 'ta.id': ascensionid, 'bill.branchid': actor.branch })
            .whereRaw(ultrasound.sql, ultrasound.bindings)
            .select('ta.testid', 'bill.billingid', 'bill.patientid', 'history.history')
            .first();
        if (!row) return res.status(404).json({ status: 'error', statusCode: 404, message: 'Ultrasound order not found in your branch' });
        return res.json({ status: 'success', testid: row.testid, billingid: row.billingid, patientid: row.patientid, history: readReferringHistory(row.history) });
    } catch (error) {
        return next(error);
    }
}
