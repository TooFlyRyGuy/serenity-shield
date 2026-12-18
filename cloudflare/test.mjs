import detector from './detector.mjs';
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
const session=(action,{key=env.HOST_KEY,room='room/A+',user='hostA',id='a'.repeat(32),evidence=false,mode}={})=>
 worker.fetch(new Request('https://example.org/session',{method:'POST',headers:{Authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify({action,room,user,session:id,evidence,mode})}),env);
const event=(action='started',{key='token',room='room/A+',url='srt://other,wss://test.zoom.us',stream='s1',user='hostA',original=true,at=Date.now()}={})=>{
 const ts=Math.floor(Date.now()/1000),body=JSON.stringify({event:'meeting.rtms_'+action,event_ts:at,payload:{meeting_uuid:room,rtms_stream_id:stream,server_urls:url,operator_id:user,is_original_host:original}});
 return worker.fetch(new Request('https://example.org/zoom',{method:'POST',body,headers:{'x-zm-request-timestamp':String(ts),'x-zm-signature':'v0='+createHmac('sha256',key).update('v0:'+ts+':'+body).digest('hex')}}),env)
};
const status=async(opts)=>{const r=await session('status',opts);assert.equal(r.status,200);return r.json()};
const socket=(s)=>{s.dispatchEvent(new Event('open'));assert.equal(s.sent[0].sequence,1);assert.equal(s.sent[0].protocol_version,2);s.push({msg_type:2,protocol_version:2,status_code:0,media_server:{server_urls:{chat:'wss://test.zoom.us'}}});const m=sockets.at(-1);m.dispatchEvent(new Event('open'));assert.equal(m.sent[0].media_type,16);assert.equal(m.sent[0].protocol_version,2);m.push({msg_type:4,status_code:0});assert.equal(s.sent[1].msg_type,7);assert.deepEqual(s.sent[2],{msg_type:5,events:[{event_code:1002,subscribe:true}]});m.push({msg_type:12,timestamp:9});assert.equal(m.sent[1].msg_type,13);return m};
const message=(id,ts=Date.now(),type=1,user=1,data='test message')=>({msg_type:18,content:{timestamp:ts,chat_session:{type},operation_type:1,sender:{user_id:user},message_id:String(id),data}});
// Exact five-second boundary, all sensitivity choices, repeat dedup and mode reset.
for(const [mode,n] of [['high',2],['normal',3],['low',4]]){
 for(const span of [5000,5001]){
  const alerts=[],d=detector(v=>v,a=>alerts.push(a),mode),now=Date.now();
  for(let i=0;i<n;i++)d.accept(message('d'+i,now-span+Math.floor(span*i/(n-1))),now);
  assert.equal(alerts.length,span===5000?1:0,mode+'/'+span);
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
const cap={room:'cap',user:'hostA',id:'d'.repeat(32)};
assert.equal((await session('arm',cap)).status,200);
const capRoom=[...rooms.values()].find(r=>r.lease?.session===cap.id);capRoom.lease.absolute=Date.now()-1;
assert.equal((await session('status',cap)).status,410);
console.log('PASS cross-media V2 identity regression, malformed UUID refusal, five-second thresholds (2/3/4), live sensitivity reset, late identity arrival, departed sender invalidation, negotiated V1 refusal, V2 authenticated signaling UUID mapping, conflict refusal and evidence opt-in; signed webhook + original-host binding; authenticated arm/status/stop; independent rooms and streams; foreign users/session rejection; stale/replay rejection; public-only repeat detection; explicit stop, idle/absolute expiry and cleanup.');
}finally{for(const room of rooms.values())room.closeLease('done')}
