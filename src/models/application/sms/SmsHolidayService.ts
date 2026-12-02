import { randomUUID } from 'crypto';
import { DateTime } from 'luxon';
import { z } from 'zod';
import KnexConnection from '../../../database/KnexConnections';
import type { AuthUser } from '../../../middleware/authority';
import { roleAllowed } from '../../../middleware/roles';
import { SmsCampaignService, smsFailure } from './SmsCampaignService';

const holidayFields = {
     name: z.string().trim().min(1).max(100),
     holidayDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a calendar date in YYYY-MM-DD format'),
     localSendTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Use a local send time in HH:mm format'),
     timezone: z.string().trim().min(1).max(64),
     audienceMode: z.enum(['all', 'selected']),
     selectedPatientIds: z.array(z.number().int().positive()).max(10000).optional().default([]),
     templateId: z.number().int().positive().optional(),
     customBody: z.string().trim().min(1).max(5000).optional(),
     mode: z.enum(['automatic', 'manual']),
};

export const CreateSmsHolidaySchema = z.object(holidayFields).strict().superRefine((value, context) => {
     if (value.audienceMode === 'selected' && value.selectedPatientIds.length === 0) {
          context.addIssue({ code: 'custom', path: ['selectedPatientIds'], message: 'Select at least one patient' });
     }
     if (value.audienceMode === 'all' && value.selectedPatientIds.length) {
          context.addIssue({ code: 'custom', path: ['selectedPatientIds'], message: 'Selected patient IDs are only valid for a selected audience' });
     }
     if (new Set(value.selectedPatientIds).size !== value.selectedPatientIds.length) {
          context.addIssue({ code: 'custom', path: ['selectedPatientIds'], message: 'Selected patient IDs must be unique' });
     }
     if (!!value.templateId === !!value.customBody) {
          context.addIssue({ code: 'custom', path: ['templateId'], message: 'Choose exactly one SMS template or custom message' });
     }
});

