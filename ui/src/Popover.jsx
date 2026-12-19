/**
 * A small popover: a button that opens a panel of detail under it. Esc or a click outside closes it
 * and gives the keyboard back to the button. Not modal: the page stays usable behind it.
 */
import React, { useEffect, useId, useRef, useState } from 'react';

export default function Popover({ label, className = '', buttonClass = '', title, ariaLabel, align = 'start', children }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef(null);
  const btn = useRef(null);
  const id = useId();
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (!wrap.current?.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  const close = () => {
    setOpen(false);
    btn.current?.focus();
  };
  return (
    <span className={`pop-wrap ${className}`} ref={wrap}>
      <button
        type="button"
        ref={btn}
        className={`pop-btn ${buttonClass}`}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={ariaLabel}
        title={title}
        onClick={() => setOpen((o) => !o)}
      >
        {label}
      </button>
      {open && (
        <div className={`pop align-${align}`} id={id} role="dialog" aria-label={ariaLabel ?? (typeof label === 'string' ? label : undefined)}>
          {typeof children === 'function' ? children(close) : children}
        </div>
      )}
    </span>
  );
}
