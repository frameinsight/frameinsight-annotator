import { test, expect } from '../../frontend/node_modules/@playwright/test';
test('benchmark, review, offline assignment and validation barrier', async ({ page, request }, info) => {
  await page.route('**/api/updates/check*', (route) => route.fulfill({ json: { status: 'current' } }));
  const pid = (
    await (await request.post('/api/projects', { data: { name: 'Practice studio', classes: ['Head'] } })).json()
  ).id;
  const job = await (
    await request.post('/api/projects/' + pid + '/videos/local', { data: { path: 'tests/fixtures/numbered.mp4' } })
  ).json();
  await expect
    .poll(async () => (await (await request.get('/api/jobs/' + job.job_id)).json()).status)
    .toBe('completed');
  const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click();
  await page.goto('/');
  await page.getByTestId('open-project-' + pid).click();
  await click('Feature Benchmark');
  async function setup() {
    for (const [label, v] of [
      ['Reviewer ID', 'Reviewer A'],
      ['site', 'Studio'],
      ['camera', 'Lobby'],
      ['session', 'Morning'],
      ['Recorded locally', '2020-01-01T09:00'],
      ['UTC offset', '+00:00'],
    ]) {
      const input = page.getByLabel(label, { exact: true });
      if (await input.isEnabled()) await input.fill(v);
    }
  }
  await setup();
  await click('Start assignment');
  const svg = page.locator('.lstage svg');
  async function point(x: number, y: number) {
    await svg.click({ position: { x, y } });
  }
  await point(270, 60);
  await point(270, 380);
  await page.keyboard.press('i');
  await expect(page.getByText('Entrance · 1 crossings')).toBeVisible();
  await click('Undo');
  await click('Redo');
  const pending = page.waitForEvent('download');
  page.once('dialog', (d) => d.accept());
  await click('Assignment ZIP');
  const file = await (await pending).path();
  await click('Mark reviewed');
  await click('Validate & freeze');
  await expect(page.getByText('Truth ZIP')).toBeVisible();
  const endpoint = await page.getByText('Truth ZIP').getAttribute('href');
  const template = await (await request.get(endpoint!.replace('/export', '/template'))).json();
  await page.getByLabel('Load prediction JSON').setInputFiles({
    name: 'run.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        ...template,
        model: 'Trial A',
        rows: [{ id: 'test', target: template.targets[0].id, direction: 'OUT', at_us: 0 }],
      }),
    ),
  });
  await expect(page.getByText(/2 results/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('review.png') });
  await click('Assignments');
  await setup();
  await page.getByLabel('Import assignment or truth').setInputFiles(file);
  await expect(page.getByText('Entrance · 0 crossings')).toBeVisible();
  await click('Assignments');
  await page.getByLabel('Measure').selectOption('Zone count');
  await click('Start assignment');
  await point(120, 80);
  await point(465, 80);
  await point(430, 330);
  await point(120, 330);
  await click('All empty');
  await click('Mark reviewed');
  await click('Validate & freeze');
  await expect(page.getByText('Truth ZIP')).toBeVisible();
  await click('Assignments');
  await page.getByLabel('Measure').selectOption('Kitchen staffing');
  await click('Start assignment');
  await click('2');
  await click('Confirm end 24');
  await click('Mark reviewed');
  await click('Validate & freeze');
  await expect(page.getByText('Truth ZIP')).toBeVisible();
  await click('Assignments');
  await click('Project');
  await click('Dataset Builder');
  await setup();
  await click('Open samples');
  await expect(page.getByText(/Training blocked/)).toBeVisible();
});

test('A reviewed standalone image exports without a bounding box', async ({ page, request }) => {
  await page.route('**/api/updates/check*', (route) => route.fulfill({ json: { status: 'current' } }));
  const pid = (
    await (
      await request.post('/api/projects', { data: { name: 'Image classification', classes: ['Cap'] } })
    ).json()
  ).id;
  await page.goto('/');
  await page.getByTestId('open-project-' + pid).click();
  const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click();
  await click('Dataset Builder');
  await click('Images & folders');
  for (const [label, v] of [
    ['site', 'Practice images'],
    ['camera', 'Studio'],
    ['session', 'Demo'],
    ['Recorded locally', '2020-01-02T10:00'],
    ['UTC offset', '+00:00'],
  ])
    await page.getByLabel(label, { exact: true }).fill(v);
  await page.getByLabel('origin').selectOption('original');
  await page.getByLabel('partition').selectOption('train');
  await page.getByRole('checkbox', { name: /Lead approved/ }).check();
  const raw = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 180;
    const g = c.getContext('2d')!;
    g.fillStyle = '#232e37';
    g.fillRect(0, 0, 320, 180);
    g.fillStyle = '#d47b61';
    g.fillRect(100, 75, 100, 50);
    return c.toDataURL().split(',')[1];
  });
  await page
    .getByLabel('Choose images')
    .setInputFiles({ name: 'example.png', mimeType: 'image/png', buffer: Buffer.from(raw, 'base64') });
  await page.getByLabel('Reviewer ID', { exact: true }).fill('Operator');
  await page.locator('input[list=labels]').fill('Rectangle');
  await click('Approve & next');
  const pending = page.waitForEvent('download');
  await click('Export approved ZIP');
  expect((await pending).suggestedFilename()).toBe('dataset.zip');
});
