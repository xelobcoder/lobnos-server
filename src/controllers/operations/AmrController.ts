import { Request, Response, NextFunction } from 'express';
import { Workbook } from 'exceljs';
import type { Knex } from 'knex';
import { getAuthUser } from '../../middleware/authority';
import KnexConnection from '../../database/KnexConnections';
import { getAmrEntryData } from '../../models/operations/amr/AmrAstService';
import { calculateAntibiogram, AntibiogramIsolate } from '../../models/operations/amr/AntibiogramCalculations';
import { bootstrapAmrTables } from '../../models/operations/amr/AmrBootstrapper';
import { requiresManagerApproval } from '../../models/operations/ManagerApprovalPolicy';
import ResultSettings from '../../models/application/appsettings/result-settings/resultSettings';
import { normalizeRole } from '../../middleware/roles';

function branchOf(req: Request): number {
    const branchId = Number(getAuthUser(req)?.branch);
    if (!Number.isSafeInteger(branchId) || branchId <= 0)
        throw Object.assign(new Error('A branch must be assigned to use AMR surveillance'), { statusCode: 403 });
    return branchId;
}

function validDate(value: unknown, key: string): string {
    const date = String(value ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) ||
        new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)
        throw Object.assign(new Error(`${key} must use YYYY-MM-DD`), { statusCode: 400 });
    return date;
}

function parseFilterId(value: unknown, label: string): number | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0)
        throw Object.assign(new Error(`${label} must be a positive integer`), { statusCode: 400 });
    return id;
}

