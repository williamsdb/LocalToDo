import { randomUUID } from 'node:crypto';
import { dateInput, dateOptions, shift, shiftInterval, validDate } from './public/dates.js';
import { readTaskUrl, taskUrls } from './public/task-url.js';

export const inbox = { id: 'inbox', name: 'Inbox', color: 'slate' };
export const colors = ['slate', 'blue', 'violet', 'amber', 'rose', 'green'];
export const blank = () => ({ lists: [{ ...inbox }], tasks: [], filters: [], imported: {} });
export const id = randomUUID;

export function check(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

export function label(value, field = 'Name', limit = 240) {
  check(typeof value === 'string' && value.trim() && value.trim().length <= limit,
    field + ' must be between 1 and ' + limit + ' characters.');
  return value.trim();
}

export function repeat(value, due) {
  if (value == null) return null;
  const { mode, unit, interval } = value;
  check(['every', 'after'].includes(mode) && ['day', 'week', 'month', 'year'].includes(unit) &&
    Number.isInteger(interval) && interval >= 1 && interval <= 999, 'Enter a valid repeat interval.');
  const { weekday, ordinal, weekStart = 1 } = value;
  if (weekday != null) {
    check(mode === 'every' && Number.isInteger(weekday) && weekday >= 0 && weekday <= 6 &&
      (unit === 'week' || (unit === 'month' && [-1, 1, 2, 3, 4, 5].includes(ordinal))),
    'Choose a weekday for a weekly or monthly repeat.');
    check(Number.isInteger(weekStart) && weekStart >= 0 && weekStart <= 6, 'Invalid start of week.');
    return unit === 'week' ? { mode, unit, interval, weekday, weekStart } : { mode, unit, interval, weekday, ordinal };
  }
  return { mode, unit, interval, anchor: mode === 'every' ? Number(due?.slice(-2)) || null : null };
}

export function nextDue(due, recurrence, base) {
  const from = recurrence.mode === 'after' ? base : due ?? base;
  const { unit, interval, weekday, ordinal, weekStart = 1 } = recurrence;
  if (weekday == null) return shiftInterval(from, recurrence);
  const target = new Date(from);
  if (unit === 'week') {
    const fromOffset = (target.getUTCDay() - weekStart + 7) % 7;
    const toOffset = (weekday - weekStart + 7) % 7;
    return shift(from, interval * 7 + toOffset - fromOffset);
  }
  for (;;) {
    target.setUTCMonth(target.getUTCMonth() + interval, 1);
    if (target.getUTCFullYear() > 9999) return null;
    const month = target.getUTCMonth();
    if (ordinal === -1) {
      target.setUTCMonth(month + 1, 0);
      target.setUTCDate(target.getUTCDate() - (target.getUTCDay() - weekday + 7) % 7);
    } else {
      target.setUTCDate(1 + (weekday - target.getUTCDay() + 7) % 7 + (ordinal - 1) * 7);
    }
    if (target.getUTCMonth() === month) return target.toISOString().slice(0, 10);
    target.setUTCDate(0);
  }
}

export function updateTask(state, input, base, existing) {
  const task = existing ?? {
    id: id(), title: '', listId: 'inbox', parentId: null, due: null, recurrence: null,
    notes: '', priority: 0, completedAt: null, createdAt: new Date().toISOString()
  };
  const branch = descendants(state, task.id);
  const parentId = 'parentId' in input ? input.parentId : task.parentId;
  const parent = state.tasks.find(item => item.id === parentId);
  if (parentId != null && parentId !== task.parentId) {
    check(parent && !parent.completedAt, 'Choose an active parent task.');
    check(parent.id !== task.id && !branch.some(item => item.id === parent.id),
      'A task cannot move under itself or one of its subtasks.');
  }
  const { title = task.title, due = task.due, listId = task.listId, notes = task.notes,
    priority = task.priority } = input;
  task.title = label(title, 'Task');
  task.listId = listId;
  check(state.lists.some(list => list.id === listId), 'List does not exist.');
  check(typeof notes === 'string' && notes.length <= 100000, 'Notes are too long.');
  check([0, 1, 2, 3].includes(priority), 'Invalid priority.');
  task.notes = notes;
  if ('urls' in input) {
    check(Array.isArray(input.urls), 'Task URLs must be an array.');
    const urls = input.urls.map(readTaskUrl);
    check(urls.every(Boolean), 'Enter complete URLs, such as https://example.com.');
    task.urls = [...new Set(urls)];
    task.url = task.urls[0] ?? null;
  } else if ('url' in input) {
    const url = readTaskUrl(input.url);
    check(input.url === null || input.url === '' || url, 'Enter a complete URL, such as https://example.com.');
    if (task.urls) {
      const remaining = taskUrls(task).slice(1);
      task.urls = url ? [...new Set([url, ...remaining])] : remaining;
      task.url = task.urls[0] ?? null;
    } else {
      task.url = url;
    }
  }
  task.priority = priority;
  if ('tags' in input) {
    check(Array.isArray(input.tags) && input.tags.length <= 30, 'Use up to 30 tags.');
    const tags = input.tags.map(tag => label(tag, 'Tag', 80));
    task.tags = [...new Map(tags.map(tag => [tag.toLowerCase(), tag])).values()];
  }
  const previousDue = task.due;
  check(due === null || due === '' || (typeof due === 'string' && dateInput(due, base)), 'Enter a valid due date.');
  task.due = due ? dateInput(due, base) : null;
  if ('recurrence' in input) {
    const next = repeat(input.recurrence, task.due);
    if (next && task.recurrence && previousDue === task.due &&
        ['mode', 'unit', 'interval'].every(key => next[key] === task.recurrence[key])) {
      if (next.weekday == null && task.recurrence.weekday == null) next.anchor = task.recurrence.anchor;
    } else {
      delete task.importedRepeat;
    }
    task.recurrence = next;
  } else if (task.recurrence && task.recurrence.weekday == null && previousDue !== task.due && task.recurrence.mode === 'every') {
    task.recurrence.anchor = Number(task.due?.slice(-2)) || null;
  }
  if (parent && parentId === task.parentId) {
    check(parent.listId === listId, 'Move the parent to move its subtasks.');
  }
  task.parentId = parentId ?? null;
  if (parent) task.listId = parent.listId;
  for (const descendant of branch) descendant.listId = task.listId;
  if (!existing) state.tasks.push(task);
  return task;
}

export function descendants(state, root) {
  const children = new Map();
  for (const task of state.tasks) {
    if (!children.has(task.parentId)) children.set(task.parentId, []);
    children.get(task.parentId).push(task);
  }
  const result = [];
  const seen = new Set([root]);
  for (const task of children.get(root) ?? []) result.push(task);
  for (const task of result) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    for (const child of children.get(task.id) ?? []) if (!seen.has(child.id)) result.push(child);
  }
  return result;
}

