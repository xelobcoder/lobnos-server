import KnexConnection from "../../database/KnexConnections";
import {assertUnpaidHandoff, createLabCashierCode, labCheckoutMode, requiresCashierHandoff} from './LabCashierWorkflow';
import { Knex } from "knex";
import { enqueueBillingReceivable } from "../../accountingModule/integrations/BillingAccounting";
import { BillingSharedRepo } from "./billing_shared";
import { BillErrors, MultiTBillingDataShared } from "./multi/billing_shared_types";
import { billErrors, serviceCategory, ServiceEntry, ValidationError } from "./billingclientTypes";
import { BillingTestItem, CustomerInitResponse } from "./multi/billingTypes";
import { PrimeBillingPromoCodeRepo } from "./repositories/PrimeBillingPromoCodeRepo";
import { CustomerBillingCheckout } from "./multi/customerBillingCheckout";
import { EntityType } from "../clincians/c.dev.type";
import { OperationsFailures } from "../operations/types";
import { PrimeEventsSMSDataSource } from "../application/sms/events/PrimeEventsDataSource";
import { applyDboservicesAfterInsert, applyDboservicesAfterUpdate } from "../../database/appLevelTriggers";
import User from "../../LobnosAuth/user";
import { roleAllowed } from "../../middleware/roles";
import DiscountLimitService from "./billing-services/discount-limit";
import { CommissionLogger, CommissionServiceFactory, logger } from "../commissions/commission-configurations";
import { NotificationDispatcher } from "../application/notifications/services/NotificationDispatcher";
import { StaffFocService } from "../foc/services/StaffFocService";
import { normalizeSubmissionPayments } from "./submissionPayments";
import { authoritativeSubmission } from './authoritativeSubmission';
import { billingFingerprint, billingRequestKey, reserveBillingRequest } from './BillingRequestIdentity';
import { lockMutableBill, assertBillingDateOpen } from './BillingFinancialGuard';
import { minorUnits } from '../../accountingModule/utils/money';
import { nhisIdentifiers, prepareNhisIdentifierStorage } from './NhisIdentifiers';
import { joinReferralClinicianOrganization, REFERRAL_CLINICIAN_ORGANIZATION_SQL } from "../referral/clinicianReferralOrganization";
import { normalizeReferringHistory } from './ReferringHistory';



export class DuplicateBillingServiceError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "DuplicateBillingServiceError";
        Object.setPrototypeOf(this, DuplicateBillingServiceError.prototype);
    }
}

export class SubmitCustomerBilling {

    static getPaidAmountAndStatus(item: { paidamount?: any, paymentstatus?: string, totalpayable?: number }): { paidamount: number, paymentstatus: string, outstanding: number } {
        const paid = minorUnits(item.paidamount || 0), payable = minorUnits(item.totalpayable || 0);
        if (paid < 0 || payable < 0 || paid > payable) throw new Error('Invalid service payment allocation');
        return { paidamount: paid / 100, outstanding: (payable - paid) / 100,
            paymentstatus: paid === payable ? 'paid' : paid ? 'partial' : 'pending' };
    }


    private payload: any;
    private tenantId: number;
    private connection: any;
    constructor(payload: any, tenantId: number, private readonly writeHooks?: {
        beforeWrite(trx: Knex.Transaction): Promise<number | null>;
        afterWrite(trx: Knex.Transaction, billingid: number): Promise<void>;
    }) {
        this.payload = payload;
        this.tenantId = tenantId;
        this.connection = KnexConnection(this.tenantId);
    }

    async adjustmentCorrectionDetermination(billingid: number, currentEntity: { entity_type: EntityType, entityid: number }): Promise<void> {
        // 1. using the billingid we will load and get the entity information 
        // 2. use the services and test and use the current entity information and compute the necessary adjustments
        // 3. compare the two and forward the details to the frontend
    }

