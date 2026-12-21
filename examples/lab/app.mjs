const $ = (selector) => document.querySelector(selector);
const { users, examples, recipes } = await (await fetch('./session')).json();
const form = $('form');
const params = new URLSearchParams(location.search);
for (const x of examples) $('#example').add(new Option(x.title, x.table));
const item = examples.find((x) => x.table === params.get('table')) || examples[0];
const role = Object.hasOwn(users, params.get('role')) ? params.get('role') : 'owner';
const user = users[role];
for (const [key, label] of Object.entries(
  item.actors
    ? Object.fromEntries(Object.keys(users).map((key, i) => [key, item.actors[i]]))
    : {
        owner: item.owner,
        worker: item.worker,
        neighbor: 'Another ' + item.owner.toLowerCase(),
        substitute: 'Alternate ' + item.worker.toLowerCase(),
      },
)) {
  $('#actor').add(new Option(label, key));
}
for (const [selector, key, value] of [
  ['#example', 'table', item.table],
  ['#actor', 'role', role],
]) {
  const menu = $(selector);
  menu.value = value;
  menu.onchange = () => {
    params.set(key, menu.value);
    location.search = params;
  };
}
$('#title').textContent = item.title;
$('#field').textContent = item.field;
$('#story').textContent =
  item.story ??
  'The ' +
    item.owner.toLowerCase() +
    ' can edit or delete a ' +
    item.initial.toLowerCase() +
    ' record. Only the assigned ' +
    item.worker.toLowerCase() +
    ' can move it to “' +
    item.final +
    '”. Switch roles to compare views.';
$('pre').textContent = JSON.stringify(recipes[examples.indexOf(item)], null, 2);
const buyer = ['owner', 'neighbor'].includes(role);
form.hidden = !buyer;
if (!item.kind) {
  const label = document.createElement('label');
  label.textContent = 'Assign to';
  const assignee = document.createElement('select');
  assignee.name = 'assignee';
  assignee.add(new Option(item.worker, 'worker'));
  assignee.add(new Option('Alternate ' + item.worker.toLowerCase(), 'substitute'));
  label.append(assignee);
  form.querySelector('button').before(label);
}
const status = $('output');
async function request(method, id = '', body) {
  const path =
    method === 'BATCH' ? '/system/batch' : '/' + item.table + (id ? '/' + id : '');
  const res = await fetch(path, {
    method: method === 'BATCH' ? 'POST' : method,
    headers: {
      Authorization: 'Bearer ' + user.token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  status.textContent = method + ' ' + path + ' → ' + res.status;
  if (!res.ok) throw Error(json.error?.message || 'Request failed');
  return json.data;
}
function report(error) {
  status.textContent += ' · ' + error.message;
}
async function save(method, id, body) {
  try {
    await request(method, id, body);
    const result = status.textContent;
    await list();
    status.textContent = result + ' · ' + status.textContent;
  } catch (error) {
    const failure = status.textContent;
    if (failure.endsWith('404')) {
      await list().catch(report);
      status.textContent = failure + ' · Record changed or unavailable. List refreshed.';
    } else report(error);
  }
}
form.onsubmit = (event) => {
  event.preventDefault();
  save('POST', '', {
    owner_id: user.id,
    worker_id: users[form.elements.assignee.value].id,
    detail: form.elements.detail.value,
    private_note: form.elements.note.value,
  });
};
async function list() {
  const rows = await request('GET');
  const section = $('section');
  section.replaceChildren();
  if (!rows.length) section.textContent = 'No visible records';
  for (const row of rows) {
    const article = document.createElement('article');
    article.dataset.id = row.id;
    const info = document.createElement('div');
    info.textContent = row.detail;
    const stage = document.createElement('small');
    stage.textContent = row.stage + (row.private_note ? ' · ' + row.private_note : '');
    info.append(stage);
    article.append(info);
    function action(label, fn) {
      const button = document.createElement('button');
      button.textContent = label;
      button.onclick = fn;
      article.append(button);
    }
    if (row.stage === item.initial && buyer) {
      action('Edit', () => {
        const detail = prompt(item.field, row.detail);
        if (detail) save('PATCH', row.id, { detail });
      });
      action('Delete', () => save('DELETE', row.id));
    } else if (row.stage === item.initial && !buyer) {
      action(item.final, () => save('PATCH', row.id, { stage: item.final }));
    }
    section.append(article);
  }
}
if (item.kind) {
  form.hidden = true;
  $('#story').textContent = item.story;
  const { show } = await import('./challenge-ui.mjs');
  await show({ item, role, users, request });
} else list().catch(report);
