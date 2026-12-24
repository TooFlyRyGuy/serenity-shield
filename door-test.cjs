'use strict';
const assert=require('node:assert/strict');
const {doorQueue,createShieldDashboard}=require('./dashboard');
const {tracker,reviewQueue}=require('./check');
const person=(i,screenName='Guest '+i)=>({participantUUID:'10000000-0000-4000-8000-'+String(i).padStart(12,'0'),screenName,role:'attendee'});
const a=person(1),b=person(2),host={...person(0),role:'host'};
const q=doorQueue();
q.sync([a,b],0,true);
assert(!q.candidate(9999,10000));
const first=q.candidate(10000,10000);
assert.equal(first.uuid,a.participantUUID);
q.submitted(first,10000);q.sync([b],11000,true);
assert(!q.candidate(19999,10000));assert.equal(q.candidate(20000,10000).uuid,b.participantUUID);
q.sync([],20001,true);q.sync([a,b],20002,true);
assert(!q.candidate(35000,10000));
const duplicate=doorQueue();duplicate.remember([a]);
duplicate.sync([person(4,'Guest 1'),person(5,'Kim'),person(6,' KIM ')],0,true);
assert(!duplicate.candidate(11000,10000));
const scan=tracker(),roster=new Map([1,2,3,4,5].map(i=>['u:'+person(i).participantUUID,'Visitor '+i]));
const report=scan(new Map(),roster,100,'normal');
assert.equal(report.burstRows.length,5);
const log=reviewQueue();log.update(report,'now');
assert(!JSON.stringify(log.log()).includes('Visitor'));
assert.equal(scan(roster,roster,30100,'normal').burstRows.length,0);

const elements=new Map();
function element(){return {value:'10',children:[],append(...c){this.children.push(...c)},replaceChildren(...c){this.children=c},setAttribute(){}}}
const el=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id)};
global.document={getElementById:el,createElement:element};
let now=0,rows=[],user=host,admitted=[],state=true;
Date.now=()=>now;
const sdk={getUserContext:async()=>user,getMeetingParticipants:async()=>({participants:[host]}),
 getWaitingRoomState:async()=>({waitingRoom:state}),getWaitingRoomParticipants:async()=>({participants:rows}),
 admitParticipantFromWaitingRoom:async({participantUUID})=>{admitted.push(participantUUID);rows=rows.filter(r=>r.participantUUID!==participantUUID)}};
const ui=createShieldDashboard({sdk,available:()=>true,valid:Boolean,limit:p=>p,blocked:()=>false});
async function tick(ms,signal={tier:0,burstRows:[]}){
 now+=ms;ui.observe(host,[host],signal,roster,now);
 await new Promise(resolve=>setImmediate(resolve));
}
async function arm(){
 ui.reset();rows=[a];user=host;state=true;
 await tick(1);assert(!el('doorToggle').disabled);
 el('doorToggle').onclick();await tick(1);rows.push(b);await tick(1);
}
(async()=>{
 await arm();await tick(9999);assert.equal(admitted.length,0);
 await tick(1);assert.deepEqual(admitted,[b.participantUUID]);
 await arm();ui.hold(b.participantUUID);await tick(11000);
 await arm();user={...host,role:'coHost'};await tick(11000);
 await arm();state=false;await tick(11000);
 assert.equal(el('waitingCount').textContent,'Off');
 await arm();rows=[{screenName:'No ID'}];await tick(11000);
 assert.equal(el('waitingCount').textContent,'1 waiting');
 assert.equal(el('doorToggle').disabled,true);
 await arm();rows=null;await tick(11000);
 assert.equal(el('waitingCount').textContent,'Unavailable');
 ui.reset();assert.equal(el('waitingCount').textContent,'Checking…');
 await arm();await tick(11000,report);assert.equal(el('whoList').children.length,5);
 await arm();rows.push(person(3),person(4),person(5));await tick(11000);
 await arm();sdk.getUserContext=async()=>{ui.reset();return host};await tick(11000);
 assert.equal(admitted.length,1);assert.equal(el('whoList').children.length,0);
 console.log('PASS DoorGuard timing, preexisting guests, duplicates, returns, holds, loss of host, disabled room, bursts, privacy, stale requests.');
})().catch(e=>{console.error(e);process.exitCode=1});
