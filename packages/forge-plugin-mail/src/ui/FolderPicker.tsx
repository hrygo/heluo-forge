import * as React from 'react';
import { useEscapeLayer } from '@heluo/forge-ui/runtime';
import {
  IconCheck,
  IconChevronDown,
  IconDrafts,
  IconFolder,
  IconInbox,
  IconSent,
  IconSpamShield,
  IconTrash,
} from './icons.tsx';
import { useFixedPopoverStyle } from './use-fixed-popover-style.ts';
import type { MailFolder } from './types.ts';

export interface FolderPickerProps {
  folders: MailFolder[];
  activeFolderId: string;
  onSelect: (folderId: string) => void;
}

function folderLabel(folder: MailFolder): string {
  return folder.name;
}

function isPrimarySystemFolder(folder: MailFolder): boolean {
  return folder.role === 'inbox' || folder.role === 'sent' || folder.id === '2' || folder.name === '草稿箱';
}

function isTrashOrSpam(folder: MailFolder): boolean {
  return folder.role === 'spam' || folder.id === '4' || folder.name === '已删除';
}

function FolderGlyph({ folder }: { folder: MailFolder }) {
  if (folder.role === 'inbox') return <IconInbox size={14} className="fmail-folder-icon" />;
  if (folder.role === 'sent') return <IconSent size={14} className="fmail-folder-icon" />;
  if (folder.id === '2' || folder.name === '草稿箱') return <IconDrafts size={14} className="fmail-folder-icon" />;
  if (folder.id === '4' || folder.name === '已删除') return <IconTrash size={14} className="fmail-folder-icon" />;
  if (folder.role === 'spam') return <IconSpamShield size={14} className="fmail-folder-icon" />;
  return <IconFolder size={14} className="fmail-folder-icon" />;
}

export function FolderPicker({ folders, activeFolderId, onSelect }: FolderPickerProps) {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const listboxId = React.useId();
  const { style: menuStyle, placement: menuPlacement } = useFixedPopoverStyle(open, triggerRef, {
    align: 'left',
    minWidth: 232,
    maxWidth: 320,
    maxHeight: 340,
    zIndex: 100,
    gap: 6,
    popoverRef: menuRef,
  });
  const active = folders.find((folder) => folder.id === activeFolderId) ?? folders[0];
  const options = folders;

  React.useEffect(() => {
    if (!open) return undefined;
    const timer = window.setTimeout(() => {
      const menu = menuRef.current;
      if (!menu || menu.contains?.(document.activeElement)) return;
      const selected = menu.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
      const first = menu.querySelector<HTMLElement>('[role="option"]');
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

  const closeAndReturnFocus = React.useCallback((): void => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  useEscapeLayer(open, () => {
    closeAndReturnFocus();
    return true;
  }, { priority: 30 });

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
        data-open={open ? 'true' : 'false'}
        title={active ? (typeof active.unreadCount === 'number' && active.unreadCount > 0 ? `${active.name}（${active.unreadCount} 封未读${typeof active.totalCount === 'number' ? ` / 共 ${active.totalCount} 封` : ''}）` : (typeof active.totalCount === 'number' ? `${active.name}（共 ${active.totalCount} 封）` : active.name)) : '选择文件夹'}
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
        <span className="fmail-folder-option-label">
          {active ? <FolderGlyph folder={active} /> : <IconFolder size={14} className="fmail-folder-icon" />}
          <span className="fmail-folder-trigger-text">{active ? folderLabel(active) : '选择文件夹'}</span>
        </span>
        <IconChevronDown size={12} className={open ? 'fmail-folder-chevron fmail-chevron-rotated' : 'fmail-folder-chevron'} />
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={listboxId}
          className="fmail-folder-menu"
          style={menuStyle}
          data-placement={menuPlacement}
          role="listbox"
          aria-label="选择文件夹"
          onKeyDown={onMenuKeyDown}
        >
          {options.map((folder, index) => {
            const prev = index > 0 ? options[index - 1] : null;
            const showCustomDivider = prev !== null && !isPrimarySystemFolder(folder) && !isTrashOrSpam(folder) && isPrimarySystemFolder(prev);
            const showTrashDivider = prev !== null && isTrashOrSpam(folder) && !isTrashOrSpam(prev);
            const showDivider = showCustomDivider || showTrashDivider;
            const showUnread = typeof folder.unreadCount === 'number' && folder.unreadCount > 0;
            const selected = folder.id === activeFolderId;
            const depth = typeof folder.depth === 'number' && folder.depth > 0 ? Math.min(4, Math.trunc(folder.depth)) : 0;
            return (
              <React.Fragment key={folder.id}>
                {showDivider ? <div className="fmail-folder-divider" role="separator" /> : null}
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className="fmail-folder-option"
                  data-selected={selected ? 'true' : 'false'}
                  style={depth > 0 ? { paddingLeft: `${8 + depth * 14}px` } : undefined}
                  onClick={() => choose(folder.id)}
                >
                  <span className="fmail-folder-option-label">
                    <FolderGlyph folder={folder} />
                    <span>{folder.name}</span>
                  </span>
                  <span className="fmail-folder-option-trailing">
                    {showUnread ? <span className="fmail-count">{folder.unreadCount}</span> : null}
                    {selected ? <IconCheck size={12} className="fmail-folder-check" /> : null}
                  </span>
                </button>
              </React.Fragment>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