    async submit(): Promise<{ status: boolean; message: string; billingid?: number; cashierCode?: string }> {
        let referringHistory: string | null;
        try {
            referringHistory = normalizeReferringHistory(this.payload.referringHistory);
        } catch (error) {
            return { status: false, message: error instanceof Error ? error.message : 'Invalid referring doctor history' };
        }
        try {
            const requestKey = this.writeHooks ? null : billingRequestKey(this.payload.request_key);
            const fingerprint = billingFingerprint(this.payload);
            // Return a committed replay before pricing or closure checks can change its outcome.
            if (requestKey) {
                const prior = await (await this.connection)('billing_submission_requests').where({ request_key: requestKey }).first();
                if (prior) {
                    if (prior.fingerprint !== fingerprint) throw new Error('Request key was used for different financial inputs');
                    if (prior.result_json) return typeof prior.result_json === 'string' ? JSON.parse(prior.result_json) : prior.result_json;
                }
            }
            this.payload = normalizeSubmissionPayments(this.payload);
            const separateCashier = requiresCashierHandoff(await labCheckoutMode(await this.connection), this.payload);
            if (separateCashier) {
                try { assertUnpaidHandoff(this.payload); }
                catch (error: any) { return {status: false, message: error.message}; }
            }
            if (Number(this.payload.billingSource) === 4) {
                const identifiers = nhisIdentifiers.safeParse(this.payload);
                if (!identifiers.success) return { status: false, message: 'Enter valid NHIS membership and claim check identifiers (up to 64 digits). Reload and re-enter any identifier previously supplied as a rounded number.' };
                this.payload = { ...this.payload, ...identifiers.data };
                await prepareNhisIdentifierStorage(await this.connection);
            }
            const {
                tenantId,
                patientId,
                billingid,
                cart,
                servicesProvided,
                paymentDetails,
                branchid,
                billingSource,
                referalCode,
                promoCode,
                nhismembershipid,
                claimscheckcode,
                isPromo,
                writeOffOutstanding,
                isPackageUsed,
                packageid,
                amountPayable,
                employeeid,
                samplingCenter,
                billeddate,
                isAdjustment,
                adjustmentdate,
                adjustmentType,
                organizationId,
                clinicianId,
                adjustmentReason,
                payments,
                status,
                entitytype,
                entityId,
                isPayAll,
                entityid,
                isConditionsUnderstood,
                hasNightAdjustment,
                promoMethod,
                result_delivery,
                ...rest
            } = this.payload;

            const checkoutResult = await CustomerBillingCheckout.checkoutCustomerBilling({
                patientId,
                billingid,
                cart,
                servicesList: servicesProvided,
                paymentDetails,
                branchid,
                billingSource,
                referalCode,
                promoCode,
                isPromo,
                isPackageUsed,
                packageid,
                entityid,
                entitytype,
                employeeid,
                tenantId
            });

            if (checkoutResult.success == false) {
                return { status: false, message: `Checkout validation failed: ${checkoutResult.message}` };
            }

            if (billingSource == 4 && (!nhismembershipid || !claimscheckcode)) {
                return { status: false, message: "Please Provide Valid NHIS MEMBERSHIP ID and Claims Check Code to continue " }
            }

            let hasRelatedBilling = false;

            if (this.payload.billingid) {
                const isBillingIdValid = await BillingSharedRepo.checkValidityOfBillingID(this.payload.billingid, this.tenantId);
                if (!isBillingIdValid) return { status: false, message: billErrors.NoValidBilling };
                hasRelatedBilling = true;
            }

            if (hasRelatedBilling) {
                const canAdjust = await BillingSharedRepo.canAdjustBilling(this.payload.billingid, this.tenantId);
                if (!canAdjust.status) {
                    return { status: false, message: canAdjust.message as string };
                }
            }

            if (typeof checkoutResult === 'string' || Array.isArray(checkoutResult)) {
                return { status: false, message: `Checkout validation failed: ${checkoutResult}` };
            }

            const data = checkoutResult.data;

            if (!isAdjustment && Number(this.payload.paid) > Number(data.amountPayable) + 0.009) {
                return { status: false, message: 'Total payment cannot exceed the recalculated amount payable.' };
            }
            if (paymentDetails?.mode === 'free') {
                // Persist the same free-mode rows that checkout authorized.
                this.payload.cart = data.cart;
                this.payload.servicesProvided = data.servicesList;
            }

            const summaryFields = [
                'subtotal',
                'totaldiscount',
                'totalAmountIncurredDueTax',
                'totalServiceAmount',
                'amountPayable',
            ];

            for (const field of summaryFields) {
                if (typeof data[field] === 'number' && typeof this.payload[field] === 'number' && Math.abs(data[field] - this.payload[field]) > 0.01) {
                    return { status: false, message: `Submitted ${field} (${this.payload[field]}) does not match recalculated value (${data[field]}).` };
                }
            }

            if (this.writeHooks) {
                // Request conversion persists the same authoritative checkout rows as its header.
                // Do not persist the browser's per-test costs, discounts, tax or payment allocations.
                if (!Array.isArray(data.cart) || data.cart.length !== cart.length) {
                    return { status: false, message: "A requested test is no longer available. Refresh the catalog." };
                }
                this.payload.cart = data.cart.map((item: any) => ({ ...item, paidamount: 0, paymentstatus: 'pending' }));
            }

            this.payload = authoritativeSubmission(this.payload, data);
            let updatedBillingData: CustomerInitResponse = this.payload;

            const conn = await this.connection;
            const trx = await conn.transaction();

            let billingID = 0;
            let finalBillingIdForEvent = 0;
            let shouldTriggerCommission = false;
            let hasRecordedPayments = false;
            let cashierCode: string | undefined;
            let lockedSourceBill: any = null;

            try {
                if (requestKey) {
                    const replay = await reserveBillingRequest(trx, 'billing_submission_requests', requestKey, fingerprint);
                    if (replay) { await trx.rollback(); return replay; }
                }
                if (hasRelatedBilling) {
                    const source = await lockMutableBill(trx, this.tenantId, Number(this.payload.billingid));
                    lockedSourceBill = source;
                    if (Number(source.patientid) !== Number(patientId) || Number(source.branchid) !== Number(branchid))
                        throw new Error('The bill does not belong to this patient and branch');
                    if (!this.payload.isAdjustment || this.payload.adjustmentType !== 'addition')
                        throw new Error('Existing bills accept service additions only; use linked refunds for corrections');
                }
                const existingBillingId = await this.writeHooks?.beforeWrite(trx);
                if (existingBillingId) {
                    await trx.rollback();
                    return { status: true, message: "Request already converted.", billingid: existingBillingId };
                }
                if (!hasRelatedBilling) {
                    await assertBillingDateOpen(trx, this.tenantId, Number(branchid), billeddate || new Date());
                    billingID = await BillingSharedRepo.generateBillingID(
                        this.payload.patientid || this.payload.patientId,
                        this.tenantId,
                        this.payload.branchid || this.payload.branchId,
                        this.payload.employeeid || this.payload.employeeId,
                        trx
                    );
                } else {
                    billingID = this.payload.billingid;
                }
                finalBillingIdForEvent = billingID;
                for (const payment of this.payload.payments || []) {
                    if (!Number.isSafeInteger(Number(payment.mode)) || !await trx('paymentmodes').where({ KeyID: Number(payment.mode) }).first())
                        throw new Error('Unknown payment mode');
                }

                const computeAdjustmentTotals = (items: any[]) => {
                    let discountTotal = 0;
                    let surchargeTotal = 0;
                    if (!Array.isArray(items)) return { discountTotal, surchargeTotal };
                    for (const item of items) {
                        const adjType = typeof item?.userAdjustmentType === 'string' ? item.userAdjustmentType.toLowerCase() : item?.userAdjustmentType;
                        const adjValue = Math.abs(Number(item?.userAdjustedValue || 0));
                        if (adjType === 'discount' && adjValue > 0) {
                            discountTotal += adjValue;
                            continue;
                        }
                        if (adjType === 'surcharge' && adjValue > 0) {
                            surchargeTotal += adjValue;
                            continue;
                        }
                        const promoDiscount = Number(item?.promoDiscount || 0);
                        if (promoDiscount > 0) continue;
                        const itemDiscount = Math.abs(Number(item?.discount || 0));
                        if (itemDiscount > 0) {
                            discountTotal += itemDiscount;
                        }
                    }
                    return { discountTotal, surchargeTotal };
                };

                const adjustmentItems = [
                    ...(Array.isArray(data.cart) ? data.cart : []),
                    ...(Array.isArray(data.servicesList) ? data.servicesList : []),
                    ...(Array.isArray(data.packageTestList) ? data.packageTestList : [])
                ];
                const computedAdjustments = computeAdjustmentTotals(adjustmentItems);
                const totalDiscountFromCheckout = !data.isPromo && typeof data.totaldiscount === 'number' ? data.totaldiscount : 0;
                const totalSurchargeFromCheckout = typeof data.totalsurcharge === 'number' ? data.totalsurcharge : 0;
                const effectiveDiscountTotal = Math.max(Number(totalDiscountFromCheckout || 0), Number(computedAdjustments.discountTotal || 0));
                const effectiveSurchargeTotal = Math.max(Number(totalSurchargeFromCheckout || 0), Number(computedAdjustments.surchargeTotal || 0));

                const parsedEmployeeId = parseInt((employeeid || this.payload.employeeid || this.payload.employeeId).toString(), 10);
                if (!parsedEmployeeId || isNaN(parsedEmployeeId)) throw new Error("Missing employeeid for discount validation.");

                const previousBilling = hasRelatedBilling
                    ? lockedSourceBill
                    : null;
                const previousDiscount = previousBilling ? Number(previousBilling.discount || 0) : 0;
                const previousSurcharges = previousBilling ? Number(previousBilling.surcharges || 0) : 0;

                const isAddition = !!(hasRelatedBilling && this.payload.adjustmentType === "addition" && this.payload.billingid);
                const newDiscountTotal = isAddition ? previousDiscount + effectiveDiscountTotal : effectiveDiscountTotal;
                const newSurchargeTotal = isAddition ? previousSurcharges + effectiveSurchargeTotal : effectiveSurchargeTotal;
                const deltaDiscount = Math.max(0, newDiscountTotal - previousDiscount);
                const deltaSurcharge = Math.max(0, newSurchargeTotal - previousSurcharges);
                const role = await new User().getUserRole(employeeid, tenantId);

                if (role && !roleAllowed(role, ['admin'])) {
                    await DiscountLimitService.enforceAndRecord({
                        tenantId: this.tenantId,
                        trx,
                        employeeid: parsedEmployeeId,
                        billingid: billingID,
                        subtotal: typeof data.subtotal === 'number' ? data.subtotal : undefined,
                        payable: typeof data.amountPayable === 'number' ? data.amountPayable : undefined,
                        discountTotal: deltaDiscount || 0,
                        surchargeTotal: deltaSurcharge || 0,
                        branchid: updatedBillingData.branchid
                    });

                }
                const taxValue = updatedBillingData.taxValue || 0;
                const taxList = updatedBillingData.taxList || null;
                const taxIncluded = updatedBillingData.taxIncluded || false;

                if (hasRelatedBilling) {
                    const cartIds = [...new Set((updatedBillingData.cart || []).map((c: any) => Number(c.testid)).filter(Boolean))];
                    if (cartIds.length) {
                        const existing = await trx("dboservices").where({ billingid: billingID }).whereIn("trackId", cartIds as number[]).select("trackId");
                        if (existing.length) {
                            const names = await trx("test_panels").whereIn("id", existing.map((r: any) => r.trackId)).select("name").catch(() => []);
                            const label = names.length ? names.map((n: any) => n.name).join(", ") : existing.map((r: any) => r.trackId).join(", ");
                            throw new DuplicateBillingServiceError(`The following test(s) have already been requested for this transaction and cannot be added again: ${label}.`);
                        }
                    }
                }

                const processTestCart = await SubmitCustomerBilling.processTestCartWithoutRecalculation(
                    updatedBillingData,
                    billingID, taxValue, taxIncluded, taxList, trx, hasRelatedBilling,
                    this.payload.billingid);

                const processNonTestServices = await SubmitCustomerBilling.processNonTestServices(
                    updatedBillingData as unknown as MultiTBillingDataShared,
                    (updatedBillingData.servicesProvided || []).map(service => ({
                        ...service,
                        amountPaid: typeof service.amountPaid === 'number' ? service.amountPaid : 0,
                        status: service.status || 'pending'
                    })),
                    billingID,
                    taxValue,
                    taxList,
                    hasRelatedBilling,
                    this.payload.billingid
                );

                const allEntries = [...processNonTestServices, ...processTestCart];
                if (allEntries.length === 0) {
                    throw new Error("No billable services/tests found.");
                }

                const Multi = new BillingSharedRepo();
                const loadAllServices = await Multi.mapAndInsertServices(this.tenantId, allEntries, billingID, patientId, result_delivery, billeddate ? billeddate : new Date(), trx, referringHistory);
                if (loadAllServices.length > 0) {
                    const firstErr = loadAllServices[0] as any;
                    const messageFromErr =
                        typeof firstErr === "string"
                            ? firstErr
                            : firstErr && typeof firstErr.message === "string"
                                ? firstErr.message
                                : null;
                    throw new Error(messageFromErr || BillErrors.UnableToLoadServices);
                }

                let totalcost = 0;
                let totalservicesAmount = 0;
                let totalAmountPayable = checkoutResult.data.amountPayable || 0;
                let testPayableAmount = 0;
                let totaldiscount = 0;
                let totalAmountIncurredDueTax = 0;
                let totalOutstanding = 0;
                let balance = 0;
                let writeOffAmount = 0;
                let overallPaymentsMade = updatedBillingData.paid;
                let status = updatedBillingData.paid == updatedBillingData.amountPayable ? "paid" : updatedBillingData.paid > 0 ? "partial" : "pending";
                testPayableAmount = data.testPayableAmount || 0;
                totalcost = data.totalcost;
                totalservicesAmount = data.totalServiceAmountPayable;
                totaldiscount = data.totaldiscount || 0;
                totalAmountIncurredDueTax = data.totalAmountIncurredDueTax;
                totalOutstanding = Math.max(updatedBillingData.amountPayable - updatedBillingData.paid, 0);
                balance = totalOutstanding > 0 ? 0 : updatedBillingData.paid - totalAmountPayable;
                const surcharges = checkoutResult.data?.totalsurcharge || 0;

                const updateData = {
                    totalTransactionCost: totalcost,
                    totalcost: totalcost,
                    totalServiceAmountPayable: totalservicesAmount,
                    amountPayable: totalAmountPayable,
                    testPayableAmount: testPayableAmount,
                    totaldiscount: totaldiscount,
                    totalAmountIncurredDueTax: totalAmountIncurredDueTax,
                    outstanding: totalOutstanding,
                    paid: overallPaymentsMade,
                    surcharges,
                    balance: balance,
                    status,
                    totalrefunded: 0,
                    isPromo: data.isPromo || false,
                    promoValue: data.promoValue || 0,
                    promoMethod: data.promoMethod || promoMethod,
                    promoCodeId: data.promoCodeId || promoCode,
                    lastupdatedby: employeeid || this.payload.employeeid,
                }

                const { adjustmentType, isAdjustment, adjustmentReason } = this.payload;

                if (isAdjustment && adjustmentType === "correction" && this.payload.billingid) {
                    await trx("billing")
                        .where({ billingid: this.payload.billingid })
                        .update({
                            adjustmentType: "correction",
                            adjustmentReason,
                            adjustedBy: employeeid || this.payload.employeeid,
                            adjustmentdate: new Date(),
                            isAdjustment: 1,
                            islocked: 1,
                            lastupdatedby: employeeid || this.payload.employeeid,
                        });

                    await trx("dboservices")
                        .where({ billingid: this.payload.billingid })
                        .update({
                            isAdjustment: 1,
                            isCorrected: 1,
                            relatedBillingid: parseInt(this.payload.billingid),
                            isLocked: 1,
                        });

                    const updatedServices = await trx("dboservices").where({ billingid: this.payload.billingid });
                    for (const service of updatedServices) {
                        await applyDboservicesAfterUpdate(trx, service, (employeeid || this.payload.employeeid)?.toString());
                    }
                }

                const dataToUpdate = {
                    patientid: updatedBillingData.patientId,
                    totalcost: updateData.totalcost,
                    totalTransactionCost: updateData.totalTransactionCost,
                    totalrefunded: updateData.totalrefunded,
                    discount: updateData.totaldiscount,
                    paid: this.payload.paid,
                    payable: updateData.amountPayable,
                    outstanding: updateData.outstanding,
                    balance: updateData.balance,
                    clientstatus: status || "normal",
                    status,
                    amountIncurredDueTax: updateData.totalAmountIncurredDueTax,
                    branchid: updatedBillingData.branchid,
                    isPromo: updateData.isPromo,
                    promoValue: updateData.promoValue,
                    surcharges: updateData.surcharges,
                    additionalinformation: this.payload.additioninformation || null,
                    promoMethod: updateData.promoMethod ? updateData.promoMethod : null,
                    promoCodeId: updateData.promoCodeId ? updateData.promoCodeId : null,
                    isAdjustment: hasRelatedBilling ? 1 : 0,
                    adjustmentType: hasRelatedBilling ? "addition" : null,
                    adjustedBy: hasRelatedBilling ? employeeid || this.payload.employeeid : null,
                    adjustmentdate: hasRelatedBilling ? new Date() : null,
                    adjustmentReason: hasRelatedBilling ? 'New Billing service added' : null,
                    relatedBillingId: hasRelatedBilling ? parseInt(this.payload.billingid) : null,
                    writeoff: writeOffOutstanding ? writeOffAmount : 0,
                    lastupdatedby: employeeid || this.payload.employeeid,
                }

                let AdditionAdjustmentBillingData = null;

                if (isAdjustment && adjustmentType === "addition" && this.payload.billingid) {
                    let previousTransaction = lockedSourceBill;

                    if (previousTransaction) {
                        const previousOutstanding = previousTransaction.outstanding || 0;
                        const newOutstanding = parseFloat(previousOutstanding) + parseFloat(dataToUpdate.outstanding.toString());
                        const previousAmountPayable = previousTransaction.payable || 0;
                        const newAmountPayable = parseFloat(previousAmountPayable) + dataToUpdate.payable;
                        const previousTotalCost = previousTransaction.totalcost || 0;
                        const newTotalCost = parseFloat(previousTotalCost) + dataToUpdate.totalcost;
                        const previousPaid = previousTransaction.paid || 0;
                        const previousTotalTransactionCost = previousTransaction.totalTransactionCost || 0;
                        const newTotalTransactionCost = parseFloat(previousTotalTransactionCost) + dataToUpdate.totalTransactionCost;
                        const previousDiscount = previousTransaction.discount || 0;
                        const newDiscount = parseFloat(previousDiscount) + dataToUpdate.discount;
                        const newPaid = parseFloat(previousPaid) + dataToUpdate.paid;
                        const previousBalance = previousTransaction.balance || 0;
                        const newBalance = previousBalance + dataToUpdate.balance;
                        const previousRefunded = previousTransaction.totalrefunded || 0;
                        const newRefunded = parseFloat(previousRefunded) + dataToUpdate.totalrefunded || 0;
                        const previousAmmountIncurredDueTax = previousTransaction.amountIncurredDueTax || 0;
                        const newAmmountIncurredDueTax = parseFloat(previousAmmountIncurredDueTax) + dataToUpdate.amountIncurredDueTax;
                        const adjustmentReason = this.payload.adjustmentReason || 'Addition of new services/tests';
                        const totalsurcharges = parseFloat(previousTransaction.surcharges || 0) + parseFloat(dataToUpdate.surcharges || 0);

                        let newStatus = "pending";
                        if (newPaid >= newAmountPayable) {
                            newStatus = "paid";
                        } else if (newPaid > 0 && newPaid < newAmountPayable) {
                            newStatus = "partial";
                        }

                        AdditionAdjustmentBillingData = {
                            totalcost: newTotalCost,
                            totalTransactionCost: newTotalTransactionCost,
                            totalrefunded: newRefunded,
                            discount: newDiscount,
                            paid: newPaid,
                            payable: newAmountPayable,
                            outstanding: newOutstanding,
                            balance: newBalance,
                            status: newStatus,
                            amountIncurredDueTax: newAmmountIncurredDueTax,
                            branchid: updatedBillingData.branchid,
                            isPromo: updateData.isPromo,
                            promoValue: updateData.promoValue,
                            additionalinformation: this.payload.additioninformation || null,
                            promoMethod: updateData.promoMethod ? updateData.promoMethod : null,
                            promoCodeId: updateData.promoCodeId ? updateData.promoCodeId : null,
                            isAdjustment: hasRelatedBilling ? 1 : 0,
                            adjustmentType: hasRelatedBilling ? "addition" : null,
                            adjustedBy: hasRelatedBilling ? employeeid || this.payload.employeeid : null,
                            adjustmentdate: hasRelatedBilling ? new Date() : null,
                            adjustmentReason,
                            relatedBillingId: hasRelatedBilling ? parseInt(this.payload.billingid) : null,
                            writeoff: writeOffOutstanding ? writeOffAmount : 0,
                            patientid: updatedBillingData.patientId,
                            lastupdatedby: employeeid || this.payload.employeeid,
                            surcharges: totalsurcharges,
                        }
                    }
                }

                const finalUpdateData = hasRelatedBilling && adjustmentType == "addition" ? AdditionAdjustmentBillingData : dataToUpdate;
                const finalBillingId = hasRelatedBilling && adjustmentType == "addition" ? parseInt(this.payload.billingid) : billingID;
                finalBillingIdForEvent = finalBillingId;

                const payableBeforeUpdate = await trx('billing')
                    .select('payable', 'amountIncurredDueTax')
                    .where({ billingid: finalBillingId })
                    .forUpdate().first();

                const result = await trx("billing")
                    .update({ ...finalUpdateData, ...(!hasRelatedBilling ? { billedon: billeddate ? billeddate : new Date() } : {}) })
                    .where({ billingid: finalBillingId });

                if (!result) throw new Error("unable to update billing record");

                await enqueueBillingReceivable(
                    this.tenantId,
                    finalBillingId,
                    Number(payableBeforeUpdate?.payable || 0),
                    Number(payableBeforeUpdate?.amountIncurredDueTax || 0),
                    trx
                );
                if (data.isPromo && data.promoCode && data.promoDetails.id) {
                    const promoRepo = new PrimeBillingPromoCodeRepo(this.tenantId);
                    await promoRepo.incrementUsage(data.promoDetails.id, trx);
                }

                const focStaffId = this.payload.focStaffId || this.payload.paymentDetails?.focStaffId;
                if (focStaffId) {
                    const focService = new StaffFocService();
                    const focTransaction = await focService.processFocTransaction(
                        this.tenantId,
                        {
                            employeeid: Number(focStaffId),
                            patientid: Number(this.payload.patientid || this.payload.patientId),
                            billingid: finalBillingId,
                            branchid: Number(updatedBillingData.branchid || 1),
                            gross_amount: Number(dataToUpdate.payable || 0),
                            requested_by: Number(employeeid || this.payload.employeeid),
                            reason: this.payload.focReason || 'Staff Medical Benefit',
                            allow_override: Boolean(this.payload.allowFocOverride),
                        },
                        trx
                    );

                    if (focTransaction?.id && focTransaction.status === 'approved') {
                        const serviceRows = await trx('dboservices')
                            .where({ billingid: finalBillingId })
                            .orderBy('serviceid', 'asc').forUpdate();
                        let remainingFoc = Number(focTransaction.foc_amount || 0);

                        for (const serviceRow of serviceRows) {
                            const existingPaid = Number(serviceRow.paidamount || 0);
                            const servicePayable = Math.max(0, Number(serviceRow.totalpayable || 0));
                            const serviceRemaining = Math.max(0, servicePayable - existingPaid);
                            const serviceFoc = Math.min(serviceRemaining, remainingFoc);
                            const paidAfterFoc = existingPaid + serviceFoc;
                            const outstandingAfterFoc = Math.max(0, servicePayable - paidAfterFoc);

                            await trx('dboservices')
                                .where({ serviceid: serviceRow.serviceid })
                                .update({
                                    foc_amount: serviceFoc,
                                    foc_transaction_id: focTransaction.id,
                                    paidamount: paidAfterFoc,
                                    outstanding: outstandingAfterFoc,
                                    paymentstatus: outstandingAfterFoc === 0 ? 'Paid' : 'partial',
                                });

                            remainingFoc = Math.max(0, remainingFoc - serviceFoc);
                            if (remainingFoc === 0) break;
                        }

                        const billingTotals = await trx('dboservices')
                            .where({ billingid: finalBillingId })
                            .sum({ totalpayable: 'totalpayable' })
                            .sum({ settled: 'paidamount' })
                            .sum({ foc: 'foc_amount' })
                            .sum({ outstanding: 'outstanding' })
                            .first();
                        const totalPayable = Number(billingTotals?.totalpayable || 0);
                        const totalFoc = Number(billingTotals?.foc || 0);
                        const cashPaid = Math.max(0, Number(billingTotals?.settled || 0) - totalFoc);
                        const totalOutstanding = Number(billingTotals?.outstanding || 0);
                        await trx('billing').where({ billingid: finalBillingId }).update({
                            paid: cashPaid,
                            outstanding: totalOutstanding,
                            balance: Math.max(0, cashPaid - Math.max(0, totalPayable - totalFoc)),
                            status: totalOutstanding === 0 ? 'paid' : cashPaid + totalFoc > 0 ? 'partial' : 'pending',
                            clientstatus: totalOutstanding === 0 ? 'paid' : cashPaid + totalFoc > 0 ? 'partial' : 'pending',
                        });
                    }
                }

                const paymentsArr = Array.isArray(this.payload.payments) ? this.payload.payments : [];
                if (paymentsArr.length > 0) {
                    for (const payment of paymentsArr) {
                        const paymentMode = payment.mode;
                        const paymentAmount = payment.amount;
                        const employeeId = this.payload.employeeid;

                        if (!paymentMode || !employeeId) {
                            throw new Error("Missing mode or employeeid in payment record.");
                        }

                        await BillingSharedRepo.insertBillHistory(
                            this.tenantId,
                            trx,
                            billingID,
                            paymentMode,
                            paymentAmount,
                            employeeId,
                            "credit"
                        );
                    }
                    hasRecordedPayments = true;
                }

                shouldTriggerCommission = [1, 2, 3, 4, 6].includes(Number(billingSource));
                await this.writeHooks?.afterWrite(trx, billingID);
                if (separateCashier && !hasRelatedBilling) {
                    const saved = await trx('billing').where({billingid: billingID}).first();
                    if (Number(saved?.outstanding || 0) > 0) cashierCode = await createLabCashierCode(trx, billingID, Number(branchid), Number(employeeid));
                }
                if (requestKey) await trx('billing_submission_requests').where({ request_key: requestKey })
                    .update({ result_json: JSON.stringify({ status: true, message: 'Order submitted successfully', billingid: billingID, ...(cashierCode ? { cashierCode } : {}) }) });
                await trx.commit();
            } catch (error: any) {
                try {
                    await trx.rollback();
                } catch { }
                throw error;
            }

            if (shouldTriggerCommission) {
                SubmitCustomerBilling.triggerCommissionCalculation(tenantId, finalBillingIdForEvent || billingID).catch((err) => {
                    CommissionLogger.error('Deferred commission calculation failed', {
                        billingid: finalBillingIdForEvent || billingID,
                        error: err?.message || String(err),
                    });
                });
            }


            const parsedEmployeeId = parseInt((employeeid || this.payload.employeeid).toString(), 10);
            const notificationBillingId = finalBillingIdForEvent || billingID;
            NotificationDispatcher.dispatch(tenantId, 'BILLING_CREATED', { billingId: notificationBillingId }, parsedEmployeeId)
                .catch((err) => logger.error('BILLING_CREATED in-app notification failed', err));

            const smsEvents = new PrimeEventsSMSDataSource(this.tenantId);
            const queueSmsEvent = (eventCode: string, dispatch: Promise<{ status: boolean | string } | undefined>) => {
                void dispatch.then((result) => {
                    if (result?.status === false) logger.warn(`${eventCode} was not queued`, { tenantId: this.tenantId, billingId: notificationBillingId });
                }).catch((err) => logger.error(`${eventCode} queue failed`, {
                    tenantId: this.tenantId,
                    billingId: notificationBillingId,
                    code: err?.code || 'UNKNOWN',
                }));
            };
            if (!hasRelatedBilling && !isAdjustment) {
                queueSmsEvent('PATIENT_BILLING_SMS', smsEvents.patientTransactionEventData(this.tenantId, notificationBillingId, parsedEmployeeId));
            }
            if (hasRecordedPayments) {
                queueSmsEvent('PAYMENT_CONFIRMATION_SMS', smsEvents.paymentConfirmationEvent(this.tenantId, notificationBillingId, parsedEmployeeId));
            }

            return { status: true, message: "Order submitted successfully", billingid: billingID, ...(cashierCode ? {cashierCode} : {}) };
        } catch (error: any) {
            logger.error('Failed to submit billing', { error: error.message });
            if (error instanceof DuplicateBillingServiceError) throw error;
            throw new Error(`Failed to submit billing`);
        }
    }

