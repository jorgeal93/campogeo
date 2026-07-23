'use strict';

const DB_NAME = 'inventario-campo-db';
const DB_VERSION = 1;
const STORE_NAME = 'keyval';
const APP_STATE_KEY = 'app-state-v2';
const APP_VERSION = '0.3.1';

const state = {
  load: null,
  collections: {},
  activePlotId: null,
  lastPlotId: null,
  activeTab: 'cap',
  plotRenderLimit: 80,
};

let deferredInstallPrompt = null;
let saveTimer = null;
let toastTimer = null;
let importInProgress = false;
let parcelMap = null;
let parcelMarkerLayer = null;
let userLocationLayer = null;
let baseTileLayer = null;
const OFFLINE_TILE_CACHE = 'inventario-campo-map-tiles-v1';
const TILE_TEMPLATE_KEY = 'inventario-campo-tile-template';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function dbGet(key) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readonly');
    const request = transaction.objectStore(STORE_NAME).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    transaction.oncomplete = () => db.close();
  });
}

async function dbSet(key, value) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).put(value, key);
    transaction.oncomplete = () => { db.close(); resolve(); };
    transaction.onerror = () => reject(transaction.error);
  });
}

async function dbDelete(key) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).delete(key);
    transaction.oncomplete = () => { db.close(); resolve(); };
    transaction.onerror = () => reject(transaction.error);
  });
}

function getPersistedState() {
  return {
    load: state.load,
    collections: state.collections,
    activePlotId: state.activePlotId,
    lastPlotId: state.lastPlotId,
  };
}

async function saveStateNow() {
  clearTimeout(saveTimer);
  await dbSet(APP_STATE_KEY, getPersistedState());
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    dbSet(APP_STATE_KEY, getPersistedState())
      .catch((error) => showToast(`Falha ao salvar: ${error.message}`, true));
  }, 120);
}

function showToast(message, isError = false) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.toggle('error', isError);
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2800);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatDecimal(value, digits = 1) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString('pt-BR', { maximumFractionDigits: digits }) : '—';
}

function nowIso() {
  return new Date().toISOString();
}

function getPlot(plotId) {
  return state.load?.plots.find((plot) => String(plot.id) === String(plotId)) || null;
}

function normalizeCollection(collection, id) {
  if (!collection) return null;
  collection.plotId = String(collection.plotId || id);
  collection.status ||= 'in_progress';
  collection.stage ||= 'cap';
  collection.capClosed = Boolean(collection.capClosed);
  collection.currentLine = Number.isInteger(collection.currentLine) ? collection.currentLine : 1;
  collection.currentTree = Number.isInteger(collection.currentTree) ? collection.currentTree : 1;
  collection.trees = Array.isArray(collection.trees) ? collection.trees : [];
  collection.heightSampleIds = Array.isArray(collection.heightSampleIds) ? collection.heightSampleIds : [];
  collection.heightCursor = Number.isInteger(collection.heightCursor) ? collection.heightCursor : 0;
  collection.dominantIds = Array.isArray(collection.dominantIds) ? collection.dominantIds : [];
  collection.dominantConfirmedIds = Array.isArray(collection.dominantConfirmedIds) ? collection.dominantConfirmedIds : [];
  collection.dominantCursor = Number.isInteger(collection.dominantCursor) ? collection.dominantCursor : 0;
  collection.notes ||= '';
  collection.startedAt ||= nowIso();
  collection.updatedAt ||= nowIso();
  collection.completedAt ||= null;
  return collection;
}

function getCollection(plotId, create = false) {
  const id = String(plotId);
  if (!state.collections[id] && create) {
    state.collections[id] = {
      plotId: id,
      status: 'in_progress',
      stage: 'cap',
      capClosed: false,
      currentLine: 1,
      currentTree: 1,
      trees: [],
      heightSampleIds: [],
      heightCursor: 0,
      dominantIds: [],
      dominantConfirmedIds: [],
      dominantCursor: 0,
      notes: '',
      startedAt: nowIso(),
      updatedAt: nowIso(),
      completedAt: null,
    };
  }
  return normalizeCollection(state.collections[id] || null, id);
}

function getPlotStatus(plotId) {
  const collection = getCollection(plotId);
  if (!collection) return 'pending';
  return collection.status === 'completed' ? 'completed' : 'in_progress';
}

function statusLabel(status) {
  return ({ pending: 'Pendente', in_progress: 'Em andamento', completed: 'Concluída' })[status] || status;
}

function updateConnectionBadge() {
  const online = navigator.onLine;
  const badge = $('#connectionBadge');
  badge.textContent = online ? 'Online' : 'Offline';
  badge.classList.toggle('online', online);
}

function navigate(screenName) {
  $$('.screen').forEach((screen) => screen.classList.toggle('active', screen.dataset.screen === screenName));
  window.scrollTo(0, 0);
  if (screenName === 'home') renderDashboard();
  if (screenName === 'plots') renderPlots();
  if (screenName === 'map') setTimeout(renderParcelMap, 30);
  if (screenName === 'collection') renderCollection();
}

function parseNumberInput(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const normalized = text.replace(',', '.');
  const number = Number(normalized);
  return Number.isFinite(number) ? number : null;
}

function setImportStatus(title, detail = 'Não feche o aplicativo.', visible = true) {
  const box = $('#importStatus');
  if (!box) return;
  box.classList.toggle('hidden', !visible);
  $('#importStatusTitle').textContent = title;
  $('#importStatusDetail').textContent = detail;
}

function readFileAsArrayBuffer(file) {
  if (file && typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('Falha ao ler o arquivo selecionado.'));
    reader.onabort = () => reject(new Error('A leitura do arquivo foi cancelada.'));
    reader.readAsArrayBuffer(file);
  });
}

function readFileAsText(file) {
  if (file && typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Falha ao ler o arquivo selecionado.'));
    reader.onabort = () => reject(new Error('A leitura do arquivo foi cancelada.'));
    reader.readAsText(file, 'utf-8');
  });
}

