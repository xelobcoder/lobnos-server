import { randomUUID } from 'crypto';
import { decrypt_value, encrypt_value } from '../../utils/encryptionModels';

export interface AnalyzerTransmissionContext {
    ascensionid: number;
    testid: number;
    billingid: number;
    patientid: number;
    employeeid: number;
}

export interface AnalyzerTransmissionFilter {
    device?: string;
    ascensionid?: number;
    testid?: number;
    overridden?: boolean;
    from?: string;
    to?: string;
}

export class AnalyzerResultTransmissionRepository {
    static async record(
        trx: any,
        context: AnalyzerTransmissionContext,
        device: string,
        fields: Array<{ fieldid: number; field?: string; value: string | number }>,
    ): Promise<void> {
        const transmissionId = randomUUID();
        await trx('lab_analyzer_result_transmissions').insert(fields.map(field => ({
            transmission_id: transmissionId,
            ascensionid: context.ascensionid,
            testid: context.testid,
            billingid: context.billingid,
            patientid: context.patientid,
            fieldid: Number(field.fieldid),
            field: String(field.field || `field#${field.fieldid}`),
            transmitted_value: encrypt_value(String(field.value)),
            device,
            received_by: context.employeeid,
            received_at: new Date(),
        })));
    }

    static async markManualOverrides(
        trx: any,
        context: AnalyzerTransmissionContext,
        fields: Array<{ fieldid: number; entrymode?: string }>,
        employeeid: number,
    ): Promise<void> {
        const manualFieldIds = fields
            .filter(field => (field.entrymode || 'manual') === 'manual')
            .map(field => Number(field.fieldid));
        if (!manualFieldIds.length) return;
        await trx('lab_analyzer_result_transmissions')
            .where({ ascensionid: context.ascensionid, testid: context.testid })
            .whereIn('fieldid', manualFieldIds)
            .whereNull('manual_override_at')
            .update({ manual_override_by: employeeid, manual_override_at: new Date() });
    }

    static async findPaginated(
        db: any,
        page: number,
        pageSize: number,
        filters: AnalyzerTransmissionFilter,
    ): Promise<{ data: any[]; total: number; page: number; pageSize: number }> {
        let query = db('lab_analyzer_result_transmissions as t')
            .leftJoin('roles as receiver', 't.received_by', 'receiver.employeeid')
            .leftJoin('roles as overrider', 't.manual_override_by', 'overrider.employeeid')
            .select(
                't.id',
                't.transmission_id',
                't.ascensionid',
                't.testid',
                't.billingid',
                't.patientid',
                't.fieldid',
                't.field',
                't.transmitted_value',
                't.device',
                't.received_by',
                'receiver.username as received_by_name',
                't.received_at',
                't.manual_override_by',
                'overrider.username as manual_override_by_name',
                't.manual_override_at',
            );
        if (filters.device) query = query.where('t.device', filters.device);
        if (filters.ascensionid !== undefined) query = query.where('t.ascensionid', filters.ascensionid);
        if (filters.testid !== undefined) query = query.where('t.testid', filters.testid);
        if (filters.overridden !== undefined) {
            query = filters.overridden
                ? query.whereNotNull('t.manual_override_at')
                : query.whereNull('t.manual_override_at');
        }
        if (filters.from) query = query.where('t.received_at', '>=', filters.from);
        if (filters.to) query = query.where('t.received_at', '<=', filters.to);

        const countRow = await query.clone().clearSelect().count('t.id as count').first();
        const data = await query.clone()
            .orderBy('t.received_at', 'desc')
            .orderBy('t.id', 'desc')
            .limit(pageSize)
            .offset((page - 1) * pageSize);
        return {
            data: data.map((row: any) => ({
                ...row,
                transmitted_value: decrypt_value(row.transmitted_value),
                was_manually_overridden: row.manual_override_at !== null,
            })),
            total: Number(countRow?.count || 0),
            page,
            pageSize,
        };
    }
}
