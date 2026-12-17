'use strict';
const crypto = require('node:crypto');
const sign = (key, value) => crypto.createHmac('sha256', key).update(value).digest('hex');
// Zoom sends lifecycle notifications here. Public chat stays on the RTMS worker.
module.exports = async function zoom(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const end = code => { res.statusCode = code; res.end(); };
  if (req.method !== 'POST') return end(405);
  const { ZOOM_SECRET_TOKEN: key, CHATGUARD_STATUS_URL: status } = process.env;
  if (!key) return end(503);
  const ts = req.headers['x-zm-request-timestamp'];
  const sig = req.headers['x-zm-signature'];
  if (!/^\d{10}$/.test(ts) || Math.abs(Date.now()/1000 - Number(ts)) > 300 ||
      typeof sig !== 'string' || !/^v0=[a-f0-9]{64}$/.test(sig)) return end(401);
  let body, event, payload;
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      if ((size += chunk.length) > 65536) return end(413);
      chunks.push(Buffer.from(chunk));
    }
    body = Buffer.concat(chunks).toString('utf8');
    const expected = 'v0=' + sign(key, 'v0:' + ts + ':' + body);
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return end(401);
    ({ event, payload } = JSON.parse(body));
  } catch { return end(400); }
  if (event === 'endpoint.url_validation') {
    const plainToken = payload?.plainToken;
    if (typeof plainToken !== 'string' || !plainToken) return end(400);
    res.setHeader('Content-Type','application/json');
    return res.end(JSON.stringify({plainToken, encryptedToken: sign(key, plainToken)}));
  }
  if (!['meeting.rtms_started','meeting.rtms_stopped'].includes(event)) return end(204);
  if (!status) return end(503);
  try {
    const target = new URL('/zoom', status);
    if (target.protocol !== 'https:' || target.username || target.password) return end(503);
    const result = await fetch(target, {method:'POST', body, redirect:'error',
      signal:AbortSignal.timeout(2200), headers:{'content-type':'application/json',
      'x-zm-request-timestamp':ts, 'x-zm-signature':sig}});
    return end(result.ok ? 204 : 502);
  } catch { return end(502); }
};
