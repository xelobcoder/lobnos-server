import { requireStrongPassword } from './PasswordPolicy';
import { randomUUID } from 'crypto';
import bcrypt from 'bcrypt';
import { normalizeRole, roleAllowed } from '../../middleware/roles';
import { AuthUser } from '../../middleware/authority';
import { staffAccessVersionMatches } from './StaffAccessSchema';
import {formatLoginUsername} from './TenantLoginDirectory';
import {revokePasswordSessions} from './passwordSessions';
import { assertCanManageStaffAccount } from './StaffAccountAuthority';

export const PHARMACY_STAFF_ROLES=['pharmacy_manager','pharmacy_accountant','pharmacy_cashier','pharmacy_storekeeper','pharmacy_dispensary_officer','pharmacist','pharmacy_doctor','pharmacy_nurse'];
export const STAFF_ROLES=['admin','manager','scientist','sonographer','head_of_laboratory','head_of_imaging','phelobotomist','customer service representative','cashier','accountant','storekeeper','marketer','doctor','medical_officer','consultant','nurse',...PHARMACY_STAFF_ROLES];
export const MANAGER_CREATABLE_STAFF_ROLES=STAFF_ROLES.filter(role=>!['admin','manager','pharmacy_manager'].includes(role));
const owner=(role:string)=>roleAllowed(role,['admin']);
const id=(value:any)=>{if(!Number.isSafeInteger(Number(value))||Number(value)<=0)throw Error('Select a valid employee or location');return Number(value);};
const text=(value:any,label:string,max=100)=>{if(typeof value!=='string'||!value.trim()||value.trim().length>max)throw Error('Enter a valid '+label);return value.trim();};
const validDate=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(new Date(`${value}T00:00:00.000Z`).getTime())&&new Date(`${value}T00:00:00.000Z`).toISOString().slice(0,10)===value;

