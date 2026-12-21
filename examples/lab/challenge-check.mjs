import assert from 'node:assert/strict';
export async function check(item, pages, probe, updates) {
  const { owner, worker, substitute, neighbor } = pages;
  const { table } = item;
  const click = (page, name) => page.getByRole('button', { name, exact: true }).click();
  const refresh = async (page) => {
    const section = page.locator('section');
    const rev = await section.getAttribute('data-revision');
    await click(page, 'Refresh');
    await page.locator('section[data-revision="' + (Number(rev) + 1) + '"]').waitFor();
  };
  const status = (page, code) =>
    page
      .locator('output')
      .filter({ hasText: '→ ' + code + ' ·' })
      .waitFor();
  const records = (page) => page.locator('article');
  const empty = (page) => page.getByText('No visible records').waitFor();
  const text = async (page, value) => {
    await page.getByLabel('New text').fill(value);
    await click(page, item.action);
  };
  const outsiderDenied = async () => {
    const id = await records(owner).first().getAttribute('data-id');
    await refresh(neighbor);
    await empty(neighbor);
    assert.equal((await probe(neighbor, 'GET', undefined, id)).status, 404);
    const patch = item.kind === 'race' ? { slot: item.key } : { body: 'Not allowed' };
    for (const [method, data] of [
      ['PATCH', patch],
      ['DELETE', undefined],
    ]) {
      const result = await probe(neighbor, method, data, id);
      assert.ok(
        [403, 404].includes(result.status),
        method + ' returned ' + result.status,
      );
    }
    return id;
  };
  let sharedId;
  if (item.kind === 'shared') {
    sharedId = await outsiderDenied();
    const forged = await neighbor.evaluate(async () => {
      const { users } = await (await fetch('./session')).json();
      return {
        slot: 'Forged',
        actor_id: users.owner.id,
        member_a: users.worker.id,
        member_b: users.substitute.id,
        body: 'Wrong owner',
        position: 1,
        visible: true,
      };
    });
    assert.equal((await probe(neighbor, 'POST', forged)).status, 422);
  } else {
    const actor_id = await worker.evaluate(
      async () => (await (await fetch('./session')).json()).users.substitute.id,
    );
    assert.equal((await probe(worker, 'POST', { slot: item.key, actor_id })).status, 422);
  }
  if (table === 'photos') {
    await empty(worker);
    assert.equal((await probe(worker, 'GET', undefined, sharedId)).status, 404);
    await click(owner, 'Publish');
    await status(owner, 200);
    await refresh(worker);
    await records(worker).waitFor();
    await click(owner, 'Make private');
    await owner.getByRole('button', { name: 'Publish' }).waitFor();
    await refresh(worker);
    await empty(worker);
    return;
  }
  if (table === 'board') {
    await click(worker, 'Move up');
    await status(worker, 200);
    await refresh(substitute);
    await records(substitute).first().filter({ hasText: 'Design' }).waitFor();
    assert.match(await records(substitute).last().innerText(), /Research/);
    return;
  }
  if (table === 'channel') {
    await worker.locator('[data-live=ready]').waitFor();
    await owner.locator('[data-live=ready]').waitFor();
    await text(owner, 'Shared news');
    await worker.locator('[data-last="Shared news"]').waitFor();
    await click(owner, 'Make private');
    await owner.getByRole('button', { name: 'Restore access' }).waitFor();
    await text(worker, 'Stale post');
    await status(worker, 404);
    await empty(worker);
    await text(owner, 'Internal only');
    await owner.locator('[data-last="Internal only"]').waitFor();
    await refresh(worker);
    await empty(worker);
    assert.equal((await probe(worker, 'GET', undefined, sharedId)).status, 404);
    await text(owner, 'Public again');
    await owner.locator('[data-last="Public again"]').waitFor();
    await click(owner, 'Restore access');
    await worker.locator('[data-last="Public again"]').waitFor();
    assert.deepEqual(updates, ['Shared news', 'Public again']);
    return;
  }
  if (table === 'drafts') {
    await text(worker, 'Saved revision');
    await status(worker, 200);
    await text(substitute, 'Stale revision');
    await status(substitute, 404);
    await refresh(owner);
    await records(owner).filter({ hasText: 'Saved revision' }).waitFor();
    return;
  }
  if (table === 'billing' || table === 'checkout') {
    if (table === 'checkout') {
      await click(worker, 'Try duplicate line');
      await status(worker, 409);
      await refresh(owner);
      await empty(owner);
    }
    await click(worker, item.action);
    await records(worker).first().waitFor();
    await click(worker, item.action);
    await status(worker, 409);
    await refresh(owner);
    await records(owner).first().waitFor();
    await outsiderDenied();
    assert.equal(await records(owner).count(), table === 'checkout' ? 3 : 1);
    return;
  }
  const participants = [worker, substitute];
  const endpoint = table === 'stays' ? '/system/batch' : '/' + table;
  const pattern = '**' + endpoint;
  let release;
  const ready = new Promise((resolve) => {
    release = resolve;
  });
  let waiting = 0;
  const codes = await Promise.all(
    participants.map(async (page) => {
      await page.route(pattern, async (route) => {
        if (route.request().method() === 'POST') {
          if (++waiting === 2) release();
          await ready;
        }
        await route.continue();
      });
      const response = page.waitForResponse(
        (r) => r.url().endsWith(endpoint) && r.request().method() === 'POST',
      );
      await click(page, item.action);
      const code = (await response).status();
      await page.unroute(pattern);
      return code;
    }),
  );
  const success = table === 'stays' ? 200 : 201;
  assert.deepEqual([...codes].sort(), [success, 409]);
  await refresh(owner);
  await outsiderDenied();
  const winner = codes[0] === success ? 1 : 3;
  await records(owner)
    .filter({ hasText: item.key + ' · ' + item.actors[winner] })
    .waitFor();
  assert.equal(await records(owner).count(), table === 'stays' ? 2 : 1);
  if (table === 'stays')
    await records(owner)
      .filter({ hasText: winner === 1 ? 'Friday' : 'Sunday' })
      .waitFor();
}
