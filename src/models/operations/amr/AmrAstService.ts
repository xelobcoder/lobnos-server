import type { Knex } from 'knex';

export type AmrClassification = 'S' | 'I' | 'R' | 'not_tested' | 'not_applicable' | 'pending';
export type AmrSpecimenMode = 'tracked' | 'tracked_bypassed' | 'manual_bypassed';
export type AmrIsolateSubmission = {
    sampleId: number | null;
    specimenMode: AmrSpecimenMode;
    specimenTypeId: number | null;
    specimenTypeName: string | null;
    specimenCollectedOn: string | null;
    specimenAttested: boolean;
    organismId: number;
    identificationMethod: string;
    astMethod: string;
    interpretiveStandard: string;
    standardVersion: string;
    results: Array<{
        antibioticId: number;
        micValue: string | null;
        micOperator: '' | '<' | '<=' | '>' | '>=' | null;
        micUnit: string | null;
        zoneDiameterMm: string | null;
        classification: AmrClassification;
    }>;
};
export type AmrAstSubmission = AmrIsolateSubmission[];

const classifications = new Set<AmrClassification>(['S', 'I', 'R', 'not_tested', 'not_applicable', 'pending']);
const micOperators = new Set(['', '<', '<=', '>', '>=']);

function fail(message: string, statusCode = 400): never {
    throw Object.assign(new Error(message), { statusCode });
}

function boundedText(value: unknown, label: string, maxLength: number): string {
    const text = String(value ?? '').trim();
    if (!text || text.length > maxLength) fail(`${label} is required and must be at most ${maxLength} characters`);
    return text;
}

function optionalMeasurement(value: unknown, label: string, maximum: number, precision: number): string | null {
    if (value === undefined || value === null || String(value).trim() === '') return null;
    const normalized = String(value).trim();
    const decimal = /^(\d+)(?:\.(\d+))?$/.exec(normalized);
    if (!decimal || (decimal[2] || '').length > precision) fail(`${label} must be a non-negative number with at most ${precision} decimal places`);
    const number = Number(normalized);
    if (!Number.isFinite(number) || number < 0 || number > maximum) fail(`${label} must be a valid non-negative measurement`);
    const whole = decimal[1].replace(/^0+(?=\d)/, '');
    const fraction = (decimal[2] || '').replace(/0+$/, '');
    return fraction ? `${whole}.${fraction}` : whole;
}

function positiveId(value: unknown, label: string): number {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) fail(`${label} must be a valid identifier`);
    return id;
}

function validCollectionDate(value: unknown, label: string): string {
    const date = String(value ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) ||
        new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)
        fail(`${label} must be a valid date in YYYY-MM-DD format`);
    return date;
}

function storedDate(value: unknown): string | null {
    if (value == null) return null;
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    return String(value).slice(0, 10);
}

