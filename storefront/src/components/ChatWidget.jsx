import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../store/auth.js';
import { postChat } from '../services/api.js';
import Modal from './ui/Modal.jsx';
import Icon from './ui/Icon.jsx';
import Button from './ui/Button.jsx';

// SEC-01: KHONG co quick-question nao hoi "cong no theo SDT".
// Chi huong khach sang khu demo F&B hoac trang Tra cuu don (2 yeu to).
const CAFE = [
  {label:'Tìm món',go:'/tim-kiem'}, {label:'Thực đơn',go:'/san-pham'},
  {label:'Khuyến mãi',go:'/khuyen-mai'}, {label:'Giỏ hàng',go:'/gio'},
  {label:'Tra cứu đơn',go:'/tra-cuu'}, {label:'Hỗ trợ đặt món',go:'/ho-tro/cafe'},
];
const QUICK = [
  { label: 'BizOps AI có gì?', go: null },
  { label: 'Xem demo F&B', go: '/demo-fb' },
  { label: 'AI Agent làm gì?', go: '/#ai-agent' },
  { label: 'Đăng ký demo', go: '/#demo' },
  { label: 'Hỗ trợ', go: '/ho-tro' },
];

const ANSWERS = {
  'BizOps AI có gì?': 'BizOps AI là ERP + AI Agent cho doanh nghiệp vừa và nhỏ: bán hàng, tài chính, kho, nhân sự, CSKH và phê duyệt trên một nền tảng. Xem chi tiết ở trang chủ hoặc mở khu Demo F&B (/demo-fb) để thử luồng mẫu.',
  'AI Agent làm gì?': 'Agent hiện tại là rule engine + RAG (trích tài liệu kèm nguồn) + 12 skill theo phòng ban + brief sáng. Em là bản demo hỗ trợ tra cứu, không phải hệ multi-agent tự hành.',
};

