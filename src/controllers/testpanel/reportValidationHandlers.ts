import {Request,Response} from 'express';
import KnexConnection from '../../database/KnexConnections';
import {ensureParameterDefinitionSchema} from '../../models/TestCreation/parameterSchema';
import {ensureResultSafetySchema} from '../../models/results/ResultSafetySchema';
import {cleanReportValidationRules,saveReportValidationRules} from '../../models/TestCreation/reportValidation';
import {getAuthUser} from '../../middleware/authority';
import {ensureTestPanelConfigurationAuditSchema} from '../../models/TestCreation/TestPanelConfigurationAuditRepository';
import TestPanelConfigurationApprovalRepository from '../../models/TestCreation/TestPanelConfigurationApprovalRepository';
import {requiresTestPanelConfigurationApproval} from '../../middleware/testPanelAuthority';
async function context(req:Request){
 const id=Number(req.params.testid);if(!Number.isSafeInteger(id)||id<1)throw Object.assign(new Error('A valid test is required'),{statusCode:400});
 const db=await KnexConnection(Number(req.query.tenantId));await ensureParameterDefinitionSchema(db);await ensureResultSafetySchema(db);
 if(!await db('test_panels').where({id}).first())throw Object.assign(new Error('Test not found'),{statusCode:404});return {db,id};
}
export async function getReportValidation(req:Request,res:Response){try{
 const {db,id}=await context(req);const parameters=await db('testcreationrules').where({testid:id}).select('id','name','units','result_type','plan','linearity_enabled','linearity_lower','linearity_upper');
 const rules=await db('pls_delta_rules').where({testid:id}).orderBy('id','desc');
 return res.json({success:true,data:parameters.map(p=>{const rule=rules.find(r=>Number(r.fieldid)===Number(p.id));return {...p,fieldid:p.id,delta_enabled:rule?.active??false,max_absolute:rule?.max_absolute??null,max_percent:rule?.max_percent??null,window_hours:rule?.window_hours??720,action:rule?.action??'warn'};}),inheritedRules:await db('pls_delta_rules').where({active:true}).whereIn('testid',[0,id]).where({fieldid:0})});
}catch(e:any){return res.status(e.statusCode||500).json({success:false,message:e.statusCode?e.message:'Unable to load report validation rules'});}}
export async function putReportValidation(req:Request,res:Response){try{
 const {db,id}=await context(req);const rules=cleanReportValidationRules(req.body?.rules);
 const actor=getAuthUser(req);if(!actor)return res.status(401).json({success:false,message:'Authentication required'});
 if(requiresTestPanelConfigurationApproval(actor.role)){
  const proposalId=await new TestPanelConfigurationApprovalRepository(actor.tenantId).submit(id,'report_validation',rules,{employeeId:actor.employeeid,role:actor.role,branch:actor.branch});
  return res.status(202).json({success:true,pendingApproval:true,proposalId,message:'Report validation changes submitted for approval. Live settings remain unchanged until approved.'});
 }
 await ensureTestPanelConfigurationAuditSchema(db);
 await db.transaction(async trx=>{
  await trx('test_panels').where({id}).forUpdate().first();
  await saveReportValidationRules(trx,id,rules,actor.employeeid);
 });return res.json({success:true,message:'Report validation rules saved'});
}catch(e:any){return res.status(e.statusCode||500).json({success:false,message:e.statusCode?e.message:'Unable to save report validation rules'});}}
