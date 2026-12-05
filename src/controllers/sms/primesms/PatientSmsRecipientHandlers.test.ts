import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
     actor: vi.fn(),
     connection: vi.fn(),
     options: vi.fn(),
     loggerError: vi.fn(),
}));

vi.mock('../../../middleware/authority', () => ({ getAuthUser: mocks.actor }));
vi.mock('../../../database/KnexConnections', () => ({ default: mocks.connection }));
vi.mock('../../../models/application/sms/PatientSmsRecipients', () => ({
     getPatientSmsRecipientOptions: mocks.options,
}));
vi.mock('../../../hooks/logger', () => ({ default: { error: mocks.loggerError } }));

import { getPatientSmsRecipientOptionsHandler } from './PatientSmsRecipientHandlers';

function response() {
     return {
          statusCode: 200,
          body: undefined as any,
          status(code: number) { this.statusCode = code; return this; },
          json(body: unknown) { this.body = body; return this; },
     };
}

function connectionFor(rows: Record<string, any>) {
     return (table: string) => {
          const query: any = {
               where: () => query,
               innerJoin: () => query,
               first: async () => rows[table],
          };
          return query;
     };
}

describe('patient SMS recipient options access', () => {
     beforeEach(() => {
          vi.clearAllMocks();
          mocks.actor.mockReturnValue({ tenantId: 1, branch: 4, role: 'cashier' });
          mocks.options.mockResolvedValue({ primaryPhone: null, contacts: [] });
     });

     it('returns saved contacts only for a billing record in the caller branch', async () => {
          mocks.connection.mockResolvedValue(connectionFor({
               billing: { patientid: 20, branchid: 4 },
          }));
          const res = response();

          await getPatientSmsRecipientOptionsHandler({ query: { billingid: '22' } } as any, res as any);

          expect(mocks.options).toHaveBeenCalledWith(expect.any(Function), 20);
          expect(res.body).toEqual({ success: true, data: { patientid: 20, primaryPhone: null, contacts: [] } });
     });

     it('does not disclose contacts for a bill outside the caller branch', async () => {
          mocks.connection.mockResolvedValue(connectionFor({
               billing: { patientid: 20, branchid: 5 },
          }));
          const res = response();

          await getPatientSmsRecipientOptionsHandler({ query: { billingid: '22' } } as any, res as any);

          expect(res.statusCode).toBe(404);
          expect(mocks.options).not.toHaveBeenCalled();
     });

     it('restricts direct patient-id lookups to administrators', async () => {
          const res = response();

          await getPatientSmsRecipientOptionsHandler({ query: { patientid: '20' } } as any, res as any);

          expect(res.statusCode).toBe(403);
          expect(mocks.connection).not.toHaveBeenCalled();
     });
});