function nextPaint() {
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

function openFilePicker() {
  const input = $('#fileInput');
  if (!input || importInProgress) return;
  input.value = '';
  try {
    if (typeof input.showPicker === 'function') input.showPicker();
    else input.click();
  } catch {
    input.click();
  }
}

async function applyImportedLoad(load, collections = {}, lastPlotId = null) {
  state.load = load;
  state.collections = collections;
  Object.entries(state.collections).forEach(([id, collection]) => normalizeCollection(collection, id));
  state.activePlotId = null;
  state.lastPlotId = lastPlotId;
  await saveStateNow();
  populateFilters();
  renderDashboard();
}

async function importFile(file) {
  if (!file || importInProgress) return;
  importInProgress = true;
  const fileName = file.name || 'arquivo selecionado';

  try {
    if (file.size === 0) throw new Error('O arquivo selecionado está vazio.');
    if (file.size > 50 * 1024 * 1024) throw new Error('O arquivo é muito grande para importar no celular.');

    setImportStatus('Abrindo arquivo…', `${fileName} • ${(file.size / 1024).toFixed(0)} KB`);
    await nextPaint();

    if (fileName.toLowerCase().endsWith('.json')) {
      const payload = JSON.parse(await readFileAsText(file));
      setImportStatus('Restaurando dados…', 'Salvando o conteúdo no aparelho.');
      await nextPaint();

      if (payload.type === 'inventario-campo-backup' && payload.data) {
        await applyImportedLoad(
          payload.data.load || null,
          payload.data.collections || {},
          payload.data.lastPlotId || null,
        );
        showToast('Backup restaurado com sucesso.');
        navigate('home');
        return;
      }

      if (payload.format === 'optimber-opt' && Array.isArray(payload.plots)) {
        await applyImportedLoad(payload, {}, null);
        showToast(`${payload.plots.length} parcelas importadas.`);
        navigate(window.L ? 'map' : 'plots');
        return;
      }

      throw new Error('O JSON não é um backup reconhecido deste aplicativo.');
    }

    if (!window.OptimberParser || typeof window.OptimberParser.parseOptBuffer !== 'function') {
      throw new Error('O leitor de cargas não foi carregado. Atualize a página e tente novamente.');
    }

    setImportStatus('Lendo carga .opt…', 'Decodificando propriedades, talhões e parcelas.');
    const buffer = await readFileAsArrayBuffer(file);
    await nextPaint();
    const parsed = window.OptimberParser.parseOptBuffer(buffer, fileName);

    setImportStatus('Salvando no aparelho…', `${parsed.summary.plots} parcelas encontradas.`);
    await nextPaint();
    await applyImportedLoad(parsed, {}, null);

    if (window.L) {
      showToast(`${parsed.summary.plots} parcelas importadas com sucesso.`);
      navigate('map');
    } else {
      showToast(`${parsed.summary.plots} parcelas importadas. O mapa será carregado quando houver internet.`);
      navigate('plots');
    }
  } catch (error) {
    console.error('Falha na importação:', error);
    setImportStatus('Não foi possível abrir a carga', error.message || 'Erro desconhecido.', true);
    showToast(error.message || 'Não foi possível importar a carga.', true);
    return;
  } finally {
    importInProgress = false;
    const input = $('#fileInput');
    if (input) input.value = '';
    if (state.load) setTimeout(() => setImportStatus('', '', false), 900);
  }
}

function renderDashboard() {
  const hasLoad = Boolean(state.load);
  $('#emptyLoad').classList.toggle('hidden', hasLoad);
  $('#loadDashboard').classList.toggle('hidden', !hasLoad);
  if (!hasLoad) return;

  const collections = Object.values(state.collections);
  const completed = collections.filter((item) => item.status === 'completed').length;
  const trees = collections.reduce((total, item) => total + (item.trees?.length || 0), 0);
  const total = state.load.plots.length;
  const percent = total ? Math.round((completed / total) * 100) : 0;
  const title = state.load.metadata.Nome || state.load.fileName || 'Carga importada';

  $('#loadTitle').textContent = title.replace(/\s*-\s*Licença:.*$/i, '');
  $('#metricPlots').textContent = total.toLocaleString('pt-BR');
  $('#metricCompleted').textContent = completed.toLocaleString('pt-BR');
  $('#metricPercent').textContent = `${percent}% do trabalho`;
  $('#metricStands').textContent = state.load.stands.length.toLocaleString('pt-BR');
  $('#metricTrees').textContent = trees.toLocaleString('pt-BR');
  $('#progressLabel').textContent = `${completed} de ${total}`;
  $('#progressBar').style.width = `${percent}%`;

  const resumable = state.lastPlotId && getCollection(state.lastPlotId)?.status !== 'completed' ? getPlot(state.lastPlotId) : null;
  $('#resumeButton').disabled = !resumable;
  $('#resumeDescription').textContent = resumable
    ? `Talhão ${resumable.stand?.name || '—'} • parcela ${resumable.parcel || resumable.id}`
    : 'Nenhuma parcela em andamento';
}

function populateFilters() {
  const filter = $('#speciesFilter');
  const species = [...new Set((state.load?.stands || []).map((stand) => stand.species).filter(Boolean))].sort();
  filter.innerHTML = '<option value="all">Todas as espécies</option>' + species.map((item) => `<option value="${escapeHtml(item)}">${escapeHtml(item)}</option>`).join('');
}

function renderPlots() {
  if (!state.load) {
    navigate('home');
    return;
  }

  const query = $('#plotSearch').value.trim().toLowerCase();
  const status = $('#statusFilter').value;
  const species = $('#speciesFilter').value;

  const filtered = state.load.plots.filter((plot) => {
    const plotStatus = getPlotStatus(plot.id);
    const haystack = `${plot.id} ${plot.parcel} ${plot.stand?.name || ''} ${plot.stand?.species || ''}`.toLowerCase();
    return (!query || haystack.includes(query))
      && (status === 'all' || plotStatus === status)
      && (species === 'all' || plot.stand?.species === species);
  });

  const visible = filtered.slice(0, state.plotRenderLimit);
  const list = $('#plotList');
  list.innerHTML = visible.map((plot) => {
    const plotStatus = getPlotStatus(plot.id);
    const collection = getCollection(plot.id);
    const buttonText = plotStatus === 'completed' ? 'Revisar parcela' : collection ? 'Continuar coleta' : 'Iniciar coleta';
    return `
      <article class="plot-card">
        <div>
          <span class="eyebrow">TALHÃO ${escapeHtml(plot.stand?.name || 'NÃO VINCULADO')}</span>
          <h3>Parcela ${escapeHtml(plot.parcel || plot.id)}</h3>
          <div class="plot-meta">
            <span>Espécie: ${escapeHtml(plot.stand?.species || '—')}</span>
            <span>Área: ${plot.areaNumber ? `${formatDecimal(plot.areaNumber, 2)} m²` : '—'}</span>
            <span>${collection?.trees?.length || 0} árvores</span>
          </div>
        </div>
        <span class="plot-status ${plotStatus}">${statusLabel(plotStatus)}</span>
        <div class="plot-card-actions">
          <button class="plot-open" type="button" data-open-plot="${escapeHtml(plot.id)}">${buttonText}</button>
          <button class="plot-gps" type="button" data-nav-plot="${escapeHtml(plot.id)}" ${plot.coordinate?.easting ? '' : 'disabled'}>⌖</button>
        </div>
      </article>`;
  }).join('');

  if (filtered.length > visible.length) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'secondary-button full-width';
    more.textContent = `Mostrar mais (${filtered.length - visible.length})`;
    more.addEventListener('click', () => { state.plotRenderLimit += 80; renderPlots(); });
    list.append(more);
  }

  $('#plotListEmpty').classList.toggle('hidden', filtered.length > 0);
  $$('[data-open-plot]', list).forEach((button) => button.addEventListener('click', () => openPlot(button.dataset.openPlot)));
  $$('[data-nav-plot]', list).forEach((button) => button.addEventListener('click', () => openNavigation(getPlot(button.dataset.navPlot))));
}


function getPlotLatLon(plot) {
  if (plot.__latLon && Number.isFinite(plot.__latLon.lat) && Number.isFinite(plot.__latLon.lon)) return plot.__latLon;
  const converted = utmToLatLon(plot.coordinate);
  if (converted) plot.__latLon = converted;
  return converted;
}

function markerIcon(status) {
  return L.divIcon({
    className: '',
    html: `<div class="parcel-marker ${status}" style="width:16px;height:16px"></div>`,
    iconSize: [16, 16],
    iconAnchor: [8, 8],
    popupAnchor: [0, -10],
  });
}

function mapPopupHtml(plot) {
  const status = getPlotStatus(plot.id);
  const collection = getCollection(plot.id);
  const title = plot.parcel && plot.parcel !== '0' ? plot.parcel : plot.id;
  return `<div class="map-popup">
    <h3>Parcela ${escapeHtml(title)}</h3>
    <p><strong>Talhão:</strong> ${escapeHtml(plot.stand?.name || 'Não vinculado')}</p>
    <p><strong>Espécie:</strong> ${escapeHtml(plot.stand?.species || '—')}</p>
    <p><strong>Status:</strong> ${escapeHtml(statusLabel(status))}</p>
    <p><strong>Árvores:</strong> ${collection?.trees?.length || 0}</p>
    <div class="map-popup-actions">
      <button class="open" type="button" data-map-open="${escapeHtml(plot.id)}">${status === 'completed' ? 'Revisar' : collection ? 'Continuar' : 'Iniciar coleta'}</button>
      <button class="navigate" type="button" data-map-nav="${escapeHtml(plot.id)}">Navegar</button>
    </div>
  </div>`;
}

function ensureMap() {
  if (!window.L) {
    $('#mapSummary').textContent = 'O mapa precisa de internet no primeiro acesso para carregar o componente cartográfico.';
    return false;
  }
  if (parcelMap) return true;
  parcelMap = L.map('parcelMap', { zoomControl: true, preferCanvas: true });
  const savedTemplate = localStorage.getItem(TILE_TEMPLATE_KEY);
  const onlineTemplate = savedTemplate || 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
  baseTileLayer = L.tileLayer(onlineTemplate, {
    maxZoom: 19,
    attribution: savedTemplate ? 'Mapa offline configurado pelo usuário' : '&copy; OpenStreetMap',
    crossOrigin: true,
  }).addTo(parcelMap);
  parcelMarkerLayer = L.layerGroup().addTo(parcelMap);
  parcelMap.on('popupopen', (event) => {
    const root = event.popup.getElement();
    root?.querySelector('[data-map-open]')?.addEventListener('click', (clickEvent) => openPlot(clickEvent.currentTarget.dataset.mapOpen));
    root?.querySelector('[data-map-nav]')?.addEventListener('click', (clickEvent) => openNavigation(getPlot(clickEvent.currentTarget.dataset.mapNav)));
  });
  return true;
}

