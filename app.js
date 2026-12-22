/* Gateway Tasks — app logic. Placeholder visuals; data + rules are the real work here. */
'use strict';
const { SUPABASE_URL, SUPABASE_KEY } = window.GW_CONFIG;
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true } });

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- dates (all local / ET) ---------- */
const pad = n => String(n).padStart(2, '0');
const isoDay = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => isoDay(new Date());
const parseDay = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseDay(s); d.setDate(d.getDate() + n); return isoDay(d); };
const addMonths = (s, n) => { const d = parseDay(s); d.setMonth(d.getMonth() + n); return isoDay(d); };
const daysBetween = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 864e5);
const fmtDay = s => s ? parseDay(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
const fmtTs = s => s ? new Date(s).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
const weekOf = s => { const d = parseDay(s); const wd = (d.getDay() + 6) % 7; d.setDate(d.getDate() - wd); return isoDay(d); };

/* ---------- state ---------- */
const S = { me: null, people: [], lists: {}, projects: [], stages: [], tasks: [], routines: [], rlog: [], inbox: [], approvals: [],
  view: 'work', openRows: new Set(), filters: { projects: 'open', tasks: 'open', routines: 'mine', q: '' } };
const isAdmin = () => S.me?.role === 'admin';
const person = id => S.people.find(p => p.id === id);
const pname = id => person(id)?.name || '';
const proj = id => S.projects.find(p => p.id === id);
const list = k => S.lists[k] || [];
// One status list for projects and tasks (Grant approved Dec 8, 2026). "Waiting on" goes with a person in Waiting on (who).
const STATUSES = ['Not started', 'In progress', 'Waiting on', 'In review', 'Done', 'Parked'];
const PROJECT_STATUSES = STATUSES, TASK_STATUSES = STATUSES;
const waitingOf = x => pname(x.waiting_on_id) || x.waiting_on_label || '';
const openP = p => !['Done', 'Parked'].includes(p.status);
const openT = t => !['Done', 'Parked'].includes(t.status);

/* ---------- flags (ported from the sheet's formulas) ---------- */
function projectFlag(p) {
  const t = today();
  if (p.status === 'Done') return p.closed_on ? '' : 'DONE: ADD DATE';
  if (p.status === 'Parked') return '';
  if (p.status === 'Waiting on') return 'WAITING ON ' + (waitingOf(p) || 'SOMEONE').toUpperCase() + (p.blocked_since ? ' ' + daysBetween(p.blocked_since, t) + 'd' : '');
  if (p.approval_status === 'pending') return 'AWAITING APPROVAL';
  if (p.due && p.due < t) return 'OVERDUE';
  if ((!p.owner_id && !p.owner_label) || !p.priority) return 'TRIAGE';
  if (!p.due || !p.done_means) return 'FILL DUE/DONE';
  if (p.depends_on) { const d = proj(p.depends_on); if (d && d.status !== 'Done') return 'WAITING ON ' + p.depends_on; }
  if (p.original_due && p.due && p.due !== p.original_due) return 'DUE MOVED';
  return '';
}
// Owner as the sheet shows it: a team member, or text like "Grant/Brandon" / "Team" kept from the sheet.
const PROGRESS = ['0%', '25%', '50%', '75%', '100%']; // same dropdown as the sheet
// Main owner plus co-owners (Dec 9: some work is owned by more than one person).
const ownersOf = x => [x.owner_id, ...(x.co_owner_ids || [])].filter(Boolean);
const owns = (x, id) => ownersOf(x).includes(id);
const ownerOf = x => ownersOf(x).map(pname).filter(Boolean).join(' / ') || x.owner_label || '';
function taskFlag(x) {
  if (x.status === 'Done') return x.closed_on ? '' : 'DONE: ADD DATE';
  if (x.status === 'Parked') return '';
  if (x.status === 'Waiting on') return 'WAITING ON ' + (waitingOf(x) || 'SOMEONE').toUpperCase();
  if (x.due && x.due < today()) return 'OVERDUE';
  if (!x.owner_id && !x.owner_label) return 'NEEDS OWNER';
  return '';
}
function routineState(r) {
  if (r.kind === 'responsibility') return { last: null, next: null, status: 'Responsibility' };
  const logs = S.rlog.filter(l => l.routine_id === r.id);
  const last = logs.length ? logs.map(l => l.done_on).sort().at(-1) : null;
  if (r.cadence.startsWith('Bi-weekly')) return { last, next: null, status: 'CONFIRM CADENCE' };
  if (!last) return { last, next: null, status: 'NOT STARTED' };
  const next = { Daily: addDays(last, 1), 'Twice a week': addDays(last, 3), Weekly: addDays(last, 7), 'Every 2 weeks': addDays(last, 14), Monthly: addMonths(last, 1) }[r.cadence] || null;
  const t = today();
  let status = 'On track';
  if (next && next < t) status = 'MISSED ' + daysBetween(next, t) + 'd';
  else if (next === t) status = 'DUE TODAY';
  return { last, next, status };
}
const flagChip = f => {
  if (!f) return '';
  const cls = /OVERDUE|BLOCKED|WAITING ON (?!T-)|MISSED|DUPLICATE/.test(f) ? 'bad' : /TRIAGE|NEEDS|FILL|ADD DATE|CONFIRM|NOT STARTED/.test(f) ? 'warn' : /APPROVAL/.test(f) ? 'vio' : /DUE TODAY/.test(f) ? 'acc' : 'info';
  return `<span class="chip ${cls}">${esc(f)}</span>`;
};
const statusChip = s => `<span class="chip ${s === 'Done' ? 'ok' : s === 'Waiting on' ? 'warn' : s === 'In progress' ? 'info' : s === 'In review' ? 'vio' : ''}">${esc(s)}</span>`;
const prio = p => p ? `<span class="prio ${esc(p)}">${esc(p)}</span>` : '';

/* ---------- data ---------- */
async function q(promise) { const { data, error } = await promise; if (error) throw new Error(error.message); return data; }
async function loadAll() {
  const since = addDays(today(), -120);
  const [people, lists, projects, stages, tasks, routines, rlog, approvals] = await Promise.all([
    q(sb.from('people').select('*').order('sort')),
    q(sb.from('lists').select('*').order('sort')),
    q(sb.from('projects').select('*').order('id')),
    q(sb.from('project_stages').select('*').order('ord')),
    q(sb.from('tasks').select('*').order('id')),
    q(sb.from('routines').select('*').order('id')),
    q(sb.from('routine_log').select('*').gte('done_on', since)),
    q(sb.from('approvals').select('*').eq('status', 'pending')),
  ]);
  Object.assign(S, { people, projects, stages, tasks, routines, rlog, approvals });
  S.lists = {}; lists.forEach(l => (S.lists[l.kind] ||= []).push(l.value));
  const [hid, notes] = await Promise.all([q(sb.from('hidden_items').select('kind,item_id')), q(sb.from('notifications').select('*').is('read_at', null).order('created_at', { ascending: false }))]);
  S.hidden = new Set(hid.map(h => h.kind + ':' + h.item_id)); S.notes = notes;
  S.mkt = await q(sb.from('marketing_items').select('*').order('starts_on')).catch(() => []);
  [S.duties, S.dlog, S.dmoves, S.dsops] = await Promise.all([
    q(sb.from('store_duties').select('*').order('sort')).catch(() => []),
    q(sb.from('store_duty_log').select('*').gte('due_on', addDays(today(), -150))).catch(() => []),
    q(sb.from('store_duty_moves').select('*')).catch(() => []),
    q(sb.rpc('duty_sops')).catch(() => [])]);
  S.docs = await q(sb.from('documents').select('*').order('title')).catch(() => []);
  S.inbox = isAdmin() ? await q(sb.from('inbox').select('*').eq('status', 'new').order('created_at', { ascending: false })) : [];
}
async function refresh() { S.justDone?.clear(); S.jdGroup = {}; try { await loadAll(); if (S.view === 'project') await loadPD(); render(); } catch (e) { toast(e.message); } }

/* ---------- UI helpers ---------- */
let toastT;
// toast('Marked done', { label: 'Undo', fn }) shows a button and stays up a little longer.
function toast(msg, action) {
  $('.toast')?.remove(); clearTimeout(toastT);
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.append(t);
  if (action) { const b = document.createElement('button'); b.type = 'button'; b.className = 'toast-act'; b.textContent = action.label;
    b.onclick = () => { t.remove(); clearTimeout(toastT); action.fn(); }; t.append(b); }
  toastT = setTimeout(() => t.remove(), action ? 6000 : 3200);
}
// Closing a form you've typed in asks first (audit Dec 21: X, Cancel, Escape and a click outside used to throw changes away).
const formSnap = f => JSON.stringify([...new FormData(f)].filter(([, v]) => typeof v === 'string'));
function tryClose() {
  const f = $('#modalRoot form');
  if (f && f._snap != null && formSnap(f) !== f._snap && !confirm('Throw away the changes you made?')) return;
  closeModal();
}
const touchScreen = () => matchMedia('(pointer:coarse)').matches;
function openModal(title, html, onSubmit, opts = {}) {
  const root = $('#modalRoot');
  root.innerHTML = `<div class="overlay"><form class="modal" novalidate>
    <div class="modal-head"><h2>${title}</h2><button type="button" class="iconbtn" data-close aria-label="Close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
    <div class="modal-body">${html}</div>
    ${onSubmit ? `<div class="btnrow"><button class="btn pri" type="submit">${opts.submitLabel || 'Save'}</button><button class="btn" type="button" data-close>Cancel</button></div>` : ''}
  </form></div>`;
  const form = $('form', root);
  $$('[data-close]', root).forEach(b => b.onclick = tryClose);
  $('.overlay', root).addEventListener('mousedown', e => { if (e.target.classList.contains('overlay')) tryClose(); });
  form.onsubmit = async e => {
    e.preventDefault(); if (!onSubmit) return;
    if (!form.checkValidity()) { form.reportValidity(); return; }
    const btn = $('button[type=submit]', form); btn.disabled = true;
    try { const keep = await onSubmit(new FormData(form), form); if (keep !== true) closeModal(); await refresh();
      if (S.openAfterSave) { const id = S.openAfterSave; S.openAfterSave = null; openProject(id); } }
    catch (err) { toast(err.message); btn.disabled = false; }
  };
  opts.onOpen?.(form);
  if (onSubmit) form._snap = formSnap(form);
  // On a phone the keyboard only pops up for quick add; other windows open to read first.
  if (!touchScreen() || opts.focus) setTimeout(() => $('input:not([type=hidden]),textarea,select', form)?.focus(), 30);
  return form;
}
function closeModal() { const had = $('#modalRoot').innerHTML; $('#modalRoot').innerHTML = ''; if (had && S.view === 'project' && S.me) loadPD().then(render).catch(() => {}); }
document.addEventListener('keydown', e => { if (e.key === 'Escape') { if (document.querySelector('.dd-menu:not([hidden])')) return closeDDs(); tryClose(); } });

const opt = (v, label, sel) => `<option value="${esc(v)}" ${String(v) === String(sel ?? '') ? 'selected' : ''}>${esc(label ?? v)}</option>`;
const F = {
  text: (name, label, val = '', attrs = '') => `<div class="field"><label>${label}</label><input name="${name}" value="${esc(val)}" ${attrs}></div>`,
  date: (name, label, val = '') => `<div class="field"><label>${label}</label><input type="date" name="${name}" value="${esc(val || '')}"></div>`,
  area: (name, label, val = '', attrs = '') => `<div class="field"><label>${label}</label><textarea name="${name}" ${attrs}>${esc(val)}</textarea></div>`,
  select: (name, label, options, val, blank = true) => `<div class="field"><label>${label}</label><select name="${name}">${blank ? opt('', '—', val) : ''}${options.map(o => Array.isArray(o) ? opt(o[0], o[1], val) : opt(o, o, val)).join('')}</select></div>`,
  // "Managers" and "Staff" are groups, not people (audit Dec 21): they get their own heading in every owner list.
  people: (name, label, val, loginOnly = false) => { const act = S.people.filter(p => p.active && (!loginOnly || p.can_login)), ppl = act.filter(p => !p.is_group), grp = act.filter(p => p.is_group);
    return `<div class="field"><label>${label}</label><select name="${name}">${opt('', '—', val)}${grp.length ? `<optgroup label="People">${ppl.map(p => opt(p.id, p.name, val)).join('')}</optgroup><optgroup label="Groups">${grp.map(p => opt(p.id, p.name + ' (group)', val)).join('')}</optgroup>` : ppl.map(p => opt(p.id, p.name, val)).join('')}</select></div>`; },
  also: (vals = []) => { const box = p => `<label class="check"><input type="checkbox" name="co_owner_ids" value="${p.id}" ${(vals || []).includes(p.id) ? 'checked' : ''}> ${esc(p.name)}</label>`, act = S.people.filter(p => p.active), grp = act.filter(p => p.is_group);
    return `<div class="field"><label>Also owned by</label><div class="also">${act.filter(p => !p.is_group).map(box).join('')}</div>${grp.length ? `<div class="also"><span class="tiny muted">Groups:</span>${grp.map(box).join('')}</div>` : ''}</div>`; },
  // Store(s) on a project (Hudi, Dec 9): tick "All shops" or any of the stores. Saved as text like "4th St, Pasadena".
  stores: (val) => { const ALL = 'All shops', shops = list('Store').filter(x => x !== ALL && x !== 'Not specified');
    const cur = String(val || ALL).replace(/[{}]/g, '').split(',').map(x => x.trim()).filter(Boolean).map(x => /^all( shops)?$/i.test(x) ? ALL : x);
    const opts = [ALL, ...shops, ...cur.filter(x => x !== ALL && !shops.includes(x))];
    return `<div class="field"><label>Store(s)</label><div class="also" data-stores>${opts.map(o => `<label class="check"><input type="checkbox" name="stores_pick" value="${esc(o)}" ${cur.includes(o) ? 'checked' : ''}> ${esc(o)}</label>`).join('')}</div></div>`; },
  check: (name, label, on) => `<label class="check field"><input type="checkbox" name="${name}" ${on ? 'checked' : ''}> ${label}</label>`,
};
const nz = v => (v === '' || v == null) ? null : v;
const coOf = fd => fd.getAll('co_owner_ids').filter(Boolean);
const storesOf = fd => { const v = fd.getAll('stores_pick'); return v.includes('All shops') || !v.length ? 'All shops' : v.join(', '); };
// Ticking "All shops" clears the single stores; ticking a store clears "All shops".
document.addEventListener('change', e => { const cb = e.target; if (cb.name !== 'stores_pick' || !cb.checked) return;
  $$('input[name=stores_pick]', cb.closest('[data-stores]')).forEach(o => { if (o !== cb && (cb.value === 'All shops' || o.value === 'All shops')) o.checked = false; }); });

/* ---------- visibility helpers for "My work" ---------- */
const myStages = () => S.stages.filter(s => s.owner_id === S.me.id && s.status === 'Active');
const myProjects = () => S.projects.filter(p => openP(p) && owns(p, S.me.id));
const myTasks = () => S.tasks.filter(t => openT(t) && owns(t, S.me.id));
const myApprovals = () => S.projects.filter(p => p.approval_status === 'pending' && p.approver_id === S.me.id);
const myRoutines = () => S.routines.filter(r => r.active && owns(r, S.me.id) && !isHidden('routine', r.id));

/* ---------- rows ---------- */
function projectRow(p) {
  const subs = S.tasks.filter(t => t.project_id === p.id); const done = subs.filter(t => t.status === 'Done').length;
  const st = S.stages.filter(s => s.project_id === p.id); const act = st.find(s => s.status === 'Active');
  return `<div class="row" data-open-project="${esc(p.id)}"><div class="id">${esc(p.id)}</div><div class="main">
    <div class="title">${esc(p.title)}</div>
    <div class="meta">${prio(p.priority)} ${statusChip(p.status)} ${flagChip(projectFlag(p))}
      <span>${esc(ownerOf(p) || 'No owner')}</span>${p.due ? `<span>Due ${fmtDay(p.due)}</span>` : ''}
      ${act ? `<span>Stage ${act.ord}/${st.length}: ${esc(act.name)}</span>` : ''}${subs.length ? `<span>${done}/${subs.length} tasks</span>` : ''}</div></div></div>`;
}
function taskRow(t) {
  return `<div class="row" data-open-task="${esc(t.id)}"><div class="id">${esc(t.id)}</div><div class="main">
    <div class="title">${esc(t.title)}</div>
    <div class="meta">${prio(t.priority)} ${statusChip(t.status)} ${flagChip(taskFlag(t))}
      <span>${esc(ownerOf(t) || 'No owner')}</span>${t.store ? `<span>${esc(t.store)}</span>` : ''}${t.due ? `<span>Due ${fmtDay(t.due)}</span>` : ''}
      ${t.project_id ? `<span>in ${esc(t.project_id)}</span>` : ''}</div></div>${doneBtn(t)}</div>`;
}
function routineRow(r) {
  const st = routineState(r);
  return `<div class="row" data-open-routine="${r.id}"><div class="main">
    <div class="title">${esc(r.name)}</div>
    <div class="meta"><span>${esc(r.area)}</span><span>${esc(r.cadence)}</span><span>${esc(ownerOf(r) || 'No owner')}</span>
      ${r.kind === 'checkoff' ? flagChip(st.status === 'On track' ? '' : st.status) : '<span class="chip">Responsibility</span>'}
      ${st.last ? `<span>Last ${fmtDay(st.last)}</span>` : ''}${st.next ? `<span>${st.next < today() ? 'Was due' : 'Next'} ${fmtDay(st.next)}</span>` : ''}</div></div>
    ${r.kind === 'checkoff' && (isAdmin() || owns(r, S.me.id)) ? `<button class="btn sm" data-routine-done="${r.id}">Done</button>` : ''}</div>`;
}
const doneBtn = t => { const d = t.status === 'Done';
  return `<button class="ckbtn${d ? ' on' : ''}" data-done-task="${esc(t.id)}" aria-label="${d ? 'Reopen task' : 'Mark task done'}" title="${d ? 'Done. Tap to reopen' : 'Mark done'}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></button>`; };
async function toggleDone(id) {
  const t = S.tasks.find(x => x.id === id); if (!t) return;
  const done = t.status !== 'Done';
  const upd = done ? { status: 'Done', updated_via: 'app' } : { status: 'In progress', updated_via: 'app' };
  (S.jdGroup ||= {})[id] ??= workGroup({ k: 'T', id, r: t });
  const prev = { status: t.status }; Object.assign(t, upd); (S.justDone ||= new Set()); done ? S.justDone.add(id) : S.justDone.delete(id); render();
  try { await q(sb.from('tasks').update(upd).eq('id', id));
    toast(done ? 'Marked done' : 'Reopened', done ? { label: 'Undo', fn: () => undoDone(id, prev.status) } : null); }
  catch (e) { Object.assign(t, prev); render(); toast(e.message); }
}
async function undoDone(id, status) {
  const t = S.tasks.find(x => x.id === id); if (!t) return;
  const upd = { status, closed_on: null, updated_via: 'app' };
  try { await q(sb.from('tasks').update(upd).eq('id', id)); Object.assign(t, upd); S.justDone?.delete(id); render(); if (S.view === 'project') loadPD().then(render).catch(() => {}); toast('Undone'); }
  catch (e) { toast(e.message); }
}
// Waiting on (who): picking a person while the status is unchanged moves it to Waiting on; any other status clears it.
function waitingUpd(fd, row) {
  const who = nz(fd.get('waiting_on_id')); let status = fd.get('status');
  if (who && status === row.status && !['Done', 'Parked', 'Waiting on'].includes(status) && who !== row.waiting_on_id) status = 'Waiting on';
  const keep = status === 'Waiting on';
  return { status, waiting_on_id: keep ? who : null, waiting_on_label: keep ? (who ? null : row.waiting_on_label ?? null) : null };
}
const listOr = (items, fn, empty) => items.length ? items.map(fn).join('') : `<div class="empty">${empty}</div>`;

/* ---------- views ---------- */
const VIEWS = {
  work: { label: 'Work', icon: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>' },
  calendar: { label: 'Calendar', icon: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>' },
  stores: { label: 'Store calendar', icon: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/><path d="M8 15l2 2 4-4"/>', show: () => hasStoreCal() },
  routines: { label: 'Routines', show: () => isAdmin() || !myShops().length || S.routines.some(r => r.active && owns(r, S.me.id)), icon: '<path d="M21 12a9 9 0 1 1-9-9"/><path d="M21 3v6h-6"/>' },
  docs: { label: 'Documents', icon: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>' },
  review: { label: 'Review', icon: '<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>', admin: true },
  inbox: { label: 'Inbox', icon: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>', admin: true },
};
function renderNav() {
  const items = Object.entries(VIEWS).filter(([, v]) => (!v.admin || isAdmin()) && (!v.show || v.show()));
  const badge = k => k === 'inbox' && S.inbox.length ? `<span class="badge">${S.inbox.length}</span>` : k === 'stores' && storeBadge() ? `<span class="badge">${storeBadge()}</span>` : k === 'work' && (myApprovals().length + (S.notes?.length || 0)) ? `<span class="badge">${myApprovals().length + S.notes.length}</span>` : '';
  const btn = ([k, v]) => `<button data-view="${k}" class="${S.view === k || (S.view === 'project' && k === (S.prevView || 'work')) ? 'on' : ''}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${v.icon}</svg><span>${v.label}</span>${badge(k)}</button>`;
  $('#tabNav').innerHTML = items.map(btn).join('');
  $('#sideNav').innerHTML = `<div class="brandmark"><div class="logo">GW</div>Gateway Tasks</div>${items.map(btn).join('')}<div class="spacer"></div><div class="tiny muted" style="padding:0 10px">${esc(S.me.name)} · ${S.me.role}</div>`;
}
function render() {
  if (S.view === 'project' && !proj(S.pid)) S.view = S.prevView || 'work';
  if (S.view !== 'project' && (!VIEWS[S.view] || (VIEWS[S.view].admin && !isAdmin()) || (VIEWS[S.view].show && !VIEWS[S.view].show()))) S.view = 'work';
  document.body.dataset.view = S.view;
  renderNav();
  $('#viewTitle').textContent = S.view === 'project' ? 'Project' : VIEWS[S.view].label;
  const v = $('#view'); v.onclick = v.onchange = v.onkeydown = null;
  v.innerHTML = ({ work: viewWork, calendar: viewCalendar, stores: viewStores, routines: viewRoutines, docs: viewDocs, review: viewReview, inbox: viewInbox, project: viewProject })[S.view]();
  if (S.view === 'project') {
    wireProjectPage();
    if (S._refocus) { const sel = S._refocus.startsWith('task:') ? `[data-pg-addtask="${S._refocus.slice(5)}"]` : `[data-pg-cl-new='${S._refocus.replace(/'/g, "\\'")}']`; $(sel)?.focus(); S._refocus = null; }
  }
  const qEl = $('#q'); if (qEl && S._focusQ) { qEl.focus(); qEl.setSelectionRange(qEl.value.length, qEl.value.length); S._focusQ = false; }
}

/* ---------- Work: projects and tasks in one list, shown 4 ways ---------- */
// Each person's view choices are remembered on their device.
const WORK_DEFAULT = () => ({ mode: 'project', scope: isAdmin() ? 'all' : 'mine', show: 'open' });
function workPrefs() {
  if (!S.work) { try { S.work = { ...WORK_DEFAULT(), ...JSON.parse(localStorage.getItem('gw-work-' + S.me.id) || '{}') }; } catch { S.work = WORK_DEFAULT(); } }
  return S.work;
}
function setWork(k, v) { workPrefs()[k] = v; try { localStorage.setItem('gw-work-' + S.me.id, JSON.stringify(S.work)); } catch {} render(); }
const stageOf = r => r.status; // the board's columns are the status list
const isOpen = it => it.k === 'P' ? openP(it.r) : openT(it.r);
// Done and Parked items stay on the workflow for 48 hours, then leave it (Hudi, Dec 8). They stay under Done and on their project page.
const ARCHIVE_MS = 48 * 3600e3;
const archivedR = r => !!r.finished_at && Date.parse(r.finished_at) <= Date.now() - ARCHIVE_MS;
const finishedFold = (key, rows, html) => { if (!rows.length) return ''; const o = S.openRows.has(key);
  return `<button type="button" class="btn sm ghost fold-fin" data-toggle="${esc(key)}">${o ? 'Hide' : 'Show'} ${rows.length} finished more than 2 days ago</button>${o ? rows.map(html).join('') : ''}`; };
// Only flags that need someone to act get a red tag; routine labels (P2, Not started, Normal) stay off the row.
function attention(it) {
  if (!isOpen(it)) return '';
  const f = it.k === 'P' ? projectFlag(it.r) : taskFlag(it.r);
  if (f === 'OVERDUE') return 'Overdue';
  if (it.r.status === 'Waiting on') return 'Waiting on ' + (waitingOf(it.r) || 'someone');
  if (f === 'AWAITING APPROVAL') return 'Awaiting approval';
  if (f === 'NEEDS OWNER' || (it.k === 'P' && !it.r.owner_id && !it.r.owner_label)) return 'Needs owner';
  if (it.r.due === today()) return 'Due today';
  return '';
}
function workItems() {
  const w = workPrefs(), me = S.me.id;
  const mineP = p => owns(p, me) || p.approver_id === me || S.stages.some(s => s.project_id === p.id && s.owner_id === me && s.status === 'Active');
  let P = S.projects, T = S.tasks;
  if (w.scope === 'mine') { const ids = new Set(P.filter(mineP).map(p => p.id)); P = P.filter(p => ids.has(p.id)); T = T.filter(t => owns(t, me) || ids.has(t.project_id)); }
  let items = [...P.map(r => ({ k: 'P', id: r.id, r })), ...T.map(r => ({ k: 'T', id: r.id, r }))];
  const hid = it => isHidden(it.k === 'P' ? 'project' : 'task', it.id);
  items = items.filter(it => w.show === 'hidden' ? hid(it) : !hid(it) && (w.show === 'all' ? true : w.show === 'done' ? !isOpen(it) : isOpen(it) || S.justDone?.has(it.id) || !archivedR(it.r)));
  items = items.filter(it => matchQ(it.r.id, it.r.title, it.r.area, it.r.store, ownerOf(it.r), it.r.next_step, it.r.notes));
  return items;
}
function workGroup(it) {
  const w = workPrefs(), r = it.r;
  if (S.justDone?.has(it.id) && S.jdGroup?.[it.id]) return S.jdGroup[it.id];
  if (w.mode === 'person') { const o = pname(r.owner_id) || r.owner_label || ''; const i = S.people.findIndex(p => p.id === r.owner_id); return [o || 'No owner', i >= 0 ? i : o ? 500 : 999]; }
  if (w.mode === 'area') return it.k === 'P' ? [r.area || 'Other', 0] : [r.store ? r.store : 'Other', 1];
  if (attention(it)) return ['Needs attention', 0];
  if (r.due && r.due <= addDays(today(), 7)) return ['Due this week', 1];
  if (r.due) return ['Coming up', 2];
  return ['No due date', 3];
}
const workSort = (a, b) => (a.r.due || '9999').localeCompare(b.r.due || '9999') || ((a.r.priority === 'P1' ? 0 : 1) - (b.r.priority === 'P1' ? 0 : 1)) || a.id.localeCompare(b.id);
function workRow(it, kids = [], nested = false, inSec = false) {
  const r = it.r, isP = it.k === 'P', a = attention(it);
  const subs = isP ? S.tasks.filter(t => t.project_id === r.id) : [];
  const open = S.openRows?.has(r.id);
  const parent = !isP && r.project_id && !nested && !inSec ? proj(r.project_id) : null;
  const meta = [ownerOf(r) || 'No owner', r.due ? 'Due ' + fmtDay(r.due) : '', isP && subs.length ? `${subs.filter(t => t.status === 'Done').length}/${subs.length} tasks done` : '',
    (isP ? ['In progress', 'In review', 'Waiting on', 'Done', 'Parked'] : ['In progress', 'In review']).includes(r.status) ? r.status : '', !isP && r.store && workPrefs().mode !== 'area' ? r.store : '', parent ? 'in ' + parent.id : ''].filter(Boolean);
  return `<div class="wrow${nested ? ' kid' : ''}" data-open-${isP ? 'project' : 'task'}="${esc(r.id)}">
    ${kids.length ? `<button class="tog" data-toggle="${esc(r.id)}" aria-label="${open ? 'Hide' : 'Show'} tasks"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="${open ? 'M6 9l6 6 6-6' : 'M9 6l6 6-6 6'}"/></svg></button>` : '<span class="tog"></span>'}
    <span class="tag ${isP ? (r.is_big ? 'big' : 'proj') : 'task'}">${isP ? (r.is_big ? 'Big project' : 'Project') : 'Task'}</span>
    <div class="main"><div class="title${!isP && r.status === 'Done' ? ' struck' : ''}">${esc(r.title)}</div><div class="meta">${meta.map(m => `<span>${esc(m)}</span>`).join('')}</div></div>
    ${r.priority === 'P1' && isOpen(it) ? '<span class="chip warn">P1</span>' : ''}${a ? `<span class="chip ${a === 'Due today' ? 'acc' : a === 'Awaiting approval' ? 'vio' : 'bad'}">${a}</span>` : ''}${isP ? '' : doneBtn(r)}
  </div>${kids.length && open ? kids.map(k => workRow(k, [], true)).join('') : ''}`;
}
function workList(items) {
  const keyOf = new Map(items.map(it => [it.k + it.id, workGroup(it)]));
  const pIn = new Map(items.filter(i => i.k === 'P').map(i => [i.id, i]));
  const kidsOf = {}, top = [];
  for (const it of items) {
    const par = it.k === 'T' && it.r.project_id && pIn.get(it.r.project_id);
    if (par && keyOf.get('P' + par.id)[0] === keyOf.get('T' + it.id)[0]) (kidsOf[par.id] ||= []).push(it); else top.push(it);
  }
  const groups = {};
  top.forEach(it => { const [g, o] = keyOf.get(it.k + it.id); (groups[g] ||= { o, items: [] }).items.push(it); });
  const ordered = Object.entries(groups).sort((a, b) => a[1].o - b[1].o || a[0].localeCompare(b[0]));
  if (!ordered.length) return `<div class="card empty">${workPrefs().scope === 'mine' ? 'Nothing with your name on it here. Switch to Everyone to see the whole team.' : 'Nothing here.'}</div>`;
  return ordered.map(([g, { items: its }]) => `<div class="card"><div class="card-head"><h2>${esc(g)}</h2><span class="chip">${its.length}</span></div>
    ${its.sort(workSort).map(it => workRow(it, (kidsOf[it.id] || []).sort(workSort))).join('')}</div>`).join('');
}
// "By project": each big project is a section; its sub-projects (with their tasks) and tasks filed straight under it sit inside.
const bigs = () => S.projects.filter(p => p.is_big).sort((a, b) => a.id.localeCompare(b.id));
const bigOf = it => { const r = it.r;
  if (it.k === 'P') return r.is_big ? r.id : (r.parent_id || null);
  const p = r.project_id && proj(r.project_id); return !p ? null : p.is_big ? p.id : (p.parent_id || null); };
function workByProject(items) {
  const pIn = new Map(items.filter(i => i.k === 'P').map(i => [i.id, i]));
  const kids = {}, sec = {}; const at = k => (sec[k] ||= { subs: [], tasks: [] });
  for (const it of items) {
    if (it.k === 'P' && it.r.is_big) { at(it.id); continue; }
    const b = bigOf(it) || '';
    if (it.k === 'P') at(b).subs.push(it);
    else if (it.r.project_id && pIn.has(it.r.project_id) && !proj(it.r.project_id)?.is_big) (kids[it.r.project_id] ||= []).push(it);
    else at(b).tasks.push(it);
  }
  const body = ({ subs, tasks }) => subs.sort(workSort).map(it => workRow(it, (kids[it.id] || []).sort(workSort))).join('')
    + (tasks.length ? `${subs.length ? '<div class="subhead">Tasks</div>' : ''}${tasks.sort(workSort).map(it => workRow(it, [], false, true)).join('')}` : '')
    || '<div class="empty">Nothing here for this view.</div>';
  // Sections start folded so the page reads as a list of big projects; the arrow opens one. Searching opens them all.
  const chev = o => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="${o ? 'M6 9l6 6 6-6' : 'M9 6l6 6-6 6'}"/></svg>`;
  const isOpenSec = k => !!S.filters.q.trim() || S.openRows.has('big:' + k);
  const count = k => { const x = sec[k]; return x.subs.length + x.tasks.length; };
  const out = bigs().filter(b => sec[b.id]).map(b => { const all = S.projects.filter(x => x.parent_id === b.id && x.status !== 'Parked'), done = all.filter(x => x.status === 'Done').length, o = isOpenSec(b.id);
    const meta = [ownerOf(b) || 'No owner', all.length ? `${done}/${all.length} sub-projects done` : '', b.due ? 'Due ' + fmtDay(b.due) : ''].filter(Boolean);
    return `<div class="card bigcard${o ? '' : ' folded'}"><div class="card-head big-head"><button class="tog" data-toggle="big:${esc(b.id)}" aria-label="${o ? 'Fold' : 'Open'} ${esc(b.title)}">${chev(o)}</button><div class="main" data-open-project="${esc(b.id)}"><h2>${esc(b.title)}</h2><div class="meta">${meta.map(m => `<span>${esc(m)}</span>`).join('')}</div></div><span class="chip">${count(b.id)}</span></div>${o ? body(sec[b.id]) : ''}</div>`; });
  if (sec['']) { const o = isOpenSec(''); out.push(`<div class="card bigcard${o ? '' : ' folded'}"><div class="card-head big-head"><button class="tog" data-toggle="big:" aria-label="${o ? 'Fold' : 'Open'}">${chev(o)}</button><div class="main"><h2>Not in a big project yet</h2><div class="meta"><span>Open one and set "Part of big project" to file it</span></div></div><span class="chip">${count('')}</span></div>${o ? body(sec['']) : ''}</div>`); }
  return out.join('') || `<div class="card empty">${workPrefs().scope === 'mine' ? 'Nothing with your name on it here. Switch to Everyone to see the whole team.' : 'Nothing here.'}</div>`;
}
const bigOpts = (exceptId) => bigs().filter(b => b.id !== exceptId).map(b => [b.id, `${b.id} ${b.title.length > 60 ? b.title.slice(0, 58) + '…' : b.title}`]);
function workBoard(items) {
  const w = workPrefs();
  const cols = STATUSES.filter(s => !['Done', 'Parked'].includes(s) || !['open', 'hidden'].includes(w.show) || items.some(it => stageOf(it.r) === s));
  const card = it => { const r = it.r, a = attention(it), par = it.k === 'T' && r.project_id ? proj(r.project_id) : null;
    const subs = it.k === 'P' ? S.tasks.filter(t => t.project_id === r.id) : [];
    return `<div class="bcard" draggable="true" data-drag="${it.k}:${esc(r.id)}" data-open-${it.k === 'P' ? 'project' : 'task'}="${esc(r.id)}">
      <div class="bhead"><span class="tag ${it.k === 'P' ? 'proj' : 'task'}">${it.k === 'P' ? 'Project' : 'Task'}</span>${a ? `<span class="chip ${a === 'Due today' ? 'acc' : a === 'Awaiting approval' ? 'vio' : 'bad'}">${a}</span>` : ''}</div>
      <div class="title">${esc(r.title)}</div>
      <div class="meta"><span>${esc(ownerOf(r) || 'No owner')}</span>${r.due ? `<span>Due ${fmtDay(r.due)}</span>` : ''}${subs.length ? `<span>${subs.length} tasks</span>` : ''}${par ? `<span>in ${esc(par.id)}</span>` : ''}</div></div>`; };
  return `<p class="muted small" style="margin:0 0 8px">Columns are the status. On a computer, drag a card to move it. On a phone, open it and change Status.</p>
  <div class="board">${cols.map(c => { const its = items.filter(it => stageOf(it.r) === c).sort(workSort);
    return `<div class="bcol" data-drop="${esc(c)}"><div class="bcol-head"><span>${esc(c)}</span><span class="chip">${its.length}</span></div>${its.map(card).join('')}</div>`; }).join('')}</div>`;
}
function viewWork() {
  const w = workPrefs(), appr = myApprovals(), items = workItems();
  const routs = myRoutines().filter(r => r.kind === 'checkoff' && !['On track'].includes(routineState(r).status));
  return `<div class="toolbar">${segBtns2('mode', [['project', 'By project'], ['week', 'This week'], ['person', 'By person'], ['board', 'Board'], ['area', 'By area / store']])}</div>
  <div class="toolbar">${segBtns2('scope', [['mine', 'Mine'], ['all', 'Everyone']])}${segBtns2('show', [['open', 'Open'], ['done', 'Done'], ['all', 'All'], ['hidden', 'Hidden']])}</div>
  <div class="toolbar">${searchBox()}<button class="btn" data-act="new-project">New project</button><button class="btn pri" data-act="quick-add">Add task</button></div>
  ${S.notes?.length ? `<div class="card"><div class="card-head"><h2>For you</h2><span class="chip vio">${S.notes.length}</span><button class="btn sm ghost" data-notes-read>Mark all read</button></div>
    ${S.notes.map(n => `<div class="wrow" data-note="${n.id}" data-proj="${esc(n.project_id || '')}" data-task="${esc(n.task_id || '')}"><span class="tag proj">${esc(n.task_id || n.project_id || '')}</span><div class="main"><div class="title">${n.kind === 'mention' ? esc(pname(n.from_id)) + ': ' : ''}${esc(n.body)}</div><div class="meta"><span>${esc(proj(n.project_id)?.title || '')}</span><span>${fmtTs(n.created_at)}</span></div></div></div>`).join('')}</div>` : ''}
  ${appr.length ? `<div class="card"><div class="card-head"><h2>Waiting on your approval</h2><span class="chip vio">${appr.length}</span></div>${appr.map(p => workRow({ k: 'P', id: p.id, r: p })).join('')}</div>` : ''}
  ${storeTodayCard()}
  ${routs.length && w.scope === 'mine' ? `<div class="card"><div class="card-head"><h2>Your routines due</h2><span class="chip">${routs.length}</span></div>${routs.map(routineRow).join('')}</div>` : ''}
  ${w.mode === 'board' ? workBoard(items) : w.mode === 'project' ? workByProject(items) : workList(items)}`;
}
/* ---------- calendar (Hudi, Dec 9): due dates on a month grid; yours by default, switch to anyone, a store, or everyone ----------
   Marketing layer (Hudi, Dec 16): posts, stories, emails, events, spirit nights, promos and holidays on the same calendar.
   Show = tasks + marketing / marketing only / tasks only; Type filters marketing; Month or Week. Anyone can add marketing;
   the creator, owners or an admin edit. Marketing items follow Whose only when one person is picked (the plan is shared). */
const MKT_KINDS = ['Post', 'Story', 'Email', 'Event', 'Spirit night', 'Promo', 'Holiday', 'Other'];
const MKT_STATUSES = ['Idea', 'Drafting', 'Ready', 'Scheduled', 'Done', 'Canceled'];
const MKT_CHANNELS = ['Instagram', 'Facebook', 'TikTok', 'Email', 'Website', 'In store'];
const mktCls = k => 'k-' + String(k || 'Other').toLowerCase().replace(/\s+/g, '-');
const mkt = id => (S.mkt || []).find(m => String(m.id) === String(id));
const canEditMkt = m => isAdmin() || m.created_by === S.me.id || m.owner_id === S.me.id || (m.co_owner_ids || []).includes(S.me.id);
const eventForms = () => list('Event form').map(v => { const i = v.indexOf('|'); return { label: v.slice(0, i), url: v.slice(i + 1) }; });
function calPrefs() { return S.cal ||= { month: today().slice(0, 7), week: weekOf(today()), mode: 'month', show: 'all', mtype: '', who: 'me', store: '', routines: false, done: false }; }
function calItems() {
  const c = calPrefs(), me = S.me.id, out = [];
  const whoOk = (x, extra = []) => c.who === 'all' ? true : (owns(x, c.who === 'me' ? me : c.who) || extra.includes(c.who === 'me' ? me : c.who));
  const storeOk = st => !c.store || st === c.store;
  const storesOk = st => !c.store || !st || String(st).replace(/[{}]/g, '').split(',').map(x => x.trim()).some(x => x === c.store || /^all( shops)?$/i.test(x));
  if (c.show !== 'mkt') {
    for (const t of S.tasks) { if (!t.due || (!c.done && !openT(t)) || isHidden('task', t.id)) continue;
      if (whoOk(t) && storeOk(t.store)) out.push({ d: t.due, k: 'task', id: t.id, label: t.title, who: ownerOf(t), done: !openT(t) }); }
    for (const p of S.projects) { if (p.is_big || isHidden('project', p.id)) continue;
      const st = S.stages.filter(x => x.project_id === p.id);
      if (p.due && (c.done || openP(p)) && whoOk(p) && storesOk(p.stores)) out.push({ d: p.due, k: 'project', id: p.id, label: p.title + ' (deadline)', who: ownerOf(p), done: !openP(p) });
      for (const g of st) if (g.due && (c.done || g.status !== 'Done') && (c.who === 'all' || g.owner_id === (c.who === 'me' ? me : c.who) || whoOk(p)) && storesOk(p.stores))
        out.push({ d: g.due, k: 'project', id: p.id, label: `${p.title}: ${g.name}`, who: pname(g.owner_id) || ownerOf(p), done: g.status === 'Done' }); }
    if (c.routines) for (const r of S.routines) { if (!r.active || r.kind !== 'checkoff') continue; const n = routineState(r).next;
      if (n && whoOk(r) && storeOk(r.store)) out.push({ d: n, k: 'routine', id: r.id, label: r.name, who: ownerOf(r), done: false }); }
  }
  if (c.show !== 'tasks') for (const m of S.mkt || []) {
    const fin = ['Done', 'Canceled'].includes(m.status);
    if ((fin && !c.done && m.status === 'Canceled') || (c.mtype && m.kind !== c.mtype) || !storesOk(m.store)) continue;
    if (!['me', 'all'].includes(c.who) && !owns(m, c.who)) continue;
    const end = m.ends_on && m.ends_on > m.starts_on ? m.ends_on : m.starts_on;
    for (let d = m.starts_on, n = 0; d <= end && n < 93; d = addDays(d, 1), n++)
      out.push({ d, k: 'mkt', id: m.id, kind: m.kind, label: (m.at_time && d === m.starts_on ? m.at_time + ' ' : '') + m.title, who: ownerOf(m), done: fin, cont: d !== m.starts_on });
  }
  const rank = it => it.k === 'mkt' ? 0 : 1; // marketing first in each day
  return out.sort((a, b) => a.d.localeCompare(b.d) || rank(a) - rank(b) || a.k.localeCompare(b.k) || a.label.localeCompare(b.label));
}
function calChip(it, t) {
  if (it.k === 'mkt') { const m = mkt(it.id);
    return `<button type="button" class="cchip mkt ${mktCls(it.kind)}${it.done ? ' done' : ''}${m?.status === 'Canceled' ? ' cancel' : ''}" data-open-mkt="${esc(it.id)}" title="${esc(it.kind)}: ${esc(it.label)}${m?.store ? ' · ' + esc(m.store) : ''} · ${esc(m?.status || '')}${it.who ? ' · ' + esc(it.who) : ''}">${it.cont ? '↳ ' : ''}${esc(it.label)}</button>`; }
  const late = !it.done && it.d < t, attr = it.k === 'task' ? `data-open-task="${esc(it.id)}"` : it.k === 'project' ? `data-open-project="${esc(it.id)}"` : `data-open-routine="${esc(it.id)}"`;
  const showWho = calPrefs().who !== 'me' && it.who;
  return `<button type="button" class="cchip ${it.k}${it.done ? ' done' : ''}${late ? ' late' : ''}" ${attr} title="${esc(it.label)}${it.who ? ' · ' + esc(it.who) : ''}">${esc(it.label)}${showWho ? `<span class="cwho">${esc(it.who)}</span>` : ''}</button>`;
}
/* in-page menus instead of native selects (Hudi, Dec 14: the Whose list wouldn't open in her Chrome) */
function calPick(key, label, opts) {
  const cur = calPrefs()[key] ?? '', curLabel = (opts.find(([v]) => v === cur) || opts[0])[1];
  return `<div class="cal-sel"><span>${esc(label)}</span><div class="dd"><button type="button" class="dd-btn" data-dd="${key}" aria-haspopup="listbox" aria-expanded="false">${esc(curLabel)}<span class="dd-caret">▾</span></button>
    <div class="dd-menu" role="listbox" hidden>${opts.map(([v, l]) => `<button type="button" role="option" class="${v === cur ? 'on' : ''}" aria-selected="${v === cur}" data-dd-pick="${key}" data-val="${esc(v)}">${esc(l)}</button>`).join('')}</div></div></div>`;
}
function closeDDs(except) { document.querySelectorAll('.dd-menu:not([hidden])').forEach(m => { if (m !== except) { m.hidden = true; m.previousElementSibling?.setAttribute('aria-expanded', 'false'); } }); }
function viewCalendar() {
  const c = calPrefs(), t = today(), items = calItems(), wk = c.mode === 'week';
  const byDay = {}; items.forEach(it => (byDay[it.d] ||= []).push(it));
  let days = [], title, first;
  if (wk) { for (let i = 0; i < 7; i++) days.push(addDays(c.week, i)); first = c.week;
    const a = parseDay(days[0]), b = parseDay(days[6]);
    title = `${a.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${b.toLocaleDateString('en-US', a.getMonth() === b.getMonth() ? { day: 'numeric' } : { month: 'short', day: 'numeric' })}, ${b.getFullYear()}`; }
  else { first = c.month + '-01'; const start = addDays(first, -((parseDay(first).getDay() + 6) % 7));
    for (let d = start; days.length < 42; d = addDays(d, 1)) { days.push(d); if (days.length >= 35 && days.length % 7 === 0 && d.slice(0, 7) > c.month) break; }
    title = parseDay(first).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }); }
  const late = c.show === 'mkt' ? [] : items.filter(it => it.k !== 'mkt' && !it.done && it.d < t && it.d < first);
  const people = S.people.filter(p => p.active && p.id !== S.me.id);
  const whoOpts = [['me', 'Mine'], ['all', 'Everyone'], ...people.map(p => [p.id, p.name])];
  const stores = list('Store');
  const shown = days.filter(d => (wk || d.slice(0, 7) === c.month) && (wk || byDay[d]));
  const cap = wk ? 99 : 4, out = d => !wk && d.slice(0, 7) !== c.month;
  const mktOn = c.show !== 'tasks';
  return `<div class="toolbar cal-bar">
    <div class="seg"><button type="button" data-cal-nav="-1" aria-label="Previous ${wk ? 'week' : 'month'}">‹</button><button type="button" data-cal-nav="0">Today</button><button type="button" data-cal-nav="1" aria-label="Next ${wk ? 'week' : 'month'}">›</button></div>
    <h2 class="cal-title">${esc(title)}</h2>
    <div class="seg"><button type="button" data-cal-mode="month" class="${wk ? '' : 'on'}">Month</button><button type="button" data-cal-mode="week" class="${wk ? 'on' : ''}">Week</button></div>
    <button type="button" class="btn pri sm" data-act="new-mkt">+ Add marketing</button>
  </div>
  <div class="toolbar cal-bar">
    ${calPick('show', 'Show', [['all', 'Tasks + marketing'], ['mkt', 'Marketing only'], ['tasks', 'Tasks only']])}
    ${mktOn ? calPick('mtype', 'Type', [['', 'All types'], ...MKT_KINDS.map(k => [k, k])]) : ''}
    ${calPick('who', 'Whose', whoOpts)}
    ${calPick('store', 'Store', [['', 'All stores'], ...stores.map(s2 => [s2, s2])])}
    ${c.show !== 'mkt' ? `<label class="check"><input type="checkbox" data-cal="routines"${c.routines ? ' checked' : ''}> Routines</label>` : ''}
    <label class="check"><input type="checkbox" data-cal="done"${c.done ? ' checked' : ''}> Finished</label>
  </div>
  <div class="cal-key">${c.show !== 'mkt' ? `<span class="cchip task">Task</span><span class="cchip project">Project or stage</span>${c.routines ? '<span class="cchip routine">Routine</span>' : ''}<span class="cchip late">Overdue</span>` : ''}
    ${mktOn ? MKT_KINDS.filter(k => !c.mtype || k === c.mtype).map(k => `<span class="cchip mkt ${mktCls(k)}">${esc(k)}</span>`).join('') : ''}</div>
  ${mktOn && c.who === 'me' ? '<p class="small muted cal-note">Marketing shows the whole team\'s plan. Pick a person under Whose to see only theirs.</p>' : ''}
  ${late.length ? `<div class="card cal-late"><div class="card-head"><h2>Overdue from earlier ${wk ? 'weeks' : 'months'}</h2><span class="chip bad">${late.length}</span></div><div class="cal-list">${late.map(it => `<div class="cal-li"><span class="muted small">${fmtDay(it.d)}</span>${calChip(it, t)}</div>`).join('')}</div></div>` : ''}
  <div class="cal-grid${wk ? ' week' : ''}">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d, i) => `<div class="cal-dow${wk && days[i] === t ? ' today' : ''}">${d}${wk ? ' ' + parseDay(days[i]).getDate() : ''}</div>`).join('')}
    ${days.map(d => { const its = byDay[d] || [];
      return `<div class="cal-day${out(d) ? ' out' : ''}${d === t ? ' today' : ''}" data-add-day="${d}">${wk ? '' : `<div class="cal-num">${parseDay(d).getDate()}</div>`}${its.slice(0, cap).map(it => calChip(it, t)).join('')}${its.length > cap ? `<button type="button" class="cal-more" data-cal-day="${d}">+${its.length - cap} more</button>` : ''}<button type="button" class="cal-add" data-add-mkt="${d}" aria-label="Add marketing on ${fmtDay(d)}">+</button></div>`; }).join('')}
  </div>
  <div class="cal-agenda">${shown.length ? shown.map(d => `<div class="cal-aday${d === t ? ' today' : ''}"><div class="cal-ahead">${parseDay(d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}<button type="button" class="cal-add" data-add-mkt="${d}" aria-label="Add marketing on ${fmtDay(d)}">+</button></div>${(byDay[d] || []).map(it => calChip(it, t)).join('') || '<span class="tiny muted">Nothing yet</span>'}</div>`).join('') : `<div class="empty">Nothing ${wk ? 'this week' : 'this month'}.</div>`}</div>`;
}
function calDayModal(d) {
  const t = today(), its = calItems().filter(it => it.d === d);
  openModal(parseDay(d).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }), `<div class="cal-list">${its.map(it => calChip(it, t)).join('')}</div>`);
}
function calNav(n) {
  const c = calPrefs();
  if (c.mode === 'week') c.week = n ? addDays(c.week, 7 * n) : weekOf(today());
  else c.month = n ? addMonths(c.month + '-01', n).slice(0, 7) : today().slice(0, 7);
  // keep month and week in step so switching views lands near the same dates
  if (c.mode === 'week') c.month = addDays(c.week, 3).slice(0, 7); else c.week = weekOf(c.month === today().slice(0, 7) ? today() : c.month + '-01');
  render();
}

/* Marketing item form: add or edit. "Make a task" creates a normal task linked back with tasks.marketing_id. */
async function openMkt(id, prefill = {}) {
  const m = id ? mkt(id) : null; if (id && !m) return;
  const v = m || { kind: 'Post', status: 'Idea', owner_id: S.me.id, starts_on: today(), channels: [], co_owner_ids: [], ...prefill };
  const edit = !m || canEditMkt(m);
  const tasks = m ? S.tasks.filter(t => String(t.marketing_id) === String(m.id)) : [];
  const acts = m ? await q(sb.from('activity').select('*').eq('entity_type', 'marketing').eq('entity_id', String(m.id)).order('at', { ascending: false }).limit(20)).catch(() => []) : [];
  const isEvent = ['Event', 'Spirit night'].includes(v.kind);
  const projOpts = S.projects.filter(p => openP(p) || p.id === v.project_id).map(p => [p.id, `${p.id} ${p.title.slice(0, 50)}`]);
  const html = `
    ${!edit ? `<div class="notice info">Only ${esc(ownerOf(m) || 'the owner')}, whoever added it, or an admin can change this.</div>` : ''}
    ${F.text('title', 'What is it', v.title, 'required autocomplete="off" placeholder="e.g. Lakewood Elementary spirit night"')}
    <div class="fields three">${F.select('kind', 'Type', MKT_KINDS, v.kind, false)}${F.select('status', 'Status', MKT_STATUSES, v.status, false)}${F.people('owner_id', 'Owner', v.owner_id)}</div>
    <div class="fields three">${F.date('starts_on', 'Date', v.starts_on)}${F.date('ends_on', 'Ends (multi-day, optional)', v.ends_on)}${F.text('at_time', 'Time (optional)', v.at_time, 'placeholder="e.g. 3-7 PM"')}</div>
    <div class="fields two">${F.select('store', 'Store', list('Store'), v.store)}${F.select('project_id', 'Part of project (optional)', projOpts, v.project_id)}</div>
    <div class="field"><label>Where it goes</label><div class="also">${MKT_CHANNELS.map(ch => `<label class="check"><input type="checkbox" name="channels" value="${esc(ch)}" ${(v.channels || []).includes(ch) ? 'checked' : ''}> ${esc(ch)}</label>`).join('')}</div></div>
    ${F.also(v.co_owner_ids)}
    ${F.area('notes', 'Caption / notes', v.notes)}
    ${F.text('link', 'Link (Canva, Drive, post)', v.link, 'type="url" placeholder="https://"')}
    ${v.link ? `<p class="small"><a href="${esc(v.link)}" target="_blank" rel="noopener">Open link ↗</a></p>` : ''}
    <div class="section" data-mkt-forms ${isEvent ? '' : 'hidden'}><span class="eyebrow">Event forms</span>
      ${eventForms().map(f => `<div class="cl"><a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.label)} ↗</a><button type="button" class="btn sm ghost" data-copy="${esc(f.url)}">Copy link</button></div>`).join('') || '<div class="empty">No form links saved.</div>'}</div>
    ${m ? `<div class="section"><span class="eyebrow">Tasks for this</span>
      ${tasks.map(t => `<div class="cl${t.status === 'Done' ? ' done' : ''}"><a href="#" data-open-task="${esc(t.id)}">${esc(t.id)} ${esc(t.title)}</a><span class="tiny muted">${esc(ownerOf(t) || 'No owner')}${t.due ? ' · due ' + fmtDay(t.due) : ''} · ${esc(t.status)}</span></div>`).join('') || '<div class="empty">No tasks yet.</div>'}
      <div class="btnrow"><button type="button" class="btn sm" data-mkt-task="${esc(m.id)}">Make a task</button></div></div>
      <div class="section"><span class="eyebrow">History</span>${activityList(acts)}</div>
      ${isAdmin() || m.created_by === S.me.id ? `<div class="btnrow"><button type="button" class="btn sm ghost danger" data-mkt-del="${esc(m.id)}">Delete</button></div>` : ''}` : ''}`;
  openModal(m ? `<span class="chip mk ${mktCls(m.kind)}">${esc(m.kind)}</span> ${esc(m.title)}` : 'Add to the marketing calendar', html, edit ? async (fd, form) => {
    const row = { title: fd.get('title').trim(), kind: fd.get('kind'), status: fd.get('status'), owner_id: nz(fd.get('owner_id')), co_owner_ids: coOf(fd),
      starts_on: fd.get('starts_on'), ends_on: nz(fd.get('ends_on')), at_time: nz(fd.get('at_time')), store: nz(fd.get('store')), project_id: nz(fd.get('project_id')),
      channels: fd.getAll('channels'), notes: nz(fd.get('notes')), link: nz(fd.get('link')), updated_via: 'app' };
    const again = msg => { toast(msg); $('button[type=submit]', form).disabled = false; return true; };
    if (!row.title || !row.starts_on) return again('Add a title and a date');
    if (row.ends_on && row.ends_on < row.starts_on) return again('The end date is before the start date');
    if (row.ends_on === row.starts_on) row.ends_on = null;
    if (m) await q(sb.from('marketing_items').update(row).eq('id', m.id));
    else await q(sb.from('marketing_items').insert({ ...row, created_by: S.me.id }));
    toast(m ? 'Saved' : 'Added to the calendar');
  } : null, { submitLabel: m ? 'Save' : 'Add', onOpen: form => {
    form.kind?.addEventListener('change', () => { $('[data-mkt-forms]', form).hidden = !['Event', 'Spirit night'].includes(form.kind.value); });
  } });
}
function mktTask(id) {
  const m = mkt(id); if (!m) return;
  const lead = ['Event', 'Spirit night'].includes(m.kind) ? 3 : 2, due = addDays(m.starts_on, -lead);
  const pj = m.project_id || (['Event', 'Spirit night'].includes(m.kind) ? 'T-031' : 'T-030');
  quickAdd({ title: `${m.kind === 'Spirit night' ? 'Flyer + reminder' : m.kind === 'Email' ? 'Write email' : ['Post', 'Story'].includes(m.kind) ? 'Make post' : 'Prep'}: ${m.title}`,
    owner_id: m.owner_id, co_owner_ids: m.co_owner_ids, store: m.store, due: due < today() ? today() : due, project_id: proj(pj) ? pj : null,
    type: list('Micro type').includes('Marketing') ? 'Marketing' : null, notes: m.notes || '', source: `Marketing calendar: ${m.kind} on ${fmtDay(m.starts_on)}`, _mkt: m.id });
}
async function delMkt(id) {
  const m = mkt(id); if (!m || !confirm(`Delete "${m.title}" from the marketing calendar? Its tasks stay.`)) return;
  try { await q(sb.from('marketing_items').delete().eq('id', id)); closeModal(); toast('Deleted'); refresh(); } catch (e) { toast(e.message); }
}
const segBtns2 = (key, opts) => `<div class="seg" data-wseg="${key}">${opts.map(([v, l]) => `<button type="button" data-val="${v}" class="${workPrefs()[key] === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
async function moveStage(spec, stage) {
  const [k, id] = [spec[0], spec.slice(2)], table = k === 'P' ? 'projects' : 'tasks';
  const row = (k === 'P' ? S.projects : S.tasks).find(x => x.id === id); if (!row || stageOf(row) === stage) return;
  if (k === 'P' && stage === 'Done' && !isAdmin()) stage = 'In review'; // an admin confirms Done
  row.status = stage; render();
  try { await q(sb.from(table).update({ status: stage, change_note: `Moved to ${stage} on the board`, updated_via: 'app' }).eq('id', id)); toast(`${id} moved to ${stage}`); refresh(); }
  catch (e) { toast(e.message); refresh(); }
}

function searchBox() { return `<input type="search" id="q" placeholder="Search" value="${esc(S.filters.q)}">`; }
const matchQ = (...fields) => { const qq = S.filters.q.trim().toLowerCase(); return !qq || fields.some(f => String(f ?? '').toLowerCase().includes(qq)); };
const segBtns = (key, opts) => `<div class="seg" data-seg="${key}">${opts.map(([v, l]) => `<button type="button" data-val="${v}" class="${S.filters[key] === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;

function viewRoutines() {
  const f = S.filters.routines;
  let rows = S.routines.filter(r => r.active).filter(r => f === 'hidden' ? isHidden('routine', r.id) : !isHidden('routine', r.id)).filter(r => f === 'hidden' ? true : f === 'mine' ? owns(r, S.me.id) : f === 'due' ? r.kind === 'checkoff' && !['On track', 'Responsibility'].includes(routineState(r).status) : f === 'resp' ? r.kind === 'responsibility' : true);
  rows = rows.filter(r => matchQ(r.name, r.area, ownerOf(r)));
  const groups = {}; rows.forEach(r => (groups[`${r.area} · ${r.cadence}`] ||= []).push(r));
  return `<div class="toolbar">${segBtns('routines', [['mine', 'Mine'], ['due', 'Due / missed'], ['resp', 'Responsibilities'], ['all', 'All'], ['hidden', 'Hidden']])}${searchBox()}
    ${isAdmin() ? '<button class="btn" data-act="new-routine">Add routine</button>' : ''}</div>
    ${hasStoreCal() ? '<p class="muted small" style="margin:0 0 10px">Routines are your own repeating jobs. Store cleaning, maintenance and employee duties live on the <a href="#" data-view="stores">Store calendar</a>.</p>' : ''}
    ${Object.keys(groups).length ? Object.entries(groups).map(([g, rs]) => `<div class="card"><div class="card-head"><h2>${esc(g)}</h2><span class="chip">${rs.length}</span></div>${rs.map(routineRow).join('')}</div>`).join('') : `<div class="card empty">${f === 'mine' ? 'No routines assigned to you yet. An admin assigns owners.' : 'Nothing here.'}</div>`}`;
}

/* ---------- Documents: search by title and keyword (Hudi, Dec 22) ---------- */
// The text of each document is kept in the app, so managers can read it here without access to the Drive file.
const DOC_SKIP = new Set('a an and are at can do does for from how i in is it me my of on or our should the to we what when where who with'.split(' '));
const docWords = () => { const all = S.filters.q.toLowerCase().replace(/[’']/g, "'").split(/[^a-z0-9'%$]+/).map(x => x.replace(/'s$|^'+|'+$/g, '')).filter(Boolean), w = all.filter(x => !DOC_SKIP.has(x));
  return [...new Set((w.length ? w : all).map(x => x.length > 4 ? x.replace(/(ies|es|s)$/, '') : x.length > 3 ? x.replace(/s$/, '') : x))]; };
// A word matches from its start, so "eat" doesn't find "great".
const wordRe = (w, f = 'i') => new RegExp('(?<![a-z0-9])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "[a-z0-9']*", f);
const plainDoc = b => String(b || '').replace(/^\|[\s:|-]+\|$/gm, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^#+\s*|^\s*[-*•]\s+|\*\*|(?<!\S)\*(?=\S)|(?<=\S)\*(?!\S)/gm, '').replace(/^\||\|$/gm, '').replace(/\s*\|\s*/g, ' · ').replace(/\s+/g, ' ').trim();
// The preview line: the stretch of text that holds the most of the searched words.
function docSnip(text, words) {
  const at = words.flatMap(w => [...text.matchAll(wordRe(w, 'gi'))].map(m => ({ w, i: m.index }))).sort((a, b) => a.i - b.i); if (!at.length) return '';
  let best = at[0].i, top = 0;
  for (const s of at) { const near = at.filter(x => x.i >= s.i && x.i < s.i + 110), n = new Set(near.map(x => x.w)).size;
    const tight = near.find(x => x.w !== s.w), v = n * 100 - (n > 1 && tight ? Math.min(99, tight.i - s.i) : 0); if (v > top) { top = v; best = s.i; } }
  const from = best > 40 ? text.indexOf(' ', best - 40) + 1 : 0, end = best + 130;
  return (from ? '…' : '') + text.slice(from, end) + (text.length > end ? '…' : '');
}
const docName = d => d.title.replace(/^SOP:\s*/i, '');
function markWords(text, words) {
  if (!words.length) return esc(text);
  const re = new RegExp(words.map(w => wordRe(w).source).join('|'), 'gi'); let out = '', at = 0;
  for (const m of text.matchAll(re)) { out += esc(text.slice(at, m.index)) + '<mark>' + esc(m[0]) + '</mark>'; at = m.index + m[0].length; }
  return out + esc(text.slice(at));
}
function docHits() {
  const words = docWords(), docs = S.docs || [];
  if (!words.length) return { words, hits: docs.map(d => ({ d })), partial: false };
  const scored = docs.map(d => { const text = plainDoc(d.body); let score = 0, n = 0;
    for (const w of words) { const re = wordRe(w), t = re.test(d.title), k = re.test((d.keywords || '') + ' ' + (d.category || '')), i = text.search(re);
      if (t || k || i >= 0) n++; score += (t ? 10 : 0) + (k ? 4 : 0) + (i >= 0 ? 1 : 0); }
    return { d, n, score, snip: docSnip(text, words) }; })
    .filter(x => x.n).sort((a, b) => b.n - a.n || b.score - a.score || a.d.title.localeCompare(b.d.title));
  const full = scored.filter(x => x.n === words.length);
  return { words, hits: full.length ? full : scored, partial: !full.length && scored.length > 0 };
}
function viewDocs() {
  const { words, hits, partial } = docHits(), searching = words.length > 0;
  const row = ({ d, snip }) => `<div class="row" data-open-doc="${d.id}" tabindex="0" role="button"><div class="main"><div class="title">${markWords(docName(d), words)}</div>
    ${snip ? `<div class="small muted doc-snip">${markWords(snip, words)}</div>` : ''}
    <div class="meta">${searching && d.category ? `<span>${esc(d.category)}</span>` : ''}${isAdmin() && !d.everyone ? '<span class="chip warn">Admins only</span>' : ''}${isAdmin() && !d.body ? '<span class="chip">Title search only</span>' : ''}</div></div></div>`;
  const groups = {}; if (!searching) hits.forEach(h => (groups[h.d.category || 'Other'] ||= []).push(h));
  return `<div class="toolbar"><input type="search" id="q" placeholder="Search by title or keyword" aria-label="Search documents" value="${esc(S.filters.q)}">${isAdmin() ? '<button class="btn" data-act="new-doc">Add document</button>' : ''}</div>
    ${searching ? `${partial ? '<p class="muted small">Nothing has all of those words. These have some of them.</p>' : ''}<div class="card">${hits.length ? hits.map(row).join('') : `<div class="empty">No document matches "${esc(S.filters.q.trim())}". Try one word, like "delivery" or "meal".</div>`}</div>`
      : Object.keys(groups).length ? Object.keys(groups).sort().map(g => `<div class="card"><div class="card-head"><h2>${esc(g)}</h2><span class="chip">${groups[g].length}</span></div>${groups[g].map(row).join('')}</div>`).join('') : '<div class="card empty">No documents yet.</div>'}`;
}
// Small markdown reader: headings, lists, tables, bold, links. Everything is escaped first.
function docHtml(src) {
  const inl = s => esc(s).replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])\*([^\s*][^*]*?)\*(?=$|[\s).,;:!?])/g, '$1<i>$2</i>');
  const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => inl(c.trim()));
  const L = String(src || '').replace(/\r/g, '').split('\n'), out = []; let i = 0;
  while (i < L.length) { const l = L[i]; let m;
    if (!l.trim()) { i++; continue; }
    if ((m = l.match(/^(#{1,4})\s+(.*)/))) { out.push(`<h3>${inl(m[2])}</h3>`); i++; continue; }
    if (/^\s*\|/.test(l)) { const rows = []; while (i < L.length && /^\s*\|/.test(L[i])) rows.push(L[i++]);
      const body = rows.slice(1).filter(r => !/^[\s|:-]+$/.test(r));
      out.push(`<div class="doc-table"><table><thead><tr>${cells(rows[0]).map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${body.map(r => `<tr>${cells(r).map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`); continue; }
    const li = /^\s*(?:[-*•]|\d+[.)])\s+/;
    if (li.test(l)) { const tag = /^\s*\d/.test(l) ? 'ol' : 'ul', it = []; while (i < L.length && li.test(L[i]) && /^\s*\d/.test(L[i]) === (tag === 'ol')) { const x = L[i++], num = x.match(/^\s*(\d+)/); it.push(`<li${num ? ` value="${num[1]}"` : ''}${/^(\s{2,}|\t)/.test(x) ? ' class="sub"' : ''}>${inl(x.replace(li, ''))}</li>`); }
      out.push(`<${tag}>${it.join('')}</${tag}>`); continue; }
    const p = [l]; i++; while (i < L.length && L[i].trim() && !li.test(L[i]) && !/^\s*[|#]/.test(L[i])) p.push(L[i++]);
    out.push(`<p>${p.map(inl).join('<br>')}</p>`); }
  return out.join('');
}
function openDoc(id) {
  const d = (S.docs || []).find(x => x.id === id); if (!d) return;
  const words = S.view === 'docs' ? docWords() : [];
  // Managers only get the Drive link when there is no text to read here: the Drive files are shared with leadership only.
  const link = d.url && (isAdmin() || !d.body) ? `<a class="btn sm" href="${esc(d.url)}" target="_blank" rel="noopener">Open the original</a>` : '';
  openModal(esc(docName(d)), `<div class="doc-body">${d.body ? docHtml(d.body) : '<p class="muted">The text of this document isn\'t in the app yet.</p>'}</div>
    ${isAdmin() && d.body_updated ? `<p class="tiny muted">${d.source_modified ? `Matches the Google Doc as of ${fmtDay(d.body_updated)}. Edits there show up here within about 5 minutes.` : `Text last updated here ${fmtDay(d.body_updated)}.`}</p>` : ''}
    ${link || isAdmin() ? `<div class="btnrow">${link}${isAdmin() ? '<button type="button" class="btn sm" data-doc-edit>Edit</button>' : ''}</div>` : ''}`, null, { onOpen: form => {
      const e = $('[data-doc-edit]', form); if (e) e.onclick = () => editDoc(id);
      if (!words.length) return;
      const re = new RegExp(words.map(w => wordRe(w).source).join('|'), 'i'), tw = document.createTreeWalker($('.doc-body', form), NodeFilter.SHOW_TEXT), nodes = [];
      while (tw.nextNode()) if (re.test(tw.currentNode.nodeValue)) nodes.push(tw.currentNode);
      nodes.forEach(n => { const s = document.createElement('span'); s.innerHTML = markWords(n.nodeValue, words); n.replaceWith(s); });
    } });
}
function editDoc(id) {
  if (!isAdmin()) return;
  const d = (S.docs || []).find(x => x.id === id) || { title: '', category: '', keywords: '', body: '', url: '', everyone: true };
  const cats = [...new Set((S.docs || []).map(x => x.category).filter(Boolean))].sort();
  openModal(id ? 'Edit document' : 'Add document', `${F.text('title', 'Title', d.title, 'required')}
    ${F.text('category', 'Section', d.category || '', 'list="docCats" placeholder="Like Catering &amp; marketing"')}<datalist id="docCats">${cats.map(c => `<option value="${esc(c)}">`).join('')}</datalist>
    ${F.text('keywords', 'Other words people might search for', d.keywords || '', 'placeholder="driver, drop off, mileage"')}
    ${F.text('url', 'Link to the original (optional)', d.url || '', 'type="url" placeholder="https://"')}
    ${d.source_modified ? F.area('body', 'Text (comes from the Google Doc; make changes there)', d.body || '', 'rows="8" readonly') : F.area('body', 'Text (paste it here, or link a Google Doc and it fills in by itself)', d.body || '', 'rows="12"')}
    ${F.check('everyone', 'Managers can find this (off = admins only)', d.everyone)}
    ${id ? '<div class="btnrow"><button type="button" class="btn sm ghost danger" data-doc-del>Remove from Documents</button></div>' : ''}`, async fd => {
    const body = nz((fd.get('body') || '').replace(/\r/g, '').trim()), url = nz((fd.get('url') || '').trim());
    if (!fd.get('title').trim()) throw new Error('Add a title');
    if (url && !/^https?:\/\//i.test(url)) throw new Error('The link should start with https://');
    const row = { title: fd.get('title').trim(), category: nz((fd.get('category') || '').trim()), keywords: nz((fd.get('keywords') || '').trim()), url, body, everyone: !!fd.get('everyone'), updated_at: new Date().toISOString() };
    if (body !== nz((d.body || '').trim())) row.body_updated = body ? today() : null;
    if (id) await q(sb.from('documents').update(row).eq('id', id)); else await q(sb.from('documents').insert(row));
    toast('Saved');
  }, { onOpen: form => { const b = $('[data-doc-del]', form); if (b) b.onclick = async () => {
    if (!confirm(`Remove "${docName(d)}" from Documents? The original file stays where it is.`)) return;
    try { await q(sb.from('documents').delete().eq('id', id)); closeModal(); toast('Removed'); refresh(); } catch (e) { toast(e.message); } }; } });
}

function viewReview() {
  const t = today(), wk = addDays(t, -7);
  const P = S.projects, T = S.tasks;
  // Every number opens the list behind it (audit Dec 21: "17 need triage" with no way to see which).
  S.revLists = [];
  const stat = (items, l, alert, row) => { const v = items.length, i = S.revLists.push({ l, items, row }) - 1;
    return `<button type="button" class="stat ${alert && v ? 'alert' : ''}" data-rev="${i}"${v ? '' : ' disabled'}><div class="v">${v}</div><div class="l">${l}</div></button>`; };
  const rStates = S.routines.filter(r => r.active).map(r => ({ r, s: routineState(r) }));
  const flagged = P.filter(p => openP(p) && projectFlag(p) || projectFlag(p) === 'DONE: ADD DATE')
    .sort((a, b) => (a.priority || 'P9').localeCompare(b.priority || 'P9') || a.id.localeCompare(b.id));
  const microOpen = T.filter(openT).sort((a, b) => (weekOf(b.added)).localeCompare(weekOf(a.added)) || a.id.localeCompare(b.id));
  const owners = S.people.filter(p => p.active);
  const pr = projectRow, tr = taskRow, rr = routineRow, rs = f => rStates.filter(f).map(x => x.r);
  return `
  <div class="card"><div class="card-head"><h2>Projects</h2><span class="muted small">Tap a number to see the list</span></div><div class="stats">
    ${stat(P.filter(openP), 'Open', 0, pr)}${stat(P.filter(p => openP(p) && projectFlag(p) === 'TRIAGE'), 'Need triage', 1, pr)}
    ${stat(P.filter(p => openP(p) && p.due && p.due < t), 'Overdue', 1, pr)}${stat(P.filter(p => p.status === 'Waiting on'), 'Waiting on someone', 1, pr)}
    ${stat(P.filter(p => p.status === 'Waiting on' && waitingOf(p) === 'Grant'), 'Waiting on Grant', 0, pr)}${stat(P.filter(p => p.approval_status === 'pending'), 'Awaiting approval', 0, pr)}
    ${stat(P.filter(p => projectFlag(p) === 'DUE MOVED'), 'Due dates moved', 0, pr)}${stat(P.filter(p => projectFlag(p) === 'DONE: ADD DATE'), 'Done, no date', 1, pr)}
    ${stat(P.filter(p => p.status === 'Done' && p.closed_on && p.closed_on >= wk), 'Done last 7 days', 0, pr)}</div></div>
  <div class="card"><div class="card-head"><h2>Tasks and routines</h2></div><div class="stats">
    ${stat(T.filter(openT), 'Tasks open', 0, tr)}${stat(T.filter(x => openT(x) && x.due && x.due < t), 'Tasks overdue', 1, tr)}
    ${stat(T.filter(x => x.status === 'Waiting on'), 'Tasks waiting', 1, tr)}${stat(T.filter(x => openT(x) && !x.owner_id && !x.owner_label), 'Tasks need owner', 1, tr)}
    ${stat(T.filter(x => x.status === 'Done' && x.closed_on && x.closed_on >= wk), 'Tasks done last 7 days', 0, tr)}
    ${stat(rs(x => x.s.status.startsWith('MISSED')), 'Routines missed', 1, rr)}${stat(rs(x => x.s.status.startsWith('CONFIRM')), 'Routines to confirm', 0, rr)}
    ${stat(S.routines.filter(r => r.active && !r.owner_id && !r.owner_label), 'Routines, no owner', 0, rr)}</div></div>
  <div class="card"><div class="card-head"><h2>Load by owner</h2><span class="muted small">Max 3 P1 each</span></div>
    <table class="load"><thead><tr><th>Owner</th><th class="n">Projects</th><th class="n">P1</th><th class="n">Overdue</th><th class="n">Waiting</th><th class="n">Tasks</th><th>Check</th></tr></thead><tbody>
    ${owners.map(o => { const mine = P.filter(p => owns(p, o.id) && openP(p)); const p1 = mine.filter(p => p.priority === 'P1').length;
      return `<tr><td>${esc(o.name)}${o.is_group ? ' <span class="tiny muted">group</span>' : ''}</td><td class="n">${mine.length}</td><td class="n">${p1}</td><td class="n">${mine.filter(p => p.due && p.due < t).length}</td><td class="n">${P.filter(p => owns(p, o.id) && p.status === 'Waiting on').length}</td><td class="n">${T.filter(x => x.owner_id === o.id && openT(x)).length}</td><td>${p1 > 3 ? '<span class="chip bad">Over limit</span>' : '<span class="chip ok">OK</span>'}</td></tr>`; }).join('')}
    </tbody></table></div>
  <div class="grid2">
    <div class="card"><div class="card-head"><h2>Needs attention</h2><span class="chip">${flagged.length}</span></div>
      <p class="muted small" style="margin:0 0 6px">P1 first. For each: done, new date, or the help needed.</p>${listOr(flagged, projectRow, 'Nothing flagged.')}</div>
    <div class="card"><div class="card-head"><h2>Open tasks</h2><span class="chip">${microOpen.length}</span></div>
      <p class="muted small" style="margin:0 0 6px">Newest week first.</p>${listOr(microOpen, taskRow, 'No open tasks.')}</div>
  </div>`;
}

function viewInbox() {
  return `<p class="muted small" style="margin:0 0 12px">Suggestions from the Google Sheet's Inbox tab, Instinct, or the team. Turn each into a task or project, or dismiss it.</p>
  <div class="card">${listOr(S.inbox, i => `<div class="row" style="cursor:default"><div class="main"><div class="title">${esc(i.text)}</div>
    <div class="meta"><span class="chip">${esc(i.source)}</span>${i.mentioned_by ? `<span>From ${esc(i.mentioned_by)}</span>` : ''}${i.where_from ? `<span>${esc(i.where_from)}</span>` : ''}${i.when_text ? `<span>${esc(i.when_text)}</span>` : ''}${i.suggested_owner ? `<span>Owner? ${esc(i.suggested_owner)}</span>` : ''}${i.suggested_store ? `<span>${esc(i.suggested_store)}</span>` : ''}</div>
    <div class="btnrow" style="margin-top:6px"><button class="btn sm pri" data-inbox-task="${i.id}">Make task</button><button class="btn sm" data-inbox-project="${i.id}">Make project</button><button class="btn sm ghost danger" data-inbox-dismiss="${i.id}">Dismiss</button></div></div></div>`, 'Inbox is empty.')}</div>`;
}

/* ---------- task: quick add / edit ---------- */
function ownerByName(n) { if (!n) return null; const l = n.toLowerCase(); return S.people.find(p => p.name.toLowerCase() === l)?.id || null; }
function quickAdd(prefill = {}) {
  openModal('Add task', `
    ${F.text('title', 'What needs to get done', prefill.title || '', 'required autocomplete="off"')}
    <div class="fields three">${F.people('owner_id', 'Owner', prefill.owner_id ?? (isAdmin() ? null : S.me.id))}${F.select('store', 'Store', list('Store'), prefill.store)}${F.date('due', 'Due', prefill.due)}</div>
    ${F.also(prefill.co_owner_ids)}
    <div class="fields three">${F.select('priority', 'Priority', list('Micro priority'), prefill.priority || 'Normal', false)}${F.select('type', 'Type', list('Micro type'), prefill.type)}
      ${F.select('project_id', 'Part of project', S.projects.filter(openP).map(p => [p.id, `${p.id} ${p.title.slice(0, 50)}`]), prefill.project_id)}</div>
    ${F.area('notes', 'Notes', prefill.notes || '')}${F.text('source', 'Where it came from', prefill.source || '')}`, async fd => {
    const row = { title: fd.get('title').trim(), owner_id: nz(fd.get('owner_id')), co_owner_ids: coOf(fd), store: nz(fd.get('store')), due: nz(fd.get('due')), priority: fd.get('priority'),
      type: nz(fd.get('type')), project_id: nz(fd.get('project_id')), notes: nz(fd.get('notes')), source: nz(fd.get('source')),
      scope: ['All shops', null].includes(nz(fd.get('store'))) ? 'Company-wide' : 'Store' };
    if (prefill._mkt) row.marketing_id = prefill._mkt;
    const [t] = await q(sb.from('tasks').insert(row).select());
    if (prefill._inbox) await q(sb.from('inbox').update({ status: 'accepted', result_id: t.id, decided_by: S.me.id, decided_at: new Date().toISOString() }).eq('id', prefill._inbox));
    toast(`Added ${t.id}`);
  }, { submitLabel: 'Add task', focus: true });
}

const projSteps = pid => S.stages.filter(s => s.project_id === pid).sort((a, b) => a.ord - b.ord);
const stepOpts = (pid, val) => opt('', 'No step', val) + projSteps(pid).map(s => opt(s.id, `${s.ord}. ${s.name}${s.owner_id ? ' (' + pname(s.owner_id) + ')' : ''}`, val)).join('');
const stepFor = (pid, sid) => sid && projSteps(pid).some(s => s.id === sid) ? sid : null;
async function openTask(id) {
  const t = S.tasks.find(x => x.id === id); if (!t) return;
  const [checklist, files, acts] = await Promise.all([
    q(sb.from('checklist_items').select('*').eq('task_id', id).order('ord')),
    q(sb.from('attachments').select('*').eq('task_id', id).is('removed_at', null).order('created_at')),
    q(sb.from('activity').select('*').eq('entity_id', id).order('at', { ascending: false }).limit(30)),
  ]);
  const flag = taskFlag(t);
  openModal(`<span class="muted small">${esc(t.id)}</span> ${esc(t.title)}`, `
    <div class="meta" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px">${prio(t.priority)} ${statusChip(t.status)} ${flagChip(flag)}</div>
    ${t.marketing_id && mkt(t.marketing_id) ? `<div class="notice info">For the marketing calendar: <a href="#" data-open-mkt="${esc(t.marketing_id)}">${esc(mkt(t.marketing_id).kind)} · ${esc(mkt(t.marketing_id).title)} (${fmtDay(mkt(t.marketing_id).starts_on)})</a></div>` : ''}
    ${t.project_id && proj(t.project_id) ? `<div class="notice info">Part of <a href="#" data-open-project="${esc(t.project_id)}">${esc(t.project_id)} ${esc(proj(t.project_id).title)}</a></div>` : ''}
    ${F.text('title', 'Task', t.title, 'required')}
    <div class="fields three">${F.people('owner_id', 'Owner', t.owner_id)}${F.select('status', 'Status', TASK_STATUSES, t.status, false)}${F.date('due', 'Due', t.due)}</div>
    ${F.also(t.co_owner_ids)}
    ${!t.owner_id && t.owner_label ? `<p class="small muted">Owner on the sheet: <b>${esc(t.owner_label)}</b>. Pick the owner (and anyone who shares it) above to replace it.</p>` : ''}
    <div class="fields three">${F.select('priority', 'Priority', list('Micro priority'), t.priority, false)}${F.select('store', 'Store', list('Store'), t.store)}${F.select('type', 'Type', list('Micro type'), t.type)}</div>
    <div class="fields two">${F.select('project_id', 'Part of project', S.projects.map(p => [p.id, `${p.id} ${p.title.slice(0, 60)}`]), t.project_id)}<div class="field" data-step-field><label>Step</label><select name="stage_id">${stepOpts(t.project_id, t.stage_id)}</select></div></div>
    ${F.area('notes', 'Next step / notes', t.notes)}${F.area('user_notes', 'Notes (add yours here)', t.user_notes)}
    ${F.text('change_note', 'Why are you changing this? (optional, goes in the history)', '')}
    <details class="more"${t.blocked_by || t.waiting_on_id || t.waiting_on_label || t.progress || t.closed_on ? ' open' : ''}><summary>Blocked, waiting on, progress${isAdmin() ? ', closed date' : ''}</summary>
    ${F.text('blocked_by', 'Blocked by / needs', t.blocked_by)}
    <div class="fields two">${F.people('waiting_on_id', 'Waiting on (who)', t.waiting_on_id)}${F.select('progress', 'Progress', PROGRESS, t.progress)}</div>
    ${!t.waiting_on_id && t.waiting_on_label ? `<p class="small muted">Waiting on, from the sheet: <b>${esc(t.waiting_on_label)}</b>.</p>` : ''}
    ${isAdmin() ? F.date('closed_on', 'Closed on (admin confirms)', t.closed_on) : (t.closed_on ? `<p class="small muted">Closed on ${fmtDay(t.closed_on)}</p>` : '')}</details>
    ${checklistBlock(checklist, { task_id: id })}
    ${filesBlock(files, { task_id: id })}
    <div class="section"><span class="eyebrow">Source</span><div class="small">${esc(t.source || '—')}</div></div>
    <div class="section"><span class="eyebrow">History</span>${activityList(acts)}</div>
    <div class="btnrow"><button type="button" class="btn sm ghost" data-hide="task:${esc(id)}">${isHidden('task', id) ? 'Unhide' : 'Hide from my screens'}</button>${isAdmin() || t.created_by === S.me.id ? `<button type="button" class="btn sm ghost danger" data-del-task="${esc(id)}">Delete task</button>` : ''}</div>`,
  async fd => {
    const due = nz(fd.get('due'));
    const upd = { title: fd.get('title').trim(), owner_id: nz(fd.get('owner_id')), co_owner_ids: coOf(fd), status: fd.get('status'), due, priority: fd.get('priority'),
      store: nz(fd.get('store')), type: nz(fd.get('type')), project_id: nz(fd.get('project_id')), stage_id: stepFor(nz(fd.get('project_id')), nz(fd.get('stage_id'))), notes: nz(fd.get('notes')), blocked_by: nz(fd.get('blocked_by')),
      user_notes: nz(fd.get('user_notes')), progress: nz(fd.get('progress')), ...waitingUpd(fd, t),
      change_note: nz(fd.get('change_note')), updated_via: 'app' };
    if (isAdmin()) upd.closed_on = nz(fd.get('closed_on'));
    if (t.due && due !== t.due && !upd.change_note) { toast('You moved the due date. Add a reason in "Why are you changing this?"'); return true; }
    await q(sb.from('tasks').update(upd).eq('id', id));
    toast('Saved');
  }, { onOpen: form => {
    // The Step list follows the project picked; it hides when that project has no steps.
    const sync = () => { const pid = form.project_id.value, sel = form.stage_id; sel.innerHTML = stepOpts(pid, sel.value); $('[data-step-field]', form).hidden = !S.stages.some(s => s.project_id === pid); };
    form.project_id.addEventListener('change', sync); sync();
  } });
  wireDetail(t.id, 'task');
}

/* ---------- checklist / files / activity blocks ---------- */
function checklistBlock(items, ref) {
  return `<div class="section"><span class="eyebrow">To-do list</span>
    <div data-cl-wrap>${items.map(c => `<div class="cl ${c.done ? 'done' : ''}"><input type="checkbox" data-cl-toggle="${c.id}" ${c.done ? 'checked' : ''}><span>${esc(c.text)}</span>${c.done && c.done_by ? `<span class="tiny muted">${esc(pname(c.done_by))}</span>` : ''}<button type="button" class="iconbtn" data-cl-del="${c.id}" aria-label="Remove">×</button></div>`).join('') || '<div class="empty">No checklist items.</div>'}</div>
    <div class="dynrow" style="margin-top:6px"><input data-cl-new placeholder="Add a checklist item"><button type="button" class="btn sm" data-cl-add='${esc(JSON.stringify(ref))}'>Add</button></div></div>`;
}
// Files live in Google Drive (Dec 9). A new upload waits in the app until the sheet sync files it in Drive (within about 5 minutes).
const canRemoveFile = f => isAdmin() || f.uploaded_by === S.me.id;
function fileRow(f, openAttr) {
  const name = f.drive_url ? `<a href="${esc(f.drive_url)}" target="_blank" rel="noopener">${esc(f.name)}</a>` : `<a href="#" ${openAttr}="${esc(f.path)}">${esc(f.name)}</a>`;
  const where = f.drive_url ? (f.drive_folder_url ? ` <a class="tiny" href="${esc(f.drive_folder_url)}" target="_blank" rel="noopener">Drive folder</a>` : '') : ' <span class="chip">Saving to Drive…</span>';
  return `<div class="cl" data-file-row="${f.id}"><span>${name}${f.is_report ? ' <span class="chip ok">Report</span>' : ''}${where}</span><span class="tiny muted">${esc(pname(f.uploaded_by))} · ${fmtTs(f.created_at)}${canRemoveFile(f) ? ` <button type="button" class="btn sm ghost" data-file-remove="${f.id}" data-file-name="${esc(f.name)}">Remove</button>` : ''}</span></div>`;
}
function filesBlock(files, ref) {
  return `<div class="section"><span class="eyebrow">Reports and files</span>
    ${files.map(f => fileRow(f, 'data-file')).join('') || '<div class="empty">No files yet.</div>'}
    <div class="dynrow" style="margin-top:6px"><input type="file" data-file-input><label class="check tiny"><input type="checkbox" data-file-report> It's the report</label><button type="button" class="btn sm" data-file-upload='${esc(JSON.stringify(ref))}'>Upload</button></div></div>`;
}
const activityList = acts => acts.length ? acts.map(a => `<div class="act"><b>${esc(a.by_label || pname(a.by_id) || 'System')}</b> · <span class="muted">${fmtTs(a.at)}</span><br>${esc(a.what)}</div>`).join('') : '<div class="empty">No history yet.</div>';

function wireDetail(id, kind) {
  const root = $('#modalRoot');
  const reopen = () => kind === 'task' ? openTask(id) : openProject(id);
  $$('[data-cl-toggle]', root).forEach(cb => cb.onchange = async () => {
    try { await q(sb.from('checklist_items').update({ done: cb.checked, done_by: cb.checked ? S.me.id : null, done_at: cb.checked ? new Date().toISOString() : null }).eq('id', cb.dataset.clToggle)); cb.closest('.cl').classList.toggle('done', cb.checked); }
    catch (e) { toast(e.message); cb.checked = !cb.checked; }
  });
  $$('[data-cl-del]', root).forEach(b => b.onclick = async () => { try { await q(sb.from('checklist_items').delete().eq('id', b.dataset.clDel)); reopen(); } catch (e) { toast(e.message); } });
  $$('[data-cl-add]', root).forEach(b => {
    const input = b.previousElementSibling;
    const add = async () => { const text = input.value.trim(); if (!text) return; try { await q(sb.from('checklist_items').insert({ ...JSON.parse(b.dataset.clAdd), text, ord: Date.now() % 1e9 })); reopen(); } catch (e) { toast(e.message); } };
    b.onclick = add; input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
  });
  $$('[data-file-upload]', root).forEach(b => b.onclick = async () => {
    const wrap = b.closest('.dynrow'); const file = $('[data-file-input]', wrap).files[0]; if (!file) { toast('Pick a file first'); return; }
    const ref = JSON.parse(b.dataset.fileUpload); const path = `${ref.project_id || ref.task_id}/${Date.now()}-${file.name.replace(/[^\w.\-]+/g, '_')}`;
    const isReport = $('[data-file-report]', wrap).checked; b.disabled = true;
    try {
      const { error } = await sb.storage.from('attachments').upload(path, file); if (error) throw new Error(error.message);
      await q(sb.from('attachments').insert({ ...ref, path, name: file.name, is_report: isReport, uploaded_by: S.me.id }));
      toast('Uploaded'); reopen();
    } catch (e) { toast(e.message); b.disabled = false; }
  });
  $$('[data-file]', root).forEach(a => a.onclick = async e => {
    e.preventDefault(); const { data, error } = await sb.storage.from('attachments').createSignedUrl(a.dataset.file, 300);
    if (error) toast(error.message); else window.open(data.signedUrl, '_blank', 'noopener');
  });
  $$('[data-del-task]', root).forEach(b => b.onclick = async () => {
    if (!confirm('Delete this task for everyone? This cannot be undone.')) return;
    try { await q(sb.from('tasks').delete().eq('id', b.dataset.delTask)); closeModal(); toast('Deleted'); refresh(); } catch (e) { toast(e.message); }
  });
}

/* ---------- project: new / detail ---------- */
function stageRowHtml(name = '', owner = '', due = '') {
  return `<div class="dynrow" data-stage-row><input placeholder="Step name (e.g. Decide, Build, Roll out)" value="${esc(name)}"><select>${opt('', 'Owner', owner)}${S.people.filter(p => p.active).map(p => opt(p.id, p.name, owner)).join('')}</select><input type="date" data-stage-due value="${esc(due || '')}" aria-label="Step due date"><button type="button" class="iconbtn" data-rm-row aria-label="Remove">×</button></div>`;
}
const peopleOpts = (blank, val = '') => opt('', blank, val) + S.people.filter(p => p.active).map(p => opt(p.id, p.name, val)).join('');
// A to-do line inside a step: text, optional owner (blank = the step owner), optional due (blank = the step due date).
const todoLineHtml = () => `<div class="np-todo" data-np-todo><input data-np-todo-text placeholder="To-do" enterkeyhint="next" autocomplete="off"><select data-np-todo-owner aria-label="To-do owner">${peopleOpts('Step owner')}</select><input type="date" data-np-todo-due aria-label="To-do due date"><button type="button" class="iconbtn" data-np-rm-todo aria-label="Remove to-do">×</button></div>`;
const stepCardHtml = (n, owner = '') => `<div class="np-step" data-np-step>
  <div class="np-step-h"><span class="np-num">${n}</span><input data-np-step-name placeholder="Step name (e.g. Plan, Build, Roll out)" autocomplete="off"><button type="button" class="iconbtn" data-np-rm-step aria-label="Remove step">×</button></div>
  <div class="np-step-f"><label><span>Owner</span><select data-np-step-owner>${peopleOpts('Project owner', owner)}</select></label><label><span>Due</span><input type="date" data-np-step-due></label></div>
  <div data-np-todos>${todoLineHtml()}</div>
  <button type="button" class="btn sm ghost" data-np-add-todo>+ Add to-do</button></div>`;
function newProject(prefill = {}) {
  openModal('New project', `
    ${F.text('title', 'Project', prefill.title || '', 'required autocomplete="off"')}
    <div class="fields three">${F.people('owner_id', 'Owner', prefill.owner_id || '')}${F.date('due', 'Deadline', prefill.due)}${F.select('priority', 'Priority', list('Priority'), prefill.priority || 'P2', false)}</div>
    ${F.also(prefill.co_owner_ids)}
    ${F.select('area', 'Area', list('Area'), prefill.area)}${F.stores(prefill.stores)}
    <div class="fields two">${F.select('parent_id', 'Part of big project', bigOpts(), prefill.parent_id)}${F.check('is_big', 'This is a big project (it holds sub-projects)', !!prefill.is_big)}</div>
    ${F.area('done_means', 'Done means (how we know it is finished)', '')}
    <div class="section"><span class="eyebrow">Steps</span>
      <p class="tiny muted" style="margin:0 0 8px">Break the project into steps. Each step has an owner and a due date, and its own to-dos. A to-do with no owner goes to the step owner. When a step is finished, the project moves to the next step's owner. For a simple one-person project, leave the step name blank and just list the to-dos.</p>
      <div data-np-steps>${stepCardHtml(1)}</div>
      <button type="button" class="btn sm" data-np-add-step>+ Add step</button></div>
    <details class="section np-more"><summary>More options</summary>
      ${F.check('needs_report', 'A report or file must be uploaded before it can finish', false)}
      ${F.people('approver_id', 'Needs approval from (optional)', null, true)}
      ${F.text('source', 'Where it came from', prefill.source || '')}</details>`,
  async (fd, form) => {
    const projOwner = nz(fd.get('owner_id'));
    const steps = $$('[data-np-step]', form).map(c => ({
      name: $('[data-np-step-name]', c).value.trim(), owner_id: nz($('[data-np-step-owner]', c).value) || projOwner, due: nz($('[data-np-step-due]', c).value),
      todos: $$('[data-np-todo]', c).map(r => ({ title: $('[data-np-todo-text]', r).value.trim(), owner_id: nz($('[data-np-todo-owner]', r).value), due: nz($('[data-np-todo-due]', r).value) })).filter(t => t.title),
    })).filter(st => st.name || st.todos.length);
    const named = steps.filter(st => st.name);
    if (named.length && steps.some(st => !st.name)) throw new Error('Give every step with to-dos a name, or leave all step names blank.');
    const owner = projOwner || named[0]?.owner_id || null;
    const [p] = await q(sb.from('projects').insert({
      title: fd.get('title').trim(), area: nz(fd.get('area')), priority: fd.get('priority'), due: nz(fd.get('due')), stores: storesOf(fd),
      done_means: nz(fd.get('done_means')), needs_report: !!fd.get('needs_report'), approver_id: nz(fd.get('approver_id')), source: nz(fd.get('source')),
      owner_id: owner, co_owner_ids: coOf(fd), status: 'Not started', is_big: !!fd.get('is_big'), parent_id: fd.get('is_big') ? null : nz(fd.get('parent_id')),
    }).select());
    let stageRows = [];
    if (named.length) stageRows = await q(sb.from('project_stages').insert(named.map((st, i) => ({ project_id: p.id, name: st.name, owner_id: st.owner_id || owner, due: st.due, ord: i + 1, status: i === 0 ? 'Active' : 'Pending' }))).select());
    const stageId = i => stageRows.find(r => r.ord === i + 1)?.id || null;
    for (const st of steps) for (const t of st.todos)
      await q(sb.from('tasks').insert({ title: t.title, project_id: p.id, stage_id: st.name ? stageId(named.indexOf(st)) : null, owner_id: t.owner_id || st.owner_id || owner, due: t.due || st.due || null, scope: 'Company-wide' }));
    if (prefill._inbox) await q(sb.from('inbox').update({ status: 'accepted', result_id: p.id, decided_by: S.me.id, decided_at: new Date().toISOString() }).eq('id', prefill._inbox));
    toast(`Created ${p.id}`); S.openAfterSave = p.id;
  }, { submitLabel: 'Create project', onOpen: form => {
    const stepsEl = $('[data-np-steps]', form);
    const renumber = () => $$('[data-np-step]', form).forEach((c, i) => { $('.np-num', c).textContent = i + 1; });
    const addTodo = (c, focus = true) => { $('[data-np-todos]', c).insertAdjacentHTML('beforeend', todoLineHtml()); if (focus) $$('[data-np-todo-text]', c).at(-1).focus(); };
    $('[data-np-add-step]', form).onclick = () => { stepsEl.insertAdjacentHTML('beforeend', stepCardHtml($$('[data-np-step]', form).length + 1)); $$('[data-np-step-name]', form).at(-1).focus(); };
    form.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.matches('[data-np-add-todo]')) addTodo(b.closest('[data-np-step]'));
      else if (b.matches('[data-np-rm-todo]')) { const c = b.closest('[data-np-step]'); b.closest('[data-np-todo]').remove(); if (!$('[data-np-todo]', c)) addTodo(c, false); }
      else if (b.matches('[data-np-rm-step]')) { if ($$('[data-np-step]', form).length > 1) { b.closest('[data-np-step]').remove(); renumber(); } else { b.closest('[data-np-step]').replaceWith(Object.assign(document.createElement('div'), { innerHTML: stepCardHtml(1) }).firstElementChild); } }
    });
    // Enter in a to-do adds the next to-do line instead of submitting the form.
    form.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || !e.target.matches('[data-np-todo-text]')) return;
      e.preventDefault(); const row = e.target.closest('[data-np-todo]'), c = row.closest('[data-np-step]');
      if (row.nextElementSibling) $('[data-np-todo-text]', row.nextElementSibling).focus(); else if (e.target.value.trim()) addTodo(c);
    });
  } });
}

/* ---------- project page ---------- */
// Opening a project shows a full page (stages, checklist, tasks with to-dos, files, updates). "Edit details" opens the form.
async function openProject(id) {
  if (!proj(id)) { toast('You do not have access to ' + id); return; }
  closeModal();
  if (S.view !== 'project') S.prevView = S.view;
  S.view = 'project'; S.pid = id; S.pd = null; S.ptOpen ||= new Set();
  render(); window.scrollTo(0, 0);
  await loadPD(); render();
}
async function loadPD() {
  const id = S.pid; if (!id) return;
  const taskIds = S.tasks.filter(t => t.project_id === id).map(t => t.id);
  const [cl, files, acts, ups] = await Promise.all([
    q(sb.from('checklist_items').select('*').or(`project_id.eq.${id}${taskIds.length ? `,task_id.in.(${taskIds.join(',')})` : ''}`).order('ord')),
    q(sb.from('attachments').select('*').eq('project_id', id).is('removed_at', null).order('created_at')),
    q(sb.from('activity').select('*').eq('project_id', id).order('at', { ascending: false }).limit(60)),
    q(sb.from('updates').select('*').eq('project_id', id).order('created_at', { ascending: false }).limit(100)),
  ]);
  if (S.pid === id) S.pd = { cl, files, acts, ups };
}
function projectProgress(p, cl) {
  if (p.status === 'Done') return 100;
  if (p.is_big) { const ks = S.projects.filter(x => x.parent_id === p.id && x.status !== 'Parked'); if (ks.length) return Math.round(ks.filter(x => x.status === 'Done').length / ks.length * 100); }
  const st = S.stages.filter(x => x.project_id === p.id), ts = S.tasks.filter(t => t.project_id === p.id && t.status !== 'Parked');
  const items = [...st.map(x => x.status === 'Done'), ...ts.map(t => t.status === 'Done'), ...(cl || []).map(c => !!c.done)];
  if (items.length) return Math.round(items.filter(Boolean).length / items.length * 100);
  const n = parseInt(p.progress, 10); return Number.isFinite(n) ? n : 0;
}
const todoRow = c => `<label class="cl ${c.done ? 'done' : ''}"><input type="checkbox" data-pg-cl="${c.id}" ${c.done ? 'checked' : ''}><span>${esc(c.text)}</span>${c.done && c.done_by ? `<span class="tiny muted">${esc(pname(c.done_by))}</span>` : ''}<button type="button" class="iconbtn" data-pg-cl-del="${c.id}" aria-label="Remove">×</button></label>`;
const addTodo = (ref, ph) => `<div class="addline"><input data-pg-cl-new='${esc(JSON.stringify(ref))}' placeholder="${ph}" enterkeyhint="done"></div>`;
const linkMentions = body => esc(body).replace(/@([A-Za-z][\w'.-]*)/g, (m, n) => S.people.some(p => p.name.toLowerCase().startsWith(n.toLowerCase())) ? `<b class="mention">${m}</b>` : m);
function ptaskHtml(t) {
  const cl = S.pd?.cl || [], td = cl.filter(c => c.task_id === t.id), open = S.ptOpen.has(t.id), f = attention({ k: 'T', r: t });
  return `<div class="ptask ${openT(t) ? '' : 'closed'}"><div class="ptask-h">
    <button class="tog" data-ptog="${esc(t.id)}" aria-label="${open ? 'Hide' : 'Show'} to-dos"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="${open ? 'M6 9l6 6 6-6' : 'M9 6l6 6-6 6'}"/></svg></button>
    <div class="main" data-open-task="${esc(t.id)}"><div class="title">${esc(t.title)}</div><div class="meta"><span>${esc(ownerOf(t) || 'No owner')}</span>${t.due ? `<span>Due ${fmtDay(t.due)}</span>` : ''}${td.length ? `<span>${td.filter(c => c.done).length}/${td.length} checklist</span>` : ''}${t.status === 'Done' ? '<span>Done</span>' : ''}${isHidden('task', t.id) ? '<span>hidden on your screens</span>' : ''}</div></div>
    ${f ? `<span class="chip ${f === 'Due today' ? 'acc' : 'bad'}">${f}</span>` : ''}${doneBtn(t)}</div>
    ${open ? `<div class="ptask-todos">${td.map(todoRow).join('')}${addTodo({ task_id: t.id }, 'Add a checklist item, then press enter')}</div>` : ''}</div>`;
}
function viewProject() {
  const p = proj(S.pid); if (!p) return '<div class="card empty">Project not found.</div>';
  const pd = S.pd;
  const stages = S.stages.filter(s => s.project_id === p.id).sort((a, b) => a.ord - b.ord);
  const active = stages.find(s => s.status === 'Active');
  const subs = S.tasks.filter(t => t.project_id === p.id).sort((a, b) => (openT(b) - openT(a)) || (a.due || '9999').localeCompare(b.due || '9999') || a.id.localeCompare(b.id));
  const cl = pd?.cl || [], projCl = cl.filter(c => c.project_id === p.id && !c.task_id);
  const pct = projectProgress(p, pd ? cl : null);
  const canAdvance = isAdmin() || (active ? active.owner_id === S.me.id : owns(p, S.me.id));
  const isApprover = p.approval_status === 'pending' && (p.approver_id === S.me.id || isAdmin());
  const hasReport = (pd?.files || []).some(f => f.is_report);
  const openCl = cl.filter(c => !c.done).length;
  const next = active ? stages[stages.indexOf(active) + 1] : null;
  const finishLabel = active && next ? `Finish "${esc(active.name)}" and hand to ${esc(pname(next.owner_id) || next.name)}` : 'Mark finished';
  const a = attention({ k: 'P', r: p });
  const hidden = isHidden('project', p.id);
  return `<div class="pg-top"><button class="btn sm ghost" data-pg-back>← Back</button><span class="spacer"></span>
    <button class="btn sm ghost" data-hide="project:${esc(p.id)}">${hidden ? 'Unhide' : 'Hide from my screens'}</button><button class="btn sm" data-pg-edit>Edit details</button></div>
  <div class="card pg">
    <div class="tiny muted">${esc([p.id, p.is_big ? 'Big project' : '', p.area, p.priority].filter(Boolean).join(' · '))}${hidden ? ' · hidden on your screens' : ''}${p.parent_id && proj(p.parent_id) ? ` · part of <a href="#" data-open-project="${esc(p.parent_id)}">${esc(proj(p.parent_id).title)}</a>` : ''}</div>
    <h2 class="pg-title">${esc(p.title)}</h2>
    <div class="pg-facts">
      <span><span class="muted">Owner</span> ${esc(ownerOf(p) || 'No owner')}</span>
      <span><span class="muted">Deadline</span> ${p.due ? fmtDay(p.due) : 'none'}</span>
      ${p.approver_id ? `<span><span class="muted">Approver</span> ${esc(pname(p.approver_id))}</span>` : ''}
      <span class="pbar-wrap"><span class="muted">Progress</span><span class="pbar"><i style="width:${pct}%"></i></span><b>${pct}%</b></span>
      ${a ? `<span class="chip ${a === 'Due today' ? 'acc' : a === 'Awaiting approval' ? 'vio' : 'bad'}">${a}</span>` : ''}
    </div>
    ${p.done_means ? `<div class="pg-done"><span class="eyebrow">Done means</span><div>${esc(p.done_means)}</div></div>` : ''}
    ${p.next_step || p.blocked_by ? `<dl class="kv small" style="margin-top:10px">${p.next_step ? `<dt>Next step</dt><dd>${esc(p.next_step)}</dd>` : ''}${p.blocked_by ? `<dt>Blocked by</dt><dd>${esc(p.blocked_by)}</dd>` : ''}</dl>` : ''}
    ${isApprover ? `<div class="notice info" style="margin-top:12px">Waiting on ${p.approver_id === S.me.id ? 'your' : esc(pname(p.approver_id)) + "'s"} approval.
      <div class="btnrow"><button type="button" class="btn sm pri" data-approve="approved">Approve</button><button type="button" class="btn sm" data-approve="changes">Send back with changes</button></div></div>` : ''}
    ${completeBar(p, { canAdvance, next, hasReport, subs })}
  </div>

  ${p.is_big ? (() => { const ks = S.projects.filter(x => x.parent_id === p.id).sort((a, b) => (openP(b) - openP(a)) || (a.due || '9999').localeCompare(b.due || '9999') || a.id.localeCompare(b.id));
    return `<div class="card"><div class="card-head"><h2>Sub-projects</h2><span class="chip">${ks.filter(x => x.status === 'Done').length}/${ks.length} done</span><button type="button" class="btn sm" data-pg-addsub>+ Add sub-project</button></div>
      ${ks.filter(x => !archivedR(x)).map(x => workRow({ k: 'P', id: x.id, r: x })).join('') || (ks.length ? '' : '<div class="empty">No sub-projects yet. Add one, or open a project and set "Part of big project".</div>')}
      ${finishedFold('arch:' + p.id, ks.filter(archivedR), x => workRow({ k: 'P', id: x.id, r: x }))}</div>`; })() : ''}
  ${p.is_big && !stages.length ? '' : `<div class="card"><div class="card-head"><h2>Stages</h2><span class="muted small">${active ? 'Now with ' + esc(pname(active.owner_id) || active.name) : ''}</span></div>
    ${stages.length ? `<div class="stagebar">${stages.map(s => `<div class="sb ${s.status}"><b>${s.ord}. ${esc(s.name)}</b><span>${esc(pname(s.owner_id) || 'no owner')}${s.due ? ' · ' + fmtDay(s.due) : ''}</span></div>`).join('')}</div>`
      : `<div class="empty">No stages yet.${isAdmin() ? ' Add stages if this project moves between people (for example Plan, Build, Test, Approve).' : ''}</div>`}
    <div class="btnrow">${p.status !== 'Done' && canAdvance && active && next && p.approval_status !== 'pending' ? `<button type="button" class="btn sm ${openCl ? '' : 'pri'}" data-advance>${finishLabel}</button>` : ''}
      ${isAdmin() ? `<button type="button" class="btn sm ghost" data-edit-stages>${stages.length ? 'Edit stages' : 'Add stages'}</button>` : ''}</div>
    ${p.needs_report && !hasReport ? '<p class="small muted" style="margin:8px 0 0">A report is required before the project can be marked complete. Upload it under Files.</p>' : ''}</div>`}

  <div class="grid2 pg-grid">
  <div>
    <div class="card"><div class="card-head"><h2>Project checklist</h2><span class="chip">${projCl.filter(c => c.done).length}/${projCl.length}</span></div>
      ${pd ? (projCl.map(todoRow).join('') || '<div class="empty">Things to tick off for the project as a whole.</div>') : '<div class="empty">Loading…</div>'}
      ${addTodo({ project_id: p.id }, 'Add a checklist item, then press enter')}</div>

    <div class="card"><div class="card-head"><h2>${stages.length ? 'Steps and to-dos' : 'Tasks'}</h2><span class="chip">${subs.filter(t => t.status === 'Done').length}/${subs.length} done</span></div>
      ${stages.length ? stages.map(s => { const ts = subs.filter(t => t.stage_id === s.id);
          return `<div class="pstep ${s.status}"><div class="pstep-h"><b>${s.ord}. ${esc(s.name)}</b><span class="muted small">${esc(pname(s.owner_id) || 'no owner')}${s.due ? ' · due ' + fmtDay(s.due) : ''}${s.status === 'Active' ? ' · now' : s.status === 'Done' ? ' · finished' : ''}</span><span class="chip">${ts.filter(t => t.status === 'Done').length}/${ts.length}</span></div>
            ${ts.filter(t => !archivedR(t)).map(ptaskHtml).join('')}${finishedFold('arch:' + s.id, ts.filter(archivedR), ptaskHtml)}
            <div class="addline"><input data-pg-addtask="${s.id}" placeholder="Add a to-do to ${esc(s.name)}, then press enter" enterkeyhint="done"></div></div>`; }).join('')
          + (subs.some(t => !stages.some(s => s.id === t.stage_id)) ? `<div class="pstep"><div class="pstep-h"><b>Other tasks</b><span class="muted small">not tied to a step</span></div>${(o => o.filter(t => !archivedR(t)).map(ptaskHtml).join('') + finishedFold('arch:other:' + p.id, o.filter(archivedR), ptaskHtml))(subs.filter(t => !stages.some(s => s.id === t.stage_id)))}</div>` : '')
        : (subs.filter(t => !archivedR(t)).map(ptaskHtml).join('') || (subs.length ? '' : '<div class="empty">No tasks yet.</div>')) + finishedFold('archt:' + p.id, subs.filter(archivedR), ptaskHtml) + `<div class="addline"><input data-pg-addtask="" placeholder="Add a task, then press enter" enterkeyhint="done"></div>`}
      <p class="tiny muted" style="margin:6px 0 0">${stages.length ? "New to-dos go to that step's owner." : `New tasks go to ${esc(pname(p.owner_id) || 'nobody yet')}.`} Tap one to change its owner, due date or details.</p></div>

    <div class="card"><div class="card-head"><h2>Files</h2></div>
      ${(pd?.files || []).map(f => fileRow(f, 'data-pg-file')).join('') || '<div class="empty">No files yet.</div>'}
      <div class="dynrow" style="margin-top:6px"><input type="file" data-pg-file-input><label class="check tiny"><input type="checkbox" data-pg-file-report> It's the report</label><button type="button" class="btn sm" data-pg-upload>Upload</button></div></div>
  </div>
  <div>
    <div class="card"><div class="card-head"><h2>Updates</h2></div>
      <textarea data-pg-upd placeholder="Post an update. Type @ and a name to notify someone." rows="3"></textarea>
      <div class="mention-row"><span class="tiny muted">Mention:</span>${S.people.filter(x => x.active && x.id !== S.me.id).map(x => `<button type="button" class="chip" data-pg-mention="${esc(x.name)}">@${esc(x.name)}</button>`).join('')}</div>
      <div class="btnrow" style="margin-top:6px"><button type="button" class="btn sm pri" data-pg-post>Post update</button></div>
      ${(pd?.ups || []).map(u => `<div class="upd"><div><b>${esc(pname(u.author_id))}</b> <span class="tiny muted">${fmtTs(u.created_at)}</span>${u.author_id === S.me.id || isAdmin() ? `<button type="button" class="iconbtn" data-pg-upd-del="${u.id}" aria-label="Delete update" style="float:right">×</button>` : ''}</div><div class="upd-body">${linkMentions(u.body)}</div></div>`).join('') || (pd ? '<div class="empty">No updates yet.</div>' : '')}
    </div>
    <details class="card"><summary><b>History</b> <span class="muted small">owner, deadline, stage and status changes</span></summary>${activityList(pd?.acts || [])}</details>
  </div></div>`;
}
async function pgAct(fn) { try { await fn(); } catch (e) { toast(e.message); } await refresh(); }
function wireProjectPage() {
  const v = $('#view'), p = proj(S.pid); if (!p) return;
  const stages = S.stages.filter(s => s.project_id === p.id).sort((a, b) => a.ord - b.ord);
  v.onclick = async e => {
    const t = e.target.closest('button,[data-pg-file]'); if (!t) return;
    const d = t.dataset;
    if ('pgBack' in d) { S.view = S.prevView || 'work'; S.pid = null; render(); return; }
    if ('pgEdit' in d) return editProject(p.id);
    if ('pgAddsub' in d) return newProject({ parent_id: p.id, area: p.area });
    if ('advance' in d) return advanceProject(p, stages, (S.pd?.cl || []).filter(c => !c.done).length);
    if ('editStages' in d) return editStages(p, stages);
    if ('completeProject' in d) return completeProject(p, stages);
    if ('reopenProject' in d) return reopenProject(p, stages);
    if (d.approve) return decideApproval(p, d.approve);
    if ('closeProject' in d) return pgAct(async () => { await q(sb.from('projects').update({ status: 'Done', closed_on: today(), updated_via: 'app' }).eq('id', p.id)); toast('Closed'); });
    if (d.ptog) { e.stopPropagation(); S.ptOpen.has(d.ptog) ? S.ptOpen.delete(d.ptog) : S.ptOpen.add(d.ptog); render(); return; }
    if (d.pgClDel) return pgAct(() => q(sb.from('checklist_items').delete().eq('id', d.pgClDel)));
    if (d.pgMention) { const ta = $('[data-pg-upd]', v); ta.value = (ta.value && !/\s$/.test(ta.value) ? ta.value + ' ' : ta.value) + '@' + d.pgMention + ' '; ta.focus(); return; }
    if ('pgPost' in d) {
      const ta = $('[data-pg-upd]', v), body = ta.value.trim(); if (!body) { toast('Type your update first'); ta.focus(); return; }
      const mentions = S.people.filter(x => new RegExp('@' + x.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(body)).map(x => x.id);
      return pgAct(async () => { await q(sb.from('updates').insert({ project_id: p.id, body, mentions })); toast(mentions.length ? `Posted. Notified ${mentions.map(pname).join(', ')}.` : 'Posted'); });
    }
    if (d.pgUpdDel) { if (!confirm('Delete this update?')) return; return pgAct(() => q(sb.from('updates').delete().eq('id', d.pgUpdDel))); }
    if (d.pgFile) { e.preventDefault(); const { data, error } = await sb.storage.from('attachments').createSignedUrl(d.pgFile, 300); if (error) toast(error.message); else window.open(data.signedUrl, '_blank', 'noopener'); return; }
    if ('pgUpload' in d) {
      const file = $('[data-pg-file-input]', v).files[0]; if (!file) { toast('Pick a file first'); return; }
      const path = `${p.id}/${Date.now()}-${file.name.replace(/[^\w.\-]+/g, '_')}`; t.disabled = true;
      const isReport = $('[data-pg-file-report]', v).checked; // read before the upload: the page can redraw while it runs
      return pgAct(async () => { const { error } = await sb.storage.from('attachments').upload(path, file); if (error) throw new Error(error.message);
        await q(sb.from('attachments').insert({ project_id: p.id, path, name: file.name, is_report: isReport, uploaded_by: S.me.id })); toast('Uploaded'); });
    }
  };
  v.onchange = e => { const cb = e.target.closest('[data-pg-cl]'); if (!cb) return;
    cb.closest('.cl').classList.toggle('done', cb.checked);
    pgAct(() => q(sb.from('checklist_items').update({ done: cb.checked, done_by: cb.checked ? S.me.id : null, done_at: cb.checked ? new Date().toISOString() : null }).eq('id', cb.dataset.pgCl))); };
  v.onkeydown = e => {
    if (e.key !== 'Enter') return;
    const inp = e.target; const text = inp.value?.trim();
    if (inp.dataset.pgClNew !== undefined) { e.preventDefault(); if (!text) return; inp.value = ''; S._refocus = inp.dataset.pgClNew;
      return pgAct(() => q(sb.from('checklist_items').insert({ ...JSON.parse(inp.dataset.pgClNew), text, ord: Date.now() % 1e9 }))); }
    if ('pgAddtask' in inp.dataset) { e.preventDefault(); if (!text) return; inp.value = ''; S._refocus = 'task:' + inp.dataset.pgAddtask;
      const st = stages.find(s => s.id === inp.dataset.pgAddtask);
      return pgAct(async () => { const [nt] = await q(sb.from('tasks').insert({ title: text, project_id: p.id, stage_id: st?.id || null, owner_id: st?.owner_id || p.owner_id || null, due: st?.due || null, priority: 'Normal', scope: 'Company-wide', store: null }).select()); toast(`Added ${nt.id}`); }); }
  };
}

function editProject(id) {
  const p = S.projects.find(x => x.id === id); if (!p) return;
  openModal(`<span class="muted small">${esc(p.id)}</span> Edit details`, `
    ${F.text('title', 'Project', p.title, 'required')}
    <div class="fields three">${F.select('status', 'Status', PROJECT_STATUSES, p.status, false)}${F.select('priority', 'Priority', list('Priority'), p.priority)}${F.date('due', 'Deadline', p.due)}</div>
    <div class="fields two">${F.people('owner_id', 'Owner', p.owner_id)}${F.select('area', 'Area', list('Area'), p.area)}</div>${F.stores(p.stores)}
    ${F.also(p.co_owner_ids)}
    <div class="fields two">${F.select('parent_id', 'Part of big project', bigOpts(p.id), p.parent_id)}${F.check('is_big', 'This is a big project (it holds sub-projects)', p.is_big)}</div>
    ${!p.owner_id && p.owner_label ? `<p class="small muted">Owner on the sheet: <b>${esc(p.owner_label)}</b>. Pick the owner (and anyone who shares it) above to replace it.</p>` : ''}
    ${F.area('done_means', 'Done means', p.done_means)}${F.area('next_step', 'Next step', p.next_step)}${F.text('blocked_by', 'Blocked by / needs', p.blocked_by)}
    ${F.area('user_notes', 'Notes (add yours here)', p.user_notes)}<div class="fields two">${F.people('waiting_on_id', 'Waiting on (who)', p.waiting_on_id)}${F.select('progress', 'Progress (fills in from checklists once there are any)', PROGRESS, p.progress)}</div>
    ${!p.waiting_on_id && p.waiting_on_label ? `<p class="small muted">Waiting on, from the sheet: <b>${esc(p.waiting_on_label)}</b>.</p>` : ''}
    <div class="fields two">${F.select('depends_on', 'Depends on project', S.projects.filter(x => x.id !== id).map(x => [x.id, `${x.id} ${x.title.slice(0, 50)}`]), p.depends_on)}${F.people('approver_id', 'Approver', p.approver_id, true)}</div>
    ${F.check('needs_report', 'Report required to finish', p.needs_report)}
    ${isAdmin() ? F.date('closed_on', 'Closed on (admin confirms)', p.closed_on) : ''}
    ${F.text('change_note', 'Why are you changing this? (required if the deadline moves)', '')}
    <dl class="kv small"><dt>Added</dt><dd>${fmtDay(p.added)}</dd><dt>Original due</dt><dd>${fmtDay(p.original_due) || '—'}</dd><dt>Source</dt><dd>${esc(p.source || '—')}</dd><dt>Last update</dt><dd>${esc(p.last_update || '—')}</dd></dl>`,
  async fd => {
    const due = nz(fd.get('due'));
    const upd = { title: fd.get('title').trim(), status: fd.get('status'), priority: nz(fd.get('priority')), due, owner_id: nz(fd.get('owner_id')), co_owner_ids: coOf(fd), area: nz(fd.get('area')),
      stores: storesOf(fd), done_means: nz(fd.get('done_means')), next_step: nz(fd.get('next_step')), blocked_by: nz(fd.get('blocked_by')),
      depends_on: nz(fd.get('depends_on')), approver_id: nz(fd.get('approver_id')), needs_report: !!fd.get('needs_report'),
      is_big: !!fd.get('is_big'), parent_id: fd.get('is_big') ? null : nz(fd.get('parent_id')),
      user_notes: nz(fd.get('user_notes')), progress: nz(fd.get('progress')), ...waitingUpd(fd, p),
      change_note: nz(fd.get('change_note')), updated_via: 'app', last_update: `${fmtDay(today())}: ${S.me.name}` };
    if (isAdmin()) { upd.closed_on = nz(fd.get('closed_on')); if (upd.closed_on && upd.status !== 'Done') upd.status = 'Done'; }
    if (p.due && due !== p.due && !upd.change_note) { toast('The deadline moved. Add the reason in "Why are you changing this?"'); return true; }
    if (upd.status === 'Done' && !isAdmin()) { toast('Set it to In review. Grant or Brandon confirms Done.'); return true; }
    await q(sb.from('projects').update(upd).eq('id', id));
    toast('Saved');
  });
}

/* ---------- hide from my screens (the sheet and everyone else are unaffected) ---------- */
const isHidden = (kind, id) => S.hidden?.has(kind + ':' + id);
async function toggleHidden(spec) {
  const [kind, ...rest] = spec.split(':'); const id = rest.join(':');
  try {
    if (isHidden(kind, id)) { await q(sb.from('hidden_items').delete().eq('person_id', S.me.id).eq('kind', kind).eq('item_id', id)); toast('Unhidden'); }
    else { await q(sb.from('hidden_items').insert({ kind, item_id: id })); toast('Hidden from your screens. Find it again under Hidden.'); }
  } catch (e) { toast(e.message); }
  closeModal(); refresh();
}

function completeBar(p, { canAdvance, next, hasReport, subs }) {
  const ck = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="width:16px;height:16px;vertical-align:-3px;margin-right:6px"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const mayReopen = isAdmin() || owns(p, S.me.id);
  if (p.status === 'Done') return `<div class="notice ok pg-complete">${ck}Completed${p.closed_on ? ' ' + fmtDay(p.closed_on) : ''}${mayReopen ? '<button type="button" class="btn sm ghost" data-reopen-project>Reopen</button>' : ''}</div>`;
  if (p.approval_status === 'pending') return '';
  if (p.status === 'In review') return isAdmin()
    ? `<div class="notice ok pg-complete">Marked complete. Confirm to close it.<span class="spacer"></span><button type="button" class="btn sm" data-reopen-project>Not done yet</button><button type="button" class="btn sm pri" data-close-project>${ck}Close it today</button></div>`
    : `<div class="notice ok pg-complete">${ck}Marked complete. An admin will confirm and close it.${mayReopen ? '<button type="button" class="btn sm ghost" data-reopen-project>Undo</button>' : ''}</div>`;
  if (!canAdvance || next) return '';
  const blocked = p.needs_report && !hasReport;
  const label = p.approver_id ? `Mark complete and send to ${esc(pname(p.approver_id))}` : isAdmin() ? 'Mark project complete' : 'Mark project complete';
  return `<div class="pg-complete-row"><button type="button" class="btn pri" data-complete-project ${blocked ? 'disabled title="Upload the report first"' : ''}>${ck}${label}</button>
    ${blocked ? '<span class="small muted">Upload the report under Files first.</span>' : subs.some(openT) ? `<span class="small muted">${subs.filter(openT).length} task(s) still open</span>` : ''}</div>`;
}
async function completeProject(p, stages) {
  const cl = S.pd?.cl || [], openCl = cl.filter(c => !c.done).length, openTasks = S.tasks.filter(t => t.project_id === p.id && openT(t)).length;
  const left = [openTasks ? `${openTasks} task(s)` : '', openCl ? `${openCl} checklist item(s)` : ''].filter(Boolean).join(' and ');
  if (left && !confirm(`${left} still open. Mark the project complete anyway?`)) return;
  if (p.approver_id || !isAdmin()) return advanceProject(p, stages, 0, true);
  try {
    const active = stages.find(s => s.status === 'Active');
    if (active) await q(sb.from('project_stages').update({ status: 'Done' }).eq('id', active.id));
    await q(sb.from('projects').update({ status: 'Done', closed_on: today(), updated_via: 'app' }).eq('id', p.id));
    toast('Project complete'); await refresh(); openProject(p.id);
  } catch (e) { toast(e.message); }
}
async function reopenProject(p, stages) {
  try {
    await q(sb.from('projects').update({ status: 'In progress', closed_on: null, approval_status: 'none', updated_via: 'app' }).eq('id', p.id));
    const last = stages.at(-1);
    if (last && !stages.some(s => s.status === 'Active')) await q(sb.from('project_stages').update({ status: 'Active', finished_at: null }).eq('id', last.id));
    toast('Reopened'); await refresh(); openProject(p.id);
  } catch (e) { toast(e.message); }
}
async function advanceProject(p, stages, openCl, confirmed = false) {
  const active = stages.find(s => s.status === 'Active');
  const openTodos = active ? S.tasks.filter(t => t.stage_id === active.id && openT(t)).length : 0;
  const left = [openTodos ? `${openTodos} to-do(s) in "${active.name}"` : '', openCl ? `${openCl} checklist item(s)` : ''].filter(Boolean).join(' and ');
  if (!confirmed && left && !confirm(`${left} still open. Finish this step anyway?`)) return;
  try {
    const next = active ? stages.find(s => s.ord > active.ord && s.status === 'Pending') : null;
    if (active) await q(sb.from('project_stages').update({ status: 'Done' }).eq('id', active.id));
    if (next) {
      await q(sb.from('project_stages').update({ status: 'Active' }).eq('id', next.id));
      toast(`Handed off to ${pname(next.owner_id) || next.name}`);
    } else if (p.approver_id) {
      await q(sb.from('projects').update({ status: 'In review', approval_status: 'pending', updated_via: 'app' }).eq('id', p.id));
      await q(sb.from('approvals').insert({ project_id: p.id, requested_by: S.me.id, approver_id: p.approver_id }));
      toast(`Sent to ${pname(p.approver_id)} for approval`);
    } else {
      await q(sb.from('projects').update({ status: 'In review', updated_via: 'app' }).eq('id', p.id));
      toast('Marked for review. An admin closes it.');
    }
    closeModal(); await refresh(); openProject(p.id);
  } catch (e) { toast(e.message); }
}

function decideApproval(p, decision) {
  openModal(decision === 'approved' ? 'Approve' : 'Send back with changes', F.area('note', decision === 'approved' ? 'Note (optional)' : 'What needs to change?', '', decision === 'approved' ? '' : 'required'), async fd => {
    const note = nz(fd.get('note'));
    const pending = S.approvals.find(a => a.project_id === p.id);
    if (pending) await q(sb.from('approvals').update({ status: decision, note, decided_at: new Date().toISOString() }).eq('id', pending.id));
    const upd = { approval_status: decision, change_note: note, updated_via: 'app' };
    if (decision === 'changes') {
      upd.status = 'In progress';
      const stages = S.stages.filter(s => s.project_id === p.id).sort((a, b) => a.ord - b.ord);
      const last = stages.at(-1); if (last) await q(sb.from('project_stages').update({ status: 'Active', finished_at: null }).eq('id', last.id));
    }
    await q(sb.from('projects').update(upd).eq('id', p.id));
    toast(decision === 'approved' ? 'Approved and closed' : 'Sent back');
  }, { submitLabel: decision === 'approved' ? 'Approve' : 'Send back' });
}

function editStages(p, stages) {
  openModal(`Stages · ${esc(p.id)}`, `<p class="tiny muted">Rename, reassign, set due dates or add steps. Status of existing steps is kept.</p>
    <div data-stages>${stages.map(s => stageRowHtml(s.name, s.owner_id, s.due).replace('data-stage-row', `data-stage-row data-id="${s.id}"`)).join('')}</div>
    <button type="button" class="btn sm" data-add-stage>Add stage</button>`, async (fd, form) => {
    const rows = $$('[data-stage-row]', form).map((r, i) => ({ id: r.dataset.id, name: $('input', r).value.trim(), owner_id: nz($('select', r).value), due: nz($('[data-stage-due]', r).value), ord: i + 1 })).filter(r => r.name);
    const keep = new Set(rows.map(r => r.id).filter(Boolean));
    for (const s of stages) if (!keep.has(s.id)) await q(sb.from('project_stages').delete().eq('id', s.id));
    const anyActive = rows.some(r => r.id && stages.find(s => s.id === r.id)?.status === 'Active');
    for (const r of rows) {
      if (r.id) await q(sb.from('project_stages').update({ name: r.name, owner_id: r.owner_id, due: r.due, ord: r.ord }).eq('id', r.id));
      else await q(sb.from('project_stages').insert({ project_id: p.id, name: r.name, owner_id: r.owner_id, due: r.due, ord: r.ord, status: !anyActive && r.ord === 1 && p.status !== 'Done' ? 'Active' : 'Pending' }));
    }
    const act = rows.find(r => r.id && stages.find(s => s.id === r.id)?.status === 'Active');
    if (act && act.owner_id !== p.owner_id) await q(sb.from('projects').update({ owner_id: act.owner_id, change_note: 'Stage owner changed', updated_via: 'app' }).eq('id', p.id));
    toast('Stages saved');
  }, { onOpen: form => {
    $('[data-add-stage]', form).onclick = () => $('[data-stages]', form).insertAdjacentHTML('beforeend', stageRowHtml());
    form.addEventListener('click', e => { if (e.target.matches('[data-rm-row]')) e.target.closest('[data-stage-row]').remove(); });
  } });
}

/* ---------- Store calendar (Hudi, Dec 21): the Manager Handbook's repeating duties, split into Maintenance and Employee.
   Each store checks off its own copy. Admins drag a duty to another day like Google Calendar (every time, or just this once). ---------- */
const DUTY_CATS = ['Maintenance', 'Employee'];
const DUTY_FREQS = [['weekly', 'Every week'], ['monthly', 'Every month'], ['quarterly', 'Every quarter'], ['twice a year', 'Twice a year'], ['yearly', 'Once a year']];
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shopList = () => list('Store').filter(x => x !== 'All shops' && x !== 'Not specified');
const myShops = () => (S.me?.stores || []).filter(Boolean);
const hasStoreCal = () => isAdmin() || myShops().length > 0;
const duty = id => (S.duties || []).find(d => d.id === Number(id));
const dutyShops = d => d.stores?.length ? d.stores : shopList();
const lastDay = (y, m) => new Date(y, m, 0).getDate();
const wdOf = s => (parseDay(s).getDay() + 6) % 7;
const ord = n => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
const andList = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a.at(-1);
// Gateway is closed Thanksgiving, Christmas Eve and Christmas Day. A duty that lands on one moves to the open day before (Hudi, Dec 21).
const closedDay = s => { const m = +s.slice(5, 7), d = +s.slice(8); return (m === 12 && (d === 24 || d === 25)) || (m === 11 && d >= 22 && d <= 28 && wdOf(s) === 3); };
const openBefore = s => { let x = s; while (closedDay(x)) x = addDays(x, -1); return x; };
function dutyRepeat(d) {
  const day = d.month_day == null ? 'any day' : d.month_day === 0 ? 'the last day' : 'the ' + ord(d.month_day);
  if (d.freq === 'weekly') return d.weekdays?.length ? 'Every week on ' + andList([...d.weekdays].sort().map(i => WD[i])) : 'Any day each week (by Sunday)';
  if (d.freq === 'monthly') return d.month_day == null ? 'Any day each month (by the last day)' : 'Every month on ' + day;
  return `${d.month_day == null ? 'Any day' : 'On ' + day} of ${andList([...(d.months || [])].sort((a, b) => a - b).map(m => MON[m - 1]))}`;
}
function dutyPrefs() {
  if (!S.dcal) { let saved = {}; try { saved = JSON.parse(localStorage.getItem('gw-dcal-' + S.me.id) || '{}'); } catch {}
    S.dcal = { mode: 'week', cat: 'all', store: '', ...saved, week: weekOf(today()), month: today().slice(0, 7) }; }
  const c = S.dcal, mine = myShops();
  if (!isAdmin() && !mine.includes(c.store)) c.store = mine[0] || '';
  if (isAdmin() && c.store && !shopList().includes(c.store)) c.store = '';
  return c;
}
function setDuty(k, v) { const c = dutyPrefs(); c[k] = v; try { localStorage.setItem('gw-dcal-' + S.me.id, JSON.stringify({ mode: c.mode, cat: c.cat, store: c.store })); } catch {} render(); }
// Every occurrence from a to b, before moves. any = 'week' | 'month': any day in that period, due on its last day.
function dutyDates(d, a, b) {
  const out = [];
  if (d.freq === 'weekly') {
    if (!d.weekdays?.length) { for (let w = weekOf(a); w <= b; w = addDays(w, 7)) out.push({ due: addDays(w, 6), any: 'week', from: w }); }
    else for (let x = a; x <= b; x = addDays(x, 1)) if (d.weekdays.includes(wdOf(x))) out.push({ due: x });
    return out;
  }
  const months = d.freq === 'monthly' ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : (d.months || []);
  let y = +a.slice(0, 4), m = +a.slice(5, 7); const yb = +b.slice(0, 4), mb = +b.slice(5, 7);
  while (y < yb || (y === yb && m <= mb)) {
    if (months.includes(m)) { const L = lastDay(y, m), day = d.month_day == null || d.month_day === 0 ? L : Math.min(d.month_day, L);
      out.push({ due: `${y}-${pad(m)}-${pad(day)}`, any: d.month_day == null ? 'month' : null, from: `${y}-${pad(m)}-01` }); }
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}
function dutyOccurrences(a, b, stores) {
  const c = dutyPrefs(), out = [], t = today(), moves = S.dmoves || [], logs = S.dlog || [];
  for (const d of S.duties || []) {
    if (!d.active || (c.cat !== 'all' && d.category !== c.cat)) continue;
    const shops = dutyShops(d).filter(s => stores.includes(s)); if (!shops.length) continue;
    const start = (d.created_at || '').slice(0, 10); // nothing counts as missed before the duty existed
    for (const o of dutyDates(d, addDays(a, -45), addDays(b, 45))) {
      if (o.due < start) continue;
      for (const st of shops) {
        const mv = moves.find(m => m.duty_id === d.id && m.from_on === o.due && m.store === st) || moves.find(m => m.duty_id === d.id && m.from_on === o.due && !m.store);
        if (mv && !mv.to_on) continue;
        const date = mv ? mv.to_on : openBefore(o.due);
        if (o.any ? (o.due < a || o.from > b) : (date < a || date > b)) continue;
        const log = logs.find(l => l.duty_id === d.id && l.store === st && l.due_on === o.due);
        out.push({ d, store: st, key: o.due, date, any: o.any, moved: !!mv || date !== o.due, log, late: !log && date < t });
      }
    }
  }
  return out.sort((x, y) => x.date.localeCompare(y.date) || x.d.category.localeCompare(y.d.category) || x.d.sort - y.d.sort);
}
// All-stores view: one chip per duty and day, with how many stores are done.
function groupOcc(occ) {
  const g = new Map();
  for (const o of occ) { const k = o.d.id + '|' + o.key + '|' + o.date; const x = g.get(k) || { ...o, store: '', all: [] }; x.all.push(o); g.set(k, x); }
  return [...g.values()].map(x => { const done = x.all.filter(o => o.log).length; return { ...x, n: x.all.length, nd: done, log: done === x.all.length ? x.all[0].log : null, late: x.all.some(o => o.late) }; });
}
const sopsOf = d => (S.dsops || []).filter(s => (d.sop_task_ids || []).includes(s.task_id));
const sopIcon = d => sopsOf(d).length ? '<span class="dsop" title="Has an SOP">SOP</span>' : '';
function dutyChip(o) {
  const spec = `${o.d.id}|${o.key}|${o.store}`, cat = o.d.category === 'Maintenance' ? 'maint' : 'emp';
  const cls = `dchip ${cat}${o.log ? ' done' : ''}${o.late ? ' late' : ''}`, drag = isAdmin() && !o.any ? ` draggable="true" data-drag="duty|${spec}"` : '';
  const lab = `${o.d.at_time ? `<span class="dtime">${esc(o.d.at_time)}</span> ` : ''}${esc(o.d.title)}${o.moved ? ' <span class="dmoved" title="Moved just this once">↷</span>' : ''}`;
  const box = o.store ? `<input type="checkbox" data-duty-check="${esc(spec)}"${o.log ? ' checked' : ''} aria-label="Done: ${esc(o.d.title)}">` : `<span class="dcount${o.nd === o.n ? ' ok' : ''}">${o.nd}/${o.n}</span>`;
  return `<div class="${cls}"${drag}>${box}<button type="button" class="dlabel" data-open-duty="${esc(spec)}" title="${esc(o.d.title)} · ${esc(o.d.category)}">${lab}${sopIcon(o.d)}</button></div>`;
}
function dutyStores() { const c = dutyPrefs(); return c.store ? [c.store] : isAdmin() ? shopList() : myShops(); }
function viewStores() {
  const c = dutyPrefs(), t = today(), wk = c.mode === 'week', stores = dutyStores(), allMode = !c.store;
  let days = [], title, first, lastD;
  if (wk) { for (let i = 0; i < 7; i++) days.push(addDays(c.week, i)); first = c.week; lastD = days[6];
    const a = parseDay(days[0]), b = parseDay(days[6]);
    title = `${a.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${b.toLocaleDateString('en-US', a.getMonth() === b.getMonth() ? { day: 'numeric' } : { month: 'short', day: 'numeric' })}, ${b.getFullYear()}`; }
  else { first = c.month + '-01'; lastD = `${c.month}-${pad(lastDay(+c.month.slice(0, 4), +c.month.slice(5, 7)))}`;
    const start = addDays(first, -((parseDay(first).getDay() + 6) % 7));
    for (let d = start; days.length < 42; d = addDays(d, 1)) { days.push(d); if (days.length >= 35 && days.length % 7 === 0 && d.slice(0, 7) > c.month) break; }
    title = parseDay(first).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }); }
  let occ = dutyOccurrences(days[0], days.at(-1), stores);
  if (allMode) occ = groupOcc(occ);
  const anyOcc = occ.filter(o => o.any && (wk || o.date.slice(0, 7) === c.month)), timed = occ.filter(o => !o.any);
  const byDay = {}; timed.forEach(o => (byDay[o.date] ||= []).push(o));
  let late = dutyOccurrences(addDays(first, -60), addDays(first, -1), stores).filter(o => o.late);
  if (allMode) late = groupOcc(late);
  const storeOpts = isAdmin() ? [['', 'All stores'], ...shopList().map(s => [s, s])] : myShops().map(s => [s, s]);
  const out = d => !wk && d.slice(0, 7) !== c.month, cap = wk ? 99 : 5;
  const shown = days.filter(d => (wk || d.slice(0, 7) === c.month) && (wk || byDay[d]));
  const seg = (k, opts) => `<div class="seg">${opts.map(([v, l]) => `<button type="button" data-dset="${k}" data-val="${esc(v)}" class="${c[k] === v ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>`;
  // Desktop month (audit Dec 21): weeks already behind us shrink and only show what is still undone.
  const pastWk = d => !wk && d < weekOf(t);
  const dayCell = d => { const its = (byDay[d] || []).filter(o => !pastWk(d) || !o.log);
    return `<div class="cal-day${out(d) ? ' out' : ''}${d === t ? ' today' : ''}${closedDay(d) ? ' closed' : ''}${pastWk(d) ? ' past-wk' : ''}" data-ddrop="${d}">${wk ? '' : `<div class="cal-num">${parseDay(d).getDate()}</div>`}${closedDay(d) ? '<span class="dclosed">Closed</span>' : ''}${its.slice(0, cap).map(dutyChip).join('')}${its.length > cap ? `<button type="button" class="cal-more" data-dday="${d}">+${its.length - cap} more</button>` : ''}</div>`; };
  return `<div class="toolbar cal-bar">
    <div class="seg"><button type="button" data-dnav="-1" aria-label="Previous">‹</button><button type="button" data-dnav="0">Today</button><button type="button" data-dnav="1" aria-label="Next">›</button></div>
    <h2 class="cal-title">${esc(title)}</h2>
    ${seg('mode', [['month', 'Month'], ['week', 'Week']])}
    ${isAdmin() ? '<button type="button" class="btn pri sm" data-act="new-duty">+ Add duty</button>' : ''}
  </div>
  <div class="toolbar cal-bar">
    ${seg('cat', [['all', 'Both'], ['Maintenance', 'Maintenance'], ['Employee', 'Employee']])}
    ${storeOpts.length > 1 ? seg('store', storeOpts) : `<span class="chip">${esc(stores[0] || 'No store assigned')}</span>`}
  </div>
  <div class="cal-key">${!wk && c.month === t.slice(0, 7) && weekOf(t) > first ? '<span class="tiny muted cal-pastnote">Past weeks only show what\'s still not done.</span>' : ''}<span class="dchip maint key">Maintenance</span><span class="dchip emp key">Employee</span><span class="dchip late key">Overdue</span>${isAdmin() ? '<span class="small muted">To move a duty, drag it to another day (on a phone, tap it and pick Move this one).</span>' : ''}${allMode ? '<span class="small muted">2/6 = stores done. Pick a store to check items off.</span>' : ''}</div>
  ${!stores.length ? '<div class="card empty">You aren\'t assigned to a store yet. Ask an admin.</div>' : ''}
  ${late.length ? `<div class="card cal-late"><div class="card-head"><h2>Overdue from earlier</h2><span class="chip bad">${late.length}</span></div><div class="cal-list">${late.map(o => `<div class="cal-li"><span class="muted small">${fmtDay(o.date)}</span>${dutyChip(o)}</div>`).join('')}</div></div>` : ''}
  ${anyOcc.length ? `<div class="card cal-anycard"><div class="card-head"><h2>Any day ${anyOcc.some(o => o.any === 'week') ? (anyOcc.some(o => o.any === 'month') ? 'this week or month' : 'this week') : 'this month'}</h2><span class="chip">${anyOcc.length}</span></div><div class="dany">${anyOcc.map(o => `<div class="cal-li"><span class="muted small">by ${fmtDay(o.date)}</span>${dutyChip(o)}</div>`).join('')}</div></div>` : ''}
  <div class="cal-grid${wk ? ' week' : ''}">${WD.map((d, i) => `<div class="cal-dow${wk && days[i] === t ? ' today' : ''}">${d}${wk ? ' ' + parseDay(days[i]).getDate() : ''}</div>`).join('')}${days.map(dayCell).join('')}</div>
  ${wk ? `<div class="cal-agenda">${shown.map(d => `<div class="cal-aday${d === t ? ' today' : ''}"><div class="cal-ahead">${parseDay(d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}${closedDay(d) ? ' · Closed' : ''}</div>${(byDay[d] || []).map(dutyChip).join('') || '<span class="tiny muted">Nothing</span>'}</div>`).join('')}</div>` : monthPhone(days, byDay, c, t)}`;
}
// Phone month view (Hudi, Dec 21): a real month grid with colored dots; tap a day to see its duties underneath.
function monthPhone(days, byDay, c, t) {
  const sel = c.sel && c.sel.slice(0, 7) === c.month ? c.sel : (t.slice(0, 7) === c.month ? t : c.month + '-01');
  const dot = o => `<i class="${o.late ? 'late' : o.log ? 'done' : o.d.category === 'Maintenance' ? 'maint' : 'emp'}"></i>`;
  const its = byDay[sel] || [];
  // On a phone the picked day's list comes first (CSS order), so today's duties are the first thing a manager sees.
  return `<div class="cal-aday mday"><div class="cal-ahead">${sel === t ? 'Today, ' : ''}${parseDay(sel).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}${closedDay(sel) ? ' · Closed' : ''}${sel !== t && t.slice(0, 7) === c.month ? ' <button type="button" class="btn sm ghost" data-dpick="' + t + '">Back to today</button>' : ''}</div>${its.map(dutyChip).join('') || '<span class="tiny muted">Nothing due this day.</span>'}</div>
    <div class="mgrid">${WD.map(w => `<div class="mdow">${w[0]}</div>`).join('')}${days.map(d => { const o = byDay[d] || [];
      return `<button type="button" class="mcell${d.slice(0, 7) !== c.month ? ' out' : ''}${d === t ? ' today' : ''}${d === sel ? ' sel' : ''}${closedDay(d) ? ' closed' : ''}" data-dpick="${d}" aria-label="${fmtDay(d)}: ${o.length} duties"><span class="mnum">${parseDay(d).getDate()}</span><span class="mdots">${o.slice(0, 4).map(dot).join('')}${o.length > 4 ? '<b>+</b>' : ''}</span></button>`; }).join('')}</div>`;
}
// Work view card for store managers: today's duties plus anything overdue in the last 30 days.
function storeTodayCard() {
  if (isAdmin() || !myShops().length) return '';
  const t = today(), c = dutyPrefs(), keep = c.cat; c.cat = 'all';
  const occ = dutyOccurrences(addDays(t, -30), t, myShops()).filter(o => !o.log && (o.date === t || o.late || (o.any && o.date >= t)));
  c.cat = keep;
  if (!occ.length) return '';
  return `<div class="card"><div class="card-head"><h2>Your store today</h2><span class="chip${occ.some(o => o.late) ? ' bad' : ''}">${occ.length}</span><button type="button" class="btn sm ghost" data-view="stores">Open calendar</button></div>
    <div class="cal-list">${occ.map(o => `<div class="cal-li"><span class="muted small">${o.date === t ? 'Today' : o.any ? 'by ' + fmtDay(o.date) : fmtDay(o.date)}</span>${dutyChip(o)}</div>`).join('')}</div></div>`;
}
const storeBadge = () => { if (isAdmin() || !myShops().length) return 0; const t = today(), c = dutyPrefs(), keep = c.cat; c.cat = 'all';
  const n = dutyOccurrences(addDays(t, -30), t, myShops()).filter(o => !o.log && (o.date === t || o.late)).length; c.cat = keep; return n; };
function dutyNav(n) { const c = dutyPrefs();
  if (n === 0) { c.week = weekOf(today()); c.month = today().slice(0, 7); }
  else if (c.mode === 'week') { c.week = addDays(c.week, 7 * n); c.month = c.week.slice(0, 7); }
  else { c.month = addMonths(c.month + '-01', n).slice(0, 7); c.week = weekOf(c.month + '-01'); }
  render(); }
const parseSpec = s => { const [id, key, store] = String(s).split('|'); return { d: duty(id), key, store: store || '' }; };
async function toggleDuty(spec, on) {
  const { d, key, store } = parseSpec(spec); if (!d || !store) return;
  try {
    if (on) { const row = await q(sb.from('store_duty_log').insert({ duty_id: d.id, store, due_on: key, done_by: S.me.id }).select().single()); S.dlog.push(row); toast('Done'); }
    else { await q(sb.from('store_duty_log').delete().eq('duty_id', d.id).eq('store', store).eq('due_on', key)); S.dlog = S.dlog.filter(l => !(l.duty_id === d.id && l.store === store && l.due_on === key)); toast('Unchecked'); }
  } catch (e) { toast(/row-level|policy/i.test(e.message) ? 'Only that store\'s manager or an admin can change this.' : e.message); }
  render();
}
function openDuty(spec) {
  const { d, key, store } = parseSpec(spec); if (!d) return; S.openDutySpec = spec;
  const t = today(), stores = store ? [store] : dutyShops(d).filter(s => dutyStores().includes(s));
  const mv = (S.dmoves || []).find(m => m.duty_id === d.id && m.from_on === key && (m.store === store || !m.store));
  const date = mv?.to_on || openBefore(key), sops = sopsOf(d), shifted = !mv && date !== key;
  const row = st => { const l = (S.dlog || []).find(x => x.duty_id === d.id && x.store === st && x.due_on === key);
    return `<div class="drow"><label class="check"><input type="checkbox" data-duty-check="${esc(`${d.id}|${key}|${st}`)}"${l ? ' checked' : ''}${isAdmin() || myShops().includes(st) ? '' : ' disabled'}> ${esc(st)}</label>
      <span class="small ${l ? 'muted' : date < t ? 'bad-t' : 'muted'}">${l ? `Done by ${esc(pname(l.done_by) || 'someone')} · ${fmtTs(l.done_at)}` : date < t ? 'Overdue' : 'Not done yet'}</span></div>`; };
  openModal(esc(d.title), `<div class="meta-grid">
      <div><span class="muted small">Calendar</span><div>${esc(d.category)}</div></div>
      <div><span class="muted small">Due</span><div>${parseDay(date).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}${d.at_time ? ', ' + esc(d.at_time) : ''}${mv ? ' <span class="small muted">(moved from ' + fmtDay(key) + ')</span>' : shifted ? ' <span class="small muted">(moved up from ' + fmtDay(key) + ', stores closed)</span>' : ''}</div></div>
      <div><span class="muted small">Repeats</span><div>${esc(dutyRepeat(d))}</div></div>
      <div><span class="muted small">Stores</span><div>${esc(d.stores?.length ? d.stores.join(', ') : 'Every store')}</div></div></div>
    ${d.details ? `<p>${esc(d.details)}</p>` : ''}
    <h3 class="small muted">SOP</h3>${sops.length ? sops.map(s => { const doc = (S.docs || []).find(x => x.url === s.url && x.body); return doc ? `<button type="button" class="btn sm" data-open-doc="${doc.id}">${esc(s.name || s.title)}</button>` : `<a class="btn sm" href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name || s.title)}</a>`; }).join(' ') : `<p class="small muted">${d.sop_task_ids?.length ? 'The how-to for this is still being written. ' + d.sop_task_ids.map(id => S.tasks.some(t => t.id === id) ? `<a href="#" data-open-task="${esc(id)}">See where it stands</a>` : '').filter(Boolean).slice(0, 1).join('') : 'No how-to linked yet.'}</p>`}
    <h3 class="small muted">${stores.length > 1 ? 'Stores' : 'Check off'}</h3>${stores.map(row).join('')}
    ${isAdmin() ? `<div class="btnrow"><button type="button" class="btn" data-duty-edit="${d.id}">Edit repeat</button>${d.freq !== 'weekly' || d.weekdays?.length ? `<button type="button" class="btn" data-duty-move="${esc(`${d.id}|${key}|${store}`)}">Move this one</button><button type="button" class="btn ghost" data-duty-skip="${esc(`${d.id}|${key}|${store}`)}">Skip this one</button>` : ''}${mv ? `<button type="button" class="btn ghost" data-duty-unmove="${esc(`${d.id}|${key}|${store}`)}">Put back on ${fmtDay(key)}</button>` : ''}</div>` : ''}`, null);
}
async function saveMove(d, key, store, to) {
  const del = sb.from('store_duty_moves').delete().eq('duty_id', d.id).eq('from_on', key);
  await q(store ? del.eq('store', store) : del.is('store', null));
  if (to !== key) await q(sb.from('store_duty_moves').insert({ duty_id: d.id, store: store || null, from_on: key, to_on: to }));
}
// Drag (or "Move this one") opens this: just this one, or change the repeat, like Google Calendar.
function moveDuty(spec, to) {
  const { d, key, store } = parseSpec(spec); if (!d || !isAdmin()) return;
  const pick = !to;
  // Plain words for the repeat choice, using the real days (audit Dec 21: "move the weekday" was unclear for duties on two days).
  const DAY = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const series = dest => { if (d.freq === 'weekly') { const from = wdOf(key), others = (d.weekdays || []).filter(w => w !== from).map(w => DAY[w] + 's');
      if (!dest || wdOf(dest) === from) return `Every week, from now on (pick a new day above)`;
      return `Every week, from now on: ${DAY[from]}s become ${DAY[wdOf(dest)]}s${others.length ? ` (${andList(others)} stay the same)` : ''}, at every store`; }
    return dest ? `Every time, from now on: the ${ord(+dest.slice(8))} of the month, at every store` : 'Every time, from now on (pick a new day above)'; };
  openModal('Move duty', `<p><b>${esc(d.title)}</b>, due ${fmtDay(key)}${to ? ' → ' + parseDay(to).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : ''}</p>
    ${pick ? F.date('to', 'Move to', key) : ''}
    <div class="field"><label>Change</label>
      <label class="check"><input type="radio" name="scope" value="once" checked> Just this one time${store ? ', at ' + esc(store) + ' only' : ', at every store'}</label>
      <label class="check"><input type="radio" name="scope" value="series"> <span data-series>${esc(series(to))}</span></label></div>`, async fd => {
    const dest = to || fd.get('to'); if (!dest) throw new Error('Pick a day.');
    if (fd.get('scope') === 'once') { await saveMove(d, key, store, dest); toast('Moved just this once'); return; }
    if (d.freq === 'weekly') { const from = wdOf(key), nw = wdOf(dest); const wds = [...new Set((d.weekdays || []).map(w => w === from ? nw : w))].sort();
      await q(sb.from('store_duties').update({ weekdays: wds }).eq('id', d.id)); }
    else await q(sb.from('store_duties').update({ month_day: +dest.slice(8) }).eq('id', d.id));
    toast('Repeat changed');
  }, { submitLabel: 'Move', onOpen: form => { if (form.to) form.to.addEventListener('change', () => { $('[data-series]', form).textContent = series(form.to.value); }); } });
}
async function skipDuty(spec) {
  const { d, key, store } = parseSpec(spec); if (!d || !confirm(`Skip "${d.title}" on ${fmtDay(key)}${store ? ' at ' + store : ' at every store'}?`)) return;
  try { const del = sb.from('store_duty_moves').delete().eq('duty_id', d.id).eq('from_on', key); await q(store ? del.eq('store', store) : del.is('store', null));
    await q(sb.from('store_duty_moves').insert({ duty_id: d.id, store: store || null, from_on: key, to_on: null })); closeModal(); toast('Skipped'); refresh(); } catch (e) { toast(e.message); }
}
async function unmoveDuty(spec) {
  const { d, key, store } = parseSpec(spec); if (!d) return;
  try { const mvs = (S.dmoves || []).filter(m => m.duty_id === d.id && m.from_on === key && (m.store === store || !m.store));
    for (const m of mvs) await q(sb.from('store_duty_moves').delete().eq('id', m.id)); closeModal(); toast('Put back'); refresh(); } catch (e) { toast(e.message); }
}
function dutyForm(id) {
  const d = duty(id) || { category: 'Maintenance', freq: 'weekly', weekdays: [], months: [], stores: [], sop_task_ids: [], month_day: 15, active: true };
  const sopTasks = S.tasks.filter(t => /^(SOP|Forms)\b/i.test(t.title) || (d.sop_task_ids || []).includes(t.id));
  const dayOpts = [['', 'Any day of the month'], ...Array.from({ length: 31 }, (_, i) => [String(i + 1), ord(i + 1)]), ['0', 'Last day']];
  const cbs = (name, opts, cur) => `<div class="also">${opts.map(([v, l]) => `<label class="check"><input type="checkbox" name="${name}" value="${esc(v)}"${cur.map(String).includes(String(v)) ? ' checked' : ''}> ${esc(l)}</label>`).join('')}</div>`;
  openModal(id ? 'Edit duty' : 'Add duty', `${F.text('title', 'Duty', d.title || '', 'required')}
    ${F.select('category', 'Calendar', DUTY_CATS, d.category, false)}
    ${F.select('freq', 'Repeats', DUTY_FREQS, d.freq, false)}
    <div class="field" data-for="weekly"><label>On (leave blank for any day that week)</label>${cbs('weekdays', WD.map((w, i) => [i, w]), d.weekdays || [])}</div>
    <div class="field" data-for="month"><label>Day of the month</label><select name="month_day">${dayOpts.map(([v, l]) => opt(v, l, d.month_day == null ? '' : String(d.month_day))).join('')}</select></div>
    <div class="field" data-for="months"><label>Months</label>${cbs('months', MON.map((m, i) => [i + 1, m]), d.months || [])}</div>
    <div class="field"><label>Stores (leave blank for every store)</label>${cbs('stores', shopList().map(s => [s, s]), d.stores || [])}</div>
    ${F.text('at_time', 'Time (optional, e.g. by 8 AM)', d.at_time || '')}
    ${F.area('details', 'Details (optional)', d.details || '')}
    <div class="field"><label>SOP</label>${sopTasks.length ? cbs('sop', sopTasks.map(t => [t.id, `${t.id} ${t.title.replace(/^SOP:\s*/i, '')}`]), d.sop_task_ids || []) : '<span class="small muted">No SOP tasks yet.</span>'}</div>
    ${F.check('active', 'Active (on the calendar)', d.active !== false)}`, async fd => {
    const freq = fd.get('freq'), md = fd.get('month_day'), months = fd.getAll('months').map(Number);
    if (['quarterly', 'twice a year', 'yearly'].includes(freq) && !months.length) throw new Error('Pick the months.');
    const row = { title: fd.get('title').trim(), category: fd.get('category'), freq, weekdays: freq === 'weekly' ? fd.getAll('weekdays').map(Number) : [],
      month_day: freq === 'weekly' || md === '' ? null : Number(md), months: freq === 'weekly' || freq === 'monthly' ? [] : months,
      stores: fd.getAll('stores'), at_time: nz(fd.get('at_time')), details: nz(fd.get('details')), sop_task_ids: fd.getAll('sop'), active: !!fd.get('active') };
    if (id) await q(sb.from('store_duties').update(row).eq('id', id)); else await q(sb.from('store_duties').insert({ ...row, sort: 100 + (S.duties || []).length }));
    toast(id ? 'Saved' : 'Added');
  }, { onOpen: form => { const sync = () => { const f = form.freq.value;
      $('[data-for=weekly]', form).hidden = f !== 'weekly'; $('[data-for=month]', form).hidden = f === 'weekly'; $('[data-for=months]', form).hidden = f === 'weekly' || f === 'monthly'; };
    form.freq.onchange = sync; sync(); } });
}
function dutyDayModal(d) {
  const c = dutyPrefs(); let occ = dutyOccurrences(d, d, dutyStores()).filter(o => !o.any); if (!c.store) occ = groupOcc(occ);
  openModal(parseDay(d).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }), `<div class="cal-list">${occ.map(dutyChip).join('')}</div>`, null);
}
document.addEventListener('click', e => {
  const ds = e.target.closest('[data-dset]'); if (ds) { const k = ds.dataset.dset; if (k === 'mode' || k === 'cat' || k === 'store') setDuty(k, ds.dataset.val); return; }
  const dn = e.target.closest('[data-dnav]'); if (dn) { dutyNav(+dn.dataset.dnav); return; }
  const dp = e.target.closest('[data-dpick]'); if (dp) { dutyPrefs().sel = dp.dataset.dpick; render(); return; }
  const od = e.target.closest('[data-open-duty]'); if (od) { openDuty(od.dataset.openDuty); return; }
  const dd = e.target.closest('[data-dday]'); if (dd) { dutyDayModal(dd.dataset.dday); return; }
  const de = e.target.closest('[data-duty-edit]'); if (de) { closeModal(); dutyForm(de.dataset.dutyEdit); return; }
  const dm = e.target.closest('[data-duty-move]'); if (dm) { closeModal(); moveDuty(dm.dataset.dutyMove); return; }
  const dk = e.target.closest('[data-duty-skip]'); if (dk) { skipDuty(dk.dataset.dutySkip); return; }
  const du = e.target.closest('[data-duty-unmove]'); if (du) { unmoveDuty(du.dataset.dutyUnmove); return; }
  if (e.target.closest('[data-act="new-duty"]')) { dutyForm(null); }
});
document.addEventListener('change', e => { const cb = e.target.closest?.('[data-duty-check]'); if (cb) { const inModal = !!cb.closest('.modal'); toggleDuty(cb.dataset.dutyCheck, cb.checked).then(() => { if (inModal) openDuty(S.openDutySpec); }); } });
document.addEventListener('dragover', e => { const day = e.target.closest?.('[data-ddrop]'); if (day && S.view === 'stores') { e.preventDefault(); $$('.cal-day.over').forEach(x => x !== day && x.classList.remove('over')); day.classList.add('over'); } });
document.addEventListener('drop', e => { const day = e.target.closest?.('[data-ddrop]'); if (!day) return; e.preventDefault(); day.classList.remove('over');
  const spec = e.dataTransfer.getData('text/plain'); if (!spec.startsWith('duty|')) return; const s = spec.slice(5);
  if (s.split('|')[1] === day.dataset.ddrop) return; moveDuty(s, day.dataset.ddrop); });
document.addEventListener('dragend', () => $$('.cal-day.over').forEach(x => x.classList.remove('over')));

/* ---------- routines ---------- */
// A missed routine asks which day it was really done, so a late check-off can go on the right date (audit Dec 21).
async function routineDone(id, on) {
  const r = S.routines.find(x => x.id === Number(id));
  if (!on && r && routineState(r).status.startsWith('MISSED')) {
    openModal(`${esc(r.name)}: when was it done?`, `${F.date('done_on', 'Done on', today())}<p class="tiny muted">It was due ${fmtDay(routineState(r).next)}. Pick the day it was actually done.</p>`,
      async fd => { const d = fd.get('done_on') || today(); if (d > today()) { toast('Pick today or an earlier day.'); return true; } await q(sb.from('routine_log').insert({ routine_id: Number(id), done_by: S.me.id, done_on: d })); toast('Logged for ' + fmtDay(d)); }, { submitLabel: 'Log it' });
    return;
  }
  try { await q(sb.from('routine_log').insert({ routine_id: Number(id), done_by: S.me.id, ...(on ? { done_on: on } : {}) })); toast('Logged'); refresh(); } catch (e) { toast(e.message); }
}
async function openRoutine(id) {
  const r = S.routines.find(x => x.id === Number(id)); if (!r) return;
  const st = routineState(r);
  const logs = await q(sb.from('routine_log').select('*').eq('routine_id', r.id).order('done_on', { ascending: false }).limit(20));
  openModal(esc(r.name), `
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px"><span class="chip">${esc(r.area)}</span><span class="chip">${esc(r.cadence)}</span>${r.kind === 'checkoff' ? flagChip(st.status) : '<span class="chip">Responsibility</span>'}</div>
    ${isAdmin() ? `${F.text('name', 'Routine', r.name, 'required')}
      <div class="fields three">${F.select('area', 'Area', ['Ops', 'Marketing', ...list('Area').filter(a => !['Ops', 'Marketing'].includes(a))], r.area, false)}${F.select('cadence', 'How often', list('Cadence'), r.cadence, false)}${F.select('kind', 'Kind', [['checkoff', 'Check off each time'], ['responsibility', 'Standing responsibility']], r.kind, false)}</div>
      <div class="fields two">${F.people('owner_id', 'Owner', r.owner_id)}${F.select('store', 'Store', list('Store'), r.store)}</div>${F.also(r.co_owner_ids)}
      ${F.area('note', 'Note', r.note)}${F.check('active', 'Active', r.active)}` : `<dl class="kv small"><dt>Owner</dt><dd>${esc(ownerOf(r) || '—')}</dd><dt>Note</dt><dd>${esc(r.note || '—')}</dd></dl>`}
    <div class="btnrow" style="margin-top:0"><button type="button" class="btn sm ghost" data-hide="routine:${r.id}">${isHidden('routine', r.id) ? 'Unhide' : 'Hide from my screens'}</button></div>
    ${r.kind === 'checkoff' ? `<div class="section"><span class="eyebrow">Recent check-offs</span>${logs.map(l => `<div class="act">${fmtDay(l.done_on)} · ${esc(pname(l.done_by))}${l.note ? ' · ' + esc(l.note) : ''}</div>`).join('') || '<div class="empty">Never logged.</div>'}</div>` : ''}`,
  isAdmin() ? async fd => {
    await q(sb.from('routines').update({ name: fd.get('name').trim(), area: fd.get('area'), cadence: fd.get('cadence'), kind: fd.get('kind'), owner_id: nz(fd.get('owner_id')), co_owner_ids: coOf(fd), store: nz(fd.get('store')), note: nz(fd.get('note')), active: !!fd.get('active'), updated_via: 'app' }).eq('id', r.id));
    toast('Saved');
  } : null);
}
function newRoutine() {
  openModal('Add routine', `${F.text('name', 'Routine', '', 'required')}
    <div class="fields three">${F.select('area', 'Area', ['Ops', 'Marketing', ...list('Area').filter(a => !['Ops', 'Marketing'].includes(a))], 'Ops', false)}${F.select('cadence', 'How often', list('Cadence'), 'Weekly', false)}${F.select('kind', 'Kind', [['checkoff', 'Check off each time'], ['responsibility', 'Standing responsibility']], 'checkoff', false)}</div>
    <div class="fields two">${F.people('owner_id', 'Owner', null)}${F.select('store', 'Store', list('Store'), null)}</div>${F.also([])}`, async fd => {
    await q(sb.from('routines').insert({ name: fd.get('name').trim(), area: fd.get('area'), cadence: fd.get('cadence'), kind: fd.get('kind'), owner_id: nz(fd.get('owner_id')), co_owner_ids: coOf(fd), store: nz(fd.get('store')) }));
    toast('Routine added');
  });
}

/* ---------- inbox ---------- */
async function inboxDecide(id, kind) {
  const i = S.inbox.find(x => x.id === id); if (!i) return;
  if (kind === 'dismiss') { try { await q(sb.from('inbox').update({ status: 'dismissed', decided_by: S.me.id, decided_at: new Date().toISOString() }).eq('id', id)); toast('Dismissed'); refresh(); } catch (e) { toast(e.message); } return; }
  const source = [i.mentioned_by, i.where_from, i.when_text].filter(Boolean).join(', ') + ` (via ${i.source})`;
  const sugg = String(i.suggested_owner || '').split(/\s*(?:\/|,|&|\+|\band\b)\s*/i).map(ownerByName).filter(Boolean);
  const pre = { title: i.text, owner_id: sugg[0] || null, co_owner_ids: sugg.slice(1), store: list('Store').includes(i.suggested_store) ? i.suggested_store : null, source, _inbox: id };
  kind === 'task' ? quickAdd(pre) : newProject(pre);
}

/* ---------- settings (people) ---------- */
function openSettings() {
  const ppl = S.people;
  openModal('Settings', `
    <div class="notice info">Signed in as <b>${esc(S.me.name)}</b> (${esc(S.me.email)}) · ${esc(S.me.role)}</div>
    <div class="btnrow" style="margin-top:0"><button type="button" class="btn sm" data-theme-toggle>Light / dark</button><button type="button" class="btn sm" data-change-pass>Change password</button><button type="button" class="btn sm" data-signout>Sign out</button></div>
    ${isAdmin() ? `<div class="section"><span class="eyebrow">Team</span>
      <p class="tiny muted" style="margin:0 0 6px">People with "Can log in" and an email can create an account with that email. Everyone listed can own tasks.</p>
      ${ppl.map(p => `<div class="cl"><span><b>${esc(p.name)}</b> ${p.title ? `<span class="tiny muted">${esc(p.title)}</span>` : ''}<br><span class="tiny muted">${p.is_group ? 'group · ' : ''}${esc(p.email || 'no email')} · ${p.role}${p.can_login ? ' · can log in' : ''}${p.stores?.length ? ' · ' + esc(p.stores.join(', ')) : ''}${p.slack_id ? ' · Slack ✓' : ''}${p.active ? '' : ' · inactive'}</span></span><button type="button" class="btn sm" data-edit-person="${p.id}">Edit</button></div>`).join('')}
      <button type="button" class="btn sm" data-edit-person="">Add person</button></div>` : ''}`, null, {
    onOpen: form => {
      $('[data-signout]', form).onclick = async () => { await sb.auth.signOut(); closeModal(); };
      $('[data-theme-toggle]', form).onclick = () => {
        const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
        const nxt = cur === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = nxt; try { localStorage.setItem('gw-theme', nxt); } catch {}
      };
      $('[data-change-pass]', form).onclick = () => changePassword();
      $$('[data-edit-person]', form).forEach(b => b.onclick = () => editPerson(b.dataset.editPerson));
    } });
}
function editPerson(id) {
  const p = S.people.find(x => x.id === id) || { name: '', email: '', role: 'user', can_login: false, title: '', active: true, stores: [] };
  openModal(id ? `Edit ${esc(p.name)}` : 'Add person', `
    <div class="fields two">${F.text('name', 'Name', p.name, 'required')}${F.text('title', 'Title', p.title)}</div>
    ${F.text('email', 'Email (for login)', p.email, 'type="email"')}
    <div class="fields two">${F.select('role', 'Access', [['user', 'User: sees what is assigned to them'], ['admin', 'Admin: sees everything']], p.role, false)}${F.text('slack_id', 'Slack member ID (for the 7 AM message)', p.slack_id || '', 'placeholder="U0…" autocomplete="off"')}</div>
    <div class="field"><label>Stores they manage (their Store calendar)</label><div class="also">${[...shopList(), ...(p.stores || []).filter(s => !shopList().includes(s))].map(s => `<label class="check"><input type="checkbox" name="stores" value="${esc(s)}" ${(p.stores || []).includes(s) ? 'checked' : ''}> ${esc(s)}</label>`).join('')}</div></div>
    <p class="tiny muted" style="margin:-4px 0 8px">Slack member ID: in Slack, open their profile, tap ⋮ (More), then Copy member ID.</p>
    ${F.check('can_login', 'Can log in', p.can_login)}${F.check('active', 'Active', p.active)}${F.check('is_group', 'This is a group, not one person (like Managers or Staff)', p.is_group)}`, async fd => {
    const sid = (fd.get('slack_id') || '').trim().toUpperCase();
    if (sid && !/^[UW][A-Z0-9]{6,}$/.test(sid)) { toast('That Slack member ID doesn\'t look right. It starts with U, like U0B255P8F47.'); return true; }
    const row = { name: fd.get('name').trim(), title: nz(fd.get('title')), email: nz((fd.get('email') || '').trim().toLowerCase()), role: fd.get('role'),
      stores: fd.getAll('stores'), slack_id: sid || null, is_group: !!fd.get('is_group'), can_login: !!fd.get('can_login'), active: !!fd.get('active') };
    if (id) await q(sb.from('people').update(row).eq('id', id)); else await q(sb.from('people').insert(row));
    toast('Saved');
  });
}
function changePassword() {
  openModal('Change password', `${F.text('p1', 'New password', '', 'type="password" minlength="6" required')}${F.text('p2', 'Again', '', 'type="password" minlength="6" required')}`, async fd => {
    if (fd.get('p1') !== fd.get('p2')) throw new Error('Passwords do not match');
    const { error } = await sb.auth.updateUser({ password: fd.get('p1') }); if (error) throw new Error(error.message); toast('Password changed');
  });
}

/* ---------- events ---------- */
document.addEventListener('click', e => {
  const fr = e.target.closest('[data-file-remove]');
  if (fr) { e.preventDefault(); e.stopPropagation();
    if (!confirm(`Remove "${fr.dataset.fileName}"? It moves to Google Drive's trash, where it can be restored for 30 days.`)) return;
    q(sb.rpc('remove_attachment', { aid: fr.dataset.fileRemove })).then(() => { fr.closest('[data-file-row]')?.remove(); toast('File removed'); if (S.view === 'project') refresh(); }).catch(err => toast(err.message));
    return; }
  const od = e.target.closest('[data-open-doc]'); if (od) { e.preventDefault(); openDoc(od.dataset.openDoc); return; }
  const hb = e.target.closest('[data-hide]'); if (hb) { e.stopPropagation(); toggleHidden(hb.dataset.hide); return; }
  if (e.target.closest('[data-notes-read]')) { q(sb.from('notifications').update({ read_at: new Date().toISOString() }).eq('person_id', S.me.id).is('read_at', null)).then(refresh).catch(err => toast(err.message)); return; }
  const nt = e.target.closest('[data-note]'); if (nt) { q(sb.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', nt.dataset.note)).catch(() => {}); S.notes = S.notes.filter(n => String(n.id) !== nt.dataset.note); if (nt.dataset.task) openTask(nt.dataset.task); else if (nt.dataset.proj) openProject(nt.dataset.proj); else refresh(); return; }
  const tg = e.target.closest('[data-toggle]'); if (tg) { e.stopPropagation(); const id = tg.dataset.toggle; S.openRows.has(id) ? S.openRows.delete(id) : S.openRows.add(id); render(); return; }
  const dn = e.target.closest('[data-done-task]'); if (dn) { e.stopPropagation(); e.preventDefault(); toggleDone(dn.dataset.doneTask); return; }
  const ws = e.target.closest('[data-wseg] button'); if (ws) { setWork(ws.closest('[data-wseg]').dataset.wseg, ws.dataset.val); return; }
  const ddp = e.target.closest('[data-dd-pick]'); if (ddp) { calPrefs()[ddp.dataset.ddPick] = ddp.dataset.val; closeDDs(); render(); return; }
  const ddb = e.target.closest('[data-dd]'); if (ddb) { const m = ddb.nextElementSibling; closeDDs(m); m.hidden = !m.hidden; ddb.setAttribute('aria-expanded', String(!m.hidden)); return; }
  if (!e.target.closest('.dd-menu')) closeDDs();
  const cn = e.target.closest('[data-cal-nav]'); if (cn) { calNav(+cn.dataset.calNav); return; }
  const cm = e.target.closest('[data-cal-mode]'); if (cm) { calPrefs().mode = cm.dataset.calMode; render(); return; }
  const om = e.target.closest('[data-open-mkt]'); if (om) { e.preventDefault(); openMkt(om.dataset.openMkt); return; }
  const am = e.target.closest('[data-add-mkt]'); if (am) { openMkt(null, { starts_on: am.dataset.addMkt }); return; }
  const mt = e.target.closest('[data-mkt-task]'); if (mt) { mktTask(mt.dataset.mktTask); return; }
  const md = e.target.closest('[data-mkt-del]'); if (md) { delMkt(md.dataset.mktDel); return; }
  const cp = e.target.closest('[data-copy]'); if (cp) { navigator.clipboard?.writeText(cp.dataset.copy).then(() => toast('Link copied'), () => toast(cp.dataset.copy)); return; }
  const cd = e.target.closest('[data-cal-day]'); if (cd) { calDayModal(cd.dataset.calDay); return; }
  const rv = e.target.closest('[data-rev]'); if (rv) { const L = S.revLists?.[+rv.dataset.rev]; if (L) openModal(`${esc(L.l)} <span class="chip">${L.items.length}</span>`, `<div class="rev-list">${listOr(L.items, L.row, 'Nothing here.')}</div>`); return; }
  const t = e.target.closest('[data-view]:not(body),[data-open-project],[data-open-task],[data-open-routine],[data-routine-done],[data-act],[data-seg] button,[data-inbox-task],[data-inbox-project],[data-inbox-dismiss]');
  if (!t) return;
  if (t.dataset.routineDone) { e.stopPropagation(); routineDone(t.dataset.routineDone); return; }
  if (t.dataset.view) { S.view = t.dataset.view; S.filters.q = ''; render(); window.scrollTo(0, 0); return; }
  if (t.dataset.openProject) { e.preventDefault(); openProject(t.dataset.openProject); return; }
  if (t.dataset.openTask) { openTask(t.dataset.openTask); return; }
  if (t.dataset.openRoutine) { openRoutine(t.dataset.openRoutine); return; }
  if (t.dataset.inboxTask) return inboxDecide(t.dataset.inboxTask, 'task');
  if (t.dataset.inboxProject) return inboxDecide(t.dataset.inboxProject, 'project');
  if (t.dataset.inboxDismiss) return inboxDecide(t.dataset.inboxDismiss, 'dismiss');
  if (t.closest('[data-seg]')) { S.filters[t.closest('[data-seg]').dataset.seg] = t.dataset.val; render(); return; }
  ({ 'new-project': () => newProject(), 'quick-add': () => quickAdd(), 'new-routine': () => newRoutine(), 'new-mkt': () => openMkt(null), 'new-doc': () => editDoc(null) })[t.dataset.act]?.();
});
document.addEventListener('change', e => { const k = e.target.dataset?.cal; if (!k) return; const c = calPrefs(); c[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; render(); });
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches?.('.row[data-open-doc]')) openDoc(e.target.dataset.openDoc); });
document.addEventListener('input', e => { if (e.target.id === 'q') { S.filters.q = e.target.value; S._focusQ = true; render(); } });
$('#fab').onclick = () => quickAdd();
// Board drag and drop (computer): drop a card on a column to change its Stage.
document.addEventListener('dragstart', e => { const c = e.target.closest?.('[data-drag]'); if (c) { e.dataTransfer.setData('text/plain', c.dataset.drag); c.classList.add('dragging'); } });
document.addEventListener('dragend', e => { e.target.closest?.('[data-drag]')?.classList.remove('dragging'); $$('.bcol.over').forEach(x => x.classList.remove('over')); });
document.addEventListener('dragover', e => { const col = e.target.closest('[data-drop]'); if (col) { e.preventDefault(); $$('.bcol.over').forEach(x => x !== col && x.classList.remove('over')); col.classList.add('over'); } });
document.addEventListener('drop', e => { const col = e.target.closest('[data-drop]'); if (!col) return; e.preventDefault(); col.classList.remove('over'); const spec = e.dataTransfer.getData('text/plain'); if (spec) moveStage(spec, col.dataset.drop); });
$('#btnRefresh').onclick = () => refresh().then(() => toast('Up to date'));
$('#btnSettings').onclick = () => openSettings();

/* ---------- auth ---------- */
const authMsg = (m, cls = '') => { const el = $('#authMsg'); el.textContent = m; el.className = 'msg ' + cls; };
$('#authForm').onsubmit = async e => {
  e.preventDefault();
  const { error } = await sb.auth.signInWithPassword({ email: $('#authEmail').value.trim(), password: $('#authPass').value });
  if (error) authMsg(error.message, 'err');
};
$('#btnSignup').onclick = async () => {
  const email = $('#authEmail').value.trim(), password = $('#authPass').value;
  if (!email || password.length < 6) { authMsg('Enter your email and a password of at least 6 characters, then tap Create account.', 'err'); return; }
  const { data, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } });
  if (error) authMsg(/team list|Database error/i.test(error.message) ? 'Use your @gatewaysubs.com email to create an account.' : error.message, 'err');
  else if (!data.session) authMsg('Check your email for a confirmation link, then come back and sign in.', 'ok');
};
$('#btnForgot').onclick = async () => {
  const email = $('#authEmail').value.trim(); if (!email) { authMsg('Type your email first.', 'err'); return; }
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  authMsg(error ? error.message : 'Check your email for a reset link.', error ? 'err' : 'ok');
};

// Sign-in fires several events at startup; load the app once, not once per event (audit, Dec 9).
let showing = null;
function showApp() { return showing ||= showApp_().finally(() => { showing = null; }); }
async function showApp_() {
  if (S.me) return;
  const { data: { user } } = await sb.auth.getUser();
  const me = await q(sb.from('people').select('*').eq('email', (user?.email || '').toLowerCase()).maybeSingle());
  if (!me || !me.can_login) { $('#appView').hidden = true; $('#authView').hidden = false; authMsg('You are signed in, but this email is not on the team list. Ask an admin.', 'err'); await sb.auth.signOut(); return; }
  S.me = me;
  // Store managers open straight to their Store calendar (audit Dec 21).
  if (me.role !== 'admin' && (me.stores || []).length) S.view = 'stores';
  $('#authView').hidden = true; $('#appView').hidden = false;
  await refresh();
  openFromHash();
}
// Links like .../gateway-tasks/#project/T-010 (used in Slack messages) open that project.
function openFromHash() {
  const m = decodeURIComponent(location.hash).match(/^#project\/(T-\d+)/i);
  if (m && S.me) { history.replaceState(null, '', location.pathname); openProject(m[1].toUpperCase()); }
}
window.addEventListener('hashchange', openFromHash);
function showAuth() { S.me = null; S.work = null; S.view = 'work'; S.pid = null; $('#appView').hidden = true; $('#authView').hidden = false; closeModal(); }

(async function init() {
  try { const th = localStorage.getItem('gw-theme'); if (th) document.documentElement.dataset.theme = th; } catch {}
  sb.auth.onAuthStateChange((ev, s) => {
    if (ev === 'PASSWORD_RECOVERY') { setTimeout(changePassword, 300); }
    if (s && !S.me) showApp();
    if (!s && S.me) showAuth();
  });
  const { data: { session } } = await sb.auth.getSession();
  if (session) await showApp(); else showAuth();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.me) refresh(); });
})();
