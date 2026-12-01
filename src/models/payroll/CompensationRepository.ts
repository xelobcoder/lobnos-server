import {salaryTermsSchema} from './SalaryTemplateRepository';
import KnexConnection from '../../database/KnexConnections';
import { Knex } from 'knex';
import { z } from 'zod';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

export interface ICompensation {
     id?: number;
     salary_template_id?:number;
     salary_template_version?:number;
     employeeid: number;
     compensation_type: 'salary' | 'hourly' | 'commission' | 'hybrid';
     basic_salary?: number;
     salary_grade_id?: number;
     currency?: string;
     hourly_rate?: number;
     overtime_rate_multiplier?: number;
     commission_percentage?: number;
     commission_target?: number;
     payment_frequency: 'monthly' | 'bi-weekly' | 'weekly';
     payment_method: 'bank_transfer' | 'cash' | 'cheque' | 'mobile_money';
     bank_account_number?: string;
     bank_name?: string;
     bank_branch?: string;
     mobile_money_number?: string;
     mobile_money_network?: 'MTN' | 'Vodafone' | 'AirtelTigo';
     effective_from: string;
     effective_to?: string;
     is_active: boolean;
     created_by?: number;
     updated_by?: number;
}

// Zod validation schema
const compensationSchema = z.object({
     employeeid: z.number().positive('Employee ID must be a positive number'),
     compensation_type: z.enum(['salary', 'hourly', 'commission', 'hybrid']),
     basic_salary: z.preprocess((val) => val === null ? undefined : val, z.number().positive().optional()),
     salary_grade_id: z.preprocess((val) => val === null ? undefined : val, z.number().positive('Salary grade ID must be a positive number').optional()),
     currency: z.preprocess((val) => val === null ? undefined : val, z.string().max(3, 'Currency code cannot exceed 3 characters').optional()),
     hourly_rate: z.preprocess((val) => val === null ? undefined : val, z.number().positive().optional()),
     overtime_rate_multiplier: z.preprocess((val) => val === null ? undefined : val, z.number().min(1, 'Overtime rate multiplier must be at least 1').max(5, 'Overtime rate multiplier cannot exceed 5').optional()),
     commission_percentage: z.preprocess((val) => val === null ? undefined : val, z.number().min(0, 'Commission percentage cannot be negative').max(100, 'Commission percentage cannot exceed 100%').optional()),
     commission_target: z.preprocess((val) => val === null ? undefined : val, z.number().positive().optional()),
     payment_frequency: z.enum(['monthly', 'bi-weekly', 'weekly']),
     payment_method: z.enum(['bank_transfer', 'cash', 'cheque', 'mobile_money']),
     bank_account_number: z.preprocess((val) => val === null ? undefined : val, z.string().optional()),
     bank_name: z.preprocess((val) => val === null ? undefined : val, z.string().optional()),
     bank_branch: z.preprocess((val) => val === null ? undefined : val, z.string().optional()),
     mobile_money_number: z.preprocess((val) => val === null ? undefined : val, z.string().optional()),
     mobile_money_network: z.preprocess((val) => val === null ? undefined : val, z.enum(['MTN', 'Vodafone', 'AirtelTigo']).optional()),
     effective_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Effective from date must be in YYYY-MM-DD format'),
     effective_to: z.preprocess((val) => val === null ? undefined : val, z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Effective to date must be in YYYY-MM-DD format').optional()),
     is_active: z.boolean(),
     created_by: z.preprocess((val) => val === null ? undefined : val, z.number().positive('Created by must be a positive number').optional()),
     updated_by: z.preprocess((val) => val === null ? undefined : val, z.number().positive('Updated by must be a positive number').optional())
}).refine((data) => {
     if (['salary', 'hybrid'].includes(data.compensation_type)) {
          return data.basic_salary !== undefined && data.basic_salary > 0;
     }
     return true;
}, {
     message: 'Basic salary is required for salary/hybrid compensation',
     path: ['basic_salary']
}).refine((data) => {
     if (['hourly', 'hybrid'].includes(data.compensation_type)) {
          return data.hourly_rate !== undefined && data.hourly_rate > 0;
     }
     return true;
}, {
     message: 'Hourly rate is required for hourly/hybrid compensation',
     path: ['hourly_rate']
}).refine((data) => {
     if (['commission', 'hybrid'].includes(data.compensation_type)) {
          return data.commission_percentage !== undefined && data.commission_percentage >= 0 && data.commission_percentage <= 100;
     }
     return true;
}, {
     message: 'Commission percentage is required for commission/hybrid compensation',
     path: ['commission_percentage']
}).refine((data) => {
     if (data.payment_method === 'bank_transfer') {
          return data.bank_account_number && data.bank_account_number.trim() !== '' &&
               data.bank_name && data.bank_name.trim() !== '' &&
               data.bank_branch && data.bank_branch.trim() !== '';
     }
     return true;
}, {
     message: 'Bank details are required for bank transfer payment method',
     path: ['bank_account_number']
}).refine((data) => {
     if (data.payment_method === 'mobile_money') {
          return data.mobile_money_number && data.mobile_money_number.trim() !== '';
     }
     return true;
}, {
     message: 'Mobile money number is required for mobile money payment method',
     path: ['mobile_money_number']
}).refine((data) => {
     if (data.payment_method === 'mobile_money') return !!data.mobile_money_network;
     return true;
}, {
     message: 'Mobile money network is required for mobile money payment method',
     path: ['mobile_money_network']
}).refine((data) => {
     if (data.effective_to && data.effective_from) {
          const from = new Date(data.effective_from);
          const to = new Date(data.effective_to);
          return to > from;
     }
     return true;
}, {
     message: 'Effective to date must be after effective from date',
     path: ['effective_to']
});

function normalizeBankValue(value: string): string {
     return value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function normalizeMobileMoneyNumber(value: string): string {
     const parsed = parsePhoneNumberFromString(value, 'GH');
     return parsed?.isValid() ? parsed.number : value.replace(/\D/g, '');
}

function dateOnly(value: unknown): string {
     return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

function compensationDatesOverlap(first: ICompensation, second: ICompensation): boolean {
     const firstStart = dateOnly(first.effective_from);
     const secondStart = dateOnly(second.effective_from);
     const firstEnd = first.effective_to ? dateOnly(first.effective_to) : '9999-12-31';
     const secondEnd = second.effective_to ? dateOnly(second.effective_to) : '9999-12-31';
     return firstStart <= secondEnd && secondStart <= firstEnd;
}

function throwDuplicatePayoutDestination(paymentMethod: 'bank_transfer' | 'mobile_money'): never {
     const message = paymentMethod === 'mobile_money'
          ? 'This mobile money number is already assigned to another employee on this network.'
          : 'This bank account is already assigned to another employee at this bank.';
     throw Object.assign(new Error(message), { code: 'DUPLICATE_PAYOUT_DESTINATION', statusCode: 409 });
}

export class CompensationRepository {
     constructor(private tenantId: number,private suppliedDb?:Knex) { }

     private get connection(): Promise<Knex> {
          return this.suppliedDb?Promise.resolve(this.suppliedDb):KnexConnection(this.tenantId);
     }

     private async deactivateOtherActiveCompensations(
          db: Knex | Knex.Transaction,
          employeeid: number,
          excludeId?: number
     ): Promise<void> {
          const query = db('payroll_employee_compensation')
               .where({ employeeid, is_active: true });

          if (excludeId) {
               query.andWhereNot({ id: excludeId });
          }

          await query.update({ is_active: false, updated_at: db.fn.now() });
     }

     private async validateSalaryWithinGrade(compensation: Partial<ICompensation>, db?:Knex|Knex.Transaction, requireActive=false): Promise<void> {
          if (!compensation.salary_grade_id || compensation.basic_salary === undefined || compensation.basic_salary === null) {
               return;
          }

          const connection = db||await this.connection;
          const grade = await connection('payroll_salary_grades')
               .where({ id: compensation.salary_grade_id })
               .first();

          if (!grade) {
               throw new Error(`Salary grade ${compensation.salary_grade_id} not found`);
          }

          if(requireActive&&!Number(grade.is_active))throw new Error('Choose an active salary grade');
          if(requireActive&&grade.currency&&grade.currency!==compensation.currency)throw new Error('Compensation currency must match the salary level currency');
          const basicSalary = Number(compensation.basic_salary);
          const minSalary = grade.min_salary !== null && grade.min_salary !== undefined ? Number(grade.min_salary) : undefined;
          const maxSalary = grade.max_salary !== null && grade.max_salary !== undefined ? Number(grade.max_salary) : undefined;

          if (minSalary !== undefined && basicSalary < minSalary) {
               throw new Error(`Basic salary ${basicSalary} is below grade minimum ${minSalary}`);
          }

          if (maxSalary !== undefined && basicSalary > maxSalary) {
               throw new Error(`Basic salary ${basicSalary} is above grade maximum ${maxSalary}`);
          }
     }

     private async ensurePayoutDestinationAvailable(db: Knex | Knex.Transaction, compensation: ICompensation, excludeId?: number): Promise<void> {
          if (!compensation.is_active || !['bank_transfer', 'mobile_money'].includes(compensation.payment_method)) return;

          const query = db('payroll_employee_compensation')
               .where({ is_active: true })
               .whereNot('employeeid', compensation.employeeid)
               .select(
                    'id', 'employeeid', 'payment_method', 'bank_name', 'bank_account_number',
                    'mobile_money_number', 'mobile_money_network', 'effective_from', 'effective_to',
               )
               .forUpdate();
          if (excludeId !== undefined) query.whereNot('id', excludeId);

          const existingRecords = await query;
          for (const existing of existingRecords as ICompensation[]) {
               if (!compensationDatesOverlap(compensation, existing)) continue;
               if (compensation.payment_method === 'bank_transfer'
                    && existing.payment_method === 'bank_transfer'
                    && normalizeBankValue(existing.bank_name || '') === normalizeBankValue(compensation.bank_name || '')
                    && normalizeBankValue(existing.bank_account_number || '') === normalizeBankValue(compensation.bank_account_number || '')) {
                    throwDuplicatePayoutDestination('bank_transfer');
               }

               if (compensation.payment_method === 'mobile_money'
                    && existing.payment_method === 'mobile_money'
                    && (!existing.mobile_money_network || existing.mobile_money_network === compensation.mobile_money_network)
                    && normalizeMobileMoneyNumber(existing.mobile_money_number || '') === normalizeMobileMoneyNumber(compensation.mobile_money_number || '')) {
                    throwDuplicatePayoutDestination('mobile_money');
               }
          }
     }

     async create(compensation: ICompensation): Promise<number> {
          const connection = await this.connection;
          return connection.transaction(async (trx) => {
               if(!await trx('roles').where({employeeid:compensation.employeeid}).forUpdate().first())throw new Error('Employee not found');
               let defaults:any={},source:any={};
               if(compensation.salary_template_id!==undefined){
                    if(!Number.isSafeInteger(compensation.salary_template_id)||compensation.salary_template_id<=0)throw new Error('Invalid salary template');
                    const template=await trx('payroll_salary_templates').where({id:compensation.salary_template_id}).forUpdate().first();
                    if(!template||!Number(template.is_active))throw new Error('Select an active salary template');
                    if(Number(template.version)!==compensation.salary_template_version)throw new Error('Salary template changed. Select it again to review the latest terms.');
                    defaults=Object.fromEntries(Object.entries(salaryTermsSchema.parse(typeof template.terms==='string'?JSON.parse(template.terms):template.terms)).filter(([,value])=>value!=null));
                    source={salary_template_id:template.id,salary_template_version:template.version,salary_template_snapshot:JSON.stringify({id:template.id,name:template.name,version:template.version,terms:defaults})};
               }
               const overrides=Object.fromEntries(Object.entries(compensation).filter(([,value])=>value!==undefined&&value!==''));
               const data=compensationSchema.parse({...defaults,...overrides}) as ICompensation;
               await this.validateSalaryWithinGrade(data,trx,!!compensation.salary_template_id);
               await this.ensurePayoutDestinationAvailable(trx, data);
               if(data.is_active)await this.deactivateOtherActiveCompensations(trx,data.employeeid);
               const [id]=await trx('payroll_employee_compensation').insert({...data,...source});return id;
          });
     }

     async getById(id: number): Promise<ICompensation | undefined> {
          const connection = await this.connection;
          return connection('payroll_employee_compensation').where({ id }).first();
     }

     async getByEmployeeId(employeeid: number): Promise<ICompensation[]> {
          const connection = await this.connection;
          return connection('payroll_employee_compensation')
               .where({ employeeid })
               .orderBy('effective_from', 'desc');
     }

     async getForPayrollPeriod(employeeid:number,start:string,end:string):Promise<ICompensation|undefined>{
          const connection=await this.connection;
          // Do not silently pay an old rate over a newer term within this period.
          const change = await connection('payroll_employee_compensation').where({employeeid})
               .where('effective_from','>',start).where('effective_from','<=',end)
               .where(builder=>builder.where({is_active:true}).orWhereNotNull('effective_to')).first();
          if(change) return undefined;
          return connection('payroll_employee_compensation').where({employeeid})
               .where('effective_from','<=',start)
               .where(builder=>builder.where({is_active:true}).orWhereNotNull('effective_to'))
               .where(builder=>builder.whereNull('effective_to').orWhere('effective_to','>=',end))
               .orderBy('effective_from','desc').first();
     }

     async getActiveByEmployeeId(employeeid: number): Promise<ICompensation | undefined> {
          const connection = await this.connection;
          const today = new Date().toISOString().split('T')[0];

          return connection('payroll_employee_compensation')
               .where({ employeeid, is_active: true })
               .where('effective_from', '<=', today)
               .where((builder) => {
                    builder.whereNull('effective_to').orWhere('effective_to', '>=', today);
               })
               .orderBy('effective_from', 'desc')
               .first();
     }

     async update(id: number, compensation: Partial<ICompensation>): Promise<boolean> {
          if(Object.keys(compensation).some(key=>key.startsWith('salary_template_')))throw new Error('Compensation template provenance cannot be changed');
          if (!id || typeof id !== 'number' || id <= 0) {
               throw new Error('Valid compensation ID is required for update');
          }

          const connection = await this.connection;

          return connection.transaction(async (trx) => {
               const existing = await trx('payroll_employee_compensation').where({ id }).forUpdate().first();
               if (!existing) throw new Error('Compensation record not found');

               const completeCompensation = compensationSchema.parse({ ...existing, ...compensation }) as ICompensation;
               await this.validateSalaryWithinGrade(completeCompensation, trx);
               if (completeCompensation.is_active) {
                    await this.ensurePayoutDestinationAvailable(trx, completeCompensation, id);
                    await this.deactivateOtherActiveCompensations(trx, completeCompensation.employeeid, id);
               }

               const affectedRows = await trx('payroll_employee_compensation')
                    .where({ id })
                    .update({ ...compensation, updated_at: trx.fn.now() });

               return affectedRows > 0;
          });
     }

     async deactivate(id: number): Promise<boolean> {
          if (!id || typeof id !== 'number' || id <= 0) {
               throw new Error('Valid compensation ID is required');
          }

          const connection = await this.connection;
          const affectedRows = await connection('payroll_employee_compensation')
               .where({ id })
               .update({ is_active: false, updated_at: connection.fn.now() });
          return affectedRows > 0;
     }

     async getEmployeesByCompensationType(compensationType: string): Promise<ICompensation[]> {
          const validTypes = ['salary', 'hourly', 'commission', 'hybrid'];
          if (!compensationType || typeof compensationType !== 'string' || !validTypes.includes(compensationType)) {
               throw new Error('Valid compensation type is required. Must be one of: ' + validTypes.join(', '));
          }

          const connection = await this.connection;
          return connection('payroll_employee_compensation')
               .where({ compensation_type: compensationType, is_active: true });
     }

     async getAllActive(): Promise<ICompensation[]> {
          const connection = await this.connection;
          const today = new Date().toISOString().split('T')[0];

          return connection('payroll_employee_compensation')
               .leftJoin("roles", "payroll_employee_compensation.employeeid", "roles.employeeid")
               .select("payroll_employee_compensation.*", "roles.username as employee_name")
               .where({ is_active: true })
               .where('effective_from', '<=', today)
               .where((builder) => {
                    builder.whereNull('effective_to').orWhere('effective_to', '>=', today);
               })
               .orderBy('employeeid')

     }

     async getAll(status?: string, page: number = 1, count: number = 10): Promise<ICompensation[]> {
          const connection = await this.connection;

          let query = connection('payroll_employee_compensation')
               .orderBy('employeeid')
               .orderBy('created_at', 'desc')
               .limit(count)
               .offset((page - 1) * count);

          if (status === 'active') {
               const today = new Date().toISOString().split('T')[0];
               query = query.where({ is_active: true })
                    .where('effective_from', '<=', today)
                    .where((builder) => {
                         builder.whereNull('effective_to').orWhere('effective_to', '>=', today);
                    });
          } else if (status === 'inactive') {
               query = query.where({ is_active: false });
          }
          return query;
     }

     async getPayrollCandidates(start: string, end: string): Promise<Array<{employeeid:number}>> {
          const db = await this.connection;
          // Selection is not paginated: a payroll must not silently omit employees
          // after the ordinary compensation list's first ten records.
          return db('payroll_employee_compensation').distinct('employeeid')
               .where('effective_from','<=',end)
               .where(q=>q.where({is_active:true}).orWhereNotNull('effective_to'))
               .where(q=>q.whereNull('effective_to').orWhere('effective_to','>=',start));
     }

     async createWithHistory(
          employeeid: number,
          newCompensation: ICompensation,
          endDate: string
     ): Promise<number> {
          if (!employeeid || typeof employeeid !== 'number' || employeeid <= 0) {
               throw new Error('Valid employee ID is required');
          }

          if (!endDate || typeof endDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
               throw new Error('Valid end date is required in YYYY-MM-DD format');
          }

          // Validate new compensation data
          if(Object.keys(newCompensation).some(key=>key.startsWith('salary_template_')))throw new Error('Apply a salary template through the compensation creation form');
          compensationSchema.parse(newCompensation);
          await this.validateSalaryWithinGrade(newCompensation);

          if (newCompensation.employeeid !== employeeid) {
               throw new Error('Employee ID in payload must match route employee ID');
          }

          const connection = await this.connection;

          return connection.transaction(async (trx) => {
               // End current active compensation
               await trx('payroll_employee_compensation')
                    .where({ employeeid, is_active: true })
                    .update({ effective_to: endDate, is_active: false, updated_at: trx.fn.now() });

               if (newCompensation.is_active) {
                    await this.deactivateOtherActiveCompensations(trx, employeeid);
               }

               // Create new compensation record
               const [id] = await trx('payroll_employee_compensation').insert(newCompensation);
               return id;
          });
     }

     async getByIdWithGrade(id: number): Promise<any> {
          const connection = await this.connection;
          return connection('payroll_employee_compensation as c')
               .leftJoin('payroll_salary_grades as g', 'c.salary_grade_id', 'g.id')
               .select(
                    'c.*',
                    'g.grade_name',
                    'g.grade_level',
                    'g.role_name',
                    'g.min_salary as grade_min_salary',
                    'g.max_salary as grade_max_salary',
                    'g.description as grade_description',
                    'g.currency as grade_currency'
               )
               .where('c.id', id)
               .first();
     }

     async getActiveByEmployeeIdWithGrade(employeeid: number): Promise<any> {
          const connection = await this.connection;
          const today = new Date().toISOString().split('T')[0];

          return connection('payroll_employee_compensation as c')
               .leftJoin('payroll_salary_grades as g', 'c.salary_grade_id', 'g.id')
               .select(
                    'c.*',
                    'g.grade_name',
                    'g.grade_level',
                    'g.role_name',
                    'g.min_salary as grade_min_salary',
                    'g.max_salary as grade_max_salary',
                    'g.description as grade_description',
                    'g.currency as grade_currency'
               )
               .where('c.employeeid', employeeid)
               .where('c.is_active', true)
               .where('c.effective_from', '<=', today)
               .where((builder: any) => {
                    builder.whereNull('c.effective_to').orWhere('c.effective_to', '>=', today);
               })
               .orderBy('c.effective_from', 'desc')
               .first();
     }
}
