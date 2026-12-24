'use strict';
// DoorGuard adapts Safety Helper's waiting queue (engine.py, 53d46a3).
// Copyright (c) 2026 Safety Helper project contributors. See Safety-Helper-LICENSE.txt.
function doorQueue(){
  const waiting=new Map(), seen=new Set(), held=new Set(), names=new Set();
  const id=p=>p.participantUUID?.toLowerCase();
  const label=p=>p.screenName?.normalize('NFKC').trim().toLowerCase()||'';
  let last=-Infinity;
  function remember(rows){
    for(const p of rows){
      if(id(p))held.add(id(p));
      if(label(p))names.add(label(p));
    }
  }
  function sync(rows,now,armed){
    const keys=new Set(), counts=new Map();
    for(const p of rows){
      if(!id(p)||keys.has(id(p)))throw Error('Ambiguous roster');
      keys.add(id(p));
      counts.set(label(p),(counts.get(label(p))||0)+1);
    }
    for(const key of waiting.keys())if(!keys.has(key))waiting.delete(key);
    for(const p of rows){
      const key=id(p), name=label(p);
      let entry=waiting.get(key);
      if(!entry){
        entry={key,uuid:p.participantUUID,name:p.screenName,at:now};
        if(!armed||seen.has(key))held.add(key);
        seen.add(key);
        waiting.set(key,entry);
      }
      if(!name||names.has(name)||counts.get(name)>1||entry.name!==p.screenName||
         (p.role&&!/^(participant|attendee)$/i.test(p.role)))held.add(key);
      entry.name=p.screenName;
    }
  }
  function candidate(now,gap){
    if(now-last<gap)return;
    return [...waiting.values()].find(e=>!held.has(e.key)&&now-e.at>=10000);
  }
  return {waiting,held,sync,remember,candidate,submitted(e,now){held.add(e.key);last=now}};
}

