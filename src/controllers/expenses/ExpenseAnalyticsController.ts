import { Request, Response } from 'express';
import { ExpenseAnalyticsQueries } from '../../models/Expenses/ExpenseAnalyticsQueries';
import { customError } from '../../hooks/helper';

const isIsoDate = (value: unknown): value is string => {
     if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
     const parsed = new Date(`${value}T00:00:00.000Z`);
     return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

export class ExpenseAnalyticsController {
     static async getDailyExpenseAnalytics(req: Request, res: Response) {
          try {
               const { tenantId, startDate, endDate } = req.query;

               if (!tenantId || !startDate || !endDate) {
                    return customError('tenantId, startDate, and endDate are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getDailyExpenseAnalytics(startDate as string, endDate as string, Number(req.query.branchid) || undefined);

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Daily expense analytics retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getDailyExpenseAnalytics:', error);
               customError('Failed to retrieve daily expense analytics', 500, res);
          }
     }

     static async getExpenseComparisonByPeriod(req: Request, res: Response) {
          try {
               const { tenantId, currentStart, currentEnd, previousStart, previousEnd, branchid } = req.query;

               if (!tenantId || !currentStart || !currentEnd || !previousStart || !previousEnd) {
                    return customError('All date parameters and tenantId are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getExpenseComparisonByPeriod(
                    currentStart as string,
                    currentEnd as string,
                    previousStart as string,
                    previousEnd as string,
                    branchid ? parseInt(branchid as string) : undefined
               );

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Expense comparison analytics retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getExpenseComparisonByPeriod:', error);
               customError('Failed to retrieve expense comparison analytics', 500, res);
          }
     }

     static async getExpenseTrendsByCategory(req: Request, res: Response) {
          try {
               const { tenantId, startDate, endDate } = req.query;

               if (!tenantId || !startDate || !endDate) {
                    return customError('tenantId, startDate, and endDate are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getExpenseTrendsByCategory(startDate as string, endDate as string);

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Expense trends by category retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getExpenseTrendsByCategory:', error);
               customError('Failed to retrieve expense trends by category', 500, res);
          }
     }

     static async getExpenseTrendsByEmployee(req: Request, res: Response) {
          try {
               const { tenantId, startDate, endDate, branchid } = req.query;

               if (!tenantId || !startDate || !endDate) {
                    return customError('tenantId, startDate, and endDate are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getExpenseTrendsByEmployee(startDate as string, endDate as string, branchid ? parseInt(branchid as string) : undefined);

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Expense trends by employee retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getExpenseTrendsByEmployee:', error);
               customError('Failed to retrieve expense trends by employee', 500, res);
          }
     }

     static async getExpenseTrendsByMerchant(req: Request, res: Response) {
          try {
               const { tenantId, startDate, endDate, branchid, search } = req.query;

               if (!startDate || !endDate) {
                    return customError('startDate and endDate are required', 400, res);
               }

               const requestedBranch = branchid === undefined ? undefined : Number(branchid);
               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), requestedBranch);
               const result = await analytics.getExpenseTrendsByMerchant(
                    startDate as string,
                    endDate as string,
                    requestedBranch,
                    typeof search === 'string' ? search : undefined
               );

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Expense trends by merchant retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getExpenseTrendsByMerchant:', error);
               customError('Failed to retrieve expense trends by merchant', 500, res);
          }
     }

     static async getHourlyExpenseAnalytics(req: Request, res: Response) {
          try {
               const { tenantId, date } = req.query;

               if (!tenantId || !date) {
                    return customError('tenantId and date are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getHourlyExpenseAnalytics(date as string);

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Hourly expense analytics retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getHourlyExpenseAnalytics:', error);
               customError('Failed to retrieve hourly expense analytics', 500, res);
          }
     }

     static async getMonthlyExpenseAnalytics(req: Request, res: Response) {
          try {
               const { tenantId, year } = req.query;

               if (!tenantId || !year) {
                    return customError('tenantId and year are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getMonthlyExpenseAnalytics(parseInt(year as string));

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Monthly expense analytics retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getMonthlyExpenseAnalytics:', error);
               customError('Failed to retrieve monthly expense analytics', 500, res);
          }
     }

     static async getWeeklyExpenseAnalytics(req: Request, res: Response) {
          try {
               const { tenantId, year } = req.query;

               if (!tenantId || !year) {
                    return customError('tenantId and year are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getWeeklyExpenseAnalytics(parseInt(year as string));

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Weekly expense analytics retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getWeeklyExpenseAnalytics:', error);
               customError('Failed to retrieve weekly expense analytics', 500, res);
          }
     }

     static async getQuarterlyExpenseAnalytics(req: Request, res: Response) {
          try {
               const { tenantId, year } = req.query;

               if (!tenantId || !year) {
                    return customError('tenantId and year are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getQuarterlyExpenseAnalytics(parseInt(year as string));

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Quarterly expense analytics retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getQuarterlyExpenseAnalytics:', error);
               customError('Failed to retrieve quarterly expense analytics', 500, res);
          }
     }

     static async getYearlyExpenseAnalytics(req: Request, res: Response) {
          try {
               const { tenantId, startYear, endYear } = req.query;

               if (!tenantId || !startYear || !endYear) {
                    return customError('tenantId, startYear, and endYear are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getYearlyExpenseAnalytics(
                    parseInt(startYear as string),
                    parseInt(endYear as string)
               );

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Yearly expense analytics retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getYearlyExpenseAnalytics:', error);
               customError('Failed to retrieve yearly expense analytics', 500, res);
          }
     }

     static async getExpenseAnalyticsByBranch(req: Request, res: Response) {
          try {
               const { tenantId, startDate, endDate } = req.query;

               if (!tenantId || !startDate || !endDate) {
                    return customError('tenantId, startDate, and endDate are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getExpenseAnalyticsByBranch(startDate as string, endDate as string);

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Expense analytics by branch retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getExpenseAnalyticsByBranch:', error);
               customError('Failed to retrieve expense analytics by branch', 500, res);
          }
     }

     static async getTopExpenseCategories(req: Request, res: Response) {
          try {
               const { tenantId, startDate, endDate, branchid, search } = req.query;

               if (!tenantId || !startDate || !endDate) {
                    return customError('tenantId, startDate, and endDate are required', 400, res);
               }
               if (search !== undefined && typeof search !== 'string') {
                    return customError('search must be a single string', 400, res);
               }
               const normalizedSearch = typeof search === 'string' ? search.trim() : undefined;
               if (normalizedSearch && normalizedSearch.length > 100) {
                    return customError('search must be 100 characters or fewer', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getTopExpenseCategories(
                    startDate as string,
                    endDate as string,
                    branchid ? parseInt(branchid as string) : undefined,
                    normalizedSearch
               );

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Top expense categories retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getTopExpenseCategories:', error);
               customError('Failed to retrieve top expense categories', 500, res);
          }
     }

     static async getExpenseCategoryItemComparison(req: Request, res: Response) {
          try {
               const { tenantId, currentStart, currentEnd, previousStart, previousEnd, branchid } = req.query;
               if (
                    typeof tenantId !== 'string' ||
                    !isIsoDate(currentStart) ||
                    !isIsoDate(currentEnd) ||
                    !isIsoDate(previousStart) ||
                    !isIsoDate(previousEnd)
               ) {
                    return customError('tenantId and valid current and previous period dates are required', 400, res);
               }

               const tenant = Number(tenantId);
               if (!Number.isSafeInteger(tenant) || tenant <= 0) {
                    return customError('A valid tenantId is required', 400, res);
               }
               if (currentStart > currentEnd || previousStart > previousEnd) {
                    return customError('Each period start date must be on or before its end date', 400, res);
               }

               const requestedBranch = branchid === undefined ? undefined : Number(branchid);
               if (requestedBranch !== undefined && (!Number.isSafeInteger(requestedBranch) || requestedBranch <= 0)) {
                    return customError('A valid branchid is required', 400, res);
               }
               const itemPage = req.query.itemPage === undefined ? 1 : Number(req.query.itemPage);
               if (!Number.isSafeInteger(itemPage) || itemPage < 1) {
                    return customError('A valid itemPage is required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(tenant, requestedBranch);
               const data = await analytics.getExpenseCategoryItemComparison(
                    currentStart,
                    currentEnd,
                    previousStart,
                    previousEnd,
                    requestedBranch,
                    itemPage
               );

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Expense category and item comparison retrieved successfully',
                    data,
               });
          } catch (error) {
               console.error('Error in getExpenseCategoryItemComparison:', error);
               customError('Failed to retrieve expense category and item comparison', 500, res);
          }
     }

     static async getExpensePaymentStatusAnalytics(req: Request, res: Response) {
          try {
               const { tenantId, startDate, endDate } = req.query;

               if (!tenantId || !startDate || !endDate) {
                    return customError('tenantId, startDate, and endDate are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getExpensePaymentStatusAnalytics(startDate as string, endDate as string);

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Expense payment status analytics retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getExpensePaymentStatusAnalytics:', error);
               customError('Failed to retrieve expense payment status analytics', 500, res);
          }
     }

     static async getRejectedExpenseAnalytics(req: Request, res: Response) {
          try {
               const { tenantId, startDate, endDate, branchid } = req.query;

               if (!tenantId || !startDate || !endDate) {
                    return customError('tenantId, startDate, and endDate are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getRejectedExpenseAnalytics(
                    startDate as string,
                    endDate as string,
                    branchid ? parseInt(branchid as string) : undefined
               );

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Rejected expense analytics retrieved successfully',
                    data: result[0][0]
               });
          } catch (error) {
               console.error('Error in getRejectedExpenseAnalytics:', error);
               customError('Failed to retrieve rejected expense analytics', 500, res);
          }
     }

     static async getRejectedExpenseAnalyticsByMonth(req: Request, res: Response) {
          try {
               const { tenantId, startDate, endDate, branchid } = req.query;

               if (!tenantId || !startDate || !endDate) {
                    return customError('tenantId, startDate, and endDate are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getRejectedExpenseAnalyticsByMonth(
                    startDate as string,
                    endDate as string,
                    branchid ? parseInt(branchid as string) : undefined
               );

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Monthly rejected expense analytics retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getRejectedExpenseAnalyticsByMonth:', error);
               customError('Failed to retrieve monthly rejected expense analytics', 500, res);
          }
     }

     static async getRejectedExpenseDetailsByMonth(req: Request, res: Response) {
          try {
               const { tenantId, year, month, branchid } = req.query;
               const yearNumber = Number(year);
               const monthNumber = Number(month);

               if (!tenantId || !year || !month || !Number.isInteger(yearNumber) ||
                    !Number.isInteger(monthNumber) || monthNumber < 1 || monthNumber > 12) {
                    return customError('tenantId, year, and month are required; month must be between 1 and 12', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getRejectedExpenseDetailsByMonth(
                    yearNumber,
                    monthNumber,
                    branchid ? parseInt(branchid as string) : undefined
               );

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Rejected expense details retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getRejectedExpenseDetailsByMonth:', error);
               customError('Failed to retrieve rejected expense details', 500, res);
          }
     }

     static async getBranchMonthlyExpenseAnalytics(req: Request, res: Response) {
          try {
               const { tenantId, startDate, endDate, branchid } = req.query;

               if (!tenantId || !startDate || !endDate) {
                    return customError('tenantId, startDate, endDate, and branchid are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getBranchMonthlyExpenseAnalytics(
                    startDate as string,
                    endDate as string,
                    parseInt(branchid as string)
               );

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Branch monthly expense analytics retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getBranchMonthlyExpenseAnalytics:', error);
               customError('Failed to retrieve branch monthly expense analytics', 500, res);
          }
     }

     static async getExpenseBuckets(req: Request, res: Response) {
          try {
               const { tenantId, startDate, endDate, branchid } = req.query;

               if (!tenantId || !startDate || !endDate) {
                    return customError('tenantId, startDate, and endDate are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getExpenseBuckets(startDate as string, endDate as string, branchid ? parseInt(branchid as string) : undefined);

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Expense buckets analytics retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getExpenseBuckets:', error);
               customError('Failed to retrieve expense buckets analytics', 500, res);
          }
     }

     static async getExpenseGrowthRateAnalytics(req: Request, res: Response) {
          try {
               const { tenantId, year, branchid } = req.query;

               if (!tenantId || !year) {
                    return customError('tenantId and year are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getExpenseGrowthRateAnalytics(parseInt(year as string), branchid ? parseInt(branchid as string) : undefined);

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Expense growth rate analytics retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getExpenseGrowthRateAnalytics:', error);
               customError('Failed to retrieve expense growth rate analytics', 500, res);
          }
     }

     static async getExpenseApprovalTimelineAnalytics(req: Request, res: Response) {
          try {
               const { tenantId, startDate, endDate, branchid } = req.query;

               if (!tenantId || !startDate || !endDate) {
                    return customError('tenantId, startDate, and endDate are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getExpenseApprovalTimelineAnalytics(startDate as string, endDate as string, branchid ? parseInt(branchid as string) : undefined);

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Expense approval timeline analytics retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.error('Error in getExpenseApprovalTimelineAnalytics:', error);
               customError('Failed to retrieve expense approval timeline analytics', 500, res);
          }
     }


     static async getRecurringExpenseAnalytics(req: Request, res: Response) {
          try {
               const { tenantId, startDate, endDate, branchid } = req.query;

               if (!startDate || !endDate) {
                    return customError('startDate and endDate are required', 400, res);
               }

               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), Number(req.query.branchid) || undefined);
               const result = await analytics.getExpenseBreakdownWithPayments(startDate as string, endDate as string, branchid ? parseInt(branchid as string) : undefined);

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Expense approval timeline analytics retrieved successfully',
                    data: result[0]
               });
          } catch (error) {
               console.log(error)
               customError("Failed to retreve expense records ", 500, res)
          }

     }

     static async getPaymentsByMerchant(req: Request, res: Response) {
          try {
               const { tenantId, page, count, startDate, endDate } = req.query;
               const { merchantId } = req.params;

               const merchant = Number(merchantId);
               const pageNumber = Number(page);
               const pageSize = Number(count);
               if (
                    !Number.isSafeInteger(merchant) || merchant <= 0 ||
                    !Number.isSafeInteger(pageNumber) || pageNumber <= 0 ||
                    !Number.isSafeInteger(pageSize) || pageSize <= 0 || pageSize > 100
               ) {
                    return customError('A valid merchantId, page, and count (1–100) are required', 400, res);
               }

               const requestedBranch = req.query.branchid === undefined ? undefined : Number(req.query.branchid);
               if (requestedBranch !== undefined && (!Number.isSafeInteger(requestedBranch) || requestedBranch <= 0)) {
                    return customError('A valid branchid is required', 400, res);
               }
               const analytics = new ExpenseAnalyticsQueries(parseInt(tenantId as string), requestedBranch);
               const result = await analytics.getPaymentsByMerchant(
                    merchant,
                    pageNumber,
                    pageSize,
                    requestedBranch,
                    typeof startDate === 'string' ? startDate : undefined,
                    typeof endDate === 'string' ? endDate : undefined
               );

               res.status(200).json({
                    status: 'success',
                    statusCode: 200,
                    message: 'Payments by merchant retrieved successfully',
                    data: result.data,
                    pagination: {
                         totalRecords: result.total,
                         page: result.page,
                         pageSize: result.pageSize,
                         totalPages: result.totalPages
                    }
               });
          } catch (error) {
               customError('Failed to retrieve payments by merchant', 500, res);
          }
     }
}