export class StaffAccessService {
     constructor(private db:any,private actor:AuthUser) {}
     private manage(){if(!owner(this.actor.role)&&!roleAllowed(this.actor.role,['pharmacy_manager']))throw Error('Staff administration permission is required');}
     private async managerCreationEnabled(db=this.db,lock=false){
          let query=db('staff_access_settings').where({id:1});
          if(lock)query=query.forUpdate();
          const settings=await query.first();
          return Number(settings?.manager_create_enabled)===1;
     }
     private async managerEditingEnabled(db=this.db,lock=false){
          let query=db('staff_access_settings').where({id:1});
          if(lock)query=query.forUpdate();
          const settings=await query.first();
          return Number(settings?.manager_edit_enabled)===1;
     }
     private allowed(role:string,branch:number){
          this.manage();
          if(!STAFF_ROLES.includes(role))throw Error('Select a supported staff role');
          if(!owner(this.actor.role)&&(!PHARMACY_STAFF_ROLES.includes(role)||role==='pharmacy_manager'||branch!==Number(this.actor.branch)))throw Error('Pharmacy managers may assign operational pharmacy roles only in their own location');
     }
     private async allowCreate(role:string,branch:number,db=this.db){
          if(!STAFF_ROLES.includes(role))throw Error('Select a supported staff role');
          if(owner(this.actor.role))return;
          const actorRole=normalizeRole(this.actor.role);
          if(actorRole==='manager'){
               if(!await this.managerCreationEnabled(db,true))throw Error('Manager staff creation is disabled by an administrator');
               if(!MANAGER_CREATABLE_STAFF_ROLES.includes(role)||branch!==Number(this.actor.branch))throw Error('Managers may create operational staff accounts only in their own location');
               return;
          }
          if(actorRole==='pharmacymanager'&&PHARMACY_STAFF_ROLES.includes(role)&&role!=='pharmacy_manager'&&branch===Number(this.actor.branch))return;
          throw Error('Staff administration permission is required');
     }
     private async event(trx:any,employeeid:number,action:string,details:any){await trx('staff_access_events').insert({id:randomUUID(),employeeid,performed_by:this.actor.employeeid,action,details:JSON.stringify(details),created_at:new Date()});}
     private async assignments(trx:any,row:any){
          const rows=await trx('staff_role_access').where({employeeid:row.employeeid});
          if(rows.length)return rows;
          // Preserve the existing assignment when introducing multiple roles.
          return [{id:'default',employeeid:row.employeeid,role:row.role,branchid:row.branch,is_default:true}];
     }
     private async manageableEmployee(trx:any,row:any){
          const assignments=await this.assignments(trx,row);
          await assertCanManageStaffAccount(trx,this.actor.role,row.employeeid);
          if(owner(this.actor.role))return;
          if(assignments.some((a:any)=>Number(a.branchid)!==Number(this.actor.branch)||!PHARMACY_STAFF_ROLES.includes(a.role)||a.role==='pharmacy_manager'))throw Error('Only an administrator may change this employee’s assignments');
     }
     async assertProfileEditAllowed(trx:any,row:any){
          await assertCanManageStaffAccount(trx,this.actor.role,row.employeeid);
          if(owner(this.actor.role))return;
          if(normalizeRole(this.actor.role)!=='manager'||!await this.managerEditingEnabled(trx,true)){
               throw Object.assign(new Error('An administrator must delegate staff profile editing before you can change this account'),{statusCode:403});
          }
          const manageableRoles=new Set(MANAGER_CREATABLE_STAFF_ROLES.map(normalizeRole));
          const assignments=await this.assignments(trx,row);
          if(Number(row.branch)!==Number(this.actor.branch)
               ||!manageableRoles.has(normalizeRole(row.role))
               ||assignments.some((assignment:any)=>Number(assignment.branchid)!==Number(this.actor.branch)||!manageableRoles.has(normalizeRole(assignment.role)))){
               throw Object.assign(new Error('Managers may edit staff accounts at their own location only'),{statusCode:403});
          }
     }
     async mine(){
          const row=await this.db('roles').where({employeeid:this.actor.employeeid}).first();
          if(!row||Number(row.activation)!==1)throw Error('Staff account is not active');
          const branches=await this.db('branch').select('branchid','name');
          return {active:{role:row.role,branchid:row.branch},assignments:(await this.assignments(this.db,row)).map((a:any)=>({...a,branchName:branches.find((b:any)=>Number(b.branchid)===Number(a.branchid))?.name||`Location ${a.branchid}`}))};
     }
     async directory(){
          return this.db.transaction(async(trx:any)=>{
          const actorRole=normalizeRole(this.actor.role);
          const manager=actorRole==='manager';
          const pharmacyManager=actorRole==='pharmacymanager';
          const managerCreateEnabled=manager?await this.managerCreationEnabled(trx):false;
          const managerEditEnabled=manager?await this.managerEditingEnabled(trx):false;
          if(!owner(this.actor.role)&&!pharmacyManager&&!manager)throw Error('Staff administration permission is required');
          if(manager&&!managerCreateEnabled&&!managerEditEnabled)return {people:[],branches:[],roles:[],canCreateStaff:false,canEditStaff:false,managerCreateEnabled:false,managerEditEnabled:false};
          const q=trx('roles').select('employeeid','username','email','mobile','alternativeMobile','dob','firstname','middlename','lastname','staff_designation','role','branch','activation','login_username');
          const managerRoles=pharmacyManager?PHARMACY_STAFF_ROLES.filter(r=>r!=='pharmacy_manager'):MANAGER_CREATABLE_STAFF_ROLES;
          if(!owner(this.actor.role))q.where({branch:this.actor.branch}).whereIn('role',manager?managerRoles:PHARMACY_STAFF_ROLES);
          const people=await q;
          const assignments=people.length?await trx('staff_role_access').whereIn('employeeid',people.map((p:any)=>p.employeeid)):[];
          const branches=await trx('branch').select('branchid','name');
          const directory=people.map((p:any)=>({...p,assignments:assignments.filter((a:any)=>Number(a.employeeid)===Number(p.employeeid)).length?assignments.filter((a:any)=>Number(a.employeeid)===Number(p.employeeid)):[{id:'default',role:p.role,branchid:p.branch,is_default:true}]}));
          return {people:owner(this.actor.role)?directory:directory.filter((p:any)=>p.assignments.every((a:any)=>Number(a.branchid)===Number(this.actor.branch)&&(manager?managerRoles:PHARMACY_STAFF_ROLES).includes(a.role)&&(!pharmacyManager||a.role!=='pharmacy_manager'))),branches:owner(this.actor.role)?branches:branches.filter((b:any)=>Number(b.branchid)===Number(this.actor.branch)),roles:owner(this.actor.role)?STAFF_ROLES:manager?managerRoles:PHARMACY_STAFF_ROLES.filter(r=>r!=='pharmacy_manager'),canCreateStaff:owner(this.actor.role)||pharmacyManager||(manager&&managerCreateEnabled),canEditStaff:owner(this.actor.role)||(manager&&managerEditEnabled),managerCreateEnabled:owner(this.actor.role)?await this.managerCreationEnabled(trx):managerCreateEnabled,managerEditEnabled:owner(this.actor.role)?await this.managerEditingEnabled(trx):managerEditEnabled};
          });
     }
     async grant(employeeid:any,input:any){
          const target=id(employeeid),branch=id(input.branchid),role=text(input.role,'role');this.allowed(role,branch);
          return this.db.transaction(async(trx:any)=>{
               const row=await trx('roles').where({employeeid:target}).forUpdate().first();
               if (Number(row?.platform_support) === 1) throw Error('The platform manages this developer account');
               if(!row)throw Error('Employee not found');
               await this.manageableEmployee(trx,row);
               if(!owner(this.actor.role)&&(Number(row.branch)!==Number(this.actor.branch)||!PHARMACY_STAFF_ROLES.includes(row.role)||row.role==='pharmacy_manager'))throw Error('Only an administrator may change this employee’s assignments');
               if(!await trx('branch').where({branchid:branch}).first())throw Error('Location not found');
               const existing=await this.assignments(trx,row);
               if(existing[0]?.id==='default'){
                    await trx('staff_role_access').insert({...existing[0],branchid:row.branch??branch,id:randomUUID(),granted_by:this.actor.employeeid});
                    if(row.branch==null)await trx('roles').where({employeeid:target}).update({branch});
               }
               const old=await trx('staff_role_access').where({employeeid:target,role,branchid:branch}).first();
               if(!old){await trx('staff_role_access').insert({id:randomUUID(),employeeid:target,role,branchid:branch,is_default:false,granted_by:this.actor.employeeid});await this.event(trx,target,'role_granted',{role,branchid:branch});}
               return {assigned:true};
          });
     }
     async revoke(employeeid:any,assignmentId:string){
          this.manage();const target=id(employeeid);
          return this.db.transaction(async(trx:any)=>{
               const row=await trx('roles').where({employeeid:target}).forUpdate().first();
               if (Number(row?.platform_support) === 1) throw Error('The platform manages this developer account');
               const assignment=await trx('staff_role_access').where({id:assignmentId,employeeid:target}).first();
               if(!row||!assignment)throw Error('Assignment not found');
               await this.manageableEmployee(trx,row);
               this.allowed(assignment.role,Number(assignment.branchid));
               if(!owner(this.actor.role)&&(Number(row.branch)!==Number(this.actor.branch)||!PHARMACY_STAFF_ROLES.includes(row.role)||row.role==='pharmacy_manager'))throw Error('Only an administrator may change this employee’s assignments');
               if(row.role===assignment.role&&Number(row.branch)===Number(assignment.branchid))throw Error('This assignment is in use. Ask the employee to switch to another assigned role before removing it.');
               await trx('staff_role_access').where({id:assignmentId,employeeid:target}).del();
               await this.event(trx,target,'role_revoked',{role:assignment.role,branchid:assignment.branchid});return {removed:true};
          });
     }
     async activation(employeeid:any,input:any){
          this.manage();const target=id(employeeid);
          if(typeof input.active!=='boolean')throw Error('Choose whether this account is active');
          if(target===this.actor.employeeid)throw Error('You cannot deactivate or reactivate your own account');
          return this.db.transaction(async(trx:any)=>{
               const row=await trx('roles').where({employeeid:target}).forUpdate().first();
               if (Number(row?.platform_support) === 1) throw Error('The platform manages this developer account');
               if(!row)throw Error('Employee not found');
               await this.manageableEmployee(trx,row);
               if(!owner(this.actor.role)&&(Number(row.branch)!==Number(this.actor.branch)||!PHARMACY_STAFF_ROLES.includes(row.role)||row.role==='pharmacy_manager'))throw Error('Only an administrator may change this employee’s account');
               await trx('roles').where({employeeid:target}).update({activation:input.active?1:0,access_revision:Number(row.access_revision||0)+1});
               await revokePasswordSessions(trx,'staff',target);
               await this.event(trx,target,input.active?'staff_activated':'staff_deactivated',{});return {active:input.active};
          });
     }
     async switchRole(input:any,claims:any,beforeCommit?: (row:any)=>Promise<void>){
          const role=text(input.role,'role'),branch=id(input.branchid);
          return this.db.transaction(async(trx:any)=>{
               const row=await trx('roles').where({employeeid:this.actor.employeeid}).forUpdate().first();
               if(!row||Number(row.activation)!==1||!staffAccessVersionMatches(claims,row))throw Error('Your active role changed. Reload or sign in again.');
               const assigned=await this.assignments(trx,row);
               if(!assigned.some((a:any)=>a.role===role&&Number(a.branchid)===branch))throw Error('This role and location are not assigned to you');
               if(!await trx('branch').where({branchid:branch}).first())throw Error('Location no longer exists');
               if(row.role===role&&Number(row.branch)===branch){await beforeCommit?.(row);return row;}
               if(assigned[0]?.id==='default')throw Error('No additional roles have been assigned');
               const access_revision=Number(row.access_revision||0)+1;
               // Compatibility projection: every existing permission check sees exactly the active role.
               await trx('roles').where({employeeid:row.employeeid}).update({role,branch,access_revision});
               await this.event(trx,row.employeeid,'role_switched',{from:{role:row.role,branchid:row.branch},to:{role,branchid:branch},sessionId:claims.sid});
               await beforeCommit?.({...row,role,branch,access_revision});
               return {...row,role,branch,access_revision};
          });
     }
     async refreshRoleSession(claims:any,beforeCommit:(row:any)=>Promise<void>){
          if(Number(claims.employeeid)!==this.actor.employeeid||!claims.sid||claims.clientType==='device-manager')throw Error('Sign in again to restore your staff session');
          return this.db.transaction(async(trx:any)=>{
               const row=await trx('roles').where({employeeid:this.actor.employeeid}).forUpdate().first();
               if(!row||Number(row.activation)!==1)throw Error('Staff account is not active');
               const assigned=await this.assignments(trx,row);
               if(!assigned.some((a:any)=>a.role===row.role&&Number(a.branchid)===Number(row.branch)))throw Error('Your active role assignment needs administrator review');
               await beforeCommit(row);
               return row;
          });
     }
     async create(input:any,platformId:string){
          const role=text(input.role,'role'),branch=id(input.branchid);
          const designation=text(input.designation,'designation');
          const firstname=text(input.firstname,'first name');
          const middlename=typeof input.middlename==='string'?input.middlename.trim():'';
          const lastname=text(input.lastname,'last name');
          const username=text([designation,firstname,middlename,lastname].filter(Boolean).join(' '),'full name');
          const email=text(input.email,'email',200).toLowerCase(),mobile=text(input.mobile,'mobile number',10);
          const alternativeMobile=typeof input.altMobile==='string'?input.altMobile.trim():'';
          const dob=text(input.dob,'date of birth',10);
          if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw Error('Enter a valid email address');
          if(!/^\+?\d{7,10}$/.test(mobile))throw Error('Enter a mobile number of 7–10 digits');
          if(alternativeMobile&&!/^\d{10}$/.test(alternativeMobile))throw Error('Alternative contact must contain exactly 10 digits');
          if(!validDate(dob))throw Error('Enter a valid date of birth');
          if(input.password!==input.cpassword)throw Error('Passwords do not match');
          requireStrongPassword(input.password);
          if(!/^\d{4}$/.test(String(input.pin||'')))throw Error('Enter a four-digit financial PIN');
          const password=await bcrypt.hash(input.password,10),pin_hash=await bcrypt.hash(String(input.pin),10);
          return this.db.transaction(async(trx:any)=>{
               await this.allowCreate(role,branch,trx);
               if(!await trx('branch').where({branchid:branch}).first())throw Error('Location not found');
               if(await trx('roles').where({email}).first())throw Error('A staff account already uses this email. Assign another role to that account instead.');
               if(await trx('roles').where({mobile}).first())throw Error('This mobile number is already linked to a staff account. Assign another role to that account instead.');
               const [employeeid]=await trx('roles').insert({username,email,mobile,alternativeMobile:alternativeMobile||null,dob,firstname,middlename:middlename||null,lastname,staff_designation:designation,password,password_changed_on:new Date(),pin:null,pin_hash,role,branch,activation:1,emailAuthenticated:'false',access_revision:0});
               const login_username=formatLoginUsername(platformId,'staff',Number(employeeid));
               await trx('roles').where({employeeid}).update({login_username});
               await trx('staff_role_access').insert({id:randomUUID(),employeeid,role,branchid:branch,is_default:true,granted_by:this.actor.employeeid});
               await this.event(trx,employeeid,'staff_created',{role,branchid:branch});return {employeeid,username,email,loginUsername:login_username};
          });
     }
     async updateProfile(employeeid:any,input:any){
          const targetId=id(employeeid);
          const designation=text(input.designation,'designation');
          const firstname=text(input.firstname,'first name');
          const middlename=typeof input.middlename==='string'?input.middlename.trim():'';
          const lastname=text(input.lastname,'last name');
          const username=text([designation,firstname,middlename,lastname].filter(Boolean).join(' '),'full name');
          const email=text(input.email,'email',200).toLowerCase();
          const mobile=text(input.mobile,'mobile number',10);
          const alternativeMobile=typeof input.altMobile==='string'?input.altMobile.trim():'';
          const dob=typeof input.dob==='string'?input.dob.trim():'';
          if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw Error('Enter a valid email address');
          if(!/^\+?\d{7,10}$/.test(mobile))throw Error('Enter a mobile number of 7–10 digits');
          if(alternativeMobile&&!/^\d{10}$/.test(alternativeMobile))throw Error('Alternative contact must contain exactly 10 digits');
          if(dob&&!validDate(dob))throw Error('Enter a valid date of birth');
          const password=input.password===undefined?'':input.password;
          const cpassword=input.cpassword===undefined?'':input.cpassword;
          const pin=input.pin===undefined?'':input.pin;
          if(typeof password!=='string'||(password!==''&&password.trim()===''))throw Error('Enter a valid password');
          if(password)requireStrongPassword(password);
          if(password&&password!==cpassword)throw Error('Passwords do not match');
          if(typeof pin!=='string'||(pin!==''&&!/^\d{4}$/.test(pin)))throw Error('Enter a four-digit financial PIN');
          return this.db.transaction(async(trx:any)=>{
               const row=await trx('roles').where({employeeid:targetId}).forUpdate().first();
               if(!row)throw Object.assign(new Error('Employee not found'),{statusCode:404});
               await this.assertProfileEditAllowed(trx,row);
               const emailOwner=await trx('roles').where({email}).first();
               if(emailOwner&&Number(emailOwner.employeeid)!==targetId)throw Error('A staff account already uses this email');
               const mobileOwner=await trx('roles').where({mobile}).first();
               if(mobileOwner&&Number(mobileOwner.employeeid)!==targetId)throw Error('This mobile number is already linked to a staff account');
               const changes:any={username,email,mobile,alternativeMobile:alternativeMobile||null,dob:dob||null,firstname,middlename:middlename||null,lastname,staff_designation:designation,updated_on:new Date()};
               if(password)changes.password=await bcrypt.hash(password,10);
               if(password)changes.password_changed_on=new Date();
               if(pin){changes.pin=null;changes.pin_hash=await bcrypt.hash(pin,10);}
               await trx('roles').where({employeeid:targetId}).update(changes);
               if(password)await revokePasswordSessions(trx,'staff',targetId);
               await this.event(trx,targetId,'staff_profile_updated',{fields:['name','email','mobile'],passwordUpdated:!!password,pinUpdated:!!pin});
               return {updated:true,passwordUpdated:!!password,pinUpdated:!!pin};
          });
     }
     async updateManagerStaffSettings(input:any){
          if(!owner(this.actor.role))throw Object.assign(new Error('Only an administrator may change manager staff creation settings'),{statusCode:403});
          if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Choose a manager staff permission to update');
          const changes:any={};
          if(Object.prototype.hasOwnProperty.call(input,'managerCreateEnabled')){
               if(typeof input.managerCreateEnabled!=='boolean')throw Error('Choose whether managers may create staff accounts');
               changes.manager_create_enabled=input.managerCreateEnabled?1:0;
          }
          if(Object.prototype.hasOwnProperty.call(input,'managerEditEnabled')){
               if(typeof input.managerEditEnabled!=='boolean')throw Error('Choose whether managers may edit staff details');
               changes.manager_edit_enabled=input.managerEditEnabled?1:0;
          }
          if(!Object.keys(changes).length)throw Error('Choose a manager staff permission to update');
          return this.db.transaction(async(trx:any)=>{
               const current=await trx('staff_access_settings').where({id:1}).forUpdate().first();
               if(!current)throw Error('Staff access settings are unavailable');
               await trx('staff_access_settings').where({id:1}).update({...changes,updated_by:this.actor.employeeid,updated_at:new Date()});
               const managerCreateEnabled=changes.manager_create_enabled===undefined?Number(current.manager_create_enabled)===1:changes.manager_create_enabled===1;
               const managerEditEnabled=changes.manager_edit_enabled===undefined?Number(current.manager_edit_enabled)===1:changes.manager_edit_enabled===1;
               await this.event(trx,this.actor.employeeid,'manager_staff_settings_updated',{managerCreateEnabled,managerEditEnabled});
               return {managerCreateEnabled,managerEditEnabled};
          });
     }
     async updateManagerStaffCreation(enabled:any){return this.updateManagerStaffSettings({managerCreateEnabled:enabled});}
}
