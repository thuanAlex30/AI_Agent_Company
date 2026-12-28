// schemas.js — validate + chuan hoa output cua LLM TRUOC khi dua vao workflow.
//
// Nguyen tac: output cua model la DU LIEU KHONG TIN CAY. Khong bao gio:
//   JSON.parse -> dung truc tiep -> ghi DB / thuc thi tool.
// Moi schema o day: parse(text) => object da chuan hoa, hoac NEM loi
// (provider.chat se bat va tra ok:false => caller fallback ve rule).
//
// Khong dung thu vien ngoai: kiem tra thu cong, ngan va ro rang.

'use strict';

class SchemaError extends Error {
  constructor(msg) { super(msg); this.name = 'SchemaError'; this.code = 'SCHEMA_INVALID'; }
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max).trim() : '');
const strArr = (v, maxItems, maxLen) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, maxItems).map((x) => x.slice(0, maxLen)) : null);
/** Nhu strArr nhung KHONG bo qua phan tu sai kieu: tra null neu mang lan tap (strict). */
const strictStrArr = (v, maxItems, maxLen) => (Array.isArray(v) && v.every((x) => typeof x === 'string')
  ? v.slice(0, maxItems).map((x) => x.slice(0, maxLen)) : null);
const num01 = (v) => (Number.isFinite(v) && v >= 0 && v <= 1 ? v : null);

function parseJson(text) {
  if (typeof text !== 'string' || !text.trim()) throw new SchemaError('output rong');
  let v;
  try { v = JSON.parse(text); } catch (e) { throw new SchemaError('khong phai JSON: ' + e.message.slice(0, 80)); }
  if (!isObj(v)) throw new SchemaError('JSON phai la object');
  return v;
}

/**
 * reasoning: { summary, confidence, missing_information[], risks[], evidence_codes[] }
 * Moi truong deu co gioi han do dai (khong de model lam ngap DB/log).
 */
const reasoning = {
  parse(text, { allowedCodes = null } = {}) {
    const v = parseJson(text);
    const summary = str(v.summary, 1000);
    const confidence = num01(v.confidence);
    const missing = strictStrArr(v.missing_information, 10, 200);
    const risks = strictStrArr(v.risks, 10, 200);
    if (!summary) throw new SchemaError('summary rong');
    if (confidence === null) throw new SchemaError('confidence phai la so 0..1');
    if (missing === null) throw new SchemaError('missing_information phai la mang string');
    if (risks === null) throw new SchemaError('risks phai la mang string');
    let codes = strArr(v.evidence_codes, 20, 80) || [];
    // Chi chap nhan evidence code CO THAT (chong model bia ra bang chung).
    if (allowedCodes) codes = codes.filter((c) => allowedCodes.has(c));
    return { summary, confidence, missing_information: missing, risks, evidence_codes: codes };
  },
};

/**
 * action plan: { actions: [{ tool, args, why }] }  (toi da 3)
 * `args` giu nguyen gia tri (se duoc REQUIRED_ARGS kiem tra tiep o runtime),
 * nhung chi nhan tool la string va why bi cat ngan.
 */
const actionPlan = {
  parse(text) {
    const v = parseJson(text);
    const raw = Array.isArray(v.actions) ? v.actions : [];
    if (raw.length > 3) throw new SchemaError('toi da 3 action');
    const actions = [];
    for (const a of raw) {
      if (!isObj(a)) throw new SchemaError('action phai la object');
      const tool = str(a.tool, 80);
      if (!tool) throw new SchemaError('action thieu tool');
      if (a.args !== undefined && !isObj(a.args)) throw new SchemaError('args phai la object');
      actions.push({ tool, args: a.args || {}, why: str(a.why, 300) });
    }
    return { actions };
  },
};

/**
 * finding: { findings: [{ code, severity, message, evidence? }] }
 * Severity bi ep ve tap cho phep (khong nhan gia tri la).
 */
