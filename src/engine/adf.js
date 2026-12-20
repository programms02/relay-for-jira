// Helpers for reading and writing Atlassian Document Format (ADF).

const BLOCK_TYPES = new Set([
  'paragraph', 'heading', 'listItem', 'taskItem', 'decisionItem', 'blockquote',
  'codeBlock', 'tableCell', 'tableHeader', 'panel', 'rule',
]);

/** Convert an ADF node (or plain string) to readable plain text. */
export function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  const out = [];
  walkText(node, out);
  return out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function walkText(node, out) {
  if (!node) return;
  switch (node.type) {
    case 'text':
      out.push(node.text || '');
      return;
    case 'mention':
      out.push(node.attrs?.text || '@someone');
      return;
    case 'hardBreak':
      out.push('\n');
      return;
    case 'inlineCard':
    case 'blockCard':
      out.push(node.attrs?.url || '');
      return;
    case 'emoji':
      out.push(node.attrs?.text || '');
      return;
    case 'date':
      if (node.attrs?.timestamp) out.push(new Date(Number(node.attrs.timestamp)).toISOString().slice(0, 10));
      return;
    default:
      break;
  }
  (node.content || []).forEach((child) => walkText(child, out));
  if (BLOCK_TYPES.has(node.type)) out.push('\n');
}

/** Collect every node of the given type(s) in an ADF tree. */
export function findNodes(node, types, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  const wanted = Array.isArray(types) ? types : [types];
  if (wanted.includes(node.type)) acc.push(node);
  (node.content || []).forEach((child) => findNodes(child, wanted, acc));
  return acc;
}

/** Open action items (task list items that are not done). */
export function extractOpenTasks(adf) {
  return findNodes(adf, 'taskItem')
    .filter((n) => (n.attrs?.state || 'TODO') !== 'DONE')
    .map((n) => adfToText({ type: 'doc', content: n.content || [] }))
    .filter(Boolean);
}

/** Decisions recorded with the native "decision" element. */
export function extractDecisionItems(adf) {
  return findNodes(adf, 'decisionItem')
    .map((n) => adfToText({ type: 'doc', content: n.content || [] }))
    .filter(Boolean);
}

/** Account IDs mentioned in an ADF tree. */
export function extractMentions(adf) {
  return findNodes(adf, 'mention')
    .map((n) => ({ accountId: n.attrs?.id, displayName: (n.attrs?.text || '').replace(/^@/, '') }))
    .filter((m) => m.accountId);
}

/** URLs in link marks and smart cards. */
export function extractUrls(adf) {
  const urls = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if ((node.type === 'inlineCard' || node.type === 'blockCard') && node.attrs?.url) {
      urls.push({ url: node.attrs.url, title: node.attrs.url });
    }
    (node.marks || []).forEach((m) => {
      if (m.type === 'link' && m.attrs?.href) urls.push({ url: m.attrs.href, title: node.text || m.attrs.href });
    });
    (node.content || []).forEach(visit);
  };
  visit(adf);
  return urls;
}

/** Split text into trimmed sentences / lines. */
export function sentences(text) {
  if (!text) return [];
  return text
    .split(/\n+/)
    // Split only where punctuation is followed by whitespace, so "7.3" or "v2.1" stay intact.
    .flatMap((line) => line.split(/(?<=[.!?])\s+/))
    .map((s) => s.replace(/^[\s\-•*]+/, '').trim())
    .filter((s) => s.length > 3);
}

// ---------- Builders ----------

export const text = (value, marks) => (marks ? { type: 'text', text: String(value), marks } : { type: 'text', text: String(value) });
export const strong = (value) => text(value, [{ type: 'strong' }]);
export const em = (value) => text(value, [{ type: 'em' }]);
export const link = (value, href) => text(value, [{ type: 'link', attrs: { href } }]);
export const mention = (accountId, displayName) => ({ type: 'mention', attrs: { id: accountId, text: `@${displayName || 'user'}` } });
// Plain strings are accepted anywhere inline content is expected.
const inline = (node) => (typeof node === 'string' || typeof node === 'number' ? text(node) : node);
export const paragraph = (...content) => ({
  type: 'paragraph',
  content: content.flat().filter((n) => n !== null && n !== undefined && n !== '').map(inline),
});
export const heading = (level, value) => ({ type: 'heading', attrs: { level }, content: [text(value)] });
export const rule = () => ({ type: 'rule' });
export const bulletList = (items) => ({
  type: 'bulletList',
  content: items.map((item) => ({
    type: 'listItem',
    content: [Array.isArray(item) ? paragraph(...item) : (item?.type === 'paragraph' ? item : paragraph(item))],
  })),
});
export const panel = (panelType, ...content) => ({ type: 'panel', attrs: { panelType }, content: content.flat().filter(Boolean) });
export const doc = (...content) => ({ type: 'doc', version: 1, content: content.flat().filter(Boolean) });

export const table = (headerRow, rows) => ({
  type: 'table',
  attrs: { isNumberColumnEnabled: false, layout: 'default' },
  content: [
    {
      type: 'tableRow',
      content: headerRow.map((h) => ({ type: 'tableHeader', content: [paragraph(strong(h))] })),
    },
    ...rows.map((cells) => ({
      type: 'tableRow',
      content: cells.map((cell) => ({
        type: 'tableCell',
        content: [Array.isArray(cell) ? paragraph(...cell) : paragraph(typeof cell === 'string' ? text(cell || '—') : cell)],
      })),
    })),
  ],
});
