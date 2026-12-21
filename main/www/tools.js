// ---- firmware update ----
// Describe an image from its head: the ESP image magic, the ESP-IDF app
// descriptor (project / version) if it has one, and whether it is a merged
// full-flash image (partition table at 0x8000) rather than an app image.
async function inspectImage(f){
  const b = new Uint8Array(await f.slice(0, 0x8022).arrayBuffer());
  const str = (o, n) => new TextDecoder().decode(b.subarray(o, o + n)).split("\0")[0];
  const desc = b.length >= 288 && b[32] === 0x32 && b[33] === 0x54 && b[34] === 0xCD && b[35] === 0xAB;
  return {
    esp: b[0] === 0xE9,
    merged: b.length >= 0x8022 && b[0x8000] === 0xAA && b[0x8001] === 0x50 && b[0x8020] === 0xAA && b[0x8021] === 0x50,
    project: desc ? str(80, 32) : null,
    version: desc ? str(48, 32) : null,
  };
}
$("#otaForm").onsubmit = async (e) => {
  e.preventDefault();
  const f = $("#otaFile").files[0], msg = $("#otaMsg"), bar = $("#otaBar"), btn = e.target.querySelector("button");
  if (!f) { msg.textContent = "choose a firmware image first"; return; }
  if (dumping) { msg.textContent = "wait for the partition copy (Files tab) to finish"; return; }
  let im;
  try { im = await inspectImage(f); }
  catch (_) { msg.textContent = "could not read that file — select it again"; return; }
  let note = "";
  if (!im.esp) note = "This does not look like an ESP firmware image; the device will reject it.";
  else if (im.merged) note = "This looks like a merged full-flash image (bootloader + partition table + app). It cannot boot from an update slot: choose the app image instead.";
  else if (PROJECT !== null && im.project !== PROJECT) note = "This is not a build of the running firmware, so it is installed without automatic rollback: if it does not work, the device has to be reflashed over UART.";
  const what = im.project === null ? "no ESP-IDF app descriptor" : `${im.project} ${im.version}`;
  if (!confirm(`Flash ${f.name} (${human(f.size)}, ${what}) and reboot?` + (note ? "\n\n" + note : ""))) return;
  const fail = (text) => { msg.textContent = text; otaBusy = false; btn.disabled = false; bar.hidden = true; };
  const x = new XMLHttpRequest();
  x.open("POST", "/api/ota");
  x.setRequestHeader("Content-Type", "application/octet-stream");
  x.upload.onprogress = (ev) => {
    if (!ev.lengthComputable) return;
    bar.value = 100 * ev.loaded / ev.total;
    msg.textContent = ev.loaded < ev.total ? `uploading… ${Math.round(bar.value)}%` : "verifying…";
  };
  x.onerror = () => fail("upload failed (connection lost)");
  x.onload = () => {
    if (x.status === 401) { fail("password required"); showLogin(); return; }
    if (x.status !== 200) { fail("failed: " + (x.responseText || x.status)); return; }
    let rollback = true; try { rollback = JSON.parse(x.responseText).rollback !== false; } catch(_){}
    msg.textContent = "flashed ✓ — rebooting…" + (rollback ? "" : " (kept without automatic rollback)");
    bar.hidden = true;
    $("#conn").textContent = "rebooting…"; $("#conn").className = "pill";
    // Reload once the new firmware answers, to pick up its copy of this page (a 401
    // answers too: a firmware that wants the password, the login view follows).
    // Other firmware may never answer here, so stop asking after two minutes.
    let tries = 40;
    const t = setInterval(async () => {
      try { const r = await fetch("/api/status", {cache:"no-store"});
        if (r.ok || r.status === 401) { clearInterval(t); location.reload(); return; } } catch(_){}
      if (--tries <= 0) { clearInterval(t); msg.textContent = "flashed ✓ — the device has not come back with this web UI"; }
    }, 3000);
  };
  otaBusy = true; btn.disabled = true; bar.hidden = false; bar.value = 0; msg.textContent = "uploading…";
  x.send(f);
};

