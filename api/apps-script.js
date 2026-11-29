// Staging only. Never fall back to a production endpoint or run notice workers.
const IDENTITY = 'https://script.google.com/macros/s/AKfycbyfWn0XArDLs9Qj5NjB_AumcZMchvWVFBF1XbdQq_4awVTj7GwWiW_QXXmxae5ic3fsqw/exec?action=stagingIdentity';
const BOOK = '1flPq0-gp3evk9YietOKQw3w9MRFHOkd4I7zEpra15HQ';
const SCRIPT = '1ZUp-a66qE7JXTvcYRlQwWp3pqEwdeWaXu9uc2GCbrcn7mzKHslxLS0jW';

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const closed = () => res.status(503).json({status: 'error', code: 'STAGING_ISOLATED', message: 'Pruebas bloqueadas hasta verificar la copia.'});
  const host = 'gestor-cambios-turnos-staging.vercel.app';
  if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'https://' + host)) return closed();
  const query = req.query || {};
  const action = req.method === 'GET' ? query.action : req.body?.action;
  const probe = req.method === 'GET' && action === 'stagingIdentity';
  const allowed = ['stagingAccess','getDoctors','getDashboard','getTomorrowOrganization','getHistory','getDraft','getHealth','googleAuth','login','register','changePassword','resetPassword','saveDraft','deleteDraft','submitShiftChanges','checkDashboardCollision','cancelShifts'];
  if (!probe && (!['GET','POST'].includes(req.method) || !allowed.includes(action))) return closed();
  const deny = () => {
    res.setHeader('WWW-Authenticate', 'Basic realm="TurnoSync STAGING", charset="UTF-8"');
    return res.status(401).json({status:'error',code:'STAGING_AUTH'});
  };
  const auth = /^Basic (\S+)$/i.exec(req.headers.authorization || '');
  const password = auth && /^staging:([a-f0-9]{64})$/.exec(Buffer.from(auth[1],'base64').toString('utf8'))?.[1];
  if (!probe && !password) return deny();
  try {
    const response = await fetch(IDENTITY, {signal: AbortSignal.timeout(15000)});
    if (!response.ok) return closed();
    const data = await response.json();
    if (data.status !== 'success' || data.book !== BOOK || data.script !== SCRIPT ||
        data.environment !== 'isolated-staging' || data.communications !== false) return closed();
    if (probe) return res.status(200).json({status:'success',environment:data.environment,communications:false,writes:data.ready===true});
    if (data.ready !== true) return closed();
    const upstream = await fetch(IDENTITY.split('?')[0],{
      method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'},
      body:JSON.stringify({method:req.method,password,data:req.method === 'GET' ? query : req.body}),
      signal:AbortSignal.timeout(180000)
    });
    if (!upstream.ok) return closed();
    const result = await upstream.json();
    if (result.code === 'STAGING_AUTH') return deny();
    if (result.code === 'STAGING_ISOLATED') return closed();
    if (action === 'stagingAccess' && result.status === 'success') return res.redirect(303,'/');
    delete result._notificationWork;
    return res.status(200).json(result);
  } catch {
    return closed();
  }
};
