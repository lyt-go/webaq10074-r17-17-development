import { fetchCabinetOrder, fetchCabinetPublic } from './release-media-cabinet.js';
import { readMediaOrder } from './release-media-store.js';
import { ATTACHMENTS } from './reader-attachment.js';
import { guideMatchesNotice, readGuideSlip } from './reader-guides.js';
import { makeFieldPacket, readFieldPacket, sha256Text } from './field-guide-packet.js';

const PACKET = 'station-cabinet-print-work';
const RETURN = 'station-cabinet-print-return';
const ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
const DIGEST = /^[a-f\d]{64}$/;
const manifestPath = 'release-manifest.json';
const mime = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function materialPath(topic) {
  if (!Object.hasOwn(ATTACHMENTS, topic)) throw new Error('请选择可印的正式资料。');
  return `reader-attachments/${ATTACHMENTS[topic].file}`;
}

async function checksum(raw) {
  const data = await crypto.subtle.digest('SHA-256', raw);
  return [...new Uint8Array(data)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function currentPrintMaterial(site, topic) {
  const order = readMediaOrder(await fetchCabinetOrder(site));
  if (order.site !== site || order.formatVersion !== 2) throw new Error('柜内尚无本站已核交的完整清单。');
  const path = materialPath(topic);
  const item = order.files.find(file => file.path === path);
  if (!item) throw new Error('柜内清单没有这份纸面资料。');
  const [manifest, body] = await Promise.all([fetchCabinetPublic(site, manifestPath), fetchCabinetPublic(site, path)]);
  if (body.byteLength !== item.bytes || await checksum(manifest) !== order.manifestDigest
      || await checksum(body) !== item.sha256) {
    throw new Error('柜内实物与本次核交单不符。');
  }
  return { order, item, text: mime.decode(body) };
}

export async function prepareCabinetPrint(active, guide) {
  if (!active || !guideMatchesNotice(guide, active)) throw new Error('请先选择本站值守的正式导引。');
  const { order, item, text } = await currentPrintMaterial(active.site, guide.topic);
  if (!guideMatchesNotice(guide, order.delivery)) throw new Error('柜内纸面资料不是本次值守使用的正式发布。');
  return {
    type: PACKET, formatVersion: 1,
    packet: await makeFieldPacket(active, [{ guide, text, issuedAt: new Date().toISOString() }]),
    cabinet: { orderId: order.id, manifestDigest: order.manifestDigest, fileDigest: item.sha256 },
  };
}

export async function readCabinetPrint(text) {
  const work = JSON.parse(text);
  const source = work.cabinet;
  if (work?.type !== PACKET || work.formatVersion !== 1 || !ID.test(source?.orderId)
      || !DIGEST.test(source.manifestDigest) || !DIGEST.test(source.fileDigest)) {
    throw new Error('请选择介质柜签出的纸件资料。');
  }
  const packet = await readFieldPacket(JSON.stringify(work.packet));
  if (packet.entries.length !== 1
      || await sha256Text(packet.entries[0].text) !== source.fileDigest) {
    throw new Error('纸件资料与已核柜内原件不符。');
  }
  return { ...packet, cabinet: { orderId: source.orderId, manifestDigest: source.manifestDigest, fileDigest: source.fileDigest } };
}

export function makePrintReturn(packet) {
  return { type: RETURN, formatVersion: 1, id: packet.id, guideId: packet.entries[0].guide.id,
    site: packet.shift.site, cabinet: packet.cabinet };
}

export async function readPrintReturn(text, site, active) {
  const receipt = JSON.parse(text);
  const source = receipt.cabinet;
  if (receipt?.type !== RETURN || receipt.formatVersion !== 1 || receipt.site !== site || !ID.test(receipt.id)
      || !ID.test(source?.orderId) || !DIGEST.test(source.manifestDigest) || !DIGEST.test(source.fileDigest)) {
    throw new Error('请选择本站的柜内纸面领用回条。');
  }
  const slip = readGuideSlip(JSON.stringify({ ...receipt, type: 'reader-guide-slip' }), site);
  if (!guideMatchesNotice(slip.guide, active)) throw new Error('这张纸件所属发布已不再值守。');
  const { order, item } = await currentPrintMaterial(site, slip.guide.topic);
  if (source.orderId !== order.id || source.manifestDigest !== order.manifestDigest
      || source.fileDigest !== item.sha256 || !guideMatchesNotice(slip.guide, order.delivery)) {
    throw new Error('请先核对纸件与本站现行介质柜。');
  }
  return slip;
}
