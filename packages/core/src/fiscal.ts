/** Fiscal calendar helpers. Every customer sets its own fiscal year start month. */
export interface FiscalQuarter {
  fiscalYear: number;   // named by the calendar year the fiscal year ends in
  quarter: 1 | 2 | 3 | 4;
  start: Date;          // first day, UTC
  end: Date;            // first day of the next quarter, UTC
}

export function fiscalQuarterOf(date: Date, fyStartMonth: number): FiscalQuarter {
  const m0 = fyStartMonth - 1;
  const monthsIn = (date.getUTCMonth() - m0 + 12) % 12;
  const quarter = (Math.floor(monthsIn / 3) + 1) as 1 | 2 | 3 | 4;
  const fyStartYear = date.getUTCMonth() >= m0 ? date.getUTCFullYear() : date.getUTCFullYear() - 1;
  const fiscalYear = m0 === 0 ? fyStartYear : fyStartYear + 1;
  const start = new Date(Date.UTC(fyStartYear, m0 + (quarter - 1) * 3, 1));
  const end = new Date(Date.UTC(fyStartYear, m0 + quarter * 3, 1));
  return { fiscalYear, quarter, start, end };
}

/** Week of the quarter, 1-based (days 1-7 are week 1). */
export function weekOfQuarter(date: Date, q: FiscalQuarter): number {
  return Math.floor((date.getTime() - q.start.getTime()) / (7 * 86_400_000)) + 1;
}

/**
 * The checkpoint open for submission: the latest checkpoint week already reached this quarter.
 * With checkpoints [1,4,8], weeks 1-3 submit checkpoint 1, weeks 4-7 checkpoint 4, week 8 onward checkpoint 8.
 */
export function openCheckpoint(date: Date, fyStartMonth: number, checkpoints: number[]): { quarter: FiscalQuarter; checkpoint: number } {
  const quarter = fiscalQuarterOf(date, fyStartMonth);
  const week = weekOfQuarter(date, quarter);
  const reached = [...checkpoints].sort((a, b) => a - b).filter((c) => c <= week);
  return { quarter, checkpoint: reached[reached.length - 1] ?? checkpoints[0]! };
}

/** The quarter for a given fiscal year and quarter number. */
export function quarterBounds(fiscalYear: number, quarter: number, fyStartMonth: number): FiscalQuarter {
  const m0 = fyStartMonth - 1;
  const fyStartYear = m0 === 0 ? fiscalYear : fiscalYear - 1;
  return {
    fiscalYear, quarter: quarter as 1 | 2 | 3 | 4,
    start: new Date(Date.UTC(fyStartYear, m0 + (quarter - 1) * 3, 1)),
    end: new Date(Date.UTC(fyStartYear, m0 + quarter * 3, 1)),
  };
}
