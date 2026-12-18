const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const {compare,recent}=require('./check.js');
const row=(id,name)=>({participantUUID:id,screenName:name});
const initial=compare(null,[row('a','A'),row('b','A')]);
assert.equal(initial.joins,0);
const diff=compare(initial.next,[row('a','C'),row('c','A')]);
assert.deepEqual([diff.joins,diff.leaves,diff.names],[1,1,1]);
assert.throws(()=>compare(null,[{}]));
assert.equal(recent([{time:0}],30000,{}).length,1);
const make=()=>({dataset:{},hidden:false,disabled:false,checked:false,value:'normal',textContent:'',append(){},after(){},before(){},setAttribute(){},removeAttribute(){},replaceChildren(...items){this.textContent=items.map(i=>i.textContent).join()},focus(){},scrollIntoView(){},add(){}});
const dom={},el=id=>dom[id]??=make(),document={getElementById:el,createElement:make,createTextNode:v=>({textContent:v}),querySelector:()=>el('version')};
let role='host',rows=[row('1','private')],calls=0,tick,waitingRoom=false,muted=0,video=0;
const sdk={config:async()=>({runningContext:'inMeeting'}),getUserContext:async()=>({role,participantUUID:'1'}),getMeetingParticipants:async()=>{calls++;return {participants:rows}},getWaitingRoomState:async()=>({waitingRoom}),setWaitingRoomState:async s=>{waitingRoom=s.waitingRoom},toggleParticipantMediaAudio:async()=>{muted++},toggleParticipantMediaVideo:async({participantUUIDs})=>{video+=participantUUIDs.length}};
const run=()=>vm.runInNewContext(fs.readFileSync('check.js','utf8'),{document,window:{zoomSdk:sdk,addEventListener(){}},Option:function(){},clearTimeout(){},setTimeout(fn,ms){if(ms===3000)tick=fn}});
const flush=()=>new Promise(r=>setImmediate(r));
(async()=>{
 await run();assert.equal(calls,0);dom.action.onclick();await flush();assert.equal(dom.count.textContent,1);
 dom.chatTest.onclick();assert.match(dom.chatNote.textContent,/Practice.*900 ms/);assert.equal(dom.jump.hidden,false);assert.equal(dom.review.hidden,false);console.log("PASS in-sidebar ChatGuard simulation and alert queue");
 rows=rows.concat(Array.from({length:5},(_,i)=>row('x'+i,'private')));await tick();assert.match(dom.alert.textContent,/Rapid/);assert.equal(dom.jump.hidden,false);
 rows=rows.map(r=>row(r.participantUUID,'other'));await tick();assert.match(dom.alert.textContent,/Frequent/);assert.doesNotMatch(dom.feed.textContent,/private|other/);
 await dom.drill.onclick();assert.match(dom.result.textContent,/Waiting room: enabled/);assert.match(dom.result.textContent,/Mute all: requested successfully/);assert.equal(muted,1);assert.equal(video,5);assert.equal(waitingRoom,true);
 dom.action.onclick();assert.equal(dom.review.hidden,true);assert.equal(dom.panel.hidden,true);assert.equal(dom.names.textContent,0);
 dom.action.onclick();await flush();role='participant';await tick();assert.equal(dom.host.hidden,true);assert.equal(dom.panel.hidden,true);
 await run();assert.equal(dom.host.hidden,true);
 console.log('PASS baseline, changes, invalid IDs, expiry, opt-in, alerts, anonymity, drill, clear, role loss, non-host');
})();

