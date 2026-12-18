'use strict';
const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),crypto=require('node:crypto');
const script=fs.readFileSync(require('node:path').join(__dirname,'check.js'),'utf8');
const flush=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r))};
function harness({role='host',delayArm=false}={}){
 const elements=new Map(),timers=new Map(),calls=[],sdkCalls=[],deferred={};let timerId=0,streaming=false;
 const make=()=>({dataset:{},hidden:false,disabled:false,checked:false,value:'normal',textContent:'',children:[],append(...items){this.children.push(...items)},after(){},before(){},setAttribute(){},removeAttribute(){},replaceChildren(...items){this.children=items},querySelector(){return make()},focus(){},scrollIntoView(){},add(){}});
 const el=id=>{if(!elements.has(id))elements.set(id,make());return elements.get(id)};
 const sdk={
  config:async()=>({runningContext:'inMeeting',unsupportedApis:[]}),
  getUserContext:async()=>({role,participantUUID:'hostUuid'}),
  getMeetingParticipants:async()=>({participants:[{role,screenName:'Host',participantUUID:'hostUuid'},{role:'attendee',screenName:'Tester',participantUUID:'attendeeUuid'}]}),
  getAppContext:async()=>({context:'zoom-signed-context'}),
  getRTMSStatus:async()=>({rtmsStatus:[{status:streaming?'started':'stopped'}]}),
  startRTMS:async()=>{assert.equal(calls.at(-1).action,'arm');sdkCalls.push('start');streaming=true},
  stopRTMS:async()=>{sdkCalls.push('stop');streaming=false},
 };
 const fetch=async(url,opts)=>{
  assert.equal(url,'/api/chatguard');assert.equal(opts.headers['x-zoom-context'],'zoom-signed-context');
  const action=opts.headers['x-chatguard-action'],session=opts.headers['x-chatguard-session'];assert.match(session,/^[a-f0-9]{32}$/);
  calls.push({action,session});if(action==='arm'&&delayArm)await new Promise(r=>deferred.arm=r);
  return {ok:true,status:200,json:async()=>({state:action==='arm'?'Room authorized / waiting for stream':action==='stop'?'Stopped / cleared':'Public chat connected',count:action==='status'?1:0,alerts:[],full:false})}
 };
 vm.runInNewContext(script,{document:{getElementById:el,createElement:make,createTextNode:v=>({textContent:v}),querySelector:()=>el('version')},window:{zoomSdk:sdk,addEventListener(){}},crypto:crypto.webcrypto,AbortSignal,fetch,Date,console,Option:function(){},location:{reload(){}},setTimeout(fn,ms){const n=++timerId;timers.set(n,{fn,ms});return n},clearTimeout(id){timers.delete(id)}});
 return {el,calls,sdkCalls,deferred,runTick(ms){const e=[...timers.entries()].find(([,v])=>v.ms===ms);assert(e,'missing timer '+ms);timers.delete(e[0]);return e[1].fn()},setRole(v){role=v}};
}
(async()=>{
 const host=harness();await flush();assert.equal(host.el('version').textContent,'DEVELOPMENT / 11');
 host.el('action').onclick();await flush();
 host.el('chatToggle').onclick();await flush();assert.deepEqual(host.calls.map(c=>c.action),['arm']);assert.deepEqual(host.sdkCalls,['start']);
 await host.runTick(1500);await flush();assert.equal(host.el('chatState').textContent,'Public chat connected / 1 posts');assert.equal(host.calls[0].session,host.calls[1].session);
 host.el('chatToggle').onclick();await flush();assert.deepEqual(host.calls.map(c=>c.action),['arm','status','stop']);assert.deepEqual(host.sdkCalls,['start','stop']);assert.equal(host.calls[2].session,host.calls[0].session);
 host.el('chatToggle').onclick();await flush();assert.notEqual(host.calls[3].session,host.calls[0].session);host.el('chatToggle').onclick();await flush();
 const cohost=harness({role:'coHost'});await flush();cohost.el('action').onclick();await flush();cohost.el('chatToggle').onclick();await flush();assert.equal(cohost.calls.length,0);assert.equal(cohost.sdkCalls.length,0);assert.match(cohost.el('chatState').textContent,/Original meeting host/);
 const race=harness({delayArm:true});await flush();race.el('action').onclick();await flush();race.el('chatToggle').onclick();await flush();
 race.el('chatToggle').onclick();await flush();assert.deepEqual(race.calls.map(c=>c.action),['arm','stop']);race.deferred.arm();await flush();assert.deepEqual(race.calls.map(c=>c.action),['arm','stop','stop']);assert.equal(race.sdkCalls.length,0);
 console.log('PASS Development 11 UI: secure session arm before RTMS start, same-session heartbeat + stop, new-session token, co-host chat refusal, late arm canceled without SDK start.');
})().catch(e=>{console.error(e);process.exitCode=1});
