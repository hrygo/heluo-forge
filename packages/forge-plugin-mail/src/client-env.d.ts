declare module '*.css' {
  const css: string;
  export default css;
}

declare module '@deepseek-ai/dsh-client-ui-primitives' {
  import type * as React from 'react';
  export const Button: React.ComponentType<React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }>;
  export const Modal: React.ComponentType<{ open?: boolean; title?: string; onClose?: () => void; children?: React.ReactNode }>;
  export const Tag: React.ComponentType<{ tone?: string; className?: string; title?: string; children?: React.ReactNode }>;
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
