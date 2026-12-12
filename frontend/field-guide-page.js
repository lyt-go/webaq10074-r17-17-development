import { downloadJSON } from './json-download.js';
import { openAttachment } from './reader-attachment.js';
import { guideMatchesNotice, GUIDE_TOPICS, guidesForSite, guideTitle } from './reader-guides.js';
import { siteNotice, SITE_NOTICES } from './site-notice-store.js';
import { makeFieldPacket, makeFieldPrint, prepareFieldSlip, readFieldPacket } from './field-guide-packet.js';
import { fieldRoundId } from './field-guide-round.js';
import { sameShift } from './shuttle-store.js';
import { makePrintReturn, prepareCabinetPrint, readCabinetPrint } from './cabinet-print-guide.js';
import { carriedFieldEntry, findFieldTicket, recordFieldMissing, rememberFieldPacket, rememberFieldTicket, rememberFieldResult, ticketsForTopics } from './field-guide-round-store.js';
import { readCounterBatch } from './counter-result.js';

const site = new URLSearchParams(location.search).get('site')?.trim() ?? '';
const element = name => document.querySelector(`#field-${name}`);
const issue = element('download');
const source = element('source-status');
const reissue = element('reissue');
const topics = element('topics');
const reissueStatus = element('reissue-status');
const input = element('import');
const choice = element('choice');
const content = element('content');
const print = element('print');
const slip = element('slip');
const target = element('target-status');
const cabinetIssue = element('cabinet-download');
const cabinetTopic = element('cabinet-topic');
const returnPrint = element('return-print');
const missingList = element('missing');
const missingStatus = element('missing-status');
let current;
let working = false;
let printed;
element('current').href = `./site-notice.html?${new URLSearchParams({ site })}`;

function currentGuides(active) {
  return guidesForSite(site).filter(guide => guideMatchesNotice(guide, active));
}

function selectedTopics(guides) {
  const checked = [...topics.querySelectorAll('input[type="checkbox"]:checked')].map(box => box.value);
  return guides.filter(guide => !checked.length || checked.includes(guide.topic));
}

// The topic picker is only rebuilt when the set of registered topics changes, so a deliberate
// unchecking survives a re-render. Leaving everything unchecked means "sign out every topic".
function showTopics(guides) {
  const known = guides.map(guide => guide.topic).join(',');
  if (known === topics.dataset.known) return;
  topics.dataset.known = known;
  topics.replaceChildren(...guides.map(guide => {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = guide.topic;
    box.checked = true;
    label.append(box, ` ${guideTitle(guide)}`);
    return label;
  }));
}

function selectedEntry() {
  return current?.entries.find(entry => entry.guide.topic === choice.value);
}

function showMissing() {
  const items = current?.missing ?? [];
  missingList.replaceChildren(...items.map(item => {
    const line = document.createElement('li');
    line.textContent = `${GUIDE_TOPICS[item.topic]}：尚未随包交付（${item.reason}）`;
    return line;
  }));
  missingStatus.textContent = items.length ? '包内仍缺下列主题，不得当作已交付。' : '';
}

function show() {
  const active = siteNotice(site);
  const guides = currentGuides(active);
  showTopics(guides);
  issue.disabled = cabinetIssue.disabled = working || !site || !guides.length;
  const selectedTopic = cabinetTopic.value;
  cabinetTopic.replaceChildren(...guides.map(guide => new Option(guideTitle(guide), guide.topic)));
  if (guides.some(guide => guide.topic === selectedTopic)) cabinetTopic.value = selectedTopic;
  // A late topic registered during the same activation can be added to the round by re-issuing.
  reissue.disabled = working || !active || !guides.length;
  const selected = selectedEntry();
  const isCurrent = sameShift(active, current?.shift);
  content.hidden = !selected;
  content.textContent = selected?.text ?? '';
  print.disabled = !selected;
  slip.disabled = !selected || !isCurrent || Boolean(current.cabinet);
  returnPrint.disabled = !current?.cabinet || printed !== current.id;
  if (selected) target.textContent = isCurrent ? '这是本站当前值守的资料。' : '这是过去的值守资料，只可读取和打印。';
  showMissing();
}

