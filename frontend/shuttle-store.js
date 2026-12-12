import { readRecords } from './release-evidence.js';
import { siteNotice } from './site-notice-store.js';
import { currentMeetingPoint } from './shuttle-meeting-store.js';
import { guideMatchesNotice, guidesForSite } from './reader-guides.js';
import { makeContinuation } from './shuttle-continuation.js';

const PREFIX = 'release-verify-desk:shuttle:';
const ROUND_CLAIMS = 'release-verify-desk:shuttle-round-claims';
const RESERVATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const shiftFields = ['site', 'version', 'buildId', 'publishedAt', 'receivedAt', 'activatedAt'];
export const reservationStatuses = {
  reserved: '待兑现',
  fulfilled: '已兑现',
  cancelled: '已取消',
  transferred: '已转出',
};

export function reservationKey(id) {
  return PREFIX + id;
}

function roundClaimKey(site, roundId, topic) {
  return JSON.stringify([site, roundId, topic]);
}

// A round and topic together claim exactly one reservation number. A re-issued field packet
// cannot mint a second number for a traveler already handled in the same round.
function claimedReservation(site, roundId, topic) {
  if (!site || !roundId || !topic) return undefined;
  const id = readRecords(ROUND_CLAIMS)[roundClaimKey(site, roundId, topic)];
  if (!RESERVATION_ID.test(id ?? '')) return undefined;
  const record = readRecords(reservationKey(id));
  return record.id === id && record.site === site ? record : undefined;
}

function claimRound(site, roundId, topic, id) {
  if (!site || !roundId || !topic) return;
  const claims = readRecords(ROUND_CLAIMS);
  const key = roundClaimKey(site, roundId, topic);
  if (claims[key] && claims[key] !== id) return;
  localStorage.setItem(ROUND_CLAIMS, JSON.stringify({ ...claims, [key]: id }));
}

function transferredReservationKey(site, id) {
  return `${reservationKey(id)}:transferred:${encodeURIComponent(site)}`;
}

export function saveReservation(record) {
  const key = record.transferId ? transferredReservationKey(record.site, record.id) : reservationKey(record.id);
  localStorage.setItem(key, JSON.stringify(record));
}

export function findReservation(site, id) {
  const normalized = id.trim().toLowerCase();
  if (!RESERVATION_ID.test(normalized)) return undefined;
  const record = readRecords(reservationKey(normalized));
  if (record.id === normalized && record.site === site) return record;
  const incoming = readRecords(transferredReservationKey(site, normalized));
  return incoming.id === normalized && incoming.site === site ? incoming : undefined;
}

export function sameShift(shift, expected) {
  return shift && expected && shiftFields.every(field => shift[field] === expected[field]);
}

export function reserveShuttle(site, expected) {
  const current = siteNotice(site);
  if (!sameShift(current, expected)) throw new Error('本站值守已变更，请返回站点现行指引重新核对。');
  const key = reservationKey(crypto.randomUUID());
  const reserve = () => createReservation(site, current, key.slice(-36));
  return navigator.locks ? navigator.locks.request(key, reserve) : reserve();
}

function createReservation(site, current, id, extra) {
  const shift = Object.fromEntries(shiftFields.map(field => [field, current[field]]));
  const record = { id, site, shift, reservedAt: new Date().toISOString(), status: 'reserved', ...extra };
  const point = currentMeetingPoint(site, current);
  if (point) record.meetingPoint = point;
  saveReservation(record);
  return record;
}

