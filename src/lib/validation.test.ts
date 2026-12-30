import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeCompanyName,
  normalizeIdentifier,
  tokenOverlapSimilarity,
  validateInvoiceExtraction,
} from './validation';
import type { ExtractedInvoice } from './types';

const cleanInvoice: ExtractedInvoice = {
  invoice_number: 'INV-2026-100',
  invoice_date: '2026-12-01',
  supplier_name: 'Acme Industrial Supply LLC',
  customer_name: 'Meridian Corp',
  subtotal: 1000,
  tax: 80,
  total: 1080,
  currency: 'USD',
  line_items: [
    { description: 'Widget A', quantity: 4, unit_price: 150, amount: 600, currency: 'USD', source_page: 1, confidence: 0.99 },
    { description: 'Widget B', quantity: 2, unit_price: 200, amount: 400, currency: 'USD', source_page: 1, confidence: 0.98 },
  ],
  field_evidence: [],
  overall_confidence: 0.96,
};

test('clean balanced invoice passes validation with zero issues', () => {
  const result = validateInvoiceExtraction(cleanInvoice, {
    referenceDate: new Date('2026-12-15'),
  });
  assert.equal(result.issues.length, 0);
  assert.equal(result.needsManualReview, false);
});

test('missing required fields produce explicit errors/warnings', () => {
  const partial: ExtractedInvoice = {
    ...cleanInvoice,
    invoice_number: null,
    supplier_name: null,
    total: null,
  };
  const result = validateInvoiceExtraction(partial);
  const missingFields = result.issues.filter((i) => i.category === 'missing_field').map((i) => i.field);
  assert.ok(missingFields.includes('invoice_number'));
  assert.ok(missingFields.includes('supplier_name'));
  assert.ok(missingFields.includes('total'));
  assert.equal(result.needsManualReview, true);
});

test('line item calculation mismatch is detected', () => {
  const bad: ExtractedInvoice = {
    ...cleanInvoice,
    line_items: [
      { description: 'Widget A', quantity: 4, unit_price: 150, amount: 650, currency: 'USD', source_page: 1, confidence: 0.9 },
      { description: 'Widget B', quantity: 2, unit_price: 200, amount: 400, currency: 'USD', source_page: 1, confidence: 0.9 },
    ],
  };
  const result = validateInvoiceExtraction(bad);
  assert.ok(result.issues.some((i) => i.category === 'line_item_mismatch'));
  assert.ok(result.issues.some((i) => i.category === 'subtotal_mismatch'));
});

test('subtotal + tax !== total produces total_mismatch error', () => {
  const bad: ExtractedInvoice = {
    ...cleanInvoice,
    total: 1125,
  };
  const result = validateInvoiceExtraction(bad);
  assert.ok(result.issues.some((i) => i.category === 'total_mismatch'));
  assert.equal(result.errorCount, 1);
});

test('duplicate invoice detection catches matching normalized ID and supplier', () => {
  const result = validateInvoiceExtraction(cleanInvoice, {
    existingInvoices: [
      {
        document_id: 'other-doc',
        filename: 'inv_100_copy.pdf',
        invoice_number: 'inv 2026/100',
        supplier_name: 'Acme Industrial Supply',
        total: 1080,
        invoice_date: '2026-12-01',
      },
    ],
    currentDocumentId: 'this-doc',
  });
  assert.ok(result.issues.some((i) => i.category === 'duplicate_invoice'));
});

test('currency mismatch across header and line items is flagged', () => {
  const bad: ExtractedInvoice = {
    ...cleanInvoice,
    line_items: [
      { description: 'Widget A', quantity: 4, unit_price: 150, amount: 600, currency: 'EUR', source_page: 1, confidence: 0.9 },
      { description: 'Widget B', quantity: 2, unit_price: 200, amount: 400, currency: 'USD', source_page: 1, confidence: 0.9 },
    ],
  };
  const result = validateInvoiceExtraction(bad);
  assert.ok(result.issues.some((i) => i.category === 'currency_mismatch'));
});

test('normalization and similarity helpers handle legal suffixes', () => {
  assert.equal(normalizeIdentifier('INV-2026 / 042'), 'inv2026042');
  assert.equal(normalizeCompanyName('Northwind Cloud, LLC.'), 'northwind cloud');
  assert.equal(tokenOverlapSimilarity('Northwind Cloud LLC', 'Northwind Cloud Inc'), 1);
});

test('invalid date and low confidence trigger review flags', () => {
  const bad: ExtractedInvoice = {
    ...cleanInvoice,
    invoice_date: 'not-a-date',
    overall_confidence: 0.55,
  };
  const result = validateInvoiceExtraction(bad, { confidenceThreshold: 0.75 });
  assert.ok(result.issues.some((i) => i.category === 'date_invalid'));
  assert.ok(result.issues.some((i) => i.category === 'low_confidence'));
  assert.equal(result.needsManualReview, true);
});

test('BDT invoices with Taka symbols validate cleanly without false currency flags', () => {
  const bdtInv: ExtractedInvoice = {
    invoice_number: 'INV-BDT-2026',
    invoice_date: '2026-12-10',
    supplier_name: 'Padma Logistics Ltd',
    customer_name: 'Meridian Corp',
    subtotal: 200000,
    tax: 30000,
    total: 230000,
    currency: 'BDT',
    line_items: [
      { description: 'Freight Forwarding', quantity: 2, unit_price: 100000, amount: 200000, currency: 'BDT', source_page: 1, confidence: 0.99 },
    ],
    field_evidence: [],
    overall_confidence: 0.97,
  };
  const okRes = validateInvoiceExtraction(bdtInv, {
    rawText: 'PADMA LOGISTICS LTD\nTOTAL: ৳230,000.00 BDT',
    referenceDate: new Date('2026-12-20'),
  });
  assert.equal(okRes.issues.length, 0);
});