async function getValidIsolates(db: Knex, tenantId: number, branchId: number, query: Request['query']): Promise<{
    isolates: AntibiogramIsolate[];
    organismNames: Map<number, { name: string; gramClass: string; group: string }>;
    antibioticNames: Map<number, string>;
    awaitingValidation: number;
    awaitingManagerApproval: number;
}> {
    const startDate = validDate(query.startDate, 'startDate');
    const endDate = validDate(query.endDate, 'endDate');
    const minimumTested = Number(query.minimumTested ?? 30);
    if (!Number.isSafeInteger(minimumTested) || minimumTested < 1 || minimumTested > 10000)
        throw Object.assign(new Error('minimumTested must be between 1 and 10,000'), { statusCode: 400 });
    const deduplication = query.deduplication === undefined ? 'first_patient_organism' : String(query.deduplication);
    const intermediate = query.intermediate === undefined ? 'include_in_denominator' : String(query.intermediate);
    if (!['first_patient_organism', 'none'].includes(deduplication) ||
        !['include_in_denominator', 'exclude'].includes(intermediate))
        throw Object.assign(new Error('Invalid antibiogram calculation policy'), { statusCode: 400 });
    const policy = {
        deduplication: deduplication as 'first_patient_organism' | 'none',
        intermediate: intermediate as 'include_in_denominator' | 'exclude',
        minimumTested,
    };
    calculateAntibiogram([], policy, { startDate, endDate });
    const organismFilter = parseFilterId(query.organismId, 'organismId');
    const antibioticFilter = parseFilterId(query.antibioticId, 'antibioticId');
    const gramFilter = query.gramClass ? String(query.gramClass) : undefined;
    if (gramFilter && !['positive', 'negative', 'other', 'unknown'].includes(gramFilter))
        throw Object.assign(new Error('Invalid gramClass filter'), { statusCode: 400 });
    const standardFilter = query.standard ? String(query.standard).trim() : undefined;
    const standardVersionFilter = query.standardVersion ? String(query.standardVersion).trim() : undefined;
    const sampleTypeFilter = query.sampleType ? String(query.sampleType).trim() : undefined;
    if ((standardFilter && standardFilter.length > 60) || (standardVersionFilter && standardVersionFilter.length > 60))
        throw Object.assign(new Error('Standard filters must be 60 characters or less'), { statusCode: 400 });
    if (sampleTypeFilter && sampleTypeFilter.length > 100)
        throw Object.assign(new Error('sampleType must be 100 characters or less'), { statusCode: 400 });

    const managerSettings = await ResultSettings.getResultEntrySettings(tenantId);
    const rows = await db('amr_ast_isolates as isolate')
        .join('amr_organisms as organism', 'organism.id', 'isolate.organism_id')
        .join('amr_ast_results as ast', 'ast.isolate_id', 'isolate.id')
        .join('drugs as antibiotic', 'antibiotic.id', 'ast.antibiotic_id')
        .join('test_ascension as ta', 'ta.id', 'isolate.ascension_id')
        .join('billing as bill', 'bill.billingid', 'ta.billingid')
        .join('dboservices as service', 'service.serviceid', 'ta.serviceid')
        .join('dbotestresultapproval as approval', 'approval.ascensionid', 'ta.id')
        .join('testdetails as paneldetails', 'paneldetails.testid', 'ta.testid')
        .leftJoin('test_ascension_samples as link', function (this: Knex.JoinClause) {
            this.on('link.ascension_id', '=', 'ta.id').andOn('link.sample_id', '=', 'isolate.sample_id');
        })
        .leftJoin('physical_samples as sample', 'sample.id', 'link.sample_id')
        .where('bill.branchid', branchId)
        .whereNull('service.voidedat')
        .whereRaw("COALESCE(service.isDeleted, 0) = 0")
        .whereRaw("LOWER(COALESCE(service.status, 'active')) NOT IN ('cancelled', 'voided')")
        .where(function (this: Knex.QueryBuilder) {
            this.where(function (this: Knex.QueryBuilder) {
                this.where('isolate.specimen_mode', 'tracked').where('sample.status', 'accepted');
            }).orWhere(function (this: Knex.QueryBuilder) {
                this.where('isolate.specimen_mode', 'tracked_bypassed')
                    .whereIn('sample.status', ['collected', 'received', 'accepted'])
                    .where('isolate.specimen_attested', 1)
                    .whereNotNull('isolate.specimen_collected_on');
            }).orWhere(function (this: Knex.QueryBuilder) {
                this.where('isolate.specimen_mode', 'manual_bypassed')
                    .where('isolate.specimen_attested', 1)
                    .whereNotNull('isolate.specimen_collected_on')
                    .whereNotNull('isolate.specimen_type_name');
            });
        })
        .where('paneldetails.hasDrugs', 1)
        .whereRaw('DATE(COALESCE(isolate.specimen_collected_on, sample.collected_at, sample.accepted_at)) BETWEEN ? AND ?', [startDate, endDate])
        .whereNotNull('bill.patientid')
        .modify((builder: Knex.QueryBuilder) => {
            if (organismFilter) builder.where('organism.id', organismFilter);
            if (gramFilter) builder.where('organism.gram_class', gramFilter);
            if (standardFilter) builder.where('isolate.interpretive_standard', standardFilter);
            if (standardVersionFilter) builder.where('isolate.standard_version', standardVersionFilter);
            if (sampleTypeFilter) builder.whereRaw('COALESCE(sample.sample_type_name, isolate.specimen_type_name) = ?', [sampleTypeFilter]);
        })
        .select(
            'isolate.id as isolateId',
            'isolate.ascension_id as ascensionId',
            'isolate.revision',
            'isolate.interpretive_standard as standard',
            'isolate.standard_version as standardVersion',
            'isolate.organism_id as organismId',
            'organism.name as organismName',
            'organism.gram_class as gramClass',
            'organism.organism_group as organismGroup',
            'bill.patientid as patientId',
            'sample.collected_at as sampleCollectedAt',
            'sample.accepted_at as acceptedAt',
            'sample.status as specimenStatus',
            'isolate.specimen_mode as specimenMode',
            'isolate.specimen_type_name as specimenTypeName',
            'isolate.specimen_collected_on as specimenCollectedOn',
            'isolate.specimen_attested as specimenAttested',
            'antibiotic.id as antibioticId',
            'antibiotic.drug as antibioticName',
            'ast.classification',
            'ta.testid as testId',
            'ta.resultEntryEnd as resultEntryEnd',
            'approval.isapproved as isApproved',
            'approval.requires_revalidation as requiresRevalidation',
            'approval.approval_revision as currentRevision',
        )
        .orderByRaw('COALESCE(isolate.specimen_collected_on, sample.collected_at, sample.accepted_at)')
        .limit(50000);

    if (rows.length >= 50000)
        throw Object.assign(new Error('The report exceeds 50,000 AST results. Narrow the date range or add a filter.'), { statusCode: 413 });

    const managerApprovedRevisions = new Set<string>();
    const ascensionIds = [...new Set(rows.map((row: any) => Number(row.ascensionId)))];
    if (ascensionIds.length) {
        const approvalEvents = await db('lab_result_manager_approval_events')
            .whereIn('ascensionid', ascensionIds)
            .select('ascensionid', 'revision');
        for (const row of approvalEvents)
            managerApprovedRevisions.add(`${Number(row.ascensionid)}:${Number(row.revision)}`);
    }

    const grouped = new Map<number, any>();
    const organismNames = new Map<number, { name: string; gramClass: string; group: string }>();
    const antibioticNames = new Map<number, string>();
    const awaitingValidation = new Set<number>();
    const awaitingManagerApproval = new Set<number>();
    for (const row of rows as any[]) {
        const ascensionId = Number(row.ascensionId);
        if (Number(row.revision) !== Number(row.currentRevision)) continue;
        const isolateId = Number(row.isolateId);
        const matchesAntibiotic = !antibioticFilter || Number(row.antibioticId) === antibioticFilter;
        if (!row.resultEntryEnd || Number(row.isApproved) !== 1 ||
            row.requiresRevalidation == null || Number(row.requiresRevalidation) !== 0) {
            if (matchesAntibiotic) awaitingValidation.add(isolateId);
            continue;
        }
        if (requiresManagerApproval(managerSettings, row.testId) &&
            !managerApprovedRevisions.has(`${ascensionId}:${Number(row.revision)}`)) {
            if (matchesAntibiotic) awaitingManagerApproval.add(isolateId);
            continue;
        }
        const dateValue = row.specimenMode === 'tracked'
            ? row.sampleCollectedAt || row.acceptedAt
            : row.specimenCollectedOn;
        if (!dateValue) continue;
        const collectedAt = new Date(dateValue).toISOString();
        let isolate = grouped.get(isolateId);
        if (!isolate) {
            isolate = {
                id: isolateId,
                patientId: Number(row.patientId),
                organismId: Number(row.organismId),
                collectedAt,
                finalAndValidated: true,
                cancelled: false,
                specimenStatus: row.specimenMode === 'tracked' ? row.specimenStatus : 'bypass_attested',
                standard: row.standard,
                standardVersion: row.standardVersion,
                results: [],
            };
            grouped.set(isolateId, isolate);
        }
        isolate.results.push({ antibioticId: Number(row.antibioticId), classification: row.classification });
        organismNames.set(Number(row.organismId), {
            name: row.organismName,
            gramClass: row.gramClass,
            group: row.organismGroup,
        });
        antibioticNames.set(Number(row.antibioticId), row.antibioticName);
    }
    return { isolates: [...grouped.values()], organismNames, antibioticNames,
        awaitingValidation: awaitingValidation.size, awaitingManagerApproval: awaitingManagerApproval.size };
}

