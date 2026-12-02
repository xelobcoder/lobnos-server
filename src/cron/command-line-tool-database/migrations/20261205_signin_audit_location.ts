import { Knex } from 'knex';

const columns: Array<[string, (table: Knex.TableBuilder) => void]> = [
     ['location_city', table => table.string('location_city', 120).nullable()],
     ['location_region', table => table.string('location_region', 120).nullable()],
     ['location_country', table => table.string('location_country', 120).nullable()],
     ['location_country_code', table => table.string('location_country_code', 2).nullable()],
     ['location_accuracy_km', table => table.integer('location_accuracy_km').unsigned().nullable()],
     ['user_agent', table => table.string('user_agent', 512).nullable()],
];

export async function up(knex: Knex): Promise<void> {
     if (!(await knex.schema.hasTable('patient_portal_audit'))) return;
     for (const [name, addColumn] of columns) {
          if (!(await knex.schema.hasColumn('patient_portal_audit', name))) {
               await knex.schema.alterTable('patient_portal_audit', table => addColumn(table));
          }
     }
}

export async function down(knex: Knex): Promise<void> {
     if (!(await knex.schema.hasTable('patient_portal_audit'))) return;
     for (const [name] of [...columns].reverse()) {
          if (await knex.schema.hasColumn('patient_portal_audit', name)) {
               await knex.schema.alterTable('patient_portal_audit', table => table.dropColumn(name));
          }
     }
}
