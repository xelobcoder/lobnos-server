import { ResultPrintingTrackingController } from "./ResultPrintingTrackingController";


import express from "express"
import { requireLaboratoryWorkflowRole, requireResultDeliveryRole, requireResultEntryRole } from "../../middleware/laboratoryWorkflowAuthority";
import { requireTestPanelManagement } from "../../middleware/testPanelAuthority";
import {
       resultEntry,
       getPreviousResultEntryRecordsIfAny,
       getResultCommentsHandler,
       testCreationRuleUpdateHandler,
       resultEntryDrugsHandler,
       criticalValuesUnseenHandler,
       getResultPrintoutHandler,
       getResultPrintMultipleHandler,
       getTestCreationRule,
       completeFlowByPassHandler,
       completeFlowByPassMultipleHandler,
       CheckPaymentStatus,
       CheckMultiplePaymentStatus,
       setResultDeliveryPreference,
       getResultDeliveryPreference,
       recordResultDelivery,
       recordBulkResultDelivery,
       recordResultHandover,
       getResultDeliveryChain,
       getResultRecordUndelivered,
       startManualParameterRerun,
       stageManualParameterRerunValues,
       getManualParameterRerun,
       confirmManualParameterRerun
} from "./resultHandlers"
import { handlerTestTotalCasesCount, handlergetTestTotalCasesMonthDaily, handlergetTestTotalCasesByHourForSpecificDay, handlergetTestMonthlyCountForYear, handlergetAllTestYearlyAnalysis, handlergetAllTestDateRangeAnalysis, handlergetScientistResultAnalytics, handlergetTestResultValuesForMonth, getFieldResultValuesAcrossMonthOverYear, getResultValueAnalyticsHandler } from './resultanalysis'
import { isAuthorizedRoleAdmin } from "../../middleware/validateTenancy";
import { billingIdChecker } from "../../middleware/redis/handlerAscensionBillingCheck";
import {
       createLoggingCriticalValueAlert,
       updateLoggingCriticalValueAlert,
       deleteLoggingCriticalValueAlert,
       getCriticalDetails,
       getPaginatedLoggingCriticalValueAlerts,
       getAllLoggingCriticalValueAlerts,
       markLoggingCriticalValueAlertAsSeen
} from './loggingCriticalValueAlertHandlers';
import { handleOverLoad } from "../../hooks/helper";
import { TestResultsAuditLogsController } from "./testResultsAuditLogsController";
import { getTestTrendsHandler } from "../creator/testTrendsHandler";
import { AnalyzerResultTransmissionController } from "./AnalyzerResultTransmissionController";

const router = express.Router();

// router.get(`/api/v1/result/patientrend/single`, getPatientTestTrend);
router.post("/api/v1/result/entry/customtest", requireResultEntryRole, resultEntry);
router.post("/api/v1/result/manual-rerun", requireResultEntryRole, startManualParameterRerun);
router.post("/api/v1/result/manual-rerun/manual-values", requireResultEntryRole, stageManualParameterRerunValues);
router.post("/api/v1/result/manual-rerun/confirm", requireResultEntryRole, confirmManualParameterRerun);
router.get("/api/v1/result/manual-rerun/:ascensionid", requireLaboratoryWorkflowRole, getManualParameterRerun);
router.get("/api/v1/testpanel/list/customtestrule/previous", handleOverLoad(getPreviousResultEntryRecordsIfAny));
router.get("/api/v1/testpanel/list/customtestrule/previous/comments", getResultCommentsHandler);
router.get("/api/v1/result/entry/customtest/drugs", resultEntryDrugsHandler)
router.get('/api/v1/test/creation-rules/only/:testid', handleOverLoad(getTestCreationRule));






// result analysis

router.get("/api/v1/result/analysis/test", handlerTestTotalCasesCount)
router.get("/api/v1/result/analysis/test/month", handlergetTestTotalCasesMonthDaily)
router.get("/api/v1/result/analysis/test/day/hourly", handlergetTestTotalCasesByHourForSpecificDay)
router.get("/api/v1/result/analysis/test/getTestMonthlyCount", handlergetTestMonthlyCountForYear)
router.get("/api/v1/result/analysis/test/alltest/yearlycount", handlergetAllTestYearlyAnalysis)
router.get("/api/v1/result/analysis/test/alltest/daterange", handlergetAllTestDateRangeAnalysis)
router.get("/api/v1/result/analysis/test/scientists", isAuthorizedRoleAdmin, handlergetScientistResultAnalytics)
router.get("/api/v1/result/analysis/test/resultvalues", handleOverLoad(handlergetTestResultValuesForMonth))
router.get("/api/v1/result/analysis/test/resultvalues/resultfields", getFieldResultValuesAcrossMonthOverYear)
router.get("/api/v1/result/analysis/test/field/aggregates", handleOverLoad(getResultValueAnalyticsHandler))







