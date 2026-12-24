'use strict';
const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),crypto=require('node:crypto');
const script=fs.readFileSync(require('node:path').join(__dirname,'check.js'),'utf8');
const flush=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r))};
const chooseProtection=(h,mode)=>{h.el('protectionMode').value=mode;h.el('protectionMode').onchange()};
const contentClick=h=>{if(!h.el('contentConsent').disabled){h.el('contentConsent').checked=true;h.el('contentConsent').onchange()}h.el('chatToggle').onclick()};
const target='00000000-0000-4000-8000-000000000001',other='00000000-0000-4000-8000-000000000002';
function harness({role='host',selfId='hostUuid',assigned=false,leadState='host',delayArm=false,targetRole='attendee',targetId=target,duplicate=false,alerts=[],full=false,moveError=null,confirmMove=true,delayMoves=false,extraRows=[],audioMode="ready",viewport=null,audioAlerts=[],audioState="active",stopFails=false,receiverAudioOverride=null}={}){
 const elements=new Map(),timers=new Map(),calls=[],lockCalls=[],sdkCalls=[],deferred={},audioCalls=[];let timerId=0,streaming=false,clockOffset=0;
 class Clock extends Date{static now(){return Date.now()+clockOffset}}
 class MockAudio {
   constructor(){this.state=audioMode==='blocked'?'suspended':'running';this.currentTime=0;this.destination={}}
   async resume(){if(audioMode==='blocked')throw Error('blocked');this.state='running'}
   async close(){this.state='closed';audioCalls.push('close')}
   createOscillator(){return {frequency:{},connect(){},disconnect(){},start(){audioCalls.push('note')},stop(){}}}
   createGain(){return {gain:{setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){},disconnect(){}}}
 }
 const waitingIds=new Set(), pendingMoves=new Map();let names=new Map();
 const make=()=>({dataset:{},hidden:false,disabled:false,checked:false,value:'normal',textContent:'',children:[],append(...items){for(const item of items){if(item.parentNode)item.parentNode.children=item.parentNode.children.filter(child=>child!==item);this.children.push(item);item.parentNode=this}},after(){},before(){},setAttribute(){},removeAttribute(){},replaceChildren(...items){this.children=items},querySelector(){return make()},focus(){},scrollIntoView(){},add(){}});
 const el=id=>{if(!elements.has(id))elements.set(id,make());return elements.get(id)};
 let viewportWidth=viewport,media=[];
 const matchMedia=viewport===null?undefined:query=>{
   const breakpoint=Number(query.match(/(\d+)px/)[1]);
   const m={get matches(){return viewportWidth>=breakpoint},callbacks:[],addEventListener(event,f){assert.equal(event,'change');this.callbacks.push(f)}};
   media.push(m);return m;
 };
 const resize=width=>{
   const old=media.map(m=>m.matches);viewportWidth=width;
   media.forEach((m,i)=>{if(m.matches!==old[i])m.callbacks.forEach(f=>f())});
 };
 const sdk={
  config:async()=>({runningContext:'inMeeting',unsupportedApis:[]}),
  getUserContext:async()=>({role,participantUUID:selfId}),
  getMeetingParticipants:async()=>({participants:[{role,screenName:'Host',participantUUID:selfId},{role:targetRole,screenName:names.get(targetId)||'Renamed Tester',participantUUID:targetId},...extraRows.map(p=>({...p,screenName:names.get(p.participantUUID)||p.screenName})),...(duplicate?[{role:'attendee',screenName:'duplicate',participantUUID:targetId}]:[])]}),
  putParticipantToWaitingRoom:async({participantUUID})=>{sdkCalls.push('move:'+participantUUID);if(moveError)throw {code:moveError,message:'raw private details'};if(delayMoves)await new Promise((resolve,reject)=>pendingMoves.set(participantUUID,{resolve,reject}));if(confirmMove)waitingIds.add(participantUUID)},
  getWaitingRoomParticipants:async()=>({participants:[...waitingIds].map(participantUUID=>({participantUUID}))}),
  getAppContext:async()=>({context:'zoom-signed-context'}),
  getRTMSStatus:async()=>({rtmsStatus:[{status:streaming?'started':'stopped'}]}),
  startRTMS:async()=>{assert.equal(calls.at(-1).action,'arm');sdkCalls.push('start');streaming=true},
  stopRTMS:async()=>{sdkCalls.push('stop');if(stopFails)throw Error('stop unconfirmed');streaming=false},
 };
 const fetch=async(url,opts)=>{
  assert.equal(url,'/api/chatguard');assert.equal(opts.headers['x-zoom-context'],'zoom-signed-context');
  const action=opts.headers['x-chatguard-action'],session=opts.headers['x-chatguard-session'];assert.match(session,/^[a-f0-9]{32}$/);
  (['lock','unlock','standalone-lock','standalone-unlock'].includes(action)?lockCalls:calls).push({action,session,evidence:opts.headers['x-chatguard-evidence'],mode:opts.headers['x-chatguard-mode'],audio:opts.headers['x-audioguard'],operation:opts.headers['x-shield-operation']});if(action==='arm'&&delayArm)await new Promise(r=>deferred.arm=r);
  return {ok:true,status:200,json:async()=>({state:action==='arm'?'Room authorized / waiting for stream':action==='stop'?'Stopped / cleared':'Public chat connected',count:action==='status'?1:0,alerts:['status','lead-status','claim'].includes(action)?alerts:[],full:action==='status'&&full,audioState:action==='status'?audioState:'waiting',audioAlerts:action==='status'?audioAlerts:[],leader:true,leadState:assigned?'cohost':leadState,operationPending:false,mode:'normal',audioEnabled:receiverAudioOverride===null?calls.findLast(c=>c.action==='arm')?.audio==='1':receiverAudioOverride,evidenceEnabled:true})}
 };
 vm.runInNewContext(script,{document:{getElementById:el,createElement:make,createTextNode:v=>({textContent:v}),querySelector:()=>el('version')},window:{zoomSdk:sdk,addEventListener(){},matchMedia,AudioContext:audioMode==='unavailable'?undefined:MockAudio},crypto:crypto.webcrypto,AbortSignal,fetch,Date:Clock,console,Option:function(){},location:{reload(){}},setTimeout(fn,ms){const n=++timerId;timers.set(n,{fn,ms});return n},clearTimeout(id){timers.delete(id)}});
 return {el,calls,lockCalls,sdkCalls,deferred,audioCalls,resize,advance(ms){clockOffset+=ms},runTick(ms){const e=[...timers.entries()].find(([,v])=>v.ms===ms);assert(e,'missing timer '+ms);timers.delete(e[0]);return e[1].fn()},setRole(v){role=v},setAssigned(v){assigned=v},setLeadState(v){leadState=v},setAlerts(v){alerts=v},setAudioAlerts(v){audioAlerts=v},setAudioState(v){audioState=v},setMoveError(v){moveError=v},setConfirmMove(v){confirmMove=v},readmit(id){waitingIds.delete(id)},setWaiting(id){waitingIds.add(id)},setName(id,name){names.set(id,name)},setExtraRows(v){extraRows=v},hasTimer(ms){return [...timers.values()].some(t=>t.ms===ms)},resolveMove(id){const pending=pendingMoves.get(id);assert(pending,'no pending move '+id);pendingMoves.delete(id);pending.resolve()},rejectMove(id,code){const pending=pendingMoves.get(id);assert(pending);pendingMoves.delete(id);pending.reject({code})}};
}
(async()=>{
 const header=harness();await flush();assert.equal(header.el('settingsToggle').hidden,false);assert.equal(header.el('settings').hidden,true);assert.equal(header.el('announcements').hidden,true);assert.equal(header.el('announcementDot').hidden,false);
 header.el('settingsToggle').onclick();assert.equal(header.el('settings').hidden,false);header.el('soundEnabled').checked=false;header.el('soundEnabled').onchange();
 header.el('announcementToggle').onclick();assert.equal(header.el('settings').hidden,true);assert.equal(header.el('announcements').hidden,false);assert.equal(header.el('announcementDot').hidden,true);
 header.el('announcements').onkeydown({key:'Escape',preventDefault(){}});assert.equal(header.el('announcements').hidden,true);
 header.el('settingsToggle').onclick();assert.equal(header.el('soundEnabled').checked,false);header.el('settingsClose').onclick();assert.equal(header.el('settings').hidden,true);
 const noHost=harness({role:'attendee'});await flush();assert.equal(noHost.el('settingsToggle').hidden,true);noHost.el('settingsToggle').onclick();assert.equal(noHost.el('settings').hidden,true);
 console.log('PASS header settings and release announcements: hidden by default, mutually exclusive, preference retained, Escape, seen marker and host-only settings');
 const host=harness();await flush();assert.equal(host.el('version').textContent,'DEVELOPMENT / 28.1');
 assert.equal(host.el('soundEnabled').checked,true);assert.match(host.el('soundStatus').textContent,/starts with monitoring/);assert.deepEqual(host.audioCalls,[]);
 assert.equal(host.el('saveEvidence').checked,false);
 assert.equal(host.el('autoRename').checked,true);
 assert.equal(host.el('autoRename').disabled,false,'allow opt-out before pilot starts');
 assert.match(host.el('evidenceNotice').textContent,/will not be saved/);
 assert.equal(host.el('protectionMode').value,'privacy');

 host.el('action').onclick();await flush();assert.equal(host.el('soundStatus').textContent,'Ready');assert.deepEqual(host.audioCalls,[],'start is silent');
 host.el('chatToggle').onclick();await flush();assert.deepEqual(host.calls,[],'no consent, no stream');
 host.el('saveEvidence').checked=true;host.el('saveEvidence').onchange();contentClick(host);await flush();assert.deepEqual(host.calls.map(c=>c.action),['arm']);assert.equal(host.calls[0].evidence,'1');assert.equal(host.calls[0].audio,'0');assert.match(host.el('evidenceNotice').textContent,/Saving flagged public chat/);assert.deepEqual(host.sdkCalls,['start']);
 await host.runTick(1500);await flush();assert.equal(host.el('chatState').textContent,'Public chat connected / 1 posts');assert.equal(host.calls[0].session,host.calls[1].session);assert.equal(host.calls[0].mode,'normal');
 host.el('mode').value='low';host.el('mode').onchange();assert.match(host.el('chatRule').textContent,/4 matching public posts in 7 seconds/);
 contentClick(host);await flush();assert.equal(host.el('autoRename').checked,true);assert.equal(host.el('saveEvidence').checked,true);assert.deepEqual(host.calls.map(c=>c.action),['arm','status','stop']);assert.deepEqual(host.sdkCalls,['start','stop']);assert.equal(host.calls[2].session,host.calls[0].session);
 contentClick(host);await flush();assert.notEqual(host.calls[3].session,host.calls[0].session);assert.equal(host.calls[3].mode,'low');contentClick(host);await flush();
 const modes=harness();await flush();chooseProtection(modes,'room');modes.el('action').onclick();await flush();
 assert.equal(modes.el('chatState').textContent,'Off — Room Only');assert.equal(modes.el('chatToggle').disabled,true);
 modes.el('contentConsent').checked=true;modes.el('chatToggle').onclick();await flush();
 assert.deepEqual(modes.calls,[]);assert.deepEqual(modes.sdkCalls,[]);
 modes.setName(target,'New name');await modes.runTick(3000);await flush();assert.equal(modes.el('names').textContent,1);
 chooseProtection(modes,'full');assert.equal(modes.el('protectionMode').value,'room','Full Protection is not implemented');
 chooseProtection(modes,'privacy');assert.equal(modes.el('contentConsent').checked,false);contentClick(modes);await flush();
 assert.equal(modes.calls[0].audio,'0');assert.equal(modes.calls[0].evidence,'0');assert.equal(modes.el('protectionMode').disabled,true);
 chooseProtection(modes,'enhanced');assert.equal(modes.el('protectionMode').value,'privacy','mode upgrade blocked while content stream active');
 modes.el('chatToggle').onclick();await flush();assert.deepEqual(modes.sdkCalls,['start','stop']);assert.equal(modes.el('contentConsent').checked,false);assert.equal(modes.el('protectionMode').disabled,false);
 chooseProtection(modes,'enhanced');modes.el('chatToggle').onclick();await flush();assert.deepEqual(modes.sdkCalls,['start','stop'],'fresh consent required after mode change');
 contentClick(modes);await flush();assert.equal(modes.calls.filter(c=>c.action==='arm').at(-1).audio,'1');assert.deepEqual(modes.sdkCalls,['start','stop','start']);
 modes.el('chatToggle').onclick();await flush();chooseProtection(modes,'room');assert.equal(modes.el('chatState').textContent,'Off — Room Only');
 assert.equal(modes.el('names').textContent,1,'roster counters survive content mode stop and switch');
 const failedStop=harness({stopFails:true});await flush();failedStop.el('action').onclick();await flush();contentClick(failedStop);await flush();failedStop.el('chatToggle').onclick();await flush();
 assert.equal(failedStop.el('protectionMode').disabled,true,'unconfirmed stream stop keeps mode locked');assert.match(failedStop.el('chatToggle').textContent,/Retry stream stop/);chooseProtection(failedStop,'room');assert.equal(failedStop.el('protectionMode').value,'privacy');
 const protectionMismatch=harness({receiverAudioOverride:true});await flush();protectionMismatch.el('action').onclick();await flush();contentClick(protectionMismatch);await flush();assert.equal(protectionMismatch.sdkCalls.length,0,'receiver requesting unexpected audio must not start Zoom stream');assert.equal(protectionMismatch.el('chatState').textContent,'Receiver protection mode mismatch');
 console.log('PASS protection modes: privacy defaults, no consent/no RTMS, metadata-only roster, full unavailable, locked mode, explicit stop then fresh consent, audio gating, retained room activity');
 const cohost=harness({role:'coHost'});await flush();cohost.el('action').onclick();await flush();contentClick(cohost);await flush();assert.equal(cohost.calls.length,0);assert.equal(cohost.sdkCalls.length,0);assert.match(cohost.el('chatState').textContent,/Original meeting host/);
 const race=harness({delayArm:true});await flush();race.el('action').onclick();await flush();contentClick(race);await flush();
 contentClick(race);await flush();assert.deepEqual(race.calls.map(c=>c.action),['arm','stop']);race.deferred.arm();await flush();assert.deepEqual(race.calls.map(c=>c.action),['arm','stop','stop']);assert.equal(race.sdkCalls.length,0);
 const alert={id:'a'.repeat(32),label:'Guest 1',at:Date.now(),span:5000,delay:0,repetitions:3,targetUUID:target,mapping:'verified',evidence:{text:'flagged test',repetitions:3,truncated:false}};
 const runAlert=async opts=>{const h=harness({alerts:[alert],...opts});await flush();h.el('action').onclick();await flush();h.el('autoSpam').checked=opts?.enabled!==false;if(opts?.enableAudio===true)chooseProtection(h,'enhanced');if(opts?.evidence!==undefined){h.el('saveEvidence').checked=opts.evidence;h.el('saveEvidence').onchange();}contentClick(h);await flush();await h.runTick(1500);await flush();return h};
 const audioAlert={id:'8'.repeat(32),at:Date.now(),duration:2000,levelDb:-7,source:'microphone',mapping:'verified',targetUUID:target};
 const audioPilot=harness({audioAlerts:[audioAlert]});await flush();assert.equal(audioPilot.el('protectionMode').value,'privacy');chooseProtection(audioPilot,'enhanced');audioPilot.el('action').onclick();await flush();assert.equal(audioPilot.calls.length,0,'monitoring alone does not start an audio stream');
 contentClick(audioPilot);await flush();assert.equal(audioPilot.calls[0].audio,'1');assert.equal(audioPilot.el('protectionMode').disabled,true);await audioPilot.runTick(1500);await flush();
 assert.equal(audioPilot.el('audioState').textContent,'Level monitoring active');assert.equal(audioPilot.el('level').textContent,'Caution');assert.match(audioPilot.el('alert').textContent,/high audio level alert needs review/);
 assert.match(audioPilot.el('logExport').value,/AudioGuard.*sustained high/);assert.match(audioPilot.el('logExport').value,/Verified source: Renamed Tester/);assert(!audioPilot.el('logExport').value.includes(target));assert.deepEqual(audioPilot.sdkCalls,['start']);
 assert.match(audioPilot.el('meetingSummary').textContent,/1 retained alerts.*1 active.*0 confirmed/);audioPilot.advance(10000);audioPilot.el('clearAll').onclick();assert.equal(audioPilot.el('level').textContent,'Normal');assert.match(audioPilot.el('meetingSummary').textContent,/1 retained alerts.*0 active/);await audioPilot.runTick(1500);await flush();assert.equal(audioPilot.el('alertCount').textContent,0);
 audioPilot.el('action').onclick();await flush();assert.match(audioPilot.el('meetingSummary').textContent,/0m 10s.*1 retained alerts/);assert.equal(audioPilot.el('protectionMode').disabled,false);assert.equal(audioPilot.el('audioState').textContent,'Off');assert.equal(JSON.parse(audioPilot.el('logExport').value).summary.retainedAlerts,1);
 const noAudioPilot=await runAlert({audioAlerts:[audioAlert],alerts:[],enableAudio:false});assert.equal(noAudioPilot.calls[0].audio,'0');assert.equal(noAudioPilot.el('audioState').textContent,'Off');assert.equal(noAudioPilot.el('alertCount').textContent,0);assert(!noAudioPilot.el('logExport').value.includes('AudioGuard'));
 const badAudio=harness({audioState:'unavailable'});await flush();badAudio.el('action').onclick();await flush();chooseProtection(badAudio,'enhanced');contentClick(badAudio);await flush();await badAudio.runTick(1500);await flush();assert.equal(badAudio.el('audioState').textContent,'Audio unavailable — check Zoom scope or connection');assert.match(badAudio.el('chatState').textContent,/Public chat connected/);
 console.log('PASS AudioGuard UI and meeting summary: privacy default, explicit enhanced opt-in and pilot start, alert only, verified source, clear and retention, no replay, export, stop, unavailable scope isolates chat');
 const delegate=await (async()=>{const h=harness({role:'coHost',selfId:other,assigned:true,alerts:[]});await flush();h.el('action').onclick();await flush();h.el('autoSpam').checked=true;h.el('leadInput').value='a'.repeat(32);await h.el('leadJoin').onclick();await flush();return h})();
 assert.deepEqual(delegate.calls.map(x=>x.action),['claim','lead-status']);assert.deepEqual(delegate.sdkCalls,[],'delegate never starts a new RTMS stream');
 assert.match(delegate.el('leadStatus').textContent,/Shared Protection/);
 delegate.setAlerts([alert]);await delegate.runTick(1500);await flush();
 assert.deepEqual(delegate.sdkCalls,['move:'+target]);assert.deepEqual(delegate.lockCalls.map(x=>x.action),['lock','unlock']);
 delegate.el('leadLeave').onclick();await flush();assert.equal(delegate.calls.at(-1).action,'leave-lead');assert.deepEqual(delegate.sdkCalls,['move:'+target],'delegate must not stop host stream');
 const hostViewer=await runAlert({leadState:'cohost'});assert.deepEqual(hostViewer.sdkCalls,['start','move:'+target]);assert.match(hostViewer.el('leadStatus').textContent,/Shared Protection/);
 console.log('PASS co-host assignment UI: join, shared stream, serialized containment, host remains authorized and co-host can leave');
 const variation=await runAlert({alerts:[{...alert,pattern:'variation'}]});assert.deepEqual(variation.sdkCalls,['start']);assert.match(variation.el('logExport').value,/Similar message variations detected/);
 const faster=await runAlert({alerts:[{...alert,repetitions:2}]});assert.deepEqual(faster.sdkCalls,['start']);assert.match(faster.el('logExport').value,/sensitivity changed/);
 const spam=await runAlert({evidence:true});assert.equal(spam.calls[0].evidence,'1');assert.deepEqual(spam.sdkCalls,['start','move:'+target]);assert.equal(spam.el('clearAll').hidden,false);assert.equal(spam.el('level').textContent,'Caution');assert.match(spam.el('alert').textContent,/public chat alert needs review/);
 assert.equal(spam.el('liveCount').textContent,2);assert.equal(spam.el('alertCount').textContent,1);assert.equal(spam.el('containedCount').textContent,1);
 const history=h=>JSON.parse(h.el('logExport').value).containmentHistory;
 assert.equal(history(spam).length,1);assert.deepEqual(spam.lockCalls.map(c=>c.action),['lock','unlock']);assert.equal(spam.lockCalls[0].operation,spam.lockCalls[1].operation);assert.equal(history(spam)[0].outcome,'confirmed');assert.equal(history(spam)[0].participant,'Renamed Tester');
 assert.equal(history(spam)[0].method,'Automatic');assert.match(history(spam)[0].reason,/3 matching posts/);assert(Number.isFinite(history(spam)[0].updatedAt));
 assert.equal(spam.el('soundEnabled').checked,true);assert.deepEqual(spam.audioCalls,['note','note'],'default sound chimes for real Caution alert');
 await spam.runTick(3000);await flush();assert.equal(spam.el('level').textContent,'Caution');
 spam.el('clearAll').onclick();assert.equal(spam.el('level').textContent,'Normal');assert.equal(spam.el('jump').hidden,true);assert.equal(spam.el('incidentLog').hidden,false);assert.match(spam.el('logExport').value,/flagged test/);assert.match(spam.el('logExport').value,/Contained/);assert(!spam.el('logExport').value.includes(target));assert.equal(spam.el('alertCount').textContent,0);assert.equal(spam.el('containedCount').textContent,1);assert.equal(history(spam).length,1);
 await spam.runTick(1500);await flush();assert.equal(spam.sdkCalls.filter(x=>x.startsWith('move:')).length,1);assert.equal(spam.el('jump').hidden,true);
 spam.el('action').onclick();await flush();assert.equal(spam.el('incidentLog').hidden,false);assert.equal(history(spam).length,1);assert.equal(spam.el('containedCount').textContent,1);
 const readmitted=await runAlert({});
 assert.equal(readmitted.el('containedCount').textContent,1);
 readmitted.readmit(target);readmitted.advance(4000);
 readmitted.setAlerts([{...alert,id:'9'.repeat(32),at:Date.now()+4000},alert]);
 await readmitted.runTick(1500);await flush();
 assert.equal(readmitted.sdkCalls.filter(x=>x==='move:'+target).length,2,'a distinct post after readmission requests a second verified move');
 assert.equal(readmitted.el('containedCount').textContent,2);
 assert.equal(history(readmitted).length,2);
 const uncertain=await runAlert({confirmMove:false});
 assert.equal(uncertain.el('resumeContainment').hidden,false);uncertain.setWaiting(target);
 await uncertain.runTick(3000);await flush();
 assert.equal(uncertain.el('resumeContainment').hidden,true);assert.equal(uncertain.el('containedCount').textContent,1);
 console.log('PASS stale containment after readmission and automatic waiting-room verification');
 const disabled=await runAlert({enabled:false,evidence:false});assert.equal(disabled.calls[0].evidence,'0');assert.deepEqual(disabled.sdkCalls,['start']);assert(!disabled.el('logExport').value.includes('flagged test'));assert.equal(disabled.el('level').textContent,'Caution');assert.match(disabled.el('logExport').value,/Automatic containment disabled/);
 const notAttendee=await runAlert({targetRole:'cohost'});assert.deepEqual(notAttendee.sdkCalls,['start']);
 const noMatch=await runAlert({targetId:other});assert.deepEqual(noMatch.sdkCalls,['start']);
 const noMapping=await runAlert({alerts:[{...alert,targetUUID:undefined,mapping:'pending',senderId:1234}]});assert.deepEqual(noMapping.sdkCalls,['start']);assert.match(noMapping.el('logExport').value,/Waiting briefly/);
 noMapping.setAlerts([alert]);await noMapping.runTick(1500);await flush();assert.deepEqual(noMapping.sdkCalls,['start','move:'+target]);assert.equal(JSON.parse(noMapping.el('logExport').value).incidents.filter(i=>i.message.includes('3 matching posts')).length,1);
 const cleared=await runAlert({alerts:[{...alert,targetUUID:undefined,mapping:'pending'}]});cleared.el('clearAll').onclick();cleared.setAlerts([alert]);await cleared.runTick(1500);await flush();assert.deepEqual(cleared.sdkCalls,['start']);
 const switched=await runAlert({alerts:[{...alert,targetUUID:undefined,mapping:'pending'}]});switched.el('autoSpam').checked=false;switched.el('autoSpam').onchange();switched.el('autoSpam').checked=true;switched.setAlerts([alert]);await switched.runTick(1500);await flush();assert.deepEqual(switched.sdkCalls,['start']);
 const expired=await runAlert({alerts:[{...alert,at:Date.now()-16000}]});assert.deepEqual(expired.sdkCalls,['start']);
 const v1=await runAlert({alerts:[{...alert,targetUUID:undefined,mapping:'v1',senderId:1234}]});assert.deepEqual(v1.sdkCalls,['start']);assert.match(v1.el('logExport').value,/RTMS V1/);
 
 // Manual containment after the RTMS pilot is stopped: host selection is
 // rechecked against live roster and cannot be erased by polling/expiry.
 const manual=await runAlert({alerts:[{...alert,targetUUID:undefined,mapping:'pending'}]});
 const choose=h=>{const row=h.el('inbox').children[0];const select=row.children.find(x=>typeof x.onchange==='function');assert(select);select.value=target;select.onchange();return row.children.find(x=>x.textContent==='Contain participant')};
 choose(manual);
 manual.setAlerts([{...alert,targetUUID:undefined,mapping:'expired'}]);await manual.runTick(1500);await flush();
 let row=manual.el('inbox').children[0];let select=row.children.find(x=>typeof x.onchange==='function');assert.equal(select.value,target);
 contentClick(manual);await flush();
 row=manual.el('inbox').children[0];const button=row.children.find(x=>x.textContent==='Contain participant');assert(button&&!button.disabled);button.onclick();await flush();
 assert.deepEqual(manual.sdkCalls,['start','stop','move:'+target]);assert.match(manual.el('logExport').value,/Contained/);
 const rejected=await runAlert({moveError:'10240'});assert.match(rejected.el('logExport').value,/Zoom error 10240/);assert(!rejected.el('logExport').value.includes('raw private details'));
 rejected.setMoveError(null);choose(rejected).onclick();await flush();assert.equal(rejected.sdkCalls.filter(x=>x.startsWith('move:')).length,2);assert.match(rejected.el('logExport').value,/Contained/);assert.deepEqual(history(rejected).map(r=>r.outcome),['failed','confirmed']);assert.equal(history(rejected)[1].method,'Manual');
 const notConfirmed=await runAlert({confirmMove:false});assert.match(notConfirmed.el('logExport').value,/membership not yet confirmed/);assert(!notConfirmed.el('logExport').value.includes('Contained:'));assert.equal(notConfirmed.el('containedCount').textContent,0);assert.equal(history(notConfirmed)[0].outcome,'unverified');
 const partial=await runAlert({full:true});assert.deepEqual(partial.sdkCalls,['start']);assert.equal(partial.el('level').textContent,'Caution');assert.match(partial.el('logExport').value,/coverage is incomplete/);
 // Coordinated detection is observational only; individual automation remains opt-in.
 const third='00000000-0000-4000-8000-000000000003';
 const attendee=(id,name)=>({role:'attendee',screenName:name,participantUUID:id});
 const alert2={...alert,id:'2'.repeat(32),targetUUID:other,label:'Guest 2'};
 const alert3={...alert,id:'3'.repeat(32),targetUUID:third,label:'Guest 3'};
 const roomRows=[attendee(other,'Second'),attendee(third,'Third')];
 const coord=await runAlert({alerts:[alert2,alert],extraRows:roomRows,enabled:false});
 assert.equal(coord.el('coordinationEnabled').checked,true);
 assert.equal(coord.el('level').textContent,'Warning');assert.equal(coord.el('level').dataset.tier,'2');
 assert.match(coord.el('alert').textContent,/Possible coordinated disruption/);assert.deepEqual(coord.sdkCalls,['start']);
 const incidents=h=>JSON.parse(h.el('logExport').value).incidents.filter(i=>i.message.startsWith('Possible coordinated disruption'));
 assert.equal(incidents(coord).length,1);assert.equal(incidents(coord)[0].tier,2);
 await coord.runTick(1500);await flush();assert.equal(incidents(coord).length,1);
 coord.el('soundEnabled').checked=true;coord.el('soundEnabled').onchange();await flush();
 coord.setAlerts([alert3,alert2,alert]);await coord.runTick(1500);await flush();
 assert.equal(coord.el('level').textContent,'Critical');assert.equal(incidents(coord).at(-1).tier,3);assert.equal(incidents(coord).length,2);
 assert(coord.audioCalls.filter(x=>x==='note').length>=7,'critical gets the distinctive three-note chime even after another new alert');
 assert(!coord.el('logExport').value.includes(third));assert.deepEqual(coord.sdkCalls,['start']);
 coord.el('clearAll').onclick();assert.equal(coord.el('level').textContent,'Normal');await coord.runTick(1500);await flush();assert.equal(coord.el('level').textContent,'Normal');assert.equal(incidents(coord).length,2);
 const same=await runAlert({alerts:[{...alert,id:'4'.repeat(32)},alert],enabled:false});assert.equal(same.el('level').textContent,'Caution');assert.equal(incidents(same).length,0);
 const unsafe=await runAlert({alerts:[alert2,alert3,alert],extraRows:[{...roomRows[0],role:'cohost'},{...roomRows[1],participantUUID:'unverified'}],enabled:false});assert.equal(incidents(unsafe).length,0);
 const incomplete=await runAlert({alerts:[alert2,alert],extraRows:roomRows,enabled:false,full:true});assert.equal(incidents(incomplete).length,0);
 const mixed=await runAlert({alerts:[alert],extraRows:roomRows,enabled:false});mixed.el('autoRename').checked=false;mixed.el('autoRename').onchange();
 for(let i=0;i<3;i++){mixed.advance(3000);mixed.setName(other,'Other '+i);await mixed.runTick(3000);await flush()}
 assert.equal(mixed.el('level').textContent,'Warning');assert.match(incidents(mixed)[0].message,/public chat spam.*repeated name changes/);assert.deepEqual(mixed.sdkCalls,['start']);
 const rosterOnly=harness({extraRows:roomRows});await flush();rosterOnly.el('action').onclick();await flush();
 for(let i=0;i<3;i++){rosterOnly.advance(3000);rosterOnly.setName(target,'A '+i);rosterOnly.setName(other,'B '+i);rosterOnly.setName(third,'C '+i);await rosterOnly.runTick(3000);await flush()}
 assert.equal(rosterOnly.el('level').textContent,'Critical');assert.equal(incidents(rosterOnly).length,1);assert.match(incidents(rosterOnly)[0].message,/3 distinct verified attendees/);assert.deepEqual(rosterOnly.sdkCalls,[]);
 const normalJoins=harness();await flush();normalJoins.el('action').onclick();await flush();normalJoins.setExtraRows(Array.from({length:6},(_,i)=>attendee('00000000-0000-4000-8000-00000000001'+i,'Arrival '+i)));await normalJoins.runTick(3000);await flush();assert.equal(incidents(normalJoins).length,0);
 const late=await runAlert({alerts:[alert,{...alert2,mapping:'pending',targetUUID:undefined}],extraRows:roomRows,enabled:false});assert.equal(incidents(late).length,0);
 late.setAlerts([alert,alert2]);await late.runTick(1500);await flush();assert.equal(incidents(late).length,1);
 const opted=await runAlert({alerts:[alert],extraRows:roomRows,enabled:false});opted.el('coordinationEnabled').checked=false;opted.el('coordinationEnabled').onchange();
 opted.advance(100);opted.setAlerts([alert,{...alert2,at:Date.now()+100}]);await opted.runTick(1500);await flush();assert.equal(incidents(opted).length,0);
 opted.el('coordinationEnabled').checked=true;opted.el('coordinationEnabled').onchange();await opted.runTick(1500);await flush();assert.equal(incidents(opted).length,0);
 console.log('PASS coordination UI: Warning/Critical, identity checks, late mapping, cross-detector correlation, no extra containment, log, clear/no replay, audio, opt-out');
 // Multiple offenders: one unresolved native confirmation blocks all later
 // move invocations; there is no generic eight-second timeout for that call.
 const second={...alert,id:'b'.repeat(32),label:'Guest 2',targetUUID:other};
 const duplicateChat={...alert,id:'c'.repeat(32),label:'Guest 1'};
 const extraRows=[{role:'attendee',screenName:'Second attendee',participantUUID:other}];
 const batch=await runAlert({alerts:[duplicateChat,second,alert],extraRows,delayMoves:true});
 assert.deepEqual(batch.sdkCalls,['start','move:'+target]);
 assert.match(batch.el('containmentProgress').textContent,/Awaiting Zoom confirmation.*1 queued/);assert.equal(batch.el('containedCount').textContent,0);assert.equal(batch.el('alertCount').textContent,4);assert.deepEqual(history(batch).map(r=>r.outcome),['awaiting','queued']);
 assert(!batch.hasTimer(8000),'native move must not have a generic timeout');
 assert.match(batch.el('logExport').value,/Same participant: Awaiting Zoom confirmation/);
 await batch.runTick(1500);await flush();assert.deepEqual(batch.sdkCalls,['start','move:'+target]);
 batch.resolveMove(target);await flush();
 assert.deepEqual(batch.sdkCalls,['start','move:'+target,'move:'+other]);
 assert.match(batch.el('containmentProgress').textContent,/Awaiting Zoom confirmation/);
 batch.resolveMove(other);await flush();assert.equal(batch.el('containmentProgress').hidden,true);
 assert.equal(JSON.parse(batch.el('logExport').value).incidents.filter(i=>i.containmentStatus?.includes('Contained:')).length,3);assert.equal(batch.el('containedCount').textContent,2);assert.equal(history(batch).length,2);assert(history(batch).every(r=>r.outcome==='confirmed'));
 // Clearing alerts cancels queued work (but cannot retract a submitted move).
 const canceled=await runAlert({alerts:[second,alert],extraRows,delayMoves:true});
 canceled.el('clearAll').onclick();assert.match(canceled.el('logExport').value,/Queued containment canceled/);
 canceled.resolveMove(target);await flush();assert.deepEqual(canceled.sdkCalls,['start','move:'+target]);
 // Disabling auto containment cancels even while the previous move is awaiting
 // a host decision, and re-enabling does not resurrect old requests.
 const optedOut=await runAlert({alerts:[second,alert],extraRows,delayMoves:true});
 optedOut.el('autoSpam').checked=false;optedOut.el('autoSpam').onchange();optedOut.el('autoSpam').checked=true;
 optedOut.resolveMove(target);await flush();assert.deepEqual(optedOut.sdkCalls,['start','move:'+target]);
 assert.match(optedOut.el('logExport').value,/Queued containment canceled/);
 // Receiver can revoke a previously verified identity while it waits.
 const conflict=await runAlert({alerts:[second,alert],extraRows,delayMoves:true});
 conflict.setAlerts([{...second,mapping:'conflict',targetUUID:undefined},alert]);await conflict.runTick(1500);await flush();
 conflict.resolveMove(target);await flush();assert.deepEqual(conflict.sdkCalls,['start','move:'+target]);
 assert.match(conflict.el('logExport').value,/Queued containment canceled/);
 // A previous verified lookup naturally ages out; the retained receiver record
 // still signals conflicts first, so a still-current live UUID may be used.
 const aged=await runAlert({alerts:[second,alert],extraRows,delayMoves:true});
 aged.setAlerts([{...second,mapping:'expired',targetUUID:undefined},alert]);await aged.runTick(1500);await flush();
 aged.resolveMove(target);await flush();assert.deepEqual(aged.sdkCalls,['start','move:'+target,'move:'+other]);
 aged.resolveMove(other);await flush();
 // Another participant can leave or become a cohost during the native dialog.
 const promoted=await runAlert({alerts:[second,alert],extraRows,delayMoves:true});
 promoted.setExtraRows([{...extraRows[0],role:'cohost'}]);promoted.resolveMove(target);await flush();
 assert.deepEqual(promoted.sdkCalls,['start','move:'+target]);assert.match(promoted.el('logExport').value,/did not match exactly one live ordinary attendee/);
 // Never advance through another native prompt when membership cannot be verified.
 const paused=await runAlert({alerts:[second,alert],extraRows,delayMoves:true,confirmMove:false});
 paused.resolveMove(target);await flush();assert.deepEqual(paused.sdkCalls,['start','move:'+target]);
 assert.equal(paused.el('resumeContainment').hidden,false);assert.match(paused.el('containmentProgress').textContent,/Queue paused/);
 paused.setConfirmMove(true);paused.el('resumeContainment').onclick();await flush();
 assert.deepEqual(paused.sdkCalls,['start','move:'+target,'move:'+other]);
 paused.resolveMove(other);await flush();assert.equal(paused.el('containmentProgress').hidden,true);
 // The two detectors share identity claims and FIFO. Both participants rename
 // repeatedly while one chat-spam confirmation is pending.
 const cross=await runAlert({extraRows,delayMoves:true});
 assert.equal(cross.el('autoRename').checked,true,'rename containment is enabled by default');
 for(let i=0;i<3;i++){cross.setName(target,'First '+i);cross.setName(other,'Second '+i);await cross.runTick(3000);await flush();}
 assert.deepEqual(cross.sdkCalls,['start','move:'+target]);assert.match(cross.el('containmentProgress').textContent,/1 queued/);
 cross.resolveMove(target);await flush();assert.deepEqual(cross.sdkCalls,['start','move:'+target,'move:'+other]);
 cross.resolveMove(other);await flush();assert.equal(cross.el('containmentProgress').hidden,true);
 assert(!cross.el('logExport').value.includes(other));
 // Stopping monitoring cancels queued jobs while an unresolved request retains
 // the native-operation lane. Starting again cannot bypass that lane.
 const stopped=await runAlert({alerts:[second,alert],extraRows,delayMoves:true});
 stopped.el('action').onclick();await flush();stopped.resolveMove(target);await flush();
 assert.equal(stopped.sdkCalls.filter(x=>x.startsWith('move:')).length,1);
 // Audible alerts: explicit preview, optional enable, real alert only,
 // rate limiting across different alerts, no chime on replay or review.
 const audible=harness({alerts:[]});await flush();
 assert.equal(audible.el('soundEnabled').checked,true);audible.el('soundEnabled').checked=false;audible.el('soundEnabled').onchange();
 audible.el('soundTest').onclick();await flush();assert.equal(audible.audioCalls.filter(x=>x==='note').length,2);assert.equal(audible.el('soundEnabled').checked,false);
 audible.el('soundEnabled').checked=true;audible.el('soundEnabled').onchange();await flush();assert.equal(audible.el('soundStatus').textContent,'Ready');
 audible.el('action').onclick();await flush();
 audible.el('chatTest').onclick();assert.equal(audible.el('alertCount').textContent,0);assert.equal(audible.audioCalls.filter(x=>x==='note').length,2,'practice alert is silent');
 audible.el('autoSpam').checked=false;contentClick(audible);await flush();
 audible.setAlerts([{...alert,mapping:'v1',targetUUID:undefined}]);await audible.runTick(1500);await flush();
 assert.equal(audible.el('alertCount').textContent,1);assert.equal(audible.audioCalls.filter(x=>x==='note').length,4);
 await audible.runTick(3000);await flush();await audible.runTick(1500);await flush();
 assert.equal(audible.audioCalls.filter(x=>x==='note').length,4,'no replay or polling chime');
 audible.setAlerts([{...second,mapping:'v1',targetUUID:undefined}]);await audible.runTick(1500);await flush();
 assert.equal(audible.audioCalls.filter(x=>x==='note').length,4,'new alerts rate-limited');
 audible.advance(3000);audible.setAlerts([{...duplicateChat,at:Date.now()+3000,mapping:'v1',targetUUID:undefined}]);await audible.runTick(1500);await flush();
 assert.equal(audible.audioCalls.filter(x=>x==='note').length,6);
 audible.el('soundEnabled').checked=false;audible.el('soundEnabled').onchange();await flush();
 audible.advance(3000);audible.setAlerts([{...alert,id:'d'.repeat(32),at:Date.now()+6000,mapping:'v1',targetUUID:undefined}]);await audible.runTick(1500);await flush();assert.equal(audible.audioCalls.filter(x=>x==='note').length,6);
 audible.el('clearAll').onclick();assert.equal(audible.el('alertCount').textContent,0);audible.el('action').onclick();await flush();audible.el('action').onclick();await flush();assert.equal(audible.el('soundEnabled').checked,false);assert.equal(audible.el('soundStatus').textContent,'Off');assert.equal(audible.audioCalls.filter(x=>x==='note').length,6);
 const blockedSound=harness({audioMode:'blocked'});await flush();blockedSound.el('action').onclick();await flush();assert.equal(blockedSound.el('soundEnabled').checked,true);assert.match(blockedSound.el('soundStatus').textContent,/unavailable/);assert.deepEqual(blockedSound.audioCalls,[]);
 const lost=await runAlert({delayMoves:true});lost.el('soundEnabled').checked=true;lost.el('soundEnabled').onchange();await flush();
 lost.setRole('attendee');await lost.runTick(3000);await flush();
 assert.equal(lost.el('host').hidden,true);assert.equal(lost.el('historyList').children.length,0);assert.equal(lost.el('logExport').value,'');assert.equal(lost.el('containedCount').textContent,0);assert(lost.audioCalls.includes('close'));
 lost.resolveMove(target);await flush();assert.equal(lost.el('historyList').children.length,0);assert.equal(lost.el('containedCount').textContent,0);
 // Preferences remain editable before start, retain explicit opt-out after
 // reconnect, and never enable automation merely because checkbox is checked.
 const preference=harness();await flush();preference.el('action').onclick();await flush();
 for(let i=0;i<3;i++){preference.setName(target,'before pilot '+i);await preference.runTick(3000);await flush()}
 assert.deepEqual(preference.sdkCalls,[],'default-on rename must not act without verified coverage');
 preference.el('autoRename').checked=false;preference.el('autoRename').onchange();
 preference.el('saveEvidence').checked=false;preference.el('saveEvidence').onchange();assert.match(preference.el('evidenceNotice').textContent,/will not be saved/);
 contentClick(preference);await flush();await preference.runTick(1500);await flush();
 assert.equal(preference.calls[0].evidence,'0');assert.equal(preference.el('autoRename').checked,false);
 for(let i=0;i<3;i++){preference.setName(target,'opt out '+i);await preference.runTick(3000);await flush()}
 assert.deepEqual(preference.sdkCalls,['start']);
 contentClick(preference);await flush();contentClick(preference);await flush();await preference.runTick(1500);await flush();
 assert.equal(preference.el('autoRename').checked,false);assert.equal(preference.el('saveEvidence').checked,false);assert.equal(preference.calls.filter(c=>c.action==='arm').at(-1).evidence,'0');
 const disconnected=await runAlert({alerts:[],full:true});assert.equal(disconnected.el('autoRename').checked,true);
 for(let i=0;i<3;i++){disconnected.setName(target,'partial '+i);await disconnected.runTick(3000);await flush()}
 assert.deepEqual(disconnected.sdkCalls,['start'],'partial coverage still blocks rename automation');
 // Reparent live cards, never clone. Independent stacks across breakpoints
 // preserve emergency controls at the top alongside alerts and selections.
 const layout=harness({viewport:350});await flush();
 const children=(h,id,names)=>assert.deepEqual(h.el(id).children,names.map(n=>h.el(n)));
 children(layout,'primaryStack',['panel']);children(layout,'controlStack',['emergencyCard','chat','audioCard']);children(layout,'detailStack',['roomCard','containmentHistory','incidentLog']);
 assert.equal(layout.el('roomCard').open,false);assert.equal(layout.el('recentActivity').open,true);
 layout.resize(900);children(layout,'primaryStack',['panel','roomCard']);children(layout,'controlStack',['emergencyCard','chat','audioCard','containmentHistory','incidentLog']);children(layout,'detailStack',[]);
 assert.equal(layout.el('roomCard').open,true);assert.equal(layout.el('recentActivity').open,true);layout.el('roomCard').open=false;layout.el('recentActivity').open=false;
 layout.resize(1200);children(layout,'primaryStack',['panel','roomCard']);children(layout,'controlStack',['emergencyCard','chat','audioCard']);children(layout,'detailStack',['containmentHistory','incidentLog']);assert.equal(layout.el('roomCard').open,false,'preserve disclosure on wide to wider resize');assert.equal(layout.el('recentActivity').open,false,'preserve recent activity choice');
 layout.resize(350);children(layout,'primaryStack',['panel']);children(layout,'controlStack',['emergencyCard','chat','audioCard']);children(layout,'detailStack',['roomCard','containmentHistory','incidentLog']);assert.equal(layout.el('roomCard').open,false);assert.equal(layout.el('recentActivity').open,false,'preserve recent activity choice even on compact resize');
 console.log('PASS privacy-first preferences: evidence notice and opt-in, verified rename coverage, preference retention across pilot reconnect.');
 console.log('PASS breakpoint stack membership and compact reading order; existing nodes and wide disclosure state preserved.');
 console.log('PASS containment ledger: verified names/outcomes, separate attempts, deduped confirmed move count, clear/stop retention, host-access loss cleanup.');
 console.log('PASS live counters and audible alerts: real alert-only, optional preview, throttled chime, no replay/practice sound, blocked audio fallback and opt-out.');
 console.log('PASS shared FIFO: simultaneous chat/rename, cross-detector UUID dedup, native confirmation serialization, opt-out/clear/stop cancellation, live role rechecks, unverified pause and explicit resume.');
 console.log('PASS manual selection retained through identity expiry and pilot stop; SDK error code and actual confirmation tested.');
 console.log('PASS chat Caution survives roster polling and clears after review; blocked automation visibly explained.');
 console.log('PASS late mapping with no duplicate alert, cleared/disabled/expired/V1 refusal; automatic spam containment, renamed unique UUID, host/cohost/unknown rejection, partial coverage refusal, preference, evidence opt-in, archive and log across stop, replay refusal');
 console.log('PASS Development 28 UI: secure session arm before RTMS start, same-session heartbeat + stop, new-session token, unassigned co-host direct stream refusal, late arm canceled without SDK start.');
})().catch(e=>{console.error(e);process.exitCode=1});
