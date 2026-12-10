/* =========================================================
 * 頭份客家文化生活地圖 — 電子地圖編輯器
 * 使用 MapLibre GL JS；圖層由 layers 資料夾動態載入
 * ========================================================= */
'use strict';

const API = {
  layers: '/api/layers',
  legends: '/api/legends',
  upload: '/api/upload',
  saveLayer: '/api/save-layer',
};

const CATEGORIES = [
  { id: 'heritage', name: '客家建築・古蹟', icon: '🏯', color: '#8e3b2f' },
  { id: 'temple',   name: '宗教信仰・廟宇', icon: '🛕', color: '#c0392b' },
  { id: 'food',     name: '客家美食',       icon: '🍲', color: '#e67e22' },
  { id: 'festival', name: '節慶活動',       icon: '🏮', color: '#d81b60' },
  { id: 'art',      name: '藝文・展演場館', icon: '🎭', color: '#6a1b9a' },
  { id: 'craft',    name: '傳統工藝・產業', icon: '🧵', color: '#1f3a68' },
  { id: 'nature',   name: '自然景觀・步道', icon: '🌳', color: '#2e7d32' },
  { id: 'life',     name: '生活機能・商圈', icon: '🛍️', color: '#00838f' },
  { id: 'other',    name: '其他',           icon: '📍', color: '#5d4037' },
];

const DEFAULT_CONFIG = {
  title: '頭份客家文化生活地圖',
  subtitle: '苗栗縣頭份市 · 電子地圖編輯器',
  center: [120.912, 24.684],
  zoom: 13, minZoom: 11, maxZoom: 19,
  maxBounds: [[120.79, 24.59], [121.03, 24.76]],
  boundaryFile: 'data/boundary.geojson',
  restrictToBoundary: true,
};

const GROUP_RANK = { base: 0, terrain: 1, overlay: 2, buildings3d: 3 };

let map;
const state = {
  config: DEFAULT_CONFIG,
  layers: [],            // 目前載入的圖層定義
  layerState: {},        // 依檔案路徑記錄 {visible, opacity, exaggeration}
  layerSig: '',
  legends: { type: 'FeatureCollection', features: [] },
  markers: new Map(),
  selectedId: null,
  editing: null,
  addMode: false,
  movingId: null,
  uploading: 0,
  catFilter: null,
  boundary: null,
  streetViewEnabled: false,
  svMarker: null,
  serverOK: true,
  popupLayersBound: new Set(),
  nav: { start: null, end: null, pick: null, results: null, mode: 'car', routeIdx: 0, markers: {}, seq: 0 },
};

/* ---------------- 工具函式 ---------------- */
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const catOf = (id) => CATEGORIES.find((c) => c.id === id) || CATEGORIES[CATEGORIES.length - 1];
const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');
const basename = (p) => p.split('/').pop().replace(/\.(geo)?json$/i, '');
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString('zh-TW', { hour12: false }) : '—');
const fmtSize = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.ceil(b / 1024) + ' KB');

async function fetchJSON(url, opts) {
  const r = await fetch(url, opts);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

let toastTimer;
function toast(msg, type = '') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast show ' + type;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = 'toast ' + type), 3200);
}

function showBanner(html) {
  const b = $('#banner');
  b.innerHTML = html;
  b.classList.toggle('hidden', !html);
}

function youtubeId(url) {
  const m = String(url).match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/))([\w-]{11})/);
  return m ? m[1] : null;
}

/* 點是否在多邊形內（射線法） */
function inRing(pt, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function inPolygon(pt, rings) {
  if (!inRing(pt, rings[0])) return false;
  for (let k = 1; k < rings.length; k++) if (inRing(pt, rings[k])) return false;
  return true;
}
function inBoundary(lngLat) {
  const pt = Array.isArray(lngLat) ? lngLat : [lngLat.lng, lngLat.lat];
  const [[w, s], [e, n]] = state.config.maxBounds;
  if (pt[0] < w || pt[0] > e || pt[1] < s || pt[1] > n) return false;
  if (!state.config.restrictToBoundary || !state.boundary) return true;
  const feats = state.boundary.features || [state.boundary];
  return feats.some((f) => {
    const g = f.geometry || f;
    if (g.type === 'Polygon') return inPolygon(pt, g.coordinates);
    if (g.type === 'MultiPolygon') return g.coordinates.some((p) => inPolygon(pt, p));
    return false;
  });
}
function ringArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]);
  return a / 2; // >0 代表逆時針
}

/* ---------------- 初始化 ---------------- */
document.addEventListener('DOMContentLoaded', init);

async function init() {
  try {
    state.config = Object.assign({}, DEFAULT_CONFIG, await fetchJSON('config.json?t=' + Date.now()));
  } catch (e) { /* 使用預設值 */ }
  document.title = state.config.title;
  $('#appTitle').textContent = state.config.title;
  $('#appSubtitle').textContent = state.config.subtitle;

  if (location.protocol === 'file:') {
    showBanner('⚠️ 請關閉此頁面，改用資料夾中的 <b>「啟動地圖.bat」</b> 開啟地圖，才能讀取圖層資料夾並儲存圖例。');
  }

  // 線上瀏覽模式（例如 GitHub Pages）：沒有本機伺服器，改讀 layers/_index.json，圖例唯讀
  state.staticMode = await detectStaticMode();
  if (state.staticMode) {
    document.body.classList.add('readonly');
    $('#appSubtitle').textContent = state.config.subtitle.replace('電子地圖編輯器', '線上瀏覽版');
  }

  initUI();

  map = new maplibregl.Map({
    container: 'map',
    style: {
      version: 8,
      sources: {},
      layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#ece6d6' } }],
    },
    center: state.config.center,
    zoom: state.config.zoom,
    minZoom: state.config.minZoom,
    maxZoom: state.config.maxZoom,
    maxBounds: state.config.maxBounds,
    maxPitch: 80,
    attributionControl: { compact: true },
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
  map.addControl(new maplibregl.FullscreenControl(), 'top-right');
  map.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true } }), 'top-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');

  map.on('mousemove', (e) => { updateStatus(e.lngLat); updateCursor(e); });
  map.on('moveend', () => updateStatus());
  map.on('click', onMapClick);

  map.on('load', async () => {
    await loadBoundary();
    initNavLayers();
    await refreshLayers(true);
    await loadLegends();
    updateStatus();
    if (!state.staticMode) setInterval(() => refreshLayers(false), 4000);
  });
}

async function detectStaticMode() {
  if (location.protocol === 'file:') return false;
  try {
    const r = await fetch(API.layers + '?t=' + Date.now(), { cache: 'no-store' });
    if (r.ok) return false; // 本機伺服器（啟動地圖.bat）正在執行 → 編輯模式
  } catch (e) { /* 無伺服器 */ }
  try {
    const r = await fetch('layers/_index.json?t=' + Date.now(), { cache: 'no-store' });
    return r.ok;
  } catch (e) {
    return false;
  }
}

