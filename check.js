function compare(previous, rows) {
  const next = new Map();
  let joins=0, leaves=0, names=0;
  for (const row of rows) {
    const id=row.participantUUID ? 'u:'+row.participantUUID : row.participantId && 'p:'+row.participantId;
    if (!id || next.has(id)) throw Error();
    next.set(id,row.screenName);
    if (!previous) continue;
    if (!previous.has(id)) joins++;
    else if (previous.get(id) && row.screenName && previous.get(id)!==row.screenName) names++;
  }
  if (previous) for (const id of previous.keys()) if (!next.has(id)) leaves++;
  return {next,joins,leaves,names};
}
function recent(log,time,delta) {
  return [...log,{time,...delta}].filter(e=>time-e.time<30000);
}

const limits={high:[3,2,1],normal:[5,3,2],low:[10,5,3]};
function allowed(role){return /^(host|co[- ]?host)$/i.test(role)}
function tracker(){
 let departed=new Map(), changes=[], labels=new Map(), serial=0;
 return function scan(prev,next,time,mode) {
   const [burst,rename,returns]=limits[mode]||limits.normal;
   changes=changes.filter(x=>time-x.time<30000);
   for(const [id,t] of departed)if(time-t>=30000)departed.delete(id);
   let back=0;
   if(prev){
     for(const id of prev.keys())if(!next.has(id)&&id.startsWith('u:'))departed.set(id,time);
     for(const [id,name] of next){
       if(!prev.has(id)){
         const returned=departed.delete(id);
         changes.push({id,time,kind:returned?'return':'join'});
         if(returned)back++;
       }else if(name&&prev.get(id)&&prev.get(id)!==name)changes.push({id,time,kind:'rename'});
     }
   }
   const byId=new Map();
   let arrivals=0,renames=0;
   for(const {id,kind} of changes){
     if(!byId.has(id))byId.set(id,{rename:0,return:0,join:0});
     byId.get(id)[kind]++;
     if(kind==='rename')renames++;else arrivals++;
   }
   for(const id of labels.keys())if(!byId.has(id))labels.delete(id);
   const flags=[],people=[];
   if(arrivals>=burst)flags.push('Rapid arrivals ('+arrivals+')');
   if(renames>=rename)flags.push('Frequent name changes ('+renames+')');
   let repeats=false;
   for(const [id,n] of byId){
     if(n.return>=returns)repeats=true;
     if(!next.has(id)|| (n.rename<Math.max(2,rename-1)&&n.return<returns))continue;
     if(!labels.has(id))labels.set(id,++serial);
     people.push({id,label:'Guest '+labels.get(id),reason:[n.rename&&n.rename+' renames',n.return&&n.return+' returns'].filter(Boolean).join(', '),risk:n.rename>=rename&&n.return>=returns?'Warning':'Caution'});
   }
   if(repeats)flags.push('Rapid reentry');
   const tier=Math.max(flags.length,people.length?1:0);
   return {tier,people,flags,back};
 };
}

