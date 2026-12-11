export const taskUrlLimit = 8192;

export function taskUrls(task) {
  return task.urls ?? (task.url ? [task.url] : []);
}

export function readTaskUrl(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > taskUrlLimit || /[\u0000-\u001f\u007f]/.test(text)) return null;
  return URL.canParse(text) ? text : null;
}

export function openableTaskUrl(value) {
  const text = readTaskUrl(value);
  if (!text) return null;
  const url = new URL(text);
  return ['http:', 'https:', 'evernote:'].includes(url.protocol) ? url.href : null;
}
