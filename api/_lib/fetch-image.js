// Downloads an image from a public https URL for processing. Refuses private and local addresses
// (checked on every redirect hop), caps size and time, and only accepts image responses.
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { ArtError } from './card-image.js';

const MAX_BYTES = 15 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const TIMEOUT_MS = 12000;
// Many issuer sites turn away requests that don't look like a browser.
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

function privateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return privateAddress(v.slice(7));
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('ff');
}

async function checkUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new ArtError('That is not a valid link.', 400); }
  if (u.protocol !== 'https:') throw new ArtError('Use an https:// link.', 400);
  if (u.username || u.password) throw new ArtError('Links with a username or password are not allowed.', 400);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new ArtError(`Couldn't find the site ${u.hostname}.`, 400);
  if (addrs.some(a => privateAddress(a.address))) throw new ArtError('That link points to a private address.', 400);
  return u;
}

export async function fetchImage(raw) {
  let url = await checkUrl(raw);
  for (let hop = 0; ; hop++) {
    const res = await fetch(url, { headers: HEADERS, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) })
      .catch(e => { throw new ArtError(e.name === 'TimeoutError' ? `${url.hostname} took too long to respond.` : `Couldn't download from ${url.hostname}.`, 502); });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      if (hop >= MAX_REDIRECTS) throw new ArtError('That link redirects too many times.', 502);
      url = await checkUrl(new URL(res.headers.get('location'), url).href);
      continue;
    }
    if (res.status === 401 || res.status === 403) {
      throw new ArtError(`${url.hostname} blocked the download. Save the image from your browser and upload the file instead.`, 502);
    }
    if (!res.ok) throw new ArtError(`${url.hostname} answered HTTP ${res.status} for that link.`, 502);
    const type = (res.headers.get('content-type') || '').toLowerCase();
    if (!type.startsWith('image/')) {
      throw new ArtError(type.includes('html')
        ? 'That link is a web page, not an image. Right-click the card picture and choose "Copy Image Address".'
        : 'That link is not an image.', 422);
    }
    if (Number(res.headers.get('content-length') || 0) > MAX_BYTES) throw new ArtError('That image is over 15 MB.', 413);
    const chunks = []; let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > MAX_BYTES) throw new ArtError('That image is over 15 MB.', 413);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
}
