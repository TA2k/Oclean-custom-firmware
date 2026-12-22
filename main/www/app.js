"use strict";
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// ---- web password ----
// Every /api call goes through api(). Once a password is set, a 401 means this browser
// has no valid session cookie: the login view replaces the tabs and the polls stop.
// The login sends the password once (HTTP Basic); the brush answers with the cookie.
// A 401 is asked again once first: a poll that waited behind the Save that set a new
// password went out with the old cookie, and the new one is in the jar by then (the
// brush refuses before the handler runs, so a POST is safe to repeat).
let LOCKED = false;
async function api(url, opts = {}){
  let r = await fetch(url, opts);
  if (r.status === 401) r = await fetch(url, opts);
  if (r.status === 401){ showLogin(); throw new Error("password required"); }
  return r;
}
const postJson = (url, body) => api(url, {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)});
function showLogin(){
  if (LOCKED) return;
  LOCKED = true;
  tabs[activeTab]?.close?.();
  $("#tabMessage").hidden = true;
  $("nav").hidden = true;
  $$(".tab").forEach(t => t.classList.toggle("active", t.id === "login"));
  $("#conn").textContent = "locked"; $("#conn").className = "pill";
  $("#loginPass").focus();
}
$("#loginForm").onsubmit = async (e) => {
  e.preventDefault();
  const msg = $("#loginMsg");
  let auth;
  try { auth = "Basic " + btoa("oclean:" + $("#loginPass").value); }
  catch(_){ msg.textContent = "wrong password"; return; }   // not ASCII: cannot be the password
  msg.textContent = "checking…";
  try {
    const r = await fetch("/api/status?view=compact", {headers:{Authorization:auth}, cache:"no-store"});
    if (r.ok){
      // Right password; but a browser that does not keep the cookie (this page inside
      // another site's frame, or cookies blocked) would come straight back here.
      if ((await fetch("/api/status?view=compact", {cache:"no-store"})).status === 401){
        msg.textContent = "password accepted, but this browser did not keep the login: open the brush in a tab of its own, by its IP address";
        return;
      }
      location.reload(); return;
    }
    msg.textContent = r.status === 401 ? "wrong password" : "failed: " + r.status;
  } catch(_){ msg.textContent = "the brush did not answer"; }
};

// ---- dashboard / metrics ----
const LABELS = {
  battery:"Battery", battery_mv:"Battery Voltage", charging:"Charging", power_state:"Power", brushing:"Brushing",
  paused:"Paused", mode:"Mode", strength:"Intensity", session_secs:"Session Elapsed", session_total:"Session Length",
  brush_score:"Brush Score", sessions_today:"Sessions Today", seconds_today:"Brushed Today", screen:"Screen",
  asleep:"Screen Off", locked:"Touch Lock", pressure:"Pressure", imu_temp:"Brush Temp",
  fw_version:"Firmware", uptime:"Uptime", free_heap:"Free Heap", min_free_heap:"Min Heap",
  largest_block:"Largest Block", task_count:"Tasks", cpu_temp:"CPU Temp", reset_reason:"Reset Reason",
  idf_version:"ESP-IDF", app_version:"App Version", flash_size:"Flash", wifi_rssi:"Wi-Fi RSSI",
  wifi_ssid:"SSID", wifi_ip:"IP", wifi_channel:"Channel", mac:"MAC"
};
const UNITS = { battery:"%", battery_mv:"mV", session_secs:"s", session_total:"s", seconds_today:"s", imu_temp:"°C", uptime:"s",
  free_heap:"B", min_free_heap:"B", largest_block:"B", cpu_temp:"°C", flash_size:"B", wifi_rssi:"dBm" };

function fmt(k, v){
  if (v === null || v === undefined) return "—";
  if (["free_heap","min_free_heap","largest_block","flash_size"].includes(k) && typeof v==="number"){
    if (v>=1048576) return (v/1048576).toFixed(1)+" MB"; if (v>=1024) return (v/1024).toFixed(0)+" KB";
  }
  if (k==="uptime" && typeof v==="number"){ const d=Math.floor(v/86400),h=Math.floor(v%86400/3600),m=Math.floor(v%3600/60);
    return (d?d+"d ":"")+(h?h+"h ":"")+m+"m"; }
  if (k==="cpu_temp" && typeof v==="number") return v.toFixed(1);
  return v;
}

function renderMetrics(j){
  const g = $("#metrics"); g.innerHTML = "";
  for (const [k,v] of Object.entries(j.metrics)){
    const unit = UNITS[k] ? `<span class="u">${UNITS[k]==="B"||["KB","MB"].some(x=>String(fmt(k,v)).includes(x))?"":UNITS[k]}</span>`:"";
    const d = document.createElement("div"); d.className="metric";
    d.innerHTML = `<div class="k">${LABELS[k]||k}</div><div class="v">${fmt(k,v)}${k in UNITS && !String(fmt(k,v)).match(/[A-Za-z]$/)?' <span class="u">'+UNITS[k]+'</span>':''}</div>`;
    g.appendChild(d);
  }
}

