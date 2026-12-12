'use strict';
// Sinh cac ma tran trong docs/audit tu CONTRACT + ROUTE + TEST that.
// Chay tu thu muc backend (can .env cho PG khong bat buoc: script chi doc file).
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, 'docs', 'audit');
const rp = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/contract/roles-permissions.json'), 'utf8'));
const matrix = rp.matrix || {};
const roleScopes = rp.role_scopes || {};

// 14 role gan duoc cho tai khoan (users.role CHECK) + 4 role chi la phong ban.
const USER_ROLES = ['owner', 'ceo', 'coo', 'cfo', 'director', 'manager', 'leader', 'legal', 'hr', 'accountant', 'warehouse', 'sales', 'cskh', 'staff'];
const DEPT_ONLY = ['marketing', 'it', 'qa', 'product'];
const ALL_ROLES = [...USER_ROLES, ...DEPT_ONLY];

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const writeCsv = (name, header, rows) => {
  const body = [header.join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n') + '\n';
  fs.writeFileSync(path.join(OUT, name), body, 'utf8');
  console.log('WROTE', name, rows.length, 'rows');
};

// ---------------------------------------------------------------- routes
const ROUTE_DIR = path.join(ROOT, 'backend', 'src', 'routes');
const MOUNT = {
  'auth.js': '/api/auth', 'sales.js': '/api', 'supply.js': '/api', 'finance.js': '/api',
  'gov-min.js': '/api', 'hr.js': '/api', 'helpdesk.js': '/api', 'marketing.js': '/api', 'overview.js': '/api',
  'notifications.js': '/api',
};
const routes = [];
for (const f of fs.readdirSync(ROUTE_DIR).filter((x) => x.endsWith('.js'))) {
  const src = fs.readFileSync(path.join(ROUTE_DIR, f), 'utf8');
  const lines = src.split('\n');
  lines.forEach((line, i) => {
    const m = /^router\.(get|post|patch|put|delete)\('([^']+)'/.exec(line.trim());
    if (!m) return;
    const [, method, p] = m;
    // Tim permission trong chinh dong do hoac cac dong noi tiep cua cung handler.
    const window = lines.slice(i, i + 6).join(' ');
    const permM = /require(Scoped|Perm)\('([^']+)'\)/.exec(window);
    const perm = permM ? permM[2] : null;
    const scoped = permM ? permM[1] === 'Scoped' : false;
    // Kiem tra scope TRONG handler (assertBusinessScope/assertResourceScope/enforceDept/
    // scopedList/scopeFilter/resolveScope) — nhieu route dung requirePerm + assert thu cong.
    // Chi lay than cua handler nay (dung truoc `router.` ke tiep) de khong lan sang route sau.
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      if (/^\s*(router\.|module\.exports)/.test(lines[j])) { end = j; break; }
    }
    const body = lines.slice(i, end).join('\n');
    const inHandler = /assertBusinessScope|assertResourceScope|enforceDept|scopedList|scopeFilter|canReadAllDepts|resolveScope/.test(body);
    routes.push({ file: f, method: method.toUpperCase(), path: (MOUNT[f] || '/api') + p, perm, scoped, inHandler });
  });
}
console.log('routes parsed:', routes.length);

// ---------------------------------------------------------------- test evidence
const TEST_DIR = path.join(ROOT, 'backend', 'tests');
const testFiles = fs.readdirSync(TEST_DIR).filter((x) => x.endsWith('.test.js'));
const testSrc = testFiles.map((f) => ({ f, src: fs.readFileSync(path.join(TEST_DIR, f), 'utf8') }));
function evidenceFor(routePath) {
  // Tim file test co nhac toi duong dan route (bo tham so dong).
  const needle = routePath.replace(/:[a-zA-Z_]+/g, '');
  const hits = testSrc.filter(({ src }) => {
    const base = needle.replace(/\/$/, '');
    return src.includes(base) || src.includes(base.replace('/api', '/api'));
  }).map(({ f }) => f);
  return hits.slice(0, 4);
}

