import { createHash, generateKeyPairSync } from 'crypto';
import jwt from 'jsonwebtoken';
import knex, { Knex } from 'knex';
import { OAuth2Client } from 'google-auth-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ connection: vi.fn(), settings: vi.fn() }));
vi.mock('./PatientPortalBootstrapper', () => ({ bootstrapPatientPortal: mocks.connection }));
vi.mock('./PatientPortalSettings', () => ({ PatientPortalSettingsService: class { get = mocks.settings; } }));

import { googleConfig, PatientPortalGoogle, requireGoogleOrigin, validateGoogleClaims } from './PatientPortalGoogle';

const CLIENT = '123-example.apps.googleusercontent.com';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const otherKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const session = { patientid: 21, sessionVersion: 2 };

function token(nonce: string, claims: Record<string, unknown> = {}, privateKey = keys.privateKey) {
     return jwt.sign({ iss: 'https://accounts.google.com', aud: CLIENT, sub: 'google-subject', nonce, ...claims },
          privateKey, { algorithm: 'RS256', keyid: 'test-key', expiresIn: '5m' });
}

describe('patient Google authentication', () => {
     let databases: Knex[];
     let challenges: Map<number, Map<string, any>>;
     let identities: Map<number, Map<string, number>>;
     let account: any;
     let security: any;
     let accountUpdates: any[];
     let onAccountRead: (() => void) | null;
     let portalEnabled: boolean;

     beforeEach(() => {
          vi.clearAllMocks();
          vi.stubEnv('PATIENT_GOOGLE_ENABLED', 'true');
          vi.stubEnv('PATIENT_GOOGLE_CLIENT_ID', CLIENT);
          vi.stubEnv('PATIENT_GOOGLE_ORIGINS', 'https://portal.example.test');
          portalEnabled = true;
          account = { patientid: 21, status: 'active', session_version: 2 };
          security = null; accountUpdates = [];
          onAccountRead = null;
          challenges = new Map();
          identities = new Map();
          databases = [4, 5].map(tenant => {
               const db = knex({ client: 'mysql2' });
               const cs = new Map<string, any>();
               const ids = new Map<string, number>();
               challenges.set(tenant, cs); identities.set(tenant, ids);
               vi.spyOn(db.client, 'acquireConnection').mockResolvedValue({});
               vi.spyOn(db.client, 'releaseConnection').mockResolvedValue(undefined);
               // Keep the synthetic query dispatcher on the same Knex client; no real DB is used.
               vi.spyOn(db, 'transaction').mockImplementation((async (callback: any) => callback(db)) as any);
               vi.spyOn(db.client, '_query' as any).mockImplementation(async (_connection: any, q: any) => {
                    const sql: string = q.sql;
                    const bindings: any[] = q.bindings || [];
                    let result: any = [];
                    if (sql.startsWith('insert into `patient_portal_google_challenges`')) {
                         const columns = sql.match(/\(([^)]+)\)/)![1].split(',').map(s => s.trim().replace(/`/g, ''));
                         const row = Object.fromEntries(columns.map((c, i) => [c, bindings[i]]));
                         cs.set(row.challenge_hash, row); result = { insertId: 1 };
                    } else if (sql.startsWith('select') && sql.includes('`patient_portal_google_challenges`')) {
                         const row = cs.get(bindings[0]); result = row ? [row] : [];
                    } else if (sql.startsWith('delete') && sql.includes('`patient_portal_google_challenges`')) {
                         if (sql.includes('`challenge_hash`')) cs.delete(bindings[0]);
                         result = { affectedRows: 1 };
                    } else if (sql.startsWith('insert into `patient_portal_google_identities`')) {
                         const columns = sql.match(/\(([^)]+)\)/)![1].split(',').map(s => s.trim().replace(/`/g, ''));
                         const row: any = Object.fromEntries(columns.map((c, i) => [c, bindings[i]]));
                         if (ids.has(row.subject_hash) || [...ids.values()].includes(row.patientid)) throw Object.assign(new Error('duplicate'), { code: 'ER_DUP_ENTRY' });
                         ids.set(row.subject_hash, row.patientid); result = { insertId: 1 };
                    } else if (sql.startsWith('select') && sql.includes('`patient_portal_google_identities`')) {
                         const patientid = ids.get(bindings[0]); result = patientid ? [{ patientid }] : [];
                    } else if (sql.startsWith('delete') && sql.includes('`patient_portal_google_identities`')) {
                         let count = 0;
                         for (const [subject, patient] of ids) if (patient === bindings[0]) { ids.delete(subject); count++; }
                         result = { affectedRows: count };
                    } else if (sql.startsWith('select') && sql.includes('`patient_portal_accounts`')) {
                         onAccountRead?.();
                         result = account && Number(bindings[0]) === account.patientid ? [account] : [];
                    } else if (sql.startsWith('select') && sql.includes('`portal_login_attempt_security`')) {
                         result = security ? [security] : [];
                    } else if (sql.startsWith('select') && sql.includes('`new_patients`')) {
                         result = [{ patientid: 21, firstname: 'Synthetic', lastname: 'Patient', email: 'test@example.test' }];
                    } else if (sql.startsWith('update')) { accountUpdates.push({ sql, bindings }); result = { affectedRows: 1 }; }
                    q.response = [result, []];
                    return q;
               });
               return db;
          });
          mocks.connection.mockImplementation(async (tenant: number) => databases[tenant === 4 ? 0 : 1]);
          mocks.settings.mockImplementation(async () => ({ portal_enabled: portalEnabled }));
          // Synthetic local certificate: real library signature verification without any network.
          vi.spyOn(OAuth2Client.prototype, 'getFederatedSignonCertsAsync').mockResolvedValue({
               certs: { 'test-key': keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() },
               format: 'PEM',
          } as any);
     });

     afterEach(async () => {
          await Promise.all(databases.map(db => db.destroy()));
          vi.restoreAllMocks(); vi.unstubAllEnvs();
     });

     it('is disabled by default and rejects unsafe or missing origins', () => {
          vi.stubEnv('PATIENT_GOOGLE_ENABLED', '');
          expect(googleConfig()).toBeNull();
          vi.stubEnv('PATIENT_GOOGLE_ENABLED', 'true');
          expect(requireGoogleOrigin('https://portal.example.test').clientId).toBe(CLIENT);
          expect(() => requireGoogleOrigin('https://evil.example.test')).toThrow();
          expect(() => requireGoogleOrigin(undefined)).toThrow();
          vi.stubEnv('PATIENT_GOOGLE_ORIGINS', 'https://portal.example.test/path');
          expect(googleConfig()).toBeNull();
     });

     it('links only the verified session and signs in only in that tenant; challenges cannot replay', async () => {
          const portal = new PatientPortalGoogle(4);
          const link = await portal.start('link', session);
          const row = challenges.get(4)!.get(hash(link.challenge));
          expect(row.nonce_hash).toBe(hash(link.nonce));
          expect(JSON.stringify(row)).not.toContain(link.nonce);
          await portal.complete('link', link.challenge, token(link.nonce), CLIENT, session);
          expect(identities.get(4)!.get(hash('google-subject'))).toBe(21);
          await expect(portal.complete('link', link.challenge, token(link.nonce), CLIENT, session)).rejects.toMatchObject({ code: 'GOOGLE_INVALID' });
          const login = await portal.start('login');
          const result = await portal.complete('login', login.challenge, token(login.nonce), CLIENT);
          expect(result).toMatchObject({ account: { session_version: 2 }, patient: { patientid: 21 } });
          const other = new PatientPortalGoogle(5);
          const foreign = await other.start('login');
          await expect(other.complete('login', foreign.challenge, token(foreign.nonce), CLIENT)).rejects.toMatchObject({ code: 'GOOGLE_NOT_LINKED' });
     });

     it('rejects invalid signatures, nonce, issuer, audience, expiry and unauthorized party', async () => {
          const portal = new PatientPortalGoogle(4);
          for (const make of [
               (nonce: string) => token(nonce, {}, otherKeys.privateKey),
               (_nonce: string) => token('a'.repeat(43)),
               (nonce: string) => token(nonce, { iss: 'https://evil.example.test' }),
               (nonce: string) => token(nonce, { aud: 'wrong.apps.googleusercontent.com' }),
               (nonce: string) => token(nonce, { azp: 'wrong.apps.googleusercontent.com' }),
          ]) {
               const link = await portal.start('link', session);
               await expect(portal.complete('link', link.challenge, make(link.nonce), CLIENT, session)).rejects.toMatchObject({ code: 'GOOGLE_INVALID' });
               await expect(portal.complete('link', link.challenge, token(link.nonce), CLIENT, session)).rejects.toMatchObject({ code: 'GOOGLE_INVALID' });
          }
          const nonce = 'b'.repeat(43);
          expect(() => validateGoogleClaims({ iss: 'accounts.google.com', aud: CLIENT, sub: '1', nonce, iat: 100, exp: 101 }, CLIENT, hash(nonce), 102000)).toThrow();
          expect(identities.get(4)!.size).toBe(0);
     });

     it('rejects changed sessions, disabled accounts, duplicate identities and disabled portals', async () => {
          const portal = new PatientPortalGoogle(4);
          let link = await portal.start('link', session);
          await expect(portal.complete('link', link.challenge, token(link.nonce), CLIENT, { ...session, sessionVersion: 3 })).rejects.toMatchObject({ code: 'GOOGLE_INVALID' });
          link = await portal.start('link', session);
          account.status = 'disabled';
          await expect(portal.complete('link', link.challenge, token(link.nonce), CLIENT, session)).rejects.toMatchObject({ code: 'GOOGLE_INVALID' });
          account.status = 'active';
          link = await portal.start('link', session);
          await portal.complete('link', link.challenge, token(link.nonce), CLIENT, session);
          link = await portal.start('link', session);
          await expect(portal.complete('link', link.challenge, token(link.nonce), CLIENT, session)).rejects.toMatchObject({ code: 'GOOGLE_ALREADY_LINKED' });
          portalEnabled = false;
          await expect(portal.start('login')).rejects.toMatchObject({ code: 'PORTAL_DISABLED' });
     });

     it('binds a zero session version exactly and never treats a null stored version as zero', async () => {
          account.session_version = 0;
          const portal = new PatientPortalGoogle(4);
          const zero = { patientid: 21, sessionVersion: 0 };
          const invalid = await portal.start('link', zero);
          challenges.get(4)!.get(hash(invalid.challenge)).session_version = null;
          await expect(portal.complete('link', invalid.challenge, token(invalid.nonce), CLIENT, zero))
               .rejects.toMatchObject({ code: 'GOOGLE_INVALID' });
          const valid = await portal.start('link', zero);
          await expect(portal.complete('link', valid.challenge, token(valid.nonce), CLIENT, zero)).resolves.toBeNull();
     });

     it('never matches by email and rejects expired or cross-tenant challenges', async () => {
          const portal = new PatientPortalGoogle(4);
          const login = await portal.start('login');
          await expect(portal.complete('login', login.challenge, token(login.nonce, { email: 'test@example.test', email_verified: true }), CLIENT))
               .rejects.toMatchObject({ code: 'GOOGLE_NOT_LINKED' });
          const expired = await portal.start('login');
          challenges.get(4)!.get(hash(expired.challenge)).expires_at = new Date(Date.now() - 1);
          await expect(portal.complete('login', expired.challenge, token(expired.nonce), CLIENT)).rejects.toMatchObject({ code: 'GOOGLE_INVALID' });
          const foreign = await portal.start('login');
          await expect(new PatientPortalGoogle(5).complete('login', foreign.challenge, token(foreign.nonce), CLIENT))
               .rejects.toMatchObject({ code: 'GOOGLE_INVALID' });
     });

     it('respects disabled and locked accounts and revokes sessions on unlink', async () => {
          const portal = new PatientPortalGoogle(4);
          const link = await portal.start('link', session);
          await portal.complete('link', link.challenge, token(link.nonce), CLIENT, session);
          account.status = 'disabled';
          let login = await portal.start('login');
          await expect(portal.complete('login', login.challenge, token(login.nonce), CLIENT)).rejects.toMatchObject({ code: 'GOOGLE_NOT_LINKED' });
          account.status = 'active';
          security = { locked_until: Date.now() + 60_000 };
          login = await portal.start('login');
          await expect(portal.complete('login', login.challenge, token(login.nonce), CLIENT)).rejects.toMatchObject({ code: 'LOGIN_COOLDOWN' });
          security = null;
          expect(await portal.unlink(session)).toBe(true);
          expect(accountUpdates.some(q => q.sql.includes('session_version + 1'))).toBe(true);
          expect(identities.get(4)!.size).toBe(0);
          expect(await portal.unlink(session)).toBe(false);
     });

     it('rechecks the identity after the account lock if unlink races with login', async () => {
          const portal = new PatientPortalGoogle(4);
          const link = await portal.start('link', session);
          await portal.complete('link', link.challenge, token(link.nonce), CLIENT, session);
          const login = await portal.start('login');
          onAccountRead = () => { identities.get(4)!.delete(hash('google-subject')); };
          await expect(portal.complete('login', login.challenge, token(login.nonce), CLIENT))
               .rejects.toMatchObject({ code: 'GOOGLE_NOT_LINKED' });
     });

     it('reports signing-key outages without exposing provider errors or accepting the credential', async () => {
          const portal = new PatientPortalGoogle(4);
          const login = await portal.start('login');
          vi.mocked(OAuth2Client.prototype.getFederatedSignonCertsAsync).mockRejectedValueOnce(new Error('synthetic sensitive provider error'));
          await expect(portal.complete('login', login.challenge, token(login.nonce), CLIENT))
               .rejects.toMatchObject({ code: 'GOOGLE_UNAVAILABLE', statusCode: 503 });
     });
});
