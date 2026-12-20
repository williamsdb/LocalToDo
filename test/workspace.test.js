import assert from 'node:assert/strict';
import test from 'node:test';
import { importRTM } from '../importer.js';
import { blank, complete, nextDue, updateTask } from '../model.js';
import { matchesDate, postponedDue, postponeInterval, quickAdd, smartSuggestions } from '../public/dates.js';
import { sortLists } from '../public/list-order.js';

test('RTM export migration handles numeric timestamps, relationships, and duplicate imports', () => {
  const backup = {
    lists: [
      { id: 'list-1', name: 'Home' },
      { id: 'list-2', name: 'Due today', smart: true, filter: 'list:Home AND due:today' }
    ],
    notes: [{ series_id: 'series-1', content: 'A note' }],
    tasks: [
      { id: 'child', parent_id: 'parent', name: 'Confirm date', list_id: 'list-1', date_completed: '0' },
      { id: 'completed', name: 'Historical task', list_id: 'list-1', date_completed: Date.parse('2026-12-05T11:00Z') },
      { id: 'completed-flag', name: 'Historical task with flag', list_id: 'list-1', completed: true },
      { id: 'parent', series_id: 'series-1', name: 'Renew', list_id: 'list-1',
        date_due: Date.parse('2026-12-07T00:00Z'), repeat: { rule: 'INTERVAL=1;FREQ=DAILY', every: true }, priority: 'P2' },
      { id: 'custom', name: 'Custom rule', list_id: 'list-1', repeat: 'FREQ=MONTHLY;BYDAY=MO;BYSETPOS=2' }
    ]
  };
  const state = blank();
  const result = importRTM(state, backup);
  assert.deepEqual([result.tasks, result.lists, result.filters, result.warnings.length], [3, 1, 1, 1]);
  const [child, parent, custom] = state.tasks;
  assert.equal(child.parentId, parent.id);
  assert.equal(child.completedAt, null);
  assert.equal(result.completed, 2);
  assert.equal(parent.due, '2026-12-07');
  assert.equal(parent.notes, 'A note');
  assert.equal(parent.priority, 2);
  assert.deepEqual(parent.recurrence, { mode: 'every', unit: 'day', interval: 1, anchor: 7 });
  assert.match(custom.importedRepeat, /BYDAY/);
  assert.equal(state.filters[0].listId, parent.listId);
  assert.equal(importRTM(state, backup).skipped, 5);
  assert.equal(state.tasks.length, 3);
});

test('completing and reopening a recurring parent preserves its subtask chain', () => {
  const base = '2026-01-31';
  const state = blank();
  const parent = updateTask(state, { title: 'Renew', due: base,
    recurrence: { mode: 'every', interval: 1, unit: 'month' } }, base);
  const child = updateTask(state, { title: 'Confirm', parentId: parent.id }, base);
  parent.postponeCount = 2;
  child.postponeCount = 1;
  complete(state, parent, true, base);
  complete(state, parent, true, base);
  const [, , next, nextChild] = state.tasks;
  assert.equal(state.tasks.length, 4);
  assert.ok(child.completedAt);
  assert.equal(nextChild.parentId, next.id);
  assert.equal(nextChild.completedAt, null);
  assert.equal(parent.postponeCount, 2);
  assert.equal(child.postponeCount, 1);
  assert.equal(next.postponeCount, 0);
  assert.equal(nextChild.postponeCount, 0);
  assert.equal(next.due, '2026-02-28');
  assert.equal(nextDue(next.due, next.recurrence, base), '2026-03-31');
  complete(state, parent, false, base);
  assert.equal(state.tasks.length, 2);
  assert.equal(parent.completedAt, null);
});

test('due shortcuts and relative filters agree across week and year boundaries', () => {
  assert.deepEqual(quickAdd('Call ^tom', '2026-12-31'), { title: 'Call', due: '2027-01-01' });
  assert.equal(matchesDate('2026-12-06', 'week', '2026-12-06'), true);
  assert.equal(matchesDate('2026-12-07', 'week', '2026-12-06'), false);
  assert.equal(nextDue('2026-01-01', { mode: 'after', interval: 2, unit: 'week' }, '2026-12-06'), '2026-12-20');
});

test('Smart Add reads the same entry with an existing list or a new tag', () => {
  const text = 'This is a test !1 #projects tom';
  const base = '2026-12-06';
  assert.deepEqual(quickAdd(text, base, [{ id: 'p', name: 'Projects' }]),
    { title: 'This is a test', priority: 1, listId: 'p', due: '2026-12-07' });
  assert.deepEqual(quickAdd(text, base),
    { title: 'This is a test', priority: 1, tags: ['projects'], due: '2026-12-07' });
});

