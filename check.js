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

const chatThresholds={high:2,normal:3,low:4};
const chatLimit=mode=>chatThresholds[mode]||3;
const limits={high:[3,2,1],normal:[5,3,2],low:[10,5,3]};
function allowed(role){return /^(host|co[- ]?host)$/i.test(role)}
function tracker(){
 let departed=new Map(), changes=[], labels=new Map(), serial=0;
 return function scan(prev,next,time,mode) {
   const [burst,rename,returns]=limits[mode]||limits.normal;
   changes=changes.filter(x=>time-x.time<30000);
   for(const [id,t] of departed)if(time-t>=30000)departed.delete(id);
   let back=0,newChanges=[];
   if(prev){
     for(const id of prev.keys())if(!next.has(id)&&id.startsWith('u:'))departed.set(id,time);
     for(const [id,name] of next){
       if(!prev.has(id)){
         const returned=departed.delete(id);
         newChanges.push({id,time,name,kind:returned?'return':'join'});
         if(returned)back++;
       }else if(name&&prev.get(id)&&prev.get(id)!==name)newChanges.push({id,time,kind:'rename'});
     }
   }
   changes.push(...newChanges);
   const byId=new Map();
   let arrivals=0,renames=0;
   for(const {id,kind} of changes){
     if(!byId.has(id))byId.set(id,{rename:0,return:0,join:0});
     byId.get(id)[kind]++;
     if(kind==='rename')renames++;else arrivals++;
   }
   for(const id of labels.keys())if(!byId.has(id))labels.delete(id);
   const flags=[],people=[],disruptions=[];
   if(arrivals>=burst)flags.push('Rapid arrivals ('+arrivals+')');
   if(renames>=rename)flags.push('Frequent name changes ('+renames+')');
   let repeats=false;
   for(const [id,n] of byId){
     if(n.return>=returns)repeats=true;
     if(!next.has(id)|| (n.rename<Math.max(2,rename-1)&&n.return<returns))continue;
     if(!labels.has(id))labels.set(id,++serial);
     people.push({id,label:'Guest '+labels.get(id),renameCount:n.rename,reason:[n.rename&&n.rename+' renames',n.return&&n.return+' returns'].filter(Boolean).join(', '),risk:n.rename>=rename&&n.return>=returns?'Warning':'Caution'});
   }
   if(repeats)flags.push('Rapid reentry');
   // Only a newly observed qualifying individual event can enter correlation.
   // Aggregate joins and aggregate renames alone are not evidence of coordination.
   for(const {id,kind,time:at} of newChanges){
     if(!id.startsWith('u:')||!next.has(id))continue;
     const n=byId.get(id);
     if((kind==='rename'&&n.rename>=rename)||(kind==='return'&&n.return>=returns))disruptions.push({uuid:id.slice(2),kind,at});
   }
   const tier=Math.max(flags.length,people.length?1:0);
   return {tier,people,flags,back,disruptions,burstRows:arrivals>=burst?changes.filter(c=>c.kind!=='rename'):[]};
 };
}

// Local, bounded correlation of qualifying signals, not a determination of intent.
// The caller must validate each attendee against current Zoom roles and UUIDs.
const coordinationKinds={chat:'public chat spam',rename:'repeated name changes',return:'repeated reentry'};
function coordinationTracker(){
 const observations=new Map(),seenChats=new Map();
 let peak=0,since=-Infinity;
 const fresh=(at,now)=>Number.isSafeInteger(at)&&at>since&&at>now-30000&&at<=now+2000;
 function prune(now){
   for(const [k,v] of observations)if(!fresh(v.at,now))observations.delete(k);
   for(const [k,v] of seenChats)if(!fresh(v,now))seenChats.delete(k);
   if(new Set([...observations.values()].map(v=>v.uuid)).size<2)peak=0;
 }
 function add({uuid,kind,at,id},now){
   prune(now);
   if(!participantUuid(uuid)||!Object.hasOwn(coordinationKinds,kind)||!fresh(at,now))return;
   if(kind==='chat'){
     if(typeof id!=='string'||!id||id.length>256||seenChats.has(id)||seenChats.size>=1000)return;
     seenChats.set(id,at);
   }
   const key=uuid.toLowerCase()+'|'+kind,old=observations.get(key);
   if(!old&&observations.size>=1500)return;
   if(!old||at>old.at)observations.set(key,{uuid:uuid.toLowerCase(),kind,at});
 }
 function evaluate(now){
   prune(now);
   const values=[...observations.values()], count=new Set(values.map(v=>v.uuid)).size;
   const tier=count>=3?3:count>=2?2:0;
   if(!tier){peak=0;return null;}
   if(tier<=peak)return null;
   peak=tier;
   const kinds=[...new Set(values.map(v=>v.kind))].map(k=>coordinationKinds[k]);
   return {tier,count,kinds};
 }
 function clear(now=-Infinity){observations.clear();seenChats.clear();peak=0;since=now;}
 function dropChat(){for(const [k,v] of observations)if(v.kind==='chat')observations.delete(k);}
 return {add,evaluate,clear,dropChat};
}

