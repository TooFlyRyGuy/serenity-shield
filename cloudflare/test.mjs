import detector from './detector.mjs';
import {audioDetector,audioParams} from './audio.mjs';
import worker,{Room} from './worker.mjs';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
const sockets=[],rooms=new Map();
globalThis.WebSocket=class extends EventTarget{
 constructor(url){super();sockets.push(this);this.url=url;this.sent=[]}
 send(v){this.sent.push(JSON.parse(v))}
 close(){this.closed=true}
 push(m){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(m)}))}
};
const env={HOST_KEY:'k'.repeat(40),ZOOM_CLIENT_ID:'client',ZOOM_CLIENT_SECRET:'secret',ZOOM_SECRET_TOKEN:'token'};
// Deliberately no MEETING_UUID: room access derives from signed principal + meeting.
env.ROOMS={idFromName:v=>v,get:name=>({fetch:(u,o)=>{if(!rooms.has(name))rooms.set(name,new Room({},env));return rooms.get(name).fetch(new Request(u,o))}})};
const session=(action,{key=env.HOST_KEY,room='room/A+',user='hostA',id='a'.repeat(32),evidence=false,mode,audio,code,participant,operation,alert,result}={})=>
 worker.fetch(new Request('https://example.org/session',{method:'POST',headers:{Authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify({action,room,user,session:id,evidence,mode,audio,code,participant,operation,alert,result})}),env);
const event=(action='started',{key='token',room='room/A+',url='srt://other,wss://test.zoom.us',stream='s1',user='hostA',original=true,at=Date.now()}={})=>{
 const ts=Math.floor(Date.now()/1000),body=JSON.stringify({event:'meeting.rtms_'+action,event_ts:at,payload:{meeting_uuid:room,rtms_stream_id:stream,server_urls:url,operator_id:user,is_original_host:original}});
 return worker.fetch(new Request('https://example.org/zoom',{method:'POST',body,headers:{'x-zm-request-timestamp':String(ts),'x-zm-signature':'v0='+createHmac('sha256',key).update('v0:'+ts+':'+body).digest('hex')}}),env)
};
const status=async(opts)=>{const r=await session('status',opts);assert.equal(r.status,200);return r.json()};
const socket=(s)=>{s.dispatchEvent(new Event('open'));assert.equal(s.sent[0].sequence,1);assert.equal(s.sent[0].protocol_version,2);s.push({msg_type:2,protocol_version:2,status_code:0,media_server:{server_urls:{chat:'wss://test.zoom.us',audio:'wss://audio.zoom.us'}}});const m=sockets.at(-1);m.dispatchEvent(new Event('open'));assert.equal(m.sent[0].media_type,16);assert.equal(m.sent[0].protocol_version,2);m.push({msg_type:4,status_code:0});assert.equal(s.sent[1].msg_type,7);assert.deepEqual(s.sent[2],{msg_type:5,events:[{event_code:1002,subscribe:true}]});m.push({msg_type:12,timestamp:9});assert.equal(m.sent[1].msg_type,13);return m};
const message=(id,ts=Date.now(),type=1,user=1,data='test message')=>({msg_type:18,content:{timestamp:ts,chat_session:{type},operation_type:1,sender:{user_id:user},message_id:String(id),data}});
// Exact seven-second boundary, all sensitivity choices, repeat dedup and mode reset.
for(const [mode,n] of [['high',2],['normal',3],['low',4]]){
 for(const span of [7000,7001]){
  const alerts=[],d=detector(v=>v,a=>alerts.push(a),mode),now=Date.now();
  for(let i=0;i<n;i++)d.accept(message('d'+i,now-span+Math.floor(span*i/(n-1))),now);
  assert.equal(alerts.length,span===7000?1:0,mode+'/'+span);
  if(alerts.length)assert.equal(alerts[0].repetitions,n);
 }
}
{
 const now=Date.now(),alerts=[],d=detector(v=>v,a=>alerts.push(a),'normal');
 d.accept(message('old1',now-1000),now);d.accept(message('old2',now-500),now);
 d.setMode('high',now);
 d.accept(message('late',now-100),now);
 d.accept(message('new1',now),now);assert.equal(alerts.length,0);
 d.accept(message('new2',now+100),now+100);assert.equal(alerts.length,1);
 assert.equal(alerts[0].repetitions,2);
}
// Normalized capitalization and whitespace; distinct senders and private chat remain isolated.
{
 const now=Date.now(),got=[],d=detector(v=>v,a=>got.push(a),'normal');
 d.accept(message('n1',now-4000,1,1,'  TEST   Message '),now);
 d.accept(message('n2',now-3000,1,2,'test message'),now);
 d.accept(message('n3',now-2000,2,1,'test message'),now);
 d.accept(message('n4',now-1000,1,1,'test message'),now);
 assert.equal(got.length,0);
 d.accept(message('n5',now,1,1,'TeSt\tMESSAGE'),now);
 assert.equal(got.length,1);
}
{
 const now=Date.now(),got=[],d=detector(v=>v,a=>got.push(a),'normal');
 ['A','B','a','b'].forEach((v,i)=>d.accept(message('alt'+i,now-4000+i*1000,1,1,v),now));
 assert.equal(got.length,1);assert.equal(got[0].pattern,'alternating');assert.equal(got[0].repetitions,4);
}
{
 const now=Date.now(),got=[],d=detector(v=>v,a=>got.push(a),'high');
 d.accept(message('v1',now-1000,1,1,'SAME TEST MESSAGE!'),now);
 d.accept(message('v2',now,1,1,'same test message...'),now);
 assert.equal(got.length,1);assert.equal(got[0].pattern,'variation');
 const other=[],short=detector(v=>v,a=>other.push(a),'high');
 short.accept(message('v3',now-1000,1,1,'OK!'),now);short.accept(message('v4',now,1,1,'OK?'),now);
 assert.equal(other.length,0,'short normal replies not grouped into variation alerts');
}
// Synthetic PCM only; no real meeting sound. Byte-symmetric amplitude makes
// this independent of endian interpretation. A brief transient cannot alert.
const pcm=amplitude=>Buffer.alloc(3200,amplitude).toString('base64');
const packet=(uid,t,amp=80,source=1)=>({msg_type:14,content:{user_id:uid,timestamp:t,source,data:pcm(amp)}});
{
 const got=[],t=Date.now(),d=audioDetector((a,m)=>got.push({a,m}));
 for(let i=0;i<20;i++)d.accept(packet(0,t+i*100),t+i*100); // no merged audio attribution
 for(let i=0;i<30;i++)d.accept(packet(1,t+i*100,0),t+i*100); // silence
 assert.equal(got.length,0);
 for(let i=0;i<10;i++)d.accept(packet(1,t+3000+i*100),t+3000+i*100);
 assert.equal(got.length,0,'brief noise does not alert');
 d.accept(packet(1,t+4000,0),t+4000);
 for(let i=0;i<20;i++){const ts=t+5000+i*100;d.accept(packet(1,ts),ts);d.accept(packet(1,ts),ts);}
 assert.equal(got.length,1);assert.equal(d.metrics(t+6900).aboveMs,2000);assert(d.metrics(t+6900).peakDb>-12);assert.equal(d.metrics(t+10000).levelDb,null);assert.equal(got[0].a.duration,2000);assert.equal(got[0].m.user,1);assert.equal(got[0].a.source,'microphone');
 for(let i=0;i<30;i++){const ts=t+7000+i*100;d.accept(packet(1,ts),ts)}assert.equal(got.length,1,'one sustained burst is deduped');
 assert.equal(d.accept(packet(1,t+1),t+10000),'ignored');
 assert(!JSON.stringify(got).includes(pcm(80)));
}
try{
assert.equal((await worker.fetch(new Request('https://example.org/status'),env)).status,401);
assert.equal((await session('arm',{key:'bad'})).status,401);
assert.equal((await session('arm',{id:'invalid'})).status,400);
assert.equal((await session('arm',{mode:'invalid'})).status,400);
assert.equal((await session('status')).status,410);
const cancelled={id:'f'.repeat(32)};
assert.equal((await session('stop',cancelled)).status,410);
assert.equal((await session('arm',cancelled)).status,410);
await event();assert.equal(sockets.length,0); // no spontaneous data collection
assert.equal((await session('arm')).status,200);
assert.equal((await session('arm')).status,200); // idempotent retries
assert.equal((await session('arm',{id:'b'.repeat(32)})).status,409);
assert.equal((await session('status',{user:'other'})).status,403);
assert.equal((await session('status',{id:'b'.repeat(32)})).status,403);
assert.equal((await session('stop',{user:'other'})).status,403);
assert.equal((await event('started',{key:'bad'})).status,401);
await event('started',{room:'other'});await event('started',{user:'other'});await event('started',{original:false});await event('started',{at:Date.now()-3000});
assert.equal(sockets.length,0);
assert.equal((await event('started',{url:'wss://untrusted.example'})).status,400);
await event();await event();assert.equal(sockets.length,1);
assert.equal((await event('started',{stream:'wrong'})).status,409);
const a=socket(sockets[0]);assert.equal(sockets[0].sent[0].meeting_uuid,'room/A+');
const bOpts={room:'room/B/',user:'hostB',id:'b'.repeat(32),evidence:true};
assert.equal((await session('arm',bOpts)).status,200);
await event('started',{room:'room/B/',user:'hostB',stream:'s2'});
const b=socket(sockets[2]);assert.equal(sockets[2].sent[0].meeting_uuid,'room/B/');
assert.equal(rooms.size,3); // unauthenticated webhook for unarmed room creates no media
const uuid='00000000-0000-4000-8000-000000000001',uuid2='00000000-0000-4000-8000-000000000002';
const identity=(...participants)=>({msg_type:6,event:{event_code:4,media_type:16,timestamp:Date.now(),participants}});
const otherMediaIdentity=(mediaType,...participants)=>({msg_type:6,event:{event_code:4,media_type:mediaType,timestamp:Date.now(),participants}});
sockets[0].push(identity({user_id:1,participant_uuid:uuid,user_name:'before rename'}));
sockets[2].push(identity({user_id:1,participant_uuid:uuid2,user_name:'other room'}));
const t=Date.now();for(const i of [0,1,1,2,3])a.push(message(i,t-(3-i)*2500,i?1:2));
let sa=await status(),sb=await status(bOpts);
assert.equal(sa.count,3);assert.equal(sa.alerts.length,1);assert.equal(sa.alerts[0].span,5000);assert(!JSON.stringify(sa).includes('test message'));assert.equal(sa.alerts[0].targetUUID,uuid);assert.match(sa.alerts[0].id,/^[a-f0-9]{32}$/);
assert.equal(sb.count,0);assert.equal(sb.alerts.length,0);
b.push(message(10));assert.equal((await status(bOpts)).count,1);assert.equal((await status()).count,3);
b.push(message(12,Date.now(),2,1,'private ignored'));b.push(message(13,Date.now(),1,1,'another public post'));
b.push(message(14));b.push(message(15));sb=await status(bOpts);
assert.equal(sb.alerts[0].targetUUID,uuid2);assert.equal(sb.alerts[0].evidence.text,'test message');assert.equal(sb.alerts[0].evidence.repetitions,3);assert(!JSON.stringify(sb).includes('private ignored'));assert(!JSON.stringify(sb).includes('another public post'));
sockets[2].push(identity({user_id:1,participant_uuid:uuid,user_name:'ambiguous'}));assert.equal((await status(bOpts)).alerts[0].targetUUID,undefined);

await event('stopped',{stream:'wrong'});assert.equal((await status()).state,'Public chat connected');
a.dispatchEvent(new Event('close'));assert.equal((await status()).state,'Reconnecting');
assert.equal((await session('stop')).status,200);assert.equal((await session('status')).status,410);assert(a.closed);
assert.equal((await session('arm')).status,410); // retired lease cannot be resurrected
const newOpts={id:'c'.repeat(32)};
assert.equal((await session('arm',newOpts)).status,200);
await event();assert.equal(sockets.length,4); // old stream is replayed, no extra sockets
assert.equal((await session('stop')).status,403); // stale client cannot stop replacement
await event('started',{stream:'s3'});assert.equal(sockets.length,5);
await event('stopped',{stream:'s1'});assert.equal((await status(newOpts)).state,'Connecting');
await event('stopped',{stream:'s3'});assert.equal((await session('status',newOpts)).status,410);assert(sockets[4].closed);
assert.equal((await status(bOpts)).count,4);assert(!b.closed);
// Simulate idle deadline and absolute cap without sleeping. A packet after expiry closes the lease.
const bRoom=[...rooms.values()].find(r=>r.lease?.session===bOpts.id);bRoom.lease.deadline=Date.now()-1;
b.push(message(11));assert.equal((await session('status',bOpts)).status,410);assert(b.closed);assert.equal(bRoom.count,0);
// No UUID is inferred from a name or a data-socket event. V1 fallback stays detection-only.
const noMap={room:'room/C',user:'hostA',id:'e'.repeat(32),mode:'high'};
assert.equal((await session('arm',noMap)).status,200);
await event('started',{room:'room/C',stream:'s4'});const signal=sockets.at(-1),media=socket(signal);
media.push(identity({user_id:1,participant_uuid:uuid}));for(const i of [20,21])media.push(message(i));
assert.equal((await status(noMap)).mode,'high');assert.equal((await status(noMap)).alerts[0].repetitions,2);
let early=(await status(noMap)).alerts[0];assert.equal(early.targetUUID,undefined);assert.equal(early.mapping,'pending');assert.equal(early.senderId,1);
assert.equal((await status(noMap)).diagnostics.identityEvents,0);
// Regression: real test returned one V2 identity event, none chat-tagged, one rejection.
signal.push(otherMediaIdentity(1,{user_id:1,participant_uuid:uuid}));let late=(await status(noMap)).alerts[0];assert.equal(late.id,early.id);assert.equal(late.targetUUID,uuid);assert.equal(late.mapping,'verified');assert.equal((await status(noMap)).diagnostics.chatIdentityEvents,0);assert.equal((await status(noMap)).diagnostics.identityMedia,1);assert.equal((await status(noMap)).diagnostics.mappings,1);assert.equal((await status(noMap)).diagnostics.rejected,0);
signal.push({msg_type:6,event:{event_code:1002,timestamp:Date.now(),participants:[{user_id:1}]}});assert.equal((await status(noMap)).alerts[0].targetUUID,undefined);assert.equal((await status(noMap)).alerts[0].mapping,'conflict');
assert.equal((await status({...noMap,mode:'low'})).mode,'low');
await session('stop',noMap);
const generic={room:'room/generic',user:'hostA',id:'7'.repeat(32)};
assert.equal((await session('arm',generic)).status,200);
await event('started',{room:generic.room,stream:'generic'});
const genericSignal=sockets.at(-1),genericMedia=socket(genericSignal);
genericSignal.push(otherMediaIdentity(undefined,{user_id:1,participant_uuid:'invalid'}));
assert.equal((await status(generic)).diagnostics.rejected,1);
genericSignal.push(otherMediaIdentity(undefined,{user_id:1,participant_uuid:uuid}));
for(const i of [80,81,82])genericMedia.push(message(i));
assert.equal((await status(generic)).alerts[0].targetUUID,uuid);
assert.equal((await status(generic)).diagnostics.identityMedia,0);
await session('stop',generic);
const v1={room:'v1',user:'hostA',id:'2'.repeat(32)};
assert.equal((await session('arm',v1)).status,200);await event('started',{room:'v1',stream:'s5'});
const sig1=sockets.at(-1);sig1.dispatchEvent(new Event('open'));sig1.push({msg_type:2,protocol_version:1,status_code:0,media_server:{server_urls:{chat:'wss://test.zoom.us'}}});
const med1=sockets.at(-1);med1.dispatchEvent(new Event('open'));assert.equal(med1.sent[0].protocol_version,1);med1.push({msg_type:4,status_code:0});
sig1.push(identity({user_id:1,participant_uuid:uuid}));for(const i of [30,31,32])med1.push(message(i));assert.equal((await status(v1)).alerts[0].mapping,'v1');assert.equal((await status(v1)).alerts[0].targetUUID,undefined);await session('stop',v1);
// Audio opt-in shares session/stream, but V2 uses separate media sockets.
const audioRoom={room:'audio-test',user:'hostA',id:'9'.repeat(32),audio:true};
assert.equal((await session('arm',audioRoom)).status,200);
await event('started',{room:audioRoom.room,stream:'audio-test-1'});
const sigAudio=sockets.at(-1);sigAudio.dispatchEvent(new Event('open'));
sigAudio.push({msg_type:2,status_code:0,protocol_version:2,media_server:{server_urls:{audio:'wss://audio.zoom.us',chat:'wss://test.zoom.us',video:'wss://video.zoom.us'}}});
const audioWs=sockets.at(-2),chatWs=sockets.at(-1);audioWs.dispatchEvent(new Event('open'));chatWs.dispatchEvent(new Event('open'));
assert.equal(audioWs.sent[0].media_type,1);assert.deepEqual(audioWs.sent[0].media_params.audio,audioParams);assert.equal(audioWs.sent[0].rtms_stream_id,chatWs.sent[0].rtms_stream_id);assert.equal(chatWs.sent[0].media_type,16);
chatWs.push({msg_type:4,status_code:0});assert.equal(sigAudio.sent.length,1);
audioWs.push({msg_type:4,status_code:0,protocol_version:2,media_params:{audio:audioParams}});assert.equal(sigAudio.sent[1].msg_type,7);
sigAudio.push(identity({user_id:1,participant_uuid:uuid}));
let base=Date.now();for(let i=0;i<20;i++)audioWs.push(packet(1,base+i*100));
let aStatus=await status(audioRoom);assert.equal(aStatus.audioState,'active');assert.equal(aStatus.audioAlerts.length,1);assert.equal(aStatus.audioAlerts[0].targetUUID,uuid);assert.equal(aStatus.alerts.length,0);assert(!JSON.stringify(aStatus).includes(pcm(80)));
for(const i of [91,92,93])chatWs.push(message(i));aStatus=await status(audioRoom);assert.equal(aStatus.alerts.length,1);assert.equal(aStatus.audioAlerts[0].targetUUID,uuid);
audioWs.dispatchEvent(new Event('close'));aStatus=await status(audioRoom);assert.equal(aStatus.state,'Public chat connected');assert.equal(aStatus.audioState,'interrupted');assert.equal(aStatus.audioAlerts[0].targetUUID,undefined);assert(!chatWs.closed);
await session('stop',audioRoom);assert(chatWs.closed);assert(audioWs.closed);assert.equal((await session('status',audioRoom)).status,410);
const noAudio={room:'audio-missing-scope',user:'hostA',id:'6'.repeat(32),audio:true};await session('arm',noAudio);await event('started',{room:noAudio.room,stream:'missing-audio'});
const noAudioSig=sockets.at(-1);noAudioSig.dispatchEvent(new Event('open'));noAudioSig.push({msg_type:2,protocol_version:2,status_code:0,media_server:{server_urls:{chat:'wss://test.zoom.us'}}});const onlyChat=sockets.at(-1);onlyChat.dispatchEvent(new Event('open'));onlyChat.push({msg_type:4,status_code:0});assert.equal((await status(noAudio)).audioState,'unavailable');assert.equal((await status(noAudio)).state,'Public chat connected');await session('stop',noAudio);
console.log('PASS AudioGuard: explicit opt-in, per-user level-only PCM, quiet/transient/retry/merged rejection, same RTMS session, separate V2 media connections, no raw evidence, audio failure isolates chat, missing scope, identity and stop');
const cap={room:'cap',user:'hostA',id:'d'.repeat(32)};
assert.equal((await session('arm',cap)).status,200);
const capRoom=[...rooms.values()].find(r=>r.lease?.session===cap.id);capRoom.lease.absolute=Date.now()-1;
assert.equal((await session('status',cap)).status,410);
// Security Lead: only verified host owner can issue, one-use private pairing,
 // authenticated delegate gets same stream; all ordinary moves share a server lock.
const dOpts={room:'room/delegate',id:'d'.repeat(32)},dUser={...dOpts,user:'cohost-account',id:'1'.repeat(32)};
const pair='2'.repeat(32),op='3'.repeat(32);
assert.equal((await session('standalone-lock',{...dOpts,operation:op})).status,200);
assert.equal((await session('arm',dOpts)).status,409);
assert.equal((await session('standalone-unlock',{...dUser,operation:op})).status,403);
assert.equal((await session('standalone-unlock',{...dOpts,operation:op})).status,200);
assert.equal((await session('arm',dOpts)).status,200);
assert.equal((await session('invite',{...dOpts,code:pair,participant:uuid})).status,403,'no assignment until signed host stream exists');
await event('started',{room:dOpts.room,stream:'delegate-stream'});const ds=sockets.at(-1);socket(ds);
const socketCount=sockets.length;
assert.equal((await session('invite',{...dUser,code:pair,participant:uuid})).status,403);
assert.equal((await session('invite',{...dOpts,code:pair,participant:uuid})).status,200);
assert.equal((await session('claim',{...dUser,code:pair,participant:uuid2})).status,403);
assert.equal((await session('claim',{...dUser,code:'4'.repeat(32),participant:uuid})).status,403);
assert.equal((await session('claim',{...dUser,room:'room/other',code:pair,participant:uuid})).status,410);
assert.equal((await session('claim',{...dUser,code:pair,participant:uuid})).status,200);
assert.equal(sockets.length,socketCount,'handoff does not start a second stream');
assert.equal((await status(dOpts)).leader,true);
assert.equal((await (await session('lead-status',dUser)).json()).leader,true);
assert.equal((await session('claim',{...dUser,user:'unapproved',code:pair,participant:uuid})).status,403);
assert.equal((await session('lock',{...dOpts,operation:op})).status,200);
assert.equal((await session('unlock',{...dOpts,operation:op})).status,200);
assert.equal((await session('standalone-lock',{...dOpts,operation:op})).status,409);
assert.equal((await session('lock',{...dUser,operation:op})).status,200);
assert.equal((await session('lock',{...dUser,operation:'5'.repeat(32)})).status,423);
assert.equal((await session('reclaim',dOpts)).status,409);
assert.equal((await session('stop',dOpts)).status,409);
assert.equal((await session('unlock',{...dOpts,operation:op})).status,403);
assert.equal((await session('unlock',{...dUser,operation:op})).status,200);
const dUser2={...dOpts,user:'second-cohost',id:'7'.repeat(32)},pair2='8'.repeat(32);
assert.equal((await session('invite',{...dOpts,code:pair2,participant:uuid2})).status,200);
assert.equal((await session('claim',{...dUser2,code:pair2,participant:uuid2})).status,200);
assert.equal((await status(dOpts)).monitorCount,3);
assert.equal((await (await session('lead-status',dUser2)).json()).leader,true);
const sharedRoom=[...rooms.values()].find(r=>r.lease?.room===dOpts.room),sharedAlert='9'.repeat(32);
sharedRoom.alerts.push({id:sharedAlert});
assert.equal((await session('lock',{...dUser2,operation:op,alert:sharedAlert})).status,200);
assert.equal((await session('lock',{...dOpts,operation:op,alert:sharedAlert})).status,409);
assert.equal((await session('unlock',{...dUser2,operation:op,result:'confirmed'})).status,200);
assert.equal((await session('lock',{...dUser,operation:op,alert:sharedAlert})).status,409);
assert.deepEqual((await status(dOpts)).sharedResults.map(({alert,result,role})=>({alert,result,role})),[{alert:sharedAlert,result:'confirmed',role:'cohost'}]);
sharedRoom.lease.deadline=Date.now()+100;
await session('lead-status',dUser2);
assert(sharedRoom.lease.deadline>Date.now()+1000,'co-host heartbeat maintains receiver lease');
assert.equal((await session('leave-lead',dUser2)).status,200);
assert.equal((await status(dOpts)).monitorCount,2);
assert.equal((await session('reclaim',dOpts)).status,200);
assert.equal((await session('lead-status',dUser)).status,403);
assert.equal((await status(dOpts)).leader,true);
assert.equal((await session('invite',{...dOpts,code:pair,participant:uuid})).status,200);
assert.equal((await session('claim',{...dUser,code:pair,participant:uuid})).status,200);
const dRoom=[...rooms.values()].find(r=>r.lease?.room===dOpts.room);
for(const d of dRoom.lease.delegates.values())d.deadline=Date.now()-1;
const returned=await status(dOpts);assert.equal(returned.leader,true);assert.equal(returned.monitorParticipants.length,0);
assert.equal((await session('lock',{...dUser,operation:op})).status,403);
assert.equal((await session('stop',dOpts)).status,200);
console.log('PASS Shared Protection: verified owner, private pairing, room isolation, one stream, one action lane, safe reclaim and disconnect');
console.log('PASS cross-media V2 identity regression, malformed UUID refusal, seven-second thresholds (2/3/4), live sensitivity reset, late identity arrival, departed sender invalidation, negotiated V1 refusal, V2 authenticated signaling UUID mapping, conflict refusal and evidence opt-in; signed webhook + original-host binding; authenticated arm/status/stop; independent rooms and streams; foreign users/session rejection; stale/replay rejection; public-only repeat detection; explicit stop, idle/absolute expiry and cleanup.');
}finally{for(const room of rooms.values())room.closeLease('done')}