    /**
     * Trigger commission calculation for all services in a billing
     * Called after successful billing submission to calculate and store commissions
     */
    static async triggerCommissionCalculation(tenantId: number, billingId: number, trx?: any): Promise<void> {
        try {
            const connection = trx || await KnexConnection(tenantId);

            const services = await joinReferralClinicianOrganization(connection('dboservices')
                .leftJoin('clinicianbasicinfo as commission_clinician', 'dboservices.clinicianId', 'commission_clinician.id'))
                .where({ billingid: billingId })
                .select('dboservices.serviceid', 'paidamount', 'totalpayable', 'clinicianId', 'organizationId', connection.raw(REFERRAL_CLINICIAN_ORGANIZATION_SQL), 'categoryTrackId', 'serviceCategory', 'isoutsourced', 'outsourceprice', 'serviceAddedOn');
            if (!services || services.length === 0) {
                CommissionLogger.warn('No services found for commission calculation', { billingid: billingId });
                return;
            }

            // Create commission engine
            const engine = CommissionServiceFactory.createEngine(tenantId);

            // Calculate commission for each service
            for (const service of services) {
                try {
                    const existingTracking = await connection('commission_tracking')
                        .where('service_id', service.serviceid)
                        .first();
                    if (existingTracking) {
                        CommissionLogger.info('Commission already tracked for service, skipping', {
                            service_id: service.serviceid,
                            tracking_id: existingTracking.id,
                        });
                        continue;
                    }

                    const source = Number(service.categoryTrackId);
                    const clinicianId = service.clinicianId ? Number(service.clinicianId) : null;
                    const organizationId = service.organizationId ? Number(service.organizationId) : null;

                    // Only these sources are commission-eligible in automatic billing flow.
                    if (![1, 2, 3, 4, 6].includes(source) || (!clinicianId && !organizationId)) {
                        continue;
                    }

                    const result = await engine.executeCommissionCalculation({
                        service_id: service.serviceid,
                        service_amount: Number(service.paidamount ?? service.totalpayable ?? 0),
                        billing_source: source,
                        clinician_id: clinicianId,
                        clinician_organization_id: Number(service.clinicianOrganizationId) || null,
                        organization_id: organizationId ?? 0,
                        service_category: service.serviceCategory || '',
                        completion_date: service.serviceAddedOn || new Date(),
                        outsourced_lab_cost: service.isoutsourced ? Number(service.outsourceprice || 0) : 0,
                    });

                    if (result.reason === 'SUCCESS') {
                        CommissionLogger.info('Commission calculated successfully', {
                            service_id: service.serviceid,
                            tracking_id: result.tracking_id,
                            amount: result.final_commission,
                        });
                    } else if (result.reason === 'NO_CONFIG') {
                        CommissionLogger.warn('No commission configuration found for service', {
                            service_id: service.serviceid,
                            clinician_id: service.clinicianId,
                            organization_id: service.organizationId,
                            service_category: service.serviceCategory,
                        });
                    } else {
                        CommissionLogger.error('Commission calculation failed', {
                            service_id: service.serviceid,
                            reason: result.reason,
                            error: result.error,
                        });
                    }
                } catch (error: any) {
                    CommissionLogger.error('Error calculating commission for service', {
                        service_id: service.serviceid,
                        error: error.message,
                    });
                }
            }

            CommissionLogger.info('Commission calculation completed for billing', {
                billingid: billingId,
                service_count: services.length,
            });
        } catch (error: any) {
            CommissionLogger.error('Failed to trigger commission calculation', {
                billingid: billingId,
                error: error.message,
            });

            throw error;
        }
    }

