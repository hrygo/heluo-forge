declare module '*.css' {
  const css: string;
  export default css;
}

declare module '*/draft-warnings.mjs' {
  export interface DraftWarning {
    code: 'EMPTY_SUBJECT' | 'MISSING_ATTACHMENT' | 'LARGE_AUDIENCE' | 'EXTERNAL_RECIPIENT';
    severity: 'warn';
    message: string;
    count?: number;
    sampleDomain?: string;
  }
  export function evaluateDraftWarnings(input: {
    to?: string[];
    cc?: string[];
    bcc?: string[];
    subject?: string;
    text?: string;
    kind?: string;
    hasAttachments?: boolean;
    internalDomains?: string[];
  }): DraftWarning[];
}
