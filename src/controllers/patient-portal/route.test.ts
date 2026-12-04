import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import express from 'express';
import { once } from 'node:events';
import { handleOverLoad } from '../../hooks/helper';

const mocks = vi.hoisted(() => ({
     standing: vi.fn(), role: vi.fn(), session: vi.fn(), sessionValid: vi.fn(),
     list: vi.fn(), resend: vi.fn(), create: vi.fn(), authenticate: vi.fn(), endSessions: vi.fn(), audit: vi.fn(),
     resolveLocation: vi.fn(),
}));
vi.mock('../../hooks/helper', () => ({
     customError: (message: string, status: number, res: any) => res.status(status).send({ status: 'error', statusCode: status, message }),
     responseError: (res: any) => res.status(500).send({ status: 'error' }),
     handleOverLoad: (handler: any) => handler,
}));
vi.mock('../../models/Tenancy/tenancyRepo', () => ({ TenancyRepository: class { validateTenantStanding = mocks.standing; } }));
vi.mock('../../models/settings/users/RolesRepository', () => ({ default: class { getRoleByEmail = mocks.role; } }));
vi.mock('../../models/security/repositories/loginlog.repo', () => ({ ApplicationLoginLog: class { findSessionById = mocks.session; } }));
vi.mock('../../middleware/resolveLoginTenant', () => ({
     LOGIN_ROUTES: ['/api/v1/prime/login', '/api/v1/login/clinician', '/api/v1/login/patient'],
     resolvePublicTenant: vi.fn(),
}));
vi.mock('../../models/patient-portal/PatientPortalAccountService', async (importOriginal) => {
     const actual: any = await importOriginal();
     return { ...actual, PatientPortalAccountService: class {
          isSessionValid = mocks.sessionValid;
          listFacilityInvitations = mocks.list;
          resendInvitation = mocks.resend;
          createInvitation = mocks.create;
          authenticate = mocks.authenticate;
          endSessions = mocks.endSessions;
          portalBaseUrl = () => 'https://portal.example.test';
     } };
});
vi.mock('../../models/patient-portal/PatientPortalBootstrapper', () => ({ bootstrapPatientPortal: vi.fn() }));
vi.mock('../../models/patient-portal/PatientPortalAudit', () => ({ recordPortalAudit: mocks.audit }));
vi.mock('../../models/security/SignInLocation', () => ({ resolveSignInLocation: mocks.resolveLocation }));

import { checkTokenExists, patientRouteAllowed } from '../../middleware/validateTenancy';
import { configuration } from '../../hooks/configuration';
import { createInvitation, getInvitations, getResults, getSamples, getSampleHistory, googleLinkComplete, googleLinkStart, googleLoginComplete, googleLoginStart, googleStatus, googleUnlink, patientPortalRouter, publicPatientPortalRouter, requirePatientSession, requireStaff, resendInvitation } from './route';
import { PatientPortalResultService } from '../../models/patient-portal/PatientPortalResultService';
import { PatientPortalSampleService } from '../../models/patient-portal/PatientPortalSampleService';
import { PatientPortalGoogle } from '../../models/patient-portal/PatientPortalGoogle';
import { PatientPortalError } from '../../models/patient-portal/PatientPortalAccountService';
import { resolvePublicTenant } from '../../middleware/resolveLoginTenant';
import * as licenseEnforcement from '../../licensing/enforcement';
import { authenticatePatientPortal, logoutUser } from '../logins/authHandlers';

const SECRET = 'portal-test-signing-key';
const response = () => ({ status: vi.fn().mockReturnThis(), send: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), setHeader: vi.fn().mockReturnThis() });
const request = (method: string, path: string, token?: string) =>
     ({ path, method, query: { tenantId: '4' }, headers: token ? { 'pls-prime-tenant-session': token } : {} }) as any;
const patientToken = (claims: Record<string, unknown> = {}) =>
     jwt.sign({ tid: 4, patientid: 21, employeeid: 21, role: 'patient', sv: 2, ...claims }, SECRET, { expiresIn: '1h' });

