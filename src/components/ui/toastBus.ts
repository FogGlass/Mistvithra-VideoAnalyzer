import React, { useEffect, useState } from 'react';

type ToastListener = (msg: string) => void;
const listeners = new Set<ToastListener>();

export function toast(message: string): void {
  for (const l of listeners) l(message);
}

export function ToastViewport() {
  const [current, setCurrent] = useState<{ id: number; text: string } | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    const fn: ToastListener = (msg) => {
      window.clearTimeout(timer);
      setCurrent({ id: Date.now(), text: msg });
      timer = window.setTimeout(() => setCurrent(null), 3400);
    };
    listeners.add(fn);
    return () => { listeners.delete(fn); window.clearTimeout(timer); };
  }, []);
  if (!current) return null;
  return React.createElement('div', { className: 'va-toast-msg va-mono', role: 'status', key: current.id }, current.text);
}
