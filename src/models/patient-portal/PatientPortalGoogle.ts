import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { OAuth2Client, TokenPayload } from 'google-auth-library';
import jwt from 'jsonwebtoken';
import { bootstrapPatientPortal } from './PatientPortalBootstrapper';
import { PatientPortalError } from './PatientPortalAccountService';
import { PatientPortalSettingsService } from './PatientPortalSettings';

const hash = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const invalid = () => new PatientPortalError('The Google sign-in request is invalid or expired. Please start again.', 401, 'GOOGLE_INVALID');

/** Fail closed on partial or unsafe configuration. Only exact browser origins are accepted. */
export function googleConfig(): { clientId: string; origins: string[] } | null {
     if (process.env.PATIENT_GOOGLE_ENABLED !== 'true') return null;
     const clientId = (process.env.PATIENT_GOOGLE_CLIENT_ID || '').trim();
     const origins = (process.env.PATIENT_GOOGLE_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
     if (!/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(clientId) || !origins.length) return null;
     try {
          for (const origin of origins) {
               const url = new URL(origin);
               const local = process.env.NODE_ENV === 'development' && url.protocol === 'http:' &&
                    (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
               if ((!local && url.protocol !== 'https:') || url.origin !== origin || url.username || url.password) return null;
          }
     } catch { return null; }
     return { clientId, origins };
}

export function requireGoogleOrigin(origin: unknown): { clientId: string; origins: string[] } {
     const config = googleConfig();
     if (!config) throw new PatientPortalError('Google sign-in is unavailable.', 503, 'GOOGLE_DISABLED');
     if (typeof origin !== 'string' || !config.origins.includes(origin)) {
          throw new PatientPortalError('Request origin is not allowed.', 403, 'ORIGIN_DENIED');
     }
     return config;
}

export function validateGoogleClaims(payload: TokenPayload | undefined, clientId: string, nonceHash: string, now = Date.now()): string {
     if (!payload || !['accounts.google.com', 'https://accounts.google.com'].includes(payload.iss) ||
          payload.aud !== clientId || (payload.azp && payload.azp !== clientId) ||
          typeof payload.sub !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(payload.sub) ||
          typeof payload.nonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(payload.nonce) ||
          !Number.isFinite(payload.exp) || payload.exp * 1000 <= now ||
          !Number.isFinite(payload.iat) || payload.iat * 1000 > now + 60_000 || payload.iat * 1000 < now - 10 * 60_000) throw invalid();
     const a = Buffer.from(hash(payload.nonce), 'hex');
     const b = Buffer.from(nonceHash, 'hex');
     if (a.length !== b.length || !timingSafeEqual(a, b)) throw invalid();
     return hash(payload.sub);
}

type LinkSession = { patientid: number; sessionVersion: number };
type Purpose = 'login' | 'link';
let verifier: { clientId: string; client: OAuth2Client } | undefined;

function googleVerifier(clientId: string): OAuth2Client {
     if (!verifier || verifier.clientId !== clientId) verifier = { clientId, client: new OAuth2Client(clientId) };
     return verifier.client;
}

export class PatientPortalGoogle {
     constructor(private readonly tenantId: number) {}

     async isLinked(patientid: number): Promise<boolean> {
          const db = await bootstrapPatientPortal(this.tenantId);
          return !!(await db('patient_portal_google_identities').where({ patientid }).first('id'));
     }

     async unlink(session: LinkSession): Promise<boolean> {
          const db = await bootstrapPatientPortal(this.tenantId);
          return db.transaction(async trx => {
               const account = await trx('patient_portal_accounts').where({ patientid: session.patientid }).forUpdate().first();
               if (!account || account.status !== 'active' || Number(account.session_version) !== session.sessionVersion) throw invalid();
               const deleted = await trx('patient_portal_google_identities').where({ patientid: session.patientid }).delete();
               if (deleted) {
                    await trx('patient_portal_accounts').where({ patientid: session.patientid })
                         .update({ session_version: trx.raw('session_version + 1'), updated_at: new Date() });
               }
               return !!deleted;
          });
     }

     async start(purpose: Purpose, session?: LinkSession) {
          if (!(await new PatientPortalSettingsService(this.tenantId).get()).portal_enabled) {
               throw new PatientPortalError('The patient portal is unavailable.', 403, 'PORTAL_DISABLED');
          }
          const db = await bootstrapPatientPortal(this.tenantId);
          const challenge = randomBytes(32).toString('base64url');
          const nonce = randomBytes(32).toString('base64url');
          // Limit cleanup work while preventing unbounded accumulation of expired challenges.
          await db('patient_portal_google_challenges').where('expires_at', '<', new Date()).limit(100).delete();
          await db('patient_portal_google_challenges').insert({
               challenge_hash: hash(challenge), nonce_hash: hash(nonce), purpose,
               patientid: session?.patientid ?? null, session_version: session?.sessionVersion ?? null,
               expires_at: new Date(Date.now() + 5 * 60_000),
          });
          return { challenge, nonce, expiresIn: 300 };
     }

     async complete(purpose: Purpose, challenge: unknown, credential: unknown, clientId: string, session?: LinkSession) {
          if (typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(challenge) ||
               typeof credential !== 'string' || credential.length < 1 || credential.length > 16384) throw invalid();
          const db = await bootstrapPatientPortal(this.tenantId);
          // Delete before verifying: even failed attempts cannot replay or race a challenge.
          const stored = await db.transaction(async trx => {
               const row = await trx('patient_portal_google_challenges').where({ challenge_hash: hash(challenge) }).forUpdate().first();
               if (!row) return null;
               await trx('patient_portal_google_challenges').where({ challenge_hash: hash(challenge) }).delete();
               return row;
          });
          if (!stored || stored.purpose !== purpose || !Number.isFinite(new Date(stored.expires_at).getTime()) ||
               new Date(stored.expires_at).getTime() <= Date.now() ||
               (purpose === 'link' && (!session || stored.patientid == null || stored.session_version == null || Number(stored.patientid) !== session.patientid ||
                    Number(stored.session_version) !== session.sessionVersion))) throw invalid();
          const envelope = jwt.decode(credential, { complete: true });
          if (!envelope || envelope.header.alg !== 'RS256' || typeof envelope.header.kid !== 'string' || !envelope.header.kid) throw invalid();
          let payload: TokenPayload | undefined;
          const client = googleVerifier(clientId);
          // Only Google's public signing keys are fetched; the credential itself stays local.
          try { await client.getFederatedSignonCertsAsync(); }
          catch { throw new PatientPortalError('Google verification is temporarily unavailable.', 503, 'GOOGLE_UNAVAILABLE'); }
          try {
               const ticket = await client.verifyIdToken({ idToken: credential, audience: clientId });
               payload = ticket.getPayload();
          } catch { throw invalid(); }
          const subjectHash = validateGoogleClaims(payload, clientId, stored.nonce_hash);
          if (!(await new PatientPortalSettingsService(this.tenantId).get()).portal_enabled) {
               throw new PatientPortalError('The patient portal is unavailable.', 403, 'PORTAL_DISABLED');
          }
          if (purpose === 'link') {
               try {
                    await db.transaction(async trx => {
                         const account = await trx('patient_portal_accounts').where({ patientid: session!.patientid }).forUpdate().first();
                         if (!account || account.status !== 'active' || Number(account.session_version) !== session!.sessionVersion) throw invalid();
                         await trx('patient_portal_google_identities').insert({
                              patientid: session!.patientid, subject_hash: subjectHash, created_at: new Date(),
                         });
                    });
               } catch (error) {
                    if ((error as any)?.code === 'ER_DUP_ENTRY') {
                         throw new PatientPortalError('This Google identity or patient account is already linked.', 409, 'GOOGLE_ALREADY_LINKED');
                    }
                    throw error;
               }
               return null;
          }
          return db.transaction(async trx => {
               const identity = await trx('patient_portal_google_identities').where({ subject_hash: subjectHash }).first();
               if (!identity) throw new PatientPortalError('Google sign-in is not linked to an active patient account.', 401, 'GOOGLE_NOT_LINKED');
               const account = await trx('patient_portal_accounts').where({ patientid: identity.patientid }).forUpdate().first();
               // Unlink/recovery also locks the account before deleting the identity. A locking
               // read here sees a concurrent deletion even under MySQL REPEATABLE READ.
               const stillLinked = await trx('patient_portal_google_identities')
                    .where({ subject_hash: subjectHash, patientid: identity.patientid }).forUpdate().first();
               const patient = await trx('new_patients').select('patientid', 'firstname', 'lastname', 'email', 'fullpatientid')
                    .where({ patientid: identity.patientid }).first();
               if (!stillLinked || !account || account.status !== 'active' || !patient) throw new PatientPortalError('Google sign-in is not linked to an active patient account.', 401, 'GOOGLE_NOT_LINKED');
               const security = await trx('portal_login_attempt_security').where({ account_type: 'patient', account_id: identity.patientid }).first();
               const lockedUntil = Math.max(Number(security?.locked_until || 0), account.locked_until ? new Date(account.locked_until).getTime() : 0);
               if (lockedUntil > Date.now()) throw new PatientPortalError('Sign-in is temporarily unavailable. Please try again later.', 429, 'LOGIN_COOLDOWN');
               await trx('patient_portal_accounts').where({ patientid: identity.patientid }).update({ last_login_at: new Date(), updated_at: new Date() });
               return { account, patient };
          });
     }
}
