import { useEffect, useId, useMemo, useRef, useState } from 'react';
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

function highlightedLabel(label, query) {
  const terms = normText(query).trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return label;
  const text = String(label).normalize('NFC');
  const normalized = normText(text);
  const ranges = [];
  for (const term of new Set(terms)) {
    let start = normalized.indexOf(term);
    while (start !== -1) {
      ranges.push([start, start + term.length]);
      start = normalized.indexOf(term, start + term.length);
    }
  }
  let offset = 0;
  const parts = [];
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    if (end <= offset) continue;
    if (start > offset) parts.push(text.slice(offset, start));
    parts.push(<mark key={end}>{text.slice(Math.max(start, offset), end)}</mark>);
    offset = end;
  }
  return [...parts, text.slice(offset)];
}

function PaletteBody({ onClose, groups, titles = {}, onNavigate, onFilter, actions = [], recentModules = [], returnFocusRef }) {
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const closeRef = useRef(null);
  const listId = useId();
  // Noi da mo bang lenh: dong xong phai tra focus ve do, neu khong nguoi dung
  // ban phim bi day ve <body> va mat vi tri tren trang.
  const openerRef = useRef(null);

  const items = useMemo(() => {
    const nav = (groups || []).flatMap((group) => group.items.map((item) => ({
      id: 'nav:' + item.id,
      moduleId: item.id,
      kind: 'Điều hướng',
      label: titles[item.id] || item.label,
      alias: item.label,
      group: group.name,
      icon: NAV_ICON[item.id] || 'info',
      run: () => onNavigate(item.id),
    })));
    return [...nav, ...actions];
  }, [groups, titles, actions, onNavigate]);

  const recent = useMemo(() => recentModules
    .map((id) => items.find((item) => item.moduleId === id))
    .filter(Boolean), [items, recentModules]);

  const filtered = useMemo(() => {
    const query = q.trim();
    if (!query) {
      const context = items.filter(a => a.id.startsWith('section:'));
      return [...context, ...recent, ...items.filter(item => !recent.includes(item) && !context.includes(item))];
    }
    const terms = normText(query).split(/\s+/);
    const matches = items.filter((item) => {
      const text = normText([item.label, item.alias, item.group, item.kind].filter(Boolean).join(' '));
      return terms.every((term) => text.includes(term));
    });
    function rank(item) {
      const label = normText(item.label);
      const needle = normText(query);
      if (label === needle) return 0;
      if (label.startsWith(needle)) return 1;
      if (label.includes(needle)) return 2;
      return recent.includes(item) ? 3 : 4;
    }
    matches.sort((a, b) => rank(a) - rank(b));
    if (onFilter) matches.push({
      id: 'act:filter',
      kind: 'Trang hiện tại',
      label: `Lọc bảng theo “${query}”`,
      icon: 'filter',
      run: () => onFilter(query),
    });
    return matches;
  }, [items, onFilter, q, recent]);
  const isRecent = item => !q.trim() && recent.includes(item);
  const selectedIndex = Math.min(idx, Math.max(0, filtered.length - 1));
  const activeItem = filtered[selectedIndex];

  useEffect(() => {
    openerRef.current = returnFocusRef?.current || document.activeElement;
    inputRef.current?.focus();
    return () => {
      const prev = openerRef.current;
      if (!prev || prev === document.body || typeof prev.focus !== 'function' || !document.contains(prev)) return;
      // Chi tra focus khi hien tai khong co dich den khac: neu lenh vua mo
      // mot dialog khac thi khong duoc cuop focus cua dialog do.
      const active = document.activeElement;
      if (active && active !== document.body) return;
      prev.focus({ preventScroll: true });
    };
  }, [returnFocusRef]);

  function onChangeQuery(v) { setQ(v); setIdx(0); }

  function select(item) {
    onClose();
    item.run();
  }

  function onKeyDown(event) {
    if (event.isComposing || event.nativeEvent.isComposing) return;
    switch (event.key) {
      case 'Escape':
        event.preventDefault();
        onClose();
        break;
      case 'Tab':
        event.preventDefault();
        (event.target === inputRef.current ? closeRef.current : inputRef.current)?.focus();
        break;
      case 'ArrowDown':
      case 'ArrowUp':
        if (event.target === inputRef.current && filtered.length) {
          event.preventDefault();
          const step = event.key === 'ArrowDown' ? 1 : -1;
          setIdx(Math.max(0, Math.min(selectedIndex + step, filtered.length - 1)));
        }
        break;
      case 'Enter':
        if (event.target === inputRef.current && activeItem) {
          event.preventDefault();
          select(activeItem);
        }
        break;
      default:
        break;
      }
  }

  useEffect(() => {
    const el = listRef.current?.querySelector('[aria-selected="true"]');
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, q]);

  return (
    <div className="cmdk-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="cmdk" role="dialog" aria-modal="true" aria-label="Bảng lệnh" onKeyDown={onKeyDown}>
        <div className="cmdk-input">
          <Icon name="search" size={16} />
          <input ref={inputRef} value={q} onChange={(e) => onChangeQuery(e.target.value)} placeholder="Tìm module hoặc lệnh…" aria-label="Tìm lệnh" role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list" aria-activedescendant={activeItem ? `${listId}-${activeItem.id}` : undefined} />
          <button type="button" ref={closeRef} className="icon-btn" aria-label="Đóng bảng lệnh" onClick={onClose}><Icon name="close" size={16} /></button>
        </div>
        <ul className="cmdk-list" id={listId} role="listbox" aria-label="Kết quả" ref={listRef}>
          {filtered.map((it, i) => (
            <li key={it.id} id={`${listId}-${it.id}`} role="option" aria-selected={i === selectedIndex}
              className={'cmdk-item' + (i === selectedIndex ? ' active' : '')}
              onMouseEnter={() => setIdx(i)}
              onClick={() => select(it)}>
              <span className={'cmdk-icon ' + (it.kind === 'Điều hướng' ? 'nav' : 'act')}><Icon name={it.icon} size={15} /></span>
              <span className="cmdk-label">{highlightedLabel(it.label, q)}</span>
              <span className={isRecent(it) ? 'cmdk-kind cmdk-recent' : 'cmdk-kind'}>{isRecent(it) ? 'Gần đây' : (it.group || it.kind)}</span>
            </li>
          ))}
        </ul>
        {!filtered.length && <div className="cmdk-empty" role="status">Không có lệnh khớp “{q}”.</div>}
        <div className="cmdk-foot"><span><kbd>↑</kbd><kbd>↓</kbd> di chuyển</span><span><kbd>Enter</kbd> chọn</span></div>
      </div>
    </div>
  );
}
