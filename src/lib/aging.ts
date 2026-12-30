import { normalizeCurrencyCode } from './format';
import { normalizeCompanyName } from './validation';
import type {
  AgingBucketKey,
  AgingBucketSummary,
  ApAgingAndSpendSummary,
  CurrencyTotalEntry,
  DocumentCategory,
  DocumentStatus,
  DueDateReminderItem,
  PaymentStatus,
  SupplierSpendEntry,
} from './types';

export interface SpendAndAgingInputDoc {
  id: string;
  original_name: string;
  status: DocumentStatus;
  doc_category?: DocumentCategory;
  invoice_number?: string | null;
  supplier_name?: string | null;
  invoice_date?: string | null;
  due_date?: string | null;
  total?: number | null;
  currency?: string | null;
  payment_status?: PaymentStatus;
  snoozed_until?: string | null;
}

const BUCKET_META: Array<{ bucket: AgingBucketKey; label: string }> = [
  { bucket: 'current', label: 'Current / Upcoming' },
  { bucket: 'days_1_30', label: '1–30 Days Overdue' },
  { bucket: 'days_31_60', label: '31–60 Days Overdue' },
  { bucket: 'days_60_plus', label: '60+ Days Overdue' },
  { bucket: 'no_due_date', label: 'No Due Date' },
];

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function addCurrencyAmount(
  map: Map<string, CurrencyTotalEntry>,
  currency: string,
  amount: number
): void {
  const cur = map.get(currency);
  if (cur) {
    cur.total = round2(cur.total + amount);
    cur.count += 1;
  } else {
    map.set(currency, { currency, total: round2(amount), count: 1 });
  }
}

function sortCurrencyTotals(map: Map<string, CurrencyTotalEntry>): CurrencyTotalEntry[] {
  return Array.from(map.values()).sort((a, b) => b.count - a.count || b.total - a.total);
}

export function parseUtcDay(dateStr: string | null | undefined): Date | null {
  if (!dateStr) return null;
  const trimmed = dateStr.trim();
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (isoMatch) {
    const d = new Date(Date.UTC(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3])));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
}

