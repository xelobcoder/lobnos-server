# Patient portal Google sign-in

Google sign-in is optional and disabled by default. It only signs in an existing active
patient portal account whose patient has linked that Google identity after signing in and
verifying their current portal password. Google email (even a verified email) is never
used to locate or link a patient. Existing portal registration, OTP recovery and password
sign-in remain available.

## Deployment

1. Apply the reviewed `20261208_patient_portal_google` migration to **each served tenant
   database** using the deployment's approved tenant migration process before enabling
   this feature. The migration is in the reviewed standalone migration list. Do not run
   production migrations without the usual review and backup. Existing installations
   need the migration too; portal bootstrap alone does not install these two tables.
2. Create a Google OAuth **web application** client in Google Cloud, configure the
   consent screen and add the Next application's exact HTTPS origins as authorized
   JavaScript origins. This integration uses the Google Identity Services JavaScript ID
   token callback, not an authorization-code redirect, so it requires no backend redirect
   URI or client secret. Register any origins required by the frontend deployment with
   Google separately.
3. Configure the backend environment:
   - `PATIENT_GOOGLE_ENABLED=true`
   - `PATIENT_GOOGLE_CLIENT_ID=<web client ID>.apps.googleusercontent.com`
   - `PATIENT_GOOGLE_ORIGINS=https://portal.example.org` (comma-separated exact browser
     origins; no paths, trailing slashes, wildcards or `null`).

   All three are required. Invalid or incomplete configuration disables the feature.
   HTTPS is mandatory except localhost/127.0.0.1 HTTP when `NODE_ENV=development`.
   Facility portal access and licensing must also be enabled. One client ID and origin
   list apply to this server; tenant identity mappings remain in separate tenant databases.
4. Compile and deploy normally. Verification fetches Google's **public signing keys**
   over HTTPS; the ID token is verified locally and is not sent to a token-info endpoint.
   Allow outbound access to Google's key endpoint and monitor availability. Never log
   credentials, challenges, tokens, patient details or raw verifier exceptions.

Patients first sign in with their existing portal account, then open **My Account**
and link Google using their current portal password. On the patient sign-in page,
they select Google and enter the facility code before choosing their linked account.
Use a supported web browser; embedded desktop webviews may not support Google sign-in.

## Frontend API

All paths below start with `/api/v1/patient-portal`. Responses use the portal's normal
`{status, statusCode, message, data}` envelope unless otherwise noted. Requests must
use JSON. Send a literal browser `Origin` matching the backend allowlist for **all**
Google start/complete/unlink POSTs; missing or mismatched origins are rejected. The
Next server proxy must validate/forward the actual browser origin, not manufacture a
trusted origin for arbitrary callers. Its own public routes must not expose a server-side
proxy that bypasses this origin check. Google credential, nonce, challenge and session
tokens belong in request bodies/session memory, never URLs, logs or analytics.

* `POST /public/availability` `{facility}` returns existing `portalEnabled` and
  `selfRegistration`, plus `googleEnabled`; when enabled it also returns
  `googleClientId`. A facility is its existing public organization identifier or facility
  code. The backend resolves and licenses it, rather than accepting a public tenant ID.
* **Sign-in:** `POST /public/google/start` `{facility}` returns `data` containing
  `{challenge, nonce, expiresIn, googleClientId}` after facility, license, portal and
  origin checks. Google sign-in can start directly here without calling the shared
  `/public/availability` endpoint. Initialize Google Identity Services with
  `googleClientId` as `client_id` and that `nonce`. In its JavaScript credential callback, POST
  `/public/google/complete` `{facility, challenge, credential}`. Use the same facility
  throughout; `credential` is the Google ID token, not an access token or authorization
  code. A successful response is the existing patient login contract:
  `{status, statusCode, message, accessToken, token, user, tenantId}`. Both token
  fields contain the same 12-hour patient-scoped token. Use the existing
  `establishPatientSession` process; the backend neither redirects nor sets a cookie.
