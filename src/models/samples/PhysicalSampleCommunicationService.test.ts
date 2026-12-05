import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
     connect: vi.fn(),
     enqueueEvent: vi.fn(),
     findAllByJob: vi.fn(),
}));

vi.mock('../../database/KnexConnections', () => ({ default: mocks.connect }));
vi.mock('../application/sms/SmsCampaignService', () => ({
     SmsCampaignService: class {
          enqueueEvent = mocks.enqueueEvent;
     },
}));
vi.mock('../application/sms/repositories/PrimeSmsJobRecipientsRepo', () => ({
     PrimeSmsJobRecipientsRepo: class {
          findAllByJob = mocks.findAllByJob;
     },
}));

import { PhysicalSampleCommunicationService } from './PhysicalSampleCommunicationService';

describe('physical sample rejection communication dispatch', () => {
     beforeEach(() => {
          vi.clearAllMocks();
          mocks.enqueueEvent.mockResolvedValue(55);
          mocks.findAllByJob.mockResolvedValue([{ recid: 88 }]);
     });

     it('queues the chosen saved associated contact and links the delivery attempt', async () => {
          const communication = {
               id: 33,
               patientid: 5,
               recipient_position: 2,
               message: 'Please return for recollection.',
               requested_channels: '["sms"]',
               requested_by: 7,
               sample_uid: 'S-33',
          };
          const contacts = [
               { position: 0, phone: '0240000001', relationship: 'mother', contact_name: 'Ama' },
               { position: 2, phone: '0241234567', relationship: 'brother', contact_name: 'Kojo' },
          ];
          let attempt: any;
          const db: any = vi.fn((table: string) => {
               const query: any = {};
               let counting = false;
               for (const method of ['join', 'where', 'orderBy']) {
                    query[method] = vi.fn(() => query);
               }
               query.select = vi.fn(() => table === 'patient_phone_contacts' ? Promise.resolve(contacts) : query);
               query.count = vi.fn(() => { counting = true; return query; });
               query.first = vi.fn(async () => {
                    if (table === 'physical_sample_communications as communication') return communication;
                    if (table === 'physical_sample_delivery_attempts' && counting) return { count: 0 };
                    if (table === 'new_patients') return { mobile_number: null, contactpointer: 'relative' };
                    return undefined;
               });
               query.insert = vi.fn(async (value: any) => {
                    attempt = { id: 11, ...value };
                    return [11];
               });
               query.update = vi.fn(async (value: any) => {
                    if (table === 'physical_sample_delivery_attempts') Object.assign(attempt, value);
                    return 1;
               });
               query.then = (resolve: any, reject: any) => Promise.resolve(attempt ? [attempt] : []).then(resolve, reject);
               return query;
          });
          mocks.connect.mockResolvedValue(db);

          await new PhysicalSampleCommunicationService(9).dispatch(33);

          expect(mocks.enqueueEvent).toHaveBeenCalledWith(
               'Please return for recollection.',
               '0241234567',
               'PHYSICAL_SAMPLE_REJECTION_SMS',
               5,
               7,
               'patient',
               '33',
          );
          expect(attempt).toMatchObject({
               status: 'queued',
               recipient_masked: '******4567',
               sms_job_id: 55,
               sms_recipient_id: 88,
          });
     });
});
