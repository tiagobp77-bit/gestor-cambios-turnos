// Staging only. Never fall back to a production endpoint or run notice workers.
const IDENTITY = 'https://script.google.com/macros/s/AKfycbyk6beVcp9hkqzECo-jclFJrIYBHCKQ9QHfistOrKiTTccM3d3acYkUWUtSLGvY2L7CiA/exec?action=stagingIdentity';
const BOOK = '1flPq0-gp3evk9YietOKQw3w9MRFHOkd4I7zEpra15HQ';
const SCRIPT = '1ZUp-a66qE7JXTvcYRlQwWp3pqEwdeWaXu9uc2GCbrcn7mzKHslxLS0jW';

const { OAuth2Client } = require('google-auth-library');
const googleClient = new OAuth2Client();
const googleAudience = '984259317461-jdt2jq6fv654n8lkn6347f846e04s0hl.apps.googleusercontent.com';

let verifiedIdentity;
let verifiedUntil = 0;
async function readStagingIdentity(force) {
  if (!force && verifiedUntil > Date.now()) return verifiedIdentity;
  const response = await fetch(IDENTITY, {signal: AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error('Staging no disponible');
  const data = await response.json();
  if (data.status !== 'success' || data.book !== BOOK || data.script !== SCRIPT ||
      data.environment !== 'isolated-staging' || data.communications !== false) {
    verifiedUntil=0; throw new Error('Destino incorrecto');
  }
  verifiedIdentity = data;
  verifiedUntil = data.ready===true ? Date.now()+30000 : 0;
  return data;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const closed = () => res.status(503).json({status: 'error', code: 'STAGING_ISOLATED', message: 'Pruebas bloqueadas hasta verificar la copia.'});
  const host = 'gestor-cambios-turnos-staging.vercel.app';
  if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'https://' + host)) return closed();
  const query = req.query || {};
  const action = req.method === 'GET' ? query.action : req.body?.action;
  const probe = req.method === 'GET' && action === 'stagingIdentity';
  const allowed = ['stagingAccess','logout','setThirdPartyConsent','swapChoices','previewSwap','submitSwap','offerBoard','publishOffers','previewOffer','acceptOffer','cancelOffer','getDoctors','getDashboard','getTomorrowOrganization','getHistory','getDraft','getHealth','googleAuth','login','register','changePassword','resetPassword','saveDraft','deleteDraft','submitShiftChanges','checkDashboardCollision','cancelShifts'];
  if (!probe && (!['GET','POST'].includes(req.method) || !allowed.includes(action))) return closed();
  const deny = () => {
    res.setHeader('WWW-Authenticate', 'Basic realm="TurnoSync STAGING", charset="UTF-8"');
    return res.status(401).json({status:'error',code:'STAGING_AUTH'});
  };
  const auth = /^Basic (\S+)$/i.exec(req.headers.authorization || '');
  const password = auth && /^staging:([a-f0-9]{64})$/.exec(Buffer.from(auth[1],'base64').toString('utf8'))?.[1];
  if (!probe && !password) return deny();
  try {
    const data = await readStagingIdentity(probe);
    if (probe) return res.status(200).json({status:'success',environment:data.environment,communications:false,writes:data.ready===true});
    if (data.ready !== true) return closed();
    const dataToSend={...(req.method==='GET'?query:req.body),session:req.headers['x-turnosync-session'] || ''};
    const envelope={method:req.method,password,data:dataToSend};
    if(action==='googleAuth') {
      if(req.method!=='POST' || typeof dataToSend.credential!=='string' || dataToSend.credential.length>10000) return deny();
      const key=process.env.TURNOSYNC_STAGING_IDENTITY_KEY;
      if(!key || !/^[a-f0-9]{64}$/.test(key)) return closed();
      try {
        const ticket=await googleClient.verifyIdToken({idToken:dataToSend.credential,audience:googleAudience});
        const claims=ticket.getPayload();
        if(!claims?.sub || claims.email_verified!==true || !claims.email) return deny();
        envelope.verifiedGoogle={email:claims.email,name:claims.name,photoUrl:claims.picture};
        envelope.identityKey=key;
        delete dataToSend.credential;
      } catch { return deny(); }
    }
    const upstream = await fetch(IDENTITY.split('?')[0],{
      method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'},
      body:JSON.stringify(envelope),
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
