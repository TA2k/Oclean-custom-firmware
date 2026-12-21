// ---- settings ----
// POSIX TZ string of this browser's time zone, e.g. "<+01>-1<+02>,M3.5.0,M10.5.0/3"
// (the brush has no zone database, so a name like Europe/Berlin is of no use to it).
// The offsets and this year's two clock changes are read from Date; a change is taken
// to fall on the n-th, or the last, such weekday of its month every year, which is how
// nearly every zone defines it.
function browserTz(){
  const y = new Date().getFullYear(), H = 3600e3, M = 60e3;
  const off = t => -new Date(t).getTimezoneOffset();                  // minutes east of UTC
  const p2 = n => String(n).padStart(2, "0");
  const hm = m => (m < 0 ? "-" : "") + Math.floor(Math.abs(m) / 60) + (m % 60 ? ":" + p2(Math.abs(m) % 60) : "");
  const name = m => "<" + (m < 0 ? "-" : "+") + p2(Math.floor(Math.abs(m) / 60)) + (m % 60 ? p2(Math.abs(m) % 60) : "") + ">";
  const zone = m => name(m) + hm(-m);                                 // POSIX counts the offset westwards
  const ch = [];                                                      // [instant, minutes east before, after]
  for (let t = Date.UTC(y, 0, 1); t < Date.UTC(y + 1, 0, 1); t += H){
    if (off(t) === off(t + H)) continue;
    let a = t, b = t + H;                                             // narrow it down to the minute
    while (b - a > M){ const m = a + Math.floor((b - a) / (2 * M)) * M; if (off(m) === off(a)) a = m; else b = m; }
    ch.push([b, off(a), off(b)]);
  }
  if (ch.length !== 2 || ch[0][1] !== ch[1][2]){                      // no daylight saving time
    const now = off(Date.now()); return now ? zone(now) : "UTC0";
  }
  const [dst, std] = ch[0][2] > ch[0][1] ? ch : [ch[1], ch[0]];       // the change to summer time, and the one back
  const rule = ([t, before]) => {
    const d = new Date(t + before * M);                               // the wall clock at the change, read with getUTC*
    const last = d.getUTCDate() + 7 > new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    const min = d.getUTCHours() * 60 + d.getUTCMinutes();
    return `M${d.getUTCMonth() + 1}.${last ? 5 : Math.ceil(d.getUTCDate() / 7)}.${d.getUTCDay()}` + (min === 120 ? "" : "/" + hm(min));
  };
  return zone(dst[1]) + name(dst[2]) + (dst[2] - dst[1] === 60 ? "" : hm(-dst[2])) + "," + rule(dst) + "," + rule(std);
}
function tzFromBrowser(zone){
  $("#cfgForm").elements.tz.value = zone;
  $("#tzMsg").textContent = "from this browser — Save to apply";
}
$("#tzBtn").onclick = () => tzFromBrowser(browserTz());
let PASS_SET = false, CFG_SSID = "", SAFE = false;   // as loaded: a web password exists, the saved network, safe mode
function webPassHint(set){
  PASS_SET = !!set;
  $("#cfgForm").elements.web_pass.placeholder = set ? "(unchanged)" : "(none set: the web UI is open)";
  $("#wifiNeedsPass").hidden = PASS_SET;
  $("#wifiNeedsPass").textContent = SAFE
    ? "Safe mode: firmware update only. A first web UI password, and with it a network, can be set only once the brush runs normally: Reboot, then set both over the setup AP."
    : "The brush joins its Wi-Fi network only once a web UI password is set: set one below, in the same save as the network.";
}
// Save stays disabled until this has worked: saving the form as the page first shows it
// would write its blank fields, an empty Wi-Fi name among them.
async function loadCfg(){
  const r = await api("/api/config");
  if (!r.ok) throw new Error("settings unavailable");
  const c = await r.json();
  const f = $("#cfgForm");
  for (const [k,v] of Object.entries(c)){
    const el = f.elements[k]; if (!el) continue;
    if (el.type === "checkbox") el.checked = !!v; else el.value = v ?? "";
    if (el.tagName === "SELECT") el.value = String(v ?? 0);
  }
  SAFE = !!c.safe_mode;
  webPassHint(c.web_pass_set);
  CFG_SSID = c.wifi_ssid ?? "";
  // A brush that was never given a time zone runs on UTC: offer the browser's.
  if (c.tz === "UTC0"){
    const zone = browserTz();
    if (zone !== "UTC0") tzFromBrowser(zone);
  }
  $("#saveBtn").disabled = false;
}
const SECRETS = ["mqtt_pass", "wifi_pass", "web_pass"];   // blank = unchanged, cleared after Save
$("#cfgForm").onsubmit = async (e) => {
  e.preventDefault();
  if ($("#saveBtn").disabled) return;
  const f = e.target, body = {};
  for (const el of f.elements){
    if (!el.name) continue;
    if (el.type === "checkbox") body[el.name] = el.checked;
    else if (el.type === "number" || el.tagName === "SELECT") body[el.name] = Number(el.value);
    else if (el.value !== "" || !SECRETS.includes(el.name)) body[el.name] = el.value;
  }
  if (SAFE && !PASS_SET && (body.web_pass || (body.wifi_ssid && body.wifi_ssid !== CFG_SSID))){
    $("#saveMsg").textContent = "safe mode takes no first web UI password and no new network without one: Reboot, then set them over the setup AP";
    return;
  }
  // As the brush rules: no new network without a web password (one set in this save counts).
  // A Wi-Fi password typed again for the same network is left to the brush, which can tell.
  if (!PASS_SET && !body.web_pass && body.wifi_ssid && body.wifi_ssid !== CFG_SSID){
    $("#saveMsg").textContent = "set a web UI password first: the brush joins no Wi-Fi network without one";
    f.elements.web_pass.focus();
    return;
  }
  $("#saveMsg").textContent = "saving…";
  let r;
  try { r = await postJson("/api/config", body); } catch(_){ $("#saveMsg").textContent = "save failed"; return; }
  if (!r.ok){ $("#saveMsg").textContent = "save failed: " + (await r.text() || r.status); return; }
  const j = await r.json();
  $("#saveMsg").textContent = !j.saved ? "save failed"
    : !PASS_SET && j.web_pass_set && body.wifi_ssid ? `saved ✓ — the brush now joins ${body.wifi_ssid}: find it there`
    : "saved ✓ (applied live)";
  SECRETS.forEach(n => f.elements[n].value = "");
  webPassHint(j.web_pass_set);
  if (j.saved) CFG_SSID = body.wifi_ssid ?? CFG_SSID;
  if (j.tz !== undefined){   // the zone in effect: the brush keeps the old one if it is given no POSIX TZ string
    $("#tzMsg").textContent = j.tz === body.tz ? "" : "not a POSIX TZ string — kept the previous zone";
    f.elements["tz"].value = j.tz;
  }
};
$("#rebootBtn").onclick = async () => { if(confirm("Reboot device?")){ try { await postJson("/api/reboot", {}); } catch(_){} $("#saveMsg").textContent="rebooting…"; } };

let loading = false, retry;
async function open(){
  if (loading || !$("#saveBtn").disabled || LOCKED || activeTab !== "settings") return;
  loading = true;
  try {
    await loadCfg();
    $("#saveMsg").textContent = "";
  } catch {
    if (activeTab !== "settings" || LOCKED) return;
    $("#saveMsg").textContent = "Could not load the settings. Retrying…";
    retry = setTimeout(open, otaBusy ? 10000 : 3000);
  } finally {
    loading = false;
  }
}
export const settings = {open, close(){ clearTimeout(retry); }};