    static async validateBillingRequestBody(billingData: any, tenantId: number): Promise<true | string> {
        const {
            cart,
            servicesProvided,
            employeeid,
            branchid,
            isPromo,
            promo,
            patientId,
            amountPayable,
            paid,
            payments
        } = billingData;

        if (!Array.isArray(cart) || !Array.isArray(servicesProvided)) {
            return ValidationError.CartAndServicesNotArrays;
        }
        if (cart.length === 0 && servicesProvided.length === 0) {
            return ValidationError.CartAndServicesEmpty;
        }
        if (!employeeid || typeof employeeid !== "number") {
            return ValidationError.InvalidEmployeeId;
        }
        if (!branchid || typeof branchid !== "number") {
            return ValidationError.InvalidBranchId;
        }
        if (typeof amountPayable !== "number" || typeof paid !== "number") {
            return ValidationError.InvalidAmounts;
        }
        if (!patientId || typeof patientId !== "number") {
            return ValidationError.InvalidPatientId;
        }
        if (!(await BillingSharedRepo.checkPatientIdExist(patientId, tenantId))) {
            return ValidationError.PatientDoesNotExist;
        }
        if (isPromo && (!promo || !promo.code)) {
            return ValidationError.PromoCodeRequired;
        }
        if (payments && Array.isArray(payments)) {
            for (const payment of payments) {
                if (!payment.mode || !(await BillingSharedRepo.validatePaymentModeId(parseInt(payment.mode.toString(), 10), tenantId))) {
                    return ValidationError.InvalidPaymentMode;
                }
            }
        }
        return true;
    }