function renderParcelMap() {
  if (!state.load) { navigate('home'); return; }
  if (!ensureMap()) return;
  parcelMap.invalidateSize();
  parcelMarkerLayer.clearLayers();

  const query = ($('#mapSearch')?.value || '').trim().toLowerCase();
  const statusFilter = $('#mapStatusFilter')?.value || 'all';
  const bounds = [];
  let validCoordinates = 0;
  let shown = 0;

  for (const plot of state.load.plots) {
    const position = getPlotLatLon(plot);
    if (!position) continue;
    validCoordinates += 1;
    const status = getPlotStatus(plot.id);
    const haystack = `${plot.id} ${plot.parcel} ${plot.stand?.name || ''} ${plot.stand?.species || ''}`.toLowerCase();
    if (query && !haystack.includes(query)) continue;
    if (statusFilter !== 'all' && status !== statusFilter) continue;
    shown += 1;
    const marker = L.marker([position.lat, position.lon], { icon: markerIcon(status), title: `Parcela ${plot.parcel || plot.id}` });
    marker.bindPopup(mapPopupHtml(plot), { minWidth: 220, maxWidth: 280 });
    marker.addTo(parcelMarkerLayer);
    bounds.push([position.lat, position.lon]);
  }

  if (bounds.length) {
    parcelMap.fitBounds(bounds, { padding: [25, 25], maxZoom: 16 });
  } else {
    parcelMap.setView([-24.5, -51.5], 6);
  }
  $('#mapSummary').textContent = `${shown} pontos exibidos • ${validCoordinates} parcelas com coordenadas válidas`;
}


function tileXY(lat, lon, zoom) {
  const n = 2 ** zoom;
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = lat * Math.PI / 180;
  const y = Math.floor((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2 * n);
  return { x: Math.max(0, Math.min(n - 1, x)), y: Math.max(0, Math.min(n - 1, y)) };
}

function buildTileUrl(template, z, x, y) {
  const subdomain = ['a', 'b', 'c'][(x + y) % 3];
  return template.replace('{s}', subdomain).replace('{z}', z).replace('{x}', x).replace('{y}', y);
}

function enumerateVisibleTiles(minZoom, maxZoom) {
  if (!parcelMap) return [];
  const bounds = parcelMap.getBounds();
  const tiles = [];
  for (let z = minZoom; z <= maxZoom; z += 1) {
    const nw = tileXY(bounds.getNorth(), bounds.getWest(), z);
    const se = tileXY(bounds.getSouth(), bounds.getEast(), z);
    for (let x = nw.x; x <= se.x; x += 1) {
      for (let y = nw.y; y <= se.y; y += 1) tiles.push({ z, x, y });
    }
  }
  return tiles;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / 1024 / 1024;
  return mb < 1000 ? `${mb.toFixed(mb < 100 ? 1 : 0)} MB` : `${(mb / 1024).toFixed(1)} GB`;
}

function getOfflineSettings() {
  const template = ($('#offlineTileTemplate')?.value || '').trim();
  const minZoom = Number($('#offlineMinZoom')?.value || 13);
  const maxZoom = Number($('#offlineMaxZoom')?.value || 15);
  return { template, minZoom, maxZoom };
}

function isBlockedPublicOsmTemplate(template) {
  try {
    const host = new URL(template.replace('{s}', 'a').replace('{z}', '1').replace('{x}', '1').replace('{y}', '1')).hostname;
    return host === 'tile.openstreetmap.org' || host.endsWith('.tile.openstreetmap.org');
  } catch { return false; }
}

async function updateOfflineStorageInfo() {
  if (!('caches' in window)) return;
  const cache = await caches.open(OFFLINE_TILE_CACHE);
  const keys = await cache.keys();
  const estimate = navigator.storage?.estimate ? await navigator.storage.estimate() : null;
  const usage = estimate?.usage ? ` • armazenamento usado no app: ${formatBytes(estimate.usage)}` : '';
  $('#offlineStorageInfo').textContent = `${keys.length} blocos de mapa salvos${usage}`;
}

function estimateOfflineArea() {
  const { template, minZoom, maxZoom } = getOfflineSettings();
  if (!template) {
    $('#offlineEstimate').textContent = 'Informe a URL do provedor';
    return null;
  }
  if (maxZoom < minZoom) {
    $('#offlineEstimate').textContent = 'Zoom final deve ser maior';
    return null;
  }
  const tiles = enumerateVisibleTiles(minZoom, maxZoom);
  const estimatedBytes = tiles.length * 26000;
  $('#offlineEstimate').textContent = `${tiles.length.toLocaleString('pt-BR')} blocos • cerca de ${formatBytes(estimatedBytes)}`;
  return tiles;
}

function openOfflineMapDialog() {
  if (!ensureMap()) return;
  const saved = localStorage.getItem(TILE_TEMPLATE_KEY) || '';
  $('#offlineTileTemplate').value = saved;
  estimateOfflineArea();
  updateOfflineStorageInfo().catch(() => {});
  $('#offlineMapDialog').showModal();
}

async function downloadOfflineArea() {
  const { template, minZoom, maxZoom } = getOfflineSettings();
  if (!template) { showToast('Informe o servidor de mapas que autoriza uso offline.', true); return; }
  if (isBlockedPublicOsmTemplate(template)) { showToast('O servidor público do OpenStreetMap proíbe pré-download. Use um provedor autorizado.', true); return; }
  const tiles = enumerateVisibleTiles(minZoom, maxZoom);
  if (!tiles.length) { showToast('Nenhuma área visível para baixar.', true); return; }
  if (tiles.length > 12000) { showToast('Área muito grande. Aproxime o mapa ou reduza o zoom final.', true); return; }
  if (!navigator.onLine) { showToast('Conecte-se à internet para baixar o pacote.', true); return; }

  const button = $('#offlineDownloadButton');
  button.disabled = true;
  localStorage.setItem(TILE_TEMPLATE_KEY, template);
  const cache = await caches.open(OFFLINE_TILE_CACHE);
  let completed = 0;
  let failed = 0;
  const queue = [...tiles];

  async function worker() {
    while (queue.length) {
      const tile = queue.shift();
      const url = buildTileUrl(template, tile.z, tile.x, tile.y);
      try {
        const request = new Request(url, { mode: 'cors', credentials: 'omit', cache: 'no-store' });
        const existing = await cache.match(request);
        if (!existing) {
          const response = await fetch(request);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          await cache.put(request, response.clone());
        }
      } catch { failed += 1; }
      completed += 1;
      if (completed % 8 === 0 || completed === tiles.length) {
        const percent = Math.round((completed / tiles.length) * 100);
        $('#offlineProgressBar').style.width = `${percent}%`;
        $('#offlineProgressPercent').textContent = `${percent}%`;
        $('#offlineProgressLabel').textContent = `${completed.toLocaleString('pt-BR')} de ${tiles.length.toLocaleString('pt-BR')} blocos`;
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: 4 }, worker));
    if (baseTileLayer) parcelMap.removeLayer(baseTileLayer);
    baseTileLayer = L.tileLayer(template, { maxZoom: 19, crossOrigin: true, attribution: 'Mapa offline configurado pelo usuário' }).addTo(parcelMap);
    await updateOfflineStorageInfo();
    showToast(failed ? `Download concluído com ${failed} falhas.` : 'Mapa da área salvo para uso offline.');
  } finally {
    button.disabled = false;
  }
}

async function clearOfflineMaps() {
  await caches.delete(OFFLINE_TILE_CACHE);
  $('#offlineProgressBar').style.width = '0%';
  $('#offlineProgressPercent').textContent = '0%';
  $('#offlineProgressLabel').textContent = 'Nenhum download em andamento';
  await updateOfflineStorageInfo();
  showToast('Mapas offline removidos.');
}

