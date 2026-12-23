import { searchBranchRoot, treeRows, withContextDescendants } from './task-tree.js';
import { sortLists } from './list-order.js';
import { dateInput, dateOptions, matchesDate, postponedDue, postponeInterval, quickAdd, shift, smartSuggestions, today, validDate } from './dates.js';
import { openableTaskUrl, taskUrlLimit, taskUrls } from './task-url.js';

const $ = id => document.getElementById(id);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
const options = (values, selected) => values.map(([value, label]) =>
  '<option value="' + escape(value) + '"' + (value === selected ? ' selected' : '') + '>' + escape(label) + '</option>').join('');
const views = [
  ['all', 'All tasks', '▤'], ['today', 'Today', '◉'], ['tomorrow', 'Tomorrow', '◷'],
  ['week', 'This week', '▦'], ['overdue', 'Overdue', '◴'], ['none', 'No due date', '○']
];
const absoluteFilters = ['before', 'after', 'on'];
const viewsWithOverdue = ['today', 'tomorrow', 'week'];
const preferencesKey = 'localtodo.viewPreferences';
const darkSystem = matchMedia('(prefers-color-scheme: dark)');
let state = { tasks: [], lists: [], filters: [], zone: 'Europe/London' };
let view = 'all';
let status = 'active';
let searchStatus = 'active';
let dateType = 'any';
let filterDate = '';
let selected = null;
const checkedTasks = new Set();
const expandedBranches = new Set();
const filteredBranchChoices = new Map();
let showEmptyLists = false;
let noticeTimer;
let busy = false;
let stateTag;
let lastRenderedDay;
let remoteRefresh;
let detailsRefreshPending = false;
const base = () => today(state.zone);
const listById = id => state.lists.find(list => list.id === id);
const currentFilter = () => state.filters.find(filter => view === 'filter:' + filter.id);
const currentList = () => state.lists.find(list => view === 'list:' + list.id);
const listOptions = (selected, all = false) => options([
  ...(all ? [['', 'Any list']] : []), ...sortLists(state.lists).map(list => [list.id, list.name])
], selected);
const dateSelection = selected => options(Object.entries(dateOptions), selected);
const searching = () => !!$('search').value.trim();
const globalSearch = () => $('search-scope').value === 'all' && searching();
const taskStatus = () => searching() ? searchStatus : status;

function applyTheme() {
  const theme = $('theme').value;
  const dark = theme === 'dark' || (theme === 'system' && darkSystem.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]').content = dark ? '#192535' : '#eff5fb';
}

function restorePreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem(preferencesKey)) ?? {};
    if (views.some(([key]) => key === saved.view) || /^(?:list|filter):[\w-]+$/.test(saved.view ?? '')) {
      view = saved.view;
    }
    if (['active', 'done', 'all'].includes(saved.status)) status = saved.status;
    if (Object.hasOwn(dateOptions, saved.dateType)) dateType = saved.dateType;
    if (validDate(saved.filterDate)) filterDate = saved.filterDate;
    showEmptyLists = saved.showEmptyLists === true;
    // Older versions saved "all" automatically, so start those searches with the new default.
    if (['active', 'done', 'all'].includes(saved.searchResultStatus)) searchStatus = saved.searchResultStatus;
    $('search-scope').value = saved.searchScope === 'view' ? 'view' : 'all';
    if (['light', 'dark', 'system'].includes(saved.theme)) $('theme').value = saved.theme;
    if (Array.isArray(saved.expandedBranches)) {
      for (const id of saved.expandedBranches) if (typeof id === 'string') expandedBranches.add(id);
    }
    if (typeof saved.search === 'string') $('search').value = saved.search;
    const grouping = saved.grouping ?? localStorage.getItem('localtodo.taskGrouping');
    $('group-by').value = grouping === 'list' ? 'list' : 'date';
  } catch { /* Keep defaults when browser storage cannot be read. */ }
}

function savePreferences() {
  try {
    localStorage.setItem(preferencesKey, JSON.stringify({
      view, status, dateType, filterDate, showEmptyLists,
      grouping: $('group-by').value, search: $('search').value, searchResultStatus: searchStatus,
      searchScope: $('search-scope').value, theme: $('theme').value, expandedBranches: [...expandedBranches]
    }));
  } catch { /* Preferences still apply for this open page. */ }
}

