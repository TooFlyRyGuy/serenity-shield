'use strict';
const http=require('node:http'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const detector=require('./detector.js');
const mac=(k,v)=>crypto.createHmac('sha256',k).update(v).digest('hex');
function valid(a,b){return typeof a==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b))}
function service(env,Socket=WebSocket){
 const {ZOOM_SECRET_TOKEN:token,ZOOM_CLIENT_ID:client,ZOOM_CLIENT_SECRET:secret,MEETING_UUID:meeting,HOST_KEY:host}=env;
 if(!token||!client||!secret||!meeting||!host||host.length<32)throw Error('Set the five required environment variables');
 let active,state='Waiting for test meeting',alerts=[],count=0,full=false;
 const used=new Set();
 function stop(reason){
  const old=active;active=null;state=reason;alerts=[];count=0;full=false;
  if(old){clearInterval(old.timer);for(const ws of old.sockets)try{ws.close()}catch{}}
 }
 function start(p){
  const id=p.rtms_stream_id;
  if(used.has(id)||active||used.size>=100)return;
  used.add(id);
  const ctx=active={id,sockets:[],last:Date.now()};
  const salt=crypto.randomBytes(32);
  const scan=detector(x=>mac(salt,x),a=>{alerts=[a,...alerts].slice(0,8)});
  ctx.timer=setInterval(()=>{scan.purge(Date.now());if(Date.now()-ctx.last>90000)stop('Disconnected / restart stream')},5000);
  state='Connecting';
  const auth={protocol_version:1,sequence:0,meeting_uuid:meeting,rtms_stream_id:id,signature:mac(secret,[client,meeting,id].join(','))};
  const fail=()=>{if(active===ctx)stop('Stream unavailable / restart stream')};
  function open(url,signal){
   const address=String(url).split(',').map(v=>v.trim()).find(v=>v.startsWith('wss://'));
   const u=new URL(address);
   if(u.protocol!=='wss:'||u.username||u.password||u.port||!u.hostname.endsWith('.zoom.us'))throw Error();
   const ws=new Socket(u.href);ctx.sockets.push(ws);
   ws.onerror=fail;ws.onclose=fail;
   const send=(socket,obj)=>socket.send(JSON.stringify(obj));
   ws.onopen=()=>{if(active===ctx)send(ws,signal?{...auth,msg_type:3,media_type:16}:{...auth,msg_type:1,sequence:1,buffer_data:false})};
   let ready=false;
   ws.onmessage=async e=>{
    try{
     const raw=typeof e.data==='string'?e.data:await e.data.text();
     if(active!==ctx)return;
     const m=JSON.parse(raw);ctx.last=Date.now();
     if(m.msg_type===12)return send(ws,{msg_type:13,timestamp:m.timestamp});
     if(!ready&&m.msg_type===(signal?4:2)){
      if(m.status_code!==0)return fail();
      ready=true;
      if(!signal)return open(m.media_server.server_urls.chat||m.media_server.server_urls.all,ws);
      send(signal,{msg_type:7,rtms_stream_id:id});state='Public chat connected';return;
     }
     if(signal&&ready&&m.msg_type===18){
      const outcome=scan.accept(m);
      if(outcome==='capacity')full=true;
      if(['accepted','alert'].includes(outcome))count++;
     }
    }catch{fail()}
   };
  }
  try{open(p.server_urls)}catch{fail()}
 }
 const app=http.createServer(async(req,res)=>{
  const reply=(code,x)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(x))};
  if(req.method==='GET'&&req.url==='/status'){
   if(!valid(req.headers.authorization,'Bearer '+host))return reply(401,{});
   if(!valid(req.headers['x-room'],Buffer.from(meeting).toString('base64url')))return reply(409,{});
   return reply(200,{state,count,alerts,full});
  }
  if(req.url!=='/zoom'||req.method!=='POST')return reply(404,{});
  try{
   const ts=req.headers['x-zm-request-timestamp'];
   if(!/^\d{10}$/.test(ts)||Math.abs(Date.now()/1000-Number(ts))>300)return reply(401,{});
   let size=0;const chunks=[];
   for await(const chunk of req){if((size+=chunk.length)>65536)return reply(413,{});chunks.push(chunk)}
   const body=Buffer.concat(chunks).toString('utf8');
   if(!valid(req.headers['x-zm-signature'],'v0='+mac(token,'v0:'+ts+':'+body)))return reply(401,{});
   const {event,payload:p}=JSON.parse(body);
   if(event==='endpoint.url_validation'&&typeof p?.plainToken==='string')return reply(200,{plainToken:p.plainToken,encryptedToken:mac(token,p.plainToken)});
   if(p?.meeting_uuid===meeting&&typeof p.rtms_stream_id==='string'&&p.rtms_stream_id){
    if(event==='meeting.rtms_started')start(p);
    if(event==='meeting.rtms_stopped'){
     if(used.size<100)used.add(p.rtms_stream_id);
     if(active?.id===p.rtms_stream_id)stop('Stopped / cleared');
    }
   }
   reply(204);
  }catch{reply(400,{})}
 });
 app.on('close',()=>stop('Closed'));return app;
}
module.exports=service;
if(require.main===module)service(process.env).listen(Number(process.env.PORT||8787),process.env.BIND_ADDRESS||'127.0.0.1');