// ---- brush configuration ----
const quickForm = $("#brushConfigForm"), quickInput = quickForm.elements.quick_start;
const quickLevels = $("#quickLevels"), quickChoice = quickForm.elements.quick_strength;
const quickSave = $("button", quickForm), quickMsg = $("#quickMsg");
let quickStart, quickStrength, saving = false, saveRevision = 0;
function updateQuickControls(){
  quickInput.disabled = quickSave.disabled = saving || quickStart === undefined;
  quickLevels.disabled = quickInput.disabled || !quickInput.checked;
}
function setQuickStart(enabled, strength){
  if (quickStart === undefined || quickInput.checked === quickStart) quickInput.checked = enabled;
  if (quickStrength === undefined || Number(quickChoice.value) === quickStrength) quickChoice.value = String(strength);
  quickStart = enabled;
  quickStrength = strength;
  updateQuickControls();
  if (activeTab === "brush" && statusData) tabs.brush?.render(statusData);
}
quickForm.onchange = () => { quickMsg.textContent = ""; updateQuickControls(); };
quickForm.onsubmit = async e => {
  e.preventDefault();
  if (quickSave.disabled) return;
  const enabled = quickInput.checked, strength = Number(quickChoice.value);
  saving = true;
  updateQuickControls();
  quickMsg.textContent = "Saving…";
  try {
    const r = await postJson("/api/config", {quick_start:enabled, quick_strength:strength});
    if (!r.ok || !(await r.json()).saved) throw new Error();
    setQuickStart(enabled, strength);
    quickMsg.textContent = "Saved";
  } catch {
    quickMsg.textContent = "Save failed. Try again.";
  } finally {
    saveRevision++;
    saving = false;
    updateQuickControls();
  }
};

// ---- tabs ----
const tabs = {dash:{render:renderMetrics}, "brush-config":{}};
const scripts = {brush:"brush", settings:"settings", files:"tools", firmware:"tools", logs:"logs"};
const retries = {};
let activeTab = "dash", navigation = 0;
let otaBusy = false, PROJECT = null, statusData;
async function openTab(name){
  if (LOCKED) return;
  const id = ++navigation;
  tabs[activeTab]?.close?.();
  activeTab = name;
  $$("nav button").forEach(b => b.classList.toggle("active", b.dataset.tab === name));
  $$(".tab").forEach(t => t.classList.remove("active"));
  const msg = $("#tabMessage");
  msg.hidden = true;
  if (!tabs[name]){
    msg.textContent = "Loading…";
    msg.hidden = false;
    try {
      const script = scripts[name];
      const suffix = retries[script] ? "?retry=" + retries[script] : "";
      Object.assign(tabs, await import(`/${script}.js${suffix}`));
    } catch {
      retries[scripts[name]] = id;
      if (!LOCKED && id === navigation) msg.textContent = "Could not load this tab. Tap it to retry.";
      return;
    }
  }
  if (LOCKED || id !== navigation) return;
  msg.hidden = true;
  $("#" + name).classList.add("active");
  tabs[name].open?.();
  if (statusData) tabs[name].render?.(statusData);
  if (name === "brush" || name === "dash" || name === "brush-config" || (!statusData && name === "firmware")) refresh();
}
$$("nav button").forEach(b => b.onclick = () => openTab(b.dataset.tab));

// ---- status ----
let opening = true, fetching = false, queued = false;
async function refresh(){
  if (otaBusy || LOCKED || document.hidden) return;
  if (fetching){ queued = true; return; }
  const revision = saveRevision;
  const view = opening ? "?view=open" : activeTab === "brush" ? "" :
    activeTab === "brush-config" ? "?view=compact" : "?view=dashboard";
  fetching = true;
  try {
    const r = await api("/api/status" + view, {cache:"no-store"});
    if (!r.ok) throw new Error();
    const j = await r.json();
    if (LOCKED) return;
    opening = false;
    if (j.setup_required && !navigation) openTab("settings");
    if (!saving && revision === saveRevision && typeof j.quick_start === "boolean" &&
        Number.isInteger(j.quick_strength) && j.quick_strength >= 1 && j.quick_strength <= 5 &&
        (j.quick_start !== quickStart || j.quick_strength !== quickStrength)){
      setQuickStart(j.quick_start, j.quick_strength);
      quickMsg.textContent = "";
    }
    $("#conn").textContent = (j.wifi_connected?"Wi-Fi":"AP") + (j.mqtt_connected?" · MQTT":"") + (j.ble_connected?" · BLE":"") + (j.safe_mode?" · SAFE MODE":"") + (j.oem_pictures?"":" · no OEM pictures");
    $("#conn").className = "pill " + ((j.wifi_connected&&j.mqtt_connected)?"ok":(j.wifi_connected?"":"bad"));
    if (j.metrics){
      PROJECT = j.project ?? null;
      statusData = j;
      tabs[activeTab]?.render?.(j);
    }
  } catch {
    if (!LOCKED){ $("#conn").textContent = "offline"; $("#conn").className = "pill bad"; }
  } finally {
    fetching = false;
    if (queued){ queued = false; refresh(); }
  }
}
function poll(){
  if (opening || ["dash","brush","brush-config"].includes(activeTab)) refresh();
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });
setInterval(poll, 5000);
refresh();
