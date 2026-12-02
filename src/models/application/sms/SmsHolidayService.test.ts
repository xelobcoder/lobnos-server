import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ plan: vi.fn(), enqueue: vi.fn(), cancel: vi.fn(), db: null as any }));
vi.mock('./SmsCampaignService', () => ({
     SmsCampaignService: class {
          plan = mocks.plan;
          enqueue = mocks.enqueue;
          cancel = mocks.cancel;
     },
     smsFailure(message: string, statusCode = 400) {
          throw Object.assign(new Error(message), { statusCode });
     },
}));

import { memorySmsDb } from './testing/MemorySmsDb';
import { holidayScheduledAt, SmsHolidayService } from './SmsHolidayService';

const actor = { employeeid: 7, tenantId: 1, role: 'admin', branch: 2, email: 'admin@example.test' };
const fingerprint = 'a'.repeat(64);
const valid = {
     name: 'Founders Day',
     holidayDate: '2099-06-01',
     localSendTime: '09:00',
     timezone: 'Africa/Accra',
     audienceMode: 'selected',
     selectedPatientIds: [11, 12],
     customBody: 'Happy holiday {{firstname}}',
     mode: 'automatic',
};

function harness() {
     const db = memorySmsDb({
          sms_holiday_campaigns: [],
          sms_holiday_selected_patients: [],
          sms_holiday_occurrences: [],
          primesmsjobs: [],
          sms_campaign_dispatch: [],
          new_patients: [{ patientid: 11, firstname: 'Ama', mobile_number: '0241234567' }],
          sms_provider_settings: [],
     });
     mocks.db = db;
     mocks.plan.mockResolvedValue({
          fingerprint, recipientCount: 2, excluded: 1, duplicates: 0, segmentCount: 2, sandbox: false,
          sample: [{ phone: 'secret', message: 'patient data' }],
     });
     mocks.enqueue.mockImplementation(async (input: any) => {
          const [jobId] = await mocks.db('primesmsjobs').insert({
               category: 'patient', sendtype: input.sendType, scheduledat: input.scheduledAt ? new Date(input.scheduledAt) : null,
               status: input.sendType === 'scheduled' ? 'scheduled' : 'pending',
          });
          await mocks.db('sms_campaign_dispatch').insert({
               jobid: jobId, state: 'queued', available_at: input.scheduledAt ? new Date(input.scheduledAt) : new Date(),
               request_key: input.requestKey, review_hash: input.reviewFingerprint,
          });
          return Number(jobId);
     });
     return { db, service: new SmsHolidayService(1, db) };
}