export async function getAmrEntryHandler(req: Request, res: Response, next: NextFunction) {
    try {
        const actor = getAuthUser(req)!;
        const branchId = branchOf(req);
        const ascensionId = Number(req.params.ascensionid);
        if (!Number.isSafeInteger(ascensionId) || ascensionId <= 0)
            return res.status(400).json({ success: false, message: 'A valid ordered test is required' });
        const db = await KnexConnection(actor.tenantId);
        const order = await db('test_ascension as ta')
            .join('billing as bill', 'bill.billingid', 'ta.billingid')
            .join('testdetails as paneldetails', 'paneldetails.testid', 'ta.testid')
            .where({ 'ta.id': ascensionId })
            .select('ta.id', 'ta.testid', 'ta.billingid', 'bill.patientid', 'bill.branchid', 'paneldetails.hasDrugs')
            .first();
        if (!order || Number(order.branchid) !== branchId) return res.status(403).json({ success: false, message: 'AMR access denied' });
        if (Number(order.hasDrugs) !== 1) return res.status(409).json({ success: false, message: 'Isolate susceptibility entry is not enabled for this test' });
        const workflowSettings = await db('applicationsettings').where({ keyid: 1 }).first('byPassCollection', 'byPassSampleValidation');
        const collectionBypassed = Number(workflowSettings?.byPassCollection) === 1;
        const validationBypassed = Number(workflowSettings?.byPassSampleValidation) === 1;
        const [samples, organisms, antibiotics, specimenTypes, current] = await Promise.all([
            db('test_ascension_samples as link')
                .join('physical_samples as sample', 'sample.id', 'link.sample_id')
                .where('link.ascension_id', ascensionId)
                .whereIn('sample.status', validationBypassed ? ['accepted', 'collected', 'received'] : ['accepted'])
                .where({ 'sample.billingid': order.billingid, 'sample.patientid': order.patientid })
                .select('sample.id', 'sample.sample_uid', 'sample.sample_type_name', 'sample.collected_at', 'sample.sample_type_id', 'sample.status')
                .orderBy('sample.accepted_at', 'desc'),
            db('amr_organisms').where({ active: 1 }).select('id', 'code', 'name', 'gram_class', 'organism_group').orderBy('name'),
            db('drugs as d')
                .join('drugscategory as c', 'c.id', 'd.category')
                .whereRaw('LOWER(c.categoryName) = ?', ['antibiotics'])
                .select('d.id', 'd.drug as name')
                .orderBy('d.drug'),
            collectionBypassed && validationBypassed
                ? db('sampletype').select('id', 'name').orderBy('name')
                : Promise.resolve([]),
            getAmrEntryData(db, ascensionId),
        ]);
        res.setHeader('Cache-Control', 'private, no-store');
        return res.json({
            success: true,
            data: {
                specimens: samples.map(sample => ({
                    id: Number(sample.id),
                    label: [sample.sample_uid, sample.sample_type_name].filter(Boolean).join(' - '),
                    status: sample.status,
                    sampleTypeId: sample.sample_type_id == null ? '' : Number(sample.sample_type_id),
                })),
                workflow: {
                    collectionBypassed,
                    validationBypassed,
                    manualSpecimenCaptureAllowed: collectionBypassed && validationBypassed,
                },
                specimenTypes: specimenTypes.map((type: any) => ({ id: Number(type.id), name: type.name })),
                organisms: organisms.map(organism => ({ ...organism, id: Number(organism.id) })),
                antibiotics: antibiotics.map(antibiotic => ({ id: Number(antibiotic.id), name: antibiotic.name })),
                ...current,
            },
        });
    } catch (error) {
        return next(error);
    }
}

