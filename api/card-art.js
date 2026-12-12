// POST /api/card-art
//   { source: { url } }          download an image, clean it up, store it
//   { source: { data } }         same, for an uploaded file sent as a data URL
//   { delete: [url, ...] }       remove art this endpoint stored earlier (after it's been replaced)
// Answers { image_url, width, low_res, rotated, detected, source_width, source_height }.
//
// Requires the dashboard's session token. It is checked by asking n8n (GET /cards-api/settings), so this
// function never holds the JWT secret. Processed art goes to Vercel Blob (public store, unguessable paths)
// as card-art/<random>/w<width>.webp; the front end reads the width and the smaller size from that path.
import { randomBytes } from 'node:crypto';
import { put, del } from '@vercel/blob';
import { processCardImage, ArtError, SIZES } from './_lib/card-image.js';
import { fetchImage } from './_lib/fetch-image.js';

const N8N = process.env.N8N_CARDS_API || 'https://n8n.accel-ar-ate.io/webhook/cards-api';
const ORIGIN = 'https://money.dionshields.com';
const DATA_RE = /^data:image\/(png|jpe?g|webp|gif|avif);base64,([A-Za-z0-9+/]+=*)$/i;
export const ART_URL_RE = /^https:\/\/[a-z0-9]+\.public\.blob\.vercel-storage\.com\/card-art\/[a-f0-9]{24}\/w\d+\.webp$/;

function send(res, status, body) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).end(JSON.stringify(body));
}

async function signedIn(req) {
  const auth = String(req.headers.authorization || '');
  if (!/^Bearer\s+[\w-]+\.[\w-]+\.[\w-]+$/.test(auth)) return false;
  const r = await fetch(`${N8N}/settings`, { headers: { Authorization: auth }, signal: AbortSignal.timeout(10000) }).catch(() => null);
  if (!r) throw new ArtError("Couldn't reach the dashboard API to check your sign-in.", 503);
  return r.ok;
}

// Every stored size of one piece of art, from the URL of its largest size.
function siblings(url) {
  const m = url.match(/^(.*\/)w(\d+)\.webp$/);
  return [...new Set([Number(m[2]), ...SIZES.filter(s => s < Number(m[2]))])].map(w => `${m[1]}w${w}.webp`);
}

export default async function handler(req, res) {
  if (req.headers.origin && req.headers.origin !== ORIGIN) return send(res, 403, { error: 'Not allowed from this site.' });
  if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' });
  try {
    if (!(await signedIn(req))) return send(res, 401, { error: 'Sign in again.' });
    if (!process.env.BLOB_READ_WRITE_TOKEN) {
      return send(res, 503, { error: 'Image storage is not set up yet: connect a public Vercel Blob store to this project.' });
    }
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});

    if (Array.isArray(body.delete)) {
      const urls = body.delete.filter(u => ART_URL_RE.test(String(u))).flatMap(siblings);
      if (urls.length) await del(urls).catch(() => {});   // already gone is fine
      return send(res, 200, { deleted: urls.length });
    }

    const src = body.source || {};
    let input;
    if (typeof src.data === 'string') {
      const m = src.data.match(DATA_RE);
      if (!m) throw new ArtError('Upload a PNG, JPEG, WebP, GIF or AVIF image.', 400);
      input = Buffer.from(m[2], 'base64');
    } else if (typeof src.url === 'string' && src.url.trim()) {
      input = await fetchImage(src.url.trim());
    } else {
      throw new ArtError('Send an image link or file.', 400);
    }

    const out = await processCardImage(input);
    const dir = `card-art/${randomBytes(12).toString('hex')}`;
    const stored = await Promise.all(out.variants.map(v => put(`${dir}/w${v.width}.webp`, v.buffer, {
      access: 'public', contentType: 'image/webp', addRandomSuffix: false, cacheControlMaxAge: 31536000,
    })));
    return send(res, 200, {
      image_url: stored[0].url,
      width: out.width,
      low_res: out.lowRes,
      rotated: out.rotated,
      detected: out.detected,
      source_width: out.sourceWidth,
      source_height: out.sourceHeight,
    });
  } catch (e) {
    if (e instanceof ArtError) return send(res, e.status, { error: e.message });
    console.error('card-art failed', e);
    return send(res, 500, { error: 'Processing the image failed. Try another image.' });
  }
}
