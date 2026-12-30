import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEmlBuffer } from './emailParser';

test('parseEmlBuffer decodes multipart base64 invoice PDF + skips unsupported extensions', () => {
  const boundary = '----=_Part_123456_7890';
  const fakePdf = Buffer.from('%PDF-1.7\n%invoice payload\n').toString('base64');
  const fakeExe = Buffer.from('MZfake-binary').toString('base64');

  const rawEml = [
    'From: "Apex Billing" <billing@apex.example>',
    'Subject: =?UTF-8?B?SW52b2ljZSBJbnZvaWNlLTEwMQ==?= October',
    'Date: Tue, 01 Dec 2026 10:15:00 +0000',
    'Message-ID: <msg-101@apex.example>',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="utf-8"',
    '',
    'Please find attached invoice.',
    `--${boundary}`,
    'Content-Type: application/pdf; name="invoice_101.pdf"',
    'Content-Transfer-Encoding: base64',
    'Content-Disposition: attachment; filename="invoice_101.pdf"',
    '',
    fakePdf,
    `--${boundary}`,
    'Content-Type: application/octet-stream; name="malware.exe"',
    'Content-Transfer-Encoding: base64',
    'Content-Disposition: attachment; filename="malware.exe"',
    '',
    fakeExe,
    `--${boundary}--`,
    '',
  ].join('\r\n');

  const parsed = parseEmlBuffer(Buffer.from(rawEml, 'utf8'));
  assert.equal(parsed.from, '"Apex Billing" <billing@apex.example>');
  assert.equal(parsed.subject, 'Invoice Invoice-101 October');
  assert.equal(parsed.messageId, '<msg-101@apex.example>');
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.attachments[0].filename, 'invoice_101.pdf');
  assert.ok(parsed.attachments[0].content.subarray(0, 5).toString('ascii') === '%PDF-');
  assert.deepEqual(parsed.unsupportedAttachments, ['malware.exe']);
});

test('parseEmlBuffer throws on non-email input without header-body split', () => {
  assert.throws(() => parseEmlBuffer(Buffer.from('not-an-eml-file')), /RFC-2822 email headers/);
});
