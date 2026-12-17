const crypto=require('node:crypto');
function verified(encoded,secret){
 const b=Buffer.from(encoded,'base64');
 let i=1;
 function take(n){if(i+n>b.length)throw Error();const out=b.subarray(i,i+n);i+=n;return out}
 const iv=take(b[0]),aad=take(take(2).readUInt16LE()),data=take(take(4).readUInt32LE()),tag=take(16);
 if(i!==b.length)throw Error();
 const d=crypto.createDecipheriv('aes-256-gcm',crypto.createHash('sha256').update(secret).digest(),iv);
 d.setAAD(aad);d.setAuthTag(tag);
 const obj=JSON.parse(Buffer.concat([d.update(data),d.final()]));
 const expiry=Number(obj.exp);
 if(!Number.isFinite(expiry)||(expiry<1e11?expiry*1000:expiry)<=Date.now()||obj.typ!=='meeting'||!obj.mid||!obj.uid)throw Error();
 return obj;
}
module.exports=async function(req,res){
 res.setHeader('Cache-Control','private, no-store');
 const fail=code=>{res.statusCode=code;res.end()};
 if(req.method!=='POST')return fail(405);
 const {ZOOM_CLIENT_SECRET:secret,CHATGUARD_STATUS_URL:url,HOST_KEY:key,CHATGUARD_HOST_IDS:ids}=process.env;
 if(!secret||!url||!key||!ids)return fail(503);
 let ctx;
 try{ctx=verified(req.headers['x-zoom-context'],secret)}catch{return fail(401)}
 if(!ids.split(',').map(s=>s.trim()).includes(ctx.uid))return fail(403);
 try{
  if(new URL(url).protocol!=='https:')return fail(503);
  const response=await fetch(url,{headers:{Authorization:'Bearer '+key,'x-room':Buffer.from(ctx.mid).toString('base64url')},redirect:'error',signal:AbortSignal.timeout(2200)});
  if(!response.ok)return fail(response.status===409?409:502);
  const {count,state,alerts,full}=await response.json();
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({count,state,full,alerts:alerts.slice(0,8).map(({label,at,span,delay})=>({label,at,span,delay}))}));
 }catch{return fail(502)}
};
