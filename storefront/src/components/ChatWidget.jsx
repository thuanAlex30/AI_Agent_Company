import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { postChat } from '../services/api.js';
import Modal from './ui/Modal.jsx';
import Icon from './ui/Icon.jsx';
import Button from './ui/Button.jsx';

// SEC-01: KHONG co quick-question nao hoi "cong no theo SDT".
// Chi huong khach sang khu demo F&B hoac trang Tra cuu don (2 yeu to).
const CAFE = [
  {label:'Tìm món',go:'/tim-kiem'}, {label:'Thực đơn',go:'/san-pham'},
  {label:'Khuyến mãi',go:'/khuyen-mai'}, {label:'Giỏ hàng',go:'/gio'},
  {label:'Tra cứu đơn',go:'/tra-cuu'}, {label:'Hỗ trợ đặt món',go:'/ho-tro'},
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

const LS_KEY = 'bizops-chat-v1';
const MAX_LEN = 500;

function loadHist(key) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(v) ? v.slice(-30) : [];
  } catch { return []; }
}

export default function ChatWidget({cafe, quiet, path}) {
  const key = cafe ? 'bizops-cafe-chat' : LS_KEY;
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const track = () => setScrolled(window.scrollY > innerHeight);
    track();
    window.addEventListener('scroll',track,{passive:true});
    return () => window.removeEventListener('scroll',track);
  },[]);
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState(() => {
    const h = loadHist(key).filter(m => !m.typing);
    return h.length ? h : [{ me: false, text: cafe ? 'Bạn muốn tìm món, xem ưu đãi hay tra cứu đơn hàng?' : 'Em chào anh/chị! Em là trợ lý demo của BizOps AI (ERP + AI Agent). Mình hỏi về tính năng, quy trình mẫu hoặc mở demo F&B nhé.' }];
  });
  const [inp, setInp] = useState('');
  const [busy, setBusy] = useState(false);
  const logRef = useRef(null);
  const fab = useRef(null);
  useEffect(() => {
    const el = fab.current;
    if (!el) return;
    // Keep fixed controls clear of links and purchase actions, including after image/data loads.
    const update = () => {
      const rect = el.getBoundingClientRect();
      const controls = document.querySelectorAll('main :is(button,a:not(.pcard-media),input,select,textarea),footer :is(a,button)');
      const overlap = Array.from(controls).some(node => {
        const r = node.getBoundingClientRect();
        return r.width && r.right > rect.left && r.left < rect.right && r.top < rect.bottom && r.bottom > rect.top;
      });
      el.style.visibility = overlap ? 'hidden' : '';
    };
    let frame;
    const queue = () => {cancelAnimationFrame(frame); frame = requestAnimationFrame(update);};
    const observer = new ResizeObserver(queue);
    observer.observe(document.getElementById('main'));
    observer.observe(el);
    window.addEventListener('scroll',queue,{passive:true});
    window.addEventListener('resize',queue);
    queue();
    return () => {
      observer.disconnect(); cancelAnimationFrame(frame);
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
    try { localStorage.setItem(key, JSON.stringify(msgs.slice(-30))); } catch {}
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [msgs, open, key]);
  useEffect(() => { setOpen(false); },[path]);

  // Nut "Mo chat CSKH" tu trang Ho tro
  useEffect(() => {
    const fn = () => {if (!document.querySelector('[role="dialog"]')) setOpen(true);};
    window.addEventListener('bizops-open-chat', fn);
    return () => window.removeEventListener('bizops-open-chat', fn);
  }, []);

  async function send(text, go) {
    const q = (text ?? inp).trim();
    if (!q || busy) return;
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

    setBusy(true);
    const typingId = ++typingSeq.current;
    setMsgs((m) => [...m, { me: false, text: '…', typing: typingId }]);
    try {
      const d = await postChat({ message: q.slice(0, MAX_LEN) });
      setMsgs((m) => m.filter((x) => x.typing !== typingId).concat([
        { me: false, text: d.reply || 'Em đã nhận, CSKH phản hồi sớm ạ.' },
      ]));
    } catch (ex) {
      // 429 / 5xx / mat mang -> thong bao ro rang cho khach
      const msg = ex && ex.code === 'RATE_LIMIT'
        ? 'Bạn hỏi hơi nhanh, em cần nghỉ chút. Thử lại sau ít phút nhé.'
        : (ex && ex.status >= 500)
          ? 'Hệ thống đang bận, em chưa trả lời được. Bạn thử lại sau nhé.'
          : 'Mạng bận, mình thử lại nhé.';
      setMsgs((m) => m.filter((x) => x.typing !== typingId).concat([{ me: false, text: msg }]));
    } finally {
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
          <div className="chatlog" ref={logRef} aria-live="polite">
            {msgs.map((m, i) => (
              <div key={i} className={m.me ? 'msg me' : 'msg' + (m.typing ? ' typing' : '')}>
                {m.typing ? (
                  <span className="dots"><span>.</span><span>.</span><span>.</span></span>
                ) : m.text}
                {m.go ? (
                  <div>
                    <Button size="sm" onClick={() => { setOpen(false); nav(m.go); }}>Mở ngay →</Button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>

          <div className="quickq">
            {(cafe ? CAFE : QUICK).map((q) => (
              <button key={q.label} type="button" onClick={() => {if (cafe) {setOpen(false); nav(q.go);} else send(q.label,q.go);}}>{q.label}</button>
            ))}
          </div>

          <form className="chatform" onSubmit={(e) => { e.preventDefault(); send(); }}>
            <input
              aria-label="Nhắn tin"
              value={inp}
              onChange={(e) => setInp(e.target.value)}
              placeholder="Nhắn tin…"
              maxLength={MAX_LEN}
            />
            <Button size="sm" type="submit" loading={busy} disabled={busy}>Gửi</Button>
          </form>
      </Modal>
    </>
  );
}
