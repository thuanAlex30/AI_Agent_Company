import { describe, it, expect } from 'vitest';
import { focusForRole, ROLE_FOCUS } from './roleFocus.js';

describe('roleFocus (dashboard theo vai)', () => {
  it('moi role co trong ROLE_FOCUS deu co nhan + keys', () => {
    for (const [role, f] of Object.entries(ROLE_FOCUS)) {
      expect(f.label, role + ' thieu label').toBeTruthy();
      expect(Array.isArray(f.keys), role + ' thieu keys').toBe(true);
    }
  });

  it('cac vai chinh co trong tam RIENG nhau', () => {
    expect(focusForRole('cfo').label).toBe('Tài chính');
    expect(focusForRole('warehouse').label).toBe('Kho');
    expect(focusForRole('hr').label).toBe('Nhân sự');
    expect(focusForRole('sales').label).toBe('Kinh doanh');
    // Khong duoc dung chung mot nhan cho tat ca.
    const labels = new Set(Object.values(ROLE_FOCUS).map((f) => f.label));
    expect(labels.size).toBeGreaterThan(10);
  });

  it('role la/khong ton tai -> fallback an toan, khong throw', () => {
    expect(focusForRole('khong_ton_tai').keys).toEqual([]);
    expect(focusForRole(undefined).label).toBe('Tổng quan');
  });
});
