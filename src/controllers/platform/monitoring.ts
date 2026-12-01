import { Router } from 'express';
import { requirePlatformFacilityAuthority } from '../../middleware/platformFacilityAuthority';
import { serverMonitoringService } from '../../models/system-admin/ServerMonitoringService';

const router = Router();

router.get('/api/v1/platform/monitoring', requirePlatformFacilityAuthority, async (req, res) => {
     const rawLimit = req.query.limit === undefined ? 100 : Number(req.query.limit);
     if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
          return res.status(400).json({
               status: 'error',
               statusCode: 400,
               message: 'Limit must be an integer between 1 and 100',
          });
     }

     try {
          const result = await serverMonitoringService.dashboard(rawLimit);
          return res.json({ status: 'success', statusCode: 200, result });
     } catch (error: any) {
          const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : 'MONITORING_QUERY_FAILED';
          process.stderr.write(`[platform-monitoring] dashboard query failed (${code})\n`);
          return res.status(503).json({
               status: 'error',
               statusCode: 503,
               code: 'MONITORING_UNAVAILABLE',
               message: 'Server monitoring data is temporarily unavailable.',
          });
     }
});

export default router;