function initUI() {
  // 分頁
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));
  $('#btnNav').addEventListener('click', () => switchTab('nav'));
  initNavUI();

  $('#btnAdd').addEventListener('click', () => setAddMode(!state.addMode));
  $('#btnHome').addEventListener('click', () =>
    map.flyTo({ center: state.config.center, zoom: state.config.zoom, bearing: 0, pitch: is3DOn() ? 60 : 0 })
  );
  $('#btnReloadLayers').addEventListener('click', async () => { await refreshLayers(true); toast('已重新載入圖層資料夾'); });

  $('#btnMore').addEventListener('click', (e) => { e.stopPropagation(); $('#menuMore').classList.toggle('hidden'); });
  document.addEventListener('click', () => $('#menuMore').classList.add('hidden'));
  $('#btnExport').addEventListener('click', exportLegends);
  $('#btnImport').addEventListener('click', () => $('#importFile').click());
  $('#importFile').addEventListener('change', importLegends);
  $('#btnSaveAsLayer').addEventListener('click', saveLegendsAsLayer);

  // 圖例搜尋與分類
  $('#legendSearch').addEventListener('input', renderLegendList);
  renderCatFilter();

  // 表單
  const sel = $('#legendForm select[name=category]');
  sel.innerHTML = CATEGORIES.map((c) => `<option value="${c.id}">${c.icon} ${c.name}</option>`).join('');
  $('#legendForm').addEventListener('submit', onFormSubmit);
  $('#formCancel').addEventListener('click', closeModal);
  $('#photoFiles').addEventListener('change', (e) => { uploadFiles([...e.target.files], 'photos'); e.target.value = ''; });
  $('#videoFiles').addEventListener('change', (e) => { uploadFiles([...e.target.files], 'videos'); e.target.value = ''; });
  $('#photoUrlAdd').addEventListener('click', () => addMediaUrl('photos', $('#photoUrl')));
  $('#videoUrlAdd').addEventListener('click', () => addMediaUrl('videos', $('#videoUrl')));
  [['#photoUrl', 'photos'], ['#videoUrl', 'videos']].forEach(([s, k]) =>
    $(s).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addMediaUrl(k, e.target); } })
  );
  $('#modal').addEventListener('click', (e) => {
    const rm = e.target.closest('[data-remove]');
    if (rm) {
      const [kind, idx] = rm.dataset.remove.split(':');
      state.editing.properties[kind].splice(+idx, 1);
      renderMediaLists();
    }
  });

  // 詳細面板事件（委派）
  $('#detail').addEventListener('click', onDetailClick);

  // 街景
  $('#svClose').addEventListener('click', closeStreetView);

  // 燈箱
  $('#lightbox').addEventListener('click', () => $('#lightbox').classList.add('hidden'));

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#lightbox').classList.contains('hidden')) return $('#lightbox').classList.add('hidden');
    if (!$('#modal').classList.contains('hidden')) return closeModal();
    if (state.addMode) return setAddMode(false);
    if (state.nav.pick) return setPickMode(null);
    if (state.movingId) return cancelMove();
  });
}

function updateStatus(lngLat) {
  if (lngLat) state.lastLngLat = lngLat;
  const ll = state.lastLngLat;
  const pos = ll ? `經度 ${ll.lng.toFixed(5)}　緯度 ${ll.lat.toFixed(5)}　｜　` : '';
  $('#statusBar').textContent = `${pos}縮放 ${map.getZoom().toFixed(1)}　傾角 ${Math.round(map.getPitch())}°`;
}

function updateCursor(e) {
  if (state.addMode || state.nav.pick) return;
  const ids = interactiveLayerIds();
  const hit = ids.length && map.queryRenderedFeatures(e.point, { layers: ids }).length;
  map.getCanvas().style.cursor = hit ? 'pointer' : state.streetViewEnabled ? 'crosshair' : '';
}

/* ---------------- 頭份市範圍 ---------------- */
async function loadBoundary() {
  try {
    const gj = await fetchJSON(state.config.boundaryFile + '?t=' + Date.now());
    state.boundary = gj;
    const holes = [];
    (gj.features || [gj]).forEach((f) => {
      const g = f.geometry || f;
      if (g.type === 'Polygon') holes.push(g.coordinates[0]);
      else if (g.type === 'MultiPolygon') g.coordinates.forEach((p) => holes.push(p[0]));
    });
    const fixedHoles = holes.map((r) => (ringArea(r) > 0 ? [...r].reverse() : r)); // 洞為順時針
    const outer = [[110, 15], [130, 15], [130, 35], [110, 35], [110, 15]];
    map.addSource('boundary', { type: 'geojson', data: gj });
    map.addSource('boundary-mask', {
      type: 'geojson',
      data: { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [outer, ...fixedHoles] } },
    });
    map.addLayer({ id: 'boundary-mask', type: 'fill', source: 'boundary-mask', paint: { 'fill-color': '#2b2118', 'fill-opacity': 0.35 } });
    map.addLayer({
      id: 'boundary-line', type: 'line', source: 'boundary',
      paint: { 'line-color': '#b3122e', 'line-width': 2.5, 'line-dasharray': [3, 2] },
    });
  } catch (e) {
    console.warn('無法載入範圍檔', e);
  }
}

/* ---------------- 圖層資料夾 ---------------- */
async function refreshLayers(force) {
  let list;
  try {
    list = await fetchJSON((state.staticMode ? 'layers/_index.json' : API.layers) + '?t=' + Date.now());
    if (!state.serverOK) { state.serverOK = true; showBanner(''); }
  } catch (e) {
    if (state.serverOK) {
      state.serverOK = false;
      showBanner('⚠️ 無法連線到本機伺服器，請執行資料夾中的 <b>「啟動地圖.bat」</b> 後重新整理此頁。（圖層與圖例需要伺服器才能讀取與儲存）');
    }
    return false;
  }
  const sig = list.map((f) => f.path + ':' + f.mtime).join('|');
  if (!force && sig === state.layerSig) return true;
  const changed = state.layerSig && sig !== state.layerSig;
  state.layerSig = sig;

  const defs = await Promise.all(
    list.map(async (f) => {
      try {
        const raw = await fetchJSON('layers/' + encodePath(f.path) + '?t=' + f.mtime);
        return normalizeDef(raw, f);
      } catch (e) {
        return { error: e.message.startsWith('HTTP') ? '無法讀取檔案' : 'JSON 格式錯誤：' + e.message, file: f.path, key: f.path };
      }
    })
  );
  rebuildLayers(defs);
  renderLayerPanel();
  if (changed && !force) toast('📁 偵測到圖層資料夾變更，已自動更新圖層');
  return true;
}

function normalizeDef(raw, f) {
  const isGeo = raw && (raw.type === 'FeatureCollection' || raw.type === 'Feature');
  const d = isGeo ? { type: 'geojson', data: raw, name: raw.name } : { ...raw };
  d.file = f.path;
  d.key = f.path;
  d.name = d.name || basename(f.path);
  if (!d.type) d.type = d.tiles ? 'raster' : 'geojson';
  if (!['raster', 'terrain', 'buildings3d', 'geojson'].includes(d.type)) throw new Error('不支援的 type：' + d.type);
  if (d.type === 'geojson' && !d.data) {
    if (!d.url) throw new Error('geojson 圖層需要 data 或 url');
    d.data = d.url;
  }
  if ((d.type === 'raster' || d.type === 'terrain') && !Array.isArray(d.tiles)) throw new Error('缺少 tiles 圖磚網址');
  if (d.type === 'terrain' || d.type === 'buildings3d') d.group = '3d';
  else d.group = d.group === 'base' ? 'base' : 'overlay';
  d.rank = d.group === 'base' ? GROUP_RANK.base : d.type === 'terrain' ? GROUP_RANK.terrain : d.type === 'buildings3d' ? GROUP_RANK.buildings3d : GROUP_RANK.overlay;
  return d;
}

function removeDef(d) {
  (d.mapLayers || []).forEach((id) => map.getLayer(id) && map.removeLayer(id));
  (d.mapSources || []).forEach((id) => map.getSource(id) && map.removeSource(id));
}

function rebuildLayers(defs) {
  if (map.getTerrain && map.getTerrain()) map.setTerrain(null);
  state.layers.forEach(removeDef);

  const ok = defs.filter((d) => !d.error).sort((a, b) => a.rank - b.rank || (a.order ?? 0) - (b.order ?? 0) || a.file.localeCompare(b.file, 'zh-Hant'));
  ok.forEach((d, i) => {
    d.id = 'lyr' + i;
    try { addDef(d); } catch (e) { d.error = '加入地圖失敗：' + e.message; removeDef(d); }
  });
  state.layers = [...ok, ...defs.filter((d) => d.error && !ok.includes(d))];

  // 圖層狀態（保留使用者先前的設定）
  const keys = new Set();
  state.layers.forEach((d) => {
    if (d.error) return;
    keys.add(d.key);
    if (!state.layerState[d.key]) {
      state.layerState[d.key] = { visible: !!d.visible, opacity: d.opacity ?? 1, exaggeration: d.exaggeration ?? 1.5 };
    }
  });
  const bases = state.layers.filter((d) => !d.error && d.group === 'base');
  const visBases = bases.filter((d) => state.layerState[d.key].visible);
  if (bases.length && visBases.length !== 1) {
    const keep = visBases[0] || bases[0];
    bases.forEach((d) => (state.layerState[d.key].visible = d === keep));
  }
  applyAll();
}

