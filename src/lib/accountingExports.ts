import * as XLSX from 'xlsx';
import { csvEscape, normalizeCurrencyCode } from './format';
import type { AccountingExportFormat, DocumentCategory, LineItem } from './types';

export interface AccountingExportDoc {
  document_id: string;
  filename: string;
  doc_category?: DocumentCategory;
  invoice_number: string | null;
  po_number?: string | null;
  invoice_date: string | null;
  due_date?: string | null;
  supplier_name: string | null;
  customer_name: string | null;
  currency: string | null;
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  line_items: LineItem[];
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function escapeXml(val: string | number | null | undefined): string {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toTallyDate(isoOrRaw: string | null | undefined): string {
  if (isoOrRaw) {
    const parsed = new Date(isoOrRaw);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString().slice(0, 10).replace(/-/g, '');
    }
  }
  return new Date().toISOString().slice(0, 10).replace(/-/g, '');
}

function toIsoDate(isoOrRaw: string | null | undefined): string {
  if (isoOrRaw) {
    const parsed = new Date(isoOrRaw);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString().slice(0, 10);
    }
  }
  return '';
}

function resolveAmounts(doc: AccountingExportDoc): {
  subtotal: number;
  tax: number;
  total: number;
  currency: string;
} {
  const currency = normalizeCurrencyCode(doc.currency) ?? 'USD';
  const total = typeof doc.total === 'number' && Number.isFinite(doc.total) ? round2(doc.total) : 0;
  const tax = typeof doc.tax === 'number' && Number.isFinite(doc.tax) ? round2(doc.tax) : 0;
  const subtotal =
    typeof doc.subtotal === 'number' && Number.isFinite(doc.subtotal)
      ? round2(doc.subtotal)
      : round2(total - tax);
  return { subtotal, tax, total, currency };
}

/**
 * Generates TallyPrime / Tally.ERP 9 compatible XML containing Purchase Vouchers.
 * Credits supplier party ledger for full total and debits purchase expense + input tax ledgers.
 */
