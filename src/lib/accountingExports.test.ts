import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  buildAccountingExportPayload,
  buildJournalRows,
  generateJournalCsv,
  generateJournalWorkbookBuffer,
  generateQuickBooksCsv,
  generateTallyXml,
  type AccountingExportDoc,
} from './accountingExports';

const sampleSources: AccountingExportDoc[] = [
  {
    document_id: 'doc-1',
    filename: 'kestrel_inv_9001.pdf',
    doc_category: 'invoice',
    invoice_number: 'INV-9001',
    po_number: 'PO-9001',
    invoice_date: '2026-12-01',
    due_date: '2026-12-31',
    supplier_name: 'Kestrel Industrial & Supply Co.',
    customer_name: 'InvoiceLens AI Ops',
    subtotal: 1000,
    tax: 100,
    total: 1100,
    currency: 'USD',
    line_items: [
      {
        description: 'Hydraulic Valve Assembly',
        quantity: 10,
        unit_price: 100,
        amount: 1000,
        currency: 'USD',
        source_page: 1,
        confidence: 0.99,
      },
    ],
  },
];

test('generateTallyXml escapes XML characters and emits balanced voucher ledger entries', () => {
  const xml = generateTallyXml(sampleSources);
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(xml.includes('<ENVELOPE>'));
  assert.ok(xml.includes('Kestrel Industrial &amp; Supply Co.'));
  assert.ok(xml.includes('<VOUCHERNUMBER>INV-9001</VOUCHERNUMBER>'));
  assert.ok(xml.includes('<DATE>20261201</DATE>'));
  assert.ok(xml.includes('<AMOUNT>1100.00</AMOUNT>'));
  assert.ok(xml.includes('<AMOUNT>-1000.00</AMOUNT>'));
  assert.ok(xml.includes('<AMOUNT>-100.00</AMOUNT>'));
});

test('generateQuickBooksCsv emits BillNo/Vendor/BillDate/DueDate/TotalAmount rows cleanly', () => {
  const csv = generateQuickBooksCsv(sampleSources);
  const lines = csv.trim().split('\n');
  assert.equal(lines.length, 2);
  assert.equal(
    lines[0],
    'BillNo,Vendor,BillDate,DueDate,Terms,Currency,CategoryAccount,Description,Quantity,Rate,LineAmount,TaxAmount,TotalAmount,Memo'
  );
  assert.ok(lines[1].includes('INV-9001'));
  assert.ok(lines[1].includes('Kestrel Industrial & Supply Co.'));
  assert.ok(lines[1].includes('PO-9001'));
  assert.ok(lines[1].includes('1100.00'));
});

test('double-entry journal rows and XLSX workbook stay balanced (Debit === Credit)', () => {
  const rows = buildJournalRows(sampleSources);
  const totalDebit = rows.reduce((acc, r) => acc + r.Debit, 0);
  const totalCredit = rows.reduce((acc, r) => acc + r.Credit, 0);
  assert.equal(Number(totalDebit.toFixed(2)), 1100);
  assert.equal(Number(totalCredit.toFixed(2)), 1100);

  const csv = generateJournalCsv(sampleSources);
  assert.match(csv, /2000,Accounts Payable/);
  assert.match(csv, /5010,Operating & Vendor Expenses/);

  const xlsxBuf = generateJournalWorkbookBuffer(sampleSources);
  const wb = XLSX.read(xlsxBuf, { type: 'buffer' });
  assert.deepEqual(wb.SheetNames, ['Journal_Entries', 'Document_Summary']);
  const entries = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets['Journal_Entries']);
  assert.equal(entries.length, 3);

  const built = buildAccountingExportPayload('tally_xml', sampleSources);
  assert.equal(built.contentType, 'application/xml; charset=utf-8');
  assert.match(built.filename, /^INV-9001-tally-.*\.xml$/);
});