* **Link:** With an active patient session, `POST /google/link/start?tenantId=<session
  tenant>` `{currentPassword}` verifies the password and returns `{challenge, nonce,
  expiresIn}` in `data`. Initialize Google Identity Services with that nonce and POST
  `/google/link/complete?tenantId=<same tenant>` `{challenge, credential}` with the same
  authenticated patient session. Success returns `data: {linked:true}`. The backend
  ignores any patient ID or email supplied by the caller.
* **Account status:** authenticated `GET /google?tenantId=<session tenant>` returns
  `data: {enabled, linked, googleClientId}` when enabled. When disabled it returns
  `{enabled:false, linked:null}` and omits `googleClientId`.
* **Unlink:** authenticated `POST /google/unlink?tenantId=<session tenant>` with
  `{currentPassword}` returns `data: {linked:false, signInAgain}`. If a link was removed,
  `signInAgain` is true: all patient sessions are revoked, and the frontend must clear
  its session and return to `/patient-access/login`. If no link existed it is false.

The Next proxy must forward the existing authenticated session for each protected call
using its normal server context; it must not rely on forwarding incoming cookies to this
backend. Public start/complete calls must not require a patient session. `/patientportal/account`
can use the status, link and unlink APIs. The application should hold each challenge and
nonce only in the initiating browser flow, and must not accept a challenge or credential
from an unsolicited navigation/message. Challenges expire in five minutes and are
consumed on the first completion attempt, including failed verification. Start again
after any completion error. Google start, complete and authenticated link/unlink routes
have per-process, per-route ceilings of 300 requests per minute per source IP and 1,200
per minute globally. Authenticated mutations also have a 10-per-15-minute limit per
tenant/patient/route; password verification uses the existing persistent patient lockout
across login, link and unlink. A shared Next proxy therefore no longer consumes the
10-request patient quota for everyone, but it can still hit the higher source or global
ceilings under heavy load. Other portal endpoints, including `/public/availability`,
retain their existing limits.

The source IP is Express `req.ip`, governed by `HTTPS_TRUSTED_PROXIES` (default
`loopback`); the backend does not parse forwarded headers independently. Configure only
actual proxy IPs/CIDRs, restrict backend access to them, and ensure the edge overwrites
untrusted forwarded headers and each trusted proxy forwards a sanitized chain. Trusting
an unsanitizing Next proxy or leaving the backend reachable through a trusted loopback
proxy allows forged forwarded addresses to evade per-IP limits. If Next does not forward
a trustworthy client IP, its shared source IP is used instead. Process-local ceilings
are not shared across replicas; use a trusted edge/shared limiter for deployment-wide
abuse control and size its quotas for expected traffic. The repository's nginx template
uses `$proxy_add_x_forwarded_for` (it appends rather than sanitizes an incoming chain)
and applies its own general limit; review both the trusted chain and edge quotas for
the actual Next-to-backend topology.

Representative errors include `GOOGLE_DISABLED` (503), `ORIGIN_DENIED` (403),
`JSON_REQUIRED` (415), `GOOGLE_INVALID` (401), `GOOGLE_NOT_LINKED` (401),
`GOOGLE_ALREADY_LINKED` (409), `VERIFICATION_INVALID` (401), `LOGIN_COOLDOWN` (429),
`PORTAL_DISABLED` (403), and `GOOGLE_UNAVAILABLE` (503). Existing session, tenant,
license and rate-limit errors also apply. No response should be used to auto-link by
email. A password change, password recovery or invitation/self-registration activation
removes the Google link transactionally; the patient can explicitly link again afterward.
Simply disabling and re-enabling portal access suspends and restores an existing link.

The server checks signature, issuer, audience, authorized party, expiry, issue time and
nonce, and stores only a hash of the Google subject. Challenges are random, hashed,
tenant-scoped, purpose/session-bound and consumed under a database row lock. Tenant
selection, active account, portal settings, lockout and session version are rechecked
before use. Unlink also revokes existing sessions. Loss of the Google account does not
prevent password sign-in. Test real Google/browser behavior in a nonproduction facility
after configuration; offline unit tests do not exercise Google, a live database, the
Next proxy or cross-process database locking.