export function generateTallyXml(docs: AccountingExportDoc[]): string {
  const messages = docs.map((doc) => {
    const tallyDate = toTallyDate(doc.invoice_date);
    const vchNumber = doc.invoice_number?.trim() || doc.filename;
    const partyLedger = doc.supplier_name?.trim() || 'Sundry Creditors';
    const { subtotal, tax, total, currency } = resolveAmounts(doc);
    const narration = [
      `Imported via InvoiceLens AI`,
      `File: ${doc.filename}`,
      doc.po_number ? `PO: ${doc.po_number}` : '',
      `Currency: ${currency}`,
    ]
      .filter(Boolean)
      .join(' | ');

    const inventoryEntries = doc.line_items
      .filter((li) => li.description || li.amount !== null)
      .map(
        (li) => `          <INVENTORYENTRIES.LIST>
            <STOCKITEMNAME>${escapeXml(li.description || 'Invoice Line Item')}</STOCKITEMNAME>
            <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
            <RATE>${escapeXml((li.unit_price ?? li.amount ?? 0).toFixed(2))}</RATE>
            <AMOUNT>${escapeXml((-Math.abs(li.amount ?? 0)).toFixed(2))}</AMOUNT>
            <ACTUALQTY>${escapeXml(li.quantity ?? 1)}</ACTUALQTY>
            <BILLEDQTY>${escapeXml(li.quantity ?? 1)}</BILLEDQTY>
          </INVENTORYENTRIES.LIST>`
      )
      .join('\n');

    const taxLedgerXml =
      tax > 0
        ? `
          <ALLLEDGERENTRIES.LIST>
            <LEDGERNAME>Input Tax / VAT</LEDGERNAME>
            <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
            <AMOUNT>${escapeXml((-Math.abs(tax)).toFixed(2))}</AMOUNT>
          </ALLLEDGERENTRIES.LIST>`
        : '';

    const residual = round2(total - subtotal - tax);
    const expenseDebit = round2(subtotal + residual);

    return `      <TALLYMESSAGE xmlns:UDF="TallyUDF">
        <VOUCHER VCHTYPE="Purchase" ACTION="Create">
          <DATE>${escapeXml(tallyDate)}</DATE>
          <EFFECTIVEDATE>${escapeXml(tallyDate)}</EFFECTIVEDATE>
          <VOUCHERTYPENAME>Purchase</VOUCHERTYPENAME>
          <VOUCHERNUMBER>${escapeXml(vchNumber)}</VOUCHERNUMBER>
          <REFERENCE>${escapeXml(doc.po_number || vchNumber)}</REFERENCE>
          <PARTYLEDGERNAME>${escapeXml(partyLedger)}</PARTYLEDGERNAME>
          <NARRATION>${escapeXml(narration)}</NARRATION>
          <ALLLEDGERENTRIES.LIST>
            <LEDGERNAME>${escapeXml(partyLedger)}</LEDGERNAME>
            <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
            <ISPARTYLEDGER>Yes</ISPARTYLEDGER>
            <AMOUNT>${escapeXml(Math.abs(total).toFixed(2))}</AMOUNT>
          </ALLLEDGERENTRIES.LIST>
          <ALLLEDGERENTRIES.LIST>
            <LEDGERNAME>Purchase Accounts</LEDGERNAME>
            <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
            <AMOUNT>${escapeXml((-Math.abs(expenseDebit)).toFixed(2))}</AMOUNT>
          </ALLLEDGERENTRIES.LIST>${taxLedgerXml}${inventoryEntries ? '\n' + inventoryEntries : ''}
        </VOUCHER>
      </TALLYMESSAGE>`;
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>Vouchers</REPORTNAME>
        <STATICVARIABLES>
          <SVCURRENTCOMPANY>InvoiceLens AI Export</SVCURRENTCOMPANY>
        </STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>
${messages.join('\n')}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>
`;
}

/**
 * Generates QuickBooks-compatible Bill / Expense CSV import format.
 */
export function generateQuickBooksCsv(docs: AccountingExportDoc[]): string {
  const header = [
    'BillNo',
    'Vendor',
    'BillDate',
    'DueDate',
    'Terms',
    'Currency',
    'CategoryAccount',
    'Description',
    'Quantity',
    'Rate',
    'LineAmount',
    'TaxAmount',
    'TotalAmount',
    'Memo',
  ].join(',');

  const rows: string[] = [header];

  for (const doc of docs) {
    const { subtotal, tax, total, currency } = resolveAmounts(doc);
    const billNo = doc.invoice_number?.trim() || doc.filename;
    const vendor = doc.supplier_name?.trim() || 'Unknown Vendor';
    const billDate = toIsoDate(doc.invoice_date);
    const dueDate = toIsoDate(doc.due_date) || billDate;
    const memo = [doc.po_number ? `PO ${doc.po_number}` : '', `Source: ${doc.filename}`]
      .filter(Boolean)
      .join(' · ');

    if (doc.line_items.length > 0) {
      doc.line_items.forEach((item, idx) => {
        const lineAmt =
          typeof item.amount === 'number' && Number.isFinite(item.amount)
            ? round2(item.amount)
            : round2((item.quantity ?? 1) * (item.unit_price ?? 0));
        rows.push(
          [
            billNo,
            vendor,
            billDate,
            dueDate,
            'Net 30',
            currency,
            'Accounts Payable Expenses',
            item.description || `Line Item ${idx + 1}`,
            item.quantity ?? 1,
            item.unit_price ?? lineAmt,
            lineAmt.toFixed(2),
            idx === 0 ? tax.toFixed(2) : '0.00',
            total.toFixed(2),
            memo,
          ]
            .map(csvEscape)
            .join(',')
        );
      });
    } else {
      rows.push(
        [
          billNo,
          vendor,
          billDate,
          dueDate,
          'Net 30',
          currency,
          'Accounts Payable Expenses',
          `Invoice ${billNo}`,
          1,
          subtotal.toFixed(2),
          subtotal.toFixed(2),
          tax.toFixed(2),
          total.toFixed(2),
          memo,
        ]
          .map(csvEscape)
          .join(',')
      );
    }
  }

  return rows.join('\n') + '\n';
}

export interface JournalEntryRow {
  Date: string;
  JournalNo: string;
  Document: string;
  Party: string;
  AccountCode: string;
  AccountName: string;
  Debit: number;
  Credit: number;
  Currency: string;
  Memo: string;
}

export function buildJournalRows(docs: AccountingExportDoc[]): JournalEntryRow[] {
  const entries: JournalEntryRow[] = [];

  for (const doc of docs) {
    const { subtotal, tax, total, currency } = resolveAmounts(doc);
    const date = toIsoDate(doc.invoice_date) || new Date().toISOString().slice(0, 10);
    const journalNo = doc.invoice_number?.trim() || doc.document_id.slice(0, 12);
    const party = doc.supplier_name?.trim() || 'Unknown Supplier';
    const memoBase = [doc.po_number ? `PO ${doc.po_number}` : '', doc.filename].filter(Boolean).join(' · ');

    const residual = round2(total - subtotal - tax);
    const expenseDebit = round2(subtotal + residual);

    entries.push({
      Date: date,
      JournalNo: journalNo,
      Document: doc.filename,
      Party: party,
      AccountCode: '5010',
      AccountName: 'Operating & Vendor Expenses',
      Debit: round2(Math.max(0, expenseDebit)),
      Credit: 0,
      Currency: currency,
      Memo: `${memoBase} (Expense allocation)`,
    });

    if (tax > 0) {
      entries.push({
        Date: date,
        JournalNo: journalNo,
        Document: doc.filename,
        Party: party,
        AccountCode: '1420',
        AccountName: 'Input Tax / VAT Recoverable',
        Debit: round2(tax),
        Credit: 0,
        Currency: currency,
        Memo: `${memoBase} (Tax/VAT)`,
      });
    }

    entries.push({
      Date: date,
      JournalNo: journalNo,
      Document: doc.filename,
      Party: party,
      AccountCode: '2000',
      AccountName: `Accounts Payable — ${party}`,
      Debit: 0,
      Credit: round2(Math.max(0, total)),
      Currency: currency,
      Memo: `${memoBase} (Payable credit)`,
    });
  }

  return entries;
}

export function generateJournalCsv(docs: AccountingExportDoc[]): string {
  const rows = buildJournalRows(docs);
  const header = 'Date,JournalNo,Document,Party,AccountCode,AccountName,Debit,Credit,Currency,Memo';
  const lines = rows.map((r) =>
    [
      r.Date,
      r.JournalNo,
      r.Document,
      r.Party,
      r.AccountCode,
      r.AccountName,
      r.Debit.toFixed(2),
      r.Credit.toFixed(2),
      r.Currency,
      r.Memo,
    ]
      .map(csvEscape)
      .join(',')
  );
  return [header, ...lines].join('\n') + '\n';
}

export function generateJournalWorkbookBuffer(docs: AccountingExportDoc[]): Buffer {
  const rows = buildJournalRows(docs).map((r) => ({
    Date: r.Date,
    JournalNo: r.JournalNo,
    Document: r.Document,
    Party: r.Party,
    AccountCode: r.AccountCode,
    AccountName: r.AccountName,
    Debit: r.Debit,
    Credit: r.Credit,
    Currency: r.Currency,
    Memo: r.Memo,
  }));

  const summaryRows = docs.map((d) => {
    const { subtotal, tax, total, currency } = resolveAmounts(d);
    return {
      Document: d.filename,
      Category: d.doc_category ?? 'invoice',
      InvoiceNumber: d.invoice_number ?? '',
      PONumber: d.po_number ?? '',
      Supplier: d.supplier_name ?? '',
      InvoiceDate: d.invoice_date ?? '',
      DueDate: d.due_date ?? '',
      Currency: currency,
      Subtotal: subtotal,
      Tax: tax,
      Total: total,
    };
  });

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Journal_Entries');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'Document_Summary');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export function buildAccountingExportPayload(
  format: AccountingExportFormat,
  docs: AccountingExportDoc[]
): { filename: string; contentType: string; data: Buffer } {
  const stamp = new Date().toISOString().slice(0, 10);
  const prefix = docs.length === 1
    ? (docs[0].invoice_number || docs[0].filename).replace(/[^\w.-]/g, '_').slice(0, 48)
    : `invoicelens-batch-${docs.length}docs`;

  switch (format) {
    case 'tally_xml':
      return {
        filename: `${prefix}-tally-${stamp}.xml`,
        contentType: 'application/xml; charset=utf-8',
        data: Buffer.from(generateTallyXml(docs), 'utf8'),
      };
    case 'quickbooks_csv':
      return {
        filename: `${prefix}-quickbooks-${stamp}.csv`,
        contentType: 'text/csv; charset=utf-8',
        data: Buffer.from(generateQuickBooksCsv(docs), 'utf8'),
      };
    case 'journal_csv':
      return {
        filename: `${prefix}-journal-${stamp}.csv`,
        contentType: 'text/csv; charset=utf-8',
        data: Buffer.from(generateJournalCsv(docs), 'utf8'),
      };
    case 'journal_xlsx':
      return {
        filename: `${prefix}-journal-${stamp}.xlsx`,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        data: generateJournalWorkbookBuffer(docs),
      };
  }
}
