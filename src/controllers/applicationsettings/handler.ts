import { Request, Response } from "express";
import logger from "../../hooks/logger";
import User from "../../LobnosAuth/user";
import { roleAllowed } from "../../middleware/roles";
import { TiifuWorkingClass } from "../../database/TiifuWorkingClass";
import { categoryColumnMapper, smsTemplatePlaceholdersOptions, TableFilteringType } from "../../database/interface";
import Tax from "../../models/application/Tax";
import ResultSettings from "../../models/application/appsettings/result-settings/resultSettings";
import { OperationsFailures } from "../../models/operations/types";
import ApplicationSettings, { ApplicationSettingsGeographyError } from "./../../models/application/appsettings/appset";
import { responseError, customError } from "../../hooks/helper";
import { ApplicationBillSettings, ApplicationSettingsData, EmailPreference } from "../../models/application/appsettings/Type";
import { isBillingLayout } from '../../models/application/appsettings/billingLayout';
import { isAnalyticsFinancialDataMode } from '../../models/application/appsettings/analyticsFinancialDataMode';
import { CustomerBillingInit } from "../../models/billing/multi/initCustomerBilling";
import { EntityType } from "../../models/billing/multi/billing_shared_types";
import { SubmitCustomerBilling, DuplicateBillingServiceError } from "../../models/billing/billing-new-client-multi";
import { CustomerBillingCheckout } from "../../models/billing/multi/customerBillingCheckout";
import moment from "moment";
import { getAuthUser } from '../../middleware/authority';




const appsettings = new ApplicationSettings();
const tax = new Tax(0);
const result = new ResultSettings(0);

export const getApplicationSettings = async (req: Request<{ target: string }, {}, {}, { tenantId: number }>, response: Response) => {
	try {
		const target = req.params.target;
		const tenantId = parseInt(req.query.tenantId.toString())
		const result = await appsettings.getAllAppSettings(tenantId);
		if (result && target) {
			const settingKey = Object.keys(result).find(
				(key): key is keyof ApplicationSettingsData => key === target,
			);
			if (settingKey === undefined || result[settingKey] === undefined) {
				return response.send({ statusCode: 404, status: "error", message: `${target} not found` });
			}
			return response.send({ statusCode: 200, status: "success", [target]: result[settingKey] });
		}
		return response.send({ statusCode: 200, status: "success", result });
	} catch (err) {
		responseError(response);
	}
};


export const getApplicationSettingsBilling = async (req: Request<{}, {}, {}, { tenantId: number }>, res: Response) => {
	try {
		const tenantId = parseInt(req.query.tenantId.toString())
		const data = await appsettings.getAppBillSettings(tenantId);
		res.send(data);
	} catch (err) {
		console.log(err)
		responseError(res);
	}
};

export const updateApplicationBillSettingsHandler = async (req: Request<{}, {}, ApplicationBillSettings, { tenantId: number }>, res: Response) => {
	try {
		const tenantId = parseInt(req.query.tenantId.toString())
		const data = await ApplicationSettings.updateApplicationBillSettings(tenantId, req.body)
		res.send({ status: data > 0 ? true : false });
	} catch (err) {
		responseError(res);
	}
};

export const updateApplicationSettings = async (request: Request<{}, {}, ApplicationSettingsData, { tenantId: number, }>, response: Response) => {
	try {
		if (request.body.billingLayout !== undefined && !isBillingLayout(request.body.billingLayout)) {
			return response.status(400).send({ message: 'Invalid billing layout', statusCode: 400, status: 'error' });
		}
		if (request.body.analyticsFinancialDataMode !== undefined && !isAnalyticsFinancialDataMode(request.body.analyticsFinancialDataMode)) {
			return response.status(400).send({ message: 'Invalid analytics financial data mode', statusCode: 400, status: 'error' });
		}
		const tenantId = parseInt(request.query.tenantId.toString())
		const is_updated = await appsettings.updateApplicationSettings(tenantId, request.body);
		if (!is_updated) {
			return response.status(500).send({ message: "Application settings could not be saved", statusCode: 500, status: "error" });
		}
		return response.status(200).send({ message: "Application settings updated successfully", statusCode: 200, status: "success" });
	} catch (err) {
		if (err instanceof ApplicationSettingsGeographyError) return customError(err.message, 400, response);
		responseError(response, err)
	}
};

