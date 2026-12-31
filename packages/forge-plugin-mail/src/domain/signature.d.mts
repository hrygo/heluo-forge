export declare const SIGNATURE_DELIMITER: string;
export declare function findSignatureMarkerInText(rawText: string): { index: number; contentStart: number } | null;
export declare function stripSignatureFromText(rawText: string): string;
export declare function applySignatureToText(rawText: string, signatureText?: string): string;
export declare function stripSignatureFromHtml(rawHtml: string): string;
export declare function applySignatureToHtml(rawHtml: string, signatureText?: string): string;