describe('patient sample history endpoints', () => {
     it('uses the authenticated patient instead of any requested patient ID and prevents caching', async () => {
          const list = vi.spyOn(PatientPortalSampleService.prototype, 'list').mockResolvedValue({ items: [], page: 2, total: 0, totalPages: 0 });
          const history = vi.spyOn(PatientPortalSampleService.prototype, 'history').mockResolvedValue({ sample: {}, lineage: [], events: [], communications: [] } as any);
          try {
               const req = { query: { tenantId: '4', patientid: '999', page: '2' }, params: { id: '10' }, authUser: { role: 'patient', patientid: 21 }, ip: '127.0.0.1' };
               const res = response();
               await getSamples(req as any, res as any);
               await getSampleHistory(req as any, res as any);
               expect(list).toHaveBeenCalledWith(21, 2);
               expect(history).toHaveBeenCalledWith(21, 10);
               expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
          } finally { list.mockRestore(); history.mockRestore(); }
     });

     it('rejects invalid pagination and IDs before querying records', async () => {
          const list = vi.spyOn(PatientPortalSampleService.prototype, 'list');
          const history = vi.spyOn(PatientPortalSampleService.prototype, 'history');
          try {
               const res = response();
               await getSamples({ query: { tenantId: '4', page: ['1', '2'] } } as any, res as any);
               await getSampleHistory({ params: { id: '0' } } as any, res as any);
               expect(list).not.toHaveBeenCalled(); expect(history).not.toHaveBeenCalled();
               expect(res.status).toHaveBeenCalledWith(400);
          } finally { list.mockRestore(); history.mockRestore(); }
     });

     it('guards both read endpoints with the existing active patient-session check', () => {
          for (const path of ['/api/v1/patient-portal/samples', '/api/v1/patient-portal/samples/:id']) {
               const layer = patientPortalRouter.stack.find((entry: any) => entry.route?.path === path) as any;
               expect(layer.route.methods.get).toBe(true);
               expect(layer.route.stack[0].handle).toBe(requirePatientSession);
          }
     });
});

describe('patient result date filters', () => {
     it('passes valid date filters with the authenticated patient to the result service', async () => {
          const list = vi.spyOn(PatientPortalResultService.prototype, 'listTests').mockResolvedValue([]);
          try {
               const req = { query: { tenantId: '4', from: '2026-10-01', to: '2026-10-18' },
                    authUser: { role: 'patient', patientid: 21, employeeid: 21 }, ip: '127.0.0.1' };
               const res = response();
               await getResults(req as any, res as any);
               expect(list).toHaveBeenCalledWith(21, { from: '2026-10-01', to: '2026-10-18' });
               expect(res.status).toHaveBeenCalledWith(200);
          } finally { list.mockRestore(); }
     });

     it('rejects malformed date query parameters before reading any results', async () => {
          const list = vi.spyOn(PatientPortalResultService.prototype, 'listTests').mockResolvedValue([]);
          try {
               for (const query of [
                    { from: '2026-02-30', to: '2026-03-01' },
                    { from: '2026-10-18' },
                    { from: ['2026-10-01'], to: '2026-10-18' },
               ]) {
                    const res = response();
                    await getResults({ query: { tenantId: '4', ...query } } as any, res as any);
                    expect(res.status).toHaveBeenCalledWith(400);
               }
               expect(list).not.toHaveBeenCalled();
          } finally { list.mockRestore(); }
     });
});