function addDef(d) {
  const before = map.getLayer('boundary-mask') ? 'boundary-mask' : undefined;
  d.mapLayers = [];
  d.mapSources = [];
  const attribution = d.attribution || '';

  if (d.type === 'raster') {
    const sid = d.id + '-src';
    const src = { type: 'raster', tiles: d.tiles, tileSize: d.tileSize || 256, attribution, minzoom: d.minzoom ?? 0, maxzoom: d.maxzoom ?? 19 };
    if (d.bounds) src.bounds = d.bounds;
    map.addSource(sid, src); d.mapSources.push(sid);
    map.addLayer({ id: d.id, type: 'raster', source: sid, layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 200 } }, before);
    d.mapLayers.push(d.id);
  }

  else if (d.type === 'terrain') {
    const dem = { type: 'raster-dem', tiles: d.tiles, tileSize: d.tileSize || 256, encoding: d.encoding || 'terrarium', maxzoom: d.maxzoom ?? 15, attribution };
    map.addSource(d.id + '-dem', dem);
    map.addSource(d.id + '-hs', { ...dem });
    d.mapSources.push(d.id + '-dem', d.id + '-hs');
    map.addLayer({
      id: d.id + '-hillshade', type: 'hillshade', source: d.id + '-hs', layout: { visibility: 'none' },
      paint: { 'hillshade-exaggeration': 0.45, 'hillshade-shadow-color': '#3d2f1e', 'hillshade-highlight-color': '#fffaf0' },
    }, before);
    d.mapLayers.push(d.id + '-hillshade');
  }

  else if (d.type === 'buildings3d') {
    const sid = d.id + '-src';
    const src = d.url ? { type: 'vector', url: d.url } : { type: 'vector', tiles: d.tiles, maxzoom: d.maxzoom ?? 14 };
    if (attribution) src.attribution = attribution;
    map.addSource(sid, src); d.mapSources.push(sid);
    const h = ['coalesce', ['get', 'render_height'], ['get', 'height'], 6];
    map.addLayer({
      id: d.id, type: 'fill-extrusion', source: sid, 'source-layer': d.sourceLayer || 'building',
      minzoom: d.minzoom ?? 13, layout: { visibility: 'none' },
      paint: {
        'fill-extrusion-color': ['interpolate', ['linear'], h, 0, '#efe3cc', 15, '#d9b98c', 40, '#b8865a', 80, '#8e3b2f'],
        'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 13, 0, 14.5, h],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-opacity': 0.88,
      },
    }, before);
    d.mapLayers.push(d.id);
  }

  else if (d.type === 'geojson') {
    const sid = d.id + '-src';
    map.addSource(sid, { type: 'geojson', data: d.data, attribution }); d.mapSources.push(sid);
    const st = d.style || {};
    const color = ['coalesce', ['get', 'color'], st.color || '#b3122e'];
    const isPoly = ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false];
    const isLine = ['match', ['geometry-type'], ['LineString', 'MultiLineString', 'Polygon', 'MultiPolygon'], true, false];
    const isPoint = ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false];
    map.addLayer({ id: d.id + '-fill', type: 'fill', source: sid, filter: isPoly, layout: { visibility: 'none' }, paint: { 'fill-color': color } }, before);
    map.addLayer({ id: d.id + '-line', type: 'line', source: sid, filter: isLine, layout: { visibility: 'none', 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': color, 'line-width': st.lineWidth ?? 3 } }, before);
    map.addLayer({
      id: d.id + '-circle', type: 'circle', source: sid, filter: isPoint, layout: { visibility: 'none' },
      paint: { 'circle-color': color, 'circle-radius': st.radius ?? 7, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 },
    }, before);
    d.mapLayers.push(d.id + '-fill', d.id + '-line', d.id + '-circle');
  }
}

function applyAll() {
  let terrainDef = null;
  state.layers.forEach((d) => {
    if (d.error) return;
    const st = state.layerState[d.key];
    const vis = st.visible ? 'visible' : 'none';
    d.mapLayers.forEach((id) => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', vis));
    const o = st.opacity;
    if (d.type === 'raster') map.setPaintProperty(d.id, 'raster-opacity', o);
    else if (d.type === 'buildings3d') map.setPaintProperty(d.id, 'fill-extrusion-opacity', o * 0.88);
    else if (d.type === 'geojson') {
      map.setPaintProperty(d.id + '-fill', 'fill-opacity', o * (d.style?.fillOpacity ?? 0.3));
      map.setPaintProperty(d.id + '-line', 'line-opacity', o);
      map.setPaintProperty(d.id + '-circle', 'circle-opacity', o);
      map.setPaintProperty(d.id + '-circle', 'circle-stroke-opacity', o);
    } else if (d.type === 'terrain' && st.visible && !terrainDef) terrainDef = d;
  });
  if (terrainDef) map.setTerrain({ source: terrainDef.id + '-dem', exaggeration: state.layerState[terrainDef.key].exaggeration });
  else if (map.getTerrain && map.getTerrain()) map.setTerrain(null);

  state.streetViewEnabled = state.layers.some((d) => !d.error && d.streetView && state.layerState[d.key].visible);
  if (!state.streetViewEnabled) closeStreetView();
}

function is3DOn() {
  return state.layers.some((d) => !d.error && d.group === '3d' && state.layerState[d.key]?.visible);
}

function interactiveLayerIds() {
  const ids = [];
  state.layers.forEach((d) => {
    if (d.error || d.type !== 'geojson' || !state.layerState[d.key]?.visible) return;
    ids.push(d.id + '-circle', d.id + '-fill', d.id + '-line');
  });
  return ids.filter((id) => map.getLayer(id));
}

function renderLayerPanel() {
  const lists = { base: $('#baseList'), '3d': $('#d3List'), overlay: $('#overlayList') };
  Object.values(lists).forEach((el) => (el.innerHTML = ''));

  state.layers.forEach((d) => {
    if (d.error) return;
    const st = state.layerState[d.key];
    const row = document.createElement('div');
    row.className = 'layer-item' + (st.visible ? ' on' : '');
    const isBase = d.group === 'base';
    let sub = '';
    if (d.type === 'terrain') {
      sub = `<div class="layer-sub">高度倍率 <input type="range" min="1" max="4" step="0.1" value="${st.exaggeration}" data-role="exag"><span>${st.exaggeration.toFixed(1)}×</span></div>`;
    } else if (!isBase) {
      sub = `<div class="layer-sub">透明度 <input type="range" min="0" max="100" value="${Math.round(st.opacity * 100)}" data-role="opacity"><span>${Math.round(st.opacity * 100)}%</span></div>`;
    }
    row.innerHTML = `
      <label class="layer-main">
        <input type="${isBase ? 'radio' : 'checkbox'}" ${isBase ? 'name="baselayer"' : ''} ${st.visible ? 'checked' : ''}>
        <span class="layer-name">${esc(d.name)}</span>
        ${d.description ? `<span class="info" title="${esc(d.description)}">ⓘ</span>` : ''}
      </label>
      ${sub}
      <div class="layer-file">📄 layers/${esc(d.file)}</div>`;

    $('input[type=radio],input[type=checkbox]', row).addEventListener('change', (e) => {
      const was3D = is3DOn();
      if (isBase) state.layers.forEach((x) => { if (!x.error && x.group === 'base') state.layerState[x.key].visible = x === d; });
      else st.visible = e.target.checked;
      applyAll();
      renderLayerPanel();
      const now3D = is3DOn();
      if (now3D && (!was3D || map.getPitch() < 30)) map.easeTo({ pitch: 60, zoom: Math.max(map.getZoom(), 14.5), duration: 1200 });
      if (!now3D && was3D) map.easeTo({ pitch: 0, bearing: 0, duration: 900 });
      if (d.streetView && st.visible) toast('📷 3D 街景已開啟：點選地圖上的街道即可檢視街景');
    });
    const range = $('input[type=range]', row);
    if (range) {
      range.addEventListener('input', (e) => {
        const v = parseFloat(e.target.value);
        if (range.dataset.role === 'exag') { st.exaggeration = v; range.nextElementSibling.textContent = v.toFixed(1) + '×'; }
        else { st.opacity = v / 100; range.nextElementSibling.textContent = Math.round(v) + '%'; }
        applyAll();
      });
    }
    lists[d.group].appendChild(row);
  });

  Object.entries(lists).forEach(([g, el]) => {
    if (!el.children.length) el.innerHTML = `<div class="empty-note">（尚無${g === 'base' ? '底圖' : g === '3d' ? ' 3D 圖層' : '疊加圖層'}）</div>`;
  });
  $('#layerErrors').innerHTML = state.layers
    .filter((d) => d.error)
    .map((d) => `<div class="layer-error">⚠️ layers/${esc(d.file)}：${esc(d.error)}</div>`)
    .join('');
}

/* ---------------- 地圖點擊 ---------------- */
function onMapClick(e) {
  if (e.originalEvent && e.originalEvent.target.closest && e.originalEvent.target.closest('.legend-marker, .nav-marker')) return;

  if (state.nav.pick) {
    setNavPoint(state.nav.pick, e.lngLat);
    return;
  }

  if (state.addMode) {
    if (!inBoundary(e.lngLat)) return toast('此位置超出頭份市範圍，請在範圍內新增。', 'warn');
    setAddMode(false);
    openForm(null, e.lngLat);
    return;
  }
  const ids = interactiveLayerIds();
  const feats = ids.length ? map.queryRenderedFeatures(e.point, { layers: ids }) : [];
  if (feats.length) return showFeaturePopup(feats[0], e.lngLat);
  if (state.streetViewEnabled) openStreetView(e.lngLat);
}

function showFeaturePopup(f, lngLat) {
  const p = f.properties || {};
  const title = p.name || p['名稱'] || p.title || '';
  const skip = new Set(['color', 'name', '名稱', 'title', 'photos', 'videos', 'id']);
  const rows = Object.entries(p)
    .filter(([k, v]) => !skip.has(k) && v !== '' && v != null)
    .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</td></tr>`)
    .join('');
  let photo = '';
  try {
    const ph = typeof p.photos === 'string' ? JSON.parse(p.photos) : p.photos;
    if (Array.isArray(ph) && ph[0]) photo = `<img src="${esc(ph[0])}" style="width:100%;border-radius:6px;margin-bottom:6px">`;
  } catch (e) { /* 略過 */ }
  new maplibregl.Popup({ maxWidth: '300px' })
    .setLngLat(lngLat)
    .setHTML(`<div class="fpop">${photo}${title ? `<h4>${esc(title)}</h4>` : ''}<table>${rows || '<tr><td>（無屬性資料）</td></tr>'}</table></div>`)
    .addTo(map);
}

/* ---------------- 街景 ---------------- */
function openStreetView(lngLat) {
  const lat = lngLat.lat.toFixed(6), lng = lngLat.lng.toFixed(6);
  $('#svFrame').src = `https://maps.google.com/maps?layer=c&cbll=${lat},${lng}&cbp=12,0,0,0,0&output=svembed&hl=zh-TW`;
  $('#svLink').href = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lng}`;
  $('#svCoord').textContent = `${lat}, ${lng}`;
  $('#streetView').classList.remove('hidden');
  if (!state.svMarker) {
    const el = document.createElement('div');
    el.className = 'sv-pin';
    el.textContent = '🧍';
    state.svMarker = new maplibregl.Marker({ element: el, anchor: 'bottom' });
  }
  state.svMarker.setLngLat(lngLat).addTo(map);
}
function closeStreetView() {
  $('#streetView').classList.add('hidden');
  $('#svFrame').removeAttribute('src');
  if (state.svMarker) state.svMarker.remove();
}

/* ---------------- 圖例資料 ---------------- */
async function loadLegends() {
  try {
    const gj = await fetchJSON((state.staticMode ? 'data/legends.json' : API.legends) + '?t=' + Date.now());
    state.legends = gj && Array.isArray(gj.features) ? gj : { type: 'FeatureCollection', features: [] };
  } catch (e) {
    state.legends = { type: 'FeatureCollection', features: [] };
  }
  renderLegends();
}

async function saveLegends() {
  try {
    const j = await fetchJSON(API.legends, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(state.legends, null, 2),
    });
    if (!j.ok) throw new Error(j.error || '未知錯誤');
    return true;
  } catch (e) {
    toast('儲存失敗：' + e.message + '（請確認「啟動地圖.bat」仍在執行）', 'error');
    return false;
  }
}

const getLegend = (id) => state.legends.features.find((f) => f.properties.id === id);

function renderLegends() {
  renderMarkers();
  renderLegendList();
  renderMapKey();
  renderCatFilter();
  $('#legendCount').textContent = state.legends.features.length;
}

function renderMarkers() {
  state.markers.forEach((m) => m.remove());
  state.markers.clear();
  state.legends.features.forEach((f) => {
    const p = f.properties, c = catOf(p.category);
    const el = document.createElement('div');
    el.className = 'legend-marker' + (p.id === state.selectedId ? ' selected' : '');
    el.title = p.name;
    el.innerHTML = `<div class="pin" style="--c:${c.color}"><span>${c.icon}</span></div><div class="pin-label">${esc(p.name)}</div>`;
    el.addEventListener('click', (ev) => { ev.stopPropagation(); if (state.movingId !== p.id) openDetail(p.id); });
    if (state.catFilter && state.catFilter !== p.category) el.style.display = 'none';
    const m = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(f.geometry.coordinates).addTo(map);
    m.on('dragend', () => onMarkerDragEnd(p.id, m));
    state.markers.set(p.id, m);
  });
}

function renderCatFilter() {
  const counts = {};
  state.legends.features.forEach((f) => (counts[f.properties.category] = (counts[f.properties.category] || 0) + 1));
  const chips = [`<button class="chip ${!state.catFilter ? 'active' : ''}" data-cat="">全部</button>`]
    .concat(CATEGORIES.filter((c) => counts[c.id]).map((c) =>
      `<button class="chip ${state.catFilter === c.id ? 'active' : ''}" data-cat="${c.id}">${c.icon} ${c.name} ${counts[c.id]}</button>`));
  const el = $('#catFilter');
  el.innerHTML = chips.join('');
  el.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => {
    state.catFilter = b.dataset.cat || null;
    renderLegends();
  }));
}

function renderLegendList() {
  const q = $('#legendSearch').value.trim().toLowerCase();
  const items = state.legends.features.filter((f) => {
    const p = f.properties;
    if (state.catFilter && p.category !== state.catFilter) return false;
    return !q || (p.name + ' ' + (p.description || '')).toLowerCase().includes(q);
  });
  const el = $('#legendList');
  if (!state.legends.features.length) {
    el.innerHTML = '<div class="empty-note">尚無圖例。點選上方「＋ 新增圖例」，再點地圖上的位置即可建立，可加入名稱、照片、影片與文字描述。</div>';
    return;
  }
  if (!items.length) { el.innerHTML = '<div class="empty-note">沒有符合條件的圖例。</div>'; return; }
  el.innerHTML = items.map((f) => {
    const p = f.properties, c = catOf(p.category);
    const media = [p.photos?.length ? `🖼️${p.photos.length}` : '', p.videos?.length ? `🎬${p.videos.length}` : ''].filter(Boolean).join(' ');
    return `<div class="legend-row ${p.id === state.selectedId ? 'active' : ''}" data-id="${esc(p.id)}">
      ${p.photos?.[0] ? `<img class="thumb" src="${esc(p.photos[0])}" alt="">` : `<div class="ico" style="--c:${c.color}">${c.icon}</div>`}
      <div><div class="t">${esc(p.name)}</div><div class="s">${c.icon} ${esc(c.name)} ${media}</div></div></div>`;
  }).join('');
  el.querySelectorAll('.legend-row').forEach((r) => r.addEventListener('click', () => {
    const f = getLegend(r.dataset.id);
    map.flyTo({ center: f.geometry.coordinates, zoom: Math.max(map.getZoom(), 16) });
    openDetail(r.dataset.id);
  }));
}

function renderMapKey() {
  const counts = {};
  state.legends.features.forEach((f) => (counts[f.properties.category] = (counts[f.properties.category] || 0) + 1));
  const el = $('#mapKey');
  const collapsed = el.classList.contains('collapsed');
  el.innerHTML = `<div class="k-title">圖例說明 ${collapsed ? '▸' : '▾'}</div>` + CATEGORIES.map((c) =>
    `<div class="k-row"><span class="k-dot" style="--c:${c.color}">${c.icon}</span>${c.name}<span class="k-count">${counts[c.id] || 0}</span></div>`).join('');
  $('.k-title', el).onclick = () => { el.classList.toggle('collapsed'); renderMapKey(); };
}

/* ---------------- 詳細面板 ---------------- */
function videoHTML(u) {
  const yt = youtubeId(u);
  if (yt) return `<div class="video-box"><iframe src="https://www.youtube.com/embed/${yt}" allowfullscreen referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"></iframe></div>`;
  return `<div class="video-box"><video src="${esc(u)}" controls preload="metadata"></video></div>`;
}

function openDetail(id) {
  const f = getLegend(id);
  if (!f) return;
  state.selectedId = id;
  const p = f.properties, c = catOf(p.category);
  const [lng, lat] = f.geometry.coordinates;
  const photos = p.photos || [], videos = p.videos || [];
  const d = $('#detail');
  d.innerHTML = `
    <div class="detail-head" style="--c:${c.color}">
      <span class="cat-badge">${c.icon} ${esc(c.name)}</span>
      <button class="icon-btn" data-act="close" title="關閉">✕</button>
      <h2>${esc(p.name)}</h2>
    </div>
    <div class="detail-body">
      ${photos.length ? `<div class="gallery"><img class="gallery-main" src="${esc(photos[0])}" data-act="zoom" alt="">
        ${photos.length > 1 ? `<div class="thumbs">${photos.map((u, i) => `<img src="${esc(u)}" data-idx="${i}" class="${i === 0 ? 'active' : ''}" alt="">`).join('')}</div>` : ''}</div>` : ''}
      ${p.description ? `<div class="desc">${esc(p.description).replace(/\n/g, '<br>')}</div>` : '<div class="desc empty">（尚無文字描述）</div>'}
      ${videos.length ? `<h4>🎬 影片</h4>${videos.map(videoHTML).join('')}` : ''}
      <div class="meta">📍 緯度 ${lat.toFixed(6)}，經度 ${lng.toFixed(6)}<br>建立：${fmtTime(p.createdAt)}<br>更新：${fmtTime(p.updatedAt)}</div>
    </div>
    <div class="detail-actions">
      <button class="btn primary edit-only" data-act="edit">✏️ 編輯</button>
      <button class="btn edit-only" data-act="move">✥ 移動</button>
      <button class="btn" data-act="sv">📷 街景</button>
      <button class="btn danger edit-only" data-act="delete">🗑 刪除</button>
    </div>
    <div class="detail-actions" style="border-top:0;padding-top:0">
      <button class="btn" data-act="navStart">🟢 設為起點</button>
      <button class="btn" data-act="navEnd">🔴 設為終點</button>
    </div>`;
  d.classList.remove('hidden');
  document.querySelectorAll('.legend-marker').forEach((el) => el.classList.remove('selected'));
  state.markers.get(id)?.getElement().classList.add('selected');
  document.querySelectorAll('.legend-row').forEach((r) => r.classList.toggle('active', r.dataset.id === id));
  map.resize();
}

function closeDetail() {
  $('#detail').classList.add('hidden');
  state.selectedId = null;
  document.querySelectorAll('.legend-marker').forEach((el) => el.classList.remove('selected'));
  document.querySelectorAll('.legend-row').forEach((r) => r.classList.remove('active'));
  map.resize();
}

async function onDetailClick(e) {
  const thumb = e.target.closest('.thumbs img');
  if (thumb) {
    $('#detail .gallery-main').src = thumb.src;
    $('#detail .thumbs').querySelectorAll('img').forEach((i) => i.classList.toggle('active', i === thumb));
    return;
  }
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const id = state.selectedId;
  const f = getLegend(id);
  switch (btn.dataset.act) {
    case 'close': closeDetail(); break;
    case 'zoom': $('#lightbox img').src = btn.src; $('#lightbox').classList.remove('hidden'); break;
    case 'edit': openForm(id); break;
    case 'sv': {
      const [lng, lat] = f.geometry.coordinates;
      openStreetView({ lng, lat });
      break;
    }
    case 'move': startMove(id); break;
    case 'navStart':
    case 'navEnd': {
      const [lng, lat] = f.geometry.coordinates;
      setNavPoint(btn.dataset.act === 'navStart' ? 'start' : 'end', { lng, lat }, f.properties.name);
      switchTab('nav');
      break;
    }
    case 'delete':
      if (!confirm(`確定要刪除「${f.properties.name}」嗎？此動作無法復原。`)) return;
      state.legends.features = state.legends.features.filter((x) => x !== f);
      if (await saveLegends()) { closeDetail(); renderLegends(); toast('已刪除圖例'); }
      else { state.legends.features.push(f); }
      break;
  }
}

/* 移動位置（拖曳標記） */
function startMove(id) {
  cancelMove();
  const m = state.markers.get(id);
  if (!m) return;
  state.movingId = id;
  state.moveOrigin = m.getLngLat();
  m.setDraggable(true);
  m.getElement().classList.add('dragging');
  toast('請拖曳標記到新位置後放開（Esc 取消）');
}
function cancelMove() {
  if (!state.movingId) return;
  const m = state.markers.get(state.movingId);
  if (m) { m.setLngLat(state.moveOrigin); m.setDraggable(false); m.getElement().classList.remove('dragging'); }
  state.movingId = null;
}
async function onMarkerDragEnd(id, m) {
  const ll = m.getLngLat();
  if (!inBoundary(ll)) { toast('新位置超出頭份市範圍，已還原。', 'warn'); m.setLngLat(state.moveOrigin); return; }
  const f = getLegend(id);
  const old = f.geometry.coordinates;
  f.geometry.coordinates = [+ll.lng.toFixed(7), +ll.lat.toFixed(7)];
  f.properties.updatedAt = new Date().toISOString();
  m.setDraggable(false);
  m.getElement().classList.remove('dragging');
  state.movingId = null;
  if (await saveLegends()) { toast('位置已更新'); openDetail(id); }
  else { f.geometry.coordinates = old; m.setLngLat(old); }
}

/* ---------------- 新增模式 ---------------- */
function setAddMode(on) {
  if (on && state.staticMode) return;
  if (on && state.nav.pick) setPickMode(null);
  state.addMode = on;
  $('#btnAdd').classList.toggle('active', on);
  $('#btnAdd').textContent = on ? '✕ 取消新增' : '＋ 新增圖例';
  $('#addHint').classList.toggle('hidden', !on);
  map.getCanvas().style.cursor = on ? 'crosshair' : '';
}

/* ---------------- 表單 ---------------- */
function openForm(id, lngLat) {
  if (id) {
    state.editing = JSON.parse(JSON.stringify(getLegend(id)));
  } else {
    state.editing = {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [+lngLat.lng.toFixed(7), +lngLat.lat.toFixed(7)] },
      properties: { id: null, name: '', category: state.catFilter || 'heritage', description: '', photos: [], videos: [] },
    };
  }
  const p = state.editing.properties;
  p.photos = p.photos || [];
  p.videos = p.videos || [];
  const form = $('#legendForm');
  $('#formTitle').textContent = id ? '編輯圖例' : '新增圖例';
  form.name.value = p.name;
  form.category.value = catOf(p.category).id;
  form.description.value = p.description || '';
  form.lng.value = state.editing.geometry.coordinates[0];
  form.lat.value = state.editing.geometry.coordinates[1];
  $('#uploadStatus').textContent = '';
  renderMediaLists();
  $('#modal').classList.remove('hidden');
  setTimeout(() => form.name.focus(), 50);
}

