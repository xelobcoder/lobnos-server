import { Request, Response } from 'express';
import { PrimesmsEventsRepository } from '../../models/application/sms/events/PrimesmsEventsRepository';
import { getAuthUser } from '../../middleware/authority';
import KnexConnection from '../../database/KnexConnections';
import { roleAllowed } from '../../middleware/roles';
import { assertCriticalRelease } from '../../models/operations/CriticalActionService';
import { PrimeEventsSMSDataSource } from '../../models/application/sms/events/PrimeEventsDataSource';
import logger from '../../hooks/logger';

export class PrimesmsEventsController {
     static async setActiveStatus(req: Request, res: Response) {
          try {
               const tenantId = Number(req.query.tenantId) || 1;
               const id = req.params.id;
               const repo = new PrimesmsEventsRepository(tenantId);
               const event = await repo.findById(id.toString());
               const toggle = req.query.toggle === 'true' || req.query.toggle === '1' ? true : false;
               if (!event) {
                    return res.status(404).json({ success: false, error: 'Event not found' });
               }
               const updated = await repo.updateActiveStatus(event.eventid as any, toggle);
               if (!updated) {
                    return res.status(404).json({ success: false, error: 'Event not found' });
               }
               res.json({ success: true, data: { eventid: event.eventid, active: toggle } });
          } catch (err: any) {
               res.status(500).json({ success: false, error: err.message || 'Failed to update event status' });
          }
     }
     static async getAllEvents(req: Request, res: Response) {
          try {
               const tenantId = Number(req.query.tenantId) || 1;
               const repo = new PrimesmsEventsRepository(tenantId);
               const events = await repo.getAll();
               res.json({ success: true, data: events });
          } catch (err: any) {
               res.status(500).json({ success: false, error: err.message || 'Failed to load events' });
          }
     }

     static async updateTemplate(req: Request, res: Response) {
          try {
               const tenantId = Number(req.query.tenantId) || 1;
               const code = req.params.code;
               const { content } = req.body;
               if (!content || !content.trim()) {
                    return res.status(400).json({ success: false, error: 'Content is required' });
               }
               const repo = new PrimesmsEventsRepository(tenantId);
               const updated = await repo.updateTemplate(code as string, content);
               if (!updated) {
                    return res.status(404).json({ success: false, error: 'Event not found' });
               }
               res.json({ success: true });
          } catch (err: any) {
               res.status(500).json({ success: false, error: err.message || 'Failed to update template' });
          }
     }

     static async triggerManualEvent(req: Request, res: Response) {
          const actor = getAuthUser(req);
          const tenantId = Number(req.query.tenantId);
          const eventCode = req.body?.eventCode;
          const referenceId = Number(req.body?.referenceId);
          const recipientPosition = req.body?.recipientPosition === undefined ? undefined : Number(req.body.recipientPosition);
          if (!actor) return res.status(401).json({ success: false, error: 'Authentication required' });
          if (!Number.isSafeInteger(tenantId) || tenantId <= 0 || tenantId !== Number(actor.tenantId)) {
               return res.status(403).json({ success: false, error: 'SMS tenant mismatch' });
          }
          if (!Number.isSafeInteger(referenceId) || referenceId <= 0) {
               return res.status(400).json({ success: false, error: 'Invalid event reference' });
          }
          if (recipientPosition !== undefined && (!Number.isSafeInteger(recipientPosition) || recipientPosition < 0)) {
               return res.status(400).json({ success: false, error: 'Invalid recipient reference' });
          }
          if (eventCode !== 'HOLIDAY_GREETING_SMS' && eventCode !== 'CRITICAL_VALUES_SMS') {
               return res.status(400).json({ success: false, error: 'This event does not support manual triggering' });
          }

          try {
               const events = new PrimeEventsSMSDataSource(tenantId);
               if (eventCode === 'HOLIDAY_GREETING_SMS') {
                    const result = await events.patientHolidayGreetingEvent(tenantId, referenceId, actor.employeeid, ...(recipientPosition === undefined ? [] : [recipientPosition]));
                    if (result?.status !== 'success') {
                         return res.status(409).json({ success: false, error: 'Holiday greeting was not queued. Check SMS activation, event settings and the patient contact.' });
                    }
               } else {
                    const connection = await KnexConnection(tenantId);
                    const order = await connection('test_ascension').where({ id: referenceId }).first('billingid');
                    if (!order) return res.status(404).json({ success: false, error: 'Test order not found' });
                    const bill = await connection('billing').where({ billingid: order.billingid }).first('branchid');
                    if (!bill || (!roleAllowed(actor.role, ['admin']) && (actor.branch == null || Number(bill.branchid) !== Number(actor.branch)))) {
                         return res.status(404).json({ success: false, error: 'Test order not found' });
                    }
                    await assertCriticalRelease(connection, referenceId, 'release');
                    const result = await events.criticalValuesEvent(tenantId, referenceId, actor.employeeid, ...(recipientPosition === undefined ? [] : [recipientPosition]));
                    if (result?.status !== 'success') {
                         return res.status(409).json({ success: false, error: 'Critical-value SMS was not queued. Verify the approved critical result, release actions, and SMS activation.' });
                    }
               }
               return res.status(202).json({ success: true, data: { status: 'queued' } });
          } catch (error: any) {
               logger.error(`${eventCode} manual trigger failed`, { tenantId, referenceId, code: error?.code || 'UNKNOWN' });
               return res.status(error?.statusCode || 500).json({ success: false, error: error?.message || 'Unable to queue SMS event' });
          }
     }
}