function cardEditor(el){
  const titles={protectionCard:'Protection mode',leadPanel:'Shared Protection',panel:'Room status',
    roomCard:'Room activity',emergencyCard:'Emergency controls',doorCard:'DoorGuard',chat:'ChatGuard',
    audioCard:'AudioGuard',containmentHistory:'Containment history',incidentLog:'Incident log'};
  const stacks=['primaryStack','controlStack','detailStack'].map(el);
  const defaults=[
    [['panel'],['emergencyCard','doorCard','chat','audioCard'],['roomCard','containmentHistory','incidentLog']],
    [['panel','roomCard'],['emergencyCard','doorCard','chat','audioCard','containmentHistory','incidentLog'],[]],
    [['panel','roomCard'],['emergencyCard','doorCard','chat','audioCard'],['containmentHistory','incidentLog']]
  ];
  let size, order, dragging;
  const memory=new Map();
  const profile=el('layoutProfile');
  try{profile.value=localStorage.getItem('shield.layout.slot')||'1'}catch{}
  const key=()=>'shield.cards.v28.'+profile.value+'.'+size;
  profile.onchange=()=>{
    try{localStorage.setItem('shield.layout.slot',profile.value)}catch{}
    layout(size);el('layoutNote').textContent='Using layout '+profile.value;
  };
  // Pointer events also work in webviews that disable native HTML drag and drop.
  const visible=()=>order.filter(k=>!el(k).hidden);
  let menu, drag;
  function closeMenu(){menu?.remove();menu=null}
  function updateTarget(){
    const hit=document.elementFromPoint(drag.x,drag.y);
    const target=visible().find(k=>k!==drag.key&&el(k).contains(hit));
    if(target===drag.target)return;
    if(drag.target)el(drag.target).classList.remove('dropBefore','dropAfter');
    drag.target=target;
    if(target)el(target).classList.add(order.indexOf(target)<order.indexOf(drag.key)?'dropBefore':'dropAfter');
  }
  function stopDrag(){
    if(!drag)return;
    cancelAnimationFrame(drag.frame);
    el(drag.key).classList.remove('movingCard');
    if(drag.target)el(drag.target).classList.remove('dropBefore','dropAfter');
    drag=null;
  }
  function scrollEdge(){
    if(!drag?.moving)return;
    const dy=drag.y<40?-9:drag.y>window.innerHeight-40?9:0;
    if(dy){window.scrollBy(0,dy);updateTarget()}
    drag.frame=requestAnimationFrame(scrollEdge);
  }
  function installGrip(k){
    const card=el(k),head=card.matches('details')?card.querySelector('summary'):k==='panel'?el('overview'):card;
    const grip=document.createElement('button');
    grip.type='button';grip.className='cardGrip';
    grip.title='Drag to reorder or tap to move';
    grip.setAttribute('aria-label','Reorder '+titles[k]);
    head.prepend(grip);
    let skipClick=false;
    grip.onpointerdown=e=>{
      if(e.button!==0||!e.isPrimary)return;
      skipClick=false;stopDrag();
      drag={key:k,x:e.clientX,y:e.clientY,id:e.pointerId};
      grip.setPointerCapture(e.pointerId);
    };
    grip.onpointermove=e=>{
      if(!drag||drag.id!==e.pointerId)return;
      if(!drag.moving&&Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<5)return;
      drag.x=e.clientX;drag.y=e.clientY;
      if(!drag.moving){
        closeMenu();drag.moving=true;skipClick=true;
        card.classList.add('movingCard');scrollEdge();
      }
      updateTarget();
    };
    grip.onpointercancel=grip.onlostpointercapture=stopDrag;
    grip.onpointerup=e=>{
      if(!drag||drag.id!==e.pointerId)return;
      const target=drag.target;
      stopDrag();
      if(target)move(order.indexOf(k),order.indexOf(target),grip);
    };
    grip.onclick=e=>{
      e.preventDefault();e.stopPropagation();
      if(skipClick&&e.detail){skipClick=false;return}
      const open=menu?.previousSibling===grip;
      closeMenu();if(open)return;
      menu=document.createElement('span');menu.className='moveMenu';
      grip.after(menu);
      for(const d of [-1,1]){
        const b=document.createElement('button');b.type='button';
        b.textContent=d<0?'↑ Earlier':'↓ Later';
        const keys=visible(),dest=keys[keys.indexOf(k)+d];
        b.disabled=!dest;
        b.onclick=ev=>{
          ev.preventDefault();ev.stopPropagation();
          if(dest&&!el(dest).hidden)move(order.indexOf(k),order.indexOf(dest),grip);
        };
        menu.append(b);
      }
    };
  }
  function apply(){
    closeMenu();stopDrag();
    const list=el('cardOrder');
    list.replaceChildren();
    // Keep the default full-width settings until the user moves them.
    const full=order.slice(0,2).every(k=>['protectionCard','leadPanel'].includes(k));
    const slots=defaults[size-1].flatMap((col,i)=>col.map(()=>i));
    if(!full)slots.unshift(0,0);
    order.forEach((k,i)=>{
      if(!el(k).querySelector('.cardGrip'))installGrip(k);
      const pos=i-(full?2:0);
      if(pos<0)el('host').insertBefore(el(k),stacks[0]);
      else stacks[slots[pos]].append(el(k));
      const row=document.createElement('li'),name=document.createElement('span');
      name.textContent=(size===1?'':pos<0?'Top · ':'Col '+(slots[pos]+1)+' · ')+titles[k];
      row.append(name);
      row.draggable=true;
      row.ondragstart=e=>{dragging=i;e.dataTransfer.setData('text/plain',titles[k])};
      row.ondragend=()=>{dragging=null};
      row.ondragover=e=>{if(dragging!=null)e.preventDefault()};
      row.ondrop=e=>{e.preventDefault();if(dragging!=null)move(dragging,i);dragging=null};
      for(const d of [-1,1]){
        const b=document.createElement('button');
        b.textContent=d<0?'↑':'↓';
        b.setAttribute('aria-label','Move '+titles[k]+(d<0?' up':' down'));
        b.disabled=!order[i+d];
        b.onclick=()=>move(i,i+d);
        row.append(b);
      }
      list.append(row);
    });
  }
  function save(){
    memory.set(key(),order);
    try{localStorage.setItem(key(),JSON.stringify(order));el('layoutNote').textContent='Saved on this device.'}
    catch{el('layoutNote').textContent='Storage unavailable. Layout applies until you close the app.'}
  }
  function move(from,to,grip){
    order.splice(to,0,order.splice(from,1)[0]);
    apply();save();
    if(grip){
      grip.focus({preventScroll:true});
      grip.scrollIntoView({block:'nearest'});
      return;
    }
    const buttons=el('cardOrder').children[to].querySelectorAll('button');
    const b=buttons[to<from?0:1];
    (b.disabled?buttons[to<from?1:0]:b).focus();
  }
  function layout(n,reset=false){
    size=n;
    order=['protectionCard','leadPanel',...defaults[n-1].flat()];
    if(!reset)try{
      const stored=memory.get(key())||JSON.parse(localStorage.getItem(key()));
      if(Array.isArray(stored)&&stored.length===order.length&&order.every(k=>stored.includes(k)))order=stored;
    }catch{}
    apply();
  }
  el('layoutReset').onclick=()=>{layout(size,true);save()};
  return layout;
}
function createShieldDashboard({sdk,available,limit,valid,blocked}){
  const el=id=>document.getElementById(id);
  const layout=cardEditor(el);
  const toggle=el('doorToggle'),gap=el('doorGap'),status=el('doorState');
  const set=(id,text)=>{el(id).textContent=text};
  let queue,epoch=0,busy=false,armed=false,baseline=false,owner='',until=0,burst=[],note='',pending=null;
  const hold=uuid=>{if(uuid)queue.held.add(uuid.toLowerCase())};
  function pause(reason){
    epoch++;armed=false;baseline=false;note=reason;
    for(const key of queue.waiting.keys())queue.held.add(key);
    toggle.textContent='Start spaced admissions';
    gap.disabled=false;
    toggle.disabled=true;
    status.textContent=reason;
  }
  function showWaiting(value){
    const count=el('waitingCount'),link=el('waitingLink');
    const text=typeof value==='number'?value+' waiting':value;
    if(count.textContent!==text)count.textContent=text;
    link.className=typeof value==='number'&&value>0?'hasGuests':'';
    set('doorCount',text);
  }
  el('waitingLink').onclick=()=>{
    el('doorDetails').open=true;
    const summary=el('doorDetails').querySelector('summary');
    summary.focus({preventScroll:true});summary.scrollIntoView({block:'center'});
  };
  function reset(){
    queue=doorQueue();owner='';burst=[];until=0;busy=false;
    pause('Checking waiting room…');
    el('doorCard').hidden=true;
    el('who').hidden=true;el('who').open=false;el('showWho').hidden=true;
    el('doorDetails').open=false;
    el('whoList').replaceChildren();el('doorQueue').replaceChildren();
    showWaiting('Checking…');note='';
  }
  reset();
  el('showWho').onclick=()=>{
    el('who').open=true;el('whoLabel').focus();el('doorCard').scrollIntoView({block:'nearest'});
  };
  function arrivals(report,next,now){
    if(report.burstRows.length){
      burst=report.burstRows;until=now+120000;
      if(armed)pause('Rapid arrivals · admissions paused. Review names below.');
    }
    if(now>=until)burst=[];
    el('showWho').hidden=el('who').hidden=!burst.length;
    if(!burst.length)el('who').open=false;
    set('whoLabel','Who arrived? · '+burst.length+' room entries');
    el('whoList').replaceChildren(...burst.map(({id,name,time,kind})=>{
      const li=document.createElement('li');
      li.textContent=(name||'Name unavailable')+' · '+new Date(time).toLocaleTimeString()+
        (kind==='return'?' · returned':'')+(next.has(id)?' · in room':' · left');
      return li;
    }));
  }
  function render(canArm){
    showWaiting(queue.waiting.size);
    toggle.disabled=!armed&&(!canArm||!!pending||blocked());
    const text=armed?'Spaced admissions on · '+gap.value+'s gap.':note||(canArm?'Manual entry in Zoom. Only new arrivals can be automated.':'Manual entry only · host access and a clear room required.');
    if(status.textContent!==text)status.textContent=text;
    el('doorQueue').replaceChildren(...Array.from(queue.waiting.values(),entry=>{
      const li=document.createElement('li');
      li.textContent=(entry.name||'Name unavailable')+' · ';
      if(queue.held.has(entry.key))li.append('Review in Zoom');
      else{
        const b=document.createElement('button');b.textContent='Hold';
        b.setAttribute('aria-label','Hold '+entry.name);
        b.onclick=()=>{hold(entry.uuid);render(canArm)};
        li.append(b);
      }
      return li;
    }));
  }
  toggle.onclick=()=>{
    if(armed){pause('Paused · remaining guests need review in Zoom.');render(true);return}
    if(toggle.disabled||blocked()||pending)return;
    epoch++;armed=true;baseline=false;note='';
    gap.disabled=true;toggle.textContent='Pause admissions';
    status.textContent='Checking current queue. Existing guests stay on hold.';
  };
  function observe(user,rows,report,next,now){
    el('doorCard').hidden=false;
    arrivals(report,next,now);
    queue.remember(rows);
    if(owner&&owner!==user.participantUUID){reset();return}
    owner=user.participantUUID;
    if(armed&&(blocked()||report.tier>=2))pause('Admissions paused · review room activity.');
    if(busy)return;
    const ticket=epoch;
    busy={};const task=busy;
    poll(ticket,report).catch(()=>{
      if(ticket!==epoch)return;
      pause('Waiting room unverified · check Zoom before restarting.');
      showWaiting('Unavailable');el('doorQueue').replaceChildren();
    }).finally(()=>{if(busy===task)busy=false});
  }
  async function poll(ticket,report){
    const current=()=>ticket===epoch;
    const active=()=>current()&&armed&&!blocked();
    if(!available('getWaitingRoomParticipants'))throw Error();
    const enabled=available('getWaitingRoomState')?(await limit(sdk.getWaitingRoomState())).waitingRoom:undefined;
    if(enabled===false){
      if(!current())return;
      pause('Enable the waiting room in Zoom to review guests.');
      note='';showWaiting('Off');el('doorQueue').replaceChildren();return;
    }
    if(!current())return;
    const read=async()=>{
      const {participants}=await limit(sdk.getWaitingRoomParticipants());
      if(!Array.isArray(participants))throw Error();
      if(current()&&(!participants.every(p=>valid(p?.participantUUID))||
         new Set(participants.map(p=>p.participantUUID.toLowerCase())).size!==participants.length)){
        pause('Count only · review guest identities in Zoom.');
        showWaiting(participants.length);el('doorQueue').replaceChildren();note='';
        throw Error();
      }
      return participants;
    };
    const rows=await read();
    if(!current())return;
    const canArm=enabled===true&&available('admitParticipantFromWaitingRoom')&&valid(owner)&&!blocked()&&!report.burstRows.length&&report.tier<2;
    if(!canArm&&armed){pause('Admissions paused · review in Zoom.');return}

    const now=Date.now();
    queue.sync(rows,now,armed&&baseline);
    baseline=armed;
    if(armed&&[...queue.waiting.values()].filter(e=>now-e.at<30000).length>=5){
      pause('Busy waiting room · admissions paused. Review guests in Zoom.');
      el('doorDetails').open=true;
      render(false);return;
    }
    render(canArm);
    if(!active()||pending)return;
    const delay=Number(gap.value)*1000;
    if(![10000,15000,30000,60000].includes(delay))throw Error();
    const entry=queue.candidate(now,delay);
    if(!entry)return;
    const fresh=await limit(sdk.getMeetingParticipants());
    if(!active())return;
    queue.remember(fresh.participants);
    const waiting=await read();
    if(!active())return;
    if(waiting.length!==rows.length||waiting.some(p=>!queue.waiting.has(p.participantUUID.toLowerCase())))return;
    queue.sync(waiting,Date.now(),true);
    const user=await limit(sdk.getUserContext());
    const state=await limit(sdk.getWaitingRoomState());
    if(!active())return;
    if(user.role!=='host'||user.participantUUID!==owner||state.waitingRoom!==true)throw Error();
    if(queue.candidate(Date.now(),delay)!==entry||waiting.length!==rows.length)return;
    queue.submitted(entry,Date.now());
    status.textContent='Admission requested · check Zoom.';
    const request=sdk.admitParticipantFromWaitingRoom({participantUUID:entry.uuid});
    pending=request;
    const settled=()=>{if(pending===request)pending=null};
    request.then(settled,settled);
    await limit(request);
    if(!active())return;
    const after=await read();
    if(!active())return;
    if(after.some(p=>p.participantUUID.toLowerCase()===entry.key))throw Error();
    queue.sync(after,Date.now(),true);queue.submitted(entry,Date.now());
    render(canArm);
  }
  return {layout,observe,hold,pause,reset};
}
if(typeof window!=='undefined')window.createShieldDashboard=createShieldDashboard;
else module.exports={doorQueue,createShieldDashboard};
