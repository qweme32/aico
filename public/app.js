"use strict";

const $ = (sel) => document.querySelector(sel);
const state = {
  settings: null,
  projects: [],
  current: null, // ProjectDetail
  candidate: null, // { svg, raw, task }
  selectedRefs: new Set(), // icon names chosen as references for the next generation
  identityRefs: new Set(), // icon names chosen for identity analysis
  refWeights: {}, // name -> influence 1-100 (default 100)
  tab: "generate",
  mode: "mono", // "mono" | "color"
};

// ---------- helpers ----------
async function api(path, opts = {}) {
  const res = await fetch(path, opts);
  const ct = res.headers.get("content-type") || "";
  const data = ct.includes("application/json") ? await res.json() : await res.text();
  if (!res.ok) throw new Error((data && data.error) || res.statusText || "Request failed");
  return data;
}

let toastTimer;
function toast(msg, kind = "ok") {
  const t = $("#toast");
  t.textContent = msg;
  t.className = `toast ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), 4000);
}

function svgBox(svgMarkup) {
  const div = document.createElement("div");
  div.className = "svg-box";
  div.innerHTML = svgMarkup;
  return div;
}

async function fetchSvg(id, name) {
  const res = await fetch(`/api/projects/${id}/icons/${encodeURIComponent(name)}`);
  return res.ok ? res.text() : "";
}

// ---------- settings ----------
async function loadSettings() {
  state.settings = await api("/api/settings");
  $("#model-badge").textContent = state.settings.model || "openai/gpt-5.5";
}

function openSettings() {
  const s = state.settings || {};
  $("#set-key").value = s.openrouterKey || "";
  $("#set-model").value = s.model || "openai/gpt-5.5";
  $("#set-temp").value = s.temperature ?? 0.7;
  $("#set-reasoning").value = s.reasoningEffort || "medium";
  $("#settings-status").textContent = "";
  $("#settings-modal").classList.remove("hidden");
}

async function saveSettings() {
  const patch = {
    openrouterKey: $("#set-key").value.trim(),
    model: $("#set-model").value.trim() || "openai/gpt-5.5",
    temperature: parseFloat($("#set-temp").value) || 0,
    reasoningEffort: $("#set-reasoning").value,
  };
  try {
    state.settings = await api("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    $("#model-badge").textContent = state.settings.model;
    $("#settings-modal").classList.add("hidden");
    toast("Settings saved");
  } catch (e) {
    $("#settings-status").textContent = e.message;
  }
}

// ---------- projects ----------
async function loadProjects() {
  state.projects = await api("/api/projects");
  renderProjectList();
}

function renderProjectList() {
  const ul = $("#project-list");
  ul.innerHTML = "";
  for (const p of state.projects) {
    const li = document.createElement("li");
    li.textContent = p.name;
    li.title = p.name;
    if (state.current && state.current.id === p.id) li.classList.add("active");
    li.onclick = () => selectProject(p.id);
    ul.appendChild(li);
  }
}

async function newProject() {
  const name = prompt("Project name:");
  if (!name || !name.trim()) return;
  const proj = await api("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  await loadProjects();
  selectProject(proj.id);
}

async function selectProject(id) {
  state.current = await api(`/api/projects/${id}`);
  state.candidate = null;
  // Default: every icon in the collection is selected as a reference, full influence.
  state.selectedRefs = new Set(state.current.icons);
  state.identityRefs = new Set(state.current.icons);
  state.refWeights = {};
  $("#empty-state").classList.add("hidden");
  $("#project-view").classList.remove("hidden");
  $("#tabs").classList.remove("hidden");
  $("#candidate").classList.add("hidden");
  renderProjectList();
  await renderAll();
}

// ---------- tabs ----------
const TABS = ["generate", "project", "export"];
function switchTab(name) {
  state.tab = name;
  for (const t of TABS) {
    $(`#page-${t}`).classList.toggle("hidden", t !== name);
    $(`#tab-${t}`).classList.toggle("active", t === name);
  }
}

// ---------- render ----------
async function renderAll() {
  const p = state.current;
  $("#project-name").textContent = p.name;
  switchTab(state.tab);
  await renderRefPicker();
  renderProjectPage();
  await renderCollection();
}