function closeModal() {
  if (state.uploading > 0 && !confirm('檔案仍在上傳中，確定要關閉嗎？')) return;
  $('#modal').classList.add('hidden');
  state.editing = null;
}

function renderMediaLists() {
  const p = state.editing.properties;
  $('#photoList').innerHTML = p.photos.map((u, i) =>
    `<div class="media-item"><img src="${esc(u)}" alt=""><button type="button" data-remove="photos:${i}" title="移除">✕</button></div>`).join('');
  $('#videoList').innerHTML = p.videos.map((u, i) => {
    const yt = youtubeId(u);
    const inner = yt ? `<img src="https://img.youtube.com/vi/${yt}/mqdefault.jpg" alt="">`
      : /\.(mp4|webm|ogv|ogg|m4v|mov)(\?|$)/i.test(u) ? `<video src="${esc(u)}" muted preload="metadata"></video>`
      : `<div class="vlabel">🎬 ${esc(u.slice(-24))}</div>`;
    return `<div class="media-item">${inner}<button type="button" data-remove="videos:${i}" title="移除">✕</button></div>`;
  }).join('');
}

function addMediaUrl(kind, input) {
  const u = input.value.trim();
  if (!u) return;
  if (!/^(https?:\/\/|uploads\/)/i.test(u)) return toast('請輸入以 http:// 或 https:// 開頭的網址', 'warn');
  state.editing.properties[kind].push(u);
  input.value = '';
  renderMediaLists();
}

