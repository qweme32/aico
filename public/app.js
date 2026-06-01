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
  models: [], // preset ModelInfo list from /api/models
  genModel: "", // per-generation model override ("" = inherit project/global)
  count: 1, // parallel generations (1-4)
  lanes: [], // active generation lanes
  selected: null, // index of chosen lane
  proto: null, // prototype sketch pad state
  _setModel: "", // pending global model (settings modal)
  _ovModel: "", // pending project override model
  _setReasoning: "medium", // pending global reasoning effort
  _ovReasoning: "", // pending project override reasoning ("" = inherit)
};

const REASONING_OPTS = [
  { id: "low", label: "Low", desc: "fast" },
  { id: "medium", label: "Medium", desc: "balanced" },
  { id: "high", label: "High", desc: "deep" },
];
const STYLE_OPTS = [
  { id: "mono", label: "Monochrome", desc: "currentColor" },
  { id: "color", label: "Color", desc: "full palette" },
];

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

// ---------- model picker (custom dropdown) ----------
function modelById(id) {
  return (state.models || []).find((m) => m.id === id);
}
function fmtPrice(m) {
  return m && m.priceIn != null ? `$${m.priceIn} / $${m.priceOut}` : "—";
}
function metaHtml(m) {
  return (
    `<span class="mpick-meta">` +
    `<span class="spd spd-${m.speed}">${m.speed}</span>` +
    `<span class="prc">${fmtPrice(m)}</span>` +
    `</span>`
  );
}

// opts: { value, allowInherit, resolved (id shown for "inherit"), onSelect(id) }
function renderModelPicker(container, opts) {
  if (!container) return;
  let value = opts.value || "";
  container.className = "mpick";
  container.innerHTML = "";

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "mpick-trigger";
  const menu = document.createElement("div");
  menu.className = "mpick-menu hidden";

  const items = [];
  if (opts.allowInherit) {
    const r = modelById(opts.resolved);
    items.push({ id: "", label: `Inherit${r ? ` · ${r.label}` : ""}`, inherit: true, ref: r });
  }
  for (const m of state.models) items.push(m);

  function paintTrigger() {
    const m = modelById(value) || (value === "" ? modelById(opts.resolved) : null);
    const name = value === "" ? `Inherit${m ? ` · ${m.label}` : ""}` : m ? m.label : value;
    trigger.innerHTML =
      `<span class="mpick-name">${name}</span>` +
      (m ? metaHtml(m) : "") +
      `<span class="mpick-caret">▾</span>`;
  }
  function paintMenu() {
    menu.innerHTML = "";
    for (const o of items) {
      const item = document.createElement("div");
      item.className = "mpick-item" + ((o.id || "") === (value || "") ? " sel" : "");
      if (o.inherit) {
        item.innerHTML =
          `<span class="mpick-name">${o.label}</span>` + (o.ref ? metaHtml(o.ref) : "");
      } else {
        item.innerHTML = `<span class="mpick-name">${o.label}</span>` + metaHtml(o);
      }
      item.onclick = () => {
        value = o.id;
        paintTrigger();
        paintMenu();
        close();
        opts.onSelect(o.id);
      };
      menu.appendChild(item);
    }
  }
  const outside = (e) => {
    if (!container.contains(e.target)) close();
  };
  function open() {
    menu.classList.remove("hidden");
    trigger.classList.add("open");
    document.addEventListener("click", outside);
  }
  function close() {
    menu.classList.add("hidden");
    trigger.classList.remove("open");
    document.removeEventListener("click", outside);
  }
  trigger.onclick = (e) => {
    e.stopPropagation();
    menu.classList.contains("hidden") ? open() : close();
  };

  paintTrigger();
  paintMenu();
  container.appendChild(trigger);
  container.appendChild(menu);
}

async function loadModels() {
  try {
    state.models = await api("/api/models");
  } catch {
    state.models = [];
  }
}

// OpenRouter key balance shown in the topbar; refreshed after each generation.
async function loadCredits() {
  const el = $("#credits-badge");
  try {
    const c = await api("/api/credits");
    if (c && typeof c.remaining === "number") {
      el.textContent = `$${c.remaining.toFixed(2)}`;
      el.title = `OpenRouter balance — $${c.remaining.toFixed(4)} left (used $${(c.usage || 0).toFixed(2)})`;
      el.classList.toggle("low", c.remaining < 1);
      el.classList.remove("hidden");
    } else {
      el.classList.add("hidden");
    }
  } catch {
    el.classList.add("hidden");
  }
}

