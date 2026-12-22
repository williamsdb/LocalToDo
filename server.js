import { createServer } from 'node:http';
import { isUtf8 } from 'node:buffer';
import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { blank, check, colors, complete, descendants, id, label, makeFilter, updateTask } from './model.js';
import { postponedDue, postponeInterval, today } from './public/dates.js';
import { importRTM } from './importer.js';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const env = process.env;
const host = env.HOST || '127.0.0.1';
const port = Number(env.PORT || 3000);
const zone = env.APP_TIME_ZONE || 'Europe/London';
const password = env.APP_PASSWORD;
const token = env.API_TOKEN;
const importLimit = 128 * 1024 * 1024;
const attachmentLimit = 20 * 1024 * 1024;
const username = env.APP_USER || 'localtodo';
const loopback = ['127.0.0.1', '::1', 'localhost'].includes(host);
if (!loopback && !password) throw new Error('Set APP_PASSWORD before binding to a network interface.');
today(zone);

const dataPath = env.DATA_DIR || fileURLToPath(new URL('./data', import.meta.url));
mkdirSync(dataPath, { recursive: true, mode: 0o700 });
const database = new DatabaseSync(join(dataPath, 'localtodo.sqlite'));
database.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;');
database.exec('CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL)');
database.exec('CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, content BLOB NOT NULL)');
const read = database.prepare('SELECT data FROM workspace WHERE id = 1');
const write = database.prepare('INSERT INTO workspace VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data');
const insertAttachment = database.prepare('INSERT INTO attachments VALUES (?, ?)');
const readAttachment = database.prepare('SELECT content FROM attachments WHERE id = ?');
const deleteAttachment = database.prepare('DELETE FROM attachments WHERE id = ?');

function readState() {
  const row = read.get();
  return row ? JSON.parse(row.data) : blank();
}

