import type { Request, Response } from 'express';
import { z } from 'zod';
import { getAuthUser } from '../../../middleware/authority';
import { roleAllowed } from '../../../middleware/roles';
import KnexConnection from '../../../database/KnexConnections';
import { getPatientSmsRecipientOptions } from '../../../models/application/sms/PatientSmsRecipients';
import logger from '../../../hooks/logger';

const id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const querySchema = z.object({
     billingid: id.optional(),
     ascensionid: id.optional(),
     patientid: id.optional(),
}).refine(value => [value.billingid, value.ascensionid, value.patientid].filter(Boolean).length === 1,
     'Provide exactly one patient, billing, or test-order reference');

export async function getPatientSmsRecipientOptionsHandler(req: Request, res: Response) {
     const actor = getAuthUser(req);
     if (!actor) return res.status(401).json({ success: false, error: 'Authentication required' });
     const parsed = querySchema.safeParse(req.query);
     if (!parsed.success) return res.status(400).json({ success: false, error: parsed.error.issues[0].message });
     if (parsed.data.patientid && !roleAllowed(actor.role, ['admin'])) {
          return res.status(403).json({ success: false, error: 'Patient contact access denied' });
     }

     try {
          const db = await KnexConnection(actor.tenantId);
          const reference = parsed.data;
          let patientId: number | undefined;

          if (reference.billingid) {
               const bill = await db('billing').where({ billingid: reference.billingid }).first('patientid', 'branchid');
               if (!bill || (!roleAllowed(actor.role, ['admin']) &&
                    (actor.branch == null || Number(bill.branchid) !== Number(actor.branch)))) {
                    return res.status(404).json({ success: false, error: 'Billing record not found' });
               }
               patientId = Number(bill.patientid);
          } else if (reference.ascensionid) {
               const order = await db('test_ascension as ta')
                    .innerJoin('billing as b', 'b.billingid', 'ta.billingid')
                    .where('ta.id', reference.ascensionid)
                    .first('b.patientid', 'b.branchid');
               if (!order || (!roleAllowed(actor.role, ['admin']) &&
                    (actor.branch == null || Number(order.branchid) !== Number(actor.branch)))) {
                    return res.status(404).json({ success: false, error: 'Test order not found' });
               }
               patientId = Number(order.patientid);
          } else {
               if (!roleAllowed(actor.role, ['admin'])) {
                    return res.status(403).json({ success: false, error: 'Patient contact access denied' });
               }
               patientId = reference.patientid;
               const patient = await db('new_patients').where({ patientid: patientId }).first('patientid');
               if (!patient) return res.status(404).json({ success: false, error: 'Patient record not found' });
          }

          const recipients = await getPatientSmsRecipientOptions(db, patientId);
          return res.json({ success: true, data: { patientid: patientId, ...recipients } });
     } catch (error) {
          const errorCode = typeof error === 'object' && error !== null && 'code' in error
               ? String(error.code)
               : 'UNKNOWN';
          logger.error('Unable to load saved patient SMS contacts', {
               tenantId: actor.tenantId,
               code: errorCode,
          });
          return res.status(500).json({ success: false, error: 'Unable to load saved patient contacts' });
     }
}
