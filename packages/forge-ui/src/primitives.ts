import * as React from 'react';

type HostPrimitivesModule = Record<string, unknown>;

declare const require: ((id: string) => unknown) | undefined;

function loadHostPrimitives(): HostPrimitivesModule {
  try {
    if (typeof require === 'function') {
      const mod = require('@deepseek-ai/dsh-client-ui-primitives');
      if (mod && typeof mod === 'object') return mod as HostPrimitivesModule;
    }
  } catch {
    // Offline preview / unit tests without the host singleton table fall back cleanly.
  }
  return {};
}

const hostPrimitives = loadHostPrimitives();

function resolvePrimitive<P extends object = Record<string, unknown>>(
  name: string,
  fallback: React.ComponentType<P>,
): React.ComponentType<P> {
  const candidate = hostPrimitives[name];
  if (typeof candidate === 'function' || (candidate && typeof candidate === 'object')) {
    return candidate as React.ComponentType<P>;
  }
  return fallback;
}

function isImeComposition(event: { isComposing?: boolean; keyCode?: number } | null | undefined): boolean {
  if (!event) return false;
  return Boolean(event.isComposing) || event.keyCode === 229;
}

export type ButtonVariant = 'primary' | 'outline' | 'ghost' | 'toolbar' | 'danger';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  'data-modal-autofocus'?: string | boolean;
}

export const Button = resolvePrimitive<ButtonProps>('Button', function FallbackButton(props) {
  const { variant = 'outline', size = 'md', type = 'button', className, ...rest } = props;
  return React.createElement('button', {
    ...rest,
    type,
    className: ['fui-btn', className].filter(Boolean).join(' '),
    'data-variant': variant,
    'data-size': size,
  });
});

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {}

export const Input = resolvePrimitive<InputProps>('Input', function FallbackInput(props) {
  const { className, ...rest } = props;
  return React.createElement('input', {
    ...rest,
    className: ['fui-input', className].filter(Boolean).join(' '),
  });
});

export interface CheckboxProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: React.ReactNode;
  disabled?: boolean;
  className?: string;
}

export const Checkbox = resolvePrimitive<CheckboxProps>('Checkbox', function FallbackCheckbox(props) {
  return React.createElement(
    'label',
    { className: ['fui-checkbox', props.className].filter(Boolean).join(' ') },
    React.createElement('input', {
      type: 'checkbox',
      checked: props.checked,
      disabled: props.disabled,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => props.onChange(event.target.checked),
    }),
    props.label ? React.createElement('span', null, props.label) : null,
  );
});

export interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
  disabled?: boolean;
  className?: string;
}

export const Switch = resolvePrimitive<SwitchProps>('Switch', function FallbackSwitch(props) {
  return React.createElement('button', {
    type: 'button',
    role: 'switch',
    'aria-checked': props.checked,
    'aria-label': props.label,
    disabled: props.disabled,
    className: ['fui-switch', props.className].filter(Boolean).join(' '),
    onClick: () => props.onChange(!props.checked),
  });
});

export interface InlineEditorProps {
  value: string;
  onSave: (next: string) => void;
  onCancel?: () => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

export const InlineEditor = resolvePrimitive<InlineEditorProps>('InlineEditor', function FallbackInlineEditor(props) {
  const [draft, setDraft] = React.useState(props.value);
  React.useEffect(() => {
    setDraft(props.value);
  }, [props.value]);

  return React.createElement('input', {
    type: 'text',
    value: draft,
    placeholder: props.placeholder,
    disabled: props.disabled,
    className: ['fui-input', props.className].filter(Boolean).join(' '),
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value),
    onBlur: () => {
      if (draft !== props.value) props.onSave(draft);
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (isImeComposition(event)) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        props.onSave(draft);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        setDraft(props.value);
        props.onCancel?.();
      }
    },
  });
});

export interface TagProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: 'neutral' | 'accent' | 'success' | 'warn' | 'danger';
}

export const Tag = resolvePrimitive<TagProps>('Tag', function FallbackTag(props) {
  const { tone = 'neutral', className, ...rest } = props;
  return React.createElement('span', {
    ...rest,
    className: ['fui-tag', className].filter(Boolean).join(' '),
    'data-tone': tone,
  });
});

export interface PillProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  selected?: boolean;
}

export const Pill = resolvePrimitive<PillProps>('Pill', function FallbackPill(props) {
  const { selected = false, type = 'button', className, ...rest } = props;
  return React.createElement('button', {
    ...rest,
    type,
    'aria-pressed': selected,
    className: ['fui-pill', className].filter(Boolean).join(' '),
    'data-selected': selected ? 'true' : 'false',
  });
});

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

