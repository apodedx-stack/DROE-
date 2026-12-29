import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ATTACHMENT_LIMITS,
  buildEngineAttachmentContext,
  classifyAndValidateAttachmentFile,
  formatDuration,
  formatFileSize,
} from '../attachmentHelpers.ts';

test('formatFileSize and formatDuration format bytes and video/audio durations cleanly', () => {
  assert.equal(formatFileSize(0), '0 B');
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(1536), '1.5 KB');
  assert.equal(formatFileSize(2 * 1024 * 1024), '2.0 MB');
  assert.equal(formatDuration(0), '00:00');
  assert.equal(formatDuration(9), '00:09');
  assert.equal(formatDuration(125), '02:05');
});

test('classifyAndValidateAttachmentFile accepts valid images, videos, and PDFs and blocks wrong types, empty files, executables, and oversized files', () => {
  const img = classifyAndValidateAttachmentFile(
    { name: 'photo.png', type: 'image/png', size: 120_000 },
    'image'
  );
  assert.deepEqual(img, { ok: true, category: 'image' });

  const vid = classifyAndValidateAttachmentFile(
    { name: 'clip.mp4', type: 'video/mp4', size: 12 * 1024 * 1024 },
    'video'
  );
  assert.deepEqual(vid, { ok: true, category: 'video' });

  const pdf = classifyAndValidateAttachmentFile(
    { name: 'report.pdf', type: 'application/pdf', size: 400_000 },
    'pdf'
  );
  assert.deepEqual(pdf, { ok: true, category: 'pdf' });

  const wrongCat = classifyAndValidateAttachmentFile(
    { name: 'photo.png', type: 'image/png', size: 1000 },
    'pdf'
  );
  assert.equal(wrongCat.ok, false);

  const exe = classifyAndValidateAttachmentFile({
    name: 'malware.exe',
    type: 'application/octet-stream',
    size: 5000,
  });
  assert.equal(exe.ok, false);

  const empty = classifyAndValidateAttachmentFile(
    { name: 'empty.pdf', type: 'application/pdf', size: 0 },
    'pdf'
  );
  assert.equal(empty.ok, false);

  const bigImg = classifyAndValidateAttachmentFile(
    {
      name: 'huge.jpg',
      type: 'image/jpeg',
      size: ATTACHMENT_LIMITS.maxImageBytes + 1,
    },
    'image'
  );
  assert.equal(bigImg.ok, false);

  const bigPdf = classifyAndValidateAttachmentFile(
    {
      name: 'huge.pdf',
      type: 'application/pdf',
      size: ATTACHMENT_LIMITS.maxPdfBytes + 1,
    },
    'pdf'
  );
  assert.equal(bigPdf.ok, false);

  const bigVid = classifyAndValidateAttachmentFile(
    {
      name: 'huge.mp4',
      type: 'video/mp4',
      size: ATTACHMENT_LIMITS.maxVideoBytes + 1,
    },
    'video'
  );
  assert.equal(bigVid.ok, false);
});

test('buildEngineAttachmentContext keeps PDF extracted text and clearly marks local-only videos without claiming analysis', () => {
  const pdfCtx = buildEngineAttachmentContext({
    id: 'doc.pdf::100',
    category: 'pdf',
    filename: 'doc.pdf',
    mimeType: 'application/pdf',
    byteLength: 100,
    extracted: {
      filename: 'doc.pdf',
      fileType: 'pdf',
      mimeType: 'application/pdf',
      byteLength: 100,
      extractedText: 'محتوى فعلي مستخرج من ملف PDF',
      truncated: false,
      warnings: [],
      untrustedNotice: 'notice',
    },
    status: 'extracted',
    statusNoteAr: 'ok',
  });
  assert.equal(pdfCtx.fileType, 'pdf');
  assert.equal(pdfCtx.extractedText, 'محتوى فعلي مستخرج من ملف PDF');

  const vidCtx = buildEngineAttachmentContext({
    id: 'demo.mp4::2048',
    category: 'video',
    filename: 'demo.mp4',
    mimeType: 'video/mp4',
    byteLength: 2048,
    durationSec: 65,
    width: 1280,
    height: 720,
    status: 'local_preview_only',
    statusNoteAr: 'local',
  });
  assert.equal(vidCtx.fileType, 'video');
  assert.match(vidCtx.extractedText, /01:05/);
  assert.match(vidCtx.extractedText, /1280×720/);
  assert.match(vidCtx.extractedText, /لم يُرفع|لم يُحلّل/);
});