export async function normalizeAndValidateAmrSubmission(
    trx: Knex.Transaction,
    ascensionId: number,
    testId: number,
    submission: unknown,
): Promise<AmrAstSubmission> {
    if (!Array.isArray(submission) || submission.length > 10) fail('Provide no more than 10 isolates for an ordered test');
    const test = await trx('testdetails').where({ testid: testId }).first('hasDrugs');
    if (!test || Number(test.hasDrugs) !== 1) fail('Isolate susceptibility entry is not enabled for this test', 403);
    const settings = await trx('applicationsettings').where({ keyid: 1 }).first('byPassCollection', 'byPassSampleValidation');
    const collectionBypassed = Number(settings?.byPassCollection) === 1;
    const validationBypassed = Number(settings?.byPassSampleValidation) === 1;
    const manualSpecimenCaptureAllowed = collectionBypassed && validationBypassed;
    const normalized: AmrAstSubmission = [];
    const manualSpecimenTypeIds = new Set<number>();

    for (const [index, raw] of submission.entries()) {
        if (!raw || typeof raw !== 'object') fail(`Isolate ${index + 1} is invalid`);
        const isolate = raw as Record<string, unknown>;
        const hasSampleId = isolate.sampleId !== undefined && isolate.sampleId !== null && String(isolate.sampleId).trim() !== '';
        const sampleId = hasSampleId ? positiveId(isolate.sampleId, `Isolate ${index + 1} specimen`) : null;
        const organismId = positiveId(isolate.organismId, `Isolate ${index + 1} organism`);
        const identificationMethod = boundedText(isolate.identificationMethod, 'Identification method', 100);
        const astMethod = boundedText(isolate.astMethod, 'AST method', 100);
        const interpretiveStandard = boundedText(isolate.interpretiveStandard, 'Interpretive standard', 60);
        if (interpretiveStandard.toLowerCase() === 'other') fail('Enter the actual name of the interpretive standard');
        const standardVersion = boundedText(isolate.standardVersion, 'Interpretive standard version', 60);
        const specimenAttested = isolate.specimenAttested === true;
        const specimenMode: AmrSpecimenMode = sampleId === null ? 'manual_bypassed' : 'tracked';
        let specimenTypeId: number | null = null;
        let specimenTypeName: string | null = null;
        let specimenCollectedOn: string | null = null;
        if (sampleId === null) {
            if (!manualSpecimenCaptureAllowed)
                fail('A tracked specimen is required unless both collection and sample validation are bypassed', 409);
            if (!specimenAttested)
                fail('Confirm that a physical specimen was collected before recording AST data');
            specimenTypeId = positiveId(isolate.specimenTypeId, `Isolate ${index + 1} specimen type`);
            specimenCollectedOn = validCollectionDate(isolate.specimenCollectedOn, `Isolate ${index + 1} specimen collection date`);
            manualSpecimenTypeIds.add(specimenTypeId);
        }
        if (!Array.isArray(isolate.results) || isolate.results.length < 1 || isolate.results.length > 100)
            fail('Each isolate must have between 1 and 100 antimicrobial results');

        const resultIds = new Set<number>();
        const results: AmrIsolateSubmission['results'] = [];
        for (const [resultIndex, rawResult] of isolate.results.entries()) {
            if (!rawResult || typeof rawResult !== 'object') fail(`Isolate ${index + 1}, antimicrobial ${resultIndex + 1} is invalid`);
            const result = rawResult as Record<string, unknown>;
            const antibioticId = positiveId(result.antibioticId, 'Antibiotic');
            if (resultIds.has(antibioticId)) fail('An antibiotic can be recorded only once per isolate');
            resultIds.add(antibioticId);
            const classification = String(result.classification) as AmrClassification;
            if (!classifications.has(classification)) fail('Invalid AST classification');
            const micValue = optionalMeasurement(result.micValue, 'MIC', 99999999.9999, 4);
            const micOperatorValue = result.micOperator == null ? null : String(result.micOperator);
            if (micOperatorValue !== null && !micOperators.has(micOperatorValue)) fail('Invalid MIC operator');
            const micOperator = micOperatorValue ? micOperatorValue as AmrIsolateSubmission['results'][number]['micOperator'] : null;
            const micUnit = result.micUnit == null || String(result.micUnit).trim() === ''
                ? null : boundedText(result.micUnit, 'MIC unit', 20);
            const zoneDiameterMm = optionalMeasurement(result.zoneDiameterMm, 'Zone diameter', 100, 2);
            if (!micValue && (micOperator || micUnit)) fail('MIC operator and unit require a MIC value');
            if (classification === 'S' || classification === 'I' || classification === 'R') {
                if (!micValue && !zoneDiameterMm) fail('Susceptibility classifications require a MIC or zone measurement');
            }
            results.push({ antibioticId, micValue, micOperator, micUnit, zoneDiameterMm, classification });
        }

        normalized.push({
            sampleId, specimenMode, specimenTypeId, specimenTypeName, specimenCollectedOn,
            specimenAttested,
            organismId, identificationMethod, astMethod, interpretiveStandard, standardVersion, results,
        });
    }

    if (!normalized.length) return normalized;
    const sampleIds = [...new Set(normalized.map(item => item.sampleId).filter((id): id is number => id !== null))];
    const validSamples = sampleIds.length
        ? await trx('test_ascension_samples as link')
            .join('physical_samples as sample', 'sample.id', 'link.sample_id')
            .join('test_ascension as ta', 'ta.id', 'link.ascension_id')
            .join('billing as bill', 'bill.billingid', 'ta.billingid')
            .where('link.ascension_id', ascensionId)
            .whereIn('sample.id', sampleIds)
            .whereIn('sample.status', validationBypassed ? ['accepted', 'collected', 'received'] : ['accepted'])
            .whereRaw('sample.patientid = bill.patientid AND sample.billingid = ta.billingid')
            .select('sample.id', 'sample.status', 'sample.sample_type_id', 'sample.sample_type_name')
        : [];
    if (validSamples.length !== sampleIds.length)
        fail(validationBypassed
            ? 'Every tracked isolate must link to a specimen for this ordered test'
            : 'Every isolate must be linked to an accepted specimen for this ordered test', 409);
    const samplesById = new Map(validSamples.map((sample: any) => [Number(sample.id), sample]));
    for (const [index, isolate] of normalized.entries()) {
        if (isolate.sampleId === null) continue;
        const sample = samplesById.get(isolate.sampleId) as any;
        const sampleStatus = String(sample.status);
        isolate.specimenTypeId = sample.sample_type_id == null ? null : Number(sample.sample_type_id);
        isolate.specimenTypeName = sample.sample_type_name == null ? null : String(sample.sample_type_name);
        if (sampleStatus !== 'accepted') {
            if (!validationBypassed || !['collected', 'received'].includes(sampleStatus))
                fail('Only accepted specimens can be used unless sample validation is bypassed', 409);
            if (!isolate.specimenAttested)
                fail('Confirm that the tracked specimen was physically collected and tested');
            if (!isolate.specimenTypeName)
                fail('A specimen type is required for a specimen whose validation was bypassed');
            const rawIsolate = submission[index] as Record<string, unknown>;
            isolate.specimenCollectedOn = validCollectionDate(rawIsolate?.specimenCollectedOn, 'Specimen collection date');
            isolate.specimenMode = 'tracked_bypassed';
        } else isolate.specimenAttested = false;
    }

    if (manualSpecimenTypeIds.size) {
        const specimenTypes = await trx('sampletype').whereIn('id', [...manualSpecimenTypeIds]).select('id', 'name');
        if (specimenTypes.length !== manualSpecimenTypeIds.size) fail('Select a valid specimen type from the catalogue');
        const specimenNames = new Map(specimenTypes.map((row: any) => [Number(row.id), String(row.name)]));
        for (const isolate of normalized) {
            if (isolate.specimenMode === 'manual_bypassed')
                isolate.specimenTypeName = specimenNames.get(isolate.specimenTypeId as number) || null;
        }
    }

    const organismIds = [...new Set(normalized.map(item => item.organismId))];
    const validOrganisms = await trx('amr_organisms').whereIn('id', organismIds).where({ active: 1 }).select('id');
    if (validOrganisms.length !== organismIds.length) fail('An organism is no longer available for use', 409);
    const antibioticIds = [...new Set(normalized.flatMap(item => item.results.map(result => result.antibioticId)))];
    const validAntibiotics = await trx('drugs as d')
        .join('drugscategory as c', 'c.id', 'd.category')
        .whereIn('d.id', antibioticIds)
        .whereRaw('LOWER(c.categoryName) = ?', ['antibiotics'])
        .select('d.id');
    if (validAntibiotics.length !== antibioticIds.length) fail('Select antibiotics from the existing Antibiotics catalogue');
    return normalized;
}

