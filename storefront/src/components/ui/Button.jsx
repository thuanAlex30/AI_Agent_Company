// components/ui/Button.jsx — Button Experience 2.0
//
// Một primitive duy nhất cho toàn bộ storefront. Giữ 100% API cũ
// (variant primary/ghost/subtle/link, size sm/md/lg, icon, iconRight, loading,
// disabled, full, type) và bổ sung variant/size mới theo hướng không phá vỡ.
//
// Quy ước trạng thái:
//   - loading  -> disabled thật + aria-busy, giữ NGUYÊN kích thước (spinner
//                 chiếm đúng chỗ icon) nên chữ không nhảy.
//   - disabled -> disabled thật + class is-disabled (CSS giảm opacity nhưng
//                 vẫn đủ tương phản đọc được).
//   - icon-only (không có children) -> BẮT BUỘC có accessible name; nếu lập
//                 trình viên quên `aria-label`, rơi về `title` để không bao
//                 giờ có nút vô danh cho trình đọc màn hình.
import React from 'react';
import Icon from './Icon.jsx';

const VARIANTS = {
  primary: 'btn-primary',
  ghost: 'btn-ghost',
  subtle: 'btn-subtle',
  link: 'btn-link',
  outline: 'btn-outline',
  danger: 'btn-danger',
  success: 'btn-success',
  icon: 'btn-icon',
};

const SIZES = { xs: 'ui-btn-xs', sm: 'ui-btn-sm', md: '', lg: 'ui-btn-lg', xl: 'ui-btn-xl' };

export default function Button({
  children, variant = 'primary', size = 'md', icon = null, iconRight = null,
  loading = false, disabled = false, full = false, type = 'button',
  className = '', title, ...rest
}) {
  const isDisabled = disabled || loading;
  const iconOnly = !children;
  const iconSize = size === 'sm' || size === 'xs' ? 16 : size === 'lg' || size === 'xl' ? 20 : 18;

  // Nút chỉ có icon mà thiếu aria-label: dùng title làm tên dự phòng.
  const a11y = iconOnly && !rest['aria-label'] && title ? { 'aria-label': title } : {};

  return (
    <button
      type={type}
      className={[
        'ui-btn', VARIANTS[variant] || VARIANTS.primary,
        SIZES[size] ?? '', iconOnly ? 'ui-btn-icon' : '',
        full ? 'ui-btn-full' : '', isDisabled ? 'is-disabled' : '', className,
      ].filter(Boolean).join(' ')}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      title={title}
      {...a11y}
      {...rest}
    >
      {loading
        ? <span className="spinner" aria-hidden="true" />
        : (icon ? <Icon name={icon} size={iconSize} className="is-lead" /> : null)}
      {children ? <span className="ui-btn-label">{children}</span> : null}
      {!loading && iconRight ? <Icon name={iconRight} size={iconSize} className="is-arrow" /> : null}
    </button>
  );
}
