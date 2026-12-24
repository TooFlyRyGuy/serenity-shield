'use strict';
// Optional browser layout regression: requires playwright and a Chromium executable.
// Run: CHROMIUM_PATH=/usr/bin/chromium node layout-test.cjs
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path'), http=require('node:http');
const {chromium}=require('playwright');
const mock=`
window.rows=[{role:'host',screenName:'Host',participantUUID:'10000000-0000-4000-8000-000000000000'}];
window.alerts=[];
let streaming=false;
window.zoomSdk={
 config:async()=>({runningContext:'inMeeting',unsupportedApis:[]}),
 getUserContext:async()=>({role:'host',participantUUID:window.rows[0].participantUUID}),
 getMeetingParticipants:async()=>({participants:window.rows}),
 getAppContext:async()=>({context:'test-context'}),
 getRTMSStatus:async()=>({rtmsStatus:[{status:streaming?'started':'stopped'}]}),
 startRTMS:async()=>{streaming=true}, stopRTMS:async()=>{streaming=false},
 putParticipantToWaitingRoom:async()=>{},getWaitingRoomState:async()=>({waitingRoom:true}),
 getWaitingRoomParticipants:async()=>({participants:window.waiting||[]})
};
`;
const files={'/dashboard.js':'dashboard.js','/':'index.html','/style.css':'style.css','/check.js':'check.js','/dove.png':'dove.png'};
const mime={'.html':'text/html','.css':'text/css','.js':'application/javascript','.png':'image/png'};
const server=http.createServer((req,res)=>{const file=files[req.url];if(!file){res.writeHead(404);return res.end()}res.writeHead(200,{'content-type':mime[path.extname(file)]});res.end(fs.readFileSync(path.join(__dirname,file)))});
const screenshots=process.env.SCREENSHOT_DIR;
async function main(){
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
 try{
 const page=await browser.newPage({viewport:{width:350,height:850}});
 const errors=[];page.on('pageerror',err=>errors.push(err.message));
 await page.route('https://appssdk.zoom.us/sdk.js',route=>route.fulfill({contentType:'application/javascript',body:mock}));
 await page.route('**/api/chatguard',async route=>{
 const action=route.request().headers()['x-chatguard-action'];
 const alerts=await page.evaluate(()=>window.alerts);
 return route.fulfill({json:{state:action==='status'?'Public chat connected':'Room authorized / waiting for stream',count:alerts.length?3:0,alerts:action==='status'?alerts:[],full:false,leader:true,leadState:'host',operationPending:false}});
 });
 await page.goto('http://127.0.0.1:'+server.address().port);
 await page.waitForFunction(()=>document.querySelector('#action').textContent==='Start monitoring');
 await page.locator('#action').click();
 const tier=async(name,color)=>{
   await page.waitForFunction(n=>document.querySelector('#level').textContent===n,name);
   assert.equal(await page.locator('body').evaluate(e=>getComputedStyle(e).backgroundColor),color);
 };
 const shot=async name=>{if(screenshots)await page.screenshot({path:path.join(screenshots,name+'.png'),fullPage:true});};
 const noOverflow=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Horizontal overflow');
 await tier('Normal','rgb(11, 32, 38)');
 assert.equal(await page.locator('#roomCard').evaluate(el=>el.open),false);
 assert.equal(await page.locator('#recentActivity').evaluate(el=>el.open),true);
 assert.equal(await page.locator('#liveCount').textContent(),'1');
 assert.equal(await page.locator('#alertCount').textContent(),'0');
 assert.equal(await page.locator('#containedCount').textContent(),'0');
 assert(await page.locator('#containmentHistory summary').isVisible());
 for(const width of [320,350,480]){await page.setViewportSize({width,height:850});await noOverflow()}
 // Header controls stay compact, working on both sidebar and pop-out widths.
 for(const width of [320,350,900,1200]){
   await page.setViewportSize({width,height:850});
   assert(await page.locator('#settingsToggle').isVisible());assert(await page.locator('#announcementToggle').isVisible());
   await page.locator('#settingsToggle').click();assert(await page.locator('#settings').isVisible());assert(await page.locator('#soundEnabled').isChecked());
   const settings=await page.locator('#settings').boundingBox();assert(settings.x>=0&&settings.x+settings.width<=width+1,'Settings panel stays inside viewport');await noOverflow();
   await page.locator('#announcementToggle').click();assert(!(await page.locator('#settings').isVisible()));assert(await page.locator('#announcements').isVisible());
   assert(!(await page.locator('#announcementDot').isVisible()));await page.locator('#announcementClose').click();assert(!(await page.locator('#announcements').isVisible()));
 }
 await page.setViewportSize({width:350,height:850});await shot('normal-sidebar');
 // A real mocked receiver alert, not CSS or direct DOM mutation.
 await page.evaluate(()=>{document.querySelector('#autoSpam').checked=false;window.alerts=[{id:'a'.repeat(32),label:'Guest 1',at:Date.now(),span:1800,repetitions:3,mapping:'v1'}]});
 await page.locator('#contentConsent').check();
 await page.locator('#chatToggle').click();
 await tier('Caution','rgb(89, 69, 22)');
 assert.equal(await page.locator('#alertCount').textContent(),'1');
 assert.equal(await page.locator('#containedCount').textContent(),'0');
 const jump=await page.locator('#jump').boundingBox(),clear=await page.locator('#clearAll').boundingBox();
 assert(Math.abs(jump.y+jump.height/2-(clear.y+clear.height/2))<2,'Clear all must sit alongside Review alerts');
 assert(clear.width<jump.width);
 await shot('caution-sidebar');
 await page.locator('#jump').click();assert(await page.locator('#review').evaluate(el=>el.open));
 // A tall open review must not create a matching empty row in the other column.
 for(const width of [900,1200]){
   await page.setViewportSize({width,height:850});
   await page.waitForFunction(()=>document.querySelector('#chat').parentElement.id==='controlStack');
   const [emergency,chat,door]=await page.evaluate(()=>['emergencyCard','chat','doorCard'].map(id=>document.getElementById(id).getBoundingClientRect().toJSON()));

   assert(Math.abs(door.y-(emergency.y+emergency.height)-14)<2,'DoorGuard follows emergency');
   assert(Math.abs(chat.y-(door.y+door.height)-14)<2,'Chat follows DoorGuard');
   const alert=await page.locator('#alertCard').boundingBox(),room=await page.locator('#roomCard').boundingBox();
   assert(Math.abs(room.y-(alert.y+alert.height)-14)<2,'Room activity must sit immediately below alert card');
   assert(await page.locator('#recentActivity').evaluate(el=>el.open),'Recent activity starts open');
   await noOverflow();
 }
 await page.setViewportSize({width:350,height:850});

 await page.locator('#clearAll').click();await tier('Normal','rgb(11, 32, 38)');
 assert.equal(await page.locator('#alertCount').textContent(),'0');
 assert(await page.locator('#incidentLog').isVisible());assert(!(await page.locator('#review').isVisible()));
 await page.locator('#chatToggle').click();
 // Trigger roster signals using the same real tracker as production.
 await page.evaluate(()=>{window.rows.push(...Array.from({length:5},(_,i)=>({role:'attendee',screenName:'Guest '+i,participantUUID:'10000000-0000-4000-8000-00000000000'+(i+1)})))});
 await tier('Caution','rgb(89, 69, 22)');
 await page.locator('#showWho').click();
 assert.equal(await page.locator('#doorCard #whoList li').count(),5);
 assert.match(await page.locator('#whoList').innerText(),/Guest 0/);
 await page.evaluate(()=>window.rows.slice(1).forEach(r=>r.screenName+=' renamed'));
 await tier('Warning','rgb(101, 48, 25)');
 await page.evaluate(()=>{window.returners=window.rows.slice(1);window.rows=window.rows.slice(0,1)});
 await page.waitForFunction(()=>document.querySelector('#count').textContent==='1');
 await page.evaluate(()=>window.rows.push(...window.returners));
 await page.waitForFunction(()=>document.querySelector('#count').textContent==='6');
 await page.evaluate(()=>window.rows=window.rows.slice(0,1));
 await page.waitForFunction(()=>document.querySelector('#count').textContent==='1');
 await page.evaluate(()=>window.rows.push(...window.returners));
 await tier('Critical','rgb(103, 27, 44)');
 for(const width of [720,900,1200]){
   await page.setViewportSize({width,height:850});await page.waitForFunction(()=>document.querySelector('#roomCard').open);await noOverflow();
   const alert=await page.locator('#alertCard').boundingBox(), emergency=await page.locator('.emergency').boundingBox();
   assert(emergency.x>alert.x+alert.width-2,'Wide dashboard needs adjacent emergency controls');
 }
 await shot('critical-dashboard');
 await page.locator('#action').click();assert.equal(await page.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(11, 32, 38)');
 await page.locator('#action').click();await tier('Normal','rgb(11, 32, 38)');await shot('normal-dashboard');
 await page.setViewportSize({width:350,height:850});await page.waitForFunction(()=>!document.querySelector('#roomCard').open);
 await page.click('#settingsToggle');await page.click('#arrange summary');
 const move=page.getByRole('button',{name:'Move DoorGuard up'});
 await move.click();await noOverflow();
 const first=()=>page.locator('#controlStack > :first-child').getAttribute('id');
 assert.equal(await first(),'doorCard');
 await page.selectOption('#layoutProfile','2');assert.equal(await first(),'emergencyCard');
 await page.selectOption('#layoutProfile','1');assert.equal(await first(),'doorCard');
 await page.reload();await page.waitForSelector('#settingsToggle');assert.equal(await first(),'doorCard');
 await page.click('#settingsToggle');await page.click('#arrange summary');
 await page.click('#layoutReset');assert.equal(await first(),'emergencyCard');
 await page.click('#settingsClose');
 await page.evaluate(()=>window.waiting=[{participantUUID:'10000000-0000-4000-8000-000000000009',screenName:'Waiting Guest'}]);
 await page.click('#action');
 await page.waitForFunction(()=>document.querySelector('#waitingCount').textContent==='1 waiting');
 await page.click('#waitingLink');
 assert(await page.locator('#doorDetails').evaluate(e=>e.open));
 assert.match(await page.locator('#doorQueue').innerText(),/Waiting Guest/);
 await page.evaluate(()=>window.waiting=[]);
 await page.waitForFunction(()=>document.querySelector('#waitingCount').textContent==='0 waiting');
 const grip=page.locator('#doorCard .cardGrip');
 await grip.click();await page.locator('#doorCard .moveMenu button').first().click();
 assert.equal(await first(),'doorCard');
 await page.locator('#doorCard').scrollIntoViewIfNeeded();
 const src=await grip.boundingBox(),dest=await page.locator('#emergencyCard .cardGrip').boundingBox();
 await page.mouse.move(src.x+12,src.y+12);await page.mouse.down();
 await page.mouse.move(dest.x+12,dest.y+12,{steps:10});await page.mouse.up();
 assert.equal(await first(),'emergencyCard','visible handle drag');
 await page.locator('#roomCard .cardGrip').click();
 assert(await page.locator('#roomCard .moveMenu').isVisible());
 await noOverflow();
 assert.deepEqual(errors,[]);assert.equal(await page.locator('[id]').evaluateAll(els=>els.length),await page.locator('[id]').evaluateAll(els=>new Set(els.map(e=>e.id)).size));
 console.log('PASS sidebar/expanded layouts, actual Normal/Caution/Warning/Critical background colors, clear restores normal and preserves log, adjacent smaller Clear all, room disclosure, no horizontal overflow or browser errors.');
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>server.close());
