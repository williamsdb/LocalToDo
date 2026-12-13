// Keep the existing task order among parents and among siblings.
export function treeRows(tasks, isExpanded) {
  const ids = new Set(tasks.map(task => task.id));
  const children = new Map();
  const roots = [];
  for (const task of tasks) {
    if (!ids.has(task.parentId)) {
      roots.push(task);
      continue;
    }
    if (!children.has(task.parentId)) children.set(task.parentId, []);
    children.get(task.parentId).push(task);
  }

  const rows = [];
  const pending = roots.map(task => ({ task, depth: 0 })).reverse();
  while (pending.length) {
    const { task, depth } = pending.pop();
    const branch = children.get(task.id) ?? [];
    const expanded = branch.length > 0 && isExpanded(task.id);
    rows.push({ task, depth, hasChildren: branch.length > 0, expanded });
    if (expanded) {
      for (let i = branch.length - 1; i >= 0; i--) pending.push({ task: branch[i], depth: depth + 1 });
    }
  }
  return rows;
}

export function withContextDescendants(matches, childrenByParent) {
  const branchTasks = [...matches];
  const included = new Set(matches.map(task => task.id));
  for (const task of branchTasks) {
    for (const child of childrenByParent.get(task.id) ?? []) {
      if (!included.has(child.id)) {
        included.add(child.id);
        branchTasks.push(child);
      }
    }
  }
  return branchTasks;
}

export function searchBranchRoot(task, matchingIds, byId, inScope) {
  let root = task;
  const seen = new Set([task.id]);
  let parent = byId.get(task.parentId);
  while (parent && !seen.has(parent.id) && inScope(parent)) {
    seen.add(parent.id);
    if (matchingIds.has(parent.id)) root = parent;
    parent = byId.get(parent.parentId);
  }
  return root;
}