export const SegmentedControl = resolvePrimitive<SegmentedControlProps>(
  'SegmentedControl',
  function FallbackSegmentedControl(props) {
    return React.createElement(
      'div',
      {
        id: props.id,
        role: 'radiogroup',
        'aria-label': props.label,
        className: ['fui-segmented', props.className].filter(Boolean).join(' '),
      },
      ...props.options.map((opt) =>
        React.createElement(
          'button',
          {
            key: opt.value,
            type: 'button',
            role: 'radio',
            'aria-checked': props.value === opt.value,
            disabled: props.disabled || opt.disabled,
            className: 'fui-segmented-item',
            onClick: () => props.onChange(opt.value),
          },
          opt.label,
        ),
      ),
    );
  },
);

export const SegmentedTabs = resolvePrimitive<SegmentedControlProps>(
  'SegmentedTabs',
  function FallbackSegmentedTabs(props) {
    return React.createElement(
      'div',
      {
        id: props.id,
        role: 'tablist',
        'aria-label': props.label,
        className: ['fui-tabs', props.className].filter(Boolean).join(' '),
      },
      ...props.options.map((opt) =>
        React.createElement(
          'button',
          {
            key: opt.value,
            type: 'button',
            role: 'tab',
            'aria-selected': props.value === opt.value,
            disabled: props.disabled || opt.disabled,
            className: 'fui-tab-item',
            onClick: () => props.onChange(opt.value),
          },
          opt.label,
        ),
      ),
    );
  },
);

export interface StateDotProps {
  tone?: 'idle' | 'accent' | 'success' | 'warn' | 'danger';
  className?: string;
}

export const StateDot = resolvePrimitive<StateDotProps>('StateDot', function FallbackStateDot(props) {
  return React.createElement('span', {
    className: ['fui-state-dot', props.className].filter(Boolean).join(' '),
    'data-tone': props.tone ?? 'idle',
    'aria-hidden': 'true',
  });
});

export interface ConnectionIndicatorProps {
  state: 'connected' | 'connecting' | 'disconnected' | 'error';
  label?: string;
  className?: string;
}

export const ConnectionIndicator = resolvePrimitive<ConnectionIndicatorProps>(
  'ConnectionIndicator',
  function FallbackConnectionIndicator(props) {
    const tone = props.state === 'connected'
      ? 'success'
      : props.state === 'error'
        ? 'danger'
        : props.state === 'connecting'
          ? 'warn'
          : 'idle';
    return React.createElement(
      'span',
      { className: ['fui-connection', props.className].filter(Boolean).join(' ') },
      React.createElement(StateDot, { tone }),
      props.label ? React.createElement('span', null, props.label) : null,
    );
  },
);

export interface ModalProps {
  open?: boolean;
  onClose?: () => void;
  title?: React.ReactNode;
  ariaLabel?: string;
  children?: React.ReactNode;
  className?: string;
}

