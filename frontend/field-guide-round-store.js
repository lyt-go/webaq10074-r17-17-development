import { readRecords } from './release-evidence.js';

// Issued field packets are remembered per station round so that a re-issue can carry a guide
// body that was already read and verified before, without transferring it again. It also keeps
// the accurate outcome of a topic that could not be fetched and the real counter result of an
// item already handled, so neither is ever replaced by waiting or by an older explanation.
const ROUNDS = 'release-verify-desk:field-guide-rounds';
const SHIFT_FIELDS = ['site', 'version', 'buildId', 'publishedAt', 'receivedAt', 'activatedAt'];
const TICKET_ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

function roundKey(site, roundId) {
  return `${encodeURIComponent(site)}:${roundId}`;
}

export function readFieldRound(site, roundId) {
  if (!site || !roundId) return undefined;
  const record = readRecords(ROUNDS)[roundKey(site, roundId)];
  return record?.roundId === roundId ? record : undefined;
}

function guideIdentity(guide) {
  return JSON.stringify(['id', 'site', 'topic', 'version', 'buildId', 'publishedAt'].map(field => guide?.[field]));
}

function emptyRound(roundId, shift) {
  return {
    roundId,
    shift: shift ? Object.fromEntries(SHIFT_FIELDS.map(field => [field, shift[field]])) : undefined,
    packets: [], entries: {}, missing: {}, tickets: {},
  };
}

function writeRound(site, record) {
  const records = readRecords(ROUNDS);
  localStorage.setItem(ROUNDS, JSON.stringify({ ...records, [roundKey(site, record.roundId)]: {
    ...record, updatedAt: new Date().toISOString(),
  } }));
  return record;
}

// Merge a freshly signed packet into the round record. A previously issued entry keeps its first
// issuance time. A topic that is now present drops its earlier "missing" note.
export function rememberFieldPacket(packet) {
  const site = packet.shift.site;
  const prior = readFieldRound(site, packet.roundId) ?? emptyRound(packet.roundId, packet.shift);
  const entries = { ...prior.entries };
  for (const entry of packet.entries) {
    const previous = entries[entry.guide.topic];
    const sameGuide = previous && guideIdentity(previous.guide) === guideIdentity(entry.guide);
    entries[entry.guide.topic] = {
      guide: entry.guide,
      text: entry.text,
      digest: entry.digest,
      issuedAt: sameGuide ? previous.issuedAt : entry.issuedAt,
    };
  }
  const missing = { ...prior.missing };
  for (const item of packet.missing) {
    missing[item.topic] = { topic: item.topic, reason: item.reason, recordedAt: new Date().toISOString() };
  }
  for (const entry of packet.entries) delete missing[entry.guide.topic];
  // An already recorded counter fact keeps the number that was really handled, even if a
  // replacement packet happens to carry a different ticket for the same topic.
  const tickets = { ...packet.tickets, ...prior.tickets };
  return writeRound(site, {
    ...prior, shift: prior.shift ?? Object.fromEntries(SHIFT_FIELDS.map(field => [field, packet.shift[field]])),
    packets: [...new Set([...prior.packets, packet.id])], entries, missing, tickets,
  });
}

// A verified entry already read during this round, usable to re-issue without fetching again.
export function carriedFieldEntry(site, roundId, guide) {
  const entry = readFieldRound(site, roundId)?.entries?.[guide.topic];
  return entry && guideIdentity(entry.guide) === guideIdentity(guide) ? entry : undefined;
}

export function ticketsFor(site, roundId) {
  return { ...(readFieldRound(site, roundId)?.tickets ?? {}) };
}

// Only carry the vouchers for the topics actually included in this packet, so a deliberately
// partial re-issue never claims a number for a topic it does not contain.
export function ticketsForTopics(site, roundId, topics) {
  const tickets = ticketsFor(site, roundId);
  return Object.fromEntries(topics.filter(topic => tickets[topic]).map(topic => [topic, tickets[topic]]));
}

export function rememberFieldTicket(site, roundId, topic, ticket) {
  if (!TICKET_ID.test(ticket?.id ?? '') || typeof ticket?.issuedAt !== 'string'
      || !Number.isFinite(Date.parse(ticket.issuedAt))) return;
  const prior = readFieldRound(site, roundId) ?? emptyRound(roundId);
  // Keep the first number and time for this topic. A re-issued packet must never replace the
  // number of an item that was already signed and possibly already handled at the counter.
  if (prior.tickets[topic]?.id) return;
  writeRound(site, { ...prior, tickets: { ...prior.tickets, [topic]: { ...ticket, id: ticket.id.toLowerCase() } } });
}

// Record a counter result that arrived after the original page closed. The number and times come
// from the counter record itself; importing earlier or later never changes the voucher number.
export function rememberFieldResult(site, roundId, result) {
  if (!TICKET_ID.test(result?.voucherId ?? '') || typeof result?.topic !== 'string') return;
  const prior = readFieldRound(site, roundId) ?? emptyRound(roundId);
  const existing = prior.tickets[result.topic];
  // A real counter fact always names the number that was actually handled. Do not accept a
  // different number for the same round and topic: that would invent a second valid number.
  if (existing?.result && existing.result.voucherId !== result.voucherId) return;
  const fact = {
    status: result.status, reservedAt: result.reservedAt,
    ...(result.checkedInAt ? { checkedInAt: result.checkedInAt } : {}),
    ...(result.settledAt ? { settledAt: result.settledAt } : {}),
    exportedAt: result.exportedAt,
  };
  writeRound(site, { ...prior, tickets: { ...prior.tickets, [result.topic]: {
    id: existing?.id ?? result.voucherId.toLowerCase(),
    issuedAt: existing?.issuedAt ?? result.reservedAt,
    result: { ...fact, voucherId: result.voucherId.toLowerCase() },
  } } });
}

// Persist the exact failure of a topic that could not be delivered, even when no packet was
// downloaded at all.
export function recordFieldMissing(site, roundId, shift, topic, reason) {
  const prior = readFieldRound(site, roundId) ?? emptyRound(roundId, shift);
  writeRound(site, { ...prior, missing: {
    ...prior.missing, [topic]: { topic, reason, recordedAt: new Date().toISOString() },
  } });
}

export function roundMissing(site, roundId) {
  return Object.values(readFieldRound(site, roundId)?.missing ?? {});
}

// Find real counter facts by voucher number, for looking up the traveler already handled.
export function findFieldTicket(site, voucherId) {
  const normalized = String(voucherId ?? '').trim().toLowerCase();
  if (!TICKET_ID.test(normalized)) return undefined;
  const records = readRecords(ROUNDS);
  for (const record of Object.values(records)) {
    if (record?.shift?.site !== site) continue;
    for (const [topic, ticket] of Object.entries(record.tickets ?? {})) {
      if (ticket?.id?.toLowerCase() === normalized) return { roundId: record.roundId, topic, ticket };
    }
  }
  return undefined;
}
