import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { friendlyErr } from '../hooks/useApi.js';
import { SectionCard } from './ui.jsx';
import './support-chat.css';

function Copy({ text }) {
  const [result, setResult] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setResult('Đã sao chép');
    } catch { setResult('Hãy chọn văn bản để sao chép'); }
  }
  return <button type="button" className="btn small ghost" onClick={copy} aria-live="polite">{result || 'Sao chép'}</button>;
}

// Only render text, emphasis and code. No HTML, links or remote resources.
function Reply({ text }) {
  return text.split('```').map((part, i) => {
    if (i % 2) {
      const code = part.replace(/^[\w.+#-]*\r?\n/, '').trimEnd();
      return <div className="reply-code" key={i}><pre tabIndex={0}><code>{code}</code></pre><Copy text={code} /></div>;
    }
    return <span key={i}>{part.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((token, j) => {
      if (!(j % 2)) return token;
      return token.startsWith('`') ? <code key={j}>{token.slice(1, -1)}</code> : <strong key={j}>{token.slice(2, -2)}</strong>;
    })}</span>;
  });
}

export default function SupportChat({ onTicket }) {
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  const [read, setRead] = useState(null);
  const log = useRef(null);
  const input = useRef(null);
  const lock = useRef(false);
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);
  const busy = messages.at(-1)?.pending;
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine !== false);
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);
  useEffect(() => {
    if (read == null && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, read]);

  async function submit(e) {
    e.preventDefault();
    const question = draft.trim();
    if (!question || lock.current || !online) return;
    lock.current = true;
    setRead(null);
    setDraft('');
    setMessages(prev => [...prev, { question, pending: true }]);
    input.current.focus();
    const controller = new AbortController();
    request.current = controller;
    let response;
    try {
      const data = await api('/api/cskh/chat', { method: 'POST', signal: controller.signal, body: JSON.stringify({ message: question }) });
      if (data?.createTicket) onTicket();
      response = typeof data?.reply === 'string' && data.reply.trim()
        ? { question, reply: data.reply }
        : { question, error: 'Chưa nhận được nội dung phản hồi.' };
    } catch (error) {
      if (controller.signal.aborted) return;
      response = { question, error: friendlyErr(error) };
    } finally {
      request.current = null;
      lock.current = false;
    }
    setMessages(prev => [...prev.slice(0, -1), response]);
  }

  return <SectionCard title="Chat hỗ trợ" desc="Lịch sử chỉ hiển thị trong lần mở trang này.">
    <div className="support-log" role="log" aria-label="Hội thoại hỗ trợ" tabIndex={0} ref={log}
      onScroll={e => {
        const el = e.currentTarget;
        setRead(el.scrollHeight - el.scrollTop - el.clientHeight < 32 ? null : messages.at(-1));
      }}>
      {!messages.length && <p className="muted">Gửi câu hỏi để bắt đầu cuộc trò chuyện.</p>}
      {messages.map((m, i) => <article key={i}>
        <div className="support-question"><small>Bạn</small>{m.question}</div>
        <div className="support-reply"><small>Trợ lý</small>
          {m.pending ? 'Đang chờ phản hồi…' : m.error
            ? <div role="alert">{m.error} <button type="button" disabled={!!draft} className="btn small ghost"
                onClick={() => { setDraft(m.question); input.current.focus(); }}>Soạn lại</button></div>
            : <><Reply text={m.reply} /><div><Copy text={m.reply} /></div></>}
        </div>
      </article>)}
    </div>
    {read && read !== messages.at(-1) && <button type="button" className="btn small" onClick={() => setRead(null)}>Tin nhắn mới ↓</button>}
    {!online && <p role="status">Đang ngoại tuyến. Bạn vẫn có thể soạn tin nhắn.</p>}
    <form className="support-compose" onSubmit={submit}>
      <textarea className="input" aria-label="Tin nhắn chat CSKH" placeholder="Nhập tin nhắn…" rows={2} ref={input}
        value={draft} onChange={e => setDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            e.currentTarget.form.requestSubmit();
          }
        }} />
      <button type="submit" className="btn" disabled={!draft.trim() || busy || !online}>Gửi</button>
    </form>
    <small className="muted">Enter để gửi · Shift + Enter để xuống dòng</small>
  </SectionCard>;
}
