import { Request, Response } from 'express';
import { BirthdayService } from './BirthdayService';
import { getAuthUser } from '../../middleware/authority';
import KnexConnection from '../../database/KnexConnections';
import { PrimeEventsSMSDataSource } from '../../models/application/sms/events/PrimeEventsDataSource';
import logger from '../../hooks/logger';

export class BirthdayHandlers {
    static async sendBirthdaySms(req: Request, res: Response) {
        const actor = getAuthUser(req);
        const tenantId = Number(req.query.tenantId);
        const patientId = Number(req.params.patientId);
        if (!actor) return res.status(401).json({ success: false, error: 'Authentication required' });
        if (!Number.isSafeInteger(tenantId) || tenantId <= 0 || tenantId !== Number(actor.tenantId)) {
            return res.status(403).json({ success: false, error: 'SMS tenant mismatch' });
        }
        if (!Number.isSafeInteger(patientId) || patientId <= 0) {
            return res.status(400).json({ success: false, error: 'Invalid patient ID' });
        }

        try {
            const connection = await KnexConnection(tenantId);
            const patient = await connection('new_patients')
                .where({ patientid: patientId })
                .whereNotNull('mobile_number')
                .whereRaw("DATE_FORMAT(dob, '%m-%d') = DATE_FORMAT(CURDATE(), '%m-%d')")
                .first('patientid');
            if (!patient) return res.status(409).json({ success: false, error: 'SMS can only be sent to a patient with a saved number whose birthday is today' });

            const result = await new PrimeEventsSMSDataSource(tenantId)
                .patientBirthDayMessageLogging(tenantId, patientId, actor.employeeid);
            if (result?.status !== 'success') {
                return res.status(409).json({ success: false, error: 'Birthday SMS was not queued. Check facility SMS activation and event settings.' });
            }
            return res.status(202).json({ success: true, data: { status: 'queued' } });
        } catch (error: any) {
            logger.error('BIRTHDAY_SMS manual trigger failed', { tenantId, patientId, code: error?.code || 'UNKNOWN' });
            return res.status(500).json({ success: false, error: 'Unable to queue birthday SMS' });
        }
    }

    static async getTodaysBirthdays(req: Request, res: Response) {
        try {
            const tenantId = parseInt(req.query.tenantId as string);
            const page = parseInt(req.query.page as string) || 1;
            const limit = parseInt(req.query.limit as string) || 10;

            const birthdayService = new BirthdayService();
            const result = await birthdayService.getTodaysBirthdays(tenantId, { page, limit });

            res.status(200).json({
                success: true,
                ...result,
                page,
                limit,
                totalPages: Math.ceil(result.total / limit)
            });
        } catch (error: any) {
            res.status(500).json({
                success: false,
                error: error.message
            });
        }
    }

    static async getUpcomingBirthdays(req: Request, res: Response) {
        try {
            const tenantId = parseInt(req.query.tenantId as string);
            const page = parseInt(req.query.page as string) || 1;
            const limit = parseInt(req.query.limit as string) || 10;

            const birthdayService = new BirthdayService();
            const result = await birthdayService.getUpcomingBirthdays(tenantId, { page, limit });

            res.status(200).json({
                success: true,
                ...result,
                page,
                limit,
                totalPages: Math.ceil(result.total / limit)
            });
        } catch (error: any) {
            res.status(500).json({
                success: false,
                error: error.message
            });
        }
    }

    static async getWeekBirthdays(req: Request, res: Response) {
        try {
            const tenantId = parseInt(req.query.tenantId as string);
            const page = parseInt(req.query.page as string) || 1;
            const limit = parseInt(req.query.limit as string) || 10;

            const birthdayService = new BirthdayService();
            const result = await birthdayService.getWeekBirthdays(tenantId, { page, limit });

            res.status(200).json({
                success: true,
                ...result,
                page,
                limit,
                totalPages: Math.ceil(result.total / limit)
            });
        } catch (error: any) {
            res.status(500).json({
                success: false,
                error: error.message
            });
        }
    }

    static async getMonthBirthdays(req: Request, res: Response) {
        try {
            const tenantId = parseInt(req.query.tenantId as string);
            const page = parseInt(req.query.page as string) || 1;
            const limit = parseInt(req.query.limit as string) || 10;

            const birthdayService = new BirthdayService();
            const result = await birthdayService.getMonthBirthdays(tenantId, { page, limit });

            res.status(200).json({
                success: true,
                ...result,
                page,
                limit,
                totalPages: Math.ceil(result.total / limit)
            });
        } catch (error: any) {
            res.status(500).json({
                success: false,
                error: error.message
            });
        }
    }

    static async getAllBirthdayGroups(req: Request, res: Response) {
        try {
            const tenantId = parseInt(req.query.tenantId as string);
            const page = parseInt(req.query.page as string) || 1;
            const limit = parseInt(req.query.limit as string) || 10;

            const birthdayService = new BirthdayService();
            const [today, upcoming, week, month] = await Promise.all([
                birthdayService.getTodaysBirthdays(tenantId, { page, limit }),
                birthdayService.getUpcomingBirthdays(tenantId, { page, limit }),
                birthdayService.getWeekBirthdays(tenantId, { page, limit }),
                birthdayService.getMonthBirthdays(tenantId, { page, limit })
            ]);

            res.status(200).json({
                success: true,
                page,
                limit,
                data: {
                    today,
                    upcoming,
                    week,
                    month
                }
            });
        } catch (error: any) {
            res.status(500).json({
                success: false,
                error: error.message
            });
        }
    }
}