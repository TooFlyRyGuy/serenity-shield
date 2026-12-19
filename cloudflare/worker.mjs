import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import detector from './detector.mjs';
import {audioDetector,audioParams,matchesAudio} from './audio.mjs';
const mac=(key,text)=>createHmac('sha256',key).update(text).digest('hex');
const same=(a,b)=>typeof a==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const reply=status=>new Response(null,{status});
const validId=v=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\x00-\x20\x7f]/.test(v);
const validSession=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
const roomId=(key,uuid)=>mac(key,'room:'+uuid);
const ownerId=(key,uid)=>mac(key,'owner:'+uid);
const uuidId=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
const userId=v=>Number.isSafeInteger(v)&&v>0&&v<=4294967295;
const actions=['arm','status','stop','invite','claim','lead-status','reclaim','leave-lead','lock','unlock','standalone-lock','standalone-unlock'];
const validMode=v=>['high','normal','low'].includes(v);
const IDLE_MS=25000, ABSOLUTE_MS=900000, REPLAY_MS=610000, IDENTITY_MS=12000;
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
 if(!env.HOST_KEY||env.HOST_KEY.length<32||!env.ZOOM_SECRET_TOKEN||!env.ZOOM_CLIENT_ID||!env.ZOOM_CLIENT_SECRET||!env.ROOMS)return reply(503);
 const key=env.HOST_KEY;
 const room=uuid=>env.ROOMS.get(env.ROOMS.idFromName(roomId(key,uuid)));
 // Old status route deliberately fails closed; no room linking configuration needed.
 if(path==='/status')return reply(same(req.headers.get('authorization'),'Bearer '+key)?410:401);
 if(path==='/session'&&req.method==='POST'){
  if(!same(req.headers.get('authorization'),'Bearer '+key))return reply(401);
  if(Number(req.headers.get('content-length'))>4096)return reply(413);
  let s;try{const raw=await req.text();if(raw.length>4096)return reply(413);s=JSON.parse(raw)}catch{return reply(400)}
  if((s.autoSpam!==undefined&&typeof s.autoSpam!=='boolean')||(s.autoRename!==undefined&&typeof s.autoRename!=='boolean')||(s.alert!==undefined&&!validSession(s.alert))||(s.result!==undefined&&!['confirmed','uncertain','failed'].includes(s.result))||!validId(s?.room)||!validId(s.user)||!validSession(s.session)||!actions.includes(s.action)||(s.mode!==undefined&&!validMode(s.mode))||(s.audio!==undefined&&typeof s.audio!=='boolean')||(s.action==='invite'&&(!validSession(s.code)||!uuidId(s.participant)))||(s.action==='claim'&&(!validSession(s.code)||!uuidId(s.participant)))||(['lock','unlock','standalone-lock','standalone-unlock'].includes(s.action)&&!validSession(s.operation)))return reply(400);
  return room(s.room).fetch('https://internal/session',{method:'POST',body:JSON.stringify({room:s.room,owner:ownerId(key,s.user),session:s.session,action:s.action,evidence:s.evidence===true,audio:s.audio===true,mode:s.mode,code:s.code,participant:s.participant,operation:s.operation,alert:s.alert,result:s.result,autoSpam:s.autoSpam,autoRename:s.autoRename})});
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
 if(!['meeting.rtms_started','meeting.rtms_stopped'].includes(e?.event))return reply(204);
 if(!validId(p?.meeting_uuid)||!validId(p.rtms_stream_id))return reply(400);
 // Webhook role and initiator must be present in a start event; never infer them.
 if(e.event==='meeting.rtms_started'&&(!validId(p.operator_id)||p.is_original_host!==true||!Number.isSafeInteger(e.event_ts)))return reply(204);
 const event={event:e.event,event_ts:e.event_ts,room:p.meeting_uuid,id:p.rtms_stream_id,owner:e.event==='meeting.rtms_started'?ownerId(key,p.operator_id):null,urls:p.server_urls};
 return room(p.meeting_uuid).fetch('https://internal/event',{method:'POST',body:JSON.stringify(event)});
}};
export class Room {
 constructor(ctx,env){this.env=env;this.used=new Map();this.retired=new Map();this.lease=null;this.stop('Waiting for authorization')}
 stop(state){
  const old=this.active;this.active=null;this.state=state;this.count=0;this.alerts=[];this.audioAlerts=[];this.audioState=this.lease?.audio?'waiting':'off';this.full=false;
  if(old){clearTimeout(old.timer);clearTimeout(old.audioTimer);clearInterval(old.watch);old.audioScan?.clear();for(const ws of [...old.sockets,old.audioSocket].filter(Boolean))try{ws.close()}catch{}}
 }
 closeLease(state){
  const lease=this.lease;this.lease=null;clearTimeout(this.expiryTimer);
  if(lease)this.retire(lease.session);
  this.stop(state);
 }
 retire(session){this.retired.set(session,Date.now()+REPLAY_MS);if(this.retired.size>200)this.retired.delete(this.retired.keys().next().value)}
 isLive(){
  if(this.lease&&Date.now()>=Math.min(this.lease.deadline,this.lease.absolute))this.closeLease('Authorization expired / cleared');
  return !!this.lease;
 }
 prune(){const now=Date.now();for(const map of [this.used,this.retired])for(const [k,t] of map)if(t<=now)map.delete(k)}
 // Check before every request and media packet; an absent or expired lease is never useful.
 scheduleExpiry(){clearTimeout(this.expiryTimer);if(this.lease)this.expiryTimer=setTimeout(()=>{if(this.isLive())this.scheduleExpiry()},Math.max(1,Math.min(this.lease.deadline,this.lease.absolute)-Date.now()))}
 monitors(){
  const lease=this.lease;if(!lease)return [];
  const now=Date.now();for(const [key,d] of lease.delegates)if(now>=d.deadline)lease.delegates.delete(key);
  for(const [key,i] of lease.invites)if(now>=i.deadline)lease.invites.delete(key);
  for(const [key,r] of lease.results)if(now>=r.expires)lease.results.delete(key);
  return [...lease.delegates.values()];
 }
 leadState(){return this.monitors().length?'cohost':this.lease?.invites.size?'invited':'host'}
 renew(){if(this.lease){this.lease.deadline=Math.min(Date.now()+IDLE_MS,this.lease.absolute);this.scheduleExpiry()}}
 status(leader=true){
  const ctx=this.active,now=Date.now();
  const mapped=a=>{
   const entry=ctx?.alertUsers.get(a.id);
   if(!entry)return {...a,mapping:'unavailable'};
   // Only the current authenticated session may receive these temporary IDs.
   // Numeric sender ID is diagnostic ONLY; it is not a waiting-room target.
   const out={...a,senderId:entry.uid};
   if(ctx.version!==2)return {...out,mapping:'v1'};
   if(ctx.ambiguous.has(entry.uid)||ctx.departed.has(entry.uid)||(ctx.incarnations.get(entry.uid)||0)!==entry.incarnation)return {...out,mapping:'conflict'};
   if(this.full||ctx.generation!==entry.generation||(a.kind==='audio'&&this.audioState!=='active'))return {...out,mapping:'interrupted'};
   if(now>=entry.deadline)return {...out,mapping:'expired'};
   const match=ctx.participants.get(entry.uid);
   if(match&&ctx.mappingTimes.get(entry.uid)<=a.at+5000)return {...out,mapping:'verified',targetUUID:match};
   return {...out,mapping:'pending'};
  };
  const alerts=this.alerts.map(mapped),audioAlerts=this.audioAlerts.map(mapped);
  const diagnostics=ctx?{protocol:ctx.version,reportedProtocol:ctx.reportedProtocol,identityEvents:ctx.identityEvents,chatIdentityEvents:ctx.chatIdentityEvents,identityMedia:ctx.identityMedia,mappings:ctx.participants.size,rejected:ctx.rejected,conflicts:ctx.ambiguous.size}:undefined;
  return Response.json({state:this.state,count:this.count,alerts,audioAlerts,audioState:this.audioState,full:this.full,diagnostics,mode:this.lease?.mode||'normal',leader,leadState:this.leadState(),monitorParticipants:this.monitors().map(d=>d.participant),monitorCount:(this.lease&&now-this.lease.ownerSeen<12000?1:0)+this.monitors().length,autoSpam:this.lease?.autoSpam,autoRename:this.lease?.autoRename,audioMetrics:ctx?.audioScan?.metrics(now),sharedResults:[...(this.lease?.results.values()||[])].map(({alert,result,role,participant,at})=>({alert,result,role,participant,at})),operationPending:!!this.lease?.operation,leadNotice:this.lease?.leadNotice,audioEnabled:this.lease?.audio===true,evidenceEnabled:this.lease?.evidence===true},{headers:{'Cache-Control':'no-store'}})
 }
 async fetch(req){
  const path=new URL(req.url).pathname;
  if(req.method!=='POST'||!['/session','/event'].includes(path))return reply(404);
  let data;try{data=await req.json()}catch{return reply(400)}
  this.isLive();this.prune();
  if(path==='/session'){
   const {action,owner,session,room,evidence,mode,audio,code,participant,operation,alert,result,autoSpam,autoRename}=data;
   if(!validId(room)||!validSession(session)||typeof owner!=='string'||! /^[a-f0-9]{64}$/.test(owner))return reply(400);
   const current=this.lease;
   if(this.standaloneOperation&&Date.now()>=this.standaloneOperation.deadline)this.standaloneOperation=null;
   if(action==='standalone-lock'){
    if(current||this.standaloneOperation||!validSession(operation))return reply(409);
    this.standaloneOperation={owner,session,id:operation,deadline:Date.now()+ABSOLUTE_MS};return this.status(true);
   }
   if(action==='standalone-unlock'){
    const op=this.standaloneOperation;if(!op||!same(op.owner,owner)||!same(op.session,session)||!same(op.id,operation))return reply(403);
    this.standaloneOperation=null;return this.status(true);
   }
   const matches=current&&same(current.owner,owner)&&same(current.session,session)&&same(current.room,room);
   if(action==='arm'){
    if(matches)return this.status(true); // Retries cannot renew or reset the absolute limit.
    if(current||this.standaloneOperation)return reply(409);
    if(this.retired.has(session))return reply(410);
    const now=Date.now();this.lease={owner,session,room,armedAt:now,ownerSeen:now,autoSpam:autoSpam!==false,autoRename:autoRename!==false,deadline:now+IDLE_MS,absolute:now+ABSOLUTE_MS,evidence:evidence===true,audio:audio===true,mode:validMode(mode)?mode:'normal',delegates:new Map(),invites:new Map(),results:new Map()};
    this.stop('Room authorized / waiting for stream');this.scheduleExpiry();return this.status();
   }
   if(action==='stop'&&!current){this.retire(session);return reply(410)} // cancel even if stop arrives before arm
   if(!current)return reply(410);
   this.monitors();
   const d=current.delegates.get(owner);
   const delegate=!!(d&&same(d.session,session));
   // Host-approved, one-time codes are scoped to the intended Zoom co-host UUID.
   if(action==='invite'){
    if(!matches||!this.active||this.state!=='Public chat connected'||!validSession(code)||!uuidId(participant)||current.delegates.size+current.invites.size>=32)return reply(403);
    const uuid=participant.toLowerCase();
    if([...current.delegates.values()].some(d=>d.participant===uuid))return reply(409);
    current.invites.set(uuid,{code:mac(this.env.HOST_KEY,'invite:'+code),deadline:Date.now()+120000});
    return this.status(true);
   }
   if(action==='claim'){
    const uuid=uuidId(participant)?participant.toLowerCase():null,i=current.invites.get(uuid);
    if(!i||!this.active||this.state!=='Public chat connected'||this.full||!validSession(code)||!same(i.code,mac(this.env.HOST_KEY,'invite:'+code))||same(owner,current.owner)||d)return reply(403);
    current.invites.delete(uuid);current.delegates.set(owner,{owner,session,participant:uuid,deadline:Date.now()+12000});this.renew();
    return this.status(true);
   }
   if(action==='lead-status'){
    if(!delegate)return reply(403);
    d.deadline=Date.now()+12000;this.renew();return this.status(true);
   }
   if(action==='reclaim'){
    if(!matches)return reply(403);
    if(current.operation)return reply(409);
    if(participant!==undefined){
     if(!uuidId(participant))return reply(400);
     const uuid=participant.toLowerCase();current.invites.delete(uuid);
     for(const [key,d] of current.delegates)if(d.participant===uuid)current.delegates.delete(key);
    }else{current.invites.clear();current.delegates.clear()}
    return this.status(true);
   }
   if(action==='leave-lead'){
    if(!delegate)return reply(403);
    if(current.operation?.owner===owner)return reply(409);
    current.delegates.delete(owner);return this.status(false);
   }
   const leader=!!(matches||delegate);
   if(action==='lock'){
    if(!leader)return reply(403);
    if(!validSession(operation))return reply(400);
    if(alert&&current.results.has(alert))return reply(409);if(current.operation)return reply(423);
    // Reserve a specific authenticated receiver alert atomically with the action.
    if(alert&&!this.alerts.some(a=>a.id===alert))return reply(409);
    current.operation={owner,session,id:operation,alert,role:matches?'host':'cohost',participant:delegate?d.participant:undefined};
    if(alert)current.results.set(alert,{alert,result:'uncertain',role:current.operation.role,participant:current.operation.participant,at:Date.now(),expires:Date.now()+120000});
    return this.status(true);
   }
   if(action==='unlock'){
    if(!current.operation||!same(current.operation.owner,owner)||!same(current.operation.session,session)||!same(current.operation.id,operation))return reply(403);
    const id=current.operation.alert;if(id)current.results.set(id,{alert:id,result:result||'uncertain',role:current.operation.role,participant:current.operation.participant,at:Date.now(),expires:Date.now()+120000});
    current.operation=null;return this.status(leader);
   }
   if(!matches)return reply(403);
   if(action==='stop'){if(current.operation)return reply(409);this.closeLease('Stopped / cleared');return this.status()}
   if(action==='status'){
    current.ownerSeen=Date.now();if(typeof autoSpam==='boolean')current.autoSpam=autoSpam;if(typeof autoRename==='boolean')current.autoRename=autoRename;
    if(validMode(mode)&&mode!==current.mode){current.mode=mode;this.active?.scan.setMode(mode);this.active?.audioScan?.setMode(mode);}
    this.renew();return this.status(true)
   }
   return reply(400);
  }
  const {event,event_ts,room,id,owner,urls}=data;
  if(!validId(id)||!validId(room))return reply(400);
  if(!this.lease||!same(room,this.lease.room))return reply(204);
  if(event==='meeting.rtms_stopped'){
   // A stop notification is independently signed and stream-specific; stale stops cannot clear replacements.
   if(this.active?.id===id)this.closeLease('Stopped / cleared');
   if(this.used.size<1024)this.used.set(id,Date.now()+REPLAY_MS);
   return reply(204);
  }
  if(event!=='meeting.rtms_started'||!same(owner,this.lease.owner))return reply(204);
  if(!Number.isSafeInteger(event_ts)||event_ts<this.lease.armedAt||event_ts>Date.now()+10000)return reply(204);
  if(this.used.has(id)||this.active?.id===id)return reply(204);
  if(this.active)return reply(409);
  if(this.used.size>=1024)return reply(429);
  let url;try{url=endpoint(urls)}catch{return reply(400)}
  this.used.set(id,Date.now()+REPLAY_MS);
  const ctx=this.active={id,url,room,sockets:[],tries:0,generation:0,version:2,reportedProtocol:0,identityEvents:0,chatIdentityEvents:0,identityMedia:0,rejected:0,participants:new Map(),mappingTimes:new Map(),ambiguous:new Set(),departed:new Map(),incarnations:new Map(),alertUsers:new Map()};
  const salt=randomBytes(32);
  ctx.scan=detector(v=>mac(salt,v),(a,match)=>{
   // V2 signaling is the sole authoritative sender -> SDK participant UUID source.
   const alert={...a,id:randomBytes(16).toString('hex')};
   ctx.alertUsers.set(alert.id,{uid:match.user,generation:ctx.generation,incarnation:ctx.incarnations.get(match.user)||0,deadline:Math.min(Date.now()+IDENTITY_MS,a.at+15000)});
   if(this.lease?.evidence===true&&!a.pattern)alert.evidence={text:match.text.slice(0,2048),truncated:match.text.length>2048,repetitions:a.repetitions};
   this.alerts=[alert,...this.alerts].slice(0,8);
   const retained=new Set([...this.alerts,...this.audioAlerts].map(x=>x.id));for(const id of ctx.alertUsers.keys())if(!retained.has(id))ctx.alertUsers.delete(id);
  },this.lease.mode);
  if(this.lease.audio)ctx.audioScan=audioDetector((a,match)=>{
   const alert={...a,kind:'audio',id:randomBytes(16).toString('hex')};
   ctx.alertUsers.set(alert.id,{uid:match.user,generation:ctx.generation,incarnation:ctx.incarnations.get(match.user)||0,deadline:Math.min(Date.now()+IDENTITY_MS,a.at+15000)});
   this.audioAlerts=[alert,...this.audioAlerts].slice(0,8);
   const retained=new Set([...this.alerts,...this.audioAlerts].map(x=>x.id));for(const id of ctx.alertUsers.keys())if(!retained.has(id))ctx.alertUsers.delete(id);
  },this.lease.mode,this.lease.armedAt);
  this.connect(ctx);return reply(204);
 }
 connect(ctx){
  if(!this.isLive()||ctx!==this.active)return;
  this.state=ctx.tries?'Reconnecting':'Connecting';
  const gen=++ctx.generation;
  const current=()=>this.isLive()&&this.active===ctx&&ctx.generation===gen;
  const fail=()=>{
   if(!current())return;
   ctx.generation++;clearInterval(ctx.watch);clearTimeout(ctx.audioTimer);ctx.audioScan?.clear();
   if(ctx.audioSocket){try{ctx.audioSocket.close()}catch{}ctx.audioSocket=null;}
   this.audioState=this.lease.audio?'interrupted':'off';
   for(const ws of ctx.sockets)try{ws.close()}catch{}
   ctx.sockets=[];ctx.participants.clear();ctx.mappingTimes.clear();ctx.ambiguous.clear();ctx.departed.clear();ctx.incarnations.clear();
   if(++ctx.tries>3)return this.stop('Disconnected / restart stream');
   this.state='Reconnecting';if(ctx.version!==1||this.count>0)this.full=true;
   ctx.timer=setTimeout(()=>this.connect(ctx),1000*2**ctx.tries);
  };
  const {ZOOM_CLIENT_ID:id,ZOOM_CLIENT_SECRET:secret}=this.env,uuid=ctx.room;
  const auth={meeting_uuid:uuid,rtms_stream_id:ctx.id,signature:mac(secret,[id,uuid,ctx.id].join(','))};
  const send=(ws,m)=>ws.send(JSON.stringify(m));
  // V2 requires a separate media socket for each type, but both use the same
  // authenticated signaling session and RTMS stream ID. An optional audio
  // failure never tears down working public chat or requests any other media.
  let chatReady=false,audioPending=false,readySent=false;
  const finalize=(signaling)=>{
   if(!current()||!chatReady||audioPending||readySent)return;
   readySent=true;send(signaling,{msg_type:7,rtms_stream_id:ctx.id});
   if(ctx.version===2)send(signaling,{msg_type:5,events:[{event_code:1002,subscribe:true}]});
   this.state='Public chat connected';ctx.tries=0;
  };
  const openAudio=(url,signaling)=>{
   audioPending=true;this.audioState='connecting';
   let ws,closed=false,accepted=false;
   const unavailable=()=>{
    if(closed||!current())return;closed=true;audioPending=false;clearTimeout(ctx.audioTimer);ctx.audioScan.clear();
    this.audioState=accepted?'interrupted':'unavailable';ctx.audioSocket=null;try{ws?.close()}catch{}finalize(signaling);
   };
   try{ws=new WebSocket(endpoint(url));ctx.audioSocket=ws;ws.binaryType='arraybuffer';ws.last=Date.now();}catch{return unavailable()}
   ctx.audioTimer=setTimeout(unavailable,5000);
   ws.addEventListener('close',unavailable);ws.addEventListener('error',unavailable);
   ws.addEventListener('open',()=>{if(current()&&!closed)try{send(ws,{...auth,protocol_version:2,msg_type:3,sequence:0,media_type:1,media_params:{audio:audioParams}})}catch{unavailable()}});
   ws.addEventListener('message',({data})=>{
    if(!current()||closed)return;
    try{
     const m=JSON.parse(typeof data==='string'?data:new TextDecoder().decode(data));ws.last=Date.now();
     if(m.msg_type===12)return send(ws,{msg_type:13,timestamp:m.timestamp});
     if(!accepted&&m.msg_type===4){
      if(m.status_code!==0||m.protocol_version!==2||m.payload_encrypted===true||!matchesAudio(m.media_params?.audio))return unavailable();
      accepted=true;audioPending=false;clearTimeout(ctx.audioTimer);this.audioState='connected';finalize(signaling);return;
     }
     if(accepted&&readySent&&m.msg_type===14){
      const result=ctx.audioScan.accept(m);
      if(result==='capacity')return unavailable();
      if(result==='alert'||result==='accepted')this.audioState='active';
     }
    }catch{unavailable()}
   });
   ctx.checkAudio=()=>{if(accepted&&Date.now()-ws.last>35000)unavailable()};
  };
  const open=(url,signal)=>{
   const ws=new WebSocket(url);ctx.sockets.push(ws);ws.binaryType='arraybuffer';
   let ready=false;ws.last=Date.now();
   ws.addEventListener('error',fail);ws.addEventListener('close',fail);
   ws.addEventListener('open',()=>{if(current())try{send(ws,signal?{...auth,protocol_version:ctx.version,msg_type:3,sequence:0,media_type:16}:{...auth,protocol_version:ctx.version,msg_type:1,sequence:1,buffer_data:false})}catch{fail()}});
   ws.addEventListener('message',({data})=>{
    if(!current())return;
    try{
     const m=JSON.parse(typeof data==='string'?data:new TextDecoder().decode(data));ws.last=Date.now();
     if(m.msg_type===12)return send(ws,{msg_type:13,timestamp:m.timestamp});
     if(!ready&&m.msg_type===(signal?4:2)){
      if(m.status_code!==0){
       // If V2 explicitly rejects the signaling handshake, keep the proven V1
       // detector as an alert-only fallback. It never supplies a target UUID.
       if(!signal&&ctx.version===2){ctx.version=1;return fail()}
       return this.stop('Zoom rejected handshake / '+Number(m.status_code));
      }
      ready=true;
      if(!signal){
       ctx.reportedProtocol=Number.isSafeInteger(m.protocol_version)?m.protocol_version:0;
       if(ctx.reportedProtocol===1)ctx.version=1;
       const urls=m.media_server.server_urls;
       if(this.lease.audio){if(ctx.version===2&&urls.audio)openAudio(urls.audio,ws);else this.audioState='unavailable';}
       return open(endpoint(urls.chat||(ctx.version===1?urls.all:undefined)),ws)
      }
      chatReady=true;finalize(signal);return;
     }
     if(!signal&&ready&&ctx.version===2&&m.msg_type===6&&m.event?.event_code===1002&&Array.isArray(m.event.participants)){
      // A sender that leaves cannot be matched back to a previously observed alert.
      const departureAt=Number.isSafeInteger(m.event.timestamp)&&Math.abs(m.event.timestamp-Date.now())<10000?m.event.timestamp:Date.now();
      for(const p of m.event.participants.slice(0,1000))if(userId(p?.user_id)){
       const uid=p.user_id;ctx.departed.set(uid,departureAt);ctx.incarnations.set(uid,(ctx.incarnations.get(uid)||0)+1);
       ctx.scan.depart(uid,departureAt);ctx.participants.delete(uid);ctx.mappingTimes.delete(uid);
      }
      if(ctx.departed.size>5000||ctx.incarnations.size>5000)this.full=true;
      return;
     }
     if(!signal&&ready&&ctx.version===2&&m.msg_type===6&&m.event?.event_code===4){
      ctx.identityEvents=Math.min(9999,ctx.identityEvents+1);
      // The V2 universal participant-user-info event identifies meeting
      // participants regardless of the media category that prompted it.
      // Trust its authenticated signaling identity fields, not the media tag.
      // We still subscribe to CHAT only; no audio/video/transcript is consumed.
      ctx.identityMedia=Number.isSafeInteger(m.event.media_type)&&m.event.media_type>=0&&m.event.media_type<=9999?m.event.media_type:0;
      if(m.event.media_type===16)ctx.chatIdentityEvents=Math.min(9999,ctx.chatIdentityEvents+1);
      if(!Number.isSafeInteger(m.event.timestamp)||m.event.timestamp<this.lease.armedAt-2000||m.event.timestamp>Date.now()+10000||!Array.isArray(m.event.participants)){
       ctx.rejected=Math.min(9999,ctx.rejected+1);return;
      }
      // Accept only participant-user-info events from authenticated V2 signaling.
      for(const p of m.event.participants.slice(0,1000)){
       if(!userId(p?.user_id)||!uuidId(p.participant_uuid)){ctx.rejected=Math.min(9999,ctx.rejected+1);continue}
       const uid=p.user_id, uuid=p.participant_uuid.toLowerCase(), prior=ctx.participants.get(uid);
       if(ctx.ambiguous.has(uid))continue;
       if(ctx.departed.has(uid)){
        // A newer authenticated identity can authorize NEW alerts, not
        // a retained alert from the previous attendance incarnation.
        if(m.event.timestamp<=ctx.departed.get(uid))continue;
        ctx.departed.delete(uid);
       }
       // Conflicting or many-to-one identities are unsafe for automated action.
       const other=[...ctx.participants].find(([key,value])=>key!==uid&&value===uuid);
       if((prior&&prior!==uuid)||other){
        ctx.ambiguous.add(uid);ctx.participants.delete(uid);ctx.mappingTimes.delete(uid);
        if(other){ctx.ambiguous.add(other[0]);ctx.participants.delete(other[0]);ctx.mappingTimes.delete(other[0]);}
       }else if(ctx.participants.size<5000){ctx.participants.set(uid,uuid);if(!prior)ctx.mappingTimes.set(uid,m.event.timestamp);}
      }
      if(ctx.ambiguous.size>5000)this.full=true;
      return;
     }
     if(signal&&ready&&m.msg_type===18){
      const result=ctx.scan.accept(m);
      if(result==='capacity')this.full=true;
      if(['alert','accepted'].includes(result))this.count++;
     }
    }catch{fail()}
   });
  };
  ctx.watch=setInterval(()=>{if(!current())return;ctx.scan.purge(Date.now());ctx.audioScan?.purge(Date.now());ctx.checkAudio?.();if(ctx.sockets.some(ws=>Date.now()-ws.last>35000))fail()},5000);
  try{open(ctx.url)}catch{fail()}
 }
}
