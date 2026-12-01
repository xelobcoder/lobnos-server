import { Router } from 'express';
import { requirePlatformFacilityAuthority } from '../../middleware/platformFacilityAuthority';
import { serverMonitoringService, type MonitoringEventFilter } from '../../models/system-admin/ServerMonitoringService';

const router = Router();

function isMonitoringEventFilter(value: unknown): value is MonitoringEventFilter {
     return value === 'all' || value === 'error' || value === 'outage';
}

router.get('/api/v1/platform/monitoring', requirePlatformFacilityAuthority, async (req, res) => {
     const rawPage = req.query.page === undefined ? 1 : Number(req.query.page);
     const rawPageSize = req.query.pageSize ?? req.query.limit ?? 20;
     const pageSize = Number(rawPageSize);
     const rawEventType = req.query.type === undefined ? 'all' : req.query.type;
     if (!Number.isSafeInteger(rawPage) || rawPage < 1 || rawPage > 1_000_000) {
          return res.status(400).json({
               status: 'error',
               statusCode: 400,
               message: 'Page must be an integer between 1 and 1000000',
          });
     }
     if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
          return res.status(400).json({
               status: 'error',
               statusCode: 400,
               message: 'Page size must be an integer between 1 and 100',
          });
     }
     if (!isMonitoringEventFilter(rawEventType)) {
          return res.status(400).json({
               status: 'error',
               statusCode: 400,
               message: 'Type must be all, error, or outage',
          });
     }

     try {
          const result = await serverMonitoringService.dashboard(rawPage, pageSize, rawEventType);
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
