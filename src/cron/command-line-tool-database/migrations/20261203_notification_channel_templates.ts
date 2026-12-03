import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
	if (await knex.schema.hasTable('notification_templates')
		&& !(await knex.schema.hasColumn('notification_templates', 'channel'))) {
		await knex.schema.alterTable('notification_templates', (table) => {
			table.string('channel', 20).notNullable().defaultTo('email');
		});
	}

	if (await knex.schema.hasTable('notification_template_versions')
		&& !(await knex.schema.hasColumn('notification_template_versions', 'channel'))) {
		await knex.schema.alterTable('notification_template_versions', (table) => {
			table.string('channel', 20).notNullable().defaultTo('email');
		});
	}

	if (await knex.schema.hasTable('notification_event_settings')
		&& !(await knex.schema.hasColumn('notification_event_settings', 'default_sms_template_id'))) {
		await knex.schema.alterTable('notification_event_settings', (table) => {
			table.integer('default_sms_template_id').unsigned().nullable();
		});
	}
}

export async function down(knex: Knex): Promise<void> {
	if (await knex.schema.hasTable('notification_event_settings')
		&& await knex.schema.hasColumn('notification_event_settings', 'default_sms_template_id')) {
		await knex.schema.alterTable('notification_event_settings', (table) => {
			table.dropColumn('default_sms_template_id');
		});
	}

	if (await knex.schema.hasTable('notification_template_versions')
		&& await knex.schema.hasColumn('notification_template_versions', 'channel')) {
		await knex.schema.alterTable('notification_template_versions', (table) => {
			table.dropColumn('channel');
		});
	}

	if (await knex.schema.hasTable('notification_templates')
		&& await knex.schema.hasColumn('notification_templates', 'channel')) {
		await knex.schema.alterTable('notification_templates', (table) => {
			table.dropColumn('channel');
		});
	}
}
