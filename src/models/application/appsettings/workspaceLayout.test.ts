import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ connection: vi.fn(), query: vi.fn(), migrateBillingLayout: vi.fn(), migrateRegistrationContactRequirement: vi.fn(), bootstrap: vi.fn() }));
vi.mock('../../../database/KnexConnections', () => ({ default: mocks.connection }));
vi.mock('../../../hooks/helper', () => ({ promisifyQuery: mocks.query }));
vi.mock('./services/regions-districts-service', () => ({ default: class {} }));
vi.mock('./ApplicationSettingsBootstrapper', () => ({ bootstrapApplicationSettings: mocks.bootstrap }));
vi.mock('../../../cron/command-line-tool-database/migrations/20261025_billing_layout', () => ({
     up: mocks.migrateBillingLayout,
}));
vi.mock('../../../cron/command-line-tool-database/migrations/20261206_registration_contact_requirement', () => ({
     up: mocks.migrateRegistrationContactRequirement,
}));

import ApplicationSettings from './appset';
import { isWorkspaceLayout } from './workspaceLayout';

describe('workspace layout settings', () => {
     beforeEach(() => {
          vi.clearAllMocks();
          mocks.migrateBillingLayout.mockResolvedValue(undefined);
          mocks.migrateRegistrationContactRequirement.mockResolvedValue(undefined);
     });

     it.each(['classic', 'zoho', 'claude', 'ribbon', 'slack', 'portal'])('accepts %s', value => {
          expect(isWorkspaceLayout(value)).toBe(true);
     });
     it.each([undefined, null, '', 'Classic', ' classic', 'zoho ', 'modern', 1, {}, ['claude']])('rejects %j', value => {
          expect(isWorkspaceLayout(value)).toBe(false);
     });

     it.each(['classic', 'zoho', 'claude', 'ribbon', 'slack', 'portal', undefined, null, 'invalid'])('exposes %j as normal application settings', async value => {
          mocks.query.mockResolvedValue([{ keyid: 1, country_code: 'GH', workspaceLayout: value, services: '{"enabled":true}', billingsettings: '{"hasNightAdjustment":false}' }]);
          const result = await new ApplicationSettings().getAllAppSettings(42);
          expect(mocks.query).toHaveBeenCalledWith(42, 'SELECT * FROM applicationsettings WHERE keyid = 1');
          if (!result) throw new Error('Expected application settings to be returned');
          expect(result.workspaceLayout).toBe(isWorkspaceLayout(value) ? value : 'classic');
          expect(result.analyticsFinancialDataMode).toBe('locked_only');
          expect(result.services).toEqual({ enabled: true });
     });
     it('reports an initialization failure rather than returning empty settings', async () => {
          mocks.query.mockResolvedValue([]);
          await expect(new ApplicationSettings().getAllAppSettings(42)).rejects.toThrow('Unable to initialize');
     });

     function tenant(existing: any = { keyid: 1, workspaceLayout: 'classic', headerColor: '#fff' }) {
          const first = vi.fn().mockResolvedValue(existing);
          const update = vi.fn().mockResolvedValue(0); // MySQL can report no changes for an identical value.
          const builder = { where: vi.fn().mockReturnThis(), forUpdate: vi.fn().mockReturnThis(), first, update };
          const trx = vi.fn(() => builder);
          const transaction = vi.fn(async action => action(trx));
          return { builder, trx, transaction, db: { transaction } };
     }
     it.each(['zoho', 'portal'] as const)('awaits the tenant connection and only updates the singleton column for %s in a transaction', async layout => {
          const a = tenant();
          const b = tenant();
          mocks.connection.mockImplementation(async id => id === 42 ? a.db : b.db);
          await expect(new ApplicationSettings().updateWorkspaceLayout(42, layout)).resolves.toBe(true);
          expect(mocks.connection).toHaveBeenCalledWith(42);
          expect(a.transaction).toHaveBeenCalledOnce();
          expect(a.trx).toHaveBeenCalledWith('applicationsettings');
          expect(a.builder.where).toHaveBeenCalledWith({ keyid: 1 });
          expect(a.builder.forUpdate).toHaveBeenCalledOnce();
          expect(a.builder.update).toHaveBeenCalledWith({ workspaceLayout: layout });
          expect(b.transaction).not.toHaveBeenCalled();
     });
     it('allows an idempotent PATCH without treating zero changed rows as failure', async () => {
          const t = tenant();
          mocks.connection.mockResolvedValue(t.db);
          await expect(new ApplicationSettings().updateWorkspaceLayout(42, 'classic')).resolves.toBe(true);
     });
     it('does not insert incomplete settings or update other rows when singleton is missing', async () => {
          const t = tenant(null);
          mocks.connection.mockResolvedValue(t.db);
          await expect(new ApplicationSettings().updateWorkspaceLayout(42, 'claude')).resolves.toBe(false);
          expect(t.builder.update).not.toHaveBeenCalled();
     });
     it.each([true, false])('stores whether a facility requires a patient contact number: %s', async required => {
          const t = tenant();
          mocks.connection.mockResolvedValue(t.db);
          await expect(new ApplicationSettings().updateRegistrationContactRequirement(42, required)).resolves.toBe(true);
          expect(mocks.migrateRegistrationContactRequirement).toHaveBeenCalledWith(t.db);
          expect(t.builder.update).toHaveBeenCalledWith({ requirePatientContactNumber: required ? 1 : 0 });
     });
     it('rejects invalid contact requirement values before opening a connection', async () => {
          await expect(new ApplicationSettings().updateRegistrationContactRequirement(42, 'false' as any)).rejects.toThrow('requirePatientContactNumber must be a boolean');
          expect(mocks.connection).not.toHaveBeenCalled();
     });
     it('defaults legacy facilities to optional contact numbers', async () => {
          mocks.query.mockResolvedValue([{ keyid: 1, country_code: 'GH', billingsettings: '{"hasNightAdjustment":false}' }]);
          await expect(new ApplicationSettings().getRegistrationContactRequirement(42)).resolves.toBe(false);
     });
     it('reads the required contact setting from the facility record', async () => {
          mocks.query.mockResolvedValue([{ keyid: 1, country_code: 'GH', requirePatientContactNumber: 1, billingsettings: '{"hasNightAdjustment":false}' }]);
          await expect(new ApplicationSettings().getRegistrationContactRequirement(42)).resolves.toBe(true);
     });
     it('preserves the persisted layout when legacy general settings are saved', async () => {
          const t = tenant({ keyid: 1, workspaceLayout: 'claude' });
          t.builder.update.mockResolvedValue(1);
          mocks.connection.mockResolvedValue(t.db);
          await new ApplicationSettings().updateApplicationSettings(42, { workspaceLayout: 'zoho' } as any);
          expect(mocks.migrateBillingLayout).toHaveBeenCalledWith(t.db);
          // Only the dedicated validated PATCH writes this column; the legacy settings form cannot reset it.
          expect(t.builder.update).toHaveBeenCalledOnce();
          expect(t.builder.update.mock.calls[0][0]).not.toHaveProperty('workspaceLayout');
     });
     it('persists SMS activation and keeps the legacy services flag synchronized', async () => {
          const t = tenant({ keyid: 1, smsActivated: 0, services: '{}' });
          t.builder.update.mockResolvedValue(1);
          mocks.connection.mockResolvedValue(t.db);
          await new ApplicationSettings().updateApplicationSettings(42, {
               smsActivated: 1,
               services: { isConnectedInventory: 1 },
          } as any);
          const record = t.builder.update.mock.calls[0][0];
          expect(record.smsActivated).toBe(1);
          expect(JSON.parse(record.services)).toMatchObject({
               isConnectedInventory: 1,
               isSmsServicesConnected: 1,
          });
     });
     it('preserves SMS activation when an older settings client omits the field', async () => {
          const t = tenant({ keyid: 1, smsActivated: 1, services: '{"isConnectedInventory":1}' });
          t.builder.update.mockResolvedValue(1);
          mocks.connection.mockResolvedValue(t.db);
          await new ApplicationSettings().updateApplicationSettings(42, {} as any);
          const record = t.builder.update.mock.calls[0][0];
          expect(record.smsActivated).toBe(1);
          expect(JSON.parse(record.services)).toMatchObject({
               isConnectedInventory: 1,
               isSmsServicesConnected: 1,
          });
     });
     it('preserves configured billing settings when the general settings form omits them', async () => {
          const configured = { hasNightAdjustment: true, nightAdjustmentValue: '8', nightAdjustmentMode: 'absolute', startTime: '22:00', endTime: '06:00' };
          const t = tenant({ keyid: 1, services: '{}', billingsettings: JSON.stringify(configured) });
          mocks.connection.mockResolvedValue(t.db);
          await new ApplicationSettings().updateApplicationSettings(42, {} as any);
          expect(JSON.parse(t.builder.update.mock.calls[0][0].billingsettings)).toEqual(configured);
     });
     it('treats an unchanged application settings update as successful', async () => {
          const t = tenant({ keyid: 1, smsActivated: 0, services: '{}' });
          mocks.connection.mockResolvedValue(t.db);
          await expect(new ApplicationSettings().updateApplicationSettings(42, {} as any)).resolves.toBe(true);
     });
     it('validates at the data boundary before resolving any connection', async () => {
          await expect(new ApplicationSettings().updateWorkspaceLayout(42, 'injected' as any)).rejects.toThrow('Invalid workspaceLayout');
          expect(mocks.connection).not.toHaveBeenCalled();
     });
     it('propagates failed writes to the transaction', async () => {
          const t = tenant();
          t.builder.update.mockRejectedValue(new Error('write failed'));
          mocks.connection.mockResolvedValue(t.db);
          await expect(new ApplicationSettings().updateWorkspaceLayout(42, 'claude')).rejects.toThrow('write failed');
     });
     it.each(['multi-compact', 'multi-primary-two'] as const)('saves and reads the facility billing layout %s', async billingLayout => {
          const t = tenant({ keyid: 1, billingLayout: 'multi-compact' });
          mocks.connection.mockResolvedValue(t.db);
          await new ApplicationSettings().updateApplicationSettings(42, { billingLayout } as any);
          expect(t.builder.update).toHaveBeenCalledWith(expect.objectContaining({ billingLayout }));
          mocks.query.mockResolvedValue([{ keyid: 1, country_code: 'GH', billingLayout, billingsettings: '{"hasNightAdjustment":false}' }]);
          expect((await new ApplicationSettings().getAllAppSettings(42))?.billingLayout).toBe(billingLayout);
     });
     it('preserves billing layout when an older settings client omits the new field', async () => {
          const t = tenant({ keyid: 1, billingLayout: 'multi-primary-two' }); mocks.connection.mockResolvedValue(t.db);
          await new ApplicationSettings().updateApplicationSettings(42, {} as any);
          expect(t.builder.update).toHaveBeenCalledWith(expect.objectContaining({ billingLayout: 'multi-primary-two' }));
     });
     it('rejects invalid billing layouts before opening a connection', async () => {
          await expect(new ApplicationSettings().updateApplicationSettings(42, { billingLayout: 'injected' } as any)).rejects.toThrow('Invalid billing layout');
          expect(mocks.connection).not.toHaveBeenCalled();
     });
     it('defaults missing and unrecognized billing layouts to the current compact page', async () => {
          for (const billingLayout of [undefined, null, 'unknown']) {
               mocks.query.mockResolvedValue([{ keyid: 1, country_code: 'GH', billingLayout, billingsettings: '{"hasNightAdjustment":false}' }]);
               expect((await new ApplicationSettings().getAllAppSettings(42))?.billingLayout).toBe('multi-compact');
          }
     });
     it.each(['direct','separate_cashier'] as const)('saves and reads laboratory payment workflow %s',async labCheckoutMode=>{
          const t=tenant({keyid:1,labCheckoutMode:'direct'});mocks.connection.mockResolvedValue(t.db);
          await new ApplicationSettings().updateApplicationSettings(42,{labCheckoutMode} as any);
          expect(t.builder.update).toHaveBeenCalledWith(expect.objectContaining({labCheckoutMode}));
          mocks.query.mockResolvedValue([{keyid:1,country_code:'GH',labCheckoutMode,billingsettings:'{"hasNightAdjustment":false}'}]);expect((await new ApplicationSettings().getAllAppSettings(42))?.labCheckoutMode).toBe(labCheckoutMode);
     });
     it('preserves the cashier workflow when an older settings client omits it',async()=>{
          const t=tenant({keyid:1,labCheckoutMode:'separate_cashier'});mocks.connection.mockResolvedValue(t.db);await new ApplicationSettings().updateApplicationSettings(42,{} as any);expect(t.builder.update).toHaveBeenCalledWith(expect.objectContaining({labCheckoutMode:'separate_cashier'}));
     });
     it('rejects an unknown lab workflow before opening a connection',async()=>{await expect(new ApplicationSettings().updateApplicationSettings(42,{labCheckoutMode:'invalid'} as any)).rejects.toThrow('Invalid laboratory checkout mode');expect(mocks.connection).not.toHaveBeenCalled()});

     it.each(['locked_only', 'all_records'] as const)('saves and exposes analytics financial data mode %s', async mode => {
          const t = tenant({ keyid: 1, analyticsFinancialDataMode: 'locked_only' });
          mocks.connection.mockResolvedValue(t.db);
          await new ApplicationSettings().updateApplicationSettings(42, { analyticsFinancialDataMode: mode } as any);
          expect(t.builder.update).toHaveBeenCalledWith(expect.objectContaining({ analyticsFinancialDataMode: mode }));

          mocks.query.mockResolvedValue([{
               keyid: 1, country_code: 'GH', analyticsFinancialDataMode: mode,
               billingsettings: '{"hasNightAdjustment":false}',
          }]);
          expect((await new ApplicationSettings().getAllAppSettings(42))?.analyticsFinancialDataMode).toBe(mode);
     });

     it('preserves the analytics financial data mode when older settings clients omit it', async () => {
          const t = tenant({ keyid: 1, analyticsFinancialDataMode: 'all_records' });
          mocks.connection.mockResolvedValue(t.db);
          await new ApplicationSettings().updateApplicationSettings(42, {} as any);
          expect(t.builder.update).toHaveBeenCalledWith(expect.objectContaining({ analyticsFinancialDataMode: 'all_records' }));
     });

     it('rejects unsupported analytics financial data modes before opening a connection', async () => {
          await expect(new ApplicationSettings().updateApplicationSettings(42, { analyticsFinancialDataMode: 'unlocked_only' } as any))
               .rejects.toThrow('Invalid analytics financial data mode');
          expect(mocks.connection).not.toHaveBeenCalled();
     });
});