const digest = value => createHash('sha256').update(value).digest();
const basic = password ? digest('Basic ' + Buffer.from(username + ':' + password).toString('base64')) : null;
const bearer = token ? digest('Bearer ' + token) : null;
const assets = new Map(Object.entries({
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/list-order.js': ['list-order.js', 'text/javascript; charset=utf-8'],
  '/task-tree.js': ['task-tree.js', 'text/javascript; charset=utf-8'],
  '/task-url.js': ['task-url.js', 'text/javascript; charset=utf-8'],
  '/dates.js': ['dates.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/favicon.png': ['favicon.png', 'image/png'],
  '/apple-touch-icon.png': ['apple-touch-icon.png', 'image/png'],
  '/safari-pinned-tab.svg': ['safari-pinned-tab.svg', 'image/svg+xml']
}).map(([path, [file, mime]]) => {
  const bytes = readFileSync(new URL('./public/' + file, import.meta.url));
  const body = path === '/' ? bytes.toString('utf8').replaceAll('__APP_VERSION__', () => version) : bytes;
  return [path, { mime, body }];
}));

async function readBody(request, limit, tooLarge) {
  check(Number(request.headers['content-length']) <= limit || request.headers['content-length'] == null, tooLarge, 413);
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    check(size <= limit, tooLarge, 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function jsonBody(request, limit) {
  check(/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? ''), 'Send JSON.', 415);
  const bytes = await readBody(request, limit, 'The JSON file exceeds the ' + (limit / 1024 / 1024) + ' MiB limit.');
  try { return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')); }
  catch { check(false, 'Invalid JSON.'); }
}

function find(collection, key, resource) {
  const item = collection.find(entry => entry.id === key);
  check(item, resource + ' does not exist.', 404);
  return item;
}

function imageMime(bytes) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString())) return 'image/gif';
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

function attachmentPreviewMime(file, bytes) {
  if (file.imageMime) return file.imageMime;
  const content = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (content.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  if (/\.txt$/i.test(file.name) && !content.includes(0) && isUtf8(content)) return 'text/plain; charset=utf-8';
  return null;
}

function attachmentName(header) {
  let name;
  try { name = decodeURIComponent(header ?? ''); }
  catch { check(false, 'Invalid file name.'); }
  return label(name.replace(/[\x00-\x1f\x7f\\/]/g, '_'), 'File name', 255);
}

function removeAttachments(task, ids) {
  task.attachments = task.attachments.filter(file => {
    if (!ids.has(file.id)) return true;
    deleteAttachment.run(file.id);
    return false;
  });
}

function completeSelection(state, tasks, completed, base, byId, attachmentIds) {
  const toDelete = new Set(attachmentIds);
  const candidates = completed && toDelete.size
    ? state.tasks.filter(task => !task.completedAt && task.attachments?.some(file => toDelete.has(file.id)))
    : [];
  const selected = new Set(tasks.filter(task => !task.completedAt).map(task => task.id));
  for (const task of tasks) {
    let parent = byId.get(task.parentId);
    while (completed && parent && !selected.has(parent.id)) parent = byId.get(parent.parentId);
    if (completed && parent) continue;
    complete(state, task, completed, base);
  }
  for (const task of candidates) {
    if (task.completedAt) removeAttachments(task, toDelete);
  }
}

function change(state, path, method, body, base) {
  if (path === '/api/import/rtm' && method === 'POST') return importRTM(state, body);
  if (path === '/api/tasks' && method === 'POST') {
    const { title } = body;
    if (title == null || (typeof title === 'string' && !title.trim())) {
      return updateTask(state, { ...body, title: 'Untitled' }, base);
    }
    return updateTask(state, body, base);
  }
  if ('deleteAttachmentIds' in body) {
    check(body.completed === true && Array.isArray(body.deleteAttachmentIds) &&
      body.deleteAttachmentIds.every(key => typeof key === 'string'), 'Invalid attachment cleanup request.');
  }
  if (path === '/api/tasks/bulk' && method === 'PATCH') {
    const { ids, completed, priority, postpone, due } = body;
    check(Array.isArray(ids) && ids.length && ids.every(key => typeof key === 'string'), 'Select tasks to update.');
    check([completed, priority, postpone, due].filter(value => value !== undefined).length === 1,
      'Choose one bulk action.');
    const byId = new Map(state.tasks.map(task => [task.id, task]));
    const tasks = [...new Set(ids)].map(key => byId.get(key));
    check(tasks.every(Boolean), 'Some selected tasks no longer exist.', 409);
    if (postpone !== undefined) {
      const interval = postponeInterval(postpone);
      check(interval, 'Enter an interval in days, weeks, months or years.');
      const eligible = tasks.filter(task => task.due && !task.completedAt);
      check(eligible.length, 'Select an active task with a due date.');
      for (const task of eligible) {
        const due = postponedDue(task.due, interval, base);
        check(due, 'The postponed date is outside the supported date range.');
        task.due = due;
        task.postponeCount = (task.postponeCount ?? 0) + 1;
      }
      return { updated: eligible.length };
    }
    if (due !== undefined) {
      for (const task of tasks) updateTask(state, { due }, base, task);
    } else if (priority !== undefined) {
      check([0, 1, 2, 3].includes(priority), 'Invalid priority.');
      for (const task of tasks) task.priority = priority;
    } else {
      check(typeof completed === 'boolean', 'Invalid completion status.');
      completeSelection(state, tasks, completed, base, byId, body.deleteAttachmentIds);
    }
    return { updated: tasks.length };
  }
  if (path === '/api/lists' && method === 'POST') {
    const list = { id: id(), name: label(body.name), color: colors.includes(body.color) ? body.color : 'slate' };
    check(!state.lists.some(item => item.name.toLowerCase() === list.name.toLowerCase()), 'A list already has that name.', 409);
    state.lists.push(list);
    return list;
  }
  if (path === '/api/filters' && method === 'POST') {
    const filter = makeFilter(state, body);
    state.filters.push(filter);
    return filter;
  }
  const match = /^\/api\/(tasks|lists|filters)\/([\w-]+)$/.exec(path);
  check(match && ['PATCH', 'DELETE'].includes(method), 'Endpoint does not exist.', 404);
  const [, collection, key] = match;
  const item = find(state[collection], key, 'Item');
  if (collection === 'lists') {
    if (method === 'DELETE') {
      check(key !== 'inbox', 'The default list cannot be deleted.');
      for (const task of state.tasks) if (task.listId === key) task.listId = 'inbox';
      for (const filter of state.filters) if (filter.listId === key) filter.listId = 'inbox';
    } else {
      const name = label(body.name);
      check(!state.lists.some(list => list.id !== key && list.name.toLowerCase() === name.toLowerCase()),
        'A list already has that name.', 409);
      item.name = name;
      if (colors.includes(body.color)) item.color = body.color;
      return item;
    }
  }
  if (collection === 'filters' && method === 'PATCH') {
    const updated = makeFilter(state, { ...item, ...body }, item);
    Object.assign(item, updated);
    return item;
  }
  if (collection === 'tasks') {
    if (method === 'PATCH') {
      if ('completed' in body) check(typeof body.completed === 'boolean', 'Invalid completion status.');
      if (Object.keys(body).some(field => !['completed', 'deleteAttachmentIds'].includes(field))) updateTask(state, body, base, item);
      if ('completed' in body) {
        const byId = new Map(state.tasks.map(task => [task.id, task]));
        completeSelection(state, [item], body.completed, base, byId, body.deleteAttachmentIds);
      }
      return item;
    }
    const removed = new Set([key, ...descendants(state, key).map(task => task.id)]);
    for (const task of state.tasks) {
      if (removed.has(task.id)) for (const file of task.attachments ?? []) deleteAttachment.run(file.id);
    }
    state.tasks = state.tasks.filter(task => !removed.has(task.id));
    return { deleted: key };
  }
  state[collection] = state[collection].filter(entry => entry.id !== key);
  return { deleted: key };
}

function publicTask({ spawnSnapshot, ...task }) { return task; }

const server = createServer(async (request, response) => {
  const send = (status, payload) => {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(payload));
  };
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy',
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  response.setHeader('Referrer-Policy', 'no-referrer');
  try {
    const url = new URL(request.url, 'http://localhost');
    const path = url.pathname;
    const method = request.method;
    if (!password) {
      const localHost = new URL('http://' + (request.headers.host ?? 'localhost')).hostname;
      check(['localhost', '127.0.0.1', '[::1]'].includes(localHost), 'Use the local server address.', 403);
    }
    const authorization = digest(request.headers.authorization ?? '');
    const apiClient = bearer && timingSafeEqual(authorization, bearer);
    if (apiClient) {
      check(method === 'POST' && path === '/api/tasks', 'The API token only grants task creation.', 403);
    } else if (basic && !timingSafeEqual(authorization, basic)) {
      response.setHeader('WWW-Authenticate', 'Basic realm="LocalToDo", charset="UTF-8"');
      return send(401, { error: 'Sign in to LocalToDo.' });
    } else {
      // A login redirect can mark the return to the app as cross-site.
      const appPage = path === '/' && method === 'GET';
      check(appPage || request.headers['sec-fetch-site'] !== 'cross-site', 'Open LocalToDo directly.', 403);
    }
    if (assets.has(path) && ['GET', 'HEAD'].includes(method)) {
      const asset = assets.get(path);
      response.writeHead(200, { 'Content-Type': asset.mime });
      return response.end(method === 'HEAD' ? undefined : asset.body);
    }
    if (method === 'GET' && path === '/api/state') {
      const row = read.get();
      const etag = '"' + createHash('sha256').update(zone).update('\0').update(row?.data ?? '').digest('hex') + '"';
      response.setHeader('ETag', etag);
      if (request.headers['if-none-match'] === etag) {
        response.writeHead(304);
        return response.end();
      }
      const { tasks, lists, filters } = row ? JSON.parse(row.data) : blank();
      return send(200, { tasks: tasks.map(publicTask), lists, filters, zone });
    }
    const fileRoute = /^\/api\/tasks\/([\w-]+)\/attachments(?:\/([\w-]+))?$/.exec(path);
    if (fileRoute?.[2] && ['GET', 'HEAD'].includes(method)) {
      const [, taskId, fileId] = fileRoute;
      const task = find(readState().tasks, taskId, 'Task');
      const file = find(task.attachments ?? [], fileId, 'Attachment');
      const bytes = readAttachment.get(file.id)?.content;
      check(bytes, 'Attachment does not exist.', 404);
      const filename = encodeURIComponent(file.name).replace(/'/g, '%27');
      const previewMime = attachmentPreviewMime(file, bytes);
      const inline = previewMime && !url.searchParams.has('download');
      response.writeHead(200, {
        'Content-Type': inline ? previewMime : 'application/octet-stream',
        'Content-Disposition': (inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + filename,
        'Content-Length': bytes.length,
        'Content-Security-Policy': inline && previewMime === 'application/pdf'
          ? "default-src 'none'; frame-ancestors 'self'"
          : "default-src 'none'; sandbox; frame-ancestors " + (inline ? "'self'" : "'none'")
      });
      return response.end(method === 'HEAD' ? undefined : bytes);
    }
    const upload = fileRoute && !fileRoute[2] && method === 'POST';
    check(path.startsWith('/api/') && ['POST', 'PATCH', 'DELETE'].includes(method), 'Endpoint does not exist.', 404);
    let body;
    if (upload) {
      check(request.headers['content-type'] === 'application/octet-stream', 'Send the file as binary data.', 415);
      const name = attachmentName(request.headers['x-file-name']);
      const bytes = await readBody(request, attachmentLimit, 'The file exceeds the 20 MiB limit.');
      body = { file: { id: id(), name, imageMime: imageMime(bytes) }, bytes };
    } else {
      // Require a non-simple JSON request even for DELETE so a cross-origin form cannot mutate data.
      body = await jsonBody(request, path === '/api/import/rtm' ? importLimit : 512 * 1024);
      check(body && typeof body === 'object' && !Array.isArray(body), 'Send a JSON object.');
    }
    const base = today(zone);
    database.exec('BEGIN IMMEDIATE');
    let result;
    try {
      const state = readState();
      if (upload) {
        const task = find(state.tasks, fileRoute[1], 'Task');
        (task.attachments ??= []).push(body.file);
        insertAttachment.run(body.file.id, body.bytes);
        result = body.file;
      } else if (fileRoute?.[2] && method === 'DELETE') {
        const [, taskId, fileId] = fileRoute;
        const task = find(state.tasks, taskId, 'Task');
        const file = find(task.attachments ?? [], fileId, 'Attachment');
        removeAttachments(task, new Set([file.id]));
        result = { deleted: file.id };
      } else {
        result = change(state, path, method, body, base);
      }
      write.run(JSON.stringify(state));
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
    return send(method === 'POST' && path !== '/api/import/rtm' ? 201 : 200,
      result.createdAt ? publicTask(result) : result);
  } catch (error) {
    if (!error.status) console.error(error);
    if (error.status === 413) response.setHeader('Connection', 'close');
    if (!response.destroyed) send(error.status ?? 500, { error: error.status ? error.message : 'Something went wrong.' });
  }
});
server.listen(port, host, () => {
  const local = host === '::1' ? '[::1]' : host;
  console.log('LocalToDo is running at http://' + local + ':' + server.address().port);
});
