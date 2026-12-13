import { Component } from 'react';
import { Icon } from './icons.jsx';

/**
 * Error boundary cấp workspace: một tab render lỗi KHÔNG được làm trắng toàn bộ ứng dụng.
 * Hiển thị lỗi trong phạm vi nội dung, giữ nguyên sidebar/topbar để người dùng chuyển tab khác.
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // Không log dữ liệu nghiệp vụ; chỉ thông tin kỹ thuật tối thiểu.
    try { console.error('workspace render error', { msg: String(error && error.message || error).slice(0, 300), component: info && info.componentStack ? String(info.componentStack).split('\n')[1]?.trim() : '' }); } catch { /* ignore */ }
  }

  componentDidUpdate(prev) {
    // Đổi tab (resetKey) => thử render lại từ đầu.
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="alert err alert-block" role="alert">
        <span className="alert-icon"><Icon name="alert" size={18} /></span>
        <div className="alert-body">
          <strong>Không hiển thị được nội dung này</strong>
          <div>{String(error.message || error)}</div>
          <div className="alert-code">Chuyển sang tab khác hoặc tải lại trang. Các tab còn lại vẫn hoạt động.</div>
        </div>
        <button type="button" className="btn small ghost" onClick={() => this.setState({ error: null })}>Thử lại</button>
      </div>
    );
  }
}