test('Smart Add combines multiword dates and lists with repeats and literal notes', () => {
  const base = '2026-12-06';
  const lists = [{ id: 'p', name: 'Home Projects' }];
  assert.deepEqual(quickAdd('Check roof next Friday #Home Projects #"big jobs" *after 2 weeks // Bring !1 ladder', base, lists), {
    title: 'Check roof', due: '2026-12-11', listId: 'p', tags: ['big jobs'],
    recurrence: { mode: 'after', unit: 'week', interval: 2 }, notes: 'Bring !1 ladder'
  });
  assert.deepEqual(quickAdd('Send status !2 ^in 2 days', base),
    { title: 'Send status', priority: 2, due: '2026-12-08' });
  assert.deepEqual(quickAdd('Tomorrow', base), { title: 'Tomorrow' });
  assert.throws(() => quickAdd('Send status ^not-a-date', base), /Use a date/);
  const state = blank();
  const task = updateTask(state, quickAdd('Check roof #errand tom', base), base);
  assert.deepEqual(task.tags, ['errand']);
  assert.deepEqual(updateTask(state, { title: 'Check shed' }, base, task).tags, ['errand']);
});

test('Smart Add suggestions match partial properties and leave surrounding text intact', () => {
  const lookup = (text, caret = text.length) =>
    smartSuggestions(text, caret, ['Projects', 'Home Projects'], ['projects', 'Planning']);
  const list = lookup('Review roof #Home', 17);
  assert.equal(list.options[0].value, '#"Home Projects"');
  const text = 'Review roof #Pro !1';
  const middle = lookup(text, text.indexOf(' !'));
  assert.equal(text.slice(0, middle.start) + middle.options[0].value + text.slice(middle.end),
    'Review roof #Projects !1');
  assert.equal(lookup('Review roof #Projects to').options.some(option => option.value === 'tomorrow'), true);
  assert.ok(lookup('Review roof *after 5 d').options.some(option => option.value === '*after 5 days'));
  assert.equal(lookup('Review roof // due ^to'), null);
});

test('reimport restores a recognized repeat without replacing task edits', () => {
  const state = blank();
  const rule = { rule: 'INTERVAL=1;FREQ=DAILY', every: true };
  const task = updateTask(state, { title: 'Edited title', due: '2026-12-08' }, '2026-12-06');
  task.importedRepeat = JSON.stringify(rule);
  state.imported['rtm:task:1'] = task.id;
  const result = importRTM(state, { lists: [], tasks: [{ id: 1, name: 'Original title', repeat: rule }] });
  assert.equal(result.repairedRepeats, 1);
  assert.equal(state.tasks.length, 1);
  assert.equal(task.title, 'Edited title');
  assert.equal(task.recurrence.unit, 'day');
  assert.equal(task.importedRepeat, undefined);
});

test('RTM import excludes unfinished descendants of completed parents, trash and archived lists', () => {
  const state = blank();
  const report = importRTM(state, {
    lists: [{ id: 'live', name: 'Live' }, { id: 'archived', name: 'Archived', date_archived: 1796601600000 }],
    tasks: [
      { id: 3, name: 'Grandchild', list_id: 'live', parent_id: '2' },
      { id: 2, name: 'Unchecked child', list_id: 'live', parent_id: '1' },
      { id: 1, name: 'Completed parent', list_id: 'live', date_completed: 1796601600000 },
      { id: 4, name: 'Trashed', list_id: 'live', date_trashed: 1796601600000 },
      { id: 5, name: 'Archived', list_id: 'archived' },
      { id: 6, name: 'Active', list_id: 'live' },
      { id: 7, name: 'Active child', list_id: 'live', parent_id: '6' }
    ]
  });
  assert.deepEqual([report.completed, report.trashed, report.archived, report.inactiveParent], [1, 1, 1, 2]);
  assert.equal(report.skipped, 5);
  assert.equal(report.warnings.length, 0);
  assert.deepEqual(state.tasks.map(task => task.title), ['Active', 'Active child']);
  assert.equal(state.tasks[1].parentId, state.tasks[0].id);
  assert.equal(state.lists.some(list => list.name === 'Archived'), false);
});

