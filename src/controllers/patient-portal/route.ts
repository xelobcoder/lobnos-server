import { NextFunction, Request, Response, Router } from 'express';
import logger from '../../hooks/logger';
import { configuration, effectiveTenantId } from '../../hooks/configuration';
import { getAuthUser } from '../../middleware/authority';
import { roleAllowed } from '../../middleware/roles';
import { createRateLimiter } from '../../middleware/rateLimiter';
import { resolvePublicTenant } from '../../middleware/resolveLoginTenant';
import { licenseMode } from '../../licensing/storage';
import { requireOperationalLicense } from '../../licensing/enforcement';
import { tenantId as licensedTenantId } from '../../licensing/certificate';
import { InvitationListOptions, PatientPortalAccountService, PatientPortalError, parseInvitationToken } from '../../models/patient-portal/PatientPortalAccountService';
import { PatientPortalSettingsError, PatientPortalSettingsService } from '../../models/patient-portal/PatientPortalSettings';
import { PatientPortalResultService, portalResultDateRange } from '../../models/patient-portal/PatientPortalResultService';
import { PatientPortalRecordsService } from '../../models/patient-portal/PatientPortalRecordsService';
import { recordPortalAudit } from '../../models/patient-portal/PatientPortalAudit';
import { bootstrapPatientPortal } from '../../models/patient-portal/PatientPortalBootstrapper';
import { PatientHomeCollectionService } from '../../models/patient-portal/PatientHomeCollectionService';
import { PatientPortalNotifier } from '../../models/patient-portal/PatientPortalNotifier';
import { BILLING_REQUEST_ROLES, createBillingRequestsRouter } from './billingRequests';
import { patientPortalTrendsRouter } from './trends';
import { PatientPortalSampleService } from '../../models/patient-portal/PatientPortalSampleService';
import { googleConfig, PatientPortalGoogle, requireGoogleOrigin } from '../../models/patient-portal/PatientPortalGoogle';
import User from '../../LobnosAuth/user';
import { createGoogleRateLimits } from './googleRateLimit';

const BASE = '/api/v1/patient-portal';
const GENERIC_REGISTRATION = 'If your details match our records, a verification code has been sent to your registered email address.';
const PORTAL_SETTINGS_ROLES = ['admin', 'manager'];
const RELEASE_ROLES = ['admin', 'manager', 'scientist'];

const ok = (res: Response, data: unknown, message = 'success') =>
     res.status(200).json({ status: 'success', statusCode: 200, message, data });

const fail = (res: Response, error: unknown) => {
     if (error instanceof PatientPortalError || error instanceof PatientPortalSettingsError) {
          const code = error instanceof PatientPortalError ? error.code : 'INVALID_SETTINGS';
          return res.status(error.statusCode).json({ status: 'error', statusCode: error.statusCode, code, message: error.message });
     }
     logger.error('[PatientPortal]', (error as Error)?.message || error);
     return res.status(500).json({ status: 'error', statusCode: 500, message: 'Something went wrong. Please try again later.' });
};

