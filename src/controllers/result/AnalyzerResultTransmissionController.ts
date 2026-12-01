import { Request, Response } from 'express';
import KnexConnection from '../../database/KnexConnections';
import { AnalyzerResultTransmissionRepository, AnalyzerTransmissionFilter } from '../../models/operations/AnalyzerResultTransmissionRepository';
import { responseError } from '../../hooks/helper';

function isDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export class AnalyzerResultTransmissionController {
    static async listPaginated(req: Request, res: Response): Promise<void> {
        const page = Number(req.query.page ?? 1);
        const pageSize = Number(req.query.pageSize ?? 20);
        const ascensionid = req.query.ascensionid === undefined ? undefined : Number(req.query.ascensionid);
        const testid = req.query.testid === undefined ? undefined : Number(req.query.testid);
        const overriddenRaw = req.query.overridden;
        const from = req.query.from;
        const to = req.query.to;
        const device = req.query.device;
        const filters: AnalyzerTransmissionFilter = {};

        if (!Number.isSafeInteger(page) || page < 1 ||
            !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) {
            res.status(400).json({ status: 'error', message: 'Choose a valid page and between 1 and 100 results per page.' });
            return;
        }
        if (ascensionid !== undefined && (!Number.isSafeInteger(ascensionid) || ascensionid < 1)) {
            res.status(400).json({ status: 'error', message: 'A valid ordered test ID is required.' });
            return;
        }
        if (testid !== undefined && (!Number.isSafeInteger(testid) || testid < 1)) {
            res.status(400).json({ status: 'error', message: 'A valid test ID is required.' });
            return;
        }
        if (device !== undefined && (typeof device !== 'string' || device.length > 60)) {
            res.status(400).json({ status: 'error', message: 'Choose a valid analyzer name.' });
            return;
        }
        if (overriddenRaw !== undefined && overriddenRaw !== 'true' && overriddenRaw !== 'false') {
            res.status(400).json({ status: 'error', message: 'The overridden filter must be true or false.' });
            return;
        }
        if ((from !== undefined && !isDate(from)) || (to !== undefined && !isDate(to))) {
            res.status(400).json({ status: 'error', message: 'Dates must use YYYY-MM-DD format.' });
            return;
        }
        if (typeof from === 'string' && typeof to === 'string' && from > to) {
            res.status(400).json({ status: 'error', message: 'The start date must not be after the end date.' });
            return;
        }

        if (typeof device === 'string') filters.device = device;
        if (ascensionid !== undefined) filters.ascensionid = ascensionid;
        if (testid !== undefined) filters.testid = testid;
        if (overriddenRaw !== undefined) filters.overridden = overriddenRaw === 'true';
        if (typeof from === 'string') filters.from = `${from} 00:00:00`;
        if (typeof to === 'string') filters.to = `${to} 23:59:59`;

        try {
            const db = await KnexConnection(Number(req.query.tenantId));
            const result = await AnalyzerResultTransmissionRepository.findPaginated(db, page, pageSize, filters);
            res.json(result);
        } catch (error) {
            responseError(res, error);
        }
    }
}
