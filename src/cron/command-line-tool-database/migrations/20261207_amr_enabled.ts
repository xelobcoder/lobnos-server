import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
     if (!(await knex.schema.hasTable('applicationsettings'))) return;
     if (!(await knex.schema.hasColumn('applicationsettings', 'amrEnabled'))) {
          await knex.schema.alterTable('applicationsettings', table => {
               table.boolean('amrEnabled').notNullable().defaultTo(true);
          });
     }
}

export async function down(knex: Knex): Promise<void> {
     if (await knex.schema.hasTable('applicationsettings') && await knex.schema.hasColumn('applicationsettings', 'amrEnabled')) {
          await knex.schema.alterTable('applicationsettings', table => table.dropColumn('amrEnabled'));
     }
}