describe('patient portal authentication boundaries', () => {
     const original = { ...configuration };
     beforeEach(() => {
          vi.clearAllMocks();
          mocks.resolveLocation.mockResolvedValue(null);
          vi.stubEnv('ACCESS_TOKEN_SECRET', SECRET);
          configuration.isMultiTenant = true;
          configuration.defaultTenantId = 3;
     });
     afterEach(() => {
          vi.unstubAllEnvs();
          Object.assign(configuration, original);
     });

     it('limits patient tokens to patient portal routes', () => {
          expect(patientRouteAllowed('GET', '/api/v1/patient-portal/results')).toBe(true);
          expect(patientRouteAllowed('GET', '/api/v1/prime/validate-token')).toBe(true);
          expect(patientRouteAllowed('GET', '/api/v1/patient-portal/admin/settings')).toBe(false);
          expect(patientRouteAllowed('GET', '/API/V1/PATIENT-PORTAL/ADMIN/settings')).toBe(false);
          expect(patientRouteAllowed('POST', '/api/v1/patient-portal/public/register/start')).toBe(false);
          expect(patientRouteAllowed('GET', '/api/v1/patients/21')).toBe(false);
          expect(patientRouteAllowed('GET', '/api/v1/billing/list')).toBe(false);
     });

     it('allows credential submission without an existing session, but not protected or lookalike paths', async () => {
          for (const path of ['/api/v1/prime/login', '/api/v1/login/patient', '/api/v1/login/clinician']) {
               const next = vi.fn();
               await checkTokenExists(request('POST', path), response() as any, next);
               expect(next).toHaveBeenCalledOnce();
          }
          for (const [method, path] of [
               ['GET', '/api/v1/login/patient'],
               ['POST', '/api/v1/login/patient/extra'],
               ['POST', '/api/v1/prime/login/extra'],
               ['GET', '/api/v1/patient-portal/admin/invitations'],
          ]) {
               const next = vi.fn();
               const res = response();
               await checkTokenExists(request(method, path), res as any, next);
               expect(res.status).toHaveBeenCalledWith(401);
               expect(next).not.toHaveBeenCalled();
          }
     });

     it('rejects a patient token on staff APIs', async () => {
          const res = response();
          const next = vi.fn();
          await checkTokenExists(request('GET', '/api/v1/patients/22', patientToken()), res as any, next);
          expect(res.status).toHaveBeenCalledWith(403);
          expect(next).not.toHaveBeenCalled();
     });

     it('rejects patient tokens issued for another facility or without a facility', async () => {
          for (const token of [patientToken({ tid: 5 }), jwt.sign({ patientid: 21, role: 'patient' }, SECRET, { expiresIn: '1h' })]) {
               const res = response();
               const next = vi.fn();
               await checkTokenExists(request('GET', '/api/v1/patient-portal/results', token), res as any, next);
               expect(res.status).toHaveBeenCalledWith(403);
               expect(next).not.toHaveBeenCalled();
          }
     });

     it('accepts a patient token on portal routes and carries the session version', async () => {
          const req = request('GET', '/api/v1/patient-portal/results', patientToken());
          const next = vi.fn();
          await checkTokenExists(req, response() as any, next);
          expect(next).toHaveBeenCalledOnce();
          expect(req.authUser).toMatchObject({ role: 'patient', patientid: 21, sessionVersion: 2 });
     });

     it('accepts a persisted patient cookie without requiring a staff session', async () => {
          const req = request('GET', '/api/v1/patient-portal/me');
          req.headers.cookie = `other=value; pls-prime-tenant-session=${patientToken()}`;
          const next = vi.fn();
          await checkTokenExists(req, response() as any, next);
          expect(next).toHaveBeenCalledOnce();
          expect(req.authUser).toMatchObject({ patientid: 21, role: 'patient', tenantId: 4 });
          expect(mocks.session).not.toHaveBeenCalled();
          expect(mocks.role).not.toHaveBeenCalled();
     });

     it('returns an unauthorized response for expired or invalid sessions', async () => {
          const expired = jwt.sign({ tid: 4, patientid: 21, role: 'patient' }, SECRET, { expiresIn: -1 });
          for (const token of [expired, 'invalid-token']) {
               const res = response();
               const next = vi.fn();
               await checkTokenExists(request('GET', '/api/v1/patient-portal/me', token), res as any, next);
               expect(res.status).toHaveBeenCalledWith(401);
               expect(next).not.toHaveBeenCalled();
          }
     });

     it('rejects revoked patient sessions and non-patient users on patient routes', async () => {
          mocks.sessionValid.mockResolvedValue(false);
          const res = response();
          const next = vi.fn();
          await requirePatientSession({ query: { tenantId: '4' }, authUser: { role: 'patient', patientid: 21, sessionVersion: 1 } } as any, res as any, next);
          expect(res.status).toHaveBeenCalledWith(401);
          expect(next).not.toHaveBeenCalled();

          const staff = response();
          await requirePatientSession({ query: { tenantId: '4' }, authUser: { role: 'admin', employeeid: 1 } } as any, staff as any, next);
          expect(staff.status).toHaveBeenCalledWith(403);

          mocks.sessionValid.mockResolvedValue(true);
          await requirePatientSession({ query: { tenantId: '4' }, authUser: { role: 'patient', patientid: 21, sessionVersion: 2 } } as any, response() as any, next);
          expect(next).toHaveBeenCalledOnce();
          expect(mocks.sessionValid).toHaveBeenLastCalledWith(21, 2);
     });

     it('keeps portal administration for staff and restricts sensitive actions by role', () => {
          const next = vi.fn();
          for (const role of ['patient', 'clinician']) {
               const res = response();
               requireStaff()({ authUser: { role, employeeid: 1 } } as any, res as any, next);
               expect(res.status).toHaveBeenCalledWith(403);
          }
          const receptionist = response();
          requireStaff(['admin', 'manager'])({ authUser: { role: 'receptionist', employeeid: 2 } } as any, receptionist as any, next);
          expect(receptionist.status).toHaveBeenCalledWith(403);
          expect(next).not.toHaveBeenCalled();
          requireStaff(['admin', 'manager'])({ authUser: { role: 'admin', employeeid: 1 } } as any, response() as any, next);
          expect(next).toHaveBeenCalledOnce();
     });

     it('protects facility invitation lists and resends with administrator authorization', () => {
          const routes = (patientPortalRouter as any).stack.filter((layer: any) => layer.route).map((layer: any) => layer.route);
          for (const path of ['/api/v1/patient-portal/admin/invitations', '/api/v1/patient-portal/admin/invitations/:id/resend',
               '/api/v1/patient-portal/admin/patients/:patientid/invitations']) {
               const guard = routes.find((route: any) => route.path === path).stack[0].handle;
               for (const role of ['patient', 'clinician', 'receptionist']) {
                    const res = response();
                    const next = vi.fn();
                    guard({ authUser: { role, employeeid: 7 } }, res, next);
                    expect(res.status).toHaveBeenCalledWith(403);
                    expect(next).not.toHaveBeenCalled();
               }
               for (const role of ['admin', 'manager']) {
                    const next = vi.fn();
                    guard({ authUser: { role, employeeid: 7 } }, response(), next);
                    expect(next).toHaveBeenCalledOnce();
               }
          }
     });

     it('rejects an administrator attempting to list invitations in another facility', async () => {
          mocks.role.mockResolvedValue({ employeeid: 7, role: 'admin' });
          const token = jwt.sign({ tid: 5, role: 'admin', email: 'admin@example.test', employeeid: 7, sid: 'staff-session' }, SECRET, { expiresIn: '1h' });
          const res = response();
          const next = vi.fn();
          await checkTokenExists(request('GET', '/api/v1/patient-portal/admin/invitations', token), res as any, next);
          expect(res.status).toHaveBeenCalledWith(403);
          expect(next).not.toHaveBeenCalled();
          expect(mocks.session).not.toHaveBeenCalled();
     });

     it('lists pending invitations by default and rejects invalid filters before querying', async () => {
          mocks.list.mockResolvedValue({ invitations: [], total: 0, page: 1, pageSize: 20 });
          const res = response();
          await getInvitations({ query: { tenantId: '4' } } as any, res as any);
          expect(mocks.list).toHaveBeenCalledWith({ status: 'pending', search: '', page: 1, pageSize: 20 });
          expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
               data: { invitations: [], total: 0, page: 1, pageSize: 20 },
          }));
          for (const filters of [
               { status: 'used' }, { page: '0' }, { pageSize: '101' }, { page: '1.5' },
               { search: ['patient'] }, { status: ['pending'] }, { search: 'a'.repeat(101) },
          ]) {
               const invalid = response();
               await getInvitations({ query: { tenantId: '4', ...filters } } as any, invalid as any);
               expect(invalid.status).toHaveBeenCalledWith(400);
          }
          expect(mocks.list).toHaveBeenCalledTimes(1);
     });

     it('reports resend delivery failure and audits old and replacement identifiers without tokens', async () => {
          mocks.resend.mockResolvedValue({
               id: 6, patientid: 21, token: 'secret-token', emailed: false, deliveryError: 'Email delivery failed.',
          });
          const res = response();
          await resendInvitation({
               params: { id: '5' }, query: { tenantId: '4' }, authUser: { role: 'admin', employeeid: 7 },
          } as any, res as any);
          expect(mocks.resend).toHaveBeenCalledWith(5, 7, undefined);
          expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Email delivery failed') }));
          expect(mocks.audit).toHaveBeenCalledWith(4, expect.objectContaining({ action: 'invitation.replaced', resourceId: 5 }));
          expect(mocks.audit).toHaveBeenCalledWith(4, expect.objectContaining({ action: 'invitation.resend_failed', resourceId: 6 }));
          expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain('secret-token');
     });

     it.each(['email', 'sms', 'link'])('passes explicit %s actions to the tenant invitation service and reports acceptance truthfully', async channel => {
          const invitation = { id: 6, patientid: 21, token: 'synthetic', emailed: channel === 'email',
               delivery: { channel, status: channel === 'link' ? 'not_requested' : 'accepted' } };
          mocks.resend.mockResolvedValue(invitation);
          mocks.create.mockResolvedValue(invitation);
          const req = { params: { id: '5', patientid: '21' }, query: { tenantId: '4' },
               authUser: { role: 'admin', employeeid: 7 }, body: { channel } };
          const res = response();
          await resendInvitation(req as any, res as any);
          expect(mocks.resend).toHaveBeenCalledWith(5, 7, channel);
          expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
               message: expect.stringContaining(channel === 'link' ? 'share the link securely' : `${channel.toUpperCase()} accepted by the provider; delivery is not confirmed`),
          }));
          await createInvitation(req as any, response() as any);
          expect(mocks.create).toHaveBeenCalledWith(21, 7, { channel, sendEmail: true });
          expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain('synthetic');
     });

     it.each([{ channel: 'fax' }, { channel: null }, { channel: ['sms'] }, { sendEmail: 'false' }])('rejects malformed invitation action %j before dispatch', async body => {
          const req = { params: { id: '5', patientid: '21' }, query: { tenantId: '4' }, body };
          const res = response();
          await resendInvitation(req as any, res as any);
          expect(res.status).toHaveBeenCalledWith(400);
          await createInvitation(req as any, response() as any);
          expect(mocks.resend).not.toHaveBeenCalled();
          expect(mocks.create).not.toHaveBeenCalled();
     });

     it('issues a patient-scoped token after valid credentials and ends that session on logout', async () => {
          mocks.resolveLocation.mockResolvedValue({
               city: 'Accra', region: 'Greater Accra', country: 'Ghana', countryCode: 'GH', accuracyRadiusKm: 40,
          });
          const browserUserAgent = 'Mozilla/5.0 (Linux; Android 14) Chrome/131.0.0.0';
          mocks.authenticate.mockResolvedValue({
               ok: true, account: { session_version: 2 },
               patient: { patientid: 21, firstname: 'Ama', lastname: 'Mensah', fullpatientid: 'PT21' },
          });
          const res = response();
          await authenticatePatientPortal({
               query: { tenantId: '4' },
               ip: '8.8.8.8',
               headers: { 'user-agent': 'node' },
               body: { username: 'P21', password: 'Secure123', browserInfo: { userAgent: browserUserAgent } },
          } as any, res as any);
          expect(mocks.authenticate).toHaveBeenCalledWith(21, 'Secure123');
          expect(mocks.audit).toHaveBeenCalledWith(4, expect.objectContaining({
               action: 'login.success',
               ipAddress: '8.8.8.8',
               userAgent: browserUserAgent,
               location: expect.objectContaining({ city: 'Accra', country: 'Ghana' }),
          }));
          const payload = res.send.mock.calls[0][0];
          expect(jwt.verify(payload.accessToken, SECRET)).toMatchObject({
               role: 'patient', patientid: 21, tid: 4, sv: 2, clientType: 'patient-portal',
          });
          const signedOut = response();
          await logoutUser({
               query: { tenantId: '4' }, headers: { 'pls-prime-tenant-session': payload.accessToken },
          } as any, signedOut as any);
          expect(mocks.endSessions).toHaveBeenCalledWith(21);
     });

     it('rejects invalid credentials without minting an access token', async () => {
          mocks.authenticate.mockResolvedValue({ ok: false, reason: 'INVALID' });
          const res = response();
          await authenticatePatientPortal({
               query: { tenantId: '4' }, body: { username: 'P21', password: 'wrong' },
          } as any, res as any);
          expect(res.status).toHaveBeenCalledWith(401);
          expect(res.send.mock.calls[0][0]).not.toHaveProperty('accessToken');
     });

     it('requires an allowed origin and fresh password verification before starting a patient-bound link', async () => {
          vi.stubEnv('PATIENT_GOOGLE_ENABLED', 'true');
          vi.stubEnv('PATIENT_GOOGLE_CLIENT_ID', '123-example.apps.googleusercontent.com');
          vi.stubEnv('PATIENT_GOOGLE_ORIGINS', 'https://portal.example.test');
          const start = vi.spyOn(PatientPortalGoogle.prototype, 'start').mockResolvedValue({ challenge: 'challenge', nonce: 'nonce', expiresIn: 300 });
          const req: any = {
               get: () => 'https://evil.example.test', is: () => 'application/json',
               query: { tenantId: '4' }, authUser: { patientid: 21, sessionVersion: 2, tenantId: 4 },
               body: { currentPassword: 'wrong', patientid: 999 },
          };
          try {
               let res = response();
               await googleLinkStart(req, res as any);
               expect(res.status).toHaveBeenCalledWith(403);
               expect(mocks.authenticate).not.toHaveBeenCalled();
               req.get = () => 'https://portal.example.test';
               req.query.tenantId = ['4'];
               res = response();
               await googleLinkStart(req, res as any);
               expect(res.status).toHaveBeenCalledWith(401);
               expect(mocks.authenticate).not.toHaveBeenCalled();
               req.query.tenantId = '5';
               res = response();
               await googleLinkStart(req, res as any);
               expect(res.status).toHaveBeenCalledWith(401);
               expect(mocks.authenticate).not.toHaveBeenCalled();
               req.query.tenantId = '4';
               mocks.authenticate.mockResolvedValue({ ok: false, reason: 'INVALID' });
               res = response();
               await googleLinkStart(req, res as any);
               expect(res.status).toHaveBeenCalledWith(401);
               expect(start).not.toHaveBeenCalled();
               mocks.authenticate.mockResolvedValue({ ok: true, account: { session_version: 2 } });
               await googleLinkStart(req, response() as any);
               expect(mocks.authenticate).toHaveBeenLastCalledWith(21, 'wrong');
               expect(start).toHaveBeenCalledWith('link', { patientid: 21, sessionVersion: 2 });
          } finally { start.mockRestore(); }
     });

     it('returns the Google client ID only when enabled and only queries the authenticated patient', async () => {
          vi.stubEnv('PATIENT_GOOGLE_ENABLED', 'true');
          vi.stubEnv('PATIENT_GOOGLE_CLIENT_ID', '123-example.apps.googleusercontent.com');
          vi.stubEnv('PATIENT_GOOGLE_ORIGINS', 'https://portal.example.test');
          const linked = vi.spyOn(PatientPortalGoogle.prototype, 'isLinked').mockResolvedValue(true);
          const req: any = { query: { tenantId: '4', patientid: '999' }, authUser: { patientid: 21, tenantId: 4 } };
          try {
               const res = response();
               await googleStatus(req, res as any);
               expect(linked).toHaveBeenCalledOnce();
               expect(linked).toHaveBeenCalledWith(21);
               expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
                    data: { enabled: true, linked: true, googleClientId: '123-example.apps.googleusercontent.com' },
               }));
               vi.stubEnv('PATIENT_GOOGLE_ENABLED', 'false');
               const disabled = response();
               await googleStatus(req, disabled as any);
               expect(disabled.json).toHaveBeenCalledWith(expect.objectContaining({ data: { enabled: false, linked: null } }));
               expect(linked).toHaveBeenCalledTimes(1);
               req.query.tenantId = '5';
               const otherTenant = response();
               await googleStatus(req, otherTenant as any);
               expect(otherTenant.status).toHaveBeenCalledWith(400);
               expect(linked).toHaveBeenCalledTimes(1);
          } finally { linked.mockRestore(); }
     });

     it('accepts version zero for link and unlink but rejects missing or invalid session versions', async () => {
          vi.stubEnv('PATIENT_GOOGLE_ENABLED', 'true');
          vi.stubEnv('PATIENT_GOOGLE_CLIENT_ID', '123-example.apps.googleusercontent.com');
          vi.stubEnv('PATIENT_GOOGLE_ORIGINS', 'https://portal.example.test');
          const start = vi.spyOn(PatientPortalGoogle.prototype, 'start').mockResolvedValue({ challenge: 'challenge', nonce: 'nonce', expiresIn: 300 });
          const complete = vi.spyOn(PatientPortalGoogle.prototype, 'complete').mockResolvedValue(null);
          const unlink = vi.spyOn(PatientPortalGoogle.prototype, 'unlink').mockResolvedValue(true);
          const req: any = { get: () => 'https://portal.example.test', is: () => 'application/json',
               query: { tenantId: '4' }, authUser: { role: 'patient', patientid: 21, sessionVersion: 0, tenantId: 4 },
               body: { currentPassword: 'verified', challenge: 'challenge', credential: 'credential' } };
          try {
               mocks.sessionValid.mockResolvedValue(true);
               const next = vi.fn();
               await requirePatientSession(req, response() as any, next);
               expect(mocks.sessionValid).toHaveBeenCalledWith(21, 0);
               expect(next).toHaveBeenCalledOnce();
               mocks.authenticate.mockResolvedValue({ ok: true, account: { session_version: 0 } });
               await googleLinkStart(req, response() as any);
               await googleLinkComplete(req, response() as any);
               await googleUnlink(req, response() as any);
               expect(start).toHaveBeenCalledWith('link', { patientid: 21, sessionVersion: 0 });
               expect(complete).toHaveBeenCalledWith('link', 'challenge', 'credential', '123-example.apps.googleusercontent.com', { patientid: 21, sessionVersion: 0 });
               expect(unlink).toHaveBeenCalledWith({ patientid: 21, sessionVersion: 0 });
               for (const version of [null, undefined, '', '0', -1, 0.5]) {
                    req.authUser.sessionVersion = version;
                    for (const handler of [googleLinkStart, googleLinkComplete, googleUnlink]) {
                         const res = response();
                         await handler(req, res as any);
                         expect(res.status).toHaveBeenCalledWith(401);
                    }
               }
               expect(start).toHaveBeenCalledOnce();
               expect(complete).toHaveBeenCalledOnce();
               expect(unlink).toHaveBeenCalledOnce();
          } finally { start.mockRestore(); complete.mockRestore(); unlink.mockRestore(); }
     });

     it('returns the established patient session contract for linked Google login', async () => {
          vi.stubEnv('PATIENT_GOOGLE_ENABLED', 'true');
          vi.stubEnv('PATIENT_GOOGLE_CLIENT_ID', '123-example.apps.googleusercontent.com');
          vi.stubEnv('PATIENT_GOOGLE_ORIGINS', 'https://portal.example.test');
          vi.mocked(resolvePublicTenant).mockResolvedValue({ tenantId: 4, isActive: true } as any);
          const complete = vi.spyOn(PatientPortalGoogle.prototype, 'complete').mockResolvedValue({
               account: { session_version: 2 }, patient: { patientid: 21, firstname: 'Synthetic', lastname: 'Patient' },
          });

          try {
               const res = response();
               await googleLoginComplete({
                    get: () => 'https://portal.example.test', is: () => 'application/json', ip: '127.0.0.1',
                    body: { facility: 'PLS123', challenge: 'synthetic', credential: 'synthetic' },
               } as any, res as any);
               const result = res.send.mock.calls[0][0];
               expect(result).toMatchObject({ status: 'success', statusCode: 200, tenantId: 4, user: { patientid: 21, role: 'patient', tenantId: 4 } });
               expect(result.token).toBe(result.accessToken);
               expect(jwt.verify(result.accessToken, SECRET)).toMatchObject({ role: 'patient', tid: 4, patientid: 21, sv: 2, clientType: 'patient-portal' });
          } finally { complete.mockRestore(); }
     });

     it('returns the Google client ID only after origin, facility, license and portal checks', async () => {
          vi.stubEnv('PATIENT_GOOGLE_ENABLED', 'true');
          vi.stubEnv('PATIENT_GOOGLE_CLIENT_ID', '123-example.apps.googleusercontent.com');
          vi.stubEnv('PATIENT_GOOGLE_ORIGINS', 'https://portal.example.test');
          const start = vi.spyOn(PatientPortalGoogle.prototype, 'start').mockResolvedValue({ challenge: 'challenge', nonce: 'nonce', expiresIn: 300 });
          const license = vi.spyOn(licenseEnforcement, 'requireOperationalLicense');
          const req: any = { get: () => 'https://evil.example.test', is: () => 'application/json', body: { facility: 'PLS123' } };
          try {
               vi.mocked(resolvePublicTenant).mockResolvedValue({ tenantId: 4, isActive: true } as any);
               let res = response();
               await googleLoginStart(req, res as any);
               expect(res.status).toHaveBeenCalledWith(403);
               expect(start).not.toHaveBeenCalled();
               req.get = () => 'https://portal.example.test';
               vi.stubEnv('PATIENT_GOOGLE_ENABLED', 'false');
               res = response();
               await googleLoginStart(req, res as any);
               expect(res.status).toHaveBeenCalledWith(503);
               expect(start).not.toHaveBeenCalled();
               vi.stubEnv('PATIENT_GOOGLE_ENABLED', 'true');
               vi.mocked(resolvePublicTenant).mockResolvedValueOnce(null);
               res = response();
               await googleLoginStart(req, res as any);
               expect(res.status).toHaveBeenCalledWith(401);
               expect(start).not.toHaveBeenCalled();
               vi.stubEnv('PLS_LICENSE_MODE', 'signed');
               license.mockRejectedValueOnce(new PatientPortalError('License unavailable', 403, 'LICENSE_DENIED'));
               res = response();
               await googleLoginStart(req, res as any);
               expect(res.status).toHaveBeenCalledWith(403);
               expect(start).not.toHaveBeenCalled();
               vi.stubEnv('PLS_LICENSE_MODE', 'legacy');
               start.mockRejectedValueOnce(new PatientPortalError('Portal disabled', 403, 'PORTAL_DISABLED'));
               res = response();
               await googleLoginStart(req, res as any);
               expect(res.status).toHaveBeenCalledWith(403);
               expect(res.json).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.anything() }));
               res = response();
               await googleLoginStart(req, res as any);
               expect(start).toHaveBeenLastCalledWith('login');
               expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: {
                    challenge: 'challenge', nonce: 'nonce', expiresIn: 300, googleClientId: '123-example.apps.googleusercontent.com',
               } }));
          } finally { start.mockRestore(); license.mockRestore(); }
     });

     it('returns the patient cooldown duration and Retry-After without a session token', async () => {
          mocks.authenticate.mockResolvedValue({ ok: false, reason: 'LOCKED', retryAfter: 300 });
          const res = response();
          await authenticatePatientPortal({query:{tenantId:'4'},body:{username:'P21',password:'wrong'}} as any,res as any);
          expect(res.status).toHaveBeenCalledWith(429);
          expect(res.setHeader).toHaveBeenCalledWith('Retry-After','300');
          expect(res.json).toHaveBeenCalledWith(expect.objectContaining({code:'LOGIN_COOLDOWN',retryAfter:300}));
          expect(res.send).not.toHaveBeenCalled();
     });

     it('allows a real HTTP login without a prior token and uses its cookie only on patient APIs', async () => {
          mocks.authenticate.mockResolvedValue({
               ok: true, account: { session_version: 2 },
               patient: { patientid: 21, firstname: 'Ama', lastname: 'Mensah' },
          });
          mocks.sessionValid.mockResolvedValue(true);
          const app = express();
          app.use(express.json());
          app.use(checkTokenExists);
          app.post('/api/v1/login/patient', handleOverLoad(authenticatePatientPortal));
          app.get('/api/v1/patient-portal/session-check', requirePatientSession, (_req, res) => {
               res.json({ status: 'success' });
          });
          app.use(patientPortalRouter);
          const server = app.listen(0, '127.0.0.1');
          await once(server, 'listening');
          try {
               const address = server.address();
               if (!address || typeof address === 'string') throw new Error('Expected a TCP test server');
               const base = `http://127.0.0.1:${address.port}`;
               const login = await fetch(`${base}/api/v1/login/patient?tenantId=4`, {
                    method: 'POST', headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ username: 'P21', password: 'Secure123' }),
               });
               expect(login.status).toBe(200);
               const payload = await login.json();
               expect(payload.status).toBe('success');
               const headers = { cookie: `pls-prime-tenant-session=${payload.accessToken}` };
               const session = await fetch(`${base}/api/v1/patient-portal/session-check?tenantId=4`, { headers });
               expect(session.status).toBe(200);
               expect(mocks.sessionValid).toHaveBeenCalledWith(21, 2);
               const forbidden = await fetch(`${base}/api/v1/patient-portal/admin/invitations?tenantId=4`, { headers });
               expect(forbidden.status).toBe(403);
               const otherFacility = await fetch(`${base}/api/v1/patient-portal/session-check?tenantId=5`, { headers });
               expect(otherFacility.status).toBe(403);
          } finally {
               await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
          }
     });

     it('guards every portal route', () => {
          const routes = (patientPortalRouter as any).stack.filter((layer: any) => layer.route).map((layer: any) => layer.route);
          expect(routes.length).toBeGreaterThan(15);
          for (const route of routes) {
               const googleMutation = route.path.includes('/google/');
               const guard = route.stack[googleMutation ? 2 : 0].handle;
               if (route.path.includes('/admin/')) expect(guard.name).not.toBe('requirePatientSession');
               else expect(guard).toBe(requirePatientSession);
               expect(route.stack.length).toBe(googleMutation ? 5 : 2);
          }
     });

     it('uses the Google ceilings without changing the existing public availability limiter', () => {
          const route = (path: string) => (publicPatientPortalRouter as any).stack.find((layer: any) => layer.route?.path === path).route;
          const availability = route('/api/v1/patient-portal/public/availability');
          const start = route('/api/v1/patient-portal/public/google/start');
          const complete = route('/api/v1/patient-portal/public/google/complete');
          expect(availability.stack).toHaveLength(2);
          expect(start.stack).toHaveLength(3);
          expect(complete.stack).toHaveLength(3);
          expect(start.stack[0].handle).not.toBe(availability.stack[0].handle);
          expect(start.stack[0].handle).toBe(complete.stack[0].handle);
          expect(start.stack[1].handle).toBe(complete.stack[1].handle);
     });
});
