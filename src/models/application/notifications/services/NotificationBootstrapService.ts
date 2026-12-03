import KnexConnection from '../../../../database/KnexConnections';
import logger from '../../../../hooks/logger';
import { NotificationEventsRepo } from '../repositories/NotificationEventsRepo';
import { NotificationTemplatesRepo } from '../repositories/NotificationTemplatesRepo';
import { NotificationTemplateVariablesRepo } from '../repositories/NotificationTemplateVariablesRepo';
import { NotificationTemplateVersionsRepo } from '../repositories/NotificationTemplateVersionsRepo';
import { NotificationEventContextService } from './NotificationEventContextService';

// Home-collection events predate the domain catalog and remain supported.
const LEGACY_EVENT_CODES = [
     'HOME_COLLECTION_SCHEDULED',
     'HOME_COLLECTION_ASSIGNED',
     'HOME_COLLECTION_STATUS_UPDATED',
];

async function ensureCoreTables(tenantId: number) {
     const connection = await KnexConnection(tenantId);

     if (!(await connection.schema.hasTable('notification_events'))) {
          await connection.schema.createTable('notification_events', (table) => {
               table.increments('id').primary();
               table.string('event_code', 100).notNullable().unique();
               table.string('event_name', 255).notNullable();
               table.text('description').nullable();
               table.string('module', 100).notNullable();
               table.boolean('is_system').notNullable().defaultTo(true);
               table.boolean('is_active').notNullable().defaultTo(true);
               table.timestamps(true, true);
          });
     }

     if (!(await connection.schema.hasTable('notification_templates'))) {
          await connection.schema.createTable('notification_templates', (table) => {
               table.increments('id').primary();
               table.integer('event_id').unsigned().notNullable();
               table.string('channel', 20).notNullable().defaultTo('email');
               table.string('template_name', 255).notNullable();
               table.string('subject', 500).notNullable();
               table.text('html_body', 'longtext').nullable();
               table.text('plain_body', 'longtext').nullable();
               table.boolean('is_system').notNullable().defaultTo(false);
               table.boolean('is_default').notNullable().defaultTo(false);
               table.boolean('is_active').notNullable().defaultTo(true);
               table.integer('created_by').unsigned().nullable();
               table.integer('updated_by').unsigned().nullable();
               table.timestamps(true, true);
               table.index(['event_id']);
               table.foreign('event_id').references('id').inTable('notification_events').onDelete('CASCADE');
          });
     }

     if (!(await connection.schema.hasTable('notification_template_variables'))) {
          await connection.schema.createTable('notification_template_variables', (table) => {
               table.increments('id').primary();
               table.integer('event_id').unsigned().notNullable();
               table.string('variable_name', 100).notNullable();
               table.string('display_name', 255).notNullable();
               table.string('data_type', 50).notNullable();
               table.text('description').nullable();
               table.string('example_value', 500).nullable();
               table.boolean('is_required').notNullable().defaultTo(false);
               table.timestamp('created_at').defaultTo(connection.fn.now());
               table.unique(['event_id', 'variable_name']);
               table.foreign('event_id').references('id').inTable('notification_events').onDelete('CASCADE');
          });
     }

     if (!(await connection.schema.hasTable('notification_event_settings'))) {
          await connection.schema.createTable('notification_event_settings', (table) => {
               table.increments('id').primary();
               table.integer('event_id').unsigned().notNullable();
               table.boolean('email_enabled').notNullable().defaultTo(true);
               table.boolean('sms_enabled').notNullable().defaultTo(false);
               table.boolean('whatsapp_enabled').notNullable().defaultTo(false);
               table.boolean('in_app_enabled').notNullable().defaultTo(true);
               table.integer('default_template_id').unsigned().nullable();
               table.integer('default_sms_template_id').unsigned().nullable();
               table.timestamps(true, true);
               table.unique(['event_id']);
               table.foreign('event_id').references('id').inTable('notification_events').onDelete('CASCADE');
          });
     }

     if (!(await connection.schema.hasTable('notification_event_recipients'))) {
          await connection.schema.createTable('notification_event_recipients', (table) => {
               table.increments('id').primary();
               table.integer('event_id').unsigned().notNullable();
               table.string('recipient_type', 50).notNullable();
               table.boolean('is_required').notNullable().defaultTo(false);
               table.string('email_override', 255).nullable();
               table.boolean('is_active').notNullable().defaultTo(true);
               table.timestamps(true, true);
               table.unique(['event_id', 'recipient_type']);
               table.foreign('event_id').references('id').inTable('notification_events').onDelete('CASCADE');
          });
     }

     if (!(await connection.schema.hasTable('notification_template_versions'))) {
          await connection.schema.createTable('notification_template_versions', (table) => {
               table.increments('id').primary();
               table.integer('template_id').unsigned().notNullable();
               table.integer('version').notNullable();
               table.string('channel', 20).notNullable().defaultTo('email');
               table.string('subject', 500).notNullable();
               table.text('html_body', 'longtext').nullable();
               table.text('plain_body', 'longtext').nullable();
               table.integer('changed_by').unsigned().nullable();
               table.timestamp('created_at').defaultTo(connection.fn.now());
               table.foreign('template_id').references('id').inTable('notification_templates').onDelete('CASCADE');
          });
     }

     if (!(await connection.schema.hasColumn('notification_templates', 'channel'))) {
          await connection.schema.alterTable('notification_templates', (table) => {
               table.string('channel', 20).notNullable().defaultTo('email');
          });
     }
     if (!(await connection.schema.hasColumn('notification_template_versions', 'channel'))) {
          await connection.schema.alterTable('notification_template_versions', (table) => {
               table.string('channel', 20).notNullable().defaultTo('email');
          });
     }
     if (!(await connection.schema.hasColumn('notification_event_settings', 'default_sms_template_id'))) {
          await connection.schema.alterTable('notification_event_settings', (table) => {
               table.integer('default_sms_template_id').unsigned().nullable();
          });
     }

}