test('postponement uses the current due date, clips overdue results and respects calendar months', () => {
  const base = '2026-12-06';
  assert.equal(postponedDue('2026-12-03', postponeInterval('1 day'), base), base);
  assert.equal(postponedDue('2026-12-03', postponeInterval('1 week'), base), '2026-12-10');
  assert.equal(postponedDue('2026-12-08', postponeInterval('2 days'), base), '2026-12-10');
  assert.equal(postponedDue('2027-01-31', postponeInterval('1 month'), base), '2027-02-28');
  assert.equal(postponedDue('2028-02-29', postponeInterval('1 year'), base), '2029-02-28');
  assert.equal(postponedDue('2028-02-29', postponeInterval('4 years'), base), '2032-02-29');
  assert.equal(postponedDue('9999-12-31', postponeInterval('1 day'), base), null);
  assert.equal(postponeInterval('0 days'), null);
});

test('RTM task URLs are imported and backfilled without overwriting or reviving edited URLs', () => {
  const state = blank();
  const base = '2026-12-06';
  const url = 'https://example.com/path?x=1&y=2#ref';
  const backup = { lists: [], tasks: [{ id: '1', name: 'Read', url }] };
  assert.equal(importRTM(state, backup).tasks, 1);
  const task = state.tasks[0];
  assert.equal(task.url, url);
  delete task.url;
  assert.equal(importRTM(state, backup).restoredUrls, 1);
  assert.equal(task.url, url);
  updateTask(state, { url: 'https://example.org' }, base, task);
  assert.equal(importRTM(state, backup).restoredUrls, 0);
  assert.equal(task.url, 'https://example.org');
  updateTask(state, { url: '' }, base, task);
  assert.equal(importRTM(state, backup).restoredUrls, 0);
  assert.equal(task.url, null);
  assert.deepEqual(quickAdd('Read tomorrow ' + url + ' !2', base),
    { title: 'Read', url, due: '2026-12-07', priority: 2 });
});

test('multiple task URLs can be added, updated and cleared on an imported task', () => {
  const state = blank();
  const base = '2026-12-06';
  const first = 'https://example.com/a,b';
  const second = 'evernote:///view/123';
  const backup = { lists: [], tasks: [{ id: '1', name: 'Read', url: first }] };
  importRTM(state, backup);
  const [task] = state.tasks;
  const { urls } = quickAdd('Read tomorrow ' + first + ' ' + second, base);
  assert.deepEqual(urls, [first, second]);
  updateTask(state, { urls }, base, task);
  assert.deepEqual(task.urls, [first, second]);
  assert.equal(task.url, first);
  assert.throws(() => updateTask(state, { urls: [first, 'invalid'] }, base, task), /complete URLs/);
  assert.deepEqual(task.urls, [first, second]);
  updateTask(state, { url: 'https://example.org' }, base, task);
  assert.deepEqual(task.urls, ['https://example.org', second]);
  updateTask(state, { urls: [] }, base, task);
  assert.equal(importRTM(state, backup).restoredUrls, 0);
  assert.deepEqual(task.urls, []);
  assert.equal(task.url, null);
});

test('sidebar and task group ordering ignores leading emoji without changing displayed names', () => {
  const names = ['📥 Zebra', '🇬🇧 🇮🇪 Beta', '👩🏽‍💻 Alpha', 'Inbox', '1️⃣  Home', '🎉', '🌱Delta'];
  const lists = names.map(name => ({ name }));
  assert.deepEqual(sortLists(lists).map(list => list.name),
    ['👩🏽‍💻 Alpha', '🇬🇧 🇮🇪 Beta', '🌱Delta', '1️⃣  Home', 'Inbox', '📥 Zebra', '🎉']);
  assert.deepEqual(lists.map(list => list.name), names);
});

test('Smart Add lists all matching lists in emoji-aware order and inserts their full names', () => {
  const lists = Array.from({ length: 16 }, (_, i) => '📥 List ' + (i + 10)).reverse();
  lists.push('👩🏽‍💻 Alpha "team"');
  const options = smartSuggestions('Book #', 6, lists, ['Zebra']).options;
  assert.equal(options.filter(option => option.kind === 'List').length, 17);
  assert.deepEqual(options.slice(0, 3).map(option => option.label),
    ['👩🏽‍💻 Alpha "team"', '📥 List 10', '📥 List 11']);
  assert.equal(options.at(-1).label, 'Zebra');
  const matched = smartSuggestions('Book #Al', 8, lists, []).options;
  assert.equal(matched.length, 1);
  const records = lists.map((name, i) => ({ name, id: String(i) }));
  assert.deepEqual(quickAdd('Book ' + matched[0].value, '2026-12-06', records),
    { title: 'Book', listId: '16' });
});

