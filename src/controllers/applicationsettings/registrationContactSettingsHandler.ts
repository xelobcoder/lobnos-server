import { Request, Response } from 'express';
import { getAuthUser } from '../../middleware/authority';
import logger from '../../hooks/logger';
import ApplicationSettings from '../../models/application/appsettings/appset';

const appSettings = new ApplicationSettings();

function getTenantId(req: Request, res: Response): number | undefined {
     const actor = getAuthUser(req);
     if (!actor) {
          res.status(401).json({ status: 'error', statusCode: 401, message: 'Authentication required' });
          return undefined;
     }
     if (!Number.isSafeInteger(actor.tenantId) || actor.tenantId <= 0) {
          res.status(400).json({ status: 'error', statusCode: 400, message: 'Invalid tenantId' });
          return undefined;
     }
     return actor.tenantId;
}

export async function getRegistrationContactRequirement(req: Request, res: Response) {
     const tenantId = getTenantId(req, res);
     if (tenantId === undefined) return;
     try {
          const requirePatientContactNumber = await appSettings.getRegistrationContactRequirement(tenantId);
          return res.status(200).json({
               status: 'success',
               statusCode: 200,
               result: { requirePatientContactNumber },
          });
     } catch (error) {
          logger.error('Unable to fetch registration contact requirement', error);
          return res.status(500).json({ status: 'error', statusCode: 500, message: 'Unable to load registration contact settings' });
     }
}

export async function updateRegistrationContactRequirement(req: Request, res: Response) {
     const tenantId = getTenantId(req, res);
     if (tenantId === undefined) return;
     const { requirePatientContactNumber } = req.body ?? {};
     if (typeof requirePatientContactNumber !== 'boolean') {
          return res.status(400).json({ status: 'error', statusCode: 400, message: 'requirePatientContactNumber must be a boolean' });
     }
     try {
          const updated = await appSettings.updateRegistrationContactRequirement(tenantId, requirePatientContactNumber);
          if (!updated) {
               return res.status(409).json({ status: 'error', statusCode: 409, message: 'Application settings must be initialized first' });
          }
          return res.status(200).json({
               status: 'success',
               statusCode: 200,
               result: { requirePatientContactNumber },
          });
     } catch (error) {
          logger.error('Unable to update registration contact requirement', error);
          return res.status(500).json({ status: 'error', statusCode: 500, message: 'Unable to save registration contact settings' });
     }
}
