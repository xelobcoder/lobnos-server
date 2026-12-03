import { Request, Response } from 'express';
import KnexConnection from '../../database/KnexConnections';
import { getAuthUser } from '../../middleware/authority';
import logger from '../../hooks/logger';
import { isAmrEnabled, setAmrEnabled } from '../../models/operations/amr/AmrSettings';

export async function getAmrSettings(req: Request, res: Response) {
     const actor = getAuthUser(req);
     if (!actor) return res.status(401).json({ success: false, message: 'Authentication required' });
     try {
          const enabled = await isAmrEnabled(await KnexConnection(actor.tenantId));
          res.setHeader('Cache-Control', 'private, no-store');
          return res.json({ success: true, enabled });
     } catch (error) {
          logger.error('Unable to load AMR settings', error);
          return res.status(500).json({ success: false, message: 'Unable to load AMR settings' });
     }
}

export async function updateAmrSettings(req: Request, res: Response) {
     const actor = getAuthUser(req);
     if (!actor) return res.status(401).json({ success: false, message: 'Authentication required' });
     if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ success: false, message: 'enabled must be a boolean' });
     try {
          await setAmrEnabled(await KnexConnection(actor.tenantId), req.body.enabled);
          return res.json({ success: true, enabled: req.body.enabled });
     } catch (error: any) {
          if (error?.statusCode === 409) return res.status(409).json({ success: false, message: error.message });
          logger.error('Unable to save AMR settings', error);
          return res.status(500).json({ success: false, message: 'Unable to save AMR settings' });
     }
}