export const updateSmsSettings = async (req: Request<{}, {}, {}, { tenantId: number }>, res: Response) => {
	try {
		const data = JSON.stringify(req.body);
		const tenantId = parseInt(req.query.tenantId.toString())
		const is_updated = await appsettings.updateSmsSettings(tenantId, data);
		res.send({ status: is_updated });
	} catch (err) {
		responseError(res);
	}
};

export const getSmsSettings = async (request: Request<{}, {}, {}, { tenantId: number }>, response: Response) => {
	try {
		const tenantId = parseInt(request.query.tenantId.toString())
		const sms_settings = await appsettings.getSmsSettings(tenantId);
		response.send(sms_settings);
	} catch (err) {
		responseError(response);
	}
};

export const getEmailPreference = async (req: Request<{}, {}, {}, { tenantId: number }>, res: Response) => {
	try {
		const tenantId = parseInt(req.query.tenantId.toString())
		const result = await appsettings.getEmailPreference(tenantId);
		res.send({ message: "success", status: "success", statusCode: 200, result });
	} catch (err) {
		customError("something went wrong", 500, res);
	}
};

export const getGeneralEmailSettings = async (req: Request<{}, {}, {}, { tenantId: number }>, response: Response) => {
	try {
		const tenantId = parseInt(req.query.tenantId.toString())
		const result = await appsettings.getGeneralEmailSettings(tenantId);
		response.send({ message: "success", status: "success", statusCode: 200, result });
	} catch (err) {
		customError("something went wrong", 500, response);
	}
};

export const updateGeneralEmailSettings = async (request: Request<{}, {}, {}, { tenantId: number }>, res: Response) => {
	try {
		const tenantId = parseInt(request.query.tenantId.toString())
		const result = await appsettings.updateGeneralEmailSettings(tenantId, request.body);
		res.send({
			message: result ? "updated successfully" : "No updates effected",
			status: "success",
			statusCode: 200,
		});
	} catch (err) {
		customError("something went wrong", 500, res);
	}
};

export const updateEmailPreference = (request: Request<{}, {}, EmailPreference, { tenantId: number }>, response: Response) => {
	try {
		const data = request.body;
		const tenantId = parseInt(request.query.tenantId.toString())
		const updated = appsettings.updateEmailPreference(tenantId, data);
		response.send(updated);
	} catch (err) {
		responseError(response);
	}
};

export const addTax = (req: Request, res: Response) => {
	tax.addTax(req, res);
};

export const getTax = (req: Request, res: Response) => {
	tax.getTax(req, res);
};

export const updateTax = (req: Request, res: Response) => {
	tax.updateTax(req, res);
};

export const changeTaxStatus = (req: Request, res: Response) => {
	tax.changeTaxStatus(req, res);
};

export const deleteTax = (req: Request, res: Response) => {
	tax.deleteTax(req, res);
};

export const getResultSettings = async (req: Request<{}, {}, {}, { tenantId: number }>, response: Response) => {
	try {
		const { tenantId } = req.query;
		const resultSettings = await result.getResultSettings(parseInt(tenantId.toString()));
		response.send(resultSettings);
	} catch (err) {
		responseError(response);
	}
};

export const updateResultSettings = (req: Request, res: Response) => {
	result.updateResultSettings(req, res);
};



// RESULT ENTRY SETTINGS



export const validateUserRole = async (
	employeeid: string | string[],
	tenantId: number,
	validRoles: string[] = ["manager", "admin", "scientist"],
): Promise<boolean> => {
	const parsedEmployeeid = parseInt(employeeid.toString());
	const parsedTenantId = parseInt(tenantId.toString());
	const role = await new User(null, null, null, null, null).getUserRole(parsedEmployeeid, parsedTenantId);
	return roleAllowed(role, validRoles);
};

const handleInvalidRequest = (response: Response) => {
	response.send({ status: false, message: OperationsFailures.invalidResquestQuery });
};

