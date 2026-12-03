import { describe, expect, it } from 'vitest';
import { normalizeAndValidateAmrSubmission, saveAmrAstSnapshot, AmrAstSubmission } from './AmrAstService';

const isolate = {
    sampleId: 11,
    specimenTypeId: null,
    specimenTypeName: null,
    specimenCollectedOn: null,
    specimenAttested: false,
    organismId: 4,
    identificationMethod: 'Biochemical',
    astMethod: 'Disk diffusion',
    interpretiveStandard: 'CLSI',
    standardVersion: '2025',
    results: [{
        antibioticId: 8,
        micValue: null,
        micOperator: null,
        micUnit: null,
        zoneDiameterMm: '22',
        classification: 'S',
    }],
};

function validationTransaction(options: {
    accepted?: boolean;
    organismActive?: boolean;
    antibioticValid?: boolean;
    collectionBypassed?: boolean;
    validationBypassed?: boolean;
    sampleStatus?: string;
    specimenTypeValid?: boolean;
} = {}) {
    return ((table: string) => {
        const query: any = {
            join() { return this; },
            where() { return this; },
            whereIn() { return this; },
            whereRaw() { return this; },
            select: async () => {
                if (table === 'test_ascension_samples as link') {
                    if (options.accepted === false) return [];
                    return [{
                        id: 11,
                        status: options.sampleStatus || 'accepted',
                        sample_type_id: 2,
                        sample_type_name: 'Urine',
                    }];
                }
                if (table === 'sampletype') return options.specimenTypeValid === false ? [] : [{ id: 2, name: 'Urine' }];
                if (table === 'amr_organisms') return options.organismActive === false ? [] : [{ id: 4 }];
                if (table === 'drugs as d') return options.antibioticValid === false ? [] : [{ id: 8 }];
                return [];
            },
            first: async () => {
                if (table === 'testdetails') return { hasDrugs: 1 };
                if (table === 'applicationsettings') return {
                    byPassCollection: options.collectionBypassed ? 1 : 0,
                    byPassSampleValidation: options.validationBypassed ? 1 : 0,
                };
                return undefined;
            },
        };
        return query;
    }) as any;
}