function renderProjectPage() {
  const p = state.current;
  $("#proj-name").value = p.name;
  $("#identity").value = p.identity || "";
  $("#identity-status").textContent = "";
  $("#overrides-status").textContent = "";
  const o = p.overrides || {};
  $("#ov-model").value = o.model || "";
  $("#ov-temp").value = typeof o.temperature === "number" ? o.temperature : "";
  $("#ov-reasoning").value = o.reasoningEffort || "";
  $("#stat-spent").textContent = "$" + (p.spent || 0).toFixed(5);
  $("#stat-requests").textContent = p.requests || 0;
  $("#stat-icons").textContent = p.icons.length;
  $("#icon-count").textContent = p.icons.length;
  $("#export-count").textContent = p.icons.length;
  updateIdentityBtn();
  renderIdentityPicker();
}

// Clickable icon picker for identity analysis (Project page).
async function renderIdentityPicker() {
  const grid = $("#idn-refs");
  grid.innerHTML = "";
  const names = state.current.icons;
  $("#idn-refs-empty").classList.toggle("hidden", names.length > 0);
  for (const name of names) {
    const cell = document.createElement("div");
    cell.className = "icon-cell pickable";
    if (state.identityRefs.has(name)) cell.classList.add("selected");
    cell.appendChild(svgBox(await fetchSvg(state.current.id, name)));
    const label = document.createElement("div");
    label.className = "name";
    label.textContent = name;
    label.title = name;
    cell.appendChild(label);
    cell.onclick = () => {
      if (state.identityRefs.has(name)) state.identityRefs.delete(name);
      else state.identityRefs.add(name);
      cell.classList.toggle("selected");
      $("#idn-refs-count").textContent = state.identityRefs.size;
    };
    grid.appendChild(cell);
  }
  $("#idn-refs-count").textContent = state.identityRefs.size;
}

// Clickable reference picker (Generate page).
async function renderRefPicker() {
  const grid = $("#gen-refs");
  const empty = $("#gen-refs-empty");
  grid.innerHTML = "";
  const names = state.current.icons;
  empty.classList.toggle("hidden", names.length > 0);
  for (const name of names) {
    const cell = document.createElement("div");
    cell.className = "icon-cell pickable";
    if (state.selectedRefs.has(name)) cell.classList.add("selected");
    cell.appendChild(svgBox(await fetchSvg(state.current.id, name)));
    const label = document.createElement("div");
    label.className = "name";
    label.textContent = name;
    label.title = name;
    cell.appendChild(label);

    // Influence slider (visible only while the cell is selected; CSS-gated).
    const weight = document.createElement("div");
    weight.className = "ref-weight";
    const range = document.createElement("input");
    range.type = "range";
    range.min = "1";
    range.max = "100";
    range.value = String(state.refWeights[name] ?? 100);
    const val = document.createElement("span");
    val.className = "ref-weight-val";
    val.textContent = range.value + "%";
    const stop = (e) => e.stopPropagation();
    range.addEventListener("click", stop);
    range.addEventListener("pointerdown", stop);
    range.addEventListener("input", (e) => {
      stop(e);
      state.refWeights[name] = parseInt(range.value, 10);
      val.textContent = range.value + "%";
    });
    weight.appendChild(val);
    weight.appendChild(range);
    cell.appendChild(weight);

    cell.onclick = () => {
      if (state.selectedRefs.has(name)) state.selectedRefs.delete(name);
      else state.selectedRefs.add(name);
      cell.classList.toggle("selected");
      updateRefCount();
    };
    grid.appendChild(cell);
  }
  updateRefCount();
}

function updateRefCount() {
  $("#gen-refs-count").textContent = state.selectedRefs.size;
}

// Icon collection grid with delete (Project page).
async function renderCollection() {
  const grid = $("#icons");
  grid.innerHTML = "";
  for (const name of state.current.icons) {
    const cell = document.createElement("div");
    cell.className = "icon-cell";
    cell.appendChild(svgBox(await fetchSvg(state.current.id, name)));
    const label = document.createElement("div");
    label.className = "name";
    label.textContent = name;
    label.title = name;
    cell.appendChild(label);
    const del = document.createElement("button");
    del.className = "del";
    del.textContent = "×";
    del.title = "Delete";
    del.onclick = () => deleteIcon(name);
    cell.appendChild(del);
    grid.appendChild(cell);
  }
}

async function deleteIcon(name) {
  await api(`/api/projects/${state.current.id}/icons/${encodeURIComponent(name)}`, {
    method: "DELETE",
  });
  await selectProject(state.current.id);
  switchTab("project");
}

