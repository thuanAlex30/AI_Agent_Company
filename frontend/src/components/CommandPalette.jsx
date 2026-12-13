import { useEffect, useMemo, useRef, useState } from 'react';
import { normText } from '../hooks/useSearch.js';
import { Icon, NAV_ICON } from './icons.jsx';

/**
 * Command palette (Ctrl/Cmd + K): chuyển tab, chạy hành động, mở trợ giúp.
 * Điều hướng bằng ↑/↓, Enter để chọn, Esc để đóng. Không có mục giả:
 * chỉ liệt kê tab người dùng thực sự có quyền xem.
 */
export default function CommandPalette({ open, ...rest }) {
  if (!open) return null;
  // key theo lần mở để trạng thái (từ khóa, vị trí chọn) tự reset khi mở lại.
  return <PaletteBody {...rest} />;
}

function PaletteBody({ onClose, groups, onNavigate, actions = [] }) {
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  // Noi da mo bang lenh: dong xong phai tra focus ve do, neu khong nguoi dung
  // ban phim bi day ve <body> va mat vi tri tren trang.
  const openerRef = useRef(null);

  const items = useMemo(() => {
    const nav = [];
    (groups || []).forEach((g) => g.items.forEach((t) => nav.push({ id: 'nav:' + t.id, kind: 'Điều hướng', label: t.label, group: g.name, icon: NAV_ICON[t.id] || 'info', run: () => onNavigate(t.id) })));
    return [...nav, ...actions];
  }, [groups, actions, onNavigate]);

  const filtered = useMemo(() => {
    const kw = normText(q).trim();
    if (!kw) return items;
    return items.filter((it) => normText(it.label + ' ' + (it.group || '') + ' ' + it.kind).includes(kw));
  }, [items, q]);

  useEffect(() => {
    openerRef.current = document.activeElement;
    inputRef.current?.focus();
    return () => {
      const prev = openerRef.current;
      if (!prev || prev === document.body || typeof prev.focus !== 'function' || !document.contains(prev)) return;
      // Chi tra focus khi hien tai khong co dich den khac: neu lenh vua mo
      // mot dialog khac thi khong duoc cuop focus cua dialog do.
      const active = document.activeElement;
      if (active && active !== document.body) return;
      prev.focus();
    };
  }, []);

  function onChangeQuery(v) { setQ(v); setIdx(0); }

  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(i + 1, filtered.length - 1)); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(i - 1, 0)); }
      else if (e.key === 'Enter') { e.preventDefault(); const it = filtered[idx]; if (it) { onClose(); it.run(); } }
      else if (e.key === 'Tab') {
        // Giữ focus trong hộp thoại.
        const focusables = listRef.current ? listRef.current.closest('.cmdk').querySelectorAll('input, button') : [];
        if (focusables.length) {
          e.preventDefault();
          const arr = Array.from(focusables);
          const cur = arr.indexOf(document.activeElement);
          const next = e.shiftKey ? (cur - 1 + arr.length) % arr.length : (cur + 1) % arr.length;
          arr[next].focus();
        }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [filtered, idx, onClose]);

  useEffect(() => {
    const el = listRef.current?.querySelector('[aria-selected="true"]');
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [idx]);

  return (
    <div className="cmdk-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="cmdk" role="dialog" aria-modal="true" aria-label="Bảng lệnh">
        <div className="cmdk-input">
          <Icon name="search" size={16} />
          <input ref={inputRef} value={q} onChange={(e) => onChangeQuery(e.target.value)} placeholder="Nhập để chuyển tab hoặc chạy lệnh…" aria-label="Tìm lệnh" role="combobox" aria-expanded="true" aria-controls="cmdk-list" aria-activedescendant={filtered[idx] ? 'cmdk-' + filtered[idx].id : undefined} />
          <kbd>Esc</kbd>
        </div>
        <ul className="cmdk-list" id="cmdk-list" role="listbox" aria-label="Kết quả" ref={listRef}>
          {filtered.map((it, i) => (
            <li key={it.id} id={'cmdk-' + it.id} role="option" aria-selected={i === idx}
              className={'cmdk-item' + (i === idx ? ' active' : '')}
              onMouseEnter={() => setIdx(i)}
              onClick={() => { onClose(); it.run(); }}>
              <span className={'cmdk-icon ' + (it.kind === 'Điều hướng' ? 'nav' : 'act')}><Icon name={it.icon} size={15} /></span>
              <span className="cmdk-label">{it.label}</span>
              <span className="cmdk-kind">{it.group || it.kind}</span>
            </li>
          ))}
          {!filtered.length && <li className="cmdk-empty">Không có lệnh khớp “{q}”.</li>}
        </ul>
        <div className="cmdk-foot"><span><kbd>↑</kbd><kbd>↓</kbd> di chuyển</span><span><kbd>Enter</kbd> chọn</span><span><kbd>Ctrl K</kbd> mở</span></div>
      </div>
    </div>
  );
}
