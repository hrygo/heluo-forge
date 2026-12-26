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
