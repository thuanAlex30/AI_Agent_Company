// scope.js — SEC-01 + Phase 3 (P0-3/4/5, P2-19): enforce department/resource
// scope SERVER-SIDE, FAIL-CLOSED.
//
// V8.1 — tri het loi goc:
//   - RESOURCE_DEPT truoc day map phan lon bang nghiep vu ve `null` =>
//     `assertResourceScope` BO QUA check => IDOR (doi URL id don cua phong ban
//     khac van doc/ghi duoc). P0-4.
//   - `scopeFilter` giu row KHONG co dept ("khong phai du lieu phong ban") =>
//     fail-OPEN. P0-3.
//   - Chi `hr.js` goi `scopeFilter`; cac route khac (sales/finance/supply/
//     gov-min/overview/helpdesk/marketing) doc TOAN BO du lieu. P0-5.
//
// Co che moi (Phase 3):
//   1. resolveScope(user)  -> { role, dept, userDept, allDepts, depts, denied }
//      - owner/ceo          -> allDepts = true
//      - declared === 'multi' -> dept cua user + cay con (SCOPE_DEPT_SUBTREE)
//        neu user.dept_code == null => DENIED = true (fail-closed)
//   2. enforceDept(user, deptCode)      -> 403 neu ngoai scope
//   3. scopeFilter(user, rows, deptField) -> fail-closed (row khong dept => lo)
//   4. assertResourceScope(conn, user, table, id) -> dung cot that neu co,
//      nguoc lai FAIL-CLOSED (khong con im lang bo qua)
//   5. assertBusinessScope(conn, user, table, id) -> doc `resource_dept`
//   6. scopedList / scopedRows(conn, user, table, baseSql, params)
//   7. requireScoped(perm, opts) -> middleware dung chung cho MOI route
//
// Dữ liệu nguồn: bang `resource_dept` (migration 005_dept_scope) — service so
// huu ghi vao bang nay TRONG CUNG transaction voi du lieu (INV-2).
const fs = require('fs');
const path = require('path');
const { AppError } = require('./errors');

let rolesCache = null;
function loadRoles() {
  if (!rolesCache) {
    rolesCache = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'docs/contract/roles-permissions.json'), 'utf8'));
  }
  return rolesCache;
}

// Phong ban con truc tiep — dung de mo rong scope cho truong phong/giam doc khoi.
// PHASE 8 (D11): doc tu CONTRACT (docs/contract/roles-permissions.json::dept_subtree)
// thay vi hardcode trong JS. Contract la nguon su that; JS chi giu fallback toi thieu
// de he thong van chay neu contract thieu khoa (nhung luc do verify se bao).
const SCOPE_DEPT_SUBTREE = (() => {
  const fallback = {
    ceo: ['ceo', 'sales', 'marketing', 'cskh', 'ops', 'supply', 'finance', 'hr', 'it', 'legal', 'qa', 'product'],
    sales: ['sales', 'cskh', 'marketing'],
    marketing: ['marketing'],
    cskh: ['cskh'],
    supply: ['supply', 'ops'],
    ops: ['ops'],
    finance: ['finance'],
    hr: ['hr'],
    it: ['it'],
    legal: ['legal'],
    qa: ['qa'],
    product: ['product'],
  };
  try {
    const fromContract = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', '..', 'docs/contract/roles-permissions.json'), 'utf8')
    ).dept_subtree;
    if (fromContract && typeof fromContract === 'object' && Object.keys(fromContract).length) return fromContract;
  } catch (e) {
    // Contract khong doc duoc => dung fallback (khong im lang: verify bat buoc contract phai co).
  }
  return fallback;
})();

const ALL_DEPTS = Array.from(new Set(Object.values(SCOPE_DEPT_SUBTREE).flat()));

/**
 * Tra ve scope quyen doc theo phong ban cho 1 user.
 * FAIL-CLOSED: user khong co dept_code va vai la 'multi' => denied = true.
 */