describe('tenant-scoped holiday SMS campaigns', () => {
     beforeEach(() => {
          vi.clearAllMocks();
          mocks.db = null;
     });

     it('resolves a local time and rejects invalid or DST-ambiguous wall-clock times', () => {
          expect(holidayScheduledAt('2099-06-01', '09:00', 'Africa/Accra').toISOString()).toBe('2099-06-01T09:00:00.000Z');
          expect(() => holidayScheduledAt('2026-11-01', '01:30', 'America/New_York')).toThrow(/ambiguous/);
          expect(() => holidayScheduledAt('2026-03-08', '02:30', 'America/New_York')).toThrow(/invalid/);
     });

     it('validates and stores selected patient IDs without accepting client destinations', async () => {
          const { db, service } = harness();
          const id = await service.create(valid, actor);
          expect(id).toBe(1);
          expect(db.snapshot().sms_holiday_selected_patients).toEqual([
               expect.objectContaining({ holiday_id: 1, patient_id: 11 }),
               expect.objectContaining({ holiday_id: 1, patient_id: 12 }),
          ]);
          expect(mocks.plan).toHaveBeenCalledWith(expect.objectContaining({
               category: 'patient',
               recipientScope: 'multiple',
               targetIds: [{ id: 11 }, { id: 12 }],
          }), actor);
          expect(db.snapshot().sms_holiday_campaigns[0]).not.toHaveProperty('phonee164');
     });

     it('returns a saved custom message in draft detail for editing after reload', async () => {
          const { service } = harness();
          const id = await service.create(valid, actor);
          const detail = await service.find(id, actor);
          expect(detail).toMatchObject({
               id,
               status: 'draft',
               hasCustomMessage: true,
               customBody: 'Happy holiday {{firstname}}',
          });
     });

     it('plans all eligible patients without accepting an externally supplied audience list', async () => {
          const { service } = harness();
          const { selectedPatientIds: _selectedPatientIds, audienceMode: _audienceMode, ...base } = valid;
          await service.create({ ...base, audienceMode: 'all' }, actor);
          expect(mocks.plan).toHaveBeenCalledWith(expect.objectContaining({
               category: 'patient',
               recipientScope: 'all',
          }), actor);
          expect(mocks.plan.mock.calls[0][0]).not.toHaveProperty('targetIds');
     });

     it('lists holiday entries with a correct total and page window', async () => {
          const entry = (id: number, holidayDate: string) => ({
               id, name: `Holiday ${id}`, holiday_date: holidayDate, local_send_time: '09:00',
               timezone: 'Africa/Accra', audience_mode: 'all', template_id: 3, custom_body: null,
               mode: 'automatic', status: 'draft', created_by: 7, branch_id: 2,
          });
          const db = memorySmsDb({
               sms_holiday_campaigns: [
                    entry(1, '2099-01-01'), entry(2, '2099-01-02'),
                    entry(3, '2099-01-03'), entry(4, '2099-01-04'),
               ],
               sms_holiday_occurrences: [],
               sms_holiday_selected_patients: [],
               primesmsjobs: [],
               sms_campaign_dispatch: [],
          });
          const service = new SmsHolidayService(1, db);
          const result = await service.list(actor, { page: '2', count: '2' });
          expect(result).toMatchObject({ total: 4, page: 2, count: 2 });
          expect(result.entries.map((row: any) => row.id)).toEqual([2, 1]);
     });

     it('returns a safe preview summary with no patient-specific message or destination', async () => {
          const { service } = harness();
          const id = await service.create(valid, actor);
          const preview = await service.preview(id, 'schedule', actor);
          expect(preview).toMatchObject({
               holidayId: id, action: 'schedule', reviewFingerprint: fingerprint,
               recipientCount: 2, excluded: 1, duplicates: 0, segmentCount: 2,
          });
          expect(JSON.stringify(preview)).not.toContain('patient data');
          expect(JSON.stringify(preview)).not.toContain('secret');
     });

     it('creates exactly one scheduled campaign for concurrent duplicate schedule requests', async () => {
          const { db, service } = harness();
          const id = await service.create(valid, actor);
          const results = await Promise.all([
               service.queue(id, 'schedule', fingerprint, actor),
               service.queue(id, 'schedule', fingerprint, actor),
          ]);
          expect(results[0].jobId).toBe(results[1].jobId);
          expect(results[0].status).toBe('scheduled');
          expect(db.snapshot().sms_holiday_occurrences).toHaveLength(1);
          expect(db.snapshot().primesmsjobs).toHaveLength(1);
          expect(mocks.enqueue).toHaveBeenCalledOnce();
          expect(mocks.enqueue).toHaveBeenCalledWith(expect.objectContaining({
               sendType: 'scheduled', requestKey: expect.any(String), reviewFingerprint: fingerprint,
          }), actor);
     });

     it('moves an existing automatic job to immediate queue on manual send instead of creating another', async () => {
          const { db, service } = harness();
          const id = await service.create(valid, actor);
          const scheduled = await service.queue(id, 'schedule', fingerprint, actor);
          const manual = await service.queue(id, 'send', fingerprint, actor);
          expect(manual).toMatchObject({ jobId: scheduled.jobId, status: 'queued' });
          expect(db.snapshot().primesmsjobs).toHaveLength(1);
          expect(db.snapshot().primesmsjobs[0]).toMatchObject({ sendtype: 'immediate', scheduledat: null, status: 'pending' });
          expect(db.snapshot().sms_campaign_dispatch[0].available_at.getTime()).toBeLessThanOrEqual(Date.now());
          expect(mocks.enqueue).toHaveBeenCalledOnce();
     });

     it('requires a current review before creating a queued occurrence', async () => {
          const { db, service } = harness();
          const id = await service.create(valid, actor);
          await expect(service.queue(id, 'schedule', 'b'.repeat(64), actor)).rejects.toMatchObject({ statusCode: 409 });
          expect(db.snapshot().sms_holiday_occurrences).toHaveLength(0);
          expect(db.snapshot().primesmsjobs).toHaveLength(0);
     });

     it('keeps tenant and branch scope tied to the authenticated actor', async () => {
          const { service } = harness();
          await expect(service.create(valid, { ...actor, tenantId: 2 })).rejects.toMatchObject({ statusCode: 403 });
          await expect(service.find(1, { ...actor, branch: 3 })).rejects.toMatchObject({ statusCode: 404 });
     });
});