async function api(path, method = 'GET', body) {
  const response = await fetch('/api/' + path, method === 'GET' ? {} : {
    method, headers: { 'Content-Type': 'application/json' }, body: body instanceof Blob ? body : JSON.stringify(body ?? {})
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'Request failed.');
  return result;
}

function notice(message) {
  $('notice').textContent = message;
  $('notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 4500);
}

async function refresh(full, signal) {
  const response = await fetch('/api/state', {
    cache: 'no-store', signal, headers: stateTag ? { 'If-None-Match': stateTag } : {}
  });
  if (signal?.aborted) return;
  if (response.status === 304) {
    if (full || base() !== lastRenderedDay) render(full);
    if (detailsRefreshPending && canRefreshDetails()) renderDetails();
    return;
  }
  const next = await response.json();
  if (!response.ok) throw new Error(next.error ?? 'Could not refresh tasks.');
  if (signal?.aborted) return;
  state = next;
  stateTag = response.headers.get('ETag');
  if ((view.startsWith('list:') && !currentList()) || (view.startsWith('filter:') && !currentFilter())) {
    view = 'all';
    status = 'active';
    checkedTasks.clear();
  }
  const refreshDetails = full || (signal && canRefreshDetails());
  detailsRefreshPending = !!selected && !refreshDetails;
  render(refreshDetails);
}

function refreshRemote(reportError = false) {
  if (busy || remoteRefresh) return;
  const controller = new AbortController();
  remoteRefresh = controller;
  refresh(false, controller.signal).catch(error => {
    if (reportError && !controller.signal.aborted) notice(error.message);
  }).finally(() => {
    if (remoteRefresh === controller) remoteRefresh = null;
  });
}

async function run(action, full = true) {
  if (busy) return;
  busy = true;
  remoteRefresh?.abort();
  remoteRefresh = null;
  document.body.setAttribute('aria-busy', 'true');
  try {
    await action();
    await refresh(full);
  } catch (error) {
    notice(error.message);
    return;
  } finally {
    document.body.removeAttribute('aria-busy');
    busy = false;
  }
}

function fitsStatus(task, selectedStatus) {
  return selectedStatus === 'all' || !!task.completedAt === (selectedStatus === 'done');
}

function fitsQuery(task, query) {
  const haystack = [task.title, task.notes, ...(task.tags ?? []).flatMap(tag => [tag, '#' + tag])].join(' ').toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every(word => haystack.includes(word));
}

function visibleTasks(key, selectedStatus, withSearch = false) {
  const now = base();
  const list = state.lists.find(item => key === 'list:' + item.id);
  const filter = state.filters.find(item => key === 'filter:' + item.id);
  const viewDate = views.some(item => item[0] === key) && key !== 'all' ? key : 'any';
  const search = withSearch ? $('search').value : '';
  const acrossViews = withSearch && globalSearch();
  const includeOverdue = viewsWithOverdue.includes(viewDate);
  return state.tasks.filter(task => fitsStatus(task, selectedStatus) &&
    (!list || task.listId === list.id) &&
    (!filter?.listId || task.listId === filter.listId) &&
    (!filter?.priority || String(task.priority) === filter.priority) &&
    (!filter?.query || fitsQuery(task, filter.query)) &&
    (matchesDate(task.due, filter?.dateType ?? viewDate, now, filter?.date) ||
      (includeOverdue && !task.completedAt && matchesDate(task.due, 'overdue', now))) &&
    (!withSearch || (fitsQuery(task, search) &&
      (acrossViews || matchesDate(task.due, absoluteFilters.includes(dateType) && !filterDate ? 'any' : dateType, now, filterDate)))));
}

function navItem(key, name, icon, count) {
  return '<button class="nav-item" data-view="' + escape(key) + '" aria-current="' + (key === view) + '">' +
    (icon ? '<span class="nav-symbol" aria-hidden="true">' + icon + '</span>' : '') +
    '<span class="nav-name">' + escape(name) +
    '</span>' + (count ? '<span class="count">' + count + '</span>' : '') + '</button>';
}

function renderNav() {
  $('views').innerHTML = views.map(([key, name, icon]) => navItem(key, name, icon, visibleTasks(key, 'active').length)).join('');
  const occupied = new Set(state.tasks.map(task => task.listId));
  $('manage-lists').hidden = state.lists.length === 0;
  const emptyControl = $('empty-lists');
  emptyControl.hidden = state.lists.every(list => occupied.has(list.id));
  emptyControl.textContent = showEmptyLists ? 'Hide empty lists' : 'Show empty lists';
  emptyControl.setAttribute('aria-pressed', String(showEmptyLists));
  $('lists').innerHTML = sortLists(state.lists).filter(list => showEmptyLists || occupied.has(list.id)).map(list =>
    navItem('list:' + list.id, list.name, '',
      visibleTasks('list:' + list.id, 'active').length)).join('');
  $('filters').innerHTML = state.filters.map(filter => navItem('filter:' + filter.id, filter.name, '◇',
    visibleTasks('filter:' + filter.id, filter.status).length)).join('');
}

function dateLabel(due) {
  const now = base();
  if (due === now) return 'Today';
  if (due === shift(now, 1)) return 'Tomorrow';
  return new Intl.DateTimeFormat(undefined, {
    timeZone: 'UTC', day: 'numeric', month: 'short', ...(due.slice(0,4) !== now.slice(0,4) ? { year: 'numeric' } : {})
  }).format(new Date(due));
}

function checkbox(task) {
  return '<label class="toggle"><input type="checkbox" data-toggle="' + escape(task.id) + '" aria-label="' +
    (task.completedAt ? 'Reopen ' : 'Complete ') + escape(task.title) + '"' + (task.completedAt ? ' checked' : '') + '></label>';
}

function selectionCheckbox(task) {
  return '<label class="toggle"><input type="checkbox" data-select-task="' + escape(task.id) +
    '" aria-label="Select ' + escape(task.title) + '"' + (checkedTasks.has(task.id) ? ' checked' : '') + '></label>';
}

function renderSelection() {
  const tasks = state.tasks.filter(task => checkedTasks.has(task.id));
  $('selection-tools').hidden = tasks.length === 0;
  $('selection-count').textContent = tasks.length + ' selected';
  $('complete-selection').hidden = !tasks.some(task => !task.completedAt);
  $('reopen-selection').hidden = !tasks.some(task => task.completedAt);
  $('postpone-selection').hidden = !tasks.some(task => task.due && !task.completedAt);
}

function completionChanges(ids, completed) {
  if (!completed) return { completed };
  const children = new Map();
  for (const task of state.tasks) {
    if (!children.has(task.parentId)) children.set(task.parentId, []);
    children.get(task.parentId).push(task.id);
  }
  const affected = new Set(ids);
  for (const id of affected) {
    for (const childId of children.get(id) ?? []) affected.add(childId);
  }
  const files = state.tasks.flatMap(task =>
    affected.has(task.id) && !task.completedAt ? task.attachments ?? [] : []);
  if (!files.length) return { completed };
  const description = files.length === 1 ? 'the attached file' : 'the ' + files.length + ' attached files';
  const remove = confirm('Delete ' + description + '? Choose OK to delete or Cancel to keep. The task selection will be completed either way.');
  return remove ? { completed, deleteAttachmentIds: files.map(file => file.id) } : { completed };
}

function changeSelection(change) {
  const ids = state.tasks.filter(task => checkedTasks.has(task.id) &&
    (change.completed === undefined || !!task.completedAt !== change.completed)).map(task => task.id);
  if (!ids.length) return;
  run(async () => {
    const changes = change.completed === undefined ? change : completionChanges(ids, change.completed);
    await api('tasks/bulk', 'PATCH', { ids, ...changes });
    if (change.completed !== undefined) for (const id of ids) checkedTasks.delete(id);
    notice(change.completed === undefined ? 'Priority updated.' : change.completed ? 'Tasks completed.' : 'Tasks reopened.');
  });
}

function parentPath(task, byId) {
  const names = [];
  const seen = new Set([task.id]);
  let parent = byId.get(task.parentId);
  while (parent && !seen.has(parent.id)) {
    names.push(parent.title);
    seen.add(parent.id);
    parent = byId.get(parent.parentId);
  }
  return names.reverse().join(' / ');
}

function taskRow(task, byId, branch, progress, groupedByList) {
  const list = listById(task.listId);
  const trail = [groupedByList ? null : list?.name, branch?.depth ? null : parentPath(task, byId),
    ...(task.tags ?? []).map(tag => '#' + tag)].filter(Boolean).join(' · ');
  const total = progress?.total ?? 0;
  const summary = total ? (total - progress.done) + ' of ' + total + ' left to do' : '';
  const expander = branch?.hasChildren ? '<button class="branch-toggle icon" type="button" data-branch="' +
    escape(task.id) + '" aria-expanded="' + branch.expanded + '" aria-label="' +
    (branch.expanded ? 'Collapse subtasks of ' : 'Expand subtasks of ') + escape(task.title) +
    '"><span aria-hidden="true">›</span></button>' :
    branch ? '<span class="branch-spacer" aria-hidden="true"></span>' : '';
  const priority = [1, 2, 3].includes(task.priority) ? task.priority : null;
  return '<div class="task-swipe" data-task-id="' + escape(task.id) + '">' +
    '<div class="swipe-label" aria-hidden="true"><span class="swipe-complete">✓ Complete</span><span class="swipe-postpone">◷ Postpone</span></div>' +
    '<div class="task-row' + (selected === task.id ? ' selected' : '') + (checkedTasks.has(task.id) ? ' checked' : '') + (task.completedAt ? ' done' : '') + '"' +
    (priority ? ' data-priority="' + priority + '" title="Priority ' + priority + '"' : '') +
    (branch ? ' data-depth="' + Math.min(branch.depth, 4) + '"' : '') + '>' +
    expander + selectionCheckbox(task) + '<button class="task-open" data-open="' + escape(task.id) + '"><span><span class="task-name">' +
    escape(task.title) + '</span>' + (trail ? '<span class="task-list-name">' + escape(trail) + '</span>' : '') +
    (summary ? '<span class="branch-summary">' + summary + '</span>' : '') +
    (priority ? '<span class="visually-hidden">Priority ' + priority + '</span>' : '') + '</span>' +
    '<span class="task-meta' + (!task.completedAt && task.due && task.due < base() ? ' overdue' : '') + '">' +
    (task.recurrence ? '<span aria-label="Repeats" title="Repeats">↻</span> ' : '') +
    (task.due ? escape(dateLabel(task.due)) : '') + '</span></button></div></div>';
}

function bindTaskSwipes(container) {
  let gesture;
  let ignoreClickUntil = 0;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

  function reset(row) {
    delete row.dataset.swipe;
    row.classList.remove('swipe-dragging', 'swipe-ready');
    row.style.removeProperty('--swipe-x');
  }

  container.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch' || !event.isPrimary || busy || $('dialog').open) return;
    const row = event.target.closest('.task-swipe');
    if (!row || event.target.closest('.toggle, .branch-toggle')) return;
    const task = state.tasks.find(item => item.id === row.dataset.taskId);
    if (!task || task.completedAt) return;
    ignoreClickUntil = 0;
    const width = row.clientWidth;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, row, task, width,
      threshold: Math.min(108, Math.max(60, width * 0.23)), distance: 0, dragging: false };
  });

  container.addEventListener('pointermove', event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const { row, task, threshold } = gesture;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.dragging) {
      if (Math.abs(dy) > 8 && Math.abs(dy) >= Math.abs(dx)) {
        gesture = null;
        return;
      }
      if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.35) return;
      gesture.dragging = true;
      row.classList.add('swipe-dragging');
    }
    gesture.distance = dx < 0 && !task.due ? 0 : dx;
    const offset = Math.sign(gesture.distance) * Math.min(Math.abs(gesture.distance), threshold + 36);
    if (offset) row.dataset.swipe = offset > 0 ? 'complete' : 'postpone';
    else delete row.dataset.swipe;
    row.classList.toggle('swipe-ready', Math.abs(gesture.distance) >= threshold);
    row.style.setProperty('--swipe-x', offset + 'px');
  });

  function finish(event) {
    if (!gesture || event.pointerId !== gesture.id) return;
    const { row, task, width, threshold, distance, dragging } = gesture;
    gesture = null;
    if (!dragging) return;
    ignoreClickUntil = performance.now() + 400;
    row.classList.remove('swipe-dragging');
    if (event.type !== 'pointerup' || Math.abs(distance) < threshold || busy || !row.isConnected) {
      reset(row);
      return;
    }
    const current = state.tasks.find(item => item.id === task.id);
    if (!current || current.completedAt || (distance < 0 && !current.due)) {
      reset(row);
      return;
    }
    if (distance < 0) {
      reset(row);
      postponeDialog([current], false);
      return;
    }
    row.style.setProperty('--swipe-x', width + 'px');
    run(async () => {
      if (!reducedMotion.matches) await new Promise(resolve => setTimeout(resolve, 180));
      await api('tasks/' + task.id, 'PATCH', completionChanges([task.id], true));
      checkedTasks.delete(task.id);
      notice('Task completed.');
    }).finally(() => reset(row));
  }

  container.addEventListener('pointerup', finish);
  container.addEventListener('pointercancel', finish);
  container.addEventListener('click', event => {
    if (event.detail && performance.now() < ignoreClickUntil) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
}

function dueDateGroups(tasks, now, groupTask = task => task) {
  const tomorrow = shift(now, 1);
  const groups = new Map([['Overdue', []], ['Today', []], ['Tomorrow', []], ['Upcoming', []],
    ['No due date', []], ['Completed', []]]);
  for (const task of tasks) {
    const { completedAt, due } = groupTask(task);
    const group = completedAt ? 'Completed' : !due ? 'No due date' : due < now ? 'Overdue' :
      due === now ? 'Today' : due === tomorrow ? 'Tomorrow' : 'Upcoming';
    groups.get(group).push(task);
  }
  return [...groups];
}

function listGroups(tasks) {
  const groups = new Map(state.lists.map(list => [list.id, []]));
  const unassigned = [];
  for (const task of tasks) (groups.get(task.listId) ?? unassigned).push(task);
  return [...sortLists(state.lists).map(list => [list.name, groups.get(list.id)]), ['No list', unassigned]];
}

function filteredTree() {
  return (view !== 'all' && !currentList()) || dateType !== 'any' || !!$('search').value.trim();
}

function renderTasks() {
  const byId = new Map(state.tasks.map(task => [task.id, task]));
  const resultStatus = taskStatus();
  const visible = visibleTasks(globalSearch() ? 'all' : view, resultStatus, true);
  visible.sort((a, b) => Number(!!a.completedAt) - Number(!!b.completedAt) ||
    (a.due ?? '9999').localeCompare(b.due ?? '9999') || (a.priority || 4) - (b.priority || 4) ||
    a.title.localeCompare(b.title));
  const groupedByList = $('group-by').value === 'list';
  const hasSearch = searching();
  const showUndatedChildren = ['today', 'tomorrow', 'week', 'overdue'].includes(view) &&
    dateType === 'any' && !hasSearch;
  const showContext = hasSearch || showUndatedChildren;
  const hierarchical = groupedByList || showContext;
  const matchingIds = new Set(visible.map(task => task.id));
  const groups = groupedByList ? listGroups(visible) : dueDateGroups(visible, base(),
    hasSearch ? task => searchBranchRoot(task, matchingIds, byId, parent => fitsStatus(parent, resultStatus)) : undefined);
  const progress = new Map();
  const contextByParent = new Map();
  if (hierarchical) {
    for (const task of state.tasks) {
      const { parentId, completedAt } = task;
      if (!parentId) continue;
      const tally = progress.get(parentId) ?? { total: 0, done: 0 };
      tally.total++;
      if (completedAt) tally.done++;
      progress.set(parentId, tally);
      if ((hasSearch || (showUndatedChildren && !task.due)) &&
          !matchingIds.has(task.id) && fitsStatus(task, resultStatus)) {
        if (!contextByParent.has(parentId)) contextByParent.set(parentId, []);
        contextByParent.get(parentId).push(task);
      }
    }
  }
  const filtered = filteredTree();
  const sections = groups.filter(([, tasks]) => tasks.length).map(([name, tasks]) => {
    if (!hierarchical) return [name, tasks.map(task => ({ task }))];
    const branchTasks = showContext ? withContextDescendants(tasks, contextByParent) : tasks;
    const matchingAncestors = new Set();
    if (showContext) {
      const branchIds = new Set(branchTasks.map(task => task.id));
      for (const task of tasks) {
        let parentId = task.parentId;
        while (branchIds.has(parentId) && !matchingAncestors.has(parentId)) {
          matchingAncestors.add(parentId);
          parentId = byId.get(parentId)?.parentId;
        }
      }
    }
    return [name, treeRows(branchTasks, id => {
      if (!filtered) return expandedBranches.has(id);
      return filteredBranchChoices.get(id) ??
        (!showContext || matchingAncestors.has(id) || expandedBranches.has(id));
    })];
  });
  const visibleIds = new Set(sections.flatMap(([, rows]) => rows.map(({ task }) => task.id)));
  for (const id of checkedTasks) if (!visibleIds.has(id)) checkedTasks.delete(id);
  renderSelection();
  const html = sections.map(([name, rows]) =>
    '<section class="group"><h2>' + escape(name) + '</h2><div class="rows">' +
    rows.map(row => taskRow(row.task, byId, hierarchical ? row : null, progress.get(row.task.id), groupedByList)).join('') +
    '</div></section>').join('');
  $('task-list').innerHTML = html || '<div class="empty"><strong>No tasks here</strong><p>' +
    (view === 'all' && status === 'active' && dateType === 'any' && !$('search').value
      ? 'Add a task to get started.' : 'Tasks matching this view will appear here.') + '</p></div>';
}

function render(full = true) {
  lastRenderedDay = base();
  renderNav();
  const list = currentList();
  const filter = currentFilter();
  const searchingAll = globalSearch();
  $('heading').textContent = searchingAll ? 'Search results' : list?.name ?? filter?.name ?? views.find(item => item[0] === view)?.[1] ?? 'All tasks';
  $('calendar-date').textContent = new Intl.DateTimeFormat(undefined, {
    timeZone: state.zone, weekday: 'long', day: 'numeric', month: 'long'
  }).format(new Date());
  $('edit-view').hidden = searchingAll || !(filter || list);
  for (const tab of document.querySelectorAll('[data-status]')) {
    tab.setAttribute('aria-pressed', tab.dataset.status === taskStatus());
  }
  $('date-filter').innerHTML = dateSelection(dateType);
  $('date-filter').hidden = searchingAll;
  $('filter-date').hidden = searchingAll || !absoluteFilters.includes(dateType);
  $('filter-date').value = filterDate;
  renderTasks();
  if (full) renderDetails();
  else {
    const task = state.tasks.find(item => item.id === selected);
    if (task && $('details').dataset.taskId === task.id) renderAttachmentFiles(task);
  }
}

function bindSmartAdd(input, listId) {
  const menu = document.createElement('div');
  menu.id = input.id + '-suggestions';
  menu.className = 'smart-suggestions';
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', 'Smart Add suggestions');
  menu.hidden = true;
  input.after(menu);
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', menu.id);
  input.setAttribute('aria-expanded', 'false');
  let suggestions;
  let active = -1;

  function close() {
    suggestions = null;
    active = -1;
    menu.hidden = true;
    menu.replaceChildren();
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function highlight(index) {
    active = index;
    for (const [number, option] of [...menu.children].entries()) {
      option.setAttribute('aria-selected', String(number === index));
    }
    const option = menu.children[index];
    input.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  }

  function accept(index) {
    const { start, end, options } = suggestions;
    const completion = options[index].value;
    const space = input.value[end] === ' ' ? '' : ' ';
    if (input.value.length - (end - start) + completion.length + space.length > input.maxLength) return;
    input.setRangeText(completion + space, start, end, 'end');
    if (!space) input.setSelectionRange(input.selectionEnd + 1, input.selectionEnd + 1);
    input.focus();
    close();
  }

  function update() {
    if (input.selectionStart !== input.selectionEnd) return close();
    const lists = state.lists.filter(list => !listId || list.id === listId).map(list => list.name);
    const tags = state.tasks.flatMap(task => task.tags ?? []);
    suggestions = smartSuggestions(input.value, input.selectionStart, lists, tags);
    if (!suggestions) return close();
    active = -1;
    input.removeAttribute('aria-activedescendant');
    menu.innerHTML = suggestions.options.map(({ label, kind }, index) =>
      '<div role="option" aria-selected="false" id="' + menu.id + '-' + index + '" data-index="' + index +
      '"><strong>' + escape(label) + '</strong><span>' + escape(kind) + '</span></div>').join('');
    menu.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  input.addEventListener('input', event => { if (!event.isComposing) update(); });
  input.addEventListener('compositionend', update);
  input.addEventListener('click', update);
  input.addEventListener('blur', close);
  input.form.addEventListener('submit', close);
  menu.addEventListener('pointerdown', event => event.preventDefault());
  menu.addEventListener('click', event => {
    const option = event.target.closest('[role="option"]');
    if (suggestions && option) accept(Number(option.dataset.index));
  });
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      close();
      return;
    }
    if (!suggestions && event.key === 'ArrowDown') update();
    if (!suggestions) return;
    if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      const length = suggestions.options.length;
      const next = event.key === 'ArrowDown' ? active + 1 : active < 0 ? length - 1 : active - 1;
      highlight((next + length) % length);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if ((event.key === 'Enter' && active >= 0) || (event.key === 'Tab' && !event.shiftKey)) {
      event.preventDefault();
      accept(Math.max(active, 0));
    }
  });
}

