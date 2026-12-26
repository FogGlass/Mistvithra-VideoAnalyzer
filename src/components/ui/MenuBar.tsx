import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';

export interface MenuItemDef {
  label?: string;
  shortcut?: string;
  action?: () => void;
  disabled?: boolean;
  checked?: boolean;
  sep?: boolean;
}

export interface MenuDef {
  label: string;
  items: MenuItemDef[];
}

export function MenuBar({ menus, right }: { menus: MenuDef[]; right?: React.ReactNode }) {
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (openIdx === null) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpenIdx(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setOpenIdx(null); }
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [openIdx]);

  return (
    <div className="menubar" ref={rootRef}>
      <div className="menu-root" role="menubar">
        {menus.map((m, idx) => (
          <div className="menu-top-wrap" key={m.label}>
            <button
              type="button"
              className={`menu-top${openIdx === idx ? ' is-open' : ''}`}
              aria-haspopup="menu"
              aria-expanded={openIdx === idx}
              onClick={() => setOpenIdx(openIdx === idx ? null : idx)}
              onPointerEnter={() => { if (openIdx !== null && openIdx !== idx) setOpenIdx(idx); }}
            >
              {m.label}
            </button>
            {openIdx === idx && (
              <div className="va-menu menu-dropdown" role="menu">
                {m.items.map((item, i) => item.sep ? (
                  <div className="va-menu__sep" key={`sep-${i}`} />
                ) : (
                  <button
                    key={`${item.label}-${i}`}
                    type="button"
                    className={`va-menu__item${item.checked ? ' is-checked' : ''}`}
                    disabled={item.disabled}
                    onClick={() => {
                      setOpenIdx(null);
                      item.action?.();
                    }}
                  >
                    <span className="menu-item-label">{item.label}</span>
                    <span className="va-menu__shortcut">{item.checked ? <Icon name="check" size={12} /> : item.shortcut || ''}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="menubar-right">{right}</div>
    </div>
  );
}
