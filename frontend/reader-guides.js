import { ATTACHMENTS } from './reader-attachment.js';
import { readRecords } from './release-evidence.js';

export const GUIDE_TOPICS = { directions: '现场步行', accessible: '无障碍候车' };
const GUIDES = 'release-verify-desk:published-guides';
const ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const BUILD = /^[a-f\d]{64}$/;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][\da-z.-]+)?$/i;

export function guideMatchesNotice(guide, notice) {
  return Boolean(notice && guide.version === notice.version && guide.buildId === notice.buildId
    && guide.publishedAt === notice.publishedAt);
}

export function readGuide(value) {
  const { id, site, topic, version, buildId, publishedAt } = value ?? {};
  if (!ID.test(id ?? '') || typeof site !== 'string' || !site || site !== site.trim() || site.length > 80
      || !Object.hasOwn(GUIDE_TOPICS, topic) || !VERSION.test(version ?? '') || !BUILD.test(buildId ?? '')
      || typeof publishedAt !== 'string' || !Number.isFinite(Date.parse(publishedAt))) {
    throw new Error('这份导引没有可核对的正式发布或站点。');
  }
  return { id, site, topic, version, buildId, publishedAt };
}

export function guidesForSite(site = '') {
  return Object.values(readRecords(GUIDES)).filter(guide => !site || guide.site === site);
}

export function registerGuide(notice, site, topic) {
  const existing = guidesForSite(site).find(guide => guide.topic === topic && guideMatchesNotice(guide, notice));
  if (existing) return existing;
  const guide = readGuide({ ...notice, id: crypto.randomUUID(), site, topic });
  importGuideCatalog([guide]);
  return guide;
}

export function readGuideCatalog(text) {
  const value = JSON.parse(text);
  if (value?.type !== 'public-reader-guides' || value.formatVersion !== 1 || !Array.isArray(value.guides)
      || value.guides.length === 0 || value.guides.length > 100) {
    throw new Error('请选择编辑台下载的正式导引目录。');
  }
  return value.guides.map(readGuide);
}

export function importGuideCatalog(guides) {
  const records = readRecords(GUIDES);
  for (const guide of guides) {
    if (Object.hasOwn(records, guide.id) && JSON.stringify(records[guide.id]) !== JSON.stringify(guide)) {
      throw new Error('导引编号已经对应另一份材料。');
    }
    records[guide.id] = guide;
  }
  localStorage.setItem(GUIDES, JSON.stringify(records));
}

export function readGuideSlip(text, site) {
  const value = JSON.parse(text);
  if (value?.type !== 'reader-guide-slip' || value.formatVersion !== 1 || !ID.test(value.id ?? '')
      || typeof value.guideId !== 'string') throw new Error('请选择读者下载的导引凭据。');
  const guide = guidesForSite(site).find(item => item.id === value.guideId && item.site === site);
  if (!guide) throw new Error('本站没有核对过这份正式导引。');
  const slip = { id: value.id.toLowerCase(), guide };
  if (typeof value.roundId === 'string' && value.roundId) slip.roundId = value.roundId;
  if (Object.hasOwn(GUIDE_TOPICS, value.topic)) slip.topic = value.topic;
  if (typeof value.issuedAt === 'string' && Number.isFinite(Date.parse(value.issuedAt))) slip.issuedAt = value.issuedAt;
  return slip;
}

export function guideTitle(guide) {
  return ATTACHMENTS[guide.topic].title;
}