describe('AMR isolate AST entry', () => {
    it('accepts measured results linked to an accepted specimen and existing catalogues', async () => {
        const result = await normalizeAndValidateAmrSubmission(
            validationTransaction(), 21, 31, [isolate],
        );
        expect(result).toMatchObject([{ sampleId: 11, organismId: 4, results: [{ antibioticId: 8, classification: 'S' }] }]);
    });

    it('rejects specimens outside the accepted linked sample set and inactive organisms', async () => {
        await expect(normalizeAndValidateAmrSubmission(
            validationTransaction({ accepted: false }), 21, 31, [isolate],
        )).rejects.toMatchObject({ statusCode: 409 });
        await expect(normalizeAndValidateAmrSubmission(
            validationTransaction({ organismActive: false }), 21, 31, [isolate],
        )).rejects.toThrow(/organism is no longer available/i);
    });

    it('allows a tracked, unaccepted specimen only with validation bypass and explicit attestation', async () => {
        const trackedSpecimen = {
            ...isolate,
            specimenCollectedOn: '2026-12-03',
            specimenAttested: true,
        };
        await expect(normalizeAndValidateAmrSubmission(
            validationTransaction({ sampleStatus: 'collected' }), 21, 31, [trackedSpecimen],
        )).rejects.toMatchObject({ statusCode: 409 });
        await expect(normalizeAndValidateAmrSubmission(
            validationTransaction({ sampleStatus: 'collected', validationBypassed: true }), 21, 31, [trackedSpecimen],
        )).resolves.toMatchObject([{ sampleId: 11, specimenMode: 'tracked_bypassed', specimenCollectedOn: '2026-12-03' }]);
        await expect(normalizeAndValidateAmrSubmission(
            validationTransaction({ sampleStatus: 'collected', validationBypassed: true }),
            21,
            31,
            [{ ...trackedSpecimen, specimenAttested: false }],
        )).rejects.toThrow(/confirm that the tracked specimen was physically collected and tested/i);
    });

    it('allows manual specimen details only when both collection and validation are bypassed', async () => {
        const manualSpecimen = {
            ...isolate,
            sampleId: '',
            specimenTypeId: 2,
            specimenCollectedOn: '2026-12-03',
            specimenAttested: true,
        };
        await expect(normalizeAndValidateAmrSubmission(
            validationTransaction({ collectionBypassed: true, validationBypassed: true }),
            21,
            31,
            [manualSpecimen],
        )).resolves.toMatchObject([{
            sampleId: null,
            specimenMode: 'manual_bypassed',
            specimenTypeId: 2,
            specimenTypeName: 'Urine',
            specimenCollectedOn: '2026-12-03',
        }]);
        await expect(normalizeAndValidateAmrSubmission(
            validationTransaction({ collectionBypassed: true, validationBypassed: false }),
            21,
            31,
            [manualSpecimen],
        )).rejects.toThrow(/tracked specimen is required/i);
        await expect(normalizeAndValidateAmrSubmission(
            validationTransaction({ collectionBypassed: true, validationBypassed: true }),
            21,
            31,
            [{ ...manualSpecimen, specimenAttested: false }],
        )).rejects.toThrow(/confirm that a physical specimen was collected/i);
    });

    it('rejects susceptibility classifications without measurements and non-antibiotic drugs', async () => {
        await expect(normalizeAndValidateAmrSubmission(
            validationTransaction(), 21, 31, [{ ...isolate, results: [{ ...isolate.results[0], zoneDiameterMm: null }] }],
        )).rejects.toThrow(/require a MIC or zone measurement/i);
        await expect(normalizeAndValidateAmrSubmission(
            validationTransaction({ antibioticValid: false }), 21, 31, [isolate],
        )).rejects.toThrow(/Antibiotics catalogue/i);
    });

    it('requires an explicitly named interpretive standard', async () => {
        await expect(normalizeAndValidateAmrSubmission(
            validationTransaction(), 21, 31, [{ ...isolate, interpretiveStandard: '' }],
        )).rejects.toThrow(/Interpretive standard is required/i);
        await expect(normalizeAndValidateAmrSubmission(
            validationTransaction(), 21, 31, [{ ...isolate, interpretiveStandard: 'Other' }],
        )).rejects.toThrow(/actual name of the interpretive standard/i);
    });

    it('rejects duplicate antimicrobial identities within one isolate', async () => {
        await expect(normalizeAndValidateAmrSubmission(
            validationTransaction(),
            21,
            31,
            [{ ...isolate, results: [isolate.results[0], isolate.results[0]] }],
        )).rejects.toThrow(/only once per isolate/i);
    });

    it('accepts MIC values within the database decimal range and rejects overflow', async () => {
        const micResult = {
            ...isolate.results[0],
            micValue: '99999999.9999',
            micUnit: 'mg/L',
            zoneDiameterMm: null,
        };
        await expect(normalizeAndValidateAmrSubmission(
            validationTransaction(), 21, 31, [{ ...isolate, results: [micResult] }],
        )).resolves.toMatchObject([{ results: [{ micValue: '99999999.9999' }] }]);
        await expect(normalizeAndValidateAmrSubmission(
            validationTransaction(), 21, 31, [{ ...isolate, results: [{ ...micResult, micValue: '100000000' }] }],
        )).rejects.toThrow(/MIC must be a valid non-negative measurement/i);
    });

    it('writes immutable AST revision rows and a complete audit snapshot', async () => {
        const inserts: Record<string, any[]> = {};
        let nextIsolateId = 100;
        const trx = ((table: string) => ({
            insert: async (rows: any) => {
                const normalizedRows = Array.isArray(rows) ? rows : [rows];
                inserts[table] = [...(inserts[table] || []), ...normalizedRows];
                return table === 'amr_ast_isolates'
                    ? normalizedRows.map(() => nextIsolateId++)
                    : [1];
            },
        })) as any;
        await saveAmrAstSnapshot(trx, 21, 3, 17, [isolate] as AmrAstSubmission);
        expect(inserts.amr_ast_isolates).toMatchObject([{
            ascension_id: 21, revision: 3, isolate_number: 1, sample_id: 11, organism_id: 4, recorded_by: 17,
        }]);
        expect(inserts.amr_ast_results).toMatchObject([{
            isolate_id: 100, antibiotic_id: 8, zone_diameter_mm: '22', classification: 'S',
        }]);
        expect(inserts.amr_ast_audit[0]).toMatchObject({
            ascension_id: 21, revision: 3, actor_employeeid: 17, action: 'saved',
            snapshot: JSON.stringify([isolate]),
        });
    });
});
