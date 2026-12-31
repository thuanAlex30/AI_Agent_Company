// Chạy trước module React, kể cả khi CSP chặn script nội tuyến.
(() => {
  const container = document.createElement('div');
  container.className = 'commerce-shell';
  const header = document.createElement('header');
  header.className = 'cafe-header';
  const inner = document.createElement('div');
  inner.className = 'cafe-header-inner';
  inner.textContent = 'BizOps Café';
  header.append(inner);
  container.append(header);
  container.setAttribute('aria-busy','true');
  document.getElementById('root').append(container);
})();
