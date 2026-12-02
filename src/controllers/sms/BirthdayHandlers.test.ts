import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    connection: vi.fn(),
    patient: vi.fn(),
    auth: vi.fn(),
    birthday: vi.fn(),
    loggerError: vi.fn(),
}));

vi.mock('../../database/KnexConnections', () => ({ default: mocks.connection }));
vi.mock('../../middleware/authority', () => ({ getAuthUser: mocks.auth }));
vi.mock('../../models/application/sms/events/PrimeEventsDataSource', () => ({
    PrimeEventsSMSDataSource: class {
        patientBirthDayMessageLogging = mocks.birthday;
    },
}));
vi.mock('../../hooks/logger', () => ({ default: { error: mocks.loggerError } }));

import { BirthdayHandlers } from './BirthdayHandlers';

function request(tenantId = 9, patientId = '14') {
    return { query: { tenantId: String(tenantId) }, params: { patientId } } as any;
}

function response() {
    const res: any = {
        statusCode: 200,
        body: null,
        status(code: number) { this.statusCode = code; return this; },
        json(body: unknown) { this.body = body; return this; },
    };
    return res;
}

describe('manual birthday SMS trigger', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        const query: any = {
            where: vi.fn().mockReturnThis(),
            whereNotNull: vi.fn().mockReturnThis(),
            whereRaw: vi.fn().mockReturnThis(),
            first: mocks.patient,
        };
        mocks.connection.mockResolvedValue(() => query);
        mocks.auth.mockReturnValue({ tenantId: 9, employeeid: 3, role: 'admin' });
        mocks.patient.mockResolvedValue({ patientid: 14 });
        mocks.birthday.mockResolvedValue({ status: 'success' });
    });

    it('requires today’s birthday and a saved phone before queueing', async () => {
        mocks.patient.mockResolvedValue(undefined);
        const res = response();

        await BirthdayHandlers.sendBirthdaySms(request(), res);

        expect(res.statusCode).toBe(409);
        expect(mocks.birthday).not.toHaveBeenCalled();
    });

    it('queues only for the authenticated tenant and reports inactive event settings', async () => {
        mocks.birthday.mockResolvedValue(undefined);
        const res = response();

        await BirthdayHandlers.sendBirthdaySms(request(), res);

        expect(mocks.birthday).toHaveBeenCalledWith(9, 14, 3);
        expect(res.statusCode).toBe(409);
    });

    it('queues the active birthday event for today’s patient', async () => {
        const res = response();

        await BirthdayHandlers.sendBirthdaySms(request(), res);

        expect(res.statusCode).toBe(202);
        expect(res.body).toMatchObject({ success: true, data: { status: 'queued' } });
    });
});
