import * as React from 'react';
import type { MailFolder } from './types.ts';

export interface FolderPickerProps {
  folders: MailFolder[];
  activeFolderId: string;
  onSelect: (folderId: string) => void;
}

function folderLabel(folder: MailFolder): string {
  return typeof folder.unreadCount === 'number' ? `${folder.name} (${folder.unreadCount})` : folder.name;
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
          {options.map((folder) => (
            <button
              key={folder.id}
              type="button"
              role="option"
              aria-selected={folder.id === activeFolderId}
              className="fmail-folder-option"
              data-selected={folder.id === activeFolderId ? 'true' : 'false'}
              onClick={() => choose(folder.id)}
            >
              <span>{folder.name}</span>
              {typeof folder.unreadCount === 'number' ? <span className="fmail-count">{folder.unreadCount}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
