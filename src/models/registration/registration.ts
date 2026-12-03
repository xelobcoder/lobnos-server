import { findPatientDuplicates } from './PatientDuplicateService';
import { findPhoneOwners, getAdditionalPhoneContacts, PatientPhoneContactError, phoneContactsTable, savePatientPhoneContacts } from './PatientPhoneContacts';
import { getAuthUser } from '../../middleware/authority';
import { normalizeRegistrationPhone } from '../patients/dto/checkMobileNoDto.dto';
import { record } from "zod";
import { PrimeLimsTablenew_patients, PrimeLimsTablepatientemmergencycontactinformation, PrimeLimsTablepatientsaddress } from "../../interfaces/database";
import KnexConnection from "../../database/KnexConnections";
import { applyNewPatientAfterInsert } from "../../database/appLevelTriggers";
import { promisifyQuery, rowAffected } from "../../hooks/helper";
import logger from "../../hooks/logger";
import ApplicationSettings from "../application/appsettings/appset";
import { InAppNotificationService } from "../application/in-app-notifications/InAppNotificationService";
import { NotificationDispatcher } from "../application/notifications/services/NotificationDispatcher";
import { PrimeEventsSMSDataSource } from "../application/sms/events/PrimeEventsDataSource";
import { OperationsFailures } from "../operations/types";
import { ICreateNewPatient } from "../patients/interfaces";
import { q_filter_patient_using_billingid_query, q_filter_patients, q_patient_data, q_patient_info_pagination, q_patient_update_emmergency_information, q_patient_update_patient_addressing, q_totalpatientcountQuery } from "./queries";
import { addressInformation, NewRegistration, PatientRecords, registrationOutcome } from "./types";
import { Request, Response } from "express";
import { TiifuWorkingClass } from "../../database/TiifuWorkingClass";
import NewPatientsRepo from "../patients/respositories/newPatientsRepo.repo";
import { PATIENT_REGISTRATION_FAILURES } from "../patients/enums/Failures.Patient.enum";

class DuplicateRegistrationError extends Error {
	constructor(readonly matches: Awaited<ReturnType<typeof findPatientDuplicates>>) {
		super('Review the existing patient records before continuing.');
	}
}

export class PatientPrimaryContactInUseError extends Error {
	readonly code = 'PATIENT_PRIMARY_CONTACT_IN_USE';

	constructor() {
		super('Another patient owns this primary number. Choose their record, or select a relative as the contact owner if this is a shared number. You can also enter a different primary number and add this one as a backup.');
	}
}

async function assertPrimaryContactAvailable(trx: import('knex').Knex, number: string | number, patientId?: number) {
	const primary = trx('new_patients').where({ mobile_number: number, contactpointer: 'self' });
	const backup = trx('new_patients').where({ backup_phone: number, backup_relationship: 'self' });
	const additional = trx(phoneContactsTable).where({ phone: number, relationship: 'self' }).where('position', '>=', 2);
	if (patientId !== undefined) {
		primary.whereNot('patientid', patientId);
		backup.whereNot('patientid', patientId);
		additional.whereNot('patient_id', patientId);
	}
	if (await primary.first('patientid') || await backup.first('patientid') || await additional.first('patient_id')) throw new PatientPrimaryContactInUseError();
}

async function resolveLinkedContact(db: import('knex').Knex, data: Partial<ICreateNewPatient>, patientId?: number) {
	if (!data.backup_patient_id && (!data.backup_phone || !data.backup_relationship || data.backup_relationship === 'self')) return;
	const owners = db('new_patients').where({ contactpointer: 'self' });
	if (data.backup_patient_id) owners.where('patientid', data.backup_patient_id);
	else owners.where('mobile_number', data.backup_phone);
	if (patientId !== undefined) owners.whereNot('patientid', patientId);
	const matches = await owners.select('patientid', 'mobile_number', 'firstname', 'middlename', 'lastname').limit(2);
	if (!data.backup_patient_id && !matches.length) {
		if (!data.backup_contact_name?.trim()) throw new LinkedContactError();
		return;
	}
	if (matches.length !== 1) throw new LinkedContactError();
	const [parent] = matches;
	data.backup_patient_id = Number(parent.patientid);
	if (data.backup_patient_id === patientId || !parent?.mobile_number || !data.backup_relationship ||
		data.backup_relationship === 'self' || String(parent.mobile_number) === String(data.mobile_number ?? '')) {
		throw new LinkedContactError();
	}
	data.backup_phone = String(parent.mobile_number);
	data.backup_contact_name = [parent.firstname, parent.middlename, parent.lastname].filter(Boolean).join(' ');
}

