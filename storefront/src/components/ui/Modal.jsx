// components/ui/Modal.jsx — B4 Modal/Drawer: focus trap, Esc dong, khoa cuon nen, tra focus
import React, { useCallback, useId, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import Icon from './Icon.jsx';

const FOCUSABLE = 'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"]),[contenteditable="true"]';
const activePanels = [];
let pageLock = null;

function currentPanel() { return activePanels[activePanels.length - 1]; }

function updateToastHost() {
  for (const panel of activePanels) panel.inert = panel !== currentPanel();
  document.dispatchEvent(new CustomEvent('bizops-toast-host', {
    detail: currentPanel()?.querySelector('.dialog-notices') || null,
  }));
}

function registerPanel(panel) {
  if (!activePanels.length) {
    const root = document.getElementById('root');
    pageLock = { root, inert: root?.inert, overflow: document.body.style.overflow };
    document.body.style.overflow = 'hidden';
    if (root) root.inert = true;
  }
  activePanels.push(panel);
  updateToastHost();
}

function unregisterPanel(panel) {
  const wasTop = currentPanel() === panel;
  const index = activePanels.indexOf(panel);
  if (index !== -1) activePanels.splice(index, 1);
  if (!activePanels.length && pageLock) {
    if (pageLock.root) pageLock.root.inert = pageLock.inert;
    document.body.style.overflow = pageLock.overflow;
    pageLock = null;
  }
  updateToastHost();
  return wasTop;
}

/**
 * @param {boolean} open
 * @param {()=>void} onClose
 * @param {'modal'|'drawer'} variant
 */
export default function Modal({ open, onClose, title, children, footer, variant = 'modal', labelledBy }) {
  const generatedId = useId();
  const titleId = labelledBy || generatedId;
  const close = useRef(onClose);
  useLayoutEffect(() => {close.current = onClose;});
  const panelRef = useRef(null);
  const restoreRef = useRef(null);

  const onKeyDown = useCallback((e) => {
    const panel = panelRef.current;
    if (!panel) return;
    // Only the top visible portal handles keyboard input when drawers coincide.
    if (currentPanel() !== panel) return;
    if (e.key === 'Escape') { e.stopPropagation(); close.current?.(); return; }
    if (e.key !== 'Tab') return;
    const items = [...panel.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && (!panel.contains(document.activeElement) || document.activeElement === panel || document.activeElement === first)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (!panel.contains(document.activeElement) || document.activeElement === last)) { e.preventDefault(); first.focus(); }
  }, []);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return undefined;
    restoreRef.current = document.activeElement;
    registerPanel(panel);

    // Focus phai element dau tien trong panel (de luon co focus trap)
    {
      const target = panel.querySelector(FOCUSABLE) || panel;
      target.focus({ preventScroll: true });
    }

    document.addEventListener('keydown', onKeyDown, true);
    return () => {

      document.removeEventListener('keydown', onKeyDown, true);
      if (!unregisterPanel(panel)) return;
      const r = restoreRef.current;
      const remaining = currentPanel();
      if (r?.isConnected && (!remaining || remaining.contains(r)) && typeof r.focus === 'function') {
        r.focus({ preventScroll: true });
      } else if (remaining) {
        (remaining.querySelector(FOCUSABLE) || remaining).focus({ preventScroll: true });
      }
    };
  }, [open, onKeyDown]);

  if (!open) return null;

  return createPortal(
    <div className={'ui-overlay ui-overlay-' + variant} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div
        className={'ui-panel ui-panel-' + variant}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        ref={panelRef}
        tabIndex={-1}
      >
        <header className="ui-panel-head">
          <h2 id={titleId} className="ui-panel-title">{title}</h2>
          <button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}>
            <Icon name="close" size={20} />
          </button>
        </header>
        <div className="ui-panel-body">{children}</div>
        <div className="dialog-notices"/>
        {footer ? <footer className="ui-panel-foot">{footer}</footer> : null}
      </div>
    </div>,
    document.body
  );
}