async function uploadFiles(files, kind) {
  const ed = state.editing;
  for (const file of files) {
    const okType = kind === 'photos' ? file.type.startsWith('image/') : file.type.startsWith('video/');
    if (!okType) { toast(`「${file.name}」不是${kind === 'photos' ? '圖片' : '影片'}檔，已略過`, 'warn'); continue; }
    state.uploading++;
    $('#uploadStatus').textContent = `⏳ 上傳中：${file.name}（${fmtSize(file.size)}）…`;
    try {
      const ext = (file.name.includes('.') ? file.name.split('.').pop() : '').toLowerCase();
      const j = await fetchJSON(`${API.upload}?ext=${encodeURIComponent(ext)}`, {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
        body: file,
      });
      if (!j.ok) throw new Error(j.error);
      ed.properties[kind].push(j.url);
      if (state.editing === ed) renderMediaLists();
      $('#uploadStatus').textContent = `✅ 已上傳：${file.name}`;
    } catch (e) {
      $('#uploadStatus').textContent = `❌ 上傳失敗：${file.name}（${e.message}）`;
    } finally {
      state.uploading--;
    }
  }
}

async function onFormSubmit(e) {
  e.preventDefault();
  if (state.uploading > 0) return toast('檔案仍在上傳中，請稍候…', 'warn');
  const form = e.target;
  const name = form.name.value.trim();
  const lat = parseFloat(form.lat.value), lng = parseFloat(form.lng.value);
  if (!name) return toast('請輸入名稱', 'warn');
  if (!isFinite(lat) || !isFinite(lng) || !inBoundary([lng, lat])) return toast('座標超出頭份市範圍，請重新確認。', 'warn');

  const f = state.editing;
  const now = new Date().toISOString();
  Object.assign(f.properties, { name, category: form.category.value, description: form.description.value.trim(), updatedAt: now });
  f.geometry.coordinates = [lng, lat];

  const backup = JSON.parse(JSON.stringify(state.legends));
  if (!f.properties.id) {
    f.properties.id = 'lg_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    f.properties.createdAt = now;
    state.legends.features.push(f);
  } else {
    const i = state.legends.features.findIndex((x) => x.properties.id === f.properties.id);
    state.legends.features[i] = f;
  }
  if (await saveLegends()) {
    $('#modal').classList.add('hidden');
    state.editing = null;
    renderLegends();
    openDetail(f.properties.id);
    toast('💾 圖例已儲存');
  } else {
    state.legends = backup;
  }
}