// Model the generation inherits when no per-request override is set.
function inheritedModel() {
  const o = state.current && state.current.overrides;
  return (o && o.model) || (state.settings && state.settings.model) || "openai/gpt-5.5";
}

// Generic pretty dropdown for simple option lists (reasoning, style).
// opts: { value, options:[{id,label,desc}], allowInherit, inheritLabel, onSelect }
function renderSelect(container, opts) {
  if (!container) return;
  let value = opts.value ?? "";
  container.className = "mpick";
  container.innerHTML = "";
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "mpick-trigger";
  const menu = document.createElement("div");
  menu.className = "mpick-menu hidden";

  const items = [];
  if (opts.allowInherit) {
    const r = opts.options.find((o) => o.id === opts.resolved);
    items.push({ id: "", label: opts.inheritLabel || "Inherit", desc: r ? r.label : "" });
  }
  for (const o of opts.options) items.push(o);

  const optOf = (v) => items.find((x) => (x.id || "") === (v || ""));
  function paintTrigger() {
    const o = optOf(value) || {};
    trigger.innerHTML =
      `<span class="mpick-name">${o.label ?? value}</span>` +
      (o.desc ? `<span class="mpick-desc">${o.desc}</span>` : "") +
      `<span class="mpick-caret">▾</span>`;
  }
  function paintMenu() {
    menu.innerHTML = "";
    for (const o of items) {
      const it = document.createElement("div");
      it.className = "mpick-item" + ((o.id || "") === (value || "") ? " sel" : "");
      it.innerHTML =
        `<span class="mpick-name">${o.label}</span>` +
        (o.desc ? `<span class="mpick-desc">${o.desc}</span>` : "");
      it.onclick = () => {
        value = o.id;
        paintTrigger();
        paintMenu();
        close();
        opts.onSelect(o.id);
      };
      menu.appendChild(it);
    }
  }
  const outside = (e) => {
    if (!container.contains(e.target)) close();
  };
  function open() {
    menu.classList.remove("hidden");
    trigger.classList.add("open");
    document.addEventListener("click", outside);
  }
  function close() {
    menu.classList.add("hidden");
    trigger.classList.remove("open");
    document.removeEventListener("click", outside);
  }
  trigger.onclick = (e) => {
    e.stopPropagation();
    menu.classList.contains("hidden") ? open() : close();
  };
  paintTrigger();
  paintMenu();
  container.appendChild(trigger);
  container.appendChild(menu);
}

// Named picker renderers — re-callable so inherited labels stay fresh.
function renderGenModelPicker() {
  renderModelPicker($("#gen-model-picker"), {
    value: state.genModel,
    allowInherit: true,
    resolved: inheritedModel(),
    onSelect: (v) => (state.genModel = v),
  });
}
function renderGenStylePicker() {
  renderSelect($("#gen-style-picker"), {
    value: state.mode,
    options: STYLE_OPTS,
    onSelect: (v) => (state.mode = v),
  });
}
function renderOvPickers() {
  renderModelPicker($("#ov-model-picker"), {
    value: state._ovModel,
    allowInherit: true,
    resolved: (state.settings && state.settings.model) || "openai/gpt-5.5",
    onSelect: (v) => (state._ovModel = v),
  });
  renderSelect($("#ov-reasoning-picker"), {
    value: state._ovReasoning,
    options: REASONING_OPTS,
    allowInherit: true,
    resolved: (state.settings && state.settings.reasoningEffort) || "medium",
    onSelect: (v) => (state._ovReasoning = v),
  });
}

// ---------- settings ----------
async function loadSettings() {
  state.settings = await api("/api/settings");
  $("#model-badge").textContent = state.settings.model || "openai/gpt-5.5";
}

function openSettings() {
  const s = state.settings || {};
  $("#set-key").value = s.openrouterKey || "";
  state._setModel = s.model || "openai/gpt-5.5";
  renderModelPicker($("#set-model-picker"), {
    value: state._setModel,
    allowInherit: false,
    onSelect: (v) => (state._setModel = v),
  });
  $("#set-temp").value = s.temperature ?? 0.7;
  state._setReasoning = s.reasoningEffort || "medium";
  renderSelect($("#set-reasoning-picker"), {
    value: state._setReasoning,
    options: REASONING_OPTS,
    onSelect: (v) => (state._setReasoning = v),
  });
  $("#settings-status").textContent = "";
  $("#settings-modal").classList.remove("hidden");
}

