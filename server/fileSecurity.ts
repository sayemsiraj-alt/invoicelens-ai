import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DocumentType } from '../src/lib/types';

export const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.jpg',
  '.jpeg',
  '.png',
  '.tif',
  '.tiff',
  '.xlsx',
  '.xls',
  '.csv',
  '.eml',
]);

export const MIME_BY_TYPE: Record<DocumentType, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  png: 'image/png',
  tiff: 'image/tiff',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  csv: 'text/csv',
  eml: 'message/rfc822',
  unknown: 'application/octet-stream',
};

export interface FileInspectionResult {
  valid: boolean;
  fileType: DocumentType;
  mimeType: string;
  sha256: string;
  errorCode: string | null;
  errorMessage: string | null;
  mimeWarning?: string | null;
}

export function isMimeConsistentWithType(fileType: DocumentType, declaredMime?: string | null): boolean {
  if (!declaredMime) return true;
  const normalized = declaredMime.toLowerCase().split(';')[0].trim();
  if (!normalized || normalized === 'application/octet-stream' || normalized === 'binary/octet-stream') {
    return true;
  }
  const allowed: Record<DocumentType, string[]> = {
    pdf: ['application/pdf', 'application/x-pdf'],
    jpg: ['image/jpeg', 'image/jpg', 'image/pjpeg'],
    png: ['image/png', 'image/x-png'],
    tiff: ['image/tiff', 'image/tif', 'image/x-tiff'],
    xlsx: [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/zip',
      'application/x-zip-compressed',
    ],
    xls: [
      'application/vnd.ms-excel',
      'application/excel',
      'application/x-excel',
      'application/x-msexcel',
      'text/xml',
      'application/xml',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ],
    csv: ['text/csv', 'text/plain', 'application/csv', 'application/vnd.ms-excel'],
    eml: ['message/rfc822', 'text/plain', 'application/eml', 'application/octet-stream'],
    unknown: [],
  };
  return allowed[fileType]?.includes(normalized) ?? false;
}

export function getDataDir(): string {
  const configured = process.env.DATA_DIR?.trim();
  const base = configured ? path.resolve(configured) : path.resolve(process.cwd(), 'data');
  fs.mkdirSync(base, { recursive: true });
  return base;
}

export function getUploadsDir(): string {
  const dir = path.resolve(getDataDir(), 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function resolveSafeUploadPath(storedFilename: string): string {
  const baseDir = getUploadsDir();
  const safeBase = path.basename(storedFilename);
  const resolved = path.resolve(baseDir, safeBase);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid file path outside upload directory.');
  }
  return resolved;
}

export function sanitizeDisplayFilename(name: string): string {
  const base = path.basename(name || 'document');
  return base.replace(/[^\w.\- ()]/g, '_').slice(0, 180) || 'document';
}

export function generateStoredFilename(originalName: string): string {
  const ext = path.extname(originalName).toLowerCase();
  const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : '.bin';
  return `${crypto.randomUUID()}${safeExt}`;
}

export function detectTypeFromExtension(filename: string): DocumentType {
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case '.pdf':
      return 'pdf';
    case '.jpg':
    case '.jpeg':
      return 'jpg';
    case '.png':
      return 'png';
    case '.tif':
    case '.tiff':
      return 'tiff';
    case '.xlsx':
      return 'xlsx';
    case '.xls':
      return 'xls';
    case '.csv':
      return 'csv';
    case '.eml':
      return 'eml';
    default:
      return 'unknown';
  }
}