/* ---------------- 匯出 / 匯入 ---------------- */
function stamp() {
  const d = new Date(), z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}`;
}

function legendsForExport() {
  return {
    type: 'FeatureCollection',
    name: `頭份客家圖例（${new Date().toLocaleDateString('zh-TW')}）`,
    features: state.legends.features.map((f) => {
      const c = catOf(f.properties.category);
      return { ...f, properties: { ...f.properties, 分類: c.name, color: c.color } };
    }),
  };
}

function exportLegends() {
  const blob = new Blob([JSON.stringify(legendsForExport(), null, 2)], { type: 'application/geo+json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `頭份客家圖例_${stamp()}.geojson`;
  a.click();
  URL.revokeObjectURL(a.href);
}

async function importLegends(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const gj = JSON.parse(await file.text());
    const feats = (gj.type === 'Feature' ? [gj] : gj.features || []).filter((f) => f.geometry?.type === 'Point');
    const ids = new Set(state.legends.features.map((f) => f.properties.id));
    let added = 0, skipped = 0;
    const now = new Date().toISOString();
    feats.forEach((f) => {
      const p = f.properties || {};
      const coords = f.geometry.coordinates.slice(0, 2).map(Number);
      if (!inBoundary(coords)) { skipped++; return; }
      let id = p.id;
      if (!id || ids.has(id)) id = 'lg_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      ids.add(id);
      const cat = CATEGORIES.find((c) => c.id === p.category || c.name === p.分類 || c.name === p.category);
      state.legends.features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: coords },
        properties: {
          id,
          name: p.name || p['名稱'] || p.title || '未命名',
          category: cat ? cat.id : 'other',
          description: p.description || p['描述'] || p['說明'] || '',
          photos: Array.isArray(p.photos) ? p.photos : [],
          videos: Array.isArray(p.videos) ? p.videos : [],
          createdAt: p.createdAt || now,
          updatedAt: now,
        },
      });
      added++;
    });
    if (!added) return toast(`沒有可匯入的點位${skipped ? `（${skipped} 筆超出頭份市範圍）` : ''}`, 'warn');
    if (await saveLegends()) {
      renderLegends();
      toast(`已匯入 ${added} 筆圖例${skipped ? `，${skipped} 筆超出範圍已略過` : ''}`);
    }
  } catch (err) {
    toast('匯入失敗：檔案不是有效的 GeoJSON', 'error');
  }
}

async function saveLegendsAsLayer() {
  if (!state.legends.features.length) return toast('目前沒有圖例可以存成圖層', 'warn');
  const name = `頭份客家圖例_${stamp()}.geojson`;
  try {
    const j = await fetchJSON(`${API.saveLayer}?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(legendsForExport(), null, 2),
    });
    if (!j.ok) throw new Error(j.error);
    await refreshLayers(true);
    toast(`已存成圖層檔：layers/${j.file}`);
  } catch (e) {
    toast('存檔失敗：' + e.message, 'error');
  }
}

/* =========================================================
 * 導航（路線規劃）
 * 使用 FOSSGIS 公開 OSRM 路線服務（OpenStreetMap 路網）
 * ========================================================= */
const ROUTERS = {
  car: 'https://routing.openstreetmap.de/routed-car/route/v1/driving/',
  bike: 'https://routing.openstreetmap.de/routed-bike/route/v1/driving/',
  foot: 'https://routing.openstreetmap.de/routed-foot/route/v1/driving/',
};
const SCOOTER_KMH = 30; // 機車市區平均時速（估算用）
const NAV_MODES = [
  { id: 'car',     name: '開車',     icon: '🚗', router: 'car',  color: '#1f3a68' },
  { id: 'scooter', name: '騎機車',   icon: '🛵', router: 'car',  color: '#e67e22', estimate: true },
  { id: 'bike',    name: '騎腳踏車', icon: '🚲', router: 'bike', color: '#2e7d32' },
  { id: 'foot',    name: '走路',     icon: '🚶', router: 'foot', color: '#6a1b9a' },
];
const navMode = (id) => NAV_MODES.find((m) => m.id === id);

function switchTab(name) {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === name));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + name));
}