function locateUserOnMap() {
  if (!ensureMap()) return;
  if (!navigator.geolocation) { showToast('GPS indisponível neste navegador.', true); return; }
  const button = $('#mapLocateButton');
  button.disabled = true;
  navigator.geolocation.getCurrentPosition((position) => {
    const latlng = [position.coords.latitude, position.coords.longitude];
    if (userLocationLayer) userLocationLayer.remove();
    userLocationLayer = L.marker(latlng, {
      icon: L.divIcon({ className: '', html: '<div class="user-location-marker"></div>', iconSize: [26, 26], iconAnchor: [13, 13] }),
      zIndexOffset: 1000,
    }).addTo(parcelMap).bindPopup('Sua localização atual');
    L.circle(latlng, { radius: Math.max(position.coords.accuracy || 0, 5), weight: 1, fillOpacity: .08 }).addTo(parcelMap);
    parcelMap.setView(latlng, 17);
    button.disabled = false;
    showToast(`Localização encontrada com precisão aproximada de ${Math.round(position.coords.accuracy)} m.`);
  }, (error) => {
    button.disabled = false;
    showToast(error.message || 'Não foi possível obter sua localização.', true);
  }, { enableHighAccuracy: true, timeout: 18000, maximumAge: 5000 });
}

function openPlot(plotId) {
  state.activePlotId = String(plotId);
  state.lastPlotId = String(plotId);
  const collection = getCollection(plotId, true);
  state.activeTab = collection.stage || 'cap';
  collection.updatedAt = nowIso();
  scheduleSave();
  navigate('collection');
}

function renderCollection() {
  const plot = getPlot(state.activePlotId);
  if (!plot) {
    navigate('plots');
    return;
  }
  const collection = getCollection(plot.id, true);
  const title = plot.parcel && plot.parcel !== '0' ? plot.parcel : plot.id;

  $('#collectionTalhao').textContent = `TALHÃO ${plot.stand?.name || 'NÃO VINCULADO'}`;
  $('#collectionPlotTitle').textContent = `Parcela ${title}`;
  $('#contextSpecies').textContent = plot.stand?.species || '—';
  $('#contextArea').textContent = plot.areaNumber ? `${formatDecimal(plot.areaNumber, 2)} m²` : '—';
  $('#contextTrees').textContent = String(collection.trees.length);
  $('#currentLine').textContent = String(collection.currentLine);
  $('#currentTree').textContent = String(collection.currentTree);
  $('#treeCountBadge').textContent = String(collection.trees.length);
  $('#plotNotes').value = collection.notes || '';

  fillCollectionSelects(plot);
  renderTreeList(collection);
  renderHeightStage(collection);
  renderDominantStage(collection);
  renderReview(collection);
  renderParcelProgress(collection);
  updateCapLock(collection);
  setActiveTab(state.activeTab || collection.stage || 'cap', false);
  updateTabState(collection);
}

function fillCollectionSelects(plot) {
  const currentSpecies = $('#treeSpecies').value;
  const species = [...new Set([plot.stand?.species, ...(state.load.species || [])].filter(Boolean))];
  $('#treeSpecies').innerHTML = species.map((item) => `<option value="${escapeHtml(item)}">${escapeHtml(item)}</option>`).join('');
  $('#treeSpecies').value = species.includes(currentSpecies) ? currentSpecies : (plot.stand?.species || species[0] || '');

  const currentClassification = $('#treeClassification').value;
  const classifications = state.load.classifications || [];
  $('#treeClassification').innerHTML = classifications.map((item) => `<option value="${escapeHtml(item.code)}">${escapeHtml(item.code)} • ${escapeHtml(item.symbol || '.')} ${escapeHtml(item.description)}</option>`).join('');
  $('#treeClassification').value = classifications.some((item) => item.code === currentClassification) ? currentClassification : (classifications[0]?.code || '101');

  const metadata = state.load.metadata;
  $('#extra1Label').textContent = `${metadata.NomeExtra1 || 'Extra 1'}${metadata.UnidadeMedidaExtra1 ? ` (${metadata.UnidadeMedidaExtra1})` : ''}`;
  $('#extra2Label').textContent = `${metadata.NomeExtra2 || 'Extra 2'}${metadata.UnidadeMedidaExtra2 ? ` (${metadata.UnidadeMedidaExtra2})` : ''}`;
  $('#extra1Field').classList.toggle('hidden', metadata.AtivarCampoExtra1 === '0');
  $('#extra2Field').classList.toggle('hidden', metadata.AtivarCampoExtra2 === '0');
}

function updateCapLock(collection) {
  const locked = collection.capClosed || collection.status === 'completed';
  $('#capLockedNotice').classList.toggle('hidden', !locked);
  $$('input, select, button', $('#treeForm')).forEach((element) => { element.disabled = locked; });
  $('#finishCapButton').textContent = collection.capClosed ? 'Reabrir coleta de CAP' : 'Encerrar CAP e selecionar alturas';
  $('#finishCapButton').disabled = collection.status === 'completed';
}

function renderTreeList(collection) {
  const list = $('#treeList');
  if (!collection.trees.length) {
    list.innerHTML = '<div class="empty-state"><h2>Nenhuma árvore</h2><p>O primeiro registro aparecerá aqui.</p></div>';
    return;
  }
  list.innerHTML = [...collection.trees].reverse().slice(0, 30).map((tree) => `
    <article class="tree-item">
      <span class="tree-sequence">${escapeHtml(tree.line)}.${escapeHtml(tree.number)}</span>
      <div><strong>CAP ${formatDecimal(tree.cap)} cm${tree.height ? ` • ${formatDecimal(tree.height)} m` : ''}</strong><small>${escapeHtml(tree.species || '—')} • código ${escapeHtml(tree.classification || '—')}${tree.dominant ? ' • dominante' : ''}</small></div>
      <button type="button" data-edit-tree="${escapeHtml(tree.id)}" aria-label="Editar árvore">✎</button>
    </article>`).join('');
  $$('[data-edit-tree]', list).forEach((button) => button.addEventListener('click', () => openTreeEditor(button.dataset.editTree)));
}

function saveTree(event) {
  event.preventDefault();
  const plot = getPlot(state.activePlotId);
  const collection = getCollection(plot.id, true);
  if (collection.capClosed || collection.status === 'completed') return;

  const cap = parseNumberInput($('#treeCap').value);
  const minCap = Number(state.load.metadata.MedidaMinima || 1);
  const maxCap = Number(state.load.metadata.MedidaMaxima || 300);
  const minHeight = Number(state.load.metadata.AlturaMinima || 2);
  const maxHeight = Number(state.load.metadata.AlturaMaxima || 60);

  if (cap === null || cap < minCap || cap > maxCap) {
    showToast(`Informe um CAP entre ${minCap} e ${maxCap} cm.`, true);
    $('#treeCap').focus();
    return;
  }

  const tree = {
    id: `${collection.currentLine}-${collection.currentTree}`,
    line: collection.currentLine,
    number: collection.currentTree,
    cap,
    height: null,
    species: $('#treeSpecies').value,
    classification: $('#treeClassification').value,
    extra1: parseNumberInput($('#treeExtra1').value),
    extra2: parseNumberInput($('#treeExtra2').value),
    dominant: false,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };

  collection.trees.push(tree);
  collection.currentTree += 1;
  collection.updatedAt = nowIso();
  collection.status = 'in_progress';
  state.lastPlotId = plot.id;
  $('#treeForm').reset();
  fillCollectionSelects(plot);
  $('#treeCap').focus();
  scheduleSave();
  renderCollection();
  showToast(`Árvore ${tree.line}.${tree.number} salva.`);
}

function endLine() {
  const collection = getCollection(state.activePlotId, true);
  if (collection.capClosed) return;
  collection.currentLine += 1;
  collection.currentTree = 1;
  collection.updatedAt = nowIso();
  scheduleSave();
  renderCollection();
  $('#treeCap').focus();
  showToast(`Linha ${collection.currentLine} iniciada.`);
}

function evenlySelectTrees(trees, count) {
  if (!trees.length || count <= 0) return [];
  if (count >= trees.length) return trees.map((tree) => tree.id);
  const selected = [];
  for (let i = 0; i < count; i += 1) {
    const index = Math.floor((i * trees.length) / count);
    if (!selected.includes(trees[index].id)) selected.push(trees[index].id);
  }
  for (const tree of trees) {
    if (selected.length >= count) break;
    if (!selected.includes(tree.id)) selected.push(tree.id);
  }
  return selected;
}