export class LinkedContactError extends Error {
	constructor() {
		super('Select another patient who owns the secondary number and specify their relationship.');
	}
}

export default class Registration {
	private static normalizePhoneTo10(value: any): string | null {
		if (value === undefined || value === null) return null;
		const raw = String(value).trim();
		if (!raw) return null;
		const digits = raw.replace(/\D/g, "");
		if (!digits) return null;
		if (digits.length > 10) return digits.slice(-10);
		return digits;
	}

	private static serializeAuditRecord(record: any) {
		if (!record || typeof record !== "object") return record;
		const normalized = { ...record };
		Object.keys(normalized).forEach((key) => {
			const value = normalized[key];
			if (value instanceof Date) {
				normalized[key] = value.toISOString();
			}
		});
		return normalized;
	}

	private static buildPatientChangedFields(previousData: any, newData: any): Array<{ field: string; oldValue: any; newValue: any }> {
		const previous = Registration.serializeAuditRecord(previousData) || {};
		const current = Registration.serializeAuditRecord(newData) || {};
		const keys = new Set([...Object.keys(previous), ...Object.keys(current)]);
		const ignoredKeys = new Set(['date']);
		const changedFields: Array<{ field: string; oldValue: any; newValue: any }> = [];

		for (const key of keys) {
			if (ignoredKeys.has(key)) continue;
			const oldValue = previous[key] ?? null;
			const newValue = current[key] ?? null;
			if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) {
				changedFields.push({ field: key, oldValue, newValue });
			}
		}
		return changedFields;
	}

	static async createPatientAuditLog(tenantId: number, payload: {
		patientid: number;
		section: string;
		actionType: string;
		changedByEmployeeId?: number | null;
		previousData: any;
		newData: any;
	}) {
		const changedFields = Registration.buildPatientChangedFields(payload.previousData, payload.newData);
		if (changedFields.length === 0) return false;
		const conn = await KnexConnection(tenantId);
		const snapshot = payload.newData && typeof payload.newData === 'object' ? payload.newData : {};
		try {
			await conn('patient_audit_log').insert({
				auditid: conn.raw('UUID()'),
				patientid: snapshot.patientid ?? payload.patientid,
				fullpatientid: snapshot.fullpatientid,
				designation: snapshot.designation ?? null,
				firstname: snapshot.firstname,
				email: snapshot.email ?? null,
				dob: snapshot.dob ?? null,
				age: snapshot.age,
				gender: snapshot.gender ?? null,
				marital_status: snapshot.marital_status ?? null,
				mobile_number: snapshot.mobile_number ?? null,
				agetype: snapshot.agetype,
				occupation: snapshot.occupation ?? null,
				date: snapshot.date ?? conn.fn.now(),
				activation_status: snapshot.activation_status ?? 'FALSE',
				lastname: snapshot.lastname,
				middlename: snapshot.middlename ?? null,
				organization: snapshot.organization ?? null,
				contactpointer: snapshot.contactpointer ?? 'self',
				whatAppcontact: snapshot.whatAppcontact ?? null,
				registeredby: snapshot.registeredby,
				relativecontactname: snapshot.relativecontactname ?? null,
				relativecontactnumber: snapshot.relativecontactnumber ?? null,
				whatsapp_country_code: snapshot.whatsapp_country_code ?? null,
				mobile_country_code: snapshot.mobile_country_code ?? null,
				section: payload.section,
				action_type: payload.actionType,
				changed_by_employeeid: payload.changedByEmployeeId ?? null,
				changed_fields: JSON.stringify(changedFields),
				changed_at: conn.fn.now()
			});
		} catch {
			return false;
		}
		return true;
	}

	static async getPatientAuditHistory(tenantId: number, patientid: number) {
		const conn = await KnexConnection(tenantId);
		const hasAuditTable = await conn.schema.hasTable('patient_audit_log');
		if (!hasAuditTable) return [];
		const rows = await conn('patient_audit_log')
			.leftJoin('roles', 'patient_audit_log.changed_by_employeeid', 'roles.employeeid')
			.select(
				'patient_audit_log.*',
				'roles.username as changed_by_username',
				'roles.role as changed_by_role'
			)
			.where('patient_audit_log.patientid', patientid)
			.orderBy('patient_audit_log.changed_at', 'desc');

		return rows.map((row: any) => ({
			...row,
			changed_fields: (() => {
				if (row.changed_fields === undefined || row.changed_fields === null) return [];
				if (typeof row.changed_fields === 'string') {
					try {
						return JSON.parse(row.changed_fields);
					} catch {
						return [];
					}
				}
				return row.changed_fields;
			})()
		}));
	}

	private static getMissingRequiredPatientField(records: Partial<NewRegistration>): keyof Pick<NewRegistration, "firstname" | "lastname" | "gender" | "age" | "ageType"> | null {
		const requiredFields: Array<keyof Pick<NewRegistration, "firstname" | "lastname" | "gender" | "age" | "ageType">> = ["firstname", "lastname", "gender", "age", "ageType"];
		for (const field of requiredFields) {
			const value = records[field];
			if (value === undefined || value === null) return field;
			if (typeof value === "string" && value.trim() === "") return field;
		}

		return null;
	}

	static async getPatientID(tenantId: number, patientid: number): Promise<number | null | undefined> {
		if (typeof patientid !== "number") {
			throw new TypeError("number required as insertedId");
		}
		const information: PrimeLimsTablenew_patients | null = await new TiifuWorkingClass("new_patients").findOne(tenantId, "patientid", patientid);
		if (!information) return null;
		return information.patientid;

	}

	static patientsInformationBatch(tenantId: number, page: number, count: number): Promise<PrimeLimsTablenew_patients[]> {
		return promisifyQuery(tenantId, q_patient_info_pagination, [count, page]);
	}

	static async getTotalPatients(tenantId: number): Promise<number> {
		const totalPatients = await promisifyQuery(tenantId, q_totalpatientcountQuery);
		if (totalPatients.length > 0) {
			return totalPatients[0].total;
		}
		return 0;
	}



	static async getPatientDataUsingPatientId(tenantId: number, patientid: number): Promise<PrimeLimsTablenew_patients | string | null> {
		if (!patientid) return OperationsFailures.noArgumentsProvided;
		const patient = await new TiifuWorkingClass("new_patients").findOne(tenantId, "patientid", patientid);
		if (!patient || typeof patient === 'string') return patient;
		const db = await KnexConnection(tenantId);
		const [additional, primaryContact] = await Promise.all([
			getAdditionalPhoneContacts(db, patientid),
			patient.contactpointer === 'relative' && patient.relativecontactnumber
				? db(phoneContactsTable).where({ patient_id: patientid, position: 0, phone: patient.relativecontactnumber }).first('owner_patient_id')
				: null,
		]);
		return { ...patient, additional_phone_contacts: additional, primary_phone_owner_patient_id: primaryContact?.owner_patient_id ?? null } as PrimeLimsTablenew_patients;
	}

	checkEmailOrMobileExist(tenantId: number, email: string, mobile: number): boolean {
		throw new Error("Method not implemented.");
	}

	private static registeredPatientIdOnDatabaseTable(tenantId: number, generatedId: number): Promise<boolean | string> {
		throw new Error("Method not implemented.");
	}

	public static async checkPatientIdExist(tenantId: number, patientid: number): Promise<boolean> {
		let result = await promisifyQuery(tenantId, q_patient_data, [patientid]);
		return result.length > 0;
	}

	public async getPatientBasicData(tenantId: number, patientid: number): Promise<NewRegistration | null> {
		const rows = await promisifyQuery(tenantId, q_patient_data, [patientid]);
		return rows.length > 0 ? rows[0] : null;
	}

	public static async addPersonalInformation(tenantId: number, records: ICreateNewPatient, identity = records): Promise<{ patientid: number }> {
		try {
			const connection = await KnexConnection(tenantId);
			return await connection.transaction(async transaction => {
				// Serialize registrations in this tenant so a concurrent registration can see the first commit.
				await transaction('applicationsettings').where({ keyid: 1 }).forUpdate().first();
				const matches = await findPatientDuplicates(transaction, identity);
				if (matches.length) throw new DuplicateRegistrationError(matches);
				if (records.contact_pointer !== 'relative' && records.mobile_number) {
					await assertPrimaryContactAvailable(transaction, records.mobile_number);
				}
				await resolveLinkedContact(transaction, records);
				if (records.backup_phone && records.backup_relationship === 'self' && (await findPhoneOwners(transaction, records.backup_phone)).length) {
					throw new PatientPhoneContactError('Another patient owns the secondary number. Select their relationship.');
				}
				const patientRepo = new NewPatientsRepo(tenantId, transaction);
				const generatedId = await patientRepo.generatePatientFullUniqueId(tenantId);

				if (!generatedId) throw new Error(PATIENT_REGISTRATION_FAILURES.PATIENT_UNIQUE_ID_GENERATION_FAILED);

				const {
					designation,
					firstname,
					lastname,
					middlename,
					age,
					agetype,
					gender,
					relativecontactname,
					email,
					mobile_number,
					relativecontactnumber,
					mobile_country_code,
					whatsapp_country_code,
					marital_status,
					dob,
					occupation,
					organization,
					contact_pointer,
				} = records;


				const dateofBirth = dob ? new Date(dob).toISOString().split("T")[0] : null;


				const patientData = {
					firstname,
					lastname,
					middlename: middlename ?? null,
					email: email ?? null,
					age,
					agetype: agetype,
					dob: dateofBirth,
					marital_status,
					mobile_number: contact_pointer === "relative" || !String(mobile_number ?? '').trim() ? null : mobile_number,
					occupation: occupation ?? null,
					gender: gender ?? null,
					organization: organization ?? null,
					fullpatientid: generatedId,
					contactpointer: contact_pointer,
					contact_relationship: records.contact_relationship ?? null,
					backup_phone: records.backup_phone || null,
					backup_patient_id: records.backup_patient_id || null,
					backup_contact_name: records.backup_contact_name || null,
					backup_relationship: records.backup_relationship || null,
					designation: designation ?? null,
					registeredby: records.registeredby,
					relativecontactname: relativecontactname ?? null,
					relativecontactnumber: String(relativecontactnumber ?? '').trim() ? relativecontactnumber : null,
					whatsapp_country_code: whatsapp_country_code ?? null,
					mobile_country_code: mobile_country_code ?? null,
					whatAppcontact: records.whatAppcontact ?? null,
				}

				const sanitizedPatientData = new TiifuWorkingClass("new_patients").ignoredNullUndefinedProperties(patientData);


				const insertOutcome = await patientRepo.create(sanitizedPatientData);

				const patientid = Array.isArray(insertOutcome) ? insertOutcome[0] : insertOutcome;

				if (!patientid || typeof patientid !== "number") {
					throw new Error("Failed to create patient");
				}

				await applyNewPatientAfterInsert(tenantId, transaction, {
					patientid,
					firstname,
					lastname,
				});
				await savePatientPhoneContacts(transaction, patientid, records.additional_phone_contacts);

				return { patientid };
			});
		} catch (error) {
			if (error instanceof DuplicateRegistrationError || error instanceof PatientPrimaryContactInUseError || error instanceof LinkedContactError || error instanceof PatientPhoneContactError) throw error;
			throw new Error(`Error adding personal information: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	static async emmergencyInformation(tenantId: number, id: number, records: Partial<PrimeLimsTablepatientemmergencycontactinformation>) {
		const { emmergencyContactName, emmergencyContactNumber, relationship, address, occupation } = records;
		const values = [emmergencyContactName, emmergencyContactNumber, relationship, occupation, address, id];
		return rowAffected(await promisifyQuery(tenantId, q_patient_update_emmergency_information, values));
	}

	public async getCustomersRecords(tenantId: number, data: PatientRecords): Promise<NewRegistration | null | NewRegistration[]> {
		const { count = 10, mobile, page = 1, fullname, email, patientid, from, to, sortby = 'DESC' } = data;
		var query = q_filter_patients;
		if (patientid) {
			const is_valid_ptid: boolean = await Registration.checkPatientIdExist(tenantId, patientid);
			if (is_valid_ptid) {
				return await this.getPatientBasicData(tenantId, patientid);
			}
		}
		const values = [];
		let conditions = [];
		if (mobile) {
			const phone = normalizeRegistrationPhone(mobile);
			if (!phone || !/^\d{10,15}$/.test(phone)) return [];
			conditions.push(`(
				np.mobile_number = ? OR np.relativecontactnumber = ?
				OR (np.backup_patient_id IS NULL AND np.backup_phone = ?)
				OR EXISTS (SELECT 1 FROM new_patients owner
					WHERE owner.patientid = np.backup_patient_id AND owner.contactpointer = 'self' AND owner.mobile_number = ?)
				OR EXISTS (SELECT 1 FROM patient_phone_contacts contact
					WHERE contact.patient_id = np.patientid AND contact.position >= 2 AND contact.phone = ?)
			)`);
			values.push(phone, phone, phone, phone, phone);
		}
		if (fullname && fullname.length > 2) {
			conditions.push(`REPLACE(TRIM(CONCAT_WS(' ', np.firstname, NULLIF(np.middlename, ''), np.lastname)), '  ', ' ') LIKE ?`);
			values.push(`%${String(fullname).trim().replace(/\s+/g, ' ')}%`);
		}
		if (email && email.includes("@")) {
			conditions.push(` np.email = ?`);
			values.push(email);
		}
		if (from) {
			conditions.push(`np.date >= ?`);
			values.push(from);
		}
		if (to) {
			conditions.push(`np.date <= ?`);
			values.push(to);
		}
		if (conditions.length > 0) {
			query += ` WHERE ` + conditions.join(" AND ");
		}
		const offset = (page - 1) * count;
		values.push(parseInt(count.toString()));
		values.push(offset);
		query += sortby ? ` ORDER BY np.patientid ${sortby} LIMIT ? OFFSET ? ` : ` ORDER BY np.patientid DESC LIMIT ? OFFSET ? `;

		try {
			let result = await promisifyQuery(tenantId, query, values);
			return result;
		} catch (err) {
			return [];
		}
	}

	public async getCustomerSummary(tenantId: number): Promise<{
		totalRecords: number;
		duplicateRecords: number;
		uniquePatients: number;
		registeredToday: number;
	}> {
		const result: any = await promisifyQuery(tenantId, `
			SELECT
				COUNT(*) AS totalRecords,
				COUNT(DISTINCT identity_key) AS uniquePatients,
				COUNT(*) - COUNT(DISTINCT identity_key) AS duplicateRecords,
				SUM(CASE WHEN DATE(registered_date) = CURRENT_DATE THEN 1 ELSE 0 END) AS registeredToday
			FROM (
				SELECT
					patientid,
					date AS registered_date,
					CONCAT_WS('|',
						LOWER(TRIM(firstname)),
						LOWER(TRIM(COALESCE(middlename, ''))),
						LOWER(TRIM(lastname)),
						DATE_FORMAT(dob, '%Y-%m-%d'),
						COALESCE(NULLIF(TRIM(mobile_number), ''), LOWER(TRIM(COALESCE(email, ''))))
					) AS identity_key
				FROM new_patients
			) AS patient_records
		`, []);

		const summary = result?.[0] || {};
		return {
			totalRecords: Number(summary.totalRecords || 0),
			duplicateRecords: Number(summary.duplicateRecords || 0),
			uniquePatients: Number(summary.uniquePatients || 0),
			registeredToday: Number(summary.registeredToday || 0),
		};
	}

	addressingInformation(tenantId: number, paientid: number, records: addressInformation): Promise<boolean | void> {
		throw new Error("Method not implemented.");
	}

	static async UpdatePersonalInformation(tenantId: number, clientdata: Partial<ICreateNewPatient>, patientid: number): Promise<boolean | string> {
		const isPatientId = await this.checkPatientIdExist(tenantId, patientid);
		if (!isPatientId) return OperationsFailures.notFound;
		const previousData = await this.getPatientDataUsingPatientId(tenantId, patientid);
		const {
			designation,
			firstname,
			lastname,
			middlename,
			age,
			agetype,
			gender,
			email,
			mobile_number,
			contact_pointer = "self",
			marital_status,
			occupation,
			organization,
			dob,
			whatAppcontact,
			registeredby
		} = clientdata;

		await resolveLinkedContact(await KnexConnection(tenantId), clientdata, patientid);
		const changes = {
			firstname,
			designation,
			lastname,
			middlename,
			email,
			age,
			agetype,
			dob: dob === undefined ? undefined : dob ? dob.toString().split('T')[0] : null,
			marital_status,
			mobile_number,
			occupation,
			gender,
			organization,
			whatAppcontact,
			mobile_country_code: clientdata.mobile_country_code,
			whatsapp_country_code: clientdata.whatsapp_country_code,
			...(clientdata.contact_relationship ? {
				contactpointer: contact_pointer,
				contact_relationship: clientdata.contact_relationship,
				mobile_number: contact_pointer === 'relative' ? null : mobile_number,
				relativecontactname: contact_pointer === 'relative' ? clientdata.relativecontactname : null,
				relativecontactnumber: contact_pointer === 'relative' ? clientdata.relativecontactnumber : null,
				...(clientdata.backup_phone !== undefined ? {
					backup_phone: clientdata.backup_phone || null,
					backup_patient_id: clientdata.backup_patient_id || null,
					backup_contact_name: clientdata.backup_phone ? clientdata.backup_contact_name || null : null,
					backup_relationship: clientdata.backup_phone ? clientdata.backup_relationship || null : null,
				} : {}),
			} : {}),
		};
		const suppliedFields = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
		const additional = clientdata.additional_phone_contacts;
		const hasPersonalChanges = Object.keys(suppliedFields).length > 0;
		if (!hasPersonalChanges && !additional) return true;

		const db = await KnexConnection(tenantId);
		const updated = await db.transaction(async trx => {
			if (suppliedFields.mobile_number || suppliedFields.contactpointer === 'self' || additional || clientdata.backup_relationship === 'self') {
				// Use the same tenant lock as registration when assigning a primary number.
				await trx('applicationsettings').where({ keyid: 1 }).forUpdate().first();
				const current = await trx('new_patients').where({ patientid }).forUpdate().first('mobile_number', 'contactpointer', 'backup_phone', 'backup_relationship');
				if (!current) return false;
				const nextNumber = suppliedFields.mobile_number === undefined ? current.mobile_number : suppliedFields.mobile_number;
				const nextOwner = suppliedFields.contactpointer ?? current.contactpointer;
				if (nextOwner === 'self' && nextNumber && (current.contactpointer !== 'self' || String(nextNumber) !== String(current.mobile_number))) {
					await assertPrimaryContactAvailable(trx, nextNumber as string | number, patientid);
				}
				if (clientdata.backup_phone && clientdata.backup_relationship === 'self' &&
					(current.backup_phone !== clientdata.backup_phone || current.backup_relationship !== 'self') &&
					(await findPhoneOwners(trx, clientdata.backup_phone, patientid)).length) {
					throw new PatientPhoneContactError('Another patient owns the secondary number. Select their relationship.');
				}
			}
			const changed = hasPersonalChanges && await trx('new_patients').where({ patientid }).update(suppliedFields) > 0;
			await savePatientPhoneContacts(trx, patientid, additional);
			return changed || Boolean(additional);
		});
		if (updated) {
			const newData = await this.getPatientDataUsingPatientId(tenantId, patientid);
			await this.createPatientAuditLog(tenantId, {
				patientid,
				section: 'personal_information',
				actionType: 'UPDATE',
				changedByEmployeeId: registeredby ? parseInt(registeredby.toString()) : null,
				previousData,
				newData
			});
		}
		return updated;
	}

	public async getPatientInfoUsingBillingId(tenantId: number, billingid: number) {
		const result = await promisifyQuery(tenantId, q_filter_patient_using_billingid_query, [billingid]);
		return result;
	}

	public static async isBulkRegistration(tenantId: number) {
		try {
			const query = `SELECT bulkregistration FROM applicationsettings`;
			const result = await promisifyQuery(tenantId, query);
			if (result.length === 0) return false;
			const { bulkregistration } = result[0];
			return bulkregistration === 1;
		} catch (err: any) {
			throw new Error(err);
		}
	}

	static async addressingInformationStatic(tenantId: number, id: number, records: PrimeLimsTablepatientsaddress & { districtCode: string }) {
		try {
			const { area, region, gpsLocation, address, country, districtCode } = records;
			const values = [area, country, districtCode, region, gpsLocation, address, id];
			const result = rowAffected(await promisifyQuery(tenantId, q_patient_update_patient_addressing, values));
			return result;
		} catch (err: any) {
			throw new Error(err?.message || err);
		}
	}


	static async isClientSame(tenantId: number, clientdata: NewRegistration): Promise<boolean> {
		try {
			if (!clientdata || (typeof clientdata !== 'object')) {
				logger.error('isClientSame: Invalid clientdata');
				return false;
			}
			const { mobile, mobileownership, email } = clientdata;

			const verifyOwnerShip = (result: any[]): boolean => {
				if (result && result.length > 0) {
					return mobileownership !== 'relative';
				}
				return false;
			};

			if (mobile) {
				let mobileStr: string | undefined = undefined;
				if (typeof mobile === 'string') {
					mobileStr = String(mobile).trim();
				} else if (typeof mobile === 'number' && !isNaN(mobile)) {
					mobileStr = mobile.toString();
				}
				if (mobileStr && mobileStr.length > 0 && /^\d{9,15}$/.test(mobileStr)) {
					const result = await promisifyQuery(
						tenantId,
						`SELECT mobile_number AS mobile FROM new_patients WHERE mobile_number = ? AND contactpointer = 'self'`,
						[mobileStr]
					);
					return verifyOwnerShip(result);
				}
			}

			if (email && typeof email === 'string' && email.trim().length > 0 && email.includes("@")) {
				const result = await promisifyQuery(
					tenantId,
					`SELECT email FROM new_patients WHERE email = ?`,
					[email.trim()]
				);
				return verifyOwnerShip(result);
			}

			return false;
		} catch (err) {
			logger.error('isClientSame error:', err);
			return false;
		}
	}

	static async addNewPatient(tenantId: number, request: Request, response: Response): Promise<Response | void> {
		const data = request.body;
		const employeeId = getAuthUser(request)?.employeeid;
		if (!employeeId) {
			return response.status(400).send({
				status: "error",
				message: "employeeid is required to add a new patient",
			});
		}
		try {
			const duplicateIdentity = { ...data };
			const { patientid: insertId } = await this.addPersonalInformation(
				tenantId, { ...data, employeeid: employeeId, registeredby: employeeId }, duplicateIdentity
			);

			if (insertId) {
				response.status(200).send({
					status: "success",
					message: "New patient added successfully",
					patientid: insertId,
				});
				const patientName = [data.firstname, data.middlename, data.lastname].filter(Boolean).join(" ");
				InAppNotificationService.publish(tenantId, {
					eventCode: 'PATIENT_CREATED',
					module: 'registration',
					title: 'Patient registered',
					message: `${patientName || 'A patient'} was registered.`,
					referenceType: 'patient',
					referenceId: Number(insertId),
					actorEmployeeId: employeeId,
				}).catch((err) => logger.error('PATIENT_CREATED in-app notification failed', err));
				if (typeof data.email === "string" && data.email.trim()) {
					NotificationDispatcher.dispatchEmail(tenantId, 'PATIENT_CREATED', { patientId: Number(insertId) }, employeeId)
						.then((result) => {
							if (!result.success) logger.warn(`PATIENT_CREATED email not queued: ${result.reason}${result.error ? ` (${result.error})` : ''}`);
						})
						.catch((err) => logger.error('PATIENT_CREATED email notification failed', err));
				}
				void new PrimeEventsSMSDataSource(tenantId).patientRegistrationEvent(tenantId, Number(insertId), employeeId)
					.then((result) => {
						if (result?.status === false) logger.warn('PATIENT_REGISTRATION_SMS was not queued', { tenantId, patientId: Number(insertId) });
					})
					.catch((err) => logger.error('PATIENT_REGISTRATION_SMS queue failed', {
						tenantId, patientId: Number(insertId), code: err?.code || 'UNKNOWN',
					}));
			}
			else {
				response.status(400).send({
					status: "error",
					message: "Failed to add new patient. Please try again.",
				});
			}

		} catch (error: any) {
			if (error instanceof LinkedContactError || error instanceof PatientPhoneContactError) return response.status(400).json({ status: 'error', message: error.message });
			if (error instanceof PatientPrimaryContactInUseError) {
				return response.status(409).json({ status: 'error', code: error.code, message: error.message });
			}
			if (error instanceof DuplicateRegistrationError) {
				return response.status(409).json({ status: 'error', code: 'PATIENT_DUPLICATE_MATCH', message: error.message, matches: error.matches });
			}
			response.status(500).send({
				status: "error",
				message: error instanceof Error ? error.message : String(error),
				error: error.message || error,
			});
		}
	}


	static async AdvancedPatientFilter(tenantid: number, requestbody: Partial<NewRegistration> & { startDate?: string; endDate?: string }): Promise<PrimeLimsTablenew_patients[]> {
		try {
			const filters = requestbody;
			if (!filters || Object.keys(filters).length === 0) throw new Error("No filter criteria provided");

			const fieldMapping: Record<string, string> = {
				"patientid": "patientid",
				"firstname": "firstname",
				"fullname": "fullname",
				"lastname": "lastname",
				"middlename": "middlename",
				"fullpatientid": "fullpatientid",
				"email": "email",
				"mobile_number": "mobile_number",
				"gender": "gender",
				"maritalstatus": "marital_status",
				"patientOrganization": "organization",
				"occupation": "occupation"
			};



			const db = await KnexConnection(tenantid);
			let query = db("new_patients")
				.leftJoin("roles as rr", "new_patients.registeredby", "rr.employeeid")
				.select(
					"new_patients.patientid",
					"new_patients.fullpatientid",
					"new_patients.firstname",
					"new_patients.lastname",
					"new_patients.middlename",
					"new_patients.gender",
					"new_patients.age",
					"new_patients.mobile_number as contact",
					"new_patients.mobile_number",
					"new_patients.ageType",
					"new_patients.email",
					"new_patients.organization",
					"new_patients.registeredby",
					"rr.username as registeredbyusername",
					"new_patients.date",
					db.raw("TRIM(CONCAT_WS(' ', new_patients.firstname, NULLIF(new_patients.middlename, ''), new_patients.lastname)) as fullname")
				);


			for (const field in filters) {
				const dbColumn = fieldMapping[field];
				if (!dbColumn) continue;
				const value = (filters as Record<string, any>)[field];
				if (value === null || value === undefined || value === "") continue;

				if (dbColumn === "gender" || dbColumn === "marital_status") {
					query = query.andWhere(`new_patients.${dbColumn}`, value.toLowerCase());
				} else if (dbColumn === "fullname") {
					const term = String(value).trim().replace(/\s+/g, ' ');
					query = query.andWhere(
						db.raw(
							"REPLACE(TRIM(CONCAT_WS(' ', new_patients.firstname, NULLIF(new_patients.middlename, ''), new_patients.lastname)), '  ', ' ') LIKE ?",
							[`%${term}%`]
						)
					);
				} else if (dbColumn === "mobile_number") {

					let mobileStr = String(value).trim();
					let normalizedWith0: string;
					let normalizedWithout0: string;

					if (mobileStr.length === 10 && mobileStr.charAt(0) === "0") {
						normalizedWith0 = mobileStr;
						normalizedWithout0 = mobileStr.substring(1);
					} else if (mobileStr.length === 9) {
						normalizedWith0 = mobileStr.padStart(10, "0");
						normalizedWithout0 = mobileStr;
					} else {
						normalizedWith0 = mobileStr;
						normalizedWithout0 = mobileStr;
					}

					query = query.andWhere(q => {
						q.where(`new_patients.${dbColumn}`, "=", normalizedWith0)
							.orWhere(`new_patients.${dbColumn}`, "=", normalizedWithout0);
					});
				} else {
					query = query.andWhere(`new_patients.${dbColumn}`, "=", value);
				}
			}

			const { startDate, endDate } = filters;
			if (startDate) {
				query = query.andWhere(db.raw("DATE(new_patients.date) >= ?", [startDate]));
			}
			if (endDate) {
				query = query.andWhere(db.raw("DATE(new_patients.date) <= ?", [endDate]));
			}

			const patients = await query
				.orderBy("patientid", "desc")
				.limit(30)


			return patients;
		} catch (error: any) {
			throw error;
		}
	}
}
