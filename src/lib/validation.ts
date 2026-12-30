import { normalizeCurrencyCode } from './format';
import type { ExtractedInvoice, ValidationCategory, ValidationSeverity } from './types';

export interface CandidateValidationIssue {
  category: ValidationCategory;
  severity: ValidationSeverity;
  field: string;
  message: string;
  expected_value: string | null;
  actual_value: string | null;
}

export interface ExistingInvoiceSummary {
  document_id: string;
  filename: string;
  invoice_number: string | null;
  supplier_name: string | null;
  total: number | null;
  invoice_date: string | null;
}

export interface ValidationOptions {
  numericTolerance?: number;
  confidenceThreshold?: number;
  qualityScore?: number | null;
  rawText?: string;
  existingInvoices?: ExistingInvoiceSummary[];
  currentDocumentId?: string;
  referenceDate?: Date;
}

export interface ValidationOutput {
  issues: CandidateValidationIssue[];
  needsManualReview: boolean;
  errorCount: number;
  warningCount: number;
}

export function normalizeIdentifier(value: string | null | undefined): string {
  if (!value) return '';
  return value.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function normalizeCompanyName(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .toLowerCase()
    .replace(/\b(inc|incorporated|llc|ltd|limited|corp|corporation|co|company|gmbh|plc|lp)\b\.?/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenOverlapSimilarity(a: string | null | undefined, b: string | null | undefined): number {
  const na = normalizeCompanyName(a);
  const nb = normalizeCompanyName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const setA = new Set(na.split(' ').filter(Boolean));
  const setB = new Set(nb.split(' ').filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersect = 0;
  for (const t of setA) {
    if (setB.has(t)) intersect++;
  }
  return intersect / Math.max(setA.size, setB.size);
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function isValidIsoOrParseableDate(dateStr: string): Date | null {
  const trimmed = dateStr.trim();
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  // Guard against absurd years
  const year = parsed.getUTCFullYear();
  if (year < 1990 || year > 2100) return null;
  return parsed;
}

function detectCurrencySymbolsInText(rawText?: string): string[] {
  if (!rawText) return [];
  const found = new Set<string>();
  if (/\bUSD\b|\bUS\$\b|\$\s?\d/.test(rawText)) found.add('USD');
  if (/\bEUR\b|€\s?\d|\d\s?€/.test(rawText)) found.add('EUR');
  if (/\bGBP\b|£\s?\d/.test(rawText)) found.add('GBP');
  if (/\bCAD\b/.test(rawText)) found.add('CAD');
  if (/\bAUD\b/.test(rawText)) found.add('AUD');
  if (/\bBDT\b|৳\s?\d|\d\s?৳|\bTk\.?\s?\d/i.test(rawText)) found.add('BDT');
  return Array.from(found);
}

/**
 * Deterministic financial validation engine.
 * Never fabricates missing values; emits explicit, auditable explanations.
 */
export function validateInvoiceExtraction(
  extraction: ExtractedInvoice,
  options: ValidationOptions = {}
): ValidationOutput {
  const tolerance = options.numericTolerance ?? 0.01;
  const confidenceThreshold = options.confidenceThreshold ?? 0.72;
  const refDate = options.referenceDate ?? new Date();
  const issues: CandidateValidationIssue[] = [];

  // 1. Missing required field detection
  const requiredStrings: Array<{ key: keyof ExtractedInvoice; label: string; severity: ValidationSeverity }> = [
    { key: 'invoice_number', label: 'Invoice Number', severity: 'error' },
    { key: 'invoice_date', label: 'Invoice Date', severity: 'warning' },
    { key: 'supplier_name', label: 'Supplier Name', severity: 'error' },
    { key: 'customer_name', label: 'Customer Name', severity: 'warning' },
    { key: 'currency', label: 'Currency', severity: 'warning' },
  ];

  for (const field of requiredStrings) {
    const val = extraction[field.key];
    if (val === null || val === undefined || (typeof val === 'string' && val.trim() === '')) {
      issues.push({
        category: 'missing_field',
        severity: field.severity,
        field: field.key,
        message: `${field.label} could not be extracted from the document and is set to null.`,
        expected_value: 'Non-empty value',
        actual_value: null,
      });
    }
  }

  const requiredNumbers: Array<{ key: 'subtotal' | 'tax' | 'total'; label: string; severity: ValidationSeverity }> = [
    { key: 'subtotal', label: 'Subtotal', severity: 'warning' },
    { key: 'tax', label: 'Tax', severity: 'info' },
    { key: 'total', label: 'Total', severity: 'error' },
  ];

  for (const field of requiredNumbers) {
    const val = extraction[field.key];
    if (val === null || val === undefined) {
      if (field.severity !== 'info') {
        issues.push({
          category: 'missing_field',
          severity: field.severity,
          field: field.key,
          message: `${field.label} is missing from the extracted record.`,
          expected_value: 'Valid numeric amount',
          actual_value: null,
        });
      }
      continue;
    }

    if (typeof val !== 'number' || !Number.isFinite(val)) {
      issues.push({
        category: 'invalid_numeric',
        severity: 'error',
        field: field.key,
        message: `${field.label} is not a finite valid number.`,
        expected_value: 'Finite decimal number',
        actual_value: String(val),
      });
    } else if (val < 0) {
      issues.push({
        category: 'invalid_numeric',
        severity: 'warning',
        field: field.key,
        message: `${field.label} is negative (${val.toFixed(2)}). Verify if this is a credit memo or extraction error.`,
        expected_value: '>= 0.00',
        actual_value: val.toFixed(2),
      });
    }
  }

  // 2. Date validation
  if (extraction.invoice_date) {
    const parsedDate = isValidIsoOrParseableDate(extraction.invoice_date);
    if (!parsedDate) {
      issues.push({
        category: 'date_invalid',
        severity: 'error',
        field: 'invoice_date',
        message: `Invoice date "${extraction.invoice_date}" is not a valid calendar date.`,
        expected_value: 'YYYY-MM-DD',
        actual_value: extraction.invoice_date,
      });
    } else {
      const daysAhead = (parsedDate.getTime() - refDate.getTime()) / (1000 * 60 * 60 * 24);
      if (daysAhead > 30) {
        issues.push({
          category: 'date_invalid',
          severity: 'warning',
          field: 'invoice_date',
          message: `Invoice date "${extraction.invoice_date}" is more than 30 days in the future.`,
          expected_value: `<= ${refDate.toISOString().slice(0, 10)}`,
          actual_value: extraction.invoice_date,
        });
      }
    }
  }

  // 3. Line item calculation verification
  const lineItems = extraction.line_items ?? [];
  let lineItemsSum = 0;
  let validLineAmounts = 0;

  for (let i = 0; i < lineItems.length; i++) {
    const item = lineItems[i];
    const rowField = `line_items[${i}]`;

    if (item.amount !== null && item.amount !== undefined) {
      if (!Number.isFinite(item.amount)) {
        issues.push({
          category: 'invalid_numeric',
          severity: 'error',
          field: `${rowField}.amount`,
          message: `Line item ${i + 1} has an invalid amount.`,
          expected_value: 'Finite decimal number',
          actual_value: String(item.amount),
        });
      } else {
        lineItemsSum += item.amount;
        validLineAmounts++;
      }
    }

    if (
      item.quantity !== null &&
      item.quantity !== undefined &&
      item.unit_price !== null &&
      item.unit_price !== undefined &&
      item.amount !== null &&
      item.amount !== undefined &&
      Number.isFinite(item.quantity) &&
      Number.isFinite(item.unit_price) &&
      Number.isFinite(item.amount)
    ) {
      const expectedAmount = round2(item.quantity * item.unit_price);
      const actualAmount = round2(item.amount);
      if (Math.abs(expectedAmount - actualAmount) > tolerance) {
        issues.push({
          category: 'line_item_mismatch',
          severity: 'error',
          field: `${rowField}.amount`,
          message: `Line item ${i + 1} ("${item.description ?? 'Untitled'}") calculation mismatch: ${item.quantity} × ${item.unit_price.toFixed(2)} = ${expectedAmount.toFixed(2)}, but extracted amount is ${actualAmount.toFixed(2)}.`,
          expected_value: expectedAmount.toFixed(2),
          actual_value: actualAmount.toFixed(2),
        });
      }
    }
  }

  // 4. Subtotal vs Sum of Line Items check
  if (
    lineItems.length > 0 &&
    validLineAmounts === lineItems.length &&
    extraction.subtotal !== null &&
    extraction.subtotal !== undefined &&
    Number.isFinite(extraction.subtotal)
  ) {
    const expectedSubtotal = round2(lineItemsSum);
    const actualSubtotal = round2(extraction.subtotal);
    if (Math.abs(expectedSubtotal - actualSubtotal) > tolerance) {
      issues.push({
        category: 'subtotal_mismatch',
        severity: 'error',
        field: 'subtotal',
        message: `Sum of ${lineItems.length} line items (${expectedSubtotal.toFixed(2)}) does not equal extracted subtotal (${actualSubtotal.toFixed(2)}). Variance: ${(actualSubtotal - expectedSubtotal).toFixed(2)}.`,
        expected_value: expectedSubtotal.toFixed(2),
        actual_value: actualSubtotal.toFixed(2),
      });
    }
  }

  // 5. Subtotal + Tax === Total check
  if (
    extraction.subtotal !== null &&
    extraction.subtotal !== undefined &&
    extraction.total !== null &&
    extraction.total !== undefined &&
    Number.isFinite(extraction.subtotal) &&
    Number.isFinite(extraction.total)
  ) {
    const taxValue = extraction.tax !== null && extraction.tax !== undefined && Number.isFinite(extraction.tax)
      ? extraction.tax
      : 0;
    const expectedTotal = round2(extraction.subtotal + taxValue);
    const actualTotal = round2(extraction.total);
    if (Math.abs(expectedTotal - actualTotal) > tolerance) {
      issues.push({
        category: 'total_mismatch',
        severity: 'error',
        field: 'total',
        message: `Subtotal (${extraction.subtotal.toFixed(2)}) + Tax (${taxValue.toFixed(2)}) = ${expectedTotal.toFixed(2)}, which conflicts with extracted Total (${actualTotal.toFixed(2)}). Variance: ${(actualTotal - expectedTotal).toFixed(2)}.`,
        expected_value: expectedTotal.toFixed(2),
        actual_value: actualTotal.toFixed(2),
      });
    }
  }

  // 6. Currency consistency checks
  const headerCurrency = normalizeCurrencyCode(extraction.currency);
  if (headerCurrency) {
    for (let i = 0; i < lineItems.length; i++) {
      const lineCurrency = normalizeCurrencyCode(lineItems[i].currency);
      if (lineCurrency && lineCurrency !== headerCurrency) {
        issues.push({
          category: 'currency_mismatch',
          severity: 'error',
          field: `line_items[${i}].currency`,
          message: `Line item ${i + 1} currency (${lineCurrency}) does not match invoice header currency (${headerCurrency}).`,
          expected_value: headerCurrency,
          actual_value: lineCurrency,
        });
      }
    }

    const detectedTextCurrencies = detectCurrencySymbolsInText(options.rawText);
    if (detectedTextCurrencies.length === 1 && detectedTextCurrencies[0] !== headerCurrency) {
      issues.push({
        category: 'currency_mismatch',
        severity: 'warning',
        field: 'currency',
        message: `Extracted currency (${headerCurrency}) differs from currency symbol detected in source text (${detectedTextCurrencies[0]}).`,
        expected_value: detectedTextCurrencies[0],
        actual_value: headerCurrency,
      });
    }
  }

  // 7. Duplicate invoice detection against existing documents
  const normInv = normalizeIdentifier(extraction.invoice_number);
  if (normInv && options.existingInvoices && options.existingInvoices.length > 0) {
    for (const existing of options.existingInvoices) {
      if (options.currentDocumentId && existing.document_id === options.currentDocumentId) {
        continue;
      }
      const existingNormInv = normalizeIdentifier(existing.invoice_number);
      if (!existingNormInv) continue;

      if (existingNormInv === normInv) {
        const supplierSim = tokenOverlapSimilarity(extraction.supplier_name, existing.supplier_name);
        const totalMatch =
          extraction.total !== null &&
          existing.total !== null &&
          Math.abs(extraction.total - existing.total) <= tolerance;

        if (supplierSim >= 0.5 || totalMatch || (!extraction.supplier_name && !existing.supplier_name)) {
          issues.push({
            category: 'duplicate_invoice',
            severity: 'error',
            field: 'invoice_number',
            message: `Potential duplicate invoice "${extraction.invoice_number}" matches existing document "${existing.filename}"${totalMatch ? ' with identical total amount' : ''}.`,
            expected_value: 'Unique invoice number per supplier',
            actual_value: `${extraction.invoice_number} (also in ${existing.filename})`,
          });
          break;
        }
      }
    }
  }

  // 8. Low confidence & poor image quality review flags
  if (
    extraction.overall_confidence !== null &&
    extraction.overall_confidence !== undefined &&
    extraction.overall_confidence < confidenceThreshold
  ) {
    issues.push({
      category: 'low_confidence',
      severity: 'warning',
      field: 'overall_confidence',
      message: `Overall extraction confidence (${Math.round(extraction.overall_confidence * 100)}%) is below the manual review threshold (${Math.round(confidenceThreshold * 100)}%).`,
      expected_value: `>= ${Math.round(confidenceThreshold * 100)}%`,
      actual_value: `${Math.round(extraction.overall_confidence * 100)}%`,
    });
  }

  if (options.qualityScore !== null && options.qualityScore !== undefined && options.qualityScore < 0.5) {
    issues.push({
      category: 'poor_image_quality',
      severity: 'warning',
      field: 'quality_score',
      message: `Source scan/image quality score (${Math.round(options.qualityScore * 100)}%) is low. Preprocessing was applied; manually verify OCR fields.`,
      expected_value: '>= 50%',
      actual_value: `${Math.round(options.qualityScore * 100)}%`,
    });
  }

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;
  const needsManualReview = errorCount > 0 || warningCount > 0;

  return { issues, needsManualReview, errorCount, warningCount };
}