export async function getAmrOrganismsHandler(req: Request, res: Response, next: NextFunction) {
    try {
        const actor = getAuthUser(req)!;
        const db = await KnexConnection(actor.tenantId);
        await bootstrapAmrTables(db);
        const organisms = await db('amr_organisms')
            .select('id', 'code', 'name', 'gram_class', 'organism_group', 'active', 'created_at')
            .orderBy('name');
        return res.json({ success: true, data: organisms });
    } catch (error) {
        return next(error);
    }
}

export async function getAmrCatalogueHandler(req: Request, res: Response, next: NextFunction) {
    try {
        const actor = getAuthUser(req)!;
        const branchId = branchOf(req);
        const db = await KnexConnection(actor.tenantId);
        const [organisms, antibiotics, sampleTypes, attestedSampleTypes] = await Promise.all([
            db('amr_organisms')
                .select('id', 'code', 'name', 'gram_class', 'organism_group', 'active')
                .orderBy('name'),
            db('drugs as d')
                .join('drugscategory as c', 'c.id', 'd.category')
                .whereRaw('LOWER(c.categoryName) = ?', ['antibiotics'])
                .select('d.id', 'd.drug as name')
                .orderBy('d.drug'),
            db('physical_samples as sample')
                .join('billing as bill', 'bill.billingid', 'sample.billingid')
                .where('bill.branchid', branchId)
                .where('sample.status', 'accepted')
                .whereNotNull('sample.sample_type_name')
                .distinct('sample.sample_type_name')
                .orderBy('sample.sample_type_name'),
            db('amr_ast_isolates')
                .whereIn('specimen_mode', ['tracked_bypassed', 'manual_bypassed'])
                .whereNotNull('specimen_type_name')
                .distinct('specimen_type_name')
                .orderBy('specimen_type_name'),
        ]);
        return res.json({
            success: true,
            data: {
                organisms: organisms.map(item => ({ ...item, id: Number(item.id) })),
                antibiotics: antibiotics.map(item => ({ id: Number(item.id), name: item.name })),
                sampleTypes: [...new Set([
                    ...sampleTypes.map(item => item.sample_type_name),
                    ...attestedSampleTypes.map(item => item.specimen_type_name),
                ])].sort(),
            },
        });
    } catch (error) {
        return next(error);
    }
}

