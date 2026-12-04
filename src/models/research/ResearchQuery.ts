import { createHash, createHmac, timingSafeEqual } from 'crypto';
import type { Knex } from 'knex';
import { z } from 'zod';
import type { AuthUser } from '../../middleware/authority';
import { roleAllowed } from '../../middleware/roles';
import { ultrasoundDepartmentCondition } from '../operations/imaging/ImagingResultAuditRepository';
import { loadResearchResultBatch } from './ResearchResultBatch';

export function eligibleResearchTests(db: Knex) {
     const department = ultrasoundDepartmentCondition('dp.department');
     return db('test_panels as tp')
          .leftJoin('departments as dp', 'dp.id', 'tp.category')
          .whereRaw(`(dp.department IS NULL OR NOT ${department.sql})`, department.bindings);
}

export async function listResearchTests(db: Knex, search: string) {
     const query = eligibleResearchTests(db).select('tp.id as id', 'tp.name as name')
          .orderBy('tp.name').orderBy('tp.id').limit(50);
     if (search) query.where(builder => builder.where('tp.name', 'like', `%${search}%`).orWhere('tp.shorttext', 'like', `%${search}%`));
     return query;
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
     const parsed = new Date(`${value}T00:00:00Z`);
     return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value && value < '9999-12-31';
}, 'Invalid date');
const optionalAge = z.union([z.number().int().min(0).max(150), z.null(), z.literal('')]).optional().transform(value => value === '' || value == null ? undefined : value);
const filtersSchema = z.object({
     testId: z.number().int().positive(),
     startDate: date,
     endDate: date,
     gender: z.enum(['male', 'female', 'all', '']).optional().transform(value => value === 'male' || value === 'female' ? value : undefined),
     minAge: optionalAge,
     maxAge: optionalAge,
     includePatientId: z.boolean().default(false),
     purpose: z.string().trim().max(500).optional(),
}).strict().superRefine((value, context) => {
     if (value.startDate > value.endDate) context.addIssue({ code: 'custom', message: 'Start date must not be after end date' });
     if (value.minAge !== undefined && value.maxAge !== undefined && value.minAge > value.maxAge)
          context.addIssue({ code: 'custom', message: 'Minimum age must not exceed maximum age' });
});
export type ResearchFilters = z.output<typeof filtersSchema>;

export function parseResearchQuery(body: unknown, actor: AuthUser) {
     // Keep pagination out of the strict filter object.
     if (!roleAllowed(actor.role, ['admin', 'manager', 'head_of_laboratory']))
          throw Object.assign(new Error('Research access requires an authorized laboratory role'), { statusCode: 403 });
     if (!body || typeof body !== 'object' || Array.isArray(body))
          throw Object.assign(new Error('Invalid research request'), { statusCode: 400 });
     const { cursor, pageSize, ...filterInput } = body as Record<string, unknown>;
     const filters = filtersSchema.parse(filterInput);
     const pagination = z.object({ cursor: z.string().max(2048).nullable().optional(), pageSize: z.number().int().min(1).max(100).default(50) }).strict().parse({ cursor, pageSize });
     if (filters.includePatientId && !roleAllowed(actor.role, ['admin']))
          throw Object.assign(new Error('Only administrators may request identifiable research results'), { statusCode: 403 });
     if (!Number.isSafeInteger(actor.branch) || Number(actor.branch) <= 0)
          throw Object.assign(new Error('A branch must be assigned for research access'), { statusCode: 403 });
     return { filters, ...pagination };
}

function secret(): string {
     const value = process.env.ACCESS_TOKEN_SECRET;
     if (!value) throw new Error('Research pseudonymization is unavailable');
     return value;
}

function signature(payload: string): string {
     return createHmac('sha256', secret()).update(`pls-research-cursor:${payload}`).digest('base64url');
}

function scope(actor: AuthUser, filters: ResearchFilters): string {
     return createHash('sha256').update(JSON.stringify([actor.tenantId, actor.branch, actor.employeeid, filters])).digest('hex');
}

export function encodeResearchCursor(afterId: number, actor: AuthUser, filters: ResearchFilters): string {
     const payload = Buffer.from(JSON.stringify({ afterId, scope: scope(actor, filters) })).toString('base64url');
     return `${payload}.${signature(payload)}`;
}

export function decodeResearchCursor(value: string | null | undefined, actor: AuthUser, filters: ResearchFilters): number | undefined {
     if (!value) return undefined;
     const parts = value.split('.');
     if (parts.length !== 2) throw Object.assign(new Error('Invalid research cursor'), { statusCode: 400 });
     const actual = Buffer.from(parts[1]);
     const expected = Buffer.from(signature(parts[0]));
     if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
          throw Object.assign(new Error('Invalid research cursor'), { statusCode: 400 });
     let parsed: { afterId?: unknown; scope?: unknown };
     try { parsed = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); }
     catch { throw Object.assign(new Error('Invalid research cursor'), { statusCode: 400 }); }
     if (!Number.isSafeInteger(parsed.afterId) || Number(parsed.afterId) <= 0 || parsed.scope !== scope(actor, filters))
          throw Object.assign(new Error('Research cursor does not match these filters'), { statusCode: 400 });
     return Number(parsed.afterId);
}

function pseudonym(actor: AuthUser, patientId: number): string {
     return `Client ${createHmac('sha256', secret()).update(`pls-research-patient:${actor.tenantId}:${patientId}`).digest('hex').slice(0, 20)}`;
}

export async function researchQuery(db: Knex, actor: AuthUser, body: unknown) {
     const { filters, cursor, pageSize } = parseResearchQuery(body, actor);
     secret();
     const afterId = decodeResearchCursor(cursor, actor, filters);
     const test = await eligibleResearchTests(db).where('tp.id', filters.testId).first('tp.id as id', 'tp.name as name');
     if (!test) throw Object.assign(new Error('Investigation not found'), { statusCode: 404 });
     const result = await db.transaction(async trx => {
          const batch = await loadResearchResultBatch(trx, {
               tenantId: actor.tenantId, branchId: Number(actor.branch), ...filters,
               testId: filters.testId, startDate: filters.startDate, endDate: filters.endDate,
               afterId, limit: pageSize,
          });
          await trx('pls_research_audit').insert({
               employeeid: actor.employeeid, branchid: actor.branch, action: 'query',
               status: 'completed', filters_json: JSON.stringify(filters),
          });
          return batch;
     });
     return {
          test: { id: Number(test.id), name: String(test.name) },
          columns: result.columns.map(column => ({ id: column.id, name: column.name, units: column.units ?? null })),
          rows: result.rows.map(row => ({
               clientId: filters.includePatientId ? row.fullpatientid || 'Patient ID unavailable' : pseudonym(actor, row.patientid),
               gender: row.gender, age: row.age, ageUnit: row.ageUnit, ageSource: row.ageSource, accession: row.ascensionid,
               orderedAt: row.orderedAt, values: row.values, rangeAssessments: row.rangeAssessments,
          })),
          total: result.total,
          nextCursor: result.nextCursor === null ? null : encodeResearchCursor(result.nextCursor, actor, filters),
     };
}
