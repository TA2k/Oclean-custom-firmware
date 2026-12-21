// ---- device log (live tail over /api/log; the only debug channel without serial) ----
let logCursor = 0, logTimer = null;
async function logPoll(){
  if (otaBusy || LOCKED || document.hidden) return;
  try{
    const r = await api("/api/log?since=" + logCursor, {cache:"no-store"});
    const next = r.headers.get("X-Log-Cursor"); if (next !== null) logCursor = +next;
    const t = await r.text();
    if (t){
      const el = $("#logBody");
      el.textContent += t;
      if (el.textContent.length > 240000) el.textContent = el.textContent.slice(-180000);
      if ($("#logFollow").checked) el.scrollTop = el.scrollHeight;
    }
  }catch(e){}
}
function logStart(){ if (!logTimer){ logPoll(); logTimer = setInterval(logPoll, 1500); } }
function logStop(){ if (logTimer){ clearInterval(logTimer); logTimer = null; } }
$("#logLevel").onchange = (e) => { postJson("/api/log", {level: e.target.value}).catch(() => {}); };
$("#logClear").onclick = () => { $("#logBody").textContent = ""; };

export const logs = {open:logStart, close:logStop};
