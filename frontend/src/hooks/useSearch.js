import { createContext, useContext } from 'react';

/**
 * Ô tìm nhanh ở CommandBar lan tới mọi bảng dữ liệu trong tab đang mở.
 * DataTable tự lọc theo từ khóa; tab nào cần lọc danh sách khác có thể dùng `useSearch`.
 */
export const SearchContext = createContext('');

export function useSearch() {
  return useContext(SearchContext);
}

/** Chuẩn hoá chuỗi để so khớp không phân biệt hoa/thường và dấu tiếng Việt. */
export function normText(v) {
  return String(v ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase();
}

// Search only explicitly presented scalar values. Never stringify a row.
const defaults = ['code', 'sku', 'name', 'customer', 'title', 'status'].map(key => ({ key }));
const internalField = /(^|_)(password|passwd|secret|credential|token|csrf|metadata|authorization|idempotency|api_key|internal|hash)(_|$)/i;

function matches(row, q, columns) {
  if (!row) return false;
  return columns.some(col => {
    if (col.searchable === false || internalField.test(col.key) || ['act', 'actions'].includes(col.key)) return false;
    const value = col.searchValue ? col.searchValue(row) : row[col.key];
    return ['string', 'number', 'boolean'].includes(typeof value) && normText(value).includes(q);
  });
}

export function rowMatches(row, query, columns = defaults) {
  const q = normText(query).trim();
  return !q || matches(row, q, columns);
}

export function filterRows(rows, query, columns = defaults) {
  const q = normText(query).trim();
  return q ? (rows || []).filter(r => matches(r, q, columns)) : rows;
}
