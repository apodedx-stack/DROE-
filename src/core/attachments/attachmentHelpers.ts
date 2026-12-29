import type {
  EngineAttachmentContextInput,
  ExtractedAttachmentPayload,
} from '../engine/AIEnginePort';

export type AttachmentCategory = 'image' | 'video' | 'pdf' | 'document';

export interface ComposerAttachmentItem {
  id: string;
  category: AttachmentCategory;
  filename: string;
  mimeType: string;
  byteLength: number;
  /** Client-only object URL for local image/video preview (always revoked on remove/clear/unmount) */
  previewUrl?: string;
  /** Optional video metadata read safely inside the browser without uploading video bytes */
  durationSec?: number;
  width?: number;
  height?: number;
  /** Present when validated/extracted by /api/engine/files/extract */
  extracted?: ExtractedAttachmentPayload;
  /** Honest processing status shown in UI */
  status: 'extracted' | 'metadata_only' | 'local_preview_only';
  statusNoteAr: string;
}

export const ATTACHMENT_LIMITS = {
  maxCount: 4, // Aligned with ENGINE_INPUT_LIMITS.maxAttachmentItems
  maxImageBytes: 5 * 1024 * 1024, // 5 MB (matches FILE_ANALYZER_LIMITS.maxBytes)
  maxPdfBytes: 5 * 1024 * 1024, // 5 MB (matches FILE_ANALYZER_LIMITS.maxBytes)
  maxDocumentBytes: 5 * 1024 * 1024, // 5 MB
  maxVideoBytes: 50 * 1024 * 1024, // 50 MB local preview only (never uploaded)
} as const;

const DISALLOWED_EXTENSIONS = new Set([
  'exe',
  'dll',
  'bat',
  'cmd',
  'sh',
  'msi',
  'ps1',
  'vbs',
  'jar',
  'apk',
  'app',
  'dmg',
  'com',
]);

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp']);
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'm4v', 'mkv', 'ogv']);

const DOCUMENT_EXTENSIONS = new Set([
  'docx',
  'xlsx',
  'xls',
  'csv',
  'txt',
  'md',
  'json',
  'log',
]);

function getExtension(filename: string): string {
  const clean = filename.split(/[/\\]/).pop() ?? '';
  const idx = clean.lastIndexOf('.');
  return idx >= 0 ? clean.slice(idx + 1).toLowerCase() : '';
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function classifyAndValidateAttachmentFile(
  file: { name: string; type: string; size: number },
  expectedCategory?: AttachmentCategory
):
  | { ok: true; category: AttachmentCategory }
  | { ok: false; errorAr: string } {
  const name = (file.name || '').trim();
  const mime = (file.type || '').trim().toLowerCase();
  const ext = getExtension(name);

  if (!name) {
    return { ok: false, errorAr: 'اسم الملف غير صالح.' };
  }
  if (DISALLOWED_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      errorAr: `تم رفض "${name}": الملفات التنفيذية غير مسموح بها لأسباب أمنية.`,
    };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, errorAr: `الملف "${name}" فارغ.` };
  }

  const isImage = IMAGE_EXTENSIONS.has(ext) || IMAGE_MIMES.has(mime);
  const isVideo = VIDEO_EXTENSIONS.has(ext) || mime.startsWith('video/');
  const isPdf = ext === 'pdf' || mime === 'application/pdf';
  const isDocument =
    DOCUMENT_EXTENSIONS.has(ext) ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    mime.startsWith('text/') ||
    mime === 'application/json';

  if (expectedCategory === 'image' && !isImage) {
    return {
      ok: false,
      errorAr: `الملف "${name}" ليس صورة مدعومة. الصيغ المدعومة: PNG, JPEG, WEBP.`,
    };
  }
  if (expectedCategory === 'video' && !isVideo) {
    return {
      ok: false,
      errorAr: `الملف "${name}" ليس مقطع فيديو مدعوماً. الصيغ المدعومة: MP4, WEBM, MOV, MKV, OGV.`,
    };
  }
  if (expectedCategory === 'pdf' && !isPdf) {
    return {
      ok: false,
      errorAr: `الملف "${name}" ليس ملف PDF صالحاً.`,
    };
  }

  if (isImage) {
    if (file.size > ATTACHMENT_LIMITS.maxImageBytes) {
      return {
        ok: false,
        errorAr: `الصورة "${name}" (${formatFileSize(file.size)}) تتجاوز الحد الأقصى المسموح (5 MB).`,
      };
    }
    return { ok: true, category: 'image' };
  }

  if (isVideo) {
    if (file.size > ATTACHMENT_LIMITS.maxVideoBytes) {
      return {
        ok: false,
        errorAr: `الفيديو "${name}" (${formatFileSize(file.size)}) يتجاوز الحد الأقصى للمعاينة المحلية (50 MB).`,
      };
    }
    return { ok: true, category: 'video' };
  }

  if (isPdf) {
    if (file.size > ATTACHMENT_LIMITS.maxPdfBytes) {
      return {
        ok: false,
        errorAr: `ملف PDF "${name}" (${formatFileSize(file.size)}) يتجاوز الحد الأقصى المسموح (5 MB).`,
      };
    }
    return { ok: true, category: 'pdf' };
  }

  if (isDocument) {
    if (file.size > ATTACHMENT_LIMITS.maxDocumentBytes) {
      return {
        ok: false,
        errorAr: `المستند "${name}" (${formatFileSize(file.size)}) يتجاوز الحد الأقصى المسموح (5 MB).`,
      };
    }
    return { ok: true, category: 'document' };
  }

  return {
    ok: false,
    errorAr: `نوع الملف "${name}" غير مدعوم حالياً. يمكنك إرفاق صور (PNG/JPEG/WEBP) أو فيديو (MP4/WEBM/MOV) أو ملفات PDF ومستندات نصية.`,
  };
}

export function buildEngineAttachmentContext(
  item: ComposerAttachmentItem
): EngineAttachmentContextInput {
  if (item.extracted) {
    return {
      filename: item.extracted.filename,
      fileType: item.extracted.fileType,
      extractedText: item.extracted.extractedText,
    };
  }

  if (item.category === 'video') {
    const metaParts = [
      `الحجم: ${formatFileSize(item.byteLength)}`,
      `الصيغة: ${item.mimeType || 'video'}`,
    ];
    if (typeof item.durationSec === 'number' && Number.isFinite(item.durationSec)) {
      metaParts.push(`المدة: ${formatDuration(item.durationSec)}`);
    }
    if (item.width && item.height) {
      metaParts.push(`الأبعاد: ${item.width}×${item.height}`);
    }
    return {
      filename: item.filename,
      fileType: 'video',
      extractedText: `مرفق فيديو للمعاينة المحلية فقط (${metaParts.join(' · ')}). لم يُرفع ملف الفيديو إلى الخادم ولم يُحلّل محتواه لعدم توفر خدمة معالجة فيديو خلفية حالياً.`,
    };
  }

  return {
    filename: item.filename,
    fileType: item.category,
    extractedText: item.statusNoteAr,
  };
}

export function buildAttachmentItemId(file: { name: string; size: number }): string {
  return `${file.name}::${file.size}`;
}