function field(label, control) {
  return '<label>' + label + control + '</label>';
}

function splitLines(value) {
  return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

function taskUrlField(url, index) {
  const label = index === 1 ? 'Task URL' : 'Task URL ' + index;
  const link = openableTaskUrl(url);
  return '<div class="task-url-row">' +
    field(label, '<input type="url" name="urls" inputmode="url" autocomplete="off" maxlength="' +
      taskUrlLimit + '" placeholder="https://example.com" value="' + escape(url) + '">') +
    (link ? '<a class="task-link" target="_blank" rel="noopener noreferrer" href="' + escape(link) +
      '" aria-label="Click here to open link ' + index + '">click here to open link</a>' : '') +
    '</div>';
}

function renderTaskUrlFields(container, urls = []) {
  container.innerHTML = (urls.length ? urls : ['']).map((url, index) => taskUrlField(url, index + 1)).join('') +
    '<button class="quiet add-task-url" type="button" aria-label="Add another URL">+</button>';
  const add = container.lastElementChild;
  add.onclick = () => {
    const index = container.querySelectorAll('input').length + 1;
    add.insertAdjacentHTML('beforebegin', taskUrlField('', index));
    add.previousElementSibling.querySelector('input').focus();
  };
}

function openMoveTask(task) {
  const byId = new Map(state.tasks.map(item => [item.id, item]));
  const parent = byId.get(task.parentId);
  const excluded = new Set([task.id]);
  const children = new Map();
  for (const item of state.tasks) {
    if (!children.has(item.parentId)) children.set(item.parentId, []);
    children.get(item.parentId).push(item.id);
  }
  for (const id of excluded) {
    for (const childId of children.get(id) ?? []) excluded.add(childId);
  }
  const candidates = state.tasks.filter(item => !item.completedAt && item.id !== task.parentId && !excluded.has(item.id))
    .map(item => [item.id, [listById(item.listId)?.name, parentPath(item, byId), item.title].filter(Boolean).join(' / ')])
    .sort((a, b) => a[1].localeCompare(b[1]));
  const actions = [['', 'Choose a destination']];
  if (parent?.parentId && !byId.get(parent.parentId)?.completedAt) actions.push(['up', 'Move up one level']);
  if (task.parentId) actions.push(['top', 'Make top-level']);
  openDialog('Move task',
    '<p class="hint">' + escape(task.title) + '</p>' +
    field('Find a parent task', '<input type="search" id="parent-search" placeholder="Search by task or list">') +
    field('Destination', '<select name="destination" required>' + options([...actions, ...candidates], '') + '</select>'),
    async form => {
      const destination = form.elements.destination.value;
      const parentId = destination === 'top' ? null : destination === 'up' ? parent.parentId : destination;
      const edit = $('edit-task');
      const hasDraft = edit.dataset.initialValues !== JSON.stringify(formValues(edit)) || $('subtask-title')?.value;
      if (hasDraft && !confirm('Move this task and discard your unsaved changes?')) return;
      await api('tasks/' + task.id, 'PATCH', { parentId });
      $('dialog').close();
      notice('Task moved.');
    }, 'Move task');
  const search = $('parent-search');
  const destination = search.form.elements.destination;
  search.oninput = () => {
    const query = search.value.trim().toLowerCase();
    destination.innerHTML = options([...actions, ...candidates.filter(([, name]) => name.toLowerCase().includes(query))], '');
  };
}

function taskStatistics(task, open) {
  const formatter = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium', timeStyle: 'short', timeZone: state.zone
  });
  const timestamp = (value, fallback) => {
    if (!value || !Number.isFinite(Date.parse(value))) return fallback;
    return '<time datetime="' + escape(value) + '">' + escape(formatter.format(new Date(value))) + '</time>';
  };
  return '<details class="task-stats"' + (open ? ' open' : '') + '><summary>Statistics</summary><dl>' +
    '<dt>Created</dt><dd>' + timestamp(task.createdAt, 'Unknown') + '</dd>' +
    '<dt>Postponements recorded</dt><dd>' + escape(task.postponeCount ?? 0) + '</dd>' +
    '<dt>Completed</dt><dd>' + timestamp(task.completedAt, 'Not completed') + '</dd>' +
    '</dl></details>';
}