function resolveScope(user) {
  const role = user && user.role;
  const roles = loadRoles();
  const scope = (roles.role_scopes || {})[role] || {};
  const declared = scope.dept || 'multi';
  const userDept = (user && user.dept_code) || null;
  // Phase 3 (§4.6): `scope_read` = 'all' | 'dept' | 'own' | 'none'.
  //   - 'all'  : doc duoc MOI phong ban (chi ap dung cho du lieu HANH CHINH —
  //              vd nhan su; KHONG mo rong quyen tren du lieu kinh doanh).
  //   - 'dept' : phong ban cua user + cay con.
  //   - 'own'  : chi du lieu cua chinh minh.
  //   - 'none' : khong doc du lieu nghiep vu.
  const scopeRead = scope.scope_read || 'dept';

  // Vai toan cuc: doc moi noi dung (ngoai tru phan quyen tien/luong rieng).
  if (role === 'owner' || role === 'ceo') {
    return { role, dept: declared, userDept, allDepts: true, depts: ALL_DEPTS, denied: false, scopeRead };
  }
  // Vai theo khoi (director/coo/manager/leader/staff): phong ban cua user + cay con.
  if (declared === 'multi') {
    if (!userDept) {
      // FAIL-CLOSED: khong resolve duoc phong ban => khong duoc thay gi.
      return { role, dept: declared, userDept: null, allDepts: false, depts: [], denied: true, scopeRead };
    }
    // `scope_read: 'own'` (vd staff) chi duoc thay phong ban CUA MINH, khong ke
    // thua cay con cua khoi. Truoc day truong nay bi bo qua hoan toan => nhan
    // vien Sales doc duoc ca CSKH/Marketing. Thu hep la fail-closed va dung
    // nghia contract; quyen cu the tung route van do RBAC quyet dinh.
    const subtree = scopeRead === 'own' ? [] : (SCOPE_DEPT_SUBTREE[userDept] || []);
    const depts = [userDept, ...subtree];
    return { role, dept: declared, userDept, allDepts: false, depts: Array.from(new Set(depts)), denied: false, scopeRead };
  }
  // Vai gan 1 phong ban.
  return { role, dept: declared, userDept, allDepts: false, depts: [declared], denied: false, scopeRead };
}

/**
 * Phase 3 (§4.5, hr.js): vai `scope_read='all'` (vd HR) duoc doc du lieu
 * HANH CHINH (nhan su / cham cong / tuyen dung / dao tao) cua TOAN CONG TY.
 * KHONG ap dung cho du lieu kinh doanh (don, khach, cong no...) — van scope
 * theo phong ban.
 */
function canReadAllDepts(user) {
  const s = resolveScope(user);
  return s.allDepts || s.scopeRead === 'all';
}

/**
 * Kiem tra mot phong ban co thuoc scope doc cua user khong.
 * @returns {boolean}
 */
function canAccessDept(user, deptCode) {
  const s = resolveScope(user);
  if (s.allDepts) return true;
  if (s.denied) return false;
  if (!deptCode) return false; // FAIL-CLOSED: khong ro phong ban => khong cho
  return s.depts.includes(String(deptCode));
}

/**
 * Nem AppError 403 neu phong ban khong thuoc scope.
 *
 * PHASE 8 (D11) FAIL-CLOSED: truoc day `if (!deptCode) return true` (fail-OPEN)
 * trong khi `canAccessDept(user, null)` tra `false` => 2 ham bat dong.
 * Resource khong ro phong ban thi KHONG duoc coi la "ai cung doc duoc".
 * Caller that su muon bo qua phai kiem tra `deptCode` truoc khi goi.
 */
function enforceDept(user, deptCode, what = 'du lieu') {
  if (canAccessDept(user, deptCode)) return true;
  throw new AppError('FORBIDDEN', `Ban khong co quyen truy cap ${what} cua phong ban ${deptCode}`, 403);
}

/**
 * Loc bo cac row thuoc ngoai scope (FAIL-CLOSED).
 *
 * - `deptField === null` => bang khong goc voi phong ban; caller PHAI loc tay
 *   (hoac dung scopedList noi resource_dept).
 * - Row thieu `dept_code` => LO (khong giu).
 */
