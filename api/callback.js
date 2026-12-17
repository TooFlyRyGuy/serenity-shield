// SDK-only test. Never exchange or reflect a Zoom authorization code.
module.exports = function callback(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  if (req.query.error || !req.query.code) {
    res.statusCode = 400;
    return res.end('No authorization code received. Return to Zoom Marketplace to retry.');
  }
  res.end('Serenity Shield | Zoom returned an authorization code. This test discards it. Open Apps in a private Zoom Workplace meeting and select Serenity Shield to check the connection.');
};