function requiredHeightCount(collection) {
  const total = collection.trees.length;
  const minimum = Number(state.load.metadata.MinimoAlturasPorParcela || 10);
  return Math.min(total, Math.max(minimum, Math.ceil(total * 0.2)));
}

function toggleCapStage() {
  const collection = getCollection(state.activePlotId, true);
  if (collection.status === 'completed') return;

  if (collection.capClosed) {
    collection.capClosed = false;
    collection.stage = 'cap';
    collection.heightSampleIds = [];
    collection.heightCursor = 0;
    collection.dominantIds = [];
    collection.dominantConfirmedIds = [];
    collection.dominantCursor = 0;
    collection.trees.forEach((tree) => { tree.dominant = false; });
    state.activeTab = 'cap';
    showToast('Coleta de CAP reaberta. As seleções serão refeitas.');
  } else {
    if (!collection.trees.length) {
      showToast('Registre pelo menos uma árvore antes de encerrar o CAP.', true);
      return;
    }
    collection.capClosed = true;
    collection.heightSampleIds = evenlySelectTrees(collection.trees, requiredHeightCount(collection));
    collection.heightCursor = Math.max(0, collection.heightSampleIds.findIndex((id) => { const tree = collection.trees.find((item) => item.id === id); return !Number.isFinite(tree?.height); }));
    collection.stage = 'heights';
    state.activeTab = 'heights';
    showToast(`${collection.heightSampleIds.length} árvores selecionadas para altura.`);
  }

  collection.updatedAt = nowIso();
  scheduleSave();
  renderCollection();
}

function orderedHeightTrees(collection) {
  return collection.heightSampleIds
    .map((id) => collection.trees.find((tree) => tree.id === id))
    .filter(Boolean)
    .sort((a, b) => (a.line - b.line) || (a.number - b.number));
}

function clampHeightCursor(collection, trees) {
  if (!Number.isInteger(collection.heightCursor)) collection.heightCursor = 0;
  collection.heightCursor = Math.max(0, Math.min(collection.heightCursor, Math.max(0, trees.length - 1)));
}

function renderHeightStage(collection) {
  const required = requiredHeightCount(collection);
  $('#heightRequirementText').textContent = collection.capClosed
    ? `${required} árvores amostrais em sequência. Salve uma altura por vez.`
    : 'Encerre o CAP para selecionar automaticamente as árvores.';

  const trees = orderedHeightTrees(collection);
  const hasTrees = trees.length > 0;
  $('#heightSequentialEmpty').classList.toggle('hidden', hasTrees);
  $('#heightSequentialCard').classList.toggle('hidden', !hasTrees);
  if (!hasTrees) return;

  clampHeightCursor(collection, trees);
  const tree = trees[collection.heightCursor];
  const completed = trees.filter((item) => Number.isFinite(item.height)).length;
  const percent = Math.round((completed / trees.length) * 100);

  $('#heightProgressLabel').textContent = `Altura ${collection.heightCursor + 1} de ${trees.length}`;
  $('#heightProgressPercent').textContent = `${percent}%`;
  $('#heightProgressBar').style.width = `${percent}%`;
  $('#heightTreeSequence').textContent = `${tree.line}.${tree.number}`;
  $('#heightTreeDetails').textContent = `CAP ${formatDecimal(tree.cap)} cm • ${tree.species || '—'}`;
  $('#heightSequentialInput').value = tree.height ?? '';
  $('#heightSequentialInput').disabled = collection.status === 'completed';
  $('#previousHeightButton').disabled = collection.heightCursor === 0 || collection.status === 'completed';
  $('#saveNextHeightButton').disabled = collection.status === 'completed';
  $('#saveNextHeightButton').textContent = collection.heightCursor === trees.length - 1
    ? 'Salvar e concluir alturas'
    : 'Salvar e próxima →';
}

function moveHeightCursor(direction) {
  const collection = getCollection(state.activePlotId, true);
  const trees = orderedHeightTrees(collection);
  if (!trees.length) return;
  clampHeightCursor(collection, trees);
  collection.heightCursor = Math.max(0, Math.min(collection.heightCursor + direction, trees.length - 1));
  collection.updatedAt = nowIso();
  scheduleSave();
  renderHeightStage(collection);
  setTimeout(() => $('#heightSequentialInput').focus(), 0);
}

function saveSequentialHeight() {
  const collection = getCollection(state.activePlotId, true);
  const trees = orderedHeightTrees(collection);
  if (!trees.length || collection.status === 'completed') return;
  clampHeightCursor(collection, trees);

  const minHeight = Number(state.load.metadata.AlturaMinima || 2);
  const maxHeight = Number(state.load.metadata.AlturaMaxima || 60);
  const height = parseNumberInput($('#heightSequentialInput').value);
  if (height === null || height < minHeight || height > maxHeight) {
    showToast(`Informe uma altura entre ${minHeight} e ${maxHeight} m.`, true);
    $('#heightSequentialInput').focus();
    return;
  }

  const tree = trees[collection.heightCursor];
  tree.height = height;
  tree.updatedAt = nowIso();
  collection.updatedAt = nowIso();

  if (collection.heightCursor < trees.length - 1) {
    collection.heightCursor += 1;
    scheduleSave();
    renderHeightStage(collection);
    setTimeout(() => $('#heightSequentialInput').focus(), 0);
    showToast(`Altura da árvore ${tree.line}.${tree.number} salva.`);
    return;
  }

  const missingIndex = trees.findIndex((item) => !Number.isFinite(item.height));
  if (missingIndex >= 0) {
    collection.heightCursor = missingIndex;
    scheduleSave();
    renderHeightStage(collection);
    showToast('Ainda existe uma altura pendente.', true);
    return;
  }

  collection.stage = 'dominants';
  state.activeTab = 'dominants';
  scheduleSave();
  renderCollection();
  showToast('Alturas concluídas. Agora confirme as dominantes.');
}

function dominantMinimum() {
  return Number(state.load.metadata.MinimoDominantesPorParcela || 4);
}

function hasFinishedHeights(collection) {
  const minHeight = Number(state.load.metadata.AlturaMinima || 2);
  const maxHeight = Number(state.load.metadata.AlturaMaxima || 60);
  const trees = orderedHeightTrees(collection);
  return trees.length > 0 && trees.every((tree) => Number.isFinite(tree.height) && tree.height >= minHeight && tree.height <= maxHeight);
}

function prepareDominants(collection, force = false) {
  const count = Math.min(collection.trees.length, dominantMinimum());
  const validExisting = collection.dominantIds
    .map((id) => collection.trees.find((tree) => tree.id === id))
    .filter(Boolean);

  if (!force && validExisting.length === count && count > 0) {
    collection.trees.forEach((tree) => { tree.dominant = collection.dominantIds.includes(tree.id); });
    return;
  }

  const selected = [...collection.trees]
    .sort((a, b) => (b.cap - a.cap) || (a.line - b.line) || (a.number - b.number))
    .slice(0, count)
    .sort((a, b) => (a.line - b.line) || (a.number - b.number));

  const previousIds = collection.dominantIds || [];
  const nextIds = selected.map((tree) => tree.id);
  const selectionChanged = force || previousIds.length !== nextIds.length || previousIds.some((id) => !nextIds.includes(id));
  collection.dominantIds = nextIds;
  if (selectionChanged) collection.dominantConfirmedIds = [];
  collection.dominantConfirmedIds = collection.dominantConfirmedIds.filter((id) => nextIds.includes(id));
  collection.trees.forEach((tree) => { tree.dominant = collection.dominantIds.includes(tree.id); });
  const firstPending = selected.findIndex((tree) => !collection.dominantConfirmedIds.includes(tree.id));
  collection.dominantCursor = firstPending >= 0 ? firstPending : 0;
  collection.updatedAt = nowIso();
}

function orderedDominantTrees(collection) {
  return collection.dominantIds
    .map((id) => collection.trees.find((tree) => tree.id === id))
    .filter(Boolean)
    .sort((a, b) => (a.line - b.line) || (a.number - b.number));
}