// Issue or re-issue a packet for the active round. Topics that are not currently available are
// recorded as missing with the exact failure; topics read earlier in the same round are carried
// in from the round record instead of being transferred again. A topic already signed during the
// round also keeps its original number when no new reading is needed.
async function sign(active, guides) {
  const roundId = fieldRoundId(active);
  const entries = [];
  const missing = [];
  for (const guide of guides) {
    const carriedEntry = carriedFieldEntry(site, roundId, guide);
    if (carriedEntry) {
      entries.push(carriedEntry);
      continue;
    }
    try {
      const resource = await openAttachment(guide.topic, AbortSignal.timeout(10000));
      entries.push({ guide, text: resource.text, issuedAt: new Date().toISOString() });
    } catch (error) {
      missing.push({ topic: guide.topic, reason: error.message });
    }
  }
  if (!sameShift(active, siteNotice(site))) throw new Error('本站值守已变更，请返回现行指引核对。');
  if (!entries.length) {
    for (const item of missing) recordFieldMissing(site, roundId, active, item.topic, item.reason);
    return { packet: undefined, missing, empty: true };
  }
  const packet = await makeFieldPacket(active, entries, missing,
    ticketsForTopics(site, roundId, entries.map(entry => entry.guide.topic)));
  rememberFieldPacket(packet);
  for (const item of missing) recordFieldMissing(site, packet.roundId, active, item.topic, item.reason);
  downloadJSON(packet, `field-guide-${packet.id}.json`);
  return { packet, missing };
}

async function exportPacket() {
  const active = siteNotice(site);
  const guides = selectedTopics(currentGuides(active));
  if (!guides.length) {
    source.textContent = '请至少选择一个本次要签出的主题。';
    return;
  }
  source.textContent = '正在取本站公开说明。';
  try {
    const { packet, missing, empty } = await sign(active, guides);
    if (empty) {
      source.textContent = `本次没有可随包交付的主题，未下载新包，也未改动任何已办理结果。${missing.map(item => `${GUIDE_TOPICS[item.topic]}：${item.reason}`).join('；')}`;
      return;
    }
    const short = guides.length < currentGuides(active).length;
    source.textContent = [
      `已下载 ${packet.entries.length} 份本站导引。`,
      missing.length ? `${missing.map(item => GUIDE_TOPICS[item.topic]).join('、')}未取到，已在包内按实际失败记明。` : '',
      short ? '未选入的主题没有改动。' : '',
    ].filter(Boolean).join('');
  } catch (error) {
    source.textContent = error.message;
  }
}

issue.addEventListener('click', async () => {
  if (working || issue.disabled) return;
  working = true;
  show();
  try {
    await exportPacket();
  } finally {
    working = false;
    show();
  }
});

reissue.addEventListener('click', async () => {
  if (working || reissue.disabled) return;
  working = true;
  show();
  reissueStatus.textContent = '正在按同一轮补出所缺主题。';
  try {
    await exportPacket();
    reissueStatus.textContent = source.textContent;
  } catch (error) {
    reissueStatus.textContent = error.message;
  } finally {
    working = false;
    show();
  }
});

cabinetIssue.addEventListener('click', async () => {
  const active = siteNotice(site);
  const guide = currentGuides(active).find(row => row.topic === cabinetTopic.value);
  if (working || !guide) return;
  working = true;
  show();
  source.textContent = '正在核对柜内纸面资料。';
  try {
    const work = await prepareCabinetPrint(active, guide);
    if (!sameShift(active, siteNotice(site))) throw new Error('请先重新核对本站值守。');
    downloadJSON(work, `cabinet-print-${work.packet.id}.json`);
    source.textContent = '已下载核对完成的柜内纸面资料。';
  } catch (error) {
    source.textContent = error.message;
  } finally {
    working = false;
    show();
  }
});