export const UpdateSmsHolidaySchema = z.object(holidayFields).partial().strict();
export const SmsHolidayActionSchema = z.object({
     action: z.enum(['schedule', 'send']),
     reviewFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export const SmsHolidayPreviewSchema = z.object({ action: z.enum(['schedule', 'send']) }).strict();

export type SmsHolidayInput = z.infer<typeof CreateSmsHolidaySchema>;
type HolidayAction = 'schedule' | 'send';

/** Resolve a local wall-clock time exactly once. Reject invalid or DST-ambiguous times. */
export function holidayScheduledAt(date: string, time: string, timezone: string): Date {
     if (timezone.toLowerCase() === 'local') smsFailure('Specify an IANA timezone instead of the server-local timezone');
     const [year, month, day] = date.split('-').map(Number);
     const [hour, minute] = time.split(':').map(Number);
     const local = DateTime.fromObject({ year, month, day, hour, minute, second: 0, millisecond: 0 }, { zone: timezone });
     if (!local.isValid || local.toFormat('yyyy-MM-dd') !== date || local.toFormat('HH:mm') !== time) {
          smsFailure('The holiday date, local send time, or timezone is invalid');
     }
     if (local.getPossibleOffsets().length !== 1) {
          smsFailure('Choose a local send time that is not ambiguous because of a daylight-saving transition');
     }
     return local.toUTC().toJSDate();
}

function holidayDateString(value: unknown): string {
     if (value instanceof Date) return value.toISOString().slice(0, 10);
     return String(value ?? '').slice(0, 10);
}

function selectedIds(rows: any[]): number[] {
     return rows.map(row => Number(row.patient_id));
}

export class SmsHolidayService {
     constructor(private tenantId: number, private dbOverride?: any) {}

     private async db(actor: AuthUser) {
          if (!actor || Number(actor.tenantId) !== Number(this.tenantId)) smsFailure('SMS tenant mismatch', 403);
          return this.dbOverride || KnexConnection(this.tenantId);
     }

     private visible(query: any, actor: AuthUser) {
          if (roleAllowed(actor.role, ['admin'])) return query;
          if (actor.branch == null) return query.where({ created_by: actor.employeeid });
          return query.where({ branch_id: actor.branch });
     }

     private dto(row: any, ids: number[]): SmsHolidayInput {
          return {
               name: row.name,
               holidayDate: holidayDateString(row.holiday_date),
               localSendTime: String(row.local_send_time).slice(0, 5),
               timezone: row.timezone,
               audienceMode: row.audience_mode,
               selectedPatientIds: ids,
               ...(row.template_id != null ? { templateId: Number(row.template_id) } : {}),
               ...(row.custom_body ? { customBody: row.custom_body } : {}),
               mode: row.mode,
          };
     }

     private async planInput(db: any, row: any, actor: AuthUser, action: HolidayAction) {
          const ids = row.audience_mode === 'selected'
               ? selectedIds(await db('sms_holiday_selected_patients').where({ holiday_id: row.id }).orderBy('patient_id'))
               : [];
          const dto = this.dto(row, ids);
          const scheduledAt = action === 'schedule'
               ? holidayScheduledAt(dto.holidayDate, dto.localSendTime, dto.timezone)
               : undefined;
          if (scheduledAt && scheduledAt.getTime() <= Date.now()) {
               smsFailure('Choose a future local date and time for automatic sending');
          }
          return {
               category: 'patient',
               recipientScope: dto.audienceMode === 'all' ? 'all' : 'multiple',
               ...(dto.audienceMode === 'selected' ? { targetIds: ids.map(id => ({ id })) } : {}),
               ...(dto.templateId ? { templateId: dto.templateId } : {}),
               ...(dto.customBody ? { customBody: dto.customBody } : {}),
               sendType: action === 'schedule' ? 'scheduled' : 'immediate',
               ...(scheduledAt ? { scheduledAt: scheduledAt.toISOString() } : {}),
               createdBy: actor.employeeid,
          };
     }

     private async present(db: any, row: any, includeSelectedIds = false) {
          const occurrence = await db('sms_holiday_occurrences').where({ holiday_id: row.id }).first();
          let delivery: any = null;
          if (occurrence?.job_id != null) {
               const job = await db('primesmsjobs').where({ jobid: occurrence.job_id }).first('jobid', 'status', 'scheduledat');
               const dispatch = await db('sms_campaign_dispatch').where({ jobid: occurrence.job_id }).first('state');
               delivery = job ? {
                    jobId: Number(job.jobid),
                    jobStatus: job.status,
                    dispatchState: dispatch?.state ?? null,
                    scheduledAt: job.scheduledat ?? null,
               } : { jobId: Number(occurrence.job_id), jobStatus: null, dispatchState: occurrence.state };
          }
          const result: any = {
               id: Number(row.id),
               name: row.name,
               holidayDate: holidayDateString(row.holiday_date),
               localSendTime: String(row.local_send_time).slice(0, 5),
               timezone: row.timezone,
               audienceMode: row.audience_mode,
               mode: row.mode,
               status: delivery?.jobStatus ?? row.status,
               templateId: row.template_id == null ? null : Number(row.template_id),
               hasCustomMessage: !!row.custom_body,
               createdBy: Number(row.created_by),
               branchId: row.branch_id == null ? null : Number(row.branch_id),
               createdAt: row.created_at,
               updatedAt: row.updated_at,
               delivery,
          };
          if (includeSelectedIds) {
               result.selectedPatientIds = selectedIds(
                    await db('sms_holiday_selected_patients').where({ holiday_id: row.id }).orderBy('patient_id'),
               );
               if (row.status === 'draft' && row.custom_body) result.customBody = row.custom_body;
          }
          return result;
     }

     async list(actor: AuthUser, filters: any = {}) {
          const db = await this.db(actor);
          const page = Math.max(1, Math.floor(Number(filters.page) || 1));
          const count = Math.min(100, Math.max(1, Math.floor(Number(filters.count) || 25)));
          let query = this.visible(db('sms_holiday_campaigns'), actor);
          if (typeof filters.status === 'string' && ['draft', 'scheduled', 'queued', 'completed', 'cancelled'].includes(filters.status)) {
               query = query.where({ status: filters.status });
          }
          const rows = await query.orderBy('holiday_date', 'desc').orderBy('id', 'desc').limit(count).offset((page - 1) * count);
          let countQuery = this.visible(db('sms_holiday_campaigns'), actor);
          if (typeof filters.status === 'string' && ['draft', 'scheduled', 'queued', 'completed', 'cancelled'].includes(filters.status)) {
               countQuery = countQuery.where({ status: filters.status });
          }
          const total = (await countQuery.count('id as count').first())?.count ?? 0;
          return {
               entries: await Promise.all(rows.map((row: any) => this.present(db, row))),
               total: Number(total),
               page,
               count,
          };
     }

     async find(id: number, actor: AuthUser) {
          if (!Number.isSafeInteger(id) || id <= 0) smsFailure('Invalid holiday campaign', 400);
          const db = await this.db(actor);
          const row = await this.visible(db('sms_holiday_campaigns').where({ id }), actor).first();
          if (!row) smsFailure('Holiday campaign not found', 404);
          return this.present(db, row, true);
     }

     async create(input: unknown, actor: AuthUser) {
          const dto = CreateSmsHolidaySchema.parse(input);
          holidayScheduledAt(dto.holidayDate, dto.localSendTime, dto.timezone);
          const db = await this.db(actor);
          return db.transaction(async (trx: any) => {
               const [id] = await trx('sms_holiday_campaigns').insert({
                    name: dto.name,
                    holiday_date: dto.holidayDate,
                    local_send_time: dto.localSendTime,
                    timezone: dto.timezone,
                    audience_mode: dto.audienceMode,
                    template_id: dto.templateId ?? null,
                    custom_body: dto.customBody ?? null,
                    mode: dto.mode,
                    status: 'draft',
                    created_by: actor.employeeid,
                    branch_id: actor.branch,
               });
               if (dto.selectedPatientIds.length) {
                    await trx('sms_holiday_selected_patients').insert(dto.selectedPatientIds.map(patient_id => ({
                         holiday_id: id,
                         patient_id,
                    })));
               }
               const row = await trx('sms_holiday_campaigns').where({ id }).first();
               // Validate template/category, selected-patient visibility and DB-owned contacts now;
               // invalid phone rows remain visible as exclusions until a send is explicitly queued.
               await new SmsCampaignService(this.tenantId, trx).plan(
                    await this.planInput(trx, row, actor, dto.mode === 'automatic' ? 'schedule' : 'send'),
                    actor,
               );
               return Number(id);
          });
     }

     async update(id: number, input: unknown, actor: AuthUser) {
          const patch = UpdateSmsHolidaySchema.parse(input);
          const db = await this.db(actor);
          return db.transaction(async (trx: any) => {
               const row = await this.visible(trx('sms_holiday_campaigns').where({ id }), actor).forUpdate().first();
               if (!row) smsFailure('Holiday campaign not found', 404);
               if (await trx('sms_holiday_occurrences').where({ holiday_id: id }).first()) {
                    smsFailure('A queued holiday campaign cannot be edited; cancel it and create a reviewed replacement', 409);
               }
               if (row.status !== 'draft') smsFailure('Only draft holiday campaigns can be edited', 409);
               const currentIds = selectedIds(await trx('sms_holiday_selected_patients').where({ holiday_id: id }));
               const mergedInput: any = { ...this.dto(row, currentIds), ...patch };
               if ('templateId' in patch && !('customBody' in patch)) mergedInput.customBody = undefined;
               if ('customBody' in patch && !('templateId' in patch)) mergedInput.templateId = undefined;
               const merged = CreateSmsHolidaySchema.parse(mergedInput);
               holidayScheduledAt(merged.holidayDate, merged.localSendTime, merged.timezone);
               await trx('sms_holiday_campaigns').where({ id }).update({
                    name: merged.name,
                    holiday_date: merged.holidayDate,
                    local_send_time: merged.localSendTime,
                    timezone: merged.timezone,
                    audience_mode: merged.audienceMode,
                    template_id: merged.templateId ?? null,
                    custom_body: merged.customBody ?? null,
                    mode: merged.mode,
                    updated_at: new Date(),
               });
               await trx('sms_holiday_selected_patients').where({ holiday_id: id }).del();
               if (merged.selectedPatientIds.length) {
                    await trx('sms_holiday_selected_patients').insert(merged.selectedPatientIds.map(patient_id => ({
                         holiday_id: id,
                         patient_id,
                    })));
               }
               const updated = await trx('sms_holiday_campaigns').where({ id }).first();
               await new SmsCampaignService(this.tenantId, trx).plan(
                    await this.planInput(trx, updated, actor, merged.mode === 'automatic' ? 'schedule' : 'send'),
                    actor,
               );
               return true;
          });
     }

     async preview(id: number, action: HolidayAction, actor: AuthUser) {
          const db = await this.db(actor);
          const row = await this.visible(db('sms_holiday_campaigns').where({ id }), actor).first();
          if (!row) smsFailure('Holiday campaign not found', 404);
          if (row.status === 'cancelled') smsFailure('This holiday campaign is cancelled', 409);
          if (action === 'schedule' && row.mode !== 'automatic') smsFailure('Only automatic holiday campaigns can be scheduled', 409);
          const existing = await db('sms_holiday_occurrences').where({ holiday_id: id }).first();
          if (existing) {
               const dispatch = existing.job_id == null ? null : await db('sms_campaign_dispatch').where({ jobid: existing.job_id }).first();
               const recipients = existing.job_id == null ? null : await db('primesmsjobrecipients').where({ jobid: existing.job_id }).count('* as count').first();
               if (!dispatch?.review_hash) smsFailure('Holiday campaign review evidence is unavailable', 503);
               return {
                    holidayId: Number(id),
                    action,
                    reviewFingerprint: dispatch.review_hash,
                    recipientCount: Number(recipients?.count || 0),
                    excluded: 0,
                    duplicates: 0,
                    segmentCount: null,
                    sandbox: !!dispatch.sandbox,
               };
          }
          const campaignInput = await this.planInput(db, row, actor, action);
          const plan = await new SmsCampaignService(this.tenantId, db).plan(campaignInput, actor);
          // Do not return patient destinations or personalized message bodies from a preview.
          return {
               holidayId: Number(row.id),
               action,
               reviewFingerprint: plan.fingerprint,
               recipientCount: plan.recipientCount,
               excluded: plan.excluded,
               duplicates: plan.duplicates,
               segmentCount: plan.segmentCount,
               sandbox: plan.sandbox,
          };
     }

     async queue(id: number, action: HolidayAction, reviewFingerprint: string, actor: AuthUser) {
          const db = await this.db(actor);
          return db.transaction(async (trx: any) => {
               const row = await this.visible(trx('sms_holiday_campaigns').where({ id }), actor).forUpdate().first();
               if (!row) smsFailure('Holiday campaign not found', 404);
               if (row.status === 'cancelled') smsFailure('This holiday campaign is cancelled', 409);
               if (action === 'schedule' && row.mode !== 'automatic') smsFailure('Only automatic holiday campaigns can be scheduled', 409);

               let occurrence = await trx('sms_holiday_occurrences').where({ holiday_id: id }).forUpdate().first();
               if (occurrence) {
                    if (occurrence.job_id == null) smsFailure('Holiday campaign queue setup is incomplete', 503);
                    if (action === 'send') {
                         // Manual send of an already scheduled occurrence moves that same durable job
                         // forward. It never creates a second campaign or resnapshots recipients.
                         const job = await trx('primesmsjobs').where({ jobid: occurrence.job_id }).forUpdate().first();
                         const dispatch = await trx('sms_campaign_dispatch').where({ jobid: occurrence.job_id }).forUpdate().first();
                         if (!job || !dispatch) smsFailure('Linked SMS campaign not found', 503);
                         if (dispatch.review_hash !== reviewFingerprint) {
                              smsFailure('The queued holiday campaign review does not match. Review it again before sending.', 409);
                         }
                         if (dispatch.state === 'queued') {
                              await trx('sms_campaign_dispatch').where({ jobid: occurrence.job_id }).update({
                                   available_at: new Date(),
                                   updated_at: new Date(),
                              });
                              await trx('primesmsjobs').where({ jobid: occurrence.job_id }).update({
                                   sendtype: 'immediate',
                                   scheduledat: null,
                                   status: 'pending',
                              });
                              await trx('sms_holiday_occurrences').where({ id: occurrence.id }).update({
                                   state: 'queued',
                                   updated_at: new Date(),
                              });
                              await trx('sms_holiday_campaigns').where({ id }).update({ status: 'queued', updated_at: new Date() });
                              return { holidayId: Number(id), jobId: Number(occurrence.job_id), status: 'queued' };
                         }
                         return {
                              holidayId: Number(id),
                              jobId: Number(occurrence.job_id),
                              status: dispatch.state,
                         };
                    }
                    return {
                         holidayId: Number(id),
                         jobId: Number(occurrence.job_id),
                         status: occurrence.state,
                    };
               }

               if (row.status !== 'draft') smsFailure('This holiday campaign is not available for queueing', 409);
               const campaignInput = await this.planInput(trx, row, actor, action);
               const campaigns = new SmsCampaignService(this.tenantId, trx);
               const plan = await campaigns.plan(campaignInput, actor);
               if (!plan.recipientCount) smsFailure('No patients with usable contact numbers remain');
               if (plan.fingerprint !== reviewFingerprint) smsFailure('The audience, contact details, message, or schedule changed. Review it again.', 409);

               const requestKey = randomUUID();
               const [occurrenceId] = await trx('sms_holiday_occurrences').insert({
                    holiday_id: id,
                    request_key: requestKey,
                    state: action === 'schedule' ? 'scheduled' : 'queued',
               });
               const jobId = await campaigns.enqueue({
                    ...campaignInput,
                    requestKey,
                    reviewFingerprint,
               }, actor);
               await trx('sms_holiday_occurrences').where({ id: occurrenceId }).update({
                    job_id: jobId,
                    state: action === 'schedule' ? 'scheduled' : 'queued',
                    updated_at: new Date(),
               });
               await trx('sms_holiday_campaigns').where({ id }).update({
                    status: action === 'schedule' ? 'scheduled' : 'queued',
                    updated_at: new Date(),
               });
               return {
                    holidayId: Number(id),
                    jobId: Number(jobId),
                    status: action === 'schedule' ? 'scheduled' : 'queued',
               };
          });
     }

     async cancel(id: number, actor: AuthUser) {
          const db = await this.db(actor);
          return db.transaction(async (trx: any) => {
               const row = await this.visible(trx('sms_holiday_campaigns').where({ id }), actor).forUpdate().first();
               if (!row) smsFailure('Holiday campaign not found', 404);
               const occurrence = await trx('sms_holiday_occurrences').where({ holiday_id: id }).forUpdate().first();
               if (occurrence?.job_id != null) {
                    await new SmsCampaignService(this.tenantId, trx).cancel(Number(occurrence.job_id), actor);
                    await trx('sms_holiday_occurrences').where({ id: occurrence.id }).update({ state: 'cancelled', updated_at: new Date() });
               }
               await trx('sms_holiday_campaigns').where({ id }).update({ status: 'cancelled', updated_at: new Date() });
               return true;
          });
     }
}