// ---------------------------------------------------------------- frontend
const FE_DIR = path.join(ROOT, 'frontend', 'src');
function walk(d, out = []) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const feFiles = walk(FE_DIR).filter((p) => /\.jsx?$/.test(p) && !/\.test\./.test(p));
const feCalls = [];
for (const p of feFiles) {
  const src = fs.readFileSync(p, 'utf8');
  const re = /api\(\s*'(\/api\/[^'?]*)/g;
  let m;
  while ((m = re.exec(src))) feCalls.push({ file: path.relative(FE_DIR, p).replace(/\\/g, '/'), api: m[1] });
}
const TAB_OF = {
  'tabs/CeoTab.jsx': 'tab-ceo', 'tabs/SalesTab.jsx': 'tab-sales', 'tabs/FinanceTab.jsx': 'tab-finance',
  'tabs/OpsTab.jsx': 'tab-ops', 'tabs/CskhTab.jsx': 'tab-cskh', 'tabs/MarketingTab.jsx': 'tab-marketing',
  'tabs/HrTab.jsx': 'tab-hr', 'tabs/ItTab.jsx': 'tab-it', 'tabs/LegalTab.jsx': 'tab-legal',
  'tabs/QaTab.jsx': 'tab-qa', 'tabs/ProductTab.jsx': 'tab-product', 'tabs/ApprovalsTab.jsx': 'tab-approvals',
  'tabs/RoleDashboard.jsx': 'tab-role', 'App.jsx': 'shell', 'components/shell.jsx': 'shell',
};
function uiFor(routePath) {
  const hits = new Set();
  for (const c of feCalls) {
    if (routePath === c.api || routePath.startsWith(c.api + '/') || c.api.startsWith(routePath.replace(/\/:id$/, ''))) {
      hits.add(TAB_OF[c.file] || c.file);
    }
  }
  return [...hits];
}

// ---------------------------------------------------------------- PERMISSION MATRIX
{
  const perms = Object.keys(matrix).sort();
  const header = ['permission', 'granted_role_count', 'assignable_role_count', ...ALL_ROLES.map((r) => r),
    'account_assignable', 'role_scope_documented', 'notes'];
  const rows = perms.map((p) => {
    const granted = matrix[p] || [];
    const hasStar = granted.includes('*');
    const cells = ALL_ROLES.map((r) => (hasStar || granted.includes(r) ? 'Y' : ''));
    const assignable = ALL_ROLES.filter((r) => USER_ROLES.includes(r) && (hasStar || granted.includes(r)));
    const deptOnly = ALL_ROLES.filter((r) => DEPT_ONLY.includes(r) && granted.includes(r));
    return [
      p, granted.length, assignable.length, ...cells,
      assignable.length ? 'YES' : 'NO',
      assignable.every((r) => roleScopes[r]) ? 'YES' : 'PARTIAL',
      deptOnly.length ? `Chi role phong ban duoc liet ke: ${deptOnly.join(',')} (khong gan duoc cho tai khoan)` : '',
    ];
  });
  writeCsv('ROLE_PERMISSION_MATRIX.csv', header, rows);
}

// ---------------------------------------------------------------- API COVERAGE
{
  const header = ['method', 'route', 'source_file', 'permission', 'scope_enforced', 'roles_granted',
    'account_assignable_roles', 'frontend_ui', 'test_evidence', 'implementation_status'];
  const rows = routes.map((r) => {
    const granted = r.perm ? (matrix[r.perm] || []) : [];
    const hasStar = granted.includes('*');
    const assignable = ALL_ROLES.filter((x) => USER_ROLES.includes(x) && (hasStar || granted.includes(x)));
    const ui = uiFor(r.path);
    const ev = evidenceFor(r.path);
    const status = ev.length && ui.length ? 'IMPLEMENTED_AND_VERIFIED'
      : ev.length ? 'IMPLEMENTED_BUT_UNVERIFIED'
        : ui.length ? 'PARTIALLY_IMPLEMENTED' : 'IMPLEMENTED_BUT_UNVERIFIED';
    return [r.method, r.path, 'backend/src/routes/' + r.file, r.perm || '(authenticated only)',
      r.perm ? (r.scoped ? 'YES (requireScoped middleware)' : (r.inHandler ? 'YES (assert trong handler)' : 'NO (chi requirePerm)')) : 'N/A', granted.join(' '), assignable.join(' '),
      ui.join(' ') || '(khong co UI truc tiep)', ev.join(' ') || '(chua co test)', status];
  });
  writeCsv('ROLE_API_COVERAGE.csv', header, rows);
}