function fmtDuration(sec) {
  const min = Math.max(1, Math.round(sec / 60));
  if (min < 60) return `${min} 分鐘`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} 小時 ${m} 分` : `${h} 小時`;
}
function fmtDistance(m) {
  return m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1) + ' 公里' : Math.round(m) + ' 公尺';
}

function initNavUI() {
  document.querySelectorAll('[data-pick]').forEach((b) =>
    b.addEventListener('click', () => setPickMode(state.nav.pick === b.dataset.pick ? null : b.dataset.pick))
  );
  $('#navSwap').addEventListener('click', () => {
    const { start, end } = state.nav;
    state.nav.start = end;
    state.nav.end = start;
    syncNavMarkers();
    renderNavPoints();
    computeRoutes();
  });
  $('#navClear').addEventListener('click', clearNav);
  $('#navMyLoc').addEventListener('click', () => {
    if (!navigator.geolocation) return toast('此瀏覽器不支援定位', 'warn');
    toast('定位中…');
    navigator.geolocation.getCurrentPosition(
      (pos) => setNavPoint('start', { lng: pos.coords.longitude, lat: pos.coords.latitude }, '我的位置'),
      (err) => toast('無法取得目前位置：' + err.message, 'warn'),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });
  $('#navModes').addEventListener('click', (e) => {
    const card = e.target.closest('[data-mode]');
    if (!card) return;
    state.nav.mode = card.dataset.mode;
    state.nav.routeIdx = 0;
    renderNavResults();
    drawRoute(true);
  });
  $('#navSummary').addEventListener('click', (e) => {
    const alt = e.target.closest('[data-alt]');
    if (!alt) return;
    state.nav.routeIdx = +alt.dataset.alt;
    renderNavResults();
    drawRoute(false);
  });
  $('#navSteps').addEventListener('click', (e) => {
    const s = e.target.closest('[data-loc]');
    if (s) map.flyTo({ center: s.dataset.loc.split(',').map(Number), zoom: Math.max(map.getZoom(), 17) });
  });
  renderNavPoints();
  renderNavResults();
}

function initNavLayers() {
  const empty = { type: 'FeatureCollection', features: [] };
  map.addSource('nav-alt', { type: 'geojson', data: empty });
  map.addSource('nav-main', { type: 'geojson', data: empty });
  map.addLayer({
    id: 'nav-alt', type: 'line', source: 'nav-alt',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#8d8579', 'line-width': 5, 'line-opacity': 0.75 },
  });
  map.addLayer({
    id: 'nav-main-casing', type: 'line', source: 'nav-main',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#ffffff', 'line-width': 9 },
  });
  map.addLayer({
    id: 'nav-main', type: 'line', source: 'nav-main',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#1f3a68', 'line-width': 5.5 },
  });
  // 點選替代路線即切換
  map.on('click', 'nav-alt', (e) => {
    if (state.nav.pick || state.addMode) return;
    const idx = e.features[0]?.properties?.idx;
    if (idx == null) return;
    state.nav.routeIdx = +idx;
    renderNavResults();
    drawRoute(false);
  });
  map.on('mouseenter', 'nav-alt', () => { if (!state.nav.pick && !state.addMode) map.getCanvas().style.cursor = 'pointer'; });

  // 右鍵選單：設為起點／終點
  map.on('contextmenu', (e) => {
    if (!inBoundary(e.lngLat)) return toast('此位置超出頭份市範圍', 'warn');
    const box = document.createElement('div');
    box.innerHTML = '<button data-w="start">🟢 從這裡出發（起點）</button><button data-w="end">🔴 導航到這裡（終點）</button>';
    const pop = new maplibregl.Popup({ closeButton: false, className: 'ctx-menu', offset: 4 })
      .setLngLat(e.lngLat).setDOMContent(box).addTo(map);
    box.addEventListener('click', (ev) => {
      const w = ev.target.closest('[data-w]')?.dataset.w;
      if (!w) return;
      pop.remove();
      setNavPoint(w, e.lngLat);
      switchTab('nav');
    });
  });
}

function setPickMode(which) {
  if (which && state.addMode) setAddMode(false);
  state.nav.pick = which;
  document.querySelectorAll('[data-pick]').forEach((b) => {
    const on = b.dataset.pick === which;
    b.classList.toggle('picking', on);
    b.textContent = on ? '取消' : '📍 點選';
  });
  const hint = $('#pickHint');
  hint.textContent = which ? `請在地圖上點選${which === 'start' ? '起點' : '終點'}位置（按 Esc 取消）` : '';
  hint.classList.toggle('hidden', !which);
  map.getCanvas().style.cursor = which ? 'crosshair' : '';
}

function setNavPoint(which, lngLat, label) {
  const ll = { lng: +(+lngLat.lng).toFixed(6), lat: +(+lngLat.lat).toFixed(6) };
  if (!inBoundary(ll)) return toast(`${which === 'start' ? '起點' : '終點'}超出頭份市範圍，請重新選擇。`, 'warn');
  state.nav[which] = { ...ll, label: label || null };
  if (state.nav.pick === which) {
    // 起點選好後若尚無終點，自動接著選終點
    setPickMode(which === 'start' && !state.nav.end ? 'end' : null);
  }
  syncNavMarkers();
  renderNavPoints();
  computeRoutes();
}

function pointLabel(p) {
  return p.label ? p.label : `地圖選取點（${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}）`;
}

function renderNavPoints() {
  [['start', '#navStartLabel', '尚未設定起點'], ['end', '#navEndLabel', '尚未設定終點']].forEach(([w, sel, empty]) => {
    const p = state.nav[w], el = $(sel);
    el.textContent = p ? pointLabel(p) : empty;
    el.classList.toggle('empty', !p);
  });
}

function syncNavMarkers() {
  ['start', 'end'].forEach((w) => {
    const p = state.nav[w];
    let m = state.nav.markers[w];
    if (!p) { if (m) m.remove(); return; }
    if (!m) {
      const el = document.createElement('div');
      el.className = 'nav-marker ' + w;
      el.textContent = w === 'start' ? '起' : '終';
      el.title = (w === 'start' ? '起點' : '終點') + '（可拖曳）';
      m = new maplibregl.Marker({ element: el, draggable: true });
      m.on('dragend', () => {
        const ll = m.getLngLat();
        if (!inBoundary(ll)) {
          toast('超出頭份市範圍，已還原位置', 'warn');
          m.setLngLat([state.nav[w].lng, state.nav[w].lat]);
          return;
        }
        state.nav[w] = { lng: +ll.lng.toFixed(6), lat: +ll.lat.toFixed(6), label: null };
        renderNavPoints();
        computeRoutes();
      });
      state.nav.markers[w] = m;
    }
    m.setLngLat([p.lng, p.lat]).addTo(map);
  });
}

function clearNav() {
  state.nav.seq++;
  state.nav.start = state.nav.end = null;
  state.nav.results = null;
  setPickMode(null);
  syncNavMarkers();
  renderNavPoints();
  renderNavResults();
  drawRoute(false);
}

async function fetchRoutes(router, coords, extra = '') {
  const url = `${ROUTERS[router]}${coords}?overview=full&geometries=geojson&steps=true&alternatives=true${extra}`;
  let j;
  try {
    j = await fetchJSON(url);
  } catch (e) {
    throw new Error(e.message === 'HTTP 400' ? '找不到可通行的路線' : '路線服務連線失敗');
  }
  if (j.code !== 'Ok' || !j.routes?.length) throw new Error(j.code === 'NoRoute' ? '找不到可通行的路線' : j.message || j.code);
  j.routes.waypoints = j.waypoints;
  return j.routes;
}

// 路線是否行經高速公路／交流道（機車依法不得行駛）
const FREEWAY_RE = /高速公路|交流道|國道/;
const usesFreeway = (rt) => rt.legs.some((l) => l.steps.some((s) => FREEWAY_RE.test(s.name || '') || /^國/.test(s.ref || '')));

async function computeRoutes() {
  const { start, end } = state.nav;
  if (!start || !end) { state.nav.results = null; renderNavResults(); drawRoute(false); return; }
  if (start.lng === end.lng && start.lat === end.lat) return toast('起點與終點相同', 'warn');
  const seq = ++state.nav.seq;
  state.nav.results = 'loading';
  renderNavResults();

  const coords = `${start.lng},${start.lat};${end.lng},${end.lat}`;
  const safe = (p) => p.catch((e) => ({ error: e.message }));
  const [car, bike, foot] = await Promise.all([fetchRoutes('car', coords), fetchRoutes('bike', coords), fetchRoutes('foot', coords)].map(safe));
  if (seq !== state.nav.seq) return; // 已有較新的查詢

  // 點選位置若靠近交流道匝道，汽車路線會被吸附到匝道而繞遠路。
  // 改用腳踏車／步行路網（不含高速公路）吸附後的起終點，再查一次汽車路線，兩者擇優。
  let carLocal = { error: 'skip' };
  const anchor = !bike.error ? bike : !foot.error ? foot : null;
  if (anchor?.waypoints?.length === 2) {
    const c2 = anchor.waypoints.map((w) => w.location.join(',')).join(';');
    carLocal = await safe(fetchRoutes('car', c2));
    if (seq !== state.nav.seq) return;
  }

  // 開車：合併兩組路線，去除重複後挑最快的
  const seen = new Set();
  const carAll = [car, carLocal].filter((r) => !r.error).flat().filter((r) => {
    const k = Math.round(r.distance / 20) + ':' + Math.round(r.duration / 10);
    return seen.has(k) ? false : (seen.add(k), true);
  });
  // 機車：只採用不走高速公路／交流道的路線
  const scooterAll = carAll.filter((r) => !usesFreeway(r));
  const raw = {
    car: carAll.length ? carAll : car,
    scooter: scooterAll.length ? scooterAll : carAll.length ? { error: '找不到不經高速公路的路線' } : car,
    bike,
    foot,
  };

  const results = {};
  NAV_MODES.forEach((m) => {
    const r = raw[m.id];
    if (r.error) { results[m.id] = { error: r.error }; return; }
    const routes = r.map((rt) => ({
      ...rt,
      // 機車：OSRM 沒有機車模式，使用不走高速公路的汽車路線，並以市區機車平均速度估算，取兩者中較長者
      duration: m.estimate ? Math.max(rt.duration, rt.distance / (SCOOTER_KMH / 3.6)) : rt.duration,
    }));
    routes.sort((a, b) => a.duration - b.duration); // 最佳路徑 = 所需時間最短
    results[m.id] = { routes: routes.slice(0, 3) };
  });
  state.nav.results = results;
  state.nav.routeIdx = 0;
  if (results[state.nav.mode]?.error) state.nav.mode = NAV_MODES.find((m) => !results[m.id].error)?.id || state.nav.mode;
  renderNavResults();
  drawRoute(true);
  if (NAV_MODES.every((m) => results[m.id].error)) toast('路線規劃失敗：' + results.car.error, 'error');
}

function renderNavResults() {
  const res = state.nav.results;
  const modesEl = $('#navModes'), sumEl = $('#navSummary'), stepsEl = $('#navSteps');
  if (!res) {
    modesEl.innerHTML = NAV_MODES.map((m) =>
      `<div class="nav-mode" style="--c:${m.color}"><div class="m-name">${m.icon} ${m.name}</div><div class="m-time">—</div><div class="m-dist">設定起終點後計算</div></div>`).join('');
    sumEl.innerHTML = '';
    stepsEl.innerHTML = '';
    return;
  }
  if (res === 'loading') {
    modesEl.innerHTML = NAV_MODES.map((m) =>
      `<div class="nav-mode" style="--c:${m.color}"><div class="m-name">${m.icon} ${m.name}</div><div class="m-time">⏳</div><div class="m-dist">計算中…</div></div>`).join('');
    sumEl.innerHTML = '';
    stepsEl.innerHTML = '';
    return;
  }

  const ok = NAV_MODES.filter((m) => !res[m.id].error);
  const fastest = ok.length ? ok.reduce((a, b) => (res[a.id].routes[0].duration <= res[b.id].routes[0].duration ? a : b)) : null;
  modesEl.innerHTML = NAV_MODES.map((m) => {
    const r = res[m.id];
    if (r.error) return `<div class="nav-mode err" style="--c:${m.color}"><div class="m-name">${m.icon} ${m.name}</div><div class="m-time">無法規劃</div><div class="m-dist">${esc(r.error)}</div></div>`;
    const best = r.routes[0];
    return `<button class="nav-mode ${state.nav.mode === m.id ? 'active' : ''}" data-mode="${m.id}" style="--c:${m.color}">
      ${fastest === m ? '<span class="m-tag">最快</span>' : ''}
      <div class="m-name">${m.icon} ${m.name}${m.estimate ? '<small>（估）</small>' : ''}</div>
      <div class="m-time">${fmtDuration(best.duration)}</div>
      <div class="m-dist">${fmtDistance(best.distance)}</div></button>`;
  }).join('');

  const mode = navMode(state.nav.mode);
  const cur = res[mode.id];
  if (!cur || cur.error) { sumEl.innerHTML = ''; stepsEl.innerHTML = ''; return; }
  const route = cur.routes[state.nav.routeIdx] || cur.routes[0];
  const alts = cur.routes.length > 1
    ? `<div class="alt-list">${cur.routes.map((r, i) =>
        `<div class="alt ${i === state.nav.routeIdx ? 'active' : ''}" data-alt="${i}" style="--c:${mode.color}">
          <span>${i === 0 ? '⭐ 最佳路徑' : `替代路線 ${i}`}${r.legs[0]?.summary ? `・經 ${esc(r.legs[0].summary)}` : ''}</span>
          <span>${fmtDuration(r.duration)}・${fmtDistance(r.distance)}</span></div>`).join('')}</div>`
    : '';
  sumEl.innerHTML = `
    <div><b style="color:${mode.color}">${mode.icon} ${mode.name}：${state.nav.routeIdx === 0 ? '最佳路徑' : '替代路線'}</b>
      ${fmtDuration(route.duration)}，${fmtDistance(route.distance)}</div>
    ${alts}
    <div class="note">※ 依 OpenStreetMap 路網以「所需時間最短」判斷最佳路徑，未計入即時路況與號誌等候。${mode.estimate ? `機車不行駛高速公路，時間依一般道路的汽車路線、以平均時速 ${SCOOTER_KMH} 公里估算。` : ''}</div>`;

  const steps = route.legs.flatMap((l) => l.steps);
  stepsEl.innerHTML = '<h3>路線指引</h3>' + steps.map((s) =>
    `<div class="nav-step" data-loc="${s.maneuver.location.join(',')}">
      <span class="ic">${stepIcon(s)}</span><span class="tx">${esc(stepText(s))}</span>
      <span class="ds">${s.distance > 0 ? fmtDistance(s.distance) : ''}</span></div>`).join('');
}

function drawRoute(fit) {
  if (!map.getSource('nav-main')) return;
  const res = state.nav.results;
  const empty = { type: 'FeatureCollection', features: [] };
  const cur = res && res !== 'loading' ? res[state.nav.mode] : null;
  if (!cur || cur.error) {
    map.getSource('nav-main').setData(empty);
    map.getSource('nav-alt').setData(empty);
    return;
  }
  const mode = navMode(state.nav.mode);
  const idx = Math.min(state.nav.routeIdx, cur.routes.length - 1);
  const main = cur.routes[idx];
  map.getSource('nav-main').setData({ type: 'Feature', properties: {}, geometry: main.geometry });
  map.getSource('nav-alt').setData({
    type: 'FeatureCollection',
    features: cur.routes.map((r, i) => ({ type: 'Feature', properties: { idx: i }, geometry: r.geometry })).filter((f) => f.properties.idx !== idx),
  });
  map.setPaintProperty('nav-main', 'line-color', mode.color);
  map.setPaintProperty('nav-main', 'line-dasharray', mode.id === 'foot' ? [1, 1.4] : [1, 0]);
  if (fit) {
    const b = new maplibregl.LngLatBounds();
    main.geometry.coordinates.forEach((c) => b.extend(c));
    map.fitBounds(b, { padding: { top: 60, bottom: 60, left: 60, right: 60 }, maxZoom: 17, duration: 900 });
  }
}

const DIRS = {
  left: '左轉', right: '右轉', 'slight left': '靠左', 'slight right': '靠右',
  'sharp left': '向左急轉', 'sharp right': '向右急轉', straight: '直行', uturn: '迴轉',
};
function stepText(s) {
  const t = s.maneuver.type, mod = s.maneuver.modifier || '';
  const dir = DIRS[mod] || '';
  const road = s.name ? `「${s.name}」` : '';
  switch (t) {
    case 'depart': return road ? `出發，沿${road}前進` : '出發';
    case 'arrive': return mod === 'left' ? '抵達終點（在左側）' : mod === 'right' ? '抵達終點（在右側）' : '抵達終點';
    case 'roundabout': case 'rotary':
      return `進入圓環，從第 ${s.maneuver.exit || 1} 個出口離開${road ? '，駛入' + road : ''}`;
    case 'exit roundabout': case 'exit rotary': return `離開圓環${road ? '，駛入' + road : ''}`;
    case 'merge': return `${dir ? dir + '，' : ''}匯入${road || '道路'}`;
    case 'fork': return `在岔路${dir || '繼續直行'}${road ? '，往' + road : ''}`;
    case 'on ramp': return `${dir}進入匝道${road}`;
    case 'off ramp': return `${dir}駛離匝道${road}`;
    case 'end of road': return `在路底${dir}${road ? '，進入' + road : ''}`;
    case 'new name': return `繼續前進${road ? '，道路名稱改為' + road : ''}`;
    case 'continue': return `${mod && mod !== 'straight' ? dir : '繼續直行'}${road ? '，沿' + road : ''}`;
    default: return `${dir || '繼續前進'}${road ? '，進入' + road : ''}`;
  }
}
function stepIcon(s) {
  const t = s.maneuver.type, mod = s.maneuver.modifier || '';
  if (t === 'depart') return '🟢';
  if (t === 'arrive') return '🏁';
  if (t === 'roundabout' || t === 'rotary' || t === 'exit roundabout' || t === 'exit rotary') return '🔄';
  if (mod === 'uturn') return '↩️';
  if (mod.includes('left')) return '⬅️';
  if (mod.includes('right')) return '➡️';
  return '⬆️';
}