function scopeFilter(user, rows, deptField = 'dept_code') {
  if (!Array.isArray(rows)) return rows;
  const s = resolveScope(user);
  if (s.allDepts) return rows;
  if (deptField === null) return rows;
  if (s.denied) return [];
  return rows.filter((r) => {
    const d = r && r[deptField];
    if (d == null || d === '') return false;   // FAIL-CLOSED
    return s.depts.includes(String(d));
  });
}

// Bang -> cot dept_code that (chi cho bang co cot phong ban).
// Cac bang nghiep vu KHONG co cot dept_code -> dung `resource_dept` qua
// assertBusinessScope / scopedList (KHONG duoc bo qua).
const RESOURCE_DEPT = {
  employees: 'dept_code',
  recruitments: 'dept_code',
  budgets: 'dept_code',
  sop_tasks: 'dept_code',
  trainings: 'dept_code',
};

/**
 * Phase 3 (4.2) — quy tac suy ra dept_code khi tao ban ghi.
 * Bang -> { from: 'employee'|'customer'|'order'|null, fallback: dept_code }
 */
const DEPT_RULES = {
  orders: { from: 'employee', fallback: 'sales' },
  order_items: { from: 'order', fallback: 'sales' },
  customers: { from: 'employee', fallback: 'sales' },
  leads: { from: 'employee', fallback: 'sales' },
  quotes: { from: 'customer', fallback: 'sales' },
  contracts: { from: 'customer', fallback: 'sales' },
  shipments: { from: 'order', fallback: 'supply' },
  tickets: { from: 'customer', fallback: 'cskh' },
  // [L1] Yeu cau dich vu (dat lich/bao gia) do CSKH xu ly, suy tu KH neu co.
  service_requests: { from: 'customer', fallback: 'cskh' },
  debts: { from: 'order', fallback: 'finance' },
  payments: { from: 'order', fallback: 'finance' },
  stock_moves: { fallback: 'supply' },
  purchase_orders: { fallback: 'supply' },
  qa_checks: { fallback: 'qa' },
  campaigns: { fallback: 'marketing' },
  transactions: { fallback: 'finance' },
  expenses: { fallback: 'finance' },
  risks: { fallback: 'legal' },
  it_incidents: { fallback: 'it' },
  product_features: { fallback: 'product' },
  approvals: { fallback: 'ceo' },
  reminders: { fallback: 'finance' },
  reminder_log: { fallback: 'finance' },
  suppliers: { fallback: 'supply' },
  ratings: { fallback: 'cskh' },
  sop_tasks: { fallback: null },   // sop_tasks co cot dept_code that -> dung scopeFilter
  budgets: { fallback: null },     // budgets co cot dept_code that
};

/**
 * Suy ra dept_code cua 1 ban ghi theo DEPT_RULES.
 * @param conn db adapter (tx conn hoac module db)
 * @param table ten bang
 * @param opts { ownerEmployeeId, customerId, orderId }
 */
async function resolveResourceDept(conn, table, opts = {}) {
  const db = conn && typeof conn.get === 'function' ? conn : require('./db');
  const rule = DEPT_RULES[table] || { fallback: null };
  const empDept = async (empId) => {
    if (!empId) return null;
    const e = await db.get('SELECT dept_code FROM employees WHERE id=?', [empId]);
    return e && e.dept_code ? e.dept_code : null;
  };
  if (rule.from === 'employee') {
    const d = await empDept(opts.ownerEmployeeId);
    if (d) return d;
  } else if (rule.from === 'customer') {
    if (opts.customerId) {
      const c = await db.get('SELECT owner_employee_id FROM customers WHERE id=?', [opts.customerId]);
      const d = await empDept(c && c.owner_employee_id);
      if (d) return d;
    }
  } else if (rule.from === 'order') {
    if (opts.orderId) {
      const o = await db.get('SELECT employee_id FROM orders WHERE id=?', [opts.orderId]);
      const d = await empDept(o && o.employee_id);
      if (d) return d;
    }
  }
  return rule.fallback || null;
}