function reviewQueue(){
  let items=[],history=[],active=new Set(),seq=0,dropped=0;
  function add(item){
    item={seq:++seq,created:Date.now(),done:false,...item};
    items.unshift(item);items.length=Math.min(items.length,250);
    history.unshift(item);if(history.length>250){history.pop();dropped++}
    return item;
  }
  function update({tier,flags,people},stamp){
    const reasons=[...flags.map(f=>f.split(' (')[0]),...people.map(p=>p.label+' '+p.risk)];
    const fresh=reasons.some(r=>!active.has(r));
    active=new Set(reasons);
    if(!tier||!fresh)return false;
    const message=[...flags,...people.map(p=>p.label+' / '+p.reason)].join(' | ');
    add({stamp,tier,message,targets:people.filter(p=>p.id.startsWith('u:')&&p.reason.includes('renames')).map(p=>({uuid:p.id.slice(2),label:p.label,reason:p.reason}))});
    return true;
  }
  function archiveAll(){for(const item of items){item.done=true;item.reviewedAt=Date.now()}items=[]}
  function log(){return history.map(({seq,created,stamp,tier,message,done,reviewedAt,containmentStatus,evidence,automatic,source})=>({seq,created,stamp,tier,message,done,reviewedAt,containmentStatus,evidence,automatic:!!automatic,source:source||'roster'}))}
  return {
    addRename(message,stamp,uuid,chatEpoch){return add({stamp,tier:1,message,chatEpoch,automatic:'rename',targets:[{uuid}]})},
    addAudio(message,stamp,extra={}){return add({stamp,tier:1,message,source:'audio',...extra})},
    addCoordination(message,stamp,tier){return add({stamp,tier,message,source:'coordination'})},
    addChat(message,stamp,chatEpoch=null,extra={}){return add({stamp,tier:1,message,chatEpoch,...extra})},
    update,list:()=>items,log,dropped:()=>dropped,archiveAll,resetActive(){archiveAll();active.clear()},clear:()=>{items=items.filter(i=>!i.done)}
  };
}
const participantUuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
function chatTarget(rows,host,target){
 if(!participantUuid(target)||!Array.isArray(rows))return null;
 const exact=rows.filter(p=>participantUuid(p?.participantUUID)&&p.participantUUID.toLowerCase()===target.toLowerCase());
 if(exact.length!==1)return null;
 const p=exact[0];
 return /^(attendee|participant)$/i.test(p.role||'')&&p.participantUUID.toLowerCase()!==String(host).toLowerCase()?p:null;
}
async function emergencyLockdown({sdk,available,active,limit,report}){
 const results=[];
 let identity=null;
 async function host(){
  if(!active())throw Error('Interrupted');
  const user=await limit(sdk.getUserContext());
  if(!active()||!allowed(user.role)||!user.participantUUID||
    (identity&&identity!==user.participantUUID))throw Error('Host access or meeting changed');
  identity=user.participantUUID;return user;
 }
 const announce=(message)=>{results.push(message);report(results.join(' · '))};
 async function step(label,apis,fn){
  if(!apis.every(available)){announce(label+': unavailable');return}
  try {const u=await host();const message=await fn(u);announce(message)}
  catch{announce(label+': not confirmed')}
 }
 try{await host()}catch{announce('Host access not verified; no changes made');return results}
 await step('Mute',['toggleParticipantMediaAudio'],async()=>{
  await limit(sdk.toggleParticipantMediaAudio({audio:false,participantUUIDs:[]}));
  return 'Mute all: requested successfully';
 });
 await step('Waiting room',['getWaitingRoomState','setWaitingRoomState'],async()=>{
  const state=await limit(sdk.getWaitingRoomState());
  if(state.waitingRoom===true)return 'Waiting room: already enabled';
  await host();await limit(sdk.setWaitingRoomState({waitingRoom:true}));
  await host();const verified=await limit(sdk.getWaitingRoomState());
  if(verified.waitingRoom!==true)throw Error();
  return 'Waiting room: enabled';
 });
 await step('Cameras',['toggleParticipantMediaVideo'],async(user)=>{
  const {participants}=await limit(sdk.getMeetingParticipants());
  const others=participants.filter(p=>p.participantUUID!==user.participantUUID);
  const ids=[...new Set(others.map(p=>p.participantUUID).filter(id=>typeof id==='string'&&id))];
  const unknown=others.filter(p=>!p.participantUUID).length;
  let accepted=0;
  for(let i=0;i<ids.length;i+=10){
   try{await host();const batch=ids.slice(i,i+10);
    await limit(sdk.toggleParticipantMediaVideo({video:false,participantUUIDs:batch}));accepted+=batch.length;
   }catch{if(!active())break}
  }
  return 'Camera-off requests: '+accepted+'/'+(ids.length+unknown)+(accepted<ids.length+unknown?' confirmed, check Zoom':' accepted');
 });
 return results;
}
if(typeof document==='undefined') module.exports={compare,recent,tracker,allowed,reviewQueue,emergencyLockdown,chatTarget,coordinationTracker};
else {
  const el=id=>document.getElementById(id);
  const write=(id,value)=>el(id).textContent=value;
  const sdk=window.zoomSdk;
  document.querySelector('[data-build]').textContent='DEVELOPMENT / 28.1';
  const dashboard=window.createShieldDashboard?.({sdk,available:name=>available(name),limit,
    valid:participantUuid,blocked:()=>!running||emergencyBusy||containmentBusy||containmentPaused||!originalHostRole(currentRole)});
  // Independent vertical stacks: opening an alert/log never delays the next
  // card in the neighboring column. Reparent the same nodes (not copies) at
  // breakpoints, keeping compact focus order and existing disclosure state.
  if(typeof window.matchMedia==='function'){
    const wide=window.matchMedia('(min-width: 720px)'),large=window.matchMedia('(min-width: 1100px)');
    let layoutWidth=-1;
    // Recent activity starts open and keeps the host's disclosure choice on resize.
    el('recentActivity').open=true;
    const sync=()=>{
      const next=large.matches?3:wide.matches?2:1;
      if(layoutWidth===next)return;
      if((layoutWidth>1)!==(next>1)||layoutWidth<0){
        el('roomCard').open=next>1;
      }
      layoutWidth=next;
      if(dashboard)return dashboard.layout(next);
      const primary=el('primaryStack'),controls=el('controlStack'),details=el('detailStack');
      if(next===1){
        primary.append(el('panel'));
        controls.append(el('emergencyCard'),el('chat'),el('audioCard'));
        details.append(el('roomCard'),el('containmentHistory'),el('incidentLog'));
      }else if(next===2){
        primary.append(el('panel'),el('roomCard'));
        controls.append(el('emergencyCard'),el('chat'),el('audioCard'),el('containmentHistory'),el('incidentLog'));
      }else{
        primary.append(el('panel'),el('roomCard'));
        controls.append(el('emergencyCard'),el('chat'),el('audioCard'));
        details.append(el('containmentHistory'),el('incidentLog'));
      }
    };
    const listen=query=>{if(typeof query.addEventListener==='function')query.addEventListener('change',sync);else if(typeof query.addListener==='function')query.addListener(sync)};
    sync();listen(wide);listen(large);
  }
  // Header panels share the same live settings nodes; no duplicate controls.
  const headerPanels=[['settingsToggle','settings','settingsClose'],['announcementToggle','announcements','announcementClose']];
  const announcementVersion='28.1',announcementKey='serenity-shield-announcement-seen';
  let releaseSeen=false;
  try{releaseSeen=window.localStorage?.getItem(announcementKey)===announcementVersion;}catch{}
  function updateAnnouncementDot(){
    el('announcementDot').hidden=releaseSeen;
    el('announcementToggle').setAttribute('aria-label',releaseSeen?'App announcements':'App announcements — new release');
  }
  function closeHeaderPanel([button,panel],focus=false){
    el(panel).hidden=true;el(button).setAttribute('aria-expanded','false');if(focus&&!el(button).hidden)el(button).focus();
  }
  for(const entry of headerPanels){
    const [button,panel,close]=entry;
    el(panel).hidden=true;
    el(button).onclick=()=>{
      if(el(button).hidden)return;
      if(!el(panel).hidden){closeHeaderPanel(entry,true);return;}
      for(const other of headerPanels)if(other!==entry)closeHeaderPanel(other);
      el(panel).hidden=false;el(button).setAttribute('aria-expanded','true');el(close).focus();
      if(panel==='announcements'){
        releaseSeen=true;try{window.localStorage?.setItem(announcementKey,announcementVersion)}catch{}
        updateAnnouncementDot();
      }
    };
    el(close).onclick=()=>closeHeaderPanel(entry,true);
    const escape=e=>{if(e.key==='Escape'&&!el(panel).hidden){e.preventDefault();closeHeaderPanel(entry,true);}};
    el(panel).onkeydown=escape;el(button).onkeydown=escape;
  }
  updateAnnouncementDot();
  let unsupported=new Set();
  const available=name=>!unsupported.has(name)&&typeof sdk?.[name]==='function';
  
  
  let scan=tracker(), queue=reviewQueue(), coordination=coordinationTracker();
  let roomReport={tier:0,flags:[],people:[]};
  const levels=['Normal','Caution','Warning','Critical'];
  let containmentRoster=[], containmentHost='', containmentBusy=false;
  let privatePilotConnected=false;
  let currentRole='',leadAuthorized=false,sharedLead=false,leadState='host',leadParticipant=null,monitorParticipants=[],monitorCount=0,sharedResults=new Map(),leadOperationPending=false,leadInvite='',leadNotice='';
  const canOperate=()=>allowed(currentRole)&&(chatEnabled?leadAuthorized:originalHostRole(currentRole)&&!sharedLead);
  // One lane for every host-requested waiting-room action, across both detectors.
  let containmentJobs=[], containmentActiveJob=null, containmentPaused=false;
  const containmentClaims=new Map(), occupancyEpoch=new Map(), maxQueuedContainments=50;
  let pausedJob=null, verificationBusy=false;
  const incarnation=key=>occupancyEpoch.get(key)||0;
  function invalidatePresence(uuid){const key=containmentKey(uuid);if(!participantUuid(key))return;occupancyEpoch.set(key,incarnation(key)+1);containmentClaims.delete(key);}
  function observePresence(rows){
    const before=new Set(containmentRoster.map(p=>containmentKey(p.participantUUID))),after=new Set(rows.map(p=>containmentKey(p.participantUUID)));
    for(const key of before)if(!after.has(key))invalidatePresence(key);
    for(const key of after)if(!before.has(key))invalidatePresence(key);
  }
  // Separate request ledger: one record per actual containment attempt, not
  // per alert attached to that attempt. Never expose SDK identifiers.
  const historyLimit=250;
  let containmentHistory=[], historyDropped=0, confirmedMoves=0, historySession=0;
  const outcomes={queued:'Queued',checking:'Checking identity',awaiting:'Awaiting confirmation',confirmed:'Contained',unverified:'Not confirmed',failed:'Failed',cancelled:'Canceled'};
  function recordAttempt(job){
    const record={at:Date.now(),updatedAt:Date.now(),reason:job.item.message,method:job.manual?'Manual':'Automatic',participant:null,outcome:'queued',detail:''};
    job.historyRecord=record;job.historySession=historySession;containmentHistory.unshift(record);
    if(containmentHistory.length>historyLimit){containmentHistory.pop();historyDropped++}
  }
  function updateAttempt(job,outcome,message){
    const record=job.historyRecord;
    if(!record||job.historySession!==historySession)return;
    if(outcome==='confirmed'&&record.outcome!=='confirmed')confirmedMoves++;
    record.outcome=outcome;record.detail=message;record.updatedAt=Date.now();
  }
  function historyRender(){
    write('containedCount',confirmedMoves);
    write('historySummary','Containment history'+(containmentHistory.length?' ('+(containmentHistory.length+historyDropped)+')':''));
    write('historyNotice',containmentHistory.length
      ? confirmedMoves+' confirmed waiting-room move'+(confirmedMoves===1?'':'s')+' since opening this app. '+(historyDropped?historyDropped+' older attempts omitted. ':'')+'History is kept in this sidebar until closed. Export from Incident log.'
      :'No containment requests yet.');
    el('historyList').replaceChildren(...containmentHistory.map(record=>{
      const li=document.createElement('li'), badge=document.createElement('span'), name=document.createElement('strong'), time=document.createElement('p'), reason=document.createElement('p'), detail=document.createElement('p');
      badge.className='outcome';badge.dataset.outcome=record.outcome;badge.textContent=outcomes[record.outcome];
      name.className='historyName';name.textContent=record.participant||'Attendee not yet verified';
      time.textContent=new Date(record.updatedAt).toLocaleTimeString()+' · '+record.method;
      reason.textContent=record.reason;detail.textContent=record.detail;
      li.append(badge,name,time,reason,detail);return li;
    }));
  }
  // Web Audio only; no microphone/media permissions or Zoom audio injection.
  const soundEnabled=el('soundEnabled');
  soundEnabled.checked=true;write('soundStatus','On — starts with monitoring');
  let audioContext=null,soundEpoch=0,lastTone=-Infinity,lastToneTier=0;
  function chime(ctx,tier){
    const t=ctx.currentTime;
    const notes=tier>=3?[660,880,1046]:tier>=2?[660,880]:[660,784];
    notes.forEach((frequency,i)=>{
      const start=t+i*.13, oscillator=ctx.createOscillator(), gain=ctx.createGain();
      oscillator.type='sine';oscillator.frequency.value=frequency;
      gain.gain.setValueAtTime(0,start);gain.gain.linearRampToValueAtTime(.055,start+.018);
      gain.gain.exponentialRampToValueAtTime(.001,start+.12);
      oscillator.connect(gain);gain.connect(ctx.destination);
      oscillator.onended=()=>{oscillator.disconnect();gain.disconnect()};
      oscillator.start(start);oscillator.stop(start+.13);
    });
  }
  async function configureSound(preview=false){
    const epoch=++soundEpoch;
    if(!preview&&!soundEnabled.checked){write('soundStatus','Off');return}
    try{
      const Audio=window.AudioContext||window.webkitAudioContext;
      if(!Audio)throw Error('Web Audio unavailable');
      if(!audioContext||audioContext.state==='closed')audioContext=new Audio();
      if(audioContext.state!=='running'){write('soundStatus','Preparing sound…');await limit(audioContext.resume());}
      if(epoch!==soundEpoch||el('host').hidden)return;
      if(audioContext.state!=='running')throw Error('Audio not active');
      if(preview)chime(audioContext,1);
      write('soundStatus',soundEnabled.checked?'Ready':'Off — test played');
    }catch{
      if(epoch===soundEpoch)write('soundStatus','Sound unavailable; visual alerts remain active.');
    }
  }
  soundEnabled.onchange=()=>{void configureSound()};
  el('soundTest').onclick=()=>{void configureSound(true)};
  function notifyAlert(tier){
    if(!running||!soundEnabled.checked||!tier||(Date.now()-lastTone<2500&&tier<=lastToneTier))return;
    if(audioContext?.state!=='running'){write('soundStatus','Sound not ready — select Test sound.');return}
    try{chime(audioContext,tier);lastTone=Date.now();lastToneTier=tier}catch{write('soundStatus','Sound unavailable; visual alerts remain active.')}
  }
  function resetSound(){
    soundEpoch++;write('soundStatus',soundEnabled.checked?'On — starts with monitoring':'Off');
    if(audioContext){try{Promise.resolve(audioContext.close()).catch(()=>{})}catch{}audioContext=null;}
  }
  let chatEvidenceEnabled=false;const chatPending=new Map();
  const autoRename=el('autoRename'),autoSpam=el('autoSpam'),saveEvidence=el('saveEvidence');
  // These preferences default on, but remain editable before the pilot.
  // Verified coverage and native host confirmation still gate every move.
  autoRename.checked=true;autoRename.disabled=false;saveEvidence.checked=false;
  function evidenceNotice(){
    write('evidenceNotice',chatEnabled
      ?(chatEvidenceEnabled?'Saving flagged public chat in the incident log. Stop pilot to change.':'Flagged chat text is not being saved.')
      :(saveEvidence.checked?'Saves flagged public chat only. Notify participants and obtain consent before starting; opt out in Settings.':'Flagged chat text will not be saved.'));
  }
  saveEvidence.onchange=evidenceNotice;
  const autoActive=()=>canOperate()&&autoRename.checked&&privatePilotConnected&&chatEnabled;
  const spamActive=()=>canOperate()&&autoSpam.checked&&privatePilotConnected&&chatEnabled;
  const automaticActive=item=>item.automatic==='spam'?spamActive():autoActive();
  const isAttendee=p=>/^(attendee|participant)$/i.test(p?.role||'')&&typeof p.participantUUID==='string'&&p.participantUUID.length>0&&typeof p.screenName==='string'&&p.screenName.trim().length>0;
  function candidates(rows,host){
    if(!Array.isArray(rows))return [];
    return rows.filter(p=>isAttendee(p)&&containmentKey(p.participantUUID)!==containmentKey(host)&&rows.filter(q=>containmentKey(q.participantUUID)===containmentKey(p.participantUUID)).length===1);
  }
  function freshAlert(item){
    return running&&!item.done&&!item.contained&&queue.list().includes(item)&&Date.now()-item.created<120000&&
      (item.chatEpoch==null||(chatEnabled&&item.chatEpoch===chatEpoch));
  }
  // A host-confirmed live manual selection is independent of the stream's
  // short identity lease. It is still limited to the current monitored room.
  const manualFresh=item=>running&&canOperate()&&(item.source==='chat'||item.targets?.length)&&!item.done&&!item.contained&&queue.list().includes(item);
  const containmentKey=uuid=>participantUuid(uuid)?uuid.toLowerCase():uuid;
  function setJobStatus(job,message,contained=false,outcome='checking'){
    job.status=message;job.contained=contained;
    updateAttempt(job,contained?'confirmed':outcome,message);
    for(const item of job.items){
      item.containmentStatus=(item===job.item?'':'Same participant: ')+message;
      if(contained)item.contained=true;
    }
  }
  function pruneContainment(){
    let changed=false;
    containmentJobs=containmentJobs.filter(job=>{
      if(job.active())return true;
      job.state='finished';
      setJobStatus(job,'Queued containment canceled: alert, settings, coverage or meeting no longer current. No move requested.',false,'cancelled');
      changed=true;return false;
    });
    return changed;
  }
  function containmentSummary(){
    const count=containmentJobs.length,active=containmentActiveJob;
    el('containmentProgress').hidden=!count&&!active&&!containmentPaused;
    const waiting=active?(active.state==='awaiting'?'Awaiting Zoom confirmation':'Checking containment'):'';
    write('containmentProgress',[waiting,count?count+' queued':null,containmentPaused?'Queue paused — check '+(pausedJob?.historyRecord?.participant||'the previous attendee')+' in Zoom’s waiting room. We will retry verification automatically.':null].filter(Boolean).join(' · '));
    el('resumeContainment').hidden=!containmentPaused;
    el('resumeContainment').disabled=!!active;
  }
  function containTarget(item,target,manual){
    const token=generation,expectedHost=containmentHost,mode=el('mode').value;
    const key=containmentKey(target.participantUUID),revision=incarnation(key);
    const active=()=>token===generation&&canOperate()&&incarnation(key)===revision&&(manual?manualFresh(item):freshAlert(item)&&(!item.automatic||automaticActive(item)))&&(!item.automatic||manual||el('mode').value===mode)&&(!item.identityInvalidated||manual);
    if(!active()||!key){item.containmentStatus='No change made: this alert is no longer active.';renderQueue();return;}
    // A new incident from either detector attaches to the same verified
    // participant request, not to the display name. Explicit manual retry
    // remains possible after a settled failure, never while a dialog is open.
    const prior=(containmentActiveJob?.key===key&&containmentActiveJob.token===token&&containmentActiveJob.revision===revision?containmentActiveJob:null)||containmentClaims.get(key);
    if(prior&&prior.state!=='finished'&&prior.revision===revision){
      if(!prior.items.has(item)){prior.items.add(item);item.containmentStatus='Same participant: '+prior.status;if(prior.contained)item.contained=true;}
      renderQueue();return;
    }
    // A settled outcome is historical; never copy it to a new alert.
    if(prior?.contained&&!manual&&Number.isSafeInteger(item.alertAt)&&item.alertAt<=prior.submittedAt){item.containmentStatus='Earlier move was confirmed; this alert predates that request. Review in Zoom.';renderQueue();return;}
    if(containmentJobs.length>=maxQueuedContainments){
      const rejected={item,items:new Set([item]),key,token,manual,state:'finished',contained:false,status:''};
      recordAttempt(rejected);
      if(!manual)containmentClaims.set(key,rejected);
      setJobStatus(rejected,'Containment queue is full; review in Zoom and use native emergency suspension if needed.',false,'failed');renderQueue();return;
    }
    if(manual)for(const [id,pending] of chatPending)if(pending===item)chatPending.delete(id);
    const job={item,items:new Set([item]),target,manual,token,expectedHost,key,revision,previousMove:prior?.contained===true,active,state:'queued',status:'',contained:false};
    containmentClaims.set(key,job);
    containmentJobs.push(job);recordAttempt(job);
    setJobStatus(job,'Queued for waiting-room containment.',false,'queued');
    renderQueue();void drainContainment();
  }
  async function drainContainment(){
    if(containmentActiveJob||containmentPaused)return;
    pruneContainment();
    const job=containmentJobs.shift();if(!job){renderQueue();return;}
    containmentActiveJob=job;containmentBusy=true;job.state='checking';
    try{await executeContainment(job);}
    finally{
      if(job.lock&&!containmentPaused)await unlockJob(job);
      job.state='finished';containmentBusy=false;containmentActiveJob=null;
      if(job.retry){job.retry=false;job.state='queued';containmentJobs.unshift(job);renderQueue();setTimeout(()=>void drainContainment(),1500);return;}
      renderQueue();if(!containmentPaused&&containmentJobs.length)void drainContainment();
    }
  }
  async function executeContainment(job){
    const {item,target,manual,token,expectedHost,active}=job;
    const roleOK=r=>allowed(r)&&canOperate();
    const setStatus=(message,contained=false,outcome='checking')=>{setJobStatus(job,message,contained,outcome);renderQueue()};
    if(!active()){setStatus('Queued containment canceled: alert or meeting no longer current.',false,'cancelled');return;}
    const missing=['getUserContext','getMeetingParticipants','putParticipantToWaitingRoom','getWaitingRoomParticipants'].filter(name=>!available(name));
    if(!expectedHost||missing.length){setStatus('Containment unavailable: '+(missing.length?'Zoom APIs unavailable: '+missing.join(', '):'host identity missing')+'.',false,'failed');return;}
    setStatus('Checking live attendee identity…');
    let stage='host verification',accepted=false;
    try{
      const user=await limit(sdk.getUserContext());
      if(!active()||!roleOK(user.role)||user.participantUUID!==expectedHost)throw Error('Host or session changed');
      stage='attendee verification';
      const {participants}=await limit(sdk.getMeetingParticipants());
      if(!active())throw Error('Alert expired');
      const live=!manual&&item.automatic==='spam'?chatTarget(participants,user.participantUUID,item.targetUUID):candidates(participants,user.participantUUID).find(p=>p.participantUUID===target.participantUUID);
      if(!live){setStatus('No change made: sender UUID did not match exactly one live ordinary attendee.',false,'failed');return;}
      if(manual&&(live.screenName!==target.screenName||participants.filter(p=>p.screenName===live.screenName).length!==1))throw Error('Sender name changed or is ambiguous; review again');
      if(job.previousMove){
        const waiting=await limit(sdk.getWaitingRoomParticipants());
        if(!active()||!Array.isArray(waiting.participants))throw Error('Current waiting-room state unavailable');
        if(waiting.participants.some(p=>containmentKey(p.participantUUID)===job.key)){setStatus('Previous move confirmed; attendee currently appears in Zoom’s waiting room. No additional move requested.',false,'cancelled');return;}
      }
      const now=await limit(sdk.getUserContext());
      if(!active()||!roleOK(now.role)||now.participantUUID!==expectedHost)throw Error('Host or session changed');
      {
        stage='Security Lead authorization';
        const operation=newChatSession(),standalone=!chatEnabled,session=chatSession||newChatSession();
        await roomRequest(standalone?'standalone-lock':'lock',session,{'x-shield-operation':operation,...(!standalone&&item.automatic==='spam'&&/^[a-f0-9]{32}$/.test(item.receiverAlertId)?{'x-shield-alert':item.receiverAlertId}:{})});
        job.lock={session,operation,standalone};
        // Recheck native role AFTER the server reserves the single action lane.
        const liveUser=await limit(sdk.getUserContext());
        if(!active()||!roleOK(liveUser.role)||liveUser.participantUUID!==expectedHost)throw Error('Monitor or Zoom role changed');
        const latest=await limit(sdk.getMeetingParticipants());const waiting=await limit(sdk.getWaitingRoomParticipants());
        if(!active()||!candidates(latest.participants,liveUser.participantUUID).some(p=>containmentKey(p.participantUUID)===job.key)||!Array.isArray(waiting.participants)||waiting.participants.some(p=>containmentKey(p.participantUUID)===job.key)){setStatus('No additional request: attendee is no longer eligible or is already in the waiting room.',false,'cancelled');return;}
      }
      stage='waiting-room move';job.state='awaiting';job.submittedAt=Date.now();
      if(job.historyRecord)job.historyRecord.participant=live.screenName;
      setStatus('Awaiting Zoom confirmation for '+live.screenName+'…',false,'awaiting');
      // Native confirmation may remain open beyond our ordinary SDK timeout.
      // Never release the lane before this native request actually settles.
      dashboard?.hold(live.participantUUID);
      await sdk.putParticipantToWaitingRoom({participantUUID:live.participantUUID});
      accepted=true;job.state='checking';
      if(token!==generation||!running){setStatus('Move requested; monitoring changed. Verify in Zoom.',false,'unverified');return;}
      stage='waiting-room verification';
      const waiting=await limit(sdk.getWaitingRoomParticipants());
      if(token!==generation||!running){setStatus('Move requested; monitoring changed. Verify in Zoom.',false,'unverified');return;}
      const verified=Array.isArray(waiting.participants)&&waiting.participants.some(p=>containmentKey(p.participantUUID)===containmentKey(live.participantUUID));
      if(!verified){containmentPaused=true;pausedJob=job;}
      setStatus((verified?'Contained: '+live.screenName+' was confirmed in the waiting room.':'Move requested for '+live.screenName+'; waiting-room membership not yet confirmed. Verify in Zoom before resuming the queue.')+(manual||job.items.size>1||item.automatic==='spam'?' Existing messages were not deleted.':''),verified,verified?'confirmed':'unverified');
    }catch(error){
      if(stage==='Security Lead authorization'&&error?.status===423&&active()&&Date.now()-item.created<15000){
        job.retry=true;setStatus('Another monitor is processing a request. Waiting for the shared action lane.',false,'queued');return;
      }
      if(stage==='Security Lead authorization'&&error?.status===409){setStatus('Another monitor already reserved this alert. Check shared status before acting.',false,'cancelled');return;}
      const code=String(error?.code??'');
      const detail=/^\d{5}$/.test(code)?' Zoom error '+code+'.':'';
      const hint={10237:' Participant is already in the waiting room.',10239:' Hosts and co-hosts cannot be moved.',10240:' Waiting room is not supported for this meeting.'}[code]||'';
      if((accepted||(stage==='waiting-room move'&&!code))&&token===generation){containmentPaused=true;pausedJob=job;}
      setStatus((accepted?'Move accepted but not independently confirmed.':stage==='waiting-room move'?'Waiting-room move not confirmed.':'No change made: '+stage+' failed.')+detail+hint+' Verify in Zoom before retrying.',false,accepted||(stage==='waiting-room move'&&!code)?'unverified':'failed');
    }
  }
  async function unlockJob(job){
    if(!job?.lock)return;
    try{await roomRequest(job.lock.standalone?'standalone-unlock':'unlock',job.lock.session,{'x-shield-operation':job.lock.operation,...(!job.lock.standalone?{'x-shield-result':job.contained?'confirmed':job.submittedAt?'uncertain':'failed'}:{})});job.lock=null;}catch{leadAuthorized=false;write('leadStatus','Action lane not released — check Zoom and reconnect before continuing.');}
  }
  async function verifyPaused(){
    const job=pausedJob;
    if(!containmentPaused||!job||containmentActiveJob||verificationBusy||job.token!==generation||!running||!available('getWaitingRoomParticipants'))return;
    verificationBusy=true;
    try{
      const user=await limit(sdk.getUserContext());
      if(!allowed(user.role)||user.participantUUID!==job.expectedHost)return;
      const waiting=await limit(sdk.getWaitingRoomParticipants());
      if(!running||pausedJob!==job||job.token!==generation||!Array.isArray(waiting.participants))return;
      if(waiting.participants.some(p=>containmentKey(p.participantUUID)===job.key)){
        setJobStatus(job,'Contained: '+job.historyRecord.participant+' was confirmed in the waiting room on recheck.',true,'confirmed');
        await unlockJob(job);containmentPaused=false;pausedJob=null;renderQueue();void drainContainment();
      }
    }catch{}finally{verificationBusy=false;}
  }
  el('resumeContainment').onclick=async()=>{
    if(containmentActiveJob||!containmentPaused)return;
    // The host explicitly certifies that the previous native prompt has closed.
    // A manual resume does not convert an uncertain outcome into a confirmed move.
    await unlockJob(pausedJob);containmentPaused=false;pausedJob=null;renderQueue();void drainContainment();
  };
  function automaticRename(report){
    if(!autoActive())return;
    const [,threshold]=limits[el('mode').value]||limits.normal;
    for(const p of report.people){
      if(!autoActive()||!p.id.startsWith('u:')||p.renameCount<threshold||containmentClaims.has(containmentKey(p.id.slice(2))))continue;
      const live=candidates(containmentRoster,containmentHost).find(q=>q.participantUUID===p.id.slice(2));if(!live)continue;
      const item=queue.addRename('Automatic containment / '+p.label+' / '+p.renameCount+' renames in 30s',new Date().toLocaleTimeString(),live.participantUUID,chatEpoch);
      containTarget(item,live,false);
    }
  }
  function automaticChat(item){
   if(!spamActive()||item.chatEpoch!==chatEpoch||!freshAlert(item)||!Number.isSafeInteger(item.alertAt)||Date.now()-item.alertAt>15000||item.alertAt>Date.now()+2000)return;
   if(!item.targetUUID){item.containmentStatus='Automatic containment unavailable: sender identity not verified. Select the sender manually.';renderQueue();return;}
   item.automatic='spam';
   containTarget(item,{participantUUID:item.targetUUID},false);
  }
  function actionsFor(item,li){
    if(item.containmentStatus){const p=document.createElement('p');p.textContent=item.containmentStatus;p.setAttribute('role','status');li.append(p);}
    if(item.done||item.contained||(!item.targets?.length&&item.chatEpoch==null))return;
    if(!manualFresh(item)){const p=document.createElement('p');p.textContent='Containment unavailable: alert is no longer active.';li.append(p);return;}
    const list=candidates(containmentRoster,containmentHost);
    if(item.targets?.length){
      for(const target of item.targets){
        const live=list.find(p=>p.participantUUID===target.uuid);if(!live)continue;
        const btn=document.createElement('button');btn.textContent='Contain '+live.screenName;btn.disabled=containmentBusy||containmentPaused||!canOperate();
        btn.title='Move '+live.screenName+' to the waiting room';btn.onclick=()=>containTarget(item,live,true);li.append(btn);
      }
      return;
    }
    const note=document.createElement('p');note.textContent='Confirm the sender in Zoom chat, then select them below.';li.append(note);
    const sel=document.createElement('select');sel.setAttribute('aria-label','Confirmed sender in Zoom chat');
    sel.add(new Option('Select confirmed sender…',''));
    const selectable=list.filter(p=>containmentRoster.filter(q=>q.screenName===p.screenName).length===1);
    for(const p of selectable)sel.add(new Option(p.screenName,p.participantUUID));
    // Do not silently reset the host's selection on an identity/poll update.
    const retained=selectable.find(p=>item.manualSelection?.uuid===p.participantUUID&&item.manualSelection?.name===p.screenName);
    sel.value=retained?.participantUUID||'';
    const btn=document.createElement('button');btn.textContent='Contain participant';btn.disabled=containmentBusy||containmentPaused||!canOperate()||!sel.value;
    sel.disabled=containmentBusy||containmentPaused;sel.onchange=()=>{const p=selectable.find(q=>q.participantUUID===sel.value);item.manualSelection=p?{uuid:p.participantUUID,name:p.screenName}:null;btn.disabled=containmentBusy||containmentPaused||!canOperate()||!p};
    btn.onclick=()=>{const p=selectable.find(q=>q.participantUUID===sel.value);if(p)void containTarget(item,p,true)};
    li.append(sel,btn);
  }
  function renderQueue(){
    pruneContainment();containmentSummary();
    if(running)display(roomReport);
    const items=queue.list(), pending=items.filter(i=>!i.done).length;
    write('alertCount',items.filter(i=>!i.done&&i.source!=='practice').length);historyRender();
    el('review').hidden=!items.length;
    el('jump').hidden=!items.length;
    write('jump','Review alerts ('+pending+')');el('alertActions').hidden=!items.length;
    write('summary','Alert review / '+pending+' pending');
    el('clearDone').hidden=pending===items.length;el('clearAll').hidden=!items.length;renderLog();
    el('inbox').replaceChildren(...items.map(item=>{
      const li=document.createElement('li');
      li.dataset.done=String(item.done);
      li.textContent=levels[item.tier]+' / '+item.stamp+(item.done?' / Reviewed':'');
      const p=document.createElement('p');
      p.textContent=item.message;
      const button=document.createElement('button');
      button.textContent=item.done?'Reopen':'Mark reviewed';
      button.onclick=()=>{item.done=!item.done;item.reviewedAt=item.done?Date.now():undefined;renderQueue()};
      li.append(p); actionsFor(item,li); li.append(button);
      return li;
    }));
  }
  el('jump').onclick=()=>{el('review').open=true;el('summary').focus();el('review').scrollIntoView({block:'start'})};
  let monitorStarted=null,monitorElapsed=0,monitorUsed=false;
  function sessionSummary(){
    const retained=queue.log().filter(i=>i.source!=='practice');
    const byTier=[0,0,0,0];for(const i of retained)if(Number.isInteger(i.tier)&&i.tier>=1&&i.tier<=3)byTier[i.tier]++;
    return {monitoringSeconds:Math.max(0,Math.floor((monitorElapsed+(monitorStarted===null?0:Date.now()-monitorStarted))/1000)),retainedAlerts:retained.length,activeAlerts:queue.list().filter(i=>!i.done&&i.source!=='practice').length,caution:byTier[1],warning:byTier[2],critical:byTier[3],confirmedMoves,dropped:queue.dropped()};
  }
  function renderSummary(){
   const summary=sessionSummary();
   write('meetingSummary','Monitoring: '+Math.floor(summary.monitoringSeconds/60)+'m '+summary.monitoringSeconds%60+'s · '+summary.retainedAlerts+' retained alerts · '+summary.activeAlerts+' active · '+summary.confirmedMoves+' confirmed waiting-room moves.');
   write('summarySeverity','Caution '+summary.caution+' · Warning '+summary.warning+' · Critical '+summary.critical+(summary.dropped?' · '+summary.dropped+' older log entries dropped':''));
  }
  function renderLog(){
   const logs=queue.log();el('incidentLog').hidden=!monitorUsed&&!logs.length&&!containmentHistory.length;renderSummary();
   write('logSummary','Incident log / '+logs.length+' events');
   write('logNotice',(queue.dropped()?queue.dropped()+' older events exceeded the 250-event limit. ':'')+'Log stays in this meeting sidebar. Download or copy before closing. Containment history and opt-in flagged public chat may contain participant information. Zoom recording is separate.');
   el('logList').replaceChildren(...logs.slice(0,20).map(item=>{
     const li=document.createElement('li');li.textContent=item.stamp+' / '+item.message+(item.done?' / Reviewed':'');
     if(item.containmentStatus){const p=document.createElement('p');p.textContent=item.containmentStatus;li.append(p)}
     if(item.evidence){const p=document.createElement('p');p.textContent='Flagged public chat ('+item.evidence.repetitions+' repeats): '+item.evidence.text+(item.evidence.truncated?' [truncated]':'');li.append(p)}
     return li;
   }));
   if(el('logExport').hidden===false)el('logExport').value=logText();
  }
  function logText(){return JSON.stringify({app:'Serenity Shield',build:25,exportedAt:new Date().toISOString(),dropped:queue.dropped(),incidents:queue.log().reverse(),containmentHistory:containmentHistory.slice().reverse(),containmentHistoryDropped:historyDropped,confirmedMoves,summary:sessionSummary()},null,2)}
  el('clearDone').onclick=()=>{queue.clear();renderQueue()};
  el('clearAll').onclick=()=>{coordination.clear(Date.now());queue.archiveAll();renderQueue();el('review').open=false;};
  el('showLog').onclick=()=>{const t=el('logExport');t.hidden=!t.hidden;if(!t.hidden){t.value=logText();t.focus();t.select?.()}};
  el('downloadLog').onclick=()=>{
   try{const url=URL.createObjectURL(new Blob([logText()],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download='serenity-shield-incidents-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);write('logNotice','Download requested. If Zoom blocks downloads, use Copy log.');}
   catch{el('logExport').hidden=false;el('logExport').value=logText();write('logNotice','Download unavailable in this client. Select and copy the log.');}
  };


  function rules(){
    const [a,b,c]=limits[el('mode').value]||limits.normal;
    write('rules','In 30 seconds: '+a+' arrivals, '+b+' total renames or '+c+' same-ID return(s). Individual alerts start at '+Math.max(2,b-1)+' renames.');
    write('chatRule',chatLimit(el('mode').value)+' matching public posts in 7 seconds. Changes apply on the next chat check.');
    write('chatTest','Simulate '+chatLimit(el('mode').value)+' repeated posts');
  }
  const coordinationEnabled=el('coordinationEnabled');
  coordinationEnabled.checked=true;
  coordinationEnabled.onchange=()=>{coordination.clear(Date.now());renderQueue()};
  el('mode').onchange=()=>{coordination.clear(Date.now());rules();renderQueue()}; rules();
  function recordCoordination(signal,now){
    if(!coordinationEnabled.checked||!chatTarget(containmentRoster,containmentHost,signal.uuid))return;
    coordination.add(signal,now);
  }
  function evaluateCoordination(now){
    if(!running||!coordinationEnabled.checked)return 0;
    const finding=coordination.evaluate(now);
    if(!finding)return 0;
    queue.addCoordination('Possible coordinated disruption / '+finding.count+' distinct verified attendees within 30 seconds / '+finding.kinds.join(' + ')+'. Review the individual alerts; consider Zoom’s Suspend Participant Activities if necessary.',new Date(now).toLocaleTimeString(),finding.tier);
    renderQueue();notifyAlert(finding.tier);return finding.tier;
  }
  function display(report){
    const {tier:roomTier,flags,people}=report;
    const chatAlerts=queue.list().filter(item=>item.source==='chat'&&!item.done);
    const coordinated=queue.list().filter(item=>item.source==='coordination'&&!item.done);
    const audioAlerts=queue.list().filter(item=>item.source==='audio'&&!item.done);
    const tier=Math.min(3,Math.max(roomTier,chatAlerts.length||audioAlerts.length?1:0,...coordinated.map(i=>i.tier)));
    el('level').dataset.tier=String(tier);
    write('level',['Normal','Caution','Warning','Critical'][tier]);
    const rosterNote=flags.length?flags.join(' / ')+' in 30s.':roomTier?'Repeated participant changes within 30s.':'';
    const chatNote=chatAlerts.length?chatAlerts.length+' public chat '+(chatAlerts.length===1?'alert needs':'alerts need')+' review.':'';
    const coordinationNote=coordinated.length?'Possible coordinated disruption — review attendees and emergency controls.':'';
    const audioNote=audioAlerts.length?audioAlerts.length+' high audio level '+(audioAlerts.length===1?'alert needs':'alerts need')+' review.':'';
    write('alert',[coordinationNote,rosterNote,chatNote,audioNote].filter(Boolean).join(' ')||'No active signals or unreviewed chat alerts.');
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
  seq.last=now;seq.posts=seq.posts.filter(p=>p.t>=now-15000);seq.posts.push({t,fingerprint});seq.posts.sort((a,b)=>a.t-b.t);seq.posts=seq.posts.slice(-12);sequences.set(who,seq);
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


// Installed inside the existing dashboard scope. Use the existing lifecycle and alert review.
let chatEpoch=0,chatTimer,chatSeen=new Set(),chatEnabled=false,chatSession=null,chatSessionRequested=false;
const protectionSelect=el('protectionMode'),contentConsent=el('contentConsent');
let selectedProtection='privacy',sharedProtection=null,sharedClaimPending=false;
protectionSelect.value=selectedProtection;
contentConsent.checked=false;
const protectionProfiles={
 room:{label:'Room Only',description:'Participant activity and host tools. No RTMS, public chat, audio, video or transcripts requested.',notice:'Zoom auto-start must be off. Check the participant’s Active Apps Notifier to verify no Serenity Shield content access.'},
 privacy:{label:'Privacy',description:'Participant activity and optional public ChatGuard. Our receiver requests public chat only, not audio, video or transcripts.',notice:'Starting ChatGuard may show Zoom’s content notice. The notifier can reflect granted scopes, so verify on a participant device.'},
 enhanced:{label:'Enhanced',description:'Participant activity, public ChatGuard and AudioGuard level alerts. Our receiver requests public chat and audio, not video or transcripts.',notice:'Starting content protection requires participant notice and consent. Zoom shows its own content-access disclosure.'}
};
function protectionUI(){
 const effective=sharedProtection||selectedProtection, profile=protectionProfiles[effective],locked=chatEnabled||rtmsOwned||rtmsStarting||rtmsStopping||sharedClaimPending;
 protectionSelect.value=effective;protectionSelect.disabled=locked;
 write('protectionDescription',profile.description);write('protectionNotice',rtmsOwned&&!chatEnabled?'Verify Zoom has stopped the stream before changing protection mode. '+profile.notice:profile.notice);
 write('protectionState',sharedLead?'Shared '+profile.label:rtmsOwned&&!chatEnabled?'Verify Zoom stream stop':chatEnabled?(privatePilotConnected?profile.label+' — chat connected':profile.label+' — content requested'):running?'Room monitoring active':'Room monitoring off');
 el('contentConsentLabel').hidden=effective==='room'||sharedLead||chatEnabled||rtmsOwned;
 contentConsent.disabled=locked||effective==='room';
 saveEvidence.disabled=locked||effective==='room';
 el('chatToggle').disabled=sharedClaimPending||rtmsStarting||rtmsStopping||(!locked&&(effective==='room'||!running||!contentConsent.checked));
 if(!locked)write('chatToggle',effective==='enhanced'?'Start chat + audio protection':effective==='room'?'Content monitoring disabled':'Start public chat protection');
 el('chatTest').disabled=chatEnabled||effective==='room';
 el('audioCard').hidden=!running||effective!=='enhanced';
 if(running&&effective==='room'&&!locked){write('chatState','Off — Room Only');write('chatNote','No public chat stream will be started in Room Only mode.');}
 else if(running&&!locked&&el('chatState').textContent==='Off — Room Only'){write('chatState','Off');write('chatNote','Inform participants before starting content protection.');}
}
protectionSelect.onchange=()=>{
 if(chatEnabled||rtmsOwned||rtmsStarting||rtmsStopping||sharedClaimPending){protectionUI();return;}
 if(!Object.hasOwn(protectionProfiles,protectionSelect.value)){protectionUI();return;}
 selectedProtection=protectionSelect.value;contentConsent.checked=false;
 protectionUI();renderLead();evidenceNotice();
};
contentConsent.onchange=protectionUI;
let audioOptIn=false,audioSeen=new Map();
function audioStatus(state){
 const states={off:'Off',waiting:'Waiting for audio authorization',connecting:'Connecting audio',connected:'Audio connected — waiting for samples',active:'Level monitoring active',unavailable:'Audio unavailable — check Zoom scope or connection',interrupted:'Audio interrupted'};
 write('audioState',audioOptIn?(states[state]||'Audio receiver unavailable'):'Off');
 if(state!=='active'){el('audioDiagnostics').hidden=true;el('audioMeter').value=0;}
}
function showAudio(data){
 if(!audioOptIn)return audioStatus('off');
 audioStatus(data.audioState);
 const m=data.audioMetrics;
 if(data.audioState==='active'&&m&&Number.isInteger(m.peakDb)&&Number.isInteger(m.thresholdDb)){
  el('audioDiagnostics').hidden=false;el('audioMeter').value=m.levelDb===null?0:Math.max(0,96+m.levelDb);
  write('audioLevel',m.levelDb===null?'No recent samples':m.levelDb+' dBFS');
  write('audioMetrics','Peak '+m.peakDb+' dBFS · Threshold '+m.thresholdDb+' dBFS · Above threshold '+(m.aboveMs/1000).toFixed(1)+' / '+(m.requiredMs/1000).toFixed(1)+'s · '+m.samples+' samples');
 }else el('audioDiagnostics').hidden=true;
 if(!Array.isArray(data.audioAlerts))return;
 for(const a of data.audioAlerts){
  if(typeof a?.id!=='string'||! /^[a-f0-9]{32}$/.test(a.id)||!Number.isSafeInteger(a.at)||Date.now()-a.at>15000||a.at>Date.now()+2000||!Number.isSafeInteger(a.duration)||a.duration<1000||a.duration>30000||!Number.isSafeInteger(a.levelDb)||a.levelDb<-96||a.levelDb>0||!['microphone','shared'].includes(a.source))continue;
  let item=audioSeen.get(a.id);
  if(item?.done)continue;
  const verified=data.audioState==='active'&&!data.full&&a.mapping==='verified'&&chatTarget(containmentRoster,containmentHost,a.targetUUID);
  const message='AudioGuard / sustained high '+(a.source==='shared'?'shared audio':'microphone')+' level ('+a.levelDb+' dBFS for '+(a.duration/1000).toFixed(1)+'s). Review in Zoom; loudness is not proof of abuse.';
  const status=verified?'Verified source: '+verified.screenName+'. Mute in Zoom if disruptive.':'Source not verified as an ordinary attendee. Check Zoom before acting.';
  if(!item){
   if(audioSeen.size>=500)continue;
   item=queue.addAudio(message,new Date(a.at).toLocaleTimeString(),{containmentStatus:status});audioSeen.set(a.id,item);renderQueue();notifyAlert(1);
  }else if(item.containmentStatus!==status){item.containmentStatus=status;renderQueue();}
 }
}
const originalHostRole=role=>typeof role==='string'&&role.toLowerCase()==='host';
async function roomRequest(action,session,headers={}){
 if(!session)throw Error('No shared session');
 const {context}=await limit(sdk.getAppContext());if(!context)throw Error('No signed Zoom context');
 const r=await fetch('/api/chatguard',{method:'POST',headers:{'x-zoom-context':context,'x-chatguard-action':action,'x-chatguard-session':session,...headers},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)});
 if(!r.ok)throw Object.assign(Error('Receiver rejected '+action+' ('+r.status+')'),{status:r.status});
 return r.json();
}
function updateLead(data){
 leadAuthorized=data.leader===true;leadState=data.leadState||'host';
 monitorParticipants=Array.isArray(data.monitorParticipants)?data.monitorParticipants.filter(participantUuid):[];
 monitorCount=Number.isSafeInteger(data.monitorCount)?data.monitorCount:1+monitorParticipants.length;
 sharedResults=new Map((data.sharedResults||[]).map(x=>[x.alert,x.result]));
 if(sharedLead){if(typeof data.autoSpam==='boolean')autoSpam.checked=data.autoSpam;if(typeof data.autoRename==='boolean')autoRename.checked=data.autoRename;autoSpam.disabled=true;autoRename.disabled=true;}
 const resultRows=(data.sharedResults||[]).slice().reverse().map(r=>{const li=document.createElement('li');const name=r.participant?containmentRoster.find(p=>containmentKey(p.participantUUID)===containmentKey(r.participant))?.screenName:null;li.textContent=(Number.isSafeInteger(r.at)?new Date(r.at).toLocaleTimeString()+' · ':'')+(name||(r.role==='host'?'Host':'Co-host'))+' · '+(r.result==='confirmed'?'Waiting-room move confirmed':r.result==='failed'?'Request failed — review in Zoom':'Reserved or unverified — check Zoom');return li;});
 el('sharedHistory').replaceChildren(...resultRows);el('sharedHistoryPanel').hidden=!resultRows.length;
 leadOperationPending=data.operationPending===true;
 renderLead();
}
function renderLead(){
 const host=originalHostRole(currentRole);
 el('leadPanel').hidden=!running;
 el('leadHostControls').hidden=!host;
 el('leadJoinControls').hidden=host||sharedLead||selectedProtection==='room';
 el('leadLeave').hidden=!sharedLead;
 el('leadInvite').disabled=!host||!privatePilotConnected||!leadAuthorized||leadOperationPending||containmentBusy||containmentPaused;
 el('leadReclaim').disabled=!host||!chatEnabled||leadState==='host'||leadOperationPending||containmentBusy;
 const names=monitorParticipants.map(uuid=>containmentRoster.find(p=>containmentKey(p.participantUUID)===containmentKey(uuid))?.screenName).filter(Boolean);
 write('leadStatus',sharedLead?(leadAuthorized?'Shared Protection — '+monitorCount+' authorized monitors':'Shared access no longer authorized.'):host?'Shared Protection — '+(chatEnabled?monitorCount+' authorized monitors':'start public chat monitoring'):'Co-host — request a private monitoring code from the host.');
 write('monitorList',names.length?'Authorized co-hosts: '+names.join(', '):'No additional monitors connected.');
 write('leadCode',leadInvite?'Private monitoring code: '+leadInvite:'');
 el('leadCode').hidden=!leadInvite;
 el('drill').disabled=emergencyBusy||!(host||sharedLead&&leadAuthorized);
 const select=el('leadSelect'),prior=select.value;
 const eligible=containmentRoster.filter(p=>allowed(p.role)&&!originalHostRole(p.role)&&participantUuid(p.participantUUID)&&containmentRoster.filter(q=>containmentKey(q.participantUUID)===containmentKey(p.participantUUID)).length===1);
 select.replaceChildren();select.add(new Option('Select a co-host…',''));
 for(const p of eligible)if(!monitorParticipants.some(id=>containmentKey(id)===containmentKey(p.participantUUID)))select.add(new Option(p.screenName,p.participantUUID));
 if(eligible.some(p=>p.participantUUID===prior))select.value=prior;
}
el('leadInvite').onclick=async()=>{
 if(!originalHostRole(currentRole)||!chatEnabled||!leadAuthorized||containmentBusy)return;
 try{
  const {participants}=await limit(sdk.getMeetingParticipants()),user=await limit(sdk.getUserContext()),uuid=el('leadSelect').value;
  if(!originalHostRole(user.role)||!participantUuid(uuid)||participants.filter(p=>p.participantUUID===uuid&&allowed(p.role)&&!originalHostRole(p.role)).length!==1)throw Error('Select a current co-host');
  const code=newChatSession(),data=await roomRequest('invite',chatSession,{'x-shield-code':code,'x-shield-participant':uuid});leadInvite=code;updateLead(data);write('leadInstruction','Send this code ONLY in a private message to the selected co-host. Never post it to Everyone. Expires in two minutes.');
 }catch{write('leadInstruction','Could not create assignment. Check the current co-host and active public chat.');}
};
el('leadReclaim').onclick=async()=>{
 try{
  if(!originalHostRole((await limit(sdk.getUserContext())).role)||containmentBusy)throw Error();
  updateLead(await roomRequest('reclaim',chatSession));write('leadInstruction','Shared access revoked for all co-hosts. The host remains active.');
 }catch{write('leadInstruction','Cannot revoke shared access while a Zoom action is pending. Verify the last request in Zoom; use native emergency controls if necessary.');}
};
el('leadJoin').onclick=async()=>{
 if(!running||chatEnabled||sharedClaimPending||selectedProtection==='room'||originalHostRole(currentRole))return;
 const code=el('leadInput').value.trim().toLowerCase();
 if(!/^[a-f0-9]{32}$/.test(code)){write('leadJoinNote','Enter the private assignment code from the host.');return;}
 const epoch=++chatEpoch;sharedClaimPending=true;protectionUI();
 try{
  const user=await limit(sdk.getUserContext());if(!allowed(user.role)||originalHostRole(user.role)||!participantUuid(user.participantUUID))throw Error();
  const session=newChatSession(),data=await roomRequest('claim',session,{'x-shield-code':code,'x-shield-participant':user.participantUUID});
  if(!running||epoch!==chatEpoch){void roomRequest('leave-lead',session).catch(()=>{});return;}
  sharedLead=true;chatSession=session;chatSessionRequested=true;chatEnabled=true;rtmsAttempted=true;chatEvidenceEnabled=data.evidenceEnabled===true;audioOptIn=data.audioEnabled===true;sharedProtection=audioOptIn?'enhanced':'privacy';
  updateLead(data);el('leadInput').value='';el('chatTest').disabled=true;saveEvidence.disabled=true;el('mode').disabled=true;if(['high','normal','low'].includes(data.mode))el('mode').value=data.mode;rules();
  // Never auto-contain an alert from before the new operator accepted.
  for(const a of data.alerts||[]){const item=chatReport(a);item.containmentStatus='Earlier alert — review only after joining shared monitoring.';chatSeen.add(a.id||a.at+'-'+a.label);}renderQueue();
  write('chatToggle','Leave shared monitoring');write('leadJoinNote','');protectionUI();evidenceNotice();void checkChat(epoch);
 }catch{write('leadJoinNote','Assignment failed or expired. Ask the host for a new code.');}
 finally{sharedClaimPending=false;protectionUI();}
};
el('leadLeave').onclick=()=>{if(!containmentBusy&&!containmentPaused)clearChat();};
function newChatSession(){return Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')}
async function closeRoomSession(session){
 if(!session)return;
 try{const {context}=await limit(sdk.getAppContext());if(!context)return;
  await fetch('/api/chatguard',{method:'POST',headers:{'x-zoom-context':context,'x-chatguard-action':'stop','x-chatguard-session':session},cache:'no-store',redirect:'error',keepalive:true,signal:AbortSignal.timeout(5000)});
 }catch{/* The server lease expires even if the app is closed or offline. */}
}
let rtmsOwned=false,rtmsStarting=false,rtmsStopping=false,rtmsTimer,rtmsAttempted=false,rtmsStartTime=0;
async function stopPilot(){
 clearTimeout(rtmsTimer);
 if(!rtmsOwned||rtmsStarting||rtmsStopping)return;
 rtmsStopping=true;protectionUI();
 try{
  try{await limit(sdk.stopRTMS());}catch{}
  const status=await limit(sdk.getRTMSStatus());
  if(!Array.isArray(status.rtmsStatus)||status.rtmsStatus.some(s=>s.status!=='stopped'))throw Error();
  rtmsOwned=false;write('chatNote','Zoom reports the pilot stopped. Verify the streaming indicator is off.');
 }catch{if(el('chatState').textContent==='Off')write('chatState','Stream stop not confirmed');write('chatNote','Stop RTMS in Zoom or end this private meeting; streaming may continue.');}
 finally{rtmsStopping=false;write('chatToggle',rtmsOwned?'Retry stream stop':'Start public chat protection');protectionUI();}
}
async function startPilot(epoch,hostId){
 if(typeof hostId!=='string'||!hostId)throw Error('Missing host identity');
 if(!['getRTMSStatus','startRTMS','stopRTMS'].every(available))throw Error('Update Zoom or authorize RTMS');
 if(rtmsOwned||rtmsStarting||rtmsStopping)throw Error('Prior stream not cleared');
 const roomUser=await limit(sdk.getUserContext());
 if(epoch!==chatEpoch||!running||!originalHostRole(roomUser.role)||roomUser.participantUUID!==hostId)throw Error('Host or room changed');
 const status=await limit(sdk.getRTMSStatus());
 if(!Array.isArray(status.rtmsStatus)||status.rtmsStatus.some(s=>s.status!=='stopped'))throw Error('Existing stream not cleared');
 const current=await limit(sdk.getUserContext());
 if(epoch!==chatEpoch||!running||!originalHostRole(current.role)||current.participantUUID!==hostId)throw Error('Host or room changed');
 rtmsOwned=true;rtmsStarting=true;protectionUI();write('chatState',audioOptIn?'Requesting chat + audio stream…':'Requesting public chat stream…');
 try{await limit(sdk.startRTMS());}
 finally{rtmsStarting=false;protectionUI();if(epoch!==chatEpoch||!running)void stopPilot();}
 if(epoch===chatEpoch&&running){
   rtmsStartTime=Date.now();
   rtmsTimer=setTimeout(()=>{clearChat();write('chatState','15-minute pilot complete — restart to continue');},900000);
   write('chatNote','Pilot start requested. Test with '+chatLimit(el('mode').value)+' matching public posts within 7 seconds. Stops after 15 minutes or when stopped here.');
 }
}
function clearChat(){
 audioOptIn=false;sharedProtection=null;contentConsent.checked=false;audioSeen.clear();audioStatus('off');
 coordination.dropChat();
 const priorSession=chatSession,requested=chatSessionRequested,wasShared=sharedLead;chatSession=null;chatSessionRequested=false;if(priorSession&&requested){if(wasShared)void roomRequest('leave-lead',priorSession).catch(()=>{});else void closeRoomSession(priorSession);}
 sharedLead=false;leadAuthorized=false;leadState='host';leadParticipant=null;monitorParticipants=[];monitorCount=0;sharedResults.clear();el('sharedHistoryPanel').hidden=true;leadInvite='';leadOperationPending=false;el('mode').disabled=false;renderLead();
 for(const item of chatPending.values())if(!item.done&&!item.contained)item.containmentStatus='Public chat pilot stopped before sender identity could be verified.';
 privatePilotConnected=false;autoRename.disabled=false;autoSpam.disabled=false;saveEvidence.disabled=false;chatEvidenceEnabled=false;containmentClaims.clear();evidenceNotice();
 el('chatState').closest?.('#chat')?.removeAttribute('data-feed');
 el('chatTest').disabled=false;chatEnabled=false;chatEpoch++;clearTimeout(chatTimer);chatSeen.clear();chatPending.clear();
 if(running)renderQueue();
 write('chatState','Off');write('chatToggle',rtmsOwned?'Stop content protection':'Start public chat protection');
 write('chatNote','Content off. Reconfirm participant notice and consent before starting. End the test meeting if Zoom stream stop is not confirmed.');
 protectionUI();evidenceNotice();
 if(rtmsOwned)void stopPilot();
}
function chatReport(a,practice=false){
 const tag=practice?'Practice':'ChatGuard';
 const alternating=a.pattern==='alternating'&&[4,6].includes(a.repetitions),variation=a.pattern==='variation'&&[2,3,4].includes(a.repetitions);
 const repetitions=alternating?a.repetitions:[2,3,4].includes(a.repetitions)?a.repetitions:3;
 const message=tag+' / '+a.label+' / '+repetitions+(alternating?' alternating posts':variation?' similar posts':' matching posts')+' in '+a.span+' ms';
 const extra={alertAt:a.at,repetitions,pattern:alternating?'alternating':variation?'variation':'repeat',source:practice?'practice':'chat'};
 if(!practice)extra.receiverAlertId=typeof a.id==='string'?a.id:a.at+'-'+a.label;
 if(!practice&&participantUuid(a.targetUUID))extra.targetUUID=a.targetUUID.toLowerCase();
 if(!practice&&chatEvidenceEnabled&&a.evidence&&typeof a.evidence.text==='string'&&a.evidence.text.length<=2048&&a.evidence.repetitions===repetitions)extra.evidence={text:a.evidence.text,truncated:a.evidence.truncated===true,repetitions};
 const item=queue.addChat(message,new Date(a.at).toLocaleTimeString(),practice?null:chatEpoch,extra);
 renderQueue();if(!practice)notifyAlert(1);
 write('chatNote',message+'. Review in Zoom before acting.');
 return item;
}
// Recheck every queued chat claim against the current authenticated receiver
// status. A verified-at-admission mapping can age past its original lookup
// deadline while a native confirmation is open; the receiver still reports
// conflict, departure, or interruption ahead of expiry. Never act on a newly
// conflicting/absent record, or a changed UUID. The final move also re-reads
// the exact live attendee UUID and host role.
function validateQueuedChatClaims(alerts){
 const byId=new Map(alerts.map(a=>[typeof a.id==='string'?a.id:a.at+'-'+a.label,a]));
 const jobs=[...containmentJobs,...(containmentActiveJob?.state==='checking'?[containmentActiveJob]:[])];
 let changed=false;
 for(const job of jobs){
  const item=job.item;
  if(job.manual||item.automatic!=='spam'||item.identityInvalidated)continue;
  const a=byId.get(item.receiverAlertId);
  if(a&&(a.mapping==='expired'||(a.mapping==='verified'&&participantUuid(a.targetUUID)&&containmentKey(a.targetUUID)===job.key)))continue;
  item.identityInvalidated=true;changed=true;
 }
 if(changed)renderQueue();
}
function showChatDiagnostics(d){
 if(!d||!Number.isSafeInteger(d.protocol)){write('chatDiag','Receiver identity diagnostics unavailable.');return;}
 const version=d.reportedProtocol?'reported V'+d.reportedProtocol:'not reported';
 write('chatDiag','RTMS V'+d.protocol+' ('+version+') · identity events '+(d.identityEvents||0)+' · chat identity events '+(d.chatIdentityEvents||0)+' · last identity media '+(d.identityMedia??'not reported')+' · UUID mappings '+(d.mappings||0)+' · rejected '+(d.rejected||0)+' · conflicts '+(d.conflicts||0));
}
function numericRosterDiagnostic(rows,senderId){
 if(!Number.isSafeInteger(senderId)||senderId<=0)return 'No temporary sender ID for comparison.';
 const matches=rows.filter(p=>(typeof p?.participantId==='string'||typeof p?.participantId==='number')&&String(p.participantId)===String(senderId));
 if(matches.length!==1)return 'Temporary ID comparison: '+(matches.length?'ambiguous':'no match')+'.';
 const p=matches[0],kind=/^(attendee|participant)$/i.test(p.role||'')?'ordinary attendee':'non-attendee';
 return 'Temporary ID comparison: one '+kind+' match (diagnostic only).';
}
function updateChatMapping(item,a){
 if(!freshAlert(item)||!spamActive())return false;
 if(item.pattern==='alternating'||item.pattern==='variation'){item.containmentStatus=(item.pattern==='alternating'?'Alternating phrases':'Similar message variations')+' detected — review in Zoom; automatic containment not requested.';renderQueue();return false;}
 if(item.repetitions!==chatLimit(el('mode').value)||a.span>7000){item.containmentStatus='Automatic containment skipped: sensitivity changed or an older rule produced this alert. Review manually.';renderQueue();return false;}
 if(Date.now()-item.alertAt>15000||!Number.isSafeInteger(item.alertAt)||item.alertAt>Date.now()+2000){
  item.containmentStatus='Automatic containment skipped: alert identity resolution timed out. Select the sender manually.';renderQueue();return false;
 }
 if(a.mapping==='verified'&&participantUuid(a.targetUUID)){
  item.targetUUID=a.targetUUID.toLowerCase();void automaticChat(item);return false;
 }
 // No auto action for a temporary numeric ID even if an exact SDK match exists.
 const hint=numericRosterDiagnostic(containmentRoster,a.senderId);
 const reason={v1:'Zoom returned RTMS V1, which has no verified sender UUID.',expired:'Identity resolution expired.',conflict:'Zoom reported conflicting or departed sender identity.',interrupted:'Chat stream coverage was interrupted.',unavailable:'Verified sender identity unavailable.'}[a.mapping];
 const message=a.mapping==='pending'?'Waiting briefly for Zoom to provide the sender UUID. '+hint:'Automatic containment unavailable: '+(reason||'sender identity not verified.')+' '+hint+' Select the sender manually.';
 if(item.containmentStatus!==message){item.containmentStatus=message;renderQueue();}
 return a.mapping==='pending';
}
autoSpam.onchange=()=>{if(!autoSpam.checked){
 for(const item of chatPending.values())if(freshAlert(item)){item.containmentStatus='Automatic containment disabled; review manually.'}
 chatPending.clear();renderQueue();
}};
autoRename.onchange=()=>renderQueue();
function feedTone(tone){el('chatState').closest?.('#chat')?.setAttribute('data-feed',tone)}
async function checkChat(epoch){
 let failure='Unable to verify Zoom host role';
 if(epoch!==chatEpoch||!running||!chatEnabled)return;
 try{
  const pilotUser=await limit(sdk.getUserContext());
  if(epoch!==chatEpoch)return;
  if(!allowed(pilotUser.role)||(!sharedLead&&!originalHostRole(pilotUser.role))||(sharedLead&&originalHostRole(pilotUser.role))){clearChat();feedTone('error');write('chatState','Original meeting host required to start chat; co-hosts join Shared Protection with a private code.');return;}
  currentRole=pilotUser.role;
  failure='Zoom app context unavailable';
  const {context}=await limit(sdk.getAppContext());
  if(epoch!==chatEpoch)return;
  if(!context)throw Error();
  failure='Could not reach Serenity Shield';
  const session=chatSession, action=sharedLead?'lead-status':rtmsAttempted?'status':'arm';
  if(!session)throw Error();
  chatSessionRequested=true;
  const r=await fetch('/api/chatguard',{method:'POST',headers:{'x-zoom-context':context,'x-chatguard-action':action,'x-chatguard-session':session,'x-chatguard-evidence':chatEvidenceEnabled?'1':'0','x-chatguard-mode':el('mode').value,'x-audioguard':audioOptIn?'1':'0',...(!sharedLead?{'x-shield-auto-spam':autoSpam.checked?'1':'0','x-shield-auto-rename':autoRename.checked?'1':'0'}:{})},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)});
  if(epoch!==chatEpoch){if(action==='arm'&&r.ok)void closeRoomSession(session);return;}
  if(!r.ok){
   clearChat();feedTone('error');write('chatState',({409:'Another session is active in this meeting',410:'Room authorization ended',429:'Room session limit reached',503:'Receiver not configured',401:'Zoom context unavailable',403:'Host or session not authorized'})[r.status]||'Receiver offline');return;
  }
  failure='Unexpected receiver response';
  const data=await r.json();
  if(epoch!==chatEpoch)return;
  if(!Array.isArray(data.alerts)||typeof data.state!=='string'||typeof data.leader!=='boolean')throw Error();
  if(!sharedLead&&typeof data.audioEnabled==='boolean'&&data.audioEnabled!==audioOptIn){failure='Receiver protection mode mismatch';throw Error();}
  updateLead(data);
  if(sharedLead&&['high','normal','low'].includes(data.mode)){el('mode').value=data.mode;rules();}
  if(sharedLead&&!leadAuthorized)throw Error('Assignment ended');
  if(!rtmsAttempted){
   rtmsAttempted=true;
   if(data.state!=='Room authorized / waiting for stream'||data.full)throw Error();
   failure='Could not start RTMS / check Zoom';
   await startPilot(epoch,pilotUser.participantUUID);
   if(epoch!==chatEpoch)return;
  }
  if(rtmsStartTime&&Date.now()-rtmsStartTime>=20000&&data.state==='Room authorized / waiting for stream'){
   failure='Zoom stream startup unconfirmed';
   const status=await limit(sdk.getRTMSStatus());if(epoch!==chatEpoch)return;
   if(Array.isArray(status.rtmsStatus)){
    failure=status.rtmsStatus.some(s=>s.status==='started'||s.status==='connecting'||s.status==='paused')?'Zoom stream not reaching receiver':'Zoom did not activate public chat';
   }
   throw Error();
  }
  if(['Disconnected / restart stream','Zoom rejected handshake','Stopped / cleared'].some(v=>data.state.startsWith(v))){failure=data.state;throw Error();}
  privatePilotConnected=!data.full&&data.state==='Public chat connected';protectionUI();
  if(!privatePilotConnected)coordination.dropChat();
  // Correlation is independent of the auto-containment checkbox and uses only
  // authenticated, verified sender UUIDs from the current complete chat feed.
  // Read before individual waiting-room requests can change the roster.
  const observedAt=Date.now();
  if(privatePilotConnected)for(const a of data.alerts){
    if(!a.pattern&&a.mapping==='verified'&&a.repetitions===chatLimit(el('mode').value)&&Number.isFinite(a.span)&&a.span>=0&&a.span<=7000&&Number.isSafeInteger(a.at)&&observedAt-a.at<=15000){
      recordCoordination({uuid:a.targetUUID,kind:'chat',at:a.at,id:a.id},observedAt);
    }
  }
  if(pruneContainment())renderQueue();
  feedTone(privatePilotConnected?'live':'waiting');
  write('chatState',data.full?'Partial coverage':data.state+' / '+data.count+' posts');
  showChatDiagnostics(data.diagnostics);
  validateQueuedChatClaims(data.alerts);
  showAudio(data);
  const current=new Set(chatSeen), present=new Set();
  for(const a of data.alerts.slice().reverse()){
   const id=typeof a.id==='string'?a.id:a.at+'-'+a.label;current.add(id);present.add(id);
   if(!chatSeen.has(id)){
    const item=chatReport(a);
    if(sharedResults.has(id)){item.containmentStatus='Shared monitor: '+(sharedResults.get(id)==='confirmed'?'waiting-room move confirmed earlier.': 'request reserved or attempted; verify in Zoom.');if(sharedResults.get(id)==='confirmed')item.contained=true;renderQueue();}
    else if(spamActive()){if(updateChatMapping(item,a))chatPending.set(id,item);}
    else {item.containmentStatus=!canOperate()?'Viewing alert — join Shared Protection to request containment.':!autoSpam.checked?'Automatic containment disabled; select the sender manually.':data.full?'Automatic containment paused: chat stream coverage is incomplete. Review manually.':'Automatic containment unavailable: chat stream is not connected. Review manually.';renderQueue();}
   }else if(chatPending.has(id)){
    const item=chatPending.get(id);
    if(!spamActive()||!freshAlert(item)||!updateChatMapping(item,a))chatPending.delete(id);
   }
  }
  for(const [id,item] of chatPending)if(!present.has(id)||!spamActive()||!freshAlert(item)){
   if(freshAlert(item)){item.containmentStatus='Automatic containment not attempted: alert or coverage no longer current.';renderQueue()}
   chatPending.delete(id);
  }
  for(const item of queue.list()){
   const result=sharedResults.get(item.receiverAlertId);
   if(result==='confirmed'&&!item.contained&&!containmentActiveJob?.items.has(item)){item.containmentStatus='Shared monitor confirmed an earlier waiting-room move. Verify current presence in Zoom.';item.contained=true;chatPending.delete(item.receiverAlertId);renderQueue();}
  }
  chatSeen=current;
  evaluateCoordination(observedAt);
  chatTimer=setTimeout(()=>checkChat(epoch),1500);
 }catch{if(epoch===chatEpoch){clearChat();feedTone('error');write('chatState',failure);}}
}
el('chatToggle').onclick=()=>{
 if(rtmsStarting||rtmsStopping||sharedClaimPending)return;
 if(!running||chatEnabled||rtmsOwned){if(leadOperationPending||sharedLead&&(containmentBusy||containmentPaused)){write('leadInstruction','Complete or verify the current Zoom request before leaving monitoring.');return;}return clearChat();}
 if(selectedProtection==='room'||!contentConsent.checked)return;
 rtmsAttempted=false;rtmsStartTime=0;chatEvidenceEnabled=saveEvidence.checked;audioOptIn=selectedProtection==='enhanced';audioStatus('waiting');
 try{chatSession=newChatSession()}catch{chatEvidenceEnabled=false;audioOptIn=false;audioStatus('off');protectionUI();evidenceNotice();write('chatState','Secure session unavailable');return;}
 write('chatDiag','Identity diagnostics will appear after connecting.');el('chatTest').disabled=true;chatEnabled=true;write('chatState','Authorizing this meeting…');write('chatToggle','Stop content protection for everyone');protectionUI();evidenceNotice();checkChat(++chatEpoch);
};
el('chatTest').onclick=()=>{
 if(!running||chatEnabled||rtmsOwned||selectedProtection==='room')return;
 const t=Date.now();
 const d=detector(x=>x,a=>chatReport(a,true),el('mode').value);
 for(let i=0;i<chatLimit(el('mode').value);i++)d.accept({msg_type:18,content:{timestamp:t-(chatLimit(el('mode').value)-1)*450+450*i,operation_type:1,chat_session:{type:1},sender:{user_id:1},message_id:'test'+i,data:'practice'}},t);
 feedTone('practice');write('chatState','Practice only / feed off');
};

function reset(title,note,host=false) {
    dashboard?.reset();
    if(monitorStarted!==null){monitorElapsed+=Math.max(0,Date.now()-monitorStarted);monitorStarted=null;}
    if(!host){monitorElapsed=0;monitorUsed=false;}
    running=false;generation++;pruneContainment();containmentClaims.clear();occupancyEpoch.clear();pausedJob=null;containmentPaused=false;
    clearChat();
    containmentRoster=[]; containmentHost='';
    if(host){
      queue.resetActive();
      // An in-flight native confirmation cannot be canceled by our app.
      // Keep its outcome uncertain after monitoring stops until it settles.
      if(containmentActiveJob?.historyRecord)updateAttempt(containmentActiveJob,'unverified','Monitoring stopped during the request. Verify in Zoom.');
    }else{
      queue=reviewQueue();containmentHistory=[];historyDropped=0;confirmedMoves=0;historySession++;resetSound();
      el('historyList').replaceChildren();el('containmentHistory').open=false;
      el('logExport').value='';el('logExport').hidden=true;
    }
    renderQueue(); el("review").open=false; scan=tracker(); coordination=coordinationTracker(); roomReport={tier:0,flags:[],people:[]}; write("signals",""); write("level",""); clearTimeout(timer); running=false; previous=null; log=[]; events=[];
    totals={joins:0,leaves:0,names:0};
    el('panel').hidden=true; el('roomCard').hidden=true; el('chat').hidden=true;el('audioCard').hidden=true; el('host').hidden=!host;
    el('settingsToggle').hidden=!host;closeHeaderPanel(headerPanels[0]);
    write('state',title); write('note',note); write('alert',''); write('count','-');write('liveCount','–');
    keys.forEach(k=>write(k,0)); write('feed','No activity recorded.');
    write('result','Ready — no meeting controls changed.'); el('drill').disabled=!host||emergencyBusy;
    write('action',host?'Start monitoring':'Check again');
    el('action').disabled=false;
    el('action').onclick=host?start:()=>location.reload();protectionUI();
  }
  const ready=()=>reset('Dashboard ready','Monitoring is off. Start to compare the participant list every 3 seconds.',true);
  function start() {
    running=true;monitorUsed=true;monitorStarted=Date.now();renderLog();lastTone=-Infinity;lastToneTier=0; write('state','Checking host access...'); write('note','Reading the initial count.');
    write('action','Stop monitoring'); el('action').onclick=()=>{if(leadOperationPending||sharedLead&&(containmentBusy||containmentPaused)){write('leadInstruction','Complete or verify the current Zoom request before stopping monitoring.');return;}ready();};
    // Initialize Web Audio in the real Start Monitoring click, not an async
    // Zoom or receiver callback. No startup chime; only real alerts or a preview.
    protectionUI();void configureSound();sample(++generation);
  }
  async function sample(token) {
    try {
      const user=await limit(sdk.getUserContext());
      if(token!==generation)return;
      if(!allowed(user.role)) return reset('Host or co-host only','Monitoring is off. Only hosts and co-hosts can start it.');
      if(running) {
        currentRole=user.role;
        const {participants}=await limit(sdk.getMeetingParticipants());
        if(token!==generation)return;
        observePresence(participants);containmentRoster=participants; containmentHost=user.participantUUID;void verifyPaused();renderLead();
        if(originalHostRole(user.role)&&chatEnabled&&!leadOperationPending){
          for(const uuid of monitorParticipants)if(!participants.some(p=>containmentKey(p.participantUUID)===containmentKey(uuid)&&allowed(p.role)&&!originalHostRole(p.role)))void roomRequest('reclaim',chatSession,{'x-shield-participant':uuid}).then(updateLead).catch(()=>{});
        }
        const {next,...delta}=compare(previous,participants);
        const report=scan(previous,next,Date.now(),el("mode").value); previous=next;
        const now=Date.now();
        log=recent(log,now,delta);
        const stamp=new Date(now).toLocaleTimeString();
        const labels={joins:'joins',leaves:'leaves',names:'renames'};
        const changes=keys.filter(k=>delta[k]).map(k=>delta[k]+' '+(delta[k]===1?{joins:'join',leaves:'leave',names:'rename'}[k]:labels[k]));
        if(report.back)changes.push(report.back+" returned");
        if(changes.length)events=[stamp+' - '+changes.join(', '),...events].slice(0,5);
        if(events.length)el('feed').replaceChildren(...events.map(t=>{const li=document.createElement('li');li.textContent=t;return li}));
        keys.forEach(k=>write(k,totals[k]+=delta[k]));
        write('count',next.size);write('liveCount',next.size); el('panel').hidden=false; el('roomCard').hidden=false; el('chat').hidden=false;protectionUI();
        dashboard?.observe(user,participants,report,next,now);
        roomReport=report;
        for(const signal of report.disruptions)recordCoordination(signal,now);
        const newRosterAlert=queue.update(report,stamp);
        const coordinatedTier=evaluateCoordination(now);
        if(!coordinatedTier){display(roomReport);if(newRosterAlert){renderQueue();notifyAlert(report.tier);}}
        void automaticRename(report);
        write('state','Monitoring this room'); write('note','Updated '+stamp+' - Totals since start');renderSummary();
      }
      timer=setTimeout(()=>sample(token),3000);
    } catch {if(token===generation)reset('Monitoring stopped','Could not verify the host or participant list. Check Zoom permissions and retry.')}
  }
  const lockdown=el('drill'), result=el('result');
  let emergencyBusy=false;
  lockdown.onclick=async()=>{
   if(emergencyBusy||el('host').hidden||!(originalHostRole(currentRole)||sharedLead&&leadAuthorized))return;
   const token=generation,active=()=>token===generation&&!el('host').hidden&&(originalHostRole(currentRole)||sharedLead&&leadAuthorized);
   dashboard?.pause('Lockdown · review the waiting room in Zoom.');
   emergencyBusy=true;lockdown.disabled=true;el('emergencyHelp').open=true;write('result','Applying available host controls…');
   try{await emergencyLockdown({sdk,available,active,limit,report:message=>{if(active())write('result',message)}})}
   finally{emergencyBusy=false;lockdown.disabled=el('host').hidden;if(active())result.textContent+=' · Verify in Zoom. No one was removed.'}
  };
  window.addEventListener('pagehide',()=>{
    dashboard?.reset();
    if(chatEnabled&&!sharedLead&&monitorParticipants.length){running=false;generation++;chatEpoch++;clearTimeout(chatTimer);clearTimeout(timer);clearTimeout(rtmsTimer);return;}
    reset('Monitoring off','Reopen to reconnect.');
  });
  (async()=>{
    try {
      const config=await limit(sdk.config({version:'0.16',capabilities:['getRunningContext','getUserContext','getMeetingParticipants','getAppContext','getSupportedJsApis','toggleParticipantMediaAudio','toggleParticipantMediaVideo','getWaitingRoomState','setWaitingRoomState','putParticipantToWaitingRoom','getWaitingRoomParticipants','admitParticipantFromWaitingRoom','onParticipantChange','startRTMS','stopRTMS','getRTMSStatus']}));
      unsupported=new Set(config.unsupportedApis||[]);
      if(config.runningContext!=='inMeeting')return reset('Outside a meeting','Open Serenity Shield in a Zoom meeting.');
      if(!allowed((await limit(sdk.getUserContext())).role))return reset('Host or co-host only','The dashboard is available to hosts and co-hosts.');
      // Events cover quick leave/readmission between three-second roster polls.
      if(typeof sdk.onParticipantChange==='function')try{sdk.onParticipantChange(event=>{
        if(!running)return;
        for(const p of event?.participants||[])if(p.status==='join'||p.status==='leave')dashboard?.hold(p.participantUUID);
        for(const p of event?.participants||[])if(p.status==='leave'||p.status==='join')invalidatePresence(p.participantUUID);
        if(pruneContainment())renderQueue();
      });}catch{}
      currentRole=(await limit(sdk.getUserContext())).role;ready();
    } catch {reset('Connection unconfirmed','Open from Apps in Zoom Workplace. If already there, check SDK permissions and retry.')}
  })();
}