// ---------------------------------------------------------------- SECURITY TEST MATRIX
{
  const header = ['test_file', 'test_case_id', 'test_name', 'category', 'positive_or_negative', 'role_or_subject', 'assertion_evidence'];
  const rows = [];
  for (const { f, src } of testSrc) {
    // Tach than tung test de phan loai theo ASSERT THAT (khong chi theo ten).
    const starts = [...src.matchAll(/^test\('([^']+)'/gm)].map((m) => ({ name: m[1], idx: m.index }));
    starts.forEach((st, k) => {
      const body = src.slice(st.idx, k + 1 < starts.length ? starts[k + 1].idx : src.length);
      const name = st.name;
      const id = (name.match(/^([a-zA-Z0-9]+[-_.]?[a-zA-Z0-9]*):/) || [])[1] || '';
      // Bang chung tu choi THAT trong than test.
      const ev = [];
      if (/assert\.rejects|assert\.throws/.test(body)) ev.push('assert.rejects/throws');
      if (/status\s*[,)]?\s*===?\s*403|status:\s*403|\.status,\s*403/.test(body)) ev.push('403');
      if (/status\s*[,)]?\s*===?\s*401|status:\s*401|\.status,\s*401/.test(body)) ev.push('401');
      if (/status\s*[,)]?\s*===?\s*400|status:\s*400|\.status,\s*400/.test(body)) ev.push('400');
      if (/status\s*[,)]?\s*===?\s*409|status:\s*409|\.status,\s*409/.test(body)) ev.push('409');
      const isNeg = ev.some((e) => e !== 'assert.rejects/throws') || /assert\.rejects/.test(body);
      let cat = 'Business workflow';
      if (isNeg) cat = 'Security / authorization (negative)';
      else if (/scope|phong ban|dept/i.test(name + body.slice(0, 300))) cat = 'Scope / data isolation';
      else if (/tinh|KPI|amount|cong no|duyet/i.test(name)) cat = 'Business calculation';
      const subj = (/\((staff|manager|warehouse|accountant|cskh|hr|legal|cfo|ceo|owner|director|leader|sales)\)/.exec(name) || [])[1] || '';
      rows.push([f, id, name.replace(/,/g, ';'), cat, isNeg ? 'negative' : 'positive', subj, ev.join(' ') || 'assert gia tri']);
    });
  }
  writeCsv('ROLE_SECURITY_TEST_MATRIX.csv', header, rows);
}

