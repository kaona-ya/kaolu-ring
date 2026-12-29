// What this device remembers of the settings it shares with the account: a print
// of each one (so that a change dates that setting alone), and the last list of
// snippets and macros both sides agreed on (so that two devices can each change a
// list without undoing the other). Plain data in, plain data out: no file, no
// network, no Electron.

const crypto = require("node:crypto");

/** Short print of a value: two equal contents have the same one. */
function printOf(value) {
  return crypto.createHash("sha1").update(JSON.stringify(value) || "").digest("hex").slice(0, 16);
}

/** { key: print } of every entry. */
function printsOf(entries) {
  const out = {};
  for (const [key, value] of Object.entries(entries || {})) out[key] = printOf(value);
  return out;
}

/** Keys whose content is not the one remembered. */
function changedKeys(prints, remembered) {
  const known = remembered || {};
  return Object.keys(prints).filter((key) => known[key] !== prints[key]);
}

/** Date of a change: always after the state it was made on, even when a clock is late. */
function dateAfter(now, previous) {
  return Math.max(now, (Number(previous) || 0) + 1);
}

/** { id: print } of a list, once cleaned the way a received list is. */
function printsOfItems(list, cleanItem) {
  const out = {};
  for (const item of Array.isArray(list) ? list : []) {
    if (item && item.id) out[item.id] = printOf(cleanItem(item));
  }
  return out;
}

/**
 * Two versions of a list that started from `base`: what each side added or edited is kept, what one side
 * deleted goes unless the other side edited it. The same item edited on both sides: `newer` wins.
 *
 * @param {any[]} newer
 * @param {any[]} older
 * @param {Record<string, string>} base  { id: print } of the list both sides last agreed on
 * @param {{ cleanItem?: (item: any) => any, keepDeleted?: boolean }} [opts]
 *   keepDeleted: an item missing from `older` stays (first meeting: nothing says it was deleted there)
 */
function mergeLists(newer, older, base, { cleanItem = (item) => item, keepDeleted = false } = {}) {
  const usable = (list) => (Array.isArray(list) ? list : []).filter((item) => item && item.id);
  const untouched = (item) => base[item.id] !== undefined && base[item.id] === printOf(cleanItem(item));
  const olderById = new Map(usable(older).map((item) => [item.id, item]));
  const out = [];
  const seen = new Set();
  for (const item of usable(newer)) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const other = olderById.get(item.id);
    if (other) out.push(untouched(item) && !untouched(other) ? other : item);
    else if (keepDeleted || !untouched(item)) out.push(item);
  }
  for (const item of olderById.values()) {
    if (!seen.has(item.id) && !untouched(item)) out.push(item);
  }
  return out;
}

module.exports = { printOf, printsOf, changedKeys, dateAfter, printsOfItems, mergeLists };
