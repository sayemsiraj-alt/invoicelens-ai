import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareInvoicesAgainstSpreadsheet,
  comparePdfInvoices,
  compareThreeWayDocuments,
  type ComparableInvoice,
} from './crossVerify';
import type { LineItem, SpreadsheetRecord } from './types';

const pdfA: ComparableInvoice = {
  document_id: 'doc-1',
  filename: 'inv_101.pdf',
  invoice_number: 'INV-101',
  po_number: 'PO-900',
  invoice_date: '2026-11-15',
  supplier_name: 'Northwind LLC',
  customer_name: 'Meridian Corp',
  subtotal: 500,
  tax: 50,
  total: 550,
  currency: 'USD',
  line_items: [
    { description: 'Valve Kit', quantity: 10, unit_price: 50, amount: 500, currency: 'USD', source_page: 1, confidence: 0.99 },
  ],
};

test('comparePdfInvoices returns matched when all fields align', () => {
  const res = comparePdfInvoices(pdfA, { ...pdfA, document_id: 'doc-2', supplier_name: 'Northwind Inc' });
  assert.equal(res.summary_status, 'matched');
  assert.equal(res.mismatch_count, 0);
  assert.equal(res.missing_count, 0);
  assert.equal(res.match_count, 8);
});

test('comparePdfInvoices detects exact financial deltas', () => {
  const revised: ComparableInvoice = {
    ...pdfA,
    document_id: 'doc-2',
    subtotal: 525,
    total: 575,
  };
  const res = comparePdfInvoices(pdfA, revised);
  assert.equal(res.summary_status, 'discrepancies');
  assert.equal(res.mismatch_count, 2);
  const totalRow = res.field_comparisons.find((r) => r.field === 'total');
  assert.equal(totalRow?.delta, -25);
});

test('compareInvoicesAgainstSpreadsheet matches, flags mismatches, and reports missing rows', () => {
  const pdfB: ComparableInvoice = {
    ...pdfA,
    document_id: 'doc-2',
    invoice_number: 'INV-202',
    total: 900,
    subtotal: 900,
    tax: 0,
  };
  const pdfOnly: ComparableInvoice = {
    ...pdfA,
    document_id: 'doc-3',
    invoice_number: 'INV-303',
    total: 120,
    subtotal: 120,
    tax: 0,
  };

  const rows: SpreadsheetRecord[] = [
    {
      sheet_name: 'Q4',
      row_index: 2,
      invoice_number: 'INV-101',
      invoice_date: '2026-11-15',
      supplier_name: 'Northwind LLC',
      customer_name: 'Meridian Corp',
      subtotal: 500,
      tax: 50,
      total: 550,
      currency: 'USD',
      raw_row: {},
    },
    {
      sheet_name: 'Q4',
      row_index: 3,
      invoice_number: 'INV-202',
      invoice_date: '2026-11-15',
      supplier_name: 'Northwind LLC',
      customer_name: 'Meridian Corp',
      subtotal: 850,
      tax: 0,
      total: 850, // $50 delta
      currency: 'USD',
      raw_row: {},
    },
    {
      sheet_name: 'Q4',
      row_index: 4,
      invoice_number: 'INV-404',
      invoice_date: '2026-11-20',
      supplier_name: 'Boreal Systems',
      customer_name: 'Meridian Corp',
      subtotal: 300,
      tax: 0,
      total: 300,
      currency: 'USD',
      raw_row: {},
    },
  ];

  const res = compareInvoicesAgainstSpreadsheet([pdfA, pdfB, pdfOnly], rows);
  assert.equal(res.summary_status, 'discrepancies');
  assert.equal(res.match_count, 1);
  assert.equal(res.mismatch_count, 1);
  assert.equal(res.missing_count, 2); // INV-303 pdf only, INV-404 sheet only

  const mismatch = res.record_matches.find((m) => m.invoice_number === 'INV-202');
  assert.equal(mismatch?.status, 'mismatch');
  assert.equal(mismatch?.total_delta, 50);
});

test('compareThreeWayDocuments returns matched when PO, GRN, and Invoice align', () => {
  const po: ComparableInvoice = { ...pdfA, document_id: 'po-1', filename: 'po.pdf', invoice_number: 'PO-900' };
  const grn: ComparableInvoice = {
    ...pdfA,
    document_id: 'grn-1',
    filename: 'grn.pdf',
    invoice_number: 'GRN-900',
    subtotal: null,
    tax: null,
    total: null,
  };
  const inv: ComparableInvoice = { ...pdfA, document_id: 'inv-1', filename: 'inv.pdf', invoice_number: 'INV-900' };

  const res = compareThreeWayDocuments(po, grn, inv, 0.02);
  assert.equal(res.summary_status, 'matched');
  assert.equal(res.mismatch_count, 0);
  assert.equal(res.three_way_summary.line_item_rows[0].status, 'match');
});

test('compareThreeWayDocuments detects GRN short delivery and unit price variance', () => {
  const itemsPo: LineItem[] = [
    { description: 'Bearing Assembly', quantity: 10, unit_price: 50, amount: 500, currency: 'USD', source_page: 1, confidence: 1 },
  ];
  const itemsGrn: LineItem[] = [
    { description: 'Bearing Assembly', quantity: 8, unit_price: null, amount: null, currency: 'USD', source_page: 1, confidence: 1 },
  ];
  const itemsInv: LineItem[] = [
    { description: 'Bearing Assembly', quantity: 10, unit_price: 55, amount: 550, currency: 'USD', source_page: 1, confidence: 1 },
  ];

  const po: ComparableInvoice = { ...pdfA, document_id: 'po-2', filename: 'po2.pdf', invoice_number: 'PO-901', po_number: 'PO-901', line_items: itemsPo };
  const grn: ComparableInvoice = { ...pdfA, document_id: 'grn-2', filename: 'grn2.pdf', invoice_number: 'GRN-901', po_number: 'PO-901', subtotal: null, tax: null, total: null, line_items: itemsGrn };
  const inv: ComparableInvoice = { ...pdfA, document_id: 'inv-2', filename: 'inv2.pdf', invoice_number: 'INV-901', po_number: 'PO-901', subtotal: 550, tax: 55, total: 605, line_items: itemsInv };

  const res = compareThreeWayDocuments(po, grn, inv, 0.02);
  assert.equal(res.summary_status, 'discrepancies');
  assert.ok(res.mismatch_count >= 2);
  assert.equal(res.three_way_summary.line_item_rows[0].status, 'qty_mismatch');
});