function clampDominantCursor(collection, trees) {
  if (!Number.isInteger(collection.dominantCursor)) collection.dominantCursor = 0;
  collection.dominantCursor = Math.max(0, Math.min(collection.dominantCursor, Math.max(0, trees.length - 1)));
}

function renderDominantStage(collection) {
  const minimum = Math.min(collection.trees.length, dominantMinimum());
  const heightsFinished = hasFinishedHeights(collection);
  $('#dominantRequirementText').textContent = heightsFinished
    ? `${minimum} maiores árvores chamadas em sequência. Meça uma dominante por vez.`
    : 'Conclua todas as alturas amostrais para liberar as dominantes.';

  if (heightsFinished && minimum > 0 && collection.dominantIds.length !== minimum) {
    prepareDominants(collection);
    scheduleSave();
  }

  const trees = orderedDominantTrees(collection);
  const hasTrees = heightsFinished && trees.length > 0;
  $('#dominantSequentialEmpty').classList.toggle('hidden', hasTrees);
  $('#dominantSequentialCard').classList.toggle('hidden', !hasTrees);
  if (!hasTrees) return;

  clampDominantCursor(collection, trees);
  const tree = trees[collection.dominantCursor];
  const minHeight = Number(state.load.metadata.AlturaMinima || 2);
  const maxHeight = Number(state.load.metadata.AlturaMaxima || 60);
  const completed = trees.filter((item) => collection.dominantConfirmedIds.includes(item.id) && Number.isFinite(item.height) && item.height >= minHeight && item.height <= maxHeight).length;
  const percent = Math.round((completed / trees.length) * 100);

  $('#dominantProgressLabel').textContent = `Dominante ${collection.dominantCursor + 1} de ${trees.length}`;
  $('#dominantProgressPercent').textContent = `${percent}%`;
  $('#dominantProgressBar').style.width = `${percent}%`;
  $('#dominantTreeSequence').textContent = `${tree.line}.${tree.number}`;
  $('#dominantTreeDetails').textContent = `CAP ${formatDecimal(tree.cap)} cm • ${tree.species || '—'}${collection.dominantConfirmedIds.includes(tree.id) ? ' • dominante confirmada' : Number.isFinite(tree.height) ? ' • altura amostral disponível' : ''}`;
  $('#dominantSequentialInput').value = tree.height ?? '';
  $('#dominantSequentialInput').disabled = collection.status === 'completed';
  $('#previousDominantButton').disabled = collection.dominantCursor === 0 || collection.status === 'completed';
  $('#saveNextDominantButton').disabled = collection.status === 'completed';
  $('#reselectDominantsButton').disabled = collection.status === 'completed';
  $('#saveNextDominantButton').textContent = collection.dominantCursor === trees.length - 1
    ? 'Salvar e revisar parcela'
    : 'Salvar e próxima →';
}

function moveDominantCursor(direction) {
  const collection = getCollection(state.activePlotId, true);
  const trees = orderedDominantTrees(collection);
  if (!trees.length) return;
  clampDominantCursor(collection, trees);
  collection.dominantCursor = Math.max(0, Math.min(collection.dominantCursor + direction, trees.length - 1));
  collection.updatedAt = nowIso();
  scheduleSave();
  renderDominantStage(collection);
  setTimeout(() => $('#dominantSequentialInput').focus(), 0);
}

function reselectDominants() {
  const collection = getCollection(state.activePlotId, true);
  if (!hasFinishedHeights(collection) || collection.status === 'completed') return;
  prepareDominants(collection, true);
  collection.stage = 'dominants';
  state.activeTab = 'dominants';
  scheduleSave();
  renderCollection();
  setTimeout(() => $('#dominantSequentialInput').focus(), 0);
  showToast(`${collection.dominantIds.length} maiores árvores selecionadas novamente.`);
}

function saveSequentialDominant() {
  const collection = getCollection(state.activePlotId, true);
  const trees = orderedDominantTrees(collection);
  if (!trees.length || collection.status === 'completed') return;
  clampDominantCursor(collection, trees);

  const minHeight = Number(state.load.metadata.AlturaMinima || 2);
  const maxHeight = Number(state.load.metadata.AlturaMaxima || 60);
  const height = parseNumberInput($('#dominantSequentialInput').value);
  if (height === null || height < minHeight || height > maxHeight) {
    showToast(`Informe uma altura entre ${minHeight} e ${maxHeight} m.`, true);
    $('#dominantSequentialInput').focus();
    return;
  }

  const tree = trees[collection.dominantCursor];
  tree.height = height;
  tree.dominant = true;
  if (!collection.dominantConfirmedIds.includes(tree.id)) collection.dominantConfirmedIds.push(tree.id);
  tree.updatedAt = nowIso();
  collection.updatedAt = nowIso();

  if (collection.dominantCursor < trees.length - 1) {
    collection.dominantCursor += 1;
    scheduleSave();
    renderCollection();
    setTimeout(() => $('#dominantSequentialInput').focus(), 0);
    showToast(`Dominante ${tree.line}.${tree.number} salva.`);
    return;
  }

  const missingIndex = trees.findIndex((item) => !collection.dominantConfirmedIds.includes(item.id) || !Number.isFinite(item.height) || item.height < minHeight || item.height > maxHeight);
  if (missingIndex >= 0) {
    collection.dominantCursor = missingIndex;
    scheduleSave();
    renderCollection();
    setTimeout(() => $('#dominantSequentialInput').focus(), 0);
    showToast('Ainda existe uma dominante pendente.', true);
    return;
  }

  collection.stage = 'review';
  state.activeTab = 'review';
  scheduleSave();
  renderCollection();
  showToast('Dominantes concluídas. Revise a parcela.');
}

function validateCollection(collection) {
  const minHeight = Number(state.load.metadata.AlturaMinima || 2);
  const maxHeight = Number(state.load.metadata.AlturaMaxima || 60);
  const requiredHeights = requiredHeightCount(collection);
  const heightTrees = collection.heightSampleIds.map((id) => collection.trees.find((tree) => tree.id === id)).filter(Boolean);
  const validHeights = heightTrees.filter((tree) => Number.isFinite(tree.height) && tree.height >= minHeight && tree.height <= maxHeight).length;
  const requiredDominants = Math.min(collection.trees.length, dominantMinimum());
  const dominantTrees = collection.trees.filter((tree) => tree.dominant);
  const validDominants = dominantTrees.filter((tree) => collection.dominantConfirmedIds.includes(tree.id) && Number.isFinite(tree.height) && tree.height >= minHeight && tree.height <= maxHeight).length;

  return [
    { ok: collection.trees.length > 0, title: 'Árvores registradas', detail: `${collection.trees.length} árvores na parcela` },
    { ok: collection.capClosed, title: 'Coleta de CAP encerrada', detail: collection.capClosed ? 'Etapa bloqueada para conclusão' : 'Ainda está aberta' },
    { ok: validHeights >= requiredHeights && requiredHeights > 0, title: 'Alturas amostrais', detail: `${validHeights} de ${requiredHeights} preenchidas` },
    { ok: validDominants >= requiredDominants && requiredDominants > 0, title: 'Árvores dominantes', detail: `${validDominants} de ${requiredDominants} válidas` },
  ];
}

function renderReview(collection) {
  const validations = validateCollection(collection);
  $('#validationList').innerHTML = validations.map((item) => `
    <article class="validation-item ${item.ok ? 'ok' : ''}">
      <span class="validation-icon">${item.ok ? '✓' : '!'}</span>
      <div><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.detail)}</small></div>
    </article>`).join('');
  $('#completePlotButton').disabled = collection.status === 'completed' || validations.some((item) => !item.ok);
  $('#completePlotButton').textContent = collection.status === 'completed' ? 'Parcela concluída' : 'Concluir parcela';
  $('#plotNotes').disabled = collection.status === 'completed';
}

