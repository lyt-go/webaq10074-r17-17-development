// Round identity shared by the field packet, the desk intake and the counter.
//
// A round is one station's activation of one formal briefing (the same build, publication and
// activation). Re-issuing a packet after a topic was registered late stays in the same round; a
// new activation starts a new round, which is what lets the same walking topic legitimately
// produce an independent new number for different travelers at the same station.

export function fieldRoundId(shift) {
  return `field-round:${shift.site}:${shift.buildId}:${shift.activatedAt}`;
}

// A round and a topic map to exactly one credential number. Signing the walking topic again from
// a re-issued packet therefore yields the original number instead of a new valid one; a different
// round produces an independent number.
export function roundCredentialId(roundId, topic) {
  const hash = `${digest(roundId + '\u0000' + topic)}${digest(topic + '\u0000' + roundId)}`.padEnd(32, '0');
  const value = hash.slice(0, 32).split('');
  value[16] = ((parseInt(value[16], 16) & 0x3) | 0x8).toString(16);
  const joined = value.join('');
  return `${joined.slice(0, 8)}-${joined.slice(8, 12)}-4${joined.slice(13, 16)}-${joined.slice(16, 20)}-${joined.slice(20)}`;
}

function digest(text) {
  // Synchronous stable hash used only to derive local identifiers; it is not a signature.
  let first = 0x811c9dc5;
  let second = 0x1000193;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ code, 0x85ebca6b) >>> 0;
    second = (second ^ (second >>> 13)) >>> 0;
  }
  return first.toString(16).padStart(8, '0') + second.toString(16).padStart(8, '0')
    + (first ^ second).toString(16).padStart(8, '0');
}
