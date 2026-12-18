'use strict';
const crypto=require('node:crypto'),assert=require('node:assert/strict'),api=require('./api/chatguard');
Object.assign(process.env,{ZOOM_CLIENT_SECRET:'test',CHATGUARD_STATUS_URL:'https://example.invalid/status',HOST_KEY:'k'.repeat(40),CHATGUARD_HOST_IDS:'host'});
let calls=[];
global.fetch=async(url,opts)=>{assert.equal(String(url),'https://example.invalid/session');assert.equal(opts.headers.Authorization,'Bearer '+process.env.HOST_KEY);assert.equal(opts.method,'POST');calls.push(JSON.parse(opts.body));return {ok:true,json:async()=>({count:3,state:'Public chat connected',full:false,mode:'high',audioState:'active',audioAlerts:[{id:'3'.repeat(32),at:4,duration:2000,levelDb:-8,source:'microphone',mapping:'verified',targetUUID:'00000000-0000-4000-8000-000000000001',data:'secret',user_name:'secret'},{id:'4'.repeat(32),at:5,duration:2000,levelDb:-8,source:'shared',mapping:'pending',targetUUID:'00000000-0000-4000-8000-000000000002'},{id:'bad',at:4,duration:2000,levelDb:-8,source:'shared'}],diagnostics:{protocol:2,identityEvents:3,chatIdentityEvents:2,identityMedia:1,mappings:1,rejected:1,conflicts:0,raw:'secret'},alerts:[{label:'Guest 1',at:1,span:3000,delay:0,data:'secret',mapping:'pending',senderId:1234,targetUUID:'00000000-0000-4000-8000-000000000001'},{label:'Guest 2',at:2,span:3000,delay:0,repetitions:2,evidence:{text:'flagged',repetitions:2},mapping:'verified',senderId:1235,targetUUID:'00000000-0000-4000-8000-000000000002'}]})}};
function context(uid,exp,mid='room',extra={}){
 const iv=crypto.randomBytes(12),aad=Buffer.from('t'),cipher=crypto.createCipheriv('aes-256-gcm',crypto.createHash('sha256').update('test').digest(),iv);
 cipher.setAAD(aad);
 const data=Buffer.concat([cipher.update(JSON.stringify({mid,uid,exp,typ:'meeting',...extra})),cipher.final()]);
 const n=Buffer.alloc(4);n.writeUInt32LE(data.length);
 return Buffer.concat([Buffer.from([12]),iv,Buffer.from([1,0]),aad,n,data,cipher.getAuthTag()]).toString('base64');
}
const fresh=()=>Date.now()+60000;
const session='a'.repeat(32);
async function call(token,action='arm',id=session,extra={}){
 let output;
 const res={statusCode:200,setHeader(){},end(body){output=body;assert(!body||!body.includes('secret'))}};
 await api({method:'POST',headers:{'x-zoom-context':token,'x-chatguard-action':action,'x-chatguard-session':id,...extra}},res);return {status:res.statusCode,output}
}
(async()=>{
 for(const [token,status] of [['bad',401],[context('host',1),401],[context('other',fresh()),403],[context('host',fresh(),'room',{typ:'panel'}),401],[context('host',fresh(),'breakout',{pid:'parent'}),401]])assert.equal((await call(token)).status,status);
 assert.equal((await call(context('host',fresh()),'other')).status,400);
 assert.equal((await call(context('host',fresh()),'arm','bad')).status,400);
 assert.equal((await call(context('host',fresh()),'arm',session,{'x-chatguard-mode':'invalid'})).status,400);
 assert.equal((await call(context('host',fresh()),'arm',session,{'x-audioguard':'yes'})).status,400);assert.equal(calls.length,0);
 assert.equal((await call(context('host',fresh(),'room/A+'),'arm',session,{'x-room':'spoof','x-user':'spoof'})).status,200);
 assert.deepEqual(calls[0],{room:'room/A+',user:'host',session,action:'arm',evidence:false});
 const statusResult=await call(context('host',fresh(),'room/B/'),'status',session,{'x-chatguard-mode':'high'});assert.equal(statusResult.status,200);const payload=JSON.parse(statusResult.output);assert.equal(payload.mode,'high');assert.equal(calls[1].mode,'high');assert.equal(payload.alerts[1].repetitions,2);assert.equal(payload.alerts[1].evidence.repetitions,2);assert.equal(payload.diagnostics.identityEvents,3);assert.equal(payload.diagnostics.identityMedia,1);assert.equal(payload.alerts[0].targetUUID,undefined);assert.equal(payload.alerts[0].senderId,1234);assert.equal(payload.alerts[1].targetUUID,'00000000-0000-4000-8000-000000000002');assert.equal(payload.diagnostics.raw,undefined);
 assert.equal(payload.audioState,'active');assert.equal(payload.audioAlerts.length,2);assert.equal(payload.audioAlerts[0].targetUUID,'00000000-0000-4000-8000-000000000001');assert.equal(payload.audioAlerts[1].targetUUID,undefined);assert.equal(payload.audioAlerts[0].data,undefined);assert.equal(payload.audioAlerts[0].user_name,undefined);
 assert.equal(calls[1].room,'room/B/');assert.equal(calls[1].evidence,false);
 assert.equal((await call(context('host',fresh(),'room/A+'),'stop',session,{'x-chatguard-evidence':'1'})).status,200);
 assert.equal(calls[2].action,'stop');assert.equal(calls[2].evidence,false);
 assert.equal((await call(context('host',fresh()),'arm',session,{'x-chatguard-evidence':'1'})).status,200);assert.equal(calls[3].evidence,true);
 assert.equal((await call(context('host',fresh()),'arm',session,{'x-audioguard':'1'})).status,200);assert.equal(calls[4].audio,true);
 assert.equal((await call(context('host',fresh()),'status',session,{'x-audioguard':'1'})).status,200);assert.equal(calls[5].audio,undefined);
 delete process.env.CHATGUARD_HOST_IDS;
 assert.equal((await call(context('host',fresh()),'arm',session,{'x-chatguard-setup':'1'})).status,503);assert.equal(calls.length,6);
 console.log('PASS verified Zoom context, expiry, breakout denial, host allowlist, dynamic room binding, session action validation, no unauthenticated setup diagnostics, alert-field filtering.');
})().catch(e=>{console.error(e);process.exitCode=1});
