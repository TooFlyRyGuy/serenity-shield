import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import detector from './detector.mjs';
const mac=(key,text)=>createHmac('sha256',key).update(text).digest('hex');
const same=(a,b)=>typeof a==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const reply=status=>new Response(null,{status});
const roomId=uuid=>Buffer.from(uuid).toString('base64url');
function endpoint(list){
 for(const item of String(list).split(',')){
  if(!item.trim().startsWith('wss://'))continue;
  const u=new URL(item.trim());
  if(u.hostname.endsWith('.zoom.us')&&!u.port&&!u.username&&!u.password)return u.href;
 }
 throw Error('No approved endpoint');
}
export default {async fetch(req,env){
 const path=new URL(req.url).pathname;
 if(!env.HOST_KEY||env.HOST_KEY.length<32||!env.ZOOM_SECRET_TOKEN||!env.ZOOM_CLIENT_ID||!env.ZOOM_CLIENT_SECRET||!env.MEETING_UUID)return reply(503);
 const name=roomId(env.MEETING_UUID);
 const room=()=>env.ROOMS.get(env.ROOMS.idFromName(name));
 if(path==='/status'&&req.method==='GET'){
  if(!same(req.headers.get('authorization'),'Bearer '+env.HOST_KEY))return reply(401);
  if(!same(req.headers.get('x-room'),name))return reply(409);
  return room().fetch('https://internal/status');
 }
 if(path!=='/zoom'||req.method!=='POST')return reply(404);
 const ts=req.headers.get('x-zm-request-timestamp');
 if(!/^\d{10}$/.test(ts)||Math.abs(Date.now()/1000-Number(ts))>300)return reply(401);
 if(Number(req.headers.get('content-length'))>65536)return reply(413);
 const reader=req.body?.getReader();if(!reader)return reply(400);
 let size=0;const chunks=[];
 for(;;){const {done,value}=await reader.read();if(done)break;if((size+=value.length)>65536)return reply(413);chunks.push(value)}
 const raw=Buffer.concat(chunks).toString();
 if(!same(req.headers.get('x-zm-signature'),'v0='+mac(env.ZOOM_SECRET_TOKEN,'v0:'+ts+':'+raw)))return reply(401);
 let e;try{e=JSON.parse(raw)}catch{return reply(400)}
 const p=e?.payload;
 if(!['meeting.rtms_started','meeting.rtms_stopped'].includes(e?.event)||p?.meeting_uuid!==env.MEETING_UUID)return reply(204);
 if(typeof p.rtms_stream_id!=='string'||!p.rtms_stream_id||p.rtms_stream_id.length>256)return reply(400);
 return room().fetch('https://internal/event',{method:'POST',body:raw});
}};
export class Room {
 constructor(ctx,env){this.env=env;this.used=new Map();this.stop('Waiting for test meeting')}
 stop(state){
  const old=this.active;this.active=null;this.state=state;this.count=0;this.alerts=[];this.full=false;
  if(old){clearTimeout(old.timer);clearInterval(old.watch);for(const ws of old.sockets)try{ws.close()}catch{}}
 }
 async fetch(req){
  if(req.method==='GET')return Response.json({state:this.state,count:this.count,alerts:this.alerts,full:this.full},{headers:{'Cache-Control':'no-store'}});
  const {event,payload:p}=await req.json(),id=p.rtms_stream_id;
  for(const [key,t] of this.used)if(t<Date.now())this.used.delete(key);
  if(event==='meeting.rtms_stopped'){
   this.used.set(id,Date.now()+610000);
   if(this.active?.id===id)this.stop('Stopped / cleared');
   return reply(204);
  }
  if(this.used.has(id)||this.active?.id===id)return reply(204);
  if(this.active)return reply(409);
  let url;try{url=endpoint(p.server_urls)}catch{return reply(400)}
  this.used.set(id,Date.now()+610000);
  const ctx=this.active={id,url,sockets:[],tries:0,generation:0};
  const salt=randomBytes(32);
  ctx.scan=detector(v=>mac(salt,v),a=>{this.alerts=[a,...this.alerts].slice(0,8)});
  this.connect(ctx);return reply(204);
 }
 connect(ctx){
  if(ctx!==this.active)return;
  this.state=ctx.tries?'Reconnecting':'Connecting';
  const gen=++ctx.generation;
  const current=()=>this.active===ctx&&ctx.generation===gen;
  const fail=()=>{
   if(!current())return;
   ctx.generation++;clearInterval(ctx.watch);
   for(const ws of ctx.sockets)try{ws.close()}catch{}
   ctx.sockets=[];
   if(++ctx.tries>3)return this.stop('Disconnected / restart stream');
   this.state='Reconnecting';this.full=true;
   ctx.timer=setTimeout(()=>this.connect(ctx),1000*2**ctx.tries);
  };
  const {ZOOM_CLIENT_ID:id,ZOOM_CLIENT_SECRET:secret,MEETING_UUID:uuid}=this.env;
  const auth={meeting_uuid:uuid,rtms_stream_id:ctx.id,protocol_version:1,signature:mac(secret,[id,uuid,ctx.id].join(','))};
  const send=(ws,m)=>ws.send(JSON.stringify(m));
  const open=(url,signal)=>{
   const ws=new WebSocket(url);ctx.sockets.push(ws);ws.binaryType='arraybuffer';
   let ready=false;ws.last=Date.now();
   ws.addEventListener('error',fail);ws.addEventListener('close',fail);
   ws.addEventListener('open',()=>{if(current())try{send(ws,signal?{...auth,msg_type:3,sequence:0,media_type:16}:{...auth,msg_type:1,sequence:1,buffer_data:false})}catch{fail()}});
   ws.addEventListener('message',({data})=>{
    if(!current())return;
    try{
     const m=JSON.parse(typeof data==='string'?data:new TextDecoder().decode(data));ws.last=Date.now();
     if(m.msg_type===12)return send(ws,{msg_type:13,timestamp:m.timestamp});
     if(!ready&&m.msg_type===(signal?4:2)){
      if(m.status_code!==0)return this.stop('Zoom rejected handshake / '+Number(m.status_code));
      ready=true;
      if(!signal){const urls=m.media_server.server_urls;return open(endpoint(urls.chat||urls.all),ws)}
      send(signal,{msg_type:7,rtms_stream_id:ctx.id});this.state='Public chat connected';ctx.tries=0;return;
     }
     if(signal&&ready&&m.msg_type===18){
      const result=ctx.scan.accept(m);
      if(result==='capacity')this.full=true;
      if(['alert','accepted'].includes(result))this.count++;
     }
    }catch{fail()}
   });
  };
  ctx.watch=setInterval(()=>{ctx.scan.purge(Date.now());if(ctx.sockets.some(ws=>Date.now()-ws.last>35000))fail()},5000);
  try{open(ctx.url)}catch{fail()}
 }
}
