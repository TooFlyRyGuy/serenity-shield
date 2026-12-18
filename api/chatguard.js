'use strict';
const crypto=require('node:crypto');
const uuidId=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
const alertId=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
const identifier=v=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\x00-\x20\x7f]/.test(v);
function verified(encoded,secret){
 if(typeof encoded!=='string'||encoded.length>8192||!/^[\w+\/-]+={0,2}$/.test(encoded))throw Error();
 const b=Buffer.from(encoded,'base64');
 let i=1;
 function take(n){if(!Number.isSafeInteger(n)||n<0||i+n>b.length)throw Error();const out=b.subarray(i,i+n);i+=n;return out}
 const iv=take(b[0]),aad=take(take(2).readUInt16LE()),data=take(take(4).readUInt32LE()),tag=take(16);
 if(i!==b.length)throw Error();
 const d=crypto.createDecipheriv('aes-256-gcm',crypto.createHash('sha256').update(secret).digest(),iv);
 d.setAAD(aad);d.setAuthTag(tag);
 const obj=JSON.parse(Buffer.concat([d.update(data),d.final()]));
 const expiry=Number(obj.exp);
 if(!Number.isFinite(expiry)||(expiry<1e11?expiry*1000:expiry)<=Date.now()||obj.typ!=='meeting'||!identifier(obj.mid)||!identifier(obj.uid)||obj.pid)throw Error();
 return obj;
}
// Only enrolled private-beta accounts; replace with verified paid entitlement at launch.
// The Zoom context authenticates the principal and meeting, not their role. The
// Worker independently checks original-host status on Zoom's signed start webhook.
module.exports=async function(req,res){
 res.setHeader('Cache-Control','private, no-store');
 const fail=code=>{res.statusCode=code;res.end()};
 if(req.method!=='POST')return fail(405);
 const {ZOOM_CLIENT_SECRET:secret,CHATGUARD_STATUS_URL:url,HOST_KEY:key,CHATGUARD_HOST_IDS:ids}=process.env;
 if(!secret||!url||!key||key.length<32||!ids)return fail(503);
 let ctx;
 try{ctx=verified(req.headers['x-zoom-context'],secret)}catch{return fail(401)}
 if(!ids.split(',').map(s=>s.trim()).includes(ctx.uid))return fail(403);
 const action=req.headers['x-chatguard-action'],session=req.headers['x-chatguard-session'];
 if(!['arm','status','stop'].includes(action)||typeof session!=='string'||! /^[a-f0-9]{32}$/.test(session))return fail(400);
 try{
  const target=new URL('/session',url);
  if(target.protocol!=='https:'||target.username||target.password)return fail(503);
  const response=await fetch(target,{method:'POST',headers:{Authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify({room:ctx.mid,user:ctx.uid,session,action,evidence:action==='arm'&&req.headers['x-chatguard-evidence']==='1'}),redirect:'error',signal:AbortSignal.timeout(3500)});
  if(!response.ok)return fail([403,409,410,429,503].includes(response.status)?response.status:502);
  const {count,state,alerts,full}=await response.json();
  if(!Number.isSafeInteger(count)||count<0||typeof state!=='string'||!Array.isArray(alerts)||typeof full!=='boolean')return fail(502);
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({count,state,full,alerts:alerts.slice(0,8).map(({label,at,span,delay,id,targetUUID,evidence})=>{
    const out={label,at,span,delay};
    if(alertId(id))out.id=id;
    if(uuidId(targetUUID))out.targetUUID=targetUUID.toLowerCase();
    if(evidence&&typeof evidence.text==='string'&&evidence.text.length<=2048&&evidence.repetitions===3)out.evidence={text:evidence.text,truncated:evidence.truncated===true,repetitions:3};
    return out;
   })}));
 }catch{return fail(502)}
};