async function saveSettings() {
  const patch = {
    openrouterKey: $("#set-key").value.trim(),
    model: state._setModel || "openai/gpt-5.5",
    temperature: parseFloat($("#set-temp").value) || 0,
    reasoningEffort: state._setReasoning || "medium",
  };
  try {
    state.settings = await api("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    $("#model-badge").textContent = state.settings.model;
    $("#settings-modal").classList.add("hidden");
    loadCredits(); // key may have changed
    // Global changed → refresh dependent inherit labels.
    if (state.current) {
      renderOvPickers();
      renderGenModelPicker();
    }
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
  state.genModel = "";
  protoClear();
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
  // Refresh the gen model picker so its "Inherit · X" label reflects latest parent.
  if (name === "generate" && state.current) renderGenModelPicker();
}

// ---------- render ----------
async function renderAll() {
  const p = state.current;
  $("#project-name").textContent = p.name;
  switchTab(state.tab);
  renderGenStylePicker();
  renderGenModelPicker();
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
  state._ovModel = o.model || "";
  state._ovReasoning = o.reasoningEffort || "";
  renderOvPickers();
  $("#ov-temp").value = typeof o.temperature === "number" ? o.temperature : "";
  $("#stat-spent").textContent = "$" + (p.spent || 0).toFixed(5);
  $("#stat-requests").textContent = p.requests || 0;
  $("#stat-icons").textContent = p.icons.length;
  $("#icon-count").textContent = p.icons.length;
  $("#export-count").textContent = p.icons.length;
  $("#export-prefix").placeholder = p.id;
  updateExportFname();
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
  const model = (state._ovModel || "").trim();
  if (model) overrides.model = model;
  const temp = $("#ov-temp").value.trim();
  if (temp !== "") overrides.temperature = parseFloat(temp);
  const eff = state._ovReasoning;
  if (eff) overrides.reasoningEffort = eff;
  const next = await api(`/api/projects/${state.current.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ overrides }),
  });
  state.current.overrides = next.overrides || {};
  renderGenModelPicker(); // project override changed → refresh gen inherit label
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

// ---- parallel generation lanes ----
function setCount(n) {
  state.count = Math.min(4, Math.max(1, n));
  for (const b of document.querySelectorAll("#gen-count .seg-btn")) {
    b.classList.toggle("active", +b.dataset.n === state.count);
  }
}

function baseBody(task) {
  const b = {
    task,
    refs: [...state.selectedRefs],
    refWeights: refWeightsPayload(),
    size: genSize(),
    mode: state.mode,
    model: state.genModel,
  };
  const proto = protoDataUrl();
  if (proto) b.prototype = proto;
  return b;
}

// ---- prototype sketch pad ----
function initProto() {
  const cv = $("#proto-canvas");
  if (!cv) return;
  const ctx = cv.getContext("2d");
  const fillBg = () => {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, cv.width, cv.height);
  };
  fillBg();
  const p = { cv, ctx, fillBg, drawn: false, tool: "pen", size: 4, drawing: false, last: null };
  state.proto = p;

  const at = (e) => {
    const r = cv.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (cv.width / r.width), y: (e.clientY - r.top) * (cv.height / r.height) };
  };
  const ink = () => (p.tool === "eraser" ? "#ffffff" : "#111111");
  const dot = (q) => {
    ctx.fillStyle = ink();
    ctx.beginPath();
    ctx.arc(q.x, q.y, p.size / 2, 0, Math.PI * 2);
    ctx.fill();
    if (p.tool !== "eraser") p.drawn = true;
  };
  const seg = (a, b) => {
    ctx.strokeStyle = ink();
    ctx.lineWidth = p.size;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    if (p.tool !== "eraser") p.drawn = true;
  };
  cv.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    cv.setPointerCapture(e.pointerId);
    p.drawing = true;
    p.last = at(e);
    dot(p.last);
  });
  cv.addEventListener("pointermove", (e) => {
    if (!p.drawing) return;
    const q = at(e);
    seg(p.last, q);
    p.last = q;
  });
  const stop = () => (p.drawing = false);
  cv.addEventListener("pointerup", stop);
  cv.addEventListener("pointercancel", stop);
}
function setProtoTool(t) {
  if (!state.proto) return;
  state.proto.tool = t;
  for (const b of document.querySelectorAll("#proto-tool .seg-btn"))
    b.classList.toggle("active", b.dataset.tool === t);
}
function protoClear() {
  const p = state.proto;
  if (!p) return;
  p.fillBg();
  p.drawn = false;
}
function protoDataUrl() {
  const p = state.proto;
  return p && p.drawn ? p.cv.toDataURL("image/png") : null;
}

function laneMetaText(m) {
  const p = [];
  if (typeof m.elapsedMs === "number") p.push(`${(m.elapsedMs / 1000).toFixed(1)}s`);
  if (typeof m.cost === "number") p.push(`$${m.cost.toFixed(5)}`);
  if (typeof m.totalTokens === "number") p.push(`${m.totalTokens} tok`);
  return p.join(" · ");
}

function laneBlock(lane, kind) {
  if (lane.el.blocks[kind]) return lane.el.blocks[kind];
  const wrap = document.createElement("div");
  wrap.className = `chat-block ${kind}`;
  const head = document.createElement("div");
  head.className = "chat-block-head";
  head.textContent = kind === "reasoning" ? "🧠 reasoning" : "‹/› building SVG";
  const body = document.createElement("pre");
  body.className = "chat-block-body";
  wrap.appendChild(head);
  wrap.appendChild(body);
  lane.el.log.appendChild(wrap);
  lane.el.blocks[kind] = body;
  return body;
}

function laneEvent(lane, ev) {
  const el = lane.el;
  switch (ev.type) {
    case "status":
      el.phase.textContent = ev.message || "";
      break;
    case "request": {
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
      el.log.appendChild(wrap);
      break;
    }
    case "reasoning":
      laneBlock(lane, "reasoning").textContent += ev.delta;
      el.phase.textContent = "thinking…";
      el.log.scrollTop = el.log.scrollHeight;
      break;
    case "content":
      laneBlock(lane, "content").textContent += ev.delta;
      el.phase.textContent = "writing SVG…";
      el.log.scrollTop = el.log.scrollHeight;
      break;
    case "done":
      laneDone(lane, ev);
      break;
    case "error":
      laneError(lane, ev.message);
      break;
  }
}

function laneDone(lane, ev) {
  stopLaneTimer(lane);
  lane.status = "done";
  lane.svg = ev.svg;
  lane.raw = ev.raw;
  lane.meta = ev.meta || {};
  lane.el.preview.innerHTML = ev.svg;
  lane.el.phase.innerHTML = `<span class="lane-done">done ✓</span> ${laneMetaText(lane.meta)}`;
  lane.el.time.textContent = "";
  lane.el.card.classList.add("ready");
  lane.el.pick.disabled = false;
  lane.el.pick.textContent = "Select";
  // Single lane → auto-select.
  if (state.lanes.length === 1 && state.selected == null) selectLane(0);
}

function laneError(lane, msg) {
  stopLaneTimer(lane);
  lane.status = "error";
  lane.el.preview.innerHTML = `<div class="lane-err">⚠</div>`;
  lane.el.phase.textContent = "error: " + (msg || "failed");
  lane.el.card.classList.add("failed");
  lane.el.pick.textContent = "failed";
}

function startLaneTimer(lane) {
  lane._t0 = performance.now();
  lane._timer = setInterval(() => {
    if (lane.el.time) lane.el.time.textContent = ((performance.now() - lane._t0) / 1000).toFixed(1) + "s";
  }, 100);
}
function stopLaneTimer(lane) {
  if (lane._timer) {
    clearInterval(lane._timer);
    lane._timer = null;
  }
}

function buildLaneCard(lane) {
  const card = document.createElement("div");
  card.className = "lane";
  card.dataset.i = lane.i;
  card.innerHTML =
    `<div class="lane-prev svg-box"><div class="gen-loader"><span class="gen-loader-glyph">✦</span></div></div>` +
    `<div class="lane-bar"><span class="lane-tag">#${lane.i + 1}</span>` +
    `<span class="lane-phase">queued…</span><span class="lane-time">0.0s</span></div>` +
    `<details class="lane-act"><summary class="chat-block-head">model activity</summary>` +
    `<div class="lane-log chat-log"></div></details>` +
    `<button class="lane-pick ghost" disabled>…</button>`;
  lane.el = {
    card,
    preview: card.querySelector(".lane-prev"),
    phase: card.querySelector(".lane-phase"),
    time: card.querySelector(".lane-time"),
    log: card.querySelector(".lane-log"),
    pick: card.querySelector(".lane-pick"),
    blocks: {},
  };
  const sel = () => selectLane(lane.i);
  lane.el.pick.onclick = (e) => {
    e.stopPropagation();
    sel();
  };
  lane.el.preview.onclick = sel;
  return card;
}

function selectLane(i) {
  const lane = state.lanes[i];
  if (!lane || lane.status !== "done") return;
  state.selected = i;
  state.candidate = { svg: lane.svg, raw: lane.raw, task: state._task, mode: lane.mode, model: lane.model };
  for (const l of state.lanes) l.el.card.classList.toggle("sel", l.i === i);
  $("#candidate-controls").classList.remove("hidden");
  $("#candidate-svg").innerHTML = lane.svg;
  $("#candidate-raw").textContent = lane.raw;
  if (!$("#candidate-name").value.trim()) $("#candidate-name").value = suggestName(state._task);
  $("#candidate-controls").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function runLane(lane, body) {
  startLaneTimer(lane);
  lane.el.phase.textContent = "sending…";
  try {
    const res = await fetch(`/api/projects/${state.current.id}/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok || !res.body) throw new Error((await res.text()) || res.statusText);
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
          laneEvent(lane, JSON.parse(line.slice(5).trim()));
        } catch {
          /* ignore bad event */
        }
      }
    }
    if (lane.status === "run") laneError(lane, "no result");
  } catch (e) {
    laneError(lane, e.message);
  } finally {
    stopLaneTimer(lane);
  }
}

async function generateBatch(body, countOverride) {
  const n = countOverride || state.count;
  const btns = ["#btn-generate", "#btn-regenerate", "#btn-regenerate-feedback", "#btn-approve"];
  btns.forEach((b) => ($(b).disabled = true));
  state._task = body.task;
  state.candidate = null;
  state.selected = null;
  state.lanes = [];
  $("#candidate").classList.remove("hidden");
  $("#candidate-controls").classList.add("hidden");
  $("#candidate-name").value = "";

  const grid = $("#gen-results");
  grid.innerHTML = "";
  grid.dataset.n = n;
  for (let i = 0; i < n; i++) {
    const lane = { i, status: "run", svg: null, raw: null, meta: null, mode: body.mode, model: body.model };
    grid.appendChild(buildLaneCard(lane));
    state.lanes.push(lane);
  }
  $("#gen-status").textContent = `generating ${n}…`;
  $("#candidate").scrollIntoView({ behavior: "smooth", block: "nearest" });

  await Promise.all(state.lanes.map((lane) => runLane(lane, { ...body })));

  $("#gen-status").textContent = "";
  btns.forEach((b) => ($(b).disabled = false));
  try {
    refreshSpend(await api(`/api/projects/${state.current.id}`));
  } catch {
    /* non-fatal */
  }
  loadCredits(); // balance changed after spending
}

async function startGenerate() {
  const task = $("#task").value.trim();
  if (!task) return toast("Enter a task first", "err");
  $("#decline-comment").value = "";
  await generateBatch(baseBody(task));
}

async function regenerate(withFeedback) {
  const task = state._task || $("#task").value.trim();
  if (!task) return toast("Enter a task first", "err");
  const body = baseBody(task);
  if (withFeedback) {
    const c = state.candidate;
    if (!c) return toast("Select a variant first", "err");
    const comment = $("#decline-comment").value.trim();
    if (!comment) return toast("Add feedback first", "err");
    body.comment = comment;
    body.previousSvg = c.svg;
    // Iterating one chosen variant → produce a single result, not the full batch.
    return generateBatch(body, 1);
  }
  await generateBatch(body);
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
function exportPrefix() {
  return ($("#export-prefix").value.trim() || state.current.id);
}
function exportCollection(format) {
  const prefix = encodeURIComponent(exportPrefix());
  window.location.href = `/api/projects/${state.current.id}/export?format=${format}&prefix=${prefix}`;
}
// Live filename preview as the user types the prefix.
function updateExportFname() {
  const slug = exportPrefix()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "project";
  $("#export-fname").textContent = `${slug}.aico-<timestamp>.json`;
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

  for (const b of document.querySelectorAll("#gen-count .seg-btn")) {
    b.onclick = () => setCount(+b.dataset.n);
  }

  for (const b of document.querySelectorAll("#proto-tool .seg-btn")) {
    b.onclick = () => setProtoTool(b.dataset.tool);
  }
  $("#proto-size").oninput = (e) => {
    if (state.proto) state.proto.size = +e.target.value;
  };
  $("#proto-clear").onclick = protoClear;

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
  $("#export-prefix").addEventListener("input", updateExportFname);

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
  initProto();
  try {
    await loadSettings();
    await loadModels();
    loadCredits();
    await loadProjects();
    if (!state.settings.openrouterKey) {
      toast("Set your OpenRouter API key in Settings", "err");
      openSettings();
    }
  } catch (e) {
    toast(e.message, "err");
  }
})();