function renderParcelProgress(collection) {
  const minHeight = Number(state.load.metadata.AlturaMinima || 2);
  const maxHeight = Number(state.load.metadata.AlturaMaxima || 60);
  const requiredHeights = requiredHeightCount(collection);
  const heightTrees = orderedHeightTrees(collection);
  const validHeights = heightTrees.filter((tree) => Number.isFinite(tree.height) && tree.height >= minHeight && tree.height <= maxHeight).length;
  const requiredDominants = Math.min(collection.trees.length, dominantMinimum());
  const dominantTrees = orderedDominantTrees(collection);
  const validDominants = dominantTrees.filter((tree) => collection.dominantConfirmedIds.includes(tree.id) && Number.isFinite(tree.height) && tree.height >= minHeight && tree.height <= maxHeight).length;

  const capFraction = collection.trees.length ? (collection.capClosed ? 1 : 0.45) : 0;
  const heightsFraction = requiredHeights ? Math.min(validHeights / requiredHeights, 1) : 0;
  const dominantsFraction = requiredDominants ? Math.min(validDominants / requiredDominants, 1) : 0;
  const reviewFraction = collection.status === 'completed' ? 1 : 0;
  const percent = Math.round(capFraction * 35 + heightsFraction * 30 + dominantsFraction * 25 + reviewFraction * 10);
  const stageNames = {
    cap: 'Coleta de CAP',
    heights: 'Alturas amostrais',
    dominants: 'Árvores dominantes',
    review: collection.status === 'completed' ? 'Parcela concluída' : 'Revisão final',
  };

  $('#parcelProgressStage').textContent = stageNames[collection.stage] || 'Coleta em andamento';
  $('#parcelProgressPercent').textContent = `${percent}%`;
  $('#parcelProgressBar').style.width = `${percent}%`;
  $('#parcelProgressCap').textContent = `${collection.trees.length} ${collection.capClosed ? '✓' : 'árvores'}`;
  $('#parcelProgressHeights').textContent = `${validHeights}/${requiredHeights}`;
  $('#parcelProgressDominants').textContent = `${validDominants}/${requiredDominants}`;
}

function completePlot() {
  const collection = getCollection(state.activePlotId, true);
  collection.notes = $('#plotNotes').value.trim();
  const validations = validateCollection(collection);
  if (validations.some((item) => !item.ok)) {
    showToast('Ainda existem exigências pendentes.', true);
    renderReview(collection);
    return;
  }
  collection.status = 'completed';
  collection.stage = 'review';
  collection.completedAt = nowIso();
  collection.updatedAt = nowIso();
  state.activeTab = 'review';
  scheduleSave();
  renderCollection();
  showToast('Parcela concluída e salva offline.');
}

function updateTabState(collection) {
  const validations = validateCollection(collection);
  const capDone = collection.capClosed;
  const heightsDone = validations[2].ok;
  const dominantsDone = validations[3].ok;
  $$('.tab-button').forEach((button) => {
    const tab = button.dataset.tab;
    const done = (tab === 'cap' && capDone) || (tab === 'heights' && heightsDone) || (tab === 'dominants' && dominantsDone) || (tab === 'review' && collection.status === 'completed');
    button.classList.toggle('done', done);
  });
}

function setActiveTab(tabName, rerender = true) {
  state.activeTab = tabName;
  $$('.tab-button').forEach((button) => button.classList.toggle('active', button.dataset.tab === tabName));
  $$('.tab-panel').forEach((panel) => panel.classList.toggle('active', panel.dataset.tabPanel === tabName));
  if (rerender) {
    const collection = getCollection(state.activePlotId, true);
    collection.stage = tabName;
    collection.updatedAt = nowIso();
    scheduleSave();
  }
}

function openTreeEditor(treeId) {
  const collection = getCollection(state.activePlotId, true);
  const tree = collection.trees.find((item) => item.id === treeId);
  if (!tree) return;
  $('#treeDialogTitle').textContent = `Árvore ${tree.line}.${tree.number}`;
  $('#treeDialogContent').innerHTML = `
    <form id="editTreeForm" class="field-grid">
      <label class="field"><span>CAP (cm)</span><input id="editTreeCap" type="number" step="0.1" value="${escapeHtml(tree.cap)}" required></label>
      <label class="field"><span>Altura (m)</span><input id="editTreeHeight" type="number" step="0.1" value="${tree.height ?? ''}"></label>
      <button class="primary-button full-width" type="submit">Salvar alterações</button>
      <button id="deleteTreeButton" class="dialog-action danger" type="button">Excluir esta árvore</button>
    </form>`;
  $('#editTreeForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const cap = parseNumberInput($('#editTreeCap').value);
    const height = parseNumberInput($('#editTreeHeight').value);
    if (!cap) { showToast('Informe um CAP válido.', true); return; }
    tree.cap = cap;
    tree.height = height;
    tree.updatedAt = nowIso();
    collection.updatedAt = nowIso();
    scheduleSave();
    $('#treeDialog').close();
    renderCollection();
    showToast('Árvore atualizada.');
  });
  $('#deleteTreeButton').addEventListener('click', () => {
    if (!confirm(`Excluir a árvore ${tree.line}.${tree.number}?`)) return;
    collection.trees = collection.trees.filter((item) => item.id !== tree.id);
    collection.heightSampleIds = collection.heightSampleIds.filter((id) => id !== tree.id);
    collection.dominantIds = collection.dominantIds.filter((id) => id !== tree.id);
    collection.dominantConfirmedIds = collection.dominantConfirmedIds.filter((id) => id !== tree.id);
    collection.updatedAt = nowIso();
    scheduleSave();
    $('#treeDialog').close();
    renderCollection();
    showToast('Árvore excluída.');
  });
  $('#treeDialog').showModal();
}

function showLoadInfo() {
  if (!state.load) return;
  const metadata = state.load.metadata;
  const rows = [
    ['Arquivo', state.load.fileName],
    ['Gerada em', metadata.Date || '—'],
    ['Atividade', metadata.IFC || state.load.properties[0]?.activity || '—'],
    ['Propriedades', state.load.properties.length],
    ['Talhões', state.load.stands.length],
    ['Parcelas', state.load.plots.length],
    ['Equipe', state.load.team.length],
    ['Mínimo de alturas', metadata.MinimoAlturasPorParcela || '10'],
    ['Mínimo de dominantes', metadata.MinimoDominantesPorParcela || '4'],
    ['Faixa de CAP', `${metadata.MedidaMinima || 1} a ${metadata.MedidaMaxima || 300} ${metadata.UnidadeMedida || 'cm'}`],
    ['Faixa de altura', `${metadata.AlturaMinima || 2} a ${metadata.AlturaMaxima || 60} ${metadata.UnidadeMedidaAltura || 'm'}`],
    ['Datum', metadata.DatumGPS || 'WGS84'],
    ['Zona UTM', metadata.ZonaDefault || '—'],
  ];
  $('#loadInfoContent').innerHTML = rows.map(([label, value]) => `<div class="info-row"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`).join('');
  $('#infoDialog').showModal();
}