export function classifyAgingBucket(
  dueDateStr: string | null | undefined,
  referenceDate: Date = new Date()
): { bucket: AgingBucketKey; daysOverdue: number } {
  const dueDay = parseUtcDay(dueDateStr);
  if (!dueDay) {
    return { bucket: 'no_due_date', daysOverdue: 0 };
  }
  const refDay = Date.UTC(
    referenceDate.getUTCFullYear(),
    referenceDate.getUTCMonth(),
    referenceDate.getUTCDate()
  );
  const diffDays = Math.round((refDay - dueDay.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays <= 0) {
    return { bucket: 'current', daysOverdue: diffDays };
  }
  if (diffDays <= 30) {
    return { bucket: 'days_1_30', daysOverdue: diffDays };
  }
  if (diffDays <= 60) {
    return { bucket: 'days_31_60', daysOverdue: diffDays };
  }
  return { bucket: 'days_60_plus', daysOverdue: diffDays };
}

/**
 * Computes supplier spend totals, AP aging buckets, and upcoming/overdue payment reminders.
 * Excludes multi-row spreadsheets, failed docs, POs, and delivery notes from AP payables/spend.
 * Groups strictly per ISO currency so mixed currencies are never silently summed 1:1.
 */
export function computeApAgingAndSpend(
  docs: SpendAndAgingInputDoc[],
  referenceDate: Date = new Date()
): ApAgingAndSpendSummary {
  const refIso = referenceDate.toISOString().slice(0, 10);
  const supplierMap = new Map<string, SupplierSpendEntry>();
  const overallCurrencyMap = new Map<string, CurrencyTotalEntry>();
  const unpaidCurrencyMap = new Map<string, CurrencyTotalEntry>();
  const overdueCurrencyMap = new Map<string, CurrencyTotalEntry>();

  const bucketMaps = new Map<
    AgingBucketKey,
    { label: string; count: number; byCurrency: Map<string, CurrencyTotalEntry> }
  >();
  for (const m of BUCKET_META) {
    bucketMaps.set(m.bucket, {
      label: m.label,
      count: 0,
      byCurrency: new Map<string, CurrencyTotalEntry>(),
    });
  }

  const reminders: DueDateReminderItem[] = [];

  for (const doc of docs) {
    if (
      doc.status === 'failed' ||
      doc.status === 'queued' ||
      doc.status === 'processing' ||
      doc.status === 'uploaded'
    ) {
      continue;
    }
    const category = doc.doc_category ?? 'invoice';
    if (category === 'spreadsheet' || category === 'purchase_order' || category === 'delivery_note') {
      continue;
    }

    const totalVal = typeof doc.total === 'number' && Number.isFinite(doc.total) ? doc.total : null;
    const currency = normalizeCurrencyCode(doc.currency) ?? 'UNSPECIFIED';
    const paymentStatus: PaymentStatus = doc.payment_status ?? 'unpaid';
    const isPaid = paymentStatus === 'paid';

    if (totalVal !== null && totalVal > 0 && currency !== 'UNSPECIFIED') {
      addCurrencyAmount(overallCurrencyMap, currency, totalVal);
    }

    // Aggregate Supplier Spend per (normalized supplier, currency) so currencies never mix
    if (doc.supplier_name && totalVal !== null && totalVal > 0) {
      const normName = normalizeCompanyName(doc.supplier_name) || doc.supplier_name.trim().toLowerCase();
      const normKey = `${normName}::${currency}`;
      const existing = supplierMap.get(normKey);
      if (existing) {
        existing.invoice_count += 1;
        existing.total_spend = round2(existing.total_spend + totalVal);
        if (!isPaid) {
          existing.unpaid_spend = round2(existing.unpaid_spend + totalVal);
        }
        existing.document_ids.push(doc.id);
      } else {
        supplierMap.set(normKey, {
          supplier_name: doc.supplier_name.trim(),
          invoice_count: 1,
          total_spend: round2(totalVal),
          unpaid_spend: isPaid ? 0 : round2(totalVal),
          currency,
          document_ids: [doc.id],
        });
      }
    }

    // Aging & reminders only apply to unpaid invoices
    if (!isPaid && totalVal !== null && totalVal > 0) {
      addCurrencyAmount(unpaidCurrencyMap, currency, totalVal);

      const { bucket, daysOverdue } = classifyAgingBucket(doc.due_date, referenceDate);
      const bucketEntry = bucketMaps.get(bucket)!;
      bucketEntry.count += 1;
      addCurrencyAmount(bucketEntry.byCurrency, currency, totalVal);

      if (bucket === 'days_1_30' || bucket === 'days_31_60' || bucket === 'days_60_plus') {
        addCurrencyAmount(overdueCurrencyMap, currency, totalVal);
      }

      if (doc.due_date) {
        const snoozeDay = parseUtcDay(doc.snoozed_until);
        const refDay = parseUtcDay(refIso);
        const isSnoozed =
          paymentStatus === 'snoozed' &&
          snoozeDay !== null &&
          refDay !== null &&
          snoozeDay.getTime() > refDay.getTime();

        reminders.push({
          document_id: doc.id,
          filename: doc.original_name,
          invoice_number: doc.invoice_number ?? null,
          supplier_name: doc.supplier_name ?? null,
          due_date: doc.due_date,
          total: totalVal,
          currency: currency === 'UNSPECIFIED' ? null : currency,
          payment_status: paymentStatus,
          snoozed_until: doc.snoozed_until ?? null,
          is_snoozed: isSnoozed,
          days_overdue: daysOverdue,
          bucket,
        });
      }
    }
  }

  const unpaidByCurrency = sortCurrencyTotals(unpaidCurrencyMap);
  const overdueByCurrency = sortCurrencyTotals(overdueCurrencyMap);
  const overallByCurrency = sortCurrencyTotals(overallCurrencyMap);

  const primaryCurrency =
    unpaidByCurrency.find((c) => c.currency !== 'UNSPECIFIED')?.currency ??
    overallByCurrency.find((c) => c.currency !== 'UNSPECIFIED')?.currency ??
    'USD';

  const agingBuckets: AgingBucketSummary[] = BUCKET_META.map((m) => {
    const entry = bucketMaps.get(m.bucket)!;
    const primaryAmount = entry.byCurrency.get(primaryCurrency)?.total ?? 0;
    return {
      bucket: m.bucket,
      label: m.label,
      count: entry.count,
      total_amount: primaryAmount,
      amounts_by_currency: sortCurrencyTotals(entry.byCurrency),
    };
  });

  const supplierSpend = Array.from(supplierMap.values()).sort(
    (a, b) => b.total_spend - a.total_spend
  );

  // Put active (non-snoozed) overdue reminders first, followed by upcoming, then snoozed
  reminders.sort((a, b) => {
    if (a.is_snoozed !== b.is_snoozed) return a.is_snoozed ? 1 : -1;
    return b.days_overdue - a.days_overdue;
  });

  return {
    reference_date: refIso,
    primary_currency: primaryCurrency,
    supplier_spend: supplierSpend,
    aging_buckets: agingBuckets,
    due_reminders: reminders,
    total_unpaid: unpaidCurrencyMap.get(primaryCurrency)?.total ?? 0,
    total_overdue: overdueCurrencyMap.get(primaryCurrency)?.total ?? 0,
    unpaid_by_currency: unpaidByCurrency,
    overdue_by_currency: overdueByCurrency,
  };
}