test('RTM weekday rules import and generate the next scheduled occurrence', () => {
  const cases = [
    ['MONTHLY', '1TH', '2026-12-03', '2027-01-07'],
    ['MONTHLY', '1WE', '2026-12-02', '2027-01-06'],
    ['MONTHLY', '2FR', '2026-12-11', '2027-01-08'],
    ['MONTHLY', '2TH', '2026-12-10', '2027-01-14'],
    ['WEEKLY', 'MO', '2026-12-07', '2026-12-14'],
    ['MONTHLY', '1MO', '2026-12-07', '2027-01-04'],
    ['MONTHLY', '5MO', '2026-11-30', '2027-03-29'],
    ['MONTHLY', '-1FR', '2026-12-25', '2027-01-29']
  ];
  for (const [freq, day, date_due, expected] of cases) {
    const state = blank();
    const report = importRTM(state, { lists: [], tasks: [{
      id: 1, name: 'Repeating task', date_due,
      repeat: { rule: 'FREQ=' + freq + ';INTERVAL=1;BYDAY=' + day + ';WKST=MO', every: true }
    }] });
    assert.deepEqual(report.warnings, []);
    const task = state.tasks[0];
    updateTask(state, { title: 'Edited', recurrence: task.recurrence }, date_due, task);
    complete(state, task, true, date_due);
    assert.equal(state.tasks[1].due, expected, day);
  }
});

test('task tree collapses nested branches and preserves subtasks whose parents are filtered out', async () => {
  const { treeRows } = await import('../public/task-tree.js');
  const parent = { id: 'parent' };
  const child = { id: 'child', parentId: 'parent' };
  const nested = { id: 'grandchild', parentId: 'child' };
  const peer = { id: 'peer' };
  const rows = [nested, child, peer, parent];
  const presentation = (tasks, expanded) => treeRows(tasks, expanded).map(
    ({ task, depth, hasChildren, expanded }) => [task.id, depth, hasChildren, expanded]);
  assert.deepEqual(presentation(rows, () => false), [
    ['peer', 0, false, false], ['parent', 0, true, false]
  ]);
  assert.deepEqual(presentation(rows, id => id === 'parent'), [
    ['peer', 0, false, false], ['parent', 0, true, true], ['child', 1, true, false]
  ]);
  assert.deepEqual(presentation(rows, () => true).at(-1), ['grandchild', 2, false, false]);
  assert.deepEqual(presentation([nested], () => true), [['grandchild', 0, false, false]]);
});

test('date views can reveal undated children without surfacing unrelated undated tasks', async () => {
  const { treeRows, withContextDescendants } = await import('../public/task-tree.js');
  const parent = { id: 'tomorrow' };
  const child = { id: 'child', parentId: parent.id };
  const grandchild = { id: 'grandchild', parentId: child.id };
  const unrelated = { id: 'unrelated', parentId: 'outside' };
  const undated = new Map([[parent.id, [child]], [child.id, [grandchild]], ['outside', [unrelated]]]);
  const branch = withContextDescendants([parent], undated);
  assert.deepEqual(treeRows(branch, () => false).map(row => row.task.id), [parent.id]);
  assert.deepEqual(treeRows(branch, () => true).map(row => [row.task.id, row.depth]),
    [[parent.id, 0], [child.id, 1], [grandchild.id, 2]]);
});

test('matching subtasks share their matching ancestor’s search group', async () => {
  const { searchBranchRoot } = await import('../public/task-tree.js');
  const parent = { id: 'parent', due: '2026-12-14' };
  const child = { id: 'child', parentId: 'parent' };
  const grandchild = { id: 'grandchild', parentId: 'child', due: '2026-12-15' };
  const byId = new Map([parent, child, grandchild].map(task => [task.id, task]));
  assert.equal(searchBranchRoot(grandchild, new Set(['parent', 'grandchild']), byId, () => true), parent);
  assert.equal(searchBranchRoot(grandchild, new Set(['grandchild']), byId, () => true), grandchild);
});

test('moving tasks reparents the entire branch and rejects cycles', () => {
  const state = blank();
  state.lists.push({ id: 'travel', name: 'Travel' });
  const base = '2026-12-16';
  const parent = updateTask(state, { title: 'Parent', listId: 'travel' }, base);
  const task = updateTask(state, { title: 'Task' }, base);
  const child = updateTask(state, { title: 'Child', parentId: task.id }, base);
  updateTask(state, { parentId: parent.id }, base, task);
  assert.equal(task.parentId, parent.id);
  assert.equal(child.listId, 'travel');
  assert.throws(() => updateTask(state, { parentId: child.id }, base, task), /cannot move/);
  assert.equal(task.parentId, parent.id);
  updateTask(state, { parentId: null }, base, task);
  assert.equal(task.parentId, null);
  assert.equal(task.listId, 'travel');
  assert.equal(child.parentId, task.id);
});