    static async processTestCartWithoutRecalculation(
        billingData: any,
        billingID: number,
        taxValue: number,
        taxIncluded: boolean,
        taxList: any = null,
        trx?: any,
        hasRelatedBilling?: boolean,
        relatedBillingId?: number
    ): Promise<any[]> {
        let entityType: string = "general";
        let entityId: number = 0;
        let organizationId = null;
        let clinicianId = null;
        let insuranceId = null;
        let registrationType: string = "self";
        if (billingData.billingSource > 1 && billingData.billingSource != 4 && billingData.entityId) {
            entityId = parseInt(billingData.entityId.toString());
            switch (billingData.billingSource) {
                case 2:
                    entityType = "organization";
                    organizationId = entityId;
                    registrationType = "organization";
                    break;
                case 3:
                    entityType = "phis";
                    insuranceId = entityId;
                    registrationType = "phis";
                    break;
                case 6:
                    entityType = "clinician";
                    clinicianId = entityId;
                    registrationType = "clinician";
                    break;
                default:
                    registrationType = "self";
            }
        } else if (!billingData.billingSource || billingData.billingSource === 0) {
            registrationType = "self";
        } else if (billingData.billingSource === 4) {
            entityType = "nhis";
            registrationType = "nhis";
        }

        // dboservices has a unique (billingid, trackId) key; drop repeated tests in the cart
        const seenTestIds = new Set<string>();
        const uniqueCart = (billingData.cart || []).filter((item: BillingTestItem) => {
            const key = String(item.testid);
            if (seenTestIds.has(key)) return false;
            seenTestIds.add(key);
            return true;
        });

        const result = await Promise.all(
            uniqueCart.map(async (item: BillingTestItem) => {
                const { paidamount, paymentstatus, outstanding } = SubmitCustomerBilling.getPaidAmountAndStatus(item);


                const newClinicianId = SubmitCustomerBilling.extractClinician(billingData);
                const newOrganizationId = SubmitCustomerBilling.extractOrganization(billingData);

                const source = billingData.billingSource as number;
                const userAdjustedValue = item?.userAdjustedValue ? parseFloat(item.userAdjustedValue?.toString() || "0") : null;
                const userAdjustmentType = item?.userAdjustmentType || null;
                const pricedToBeUsed = billingData.isPackageUsed ? item.cost || item.discountedValue : item.actualPrice;

                const data = {
                    billingid: billingID,
                    trackId: item.testid,
                    cost: pricedToBeUsed,
                    employeeid: billingData.employeeid,
                    serviceCategory: serviceCategory[source],
                    categoryTrackId: billingData.billingSource,
                    clinicianId: newClinicianId || null,
                    organizationId: newOrganizationId || null,
                    registrationType,
                    relatedbillingid: hasRelatedBilling ? relatedBillingId : null,
                    branchid: billingData.branchid,
                    isoutsourced: item.isoutsourced === 1 ? 1 : 0,
                    outsourceid: item.outsourceid || null,
                    outsourceprice: 0,
                    serviceAddedOn: new Date(),
                    taxList: typeof taxList === "string" ? taxList : null,
                    taxValue,
                    amountIncurredDueTax: item.amountIncurredDueTax,
                    taxIncluded: taxIncluded == true ? 1 : 0,
                    discount: item.discount,
                    totalcost: item.totalcost,
                    totalpayable: item.totalpayable,
                    isNHIS: billingData.billingSource === 4 ? 1 : 0,
                    isPHIS: billingData.billingSource === 3 ? 1 : 0,
                    insuranceid: insuranceId,
                    claimCode: null,
                    hasNightAdjustment: item.hasNightAdjustment,
                    nightAdjustmentMode: item.nightAdjustmentMode,
                    nightAdjustmentValue: item.nightAdjustmentValue || 0,
                    outstanding,
                    isPackageUsed: billingData.isPackageUsed ? 1 : 0,
                    packageid: billingData.packageid || null,
                    paidamount,
                    paymentstatus: paymentstatus,
                    nhismembershipid: billingData.nhismembershipid ? billingData.nhismembershipid : null,
                    claimscheckcode: billingData.claimscheckcode ? billingData.claimscheckcode : null,
                    userAdjustedValue,
                    userAdjustmentType
                }

                if (item.isoutsourced == 1 && item.outsourceid) {
                    const result = await trx('outsourceorganizationservices')
                        .where({ outsourceid: data.outsourceid, generalTestId: item.testid })
                        .first();
                    if (!result) {
                        throw new Error("Invalid outsource organization");
                    }
                    const configurations = await trx('lab_outsource_providers').where({ testid: item.testid });
                    if (configurations.length) {
                         const today = new Date().toISOString().slice(0,10), day = (v: any) => v instanceof Date ? v.toISOString().slice(0,10) : String(v || '').slice(0,10);
                         const eligible = configurations.find((p: any) => Number(p.outsourceid) === Number(data.outsourceid) && Number(p.active) === 1 && day(p.effective_from) <= today && (!p.effective_to || day(p.effective_to) >= today));
                         if (!eligible) throw new Error('This outsourcing provider is inactive or outside its agreed validity dates');
                         data['outsourceprice'] = eligible.cost;
                    } else data['outsourceprice'] = result.outsourcePrice;
                }
                return data;
            })
        );

        return result;
    }