export async function saveAmrOrganismHandler(req: Request, res: Response, next: NextFunction) {
    try {
        const actor = getAuthUser(req)!;
        if (!['admin', 'manager'].includes(normalizeRole(actor.role)))
            return res.status(403).json({ success: false, message: 'Only administrators and managers can manage the organism catalogue' });
        const code = String(req.body?.code ?? '').trim().toUpperCase();
        const name = String(req.body?.name ?? '').trim();
        const gramClass = String(req.body?.gramClass ?? 'unknown');
        const organismGroup = String(req.body?.organismGroup ?? 'bacteria');
        if (!/^[A-Z0-9][A-Z0-9._-]{1,59}$/.test(code) || !name || name.length > 180)
            return res.status(400).json({ success: false, message: 'Enter a valid organism code and name' });
        if (!['positive', 'negative', 'other', 'unknown'].includes(gramClass) ||
            !['bacteria', 'fungi', 'other'].includes(organismGroup))
            return res.status(400).json({ success: false, message: 'Select valid organism classifications' });
        const db = await KnexConnection(actor.tenantId);
        await bootstrapAmrTables(db);
        const created = await db.transaction(async trx => {
            const duplicate = await trx('amr_organisms')
                .whereRaw('LOWER(code) = ? OR LOWER(name) = ?', [code.toLowerCase(), name.toLowerCase()])
                .first('id');
            if (duplicate) throw Object.assign(new Error('An organism with this code or name already exists'), { statusCode: 409 });
            const [id] = await trx('amr_organisms').insert({
                code, name, gram_class: gramClass, organism_group: organismGroup, created_by: actor.employeeid,
            });
            const snapshot = { id: Number(id), code, name, gram_class: gramClass, organism_group: organismGroup, active: 1 };
            await trx('amr_organism_audit').insert({
                organism_id: Number(id), actor_employeeid: actor.employeeid, action: 'created',
                snapshot: JSON.stringify(snapshot),
            });
            return snapshot;
        });
        return res.status(201).json({ success: true, data: created });
    } catch (error) {
        return next(error);
    }
}

export async function updateAmrOrganismHandler(req: Request, res: Response, next: NextFunction) {
    try {
        const actor = getAuthUser(req)!;
        if (!['admin', 'manager'].includes(normalizeRole(actor.role)))
            return res.status(403).json({ success: false, message: 'Only administrators and managers can manage the organism catalogue' });
        const id = Number(req.params.id);
        const active = req.body?.active;
        if (!Number.isSafeInteger(id) || id <= 0 || ![true, false, 0, 1].includes(active))
            return res.status(400).json({ success: false, message: 'Provide a valid organism and active state' });
        const db = await KnexConnection(actor.tenantId);
        const updated = await db.transaction(async trx => {
            const organism = await trx('amr_organisms').where({ id }).forUpdate().first();
            if (!organism) return false;
            const nextActive = Number(Boolean(active));
            if (Number(organism.active) !== nextActive) {
                await trx('amr_organisms').where({ id }).update({ active: nextActive });
                await trx('amr_organism_audit').insert({
                    organism_id: id,
                    actor_employeeid: actor.employeeid,
                    action: nextActive ? 'activated' : 'deactivated',
                    snapshot: JSON.stringify({ ...organism, active: nextActive }),
                });
            }
            return true;
        });
        if (!updated) return res.status(404).json({ success: false, message: 'Organism not found' });
        return res.json({ success: true, message: 'Organism availability updated' });
    } catch (error) {
        return next(error);
    }
}

