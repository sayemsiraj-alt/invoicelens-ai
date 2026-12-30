import path from 'node:path';

export interface ParsedEmailAttachment {
  filename: string;
  contentType: string;
  size: number;
  content: Buffer;
}

export interface ParsedEmailResult {
  messageId: string | null;
  from: string | null;
  to: string | null;
  subject: string | null;
  date: string | null;
  bodyText: string;
  attachments: ParsedEmailAttachment[];
  unsupportedAttachments: string[];
}

const SUPPORTED_ATTACHMENT_EXTS = new Set([
  '.pdf',
  '.jpg',
  '.jpeg',
  '.png',
  '.tif',
  '.tiff',
  '.xlsx',
  '.xls',
  '.csv',
]);

function decodeRfc2047Word(input: string): string {
  return input.replace(/=\?([^?]+)\?([BQ])\?([^?]+)\?=/gi, (_match, _charset, encoding, data) => {
    try {
      if (encoding.toUpperCase() === 'B') {
        return Buffer.from(data, 'base64').toString('utf8');
      }
      const qp = data.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_m: string, hex: string) =>
        String.fromCharCode(parseInt(hex, 16))
      );
      return Buffer.from(qp, 'latin1').toString('utf8');
    } catch {
      return _match;
    }
  });
}

function parseHeaders(rawHeaders: string): Map<string, string> {
  const unfolded = rawHeaders.replace(/\r?\n[ \t]+/g, ' ');
  const map = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = decodeRfc2047Word(line.slice(idx + 1).trim());
    map.set(key, val);
  }
  return map;
}

function parseHeaderParam(headerVal: string | undefined, paramName: string): string | null {
  if (!headerVal) return null;
  const regex = new RegExp(`(?:^|;)\\s*${paramName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^;\\s]+))`, 'i');
  const match = regex.exec(headerVal);
  if (!match) return null;
  return decodeRfc2047Word((match[1] ?? match[2] ?? match[3] ?? '').trim()) || null;
}