export const resultEntrySettingsHandler = async (request: Request, response: Response) => {
	try {
		const actor = getAuthUser(request);
		const tenantId = Number(request.query.tenantId);
		if (!actor) return customError("Authentication required", 401, response);
		if (!Number.isSafeInteger(tenantId) || tenantId <= 0 || actor.tenantId !== tenantId) return customError("Organization scope does not match the session", 403, response);
		if (!roleAllowed(actor.role, ["manager", "admin", "scientist", "sonographer"]))
			return customError(OperationsFailures.dontHavePermission, 403, response);
		const settings = await ResultSettings.getResultEntrySettings(tenantId);
		response.send({ result: settings });
	} catch (err) {
		responseError(response, err);
	}
};

export const resultEntrySettingsUpdateHandler = async (request: Request, response: Response) => {
	try {
		const actor = getAuthUser(request);
		const tenantId = Number(request.query.tenantId);
		if (!actor) return customError("Authentication required", 401, response);
		if (!Number.isSafeInteger(tenantId) || tenantId <= 0 || actor.tenantId !== tenantId) return customError("Organization scope does not match the session", 403, response);
		if (!roleAllowed(actor.role, ["manager", "admin"]))
			return customError(OperationsFailures.dontHavePermission, 403, response);
		const result = await ResultSettings.updateResultEntrySettings(tenantId, request.body as any);
		if (!result) return customError("Invalid result-entry settings", 400, response);
		response.send({ status: result });
	} catch (err) {
		responseError(response, err);
	}
};

export const managerApprovalTestIdsHandler = async (request: Request, response: Response) => {
	try {
		const actor = getAuthUser(request);
		const tenantId = Number(request.query.tenantId);
		if (!actor) return customError("Authentication required", 401, response);
		if (!Number.isSafeInteger(tenantId) || tenantId <= 0 || actor.tenantId !== tenantId)
			return customError("Organization scope does not match the session", 403, response);
		if (!roleAllowed(actor.role, ["manager", "admin"]))
			return customError(OperationsFailures.dontHavePermission, 403, response);
		const testIds = await ResultSettings.getManagerApprovalTestIds(tenantId);
		return response.send({ testIds });
	} catch (err) {
		if ((err as any)?.code === 'INVALID_MANAGER_APPROVAL_POLICY')
			return response.status(503).send({ status: 'error', code: 'INVALID_MANAGER_APPROVAL_POLICY', message: 'Manager approval settings are invalid. Contact your administrator.' });
		return responseError(response, err);
	}
};

export const updateManagerApprovalTestIdsHandler = async (request: Request, response: Response) => {
	try {
		const actor = getAuthUser(request);
		const tenantId = Number(request.query.tenantId);
		if (!actor) return customError("Authentication required", 401, response);
		if (!Number.isSafeInteger(tenantId) || tenantId <= 0 || actor.tenantId !== tenantId)
			return customError("Organization scope does not match the session", 403, response);
		if (!roleAllowed(actor.role, ["manager", "admin"]))
			return customError(OperationsFailures.dontHavePermission, 403, response);
		const body = request.body;
		if (!body || typeof body !== "object" || Array.isArray(body) ||
			Object.keys(body).length !== 2 ||
			![body.testIds, body.expectedTestIds].every(ids => Array.isArray(ids) &&
				ids.every((id: unknown) => Number.isSafeInteger(id) && Number(id) > 0) && new Set(ids).size === ids.length))
			return customError("Provide testIds and expectedTestIds as arrays of unique positive integer test IDs", 400, response);
		const testIds = await ResultSettings.updateManagerApprovalTestIds(tenantId, body.testIds, body.expectedTestIds);
		if (testIds === null) return customError("One or more test IDs do not exist in this facility", 400, response);
		return response.send({ testIds });
	} catch (err: any) {
		if (err?.statusCode === 409) return response.status(409).send({ status: 'error', code: err.code, message: err.message });
		if (err?.code === 'INVALID_MANAGER_APPROVAL_POLICY')
			return response.status(503).send({ status: 'error', code: 'INVALID_MANAGER_APPROVAL_POLICY', message: 'Manager approval settings are invalid. Contact your administrator.' });
		return responseError(response, err);
	}
};