async function saveName() {
  const name = $("#proj-name").value.trim();
  if (!name) return toast("Name required", "err");
  await api(`/api/projects/${state.current.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  state.current.name = name;
  $("#project-name").textContent = name;
  await loadProjects();
  toast("Renamed");
}

function updateIdentityBtn() {
  // Identity can only be generated when the field is empty (don't clobber edits).
  $("#btn-gen-identity").disabled = $("#identity").value.trim().length > 0;
}

function refreshSpend(fresh) {
  if (!fresh) return;
  state.current.spent = fresh.spent;
  state.current.requests = fresh.requests;
  $("#stat-spent").textContent = "$" + (fresh.spent || 0).toFixed(5);
  $("#stat-requests").textContent = fresh.requests || 0;
}

async function genIdentity() {
  const refs = [...state.identityRefs];
  if (!refs.length) return toast("Select at least one icon to analyze", "err");
  const btn = $("#btn-gen-identity");
  btn.disabled = true;
  $("#identity-status").textContent = `analyzing ${refs.length} icon(s)…`;
  try {
    const res = await api(`/api/projects/${state.current.id}/identity/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refs }),
    });
    $("#identity").value = res.identity;
    $("#identity-status").textContent = "drafted ✓ — review, then Save identity";
    try {
      refreshSpend(await api(`/api/projects/${state.current.id}`));
    } catch {
      /* non-fatal */
    }
  } catch (e) {
    $("#identity-status").textContent = e.message;
    toast(e.message, "err");
  } finally {
    updateIdentityBtn();
  }
}

async function saveIdentity() {
  const identity = $("#identity").value;
  await api(`/api/projects/${state.current.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity }),
  });
  state.current.identity = identity;
  $("#identity-status").textContent = "saved ✓";
  setTimeout(() => ($("#identity-status").textContent = ""), 2000);
}

async function saveOverrides() {
  const overrides = {};
  const model = $("#ov-model").value.trim();
  if (model) overrides.model = model;
  const temp = $("#ov-temp").value.trim();
  if (temp !== "") overrides.temperature = parseFloat(temp);
  const eff = $("#ov-reasoning").value;
  if (eff) overrides.reasoningEffort = eff;
  const next = await api(`/api/projects/${state.current.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ overrides }),
  });
  state.current.overrides = next.overrides || {};
  $("#overrides-status").textContent = "saved ✓";
  setTimeout(() => ($("#overrides-status").textContent = ""), 2000);
}

async function deleteProject() {
  if (!confirm(`Delete project "${state.current.name}" and all its icons?`)) return;
  await api(`/api/projects/${state.current.id}`, { method: "DELETE" });
  state.current = null;
  $("#project-view").classList.add("hidden");
  $("#tabs").classList.add("hidden");
  $("#empty-state").classList.remove("hidden");
  await loadProjects();
}

// ---------- collection upload ----------
async function uploadFiles(fileList) {
  if (!fileList || !fileList.length) return;
  const fd = new FormData();
  for (const f of fileList) fd.append("files", f);
  $("#ref-errors").textContent = "";
  try {
    const res = await api(`/api/projects/${state.current.id}/icons`, {
      method: "POST",
      body: fd,
    });
    if (res.errors && res.errors.length) $("#ref-errors").textContent = res.errors.join("\n");
    if (res.added && res.added.length) toast(`Added ${res.added.length} icon(s)`);
    await selectProject(state.current.id);
    switchTab("project");
  } catch (e) {
    $("#ref-errors").textContent = e.message;
  }
}

// ---------- generate ----------
function suggestName(task) {
  return (
    (task || "icon")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "icon"
  );
}

function genSize() {
  return parseInt($("#gen-size").value, 10) || 64;
}

// Influence weights for the currently selected references.
function refWeightsPayload() {
  const out = {};
  for (const name of state.selectedRefs) out[name] = state.refWeights[name] ?? 100;
  return out;
}

function setMode(mode) {
  state.mode = mode === "color" ? "color" : "mono";
  for (const btn of document.querySelectorAll("#gen-mode .seg-btn")) {
    btn.classList.toggle("active", btn.dataset.mode === state.mode);
  }
}

// ---- chat panel rendering ----
let chatEls = { reasoning: null, content: null };

function resetChat() {
  $("#chat-log").innerHTML = "";
  chatEls = { reasoning: null, content: null };
  $("#candidate-stage").textContent = "";
}

function chatStatus(msg) {
  const div = document.createElement("div");
  div.className = "chat-status";
  div.textContent = msg;
  $("#chat-log").appendChild(div);
  $("#candidate-stage").textContent = msg;
  scrollChat();
}