const MAX_LEN = 500;
function Answer({text}) {
  const [copied, setCopied] = useState(null);
  async function copy(code, i) {
    try { await navigator.clipboard.writeText(code); setCopied(i); }
    catch { setCopied(-1); }
  }
  return text.split('```').map((part,i) => {
    if (!(i % 2)) return part;
    const code = part.replace(/^[\w+#.-]*\r?\n/, '').trimEnd();
    return <div key={i}><pre tabIndex={0}><code>{code}</code></pre>
      <Button size="sm" variant="ghost" onClick={() => copy(code,i)}>{copied === i ? 'Đã sao chép' : copied === -1 ? 'Chọn và sao chép thủ công' : 'Sao chép mã'}</Button>
    </div>;
  });
}

export default function ChatWidget(props) {
  const auth = useAuth();
  return <ChatSession key={auth.account?.id ?? auth.status} {...props}/>;
}

function ChatSession({cafe, quiet, path}) {
  const input = useRef(null);
  const active = useRef(null);
  const composing = useRef(false);
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine !== false);
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      active.current?.abort();
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const track = () => setScrolled(window.scrollY > innerHeight);
    track();
    window.addEventListener('scroll',track,{passive:true});
    return () => window.removeEventListener('scroll',track);
  },[]);
  const [open, setOpen] = useState(false);
  const [openPath, setOpenPath] = useState(path);
  if (openPath !== path) {
    setOpenPath(path);
    setOpen(false);
  }
  const [msgs, setMsgs] = useState(() => {
    return [{ me: false, text: cafe ? 'Bạn muốn tìm món, xem ưu đãi hay tra cứu đơn hàng?' : 'Em chào anh/chị! Em là trợ lý demo của BizOps AI (ERP + AI Agent). Mình hỏi về tính năng, quy trình mẫu hoặc mở demo F&B nhé.' }];
  });
  const [inp, setInp] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const logRef = useRef(null);
  const follow = useRef(true);
  const [lastRead, setLastRead] = useState(null);
  function showLatest() {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
    follow.current = true;
    setLastRead(null);
  }
  const fab = useRef(null);
  useEffect(() => {
    const el = fab.current;
    if (!el || open) return;
    // Keep fixed controls clear of links and purchase actions, including after image/data loads.
    const update = () => {
      const rect = el.getBoundingClientRect();
      const controls = document.querySelectorAll('main :is(button,a:not(.pcard-media),input,select,textarea,.b2b-workflow,.pcard-price),footer :is(a,button)');
      const overlap = Array.from(controls).some(node => {
        const r = node.getBoundingClientRect();
        return r.width && r.right > rect.left && r.left < rect.right && r.top < rect.bottom && r.bottom > rect.top;
      });
      const visibility = overlap && !el.contains(document.activeElement) ? 'hidden' : '';
      if (el.style.visibility !== visibility) el.style.visibility = visibility;
    };
    let frame;
    const queue = () => {cancelAnimationFrame(frame); frame = requestAnimationFrame(update);};
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(queue) : null;
    const main = document.getElementById('main');
    if (main) observer?.observe(main);
    observer?.observe(el);
    el.addEventListener('focusout',queue);
    window.addEventListener('scroll',queue,{passive:true});
    window.addEventListener('resize',queue);
    queue();
    return () => {
      observer?.disconnect(); cancelAnimationFrame(frame);
      el.removeEventListener('focusout',queue);
      window.removeEventListener('scroll',queue);
      window.removeEventListener('resize',queue);
    };
  },[quiet,path,open]);
  // Bo dem cho id tin nhan "dang go": Date.now() la ham khong tinh khiet nen bi
  // lint (react-hooks/purity) chan trong than render. Bo dem tang dan cho ket qua
  // duy nhat ma khong phu thuoc dong ho, va khong trung khi 2 tin trong cung 1ms.
  const typingSeq = useRef(0);
  const nav = useNavigate();

  useEffect(() => {
    if (!open) follow.current = true;
    if (logRef.current && follow.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [msgs, open]);

  // Nut "Mo chat CSKH" tu trang Ho tro
  useEffect(() => {
    const fn = () => {if (!document.querySelector('[role="dialog"]')) setOpen(true);};
    window.addEventListener('bizops-open-chat', fn);
    return () => window.removeEventListener('bizops-open-chat', fn);
  }, []);

  async function send(text, go) {
    const q = (text ?? inp).trim();
    if (!q || pending.current || composing.current || (!online && !go && !ANSWERS[q])) return;
    showLatest();
    setInp('');
    setMsgs((m) => [...m, { me: true, text: q }]);

    if (go) {
      setMsgs((m) => [...m, { me: false, text: `Dạ, em mở trang ${q} cho mình nhé.`, go }]);
      return;
    }
    if (ANSWERS[q]) {
      setMsgs((m) => [...m, { me: false, text: ANSWERS[q] }]);
      return;
    }

    pending.current = true;
    setBusy(true);
    const typingId = ++typingSeq.current;
    setMsgs((m) => [...m, { me: false, text: '…', typing: typingId }]);
    try {
      active.current = new AbortController();
      const d = await postChat({ message: q.slice(0, MAX_LEN) }, active.current.signal);
      if (active.current.signal.aborted) return;
      setMsgs((m) => m.filter((x) => x.typing !== typingId).concat([
        { me: false, text: typeof d?.reply === 'string' && d.reply.trim() ? d.reply : 'Chưa nhận được phản hồi. Vui lòng thử lại.' },
      ]));
    } catch (ex) {
      if (active.current?.signal.aborted) return;
      // 429 / 5xx / mat mang -> thong bao ro rang cho khach
      const msg = ex && ex.code === 'RATE_LIMIT'
        ? 'Bạn hỏi hơi nhanh, em cần nghỉ chút. Thử lại sau ít phút nhé.'
        : (ex && ex.status >= 500)
          ? 'Hệ thống đang bận, em chưa trả lời được. Bạn thử lại sau nhé.'
          : 'Mạng bận, mình thử lại nhé.';
      setMsgs((m) => m.filter((x) => x.typing !== typingId).concat([{ me: false, text: msg, retry: q }]));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      {!quiet && <div ref={fab} className="fab">
        <button type="button" aria-label={open ? 'Đóng chat hỗ trợ' : 'Mở chat hỗ trợ'} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)}>
          <Icon name={open ? 'close' : 'chat'} size={24} />
        </button>
        {scrolled && <button type="button" className="secondary" aria-label="Lên đầu trang" onClick={() => window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })}>
          <Icon name="arrowUp" size={22} />
        </button>}
      </div>}

      <Modal open={open} variant="chat" onClose={() => setOpen(false)} title={cafe ? 'Hỗ trợ đặt món' : 'Trợ lý BizOps AI'}>
          <small className="chat-session" role="status">{online ? 'Tin nhắn chỉ được giữ trong phiên này.' : 'Ngoại tuyến · Bạn vẫn có thể soạn tin.'}</small>
          <div className="chatlog" role="log" aria-label="Tin nhắn hỗ trợ" tabIndex={0} ref={logRef} aria-live="polite"
            onScroll={e => {
              const el = e.currentTarget;
              follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
              setLastRead(follow.current ? null : msgs.at(-1));
            }}>
            {msgs.map((m, i) => (
              <div key={i} className={m.me ? 'msg me' : 'msg' + (m.typing ? ' typing' : '')}>
                {m.typing ? (
                  <span className="dots"><span>.</span><span>.</span><span>.</span></span>
                ) : m.me ? m.text : <Answer text={m.text}/>}
                {m.retry && <Button variant="ghost" size="sm" disabled={busy || Boolean(inp)} onClick={() => {
                  setInp(m.retry); input.current?.focus();
                }}>Soạn lại</Button>}
                {m.go ? (
                  <div>
                    <Button size="sm" onClick={() => { setOpen(false); nav(m.go); }}>Mở ngay →</Button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>

          <div className="quickq">
            {lastRead && lastRead !== msgs.at(-1) && !busy && <button type="button" onClick={showLatest}>Tin nhắn mới ↓</button>}
            {(cafe ? CAFE : QUICK).map((q) => (
              <button key={q.label} type="button" onClick={() => {if (cafe) {setOpen(false); nav(q.go);} else send(q.label,q.go);}}>{q.label}</button>
            ))}
          </div>

          <form className="chatform" onSubmit={(e) => { e.preventDefault(); send(); }}>
            <input
              aria-label="Nhắn tin" ref={input} enterKeyHint="send"
              onCompositionStart={() => { composing.current = true; }}
              onCompositionEnd={() => { composing.current = false; }}
              onKeyDown={e => { if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.stopPropagation(); }}
              value={inp}
              onChange={(e) => setInp(e.target.value)}
              placeholder="Nhắn tin…"
              maxLength={MAX_LEN}
            />
            <Button size="sm" type="submit" loading={busy} disabled={busy || !online || !inp.trim()}>Gửi</Button>
          </form>
      </Modal>
    </>
  );
}
