function compare(previous, rows) {
  const next = new Map();
  let joins=0, leaves=0, names=0;
  for (const row of rows) {
    const id=row.participantUUID || row.participantId;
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
if(typeof document==='undefined') module.exports={compare,recent};
else {
  const el=id=>document.getElementById(id);
  const write=(id,value)=>el(id).textContent=value;
  const sdk=window.zoomSdk;
  let generation=0, timer, previous, log=[], events=[], totals, running=false;
  const keys=['joins','leaves','names'];
  async function limit(p) {
    let id;
    try {return await Promise.race([p,new Promise((_,reject)=>{id=setTimeout(reject,8000)})])}
    finally {clearTimeout(id)}
  }
  function reset(title,note,host=false) {
    generation++; clearTimeout(timer); running=false; previous=null; log=[]; events=[];
    totals={joins:0,leaves:0,names:0};
    el('panel').hidden=true; el('host').hidden=!host;
    write('state',title); write('note',note); write('alert',''); write('count','–');
    keys.forEach(k=>write(k,0)); write('feed','No activity recorded.');
    write('result','Practice only. Meeting controls stay unchanged.');
    write('action',host?'Start monitoring':'Check again');
    el('action').disabled=false;
    el('action').onclick=host?start:()=>location.reload();
  }
  const ready=()=>reset('Host connected','Monitoring is off. Start to compare this room’s participant list every 3 seconds.',true);
  function start() {
    running=true; write('state','Checking host access…'); write('note','Reading the initial count.');
    write('action','Stop and clear'); el('action').onclick=ready; sample(++generation);
  }
  async function sample(token) {
    try {
      const user=await limit(sdk.getUserContext());
      if(token!==generation)return;
      if(user.role!=='host') return reset('Host only','Monitoring is off. Only the meeting host can start it.');
      if(running) {
        const {participants}=await limit(sdk.getMeetingParticipants());
        if(token!==generation)return;
        const {next,...delta}=compare(previous,participants);
        previous=next;
        const now=Date.now();
        log=recent(log,now,delta);
        const stamp=new Date(now).toLocaleTimeString();
        const labels={joins:'joined',leaves:'left',names:'name changes'};
        const changes=keys.filter(k=>delta[k]).map(k=>delta[k]+' '+labels[k]);
        if(changes.length)events=[stamp+' · '+changes.join(', '),...events].slice(0,5);
        if(events.length)el('feed').replaceChildren(...events.map(t=>{const li=document.createElement('li');li.textContent=t;return li}));
        keys.forEach(k=>write(k,totals[k]+=delta[k]));
        write('count',next.size); el('panel').hidden=false;
        const sum=k=>log.reduce((a,e)=>a+e[k],0);
        const flags=[];
        if(sum('joins')>=5)flags.push('Rapid arrivals');
        if(sum('names')>=3)flags.push('Frequent name changes');
        write('alert',flags.length?flags.join(' · ')+' in 30 seconds. Review activity. No action taken.':'');
        write('state','Monitoring this room'); write('note','Updated '+stamp+' · Totals since start');
      }
      timer=setTimeout(()=>sample(token),3000);
    } catch {if(token===generation)reset('Monitoring stopped','Could not verify the host or participant list. Check Zoom permissions and retry.')}
  }
  el('drill').onclick=()=>write('result','Simulation only · Would lock entry, mute participants and limit sharing to the host. No settings changed.');
  window.addEventListener('pagehide',()=>reset('Monitoring off','Reopen to reconnect.'));
  (async()=>{
    try {
      const config=await limit(sdk.config({version:'0.16',capabilities:['getRunningContext','getUserContext','getMeetingParticipants']}));
      if(config.runningContext!=='inMeeting')return reset('Outside a meeting','Open Serenity Shield in a Zoom meeting.');
      if((await limit(sdk.getUserContext())).role!=='host')return reset('Host only','The dashboard is available to the host.');
      ready();
    } catch {reset('Connection unconfirmed','Open from Apps in Zoom Workplace. If already there, check SDK permissions and retry.')}
  })();
}
