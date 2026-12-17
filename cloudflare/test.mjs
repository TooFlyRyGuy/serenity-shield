import worker,{Room} from './worker.mjs';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
const sockets=[];
globalThis.WebSocket=class extends EventTarget{
 constructor(){super();sockets.push(this);this.sent=[]}
 send(v){this.sent.push(JSON.parse(v))}
 close(){this.closed=true}
 push(m){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(m)}))}
};
const env={HOST_KEY:'k'.repeat(40),ZOOM_CLIENT_ID:'client',ZOOM_CLIENT_SECRET:'secret',ZOOM_SECRET_TOKEN:'token',MEETING_UUID:'test'};
const room=new Room({},env);
env.ROOMS={idFromName:v=>v,get:()=>({fetch:(u,o)=>room.fetch(new Request(u,o))})};
const get=(key=env.HOST_KEY,uuid='test')=>worker.fetch(new Request('https://example.org/status',{headers:{Authorization:'Bearer '+key,'x-room':Buffer.from(uuid).toString('base64url')}}),env);
const post=(action='started',key='token',uuid='test',url='srt://other,wss://test.zoom.us')=>{
 const ts=Math.floor(Date.now()/1000),body=JSON.stringify({event:'meeting.rtms_'+action,payload:{meeting_uuid:uuid,rtms_stream_id:'s',server_urls:url}});
 return worker.fetch(new Request('https://example.org/zoom',{method:'POST',body,headers:{'x-zm-request-timestamp':String(ts),'x-zm-signature':'v0='+createHmac('sha256',key).update('v0:'+ts+':'+body).digest('hex')}}),env)
};
try{
assert.equal((await get('bad')).status,401);assert.equal((await get(env.HOST_KEY,'other')).status,409);
assert.equal((await post('started','bad')).status,401);
await post('started','token','other');assert.equal(sockets.length,0);
assert.equal((await post('started','token','test','wss://untrusted.example')).status,400);
await post();await post();assert.equal(sockets.length,1);
const s=sockets[0];s.dispatchEvent(new Event('open'));assert.equal(s.sent[0].sequence,1);
s.push({msg_type:2,status_code:0,media_server:{server_urls:{chat:'wss://test.zoom.us'}}});
const m=sockets[1];m.dispatchEvent(new Event('open'));assert.equal(m.sent[0].media_type,16);
m.push({msg_type:4,status_code:0});assert.equal(s.sent[1].msg_type,7);
m.push({msg_type:12,timestamp:9});assert.equal(m.sent[1].msg_type,13);
for(const i of [0,1,1,2,3])m.push({msg_type:18,content:{timestamp:Date.now(),chat_session:{type:i?1:2},operation_type:1,sender:{user_id:1},message_id:String(i),data:'example message'}});
const data=await (await get()).json();assert.equal(data.count,3);assert.equal(data.alerts.length,1);assert(!JSON.stringify(data).includes('example message'));
m.dispatchEvent(new Event('close'));assert.equal(room.state,'Reconnecting');
await post('stopped');await post();assert.equal(room.count,0);assert.equal(room.alerts.length,0);assert.equal(sockets.length,2);
console.log('PASS auth, room isolation, signatures, endpoint filtering, RTMS handshake, keepalive, public chat, duplicate suppression, alert, reconnect scheduling, stop and replay')
}finally{room.stop('done')}
