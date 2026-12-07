const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const emoji = /^(?:\p{Extended_Pictographic}|\p{Emoji_Presentation}|[#*0-9]\uFE0F?\u20E3)/u;
const alphabetic = new Intl.Collator(undefined, { sensitivity: 'base' });

export function listSortName(name) {
  for (const { segment, index } of graphemes.segment(name)) {
    if (!/^\s+$/u.test(segment) && !emoji.test(segment)) return name.slice(index);
  }
  return '';
}

export function sortLists(lists) {
  return lists.map(list => ({ list, name: listSortName(list.name) }))
    .sort((a, b) => Number(!a.name) - Number(!b.name) || alphabetic.compare(a.name, b.name))
    .map(({ list }) => list);
}