function exportBackup() {
  if (!state.load) { showToast('Não há carga para exportar.', true); return; }
  const payload = {
    type: 'inventario-campo-backup',
    version: 1,
    exportedAt: nowIso(),
    data: {
      load: state.load,
      collections: state.collections,
      lastPlotId: state.lastPlotId,
      appVersion: APP_VERSION,
    },
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 16).replaceAll(':', '-');
  link.href = url;
  link.download = `backup-inventario-${stamp}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  showToast('Backup exportado.');
}

async function requestPersistentStorage() {
  if (!navigator.storage?.persist) {
    showToast('Este navegador não oferece armazenamento permanente.', true);
    return;
  }
  const granted = await navigator.storage.persist();
  showToast(granted ? 'Armazenamento permanente ativado.' : 'O navegador não concedeu armazenamento permanente.', !granted);
}

async function clearLocalData() {
  if (!confirm('Apagar a carga e todas as coletas salvas neste aparelho?')) return;
  await dbDelete(APP_STATE_KEY);
  state.load = null;
  state.collections = {};
  state.activePlotId = null;
  state.lastPlotId = null;
  $('#optionsDialog').close();
  renderDashboard();
  showToast('Dados locais apagados.');
}

function utmToLatLon(coordinate) {
  if (!coordinate?.zone || !Number.isFinite(coordinate.easting) || !Number.isFinite(coordinate.northing)) return null;
  const match = coordinate.zone.match(/^(\d{1,2})([A-Z])$/i);
  if (!match) return null;
  const zoneNumber = Number(match[1]);
  const zoneLetter = match[2].toUpperCase();
  const northern = zoneLetter >= 'N';
  const a = 6378137;
  const eccSquared = 0.00669438;
  const k0 = 0.9996;
  const eccPrimeSquared = eccSquared / (1 - eccSquared);
  let x = coordinate.easting - 500000;
  let y = coordinate.northing;
  if (!northern) y -= 10000000;

  const longOrigin = (zoneNumber - 1) * 6 - 180 + 3;
  const M = y / k0;
  const mu = M / (a * (1 - eccSquared / 4 - 3 * eccSquared ** 2 / 64 - 5 * eccSquared ** 3 / 256));
  const e1 = (1 - Math.sqrt(1 - eccSquared)) / (1 + Math.sqrt(1 - eccSquared));
  const phi1Rad = mu
    + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu)
    + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
    + (151 * e1 ** 3 / 96) * Math.sin(6 * mu);
  const N1 = a / Math.sqrt(1 - eccSquared * Math.sin(phi1Rad) ** 2);
  const T1 = Math.tan(phi1Rad) ** 2;
  const C1 = eccPrimeSquared * Math.cos(phi1Rad) ** 2;
  const R1 = a * (1 - eccSquared) / ((1 - eccSquared * Math.sin(phi1Rad) ** 2) ** 1.5);
  const D = x / (N1 * k0);

  const latRad = phi1Rad - (N1 * Math.tan(phi1Rad) / R1) * (
    D ** 2 / 2
    - (5 + 3 * T1 + 10 * C1 - 4 * C1 ** 2 - 9 * eccPrimeSquared) * D ** 4 / 24
    + (61 + 90 * T1 + 298 * C1 + 45 * T1 ** 2 - 252 * eccPrimeSquared - 3 * C1 ** 2) * D ** 6 / 720
  );
  const lonRad = (
    D
    - (1 + 2 * T1 + C1) * D ** 3 / 6
    + (5 - 2 * C1 + 28 * T1 - 3 * C1 ** 2 + 8 * eccPrimeSquared + 24 * T1 ** 2) * D ** 5 / 120
  ) / Math.cos(phi1Rad);

  return { lat: latRad * 180 / Math.PI, lon: longOrigin + lonRad * 180 / Math.PI };
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const radius = 6371000;
  const toRad = (degrees) => degrees * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * radius * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function openNavigation(plot) {
  const target = utmToLatLon(plot?.coordinate);
  if (!target) { showToast('A parcela não possui coordenada válida.', true); return; }
  const isApple = /iPad|iPhone|Macintosh/.test(navigator.userAgent);
  const url = isApple
    ? `maps://?daddr=${target.lat},${target.lon}`
    : `geo:${target.lat},${target.lon}?q=${target.lat},${target.lon}(Parcela%20${encodeURIComponent(plot.parcel || plot.id)})`;
  window.location.href = url;
}

function locatePlot() {
  const plot = getPlot(state.activePlotId);
  const target = utmToLatLon(plot?.coordinate);
  if (!target) { showToast('A parcela não possui coordenada válida.', true); return; }
  if (!navigator.geolocation) { showToast('GPS indisponível neste navegador.', true); return; }
  const button = $('#gpsButton');
  button.disabled = true;
  button.textContent = 'Localizando…';
  navigator.geolocation.getCurrentPosition((position) => {
    const distance = haversineMeters(position.coords.latitude, position.coords.longitude, target.lat, target.lon);
    button.disabled = false;
    button.textContent = distance < 1000 ? `${Math.round(distance)} m` : `${(distance / 1000).toFixed(1)} km`;
    showToast(`Distância aproximada até a parcela: ${button.textContent}.`);
  }, (error) => {
    button.disabled = false;
    button.textContent = '⌖ GPS';
    showToast(error.message || 'Não foi possível obter sua localização.', true);
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
}

function bindEvents() {
  $('#fileInput').addEventListener('change', (event) => importFile(event.target.files && event.target.files[0]));
  $('#openMapButton').addEventListener('click', () => navigate('map'));
  $('#openPlotsButton').addEventListener('click', () => navigate('plots'));
  $('#resumeButton').addEventListener('click', () => state.lastPlotId && openPlot(state.lastPlotId));
  $('#exportButton').addEventListener('click', exportBackup);
  $('#loadInfoButton').addEventListener('click', showLoadInfo);
  $('#menuButton').addEventListener('click', () => $('#optionsDialog').showModal());
  $('#collectionMenuButton').addEventListener('click', () => $('#optionsDialog').showModal());
  $('#dialogExportButton').addEventListener('click', exportBackup);
  $('#dialogImportButton').addEventListener('click', () => { $('#optionsDialog').close(); openFilePicker(); });
  $('#dialogStorageButton').addEventListener('click', requestPersistentStorage);
  $('#dialogClearButton').addEventListener('click', clearLocalData);
  $$('.dialog-close').forEach((button) => button.addEventListener('click', () => button.closest('dialog').close()));
  $$('[data-back]').forEach((button) => button.addEventListener('click', () => navigate(button.dataset.back)));

  $('#mapSearch').addEventListener('input', renderParcelMap);
  $('#mapStatusFilter').addEventListener('change', renderParcelMap);
  $('#mapLocateButton').addEventListener('click', locateUserOnMap);
  $('#mapOfflineButton').addEventListener('click', openOfflineMapDialog);
  $('#offlineEstimateButton').addEventListener('click', estimateOfflineArea);
  $('#offlineDownloadButton').addEventListener('click', () => downloadOfflineArea().catch((error) => showToast(error.message || 'Falha ao baixar mapa.', true)));
  $('#offlineClearButton').addEventListener('click', () => clearOfflineMaps().catch((error) => showToast(error.message || 'Falha ao limpar mapas.', true)));
  $('#offlineMinZoom').addEventListener('change', estimateOfflineArea);
  $('#offlineMaxZoom').addEventListener('change', estimateOfflineArea);
  $('#offlineTileTemplate').addEventListener('input', estimateOfflineArea);

  $('#plotSearch').addEventListener('input', () => { state.plotRenderLimit = 80; renderPlots(); });
  $('#statusFilter').addEventListener('change', () => { state.plotRenderLimit = 80; renderPlots(); });
  $('#speciesFilter').addEventListener('change', () => { state.plotRenderLimit = 80; renderPlots(); });

  $('#treeForm').addEventListener('submit', saveTree);
  $('#endLineButton').addEventListener('click', endLine);
  $('#finishCapButton').addEventListener('click', toggleCapStage);
  $('#previousHeightButton').addEventListener('click', () => moveHeightCursor(-1));
  $('#saveNextHeightButton').addEventListener('click', saveSequentialHeight);
  $('#heightSequentialInput').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); saveSequentialHeight(); } });
  $('#previousDominantButton').addEventListener('click', () => moveDominantCursor(-1));
  $('#saveNextDominantButton').addEventListener('click', saveSequentialDominant);
  $('#reselectDominantsButton').addEventListener('click', reselectDominants);
  $('#dominantSequentialInput').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); saveSequentialDominant(); } });
  $('#completePlotButton').addEventListener('click', completePlot);
  $('#plotNotes').addEventListener('input', () => {
    const collection = getCollection(state.activePlotId);
    if (collection) { collection.notes = $('#plotNotes').value; collection.updatedAt = nowIso(); scheduleSave(); }
  });
  $$('.tab-button').forEach((button) => button.addEventListener('click', () => setActiveTab(button.dataset.tab)));
  $('#gpsButton').addEventListener('click', locatePlot);

  window.addEventListener('online', updateConnectionBadge);
  window.addEventListener('offline', updateConnectionBadge);
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    $('#installButton').classList.remove('hidden');
  });
  $('#installButton').addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    $('#installButton').classList.add('hidden');
  });
}

async function initialize() {
  bindEvents();
  updateConnectionBadge();
  try {
    const saved = await dbGet(APP_STATE_KEY);
    if (saved) {
      state.load = saved.load || null;
      state.collections = saved.collections || {};
      Object.entries(state.collections).forEach(([id, collection]) => normalizeCollection(collection, id));
      state.activePlotId = saved.activePlotId || null;
      state.lastPlotId = saved.lastPlotId || null;
    }
  } catch (error) {
    console.error(error);
    showToast('Não foi possível abrir o armazenamento local.', true);
  }
  populateFilters();
  renderDashboard();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch((error) => console.warn('Service worker:', error));
  }
}

document.addEventListener('DOMContentLoaded', initialize);
