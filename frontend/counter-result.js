import { findReservation } from './shuttle-store.js';

// A counter result is what the counter itself actually did with a voucher: registered the
// reservation, checked it in and, when it happened, fulfilled it. It is exported by the counter
// seat so a substitute seat can keep working after the original page has closed, and so the
// dispatch seat can read back the real number and times without minting a new one.

const TYPE = 'station-counter-result';
const EXPORT_TYPE = 'station-counter-result-batch';
const ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const STATUSES = { reserved: true, fulfilled: true, cancelled: true, transferred: true };

function readFact(record) {
  if (!ID.test(record?.voucherId ?? '') || !STATUSES[record.status]
      || !Number.isFinite(Date.parse(record.reservedAt))) {
    throw new Error('柜台办理结果缺少预约号、状态或预约时刻。');
  }
  return {
    voucherId: record.voucherId.toLowerCase(), topic: record.topic,
    status: record.status, reservedAt: record.reservedAt,
    ...(record.checkedInAt ? { checkedInAt: record.checkedInAt } : {}),
    ...(record.settledAt ? { settledAt: record.settledAt } : {}),
  };
}

export function makeCounterResult(site, id) {
  const record = findReservation(site, id);
  if (!record) throw new Error('本站没有这份接驳预约。');
  const fact = readFact({
    voucherId: record.id, topic: record.guide?.topic, status: record.status,
    reservedAt: record.reservedAt, checkedInAt: record.checkedInAt, settledAt: record.settledAt,
  });
  return {
    type: TYPE, formatVersion: 1, id: crypto.randomUUID(), site,
    exportedAt: new Date().toISOString(), ...fact,
    ...(record.roundId ? { roundId: record.roundId } : {}),
  };
}

export function readCounterResult(text, site) {
  const value = JSON.parse(text);
  if (value?.type !== TYPE || value.formatVersion !== 1 || !ID.test(value.id ?? '')
      || value.site !== site || !Number.isFinite(Date.parse(value.exportedAt))) {
    throw new Error('请选择本站柜台导出的办理结果。');
  }
  const fact = readFact(value);
  if (fact.checkedInAt && !Number.isFinite(Date.parse(fact.checkedInAt))) {
    throw new Error('柜台办理结果的报到时间无效。');
  }
  if (fact.settledAt && !Number.isFinite(Date.parse(fact.settledAt))) {
    throw new Error('柜台办理结果的兑现时间无效。');
  }
  return {
    type: TYPE, formatVersion: 1, id: value.id, site, exportedAt: value.exportedAt, ...fact,
    ...(typeof value.roundId === 'string' ? { roundId: value.roundId } : {}),
  };
}

// Batch export covers several travelers from the same counter seat.
export function makeCounterBatch(site, ids) {
  const facts = ids.map(id => makeCounterResult(site, id));
  return {
    type: EXPORT_TYPE, formatVersion: 1, id: crypto.randomUUID(), site,
    exportedAt: new Date().toISOString(), results: facts,
  };
}

export function readCounterBatch(text, site) {
  const value = JSON.parse(text);
  if (value?.type === TYPE) return [readCounterResult(text, site)];
  if (value?.type !== EXPORT_TYPE || value.formatVersion !== 1 || value.site !== site
      || !Array.isArray(value.results) || !value.results.length) {
    throw new Error('请选择本站柜台导出的办理结果。');
  }
  return value.results.map(item => readCounterResult(JSON.stringify({
    ...item, type: TYPE, formatVersion: 1, id: value.id, site: value.site, exportedAt: value.exportedAt,
  }), site));
}
