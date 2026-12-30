import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAgingBucket, computeApAgingAndSpend, parseUtcDay } from './aging';

test('parseUtcDay validates YYYY-MM-DD and classifyAgingBucket categorizes due dates deterministically', () => {
  const ref = parseUtcDay('2026-12-29')!;
  assert.ok(ref !== null);
  assert.equal(parseUtcDay('invalid-date'), null);

  assert.equal(classifyAgingBucket('2027-01-10', ref).bucket, 'current');
  assert.equal(classifyAgingBucket('2026-12-29', ref).bucket, 'current');
  assert.equal(classifyAgingBucket('2026-12-10', ref).bucket, 'days_1_30');
  assert.equal(classifyAgingBucket('2026-11-10', ref).bucket, 'days_31_60');
  assert.equal(classifyAgingBucket('2026-09-01', ref).bucket, 'days_60_plus');
  assert.equal(classifyAgingBucket(null, ref).bucket, 'no_due_date');
});

test('computeApAgingAndSpend excludes POs/GRNs/failed docs and splits paid vs overdue balances', () => {
  const summary = computeApAgingAndSpend(
    [
      {
        id: 'inv-overdue',
        original_name: 'inv1.pdf',
        status: 'completed',
        doc_category: 'invoice',
        supplier_name: 'Alpha Logistics',
        invoice_number: 'INV-1',
        due_date: '2026-11-01', // 58 days overdue -> 31-60d
        total: 1200,
        currency: 'USD',
        payment_status: 'unpaid',
        snoozed_until: null,
      },
      {
        id: 'inv-paid',
        original_name: 'inv2.pdf',
        status: 'completed',
        doc_category: 'invoice',
        supplier_name: 'Alpha Logistics',
        invoice_number: 'INV-2',
        due_date: '2026-10-01',
        total: 800,
        currency: 'USD',
        payment_status: 'paid',
        snoozed_until: null,
      },
      {
        id: 'inv-snoozed',
        original_name: 'inv3.pdf',
        status: 'needs_review',
        doc_category: 'invoice',
        supplier_name: 'Beta Cloud',
        invoice_number: 'INV-3',
        due_date: '2027-01-15', // current
        total: 500,
        currency: 'USD',
        payment_status: 'snoozed',
        snoozed_until: '2027-01-05',
      },
      {
        id: 'po-ignored',
        original_name: 'po1.pdf',
        status: 'completed',
        doc_category: 'purchase_order',
        supplier_name: 'Alpha Logistics',
        invoice_number: 'PO-1',
        due_date: '2026-11-01',
        total: 9999,
        currency: 'USD',
        payment_status: 'unpaid',
        snoozed_until: null,
      },
    ],
    new Date('2026-12-29T00:00:00.000Z')
  );

  // PO must be excluded from supplier spend and aging totals
  assert.equal(summary.total_unpaid, 1700);
  assert.equal(summary.total_overdue, 1200);
  assert.equal(summary.supplier_spend.length, 2);
  assert.equal(summary.supplier_spend[0].supplier_name, 'Alpha Logistics');
  assert.equal(summary.supplier_spend[0].total_spend, 2000);
  assert.equal(summary.supplier_spend[0].unpaid_spend, 1200);

  // Due reminders should omit paid invoice & PO, sort overdue first
  assert.equal(summary.due_reminders.length, 2);
  assert.equal(summary.due_reminders[0].document_id, 'inv-overdue');
  assert.equal(summary.due_reminders[1].is_snoozed, true);

  const bucket31 = summary.aging_buckets.find((b) => b.bucket === 'days_31_60')!;
  assert.equal(bucket31.count, 1);
  assert.equal(bucket31.total_amount, 1200);
});

import { formatCurrency, normalizeCurrencyCode } from './format';

test('formatCurrency supports BDT Taka symbol while preserving USD/EUR/GBP and null honesty', () => {
  assert.equal(normalizeCurrencyCode('৳'), 'BDT');
  assert.equal(normalizeCurrencyCode('Tk'), 'BDT');
  assert.equal(formatCurrency(378000, 'BDT'), '৳378,000.00');
  assert.equal(formatCurrency(-5000, 'BDT'), '-৳5,000.00');
  assert.equal(formatCurrency(1234.5, 'USD'), '$1,234.50');
  assert.equal(formatCurrency(1234.5, 'EUR'), '€1,234.50');
  assert.equal(formatCurrency(1234.5, 'GBP'), '£1,234.50');
  assert.equal(formatCurrency(1234.5, null), '1,234.50');
});

test('computeApAgingAndSpend separates BDT and USD totals instead of summing mixed currencies 1:1', () => {
  const mixed = computeApAgingAndSpend(
    [
      {
        id: 'bdt-1',
        original_name: 'bdt.pdf',
        status: 'completed',
        doc_category: 'invoice',
        supplier_name: 'Dhaka Freight Ltd',
        invoice_number: 'INV-BDT-1',
        due_date: '2026-12-10',
        total: 240000,
        currency: 'BDT',
        payment_status: 'unpaid',
        snoozed_until: null,
      },
      {
        id: 'usd-1',
        original_name: 'usd.pdf',
        status: 'completed',
        doc_category: 'invoice',
        supplier_name: 'Dhaka Freight Ltd',
        invoice_number: 'INV-USD-1',
        due_date: '2026-12-10',
        total: 500,
        currency: 'USD',
        payment_status: 'unpaid',
        snoozed_until: null,
      },
    ],
    new Date('2026-12-29T00:00:00.000Z')
  );

  assert.equal(mixed.unpaid_by_currency?.length, 2);
  const bdtTotal = mixed.unpaid_by_currency?.find((c) => c.currency === 'BDT')?.total;
  const usdTotal = mixed.unpaid_by_currency?.find((c) => c.currency === 'USD')?.total;
  assert.equal(bdtTotal, 240000);
  assert.equal(usdTotal, 500);
  // Supplier spend entries stay separated by currency
  assert.equal(mixed.supplier_spend.length, 2);
});

