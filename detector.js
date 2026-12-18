'use strict';
// One instance per stream. Store derived keys only.
const thresholds={high:2,normal:3,low:4};
const windowMs=5000;
function detector(key,report,mode='normal') {
 const seen=new Map(),groups=new Map(),aliases=new Map();
 let serial=0, threshold=thresholds[mode]||3, since=-Infinity;
 function setMode(next,now=Date.now()){
  if(!Object.hasOwn(thresholds,next)||next===mode)return;
  mode=next;threshold=thresholds[next];groups.clear();since=now;
 }
 function purge(now){
  for(const [id,t] of seen)if(now-t>60000)seen.delete(id);
  for(const [id,g] of groups)if(now-g.last>15000)groups.delete(id);
  for(const [id,a] of aliases)if(now-a.last>60000)aliases.delete(id);
 }
 function accept(packet,now=Date.now()){
  const c=packet?.content,t=c?.timestamp,id=c?.message_id,user=c?.sender?.user_id;
  if(packet?.msg_type!==18||c?.operation_type!==1||c?.chat_session?.type!==1||
    !Number.isSafeInteger(t)||t<now-10000||t>now+2000||
    !Number.isSafeInteger(user)||user<=0||typeof id!=='string'||!id||id.length>256||
    typeof c.data!=='string'||!c.data.trim()||c.data.length>16384)return 'ignored';
  purge(now);
  const mid=key('id'+id);
  if(seen.has(mid))return 'retry';
  if(seen.size>=5000)return 'capacity';
  seen.set(mid,now);
  if(t<since)return 'accepted'; // Do not combine posts across a settings change.
  const who=key('sender'+user), fingerprint=key(user+'|'+c.data);
  const g=groups.get(fingerprint)||{times:[],until:-1};
  g.last=now;groups.set(fingerprint,g);
  g.times=g.times.filter(x=>x>=now-15000);
  g.times.push(t);g.times.sort((a,b)=>a-b);
  const i=g.times.indexOf(t);
  for(let j=Math.max(0,i-threshold+1);j<=Math.min(i,g.times.length-threshold);j++){
   const end=g.times[j+threshold-1],span=end-g.times[j];
   if(span>windowMs||end<=g.until)continue;
   g.until=end+windowMs;
   const a=aliases.get(who)||{label:'Guest '+(++serial)};
   a.last=now;aliases.set(who,a);
   // Sender id and text are passed transiently to the caller only on a confirmed match.
   report({label:a.label,at:end,span,repetitions:threshold,delay:Math.max(0,now-end)}, {user, text:c.data});
   return 'alert';
  }
  return 'accepted';
 }
 return {accept,purge,setMode};
}

if(typeof module!=='undefined')module.exports=detector;