// ---------------------------------------------------------------- WORKFLOW MATRIX
{
  // Workflow -> buoc -> (permission that, role trong contract, API that, UI that)
  const WF = [
    ['Order-to-Cash', 'Lead', 'sales.leads.read', '/api/leads (GET)', 'tab-sales'],
    ['Order-to-Cash', 'Tao lead', 'leads.write', '/api/leads (POST)', 'tab-sales'],
    ['Order-to-Cash', 'Chuyen lead -> khach hang', 'leads.write', '/api/leads/:id/convert (POST)', 'tab-sales'],
    ['Order-to-Cash', 'Khach hang', 'sales.customers.read', '/api/customers (GET)', 'tab-sales'],
    ['Order-to-Cash', 'Tao khach hang', 'customers.write', '/api/customers (POST)', 'tab-sales'],
    ['Order-to-Cash', 'Bao gia', 'sales.quotes.read', '/api/quotes (GET)', 'tab-sales'],
    ['Order-to-Cash', 'Tao bao gia', 'quotes.write', '/api/quotes (POST)', 'tab-sales'],
    ['Order-to-Cash', 'Hop dong', 'sales.contracts.read', '/api/contracts (GET)', 'tab-sales'],
    ['Order-to-Cash', 'Gui hop dong duyet', 'quotes.write', '/api/contracts/:id/submit-approval (POST)', 'tab-sales'],
    ['Order-to-Cash', 'Duyet hop dong', 'approvals.decide', '/api/approvals/:id/decide (POST)', 'tab-approvals'],
    ['Order-to-Cash', 'Tao don', 'orders.write', '/api/orders (POST)', 'tab-sales'],
    ['Order-to-Cash', 'Duyet don (>=50tr)', 'approvals.decide', '/api/approvals/:id/decide (POST)', 'tab-approvals'],
    ['Order-to-Cash', 'Van don', 'shipments.write', '/api/shipments (POST)', 'tab-ops'],
    ['Order-to-Cash', 'Cong no phai thu', 'debts.write', '/api/debts (POST)', 'tab-finance'],
    ['Order-to-Cash', 'Ghi nhan thanh toan', 'payments.write', '/api/payments (POST)', 'tab-finance'],
    ['Order-to-Cash', 'Doi soat', 'payments.write', '/api/reconcile/run (POST)', 'tab-finance'],
    ['Order-to-Cash', 'Phan bo tien cho', 'payments.write', '/api/unallocated-payments/:id/allocate (POST)', 'tab-finance'],
    ['Procure-to-Pay', 'Tao PO', 'po.write', '/api/purchase-orders (POST)', 'tab-ops'],
    ['Procure-to-Pay', 'Duyet PO', 'approvals.decide', '/api/approvals/:id/decide (POST)', 'tab-approvals'],
    ['Procure-to-Pay', 'Nhan hang (goods receipt)', 'po.write', '/api/purchase-orders/:id/receive (POST)', 'tab-ops'],
    ['Procure-to-Pay', 'Cong no phai tra', 'debts.write', '/api/debts (POST)', 'tab-finance'],
    ['Procure-to-Pay', 'Thanh toan NCC', 'payments.write', '/api/payments (POST)', 'tab-finance'],
    ['Inventory', 'Nhap kho', 'stock.write', '/api/stock/in (POST)', 'tab-ops'],
    ['Inventory', 'Xuat kho', 'stock.write', '/api/stock/out (POST)', 'tab-ops'],
    ['Inventory', 'Canh bao ton kho', 'ops.alerts.read', '/api/ops/alerts (GET)', 'tab-ops'],
    ['Inventory', 'Danh muc san pham', 'products.read', '/api/products (GET)', 'tab-ops'],
    ['Inventory', 'Tao san pham', 'products.write', '/api/products (POST)', 'tab-ops'],
    ['Inventory', 'QA kiem hang', 'qa.write', '/api/qa-checks (POST)', 'tab-qa'],
    ['Customer Support', 'Tao ticket', 'tickets.write', '/api/cskh/tickets (POST)', 'tab-cskh'],
    ['Customer Support', 'Xu ly ticket', 'tickets.write', '/api/cskh/tickets/:id (PATCH)', 'tab-cskh'],
    ['Customer Support', 'Theo doi SLA', 'cskh.sla.read', '/api/cskh/sla (GET)', 'tab-cskh'],
    ['Customer Support', 'Danh gia CSAT', 'cskh.csat.read', '/api/cskh/csat (GET)', 'tab-cskh'],
    ['Customer Support', 'Khach danh gia', 'tickets.write', '/api/ratings (POST)', 'tab-cskh'],
    ['Customer Support', 'Chat ho tro', 'chat.write', '/api/cskh/chat (POST)', 'tab-cskh'],
    ['HR Lifecycle', 'Doc nhan su', 'hr.read', '/api/employees (GET)', 'tab-hr'],
    ['HR Lifecycle', 'Tao nhan su', 'employees.write', '/api/employees (POST)', 'tab-hr'],
    ['HR Lifecycle', 'Cham cong vao', 'attendance.checkin', '/api/attendance/checkin (POST)', 'tab-hr'],
    ['HR Lifecycle', 'Cham cong ra', 'attendance.checkin', '/api/attendance/checkout (POST)', 'tab-hr'],
    ['HR Lifecycle', 'Cham cong hom nay', 'hr.read', '/api/hr/today (GET)', 'tab-hr'],
    ['HR Lifecycle', 'Xem truoc luong', 'hr.read', '/api/hr/payroll-preview (GET)', 'tab-hr'],
    ['HR Lifecycle', 'Tuyen dung', 'employees.write', '/api/recruitments (POST)', 'tab-hr'],
    ['HR Lifecycle', 'Dao tao', 'employees.write', '/api/trainings (POST)', 'tab-hr'],
    ['IT Incident', 'Ghi nhan su co', 'it.write', '/api/it-incidents (POST)', 'tab-it'],
    ['IT Incident', 'Xu ly su co', 'it.write', '/api/it-incidents/:id (PATCH)', 'tab-it'],
    ['IT Incident', 'Suc khoe he thong', 'it.health.read', '/api/it/health (GET)', 'tab-it'],
    ['QA', 'Doc kiem QA', 'qa.checks.read', '/api/qa-checks (GET)', 'tab-qa'],
    ['QA', 'Ghi kiem QA', 'qa.write', '/api/qa-checks (POST)', 'tab-qa'],
    ['Legal', 'Rui ro phap ly', 'risks.read', '/api/risks (GET)', 'tab-legal'],
    ['Legal', 'Tao rui ro', 'risks.write', '/api/risks (POST)', 'tab-legal'],
    ['Legal', 'Kiem toan', 'audit.read', '/api/audit (GET)', 'tab-legal'],
    ['Marketing', 'Chien dich', 'marketing.campaigns.read', '/api/campaigns (GET)', 'tab-marketing'],
    ['Marketing', 'Tao chien dich', 'campaigns.write', '/api/campaigns (POST)', 'tab-marketing'],
    ['Marketing', 'ROI', 'marketing.reports.read', '/api/marketing/roi (GET)', 'tab-marketing'],
    ['Product', 'Tinh nang', 'product.features.read', '/api/product-features (GET)', 'tab-product'],
    ['Product', 'Tao tinh nang', 'productfeat.write', '/api/product-features (POST)', 'tab-product'],
    ['Governance', 'Tao de xuat duyet', 'approvals.request', '/api/approvals (POST)', 'tab-approvals'],
    ['Governance', 'Doc hang cho', 'approvals.read', '/api/approvals (GET)', 'tab-approvals'],
    ['Governance', 'Doc de xuat cua toi', 'approvals.request', '/api/approvals/mine (GET)', 'tab-role'],
    ['Governance', 'Quyet dinh duyet', 'approvals.decide', '/api/approvals/:id/decide (POST)', 'tab-approvals'],
    ['Governance', 'Kiem toan', 'audit.read', '/api/audit (GET)', 'tab-legal'],
    ['Governance', 'Mo khoa tai khoan', 'users.unlock', '/api/users/:id/unlock (POST)', 'shell'],
    ['IAM', 'Doi vai tro', 'users.write', '/api/auth/users/:id/role (POST)', 'shell'],
    ['IAM', 'Khoa tai khoan', 'users.write', '/api/auth/users/:id/lock (POST)', 'shell'],
    ['IAM', 'Dat lai mat khau', 'users.write', '/api/auth/users/:id/reset-password (POST)', 'shell'],
    ['Dashboard', 'Tong quan phong ban', 'departments.overview.read', '/api/departments/overview (GET)', 'tab-role'],
    ['Dashboard', 'Dashboard dieu hanh', 'executive.dashboard.read', '/api/agent/brief (GET)', 'tab-ceo'],
    ['Dashboard', 'Bao cao dieu hanh', 'executive.reports.read', '/api/agent/brief (GET)', 'tab-ceo'],
    ['Dashboard', 'KPI kinh doanh', 'sales.kpi.read', '/api/sales/kpi (GET)', 'tab-sales'],
    ['Dashboard', 'KPI tai chinh', 'finance.read', '/api/finance/kpis (GET)', 'tab-finance'],
    ['Dashboard', 'Dong tien', 'finance.read', '/api/finance/cashflow (GET)', 'tab-finance'],
  ];
  const header = ['business_process', 'action', 'permission', 'api_route', 'frontend_module', 'api_exists_in_code',
    'roles_with_permission', 'account_assignable_roles', 'scope_of_assignable_roles', 'implementation_status'];
  // Bang chung: route co that trong backend? UI co goi that trong frontend?
  const routeExists = (apiPath) => {
    const p = apiPath.split(' ')[0];
    const m = (apiPath.match(/\((GET|POST|PATCH|PUT|DELETE)\)/) || [])[1] || '';
    if (!m) return routes.some((r) => r.path === p);
    return routes.some((r) => r.path === p && r.method === m);
  };
  // UI chi tinh la CO khi frontend THUC SU goi API do (khong chi vi tab ton tai).
  const uiExists = (apiPath) => uiFor(apiPath.split(' ')[0]).length > 0;
  const uiOf = (apiPath, ui) => (uiExists(apiPath) ? ui : '(khong co UI goi API)');
  const rows = WF.map((w) => {
    const [proc, action, perm, apiPath, ui] = w;
    const granted = matrix[perm] || [];
    const hasStar = granted.includes('*');
    const assignable = ALL_ROLES.filter((r) => USER_ROLES.includes(r) && (hasStar || granted.includes(r)));
    const scopeOf = [...new Set(assignable.map((r) => (roleScopes[r] || {}).scope_read || '?'))].join('/');
    const hasRoute = routeExists(apiPath);
    const hasUi = uiExists(apiPath);
    const status = !assignable.length ? 'MISSING_PERMISSION'
      : !hasRoute ? 'MISSING_API'
        : hasUi ? 'IMPLEMENTED_AND_VERIFIED' : 'PARTIALLY_IMPLEMENTED_NO_UI';
    return [proc, action, perm, apiPath, uiOf(apiPath, ui), hasRoute ? 'YES' : 'NO',
      granted.join(' '), assignable.join(' '), scopeOf, status];
  });
  writeCsv('ROLE_BUSINESS_WORKFLOW_MATRIX.csv', header, rows);
}

