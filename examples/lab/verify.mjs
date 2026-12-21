import assert from 'node:assert/strict';
import { chromium } from 'playwright';

import { check } from './challenge-check.mjs';
export async function verify(url, examples) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const pages = {};
    const errors = [];
    const updates = [];
    for (const role of ['owner', 'worker', 'neighbor', 'substitute']) {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      page.setDefaultTimeout(10000);
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('websocket', (socket) =>
        socket.on('socketerror', (error) => errors.push(String(error))),
      );
      if (role === 'worker')
        page.on('websocket', (socket) =>
          socket.on('framereceived', ({ payload }) => {
            const msg = JSON.parse(String(payload));
            if (msg.type === 'event') updates.push(msg.data.body);
          }),
        );
      pages[role] = page;
    }
    const { owner, worker, neighbor, substitute } = pages;
    for (const item of examples) {
      console.log('Checking', item.table);
      const path = '/' + item.table;
      for (const [role, page] of Object.entries(pages)) {
        await page.goto(url + '?table=' + item.table + '&role=' + role);
        await page
          .locator('output')
          .filter({ hasText: 'GET ' + path + ' → 200' })
          .waitFor();
        assert(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        );
      }
      let id;
      // Send forbidden actions from the browser too. Hidden controls prove nothing.
      async function probe(page, method, body, target = id) {
        return page.evaluate(
          async ({ path, method, body, target }) => {
            const { users } = await (await fetch('./session')).json();
            const role = new URLSearchParams(location.search).get('role');
            const response = await fetch(path + (target ? '/' + target : ''), {
              method,
              headers: {
                Authorization: 'Bearer ' + users[role].token,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(body),
            });
            return { status: response.status, json: await response.json() };
          },
          { path, method, body, target },
        );
      }
      if (item.kind) {
        await check(item, pages, probe, updates);
        assert.deepEqual(errors, []);
        console.log(JSON.stringify({ example: item.table, result: 'pass' }));
        continue;
      }
      const sample = (page) => page.locator('article').filter({ hasText: item.sample });
      await sample(owner).waitFor();
      assert.match(await sample(owner).innerText(), /Personal reminder/);
      assert.doesNotMatch(await sample(worker).innerText(), /Personal reminder/);
      id = await sample(owner).getAttribute('data-id');
      for (const page of [neighbor, substitute]) {
        assert.equal(await page.locator('article').count(), 0);
        assert.equal((await probe(page, 'GET')).status, 404);
      }
      assert.equal(
        (await probe(neighbor, 'PATCH', { detail: 'wrong owner' })).status,
        404,
      );
      assert.equal((await probe(neighbor, 'DELETE')).status, 404);
      assert.equal((await probe(substitute, 'PATCH', { stage: item.final })).status, 404);
      {
        const denied = await owner.evaluate(async (path) => {
          const { users } = await (await fetch('./session')).json();
          const response = await fetch(path, {
            method: 'POST',
            headers: {
              Authorization: 'Bearer ' + users.owner.token,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              owner_id: users.neighbor.id,
              worker_id: users.worker.id,
              detail: 'Wrong owner',
              private_note: 'Should roll back',
            }),
          });
          return response.status;
        }, path);
        assert.equal(denied, 422);
        await neighbor.reload();
        await neighbor.getByText('No visible records').waitFor();
      }
      const view = await probe(worker, 'GET');
      assert.equal(view.status, 200);
      assert.equal(view.json.data.private_note ?? null, null);
      assert.equal((await probe(worker, 'PATCH', { stage: 'Invalid' })).status, 422);

      const draft = owner.locator('article').filter({ hasText: 'Extra' });
      await owner.getByLabel(item.field, { exact: true }).fill('Extra');
      await owner.getByLabel('Assign to').selectOption('substitute');
      await owner.getByRole('button', { name: 'Create' }).click();
      await draft.waitFor();
      const extraId = await draft.getAttribute('data-id');
      assert.equal((await probe(substitute, 'GET', undefined, extraId)).status, 200);
      assert.equal((await probe(worker, 'GET', undefined, extraId)).status, 404);
      owner.once('dialog', (dialog) => dialog.accept('Extra edited'));
      await draft.getByText('Edit', { exact: true }).click();
      await draft.filter({ hasText: 'Extra edited' }).waitFor();
      await owner.reload();
      await draft.filter({ hasText: 'Extra edited' }).waitFor();
      await draft.getByText('Delete').click();
      await draft.waitFor({ state: 'detached' });
      assert.equal((await probe(owner, 'GET', undefined, extraId)).status, 404);

      await sample(worker).getByRole('button', { name: item.final }).click();
      await sample(worker).locator('small').filter({ hasText: item.final }).waitFor();
      {
        // The owner still sees stale actions after the handoff.
        await sample(owner).getByText('Delete').click();
        await owner
          .locator('output')
          .filter({ hasText: 'DELETE ' + path + '/' + id + ' → 404' })
          .waitFor();
        assert.equal((await probe(owner, 'GET')).json.data.stage, item.final);
      }
      await owner.reload();
      await sample(owner).filter({ hasText: item.final }).waitFor();
      assert.equal((await probe(owner, 'DELETE')).status, 404);
      assert.equal((await probe(owner, 'PATCH', { detail: 'late edit' })).status, 404);
      assert.equal((await probe(worker, 'PATCH', { stage: item.final })).status, 404);
      assert.equal((await probe(owner, 'GET')).json.data.detail, item.sample);
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ example: item.table, result: 'pass' }));
    }
  } finally {
    await browser.close();
  }
}
