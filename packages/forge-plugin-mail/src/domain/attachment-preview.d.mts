export declare const MAX_ATTACHMENT_DOWNLOAD_BYTES: number;
export declare const MAX_TEXT_PREVIEW_BYTES: number;
export declare const MAX_STRUCTURED_TEXT_PREVIEW_BYTES: number;
export declare const MAX_OFFICE_PREVIEW_BYTES: number;
export declare const MAX_MEDIA_PREVIEW_BYTES: number;
export declare const DOCX_MIME: string;
export declare const XLSX_MIME: string;
export declare const PPTX_MIME: string;
export declare const DOC_MIME: string;
export declare const XLS_MIME: string;
export declare const PPT_MIME: string;
export declare const OFFICE_PREVIEW_MIMES: Set<string>;
export declare const LEGACY_OFFICE_PREVIEW_MIMES: Set<string>;
export declare const ALL_OFFICE_PREVIEW_MIMES: Set<string>;
export declare const RASTER_IMAGE_MIMES: Set<string>;
export declare const TEXT_PREVIEW_MIMES: Set<string>;
export declare const INLINE_PREVIEW_MIMES: Set<string>;

export type AttachmentPreviewKind =
  | 'image'
  | 'pdf'
  | 'doc'
  | 'xls'
  | 'ppt'
  | 'docx'
  | 'xlsx'
  | 'pptx'
  | 'csv'
  | 'markdown'
  | 'text'
  | 'none';
export type AttachmentPreviewBlockReason =
  | 'exceeds_download_limit'
  | 'too_large_for_preview'
  | 'unsupported_type'
  | null;

export interface AttachmentPreviewClassification {
  previewable: boolean;
  kind: AttachmentPreviewKind;
  mime: string;
  reason: AttachmentPreviewBlockReason;
  supportsHighFidelity?: boolean;
  requiresOfficeKit?: boolean;
}

export declare function sniffBinaryMime(input: Uint8Array | ArrayBuffer | null | undefined): string | null;
export declare function looksLikeActiveMarkup(input: Uint8Array | ArrayBuffer | null | undefined): boolean;
export declare function inferAttachmentMime(fileName: string, declaredMime?: string): string;
export declare function classifyAttachmentPreview(attachment: {
  fileName?: string;
  mimeType?: string;
  byteSize?: number;
}): AttachmentPreviewClassification;