const {tracker,allowed}=require('./check.js');
assert(allowed('coHost')&&allowed('co-host')&&!allowed('participant'));
const monitor=tracker(), m=n=>new Map([['u:a',n]]), empty=new Map();
assert.equal(monitor(null,m('a'),0).tier,0);
assert.equal(monitor(m('a'),m('b'),1).tier,0);
assert.equal(monitor(m('b'),m('c'),2).people.length,1);
monitor(m('c'),m('d'),3);
monitor(m('d'),empty,4);
assert.equal(monitor(empty,m('d'),5).back,1);
monitor(m('d'),empty,6);
assert.equal(monitor(empty,m('d'),7).tier,2);
const crowd=new Map([...m('d'),['u:b','b'],['u:c','c'],['u:d','d']]);
assert.equal(monitor(m('d'),crowd,8).tier,3);
assert.equal(monitor(crowd,crowd,30009).tier,0);
assert.equal(tracker()(empty,crowd,0,'low').tier,0);
assert.equal(tracker()(empty,crowd,0,'high').tier,1);
const other=tracker();other(m('a'),empty,0);assert.equal(other(empty,new Map([['u:b','a']]),1).back,0);
console.log('PASS severity, co-host, repeated renames, UUID returns, sensitivity and decay');

const q=require('./check.js').reviewQueue();
const alertEvent={tier:1,flags:['Rapid arrivals (5)'],people:[]};
const quiet={tier:0,flags:[],people:[]};
assert(q.update(alertEvent,'10:00'));
assert(!q.update({...alertEvent,flags:['Rapid arrivals (6)']},'10:01'));
q.update(quiet,'10:02');assert.equal(q.list().length,1);
q.list()[0].done=true;q.clear();assert.equal(q.list().length,0);
for(let i=0;i<10;i++){q.update(alertEvent,i);q.update(quiet,i)}
assert.equal(q.list().length,10);assert.equal(q.list()[0].stamp,9);
q.update({tier:1,flags:[],people:[{label:'Guest 1',id:'SECRET',risk:'Caution',reason:'2 renames'}]},11);
assert(!JSON.stringify(q.list()).includes('SECRET'));
for(let i=0;i<260;i++){q.update(quiet,i);q.update(alertEvent,i)}
assert.equal(q.list().length,250);assert.equal(q.log().length,250);assert(q.dropped()>0);
console.log('PASS alert retention, deduplication, review, limit and privacy');

// Correlation uses distinct verified UUIDs, bounded event time and episode dedup.
const {coordinationTracker}=require('./check.js');
const ct=coordinationTracker(),u=i=>`00000000-0000-4000-8000-00000000000${i}`;
const sig=(i,kind,at,id)=>({uuid:u(i),kind,at,id});
ct.add(sig(1,'chat',1000,'one'),1000);
ct.add(sig(1,'rename',1001),1001);
ct.add(sig(2,'chat',1000,'one'),1001); // same receiver event cannot become two identities
ct.add({uuid:'temporary',kind:'chat',at:1001,id:'two'},1001);
assert.equal(ct.evaluate(1001),null);
ct.add(sig(2,'rename',1002),1002);
assert.deepEqual(ct.evaluate(1002),{tier:2,count:2,kinds:['public chat spam','repeated name changes']});
assert.equal(ct.evaluate(1003),null);
ct.add(sig(3,'return',1003),1003);
assert.equal(ct.evaluate(1003).tier,3);
assert.equal(ct.evaluate(1004),null);
ct.add(sig(1,'rename',32000),32000);ct.add(sig(2,'rename',32001),32001);
assert.equal(ct.evaluate(32001).tier,2,'a quiet interval rearms even if the next observation arrives after expiry');
ct.clear(32002);ct.add(sig(1,'chat',32001,'old1'),32003);ct.add(sig(2,'chat',32002,'old2'),32003);assert.equal(ct.evaluate(32003),null);
ct.add(sig(1,'chat',32003,'new1'),32003);ct.add(sig(2,'chat',32003,'new2'),32003);ct.dropChat();assert.equal(ct.evaluate(32003),null);
console.log('PASS coordinated disruption: distinct UUIDs, cross-kind dedupe, warning/critical, episode expiry, clear watermark, chat interruption');
