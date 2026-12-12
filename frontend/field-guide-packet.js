import { ATTACHMENTS } from './reader-attachment.js';
import { GUIDE_TOPICS, readGuideCatalog } from './reader-guides.js';
import { fieldRoundId, roundCredentialId } from './field-guide-round.js';
import { sameShift } from './shuttle-store.js';

const TYPE = 'site-public-field-guide-packet';
const ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const DIGEST = /^[a-f\d]{64}$/;
const SHIFT_FIELDS = ['site', 'version', 'buildId', 'publishedAt', 'receivedAt', 'activatedAt'];
const shiftFields = shift => Object.fromEntries(SHIFT_FIELDS.map(field => [field, shift[field]]));

function packetShift(packet) {
  return packet?.shift && SHIFT_FIELDS.every(field => typeof packet.shift[field] === 'string')
    ? shiftFields(packet.shift) : undefined;
}

export async function sha256Text(text) {
  const data = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(data)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export function packetRoundId(packet) {
  return packet?.roundId ?? packet?.id;
}

export function missingOf(packet, topic) {
  return packet?.missing?.find(item => item.topic === topic);
}

function readTicket(ticket) {
  if (!ID.test(ticket?.id ?? '') || typeof ticket?.issuedAt !== 'string'
      || !Number.isFinite(Date.parse(ticket.issuedAt))) return undefined;
  return { id: ticket.id.toLowerCase(), issuedAt: ticket.issuedAt };
}

function ticketForPacket(topic, ticket) {
  if (!ticket || !readTicket(ticket)) return {};
  const copy = { id: ticket.id.toLowerCase(), issuedAt: ticket.issuedAt };
  if (ticket.result && typeof ticket.result === 'object') copy.result = ticket.result;
  return { [topic]: copy };
}

export async function makeFieldPacket(shift, entries, missing = [], tickets = {}) {
  const withDigests = [];
  for (const entry of entries) {
    withDigests.push({
      guide: {
        id: entry.guide.id, site: entry.guide.site, topic: entry.guide.topic,
        version: entry.guide.version, buildId: entry.guide.buildId, publishedAt: entry.guide.publishedAt,
      },
      text: entry.text,
      digest: await sha256Text(entry.text),
      issuedAt: entry.issuedAt,
    });
  }
  return {
    type: TYPE, formatVersion: 2,
    id: crypto.randomUUID(),
    roundId: fieldRoundId(shift),
    signedAt: new Date().toISOString(),
    shift: shiftFields(shift),
    entries: withDigests,
    missing: missing.map(({ topic, reason }) => ({ topic, reason })),
    tickets: Object.assign({}, ...Object.entries(tickets).map(([topic, ticket]) => ticketForPacket(topic, ticket))),
  };
}

export async function readFieldPacket(text) {
  const packet = JSON.parse(text);
  const version = packet?.formatVersion;
  const numTopics = Object.keys(GUIDE_TOPICS).length;
  const shift = packetShift(packet);
  if (packet?.type !== TYPE || (version !== 1 && version !== 2) || !ID.test(packet.id ?? '')
      || (version === 2 && (!shift || packet.roundId !== fieldRoundId(shift)
        || !Array.isArray(packet.missing) || typeof packet.tickets !== 'object' || !packet.tickets))
      || !Array.isArray(packet.entries) || !packet.entries.length || packet.entries.length > numTopics
      || !shift
      || !['publishedAt', 'receivedAt', 'activatedAt'].every(field => Number.isFinite(Date.parse(shift[field])))) {
    throw new Error('请选择站点值班员签出的正式导引包。');
  }
  const guides = readGuideCatalog(JSON.stringify({
    type: 'public-reader-guides', formatVersion: 1, guides: packet.entries.map(item => item?.guide),
  }));
  const missing = version === 2 ? packet.missing : [];
  const missingTopics = missing.map(item => item?.topic);
  const ticketTopics = version === 2 ? Object.keys(packet.tickets) : [];
  if (new Set(guides.map(guide => guide.topic)).size !== guides.length
      || guides.some(guide => ['site', 'version', 'buildId', 'publishedAt'].some(field => guide[field] !== shift[field]))
      || packet.entries.some(item => typeof item.text !== 'string' || !item.text.trim() || item.text.length > 256 * 1024)
      || new Set(missingTopics).size !== missingTopics.length
      || missing.some(item => typeof item !== 'object' || !Object.hasOwn(GUIDE_TOPICS, item?.topic)
        || typeof item.reason !== 'string' || !item.reason.trim() || item.reason.length > 200
        || guides.some(guide => guide.topic === item.topic))
      || ticketTopics.some(topic => !Object.hasOwn(GUIDE_TOPICS, topic)
        || !guides.some(guide => guide.topic === topic) || !readTicket(packet.tickets[topic]))) {
    throw new Error('导引包的班次或公开内容不完整。');
  }
  const entries = [];
  for (const [index, item] of packet.entries.entries()) {
    if (version === 2) {
      if (!DIGEST.test(item.digest ?? '') || await sha256Text(item.text) !== item.digest
          || typeof item.issuedAt !== 'string' || !Number.isFinite(Date.parse(item.issuedAt))) {
        throw new Error('导引包的公开内容校验失败，请由原席重新签出。');
      }
    }
    entries.push({ guide: guides[index], text: item.text,
      digest: version === 2 ? item.digest : undefined, issuedAt: version === 2 ? item.issuedAt : undefined });
  }
  return {
    id: packet.id, formatVersion: version, roundId: packetRoundId(packet), signedAt: packet.signedAt,
    shift, entries,
    missing: missing.map(({ topic, reason }) => ({ topic, reason })),
    tickets: version === 2
      ? Object.fromEntries(Object.entries(packet.tickets).map(([topic, ticket]) => [topic, readTicket(ticket)]))
      : {},
    ...(packet.cabinet ? { cabinet: packet.cabinet } : {}),
  };
}

export function makeFieldPrint(packet, entry) {
  const title = ATTACHMENTS[entry.guide.topic].title;
  const main = document.createElement('main');
  const heading = document.createElement('h1');
  heading.textContent = `${packet.shift.site} · ${title}`;
  const published = document.createElement('p');
  published.textContent = `发布版本 ${packet.shift.version} · ${packet.shift.publishedAt}`;
  const body = document.createElement('pre');
  for (const line of entry.text.trimEnd().split(/\r?\n/)) body.append(line, document.createElement('br'));
  main.append(heading, published, body);
  if (packet.cabinet) {
    const number = document.createElement('p');
    number.textContent = `纸件编号 ${packet.id}`;
    main.append(number);
  }
  const contents = ['<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>本站正式导引</title>',
    main.outerHTML, '</html>'];
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob(contents, { type: 'text/html;charset=utf-8' }));
  link.href = url;
  link.download = `field-guide-${packet.id}-${entry.guide.topic}.html`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Signing the voucher does not read the network: the packet already carries the verified body.
// A round ticket, when present, preserves the number and time of an item already handled; the
// deterministic number keeps a re-issued packet from minting a second valid number.
export function prepareFieldSlip(packet, entry, active) {
  if (!sameShift(active, packet.shift)) throw new Error('这份导引包不对应本站当前值守。');
  if (missingOf(packet, entry.guide.topic)) throw new Error('该主题尚未随包交付，不能签出凭据。');
  const ticket = packet.tickets?.[entry.guide.topic];
  return { type: 'reader-guide-slip', formatVersion: 1,
    id: roundCredentialId(packetRoundId(packet), entry.guide.topic), guideId: entry.guide.id,
    topic: entry.guide.topic, roundId: packetRoundId(packet),
    issuedAt: ticket?.issuedAt ?? packet.signedAt };
}