export const Modal = resolvePrimitive<ModalProps>('Modal', function FallbackModal(props) {
  const open = props.open !== false;
  React.useEffect(() => {
    if (!open || !props.onClose || typeof document === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isImeComposition(event) && event.key === 'Escape') {
        event.preventDefault();
        props.onClose?.();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, props.onClose]);

  if (!open) return null;
  const label = props.ariaLabel ?? (typeof props.title === 'string' ? props.title : undefined);
  return React.createElement(
    'div',
    {
      className: 'fui-modal-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': label,
      onClick: (event: React.MouseEvent<HTMLDivElement>) => {
        if (event.target === event.currentTarget) props.onClose?.();
      },
    },
    React.createElement(
      'div',
      { className: ['fui-modal', props.className].filter(Boolean).join(' '), tabIndex: -1 },
      props.title ? React.createElement('h3', { className: 'fui-modal-title' }, props.title) : null,
      props.children,
    ),
  );
});

export interface RiskConfirmationProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const RiskConfirmation = resolvePrimitive<RiskConfirmationProps>(
  'RiskConfirmation',
  function FallbackRiskConfirmation(props) {
    return React.createElement(
      Modal,
      { open: true, title: props.title, onClose: props.onCancel },
      props.description ? React.createElement('p', { className: 'fui-modal-desc' }, props.description) : null,
      React.createElement(
        'div',
        { className: 'fui-modal-actions' },
        React.createElement(
          Button,
          { variant: 'outline', 'data-modal-autofocus': '', onClick: props.onCancel },
          props.cancelLabel ?? '取消',
        ),
        React.createElement(
          Button,
          { variant: props.danger ? 'danger' : 'primary', onClick: props.onConfirm },
          props.confirmLabel ?? '确认',
        ),
      ),
    );
  },
);

const GenericBox = (tag: string, cls: string) =>
  function FallbackBox(props: Record<string, unknown>) {
    const { children, className, ...rest } = props;
    return React.createElement(
      tag,
      { ...rest, className: [cls, typeof className === 'string' ? className : ''].filter(Boolean).join(' ') },
      children as React.ReactNode,
    );
  };

export const Menu = resolvePrimitive('Menu', GenericBox('div', 'fui-menu'));
export const MenuSurface = resolvePrimitive('MenuSurface', GenericBox('div', 'fui-menu-surface'));
export const MenuGroup = resolvePrimitive('MenuGroup', GenericBox('div', 'fui-menu-group'));
export const Tooltip = resolvePrimitive('Tooltip', GenericBox('span', 'fui-tooltip'));
export const HoverCard = resolvePrimitive('HoverCard', GenericBox('div', 'fui-hover-card'));
export const HoverCardGroup = resolvePrimitive('HoverCardGroup', GenericBox('div', 'fui-hover-card-group'));
export const Toast = resolvePrimitive('Toast', GenericBox('div', 'fui-toast'));
export const ImageLightbox = resolvePrimitive('ImageLightbox', GenericBox('div', 'fui-lightbox'));
export const ZoomControls = resolvePrimitive('ZoomControls', GenericBox('div', 'fui-zoom-controls'));

export interface DisclosureRowProps extends Record<string, unknown> {
  summary?: React.ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children?: React.ReactNode;
}

export const DisclosureRow = resolvePrimitive<DisclosureRowProps>(
  'DisclosureRow',
  function FallbackDisclosureRow(props) {
    const { summary, defaultOpen, className, children, ...rest } = props;
    return React.createElement(
      'details',
      {
        ...rest,
        open: defaultOpen,
        className: ['fui-disclosure', typeof className === 'string' ? className : ''].filter(Boolean).join(' '),
      },
      summary !== undefined ? React.createElement('summary', { className: 'fui-disclosure-summary' }, summary) : null,
      children,
    );
  },
);

export const MarkdownText = resolvePrimitive('MarkdownText', GenericBox('div', 'fui-markdown'));
export const DetailDocument = resolvePrimitive('DetailDocument', GenericBox('div', 'fui-detail-doc'));
export const CodeBlock = resolvePrimitive('CodeBlock', GenericBox('pre', 'fui-code'));
export const DiffBlock = resolvePrimitive('DiffBlock', GenericBox('pre', 'fui-diff'));
export const JsonTree = resolvePrimitive('JsonTree', GenericBox('pre', 'fui-json'));
export const PathLabel = resolvePrimitive('PathLabel', GenericBox('span', 'fui-path'));
export const FileTypeIcon = resolvePrimitive('FileTypeIcon', GenericBox('span', 'fui-file-icon'));

export interface LinkIconMediumProps {
  size?: number;
  className?: string;
}

export const LinkIconMedium = resolvePrimitive<LinkIconMediumProps & Record<string, unknown>>(
  'LinkIconMedium',
  function FallbackLinkIconMedium(props) {
    const size = typeof props.size === 'number' && props.size > 0 ? props.size : 14;
    return React.createElement(
      'svg',
      {
        xmlns: 'http://www.w3.org/2000/svg',
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        className: ['fui-link-icon', props.className].filter(Boolean).join(' '),
        'aria-hidden': 'true',
      },
      React.createElement('path', { key: 'arrow', d: 'M5 11 11 5M6.5 5H11v4.5' }),
    );
  },
);

export interface ShortcutKeysProps extends Record<string, unknown> {
  keys?: string[];
  className?: string;
  children?: React.ReactNode;
}

export const ShortcutKeys = resolvePrimitive<ShortcutKeysProps>(
  'ShortcutKeys',
  function FallbackShortcutKeys(props) {
    const { keys, className, children, ...rest } = props;
    const cls = ['fui-kbd', typeof className === 'string' ? className : ''].filter(Boolean).join(' ');
    if (Array.isArray(keys) && keys.length > 0) {
      return React.createElement(
        'span',
        { ...rest, className: 'fui-kbd-group' },
        ...keys.map((k, idx) => React.createElement('kbd', { key: `${k}-${idx}`, className: cls }, k)),
      );
    }
    return React.createElement('kbd', { ...rest, className: cls }, children);
  },
);

export function useModalLayer(active: boolean): { zIndex: number } {
  const hook = hostPrimitives.useModalLayer;
  if (typeof hook === 'function') {
    return (hook as (open: boolean) => { zIndex: number })(active);
  }
  return { zIndex: active ? 1000 : 0 };
}