    private static extractClinician(billingData: MultiTBillingDataShared) {
        if (!billingData) return null;
        if (billingData.entitytype == "clinician") return billingData.entityId || billingData.entityid;
        if (billingData.clinicianId && !isNaN(billingData.clinicianId)) return parseInt(billingData.clinicianId.toString());
    }

    private static extractOrganization(billingData: MultiTBillingDataShared) {
        if (!billingData) return null;
        if (billingData.entitytype == "organization") return billingData.entityId || billingData.entityid;
        if (billingData.organizationId && !isNaN(billingData.organizationId)) return parseInt(billingData.organizationId.toString());
    }

    static async processNonTestServices(
        billingData: MultiTBillingDataShared,
        servicesProvided: {
            totalcost: number;
            totalDiscount: number;
            payable: number;
            amountIncurredDueTax: number;
            totalServiceCost: number;
            hasNightAdjustment: boolean;
            nightAdjustmentMode: "percentage" | "absolute" | "none";
            nightAdjustmentValue: number;
            isPackageUsed: boolean;
            packageid: number | null;
            keyid: number;
            servicePrice: number;
        }[],
        billingID: number,
        taxValue: number,
        taxList: any,
        hasRelatedBilling?: boolean,
        relatedBillingId?: number
    ): Promise<ServiceEntry[]> {
        let organizationId = null;
        let clinicianId = null;
        let insuranceId = null;
        let registrationType = "self";

        const entityId = billingData.entityId ? parseInt(billingData.entityId.toString()) : null;

        switch (billingData.billingSource) {
            case 2:
                organizationId = entityId;
                registrationType = "organization";
                break;
            case 3:
                insuranceId = entityId;
                registrationType = "insurance";
            case 4:
                insuranceId = entityId;
                registrationType = "nhis";
                break;
            case 6:
                clinicianId = entityId;
                registrationType = "clinician";
                break;
        }

        const { employeeid, branchid, taxIncluded, billingSource, isPackageUsed } = billingData;

        const outcome = await Promise.all(
            servicesProvided
                .map(async (item: any) => {
                    const { paidamount, paymentstatus, outstanding } = SubmitCustomerBilling.getPaidAmountAndStatus(item);

                    const newClinicianId = SubmitCustomerBilling.extractClinician(billingData);
                    const newOrganizationId = SubmitCustomerBilling.extractOrganization(billingData);
                    const userAdjustedValue = item?.userAdjustedValue ? parseFloat(item.userAdjustedValue?.toString() || "0") : null;
                    const userAdjustmentType = item?.userAdjustmentType || null;

                    return {
                        billingid: billingID,
                        trackId: item.keyid,
                        cost: item.servicePrice,
                        employeeid,
                        serviceCategory: serviceCategory[5],
                        categoryTrackId: 5,
                        clinicianId: newClinicianId,
                        organizationId: newOrganizationId,
                        registrationType,
                        branchid,
                        isoutsourced: 0,
                        outstanding,
                        outsourceid: 0,
                        outsourceprice: 0,
                        serviceAddedOn: new Date(),
                        taxList,
                        taxValue,
                        relatedbillingid: hasRelatedBilling ? relatedBillingId : null,
                        amountIncurredDueTax: item.amountIncurredDueTax,
                        taxIncluded,
                        discount: item.discount,
                        totalcost: item.totalcost,
                        totalpayable: item.totalpayable,
                        isNHIS: billingSource === 4 ? 1 : 0,
                        isPHIS: billingSource === 3 ? 1 : 0,
                        insuranceid: insuranceId || null,
                        claimCode: null,
                        hasNightAdjustment: item.isNightTime,
                        nightAdjustmentMode: item.nightAdjustmentMode,
                        nightAdjustmentValue: item.nightAdjustmentValue,
                        isPackageUsed: isPackageUsed ? 1 : 0,
                        packageid: item.packageid || null,
                        paymentstatus: paymentstatus,
                        paidamount: paidamount,
                        nhismembershipid: billingData.nhismembershipid ? billingData.nhismembershipid : null,
                        claimscheckcode: billingData.claimscheckcode ? billingData.claimscheckcode : null,
                        userAdjustedValue,
                        userAdjustmentType
                    };
                })
        );


        return outcome as ServiceEntry[];
    }