export const TableFiltering = async (request: Request<{ tablename: string }, {}, {}, TableFilteringType>, response: Response) => {
	try {
		const tablename = request.params;
		const { value, original = '', limit = 10, tenantId } = request.query

		if (!tablename.tablename || !value || value.trim().length <= 0 || isNaN(limit)) {
			return customError(OperationsFailures.invalidRequestParams, 404, response);
		}
		const columnName: string =
			original && original.trim().length > 0 && original.trim() != "undefined" ? original : '';
		const tenantIdP: number = parseInt(request.query.tenantId as string, 10);
		const result = await TiifuWorkingClass.filterDatabaseTable(tenantIdP,
			tablename.tablename, columnName, value, parseInt(limit.toString()));
		response.send(result)
	} catch (err) {
		if (typeof err === "object" && err !== null && "code" in err && err.code === OperationsFailures.ER_NO_SUCH_TABLE) {
			response.send({ status: false, message: OperationsFailures.ER_NO_SUCH_TABLE })
		} else {
			responseError(response);
		}
	}
}


export const columnFiltering = async (request: Request<{ column: string }>, response: Response) => {
	try {
		const tablename = request.params;
		const { tenantId } = request.query
		if (tablename.column && typeof tablename.column === "string" && tablename.column.trim().length > 0) {
			if (typeof tenantId !== "string" || !/^\d+$/.test(tenantId)) {
				return customError(OperationsFailures.invalidResquestQuery, 400, response);
			}
			const tenantIdP = parseInt(tenantId, 10);

			let columns = await TiifuWorkingClass.getTableColumns(tenantIdP, tablename.column);
			if (columns.length > 0) {
				columns = columns.map((item: { Field: string }) => ({
					value: item.Field,
					field: item.Field.replace(/[^\w\s]|_/g, ' ')
				}));
			}
			response.send(columns);
		} else {
			return customError(OperationsFailures.invalidRequestParams, 400, response);
		}
	} catch (err) {
		responseError(response);
	}
}


export const getCategoryColumns = async (request: Request<{}, {}, {}, {
	category: smsTemplatePlaceholdersOptions, tenantId: string
}>, response: Response) => {
	try {
		const { category, tenantId } = request.query;
		if (!category || category.trim().length <= 3) {
			return customError(OperationsFailures.invalidResquestQuery, 400, response);
		}
		const tableName = categoryColumnMapper[category]
		if (tableName) {
			const tenantIdP: number = parseInt(tenantId, 10);

			let columns = await TiifuWorkingClass.getTableColumns(tenantIdP, tableName);
			if (columns.length > 0) {
				columns = columns.map((item: any) => ({
					value: item.Field,
					field: item.Field.replace(/[^\w\s]|_/g, ' ')
				}));
			}
			response.send(columns);
		} else {
			return customError("Invalid category provided", 404, response);
		}
	} catch (err) {
		responseError(response);
	}
}


