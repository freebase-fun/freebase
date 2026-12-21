import { randomUUID } from 'node:crypto';
import { catalog, recipe } from './catalog.mjs';

import { challengeRecipe } from './challenges.mjs';
export async function seed(url, admin, examples = catalog) {
  async function post(path, body, token) {
    const response = await fetch(url + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token && { Authorization: 'Bearer ' + token }),
      },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok)
      throw Error(path + ' ' + response.status + ' ' + result.error?.message);
    return result.data;
  }
  const { access_token: root } = await post('/system/login', admin);
  const setup = (name, body) => post('/system/' + name, body, root);
  const users = {};
  for (const name of ['owner', 'worker', 'neighbor', 'substitute']) {
    const credentials = { email: name + '@example.test', password: randomUUID() };
    const { id } = await setup('users', credentials);
    const { access_token: token } = await post('/system/login', credentials);
    users[name] = { id, token };
  }
  const recipes = examples.map((item) =>
    item.kind
      ? challengeRecipe(item, users)
      : recipe(item, [users.worker.id, users.substitute.id]),
  );
  for (const { schema } of recipes) await setup('schema/tables', schema);
  for (const [name, actors] of [
    ['customers', ['owner', 'neighbor']],
    ['staff', ['worker', 'substitute']],
  ]) {
    const policy = await setup('policies', {
      name,
      rules: recipes.flatMap((r) => r[name]),
    });
    for (const actor of actors)
      await setup('user_policies', { user_id: users[actor].id, policy_id: policy.id });
  }
  for (const item of examples.filter((x) => !x.kind)) {
    await post(
      '/' + item.table,
      {
        owner_id: users.owner.id,
        worker_id: users.worker.id,
        detail: item.sample,
        private_note: 'Personal reminder',
      },
      users.owner.token,
    );
  }
  for (const item of examples.filter((x) => x.kind === 'shared')) {
    const slots = item.table === 'board' ? ['Research', item.key] : [item.key];
    for (const [index, slot] of slots.entries()) {
      await post(
        '/' + item.table,
        {
          slot,
          actor_id: users.owner.id,
          member_a: users.worker.id,
          member_b: users.substitute.id,
          position: index + 1,
          visible: item.table !== 'photos',
          body: 'First version',
        },
        users.owner.token,
      );
    }
    if (item.table === 'channel') {
      const filter = encodeURIComponent(
        JSON.stringify({ name: { _equals: item.table } }),
      );
      const response = await fetch(url + '/system/tables?filter=' + filter, {
        method: 'PATCH',
        headers: { Authorization: 'Bearer ' + root, 'Content-Type': 'application/json' },
        body: JSON.stringify({ websockets_enabled: true }),
      });
      if (!response.ok) throw Error('Channel setup failed');
    }
  }
  return { users, examples, recipes };
}