async function seedEvents(tenantId: number) {
     const connection = await KnexConnection(tenantId);

     for (const eventCode of LEGACY_EVENT_CODES) {
          const exists = await connection('notification_events').where({ event_code: eventCode }).first();
          if (exists) continue;

          await connection('notification_events').insert({
               event_code: eventCode,
               event_name: eventCode.replace(/_/g, ' '),
               description: `${eventCode.replace(/_/g, ' ')} notification event`,
               module: 'sample',
               is_system: true,
               is_active: true,
          });
     }
}

async function seedDefaultEventSettings(tenantId: number) {
     const connection = await KnexConnection(tenantId);
     const events = await connection('notification_events').select('id', 'event_code');
     const appointmentSmsBodies: Record<string, string> = {
          APPOINTMENT_CREATED: 'Hi {{patient_name}}, your appointment is booked for {{appointment_date}} at {{appointment_time}}. Reply to {{branch_phone}} for help.',
          APPOINTMENT_CONFIRMED: 'Hi {{patient_name}}, your appointment is confirmed for {{appointment_date}} at {{appointment_time}}. Reply to {{branch_phone}} for help.',
          APPOINTMENT_RESCHEDULED: 'Hi {{patient_name}}, your appointment is now {{appointment_date}} at {{appointment_time}}. Reply to {{branch_phone}} for help.',
          APPOINTMENT_CANCELLED: 'Hi {{patient_name}}, your appointment for {{appointment_date}} has been cancelled. Reply to {{branch_phone}} for help.',
          APPOINTMENT_REMINDER: 'Reminder: {{patient_name}}, your appointment is {{appointment_date}} at {{appointment_time}}. Reply to {{branch_phone}} for help.',
          APPOINTMENT_MISSED: 'Hi {{patient_name}}, we missed you at your appointment. Contact {{branch_phone}} to reschedule.',
     };

     for (const event of events) {
          const defaultTemplate = await connection('notification_templates')
               .select('id')
               .where({
                    event_id: event.id,
                    channel: 'email',
                    is_system: true,
                    is_default: true,
               })
               .first();

          const defaultTemplateId = defaultTemplate ? Number(defaultTemplate.id) : null;
          let defaultSmsTemplateId: number | null = null;
          const defaultSmsBody = appointmentSmsBodies[event.event_code];
          if (defaultSmsBody) {
               let smsTemplate = await connection('notification_templates')
                    .where({ event_id: event.id, channel: 'sms', is_system: true, is_default: true })
                    .first();
               if (!smsTemplate) {
                    const inserted = await connection('notification_templates').insert({
                         event_id: event.id,
                         channel: 'sms',
                         template_name: `${event.event_code.replace(/_/g, ' ')} SMS Default`,
                         subject: '',
                         html_body: null,
                         plain_body: defaultSmsBody,
                         is_system: true,
                         is_default: true,
                         is_active: true,
                         created_by: null,
                         updated_by: null,
                    });
                    const id = Number(Array.isArray(inserted) ? inserted[0] : inserted);
                    await connection('notification_template_versions').insert({
                         template_id: id,
                         version: 1,
                         channel: 'sms',
                         subject: '',
                         html_body: null,
                         plain_body: defaultSmsBody,
                         changed_by: null,
                    });
                    smsTemplate = { id };
               }
               defaultSmsTemplateId = Number(smsTemplate.id);
          }

          const exists = await connection('notification_event_settings')
               .where({ event_id: event.id })
               .first();

          if (!exists) {
               await connection('notification_event_settings').insert({
                    event_id: event.id,
                    email_enabled: true,
                    sms_enabled: false,
                    whatsapp_enabled: false,
                    in_app_enabled: true,
                    default_template_id: defaultTemplateId,
                    default_sms_template_id: defaultSmsTemplateId,
               });
               continue;
          }

          const configuredEmailTemplate = exists.default_template_id
               ? await connection('notification_templates')
                    .select('id')
                    .where({
                         id: exists.default_template_id,
                         event_id: event.id,
                         channel: 'email',
                         is_active: true,
                    })
                    .first()
               : null;
          const configuredSmsTemplate = exists.default_sms_template_id
               ? await connection('notification_templates')
                    .select('id')
                    .where({
                         id: exists.default_sms_template_id,
                         event_id: event.id,
                         channel: 'sms',
                         is_active: true,
                    })
                    .first()
               : null;

          const updates: Record<string, any> = {};
          if (!configuredEmailTemplate && defaultTemplateId) {
               updates.default_template_id = defaultTemplateId;
          }
          if (!configuredSmsTemplate && defaultSmsTemplateId) {
               updates.default_sms_template_id = defaultSmsTemplateId;
          }
          if (Object.keys(updates).length > 0) {
               updates.updated_at = connection.fn.now();
               await connection('notification_event_settings')
                    .where({ id: exists.id })
                    .update(updates);
          }
     }
}

