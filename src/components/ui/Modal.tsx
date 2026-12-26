import React, { useEffect, useRef } from 'react';
import { Icon } from './Icon';

interface ModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  large?: boolean;
  /** When true Escape/backdrop do not dismiss (user must use explicit buttons). */
  locked?: boolean;
  initialFocusSelector?: string;
  badge?: React.ReactNode;
}

export function Modal({ open, title, onClose, children, footer, large, locked, initialFocusSelector, badge }: ModalProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    lastFocus.current = document.activeElement as HTMLElement;
    const t = window.setTimeout(() => {
      const root = boxRef.current;
      if (!root) return;
      const target = (initialFocusSelector ? root.querySelector<HTMLElement>(initialFocusSelector) : null)
        || root.querySelector<HTMLElement>('[data-autofocus]')
        || root.querySelector<HTMLElement>('.va-modal__footer .va-btn:not(:disabled), button:not(:disabled), input:not(:disabled), select:not(:disabled)');
      target?.focus();
    }, 20);
    return () => {
      window.clearTimeout(t);
      if (lastFocus.current && document.contains(lastFocus.current)) lastFocus.current.focus();
    };
  }, [open, initialFocusSelector]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !locked) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'Tab' && boxRef.current) {
        const items = Array.from(boxRef.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'))
          .filter((el) => el.offsetParent !== null);
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, locked, onClose]);

  // Return null when closed: impossible to leave invisible backdrops over the workbench.
  if (!open) return null;

  return (
    <div className="va-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !locked) onClose(); }}>
      <div ref={boxRef} className={`va-modal${large ? ' va-modal--lg' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="va-modal__header">
          <h2 className="va-modal__title">{title}</h2>
          <div className="modal-head-right">
            {badge}
            {!locked && (
              <button className="va-btn va-btn-ghost va-icon-btn" type="button" onClick={onClose} aria-label="关闭" title="关闭 (Esc)">
                <Icon name="x" size={16} />
              </button>
            )}
          </div>
        </div>
        <div className="va-modal__body va-scroll">{children}</div>
        {footer && <div className="va-modal__footer">{footer}</div>}
      </div>
    </div>
  );
}