export async function getAmrAntibiogramHandler(req: Request, res: Response, next: NextFunction) {
    try {
        const actor = getAuthUser(req)!;
        const branchId = branchOf(req);
        const db = await KnexConnection(actor.tenantId);
        const data = await getValidIsolates(db, actor.tenantId, branchId, req.query);
        const antibioticFilter = parseFilterId(req.query.antibioticId, 'antibioticId');
        const startDate = String(req.query.startDate);
        const endDate = String(req.query.endDate);
        const policy = {
            deduplication: (req.query.deduplication === undefined ? 'first_patient_organism' : String(req.query.deduplication)) as 'first_patient_organism' | 'none',
            intermediate: (req.query.intermediate === undefined ? 'include_in_denominator' : String(req.query.intermediate)) as 'include_in_denominator' | 'exclude',
            minimumTested: Number(req.query.minimumTested ?? 30),
        };
        const standards = new Map<string, AntibiogramIsolate[]>();
        for (const isolate of data.isolates) {
            const source = isolate as any;
            const key = `${source.standard}\u0000${source.standardVersion}`;
            const group = standards.get(key) || [];
            group.push(isolate);
            standards.set(key, group);
        }
        const cohorts = [...standards.entries()].map(([key, isolates]) => {
            const [standard, standardVersion] = key.split('\u0000');
            const result = calculateAntibiogram(isolates, policy, { startDate, endDate });
            return {
                standard, standardVersion, ...result,
                cells: result.cells.filter(cell => !antibioticFilter || cell.antibioticId === antibioticFilter).map(cell => ({
                    ...cell,
                    susceptible: cell.belowThreshold ? null : cell.susceptible,
                    intermediate: cell.belowThreshold ? null : cell.intermediate,
                    resistant: cell.belowThreshold ? null : cell.resistant,
                    tested: cell.belowThreshold ? null : cell.tested,
                    denominator: cell.belowThreshold ? null : cell.denominator,
                    organism: data.organismNames.get(cell.organismId)?.name ?? `Organism ${cell.organismId}`,
                    antibiotic: data.antibioticNames.get(cell.antibioticId) ?? `Antibiotic ${cell.antibioticId}`,
                    gramClass: data.organismNames.get(cell.organismId)?.gramClass,
                    organismGroup: data.organismNames.get(cell.organismId)?.group,
                })),
            };
        });
        const response = {
            period: { startDate, endDate },
            branchId,
            policy,
            count: data.isolates.length,
            awaitingValidation: data.awaitingValidation,
            awaitingManagerApproval: data.awaitingManagerApproval,
            cohorts,
        };
        res.setHeader('Cache-Control', 'private, no-store');
        if (req.query.format === 'xlsx') {
            const workbook = new Workbook();
            const sheet = workbook.addWorksheet('Antibiogram');
            sheet.columns = [
                { header: 'Interpretive standard', key: 'standard', width: 22 },
                { header: 'Standard version', key: 'standardVersion', width: 18 },
                { header: 'Organism', key: 'organism', width: 32 },
                { header: 'Gram class', key: 'gramClass', width: 16 },
                { header: 'Antibiotic', key: 'antibiotic', width: 28 },
                { header: 'Susceptible (S)', key: 'susceptible', width: 18 },
                { header: 'Intermediate (I)', key: 'intermediate', width: 18 },
                { header: 'Resistant (R)', key: 'resistant', width: 18 },
                { header: 'Tested (S + I + R)', key: 'tested', width: 22 },
                { header: 'Susceptibility denominator', key: 'denominator', width: 26 },
                { header: 'Susceptible %', key: 'susceptiblePercent', width: 18 },
                { header: 'Below threshold', key: 'belowThreshold', width: 18 },
            ];
            for (const cohort of cohorts) {
                for (const cell of cohort.cells) sheet.addRow({
                    standard: cohort.standard,
                    standardVersion: cohort.standardVersion,
                    ...cell,
                    susceptiblePercent: cell.susceptiblePercent == null
                        ? (cell.belowThreshold ? 'Suppressed' : 'Not applicable')
                        : Number(cell.susceptiblePercent.toFixed(1)),
                    belowThreshold: cell.belowThreshold ? 'Yes' : 'No',
                });
            }
            sheet.getRow(1).font = { bold: true };
            sheet.views = [{ state: 'frozen', ySplit: 1 }];
            const content = await workbook.xlsx.writeBuffer();
            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', 'attachment; filename="pls-amr-antibiogram.xlsx"');
            return res.send(Buffer.from(content));
        }
        return res.json({ success: true, data: response });
    } catch (error) {
        return next(error);
    }
}
