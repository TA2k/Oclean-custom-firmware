// ---- brush tab ----
function render(j){
  const m = j.metrics;
  const options = $("#brushOptions");
  options.hidden = options.disabled = quickStart !== false;
  $("#brushStart").disabled = j.safe_mode || quickStart === undefined;
  $("#brushStart").textContent = m.paused === "ON" ? "Resume" : quickStart ? "Start Intensive · " + quickStrength : "Start brushing";
  const st = m.brushing==="ON" ? `brushing ${m.session_secs}/${m.session_total} s` : m.paused==="ON" ? "paused" : m.asleep==="ON" ? "screen off" : `idle (screen ${m.screen})`;
  $("#brushState").textContent = quickStart && m.brushing !== "ON" && m.paused !== "ON"
    ? st : st + ` · mode ${m.mode} · intensity ${m.strength}`;
  if (!j.diag) return;
  const d = j.diag;
  const rows = {
    "Touch state": d.touch_state + (d.touch_state===5?" (running)":""), "Touch X/Y": `${d.touch_x} / ${d.touch_y}`,
    "Force sensor": d.force_available ? "ok" : "unavailable", "Force raw / base": `${d.force_raw} / ${d.force_base}`,
    "Force coef": d.force_coef, "Pressure": m.pressure, "Motor state": d.motor_state, "Gear": d.gear,
    "Battery fault": d.batt_fault ? "yes" : "no", "OTA flag": d.ota ? "set" : "clear", "Screen": m.screen,
    "Battery raw": `${d.batt_raw_mv} <span class="u">mV</span>`,
    "Charger input": d.charger_present == null ? "unknown" : d.charger_present ? "present" : "absent",
    "Charge pin": d.charge_blocked == null ? "unknown" : d.charge_blocked ? (d.thermal_cut ? "blocked (hot)" : "blocked") : "allowed",
    "Thermal cut-off": d.thermal_cut ? "latched" : "no", "Alive edges": d.alive_edges,
    "CPU scaling": `APB lock ${d.pm_apb_lock ? "held" : "free"}, CPU locks ${d.pm_cpu_locks}`,
  };
  const g = $("#diag"); g.innerHTML = "";
  for (const [k,v] of Object.entries(rows)){
    const e = document.createElement("div"); e.className="metric";
    e.innerHTML = `<div class="k">${k}</div><div class="v">${v}</div>`; g.appendChild(e);
  }
}
async function brushCmd(body){
  $("#brushMsg").textContent = "sending…";
  try { const r = await postJson("/api/brush", body);
    $("#brushMsg").textContent = r.ok ? "sent ✓" : r.status === 409 ? "Settings changed. Check the controls and try again." : "failed: " + r.status; }
  catch(e){ $("#brushMsg").textContent = "failed"; }
  setTimeout(() => { if (activeTab === "brush") refresh(); }, 800);
}
$("#brushStart").onclick = () => brushCmd({brushing:true, quick_start:quickStart, quick_strength:quickStrength});
$("#brushStop").onclick = () => brushCmd({brushing:false});
$("#brushForm").onsubmit = (e) => { e.preventDefault(); if (quickStart) return; const f = e.target;
  brushCmd({mode:Number(f.elements.mode.value), strength:Number(f.elements.strength.value), quick_start:false}); };

export const brush = {render};