const positiveInt = (value: unknown): number | null => {
     const parsed = Number(value);
     return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

const tenantOf = (req: Request) => Number(req.query.tenantId);
const patientOf = (req: Request) => Number((req as any).authUser?.patientid);

// ---- Public (unauthenticated) endpoints -------------------------------------------------------

const publicLimiter = createRateLimiter({ windowMs: 15 * 60_000, max: 10 });
const googleLimits = createGoogleRateLimits();

/** Resolves the facility from a public identifier and confirms it is licensed before any lookup. */
async function publicTenant(identifier: string): Promise<number | null> {
     const tenant = await resolvePublicTenant(identifier);
     if (!tenant) return null;
     if (licenseMode() !== 'legacy') {
          await requireOperationalLicense(effectiveTenantId(licensedTenantId(tenant.tenantId)));
     }
     return configuration.isMultiTenant ? tenant.tenantId : configuration.defaultTenantId;
}

const invitationTenant = async (token: unknown) => {
     const parsed = parseInvitationToken(token);
     if (!parsed) return null;
     const tenantId = await publicTenant(parsed.organization);
     return tenantId ? { tenantId, token: parsed.token } : null;
};

export const portalAvailability = async (req: Request, res: Response) => {
     try {
          const tenantId = await publicTenant(String(req.body?.facility || ''));
          if (!tenantId) return ok(res, { portalEnabled: false, selfRegistration: false, googleEnabled: false });
          const settings = await new PatientPortalSettingsService(tenantId).get();
          const google = settings.portal_enabled ? googleConfig() : null;
          return ok(res, {
               portalEnabled: settings.portal_enabled,
               selfRegistration: settings.portal_enabled && settings.self_registration_enabled,
               googleEnabled: !!google,
               ...(google ? { googleClientId: google.clientId } : {}),
          });
     } catch (error) {
          return fail(res, error);
     }
};

export const verifyInvitation = async (req: Request, res: Response) => {
     try {
          const resolved = await invitationTenant(req.body?.token);
          const invitation = resolved ? await new PatientPortalAccountService(resolved.tenantId).verifyInvitation(resolved.token) : null;
          if (!invitation) {
               return res.status(400).json({ status: 'error', statusCode: 400, code: 'INVITATION_INVALID', message: 'This invitation is invalid or has expired. Please ask the facility for a new one.' });
          }
          return ok(res, invitation);
     } catch (error) {
          return fail(res, error);
     }
};

export const acceptInvitation = async (req: Request, res: Response) => {
     try {
          const resolved = await invitationTenant(req.body?.token);
          if (!resolved) throw new PatientPortalError('This invitation is invalid or has expired', 400, 'INVITATION_INVALID');
          const result = await new PatientPortalAccountService(resolved.tenantId).acceptInvitation(resolved.token, req.body?.password);
          await recordPortalAudit(resolved.tenantId, { patientid: result.patientid, actorType: 'patient', actorId: result.patientid, action: 'account.activated.invitation', ipAddress: req.ip });
          return ok(res, { loginUsername: result.loginUsername }, 'Your portal account is active. You can now sign in.');
     } catch (error) {
          return fail(res, error);
     }
};

const registrationInput = (body: any) => ({
     patientNumber: String(body?.patientNumber || ''),
     dateOfBirth: String(body?.dateOfBirth || ''),
     email: String(body?.email || ''),
});

export const startRegistration = async (req: Request, res: Response) => {
     try {
          const tenantId = await publicTenant(String(req.body?.facility || ''));
          if (!tenantId) return ok(res, null, GENERIC_REGISTRATION);
          await new PatientPortalAccountService(tenantId).startSelfRegistration(registrationInput(req.body));
          await recordPortalAudit(tenantId, { actorType: 'public', action: 'registration.started', ipAddress: req.ip });
          return ok(res, null, GENERIC_REGISTRATION);
     } catch (error) {
          return fail(res, error);
     }
};

export const completeRegistration = async (req: Request, res: Response) => {
     try {
          const tenantId = await publicTenant(String(req.body?.facility || ''));
          if (!tenantId) throw new PatientPortalError('The verification code is invalid or has expired', 400, 'VERIFICATION_INVALID');
          const result = await new PatientPortalAccountService(tenantId).completeSelfRegistration({
               ...registrationInput(req.body), code: String(req.body?.code || ''), password: req.body?.password,
          });
          await recordPortalAudit(tenantId, { patientid: result.patientid, actorType: 'patient', actorId: result.patientid, action: 'account.activated.self_registration', ipAddress: req.ip });
          return ok(res, { loginUsername: result.loginUsername }, 'Your portal account is active. You can now sign in.');
     } catch (error) {
          return fail(res, error);
     }
};

const GENERIC_PASSWORD_RESET = 'If your details match an active portal account, a reset code has been sent to your registered email address.';

export const startPasswordReset = async (req: Request, res: Response) => {
     try {
          const tenantId = await publicTenant(String(req.body?.facility || ''));
          if (tenantId) {
               await new PatientPortalAccountService(tenantId).startPasswordReset(registrationInput(req.body));
               await recordPortalAudit(tenantId, { actorType: 'public', action: 'password.reset.requested', ipAddress: req.ip });
          }
          return ok(res, null, GENERIC_PASSWORD_RESET);
     } catch (error) {
          return fail(res, error);
     }
};

export const completePasswordReset = async (req: Request, res: Response) => {
     try {
          const tenantId = await publicTenant(String(req.body?.facility || ''));
          if (!tenantId) throw new PatientPortalError('The reset code is invalid or has expired', 400, 'VERIFICATION_INVALID');
          const result = await new PatientPortalAccountService(tenantId).completePasswordReset({
               ...registrationInput(req.body), code: String(req.body?.code || ''), password: req.body?.password,
          });
          await recordPortalAudit(tenantId, { patientid: result.patientid, actorType: 'patient', actorId: result.patientid, action: 'password.reset.completed', ipAddress: req.ip });
          return ok(res, { loginUsername: result.loginUsername }, 'Your password has been reset. You can now sign in.');
     } catch (error) {
          return fail(res, error);
     }
};

// Google credentials are submitted in JSON bodies, never URLs, redirects or cookies.
const googleRequest = (req: Request) => {
     const config = requireGoogleOrigin(req.get('Origin'));
     if (!req.is('application/json')) throw new PatientPortalError('JSON is required.', 415, 'JSON_REQUIRED');
     return config;
};
const googleFail = (res: Response, error: unknown) => {
     if (error instanceof PatientPortalError) return fail(res, error);
     logger.error('[PatientPortalGoogle] Request failed');
     return res.status(503).json({ status: 'error', statusCode: 503, code: 'GOOGLE_UNAVAILABLE', message: 'Google sign-in is temporarily unavailable.' });
};
const googleTenant = async (facility: unknown) => {
     const tenantId = typeof facility === 'string' ? await publicTenant(facility) : null;
     if (!tenantId) throw new PatientPortalError('Google sign-in is unavailable for this facility.', 401, 'GOOGLE_INVALID');
     return tenantId;
};
const linkSession = (req: Request) => ({
     patientid: patientOf(req),
     sessionVersion: typeof (req as any).authUser?.sessionVersion === 'number' ? (req as any).authUser.sessionVersion : NaN,
});
const validSessionVersion = (version: number) => Number.isSafeInteger(version) && version >= 0;
const validGoogleTenant = (req: Request) => {
     const value = req.query.tenantId;
     return typeof value === 'string' && /^[1-9]\d*$/.test(value) && !!positiveInt(value) &&
          Number(value) === Number((req as any).authUser?.tenantId);
};

export const googleLoginStart = async (req: Request, res: Response) => {
     try {
          const config = googleRequest(req);
          const tenantId = await googleTenant(req.body?.facility);
          const challenge = await new PatientPortalGoogle(tenantId).start('login');
          return ok(res, { ...challenge, googleClientId: config.clientId });
     } catch (error) { return googleFail(res, error); }
};

export const googleLoginComplete = async (req: Request, res: Response) => {
     try {
          const config = googleRequest(req);
          const tenantId = await googleTenant(req.body?.facility);
          const result = await new PatientPortalGoogle(tenantId).complete('login', req.body?.challenge, req.body?.credential, config.clientId);
          if (!result) throw new PatientPortalError('Google sign-in failed.', 401, 'GOOGLE_INVALID');
          const { patient, account } = result;
          const user = {
               role: 'patient', employeeid: patient.patientid, patientid: patient.patientid,
               username: `${patient.firstname || ''} ${patient.lastname || ''}`.trim() || `P${patient.patientid}`,
               email: patient.email, fullpatientid: patient.fullpatientid,
          };
          const token = await new User().tokenizeData({
               ...user, tid: effectiveTenantId(tenantId), sv: Number(account.session_version), clientType: 'patient-portal',
          }, '12h');
          await recordPortalAudit(tenantId, { patientid: patient.patientid, actorType: 'patient', actorId: patient.patientid, action: 'login.google.success', ipAddress: req.ip });
          return res.send({ message: 'Patient authenticated', statusCode: 200, status: 'success', accessToken: token, token,
               user: { ...user, tenantId: effectiveTenantId(tenantId) }, tenantId: effectiveTenantId(tenantId) });
     } catch (error) { return googleFail(res, error); }
};

const verifyGooglePatient = async (req: Request) => {
     const tenantId = tenantOf(req);
     if (!validGoogleTenant(req) || !validSessionVersion(linkSession(req).sessionVersion)) throw new PatientPortalError('Invalid session.', 401, 'SESSION_EXPIRED');
     const password = req.body?.currentPassword;
     if (typeof password !== 'string' || !password || password.length > 1024) throw new PatientPortalError('Current password is required.', 400, 'PASSWORD_REQUIRED');
     const verified = await new PatientPortalAccountService(tenantId).authenticate(patientOf(req), password);
     if (!verified.ok) {
          if (verified.reason === 'LOCKED') throw new PatientPortalError('Sign-in is temporarily unavailable. Please try again later.', 429, 'LOGIN_COOLDOWN');
          throw new PatientPortalError('Patient verification failed.', 401, 'VERIFICATION_INVALID');
     }
     if (Number(verified.account.session_version) !== linkSession(req).sessionVersion) throw new PatientPortalError('Session expired. Please sign in again.', 401, 'SESSION_EXPIRED');
};

export const googleLinkStart = async (req: Request, res: Response) => {
     try {
          googleRequest(req);
          await verifyGooglePatient(req);
          return ok(res, await new PatientPortalGoogle(tenantOf(req)).start('link', linkSession(req)));
     } catch (error) {
          if (validGoogleTenant(req) && positiveInt(patientOf(req))) await audit(req, 'google.link.verification_failed', 'account');
          return googleFail(res, error);
     }
};

export const googleLinkComplete = async (req: Request, res: Response) => {
     try {
          const config = googleRequest(req);
          if (!validGoogleTenant(req) || !validSessionVersion(linkSession(req).sessionVersion)) throw new PatientPortalError('Invalid session.', 401, 'SESSION_EXPIRED');
          await new PatientPortalGoogle(tenantOf(req)).complete('link', req.body?.challenge, req.body?.credential, config.clientId, linkSession(req));
          await audit(req, 'google.linked', 'account');
          return ok(res, { linked: true });
     } catch (error) {
          if (validGoogleTenant(req) && positiveInt(patientOf(req))) await audit(req, 'google.link.failed', 'account');
          return googleFail(res, error);
     }
};

export const googleUnlink = async (req: Request, res: Response) => {
     try {
          googleRequest(req);
          await verifyGooglePatient(req);
          const removed = await new PatientPortalGoogle(tenantOf(req)).unlink(linkSession(req));
          if (removed) await audit(req, 'google.unlinked', 'account');
          return ok(res, { linked: false, signInAgain: removed });
     } catch (error) {
          if (validGoogleTenant(req) && positiveInt(patientOf(req))) await audit(req, 'google.unlink.failed', 'account');
          return googleFail(res, error);
     }
};

export const googleStatus = async (req: Request, res: Response) => {
     try {
          if (!validGoogleTenant(req)) throw new PatientPortalError('Invalid tenant.', 400, 'INVALID_TENANT');
          const google = googleConfig();
          if (!google) return ok(res, { enabled: false, linked: null });
          return ok(res, { enabled: true, linked: await new PatientPortalGoogle(tenantOf(req)).isLinked(patientOf(req)), googleClientId: google.clientId });
     } catch (error) { return googleFail(res, error); }
};

/** Mounted before tenant validation: these routes derive the facility from a public identifier or invitation. */
export const publicPatientPortalRouter = Router();
publicPatientPortalRouter.post(`${BASE}/public/availability`, publicLimiter, portalAvailability);
publicPatientPortalRouter.post(`${BASE}/public/invitations/verify`, publicLimiter, verifyInvitation);
publicPatientPortalRouter.post(`${BASE}/public/invitations/accept`, publicLimiter, acceptInvitation);
publicPatientPortalRouter.post(`${BASE}/public/register/start`, publicLimiter, startRegistration);
publicPatientPortalRouter.post(`${BASE}/public/register/complete`, publicLimiter, completeRegistration);
publicPatientPortalRouter.post(`${BASE}/public/password/start`, publicLimiter, startPasswordReset);
publicPatientPortalRouter.post(`${BASE}/public/password/complete`, publicLimiter, completePasswordReset);
publicPatientPortalRouter.post(`${BASE}/public/google/start`, googleLimits.source, googleLimits.global, googleLoginStart);
publicPatientPortalRouter.post(`${BASE}/public/google/complete`, googleLimits.source, googleLimits.global, googleLoginComplete);

// ---- Patient endpoints -------------------------------------------------------------------------

/** Requires a patient session whose account is still active and whose version has not been revoked. */
export const requirePatientSession = async (req: Request, res: Response, next: NextFunction) => {
     const user = (req as any).authUser;
     if (!user || user.role !== 'patient' || !positiveInt(user.patientid)) {
          return res.status(403).json({ status: 'error', statusCode: 403, message: 'Patient portal access only' });
     }
     try {
          const valid = await new PatientPortalAccountService(tenantOf(req)).isSessionValid(Number(user.patientid), user.sessionVersion);
          if (!valid) {
               return res.status(401).json({ status: 'error', statusCode: 401, code: 'SESSION_EXPIRED', isExpired: true, message: 'Session expired. Please sign in again.' });
          }
          return next();
     } catch (error) {
          return fail(res, error);
     }
};

const audit = (req: Request, action: string, resource?: string, resourceId?: string | number | null) =>
     recordPortalAudit(tenantOf(req), { patientid: patientOf(req), actorType: 'patient', actorId: patientOf(req), action, resource, resourceId, ipAddress: req.ip });

export const getMe = async (req: Request, res: Response) => {
     try {
          return ok(res, await new PatientPortalRecordsService(tenantOf(req)).getProfile(patientOf(req)));
     } catch (error) { return fail(res, error); }
};

export const getDashboard = async (req: Request, res: Response) => {
     try {
          return ok(res, await new PatientPortalRecordsService(tenantOf(req)).getDashboard(patientOf(req)));
     } catch (error) { return fail(res, error); }
};

export const getResults = async (req: Request, res: Response) => {
     try {
          const range = portalResultDateRange(req.query.from, req.query.to);
          const tests = await new PatientPortalResultService(tenantOf(req)).listTests(patientOf(req), range);
          await audit(req, 'results.list', 'results');
          return ok(res, tests);
     } catch (error) { return fail(res, error); }
};

export const getSamples = async (req: Request, res: Response) => {
     res.setHeader('Cache-Control', 'private, no-store');
     try {
          const page = req.query.page === undefined ? 1 : positiveInt(req.query.page);
          if (!page || typeof req.query.page === 'object') throw new PatientPortalError('Invalid page', 400);
          const data = await new PatientPortalSampleService(tenantOf(req)).list(patientOf(req), page);
          await audit(req, 'samples.list', 'samples');
          return ok(res, data);
     } catch (error) { return fail(res, error); }
};

export const getSampleHistory = async (req: Request, res: Response) => {
     res.setHeader('Cache-Control', 'private, no-store');
     try {
          const id = positiveInt(req.params.id);
          if (!id) throw new PatientPortalError('Invalid sample', 400);
          const data = await new PatientPortalSampleService(tenantOf(req)).history(patientOf(req), id);
          await audit(req, 'samples.history', 'sample', id);
          return ok(res, data);
     } catch (error) { return fail(res, error); }
};

export const getResultReport = async (req: Request, res: Response) => {
     try {
          const billingid = positiveInt(req.params.billingid);
          if (!billingid) throw new PatientPortalError('Invalid request', 400);
          const report = await new PatientPortalResultService(tenantOf(req)).getReport(patientOf(req), billingid);
          await audit(req, 'results.report.view', 'billing', billingid);
          return ok(res, report);
     } catch (error) { return fail(res, error); }
};

const requireBilling = async (req: Request) => {
     const settings = await new PatientPortalSettingsService(tenantOf(req)).get();
     if (!settings.billing_enabled) throw new PatientPortalError('Billing is not available in this portal', 403, 'BILLING_DISABLED');
};

export const getBills = async (req: Request, res: Response) => {
     try {
          await requireBilling(req);
          return ok(res, await new PatientPortalRecordsService(tenantOf(req)).listBills(patientOf(req)));
     } catch (error) { return fail(res, error); }
};

export const getBill = async (req: Request, res: Response) => {
     try {
          await requireBilling(req);
          const billingid = positiveInt(req.params.billingid);
          if (!billingid) throw new PatientPortalError('Invalid request', 400);
          const bill = await new PatientPortalRecordsService(tenantOf(req)).getBill(patientOf(req), billingid);
          await audit(req, 'billing.view', 'billing', billingid);
          return ok(res, bill);
     } catch (error) { return fail(res, error); }
};

export const getBillingSummary = async (req: Request, res: Response) => {
     try {
          await requireBilling(req);
          return ok(res, await new PatientPortalRecordsService(tenantOf(req)).billingSummary(patientOf(req)));
     } catch (error) { return fail(res, error); }
};

export const getFacility = async (req: Request, res: Response) => {
     try {
          return ok(res, await new PatientPortalRecordsService(tenantOf(req)).facilityContact());
     } catch (error) { return fail(res, error); }
};

export const getAppointmentAvailability = async (req: Request, res: Response) => {
     try {
          return ok(res, await new PatientPortalRecordsService(tenantOf(req)).appointmentAvailability(req.query.date));
     } catch (error) { return fail(res, error); }
};

export const getHomeCollectionOptions = async (req: Request, res: Response) => {
     try {
          return ok(res, await new PatientHomeCollectionService(tenantOf(req)).options(patientOf(req)));
     } catch (error) { return fail(res, error); }
};

export const getHomeCollectionAvailability = async (req: Request, res: Response) => {
     try {
          return ok(res, await new PatientHomeCollectionService(tenantOf(req)).availability(req.query.date));
     } catch (error) { return fail(res, error); }
};

export const getHomeCollections = async (req: Request, res: Response) => {
     try {
          return ok(res, await new PatientHomeCollectionService(tenantOf(req)).list(patientOf(req)));
     } catch (error) { return fail(res, error); }
};

export const createHomeCollection = async (req: Request, res: Response) => {
     try {
          const result = await new PatientHomeCollectionService(tenantOf(req)).book(patientOf(req), req.body || {});
          await audit(req, 'home_collection.requested', 'home_collection', result.id);
          return ok(res, result, 'Your home collection request has been sent to the facility.');
     } catch (error) { return fail(res, error); }
};

export const cancelHomeCollection = async (req: Request, res: Response) => {
     try {
          const id = positiveInt(req.params.id);
          if (!id) throw new PatientPortalError('Invalid request', 400);
          const result = await new PatientHomeCollectionService(tenantOf(req)).cancel(patientOf(req), id, req.body?.reason);
          await audit(req, 'home_collection.cancelled', 'home_collection', id);
          return ok(res, result, 'Your home collection has been cancelled.');
     } catch (error) { return fail(res, error); }
};

export const getAppointments = async (req: Request, res: Response) => {
     try {
          const settings = await new PatientPortalSettingsService(tenantOf(req)).get();
          const appointments = await new PatientPortalRecordsService(tenantOf(req)).listAppointments(patientOf(req));
          return ok(res, { appointments, requestsEnabled: settings.appointment_requests_enabled });
     } catch (error) { return fail(res, error); }
};

export const createAppointmentRequest = async (req: Request, res: Response) => {
     try {
          const result = await new PatientPortalRecordsService(tenantOf(req)).requestAppointment(patientOf(req), req.body || {});
          await audit(req, 'appointment.requested', 'appointment', result.refid);
          return ok(res, result, 'Your appointment request has been sent to the facility.');
     } catch (error) { return fail(res, error); }
};

export const changeAppointment = async (req: Request, res: Response) => {
     try {
          const refid = positiveInt(req.params.refid);
          if (!refid) throw new PatientPortalError('Invalid request', 400);
          const result = await new PatientPortalRecordsService(tenantOf(req)).requestAppointmentChange(patientOf(req), refid, req.body || {});
          await audit(req, `appointment.${result.requested || 'cancel'}_requested`, 'appointment', refid);
          return ok(res, result, 'Your request has been sent to the facility.');
     } catch (error) { return fail(res, error); }
};

export const updatePreferences = async (req: Request, res: Response) => {
     try {
          const preferences = await new PatientPortalAccountService(tenantOf(req)).updatePreferences(patientOf(req), req.body || {});
          await audit(req, 'preferences.updated', 'account');
          return ok(res, preferences, 'Preferences saved');
     } catch (error) { return fail(res, error); }
};

export const changePassword = async (req: Request, res: Response) => {
     try {
          await new PatientPortalAccountService(tenantOf(req)).changePassword(patientOf(req), req.body?.currentPassword, req.body?.newPassword);
          await audit(req, 'password.changed', 'account');
          return ok(res, null, 'Password changed. Please sign in again.');
     } catch (error) { return fail(res, error); }
};

// ---- Staff administration ------------------------------------------------------------------------

export const requireStaff = (roles?: readonly string[]) => (req: Request, res: Response, next: NextFunction) => {
     const user = getAuthUser(req);
     if (!user || ['patient', 'clinician'].includes(String(user.role))) {
          return res.status(403).json({ status: 'error', statusCode: 403, message: 'Authenticated staff access required' });
     }
     if (roles && !roleAllowed(user.role, roles)) {
          return res.status(403).json({ status: 'error', statusCode: 403, message: 'You do not have permission to manage this patient portal setting' });
     }
     return next();
};

const staffAudit = (req: Request, action: string, patientid: number | null, resource?: string, resourceId?: string | number | null) =>
     recordPortalAudit(tenantOf(req), { patientid, actorType: 'staff', actorId: getAuthUser(req)?.employeeid ?? null, action, resource, resourceId, ipAddress: req.ip });

export const getSettings = async (req: Request, res: Response) => {
     try { return ok(res, await new PatientPortalSettingsService(tenantOf(req)).get()); }
     catch (error) { return fail(res, error); }
};

export const updateSettings = async (req: Request, res: Response) => {
     try {
          const settings = await new PatientPortalSettingsService(tenantOf(req)).update(req.body || {}, Number(getAuthUser(req)?.employeeid));
          await staffAudit(req, 'settings.updated', null, 'settings', Object.keys(req.body || {}).join(',').slice(0, 60));
          return ok(res, settings, 'Patient portal settings saved');
     } catch (error) { return fail(res, error); }
};

export const getPatientAccess = async (req: Request, res: Response) => {
     try {
          const patientid = positiveInt(req.params.patientid);
          if (!patientid) throw new PatientPortalError('Invalid patient', 400);
          const [summary, settings] = await Promise.all([
               new PatientPortalAccountService(tenantOf(req)).getAccessSummary(patientid),
               new PatientPortalSettingsService(tenantOf(req)).get(),
          ]);
          return ok(res, { ...summary, portalEnabled: settings.portal_enabled, invitationsEnabled: settings.staff_invitations_enabled });
     } catch (error) { return fail(res, error); }
};

export const createInvitation = async (req: Request, res: Response) => {
     try {
          const patientid = positiveInt(req.params.patientid);
          if (!patientid) throw new PatientPortalError('Invalid patient', 400);
          const service = new PatientPortalAccountService(tenantOf(req));
          const channel = invitationChannel(req);
          const invitation = await service.createInvitation(patientid, Number(getAuthUser(req)?.employeeid), { sendEmail: req.body?.sendEmail !== false, channel });
          await staffAudit(req, 'invitation.created', patientid, 'invitation', invitation.id);
          return ok(res, {
               ...invitation,
               link: `${service.portalBaseUrl()}/patient-access/invite?token=${encodeURIComponent(invitation.token)}`,
          }, invitationMessage(invitation, false));
     } catch (error) { return fail(res, error); }
};

function invitationChannel(req: Request): 'email' | 'sms' | 'link' | undefined {
     const channel = req.body?.channel;
     if ((channel !== undefined && !['email', 'sms', 'link'].includes(channel)) ||
          (req.body?.sendEmail !== undefined && typeof req.body.sendEmail !== 'boolean')) {
          throw new PatientPortalError('Invalid invitation channel or sendEmail flag', 400, 'INVALID_CHANNEL');
     }
     return channel;
}

function invitationMessage(invitation: { delivery?: { channel: string; status: string }; emailed?: boolean; deliveryError?: string | null }, replacement: boolean) {
     const prefix = replacement ? 'Replacement invitation created. The previous link no longer works.' : 'Invitation created.';
     if (invitation.delivery?.status === 'accepted') return `${prefix} ${invitation.delivery.channel.toUpperCase()} accepted by the provider; delivery is not confirmed.`;
     if (invitation.deliveryError) return `${prefix} ${invitation.deliveryError}`;
     return `${prefix} ${invitation.emailed ? 'Email accepted by the provider; delivery is not confirmed.' : 'Copy and share the link securely.'}`;
}

export const getInvitations = async (req: Request, res: Response) => {
     try {
          const status = req.query.status ?? 'pending';
          const statuses: readonly unknown[] = ['pending', 'accepted', 'expired', 'revoked', 'all'];
          const page = req.query.page === undefined ? 1 : positiveInt(req.query.page);
          const pageSize = req.query.pageSize === undefined ? 20 : positiveInt(req.query.pageSize);
          if (!statuses.includes(status) || !page || !pageSize || pageSize > 100 ||
               (req.query.search !== undefined && typeof req.query.search !== 'string') ||
               String(req.query.search || '').length > 100 || !Number.isSafeInteger((page - 1) * pageSize)) {
               throw new PatientPortalError('Invalid invitation filters or pagination', 400, 'INVALID_FILTERS');
          }
          const options: InvitationListOptions = {
               status: status as InvitationListOptions['status'],
               search: String(req.query.search || '').trim(), page, pageSize,
          };
          return ok(res, await new PatientPortalAccountService(tenantOf(req)).listFacilityInvitations(options));
     } catch (error) { return fail(res, error); }
};

export const resendInvitation = async (req: Request, res: Response) => {
     try {
          const id = positiveInt(req.params.id);
          if (!id) throw new PatientPortalError('Invalid invitation', 400);
          const service = new PatientPortalAccountService(tenantOf(req));
          const channel = invitationChannel(req);
          const invitation = await service.resendInvitation(id, Number(getAuthUser(req)?.employeeid), channel);
          await staffAudit(req, 'invitation.replaced', invitation.patientid, 'invitation', id);
          await staffAudit(req, invitation.delivery?.status === 'not_requested' ? 'invitation.replaced_link_only' :
               invitation.delivery?.status === 'accepted' || invitation.emailed ? 'invitation.resent' : 'invitation.resend_failed', invitation.patientid, 'invitation', invitation.id);
          return ok(res, {
               ...invitation,
               link: `${service.portalBaseUrl()}/patient-access/invite?token=${encodeURIComponent(invitation.token)}`,
          }, invitationMessage(invitation, true));
     } catch (error) { return fail(res, error); }
};

export const revokeInvitation = async (req: Request, res: Response) => {
     try {
          const id = positiveInt(req.params.id);
          if (!id) throw new PatientPortalError('Invalid invitation', 400);
          const revoked = await new PatientPortalAccountService(tenantOf(req)).revokeInvitation(id, Number(getAuthUser(req)?.employeeid));
          if (!revoked) throw new PatientPortalError('Invitation not found or no longer pending', 404, 'NOT_FOUND');
          await staffAudit(req, 'invitation.revoked', null, 'invitation', id);
          return ok(res, { id }, 'Invitation revoked');
     } catch (error) { return fail(res, error); }
};

export const setPatientAccess = async (req: Request, res: Response) => {
     try {
          const patientid = positiveInt(req.params.patientid);
          if (!patientid || typeof req.body?.enabled !== 'boolean') throw new PatientPortalError('patient and enabled flag are required', 400);
          const changed = await new PatientPortalAccountService(tenantOf(req)).setAccess(patientid, req.body.enabled, Number(getAuthUser(req)?.employeeid));
          if (!changed) throw new PatientPortalError('This patient has no portal account yet', 404, 'NOT_FOUND');
          await staffAudit(req, req.body.enabled ? 'account.enabled' : 'account.disabled', patientid, 'account', patientid);
          return ok(res, { patientid, enabled: req.body.enabled }, req.body.enabled ? 'Portal access enabled' : 'Portal access disabled and sessions ended');
     } catch (error) { return fail(res, error); }
};

export const setResultRelease = (status: 'released' | 'withdrawn') => async (req: Request, res: Response) => {
     try {
          const ascensionId = positiveInt(req.params.ascensionid);
          if (!ascensionId) throw new PatientPortalError('Invalid test', 400);
          const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
          if (status === 'withdrawn' && reason.length < 3) throw new PatientPortalError('A reason is required to withdraw a result', 400);
          const result = await new PatientPortalResultService(tenantOf(req)).setRelease(ascensionId, status, Number(getAuthUser(req)?.employeeid), reason);
          await staffAudit(req, `result.${status}`, result.patientid, 'ascension', ascensionId);
          if (status === 'released') {
               void new PatientPortalNotifier(tenantOf(req)).sweepResults(result.patientid)
                    .catch(error => logger.error('[PatientPortal] result notification failed', (error as Error)?.message || error));
          }
          return ok(res, result, status === 'released' ? 'Result released to the patient portal' : 'Result withdrawn from the patient portal');
     } catch (error) { return fail(res, error); }
};

export const getPatientResultsForStaff = async (req: Request, res: Response) => {
     try {
          const patientid = positiveInt(req.params.patientid);
          if (!patientid) throw new PatientPortalError('Invalid patient', 400);
          return ok(res, await new PatientPortalResultService(tenantOf(req)).listTests(patientid));
     } catch (error) { return fail(res, error); }
};

export const getAudit = async (req: Request, res: Response) => {
     try {
          const connection = await bootstrapPatientPortal(tenantOf(req));
          const patientid = positiveInt(req.query.patientid);
          const page = Math.max(1, positiveInt(req.query.page) || 1);
          const query = connection('patient_portal_audit')
               .select('id', 'patientid', 'actor_type', 'actor_id', 'action', 'resource', 'resource_id', 'ip_address',
                    'location_city', 'location_region', 'location_country', 'location_country_code', 'location_accuracy_km',
                    'user_agent', 'created_at')
               .orderBy('id', 'desc').limit(50).offset((page - 1) * 50);
          if (patientid) query.where({ patientid });
          return ok(res, await query);
     } catch (error) { return fail(res, error); }
};

export const patientPortalRouter = Router();
patientPortalRouter.use(BASE, createBillingRequestsRouter(requirePatientSession, requireStaff(BILLING_REQUEST_ROLES)));
patientPortalRouter.use(patientPortalTrendsRouter);
// Admin routes are registered first so "/admin/..." is never captured by a patient route.
patientPortalRouter.get(`${BASE}/admin/settings`, requireStaff(), getSettings);
patientPortalRouter.put(`${BASE}/admin/settings`, requireStaff(PORTAL_SETTINGS_ROLES), updateSettings);
patientPortalRouter.get(`${BASE}/admin/audit`, requireStaff(PORTAL_SETTINGS_ROLES), getAudit);
patientPortalRouter.get(`${BASE}/admin/invitations`, requireStaff(PORTAL_SETTINGS_ROLES), getInvitations);
patientPortalRouter.post(`${BASE}/admin/invitations/:id/resend`, requireStaff(PORTAL_SETTINGS_ROLES), resendInvitation);
patientPortalRouter.post(`${BASE}/admin/invitations/:id/revoke`, requireStaff(), revokeInvitation);
patientPortalRouter.get(`${BASE}/admin/patients/:patientid/access`, requireStaff(), getPatientAccess);
patientPortalRouter.post(`${BASE}/admin/patients/:patientid/invitations`, requireStaff(PORTAL_SETTINGS_ROLES), createInvitation);
patientPortalRouter.put(`${BASE}/admin/patients/:patientid/access`, requireStaff(PORTAL_SETTINGS_ROLES), setPatientAccess);
patientPortalRouter.get(`${BASE}/admin/patients/:patientid/results`, requireStaff(), getPatientResultsForStaff);
patientPortalRouter.post(`${BASE}/admin/results/:ascensionid/release`, requireStaff(RELEASE_ROLES), setResultRelease('released'));
patientPortalRouter.post(`${BASE}/admin/results/:ascensionid/withdraw`, requireStaff(RELEASE_ROLES), setResultRelease('withdrawn'));

patientPortalRouter.get(`${BASE}/me`, requirePatientSession, getMe);
patientPortalRouter.get(`${BASE}/google`, requirePatientSession, googleStatus);
patientPortalRouter.post(`${BASE}/google/link/start`, googleLimits.source, googleLimits.global, requirePatientSession, googleLimits.patient, googleLinkStart);
patientPortalRouter.post(`${BASE}/google/link/complete`, googleLimits.source, googleLimits.global, requirePatientSession, googleLimits.patient, googleLinkComplete);
patientPortalRouter.post(`${BASE}/google/unlink`, googleLimits.source, googleLimits.global, requirePatientSession, googleLimits.patient, googleUnlink);
patientPortalRouter.get(`${BASE}/dashboard`, requirePatientSession, getDashboard);
patientPortalRouter.get(`${BASE}/samples`, requirePatientSession, getSamples);
patientPortalRouter.get(`${BASE}/samples/:id`, requirePatientSession, getSampleHistory);
patientPortalRouter.get(`${BASE}/results`, requirePatientSession, getResults);
patientPortalRouter.get(`${BASE}/results/:billingid/report`, requirePatientSession, getResultReport);
patientPortalRouter.get(`${BASE}/billing`, requirePatientSession, getBills);
patientPortalRouter.get(`${BASE}/billing/summary`, requirePatientSession, getBillingSummary);
patientPortalRouter.get(`${BASE}/billing/:billingid`, requirePatientSession, getBill);
patientPortalRouter.get(`${BASE}/facility`, requirePatientSession, getFacility);
patientPortalRouter.get(`${BASE}/appointments`, requirePatientSession, getAppointments);
patientPortalRouter.get(`${BASE}/appointments/availability`, requirePatientSession, getAppointmentAvailability);
patientPortalRouter.post(`${BASE}/appointments`, requirePatientSession, createAppointmentRequest);
patientPortalRouter.post(`${BASE}/appointments/:refid/change-request`, requirePatientSession, changeAppointment);
patientPortalRouter.get(`${BASE}/home-collections/options`, requirePatientSession, getHomeCollectionOptions);
patientPortalRouter.get(`${BASE}/home-collections/availability`, requirePatientSession, getHomeCollectionAvailability);
patientPortalRouter.get(`${BASE}/home-collections`, requirePatientSession, getHomeCollections);
patientPortalRouter.post(`${BASE}/home-collections`, requirePatientSession, createHomeCollection);
patientPortalRouter.post(`${BASE}/home-collections/:id/cancel`, requirePatientSession, cancelHomeCollection);
patientPortalRouter.put(`${BASE}/preferences`, requirePatientSession, updatePreferences);
patientPortalRouter.put(`${BASE}/password`, requirePatientSession, changePassword);
