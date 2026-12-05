import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
     connection: vi.fn(), send: vi.fn(), event: vi.fn(), info: vi.fn(), patient: vi.fn(), parse: vi.fn(), company: vi.fn(), criticalHold: vi.fn(), resolveRecipient: vi.fn(),
}));
vi.mock('../../../../database/KnexConnections', () => ({ default: mocks.connection }));
vi.mock('../../../../hooks/configuration', () => ({ configuration: { isMultiTenant: false } }));
vi.mock('../../../clincians/clinicianClass', () => ({ default: class {} }));
vi.mock('../../../organization/organization', () => ({ default: class {} }));
vi.mock('../../../registration/registration', () => ({ default: class { getPatientBasicData = mocks.patient; } }));
vi.mock('../../../settings/companyProfile', () => ({ getAllCompanyProfiles: mocks.company }));
vi.mock('../../integrations/Arkesel', () => ({ SmsService: class { sendSms = mocks.send; } }));
vi.mock('../PrimeSms/SmsMessageParser', () => ({ SmsMessageParser: { parse: mocks.parse } }));
vi.mock('./PrimesmsEventsRepository', () => ({ PrimesmsEventsRepository: class { findByCode = mocks.event; } }));
vi.mock('../../../../hooks/logger', () => ({ default: { info: mocks.info } }));
vi.mock('../../../operations/CriticalActionService', () => ({ criticalHoldApplies: mocks.criticalHold }));
vi.mock('../PatientSmsRecipients', () => ({ resolvePatientSmsRecipient: mocks.resolveRecipient }));
import { PrimeEventsSMSDataSource } from './PrimeEventsDataSource';

const config = (enabled: boolean) => JSON.stringify({
     branchMode: 'single', currency: 'GHS', modules: {
          pharmacy: { enabled: false, monthlyPrice: '0' }, email: { enabled: false, monthlyPrice: '0' },
          sms: { enabled, monthlyPrice: '10' }, inventory: { enabled: false, monthlyPrice: '0' },
          deviceInterfacing: { enabled: false, monthlyPrice: '0' },
     },
});
describe('facility SMS event activation', () => {
     beforeEach(() => vi.clearAllMocks());
     const settings = (moduleConfiguration?: string, smsActivated = 1) =>
          mocks.connection.mockResolvedValue(() => ({ where: () => ({ first: async () => ({ moduleConfiguration, smsActivated }) }) }));
     it('does not send automatic SMS for a disabled facility and logs the skip', async () => {
          settings(config(false));
          const source = new PrimeEventsSMSDataSource(654321);
          expect(await source.isEventActive('registration')).toBe(false);
          expect(await source.sendSMSMessage('message', '0201234567', 'registration', 1, true, 1)).toEqual({ status: false });
          expect(mocks.send).not.toHaveBeenCalled();
          expect(mocks.info).toHaveBeenCalled();
     });
     it('preserves legacy event behavior and permits activated SMS', async () => {
          mocks.event.mockResolvedValue({ active: 1 });
          settings();
          expect(await new PrimeEventsSMSDataSource(654321).isEventActive('registration')).toBe(true);
          settings(config(true));
          expect(await new PrimeEventsSMSDataSource(654321).isEventActive('registration')).toBe(true);
     });
     it('uses the saved relative contact number for patient registration SMS', async () => {
          mocks.event.mockResolvedValue({ active: 1, content: 'Welcome' });
          mocks.patient.mockResolvedValue({
               patientid: 5, firstname: 'Example', contactpointer: 'relative',
               mobile_number: null, relativecontactnumber: '+233241234567',
          });
          mocks.company.mockResolvedValue({ name: 'Prime Laboratory Software' });
          mocks.parse.mockReturnValue('Welcome');
          settings(config(true));
          const source = new PrimeEventsSMSDataSource(654321);
          const queue = vi.spyOn(source, 'sendSMSMessage').mockResolvedValue({ status: 'success' });
          await source.patientRegistrationEvent(654321, 5, 9);
          expect(queue).toHaveBeenCalledWith('Welcome', '233241234567', 'PATIENT_REGISTRATION_SMS', 5, true, 9);
     });
     it('queues a manual holiday greeting to the saved patient contact', async () => {
          mocks.resolveRecipient.mockResolvedValue({ phone: '233241234567' });
          mocks.event.mockResolvedValue({ active: 1, content: 'Season greetings' });
          mocks.patient.mockResolvedValue({
               patientid: 5, firstname: 'Example', contactpointer: 'relative',
               mobile_number: null, relativecontactnumber: '+233241234567',
          });
          mocks.company.mockResolvedValue({ name: 'Prime Laboratory Software' });
          mocks.parse.mockReturnValue('Season greetings');
          settings(config(true));
          const source = new PrimeEventsSMSDataSource(654321);
          const queue = vi.spyOn(source, 'sendSMSMessage').mockResolvedValue({ status: 'success' });

          await source.patientHolidayGreetingEvent(654321, 5, 9);

          expect(queue).toHaveBeenCalledWith('Season greetings', '233241234567', 'HOLIDAY_GREETING_SMS', 5, true, 9);
     });
     it('requires an approved, release-clear critical result before queueing', async () => {
          mocks.resolveRecipient.mockResolvedValue({ phone: '0241234567' });
          mocks.event.mockResolvedValue({ active: 1, content: 'Contact the laboratory' });
          mocks.company.mockResolvedValue({ name: 'Prime Laboratory Software' });
          mocks.parse.mockReturnValue('Contact the laboratory');
          mocks.criticalHold.mockReturnValue(false);
          const criticalRow = {
               id: 21, firstname: 'Example', contactpointer: 'self', mobile_number: '0241234567',
          };
          const db = (table: string) => {
               const query: any = {
                    innerJoin: () => query,
                    where: () => query,
                    whereNotNull: () => query,
                    first: async () => table === 'applicationsettings'
                         ? { smsActivated: 1, moduleConfiguration: config(true) }
                         : table === 'primesmsevents' ? { active: 1, content: 'Contact the laboratory' } : criticalRow,
                    select: async () => [{ ascensionid: 21, resolved_at: null, policy_snapshot: null }],
               };
               return query;
          };
          mocks.connection.mockResolvedValue(db);
          const source = new PrimeEventsSMSDataSource(654321);
          const queue = vi.spyOn(source, 'sendSMSMessage').mockResolvedValue({ status: 'success' });

          await source.criticalValuesEvent(654321, 21, 9);

          expect(mocks.criticalHold).toHaveBeenCalledWith(expect.objectContaining({ ascensionid: 21 }), 'release');
          expect(queue).toHaveBeenCalledWith('Contact the laboratory', '0241234567', 'CRITICAL_VALUES_SMS', 21, true, 9);
     });
     it('surfaces corrupt configuration before any provider call', async () => {
          settings('{');
          await expect(new PrimeEventsSMSDataSource(654321).sendSMSMessage('message', '0201234567', 'registration', 1, true, 1)).rejects.toThrow();
          expect(mocks.send).not.toHaveBeenCalled();
     });
     it('honours the SMS activation switch even for legacy facilities without module configuration', async () => {
          settings(undefined, 0);
          expect(await new PrimeEventsSMSDataSource(654321).isEventActive('registration')).toBe(false);
          expect(mocks.send).not.toHaveBeenCalled();
     });
});