function chatBlock(kind) {
  if (chatEls[kind]) return chatEls[kind];
  const wrap = document.createElement("div");
  wrap.className = `chat-block ${kind}`;
  const head = document.createElement("div");
  head.className = "chat-block-head";
  head.textContent = kind === "reasoning" ? "🧠 reasoning" : "‹/› building SVG";
  const body = document.createElement("pre");
  body.className = "chat-block-body";
  wrap.appendChild(head);
  wrap.appendChild(body);
  $("#chat-log").appendChild(wrap);
  chatEls[kind] = body;
  return body;
}

function scrollChat() {
  const log = $("#chat-log");
  log.scrollTop = log.scrollHeight;
}

// Live elapsed-seconds counter shown in the loader during generation.
function startGenTimer() {
  stopGenTimer();
  const t0 = performance.now();
  state._timer = setInterval(() => {
    const el = $("#gen-timer");
    if (el) el.textContent = ((performance.now() - t0) / 1000).toFixed(1) + "s";
  }, 100);
}
function stopGenTimer() {
  if (state._timer) {
    clearInterval(state._timer);
    state._timer = null;
  }
}

function handleEvent(ev) {
  switch (ev.type) {
    case "status":
      chatStatus(ev.message);
      break;
    case "request": {
      // First block: what aico actually sends to the model (collapsed by default).
      const wrap = document.createElement("details");
      wrap.className = "chat-block system";
      const head = document.createElement("summary");
      head.className = "chat-block-head";
      head.textContent = "📤 aico → gpt — request payload";
      const body = document.createElement("pre");
      body.className = "chat-block-body";
      body.textContent = ev.prompt || "";
      wrap.appendChild(head);
      wrap.appendChild(body);
      $("#chat-log").appendChild(wrap);
      scrollChat();
      break;
    }
    case "reasoning": {
      const el = chatBlock("reasoning");
      el.textContent += ev.delta;
      $("#candidate-stage").textContent = "thinking…";
      scrollChat();
      break;
    }
    case "content": {
      const el = chatBlock("content");
      el.textContent += ev.delta;
      $("#candidate-stage").textContent = "writing SVG…";
      scrollChat();
      break;
    }
    case "done": {
      stopGenTimer();
      state.candidate = { svg: ev.svg, raw: ev.raw, task: state._task, mode: state.mode };
      $("#candidate-svg").innerHTML = ev.svg;
      $("#candidate-raw").textContent = ev.raw;
      const m = ev.meta || {};
      const rows = [];
      if (typeof m.elapsedMs === "number") rows.push(["time", `${(m.elapsedMs / 1000).toFixed(1)}s`]);
      if (typeof m.cost === "number") rows.push(["cost", `$${m.cost.toFixed(5)}`]);
      if (typeof m.totalTokens === "number") rows.push(["tokens", String(m.totalTokens)]);
      $("#candidate-stage").innerHTML =
        `<div class="gen-meta"><div class="gen-meta-row done">done ✓</div>` +
        rows.map(([k, v]) => `<div class="gen-meta-row"><span>${k}</span><b>${v}</b></div>`).join("") +
        `</div>`;
      chatStatus("done ✓ · " + rows.map(([k, v]) => `${k} ${v}`).join(" · "));
      if (!$("#candidate-name").value.trim()) $("#candidate-name").value = suggestName(state._task);
      scrollChat();
      break;
    }
    case "error":
      chatStatus("⚠ " + ev.message);
      toast(ev.message, "err");
      break;
  }
}

