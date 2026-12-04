import { Router } from 'express';
import { ZodError } from 'zod';
import KnexConnection from '../../database/KnexConnections';
import logger from '../../hooks/logger';
import { getAuthUser } from '../../middleware/authority';
import { roleAllowed } from '../../middleware/roles';
import { checkTokenExists } from '../../middleware/validateTenancy';
import { listResearchTests, researchQuery } from '../../models/research/ResearchQuery';

const researchRouter = Router();
researchRouter.use('/api/v1/operations/research', checkTokenExists, (req, res, next) => {
     const actor = getAuthUser(req);
     if (!actor) return res.status(401).json({ status: 'error', statusCode: 401, message: 'Authentication required' });
     if (!roleAllowed(actor.role, ['admin', 'manager', 'head_of_laboratory']) ||
          Number(req.query.tenantId) !== actor.tenantId || !Number.isSafeInteger(actor.branch) || Number(actor.branch) <= 0)
          return res.status(403).json({ status: 'error', statusCode: 403, message: 'Research access requires an authorized laboratory role and assigned branch' });
     return next();
});

function failure(res: import('express').Response, error: unknown) {
     const status = error instanceof ZodError ? 400 : Number((error as { statusCode?: number })?.statusCode) || 500;
     const message = error instanceof ZodError ? error.issues[0]?.message || 'Invalid request'
          : status < 500 && error instanceof Error ? error.message : 'Research request failed';
     if (status >= 500) logger.error('[Research] Request failed', { error: error instanceof Error ? error.message : String(error) });
     return res.status(status).json({ status: 'error', statusCode: status, message });
}

researchRouter.get('/api/v1/operations/research/tests', async (req, res) => {
     try {
          const actor = getAuthUser(req)!;
          const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
          if (search.length > 100) return res.status(400).json({ status: 'error', statusCode: 400, message: 'Search is too long' });
          const db = await KnexConnection(actor.tenantId);
          const tests = await listResearchTests(db, search);
          return res.json({ status: 'success', statusCode: 200, data: { tests } });
     } catch (error) { return failure(res, error); }
});

researchRouter.post('/api/v1/operations/research/results/query', async (req, res) => {
     const actor = getAuthUser(req)!;
     let db: Awaited<ReturnType<typeof KnexConnection>> | undefined;
     try {
          db = await KnexConnection(actor.tenantId);
          const data = await researchQuery(db, actor, req.body);
          return res.json({ status: 'success', statusCode: 200, data });
     } catch (error) {
          if (db) {
               try {
                    await db('pls_research_audit').insert({
                         employeeid: actor.employeeid, branchid: actor.branch, action: 'query',
                         status: 'failed', filters_json: '{}',
                    });
               } catch (auditError) {
                    logger.error('[Research] Could not audit failed query', { error: auditError instanceof Error ? auditError.message : String(auditError) });
               }
          }
          return failure(res, error);
     }
});

export default researchRouter;
