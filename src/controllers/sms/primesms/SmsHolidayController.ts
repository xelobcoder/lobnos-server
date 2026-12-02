import { Request, Response } from 'express';
import { ZodError } from 'zod';
import { getAuthUser } from '../../../middleware/authority';
import { SmsHolidayService, SmsHolidayActionSchema, SmsHolidayPreviewSchema } from '../../../models/application/sms/SmsHolidayService';
import { randomUUID } from 'crypto';
import logger from '../../../hooks/logger';

export class SmsHolidayController {
     private context(req: Request) {
          const actor = getAuthUser(req);
          if (!actor || Number(req.query.tenantId) !== Number(actor.tenantId)) {
               throw Object.assign(new Error('Authentication required'), { statusCode: 401 });
          }
          return { actor, service: new SmsHolidayService(actor.tenantId) };
     }

     private failure(res: Response, error: any) {
          if (error instanceof ZodError) {
               return res.status(400).json({ error: error.issues.map(issue => issue.message).join('. ') });
          }
          if (error?.statusCode) return res.status(error.statusCode).json({ error: error.message });
          const reference = randomUUID();
          logger.error('[SMS holiday] Action failed', {
               reference,
               code: String(error?.code || 'UNKNOWN'),
               errno: error?.errno,
               name: error?.name,
          });
          const schemaError = ['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error?.code);
          return res.status(schemaError ? 503 : 500).json({
               error: schemaError
                    ? 'SMS holiday setup is incomplete. Ask an administrator to check the tenant database migrations.'
                    : 'Unable to complete the SMS holiday action. Please retry; if it continues, share the reference with support.',
               code: schemaError ? 'SMS_HOLIDAY_SCHEMA_NOT_READY' : 'SMS_HOLIDAY_FAILED',
               reference,
          });
     }

     async list(req: Request, res: Response) {
          try {
               const { actor, service } = this.context(req);
               res.json(await service.list(actor, req.query));
          } catch (error) { this.failure(res, error); }
     }

     async get(req: Request, res: Response) {
          try {
               const { actor, service } = this.context(req);
               res.json(await service.find(Number(req.params.id), actor));
          } catch (error) { this.failure(res, error); }
     }

     async create(req: Request, res: Response) {
          try {
               const { actor, service } = this.context(req);
               const id = await service.create(req.body, actor);
               res.status(201).json({ id, status: 'draft' });
          } catch (error) { this.failure(res, error); }
     }

     async update(req: Request, res: Response) {
          try {
               const { actor, service } = this.context(req);
               await service.update(Number(req.params.id), req.body, actor);
               res.json({ updated: 1 });
          } catch (error) { this.failure(res, error); }
     }

     async preview(req: Request, res: Response) {
          try {
               const { actor, service } = this.context(req);
               const { action } = SmsHolidayPreviewSchema.parse(req.body);
               res.json(await service.preview(Number(req.params.id), action, actor));
          } catch (error) { this.failure(res, error); }
     }

     async schedule(req: Request, res: Response) {
          try {
               const { actor, service } = this.context(req);
               const { action, reviewFingerprint } = SmsHolidayActionSchema.parse({ ...req.body, action: 'schedule' });
               res.status(202).json(await service.queue(Number(req.params.id), action, reviewFingerprint, actor));
          } catch (error) { this.failure(res, error); }
     }

     async send(req: Request, res: Response) {
          try {
               const { actor, service } = this.context(req);
               const { action, reviewFingerprint } = SmsHolidayActionSchema.parse({ ...req.body, action: 'send' });
               res.status(202).json(await service.queue(Number(req.params.id), action, reviewFingerprint, actor));
          } catch (error) { this.failure(res, error); }
     }

     async cancel(req: Request, res: Response) {
          try {
               const { actor, service } = this.context(req);
               await service.cancel(Number(req.params.id), actor);
               res.json({ cancelled: true, status: 'cancelled' });
          } catch (error) { this.failure(res, error); }
     }
}

export const smsHolidayController = new SmsHolidayController();