// ---------------------------------------------------------------- DASHBOARD COVERAGE
{
  const feSrc = fs.readFileSync(path.join(FE_DIR, 'tabs', 'RoleDashboard.jsx'), 'utf8');
  const blockSection = feSrc.slice(feSrc.indexOf('const ROLE_BLOCKS'), feSrc.indexOf('function blocksFor'));
  // Parse theo TUNG DONG nhung xu ly ca truong hop mang nam tren 1 dong
  // (vd `hr: [['ov', 'Phong ban', '/api/departments/overview', 'dept']],`) —
  // neu chi doc dong dau tien se bo sot khoi cua role va bao sai "khong co dashboard".
  const blocks = {};
  let cur = null;
  for (const line of blockSection.split('\n')) {
    const k = /^\s{2}(\w+):\s*\[/.exec(line);
    if (k) { cur = k[1]; blocks[cur] = []; }
    if (!cur) continue;
    const re = /\['([^']+)',\s*'([^']+)',\s*'([^']+)'/g;
    let b;
    while ((b = re.exec(line))) blocks[cur].push(b.slice(1, 4));
  }
  const header = ['role', 'account_assignable', 'dashboard_blocks', 'apis_called', 'all_apis_permitted_by_role', 'menu_home_tab', 'role_permission_count', 'implementation_status', 'notes'];
  const HOME = { owner: 'ceo', ceo: 'ceo', coo: 'ops', cfo: 'finance', director: 'ceo', manager: 'ceo', leader: 'ceo', sales: 'sales', marketing: 'marketing', cskh: 'cskh', warehouse: 'ops', accountant: 'finance', hr: 'hr', it: 'it', legal: 'legal', staff: 'qa', qa: 'qa', product: 'product' };
  const rows = ALL_ROLES.map((r) => {
    const bl = blocks[r] || [];
    const apis = bl.map((b) => b[2]);
    const permsGranted = Object.keys(matrix).filter((p) => (matrix[p] || []).some((x) => x === '*' || x === r));
    // API nao cua dashboard can permission ma role KHONG co (uoc luong qua route map).
    const bad = apis.filter((a) => {
      const rt = routes.find((x) => a.startsWith(x.path.replace(/:[a-zA-Z_]+/g, '')) || x.path === a.split('?')[0]);
      if (!rt || !rt.perm) return false;
      return !(permsGranted.includes(rt.perm));
    });
    const hasBlock = bl.length > 0;
    // Role khong gan duoc cho tai khoan thi dashboard co dinh nghia cung KHONG mo duoc.
    const status = !USER_ROLES.includes(r) ? 'NOT_REACHABLE_ROLE_NOT_ASSIGNABLE'
      : hasBlock && !bad.length ? 'IMPLEMENTED_AND_VERIFIED'
        : hasBlock ? 'PARTIALLY_IMPLEMENTED'
          : 'MISSING_ROLE_DASHBOARD_MODULE_TAB_ONLY';
    const note = USER_ROLES.includes(r)
      ? (hasBlock ? '' : `Khong co khoi trong RoleDashboard; workspace chi qua tab module '${HOME[r] || '-'}'`)
      : 'Khoi co dinh nghia nhung KHONG the dang nhap: role nay khong nam trong users.role CHECK';
    return [r, USER_ROLES.includes(r) ? 'YES' : 'NO', bl.map((b) => b[1]).join(' | '), apis.join(' '),
      bad.length ? 'NO (403: ' + bad.join(' ') + ')' : 'YES',
      HOME[r] || '', permsGranted.length, status, note];
  });
  writeCsv('ROLE_DASHBOARD_COVERAGE.csv', header, rows);
}





