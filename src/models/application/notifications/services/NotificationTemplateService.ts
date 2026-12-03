import { CreateNotificationTemplateDto, UpdateNotificationTemplateDto } from '../dtos/NotificationDtos';
import { NotificationEventsRepo } from '../repositories/NotificationEventsRepo';
import { NotificationTemplatesRepo } from '../repositories/NotificationTemplatesRepo';
import { NotificationTemplateVersionsRepo } from '../repositories/NotificationTemplateVersionsRepo';
import { NotificationTemplateRenderer } from './NotificationTemplateRenderer';

export class NotificationTemplateService {
     constructor(
          private eventsRepo: NotificationEventsRepo,
          private templatesRepo: NotificationTemplatesRepo,
          private versionsRepo: NotificationTemplateVersionsRepo,
          private renderer: NotificationTemplateRenderer,
          private tenantId: number,
     ) { }

     async getTemplates(page?: number, count?: number, includeInactive = false) {
          return this.templatesRepo.findAll(page, count, includeInactive);
     }

     async getTemplateById(id: number) {
          return this.templatesRepo.findById(id);
     }

     async createTemplate(dto: CreateNotificationTemplateDto) {
          const event = await this.eventsRepo.findByCode(dto.eventCode);
          if (!event) throw new Error('Notification event not found');
          const subject = dto.channel === 'email' ? dto.subject : '';
          const htmlBody = dto.channel === 'email' ? dto.htmlBody || null : null;
          const plainBody = dto.plainBody || null;

          const templateId = await this.templatesRepo.create({
               event_id: event.id as number,
               channel: dto.channel,
               template_name: dto.templateName,
               subject,
               html_body: htmlBody,
               plain_body: plainBody,
               is_system: false,
               is_default: dto.isDefault,
               is_active: dto.isActive,
               created_by: dto.createdBy ?? null,
               updated_by: dto.createdBy ?? null,
          });

          await this.versionsRepo.create({
               template_id: templateId,
               version: 1,
               channel: dto.channel,
               subject,
               html_body: htmlBody,
               plain_body: plainBody,
               changed_by: dto.createdBy ?? null,
          });

          return this.templatesRepo.findById(templateId);
     }

     async updateTemplate(id: number, dto: UpdateNotificationTemplateDto) {
          const current = await this.templatesRepo.findById(id);
          if (!current) throw new Error('Template not found');
          const channel = current.channel || 'email';
          const subject = dto.subject ?? current.subject;
          const htmlBody = dto.htmlBody !== undefined ? dto.htmlBody : current.html_body ?? null;
          const plainBody = dto.plainBody !== undefined ? dto.plainBody : current.plain_body ?? null;
          if (channel === 'email' && (!subject.trim() || !(htmlBody?.trim() || plainBody?.trim()))) {
               throw new Error('Email templates require a subject and HTML or plain-text content.');
          }
          if (channel === 'sms' && !plainBody?.trim()) {
               throw new Error('SMS templates require message text.');
          }

          const payload = {
               ...(dto.templateName !== undefined ? { template_name: dto.templateName } : {}),
               ...(dto.subject !== undefined ? { subject: dto.subject } : {}),
               ...(dto.htmlBody !== undefined ? { html_body: dto.htmlBody } : {}),
               ...(dto.plainBody !== undefined ? { plain_body: dto.plainBody } : {}),
               ...(dto.isDefault !== undefined ? { is_default: dto.isDefault } : {}),
               ...(dto.isActive !== undefined ? { is_active: dto.isActive } : {}),
               ...(dto.updatedBy !== undefined ? { updated_by: dto.updatedBy } : {}),
          };

          await this.templatesRepo.update(id, payload);

          const version = (await this.versionsRepo.findLatestVersion(id)) + 1;
          await this.versionsRepo.create({
               template_id: id,
               version,
               channel,
               subject,
               html_body: htmlBody,
               plain_body: plainBody,
               changed_by: dto.updatedBy ?? null,
          });

          return this.templatesRepo.findById(id);
     }

     async deleteTemplate(id: number) {
          return this.templatesRepo.delete(id);
     }

     async previewTemplate(id: number, variables: Record<string, unknown>) {
          const template = await this.templatesRepo.findById(id);
          if (!template) throw new Error('Template not found');

          return this.renderer.render(
               template.subject,
               template.html_body || '',
               template.plain_body || '',
               variables,
          );
     }

     async getTemplateVersions(id: number, page?: number, count?: number) {
          return this.versionsRepo.findAllByTemplate(id, page, count);
     }
}
