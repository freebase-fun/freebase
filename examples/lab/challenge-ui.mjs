export async function show({ item, role, users, request }) {
  const { table, key } = item;
  const section = document.querySelector('section');
  const output = document.querySelector('output');
  const results = document.createElement('div');
  const actor = users[role].id;
  const label = (id) => item.actors[Object.values(users).findIndex((u) => u.id === id)];
  const staff = ['worker', 'substitute'].includes(role);
  const action = (text, fn, parent = section) => {
    const button = document.createElement('button');
    button.textContent = text;
    button.onclick = async () => {
      button.disabled = true;
      try {
        await fn();
      } catch (error) {
        output.textContent += ' · ' + error.message;
      } finally {
        button.disabled = false;
      }
    };
    parent.append(button);
  };
  async function save(method, id, data) {
    let message;
    try {
      await request(method, id, data);
      message = output.textContent;
    } catch (error) {
      message = output.textContent + ' · ' + error.message;
    }
    await list();
    output.textContent = message + ' · ' + output.textContent;
  }
  const batch = (operations) => save('BATCH', '', { operations });
  const create = (slot) => ({ action: 'create', table, data: { slot, actor_id: actor } });
  if (item.kind === 'race' && staff) {
    if (table === 'checkout')
      action('Try duplicate line', () => batch([key, 'Tea', 'Tea'].map(create)));
    action(item.action, () => {
      if (table === 'stays')
        return batch([role === 'worker' ? 'Friday' : 'Sunday', key].map(create));
      if (table === 'checkout') return batch([key, 'Tea', 'Coffee'].map(create));
      return save('POST', '', { slot: key, actor_id: actor });
    });
  }
  action('Refresh', list);
  section.append(results);
  async function list() {
    const rows = await request('GET');
    results.replaceChildren();
    for (const row of rows.sort((a, b) => a.position - b.position)) {
      const record = document.createElement('article');
      record.dataset.id = row.id;
      record.textContent = row.slot + ' · ' + label(row.actor_id);
      results.append(record);
      if (item.kind === 'race') continue;
      record.textContent =
        row.slot + ' · ' + row.body + (row.visible ? '' : ' · Private');
      const patch = (data) => save('PATCH', row.id, data);
      if (role === 'owner' && ['photos', 'channel'].includes(table))
        action(
          row.visible
            ? 'Make private'
            : table === 'photos'
              ? 'Publish'
              : 'Restore access',
          () => patch({ visible: !row.visible }),
          record,
        );
      if (table === 'board' && staff && row.position === 2)
        action(
          item.action,
          () =>
            batch(
              rows.map((r) => ({
                action: 'update',
                table,
                id: r.id,
                data: { position: 3 - r.position },
              })),
            ),
          record,
        );
      if (
        (table === 'channel' && (staff || role === 'owner')) ||
        (table === 'drafts' && staff && row.position === 1)
      ) {
        const input = document.createElement('input');
        input.setAttribute('aria-label', 'New text');
        input.value = row.body;
        record.append(input);
        action(
          item.action,
          () =>
            patch({ body: input.value, ...(table === 'drafts' ? { position: 2 } : {}) }),
          record,
        );
      }
    }
    if (!rows.length) results.textContent = 'No visible records';
    section.dataset.revision = String(Number(section.dataset.revision || 0) + 1);
  }
  await list();
  if (table === 'channel' && role !== 'neighbor') {
    const socket = new WebSocket('ws://' + location.host + '/system/websockets');
    socket.onopen = () =>
      socket.send(JSON.stringify({ type: 'auth', token: users[role].token }));
    socket.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.type === 'error')
        throw Error(msg.error?.code || msg.code || 'Subscription failed');
      if (msg.type === 'auth')
        socket.send(JSON.stringify({ type: 'subscribe', table, id: 'live' }));
      if (msg.type === 'subscribed') section.dataset.live = 'ready';
      if (msg.type === 'event') {
        section.dataset.last = msg.data.body;
        const record = results.querySelector('article');
        if (record && msg.data.body)
          record.firstChild.textContent = msg.data.slot + ' · ' + msg.data.body;
      }
    };
  }
}
