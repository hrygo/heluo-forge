import * as React from 'react';
import type { MailFolder } from './types.ts';

export interface FolderPickerProps {
  folders: MailFolder[];
  activeFolderId: string;
  onSelect: (folderId: string) => void;
}

function folderLabel(folder: MailFolder): string {
  return typeof folder.unreadCount === 'number' && folder.unreadCount > 0
    ? `${folder.name} (${folder.unreadCount})`
    : folder.name;
}

function isTrashOrSpam(folder: MailFolder): boolean {
  return folder.role === 'spam' || folder.id === '4' || folder.name === '已删除';
}

function FolderGlyph({ folder }: { folder: MailFolder }) {
  const common = {
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
    className: 'fmail-folder-icon',
  };
  if (folder.role === 'inbox') {
    return (
      <svg {...common}>
        <path d="M2.5 9.5 4.2 3.5h7.6l1.7 6v3H2.5v-3Z" />
        <path d="M2.5 9.5h3l1 1.5h3l1-1.5h3" />
      </svg>
    );
  }
  if (folder.role === 'sent') {
    return (
      <svg {...common}>
        <path d="M13.5 2.5 7 9" />
        <path d="m13.5 2.5-4.2 11L7 9 2.5 6.7l11-4.2Z" />
      </svg>
    );
  }
  if (folder.id === '2' || folder.name === '草稿箱') {
    return (
      <svg {...common}>
        <path d="M9.5 2.5H4a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6l-3.5-3.5Z" />
        <path d="M9.5 2.5V6H13" />
      </svg>
    );
  }
  if (folder.id === '4' || folder.name === '已删除') {
    return (
      <svg {...common}>
        <path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" />
      </svg>
    );
  }
  if (folder.role === 'spam') {
    return (
      <svg {...common}>
        <path d="M8 2.25 13 4v3.8c0 3-2 5.2-5 6-3-.8-5-3-5-6V4l5-1.75Z" />
        <path d="M8 6v3M8 11h.01" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M2.25 4.25h4l1.25 1.5h6.25v6.5h-11.5v-8Z" />
    </svg>
  );
}

export function FolderPicker({ folders, activeFolderId, onSelect }: FolderPickerProps) {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const listboxId = React.useId();
  const active = folders.find((folder) => folder.id === activeFolderId) ?? folders[0];
  const options = folders;

  React.useEffect(() => {
    if (!open) return undefined;
    const timer = window.setTimeout(() => {
      const selected = menuRef.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
      const first = menuRef.current?.querySelector<HTMLElement>('[role="option"]');
      (selected ?? first)?.focus();
    }, 0);
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open]);

  function closeAndReturnFocus(): void {
    setOpen(false);
    triggerRef.current?.focus();
  }

  function onMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeAndReturnFocus();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    const nodes = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
    if (nodes.length === 0) return;
    const currentIndex = nodes.indexOf(document.activeElement as HTMLElement);
    let nextIndex = 0;
    if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = nodes.length - 1;
    else if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % nodes.length;
    else nextIndex = (currentIndex - 1 + nodes.length) % nodes.length;
    event.preventDefault();
    nodes[nextIndex]?.focus();
  }

  function choose(folderId: string): void {
    setOpen(false);
    onSelect(folderId);
    triggerRef.current?.focus();
  }

  return (
    <div className="fmail-folder-picker" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="fmail-btn fmail-folder-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            event.preventDefault();
            closeAndReturnFocus();
          }
        }}
      >
        <span>{active ? folderLabel(active) : '选择文件夹'}</span>
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m4 6 4 4 4-4" />
        </svg>
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={listboxId}
          className="fmail-folder-menu"
          role="listbox"
          aria-label="选择文件夹"
          onKeyDown={onMenuKeyDown}
        >
          {options.map((folder, index) => {
            const showDivider = index > 0 && isTrashOrSpam(folder) && !isTrashOrSpam(options[index - 1]);
            const showUnread = typeof folder.unreadCount === 'number' && folder.unreadCount > 0;
            return (
              <React.Fragment key={folder.id}>
                {showDivider ? <div className="fmail-folder-divider" role="separator" /> : null}
                <button
                  type="button"
                  role="option"
                  aria-selected={folder.id === activeFolderId}
                  className="fmail-folder-option"
                  data-selected={folder.id === activeFolderId ? 'true' : 'false'}
                  onClick={() => choose(folder.id)}
                >
                  <span className="fmail-folder-option-label">
                    <FolderGlyph folder={folder} />
                    <span>{folder.name}</span>
                  </span>
                  {showUnread ? <span className="fmail-count">{folder.unreadCount}</span> : null}
                </button>
              </React.Fragment>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