    public async loadMultipleServices(services: any[], billingid: number, tenantId: number, trx?: any) {
        const insertionErrors = [];
        const queryRunner = trx || await KnexConnection(tenantId);

        for (const item of services) {
            try {
                const [billingid, trackId, cost, employeeid, serviceCategory, categoryTrackId, clinicianId, organizationId, registrationType, branchid, isoutsourced, outsourceid, serviceAddedOn, taxList, taxValue, amountIncurredDueTax,
                    taxIncluded, discount, totalcost, totalpayable, isNHIS, isPHIS, insuranceid, claimCode, hasNightAdjustment, nightAdjustmentMode, nightAdjustmentValue, isPackageUsed, packageid] = item;
                const outcome = await queryRunner("dboservices").insert({
                    billingid,
                    trackId,
                    cost,
                    employeeid,
                    serviceCategory,
                    categoryTrackId,
                    clinicianId,
                    organizationId,
                    registrationType,
                    branchid,
                    isoutsourced,
                    outsourceid,
                    serviceAddedOn,
                    taxList,
                    taxValue,
                    amountIncurredDueTax,
                    taxIncluded,
                    discount,
                    totalcost,
                    totalpayable,
                    isNHIS,
                    isPHIS,
                    insuranceid,
                    claimCode,
                    hasNightAdjustment,
                    nightAdjustmentMode,
                    nightAdjustmentValue,
                    isPackageUsed,
                    packageid,
                    nhismembershipid: item.nhismembershipid ? item.nhismembershipid : null,
                    claimscheckcode: item.claimscheckcode ? item.claimscheckcode : null,
                    relatedbillingid: item.relatedbillingid
                });

                const serviceid =
                    typeof outcome === "number"
                        ? outcome
                        : Array.isArray(outcome)
                            ? outcome[0]
                            : outcome?.serviceid;

                if (serviceid && typeof serviceid === "number") {
                    await applyDboservicesAfterInsert(tenantId, queryRunner, {
                        serviceid,
                        billingid,
                        trackId,
                        cost,
                        employeeid,
                        serviceCategory,
                        categoryTrackId,
                        clinicianId,
                        organizationId,
                        registrationType,
                        branchid,
                        isoutsourced,
                        outsourceid,
                        serviceAddedOn,
                        taxList,
                        taxValue,
                        amountIncurredDueTax,
                        taxIncluded,
                        discount,
                        totalcost,
                        totalpayable,
                        isNHIS,
                        isPHIS,
                        insuranceid,
                        claimCode,
                        hasNightAdjustment,
                        nightAdjustmentMode,
                        nightAdjustmentValue,
                        isPackageUsed,
                        packageid,
                        nhismembershipid: item.nhismembershipid ? item.nhismembershipid : null,
                        claimscheckcode: item.claimscheckcode ? item.claimscheckcode : null,
                        relatedbillingid: item.relatedbillingid
                    }, employeeid ? employeeid.toString() : undefined);
                }

                if (serviceid && item[5] != 5 && item[1]) {
                    try {
                        await BillingSharedRepo.AddtoTestAscenstion(tenantId, serviceid, billingid, item[1], queryRunner);
                    } catch (err) {
                        throw new Error(billErrors.unableToLoadTestAscension);
                    }
                }
            } catch (err) {
                console.error("Error inserting service:", err);
                insertionErrors.push(err);
            }
        }

        return insertionErrors;
    }