function reviewQueue(){
  let items=[],active=new Set(),seq=0;
  function update({tier,flags,people},stamp){
    const reasons=[...flags.map(f=>f.split(' (')[0]),...people.map(p=>p.label+' '+p.risk)];
    const fresh=reasons.some(r=>!active.has(r));
    active=new Set(reasons);
    if(!tier||!fresh)return false;
    const message=[...flags,...people.map(p=>p.label+' / '+p.reason)].join(' | ');
    items.unshift({seq:++seq,stamp,tier,message,done:false});
    items.length=Math.min(items.length,8);
    return true;
  }
  return {addChat(message,stamp){items.unshift({seq:++seq,stamp,tier:1,message,done:false});items.length=Math.min(items.length,8)},update,list:()=>items,clear:()=>{items=items.filter(i=>!i.done)}};
}
if(typeof document==='undefined') module.exports={compare,recent,tracker,allowed,reviewQueue};
else {
  const el=id=>document.getElementById(id);
  const write=(id,value)=>el(id).textContent=value;
  const sdk=window.zoomSdk;
  
  
  let scan=tracker(), queue=reviewQueue();
  const levels=['Normal','Caution','Warning','Critical'];
  function renderQueue(){
    const items=queue.list(), pending=items.filter(i=>!i.done).length;
    el('review').hidden=!items.length;
    el('jump').hidden=!pending;
    write('jump','Review alerts ('+pending+')');
    write('summary','Alert review / '+pending+' pending');
    el('clearDone').hidden=pending===items.length;
    el('inbox').replaceChildren(...items.map(item=>{
      const li=document.createElement('li');
      li.dataset.done=String(item.done);
      li.textContent=levels[item.tier]+' / '+item.stamp+(item.done?' / Reviewed':'');
      const p=document.createElement('p');
      p.textContent=item.message;
      const button=document.createElement('button');
      button.textContent=item.done?'Reopen':'Mark reviewed';
      button.onclick=()=>{item.done=!item.done;renderQueue()};
      li.append(p,button);
      return li;
    }));
  }
  el('jump').onclick=()=>{el('review').open=true;el('summary').focus();el('review').scrollIntoView({block:'start'})};
  el('clearDone').onclick=()=>{queue.clear();renderQueue()};

  function rules(){
    const [a,b,c]=limits[el('mode').value]||limits.normal;
    write('rules','In 30 seconds: '+a+' arrivals, '+b+' total renames or '+c+' same-ID return(s). Individual alerts start at '+Math.max(2,b-1)+' renames. Changes apply next check.');
  }
  el('mode').onchange=rules; rules();
  function display(report){
    const {tier,flags,people}=report;
    el('level').dataset.tier=String(tier);
    write('level',['Normal','Caution','Warning','Critical'][tier]);
    write('alert',flags.length?flags.join(' / ')+' in 30s. Review before acting.':tier?'Repeated changes within 30s.':'No thresholds reached in the last 30s.');
    write('signals','');
    if(!people.length)return;
    write('signals',people.map(p=>p.label+' - '+p.risk+' / '+p.reason).join(' | '));

  }
  let generation=0, timer, previous, log=[], events=[], totals, running=false;
  const keys=['joins','leaves','names'];
  async function limit(p) {
    let id;
    try {return await Promise.race([p,new Promise((_,reject)=>{id=setTimeout(reject,8000)})])}
    finally {clearTimeout(id)}
  }
  'use strict';
// One instance per stream. Store derived keys only.
function detector(key,report) {
 const seen=new Map(),groups=new Map(),aliases=new Map();
 let serial=0;
 function purge(now){
  for(const [id,t] of seen)if(now-t>60000)seen.delete(id);
  for(const [id,g] of groups)if(now-g.last>10000)groups.delete(id);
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
  const who=key('sender'+user), fingerprint=key(user+'|'+c.data);
  const g=groups.get(fingerprint)||{times:[],until:-1};
  g.last=now;groups.set(fingerprint,g);
  g.times=g.times.filter(x=>x>=now-10000);
  g.times.push(t);g.times.sort((a,b)=>a-b);
  const i=g.times.indexOf(t);
  for(let j=Math.max(0,i-2);j<=Math.min(i,g.times.length-3);j++){
   const end=g.times[j+2],span=end-g.times[j];
   if(span>2000||end<=g.until)continue;
   g.until=end+2000;
   const a=aliases.get(who)||{label:'Guest '+(++serial)};
   a.last=now;aliases.set(who,a);
   report({label:a.label,at:end,span,delay:Math.max(0,now-end)});
   return 'alert';
  }
  return 'accepted';
 }
 return {accept,purge};
}
// Installed inside the existing dashboard scope. Use the existing lifecycle and alert review.
let chatEpoch=0,chatTimer,chatSeen=new Set(),chatEnabled=false;
function clearChat(){
 el('chatState').closest?.('#chat')?.removeAttribute('data-feed');
 el('chatTest').disabled=false;chatEnabled=false;chatEpoch++;clearTimeout(chatTimer);chatSeen.clear();
 write('chatState','Off');write('chatToggle','Check public chat feed');
 write('chatNote','Public chat only. Zoom streaming is controlled separately. No message deletion.');
}
function chatReport(a,practice=false){
 const tag=practice?'Practice':'ChatGuard';
 const message=tag+' / '+a.label+' / 3 identical posts in '+a.span+' ms';
 queue.addChat(message,new Date(a.at).toLocaleTimeString());
 renderQueue();
 write('chatNote',message+'. Review in Zoom before acting.');
}
function feedTone(tone){el('chatState').closest?.('#chat')?.setAttribute('data-feed',tone)}
async function checkChat(epoch){
 let failure='Unable to verify Zoom host role';
 if(epoch!==chatEpoch||!running||!chatEnabled)return;
 try{
  if(!allowed((await limit(sdk.getUserContext())).role))return epoch===chatEpoch&&reset('Monitoring off','Host access changed.');
  failure='Zoom app context unavailable';
  const {context}=await limit(sdk.getAppContext());
  if(epoch!==chatEpoch)return;
  if(!context)throw Error();
  failure='Could not reach Serenity Shield';
  const r=await fetch('/api/chatguard',{method:'POST',headers:{'x-zoom-context':context,'x-chatguard-setup':'1'},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(4500)});
  if(epoch!==chatEpoch)return;
  if(!r.ok){
   const setup=r.status===503?await r.json().catch(()=>null):null;
   if(epoch!==chatEpoch)return;
   if(setup?.setup===true&&typeof setup.hostId==='string'&&typeof setup.meetingUUID==='string'){
    clearChat();feedTone('waiting');write('chatState','Private pilot setup / verified');
    write('chatNote','Development only. Host ID: '+setup.hostId+' | Meeting UUID: '+setup.meetingUUID+' | No chat is being read.');return;
   }
   clearChat();feedTone('error');write('chatState',({409:'Different test room',503:'Receiver not configured',401:'Zoom context unavailable',403:'Host not authorized'})[r.status]||'Receiver offline');return;
  }
  failure='Unexpected receiver response';
  const data=await r.json();
  if(epoch!==chatEpoch)return;
  feedTone(!data.full&&data.state==='Public chat connected'?'live':'waiting');
  write('chatState',data.full?'Partial coverage':data.state+' / '+data.count+' posts');
  const current=new Set();
  for(const a of data.alerts.slice().reverse()){
   const id=a.at+'-'+a.label;current.add(id);
   if(!chatSeen.has(id))chatReport(a);
  }
  chatSeen=current;
  chatTimer=setTimeout(()=>checkChat(epoch),1500);
 }catch{if(epoch===chatEpoch){clearChat();feedTone('error');write('chatState',failure);}}
}
el('chatToggle').onclick=()=>{
 if(!running||chatEnabled)return clearChat();
 el('chatTest').disabled=true;chatEnabled=true;write('chatState','Checking feed...');write('chatToggle','Disconnect alerts');checkChat(++chatEpoch);
};
el('chatTest').onclick=()=>{
 if(!running||chatEnabled)return;
 const t=Date.now();
 const d=detector(x=>x,a=>chatReport(a,true));
 for(let i=0;i<3;i++)d.accept({msg_type:18,content:{timestamp:t-900+450*i,operation_type:1,chat_session:{type:1},sender:{user_id:1},message_id:'test'+i,data:'practice'}},t);
 feedTone('practice');write('chatState','Practice only / feed off');
};

function reset(title,note,host=false) { clearChat();
    queue=reviewQueue(); renderQueue(); el("review").open=false; scan=tracker(); write("signals",""); write("level",""); generation++; clearTimeout(timer); running=false; previous=null; log=[]; events=[];
    totals={joins:0,leaves:0,names:0};
    el('panel').hidden=true; el('host').hidden=!host;
    write('state',title); write('note',note); write('alert',''); write('count','-');
    keys.forEach(k=>write(k,0)); write('feed','No activity recorded.');
    write('result','Practice only. Meeting controls stay unchanged.');
    write('action',host?'Start monitoring':'Check again');
    el('action').disabled=false;
    el('action').onclick=host?start:()=>location.reload();
  }
  const ready=()=>reset('Dashboard ready','Monitoring is off. Start to compare the participant list every 3 seconds.',true);
  function start() {
    running=true; write('state','Checking host access...'); write('note','Reading the initial count.');
    write('action','Stop and clear'); el('action').onclick=ready; sample(++generation);
  }
  async function sample(token) {
    try {
      const user=await limit(sdk.getUserContext());
      if(token!==generation)return;
      if(!allowed(user.role)) return reset('Host or co-host only','Monitoring is off. Only hosts and co-hosts can start it.');
      if(running) {
        const {participants}=await limit(sdk.getMeetingParticipants());
        if(token!==generation)return;
        const {next,...delta}=compare(previous,participants);
        const report=scan(previous,next,Date.now(),el("mode").value); previous=next;
        const now=Date.now();
        log=recent(log,now,delta);
        const stamp=new Date(now).toLocaleTimeString();
        const labels={joins:'joined',leaves:'left',names:'name changes'};
        const changes=keys.filter(k=>delta[k]).map(k=>delta[k]+' '+(k==='names'&&delta[k]===1?'name change':labels[k]));
        if(report.back)changes.push(report.back+" returned");
        if(changes.length)events=[stamp+' - '+changes.join(', '),...events].slice(0,5);
        if(events.length)el('feed').replaceChildren(...events.map(t=>{const li=document.createElement('li');li.textContent=t;return li}));
        keys.forEach(k=>write(k,totals[k]+=delta[k]));
        write('count',next.size); el('panel').hidden=false;
        display(report); if(queue.update(report,stamp))renderQueue();
        write('state','Monitoring this room'); write('note','Updated '+stamp+' - Totals since start');
      }
      timer=setTimeout(()=>sample(token),3000);
    } catch {if(token===generation)reset('Monitoring stopped','Could not verify the host or participant list. Check Zoom permissions and retry.')}
  }
  el('drill').onclick=()=>write('result','Simulation only - Would lock entry, mute participants and limit sharing to the host. No settings changed.');
  window.addEventListener('pagehide',()=>reset('Monitoring off','Reopen to reconnect.'));
  (async()=>{
    try {
      const config=await limit(sdk.config({version:'0.16',capabilities:['getRunningContext','getUserContext','getMeetingParticipants','getAppContext']}));
      if(config.runningContext!=='inMeeting')return reset('Outside a meeting','Open Serenity Shield in a Zoom meeting.');
      if(!allowed((await limit(sdk.getUserContext())).role))return reset('Host or co-host only','The dashboard is available to hosts and co-hosts.');
      ready();
    } catch {reset('Connection unconfirmed','Open from Apps in Zoom Workplace. If already there, check SDK permissions and retry.')}
  })();
}
