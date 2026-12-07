import { check, colors, id, makeFilter, repeat } from './model.js';
import { dateInput, validDate } from './public/dates.js';
import { readTaskUrl } from './public/task-url.js';

function timestamp(value) {
  if (!value || !['number', 'string'].includes(typeof value) ||
      (typeof value === 'string' && !/^\d{11,15}$|^\d{4}-\d{2}-\d{2}/.test(value))) return null;
  const date = new Date(/^\d{11,15}$/.test(String(value)) ? Number(value) : value);
  return Number.isFinite(date.valueOf()) ? date.toISOString() : null;
}

function dateOnly(value) {
  const date = typeof value === 'string' && validDate(value.slice(0, 10))
    ? value.slice(0, 10) : timestamp(value)?.slice(0, 10);
  return validDate(date) ? date : null;
}

function recurrence(value, due) {
  if (!value) return null;
  const source = typeof value === 'object' ? value.rule ?? value.value ?? value['$t'] : value;
  if (typeof source !== 'string') return null;
  const words = /^(every|after)\s+(?:(\d+)\s+)?(day|week|month|year)s?$/i.exec(source.trim());
  const after = typeof value === 'object' && [false, 0, '0', 'false'].includes(value.every);
  const fields = new Map();
  if (!words) {
    for (const field of source.trim().replace(/^RRULE:/i, '').toUpperCase().split(';')) {
      const match = /^(FREQ|INTERVAL|WKST|BYDAY)=([A-Z0-9-]+)$/.exec(field.trim());
      if (!match || fields.has(match[1])) return null;
      fields.set(match[1], match[2]);
    }
  }
  const units = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' };
  const frequency = fields.get('FREQ');
  const unit = words?.[3].toLowerCase() ?? (Object.hasOwn(units, frequency) ? units[frequency] : null);
  const interval = Number(words?.[2] ?? fields.get('INTERVAL') ?? 1);
  if (!unit || !Number.isInteger(interval) || interval < 1 || interval > 999 ||
      (fields.has('WKST') && !/^(MO|TU|WE|TH|FR|SA|SU)$/.test(fields.get('WKST')))) return null;
  const spec = { mode: words?.[1].toLowerCase() ?? (after ? 'after' : 'every'), unit, interval };
  if (fields.has('BYDAY')) {
    const weekdays = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
    const day = /^(-1|[1-5])?(SU|MO|TU|WE|TH|FR|SA)$/.exec(fields.get('BYDAY'));
    if (!day || after || !((unit === 'week' && !day[1]) || (unit === 'month' && day[1]))) return null;
    spec.weekday = weekdays.indexOf(day[2]);
    spec.weekStart = weekdays.indexOf(fields.get('WKST') ?? 'MO');
    if (day[1]) spec.ordinal = Number(day[1]);
  }
  return repeat(spec, due);
}

function completed(row) {
  return [row.date_completed, row.completed, row.completed_at].some(value =>
    [true, 1, '1', 'true'].includes(value) || !!timestamp(value)
  ) || String(row.status ?? '').toLowerCase() === 'completed';
}

function unavailableLists(lists) {
  return new Set(lists.filter(row => row.date_archived || row.date_deleted ||
    [true, 1, '1'].includes(row.deleted)).map(row => String(row.id)));
}

function excludedTasks(tasks, unavailable) {
  const excluded = new Map();
  const children = new Map();
  for (const row of tasks) {
    const key = String(row.id);
    const parent = row.parent_id ?? row.parent_task_id;
    if (completed(row)) excluded.set(key, 'completed');
    else if (row.date_trashed || row.date_deleted || [true, 1, '1'].includes(row.deleted)) {
      excluded.set(key, 'trashed');
    } else if (unavailable.has(String(row.list_id))) excluded.set(key, 'archived');
    if (parent != null && !excluded.has(key)) {
      const parentKey = String(parent);
      if (!children.has(parentKey)) children.set(parentKey, []);
      children.get(parentKey).push(key);
    }
  }
  // Map iteration also visits newly excluded descendants.
  for (const key of excluded.keys()) {
    for (const child of children.get(key) ?? []) {
      if (!excluded.has(child)) excluded.set(child, 'inactiveParent');
    }
  }
  return excluded;
}

