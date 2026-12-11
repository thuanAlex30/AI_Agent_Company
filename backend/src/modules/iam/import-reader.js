'use strict';
// import-reader.js — Đọc file dữ liệu đầu vào (CSV / JSON / XLSX nếu có thư viện).
//
// Không thêm dependency: CSV dùng `csv-parse` (đã có), JSON dùng JSON.parse,
// XLSX chỉ đọc được khi môi trường đã cài thư viện đọc Excel (xlsx/exceljs).
// Thiếu thư viện => báo lỗi rõ ràng, KHÔNG âm thầm coi là thành công.

const path = require('path');
const { parse } = require('csv-parse/sync');

const MAX_ROWS = Number(process.env.IMPORT_MAX_ROWS || 20000);
const MAX_BYTES = Number(process.env.IMPORT_MAX_BYTES || 8 * 1024 * 1024);

class ImportFileError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** Định dạng theo đuôi file (hoặc mimetype khi không có đuôi). */
function detectFormat(filename) {
  const ext = String(path.extname(filename || '')).toLowerCase();
  if (ext === '.csv' || ext === '.txt') return 'csv';
  if (ext === '.json') return 'json';
  if (ext === '.xlsx' || ext === '.xls') return 'xlsx';
  return null;
}

function normalizeCell(v) {
  if (v == null) return '';
  if (typeof v === 'object') return v;
  const s = String(v);
  // "NaN" / "undefined" từ Excel không được biến thành dữ liệu thật.
  return s === 'undefined' ? '' : s.trim();
}

/** Chuyển ma trận (header + rows) thành mảng object; bỏ cột/dòng rỗng. */
function matrixToRecords(matrix) {
  if (!Array.isArray(matrix) || !matrix.length) return { records: [], columns: [] };
  const header = matrix[0].map((h, i) => {
    const s = normalizeCell(h);
    return s || ('cot_' + (i + 1));
  });
  const records = [];
  for (let r = 1; r < matrix.length; r++) {
    const row = matrix[r] || [];
    // Dòng hoàn toàn rỗng thì bỏ.
    if (row.every((c) => normalizeCell(c) === '')) continue;
    const obj = {};
    header.forEach((h, i) => { obj[h] = normalizeCell(row[i]); });
    records.push(obj);
  }
  return { records, columns: header };
}

/**
 * Đọc buffer thành { records, columns, format }.
 * @param {Buffer} buffer
 * @param {string} filename
 */
async function readRecords(buffer, filename) {
  if (!buffer || !buffer.length) throw new ImportFileError('EMPTY_FILE', 'File rỗng.');
  if (buffer.length > MAX_BYTES) {
    throw new ImportFileError('FILE_TOO_LARGE', `File vượt quá giới hạn ${MAX_BYTES} byte.`);
  }
  const format = detectFormat(filename);
  if (!format) {
    throw new ImportFileError('UNSUPPORTED_FORMAT', 'Chỉ hỗ trợ .csv, .json, .xlsx (cần thư viện Excel).');
  }

  let records = [];
  let columns = [];

  if (format === 'csv') {
    let rows;
    try {
      rows = parse(buffer.toString('utf8').replace(/^\uFEFF/, ''), {
        bom: true, skip_empty_lines: true, relax_column_count: true, trim: true,
      });
    } catch (e) {
      throw new ImportFileError('CSV_PARSE_ERROR', 'Không đọc được CSV: ' + e.message);
    }
    ({ records, columns } = matrixToRecords(rows));
  } else if (format === 'json') {
    let data;
    try { data = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, '')); } catch (e) {
      throw new ImportFileError('JSON_PARSE_ERROR', 'Không đọc được JSON: ' + e.message);
    }
    const arr = Array.isArray(data) ? data : (Array.isArray(data && data.rows) ? data.rows : null);
    if (!arr) throw new ImportFileError('JSON_SHAPE', 'JSON phải là mảng object hoặc { rows: [...] }.');
    records = arr.filter((r) => r && typeof r === 'object').map((r) => {
      const o = {};
      Object.entries(r).forEach(([k, v]) => { o[String(k).trim()] = normalizeCell(v); });
      return o;
    });
    columns = records.length ? Object.keys(records[0]) : [];
  } else {
    let XLSX = null;
    try { XLSX = require('xlsx'); } catch { /* không có thư viện */ }
    if (!XLSX) {
      throw new ImportFileError(
        'XLSX_LIB_MISSING',
        'Chưa cài thư viện đọc Excel. Dùng CSV/JSON, hoặc cài `xlsx` rồi thử lại.',
      );
    }
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });
    ({ records, columns } = matrixToRecords(matrix));
  }

  if (records.length > MAX_ROWS) {
    throw new ImportFileError('TOO_MANY_ROWS', `Vượt quá ${MAX_ROWS} dòng cho một lần import.`);
  }
  return { records, columns, format };
}

module.exports = { readRecords, detectFormat, ImportFileError, MAX_ROWS, MAX_BYTES };
