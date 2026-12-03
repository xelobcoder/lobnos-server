import { Knex } from 'knex';

const COLUMN = 'requirePatientContactNumber';

export async function up(knex: Knex): Promise<void> {
     if (!(await knex.schema.hasTable('applicationsettings'))) return;
     if (!(await knex.schema.hasColumn('applicationsettings', COLUMN))) {
          await knex.schema.alterTable('applicationsettings', (table) => {
               table.boolean(COLUMN).notNullable().defaultTo(false);
          });
     }
}

export async function down(knex: Knex): Promise<void> {
     if (!(await knex.schema.hasTable('applicationsettings'))) return;
     if (await knex.schema.hasColumn('applicationsettings', COLUMN)) {
          await knex.schema.alterTable('applicationsettings', (table) => {
               table.dropColumn(COLUMN);
          });
     }
}