function defaultRecipientsForEvent(eventCode: string): Array<{ recipient_type: string; is_required: boolean }> {
     if (eventCode.startsWith('PATIENT_')) return [{ recipient_type: 'PATIENT', is_required: true }];
     if (eventCode.startsWith('APPOINTMENT_')) return [{ recipient_type: 'PATIENT', is_required: true }];
     if (eventCode.startsWith('SAMPLE_')) return [
          { recipient_type: 'PATIENT', is_required: true },
          { recipient_type: 'DOCTOR', is_required: false },
     ];
     if (eventCode.startsWith('RESULT_') || eventCode.startsWith('REPORT_')) return [{ recipient_type: 'PATIENT', is_required: true }];
     if (eventCode === 'CRITICAL_RESULT') return [
          { recipient_type: 'LAB_MANAGER', is_required: false },
          { recipient_type: 'DOCTOR', is_required: false },
     ];
     if (eventCode.startsWith('INVOICE_') || eventCode.startsWith('PAYMENT_') || eventCode.startsWith('REFUND_')) return [{ recipient_type: 'PATIENT', is_required: true }];
     if (eventCode.startsWith('PAYROLL_') || eventCode.startsWith('PAYSLIP_') || eventCode.startsWith('SALARY_')) return [{ recipient_type: 'STAFF', is_required: true }];
     if (eventCode.startsWith('PURCHASE_ORDER_')) return [{ recipient_type: 'SUPPLIER', is_required: true }];
     if (eventCode.startsWith('SUPPLIER_')) return [
          { recipient_type: 'SUPPLIER', is_required: false },
          { recipient_type: 'STAFF', is_required: false },
     ];
     if (eventCode.startsWith('USER_') || eventCode === 'PASSWORD_RESET') return [{ recipient_type: 'DOCTOR', is_required: true }];
     return [];
}

async function seedDefaultRecipients(tenantId: number) {
     const connection = await KnexConnection(tenantId);
     const events = await connection('notification_events').select('id', 'event_code');

     for (const event of events) {
          const defaults = defaultRecipientsForEvent(event.event_code);
          for (const recipient of defaults) {
               const exists = await connection('notification_event_recipients')
                    .where({ event_id: event.id, recipient_type: recipient.recipient_type })
                    .first();

               if (!exists) {
                    await connection('notification_event_recipients').insert({
                         event_id: event.id,
                         recipient_type: recipient.recipient_type,
                         is_required: recipient.is_required,
                         is_active: true,
                    });
               }
          }
     }
}

export async function bootstrapNotificationDefinitions(tenantId = 1) {
     await ensureCoreTables(tenantId);
     await seedEvents(tenantId);

     const eventsRepo = new NotificationEventsRepo(tenantId);
     const templatesRepo = new NotificationTemplatesRepo(tenantId);
     const variablesRepo = new NotificationTemplateVariablesRepo(tenantId);
     const versionsRepo = new NotificationTemplateVersionsRepo(tenantId);
     const eventContextService = new NotificationEventContextService(
          eventsRepo,
          templatesRepo,
          variablesRepo,
          versionsRepo,
          tenantId,
     );

     const syncResult = await eventContextService.ensureSystemDefinitions();
     await seedDefaultEventSettings(tenantId);
     await seedDefaultRecipients(tenantId);

     const seededEvents = syncResult.length;
     const insertedVariables = syncResult.reduce((acc, row) => acc + row.variablesInserted, 0);
     const createdTemplates = syncResult.filter((row) => row.templateCreated).length;
     const backfilledTemplates = syncResult.filter((row) => row.templateBackfilled).length;

     logger.info('Notifications bootstrap complete', {
          tenantId,
          seededEvents,
          insertedVariables,
          createdTemplates,
          backfilledTemplates,
     });

     return {
          tenantId,
          seededEvents,
          insertedVariables,
          createdTemplates,
          backfilledTemplates,
          events: syncResult,
     };
}
