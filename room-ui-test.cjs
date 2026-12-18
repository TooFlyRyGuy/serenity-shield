'use strict';
const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),crypto=require('node:crypto');
const script=fs.readFileSync(require('node:path').join(__dirname,'check.js'),'utf8');
const flush=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r))};
const target='00000000-0000-4000-8000-000000000001',other='00000000-0000-4000-8000-000000000002';
function harness({role='host',delayArm=false,targetRole='attendee',targetId=target,duplicate=false,alerts=[],full=false,moveError=null,confirmMove=true,delayMoves=false,extraRows=[]}={}){
 const elements=new Map(),timers=new Map(),calls=[],sdkCalls=[],deferred={};let timerId=0,streaming=false;
 const waitingIds=new Set(), pendingMoves=new Map();let names=new Map();
 const make=()=>({dataset:{},hidden:false,disabled:false,checked:false,value:'normal',textContent:'',children:[],append(...items){this.children.push(...items)},after(){},before(){},setAttribute(){},removeAttribute(){},replaceChildren(...items){this.children=items},querySelector(){return make()},focus(){},scrollIntoView(){},add(){}});
 const el=id=>{if(!elements.has(id))elements.set(id,make());return elements.get(id)};
 const sdk={
  config:async()=>({runningContext:'inMeeting',unsupportedApis:[]}),
  getUserContext:async()=>({role,participantUUID:'hostUuid'}),
  getMeetingParticipants:async()=>({participants:[{role,screenName:'Host',participantUUID:'hostUuid'},{role:targetRole,screenName:names.get(targetId)||'Renamed Tester',participantUUID:targetId},...extraRows.map(p=>({...p,screenName:names.get(p.participantUUID)||p.screenName})),...(duplicate?[{role:'attendee',screenName:'duplicate',participantUUID:targetId}]:[])]}),
  putParticipantToWaitingRoom:async({participantUUID})=>{sdkCalls.push('move:'+participantUUID);if(moveError)throw {code:moveError,message:'raw private details'};if(delayMoves)await new Promise((resolve,reject)=>pendingMoves.set(participantUUID,{resolve,reject}));if(confirmMove)waitingIds.add(participantUUID)},
  getWaitingRoomParticipants:async()=>({participants:[...waitingIds].map(participantUUID=>({participantUUID}))}),
  getAppContext:async()=>({context:'zoom-signed-context'}),
  getRTMSStatus:async()=>({rtmsStatus:[{status:streaming?'started':'stopped'}]}),
  startRTMS:async()=>{assert.equal(calls.at(-1).action,'arm');sdkCalls.push('start');streaming=true},
  stopRTMS:async()=>{sdkCalls.push('stop');streaming=false},
 };
 const fetch=async(url,opts)=>{
  assert.equal(url,'/api/chatguard');assert.equal(opts.headers['x-zoom-context'],'zoom-signed-context');
  const action=opts.headers['x-chatguard-action'],session=opts.headers['x-chatguard-session'];assert.match(session,/^[a-f0-9]{32}$/);
  calls.push({action,session,evidence:opts.headers['x-chatguard-evidence'],mode:opts.headers['x-chatguard-mode']});if(action==='arm'&&delayArm)await new Promise(r=>deferred.arm=r);
  return {ok:true,status:200,json:async()=>({state:action==='arm'?'Room authorized / waiting for stream':action==='stop'?'Stopped / cleared':'Public chat connected',count:action==='status'?1:0,alerts:action==='status'?alerts:[],full:action==='status'&&full})}
 };
 vm.runInNewContext(script,{document:{getElementById:el,createElement:make,createTextNode:v=>({textContent:v}),querySelector:()=>el('version')},window:{zoomSdk:sdk,addEventListener(){}},crypto:crypto.webcrypto,AbortSignal,fetch,Date,console,Option:function(){},location:{reload(){}},setTimeout(fn,ms){const n=++timerId;timers.set(n,{fn,ms});return n},clearTimeout(id){timers.delete(id)}});
 return {el,calls,sdkCalls,deferred,runTick(ms){const e=[...timers.entries()].find(([,v])=>v.ms===ms);assert(e,'missing timer '+ms);timers.delete(e[0]);return e[1].fn()},setRole(v){role=v},setAlerts(v){alerts=v},setMoveError(v){moveError=v},setConfirmMove(v){confirmMove=v},setName(id,name){names.set(id,name)},setExtraRows(v){extraRows=v},hasTimer(ms){return [...timers.values()].some(t=>t.ms===ms)},resolveMove(id){const pending=pendingMoves.get(id);assert(pending,'no pending move '+id);pendingMoves.delete(id);pending.resolve()},rejectMove(id,code){const pending=pendingMoves.get(id);assert(pending);pendingMoves.delete(id);pending.reject({code})}};
}
(async()=>{
 const host=harness();await flush();assert.equal(host.el('version').textContent,'DEVELOPMENT / 17');
 host.el('action').onclick();await flush();
 host.el('chatToggle').onclick();await flush();assert.deepEqual(host.calls.map(c=>c.action),['arm']);assert.deepEqual(host.sdkCalls,['start']);
 await host.runTick(1500);await flush();assert.equal(host.el('chatState').textContent,'Public chat connected / 1 posts');assert.equal(host.calls[0].session,host.calls[1].session);assert.equal(host.calls[0].mode,'normal');
 host.el('mode').value='low';host.el('mode').onchange();assert.match(host.el('chatRule').textContent,/4 identical public posts in 5 seconds/);
 host.el('chatToggle').onclick();await flush();assert.deepEqual(host.calls.map(c=>c.action),['arm','status','stop']);assert.deepEqual(host.sdkCalls,['start','stop']);assert.equal(host.calls[2].session,host.calls[0].session);
 host.el('chatToggle').onclick();await flush();assert.notEqual(host.calls[3].session,host.calls[0].session);assert.equal(host.calls[3].mode,'low');host.el('chatToggle').onclick();await flush();
 const cohost=harness({role:'coHost'});await flush();cohost.el('action').onclick();await flush();cohost.el('chatToggle').onclick();await flush();assert.equal(cohost.calls.length,0);assert.equal(cohost.sdkCalls.length,0);assert.match(cohost.el('chatState').textContent,/Original meeting host/);
 const race=harness({delayArm:true});await flush();race.el('action').onclick();await flush();race.el('chatToggle').onclick();await flush();
 race.el('chatToggle').onclick();await flush();assert.deepEqual(race.calls.map(c=>c.action),['arm','stop']);race.deferred.arm();await flush();assert.deepEqual(race.calls.map(c=>c.action),['arm','stop','stop']);assert.equal(race.sdkCalls.length,0);
 const alert={id:'a'.repeat(32),label:'Guest 1',at:Date.now(),span:5000,delay:0,repetitions:3,targetUUID:target,mapping:'verified',evidence:{text:'flagged test',repetitions:3,truncated:false}};
 const runAlert=async opts=>{const h=harness({alerts:[alert],...opts});await flush();h.el('action').onclick();await flush();h.el('autoSpam').checked=opts?.enabled!==false;h.el('saveEvidence').checked=opts?.evidence===true;h.el('chatToggle').onclick();await flush();await h.runTick(1500);await flush();return h};
 const faster=await runAlert({alerts:[{...alert,repetitions:2}]});assert.deepEqual(faster.sdkCalls,['start']);assert.match(faster.el('logExport').value,/sensitivity changed/);
 const spam=await runAlert({evidence:true});assert.equal(spam.calls[0].evidence,'1');assert.deepEqual(spam.sdkCalls,['start','move:'+target]);assert.equal(spam.el('clearAll').hidden,false);assert.equal(spam.el('level').textContent,'Caution');assert.match(spam.el('alert').textContent,/public chat alert needs review/);
 await spam.runTick(3000);await flush();assert.equal(spam.el('level').textContent,'Caution');
 spam.el('clearAll').onclick();assert.equal(spam.el('level').textContent,'Normal');assert.equal(spam.el('jump').hidden,true);assert.equal(spam.el('incidentLog').hidden,false);assert.match(spam.el('logExport').value,/flagged test/);assert.match(spam.el('logExport').value,/Contained/);assert(!spam.el('logExport').value.includes(target));
 await spam.runTick(1500);await flush();assert.equal(spam.sdkCalls.filter(x=>x.startsWith('move:')).length,1);assert.equal(spam.el('jump').hidden,true);
 spam.el('action').onclick();await flush();assert.equal(spam.el('incidentLog').hidden,false);
 const disabled=await runAlert({enabled:false});assert.deepEqual(disabled.sdkCalls,['start']);assert(!disabled.el('logExport').value.includes('flagged test'));assert.equal(disabled.el('level').textContent,'Caution');assert.match(disabled.el('logExport').value,/Automatic containment disabled/);
 const notAttendee=await runAlert({targetRole:'cohost'});assert.deepEqual(notAttendee.sdkCalls,['start']);
 const noMatch=await runAlert({targetId:other});assert.deepEqual(noMatch.sdkCalls,['start']);
 const noMapping=await runAlert({alerts:[{...alert,targetUUID:undefined,mapping:'pending',senderId:1234}]});assert.deepEqual(noMapping.sdkCalls,['start']);assert.match(noMapping.el('logExport').value,/Waiting briefly/);
 noMapping.setAlerts([alert]);await noMapping.runTick(1500);await flush();assert.deepEqual(noMapping.sdkCalls,['start','move:'+target]);assert.equal(noMapping.el('logExport').value.split('3 identical posts').length,2);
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
 manual.el('chatToggle').onclick();await flush();
 row=manual.el('inbox').children[0];const button=row.children.find(x=>x.textContent==='Contain participant');assert(button&&!button.disabled);button.onclick();await flush();
 assert.deepEqual(manual.sdkCalls,['start','stop','move:'+target]);assert.match(manual.el('logExport').value,/Contained/);
 const rejected=await runAlert({moveError:'10240'});assert.match(rejected.el('logExport').value,/Zoom error 10240/);assert(!rejected.el('logExport').value.includes('raw private details'));
 rejected.setMoveError(null);choose(rejected).onclick();await flush();assert.equal(rejected.sdkCalls.filter(x=>x.startsWith('move:')).length,2);assert.match(rejected.el('logExport').value,/Contained/);
 const notConfirmed=await runAlert({confirmMove:false});assert.match(notConfirmed.el('logExport').value,/membership not yet confirmed/);assert(!notConfirmed.el('logExport').value.includes('Contained:'));
 const partial=await runAlert({full:true});assert.deepEqual(partial.sdkCalls,['start']);assert.equal(partial.el('level').textContent,'Caution');assert.match(partial.el('logExport').value,/coverage is incomplete/);
 // Multiple offenders: one unresolved native confirmation blocks all later
 // move invocations; there is no generic eight-second timeout for that call.
 const second={...alert,id:'b'.repeat(32),label:'Guest 2',targetUUID:other};
 const duplicateChat={...alert,id:'c'.repeat(32),label:'Guest 1'};
 const extraRows=[{role:'attendee',screenName:'Second attendee',participantUUID:other}];
 const batch=await runAlert({alerts:[duplicateChat,second,alert],extraRows,delayMoves:true});
 assert.deepEqual(batch.sdkCalls,['start','move:'+target]);
 assert.match(batch.el('containmentProgress').textContent,/Awaiting Zoom confirmation.*1 queued/);
 assert(!batch.hasTimer(8000),'native move must not have a generic timeout');
 assert.match(batch.el('logExport').value,/Same participant: Awaiting Zoom confirmation/);
 await batch.runTick(1500);await flush();assert.deepEqual(batch.sdkCalls,['start','move:'+target]);
 batch.resolveMove(target);await flush();
 assert.deepEqual(batch.sdkCalls,['start','move:'+target,'move:'+other]);
 assert.match(batch.el('containmentProgress').textContent,/Awaiting Zoom confirmation/);
 batch.resolveMove(other);await flush();assert.equal(batch.el('containmentProgress').hidden,true);
 assert.equal(batch.el('logExport').value.match(/Contained:/g).length,3);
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
 cross.el('autoRename').checked=true;cross.el('autoRename').onchange();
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
 console.log('PASS shared FIFO: simultaneous chat/rename, cross-detector UUID dedup, native confirmation serialization, opt-out/clear/stop cancellation, live role rechecks, unverified pause and explicit resume.');
 console.log('PASS manual selection retained through identity expiry and pilot stop; SDK error code and actual confirmation tested.');
 console.log('PASS chat Caution survives roster polling and clears after review; blocked automation visibly explained.');
 console.log('PASS late mapping with no duplicate alert, cleared/disabled/expired/V1 refusal; automatic spam containment, renamed unique UUID, host/cohost/unknown rejection, partial coverage refusal, preference, evidence opt-in, archive and log across stop, replay refusal');
 console.log('PASS Development 17 UI: secure session arm before RTMS start, same-session heartbeat + stop, new-session token, co-host chat refusal, late arm canceled without SDK start.');
})().catch(e=>{console.error(e);process.exitCode=1});