export async function saveAmrAstSnapshot(
    trx: Knex.Transaction,
    ascensionId: number,
    revision: number,
    employeeId: number,
    normalized: AmrAstSubmission | undefined,
): Promise<void> {
    const action = normalized === undefined ? 'carried_forward' : 'saved';
    const sourceRevision = revision - 1;
    let isolates: any[];
    let resultsByIsolate: Map<number, any[]>;
    let snapshot = normalized;

    if (normalized === undefined) {
        isolates = await trx('amr_ast_isolates').where({ ascension_id: ascensionId, revision: sourceRevision });
        const sourceIds = isolates.map(row => Number(row.id));
        const results = sourceIds.length
            ? await trx('amr_ast_results').whereIn('isolate_id', sourceIds)
            : [];
        resultsByIsolate = new Map<number, any[]>();
        for (const result of results) {
            const group = resultsByIsolate.get(Number(result.isolate_id)) || [];
            group.push(result);
            resultsByIsolate.set(Number(result.isolate_id), group);
        }
        snapshot = isolates.map(isolate => ({
            sampleId: isolate.sample_id == null ? null : Number(isolate.sample_id),
            specimenMode: isolate.specimen_mode || 'tracked',
            specimenTypeId: isolate.specimen_type_id == null ? null : Number(isolate.specimen_type_id),
            specimenTypeName: isolate.specimen_type_name || null,
            specimenCollectedOn: storedDate(isolate.specimen_collected_on),
            specimenAttested: Number(isolate.specimen_attested) === 1,
            organismId: Number(isolate.organism_id),
            identificationMethod: isolate.identification_method,
            astMethod: isolate.ast_method,
            interpretiveStandard: isolate.interpretive_standard,
            standardVersion: isolate.standard_version,
            results: (resultsByIsolate.get(Number(isolate.id)) || []).map(result => ({
                antibioticId: Number(result.antibiotic_id),
                micValue: result.mic_value == null ? null : String(result.mic_value),
                micOperator: result.mic_operator,
                micUnit: result.mic_unit,
                zoneDiameterMm: result.zone_diameter_mm == null ? null : String(result.zone_diameter_mm),
                classification: result.classification,
            })),
        }));
    }

    for (const [index, isolate] of (snapshot || []).entries()) {
        const [created] = await trx('amr_ast_isolates').insert({
            ascension_id: ascensionId,
            revision,
            isolate_number: index + 1,
            sample_id: isolate.sampleId,
            specimen_mode: isolate.specimenMode,
            specimen_type_id: isolate.specimenTypeId,
            specimen_type_name: isolate.specimenTypeName,
            specimen_collected_on: isolate.specimenCollectedOn,
            specimen_attested: isolate.specimenAttested,
            organism_id: isolate.organismId,
            identification_method: isolate.identificationMethod,
            ast_method: isolate.astMethod,
            interpretive_standard: isolate.interpretiveStandard,
            standard_version: isolate.standardVersion,
            recorded_by: employeeId,
        });
        const isolateId = Number(created);
        if (isolate.results.length) {
            await trx('amr_ast_results').insert(isolate.results.map(result => ({
                isolate_id: isolateId,
                antibiotic_id: result.antibioticId,
                mic_value: result.micValue,
                mic_operator: result.micOperator || null,
                mic_unit: result.micUnit,
                zone_diameter_mm: result.zoneDiameterMm,
                classification: result.classification,
            })));
        }
    }
    await trx('amr_ast_audit').insert({
        ascension_id: ascensionId,
        revision,
        actor_employeeid: employeeId,
        action,
        snapshot: JSON.stringify(snapshot),
    });
}

