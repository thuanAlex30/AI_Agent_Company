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

/** Một dòng khớp nếu BẤT KỲ giá trị nguyên thuỷ nào chứa từ khóa (đối tượng -> JSON). */
export function rowMatches(row, query) {
  const q = normText(query).trim();
  if (!q) return true;
  if (row == null) return false;
  if (typeof row !== 'object') return normText(row).includes(q);
  return Object.values(row).some((v) => {
    if (v == null) return false;
    if (typeof v === 'object') return normText(JSON.stringify(v)).includes(q);
    return normText(v).includes(q);
  });
}

export function filterRows(rows, query) {
  if (!query || !query.trim()) return rows;
  return (rows || []).filter((r) => rowMatches(r, query));
}