    public async mapAndInsertServices(tenantId: number, allEntries: ServiceEntry[], billingid: number, trx?: any) {
        try {
            const servicesMap = allEntries.map((service) => {
                return [
                    service.billingid,
                    service.trackId,
                    service.cost,
                    service.employeeid,
                    service.serviceCategory,
                    service.categoryTrackId,
                    service.clinicianId,
                    service.organizationId,
                    service.registrationType,
                    service.branchid,
                    service.isoutsourced || 0,
                    service.outsourceid || null,
                    service.serviceAddedOn,
                    service.taxList,
                    service.taxValue,
                    service.amountIncurredDueTax,
                    service.taxIncluded,
                    service.discount,
                    service.totalcost,
                    service.totalpayable,
                    service.isNHIS,
                    service.isPHIS,
                    service.insuranceid,
                    service.claimCode,
                    service.hasNightAdjustment,
                    service.nightAdjustmentMode,
                    service.nightAdjustmentValue,
                    service.isPackageUsed,
                    service.packageid,
                    service.nhismembershipid ? service.nhismembershipid : null,
                    service.claimscheckcode ? service.claimscheckcode : null
                ];
            });

            const loadAllServices = await this.loadMultipleServices(servicesMap, billingid, tenantId, trx);
            return loadAllServices;
        } catch (err) {
            console.log('Error Loading services ', err)
            throw err;
        }
    }


    static async removePendingNonPaidServices({ tenantId, billingid, serviceid, employeeid, branchid }: {
        tenantId: number,
        billingid: number,
        serviceid: number,
        employeeid: number,
        branchid?: number
    }): Promise<boolean | OperationsFailures[keyof OperationsFailures]> {
        const connection = await KnexConnection(tenantId);
        const overalBillRecord = await connection('billing').where({ billingid }).first();
        if (!overalBillRecord) return OperationsFailures.notFound

        let isParentBillingId = false;
        let workingBillinId = billingid;
        let isRelatedUsed = false;
        const transaction = await connection.transaction();
        try {
            const source = await lockMutableBill(transaction, tenantId, billingid);
            if (branchid !== undefined && Number(source.branchid) !== Number(branchid)) throw new Error('Branch access denied');
            const service = await transaction('dboservices')
                .where({ serviceid, billingid, paymentstatus: 'pending' })
                .forUpdate().first();
            if (!service) {
                return OperationsFailures.notFound;
            }

            const { paymentstatus, isDeleted, relatedbillingid } = service;


            if (relatedbillingid && !isNaN(relatedbillingid)) {
                if (Number(relatedbillingid) !== Number(billingid)) throw new Error('Use a linked correction for services belonging to another historical source');
                isParentBillingId = true;
                workingBillinId = relatedbillingid;
                isRelatedUsed = true;
            }

            if (isDeleted === 1) {
                return OperationsFailures['serviceAlreadyDeleted'];
            }
            if (paymentstatus !== 'pending') {
                return OperationsFailures.serviceCannotBeRemoved;

            }
            const shallowDeleted = await transaction('dboservices')
                .where({ serviceid })
                .update({ 'isDeleted': 1, deletedAt: new Date(), isdeletedBy: employeeid });

            const shallowDeletedService = await transaction('dboservices').where({ serviceid }).first();
            if (shallowDeletedService) {
                await applyDboservicesAfterUpdate(transaction, shallowDeletedService, employeeid ? employeeid.toString() : undefined);
            }

            if (shallowDeleted) {
                const testAscensionDeletion = await transaction('test_ascension')
                    .where({ serviceid })
                    .del();

                if (!testAscensionDeletion) {
                    await transaction.rollback();
                    return OperationsFailures.internalServerError;
                }


                const overalBillRecord = await transaction('billing')
                    .where({ billingid: workingBillinId })
                    .forUpdate().first();


                if (!overalBillRecord) {
                    await transaction.rollback();
                    return OperationsFailures.notFound;
                }
                const newTotalCost = parseFloat(overalBillRecord.totalcost.toString()) - parseFloat(service.totalcost.toString());
                const newAmountPayable = parseFloat(overalBillRecord.payable.toString()) - parseFloat(service.totalpayable.toString());
                const newOutstanding = Math.max(newAmountPayable - overalBillRecord.paid, 0);
                const newBalance = newOutstanding > 0 ? 0 : overalBillRecord.paid - newAmountPayable;
                let newStatus = 'pending';
                if (overalBillRecord.paid >= newAmountPayable) {
                    newStatus = 'paid';
                }

                const updatedBillRecord = await transaction('billing')
                    .where({ billingid: workingBillinId })
                    .update({
                        totalcost: newTotalCost,
                        payable: newAmountPayable,
                        outstanding: newOutstanding,
                        balance: newBalance,
                        status: newStatus,
                        lastupdatedby: employeeid,
                        amountIncurredDueTax: (minorUnits(overalBillRecord.amountIncurredDueTax || 0) - minorUnits(service.amountIncurredDueTax || 0)) / 100,
                        discount: Math.max(0, minorUnits(overalBillRecord.discount || 0) - minorUnits(service.discount || 0)) / 100,
                    });

                await enqueueBillingReceivable(
                    tenantId,
                    workingBillinId,
                    Number(overalBillRecord.payable || 0),
                    Number(overalBillRecord.amountIncurredDueTax || 0),
                    transaction
                );

                if (isRelatedUsed && relatedbillingid && !isNaN(relatedbillingid)) {
                    await transaction('dboservices')
                        .update({ status: 'voided' })
                        .where({ relatedbillingid: workingBillinId, serviceid });
                } else {
                    await transaction('dboservices')
                        .update({ status: 'voided' })
                        .where({ billingid: workingBillinId, serviceid });
                }

                const voidedService = await transaction('dboservices').where({ serviceid }).first();
                if (voidedService) {
                    await applyDboservicesAfterUpdate(transaction, voidedService, employeeid ? employeeid.toString() : undefined);
                }

                if (!updatedBillRecord) {
                    await transaction.rollback();
                    return OperationsFailures.internalServerError;
                }
                await transaction.commit();
                return true;
            } else {
                await transaction.rollback();
                return OperationsFailures.internalServerError;
            }

        } catch (err) {
            console.log('Error removing pending non paid service:', err);
            if (!transaction.isCompleted()) await transaction.rollback();
            return OperationsFailures.internalServerError;
        } finally {
            // Validation failures also leave through this block. Never return an
            // unfinished transaction (and its checked-out connection) to callers.
            if (!transaction.isCompleted()) await transaction.rollback();
        }
    }

}
