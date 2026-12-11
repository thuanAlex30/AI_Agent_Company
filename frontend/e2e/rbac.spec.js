import { test, expect } from '@playwright/test';
import { ACCOUNTS, passwordFor } from './accounts.js';

// E2E RBAC tren server THAT: dang nhap tung vai, kiem tra sidebar + guard.
// Khong mock API: day la kiem chung backend + frontend cung luc.

async function login(page, role) {
  const username = ACCOUNTS[role];
  const password = passwordFor(username);
  test.skip(!password, `khong co mat khau cho ${username} (thieu file PASSWORDS_ROTATED)`);
  await page.goto('/');
  await page.getByLabel('Tên đăng nhập').fill(username);
  await page.getByLabel('Mật khẩu').fill(password);
  await page.getByRole('button', { name: /Đăng nhập/ }).click();
  // Doi qua man hinh app (sidebar xuat hien).
  await expect(page.locator('nav, .sidebar, [class*="sidebar"]').first()).toBeVisible({ timeout: 20_000 });
}

const NAV = (page, name) => page.getByRole('button', { name, exact: true });

test('owner: thay module quan tri va dashboard', async ({ page }) => {
  await login(page, 'owner');
  // Owner co audit.read -> thay Legal; co hr.read -> HR.
  await expect(NAV(page, 'HR')).toBeVisible();
  await expect(NAV(page, 'Legal')).toBeVisible();
  await expect(NAV(page, 'Finance')).toBeVisible();
});

test('warehouse: KHONG thay Finance/HR (khong co quyen)', async ({ page }) => {
  await login(page, 'warehouse');
  await expect(NAV(page, 'Ops / Kho')).toBeVisible();
  await expect(NAV(page, 'Finance')).toHaveCount(0);
  await expect(NAV(page, 'HR')).toHaveCount(0);
});

test('cskh: chi thay module CSKH, khong thay Finance/HR', async ({ page }) => {
  await login(page, 'cskh');
  await expect(NAV(page, 'CSKH')).toBeVisible();
  await expect(NAV(page, 'Finance')).toHaveCount(0);
  await expect(NAV(page, 'HR')).toHaveCount(0);
});

test('cfo: thay Finance, khong thay Ops/Kho', async ({ page }) => {
  await login(page, 'cfo');
  await expect(NAV(page, 'Finance')).toBeVisible();
  await expect(NAV(page, 'Ops / Kho')).toHaveCount(0);
});

test('sales: thay Sales, khong thay Finance/HR', async ({ page }) => {
  await login(page, 'sales');
  await expect(NAV(page, 'Sales')).toBeVisible();
  await expect(NAV(page, 'Finance')).toHaveCount(0);
  await expect(NAV(page, 'HR')).toHaveCount(0);
});

test('coo: thay Ops/Kho + Sales, khong thay HR', async ({ page }) => {
  await login(page, 'coo');
  await expect(NAV(page, 'Ops / Kho')).toBeVisible();
  await expect(NAV(page, 'Sales')).toBeVisible();
  await expect(NAV(page, 'HR')).toHaveCount(0);
});

test('director (Sales Director): thay Sales/Finance/HR theo contract, khong thay Legal (audit.read)', async ({ page }) => {
  await login(page, 'director');
  await expect(NAV(page, 'Sales')).toBeVisible();
  await expect(NAV(page, 'Finance')).toBeVisible();
  await expect(NAV(page, 'HR')).toBeVisible();
  // Director khong co audit.read -> khong thay tab Legal.
  await expect(NAV(page, 'Legal')).toHaveCount(0);
});

test('leader (CSKH Leader): thay CSKH, khong thay Finance/HR', async ({ page }) => {
  await login(page, 'leader');
  await expect(NAV(page, 'CSKH')).toBeVisible();
  await expect(NAV(page, 'Finance')).toHaveCount(0);
  await expect(NAV(page, 'HR')).toHaveCount(0);
});

test('owner: khong co tab nao ngoai quyen sau khi logout (cross-account)', async ({ page }) => {
  await login(page, 'owner');
  await expect(NAV(page, 'HR')).toBeVisible();
  await page.getByRole('button', { name: 'Đăng xuất' }).click();
  await expect(page.getByRole('heading', { name: /Đăng nhập BizOps AI/ })).toBeVisible();
  // Dang nhap lai bang warehouse -> khong con module cua owner.
  const username = ACCOUNTS.warehouse;
  const password = passwordFor(username);
  test.skip(!password, 'khong co mat khau warehouse');
  await page.getByLabel('Tên đăng nhập').fill(username);
  await page.getByLabel('Mật khẩu').fill(password);
  await page.getByRole('button', { name: /Đăng nhập/ }).click();
  await expect(NAV(page, 'Ops / Kho')).toBeVisible({ timeout: 20_000 });
  await expect(NAV(page, 'HR')).toHaveCount(0);
  await expect(NAV(page, 'Legal')).toHaveCount(0);
});
