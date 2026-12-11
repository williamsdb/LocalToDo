import { listSortName, sortLists } from './list-order.js';
import { openableTaskUrl } from './task-url.js';

const dayMs = 86_400_000;

export function today(zone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  return ['year', 'month', 'day'].map(key => parts.find(part => part.type === key).value).join('-');
}

export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function shift(date, days) {
  return new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10);
}

export function shiftInterval(from, { unit, interval, anchor }) {
  if (unit === 'day' || unit === 'week') return shift(from, interval * (unit === 'week' ? 7 : 1));
  const target = new Date(from);
  const day = target.getUTCDate();
  const offset = interval * (unit === 'year' ? 12 : 1);
  target.setUTCMonth(target.getUTCMonth() + offset, 1);
  const monthEnd = new Date(target);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
  const lastDay = monthEnd.getUTCDate();
  target.setUTCDate(Math.min(anchor ?? day, lastDay));
  return target.toISOString().slice(0, 10);
}

export function postponeInterval(value) {
  if (typeof value !== 'string') return null;
  const match = /^([1-9]\d{0,2})\s+(day|week|month|year)s?$/i.exec(value.trim());
  return match ? { interval: Number(match[1]), unit: match[2].toLowerCase() } : null;
}

export function postponedDue(due, interval, base) {
  const date = shiftInterval(due, interval);
  if (!validDate(date)) return null;
  return date < base ? base : date;
}

export function dateInput(value, base) {
  const normalized = value.trim().toLowerCase();
  if (['tod', 'today'].includes(normalized)) return base;
  if (['tom', 'tomorrow'].includes(normalized)) return shift(base, 1);
  return validDate(normalized) ? normalized : null;
}

const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const weekdayAliases = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function smartDate(value, base) {
  const text = value.toLowerCase().trim().replace(/^(?:due\s+)?on\s+/, '');
  const simple = dateInput(text, base);
  if (simple) return simple;
  if (text === 'next week') return shift(base, 7);
  if (text === 'day after tomorrow') return shift(base, 2);
  const relative = /^(?:in\s+)?(\d{1,3})\s+(day|week)s?$/.exec(text);
  if (relative) return shift(base, Number(relative[1]) * (relative[2] === 'week' ? 7 : 1));
  const day = text.replace(/^(?:next|this)\s+/, '');
  const weekday = Math.max(weekdays.indexOf(day), weekdayAliases.indexOf(day));
  if (weekday < 0) return null;
  const current = new Date(base).getUTCDay();
  const offset = (weekday - current + 7) % 7;
  if (text.startsWith('next ')) return shift(base, (weekday + 6) % 7 - (current + 6) % 7 + 7);
  return shift(base, offset || (text.startsWith('this ') ? 0 : 7));
}

function smartRepeat(value) {
  const aliases = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year', annually: 'year' };
  const text = value.toLowerCase().trim();
  if (Object.hasOwn(aliases, text)) return { mode: 'every', unit: aliases[text], interval: 1 };
  const match = /^(every|after)\s+(?:(\d{1,3})\s+)?(day|week|month|year)s?$/.exec(text);
  if (!match || Number(match[2]) === 0) return null;
  return { mode: match[1], unit: match[3], interval: Number(match[2] ?? 1) };
}

function trailingDate(words, base) {
  for (let start = Math.max(0, words.length - 5); start < words.length; start++) {
    const due = smartDate(words.slice(start).join(' '), base);
    if (due) return { due, start };
  }
  return null;
}

