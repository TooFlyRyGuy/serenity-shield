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
 const action=req.headers['x-chatguard-action'],session=req.headers['x-chatguard-session'],mode=req.headers['x-chatguard-mode'],audio=req.headers['x-audioguard'];
 const code=req.headers['x-shield-code'],participant=req.headers['x-shield-participant'],operation=req.headers['x-shield-operation'],alert=req.headers['x-shield-alert'],result=req.headers['x-shield-result'],autoSpam=req.headers['x-shield-auto-spam'],autoRename=req.headers['x-shield-auto-rename'];
 const delegated=['claim','lead-status','leave-lead','lock','unlock'].includes(action);
 if(!ids.split(',').map(s=>s.trim()).includes(ctx.uid)&&!delegated)return fail(403);
 if(['invite','claim'].includes(action)&&(!alertId(code)||!uuidId(participant)))return fail(400);
 if(['lock','unlock','standalone-lock','standalone-unlock'].includes(action)&&!alertId(operation))return fail(400);
 if(alert!==undefined&&(!alertId(alert)||action!=='lock')||result!==undefined&&(!['confirmed','uncertain','failed'].includes(result)||action!=='unlock')||action==='reclaim'&&participant!==undefined&&!uuidId(participant))return fail(400);
 if([autoSpam,autoRename].some(v=>v!==undefined&&!['0','1'].includes(v)))return fail(400);
 if(audio!==undefined&&!['0','1'].includes(audio))return fail(400);
 if(mode!==undefined&&!['high','normal','low'].includes(mode))return fail(400);
 if(!['arm','status','stop','invite','claim','lead-status','reclaim','leave-lead','lock','unlock','standalone-lock','standalone-unlock'].includes(action)||typeof session!=='string'||! /^[a-f0-9]{32}$/.test(session))return fail(400);
 try{
  const target=new URL('/session',url);
  if(target.protocol!=='https:'||target.username||target.password)return fail(503);
  const response=await fetch(target,{method:'POST',headers:{Authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify({room:ctx.mid,user:ctx.uid,session,action,evidence:action==='arm'&&req.headers['x-chatguard-evidence']==='1',mode,...(action==='arm'&&audio==='1'?{audio:true}:{}),...(['invite','claim'].includes(action)?{code,participant}:{}),...(['lock','unlock','standalone-lock','standalone-unlock'].includes(action)?{operation}:{}),...(alert?{alert}:{}),...(result?{result}:{}),...(action==='reclaim'&&participant?{participant}:{}),...(['arm','status'].includes(action)&&autoSpam!==undefined?{autoSpam:autoSpam==='1'}:{}),...(['arm','status'].includes(action)&&autoRename!==undefined?{autoRename:autoRename==='1'}:{})}),redirect:'error',signal:AbortSignal.timeout(3500)});
  if(!response.ok)return fail([403,409,410,423,429,503].includes(response.status)?response.status:502);
  const {count,state,alerts,full,diagnostics,mode:activeMode,audioState,audioAlerts,leader,leadState,leadParticipant,operationPending,audioEnabled,evidenceEnabled,leadNotice,monitorParticipants,monitorCount,sharedResults,audioMetrics,autoSpam:sharedSpam,autoRename:sharedRename}=await response.json();
  if(!Number.isSafeInteger(count)||count<0||typeof state!=='string'||!Array.isArray(alerts)||typeof full!=='boolean')return fail(502);
  res.setHeader('Content-Type','application/json');
  const diag={};
  for(const k of ['protocol','reportedProtocol','identityEvents','chatIdentityEvents','identityMedia','mappings','rejected','conflicts'])if(Number.isSafeInteger(diagnostics?.[k])&&diagnostics[k]>=0&&diagnostics[k]<=9999)diag[k]=diagnostics[k];
  const safeAudioState=['off','waiting','connecting','connected','active','unavailable','interrupted'].includes(audioState)?audioState:undefined;
  const safeAudioAlerts=Array.isArray(audioAlerts)?audioAlerts.slice(0,8).flatMap(a=>{
    if(!alertId(a?.id)||!Number.isSafeInteger(a.at)||!Number.isSafeInteger(a.duration)||a.duration<1000||a.duration>30000||!Number.isSafeInteger(a.levelDb)||a.levelDb<-96||a.levelDb>0||!['microphone','shared'].includes(a.source))return [];
    const out={id:a.id,at:a.at,duration:a.duration,levelDb:a.levelDb,source:a.source};
    if(['verified','pending','expired','v1','conflict','interrupted','unavailable'].includes(a.mapping))out.mapping=a.mapping;
    if(a.mapping==='verified'&&uuidId(a.targetUUID))out.targetUUID=a.targetUUID.toLowerCase();
    return [out];
  }):[];
  const db=v=>Number.isInteger(v)&&v>=-96&&v<=0;
  const ms=v=>Number.isInteger(v)&&v>=0&&v<=30000;
  const metrics=audioMetrics&&((audioMetrics.levelDb===null)||db(audioMetrics.levelDb))&&db(audioMetrics.peakDb)&&db(audioMetrics.thresholdDb)&&ms(audioMetrics.requiredMs)&&ms(audioMetrics.aboveMs)&&Number.isSafeInteger(audioMetrics.samples)&&audioMetrics.samples>=0?Object.fromEntries(['levelDb','peakDb','thresholdDb','requiredMs','aboveMs','samples'].map(k=>[k,audioMetrics[k]])):undefined;
  res.end(JSON.stringify({count,state,full,audioMetrics:metrics,autoSpam:typeof sharedSpam==='boolean'?sharedSpam:undefined,autoRename:typeof sharedRename==='boolean'?sharedRename:undefined,monitorCount:Number.isSafeInteger(monitorCount)&&monitorCount>=0&&monitorCount<=33?monitorCount:undefined,monitorParticipants:Array.isArray(monitorParticipants)?monitorParticipants.filter(uuidId).slice(0,32):[],sharedResults:Array.isArray(sharedResults)?sharedResults.filter(x=>alertId(x?.alert)&&['confirmed','uncertain','failed'].includes(x.result)).slice(-200).map(({alert,result,role,participant,at})=>({alert,result,role:['host','cohost'].includes(role)?role:undefined,participant:uuidId(participant)?participant:undefined,at:Number.isSafeInteger(at)?at:undefined})):[],leader:typeof leader==='boolean'?leader:undefined,leadState:['host','invited','cohost','disconnected'].includes(leadState)?leadState:undefined,leadParticipant:uuidId(leadParticipant)?leadParticipant:undefined,operationPending:operationPending===true,leadNotice:['disconnected','returned','reclaimed'].includes(leadNotice)?leadNotice:undefined,audioEnabled:audioEnabled===true,evidenceEnabled:evidenceEnabled===true,diagnostics:diag,audioState:safeAudioState,audioAlerts:safeAudioAlerts,mode:['high','normal','low'].includes(activeMode)?activeMode:undefined,alerts:alerts.slice(0,8).map(({label,at,span,delay,id,targetUUID,evidence,mapping,senderId,repetitions,pattern})=>{
    const out={label,at,span,delay};
    if(pattern==='alternating'&&[4,6].includes(repetitions)){out.pattern=pattern;out.repetitions=repetitions;}
    else if([2,3,4].includes(repetitions)){out.repetitions=repetitions;if(pattern==='variation')out.pattern=pattern;}
    if(alertId(id))out.id=id;
    if(['verified','pending','expired','v1','conflict','interrupted','unavailable'].includes(mapping))out.mapping=mapping;
    if(mapping==='verified'&&uuidId(targetUUID))out.targetUUID=targetUUID.toLowerCase();
    if(Number.isSafeInteger(senderId)&&senderId>0&&senderId<=4294967295)out.senderId=senderId;
    if(!pattern&&evidence&&typeof evidence.text==='string'&&evidence.text.length<=2048&&[2,3,4].includes(evidence.repetitions)&&evidence.repetitions===(repetitions||3))out.evidence={text:evidence.text,truncated:evidence.truncated===true,repetitions:evidence.repetitions};
    return out;
   })}));
 }catch{return fail(502)}
};