// ---- files: read-only copies of the flash regions (/api/parts, /api/res) ----
function human(n){ if(n>=1048576) return (n/1048576).toFixed(1)+" MB"; if(n>=1024) return (n/1024).toFixed(1)+" KB"; return n+" B"; }
const hex = (n, w = 2) => "0x" + n.toString(16).padStart(w, "0");
const esc = s => String(s).replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");   // strings read from flash
let PARTS = null, dumping = null;
function kind(p){
  if (p.type < 0) return "";
  if (p.type === 0) return "app/" + (p.sub === 0 ? "factory" : p.sub >= 0x10 && p.sub < 0x20 ? "ota_" + (p.sub - 0x10) : hex(p.sub));
  if (p.type === 1) return "data/" + (["ota", "phy", "nvs", "coredump", "nvs_keys", "efuse"][p.sub] ?? hex(p.sub));
  return hex(p.type) + "/" + hex(p.sub);
}
function what(p){
  if (p.label === "bootloader") return "second-stage bootloader";
  if (p.label === "partition_table") return "partition table";
  if (p.type === 0){
    const app = p.project === "blufi_demo" ? "stock Oclean firmware " + p.version : p.project ? p.project + " " + p.version
      : p.blank ? "blank" : "no ESP-IDF app descriptor";
    return app + (p.running ? " · running" : "") + (p.next ? " · the next firmware update overwrites this" : "");
  }
  if (p.type === 1) return ["which app slot boots", "radio init data", "settings, factory and radio calibration, Wi-Fi and MQTT passwords, web UI password hash and login token"][p.sub] ?? "";
  if (p.type === 0x40) return "OEM pictures, voice clips and brushing records";
  return "";
}
function renderParts(){
  const tb = $("#partTable tbody"); tb.innerHTML = "";
  PARTS.regions.forEach((p, i) => {
    const act = !p.readable ? '<span class="sub">set a web UI password to copy it</span>'
      : `<a data-i="${i}"${dumping || otaBusy ? ' class="off"' : ""}>download</a>`;
    tb.insertAdjacentHTML("beforeend", `<tr><td><b>${esc(p.label)}</b><span class="sub">${[kind(p), hex(p.addr, 6), esc(what(p))].filter(Boolean).join(" · ")}</span></td>
      <td class="nowrap">${human(p.size)}</td><td>${act}</td></tr>`);
  });
  $$("#partTable a[data-i]").forEach(a => a.onclick = () => dump(PARTS.regions[a.dataset.i]));
  $("#partInfo").textContent = `${human(PARTS.flash_size)} flash, flash encryption ${PARTS.encrypted ? "on (the copies are the encrypted bytes)" : "off"}.`;
}
async function parts(){
  if (dumping || otaBusy) return;   // the table is up and showing the copy / the server is busy taking an update
  try { PARTS = await (await api("/api/parts", {cache:"no-store"})).json(); renderParts(); }
  catch(e){ $("#partTable tbody").innerHTML = '<tr><td colspan="3">cannot list the partitions</td></tr>'; }
}
// Fetch the region in 64 KB pieces as dump_res.py does, so the one server task stays
// free for the dashboard in between; a piece that fails or comes back short is asked
// for again, up to 3 times. Cancel aborts the piece in flight and any wait.
async function dump(p){
  if (dumping) return;
  if (otaBusy){ $("#partMsg").textContent = "a firmware update is in progress"; return; }
  const st = dumping = {stop: false, ac: null, wake: null}, bar = $("#partBar"), msg = $("#partMsg"), pieces = [];
  bar.hidden = false; bar.value = 0; $("#partCancel").hidden = false; renderParts();
  try {
    for (let off = 0; off < p.size; ){
      const n = Math.min(65536, p.size - off);
      let buf = null, again401 = true;
      for (let tries = 0; ; tries++){
        let r = null;
        const ac = st.ac = new AbortController(), t = setTimeout(() => ac.abort(), 20000);
        try {
          r = await fetch(`/api/res?part=${encodeURIComponent(p.label)}&off=${off}&len=${n}`, {cache:"no-store", signal:ac.signal});
          if (r.ok){ const b = await r.arrayBuffer(); if (b.byteLength === n) buf = b; }
        } catch(_){} finally { clearTimeout(t); }
        if (st.stop) throw new Error("cancelled");
        // Waited behind a Save that set a new password: the new cookie is in the jar by now (as in api()).
        if (r && r.status === 401 && again401){ again401 = false; tries--; continue; }
        if (r && r.status === 401) showLogin();
        if (r && r.status >= 400 && r.status < 500) throw new Error(await r.text() || "error " + r.status);
        if (buf) break;
        if (tries === 3) throw new Error(`stopped at ${hex(off, 6)}: the brush stopped answering. Try again.`);
        await new Promise(f => { st.wake = f; setTimeout(f, 1000 << tries); });
        if (st.stop) throw new Error("cancelled");
      }
      pieces.push(buf); off += n;
      bar.value = 100 * off / p.size; msg.textContent = `${p.label}: ${human(off)} of ${human(p.size)}`;
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(pieces, {type:"application/octet-stream"}));
    a.download = `oclean-${p.label}-${hex(p.addr, 6)}.bin`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    msg.textContent = `saved ${a.download} (${human(p.size)})`;
  } catch(e){ msg.textContent = e.message; }
  finally { dumping = null; bar.hidden = true; $("#partCancel").hidden = true; renderParts(); }
}
$("#partCancel").onclick = () => { if (dumping){ dumping.stop = true; dumping.ac?.abort(); dumping.wake?.(); } };

export const files = {open:parts};
export const firmware = {render(j){ $("#fwVer").value = j.metrics.app_version ?? ""; }};
