'use strict';
// One instance per stream. Store derived keys only.
const thresholds={high:2,normal:3,low:4};
const windowMs=7000;
function detector(key,report,mode='normal') {
 const seen=new Map(),groups=new Map(),aliases=new Map(),sequences=new Map(),departures=new Map();
 let serial=0, threshold=thresholds[mode]||3, since=-Infinity;
 function setMode(next,now=Date.now()){
  if(!Object.hasOwn(thresholds,next)||next===mode)return;
  mode=next;threshold=thresholds[next];groups.clear();sequences.clear();since=now;
 }
 function depart(user,at=Date.now()){
  const who=key('sender'+user);departures.set(who,at);sequences.delete(who);
  for(const fingerprint of groups.keys())if(fingerprint.startsWith(who+':'))groups.delete(fingerprint);
 }
 function purge(now){
  for(const [id,t] of departures)if(now-t>60000)departures.delete(id);
  for(const [id,t] of seen)if(now-t>60000)seen.delete(id);
  for(const [id,g] of groups)if(now-g.last>15000)groups.delete(id);
  for(const [id,a] of aliases)if(now-a.last>60000)aliases.delete(id);
  for(const [id,g] of sequences)if(now-g.last>15000)sequences.delete(id);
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
  const who=key('sender'+user), normalized=c.data.normalize('NFC').toLowerCase().trim().replace(/\s+/gu,' '), fingerprint=who+':'+key(user+'|'+normalized);
  if(t<=(departures.get(who)??-Infinity))return 'ignored';
  const seq=sequences.get(who)||{posts:[],last:now,until:-1};
  seq.last=now;seq.posts=seq.posts.filter(p=>p.t>=now-15000);seq.posts.push({t,fingerprint,variant:normalized.length>=8?key(user+'|'+normalized.normalize('NFKC').replace(/[!?.,;:…]+/gu,' ').replace(/\s+/gu,' ').trim()):null});seq.posts.sort((a,b)=>a.t-b.t);seq.posts=seq.posts.slice(-12);sequences.set(who,seq);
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
  // Very conservative punctuation/Unicode variation: review-only, never
  // auto-containment. Do not generalize distinct ordinary short messages.
  const recent=seq.posts.filter(p=>t-p.t>=0&&t-p.t<=windowMs),last=recent.at(-1);
  if(last?.variant){const similar=recent.filter(p=>p.variant===last.variant).slice(-threshold);
   if(similar.length===threshold&&new Set(similar.map(p=>p.fingerprint)).size>1&&t>seq.until){
    seq.until=t+windowMs;
    const a=aliases.get(who)||{label:'Guest '+(++serial)};a.last=now;aliases.set(who,a);
    report({label:a.label,at:t,span:t-similar[0].t,repetitions:threshold,pattern:'variation',delay:Math.max(0,now-t)}, {user,text:c.data});
    return 'alert';
   }
  }
  // Two distinct alternating phrases from ONE sender, not general similarity.
  // Lower sensitivity requires three cycles. This is a review-only pattern.
  const n=mode==='low'?6:4, tail=seq.posts.slice(-n);
  if(tail.length===n&&tail[0].fingerprint!==tail[1].fingerprint&&tail.every((p,i)=>p.fingerprint===tail[i%2].fingerprint)&&tail[n-1].t-tail[0].t<=windowMs&&tail[n-1].t>seq.until){
   seq.until=tail[n-1].t+windowMs;
   const a=aliases.get(who)||{label:'Guest '+(++serial)};a.last=now;aliases.set(who,a);
   report({label:a.label,at:tail[n-1].t,span:tail[n-1].t-tail[0].t,repetitions:n,pattern:'alternating',delay:Math.max(0,now-tail[n-1].t)}, {user,text:c.data});
   return 'alert';
  }
  return 'accepted';
 }
 return {accept,purge,setMode,depart};
}

if(typeof module!=='undefined')module.exports=detector;
