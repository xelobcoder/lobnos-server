import { NextFunction, Request, Response } from 'express';
import KnexConnection from '../database/KnexConnections';
import logger from '../hooks/logger';
import { isAmrEnabled } from '../models/operations/amr/AmrSettings';
import { getAuthUser } from './authority';

export async function requireAmrEnabled(req: Request, res: Response, next: NextFunction) {
     const actor = getAuthUser(req);
     if (!actor) return res.status(401).json({ success: false, message: 'Authentication required' });
     try {
          if (!await isAmrEnabled(await KnexConnection(actor.tenantId))) {
               return res.status(403).json({ success: false, code: 'AMR_DISABLED', message: 'AMR surveillance is disabled by your administrator.' });
          }
          return next();
     } catch (error) {
          logger.error('Unable to check AMR settings', error);
          return res.status(500).json({ success: false, message: 'Unable to check AMR settings' });
     }
}