/**
 * Kiem tra quyen doc 1 resource theo ID (chong IDOR doi URL ID).
 * FAIL-CLOSED: neu bang chua khai bao scope => 500 (khong im lang bo qua).
 */
async function assertResourceScope(conn, user, table, id, { deptField } = {}) {
  const db = conn && typeof conn.get === 'function' ? conn : require('./db');
  const field = deptField || RESOURCE_DEPT[table];
  if (!field) {
    throw new AppError('FORBIDDEN', `Chua khai bao scope cho ${table} — dung assertBusinessScope`, 500);
  }
  const row = await db.get(`SELECT ${field} AS dept_code FROM ${table} WHERE id=?`, [id]);
  if (!row) throw new AppError('NOT_FOUND', 'Khong tim thay ban ghi', 404);
  enforceDept(user, row.dept_code, `${table}#${id}`);
  return true;
}

/**
 * PHASE 3 — ban generic: doc dept tu bang `resource_dept` cho MOI bang nghiep vu.
 * Day la ham chong IDOR that su (P0-4): moi bang nghiep vu deu co 1 dong
 * trong resource_dept, ghi trong cung transaction voi du lieu.
 */
async function assertBusinessScope(conn, user, table, id) {
  const db = conn && typeof conn.get === 'function' ? conn : require('./db');
  const rid = require('./db').asNumericId(id);
  if (rid == null) throw new AppError('VALIDATION', 'ID khong hop le', 400);
  const row = await db.get(
    'SELECT dept_code FROM resource_dept WHERE table_name=? AND record_id=?' + (conn ? ' FOR SHARE' : ''),
    [table, rid]
  );
  if (!row) {
    // Phase 6 (OPS-04): log IDOR/denied kem user/role/dept/resource.
    try {
      require('./logger').warn('SCOPE 403 — khong xac dinh duoc phong ban cua resource', {
        user: user && user.username, role: user && user.role,
        dept: user && user.dept_code, resource: `${table}#${rid}`,
      });
    } catch (logErr) { void logErr; /* best-effort: log scope that bai khong duoc chan 403 */ }
    throw new AppError('FORBIDDEN', `Khong xac dinh duoc phong ban cua ${table}#${rid}`, 403);
  }
  enforceDept(user, row.dept_code, `${table}#${rid}`);
  return true;
}

/** Ghi/overwrite dept cho resource (dung trong service so huu, TRONG tx). */
async function setBusinessScope(conn, table, id, deptCode, ownerEmployeeId = null) {
  const db = conn && typeof conn.get === 'function' ? conn : require('./db');
  const { asNumericId } = require('./db');
  const resource = asNumericId(id);
  const owner = ownerEmployeeId == null ? null : asNumericId(ownerEmployeeId);
  if (!resource || (ownerEmployeeId != null && !owner)) throw new AppError('VALIDATION','Mã phạm vi không hợp lệ.',400);
  if (!deptCode) throw new AppError('VALIDATION', 'dept_code bat buoc khi gan phong ban', 400);
  await db.run(
    `INSERT INTO resource_dept(table_name, record_id, dept_code, owner_employee_id)
     VALUES(?,?,?,?)
     ON CONFLICT(table_name, record_id) DO UPDATE SET
       dept_code=excluded.dept_code,
       owner_employee_id=excluded.owner_employee_id,
       updated_at=CURRENT_TIMESTAMP`,
    [table, resource, deptCode, owner]
  );
  return true;
}

