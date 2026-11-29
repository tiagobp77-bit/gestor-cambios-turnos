// This staging deployment may attest its target, but it cannot forward user data
// or schedule notifications until the calendar conservation checks have passed.
const IDENTITY = 'https://script.google.com/macros/s/AKfycbyfWn0XArDLs9Qj5NjB_AumcZMchvWVFBF1XbdQq_4awVTj7GwWiW_QXXmxae5ic3fsqw/exec?action=stagingIdentity';
const BOOK = '1flPq0-gp3evk9YietOKQw3w9MRFHOkd4I7zEpra15HQ';
const SCRIPT = '1ZUp-a66qE7JXTvcYRlQwWp3pqEwdeWaXu9uc2GCbrcn7mzKHslxLS0jW';

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const closed = () => res.status(503).json({status: 'error', code: 'STAGING_ISOLATED', message: 'Pruebas bloqueadas hasta verificar la copia.'});
  if (req.method !== 'GET' || req.query?.action !== 'stagingIdentity') return closed();
  try {
    const response = await fetch(IDENTITY, {signal: AbortSignal.timeout(15000)});
    if (!response.ok) return closed();
    const data = await response.json();
    if (data.status !== 'success' || data.book !== BOOK || data.script !== SCRIPT ||
        data.environment !== 'isolated-staging' || data.communications !== false) return closed();
    return res.status(200).json({status: 'success', environment: data.environment, communications: false, writes: false});
  } catch {
    return closed();
  }
};