function renderAttachmentFiles(task) {
  const list = $('attachment-list');
  if (!list) return;
  const files = task.attachments ?? [];
  const signature = JSON.stringify(files);
  if (list.dataset.files === signature) return;
  list.dataset.files = signature;
  list.hidden = !files.length;
  list.innerHTML = files.map(file => {
    const url = '/api/tasks/' + task.id + '/attachments/' + file.id;
    const preview = file.imageMime ? '<img src="' + url + '" alt="" loading="lazy">' : '';
    return '<li><a href="' + url + '" data-preview-attachment>' +
      preview + '<span>' + escape(file.name) + '</span></a>' +
      '<button type="button" class="danger" data-remove-attachment="' + escape(file.id) +
      '" aria-label="Remove ' + escape(file.name) + '">Remove</button></li>';
  }).join('');
  list.onclick = async event => {
    const link = event.target.closest('[data-preview-attachment]');
    if (link && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      try { await previewAttachment(task.id, link); }
      catch (error) { notice(error.message); }
      return;
    }
    const button = event.target.closest('[data-remove-attachment]');
    const file = files.find(item => item.id === button?.dataset.removeAttachment);
    if (busy || !file || !confirm('Permanently remove “' + file.name + '” from this task?')) return;
    run(async () => {
      await api('tasks/' + task.id + '/attachments/' + file.id, 'DELETE');
      if (document.activeElement === button) $('attachment-files')?.focus();
      notice('Attachment removed.');
    }, false);
  };
}