function filterInput(name, query, listIds, lists) {
  if (typeof query !== 'string') return null;
  const input = { name };
  const seen = new Set();
  for (const term of query.match(/(?:[^\s"]+|"[^"]*")+/g) ?? []) {
    if (/^AND$/i.test(term)) continue;
    const [key, ...rest] = term.split(':');
    if (!rest.length || seen.has(key)) return null;
    seen.add(key);
    const value = rest.join(':').replace(/^"|"$/g, '');
    if (key === 'list') {
      input.listId = listIds.get(value) ?? lists.find(list => list.name.toLowerCase() === value.toLowerCase())?.id;
      if (!input.listId) return null;
    } else if (['due', 'dueBefore', 'dueAfter'].includes(key)) {
      if (input.dateType) return null;
      const relative = { today: 'today', tomorrow: 'tomorrow', never: 'none' };
      if (key === 'due' && Object.hasOwn(relative, value)) input.dateType = relative[value];
      else if (key === 'dueBefore' && value === 'today') input.dateType = 'overdue';
      else if (validDate(value)) {
        input.dateType = { due: 'on', dueBefore: 'before', dueAfter: 'after' }[key];
        input.date = dateInput(value, '');
      } else return null;
    } else if (key === 'status' && ['completed', 'incomplete'].includes(value)) {
      input.status = value === 'completed' ? 'done' : 'active';
    } else if (key === 'priority' && /^[1-3]$/.test(value)) input.priority = value;
    else return null;
  }
  return seen.size ? input : null;
}

export function importRTM(state, backup) {
  check(backup && Array.isArray(backup.lists) && Array.isArray(backup.tasks),
    'Choose a Remember The Milk JSON export containing lists and tasks.');
  check(backup.lists.every(row => row && row.id != null && typeof row.name === 'string') &&
    backup.tasks.every(row => row && row.id != null && typeof row.name === 'string'),
  'The export contains a list or task without an ID or name.');
  check((backup.notes == null || Array.isArray(backup.notes)) &&
    (backup.smart_lists == null || Array.isArray(backup.smart_lists)), 'Invalid notes or smart lists in export.');
  const unavailable = unavailableLists(backup.lists);
  const excluded = excludedTasks(backup.tasks, unavailable);
  const report = { lists: 0, tasks: 0, filters: 0, skipped: 0, completed: 0,
    trashed: 0, archived: 0, inactiveParent: 0, repairedRepeats: 0, restoredUrls: 0, warnings: [] };
  const lookup = new Map();
  const smart = [];
  const notes = new Map();
  for (const note of backup.notes ?? []) {
    if (!note || typeof note.content !== 'string') continue;
    const key = String(note.series_id);
    if (!notes.has(key)) notes.set(key, []);
    notes.get(key).push([note.title, note.content].filter(Boolean).join('\n'));
  }
  for (const row of backup.lists) {
    if (unavailable.has(String(row.id))) continue;
    const query = row.filter ?? row.query ?? row.search;
    if ([true, 1, '1'].includes(row.smart) || query) {
      smart.push({ ...row, query });
      continue;
    }
    const key = 'rtm:list:' + row.id;
    const existing = state.lists.find(list => list.id === state.imported[key]) ??
      state.lists.find(list => list.name.toLowerCase() === row.name.trim().toLowerCase());
    const list = existing ?? { id: id(), name: row.name.trim() || 'Untitled list', color: colors[state.lists.length % colors.length] };
    if (!existing) {
      state.lists.push(list);
      report.lists++;
    }
    lookup.set(String(row.id), list.id);
    state.imported[key] = list.id;
  }
  const taskIds = new Map();
  const added = new Map();
  const seen = new Set();
  const existingTasks = new Map(state.tasks.map(task => [task.id, task]));
  for (const row of backup.tasks) {
    const sourceId = String(row.id);
    if (seen.has(sourceId)) {
      report.skipped++;
      continue;
    }
    seen.add(sourceId);
    const exclusion = excluded.get(sourceId);
    if (exclusion) {
      report[exclusion]++;
      report.skipped++;
      continue;
    }
    const key = 'rtm:task:' + sourceId;
    const url = readTaskUrl(row.url);
    if (!url && typeof row.url === 'string' && row.url.trim()) {
      report.warnings.push('Could not read the URL for “' + row.name + '”.');
    }
    const rawRule = row.recurrence ?? row.rrule ?? row.repeat ?? row.repeat_rule;
    const rule = typeof rawRule === 'string' && row.repeat_every != null
      ? { rule: rawRule, every: row.repeat_every } : rawRule;
    const normalizedRule = typeof rule === 'string' && /^(no|none|never)$/i.test(rule) ? null : rule;
    const rawRepeat = typeof normalizedRule === 'string' ? normalizedRule : JSON.stringify(normalizedRule);
    if (state.imported[key]) {
      taskIds.set(sourceId, state.imported[key]);
      const existing = existingTasks.get(state.imported[key]);
      if (existing && existing.url === undefined && url) {
        existing.url = url;
        report.restoredUrls++;
      }
      if (existing?.importedRepeat && existing.importedRepeat === rawRepeat && !existing.recurrence && !existing.completedAt) {
        const repaired = recurrence(normalizedRule, existing.due);
        if (repaired) {
          existing.recurrence = repaired;
          delete existing.importedRepeat;
          report.repairedRepeats++;
        }
      }
      report.skipped++;
      continue;
    }
    const rawDue = row.date_due ?? row.due;
    const due = dateOnly(rawDue);
    if (rawDue && !due) report.warnings.push('Could not read the due date for “' + row.name + '”.');
    const task = {
      id: id(), title: row.name.trim() || 'Untitled task', listId: lookup.get(String(row.list_id)) ?? 'inbox',
      parentId: null, due, recurrence: recurrence(normalizedRule, due),
      notes: (notes.get(String(row.series_id)) ?? []).join('\n\n') || (typeof row.notes === 'string' ? row.notes : ''),
      priority: Number(String(row.priority ?? '').match(/[1-3]$/)?.[0] ?? 0),
      completedAt: null,
      createdAt: timestamp(row.date_created ?? row.date_added ?? row.added) ?? new Date().toISOString()
    };
    if (url) task.url = url;
    if (row.series_id != null) task.importedSeries = 'rtm:series:' + row.series_id;
    if (normalizedRule && !task.recurrence) {
      task.importedRepeat = rawRepeat;
      report.warnings.push('Review the repeat rule for “' + task.title + '”.');
    }
    taskIds.set(sourceId, task.id);
    state.imported[key] = task.id;
    state.tasks.push(task);
    added.set(sourceId, task);
    report.tasks++;
  }
  const byId = new Map(state.tasks.map(task => [task.id, task]));
  for (const row of backup.tasks) {
    const task = added.get(String(row.id));
    const sourceParent = row.parent_id ?? row.parent_task_id;
    if (!task || !sourceParent) continue;
    const parent = byId.get(taskIds.get(String(sourceParent)));
    let ancestor = parent;
    while (ancestor && ancestor !== task) ancestor = byId.get(ancestor.parentId);
    if (ancestor === task || !parent) {
      report.warnings.push('Could not link the parent of “' + task.title + '”.');
    } else {
      task.parentId = parent.id;
    }
  }
  for (const task of added.values()) {
    let root = task;
    while (byId.has(root.parentId)) root = byId.get(root.parentId);
    task.listId = root.listId;
  }
  for (const row of [...smart, ...(backup.smart_lists ?? [])]) {
    if (!row) continue;
    const key = 'rtm:filter:' + (row.id ?? row.name);
    if (state.imported[key]) continue;
    const raw = row.query ?? row.filter ?? row.search;
    const input = filterInput(row.name, raw, lookup, state.lists);
    if (input && typeof input.name === 'string' && input.name.trim() && input.name.trim().length <= 240) {
      const filter = makeFilter(state, input);
      state.filters.push(filter);
      state.imported[key] = filter.id;
      report.filters++;
    } else {
      report.warnings.push('Recreate smart list “' + row.name + '”' + (raw ? ' (' + JSON.stringify(raw) + ')' : '') + '.');
    }
  }
  return report;
}