const SEVERITIES = new Set(['info', 'low', 'medium', 'high', 'critical']);
const findings = {
  parse(text) {
    const v = parseJson(text);
    const raw = Array.isArray(v.findings) ? v.findings : [];
    if (raw.length > 20) throw new SchemaError('toi da 20 finding');
    return {
      findings: raw.filter(isObj).map((f) => ({
        code: str(f.code, 80),
        severity: SEVERITIES.has(f.severity) ? f.severity : 'medium',
        message: str(f.message, 500),
        evidence: isObj(f.evidence) ? f.evidence : null,
      })).filter((f) => f.code && f.message),
    };
  },
};

/**
 * intelligence (Central AI tong hop xuyen phong ban):
 * { summary, confidence, cross_dependencies[], conflicts[], priority_risks[],
 *   strategic_recommendations[], verified_facts[], assumptions[],
 *   needs_human_approval[], evidence_codes[] }
 *
 * Nguyen tac: model chi DUOC tong hop tu findings da co. `evidence_codes` bi
 * loc theo ma that; `verified_facts` chi giu muc co evidence_code hop le.
 */
const intelligence = {
  parse(text, { allowedCodes = null, findings = [] } = {}) {
    const v = parseJson(text);
    const summary = str(v.summary, 2000);
    const confidence = num01(v.confidence);
    const deps = strictStrArr(v.cross_dependencies, 12, 300);
    const conflicts = strictStrArr(v.conflicts, 12, 300);
    const risks = strictStrArr(v.priority_risks, 12, 300);
    const recs = strictStrArr(v.strategic_recommendations, 12, 300);
    if (!Array.isArray(v.verified_facts)) throw new SchemaError('verified_facts phai la mang');
    const inferences = strictStrArr(v.inferences ?? [], 20, 300);
    const calculations = strictStrArr(v.calculations ?? [], 20, 300);
    const assumptions = strictStrArr(v.assumptions, 20, 300);
    const approval = strictStrArr(v.needs_human_approval, 20, 300);
    if (!summary) throw new SchemaError('summary rong');
    if (confidence === null) throw new SchemaError('confidence phai la so 0..1');
    for (const [name, val] of [['cross_dependencies', deps], ['conflicts', conflicts], ['priority_risks', risks],
      ['strategic_recommendations', recs], ['inferences', inferences], ['calculations', calculations], ['assumptions', assumptions], ['needs_human_approval', approval]]) {
      if (val === null) throw new SchemaError(`${name} phai la mang string`);
    }
    let codes = strArr(v.evidence_codes, 40, 80) || [];
    if (allowedCodes) codes = codes.filter((c) => allowedCodes.has(c));
    // A code shared by the whole report proves nothing about a particular
    // claim. Only reproduce a single matching source message. For old string
    // responses the exact text must uniquely identify a cited finding.
    const facts = [];
    for (const item of v.verified_facts.slice(0, 20)) {
      const text = typeof item === 'string' ? item.trim() : str(item?.claim, 300);
      const cited = typeof item === 'string' ? codes : [item?.evidence_code];
      const matches = findings.filter((f) => f.code && f.message === text && cited.includes(f.code)
        && (!allowedCodes || allowedCodes.has(f.code)));
      if (!text || matches.length !== 1) continue;
      const found = matches[0];
      if (!codes.includes(found.code)) codes.push(found.code);
      facts.push({ claim: found.message, evidence_code: found.code, dept: found.dept });
    }
    return {
      summary, confidence,
      cross_dependencies: deps, conflicts, priority_risks: risks,
      strategic_recommendations: recs,
      verified_facts: facts.map((f) => f.claim), fact_evidence: facts,
      calculations, inferences,
      assumptions, needs_human_approval: approval, evidence_codes: codes,
    };
  },
};

module.exports = { SchemaError, reasoning, actionPlan, findings, intelligence, parseJson, SEVERITIES };
