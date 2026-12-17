const vm = require("node:vm"), assert = require("node:assert/strict");
const code = require("node:fs").readFileSync("check.js","utf8");
require("./vercel.json");
(async () => {
 for (const [config, expected] of [
  [null,"SDK unavailable"],
  [async()=>({runningContext:"inMeeting"}),"Connected in a meeting"],
  [async()=>({runningContext:"inMainClient"}),"Zoom connected"],
  [async()=>({}),"Connection unconfirmed"],
  [async()=>{throw Error()},"Connection unconfirmed"],
  [()=>new Promise(()=>{}),"Connection unconfirmed"]
 ]) {
  const elements = {retry:{},status:{dataset:{}},detail:{}};
  await vm.runInNewContext(code,{window:{zoomSdk:config && {config}},document:{getElementById:id=>elements[id]},setTimeout:fn=>setTimeout(fn,30),clearTimeout});
  assert.equal(elements.status.textContent,expected);
  assert.equal(elements.retry.disabled,false);
  console.log("PASS",expected);
 }
})();