export const initializeBillingHandler = async (req: Request, res: Response) => {
	try {
		const tenantId = parseInt(req.query.tenantId as string, 10);
		const {
			entityId,
			entityType,
			isPackageUsed,
			packageid,
			patientId,
			referalCode,
			billingid,
			branchid,
			nhisMemberId,
			claimCheckCode,
			ispricingcheckout,
		} = req.query;

		const parsePatientId = parseInt(patientId as string, 10);
		const parseBillingId = billingid ? parseInt(billingid as string, 10) : undefined;
		const parseBranchId = branchid ? parseInt(branchid as string, 10) : undefined
		let validatedEntityType = entityType as EntityType;
		let parseEntityId = parseInt(entityId as string, 10);
		const parsePackageId = packageid ? parseInt(packageid as string, 10) : undefined
		const parseIsPackageUsed =
			typeof isPackageUsed === "string"
				? isPackageUsed === "true" || isPackageUsed === "1"
				: !!isPackageUsed;
		const billingSource = req.query.billingSource ? parseInt(req.query.billingSource as string, 10) : undefined;
		if (billingSource == 4 && (!nhisMemberId || !claimCheckCode)) {
			return res.status(400).json({ success: false, message: 'Missing NHIS membership ID or claims check code' });
		}
		const pricingcheckout = ispricingcheckout ? ispricingcheckout === "true" : false;
		let referalData = null;
		if (referalCode) {
			referalData = await CustomerBillingCheckout.getInstance(tenantId).getReferralByCode(referalCode as string);
			if (!referalData) {
				return res.status(400).json({ success: false, message: 'Invalid referal code' });
			}
			referalData.entity_id && (parseEntityId = parseInt(referalData.entity_id.toString(), 10));
			referalData.entity_type && (validatedEntityType = referalData.entity_type);
		}
		const parsed = {
			entityId: parseEntityId,
			entityType: validatedEntityType,
			patientId: parsePatientId,
			isPackageUsed: parseIsPackageUsed,
			billingid: parseBillingId,
			packageid: parsePackageId,
			includeServices: req.query.includeServices ? req.query.includeServices === "true" : false,
			branchid: parseBranchId,
			billingSource: billingSource,
			claimscheckcode: claimCheckCode ? String(claimCheckCode).trim() : undefined,
			nhismembershipid: nhisMemberId ? String(nhisMemberId).trim() : undefined,
			pricingcheckout,
			referalCode: referalCode ? referalCode as string : undefined
		};

		const billingInit = CustomerBillingInit.getInstance(tenantId);
		const result = await billingInit.init(parsed as any);
		if (typeof result === "object" && result.hasOwnProperty('testList')) {
			res.send(result);
		} else {
			res.status(200).send({
				status: false,
				message: result
			}
			)

		}
	} catch (err) {
		console.error(err);
		responseError(res, err);
	}
};

export const checkoutBillingHandler = async (req: Request, res: Response) => {
	try {
		const tenantId = parseInt(req.query.tenantId as string, 10);
		if (!tenantId) return res.status(400).json({ success: false, message: 'Missing tenantId' });

		const {
			patientId,
			billingid,
			cart,
			servicesList,
			paymentDetails,
			branchid,
			billingSource,
			referalCode,
			entityid,
			ispricingcheckout,
			entitytype,
			promoCode,
			isPromo,
			isPackageUsed,
			packageid,
			employeeid
		} = req.body;

		const result = await CustomerBillingCheckout.checkoutCustomerBilling({
			patientId,
			billingid,
			cart,
			servicesList,
			paymentDetails,
			branchid,
			billingSource,
			entitytype,
			ispricingcheckout,
			entityid,
			referalCode,
			promoCode,
			isPromo,
			isPackageUsed,
			packageid,
			employeeid,
			tenantId
		});
		if (result.success) {
			return res.status(200).json(result);
		} else {
			return res.status(400).json(result);
		}
	} catch (err) {
		console.error(err);
		responseError(res, err);
	}
};