export async function getAmrEntryData(
    db: Knex, ascensionId: number,
    options: { expectedRevision?: number; includeAuditHistory?: boolean } = {},
) {
    const revision = await db('dbotestresultapproval').where({ ascensionid: ascensionId }).first('approval_revision');
    if (!revision) fail('Result approval record not found', 404);
    if (options.expectedRevision !== undefined && Number(revision.approval_revision || 0) !== options.expectedRevision)
        fail('The result changed while the review was loading. Reload before validating.', 409);
    const isolates = await db('amr_ast_isolates as i')
        .join('amr_organisms as o', 'o.id', 'i.organism_id')
        .leftJoin('physical_samples as s', 's.id', 'i.sample_id')
        .where({ 'i.ascension_id': ascensionId, 'i.revision': Number(revision.approval_revision || 0) })
        .select('i.*', 'o.name as organism_name', 's.sample_uid', 's.sample_type_name');
    const isolateIds = isolates.map(row => Number(row.id));
    const results = isolateIds.length
        ? await db('amr_ast_results as r').join('drugs as d', 'd.id', 'r.antibiotic_id')
            .whereIn('r.isolate_id', isolateIds)
            .select('r.*', 'd.drug as antibiotic_name')
        : [];
    const auditHistory = options.includeAuditHistory === false ? [] : await db('amr_ast_audit')
        .where({ ascension_id: ascensionId })
        .select('revision', 'actor_employeeid', 'action', 'snapshot', 'created_at')
        .orderBy('revision', 'desc')
        .limit(20);
    return {
        auditHistory: auditHistory.map(row => ({
            ...row,
            revision: Number(row.revision),
            actor_employeeid: Number(row.actor_employeeid),
            snapshot: typeof row.snapshot === 'string' ? JSON.parse(row.snapshot) : row.snapshot,
        })),
        isolates: isolates.map(isolate => ({
            sampleId: isolate.sample_id == null ? '' : Number(isolate.sample_id),
            specimenMode: isolate.specimen_mode || 'tracked',
            specimenTypeId: isolate.specimen_type_id == null ? '' : Number(isolate.specimen_type_id),
            specimenTypeName: isolate.specimen_type_name || isolate.sample_type_name || '',
            specimenCollectedOn: storedDate(isolate.specimen_collected_on) || '',
            specimenAttested: Number(isolate.specimen_attested) === 1,
            organismId: Number(isolate.organism_id),
            organismName: isolate.organism_name,
            sampleLabel: [isolate.sample_uid, isolate.specimen_type_name || isolate.sample_type_name, storedDate(isolate.specimen_collected_on)].filter(Boolean).join(' - '),
            identificationMethod: isolate.identification_method,
            astMethod: isolate.ast_method,
            interpretiveStandard: isolate.interpretive_standard,
            standardVersion: isolate.standard_version,
            results: results.filter(result => Number(result.isolate_id) === Number(isolate.id)).map(result => ({
                antibioticId: Number(result.antibiotic_id),
                antibioticName: result.antibiotic_name,
                micValue: result.mic_value == null ? '' : String(result.mic_value),
                micOperator: result.mic_operator || '',
                micUnit: result.mic_unit || '',
                zoneDiameterMm: result.zone_diameter_mm == null ? '' : String(result.zone_diameter_mm),
                classification: result.classification,
            })),
        })),
    };
}