async function generate(body) {
  const btns = ["#btn-generate", "#btn-regenerate", "#btn-regenerate-feedback", "#btn-approve"];
  btns.forEach((b) => ($(b).disabled = true));
  state._task = body.task;
  state.candidate = null;
  $("#candidate").classList.remove("hidden");
  $("#candidate-svg").innerHTML =
    `<div class="gen-loader"><span class="gen-loader-glyph">✦</span><span class="gen-timer" id="gen-timer">0.0s</span></div>`;
  $("#chat-spinner").classList.remove("hidden");
  resetChat();
  $("#gen-status").textContent = "generating…";
  startGenTimer();
  $("#candidate").scrollIntoView({ behavior: "smooth", block: "nearest" });

  try {
    const res = await fetch(`/api/projects/${state.current.id}/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok || !res.body) {
      const txt = await res.text();
      throw new Error(txt || res.statusText);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const line = chunk.trim();
        if (!line.startsWith("data:")) continue;
        try {
          handleEvent(JSON.parse(line.slice(5).trim()));
        } catch (e) {
          console.warn("[gen] bad event", e, line);
        }
      }
    }
  } catch (e) {
    toast(e.message, "err");
    chatStatus("⚠ " + e.message);
  } finally {
    stopGenTimer();
    $("#chat-spinner").classList.add("hidden");
    $("#gen-status").textContent = "";
    btns.forEach((b) => ($(b).disabled = false));
    // Refresh spend stats after the request settles.
    try {
      refreshSpend(await api(`/api/projects/${state.current.id}`));
    } catch {
      /* non-fatal */
    }
  }
}

async function startGenerate() {
  const task = $("#task").value.trim();
  if (!task) return toast("Enter a task first", "err");
  $("#candidate-name").value = "";
  $("#decline-comment").value = "";
  await generate({
    task,
    refs: [...state.selectedRefs],
    refWeights: refWeightsPayload(),
    size: genSize(),
    mode: state.mode,
  });
}

async function regenerate(withFeedback) {
  const c = state.candidate;
  if (!c) return;
  const body = {
    task: c.task,
    refs: [...state.selectedRefs],
    refWeights: refWeightsPayload(),
    size: genSize(),
    mode: state.mode,
  };
  if (withFeedback) {
    const comment = $("#decline-comment").value.trim();
    if (!comment) return toast("Add feedback first", "err");
    body.comment = comment;
    body.previousSvg = c.svg;
  }
  await generate(body);
}

async function approve() {
  const c = state.candidate;
  if (!c) return;
  const name = $("#candidate-name").value.trim();
  if (!name) return toast("Enter an icon name", "err");
  try {
    await api(`/api/projects/${state.current.id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, svg: c.svg, mode: c.mode }),
    });
    toast(`Approved "${name}" → added to collection`);
    $("#candidate").classList.add("hidden");
    state.candidate = null;
    await selectProject(state.current.id); // reloads collection; new icon usable as a reference
  } catch (e) {
    toast(e.message, "err");
  }
}

// ---------- export ----------
function exportCollection(format) {
  window.location.href = `/api/projects/${state.current.id}/export?format=${format}`;
}

// ---------- wiring ----------
function wire() {
  $("#btn-settings").onclick = openSettings;
  $("#btn-settings-cancel").onclick = () => $("#settings-modal").classList.add("hidden");
  $("#btn-settings-save").onclick = saveSettings;
  $("#btn-new-project").onclick = newProject;

  $("#tab-generate").onclick = () => switchTab("generate");
  $("#tab-project").onclick = () => switchTab("project");
  $("#tab-export").onclick = () => switchTab("export");

  $("#btn-save-name").onclick = saveName;
  $("#btn-delete-project").onclick = deleteProject;
  $("#btn-save-identity").onclick = saveIdentity;
  $("#btn-gen-identity").onclick = genIdentity;
  $("#identity").addEventListener("input", updateIdentityBtn);
  $("#idn-refs-all").onclick = () => {
    state.identityRefs = new Set(state.current.icons);
    renderIdentityPicker();
  };
  $("#idn-refs-none").onclick = () => {
    state.identityRefs.clear();
    renderIdentityPicker();
  };
  $("#btn-save-overrides").onclick = saveOverrides;

  for (const btn of document.querySelectorAll("#gen-mode .seg-btn")) {
    btn.onclick = () => setMode(btn.dataset.mode);
  }

  $("#btn-generate").onclick = startGenerate;
  $("#btn-regenerate").onclick = () => regenerate(false);
  $("#btn-regenerate-feedback").onclick = () => regenerate(true);
  $("#btn-approve").onclick = approve;

  $("#gen-refs-all").onclick = () => {
    state.selectedRefs = new Set(state.current.icons);
    renderRefPicker();
  };
  $("#gen-refs-none").onclick = () => {
    state.selectedRefs.clear();
    renderRefPicker();
  };

  $("#btn-export-svg").onclick = () => exportCollection("svg");
  $("#btn-export-iconify").onclick = () => exportCollection("iconify");

  $("#file-input").onchange = (e) => uploadFiles(e.target.files);

  const dz = $("#dropzone");
  ["dragenter", "dragover"].forEach((ev) =>
    dz.addEventListener(ev, (e) => {
      e.preventDefault();
      dz.classList.add("drag");
    }),
  );
  ["dragleave", "drop"].forEach((ev) =>
    dz.addEventListener(ev, (e) => {
      e.preventDefault();
      dz.classList.remove("drag");
    }),
  );
  dz.addEventListener("drop", (e) => uploadFiles(e.dataTransfer.files));
}

// ---------- boot ----------
(async function () {
  wire();
  try {
    await loadSettings();
    await loadProjects();
    if (!state.settings.openrouterKey) {
      toast("Set your OpenRouter API key in Settings", "err");
      openSettings();
    }
  } catch (e) {
    toast(e.message, "err");
  }
})();