export const removePendingNonPaidServicesHandler = async (req: Request, res: Response) => {
	try {
		const tenantId = parseInt(req.query.tenantId as string, 10);
		const { billingid, serviceid, employeeid } = req.body;
		const actor = getAuthUser(req);
		if (!actor || actor.tenantId !== tenantId) return res.status(403).json({ status: false, message: 'Billing access denied' });
		if (actor.branch == null) return res.status(403).json({ status: false, message: 'Use your assigned billing branch' });
		const result = await SubmitCustomerBilling.removePendingNonPaidServices({ tenantId, billingid, serviceid, employeeid: actor.employeeid, branchid: actor.branch });

		if (typeof result === 'string') return res.status(400).json({ success: false, message: result });
		if (typeof result === 'boolean') {
			const status = result;
			const statusCode = result ? 200 : 400;
			const message = result ? 'Service removed successfully' : 'Failed to remove service';
			return res.status(statusCode).json({ status, message, statusCode });
		}
		res.send({ status: false, message: 'An unexpected error occurred' });
	} catch (err) {
		responseError(res, err);
	}
}
export const submitBillingHandler = async (req: Request, res: Response) => {
	try {
		const tenantId = parseInt(req.query.tenantId as string, 10);
		const actor = getAuthUser(req);
		if (!actor || Number(actor.tenantId) !== tenantId) return res.status(403).json({ status: false, message: 'Billing access denied' });
		if (Number(req.body.branchid) !== Number(actor.branch)) return res.status(403).json({ status: false, message: 'Use your assigned billing branch' });
		const {
			amountPayable,
			cart,
			servicesProvided,
			billingSource,
			paid,
			status,
			isConditionsUnderstood,
			patientid,
			employeeid,
			isPackageUsed,
			hasNightAdjustment,
			samplingCenter,
			payments,
			isPromo,
			isPayAll,
			promoMethod,
			patientId,
			billingid,
			paymentDetails,
			focStaffId,
			focReason,
			allowFocOverride,
			branchid,
			result_delivery,
			referalCode,
			promoCode,
			clinicianId,
			organizationId,
			packageid,
			billeddate,
			servicesList,
			entitytype,
			entityId,
			additionalinformation,
			referringHistory,
			isAdjustment,
			writeOffOutstanding,
			adjustmentType,
			adjustmentReason,
			nhismembershipid,
			claimscheckcode
		} = req.body;

		if (billeddate && (billeddate > new Date())) {
			return customError(OperationsFailures.invalidRequestBodyType, 404, res)
		}

		const result = await new SubmitCustomerBilling({
			request_key: req.body.request_key,
			tenantId,
			amountPayable,
			cart,
			servicesProvided,
			billingSource,
			paid,
			status,
			additionalinformation,
			referringHistory,
			isAdjustment,
			adjustmentType,
			adjustmentReason,
			isConditionsUnderstood,
			patientId: patientid ?? patientId,
			employeeid: actor.employeeid,
			isPackageUsed,
			entitytype,
			writeOffOutstanding,
			hasNightAdjustment,
			samplingCenter,
			entityId: entityId ? parseInt(entityId.toString(), 10) : undefined,
			entityid: entityId ? parseInt(entityId.toString(), 10) : undefined,
			payments,
			isPromo,
			promoMethod,
			billingid,
			organizationId,
			clinicianId,
			paymentDetails,
			focStaffId,
			focReason,
			allowFocOverride,
			branchid,
			referalCode,
			isPayAll,
			promoCode,
			packageid,
			servicesList,
			nhismembershipid,
			billeddate,
			result_delivery,
			claimscheckcode
		}, tenantId).submit();
		res.send(result)
	} catch (err) {
		console.log(err)
		if (err instanceof DuplicateBillingServiceError) return responseError(res, err, 409);
		responseError(res, err);
	}
};


export const correctRefererErrorPostRegistrationHandler = async (req: Request, res: Response) => {
	try {
		const tenantId = parseInt(req.query.tenantId as string, 10);
		const { entity_type, entity_id, branchid, billingid, employeeId } = req.body;
		if (!entity_type || !employeeId || !billingid || !branchid) {
			return res.status(400).json({ success: false, message: 'Missing entity_type or entity_id or employeeId or billingid or branchid' });
		}

		if (entity_type !== 'walkin' && !entity_id) {
			return res.status(400).json({ success: false, message: 'Missing entity_id for non-walkin registration' });
		}

		const isvalid_entity_id = !isNaN(parseInt(entity_id.toString(), 10))

		if (entity_type === 'walkin') {
			const correction = await CustomerBillingCheckout.correctRefererErrorPostToGeneralRegistration(tenantId, billingid, branchid, parseInt(employeeId.toString(), 10));
			const { success, message } = correction;
			return res.status(success ? 200 : 400).json({ success, message });
		}

		if (!isvalid_entity_id) {
			return res.status(400).json({ success: false, message: 'Invalid entity_id' });
		}
		const pEmployeeId = parseInt(employeeId.toString(), 10);
		const result = await CustomerBillingCheckout.
			correctRefererErrorPostRegistration(tenantId, pEmployeeId, entity_type,
				parseInt(entity_id.toString(), 10), billingid, branchid);
		if (typeof result === 'string') {
			return res.status(400).json({ success: false, message: result });
		}

		res.send(result);
	} catch (err) {
		console.error(err);
		responseError(res, err);
	}
};