// test modifications, creation rule
router.put("/api/v1/testpanel/list/customtestrule", requireTestPanelManagement, handleOverLoad(testCreationRuleUpdateHandler));
router.get("/api/v1/result/criticalvalues/unseen", criticalValuesUnseenHandler)



// Result Printout 
router.get("/api/v1/result/printout/ascension/getResult", CheckPaymentStatus, handleOverLoad(getResultPrintoutHandler))
router.get("/api/v1/result/printout/ascension/multiple/getResult", CheckMultiplePaymentStatus, handleOverLoad(getResultPrintMultipleHandler))

router.post('/api/v1/result/delivery/preference', handleOverLoad(setResultDeliveryPreference));
router.get('/api/v1/result/delivery/preference/:billingid', handleOverLoad(getResultDeliveryPreference));
router.post('/api/v1/result/delivery/record', requireResultDeliveryRole, handleOverLoad(recordResultDelivery));
router.post('/api/v1/result/delivery/record/bulk', requireResultDeliveryRole, handleOverLoad(recordBulkResultDelivery));
router.post('/api/v1/result/delivery/handover', requireResultDeliveryRole, handleOverLoad(recordResultHandover));
router.get('/api/v1/result/delivery/record/result/undelivered', requireResultDeliveryRole, handleOverLoad(getResultRecordUndelivered));
router.get('/api/v1/result/delivery/chain/:billingid', requireResultDeliveryRole, handleOverLoad(getResultDeliveryChain));



router.get("/api/v1/result/criticalvalues/logging/paginated", handleOverLoad(getPaginatedLoggingCriticalValueAlerts))
router.put("/api/v1/result/criticalvalues/logging/:id/markasseen", handleOverLoad(markLoggingCriticalValueAlertAsSeen))
router.get("/api/v1/result/criticalvalues/logging/:crKeyId", handleOverLoad(getCriticalDetails))

export default router;

router.post('/api/v1/result/criticalvalues/logging', createLoggingCriticalValueAlert);
router.get('/api/v1/result/criticalvalues/logging', getAllLoggingCriticalValueAlerts);
router.put('/api/v1/result/criticalvalues/logging/:id', updateLoggingCriticalValueAlert);
router.delete('/api/v1/result/criticalvalues/logging/:id', deleteLoggingCriticalValueAlert);


router.post('/api/v1/result/auditlogs', TestResultsAuditLogsController.create);
router.get('/api/v1/result/auditlogs/paginated', TestResultsAuditLogsController.listPaginated);
router.get('/api/v1/result/auditlogs/:id', handleOverLoad(TestResultsAuditLogsController.getById));
router.get('/api/v1/result/auditlogs', TestResultsAuditLogsController.listAll);
router.delete('/api/v1/result/auditlogs/:id', TestResultsAuditLogsController.delete);
router.get('/api/v1/result/analyzer-transmissions', requireLaboratoryWorkflowRole, AnalyzerResultTransmissionController.listPaginated);


router.post('/api/v1/result/printingtracking', ResultPrintingTrackingController.create);
router.get('/api/v1/result/printingtracking/ascension/:ascensionid', ResultPrintingTrackingController.getByAscensionId);
router.get('/api/v1/result/printingtracking', ResultPrintingTrackingController.listAll);
router.delete('/api/v1/result/printingtracking/:id', ResultPrintingTrackingController.delete);


router.get("/api/v1/result/trends", handleOverLoad(getTestTrendsHandler));


// BYPASS COMPLETE FLOW FOR ASCENSION WHEN BILLING IS SUBMITTED
router.post('/api/v1/operations/ascension/bypass/mutiple/completeflow/bypass-multiple', requireLaboratoryWorkflowRole, handleOverLoad(completeFlowByPassMultipleHandler));
router.post('/api/v1/operations/ascension/completeflow/bypass', requireLaboratoryWorkflowRole, handleOverLoad(completeFlowByPassHandler));
