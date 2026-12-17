const byId = id => document.getElementById(id);
const retry = byId("retry");
function show(title, detail, ok = false) {
  byId("status").textContent = title;
  byId("status").dataset.ok = String(ok);
  byId("detail").textContent = detail;
}
async function check() {
  retry.disabled = true;
  show("Checking connection…", "Waiting for Zoom.");
  let timer;
  try {
    if (!window.zoomSdk) return show("SDK unavailable", "Check your network and reload the app.");
    const timeout = new Promise((_, reject) => { timer = setTimeout(reject, 8000); });
    const result = await Promise.race([window.zoomSdk.config({
      version: "0.16", capabilities: ["getRunningContext"]
    }), timeout]);
    if (!result?.runningContext) throw Error();
    const meeting = result.runningContext === "inMeeting";
    show(meeting ? "Connected in a meeting" : "Zoom connected",
      meeting ? "Connection test passed. No meeting controls were changed." :
      "Current context: " + result.runningContext + ". Open Serenity Shield in a private test meeting to verify meeting access.", true);
  } catch {
    show("Connection unconfirmed", "Open Serenity Shield from Apps in Zoom Workplace and try again.");
  } finally {
    clearTimeout(timer);
    retry.disabled = false;
  }
}
retry.onclick = () => location.reload();
check();