/** Suy ra dept_code theo quy tac 4.2 cua prompt. */
async function inferDept(conn, { table, ownerEmployeeId = null, fallback = null, orderId = null, customerId = null }) {
  const db = conn && typeof conn.get === 'function' ? conn : require('./db');
  if (ownerEmployeeId) {
    const emp = await db.get('SELECT dept_code FROM employees WHERE id=?', [ownerEmployeeId]);
    if (emp && emp.dept_code) return emp.dept_code;
  }
  if (orderId) {
    const o = await db.get('SELECT employee_id FROM orders WHERE id=?', [orderId]);
    if (o && o.employee_id) {
      const emp = await db.get('SELECT dept_code FROM employees WHERE id=?', [o.employee_id]);
      if (emp && emp.dept_code) return emp.dept_code;
    }
  }
  if (customerId) {
    const c = await db.get('SELECT owner_employee_id FROM customers WHERE id=?', [customerId]);
    if (c && c.owner_employee_id) {
      const emp = await db.get('SELECT dept_code FROM employees WHERE id=?', [c.owner_employee_id]);
      if (emp && emp.dept_code) return emp.dept_code;
    }
  }
  return fallback;
}

// Bind the department restriction at the relation, before joins, FILTER,
// windows and nested SELECTs. PostgreSQL resolves unqualified uses of this
// relation to the same scoped CTE, including both sides of a UNION.
async function scopedList(conn, user, table, baseSql, params = []) {
  const adapter = require('./db');
  const db = conn && typeof conn.all === 'function' ? conn : adapter;
  const s = resolveScope(user);
  if (s.allDepts) return db.all(baseSql, params);
  if (s.denied || !s.depts.length || !Object.hasOwn(loadRoles().role_scopes, user?.role)) return [];
  if (!Object.hasOwn(DEPT_RULES, table) || !DEPT_RULES[table].fallback)
    throw new AppError('FORBIDDEN', 'Không xác định được phạm vi dữ liệu.', 403);
  const tokens = [];
  const sql = adapter.qmarksToPg(baseSql.trim().replace(/;$/, ''), params, tokens);
  const source = tokens.some((word, i) => word === table && ['from', 'join'].includes(tokens[i-1]));
  // Only server-owned query templates. Scope each business relation once,
  // including those used in nested aggregates or a second UNION branch.
  const resources = [...new Set(tokens.filter(t => Object.hasOwn(DEPT_RULES,t) && DEPT_RULES[t].fallback))];
  const auxiliary = new Set(['products']);
  const linked = [];
  for (const [child,parent,foreign,primary] of [
    ['unallocated_payments','transactions','bank_ref','bank_ref'],
    ['bank_payment_allocations','payments','payment_id','id'],
    ['v_campaign_roi','campaigns','campaign_id','id'],
    ['v_sla_breach','tickets','id','id'],
  ]) {
    if (!tokens.includes(child) || !resources.includes(parent)) continue;
    auxiliary.add(child);
    linked.push(`${child} AS (SELECT x.* FROM public.${child} x
      WHERE EXISTS (SELECT 1 FROM ${parent} p WHERE p.${primary}=x.${foreign}))`);
  }
  const ctes = new Set(tokens.filter((t,i) => tokens[i+1] === 'as' && tokens[i+2] === '(' &&
    ['with',','].includes(tokens[i-1])));
  // Comma joins and grouped relation expressions are outside the supported
  // templates. A subquery must start with SELECT/WITH and use explicit JOINs.
  const inFrom = [false];
  const unsafe = tokens.some((word, i) =>
    unsupportedSource(word,i) ||
    [';', 'insert', 'delete', 'update', 'merge', 'only', 'recursive','into'].includes(word) ||
    (word === '.' && (resources.includes(tokens[i+1]) || tokens[i+1] === '"')) ||
    (['from','join'].includes(tokens[i-1]) && tokens[i-2] !== 'distinct' &&
      (tokens[i+1] === '.' || !(word === '(' || resources.includes(word) || auxiliary.has(word) || ctes.has(word)))) ||
    ((resources.includes(word) || auxiliary.has(word)) && ctes.has(word)));
  function unsupportedSource(word,i) {
    if (word === '(') {
      inFrom.push(false);
      return ['from','join'].includes(tokens[i-1]) && !['select','with'].includes(tokens[i+1]);
    }
    if (word === ')') { inFrom.pop(); return !inFrom.length; }
    if (word === 'from' && tokens[i-1] !== 'distinct') inFrom[inFrom.length-1] = true;
    if (['where','group','order','having','limit','union','offset'].includes(word)) inFrom[inFrom.length-1] = false;
    return word === ',' && inFrom.at(-1);
  }
  if (!source || unsafe || !/^(?:SELECT|WITH)\s/i.test(sql))
    throw new AppError('FORBIDDEN', 'Truy vấn chưa xác định được phạm vi an toàn.', 403);
  const scoped = resources.map((name,i) => `${name} AS (
    SELECT src.* FROM public.${name} src
    WHERE EXISTS (SELECT 1 FROM resource_dept rd
      WHERE rd.table_name=$${params.length+i+1} AND rd.record_id=src.id
        AND rd.dept_code=ANY($${params.length+resources.length+1}::text[]))
  )`).concat(linked).join(', ');
  const body = /^WITH\s/i.test(sql) ? sql.replace(/^WITH\s/i, ', ') : ' ' + sql;
  return db.all('WITH ' + scoped + body, [...params, ...resources, s.depts]);
}

