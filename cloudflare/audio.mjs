// Experimental level-only AudioGuard. No samples, speech, names, audio files,
// transcription or content inference are retained. Call only on a negotiated
// V2 individual RAW L16 mono 16 kHz stream after explicit pilot opt-in.
export const audioParams=Object.freeze({content_type:2,sample_rate:1,channel:1,codec:1,data_opt:2,send_rate:100});
export const matchesAudio=p=>p&&Object.keys(audioParams).every(k=>p[k]===audioParams[k]);
const rules={high:[-18,1500],normal:[-12,2000],low:[-8,3000]};
export function audioDetector(report,mode='normal',since=-Infinity){
 const users=new Map();let peak=-96,samples=0;
 function purge(now){for(const [key,v] of users)if(now-v.seen>15000)users.delete(key)}
 function setMode(next,now=Date.now()){if(Object.hasOwn(rules,next)&&mode!==next){mode=next;users.clear();peak=-96;samples=0;since=now}}
 function clear(){users.clear();peak=-96;samples=0}
 function accept(packet,now=Date.now()){
  const c=packet?.content,t=c?.timestamp,uid=c?.user_id,source=c?.source;
  if(packet?.msg_type!==14||!Number.isSafeInteger(uid)||uid<=0||uid>4294967295||![1,2].includes(source)||!Number.isSafeInteger(t)||t<since||t<now-3000||t>now+2000||typeof c.data!=='string'||c.data.length>43000||!c.data.length||!/^[A-Za-z0-9+/]+={0,2}$/.test(c.data)||c.data.length%4!==0)return 'ignored';
  const b=Buffer.from(c.data,'base64');
  if(b.length<640||b.length>32000||b.length%640!==0||(c.length!==undefined&&c.length!==b.length))return 'ignored';
  const duration=b.length/32; // 16 kHz x 16-bit mono
  purge(now);const key=uid+'|'+source;
  let x=users.get(key);
  if(!x){if(users.size>=300)return 'capacity';x={t:-Infinity,seen:now,run:0,quiet:0,lastAlert:-Infinity,reported:false};users.set(key,x)}
  if(t<=x.t)return 'retry';
  const gap=t-x.t;
  if(gap>duration+80){x.run=0;x.quiet=0;x.reported=false;}
  x.t=t;x.seen=now;
  // Take the lower RMS of the two byte-order interpretations during beta.
  // This is conservative while we validate the actual Zoom stream encoding,
  // and avoids classifying a quiet sample as loud solely due to byte order.
  let le=0,be=0;for(let i=0;i<b.length;i+=2){const a=b.readInt16LE(i)/32768,z=b.readInt16BE(i)/32768;le+=a*a;be+=z*z;}
  const db=Math.max(-96,20*Math.log10(Math.sqrt(Math.min(le,be)/(b.length/2))));
  const [threshold,ms]=rules[mode]||rules.normal;
  x.db=db;peak=Math.max(peak,db);samples=Math.min(100000000,samples+1);
  if(db<threshold){x.run=0;x.quiet+=duration;if(x.quiet>=500)x.reported=false;return 'accepted';}
  x.quiet=0;x.run+=Math.min(duration,gap);
  if(x.run>=ms&&!x.reported&&t-x.lastAlert>=10000){x.reported=true;x.lastAlert=t;report({at:t,duration:Math.min(30000,Math.round(x.run)),levelDb:Math.round(db),source:source===2?'shared':'microphone'},{user:uid});return 'alert'}
  return 'accepted';
 }
 function metrics(now=Date.now()){
  const recent=[...users.values()].filter(x=>now-x.seen<=2000);
  const [threshold,requiredMs]=rules[mode]||rules.normal;
  return {levelDb:recent.length?Math.round(Math.max(...recent.map(x=>x.db??-96))):null,peakDb:Math.round(peak),thresholdDb:threshold,requiredMs,aboveMs:Math.min(30000,Math.round(Math.max(0,...recent.map(x=>x.run)))),samples};
 }
 return {accept,purge,setMode,clear,metrics};
}