input.addEventListener('change', async () => {
  const file = input.files[0];
  current = undefined;
  printed = undefined;
  choice.replaceChildren();
  target.textContent = '';
  show();
  if (!file) return;
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error('导引包超过 2 MiB。');
    const text = await file.text();
    const packet = JSON.parse(text)?.type === 'station-cabinet-print-work'
      ? await readCabinetPrint(text)
      : await readFieldPacket(text);
    if (input.files[0] !== file) return;
    if (packet.shift.site !== site) throw new Error('请选择已签给本站的导引包。');
    current = packet;
    choice.replaceChildren(...packet.entries.map(entry => new Option(guideTitle(entry.guide), entry.guide.topic)));
    show();
  } catch (error) {
    if (input.files[0] === file) target.textContent = error.message;
  }
});

choice.addEventListener('change', show);
print.addEventListener('click', () => {
  const entry = selectedEntry();
  if (!entry) return;
  makeFieldPrint(current, entry);
  printed = current.id;
  show();
  target.textContent = '已下载可在脱机终端读取的公开导引。';
});
slip.addEventListener('click', () => {
  const entry = selectedEntry();
  if (!entry) return;
  try {
    const artifact = prepareFieldSlip(current, entry, siteNotice(site));
    downloadJSON(artifact, `guide-${artifact.topic ?? entry.guide.topic}-${artifact.id}.json`);
    rememberFieldTicket(site, current.roundId, artifact.topic ?? entry.guide.topic,
      { id: artifact.id, issuedAt: artifact.issuedAt ?? new Date().toISOString() });
    const prior = current?.tickets?.[entry.guide.topic];
    target.textContent = prior
      ? `该主题此前已办，沿用原预约号 ${artifact.id} 和原时刻 ${artifact.issuedAt}。`
      : `已签出${GUIDE_TOPICS[entry.guide.topic]}预约凭据 ${artifact.id}。`;
  } catch (error) {
    target.textContent = error.message;
  }
});
returnPrint.addEventListener('click', () => {
  if (!current?.cabinet || printed !== current.id) return;
  const receipt = makePrintReturn(current);
  downloadJSON(receipt, `cabinet-print-return-${receipt.id}.json`);
  target.textContent = '已确认交付并下载柜内纸面领用回条。';
});

// Import the counter's real result even after the original dispatch page has closed. The number
// comes from the counter record; importing before or after the counter result never issues a new
// number, and an older explanation is never treated as delivery.
element('counter-import').addEventListener('submit', async event => {
  event.preventDefault();
  const file = element('counter-file').files[0];
  if (!file || !site) return;
  try {
    const results = readCounterBatch(await file.text(), site);
    if (element('counter-file').files[0] !== file) return;
    let kept = 0;
    for (const result of results) {
      if (!result.roundId) continue;
      rememberFieldResult(site, result.roundId, result);
      kept++;
    }
    element('counter-status').textContent = `已核对 ${results.length} 笔柜台实际办理，登记 ${kept} 笔到对应轮次。`;
  } catch (error) {
    if (element('counter-file').files[0] === file) element('counter-status').textContent = error.message;
  }
});

// Read back the real number and times a counter or an imported result actually recorded. This
// only reads; it never issues a number, so checking before or after the counter result arrives
// can never create a second valid number for the same walking item.
element('lookup').addEventListener('submit', event => {
  event.preventDefault();
  const code = element('lookup-code').value.trim();
  const found = findFieldTicket(site, code);
  if (!found) {
    element('lookup-status').textContent = '本机没有这个预约号的实际办理记录。';
    element('lookup-result').textContent = '';
    return;
  }
  const result = found.ticket.result;
  element('lookup-status').textContent = result
    ? `${GUIDE_TOPICS[found.topic]} · ${found.ticket.id}`
    : `${GUIDE_TOPICS[found.topic]} · ${found.ticket.id}（凭据已签出，尚无柜台事实）`;
  element('lookup-result').textContent = result
    ? [`预约 ${result.reservedAt}`, result.checkedInAt ? `报到 ${result.checkedInAt}` : '',
      result.settledAt ? `兑现 ${result.settledAt}` : '尚未兑现',
      `柜台 ${result.exportedAt} 导出`].filter(Boolean).join(' · ')
    : '';
});
window.addEventListener('storage', event => {
  if (event.key === SITE_NOTICES) show();
});
show();