async function previewAttachment(taskId, link) {
  const response = await fetch(link.href, { method: 'HEAD' });
  if (selected !== taskId) return;
  if (!response.ok) throw new Error('Could not open the attachment.');
  if (!response.headers.get('Content-Disposition')?.startsWith('inline')) {
    window.location.assign(link.href);
    return;
  }

  const dialog = $('attachment-preview');
  if (dialog.open || $('dialog').open) return;
  const name = link.textContent.trim();
  const image = response.headers.get('Content-Type')?.startsWith('image/');
  const viewer = document.createElement(image ? 'img' : 'iframe');
  if (image) viewer.alt = name;
  else viewer.title = name;
  viewer.src = link.href;
  $('attachment-preview-title').textContent = name;
  $('attachment-preview-content').replaceChildren(viewer);
  $('download-attachment-preview').href = link.href + '?download=1';
  dialog.showModal();
}

$('close-attachment-preview').onclick = () => $('attachment-preview').close();
$('attachment-preview').onclose = () => $('attachment-preview-content').replaceChildren();

async function uploadAttachments(task, files) {
  let uploaded = 0;
  for (const file of files) {
    try {
      const response = await fetch('/api/tasks/' + task.id + '/attachments', {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
        body: file
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(result?.error ?? 'Upload failed (HTTP ' + response.status + ').');
      }
      uploaded++;
    } catch (error) {
      notice(file.name + ': ' + error.message + ' ' + uploaded + ' of ' + files.length + ' files uploaded.');
      return;
    }
  }
  notice(uploaded === 1 ? 'File attached.' : uploaded + ' files attached.');
}

function bindAttachmentUpload(task) {
  const section = $('task-attachments');
  const input = $('attachment-files');
  const upload = files => {
    if (files.length) run(() => uploadAttachments(task, files), false);
  };
  input.onchange = () => {
    const files = Array.from(input.files);
    input.value = '';
    upload(files);
  };

  let dragDepth = 0;
  const hasFiles = event => Array.from(event.dataTransfer?.types ?? []).includes('Files');
  section.ondragenter = event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth++;
    section.classList.toggle('attachment-dragover', !busy);
  };
  section.ondragover = event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
  };
  section.ondragleave = () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) section.classList.remove('attachment-dragover');
  };
  section.ondrop = event => {
    dragDepth = 0;
    section.classList.remove('attachment-dragover');
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (!busy) upload(Array.from(event.dataTransfer.files));
  };
}

