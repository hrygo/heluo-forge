import type * as React from 'react';

export type ButtonVariant = 'primary' | 'outline' | 'ghost' | 'toolbar' | 'danger';
export type ButtonSize = 'sm' | 'md';
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  'data-modal-autofocus'?: string | boolean;
}
export declare const Button: React.ComponentType<ButtonProps>;
export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {}
export declare const Input: React.ComponentType<InputProps>;
export interface CheckboxProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: React.ReactNode;
  disabled?: boolean;
  className?: string;
}
export declare const Checkbox: React.ComponentType<CheckboxProps>;
export interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
  disabled?: boolean;
  className?: string;
}
export declare const Switch: React.ComponentType<SwitchProps>;
export interface InlineEditorProps {
  value: string;
  onSave: (next: string) => void;
  onCancel?: () => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}
export declare const InlineEditor: React.ComponentType<InlineEditorProps>;
export interface TagProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: 'neutral' | 'accent' | 'success' | 'warn' | 'danger';
}
export declare const Tag: React.ComponentType<TagProps>;
export interface PillProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  selected?: boolean;
}
export declare const Pill: React.ComponentType<PillProps>;
export interface SegmentedOption<T extends string = string> {
  value: T;
  label: React.ReactNode;
  disabled?: boolean;
}
export interface SegmentedControlProps<T extends string = string> {
  id?: string;
  label?: string;
  value: T;
  options: Array<SegmentedOption<T>>;
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}
export declare const SegmentedControl: React.ComponentType<SegmentedControlProps>;
export declare const SegmentedTabs: React.ComponentType<SegmentedControlProps>;
export interface StateDotProps {
  tone?: 'idle' | 'accent' | 'success' | 'warn' | 'danger';
  className?: string;
}
export declare const StateDot: React.ComponentType<StateDotProps>;
export interface ConnectionIndicatorProps {
  state: 'connected' | 'connecting' | 'disconnected' | 'error';
  label?: string;
  className?: string;
}
export declare const ConnectionIndicator: React.ComponentType<ConnectionIndicatorProps>;
export interface ModalProps {
  open?: boolean;
  onClose?: () => void;
  title?: React.ReactNode;
  ariaLabel?: string;
  children?: React.ReactNode;
  className?: string;
}
export declare const Modal: React.ComponentType<ModalProps>;
export interface RiskConfirmationProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}
export declare const RiskConfirmation: React.ComponentType<RiskConfirmationProps>;
export declare const Menu: React.ComponentType<Record<string, unknown>>;
export declare const MenuSurface: React.ComponentType<Record<string, unknown>>;
export declare const MenuGroup: React.ComponentType<Record<string, unknown>>;
export declare const Tooltip: React.ComponentType<Record<string, unknown>>;
export declare const HoverCard: React.ComponentType<Record<string, unknown>>;
export declare const HoverCardGroup: React.ComponentType<Record<string, unknown>>;
export declare const Toast: React.ComponentType<Record<string, unknown>>;
export declare const ImageLightbox: React.ComponentType<Record<string, unknown>>;
export declare const ZoomControls: React.ComponentType<Record<string, unknown>>;
export interface DisclosureRowProps extends Record<string, unknown> {
  summary?: React.ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children?: React.ReactNode;
}
export declare const DisclosureRow: React.ComponentType<DisclosureRowProps>;
export declare const MarkdownText: React.ComponentType<Record<string, unknown>>;
export declare const DetailDocument: React.ComponentType<Record<string, unknown>>;
export declare const CodeBlock: React.ComponentType<Record<string, unknown>>;
export declare const DiffBlock: React.ComponentType<Record<string, unknown>>;
export declare const JsonTree: React.ComponentType<Record<string, unknown>>;
export declare const PathLabel: React.ComponentType<Record<string, unknown>>;
export declare const FileTypeIcon: React.ComponentType<Record<string, unknown>>;
export interface LinkIconMediumProps extends Record<string, unknown> {
  size?: number;
  className?: string;
}
export declare const LinkIconMedium: React.ComponentType<LinkIconMediumProps>;
export interface ShortcutKeysProps extends Record<string, unknown> {
  keys?: string[];
  className?: string;
  children?: React.ReactNode;
}
export declare const ShortcutKeys: React.ComponentType<ShortcutKeysProps>;
export declare function useModalLayer(active: boolean): { zIndex: number };