export function reserveFromGuide(site, { id, guide, roundId, topic }) {
  const normalized = id.trim().toLowerCase();
  const key = reservationKey(normalized);
  const guideTopic = topic ?? guide?.topic;
  const reserve = () => {
    const claimed = claimedReservation(site, roundId, guideTopic);
    if (claimed) {
      // A replacement packet still names the number already handled this round. Retain the
      // original number and its first booking/check-in/fulfilment times.
      if (claimed.status === 'fulfilled') return claimed;
      return claimed;
    }
    const existing = readRecords(key);
    if (existing.id) {
      if (existing.site !== site || existing.guide?.id !== guide.id) {
        throw new Error('这份导引凭据已对应另一笔预约。');
      }
      claimRound(site, roundId, existing.guide.topic, existing.id);
      return existing;
    }
    const current = siteNotice(site);
    if (!guideMatchesNotice(guide, current)) throw new Error('这份导引不对应本站正在使用的正式简报。');
    const created = createReservation(site, current, normalized, { guide, ...(roundId ? { roundId } : {}) });
    claimRound(site, roundId, guide.topic, created.id);
    return created;
  };
  return navigator.locks ? navigator.locks.request(key, reserve) : reserve();
}

// Look up the reservation that a round already assigned to a topic, without creating anything.
export function findRoundReservation(site, roundId, topic) {
  return claimedReservation(site, roundId, topic);
}


export function issueContinuation(site, id, destination) {
  const prepare = () => {
    const record = findReservation(site, id);
    if (record?.status !== 'fulfilled' || !record.guide) {
      throw new Error('只有已经兑现的正式导引预约可以出接续凭据。');
    }
    if (record.outgoingContinuation) {
      if (record.outgoingContinuation.destination !== destination) {
        throw new Error('这份预约已为另一个接续站出件。');
      }
      return record.outgoingContinuation;
    }
    const outgoingContinuation = makeContinuation(record, destination);
    saveReservation({ ...record, outgoingContinuation });
    return outgoingContinuation;
  };
  const key = reservationKey(id);
  return navigator.locks ? navigator.locks.request(key, prepare) : prepare();
}

export function reserveContinuation(site, ticket) {
  if (ticket.destination !== site) throw new Error('这份接续凭据应交给凭据上注明的站点。');
  const key = reservationKey(ticket.id);
  const redeem = () => {
    const existing = readRecords(key);
    if (existing.id) {
      if (existing.site !== site || JSON.stringify(existing.incomingContinuation) !== JSON.stringify(ticket)) {
        throw new Error('这份接续凭据与已登记的本站预约不符。');
      }
      return existing;
    }
    const current = siteNotice(site);
    const guide = guidesForSite(site).find(item => item.topic === ticket.topic && guideMatchesNotice(item, current));
    if (!guide) throw new Error('本站当前没有受理这类接续的正式导引。');
    return createReservation(site, current, ticket.id, { guide, incomingContinuation: ticket });
  };
  return navigator.locks ? navigator.locks.request(key, redeem) : redeem();
}

export function checkInReservation(site, id) {
  const checkIn = () => {
    const record = findReservation(site, id);
    if (!record) throw new Error('本站没有这份接驳预约。');
    if (record.checkedInAt) return record;
    if (record.status !== 'reserved') throw new Error('只有待兑现的本站预约可报到。');
    if (!sameShift(siteNotice(site), record.shift)) throw new Error('原值守已经变更，这份预约不能在现行班次报到。');
    const checkedIn = { ...record, checkedInAt: new Date().toISOString() };
    saveReservation(checkedIn);
    return checkedIn;
  };
  const key = reservationKey(id.trim().toLowerCase());
  return navigator.locks ? navigator.locks.request(key, checkIn) : checkIn();
}

export function settleReservation(site, id, status) {
  if (status !== 'fulfilled' && status !== 'cancelled') throw new Error('请选择兑现或取消。');
  const attempt = () => {
    const record = findReservation(site, id);
    if (!record) throw new Error('本站没有这份接驳预约。');
    if (record.status === status) return record;
    if (record.status !== 'reserved') throw new Error('这份预约已经办结。');
    if (status === 'fulfilled' && !sameShift(siteNotice(site), record.shift)) {
      throw new Error('原值守已经变更，这份预约不能在现行班次兑现。');
    }
    const closed = { ...record, status, settledAt: new Date().toISOString() };
    saveReservation(closed);
    return closed;
  };
  const key = reservationKey(id.trim().toLowerCase());
  return navigator.locks ? navigator.locks.request(key, attempt) : attempt();
}
