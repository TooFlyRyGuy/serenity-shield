const crypto=require('crypto'),assert=require('assert/strict'),api=require('./api/chatguard');
Object.assign(process.env,{ZOOM_CLIENT_SECRET:'test',CHATGUARD_STATUS_URL:'https://example.invalid/status',HOST_KEY:'test',CHATGUARD_HOST_IDS:'host'});
let calls=0;
global.fetch=async(url,opts)=>{calls++;assert.equal(opts.headers['x-room'],Buffer.from('room').toString('base64url'));return {ok:true,json:async()=>({alerts:[{label:'Guest 1',data:'secret'}]})}};
function context(uid,exp){
 const iv=crypto.randomBytes(12),aad=Buffer.from('t'),cipher=crypto.createCipheriv('aes-256-gcm',crypto.createHash('sha256').update('test').digest(),iv);
 cipher.setAAD(aad);
 const data=Buffer.concat([cipher.update(JSON.stringify({mid:'room',uid,exp,typ:'meeting'})),cipher.final()]);
 const n=Buffer.alloc(4);n.writeUInt32LE(data.length);
 return Buffer.concat([Buffer.from([12]),iv,Buffer.from([1,0]),aad,n,data,cipher.getAuthTag()]).toString('base64');
}
(async()=>{
 for(const [token,status] of [['bad',401],[context('host',1),401],[context('other',Date.now()+60000),403],[context('host',Date.now()+60000),200]]){
 const res={statusCode:200,setHeader(){},end(body){assert(!body||!body.includes('secret'))}};
 await api({method:'POST',headers:{'x-zoom-context':token}},res);assert.equal(res.statusCode,status)
 }
 assert.equal(calls,1);console.log('PASS context tampering, expiry, user allowlist, room binding, response filtering')
})();
