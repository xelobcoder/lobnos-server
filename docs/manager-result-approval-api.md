# Per-test result manager approval

The global `requireManagerApprovalBeforeRelease` setting remains independent.
Each ordered test requires manager approval when the global setting is on or
its test-panel ID is selected. Approval is tied to the ordered test and its
current result revision; it does not replace scientist validation.

Both endpoints below require an authenticated manager or administrator session
for the supplied `tenantId`. IDs belong to that tenant's `test_panels` table.

* `GET /api/v1/applicationsetting/resultsettings/resultentrysettings/manager-approval-tests?tenantId=<id>`
  returns HTTP 200 `{ "testIds": [12, 34] }`.
* `PUT` to the same URL with
  `{ "testIds": [12, 56], "expectedTestIds": [12, 34] }` replaces the selection.
  Supply the unchanged `testIds` from the last GET as `expectedTestIds`.
  Both arrays must contain unique positive integer IDs; `testIds: []` clears it.
  Success is HTTP 200 `{ "testIds": [12, 56] }`. Order of IDs in the expected
  snapshot does not matter. Invalid input or an unknown selected ID returns 400.
  A changed selection returns HTTP 409 with code
  `MANAGER_APPROVAL_SETTINGS_CONFLICT`; GET again and ask the user to reconcile.
  Comparison and update are performed under the settings-row transaction lock.
  An invalid stored selected-test policy returns HTTP 503 with code
  `INVALID_MANAGER_APPROVAL_POLICY` on GET or PUT.

The ordinary result-entry settings PUT ignores any submitted
`managerApprovalRequiredTestIds` and preserves the locked current selection.
The optimistic snapshot detects changes to the current set, not a change that
was later reversed to exactly the same set (ABA); it is not an audit/version API.
Malformed persisted selected-test policy fails closed and requires administrator
repair rather than being treated as an empty selection.

The tenant catalogue is available to managers without test-panel delegation at
`GET /api/v1/testpanel/list/bulk?tenantId=<id>` (`status: "success"`, `data`).
Use the default client grouping. This endpoint remains subject to normal session,
tenancy and facility access checks.

With explicit release disabled, the SIGN_RELEASE queue contains validated tests
awaiting required manager approval; approved or unselected tests do not require a
signing event. A newly selected test also applies to previously signed current
revisions. Existing current-revision manager approvals still count. A subsequent
result edit invalidates the approval through the existing revision workflow.

The legacy `/api/v1/result/preview` remains an internal result-entry review
channel for scientists with laboratory access, including before manager
approval. It is not proof of issuance authorization; normal print and delivery
paths continue to enforce manager approval and the other release safeguards.