/**
 * PHASE 3 — middleware dung chung cho MOI route (P0-3).
 *   requireScoped('orders.read')              -> quyen + scope chung
 *   requireScoped('orders.read', { deptParam: 'dept_code' })
 *   requireScoped('orders.write', { selfOnly: true })
 */
function requireScoped(perm, opts = {}) {
  return (req, res, next) => {
    try {
      const { requirePerm } = require('./auth');
      requirePerm(perm)(req, res, (err) => {
        if (err) return next(err);
        try {
          if (opts.deptParam) {
            const code = req.params?.[opts.deptParam] || req.query?.[opts.deptParam] || req.body?.[opts.deptParam];
            if (code) enforceDept(req.user, code, opts.deptParam);
          }
          if (opts.selfOnly) {
            const { asNumericId } = require('./db');
            const target = asNumericId(req.params?.id);
            const me = asNumericId(req.user?.id);
            if (target == null || me == null || target !== me) {
              throw new AppError('FORBIDDEN', 'Chi duoc thao tac tren du lieu cua chinh minh', 403);
            }
          }
          if (opts.allowNoDept !== true) {
            const s = resolveScope(req.user);
            if (s.denied && !s.allDepts) {
              throw new AppError('FORBIDDEN', 'Tai khoan chua gan phong ban — khong duoc truy cap du lieu nghiep vu', 403);
            }
          }
          return next();
        } catch (e2) { return next(e2); }
      });
    } catch (e) { return next(e); }
  };
}

/** Middleware: kiem tra dept tu query/body/params. */
function requireDept(param = 'dept_code') {
  return (req, res, next) => {
    try {
      const code = req.params?.[param] || req.query?.[param] || req.body?.[param];
      if (code) enforceDept(req.user, code, param);
      return next();
    } catch (e) { return next(e); }
  };
}

// [L18] Phan trang limit/offset: parse + clamp (default giu cap cu 200/500),
// tra meta qua header X-Limit/X-Offset de FE khong can doi body {ok,data}.
function parsePagination(req, defaultLimit = 200) {
  const q = (req && req.query) || {};
  let limit = defaultLimit;
  if (q.limit !== undefined && q.limit !== '') {
    const n = Number(q.limit);
    if (Number.isFinite(n)) limit = Math.floor(n);
  }
  if (!Number.isFinite(limit) || limit <= 0) limit = defaultLimit;
  limit = Math.min(Math.max(limit, 1), 500);
  let offset = 0;
  if (q.offset !== undefined && q.offset !== '') {
    const o = Number(q.offset);
    if (Number.isFinite(o) && o > 0) offset = Math.floor(o);
  }
  return { limit, offset };
}
function setPaginationHeaders(res, pg) {
  if (res && pg) {
    res.setHeader('X-Limit', String(pg.limit));
    res.setHeader('X-Offset', String(pg.offset));
  }
}
// LIMIT/OFFSET la so nguyen da clamp -> noi thang an toan ca 2 dialect,
// tranh loi thu tu placeholder voi tham so dept do scopedList chen phia truoc.
function paginateSql(sql, pg) {
  const base = String(sql).replace(/\s+LIMIT\s+\d+(\s+OFFSET\s+\d+)?\s*;?\s*$/i, '').trim();
  return `${base} LIMIT ${pg.limit} OFFSET ${pg.offset}`;
}