export function complete(state, task, done, base) {
  const branch = descendants(state, task.id);
  if (!done) {
    if (task.nextId) {
      const next = state.tasks.find(item => item.id === task.nextId);
      check(!next?.completedAt, 'Reopen the latest occurrence first.', 409);
      // Keep a successor that has since been edited or worked on.
      if (next && task.spawnSnapshot === JSON.stringify([next, ...descendants(state, next.id)])) {
        const removed = new Set([next.id, ...descendants(state, next.id).map(item => item.id)]);
        state.tasks = state.tasks.filter(item => !removed.has(item.id));
        delete task.nextId;
        delete task.spawnSnapshot;
      }
    }
    task.completedAt = null;
    let parent = state.tasks.find(item => item.id === task.parentId);
    while (parent?.completedAt) {
      parent.completedAt = null;
      parent = state.tasks.find(item => item.id === parent.parentId);
    }
    return;
  }
  if (task.completedAt) return;
  const stamp = new Date().toISOString();
  const recurring = !!task.recurrence && !task.nextId &&
    !state.tasks.some(item => task.importedSeries && item.id !== task.id &&
      item.importedSeries === task.importedSeries && !item.completedAt && item.due >= task.due);
  if (recurring) {
    const due = nextDue(task.due, task.recurrence, base);
    check(validDate(due), 'The next repeat is outside the supported date range.');
    const ids = new Map([task, ...branch].map(item => [item.id, id()]));
    const copies = [task, ...branch].map(item => {
      const copy = { ...item, id: ids.get(item.id), parentId: ids.get(item.parentId) ?? item.parentId,
        completedAt: null, createdAt: stamp, postponeCount: 0 };
      delete copy.nextId;
      delete copy.spawnSnapshot;
      delete copy.attachments;
      if (item === task) copy.due = due;
      else if (item.due && task.due) {
        copy.due = shift(item.due, (Date.parse(due) - Date.parse(task.due)) / 86400000);
        check(validDate(copy.due), 'A subtask repeat is outside the supported date range.');
      }
      return copy;
    });
    task.nextId = copies[0].id;
    task.spawnSnapshot = JSON.stringify(copies);
    state.tasks.push(...copies);
  }
  for (const item of [task, ...branch]) item.completedAt ??= stamp;
}

export function makeFilter(state, input, existing) {
  const { name, query = '', listId = '', dateType = 'any', date = '', status = 'active', priority = '' } = input;
  check(Object.hasOwn(dateOptions, dateType), 'Invalid due-date filter.');
  check(!['before', 'after', 'on'].includes(dateType) || validDate(date), 'Choose a filter date.');
  check(!listId || state.lists.some(list => list.id === listId), 'List does not exist.');
  check(['active', 'done', 'all'].includes(status), 'Invalid task status.');
  check(['', '0', '1', '2', '3'].includes(priority), 'Invalid priority filter.');
  check(typeof query === 'string' && query.length <= 240, 'Search text is too long.');
  return { id: existing?.id ?? id(), name: label(name), query: query.trim(), listId, dateType, date, status, priority };
}