function renderDetails() {
  detailsRefreshPending = false;
  const panel = $('details');
  const task = state.tasks.find(item => item.id === selected);
  const statsOpen = !panel.hidden && panel.dataset.taskId === task?.id && panel.querySelector('.task-stats')?.open;
  panel.hidden = !task;
  if (!task) return;
  panel.dataset.taskId = task.id;
  const repeat = task.recurrence;
  const parent = state.tasks.find(item => item.id === task.parentId);
  const children = state.tasks.filter(item => item.parentId === task.id);
  panel.innerHTML = '<div class="detail-header"><h2>Task details</h2><button class="icon" id="close-detail" aria-label="Close task details">×</button></div>' +
    '<div class="detail-task-actions">' +
    (parent ? '<button class="quiet" data-open="' + escape(parent.id) + '">Parent · ' + escape(parent.title) + '</button>' : '') +
    '<button class="quiet" type="button" id="move-task">Move task</button></div>' +
    '<form id="edit-task" class="fields">' +
    field('Task name', '<input name="title" required maxlength="240" value="' + escape(task.title) + '">') +
    field('List', '<select name="listId"' + (task.parentId ? ' disabled' : '') + '>' + listOptions(task.listId) + '</select>') +
    '<div class="due-field"><label for="task-due">Due date</label><div class="due-control">' +
    '<input name="due" id="task-due" placeholder="tod, tom or YYYY-MM-DD" value="' + escape(task.due) + '">' +
    '<span class="due-calendar"><span class="calendar-icon" aria-hidden="true"></span>' +
    '<input type="date" id="task-due-picker" aria-label="Pick due date" value="' + escape(task.due) + '">' +
    '</span></div></div>' +
    field('Priority', '<select name="priority">' + options([['0','None'],['1','High'],['2','Medium'],['3','Low']], String(task.priority)) + '</select>') +
    field('Repeat', '<select name="mode" id="repeat-mode">' + options([
      ['', 'Does not repeat'], ['every','Every (from due date)'], ['after','After completion']
    ], repeat?.mode ?? '') + '</select>') +
    '<div class="field-row" id="repeat-fields"' + (repeat ? '' : ' hidden') + '>' +
    field('Interval', '<input name="interval" type="number" min="1" max="999" required value="' + (repeat?.interval ?? 1) + '">') +
    field('Unit', '<select name="unit">' + options([['day','Days'],['week','Weeks'],['month','Months'],['year','Years']], repeat?.unit ?? 'week') + '</select>') +
    '</div>' +
    '<div class="field-row" id="repeat-pattern" hidden>' +
    field('Weekday', '<select name="weekday">' + options([['', 'Same day as due date'],
      ...['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((day, index) => [String(index), day])
    ], String(repeat?.weekday ?? '')) + '</select>') +
    '<div id="repeat-ordinal" hidden>' + field('Week of month', '<select name="ordinal">' +
      options([['1','First'],['2','Second'],['3','Third'],['4','Fourth'],['5','Fifth'],['-1','Last']],
        String(repeat?.ordinal ?? 1)) + '</select>') + '</div></div>' +
    (task.importedRepeat ? '<p class="hint">Review imported repeat rule: ' + escape(task.importedRepeat) + '</p>' : '') +
    field('Tags', '<textarea name="tags" rows="1" placeholder="One tag per line">' + escape((task.tags ?? []).join('\n')) + '</textarea>') +
    '<div class="task-url-fields" id="detail-url-fields"></div>' +
    field('Notes', '<textarea name="notes" rows="3">' + escape(task.notes) + '</textarea>') +
    '<div class="action-row"><button class="primary" type="submit">Save changes</button>' +
    '<button type="button" class="danger" id="delete-task">Delete</button></div></form>' +
    '<section class="subtasks"><h3>Subtasks</h3>' +
    children.map(child => '<div class="subtask-line">' + checkbox(child) + '<button data-open="' +
      escape(child.id) + '">' + escape(child.title) + '</button></div>').join('') +
    (task.completedAt ? '' : '<form class="subtask-form" id="new-subtask"><input id="subtask-title" name="title" required maxlength="260" autocomplete="off" aria-label="New subtask" placeholder="Add a subtask"><button class="quiet">Add</button></form>') +
    '</section><section class="task-attachments" id="task-attachments"><h3>Attachments</h3><ul id="attachment-list" hidden></ul>' +
    '<label for="attachment-files">Add files</label><input type="file" id="attachment-files" multiple>' +
    '<p class="hint"><span class="attachment-drop-hint">You can also drop files here. </span>Up to 20 MiB per file.</p></section>' + taskStatistics(task, statsOpen);
  renderAttachmentFiles(task);
  bindAttachmentUpload(task);
  const edit = $('edit-task');
  renderTaskUrlFields($('detail-url-fields'), taskUrls(task));
  const { mode, unit, weekday, due } = edit.elements;
  const picker = $('task-due-picker');
  picker.addEventListener('click', () => {
    try { picker.showPicker?.(); }
    catch { /* Let the native date control handle the click. */ }
  });
  due.addEventListener('input', () => { picker.value = dateInput(due.value, base()) ?? ''; });
  picker.addEventListener('change', () => { due.value = picker.value; });
  function repeatFields() {
    $('repeat-fields').hidden = !mode.value;
    const weekdayPattern = mode.value === 'every' && ['week', 'month'].includes(unit.value);
    $('repeat-pattern').hidden = !weekdayPattern;
    weekday.disabled = !weekdayPattern;
    $('repeat-ordinal').hidden = !weekdayPattern || unit.value !== 'month' || weekday.value === '';
  }
  for (const control of [mode, unit, weekday]) control.addEventListener('change', repeatFields);
  repeatFields();
  const initial = formValues(edit);
  edit.dataset.initialValues = JSON.stringify(initial);
  $('close-detail').onclick = closeDetail;
  $('move-task').onclick = () => openMoveTask(task);
  $('edit-task').onsubmit = event => {
    event.preventDefault();
    const values = formValues(event.currentTarget);
    const payload = { title: values.title, due: values.due, listId: values.listId ?? task.listId,
      notes: values.notes, priority: Number(values.priority), tags: splitLines(values.tags) };
    if (JSON.stringify(values.urls) !== JSON.stringify(initial.urls)) payload.urls = values.urls;
    if (values.mode || task.recurrence) {
      payload.recurrence = values.mode ? { mode: values.mode, unit: values.unit, interval: Number(values.interval) } : null;
      if (payload.recurrence && values.weekday) {
        payload.recurrence.weekday = Number(values.weekday);
        if (values.unit === 'month') payload.recurrence.ordinal = Number(values.ordinal);
        else payload.recurrence.weekStart = repeat?.weekStart ?? 1;
      }
    }
    // Save only fields edited in this pane, so a stale draft cannot undo an unrelated device change.
    for (const key of ['title', 'due', 'listId', 'notes', 'priority', 'tags']) {
      if (values[key] === initial[key]) delete payload[key];
    }
    if (['mode', 'unit', 'interval', 'weekday', 'ordinal'].every(key => values[key] === initial[key])) {
      delete payload.recurrence;
    }
    run(async () => {
      if (Object.keys(payload).length) await api('tasks/' + task.id, 'PATCH', payload);
      notice('Task saved.');
    });
  };
  $('delete-task').onclick = () => {
    if (!confirm('Delete this task and all its subtasks?')) return;
    run(async () => { await api('tasks/' + task.id, 'DELETE'); selected = null; notice('Task deleted.'); });
  };
  if ($('subtask-title')) bindSmartAdd($('subtask-title'), task.listId);
  if ($('new-subtask')) $('new-subtask').onsubmit = event => {
    event.preventDefault();
    const values = formValues(event.currentTarget);
    run(async () => {
      const payload = quickAdd(values.title, base(), state.lists);
      if (payload.listId && payload.listId !== task.listId) throw new Error('Subtasks use their parent’s list.');
      await api('tasks', 'POST', { ...payload, listId: task.listId, parentId: task.id });
      notice('Subtask added.');
    });
  };
}

function closeDetail() {
  const opener = [...document.querySelectorAll('.task-open')].find(button => button.dataset.open === selected);
  selected = null;
  renderDetails();
  document.querySelector('.task-row.selected')?.classList.remove('selected');
  (opener ?? $('quick-title')).focus();
}

function formValues(form) {
  const data = new FormData(form);
  const values = Object.fromEntries(data);
  if (data.has('urls')) values.urls = data.getAll('urls').map(url => url.trim()).filter(Boolean);
  return values;
}

function canRefreshDetails() {
  const edit = $('edit-task');
  if (!selected) return false;
  if (!edit || !state.tasks.some(task => task.id === selected)) return true;
  return !$('details').contains(document.activeElement) && !$('subtask-title')?.value &&
    edit.dataset.initialValues === JSON.stringify(formValues(edit));
}

function closeMenu() {
  $('sidebar').classList.remove('open');
  $('menu').setAttribute('aria-expanded', 'false');
}

function showView(key) {
  checkedTasks.clear();
  view = key;
  status = currentFilter()?.status ?? 'active';
  dateType = 'any';
  filterDate = '';
  $('search').value = '';
  selected = null;
  savePreferences();
  closeMenu();
  render();
  refreshRemote(true);
}

function openDialog(title, body, save, submitText = 'Save', remove) {
  const form = $('dialog-form');
  form.innerHTML = '<div class="dialog-header"><h2 id="dialog-title">' + escape(title) +
    '</h2><button type="button" class="icon" id="close-dialog" aria-label="Close dialog">×</button></div>' +
    '<div class="fields">' + body + '<div class="action-row"><button class="primary">' +
    submitText + '</button>' + (remove ? '<button class="danger" type="button" id="remove-view">Delete</button>' : '') + '</div></div>';
  const dialog = $('dialog');
  dialog.setAttribute('aria-labelledby', 'dialog-title');
  const close = $('close-dialog');
  close.onclick = () => dialog.close();
  close.addEventListener('touchend', event => {
    const touch = event.changedTouches[0];
    const bounds = close.getBoundingClientRect();
    if (!event.cancelable || event.touches.length || event.changedTouches.length !== 1 ||
        touch.clientX < bounds.left || touch.clientX > bounds.right ||
        touch.clientY < bounds.top || touch.clientY > bounds.bottom) return;
    // Dismiss before Safari's synthesized click, including when the keyboard is open.
    event.preventDefault();
    dialog.close();
  }, { passive: false });
  form.onsubmit = event => {
    event.preventDefault();
    run(() => save(form));
  };
  if (remove) $('remove-view').onclick = () => run(remove);
  if (dialog.open) close.focus();
  else dialog.showModal();
}

const postponeOptions = ['1 day', '2 days', '3 days', '1 week', '2 weeks', '1 month', '1 year'];

function actionTasks() {
  return state.tasks.filter(task => checkedTasks.size ? checkedTasks.has(task.id) : task.id === selected);
}

function openDueDate() {
  if (busy) return;
  const tasks = actionTasks();
  if (!tasks.length) return;
  const firstDue = tasks[0].due;
  const initial = tasks.every(task => task.due === firstDue) ? firstDue : '';
  openDialog('Change due date',
    field('Due date', '<input id="change-due-date" name="due" type="date" required autofocus value="' + escape(initial) + '">'),
    async form => {
      await api('tasks/bulk', 'PATCH', { ids: tasks.map(task => task.id), due: formValues(form).due });
      $('dialog').close();
      notice(tasks.length === 1 ? 'Due date updated.' : 'Due date updated for ' + tasks.length + ' tasks.');
    });
  const picker = $('change-due-date');
  try { picker.showPicker?.(); }
  catch { /* The native date field remains usable if the browser blocks the popup. */ }
}

function tasksToPostpone() {
  return actionTasks().filter(task => task.due && !task.completedAt);
}

async function postponeTasks(tasks, value) {
  const { updated } = await api('tasks/bulk', 'PATCH', { ids: tasks.map(task => task.id), postpone: value });
  notice(updated === 1 ? 'Task postponed.' : updated + ' tasks postponed.');
}

function postponeDialog(tasks, focusInterval = matchMedia('(hover: hover) and (pointer: fine)').matches &&
  !matchMedia('(max-width: 660px)').matches) {
  const now = base();
  const dueDates = [...new Set(tasks.map(task => task.due))];
  function preview(value) {
    const interval = postponeInterval(value);
    if (!interval) return '';
    const dates = dueDates.map(due => postponedDue(due, interval, now));
    if (dates.some(date => !date)) return 'Date out of range';
    dates.sort();
    const first = dates[0];
    const last = dates.at(-1);
    return first === last ? dateLabel(first) : dateLabel(first) + ' – ' + dateLabel(last);
  }

  openDialog('Postpone by',
    field('Interval', '<input id="postpone-value" name="interval" placeholder="e.g. 2 weeks" maxlength="20" autocomplete="off"' +
      (focusInterval ? ' autofocus' : '') + '>') +
    '<div class="postpone-options">' + postponeOptions.map(value =>
      '<button type="button" data-interval="' + value + '"><span>' + value + '</span><span class="hint">' +
      escape(preview(value)) + '</span></button>').join('') +
    '</div><p class="hint" id="postpone-preview" aria-live="polite" hidden></p>',
    async form => {
      const input = form.elements.interval;
      if (!postponeInterval(input.value)) {
        input.setCustomValidity('Enter an interval such as 3 weeks or 2 years.');
        input.reportValidity();
        return;
      }
      await postponeTasks(tasks, input.value);
      $('dialog').close();
    }, 'Postpone');
  const input = $('postpone-value');
  const form = input.form;
  const choices = [...form.querySelectorAll('[data-interval]')];
  input.addEventListener('input', () => {
    input.setCustomValidity('');
    const query = input.value.trim().toLowerCase();
    for (const choice of choices) choice.hidden = !choice.dataset.interval.startsWith(query);
    const custom = $('postpone-preview');
    custom.textContent = preview(query);
    custom.hidden = !custom.textContent || choices.some(choice => choice.dataset.interval === query);
  });
  for (const choice of choices) choice.onclick = () => {
    input.value = choice.dataset.interval;
    input.setCustomValidity('');
    form.requestSubmit();
  };
}

function openPostpone(oneDay = false) {
  if (busy) return;
  const tasks = tasksToPostpone();
  if (!tasks.length) {
    notice('Select an active task with a due date.');
    return;
  }
  if (oneDay) run(() => postponeTasks(tasks, '1 day'));
  else postponeDialog(tasks);
}

function manageLists() {
  const lists = sortLists(state.lists);
  openDialog('Manage lists',
    field('List', '<select name="listId" required>' + options([
      ['', 'Choose a list'], ...lists.map(list => [list.id, list.name])
    ], '') + '</select>'),
    form => {
      const list = listById(formValues(form).listId);
      if (!list) throw new Error('This list no longer exists.');
      listDialog(list);
    }, 'Edit list');
}

function listDialog(list) {
  const isDefault = list?.id === 'inbox';
  openDialog(list ? 'Edit list' : 'New list',
    field('Name', '<input name="name" required maxlength="240" value="' + escape(list?.name) + '">') +
    (isDefault ? '<p class="hint">New tasks without a list and tasks from deleted lists go here.</p>' : ''),
    async form => {
      const saved = await api('lists' + (list ? '/' + list.id : ''), list ? 'PATCH' : 'POST', formValues(form));
      view = 'list:' + saved.id;
      status = 'active';
      savePreferences();
      $('dialog').close();
      closeMenu();
    }, list ? 'Save changes' : 'Create list', list && !isDefault && (async () => {
      const destination = listById('inbox')?.name ?? 'Inbox';
      if (!confirm('Delete this list? Any tasks in it will move to “' + destination + '”.')) return;
      await api('lists/' + list.id, 'DELETE');
      if (currentList()?.id === list.id) {
        view = 'list:inbox';
        savePreferences();
      }
      $('dialog').close();
      notice('List deleted.');
    }));
}

function filterDialog(filter) {
  const chosen = filter?.dateType ?? dateType;
  openDialog(filter ? 'Edit smart list' : 'New smart list',
    field('Name', '<input name="name" required maxlength="240" value="' + escape(filter?.name) + '">') +
    field('Search text', '<input name="query" maxlength="240" value="' + escape(filter?.query ?? $('search').value) + '">') +
    field('List', '<select name="listId">' + listOptions(filter?.listId ?? currentList()?.id ?? '', true) + '</select>') +
    field('Due date', '<select name="dateType" id="smart-date-type">' + dateSelection(chosen) + '</select>') +
    '<div id="smart-date"' + (absoluteFilters.includes(chosen) ? '' : ' hidden') + '>' +
    field('Date', '<input type="date" name="date" value="' + escape(filter?.date ?? filterDate) + '">') + '</div>' +
    '<div class="field-row">' +
    field('Status', '<select name="status">' + options([['active','Active'],['done','Completed'],['all','All']], filter?.status ?? status) + '</select>') +
    field('Priority', '<select name="priority">' + options([['','Any'],['0','None'],['1','High'],['2','Medium'],['3','Low']], filter?.priority ?? '') + '</select>') +
    '</div>',
    async form => {
      const saved = await api('filters' + (filter ? '/' + filter.id : ''), filter ? 'PATCH' : 'POST', formValues(form));
      view = 'filter:' + saved.id;
      status = saved.status;
      dateType = 'any';
      filterDate = '';
      $('search').value = '';
      savePreferences();
      $('dialog').close();
      closeMenu();
    }, filter ? 'Save changes' : 'Create smart list', filter && (async () => {
      if (!confirm('Delete this smart list?')) return;
      await api('filters/' + filter.id, 'DELETE');
      view = 'all';
      status = 'active';
      savePreferences();
      $('dialog').close();
    }));
  $('smart-date-type').onchange = event => { $('smart-date').hidden = !absoluteFilters.includes(event.target.value); };
}

$('import').onclick = () => openDialog('Import from Remember The Milk',
  '<p class="hint">Choose the JSON file from RTM Account settings → Export → Download Export.</p>' +
  field('RTM export', '<input type="file" required name="export" accept=".json,application/json">') +
  '<p id="import-report" class="hint" role="status" hidden></p>',
  async form => {
    const file = formValues(form).export;
    const status = $('import-report');
    const submit = form.querySelector('button.primary');
    status.textContent = 'Importing tasks…';
    status.hidden = false;
    submit.disabled = true;
    let report;
    try {
      report = await api('import/rtm', 'POST', file);
    } catch (error) {
      status.textContent = error.message;
      return;
    } finally {
      submit.disabled = false;
    }
    const duplicates = report.skipped - report.completed - report.trashed - report.archived - report.inactiveParent;
    $('import-report').textContent = [
      'Imported ' + report.tasks + ' task(s), ' + report.lists + ' list(s) and ' + report.filters + ' smart list(s).',
      report.completed ? 'Skipped ' + report.completed + ' completed task(s).' : '',
      report.trashed ? 'Skipped ' + report.trashed + ' trashed or deleted task(s).' : '',
      report.archived ? 'Skipped ' + report.archived + ' task(s) in archived or deleted lists.' : '',
      report.inactiveParent ? 'Skipped ' + report.inactiveParent + ' subtask(s) under excluded parents.' : '',
      duplicates ? 'Skipped ' + duplicates + ' previously imported or duplicate task(s).' : '',
      report.restoredUrls ? 'Restored URLs on ' + report.restoredUrls + ' previously imported task(s).' : '',
      report.repairedRepeats ? 'Restored repeats on ' + report.repairedRepeats + ' previously imported task(s).' : '',
      ...report.warnings
    ].filter(Boolean).join('\n');
    $('import-report').hidden = false;
  }, 'Import tasks');

$('menu').onclick = () => {
  const open = $('sidebar').classList.toggle('open');
  $('menu').setAttribute('aria-expanded', String(open));
};
$('empty-lists').onclick = () => {
  showEmptyLists = !showEmptyLists;
  savePreferences();
  renderNav();
};
$('postpone-selection').onclick = () => openPostpone();
$('complete-selection').onclick = () => changeSelection({ completed: true });
$('reopen-selection').onclick = () => changeSelection({ completed: false });
$('clear-selection').onclick = () => { checkedTasks.clear(); renderTasks(); };
$('selection-priority').onchange = event => {
  if (event.target.value !== '') changeSelection({ priority: Number(event.target.value) });
  event.target.value = '';
};
$('new-list').onclick = () => listDialog();
$('manage-lists').onclick = manageLists;
$('new-filter').onclick = () => filterDialog();
$('edit-view').onclick = () => currentFilter() ? filterDialog(currentFilter()) : listDialog(currentList());
bindSmartAdd($('quick-title'));
const quickUrlFields = $('quick-url-field');
renderTaskUrlFields(quickUrlFields);
function showQuickUrl(show) {
  quickUrlFields.hidden = !show;
  quickUrlFields.disabled = !show;
  $('quick-url-toggle').setAttribute('aria-expanded', String(show));
}
$('quick-url-toggle').onclick = () => {
  const show = quickUrlFields.hidden;
  showQuickUrl(show);
  if (show) quickUrlFields.querySelector('input').focus();
};
$('focus-add').onclick = () => $('quick-title').focus();
bindTaskSwipes($('task-list'));
$('theme').onchange = () => { applyTheme(); savePreferences(); };
darkSystem.addEventListener('change', applyTheme);
$('search').oninput = $('search-scope').onchange = () => {
  filteredBranchChoices.clear();
  savePreferences();
  render(false);
};
$('group-by').onchange = () => {
  savePreferences();
  renderTasks();
};
$('date-filter').onchange = event => {
  dateType = event.target.value;
  savePreferences();
  render(false);
};
$('filter-date').onchange = event => {
  filterDate = event.target.value;
  savePreferences();
  renderTasks();
};
$('quick').onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const payload = quickAdd($('quick-title').value, base(), state.lists);
    const { urls } = formValues(event.currentTarget);
    if (urls?.length) {
      payload.urls = [...taskUrls(payload), ...urls];
      delete payload.url;
    }
    if (!payload.due && view === 'today') payload.due = base();
    if (!payload.due && view === 'tomorrow') payload.due = shift(base(), 1);
    payload.listId ||= currentList()?.id || currentFilter()?.listId || 'inbox';
    await api('tasks', 'POST', payload);
    $('quick-title').value = '';
    renderTaskUrlFields(quickUrlFields);
    showQuickUrl(false);
    $('quick-title').focus();
    notice('Task added.');
  }, false);
};
document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.view) showView(button.dataset.view);
  if (button.dataset.status) {
    if (searching()) searchStatus = button.dataset.status;
    else status = button.dataset.status;
    savePreferences();
    render(false);
  }
  if (button.dataset.branch) {
    const id = button.dataset.branch;
    const expand = button.getAttribute('aria-expanded') === 'false';
    if (filteredTree()) {
      filteredBranchChoices.set(id, expand);
    } else {
      if (expand) expandedBranches.add(id);
      else expandedBranches.delete(id);
      savePreferences();
    }
    renderTasks();
    $('task-list').querySelector('[data-branch="' + CSS.escape(id) + '"]')?.focus();
  }
  if (button.dataset.open) {
    selected = button.dataset.open;
    renderTasks();
    renderDetails();
    $('close-detail')?.focus();
  }
});
document.addEventListener('change', event => {
  const { selectTask, toggle } = event.target.dataset;
  if (selectTask) {
    const checkbox = event.target;
    if (checkbox.checked) checkedTasks.add(selectTask);
    else checkedTasks.delete(selectTask);
    checkbox.closest('.task-row').classList.toggle('checked', checkbox.checked);
    renderSelection();
    return;
  }
  if (!toggle) return;
  const completed = event.target.checked;
  event.target.checked = !completed;
  run(async () => {
    await api('tasks/' + toggle, 'PATCH', completionChanges([toggle], completed));
    notice(completed ? 'Task completed.' : 'Task reopened.');
  });
});
document.addEventListener('keydown', event => {
  if ($('dialog').open || $('attachment-preview').open) return;
  if (event.key === 'Escape') {
    if (checkedTasks.size) { checkedTasks.clear(); renderTasks(); }
    else if (selected) closeDetail();
    else closeMenu();
    return;
  }
  if (event.metaKey || event.ctrlKey || event.altKey || event.target.closest('input:not([type=checkbox]), select, textarea, [contenteditable]')) return;
  if (!event.repeat && event.key.toLowerCase() === 'd' && (checkedTasks.size || selected)) {
    event.preventDefault();
    openDueDate();
    return;
  }
  if (!event.repeat && event.key.toLowerCase() === 'p' && (checkedTasks.size || selected)) {
    event.preventDefault();
    openPostpone(event.shiftKey);
    return;
  }
  if (checkedTasks.size && (event.key.toLowerCase() === 'c' || /^[1-4]$/.test(event.key))) {
    event.preventDefault();
    if (event.key.toLowerCase() === 'c') changeSelection({ completed: true });
    else changeSelection({ priority: event.key === '4' ? 0 : Number(event.key) });
    return;
  }
  if (event.key === '/' || ['n', 't'].includes(event.key.toLowerCase())) {
    event.preventDefault();
    $(event.key === '/' ? 'search' : 'quick-title').focus();
  }
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshRemote();
});
setInterval(() => { if (!document.hidden) refreshRemote(); }, 15_000);
restorePreferences();
applyTheme();
render();
refreshRemote(true);