function decodeQuotedPrintable(input: string): Buffer {
  const softJoined = input.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < softJoined.length; i++) {
    const ch = softJoined[i];
    if (ch === '=' && i + 2 < softJoined.length && /^[0-9A-Fa-f]{2}$/.test(softJoined.slice(i + 1, i + 3))) {
      bytes.push(parseInt(softJoined.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(softJoined.charCodeAt(i) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

function decodeBodyByTransferEncoding(rawBody: string, encoding: string | undefined): Buffer {
  const enc = (encoding ?? '').trim().toLowerCase();
  if (enc === 'base64') {
    const cleaned = rawBody.replace(/[^A-Za-z0-9+/=]/g, '');
    return Buffer.from(cleaned, 'base64');
  }
  if (enc === 'quoted-printable') {
    return decodeQuotedPrintable(rawBody);
  }
  return Buffer.from(rawBody, 'utf8');
}

function splitHeaderAndBody(raw: string): { headerBlock: string; body: string } {
  const crlfIdx = raw.indexOf('\r\n\r\n');
  const lfIdx = raw.indexOf('\n\n');
  if (crlfIdx !== -1 && (lfIdx === -1 || crlfIdx < lfIdx)) {
    return { headerBlock: raw.slice(0, crlfIdx), body: raw.slice(crlfIdx + 4) };
  }
  if (lfIdx !== -1) {
    return { headerBlock: raw.slice(0, lfIdx), body: raw.slice(lfIdx + 2) };
  }
  return { headerBlock: raw, body: '' };
}

function sanitizeAttachmentName(name: string): string {
  const base = path.basename(name).replace(/[^\w.\- ()]/g, '_').slice(0, 160);
  return base || 'attachment.bin';
}

function inferExtFromMime(mimeType: string): string {
  const clean = mimeType.toLowerCase().split(';')[0].trim();
  if (clean === 'application/pdf') return '.pdf';
  if (clean === 'image/jpeg' || clean === 'image/jpg') return '.jpg';
  if (clean === 'image/png') return '.png';
  if (clean === 'image/tiff') return '.tiff';
  if (clean === 'text/csv') return '.csv';
  if (clean === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return '.xlsx';
  if (clean === 'application/vnd.ms-excel') return '.xls';
  return '';
}

function walkMimePart(
  rawPart: string,
  state: {
    textParts: string[];
    attachments: ParsedEmailAttachment[];
    unsupportedAttachments: string[];
  },
  depth = 0
): void {
  if (depth > 8) return;
  const { headerBlock, body } = splitHeaderAndBody(rawPart);
  const headers = parseHeaders(headerBlock);
  const contentType = headers.get('content-type') ?? 'text/plain';
  const mime = contentType.split(';')[0].trim().toLowerCase();
  const disposition = headers.get('content-disposition') ?? '';
  const encoding = headers.get('content-transfer-encoding');

  if (mime.startsWith('multipart/')) {
    const boundary = parseHeaderParam(contentType, 'boundary');
    if (!boundary) return;
    const marker = `--${boundary}`;
    const sections = body.split(marker);
    for (let i = 1; i < sections.length; i++) {
      let chunk = sections[i];
      if (chunk.startsWith('--')) break; // closing boundary
      chunk = chunk.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
      if (chunk.trim()) {
        walkMimePart(chunk, state, depth + 1);
      }
    }
    return;
  }

  const filenameRaw =
    parseHeaderParam(disposition, 'filename') ?? parseHeaderParam(contentType, 'name');
  const isAttachment =
    disposition.toLowerCase().includes('attachment') ||
    Boolean(filenameRaw) ||
    (!mime.startsWith('text/') && mime !== 'application/octet-stream');

  if (isAttachment || filenameRaw) {
    let filename = filenameRaw ? sanitizeAttachmentName(filenameRaw) : '';
    if (!filename) {
      const ext = inferExtFromMime(mime);
      if (ext) filename = `email-attachment-${state.attachments.length + 1}${ext}`;
    }
    if (filename) {
      let ext = path.extname(filename).toLowerCase();
      if (!ext) {
        ext = inferExtFromMime(mime);
        if (ext) filename = `${filename}${ext}`;
      }
      if (SUPPORTED_ATTACHMENT_EXTS.has(ext)) {
        const buf = decodeBodyByTransferEncoding(body, encoding);
        if (buf.length > 0) {
          state.attachments.push({
            filename,
            contentType: mime,
            size: buf.length,
            content: buf,
          });
        }
      } else {
        state.unsupportedAttachments.push(filename);
      }
      return;
    }
  }

  if (mime === 'text/plain') {
    const decoded = decodeBodyByTransferEncoding(body, encoding).toString('utf8').trim();
    if (decoded) state.textParts.push(decoded);
  }
}

/**
 * Pure RFC-2822 / MIME parser for .eml invoice emails.
 * Extracts email metadata, plain-text body, and invoice file attachments (PDF, images, Excel, CSV).
 */
export function parseEmlBuffer(buffer: Buffer): ParsedEmailResult {
  const raw = buffer.toString('latin1');
  const { headerBlock } = splitHeaderAndBody(raw);
  const headers = parseHeaders(headerBlock);

  const messageId = headers.get('message-id') ?? null;
  const from = headers.get('from') ?? null;
  const to = headers.get('to') ?? null;
  const subject = headers.get('subject') ?? null;
  const date = headers.get('date') ?? null;

  if (!from && !subject && !headers.has('content-type') && !headers.has('date')) {
    throw new Error('File does not contain valid RFC-2822 email headers (From, Subject, or Content-Type).');
  }

  const state = {
    textParts: [] as string[],
    attachments: [] as ParsedEmailAttachment[],
    unsupportedAttachments: [] as string[],
  };

  walkMimePart(raw, state, 0);

  return {
    messageId,
    from,
    to,
    subject,
    date,
    bodyText: state.textParts.join('\n\n').slice(0, 10_000),
    attachments: state.attachments,
    unsupportedAttachments: state.unsupportedAttachments,
  };
}
