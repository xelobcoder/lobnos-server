import KnexConnection from '../../database/KnexConnections';

export class ExpenseAnalyticsQueries {
  constructor(private tenantId: number, private branchid?: number) { }

  private async scopedConnection() {
    const connection = await KnexConnection(this.tenantId);
    if (this.branchid === undefined) return connection;
    if (!Number.isSafeInteger(this.branchid) || this.branchid <= 0) throw new Error('Invalid expense report branch');
    const branch = this.branchid;
    return { raw: (sql: string, bindings: any[]) => connection.raw(
      sql.replace(/FROM expensesrecord( er)?(?=\s)/g, (_match, alias) =>
        'FROM (SELECT * FROM expensesrecord WHERE branchid = ' + branch + ') AS ' + (alias ? 'er' : 'expensesrecord')),
      bindings) };
  }

  async getDailyExpenseAnalytics(startDate: string, endDate: string, branchid?: number) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        DATE(ep.payment_date) AS expense_date,
        COALESCE(SUM(ep.amount), 0) AS expenses_paid,
        COUNT(DISTINCT er.id) AS expense_count,
        COALESCE(AVG(ep.amount), 0) AS avg_expense_amount,
        COUNT(DISTINCT er.employeeid) AS unique_employees,
        COUNT(DISTINCT er.merchant) AS unique_merchants
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      WHERE ep.status = 'Paid' AND ep.is_reversed = 0 AND DATE(ep.payment_date) BETWEEN ? AND ?
      ${branchid ? 'AND er.branchid = ?' : ''}
      GROUP BY DATE(ep.payment_date)
      ORDER BY expense_date DESC
    `, branchid ? [startDate, endDate, branchid] : [startDate, endDate]);
  }

  async getExpenseComparisonByPeriod(currentStart: string, currentEnd: string, previousStart: string, previousEnd: string, branchid?: number) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        'current' AS period,
       COALESCE(SUM(ep.amount), 0) AS expenses_paid,
        COUNT(DISTINCT er.id) AS expense_count,
        COALESCE(AVG(ep.amount), 0) AS avg_expense_amount
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      WHERE ep.status = 'Paid' AND ep.is_reversed = 0
        AND DATE(ep.payment_date) BETWEEN ? AND ?
        ${branchid ? 'AND er.branchid = ?' : ''}

      UNION ALL

      SELECT
        'previous' AS period,
        COALESCE(SUM(ep.amount), 0) AS expenses_paid,
        COUNT(DISTINCT er.id) AS expense_count,
        COALESCE(AVG(ep.amount), 0) AS avg_expense_amount
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      WHERE ep.status = 'Paid' AND ep.is_reversed = 0
        AND DATE(ep.payment_date) BETWEEN ? AND ?
        ${branchid ? 'AND er.branchid = ?' : ''}
    `, branchid ? [currentStart, currentEnd, branchid, previousStart, previousEnd, branchid] : [currentStart, currentEnd, previousStart, previousEnd]);
  }

  async getExpenseTrendsByCategory(startDate: string, endDate: string) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        ec.category AS category_name,
        COALESCE(SUM(ep.amount), 0) AS expenses_paid,
        COUNT(DISTINCT er.id) AS expense_count
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      LEFT JOIN dboexpensecategory ec ON er.category = ec.id
      WHERE ep.status = 'Paid' AND ep.is_reversed = 0
        AND DATE(ep.payment_date) BETWEEN ? AND ?
      GROUP BY er.category, ec.category
      ORDER BY expenses_paid DESC
    `, [startDate, endDate]);
  }

  async getExpenseTrendsByEmployee(startDate: string, endDate: string, branchid?: number) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        r.username AS employee_name,
        COALESCE(SUM(ep.amount), 0) AS expenses_paid,
        COUNT(DISTINCT er.id) AS expense_count
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      LEFT JOIN roles r ON er.employeeid = r.employeeid
      WHERE ep.status = 'Paid' AND ep.is_reversed = 0
        AND DATE(ep.payment_date) BETWEEN ? AND ?
        ${branchid ? 'AND er.branchid = ?' : ''}
      GROUP BY r.username
      ORDER BY expenses_paid DESC
    `, branchid ? [startDate, endDate, branchid] : [startDate, endDate]);
  }

  async getExpenseTrendsByMerchant(startDate: string, endDate: string, branchid?: number, search?: string) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        COALESCE(em.name, 'Unassigned') AS merchant_name,
        DATE(ep.payment_date) AS expense_date,
        COALESCE(em.id, 0) AS merchant_id,
        COALESCE(SUM(ep.amount), 0) AS expenses_paid,
        COUNT(DISTINCT ep.id) AS expense_count
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      LEFT JOIN expense_merchants em ON er.merchant = em.id
      WHERE ep.status = 'Paid' AND ep.is_reversed = 0
        AND DATE(ep.payment_date) BETWEEN ? AND ?
        ${branchid ? 'AND er.branchid = ?' : ''}
        ${search?.trim() ? "AND LOWER(COALESCE(em.name, 'Unassigned')) LIKE ?" : ''}
      GROUP BY em.id, em.name
      ORDER BY expense_date DESC, expenses_paid DESC
    `, [
      startDate,
      endDate,
      ...(branchid ? [branchid] : []),
      ...(search?.trim() ? [`%${search.trim().toLowerCase()}%`] : [])
    ]);
  }

  async getHourlyExpenseAnalytics(date: string) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        HOUR(ep.payment_date) AS expense_hour,
        COALESCE(SUM(ep.amount), 0) AS expenses_paid,
        COUNT(DISTINCT er.id) AS expense_count,
        COALESCE(AVG(ep.amount), 0) AS avg_expense_amount
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      WHERE ep.status = 'Paid' AND ep.is_reversed = 0
        AND DATE(ep.payment_date) = ?
      GROUP BY HOUR(ep.payment_date)
      ORDER BY expense_hour ASC
    `, [date]);
  }

  async getMonthlyExpenseAnalytics(year: number) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        MONTH(ep.payment_date) AS expense_month,
        COALESCE(SUM(ep.amount), 0) AS expenses_paid,
        COUNT(DISTINCT er.id) AS expense_count,
        COALESCE(AVG(ep.amount), 0) AS avg_expense_amount,
        COUNT(DISTINCT er.employeeid) AS unique_employees
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      WHERE ep.status = 'Paid' AND ep.is_reversed = 0
        AND YEAR(ep.payment_date) = ?
      GROUP BY MONTH(ep.payment_date)
      ORDER BY expense_month ASC
    `, [year]);
  }

  async getWeeklyExpenseAnalytics(year: number) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        WEEK(ep.payment_date) AS expense_week,
        YEAR(ep.payment_date) AS expense_year,
        MIN(DATE(ep.payment_date)) AS week_start_date,
        MAX(DATE(ep.payment_date)) AS week_end_date,
        COALESCE(SUM(ep.amount), 0) AS expenses_paid,
        COUNT(DISTINCT er.id) AS expense_count,
        COALESCE(AVG(ep.amount), 0) AS avg_expense_amount,
        COUNT(DISTINCT er.employeeid) AS unique_employees
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      WHERE ep.status = 'Paid' AND ep.is_reversed = 0
        AND YEAR(ep.payment_date) = ?
      GROUP BY YEAR(ep.payment_date), WEEK(ep.payment_date)
      ORDER BY expense_year ASC, expense_week ASC
    `, [year]);
  }

  async getQuarterlyExpenseAnalytics(year: number) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        QUARTER(ep.payment_date) AS expense_quarter,
        COALESCE(SUM(ep.amount), 0) AS expenses_paid,
        COUNT(DISTINCT er.id) AS expense_count,
        COALESCE(AVG(ep.amount), 0) AS avg_expense_amount
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      WHERE ep.status = 'Paid' AND ep.is_reversed = 0
        AND YEAR(ep.payment_date) = ?
      GROUP BY QUARTER(ep.payment_date)
      ORDER BY expense_quarter ASC
    `, [year]);
  }

  async getYearlyExpenseAnalytics(startYear: number, endYear: number) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        YEAR(ep.payment_date) AS expense_year,
        COALESCE(SUM(ep.amount), 0) AS expenses_paid,
        COUNT(DISTINCT er.id) AS expense_count,
        COALESCE(AVG(ep.amount), 0) AS avg_expense_amount,
        COUNT(DISTINCT er.employeeid) AS unique_employees,
        COUNT(DISTINCT er.merchant) AS unique_merchants
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      WHERE ep.status = 'Paid' AND ep.is_reversed = 0
        AND YEAR(ep.payment_date) BETWEEN ? AND ?
      GROUP BY YEAR(ep.payment_date)
      ORDER BY expense_year ASC
    `, [startYear, endYear]);
  }

  async getExpenseAnalyticsByBranch(startDate: string, endDate: string) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        b.name AS branch_name,
        COALESCE(SUM(ep.amount), 0) AS expenses_paid,
        COUNT(DISTINCT er.id) AS expense_count,
        COALESCE(AVG(ep.amount), 0) AS avg_expense_amount
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      LEFT JOIN branch b ON er.branchid = b.branchid
      WHERE ep.status = 'Paid' AND ep.is_reversed = 0
        AND DATE(ep.payment_date) BETWEEN ? AND ?
      GROUP BY b.name
      ORDER BY expenses_paid DESC
    `, [startDate, endDate]);
  }

  async getTopExpenseCategories(startDate: string, endDate: string, branchid?: number, search?: string) {
    const connection = await this.scopedConnection();
    const normalizedSearch = search?.trim();
    return connection.raw(`
      SELECT
        COALESCE(ec.category, 'Uncategorized') AS category_name,
        COALESCE(SUM(ep.amount), 0) AS expenses_paid,
        COUNT(DISTINCT er.id) AS expense_count,
        COALESCE(AVG(ep.amount), 0) AS avg_amount
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      LEFT JOIN dboexpensecategory ec ON er.category = ec.id
      WHERE ep.status = 'Paid' AND ep.is_reversed = 0
        AND DATE(ep.payment_date) BETWEEN ? AND ?
        ${branchid ? 'AND er.branchid = ?' : ''}
        ${normalizedSearch ? "AND LOWER(REPLACE(REPLACE(COALESCE(ec.category, 'Uncategorized'), '_', ' '), '-', ' ')) LIKE ?" : ''}
      GROUP BY ec.category
      ORDER BY expenses_paid DESC
    `, [
      startDate,
      endDate,
      ...(branchid ? [branchid] : []),
      ...(normalizedSearch ? [`%${normalizedSearch.toLowerCase()}%`] : [])
    ]);
  }

  async getExpenseCategoryItemComparison(
    currentStart: string,
    currentEnd: string,
    previousStart: string,
    previousEnd: string,
    branchid?: number,
    itemPage = 1,
    itemPageSize = 100
  ) {
    if (!Number.isSafeInteger(itemPage) || itemPage < 1 ||
        !Number.isSafeInteger(itemPageSize) || itemPageSize < 1 || itemPageSize > 100) {
      throw new Error('Invalid expense item page');
    }
    const connection = await this.scopedConnection();
    const periodBindings = [currentStart, currentEnd, previousStart, previousEnd];
    const currencyExpression = "UPPER(COALESCE(NULLIF(TRIM(ep.currency), ''), 'GHS'))";
    const itemNameExpression = "COALESCE(NULLIF(TRIM(er.name), ''), 'Unspecified item')";
    const bindings = () => [
      ...periodBindings,
      ...periodBindings,
      ...periodBindings,
      ...(branchid ? [branchid] : []),
    ];
    const branchFilter = branchid ? 'AND er.branchid = ?' : '';

    const categories = await connection.raw(`
      SELECT
        er.category AS category_id,
        COALESCE(ec.category, 'Uncategorized') AS category_name,
        ${currencyExpression} AS currency,
        COALESCE(SUM(CASE WHEN ep.payment_date >= ? AND ep.payment_date < DATE_ADD(?, INTERVAL 1 DAY) THEN ep.amount ELSE 0 END), 0) AS current_paid,
        COALESCE(SUM(CASE WHEN ep.payment_date >= ? AND ep.payment_date < DATE_ADD(?, INTERVAL 1 DAY) THEN ep.amount ELSE 0 END), 0) AS previous_paid,
        COUNT(DISTINCT CASE WHEN ep.payment_date >= ? AND ep.payment_date < DATE_ADD(?, INTERVAL 1 DAY) THEN er.id END) AS current_expense_count,
        COUNT(DISTINCT CASE WHEN ep.payment_date >= ? AND ep.payment_date < DATE_ADD(?, INTERVAL 1 DAY) THEN er.id END) AS previous_expense_count
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      LEFT JOIN dboexpensecategory ec ON er.category = ec.id
      WHERE ep.status = 'Paid'
        AND COALESCE(ep.is_reversed, 0) = 0
        AND (
          (ep.payment_date >= ? AND ep.payment_date < DATE_ADD(?, INTERVAL 1 DAY))
          OR (ep.payment_date >= ? AND ep.payment_date < DATE_ADD(?, INTERVAL 1 DAY))
        )
        ${branchFilter}
      GROUP BY er.category, ec.category, ${currencyExpression}
      ORDER BY currency ASC, current_paid DESC, category_name ASC
    `, bindings());

    const itemFilterBindings = [...periodBindings, ...(branchid ? [branchid] : [])];
    const itemFilter = `
      WHERE ep.status = 'Paid'
        AND COALESCE(ep.is_reversed, 0) = 0
        AND (
          (ep.payment_date >= ? AND ep.payment_date < DATE_ADD(?, INTERVAL 1 DAY))
          OR (ep.payment_date >= ? AND ep.payment_date < DATE_ADD(?, INTERVAL 1 DAY))
        )
        ${branchFilter}
    `;
    const itemCountResult = await connection.raw(`
      SELECT COUNT(*) AS total FROM (
        SELECT er.category, ec.category, ${itemNameExpression}, ${currencyExpression}
        FROM expensesrecord er
        INNER JOIN expense_payments ep ON er.id = ep.expense_id
        LEFT JOIN dboexpensecategory ec ON er.category = ec.id
        ${itemFilter}
        GROUP BY er.category, ec.category, ${itemNameExpression}, ${currencyExpression}
      ) AS item_groups
    `, itemFilterBindings);
    const itemTotal = Number(itemCountResult[0][0].total) || 0;
    const itemOffset = (itemPage - 1) * itemPageSize;
    const items = await connection.raw(`
      SELECT
        er.category AS category_id,
        COALESCE(ec.category, 'Uncategorized') AS category_name,
        ${itemNameExpression} AS item_name,
        ${currencyExpression} AS currency,
        COALESCE(SUM(CASE WHEN ep.payment_date >= ? AND ep.payment_date < DATE_ADD(?, INTERVAL 1 DAY) THEN ep.amount ELSE 0 END), 0) AS current_paid,
        COALESCE(SUM(CASE WHEN ep.payment_date >= ? AND ep.payment_date < DATE_ADD(?, INTERVAL 1 DAY) THEN ep.amount ELSE 0 END), 0) AS previous_paid,
        COUNT(DISTINCT CASE WHEN ep.payment_date >= ? AND ep.payment_date < DATE_ADD(?, INTERVAL 1 DAY) THEN er.id END) AS current_expense_count,
        COUNT(DISTINCT CASE WHEN ep.payment_date >= ? AND ep.payment_date < DATE_ADD(?, INTERVAL 1 DAY) THEN er.id END) AS previous_expense_count
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      LEFT JOIN dboexpensecategory ec ON er.category = ec.id
      ${itemFilter}
      GROUP BY er.category, ec.category, ${itemNameExpression}, ${currencyExpression}
      ORDER BY currency ASC, category_name ASC, category_id ASC, current_paid DESC, item_name ASC
      LIMIT ? OFFSET ?
    `, [
      ...periodBindings,
      ...periodBindings,
      ...periodBindings,
      ...(branchid ? [branchid] : []),
      itemPageSize,
      itemOffset,
    ]);

    return {
      categories: categories[0],
      items: items[0],
      itemPagination: {
        totalItems: itemTotal,
        page: itemPage,
        pageSize: itemPageSize,
        totalPages: Math.ceil(itemTotal / itemPageSize),
      },
    };
  }

  async getExpensePaymentStatusAnalytics(startDate: string, endDate: string) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT CASE WHEN er.approved = 2 THEN 'Rejected'
           WHEN er.approved = 0 THEN 'Pending'
           WHEN COALESCE(payments.paid, 0) >= er.amount THEN 'Paid'
           WHEN COALESCE(payments.paid, 0) > 0 THEN 'Partial' ELSE 'Unpaid' END AS payment_status,
           SUM(er.amount) AS total_amount, COUNT(*) AS expense_count,
           AVG(er.amount) AS avg_amount, SUM(COALESCE(payments.paid, 0)) AS paid_amount,
           SUM(GREATEST(0, er.amount - COALESCE(payments.paid, 0))) AS outstanding_amount
      FROM expensesrecord er LEFT JOIN (
           SELECT expense_id, SUM(amount) AS paid FROM expense_payments
           WHERE status = 'Paid' AND COALESCE(is_reversed, 0) = 0 GROUP BY expense_id
      ) payments ON payments.expense_id = er.id
      WHERE DATE(er.date) BETWEEN ? AND ? AND COALESCE(er.workflow_status, '') <> 'cancelled' GROUP BY payment_status
      ORDER BY total_amount DESC
    `, [startDate, endDate]);
  }

  async getRejectedExpenseAnalytics(startDate: string, endDate: string, branchid?: number) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        COUNT(*) AS rejected_count,
        COALESCE(SUM(amount), 0) AS rejected_total_amount,
        COALESCE(AVG(amount), 0) AS rejected_avg_amount
      FROM expensesrecord
      WHERE approved = 2
        AND COALESCE(workflow_status, '') <> 'cancelled'
        AND DATE(date) BETWEEN ? AND ?
        ${branchid ? 'AND branchid = ?' : ''}
    `, branchid ? [startDate, endDate, branchid] : [startDate, endDate]);
  }

  async getRejectedExpenseAnalyticsByMonth(startDate: string, endDate: string, branchid?: number) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        YEAR(date) AS expense_year,
        MONTH(date) AS expense_month,
        COUNT(*) AS rejected_count,
        COALESCE(SUM(amount), 0) AS rejected_total_amount,
        COALESCE(AVG(amount), 0) AS rejected_avg_amount
      FROM expensesrecord
      WHERE approved = 2
        AND COALESCE(workflow_status, '') <> 'cancelled'
        AND DATE(date) BETWEEN ? AND ?
        ${branchid ? 'AND branchid = ?' : ''}
      GROUP BY YEAR(date), MONTH(date)
      ORDER BY expense_year ASC, expense_month ASC
    `, branchid ? [startDate, endDate, branchid] : [startDate, endDate]);
  }

  async getRejectedExpenseDetailsByMonth(year: number, month: number, branchid?: number) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        er.id AS expense_id,
        er.name AS expense_name,
        er.amount AS expense_amount,
        er.date AS expense_date,
        er.description AS expense_description,
        er.category AS category_id,
        ec.category AS category_name,
        er.merchant AS merchant_id,
        em.name AS merchant_name,
        er.employeeid AS employee_id,
        r.username AS employee_name,
        er.branchid AS branch_id,
        b.name AS branch_name,
        er.approved AS approval_status,
        er.approvedon AS approved_date,
        er.approvedby AS approved_by_id,
        rr.username AS approved_by_username
      FROM expensesrecord er
      LEFT JOIN dboexpensecategory ec ON er.category = ec.id
      LEFT JOIN expense_merchants em ON er.merchant = em.id
      LEFT JOIN roles r ON er.employeeid = r.employeeid
      LEFT JOIN roles rr ON er.approvedby = rr.employeeid
      LEFT JOIN branch b ON er.branchid = b.branchid
      WHERE er.approved = 2 AND COALESCE(er.workflow_status, '') <> 'cancelled'
        AND YEAR(er.date) = ?
        AND MONTH(er.date) = ?
        ${branchid ? 'AND er.branchid = ?' : ''}
      ORDER BY er.date DESC, er.id DESC
    `, branchid ? [year, month, branchid] : [year, month]);
  }

  async getBranchMonthlyExpenseAnalytics(startDate: string, endDate: string, branchid: number) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        MONTH(ep.payment_date) AS expense_month,
        YEAR(ep.payment_date) AS expense_year,
        COALESCE(SUM(ep.amount), 0) AS expenses_paid,
        COUNT(DISTINCT er.id) AS expense_count,
        COALESCE(AVG(ep.amount), 0) AS avg_expense_amount,
        b.name AS branch_name
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      LEFT JOIN branch b ON er.branchid = b.branchid
      WHERE ep.status = 'Paid' AND ep.is_reversed = 0
        AND er.branchid = ?
        AND DATE(ep.payment_date) BETWEEN ? AND ?
      GROUP BY YEAR(ep.payment_date), MONTH(ep.payment_date), b.name
      ORDER BY expense_year ASC, expense_month ASC
    `, [branchid, startDate, endDate]);
  }

  async getExpenseBuckets(startDate: string, endDate: string, branchid?: number) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        CASE
          WHEN ep.amount < 100 THEN 'Small'
          WHEN ep.amount >= 100 AND ep.amount < 1000 THEN 'Medium'
          WHEN ep.amount >= 1000 AND ep.amount < 10000 THEN 'Large'
          ELSE 'Extra Large'
        END AS bucket,
        COUNT(*) AS expense_count,
        COALESCE(SUM(ep.amount), 0) AS total_amount,
        COALESCE(AVG(ep.amount), 0) AS avg_amount
      FROM expensesrecord er
      INNER JOIN expense_payments ep ON er.id = ep.expense_id
      WHERE ep.status = 'Paid' AND ep.is_reversed = 0
        AND DATE(ep.payment_date) BETWEEN ? AND ?
        ${branchid ? 'AND er.branchid = ?' : ''}
      GROUP BY bucket
      ORDER BY total_amount DESC
    `, branchid ? [startDate, endDate, branchid] : [startDate, endDate]);
  }

  async getExpenseGrowthRateAnalytics(year: number, branchid?: number) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        current_month.month,
        current_month.total_expenses AS current_amount,
        previous_month.total_expenses AS previous_amount,
        CASE
          WHEN previous_month.total_expenses > 0 THEN
            ROUND(((current_month.total_expenses - previous_month.total_expenses) / previous_month.total_expenses) * 100, 2)
          ELSE NULL
        END AS growth_percentage
      FROM (
        SELECT
          MONTH(ep.payment_date) AS month,
          SUM(ep.amount) AS total_expenses
        FROM expensesrecord er
        INNER JOIN expense_payments ep ON er.id = ep.expense_id
        WHERE ep.status = 'Paid' AND ep.is_reversed = 0
          AND YEAR(ep.payment_date) = ?
          ${branchid ? 'AND er.branchid = ?' : ''}
        GROUP BY MONTH(ep.payment_date)
      ) current_month
      LEFT JOIN (
        SELECT
          MONTH(ep.payment_date) AS month,
          SUM(ep.amount) AS total_expenses
        FROM expensesrecord er
        INNER JOIN expense_payments ep ON er.id = ep.expense_id
        WHERE ep.status = 'Paid' AND ep.is_reversed = 0
          AND YEAR(ep.payment_date) = ?
          ${branchid ? 'AND er.branchid = ?' : ''}
        GROUP BY MONTH(ep.payment_date)
      ) previous_month ON current_month.month = previous_month.month + 1
      ORDER BY current_month.month ASC
    `, branchid ? [year, branchid, year, branchid] : [year, year]);
  }

  async getExpenseApprovalTimelineAnalytics(startDate: string, endDate: string, branchid?: number) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        COALESCE(AVG(TIMESTAMPDIFF(HOUR, er.date, er.approvedon)), 0) AS avg_approval_hours,
        COALESCE(AVG(TIMESTAMPDIFF(DAY, er.date, er.approvedon)), 0) AS avg_approval_days,
        COUNT(*) AS total_expenses,
        COUNT(CASE WHEN TIMESTAMPDIFF(DAY, er.date, er.approvedon) <= 1 THEN 1 END) AS approved_within_1_day,
        COUNT(CASE WHEN TIMESTAMPDIFF(DAY, er.date, er.approvedon) <= 7 THEN 1 END) AS approved_within_1_week,
        COUNT(CASE WHEN TIMESTAMPDIFF(DAY, er.date, er.approvedon) > 7 THEN 1 END) AS approved_after_1_week
      FROM expensesrecord er
      WHERE er.approved = 1
        AND er.approvedon IS NOT NULL
        AND DATE(er.date) BETWEEN ? AND ?
        ${branchid ? 'AND er.branchid = ?' : ''}
    `, branchid ? [startDate, endDate, branchid] : [startDate, endDate]);
  }

  async getExpenseBreakdownWithPayments(startDate: string, endDate: string, branchid?: number) {
    const connection = await this.scopedConnection();
    return connection.raw(`
      SELECT
        er.id AS expense_id,
        er.name AS expense_name,
        er.date AS expense_date,
        er.amount AS expense_amount,
        er.category AS expense_category,
        er.description AS expense_description,
        er.approved AS is_approved,
        er.approvedon AS approved_date,
        er.approvedby AS approved_by_id,
        rr.username AS approved_by_username,
        er.employeeid,
        r.username AS employee_name,
        er.branchid,
        er.merchant AS merchant_id,
        em.name AS merchant_name,
        em.email AS merchant_email,
        em.phone AS merchant_phone,
        em.address AS merchant_address,
        ep.id AS payment_id,
        ep.payment_date,
        ep.amount AS payment_amount,
        ep.method AS payment_method,
        ep.status AS payment_status,
        ec.category AS category_name,
        ep.created_by AS payment_created_by,
        epc.username AS payment_created_by_username,
        ep.created_on AS payment_created_on,
        i.id AS invoice_id,
        b.name AS branch_name,
        i.invoice_number,
        i.invoice_date,
        i.due_date,
        i.status AS invoice_status,
        i.total_amount AS invoice_total,
        i.tax_amount AS invoice_tax
      FROM expensesrecord er
      LEFT JOIN roles r ON er.employeeid = r.employeeid
      LEFT JOIN roles rr ON er.approvedby = rr.employeeid
      LEFT JOIN dboexpensecategory ec ON er.category = ec.id
      LEFT JOIN expense_merchants em ON er.merchant = em.id
      LEFT JOIN branch b ON er.branchid = b.branchid
      LEFT JOIN expense_payments ep ON er.id = ep.expense_id
      LEFT JOIN roles epc ON ep.created_by = epc.employeeid
      LEFT JOIN invoice_expenses ie ON er.id = ie.expense_id
      LEFT JOIN invoices i ON ie.invoice_id = i.id
      WHERE ep.is_reversed = 0 AND DATE(ep.payment_date) BETWEEN ? AND ?
        ${branchid ? 'AND er.branchid = ?' : ''}
      ORDER BY er.date DESC, er.id DESC
    `, branchid ? [startDate, endDate, branchid] : [startDate, endDate]);
  }

  async getPaymentsByMerchant(merchantId: number, page: number, count: number, branchid?: number, startDate?: string, endDate?: string) {
    if (branchid !== undefined && (!Number.isSafeInteger(branchid) || branchid <= 0)) throw new Error('Invalid expense report branch');
    if ((startDate && !endDate) || (!startDate && endDate)) throw new Error('Both expense payment dates are required');
    const connection = await this.scopedConnection();
    const offset = (page - 1) * count;
    const branchFilter = branchid === undefined ? '' : 'AND er.branchid = ?';
    const branchBindings = branchid === undefined ? [] : [branchid];
    const dateFilter = startDate && endDate ? 'AND DATE(ep.payment_date) BETWEEN ? AND ?' : '';
    const dateBindings = startDate && endDate ? [startDate, endDate] : [];

    // Get total count
    const totalResult = await connection.raw(`
      SELECT COUNT(*) as total
      FROM expense_payments ep
      INNER JOIN expensesrecord er ON ep.expense_id = er.id
      WHERE er.merchant = ? AND ep.status = 'Paid' AND ep.is_reversed = 0
        ${branchFilter}
        ${dateFilter}
    `, [merchantId, ...branchBindings, ...dateBindings]);

    const total = totalResult[0][0].total;

    // Get paginated data
    const dataResult = await connection.raw(`
      SELECT
        ep.id AS payment_id,
        ep.payment_date,
        ep.amount AS payment_amount,
        ep.method AS payment_method,
        ep.status AS payment_status,
        ep.created_on AS payment_created_on,
        ep.created_by AS payment_created_by,
        epc.username AS payment_created_by_username,
        er.id AS expense_id,
        er.date AS expense_date,
        er.amount AS expense_amount,
        er.description AS expense_description,
        er.category AS expense_category,
        ec.category AS category_name,
        r.username AS employee_name,
        b.name AS branch_name
      FROM expense_payments ep
      INNER JOIN expensesrecord er ON ep.expense_id = er.id
      LEFT JOIN roles r ON er.employeeid = r.employeeid
      LEFT JOIN dboexpensecategory ec ON er.category = ec.id
      LEFT JOIN branch b ON er.branchid = b.branchid
      LEFT JOIN roles epc ON ep.created_by = epc.employeeid
      WHERE er.merchant = ? AND ep.status = 'Paid' AND ep.is_reversed = 0
        ${branchFilter}
        ${dateFilter}
      ORDER BY ep.payment_date DESC
      LIMIT ? OFFSET ?
    `, [merchantId, ...branchBindings, ...dateBindings, count, offset]);

    return {
      data: dataResult[0],
      total: parseInt(total),
      page: page,
      pageSize: count,
      totalPages: Math.ceil(total / count)
    };
  }
}
