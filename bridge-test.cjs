'use strict';
const crypto=require('node:crypto'),assert=require('node:assert/strict'),api=require('./api/chatguard');
Object.assign(process.env,{ZOOM_CLIENT_SECRET:'test',CHATGUARD_STATUS_URL:'https://example.invalid/status',HOST_KEY:'k'.repeat(40),CHATGUARD_HOST_IDS:'host'});
let calls=[];
global.fetch=async(url,opts)=>{assert.equal(String(url),'https://example.invalid/session');assert.equal(opts.headers.Authorization,'Bearer '+process.env.HOST_KEY);assert.equal(opts.method,'POST');calls.push(JSON.parse(opts.body));return {ok:true,json:async()=>({count:3,state:'Public chat connected',full:false,alerts:[{label:'Guest 1',at:1,span:3000,delay:0,data:'secret'}]})}};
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
 assert.equal(calls.length,0);
 assert.equal((await call(context('host',fresh(),'room/A+'),'arm',session,{'x-room':'spoof','x-user':'spoof'})).status,200);
 assert.deepEqual(calls[0],{room:'room/A+',user:'host',session,action:'arm',evidence:false});
 assert.equal((await call(context('host',fresh(),'room/B/'),'status')).status,200);
 assert.equal(calls[1].room,'room/B/');assert.equal(calls[1].evidence,false);
 assert.equal((await call(context('host',fresh(),'room/A+'),'stop',session,{'x-chatguard-evidence':'1'})).status,200);
 assert.equal(calls[2].action,'stop');assert.equal(calls[2].evidence,false);
 assert.equal((await call(context('host',fresh()),'arm',session,{'x-chatguard-evidence':'1'})).status,200);assert.equal(calls[3].evidence,true);
 delete process.env.CHATGUARD_HOST_IDS;
 assert.equal((await call(context('host',fresh()),'arm',session,{'x-chatguard-setup':'1'})).status,503);assert.equal(calls.length,4);
 console.log('PASS verified Zoom context, expiry, breakout denial, host allowlist, dynamic room binding, session action validation, no unauthenticated setup diagnostics, alert-field filtering.');
})().catch(e=>{console.error(e);process.exitCode=1});
