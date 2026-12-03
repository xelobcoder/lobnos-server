# Expense and outsourcing workflow changes

The organization profile's Services tab now offers a single editable catalogue. Select tests individually or select all matching tests, enter costs and turnaround times, and save together. Only changed rows are sent. The backend checks each panel version and commits the batch atomically. Removing a selection disables that organization for the test; other partner configurations and existing case cost snapshots remain intact. Selecting a preferred partner clears other preferred selections for that test.

Both expense list routes now use the same workspace, with My expenses, Awaiting approval, Awaiting payment, Paid, Rejected and Cancelled views. Approval and payment status are separate, with paid and outstanding amounts shown. Reviewers can inspect supporting documents and approve or reject selected eligible rows. Available actions come from the backend's authority and branch controls. Creation and editing share the responsive form. An attachment failure after saving does not create another expense: the saved expense remains visible with an attachment retry.

Editing uses the scoped expense ID, locks the row, checks the operating branch and delegated edit authority, checks financial finalization, and resubmits editable expenses for approval with an audit action. Approved expenses remain immutable. Payment reversal and legacy query-based handlers derive their employee, tenant and operating branch from the authenticated session.

## Expense delegations

Employees can see their own expenses. To review other employees' expenses in their operating branch, grant **View expenses**; viewing an expense or its receipts does not grant permission to change receipts or see its audit trail. **View expense audit trail** grants audit access. **Edit expenses** allows editing editable expenses within the delegated branch.

**Create expenses** permits saving a draft or submitting a new expense directly. **Submit expenses** permits submitting an existing draft. For compatibility, saving an edited expense also resubmits it. **Approve expenses** and **Reject expenses** are independent permissions. Approval is subject to its delegated amount range; branch settings can require a different reviewer for the submitter's own expense.

**Pay expenses** requires an explicit branch and amount range, plus access to a suitable payment source. A permitted partial payment may be made when the full outstanding amount exceeds the delegation limit. Branch settings can require the approver and payer to be different people. Payment and approval remain subject to financial-period controls.

Assign each payer **Can pay** on the appropriate payment account in Payment Accounts, then confirm that the selected employee appears in that account's user list. Payment account access and expense delegation are separate. If an assignment was saved before the employee appeared in the list, assign it again after updating the application; earlier attempts may have updated the administrator's access instead.

**Cancel expenses** permits cancelling draft, pending or rejected expenses with a reason and audit record. Approved expenses and expenses linked to invoices, payments, services, commissions, suppliers or payroll must be resolved through their source workflow rather than cancelled here. Cancelled expenses remain visible in the Cancelled view and are excluded from pending and rejected totals.

**Reverse expenses** permits reversal of eligible paid ordinary expense payments and controlled commission payments in the selected branch, with a reason and audit record. Existing branchless reversal grants must be replaced with branch-scoped grants. Payroll reversals remain administrator-only; supplier and other commission payments must use their own workflows. Financial finalization rules still apply. Review older reversals separately for payment, workflow and accounting consistency.

## Receipt rollout

New receipts are stored in `private/expense-receipts/<tenantId>` under the server working directory. Include this directory in backups, keep it on persistent storage, and deny direct web-server access to it. The application blocks the former `/uploads/expenses/receipts` public path; deployments serving `public` directly through nginx or another proxy must block that path there too. Receipt access checks the authenticated tenant, branch and ownership or delegated access; changing another employee's receipts requires edit authority. Approved expense evidence cannot be changed. Supported documents are PDF, JPEG, PNG and WebP, up to 5 MB per file and 10 per request.

Older receipt filenames contain only the expense ID, so files in the shared legacy directory cannot safely be assigned to a tenant automatically. They remain intact and are no longer publicly served. Review ownership and prepare a manifest:

```json
[{ "tenantId": 3, "expenseId": 42, "filename": "42-1790000000000.jpg" }]
```

Validate with the normal backend environment loaded:

```powershell
node --require ts-node/register scripts/import-expense-receipts.ts manifest.json
node --require ts-node/register scripts/import-expense-receipts.ts manifest.json --apply
```

The importer verifies expense existence, filename boundaries and document signatures before copying. It is idempotent and preserves originals. Import only mappings whose tenant ownership has been confirmed.
