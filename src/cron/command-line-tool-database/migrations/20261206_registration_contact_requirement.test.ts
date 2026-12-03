import knex from 'knex';
import { describe, expect, it } from 'vitest';
import { up } from './20261206_registration_contact_requirement';

describe('registration contact requirement migration', () => {
     it('adds an optional-by-default policy for existing and new facilities', async () => {
          const db = knex({ client: 'mysql2' });
          const statements: string[] = [];
          try {
               await up({
                    schema: {
                         hasTable: async () => true,
                         hasColumn: async () => false,
                         alterTable: async (name: string, action: Parameters<typeof db.schema.alterTable>[1]) => {
                              statements.push(...db.schema.alterTable(name, action).toSQL().map(statement => statement.sql));
                         },
                    },
               } as any);
               expect(statements).toEqual([
                    'alter table `applicationsettings` add `requirePatientContactNumber` boolean not null default \'0\'',
               ]);
          } finally {
               await db.destroy();
          }
     });
});
