// components/ErrorBoundary.jsx — B4 ErrorBoundary: KHONG BAO GIO MAN HINH TRANG.
// Global + theo trang. Trang loi co nut "Thu lai" + lien ket ve trang chu.
import React from 'react';
import { ErrorState } from './ui/States.jsx';
import Button from './ui/Button.jsx';

// React.lazy caches a rejected module import; resetting the boundary alone cannot
// recover a stale deployment chunk. Reload only on explicit user interaction.
function isChunkError(error) {
  return error?.name === 'ChunkLoadError' || /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|loading chunk .* failed/i.test(String(error?.message || ''));
}

export class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
    this.reset = this.reset.bind(this);
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // Khong in du lieu ca nhan / token ra console
    if (typeof console !== 'undefined' && console.error) {
      console.error('[ErrorBoundary]', this.props.name || 'app', isChunkError(error) ? 'chunk-load' : 'render-error');
    }
  }

  componentDidUpdate(previousProps) {
    // Query-only navigation can recover a failed route without remounting a
    // healthy checkout/form on every search-param change.
    if (this.state.error && previousProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  reset() {
    if (isChunkError(this.state.error)) {
      window.location.reload();
      return;
    }
    this.setState({ error: null });
    this.props.onReset?.();
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const chunkError = isChunkError(error);

    // Loi 1 trang con -> render fallback cua trang do
    if (this.props.fallback) return this.props.fallback({ error, reset: this.reset });

    // Khong truyen onRetry vao ErrorState: truoc day ca ErrorState va khoi nut
    // ben duoi deu hien "thu lai" (2 CTA trung chuc nang). Gio chi mot cap nut
    // ro rang: thu lai (reset React) hoac roi trang.
    return (
      <div className="container" style={{ paddingBlock: 'var(--s-7)' }}>
        <ErrorState
          heading="Lỗi tải trang"
          title="Rất tiếc, trang này gặp lỗi"
          description={this.props.quiet ? null : chunkError ? 'Không tải được phiên bản trang hiện tại. Hãy tải lại trang để tiếp tục.' : 'Đã xảy ra lỗi không mong muốn. Bạn có thể thử lại hoặc quay về trang chủ.'}
        />
        <div style={{ marginTop: 'var(--s-4)', display: 'flex', gap: 'var(--s-2)', justifyContent: 'center', flexWrap: 'wrap' }}>
          <Button variant="subtle" icon="refresh" onClick={this.reset}>{chunkError ? 'Tải lại trang' : 'Thử lại'}</Button>
          <Button variant="ghost" onClick={() => { window.location.href = '/'; }}>Về trang chủ</Button>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
