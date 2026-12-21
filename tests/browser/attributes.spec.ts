import { selectOption } from './select';
import { test, expect } from '../../frontend/node_modules/@playwright/test';

test('configure, annotate, validate conditional answers, change frames and reopen', async ({
  page,
  request,
}, testInfo) => {
  await page.route('**/api/updates/check*', (r) =>
    r.fulfill({ json: { status: 'current', current_version: 'test', can_install: false } }),
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'New project', exact: true }).first().click();
  const name = 'Attributes ' + Date.now();
  await page.getByLabel('Project name', { exact: true }).fill(name);
  await page.getByText(/Object types & attributes/).click();
  await page.getByText('Use person template').click();
  await page.getByText('Cap color', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'Required before export' }).click();
  await page.screenshot({ path: testInfo.outputPath('builder.png') });
  const created = page.waitForResponse(
    (r) => r.url().endsWith('/api/projects') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Create project' }).click();
  const response = await created;
  expect(response.ok(), await response.text()).toBeTruthy();
  const pid = (await response.json()).id;
  const state = async () => (await request.get('/api/projects/' + pid)).json();
  const vid = (
    await (
      await request.post('/api/projects/' + pid + '/videos/local', {
        data: { path: 'tests/fixtures/numbered.mp4' },
      })
    ).json()
  ).video_id;
  await expect.poll(async () => (await state()).videos[vid].status).toBe('ready');
  async function reopen(frame = '0') {
    await page.reload();
    await page.getByTestId('open-project-' + pid).click();
    await page.getByTestId('open-video-' + vid).click();
    await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame', frame);
  }
  await reopen();
  const canvas = page.getByTestId('canvas');
  const saved = async () => expect(page.locator('.save-status')).toHaveText('Saved');
  const validate = async () => {
    await saved();
    const revision = (await state()).revision;
    return (
      await request.post('/api/videos/' + vid + '/validate', {
        data: { revision, visual_confirmed: true, coverage: 'selected_people' },
      })
    ).json();
  };
  await canvas.press('n');
  const rect = (await canvas.boundingBox())!;
  await page.mouse.move(rect.x + rect.width * 0.4, rect.y + rect.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * 0.53, rect.y + rect.height * 0.75, { steps: 8 });
  await page.mouse.up();
  if (await page.getByRole('dialog').isVisible()) await page.keyboard.press('Escape');
  await saved();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Yes').click();
  expect((await validate()).errors).toContainEqual(
    expect.objectContaining({ code: 'missing_attribute', frame_index: 0 }),
  );
  await button('Finish').click();
  await button('I reviewed — continue').click();
  await button('Run annotation validation').click();
  await expect(page.getByText('0 of 1 annotated tracks have all required answers.')).toBeVisible();
  await button('Open frame 0').click();
  await expect(page.locator('.attr-panel')).toContainText('Track 1');
  await button('Black').click();
  await button('18–29').click();
  await saved();
  await page.screenshot({ path: testInfo.outputPath('panel.png') });
  await canvas.press('f');
  await expect(canvas).toHaveAttribute('data-frame', '1');
  await expect(button('Black')).toHaveAttribute('aria-pressed', 'true');
  await button('No').click();
  await expect(button('Black')).toHaveCount(0);
  await canvas.press('Control+z');
  await expect(button('Black')).toHaveAttribute('aria-pressed', 'true');
  await canvas.press('Control+Shift+z');
  await expect(button('Black')).toHaveCount(0);
  expect((await validate()).passed).toBe(true);
  await reopen('1');
  await button('Select Track 1').click();
  await canvas.press('a');
  await button('Go to attribute change 0').click();
  await expect(button('Black')).toHaveAttribute('aria-pressed', 'true');
  await button('Go to attribute change 1').click();
  await expect(button('No')).toHaveAttribute('aria-pressed', 'true');
  await expect(button('18–29')).toHaveAttribute('aria-pressed', 'true');
  const proof = await validate();
  const job = await (
    await request.post('/api/projects/' + pid + '/exports', {
      data: {
        format: 'annotations_json',
        video_id: vid,
        revision: proof.revision,
        validation_id: proof.validation_id,
      },
    })
  ).json();
  const getJob = async () => (await request.get('/api/jobs/' + job.id)).json();
  await expect.poll(async () => (await getJob()).status).toBe('completed');
  const json = await (await request.get('/api/exports/' + (await getJob()).export_id)).body();
  const destination = (
    await (
      await request.post('/api/projects', { data: { name: 'Reimport ' + Date.now(), classes: ['Person'] } })
    ).json()
  ).id;
  const destVideo = (
    await (
      await request.post('/api/projects/' + destination + '/videos/local', {
        data: { path: 'tests/fixtures/numbered.mp4' },
      })
    ).json()
  ).video_id;
  const destState = async () => (await request.get('/api/projects/' + destination)).json();
  await expect.poll(async () => (await destState()).videos[destVideo].status).toBe('ready');
  await page.reload();
  await page.getByTestId('open-project-' + destination).click();
  await page.getByTestId('open-video-' + destVideo).click();
  await button('Import annotations').click();
  await page
    .getByLabel('Annotation file', { exact: true })
    .setInputFiles({ name: 'attributes.json', mimeType: 'application/json', buffer: json });
  await button('Preview import').click();
  await button('Add annotations').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await saved();
  expect((await destState()).state.object_types).toEqual((await state()).state.object_types);
  await button('Select Track 1').click();
  await canvas.press('a');
  await expect(button('Black')).toHaveAttribute('aria-pressed', 'true');
  await canvas.press('Control+z');
  await saved();
  expect((await destState()).state.object_types).toEqual({});
  await canvas.press('Control+Shift+z');
  await saved();
  expect((await destState()).state.object_types).toEqual((await state()).state.object_types);
});

test('add a custom vehicle field and edit its name in settings', async ({ page, request }) => {
  await page.route('**/api/updates/check*', (r) =>
    r.fulfill({ json: { status: 'current', current_version: 'test', can_install: false } }),
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'New project', exact: true }).first().click();
  const name = 'Vehicle attributes ' + Date.now();
  await page.getByLabel('Project name', { exact: true }).fill(name);
  await page.getByLabel('Project classes').fill('SUV\nTruck');
  await page.getByText(/Object types & attributes/).click();
  await page.getByText('Add object type', { exact: true }).click();
  await page.getByLabel('Object type name').fill('Vehicle');
  await page.getByText('Add attribute', { exact: true }).click();
  await page.getByLabel('Attribute name').pressSequentially('Moving');
  await selectOption(page, 'Answer type', 'Yes / No');
  await selectOption(page, 'Apply answer to', 'This frame only');
  const created = page.waitForResponse(
    (r) => r.url().endsWith('/api/projects') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Create project' }).click();
  const initial = await (await created).json();
  const id = Object.keys(initial.state.object_types)[0];
  await page.getByRole('button', { name: 'Project settings', exact: true }).click();
  await page.getByText(/Object types & attributes/).click();
  await page.getByText('Moving', { exact: true }).click();
  await page.getByLabel('Attribute name').fill('In motion');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const p = await (await request.get('/api/projects/' + initial.id)).json();
  expect(p.state.object_types[id].fields[0]).toMatchObject({
    id: initial.state.object_types[id].fields[0].id,
    kind: 'boolean',
    scope: 'frame',
    name: 'In motion',
  });
});