/**
 * F-04 (V17.957) — DOI SOAT PHAM VI TAI NGUYEN.
 *
 * Truoc day `resource_dept` chi duoc ghi boi service tao ban ghi. Bat ky duong nao
 * bo qua service (seed, script, import, job nen, test chen SQL truc tiep) de lai
 * ban ghi KHONG co pham vi => `assertBusinessScope` 403 vinh vien (fail-closed,
 * khong ro ri, nhung du lieu khong truy cap duoc) va khong ai biet con bao nhieu.
 *
 * Ham nay: liet ke ban ghi thieu scope, suy ra phong ban theo DEPT_RULES, va
 * (chi khi `apply=true`) chen pham vi con thieu. KHONG bao gio ghi de pham vi da
 * co (khong sua lich su ownership).
 *
 * @returns {{tables:Array, missing:number, filled:number, unresolved:Array, dry_run:boolean}}
 */
async function reconcileResourceScope(conn, { tables = null, apply = false, limit = 5000 } = {}) {
  const db = conn && typeof conn.get === 'function' ? conn : require('./db');
  const targets = tables || Object.keys(DEPT_RULES);
  const out = { tables: [], missing: 0, filled: 0, unresolved: [], dry_run: !apply };
  for (const table of targets) {
    const rule = DEPT_RULES[table] || { fallback: null };
    // Cot nao co that tren bang thi moi lay (cac bang khac nhau ve schema).
    let cols;
    try {
      cols = (await db.all(
        "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=?",
        [table]
      )).map((x) => x.column_name);
    } catch (e) {
      out.tables.push({ table, error: String(e.message).slice(0, 120) });
      continue;
    }
    // Bang khoa TEXT (products: PK la sku) khong dung record_id BIGINT => bo qua,
    // ghi nhan ly do thay vi am tham.
    if (!cols.includes('id')) { out.tables.push({ table, skipped: 'khong co cot id' }); continue; }
    const extra = ['owner_employee_id', 'customer_id', 'order_id'].filter((x) => cols.includes(x));
    let rows;
    try {
      rows = await db.all(
        `SELECT t.id ${extra.map((x) => `, t.${x}`).join('')} FROM ${table} t
          WHERE NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name=? AND rd.record_id=t.id)
          ORDER BY t.id LIMIT ${Number(limit) || 5000}`,
        [table]
      );
    } catch (e) {
      out.tables.push({ table, error: String(e.message).slice(0, 120) });
      continue;
    }
    let filled = 0;
    for (const r of rows) {
      out.missing += 1;
      let dept = null;
      try {
        dept = await resolveResourceDept(db, table, {
          ownerEmployeeId: r.owner_employee_id || null,
          customerId: r.customer_id || null,
          orderId: r.order_id || null,
        });
      } catch { dept = null; }
      if (!dept && rule.fallback) dept = rule.fallback;
      if (!dept) { out.unresolved.push({ table, id: r.id }); continue; }
      if (apply) {
        await setBusinessScope(db, table, r.id, dept, null);
        filled += 1;
      }
    }
    out.tables.push({ table, missing: rows.length, filled });
    out.filled += filled;
  }
  return out;
}

module.exports = {
  parsePagination,
  setPaginationHeaders,
  paginateSql,
  resolveScope,
  canAccessDept,
  canReadAllDepts,
  enforceDept,
  scopeFilter,
  assertResourceScope,
  assertBusinessScope,
  setBusinessScope,
  resolveResourceDept,
  inferDept,
  scopedList,
  requireScoped,
  requireDept,
  reconcileResourceScope,
  RESOURCE_DEPT,
  DEPT_RULES,
  SCOPE_DEPT_SUBTREE,
  ALL_DEPTS,
};
