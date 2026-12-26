/* Shared preview UI kit: HTML escaping, toasts, accessible modals, desktop menu bar. */
(function (root) {
  'use strict';

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function createToast(el) {
    let timer = null;
    return function showToast(message, duration) {
      clearTimeout(timer);
      el.textContent = String(message);
      el.hidden = false;
      timer = setTimeout(() => {
        el.hidden = true;
      }, duration || 2800);
    };
  }

  class ModalManager {
    constructor() {
      this.lastFocus = null;
      document.addEventListener('click', (e) => {
        const closer = e.target.closest('[data-close-modal]');
        if (closer) {
          const bd = closer.closest('.va-modal-backdrop');
          if (bd) this.close(bd.id);
          return;
        }
        if (e.target.classList && e.target.classList.contains('va-modal-backdrop')) {
          if (!e.target.hasAttribute('data-static')) this.close(e.target.id);
        }
      });

      document.addEventListener('keydown', (e) => {
        const open = this.getOpen();
        if (!open) return;
        if (e.key === 'Escape' && !open.hasAttribute('data-static')) {
          e.preventDefault();
          e.stopPropagation();
          this.close(open.id);
        } else if (e.key === 'Tab') {
          this.trapFocus(e, open);
        }
      }, true);
    }

    getOpen() {
      return Array.from(document.querySelectorAll('.va-modal-backdrop')).find((el) => !el.hidden) || null;
    }

    open(id) {
      document.querySelectorAll('.va-modal-backdrop').forEach((el) => { el.hidden = true; });
      const el = document.getElementById(id);
      if (!el) return;
      this.lastFocus = document.activeElement;
      el.hidden = false;
      document.dispatchEvent(new CustomEvent('va:modal-open'));
      requestAnimationFrame(() => {
        const preferred = el.querySelector('[data-autofocus]')
          || el.querySelector('.va-modal__footer .va-btn-primary:not(:disabled)')
          || el.querySelector('.va-btn:not(:disabled), input:not(:disabled)');
        if (preferred) preferred.focus();
      });
    }

    close(id) {
      const el = id ? document.getElementById(id) : this.getOpen();
      if (!el || el.hidden) return false;
      el.hidden = true;
      if (this.lastFocus && document.contains(this.lastFocus)) {
        try { this.lastFocus.focus(); } catch (_) { /* ignore */ }
      }
      return true;
    }

    trapFocus(e, rootEl) {
      const focusables = Array.from(rootEl.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]'))
        .filter((node) => node.offsetParent !== null);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  class MenuBar {
    constructor(rootEl, popupEl, menus, iconFn) {
      this.rootEl = rootEl;
      this.popupEl = popupEl;
      this.menus = menus;
      this.openIndex = -1;

      menus.forEach((m, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'menu-top';
        btn.textContent = m.label;
        btn.dataset.menuIndex = String(idx);
        btn.setAttribute('aria-haspopup', 'menu');
        btn.setAttribute('aria-expanded', 'false');
        btn.addEventListener('click', () => {
          if (this.openIndex === idx) this.close();
          else this.open(idx);
        });
        btn.addEventListener('pointerenter', () => {
          if (this.openIndex !== -1 && this.openIndex !== idx) this.open(idx);
        });
        btn.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (this.openIndex !== idx) this.open(idx);
            this.focusItem(0);
          } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            const next = (idx + (e.key === 'ArrowRight' ? 1 : -1) + menus.length) % menus.length;
            this.open(next);
            rootEl.querySelector(`[data-menu-index="${next}"]`).focus();
          }
        });
        rootEl.appendChild(btn);
      });

      document.addEventListener('pointerdown', (e) => {
        if (this.openIndex === -1) return;
        if (!popupEl.contains(e.target) && !rootEl.contains(e.target)) this.close();
      });
      document.addEventListener('keydown', (e) => {
        if (this.openIndex === -1) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          const idx = this.openIndex;
          this.close();
          rootEl.querySelector(`[data-menu-index="${idx}"]`)?.focus();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          if (popupEl.contains(document.activeElement)) {
            e.preventDefault();
            this.stepFocus(e.key === 'ArrowDown' ? 1 : -1);
          }
        } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          if (popupEl.contains(document.activeElement)) {
            e.preventDefault();
            const next = (this.openIndex + (e.key === 'ArrowRight' ? 1 : -1) + menus.length) % menus.length;
            this.open(next);
            this.focusItem(0);
          }
        }
      });
    }

    open(index) {
      this.close(false);
      this.openIndex = index;
      const menu = this.menus[index];
      this.popupEl.innerHTML = '';
      menu.items.forEach((item) => {
        if (item.sep) {
          const sep = document.createElement('div');
          sep.className = 'va-menu__sep';
          this.popupEl.appendChild(sep);
          return;
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'va-menu__item';
        btn.setAttribute('role', 'menuitem');
        if (item.disabled) btn.disabled = true;
        const left = document.createElement('span');
        if (item.checked) {
          left.textContent = item.label;
          left.style.fontWeight = 'var(--va-font-weight-medium)';
          btn.style.boxShadow = 'inset 2px 0 0 var(--va-color-accent)';
        } else {
          left.textContent = item.label;
        }
        const right = document.createElement('span');
        right.className = 'va-menu__shortcut';
        right.textContent = item.shortcut || '';
        btn.append(left, right);
        btn.addEventListener('click', () => {
          this.close();
          if (!item.disabled && typeof item.action === 'function') item.action();
        });
        this.popupEl.appendChild(btn);
      });

      const btn = this.rootEl.querySelector(`[data-menu-index="${index}"]`);
      rootElMark(this.rootEl, index);
      btn.setAttribute('aria-expanded', 'true');
      const rect = btn.getBoundingClientRect();
      this.popupEl.style.left = `${Math.min(rect.left, window.innerWidth - 270)}px`;
      this.popupEl.style.top = `${rect.bottom + 2}px`;
      this.popupEl.hidden = false;
    }

    close(clearOpenState = true) {
      this.popupEl.hidden = true;
      this.rootEl.querySelectorAll('.menu-top').forEach((b) => {
        b.classList.remove('is-open');
        b.setAttribute('aria-expanded', 'false');
      });
      if (clearOpenState) this.openIndex = -1;
    }

    focusItem(i) {
      const items = Array.from(this.popupEl.querySelectorAll('.va-menu__item:not(:disabled)'));
      if (items[i]) items[i].focus();
    }

    stepFocus(delta) {
      const items = Array.from(this.popupEl.querySelectorAll('.va-menu__item:not(:disabled)'));
      const idx = items.indexOf(document.activeElement);
      const next = (idx + delta + items.length) % items.length;
      if (items[next]) items[next].focus();
    }

    get isOpen() {
      return this.openIndex !== -1;
    }
  }

  function rootElMark(rootEl, index) {
    rootEl.querySelectorAll('.menu-top').forEach((b, i) => {
      b.classList.toggle('is-open', i === index);
      b.setAttribute('aria-expanded', i === index ? 'true' : 'false');
    });
  }

  root.VAUIKit = { escapeHtml, createToast, ModalManager, MenuBar };
})(typeof globalThis !== 'undefined' ? globalThis : window);
