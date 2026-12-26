// Chạy trước module React, kể cả khi CSP chặn script nội tuyến.
(() => {
  const cafe = /^\/(demo-fb|san-pham|tim-kiem|khuyen-mai|gio|thanh-toan|xac-nhan|tra-cuu|dich-vu|tai-khoan)(\/|$)/.test(location.pathname);
  const container = document.createElement('div');
  container.className = cafe ? 'commerce-shell' : 'enterprise-shell';
  const header = document.createElement('header');
  header.className = cafe ? 'cafe-header' : 'site-header';
  const inner = document.createElement('div');
  inner.className = cafe ? 'cafe-header-inner' : 'container site-header-inner';
  inner.textContent = cafe ? 'BizOps Café' : 'BizOps AI';
  header.append(inner);
  container.append(header);
  container.setAttribute('aria-busy','true');
  document.getElementById('root').append(container);
})();