export function computeSha256(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function readHeaderBytes(filePath: string, length = 32): Buffer {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(length);
    const bytesRead = fs.readSync(fd, buf, 0, length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

function hasBinaryNulls(buf: Buffer): boolean {
  let nulls = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0) nulls++;
  }
  return nulls > Math.max(2, buf.length * 0.05);
}

/**
 * Validates file existence, size, extension, and binary magic bytes to catch
 * corrupted, truncated, empty, or spoofed files before expensive processing.
 */
export function inspectUploadedFile(
  filePath: string,
  originalName: string,
  maxBytes: number
): FileInspectionResult {
  const extType = detectTypeFromExtension(originalName);
  const sha256 = fs.existsSync(filePath) ? computeSha256(filePath) : '';

  if (extType === 'unknown') {
    return {
      valid: false,
      fileType: 'unknown',
      mimeType: MIME_BY_TYPE.unknown,
      sha256,
      errorCode: 'UNSUPPORTED_TYPE',
      errorMessage: `Unsupported file format "${path.extname(originalName) || 'none'}". Allowed: PDF, JPG, PNG, TIFF, XLSX, XLS, CSV, EML.`,
    };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return {
      valid: false,
      fileType: extType,
      mimeType: MIME_BY_TYPE[extType],
      sha256,
      errorCode: 'FILE_MISSING',
      errorMessage: 'Uploaded file could not be read from storage.',
    };
  }

  if (stat.size === 0) {
    return {
      valid: false,
      fileType: extType,
      mimeType: MIME_BY_TYPE[extType],
      sha256,
      errorCode: 'EMPTY_FILE',
      errorMessage: 'The uploaded file is empty (0 bytes) and cannot be processed.',
    };
  }

  if (stat.size > maxBytes) {
    return {
      valid: false,
      fileType: extType,
      mimeType: MIME_BY_TYPE[extType],
      sha256,
      errorCode: 'FILE_TOO_LARGE',
      errorMessage: `File exceeds the maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
    };
  }

  const header = readHeaderBytes(filePath, 64);

  if (extType === 'pdf') {
    const ascii = header.toString('ascii');
    if (!ascii.includes('%PDF-')) {
      return {
        valid: false,
        fileType: 'pdf',
        mimeType: MIME_BY_TYPE.pdf,
        sha256,
        errorCode: 'CORRUPTED_PDF',
        errorMessage: 'File does not contain a valid PDF header (%PDF-). The file appears corrupted or mislabeled.',
      };
    }
    if (stat.size < 64) {
      return {
        valid: false,
        fileType: 'pdf',
        mimeType: MIME_BY_TYPE.pdf,
        sha256,
        errorCode: 'TRUNCATED_PDF',
        errorMessage: 'PDF file is truncated and missing document structure.',
      };
    }
  } else if (extType === 'jpg') {
    if (header.length < 3 || header[0] !== 0xff || header[1] !== 0xd8 || header[2] !== 0xff) {
      return {
        valid: false,
        fileType: 'jpg',
        mimeType: MIME_BY_TYPE.jpg,
        sha256,
        errorCode: 'CORRUPTED_IMAGE',
        errorMessage: 'File does not have a valid JPEG signature (FF D8 FF).',
      };
    }
  } else if (extType === 'png') {
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (header.length < 8 || !header.subarray(0, 8).equals(pngSig)) {
      return {
        valid: false,
        fileType: 'png',
        mimeType: MIME_BY_TYPE.png,
        sha256,
        errorCode: 'CORRUPTED_IMAGE',
        errorMessage: 'File does not have a valid PNG signature.',
      };
    }
  } else if (extType === 'tiff') {
    const isLittle =
      header.length >= 4 && header[0] === 0x49 && header[1] === 0x49 && header[2] === 0x2a && header[3] === 0x00;
    const isBig =
      header.length >= 4 && header[0] === 0x4d && header[1] === 0x4d && header[2] === 0x00 && header[3] === 0x2a;
    if (!isLittle && !isBig) {
      return {
        valid: false,
        fileType: 'tiff',
        mimeType: MIME_BY_TYPE.tiff,
        sha256,
        errorCode: 'CORRUPTED_IMAGE',
        errorMessage: 'File does not have a valid TIFF header (II* or MM*).',
      };
    }
  } else if (extType === 'xlsx') {
    // OOXML (.xlsx) is a ZIP container starting with PK\x03\x04
    const isZip = header.length >= 4 && header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x03 && header[3] === 0x04;
    if (!isZip) {
      return {
        valid: false,
        fileType: 'xlsx',
        mimeType: MIME_BY_TYPE.xlsx,
        sha256,
        errorCode: 'CORRUPTED_SPREADSHEET',
        errorMessage: 'XLSX file is not a valid OpenXML ZIP archive.',
      };
    }
  } else if (extType === 'xls') {
    // Legacy Excel OLE2 compound binary header D0 CF 11 E0 A1 B1 1A E1
    const isOle =
      header.length >= 8 &&
      header[0] === 0xd0 &&
      header[1] === 0xcf &&
      header[2] === 0x11 &&
      header[3] === 0xe0;
    // Also accept SpreadsheetML XML or ZIP saved with .xls extension
    const isXmlOrZip =
      (header[0] === 0x50 && header[1] === 0x4b) ||
      header.toString('utf8').trimStart().startsWith('<');
    if (!isOle && !isXmlOrZip) {
      return {
        valid: false,
        fileType: 'xls',
        mimeType: MIME_BY_TYPE.xls,
        sha256,
        errorCode: 'CORRUPTED_SPREADSHEET',
        errorMessage: 'XLS file does not have a valid Excel binary or XML header.',
      };
    }
  } else if (extType === 'csv') {
    const sample = readHeaderBytes(filePath, 1024);
    if (hasBinaryNulls(sample)) {
      return {
        valid: false,
        fileType: 'csv',
        mimeType: MIME_BY_TYPE.csv,
        sha256,
        errorCode: 'CORRUPTED_CSV',
        errorMessage: 'CSV file contains binary null bytes and does not appear to be valid text.',
      };
    }
  } else if (extType === 'eml') {
    const sample = readHeaderBytes(filePath, 2048);
    if (hasBinaryNulls(sample)) {
      return {
        valid: false,
        fileType: 'eml',
        mimeType: MIME_BY_TYPE.eml,
        sha256,
        errorCode: 'CORRUPTED_EML',
        errorMessage: 'EML file contains binary null bytes and does not appear to be valid RFC-2822 email text.',
      };
    }
  }

  return {
    valid: true,
    fileType: extType,
    mimeType: MIME_BY_TYPE[extType],
    sha256,
    errorCode: null,
    errorMessage: null,
  };
}
