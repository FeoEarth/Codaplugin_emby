// SPDX-License-Identifier: AGPL-3.0-or-later
// Static playback transfers the whole file, including the picture. BitRate
// on an individual MediaStream describes a different quantity.
export function fileRate(source, durationMs) {
  if (Number.isSafeInteger(source.Size) && source.Size > 0 && durationMs > 0)
    return source.Size * 8000 / durationMs;
  const rate = source.Bitrate ?? source.BitRate;
  if (Number.isSafeInteger(rate) && rate > 0) return rate;
}

export function rateLabel(rate) {
  if (!Number.isFinite(rate) || rate <= 0) return '';
  return rate < 1000000 ? Math.ceil(rate / 1000) + ' kbps' : (rate / 1000000).toFixed(1) + ' Mbps';
}

export const windowBits = 256 * 1024 * 8;

// PlaybackInfo gives a latency hint without another speed-test request. Keep
// at least half of the window's playback time available for transferring data.
export function useWindows(rate, lookupMs) {
  const duration = 1000 * windowBits / rate;
  return duration >= 1000 && lookupMs <= duration / 2;
}

// A rule is entered by the user, never inferred from a shared DNS suffix.
// Limit it to one sibling hostname or an explicit one-label wildcard.
export function nodeRule(base, value) {
  if (!base.startsWith('https://') || typeof value !== 'string') return;
  const name = value.trim().toLowerCase();
  const host = new URL(base).hostname.toLowerCase();
  const labels = host.split('.');
  const dns = label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label);
  if (labels.length < 3 || !labels.every(dns) || !/^[a-z]{2,}$/.test(labels.at(-1))) return;
  const [first, ...rest] = name.split('.');
  if ((first === '*' || dns(first)) && rest.join('.') === labels.slice(1).join('.')) return name;
}

// Only promote a server-issued HTTPS redirect that changes the hostname
// alone. Do not reconstruct credentials, copy headers, or fetch the node in
// JavaScript. Coda applies the live media grant to the returned URL.
export function playbackNode(base, rule, grant, location) {
  if (!rule || rule !== nodeRule(base, rule) || !grant.startsWith(base + '/') ||
      typeof location !== 'string' || location.length > 8192) return;
  const target = /^https:\/\/([a-z0-9.-]+)(:\d{1,5})?(\/[^\s\\#,]+)$/i.exec(location);
  if (!target) return;
  const host = target[1].toLowerCase();
  if (nodeRule(base, host) !== host || (rule !== host && !rule.startsWith('*.'))) return;
  const { origin, port, hostname } = new URL(base);
  if (host === hostname || (target[2] || '') !== (port ? ':' + port : '') ||
      target[3] !== grant.slice(origin.length)) return;
  return location;
}
