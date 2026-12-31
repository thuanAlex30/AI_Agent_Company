import {request} from './http.js';

const base = '/api/public/payos';
export const PAYOS_PATH = '/thanh-toan/payos';

export function validPayosRef(ref) {
  return typeof ref === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(ref);
}

export function payosCheckoutUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.origin === 'https://pay.payos.vn' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function post(path, body, {signal, token} = {}) {
  return request(base + path, {
    method: 'POST', body: JSON.stringify(body), signal,
    headers: token ? {'X-Lookup-Token': token} : undefined,
  });
}

export const payosConfig = signal => request(base + '/config', {signal});
export const payosQuote = (items, signal) => post('/quote', {items}, {signal});
export const payosCreate = (body, options) => post('/create', body, options);
export const payosStatus = (ref, signal) => request(base + '/status/' + encodeURIComponent(ref), {signal});
export const payosSimulate = (ref, outcome, signal) => post('/simulate', {ref, outcome}, {signal});
export const payosReconcile = (ref, signal) => post('/reconcile', {ref}, {signal});