export function quickAdd(value, base, lists = []) {
  const note = /(?:^|\s)\/\/(?!\/)/.exec(value);
  const text = (note ? value.slice(0, note.index) : value).trim();
  const tokens = text.match(/(?:[^\s"]+|"(?:[^"\\]|\\.)*")+|\S+/g) ?? [];
  const title = [];
  const result = {};
  let explicitDue = false;
  let firstMarker = null;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const marker = token[0];
    if (i > 0 && /^(?:https?:\/\/|evernote:)/i.test(token) && openableTaskUrl(token)) {
      if (result.urls) {
        result.urls.push(token);
      } else if (result.url) {
        result.urls = [result.url, token];
        delete result.url;
      } else {
        result.url = token;
      }
      firstMarker ??= title.length;
      continue;
    }
    if (i === 0 || !['!', '#', '^', '*'].includes(marker) || token.length < 2) {
      title.push(token);
      continue;
    }
    firstMarker ??= title.length;
    const argument = token.slice(1);
    if (marker === '!') {
      if (!/^[1-3]$/.test(argument)) throw new Error('Use !1, !2 or !3 for priority.');
      result.priority = Number(argument);
    } else if (marker === '#') {
      let name = argument.replace(/^"|"$/g, '');
      if (argument.startsWith('"') && argument.endsWith('"')) {
        try { name = JSON.parse(argument); } catch { /* Keep a manually entered literal name. */ }
      }
      let list = lists.find(item => item.name.toLowerCase() === name.toLowerCase());
      // Resolve an existing unquoted multiword list using its longest exact match.
      const remaining = [name, ...tokens.slice(i + 1)].join(' ').toLowerCase();
      const longest = argument.startsWith('"') ? null : lists.filter(item =>
        remaining.startsWith(item.name.toLowerCase() + ' ') || remaining === item.name.toLowerCase()
      ).sort((a, b) => b.name.length - a.name.length)[0];
      if (longest && longest.name.length > name.length) {
        list = longest;
        i += longest.name.trim().split(/\s+/).length - 1;
      }
      if (list) {
        if (result.listId && result.listId !== list.id) throw new Error('Choose one list per task.');
        result.listId = list.id;
      } else {
        result.tags ??= [];
        if (!result.tags.some(tag => tag.toLowerCase() === name.toLowerCase())) result.tags.push(name);
      }
    } else {
      const parse = words => marker === '^' ? smartDate(words, base) : smartRepeat(words);
      let parsed;
      let end = Math.min(i + 4, tokens.length - 1);
      while (end >= i && !parsed) {
        parsed = parse([argument, ...tokens.slice(i + 1, end + 1)].join(' '));
        if (!parsed) end--;
      }
      if (!parsed) throw new Error(marker === '^'
        ? 'Use a date like ^tom, ^next Friday or ^YYYY-MM-DD.'
        : 'Use a repeat like *weekly, *every 2 weeks or *after 3 days.');
      i = end;
      if (marker === '^') {
        result.due = parsed;
        explicitDue = true;
      } else {
        result.recurrence = parsed;
      }
    }
  }

  if (!explicitDue && title.length > 1) {
    const boundary = firstMarker ?? title.length;
    const before = trailingDate(title.slice(0, boundary), base);
    const after = trailingDate(title.slice(boundary), base);
    if (after) {
      result.due = after.due;
      title.splice(boundary + after.start);
    } else if (before?.start > 0) {
      result.due = before.due;
      title.splice(before.start, boundary - before.start);
    }
  }
  result.title = title.join(' ');
  if (note) result.notes = value.slice(note.index + note[0].length).trim();
  return result;
}

export const dateOptions = {
  any: 'Any due date', overdue: 'Overdue', today: 'Today', tomorrow: 'Tomorrow',
  week: 'This week', upcoming: 'Next 7 days', none: 'No due date', dated: 'Has a due date',
  before: 'Due before', after: 'Due after', on: 'Due on'
};

export function matchesDate(due, filter, base, date) {
  switch (filter) {
    case 'today': return due === base;
    case 'tomorrow': return due === shift(base, 1);
    case 'overdue': return !!due && due < base;
    case 'week': return !!due && due >= base && due <= shift(base, (7 - new Date(base).getUTCDay()) % 7);
    case 'upcoming': return !!due && due >= base && due < shift(base, 7);
    case 'none': return !due;
    case 'dated': return !!due;
    case 'before': return !!due && due < date;
    case 'after': return !!due && due > date;
    case 'on': return due === date;
    default: return true;
  }
}

const suggestionDays = weekdays.map(day => day[0].toUpperCase() + day.slice(1));
const dateSuggestions = ['Today', 'Tomorrow', 'Day after tomorrow', 'Next week',
  ...suggestionDays, ...suggestionDays.map(day => 'Next ' + day)];
const prioritySuggestions = ['High', 'Medium', 'Low'];
const repeatSuggestions = ['Daily', 'Weekly', 'Monthly', 'Yearly', 'Every 2 weeks', 'After 3 days'];

export function smartSuggestions(value, caret, lists, tags) {
  const before = value.slice(0, caret);
  const note = /(?:^|\s)\/\/(?!\/)/.exec(value);
  if (note && note.index < caret) return null;

  const marked = /\s([!#^*])([^!#^*]*?)$/.exec(before);
  const bare = !marked && /\s((?:next\s+|this\s+)?[a-z]{2,})$/i.exec(before);
  if (!marked && !bare) return null;

  const start = (marked ?? bare).index + 1;
  const marker = marked?.[1] ?? '';
  const raw = marked?.[2] ?? bare[1];
  if (raw.endsWith('"') || /\s$/.test(raw) && !['*', '^', '#'].includes(marker)) return null;
  const query = raw.replace(/^"/, '').trimStart().toLowerCase();
  const end = caret + (value.slice(caret).match(/^\S*/)?.[0].length ?? 0);
  if (bare) return bareDateSuggestions(raw, start, end);
  const option = (label, kind, completion = label.toLowerCase()) => ({
    label, kind, value: marker + completion
  });
  let choices;
  if (marker === '#') {
    const named = new Map();
    for (const [kind, names] of [['List', lists], ['Tag', tags]]) {
      for (const { name } of sortLists(names.map(name => ({ name })))) {
        const key = name.toLowerCase();
        if (!named.has(key)) {
          named.set(key, option(name, kind, /[\s"]/.test(name) ? JSON.stringify(name) : name));
        }
      }
    }
    choices = [...named.values()];
  } else if (marker === '!') {
    choices = prioritySuggestions.map((label, index) => option(String(index + 1), label));
  } else if (marker === '*') {
    choices = repeatSuggestions.map(label => option(label, 'Repeat'));
    const interval = /^(every|after)\s+([1-9]\d{0,2})\s*(?:[a-z]*)$/i.exec(query);
    if (interval) {
      choices = ['day', 'week', 'month', 'year'].map(unit => {
        const rule = interval[1] + ' ' + interval[2] + ' ' + unit + (interval[2] === '1' ? '' : 's');
        return option(rule, 'Repeat');
      });
    }
  } else {
    choices = dateSuggestions.map(label => option(label, 'Due date'));
  }

  const matches = choices.filter(choice => choice.label.toLowerCase().startsWith(query) ||
    (marker === '#' && listSortName(choice.label).toLowerCase().startsWith(query)));
  const options = marker === '#' ? matches : matches.slice(0, 8);
  if (!options.length) {
    // A finished property can be followed by a bare date, for example "#Projects to".
    const tail = /\s((?:next\s+|this\s+)?[a-z]{2,})$/i.exec(raw);
    if (tail && raw.slice(0, tail.index).trim()) {
      const tailStart = before.length - tail[1].length;
      return bareDateSuggestions(tail[1], tailStart, end);
    }
  }
  return options.length ? { start, end, options } : null;
}

function bareDateSuggestions(query, start, end) {
  const options = dateSuggestions.filter(label => label.toLowerCase().startsWith(query.toLowerCase()))
    .slice(0, 8).map(label => ({ label, kind: 'Due date', value: label.toLowerCase() }));
  return options.length ? { start, end, options } : null;
}
