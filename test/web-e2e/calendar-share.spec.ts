import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
});

async function openSample(page: import('@playwright/test').Page) {
  await page.goto('/');
  await page.getByRole('button', { name: /查看合成示例/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('杭州');
}

test('exports RFC 5545 .ics with VALARM reminders and strips booking remarks', async ({ page }) => {
  await openSample(page);

  // Record a private booking remark through the real booking dialog to lock a fixed transit stop.
  await page.getByRole('button', { name: '已订？填回信息' }).first().click();
  const bookingDialog = page.getByRole('dialog');
  await bookingDialog.getByLabel('车次 / 交通编号').fill('G8888');
  await bookingDialog.getByLabel('私人备注').fill('ICS_CANARY_SECRET_REMARK');
  await page.getByRole('button', { name: '保存并保护安排' }).click();
  await expect(bookingDialog).toBeHidden();

  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出日历（.ics）', exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/\.ics$/);

  const text = await readFile((await download.path())!, 'utf8');
  expect(text.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
  expect(text.endsWith('END:VCALENDAR\r\n')).toBe(true);
  expect(text).toContain('VERSION:2.0');
  expect(text).toContain('UID:');
  expect(text).toContain('BEGIN:VALARM');
  expect(text).toContain('TRIGGER:-PT30M');
  expect(text).toMatch(/DTSTART(:|;\w+=)[^\r\n]+/);
  expect(text).not.toContain('ICS_CANARY_SECRET_REMARK');
  expect(text).not.toContain('CANARY');
  expect(text.toLowerCase()).not.toContain('remark');

  const unfolded = text.slice(0, -2).split('\r\n').reduce<string[]>((acc, line) => {
    if (line.startsWith(' ') && acc.length) acc[acc.length - 1] += line.slice(1);
    else acc.push(line);
    return acc;
  }, []);
  expect(text.slice(0, -2).split('\r\n').every(line => Buffer.byteLength(line, 'utf8') <= 75)).toBe(true);
  expect(unfolded.filter(line => line === 'BEGIN:VEVENT').length).toBeGreaterThan(0);
});

test('share dialog previews both styles/scopes, downloads untainted 2x PNG and supports native share with download fallback offline', async ({ page }) => {
  const externalRequests: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).hostname !== '127.0.0.1') externalRequests.push(request.url());
  });

  await openSample(page);
  const trigger = page.getByRole('button', { name: '分享长图', exact: true });

  // Keyboard close + focus restoration before deeper interaction.
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(trigger).toBeFocused();

  await trigger.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: '分享行程长图' })).toBeVisible();

  const styleGroup = dialog.getByRole('group', { name: '分享风格' });
  const scopeGroup = dialog.getByRole('group', { name: '分享范围' });
  await styleGroup.getByRole('button', { name: '票根', exact: true }).click();
  await expect(styleGroup.getByRole('button', { name: '票根', exact: true })).toHaveAttribute('aria-pressed', 'true');

  const canvas = dialog.getByRole('img', { name: '分享长图实时预览' });
  await expect(canvas).toHaveAttribute('data-ready', 'true');
  const singleHeight = await canvas.evaluate((el: HTMLCanvasElement) => el.height);
  expect(await canvas.evaluate((el: HTMLCanvasElement) => el.width)).toBe(2160);
  // Untainted canvas can export a data URL directly (throws SecurityError if cross-origin tainted).
  expect(await canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL('image/png').startsWith('data:image/png;base64,'))).toBe(true);

  // Switch to Island + full-trip scope: real-time preview updates with more vertical content.
  await styleGroup.getByRole('button', { name: '浮岛', exact: true }).click();
  await scopeGroup.getByRole('button', { name: '全程', exact: true }).click();
  await expect(canvas).toHaveAttribute('data-ready', 'true');
  await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) => el.height)).toBeGreaterThan(singleHeight);
  await expect(dialog).toContainText('3 天 · 共 6 站');

  // Switch back to single-day on a specific date for deterministic PNG filename.
  await scopeGroup.getByRole('button', { name: '单日', exact: true }).click();
  await dialog.getByLabel('选择分享日期').selectOption({ index: 1 });
  await expect(canvas).toHaveAttribute('data-ready', 'true');

  const downloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '下载 PNG', exact: true }).click();
  const pngDownload = await downloadPromise;
  expect(pngDownload.suggestedFilename()).toContain('浮岛');
  expect(pngDownload.suggestedFilename()).toMatch(/\.png$/);
  const buffer = await readFile((await pngDownload.path())!);
  expect(buffer.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  expect(buffer.readUInt32BE(16)).toBe(2160); // 1080 logical width * 2
  expect(buffer.readUInt32BE(20)).toBeGreaterThan(1500);

  // Native share with File payload succeeds without triggering a download.
  await page.evaluate(() => {
    (window as unknown as { __sharedFiles?: unknown[] }).__sharedFiles = [];
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (data: { files?: File[] }) => {
        (window as unknown as { __sharedFiles: unknown[] }).__sharedFiles = (data.files ?? []).map(file => ({ name: file.name, type: file.type, size: file.size }));
      },
    });
  });
  await dialog.getByRole('button', { name: '分享图片', exact: true }).click();
  await expect(dialog.locator('.share-action-notice')).toContainText('已调起系统分享');
  const shared = await page.evaluate(() => (window as unknown as { __sharedFiles: Array<{ type: string; size: number }> }).__sharedFiles);
  expect(shared).toHaveLength(1);
  expect(shared[0]!.type).toBe('image/png');
  expect(shared[0]!.size).toBeGreaterThan(1000);

  // Non-abort native share failure seamlessly falls back to PNG download.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: async () => { throw new Error('share failed'); } });
  });
  const fallbackDownloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '分享图片', exact: true }).click();
  const fallback = await fallbackDownloadPromise;
  expect(fallback.suggestedFilename()).toMatch(/\.png$/);
  await expect(dialog.locator('.share-action-notice')).toContainText('自动下载 PNG');

  expect(externalRequests).toEqual([]);
});

test('mobile 390px share dialog fits viewport and downloads 2x PNG', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSample(page);
  await page.getByRole('button', { name: '分享长图', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await dialog.getByRole('group', { name: '分享范围' }).getByRole('button', { name: '全程', exact: true }).click();
  const canvas = dialog.getByRole('img', { name: '分享长图实时预览' });
  await expect(canvas).toHaveAttribute('data-ready', 'true');

  const downloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '下载 PNG', exact: true }).click();
  const download = await downloadPromise;
  const buffer = await readFile((await download.path())!);
  expect(buffer.readUInt32BE(16)).toBe(2160);
});
