/* Metlink map. Shows nothing but a street map until you pick modes or routes; choices are remembered per Home Assistant user. */
(() => {
"use strict";
const WS = "metlink_explorer/";
const STORE_KEY = "metlink_explorer_map:";
const Settings = () => window.MetlinkExplorerSettings;
const LEAFLET = "https://unpkg.com/leaflet@1.9.4/dist/leaflet";
const LEAFLET_SRI = { css: "sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=", js: "sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=" };
const MODES = [["bus", "Bus"], ["train", "Train"], ["ferry", "Ferry"], ["cable_car", "Cable car"]];
const MAX_ROUTES = 12;
const STOP_ZOOM = 15;
const CENTRE = [-41.2865, 174.7762];
const HOME_ZOOM = 14;
// South-west and north-east corners, estimated from the region the user chose.
const REGION = [[-41.48, 174.61], [-40.80, 175.73]];
// All Esri tile services, which need no API key. OSM and CARTO tiles were tested and are blocked or need a key.
const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/";
const BASEMAPS = {
  street: ["Street", ESRI + "World_Street_Map/MapServer/tile/{z}/{y}/{x}", "Tiles © Esri", 19],
  satellite: ["Satellite", ESRI + "World_Imagery/MapServer/tile/{z}/{y}/{x}", "Tiles © Esri", 19],
  topo: ["Topographic", ESRI + "World_Topo_Map/MapServer/tile/{z}/{y}/{x}", "Tiles © Esri", 19],
};

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const cssColor =  (c, fallback) => (/^#[0-9a-fA-F]{6}$/.test(c || "") ? c : fallback);
// Red, orange, yellow, green, blue, indigo, violet. Picked routes take the next free one.
const PALETTE = ["#e53935", "#fb8c00", "#fbc02d", "#43a047", "#1e88e5", "#3949ab", "#8e24aa"];
const TRAIN_LINES = ["KPL", "HVL", "JVL", "MEL", "WRL"];
const BUS_COLOR = "#546e7a";
// Colour of a route nobody picked: buses are one fixed colour, each train line has its own, ferries white, cable car black.
const modeColor = (mode, short) => {
  if (mode === "ferry") return "#ffffff";
  if (mode === "cable_car") return "#000000";
  if (mode === "train") {
    const i = TRAIN_LINES.indexOf(short);
    const n = i >= 0 ? i : [...String(short || "")].reduce((a, c) => a + c.charCodeAt(0), 0);
    return PALETTE[n % PALETTE.length];
  }
  return BUS_COLOR;
};
const isLight = (c) => {
  const n = parseInt(c.slice(1), 16);
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 150;
};
// WCAG relative luminance: text is whichever of black or white has the higher contrast with the colour.
const luminance = (c) => {
  const n = parseInt(c.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const textOn = (c) => (1.05 / (luminance(c) + 0.05) >= (luminance(c) + 0.05) / 0.05 ? "#ffffff" : "#000000");
const casingColor = (c) => (isLight(c) ? "#263238" : "#ffffff");
const clock = (ts) => {
  const d = new Date(ts * 1000);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
};

let leafletPromise;
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  leafletPromise ||= new Promise((resolve, reject) => {
    const js = document.createElement("script");
    Object.assign(js, { src: LEAFLET + ".js", integrity: LEAFLET_SRI.js, crossOrigin: "" });
    js.onload = () => resolve(window.L);
    js.onerror = () => { leafletPromise = undefined; reject(new Error("Could not load the map library")); };
    document.head.appendChild(js);
  });
  return leafletPromise;
}

let routesCache;
const loadRoutes = (hass) => (routesCache ||= hass.callWS({ type: WS + "routes" }).catch((e) => { routesCache = undefined; throw e; }));

class MetlinkMapCard extends HTMLElement {
  setConfig(config) {
    this._config = config || {};
    this._key = STORE_KEY + (this._config.id || "default");
    this._configure();
    this._loadSettings();
    if (this._built) this._apply();
  }

  _configure() {
    const saved = this._saved || {};
    this._sel = {
      modes: this._config.modes || saved.modes || [],
      routes: (this._config.routes || saved.routes || []).map((r) => ({ ...r, enabled: r.enabled !== false })),
      stops: saved.stops ?? true,
      popup: this._config.popup_theme || saved.popup || "light",
      dim: this._config.dim ?? saved.dim ?? 0,
      stopColor: this._config.stop_color || saved.stopColor || "#ffb300",
      stopSize: this._config.stop_size ?? saved.stopSize ?? 10,
      zones: this._config.zones || saved.zones || ["zone.home"],
      zoneSize: this._config.zone_size ?? saved.zoneSize ?? 100,
      basemap: this._config.basemap || saved.basemap || "street",
      zoom: Math.min(19, Math.max(8, Math.round(Number(this._config.start_zoom ?? saved.zoom) || HOME_ZOOM))),
    };
    this._height = this._config.height || 480;
    this._sel.zones = (Array.isArray(this._sel.zones) ? this._sel.zones : ["zone.home"]).filter((id) => typeof id === "string");
    this._sel.zoneSize = Math.min(150, Math.max(50, Math.round(Number(this._sel.zoneSize) || 100)));
    for (const r of this._sel.routes) if (!cssColor(r.color)) r.color = this._nextColor();
  }

  _loadSettings() {
    const key = this._key;
    if (!this._hass || !key || this._settingsRequest === key || this._settingsLoaded === key) return;
    this._settingsRequest = key;
    Settings().load(this._hass, key).then((saved) => {
      if (key !== this._key) return;
      this._saved = saved;
      this._settingsLoaded = key;
      this._configure();
      if (!this._built) this._build();
      else this._apply();
    }).catch((err) => {
      if (key !== this._key) return;
      console.error("Metlink map could not load user settings", err);
      this._saved = {};
      this._settingsLoaded = key;
      this._configure();
      if (!this._built) this._build();
      else this._apply();
    });
  }

  _nextColor() {
    const used = new Set(this._sel.routes.map((r) => r.color));
    return PALETTE.find((c) => !used.has(c)) || PALETTE[this._sel.routes.length % PALETTE.length];
  }

  _colorFor(routeId, mode, short) {
    return cssColor(this._sel.routes.find((r) => r.id === routeId)?.color) || modeColor(mode, short);
  }

  _recolour() {
    for (const [id, lines] of this._routeLines || []) {
      const c = this._colorFor(id);
      for (const line of lines) line.setStyle({ color: line._casing ? casingColor(c) : c });
    }
    this._drawVehicles(this._lastVehicles || []);
  }

  set hass(hass) {
    this._hass = hass;
    this._loadSettings();
    if (this._el) this._syncZones();
    if (this._layers) this._drawZones();
  }

  // Home Assistant's home zone, falling back to the location in the HA settings.
  _homePoint() {
    const zone = this._hass?.states?.["zone.home"]?.attributes;
    const lat = zone?.latitude ?? this._hass?.config?.latitude;
    const lon = zone?.longitude ?? this._hass?.config?.longitude;
    return typeof lat === "number" && typeof lon === "number" ? { lat, lon, radius: zone?.radius || 0 } : null;
  }

  _zoneList() {
    const states = this._hass?.states || {};
    return Object.values(states)
      .filter((state) => state.entity_id.startsWith("zone."))
      .map((state) => ({
        id: state.entity_id,
        name: state.attributes.friendly_name || state.entity_id.slice(5),
        lat: state.attributes.latitude,
        lon: state.attributes.longitude,
        radius: state.attributes.radius || 0,
        icon: state.attributes.icon || (state.entity_id === "zone.home" ? "mdi:home" : "mdi:map-marker-radius"),
      }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }

  _syncZones() {
    if (!this._el?.zones) return;
    const zones = this._zoneList();
    const optionsKey = JSON.stringify(zones.map(({ id, name }) => [id, name]));
    if (optionsKey !== this._zoneOptionsKey) {
      this._el.zones.innerHTML = zones.map((zone) => `<option value="${esc(zone.id)}">${esc(zone.name)}</option>`).join("");
      this._zoneOptionsKey = optionsKey;
    }
    const selected = new Set(this._sel.zones || []);
    for (const option of this._el.zones.options) option.selected = selected.has(option.value);
    this._el.zoneSize.value = this._sel.zoneSize;
  }

  _drawZones() {
    const zones = this._zoneList().filter((zone) => this._sel.zones?.includes(zone.id));
    const home = this._homePoint();
    if (home && this._sel.zones?.includes("zone.home") && !zones.some((zone) => zone.id === "zone.home")) {
      zones.push({ id: "zone.home", name: "Home", icon: "mdi:home", ...home });
    }
    const sizePercent = Math.min(150, Math.max(50, Number(this._sel.zoneSize) || 100));
    const key = JSON.stringify([sizePercent, zones]);
    if (key === this._zonesKey) return;
    this._zonesKey = key;
    const L = window.L;
    this._layers.home.clearLayers();
    const size = Math.round(28 * sizePercent / 100);
    const fontSize = Math.round(16 * sizePercent / 100);
    for (const zone of zones) {
      if (typeof zone.lat !== "number" || typeof zone.lon !== "number") continue;
      if (zone.radius) L.circle([zone.lat, zone.lon], { radius: zone.radius, color: "#03a9f4", weight: 1, fillOpacity: 0.12, interactive: false }).addTo(this._layers.home);
      const labelSize = Math.round(11 * sizePercent / 100);
      const iconName = esc(zone.icon || (zone.id === "zone.home" ? "mdi:home" : "mdi:map-marker-radius"));
      const markerHtml = `<div class="mm-zone"><div class="mm-home" style="width:${size}px;height:${size}px;font-size:${fontSize}px"><ha-icon icon="${iconName}"></ha-icon></div><span class="mm-zone-name" style="font-size:${labelSize}px">${esc(zone.name)}</span></div>`;
      const icon = L.divIcon({ className: "", iconSize: [size, size], iconAnchor: [size / 2, size / 2], html: markerHtml });
      L.marker([zone.lat, zone.lon], { icon, keyboard: false }).bindTooltip(esc(zone.name)).addTo(this._layers.home);
    }
  }

  connectedCallback() { if (this._built) this._apply(); }

  disconnectedCallback() {
    this._unsubscribe();
    this._unsubscribeAlerts();
    clearTimeout(this._moveTimer);
    if (this._orient) { this._orient.removeEventListener("change", this._onOrient); this._orient = null; }
    if (this._observer) this._observer.disconnect();
    if (this._map) { this._map.remove(); this._map = null; }
    this._zonesKey = null;
    this._base = null;
    this._basemapName = null;
    this._fitted = false;
    this._vehicleMarkers = null;
    this._routeLines = new Map();
  }

  getCardSize() { return 8; }
  getGridOptions() { return { columns: 12, rows: "auto", min_columns: 3 }; }
  static getStubConfig() { return {}; }

  _save() {
    Settings().save(this._hass, this._key, this._sel)
      .catch((err) => console.error("Metlink map could not save user settings", err));
  }

  _build() {
    this._built = true;
    this.innerHTML = `
      <div class="mm-card" style="background:var(--ha-card-background,var(--card-background-color,#fff));border-radius:var(--ha-card-border-radius,12px);box-shadow:var(--ha-card-box-shadow,none);border:var(--ha-card-border-width,1px) solid var(--ha-card-border-color,var(--divider-color));color:var(--primary-text-color);overflow:hidden">
        <link rel="stylesheet" href="${LEAFLET}.css" integrity="${LEAFLET_SRI.css}" crossorigin="">
        <style>
          .mm{padding:8px 12px}.mm .chips{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0}
          .mm button.chip{border:1px solid var(--divider-color);border-radius:16px;padding:4px 12px;background:var(--card-background-color);color:var(--primary-text-color);cursor:pointer}
          .mm button.chip.on{background:var(--primary-color);color:#fff;border-color:var(--primary-color)}
          .mm input[type=search]{width:100%;box-sizing:border-box;padding:6px 8px;margin:4px 0;border:1px solid var(--divider-color);border-radius:6px;background:var(--card-background-color);color:var(--primary-text-color)}
          .mm .hits{max-height:160px;overflow:auto}.mm .hits button{display:block;width:100%;text-align:left;padding:4px 6px;border:0;background:none;color:var(--primary-text-color);cursor:pointer}
          .mm .hits button:hover{background:var(--secondary-background-color)}.mm .muted{color:var(--secondary-text-color)}
          .mm .opts{display:flex;gap:16px;flex-wrap:wrap;margin:4px 0}.mm .status{font-size:.85em;min-height:1.2em}
          .mm-map{width:100%;position:relative;overflow:hidden;isolation:isolate;z-index:0}.mm-badge{display:flex;align-items:center;justify-content:center;border-radius:12px;color:#fff;font:600 11px/1 sans-serif;min-width:22px;height:22px;padding:0 4px;border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.45),0 1px 4px rgba(0,0,0,.5);box-sizing:border-box}
          .mm-pop table{border-collapse:collapse;width:100%}.mm-pop td{padding:2px 6px;border-top:1px solid rgba(128,128,128,.45);border-bottom:1px solid rgba(128,128,128,.45)}.mm-pop .warn{margin-top:4px;color:#e65100}.mm-pop .head{text-align:center;padding:0 14px;margin-bottom:4px}.mm-map .leaflet-popup-content{margin:12px 20px}
          .mm-pop td.t{text-align:right;white-space:nowrap;padding-right:2px}.mm-pop td.l{width:1%;white-space:nowrap}
          .mm-late{display:inline-block;background:#fff;color:#d50000;font-weight:700;border-radius:8px;padding:0 6px;animation:mm-blink 1s steps(2,start) infinite}
          @keyframes mm-blink{to{visibility:hidden}}
          @media (prefers-reduced-motion:reduce){.mm-late{animation:none}}
          .mm .pr{display:inline-flex;align-items:center;gap:6px;border-radius:16px;padding:4px 10px 4px 12px;border:1px solid rgba(128,128,128,.6);font-weight:600}.mm .pr-toggle,.mm .pr button{background:none;border:0;color:inherit;cursor:pointer;padding:0 2px;position:relative;z-index:1}.mm .pr-toggle{flex:1;min-width:0;text-align:center;font:inherit}.mm .pr-color{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:0 0 16px;cursor:pointer;line-height:1}.mm .pr-color input[type=color]{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;border:0;padding:0}.mm .pr-color:has(input:focus-visible){outline:2px solid currentColor;outline-offset:2px}
          .mm-dark .leaflet-popup-content-wrapper,.mm-dark .leaflet-popup-tip{background:#263238;color:#eceff1}.mm-dark .mm-pop .muted{color:#b0bec5}.mm-dark .mm-pop .warn{color:#ffb74d}.mm-dark .leaflet-popup-close-button{color:#eceff1}
          .mm-wrap{position:relative;overflow:hidden;isolation:isolate;z-index:0}.mm-wrap .alerts{position:absolute;top:8px;left:50%;transform:translateX(-50%);z-index:5;max-width:calc(100% - 100px);width:max-content;font:13px/1.35 sans-serif}
          .mm-wrap .ahead{display:block;margin:0 auto;padding:5px 12px;border-radius:14px;border:1px solid #e65100;background:#fff3e0;color:#5d4037;font:600 13px sans-serif;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.4)}
          .mm-wrap .abody{position:relative;margin-top:6px;padding:8px 28px 8px 10px;max-height:calc(var(--mm-h, 400px) - 80px);overflow-y:auto;overscroll-behavior:contain;border-radius:8px;background:#fff3e0;color:#3e2723;border-left:4px solid #e65100;box-shadow:0 2px 8px rgba(0,0,0,.45)}
          .mm-wrap .aclose{position:absolute;top:2px;right:4px;background:none;border:0;font-size:20px;line-height:1;color:inherit;cursor:pointer}
          .mm-wrap .item{padding:6px 0;border-top:1px solid rgba(0,0,0,.15)}.mm-wrap .item:first-of-type{border-top:0}.mm-wrap .item p{margin:2px 0 0;white-space:pre-wrap}
          .mm-home{width:28px;height:28px;border-radius:50%;background:#fff;border:2px solid #03a9f4;box-shadow:0 1px 4px rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;font-size:16px;line-height:1;box-sizing:border-box}.mm-home ha-icon{--mdc-icon-size:70%;width:70%;height:70%;color:#03a9f4}
          .mm-zone{position:relative;display:flex;align-items:center;justify-content:center;flex-direction:column}.mm-zone-name{position:absolute;top:calc(100% + 3px);left:50%;transform:translateX(-50%);max-width:120px;padding:1px 5px;border-radius:6px;background:rgba(255,255,255,.92);color:#263238;box-shadow:0 1px 3px rgba(0,0,0,.45);font:600 11px/1.3 sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none}
          .mm-wrap .achip{display:inline-block;border-radius:10px;padding:0 7px;margin-left:4px;font-weight:600;font-size:12px}
          .mm-wrap .item{border-left:5px solid #e65100;padding-left:8px;margin-left:-4px}
          .mm-wrap .item.sev-severe{border-left-color:#c62828;background:#ffebee}.mm-wrap .item.sev-warning{border-left-color:#ef6c00;background:#fff3e0}.mm-wrap .item.sev-info{border-left-color:#1565c0;background:#e3f2fd}
          .mm-wrap .asev{display:inline-block;border-radius:8px;padding:0 6px;font-size:11px;font-weight:700;color:#fff;background:#e65100}
          .mm-wrap .sev-severe .asev{background:#c62828}.mm-wrap .sev-warning .asev{background:#ef6c00}.mm-wrap .sev-info .asev{background:#1565c0}
          .mm-wrap .ahead.sev-severe{border-color:#c62828;background:#ffebee}.mm-wrap .ahead.sev-info{border-color:#1565c0;background:#e3f2fd}
          .mm-wrap .mm-ctl{position:absolute;top:8px;right:8px;z-index:5;padding:0;display:flex;flex-direction:column;align-items:stretch;gap:6px;width:94px;max-height:calc(var(--mm-h, 100vh) - 16px);max-height:min(calc(var(--mm-h, 100vh) - 16px),calc(100dvh - 16px))}
          .mm-wrap .mm-ctl-list{display:flex;flex-direction:column;gap:6px;min-height:0;overflow-y:auto;overscroll-behavior-y:contain;scrollbar-width:thin;-webkit-overflow-scrolling:touch;touch-action:pan-y}
          .mm-wrap .mm-ctl .chips{flex-direction:column;align-items:stretch;margin:0;gap:6px}
          .mm-wrap .mm-ctl .pr{box-sizing:border-box;width:100%;justify-content:space-between;gap:8px;padding:4px 8px 4px 10px}
          .mm-wrap .mm-ctl button.chip{white-space:nowrap;padding:4px 8px}
          .mm-wrap .mm-ctl .pr-toggle{white-space:nowrap}
          .mm-wrap .mm-ctl button.chip,.mm-wrap .mm-gear{box-sizing:border-box;width:100%;justify-content:center;text-align:center}
          .mm-wrap .mm-ctl button.chip,.mm-wrap .mm-gear{box-shadow:0 1px 4px rgba(0,0,0,.45)}
          .mm-wrap .mm-gear{border:1px solid var(--divider-color);border-radius:16px;padding:4px 12px;background:var(--card-background-color);color:var(--primary-text-color);cursor:pointer;font-weight:600}
          .mm-wrap .mm-panel{position:absolute;top:0;right:0;width:min(340px,100%);max-height:100%;box-sizing:border-box;z-index:7;overflow-y:auto;overscroll-behavior:contain;background:var(--card-background-color);color:var(--primary-text-color);box-shadow:-2px 0 8px rgba(0,0,0,.5);border:2px solid var(--primary-color,#03a9f4);border-radius:8px;padding:10px 12px}
          .mm-wrap .mm-panel[hidden]{display:none}
          .mm-wrap .mm-phead{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px}
          .mm-wrap .mm-pclose{background:none;border:0;font-size:24px;line-height:1;color:inherit;cursor:pointer}
          .mm-wrap .mm-panel .mm-grp{display:flex;flex-direction:column;gap:10px;margin:10px 0 0;padding:8px 10px 10px;border:1px solid var(--divider-color);border-radius:8px}
          .mm-wrap .mm-panel .mm-grp legend{padding:0 6px;font-weight:600;color:var(--secondary-text-color)}
          .mm-wrap .mm-panel .mm-row{display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px}
          .mm-wrap .mm-panel .mm-row.mm-fill{flex-wrap:nowrap}
          .mm-wrap .mm-panel .mm-grow{flex:1;display:flex;align-items:center;gap:8px;min-width:0}
          .mm-wrap .mm-panel .mm-grow input[type=range]{flex:1;min-width:0;width:100%}
          .mm-wrap .mm-panel .zone-list{width:100%;min-height:5.5em;box-sizing:border-box;background:var(--card-background-color);color:var(--primary-text-color)}
          .mm-wrap .mm-panel .opts{flex-direction:column;gap:10px}
          .mm-wrap .alerts{max-width:calc(100% - 240px)}
        </style>
        <div class="mm-wrap">
          <div class="alerts"></div>
          <div class="mm mm-ctl">
            <button class="mm-gear" title="Filters and settings" aria-label="Filters and settings">⚙ Filters</button>
            <div class="mm-ctl-list">
              <div class="chips modes"></div>
              <div class="chips picked"></div>
            </div>
          </div>
          <div class="mm mm-panel" hidden>
            <div class="mm-phead"><b>Filters</b><button class="mm-pclose" aria-label="Close filters">×</button></div>
            <input class="search" type="search" placeholder="Add specific bus routes. Search by number or name…" autocomplete="off">
            <div class="hits"></div>
            <fieldset class="mm-grp"><legend>Map</legend>
              <div class="mm-row mm-fill">
                <label>Style <select class="basemap">${Object.entries(BASEMAPS).map(([id, b]) => `<option value="${id}">${b[0]}</option>`).join("")}</select></label>
                <label class="mm-grow">Darken <input type="range" class="dim" min="0" max="80" step="5"></label>
              </div>
              <div class="mm-row">
                <label>Starting zoom <input type="number" class="startzoom" min="8" max="19" step="1" style="width:4.5em"></label>
              </div>
            </fieldset>
            <fieldset class="mm-grp"><legend>Stops</legend>
              <div class="mm-row mm-fill">
                <label><input type="checkbox" class="stops"> Show stops</label>
                <label class="mm-grow">Stop size <input type="range" class="stopsize" min="3" max="20" step="1"></label>
              </div>
              <div class="mm-row">
                <label>Stop colour <input type="color" class="stopcolor" style="vertical-align:middle"></label>
                <label>Stop bubbles <select class="popup"><option value="light">Light</option><option value="dark">Dark</option></select></label>
              </div>
            </fieldset>
            <fieldset class="mm-grp"><legend>Zones</legend>
              <select class="zones zone-list" multiple size="4" aria-label="Show Home Assistant zones"></select>
              <div class="mm-row mm-fill"><label class="mm-grow">Icon size <input type="range" class="zone-size" min="50" max="150" step="10"></label><output class="zone-size-value"></output></div>
            </fieldset>
          </div>
          <div class="mm-map"></div>
        </div>
        <div class="mm"><div class="status muted"></div></div>
      </div>`;
    const q = (s) => this.querySelector(s);
    this._el = { modes: q(".modes"), dim: q(".dim"), startZoom: q(".startzoom"), stopColor: q(".stopcolor"), stopSize: q(".stopsize"), stops: q(".stops"), zones: q(".zones"), zoneSize: q(".zone-size"), zoneSizeValue: q(".zone-size-value"), basemap: q(".basemap"), popup: q(".popup"), search: q(".search"), hits: q(".hits"), picked: q(".picked"), mapDiv: q(".mm-map"), status: q(".status"), alerts: q(".alerts"), panel: q(".mm-panel") };
    this._el.mapDiv.style.height = this._height + "px";
    this._el.alerts.parentElement.style.setProperty("--mm-h", this._height + "px");
    q(".mm-gear").addEventListener("click", () => { this._el.panel.hidden = !this._el.panel.hidden; });
    q(".mm-pclose").addEventListener("click", () => { this._el.panel.hidden = true; });
    this._el.alerts.addEventListener("click", (e) => {
      if (e.target.closest(".ahead")) this._setAlertsOpen(!this._alertsOpen);
      else if (e.target.closest(".aclose")) this._setAlertsOpen(false);
    });
    document.addEventListener("pointerdown", (e) => {
      if (this._alertsOpen && this.isConnected && !e.composedPath().includes(this._el.alerts)) this._setAlertsOpen(false);
    }, true);
    this._el.modes.innerHTML = MODES.map(([id, label]) => `<button class="chip" data-mode="${id}">${label}</button>`).join("");
    this._el.modes.addEventListener("click", (e) => {
      const id = e.target.dataset?.mode;
      if (!id) return;
      this._sel.modes = this._sel.modes.includes(id) ? this._sel.modes.filter((m) => m !== id) : [...this._sel.modes, id];
      this._changed();
    });
    this._el.popup.addEventListener("change", () => { this._sel.popup = this._el.popup.value; this._applyPopupTheme(); this._save(); });
    this._el.basemap.addEventListener("change", () => { this._sel.basemap = this._el.basemap.value; this._setBasemap(); this._save(); });
    this._el.stopColor.addEventListener("input", () => { this._sel.stopColor = this._el.stopColor.value; this._styleStops(); this._save(); });
    this._el.stopSize.addEventListener("input", () => { this._sel.stopSize = Number(this._el.stopSize.value); this._styleStops(); this._save(); });
    this._el.dim.addEventListener("input", () => { this._sel.dim = Number(this._el.dim.value); this._applyDim(); this._save(); });
    this._el.startZoom.addEventListener("change", () => {
      const z = Math.min(19, Math.max(8, Math.round(Number(this._el.startZoom.value) || HOME_ZOOM)));
      this._sel.zoom = z;
      this._el.startZoom.value = z;
      this._save();
    });
    this._el.stops.addEventListener("change", () => { this._sel.stops = this._el.stops.checked; this._changed(); });
    this._el.zones.addEventListener("change", () => {
      this._sel.zones = Array.from(this._el.zones.selectedOptions, (option) => option.value);
      this._save();
      this._drawZones();
    });
    this._el.zoneSize.addEventListener("input", () => {
      this._sel.zoneSize = Number(this._el.zoneSize.value);
      this._el.zoneSizeValue.textContent = `${this._sel.zoneSize}%`;
      this._drawZones();
    });
    this._el.zoneSize.addEventListener("change", () => this._save());
    this._el.search.addEventListener("input", () => this._search());
    this._el.picked.addEventListener("input", (e) => {
      const id = e.target.dataset?.color;
      const route = id && this._sel.routes.find((r) => r.id === id);
      if (!route) return;
      route.color = e.target.value;
      const chip = e.target.closest(".pr");
      if (chip) {
        const enabled = route.enabled !== false;
        chip.style.background = enabled ? route.color : "var(--secondary-background-color)";
        chip.style.color = enabled ? textOn(route.color) : "var(--secondary-text-color)";
        chip.style.borderColor = route.color;
      }
      this._save();
      this._recolour();
    });
    this._el.picked.addEventListener("click", (e) => {
      const toggleId = e.target.dataset?.toggle;
      if (toggleId) {
        const route = this._sel.routes.find((r) => r.id === toggleId);
        if (!route) return;
        route.enabled = route.enabled === false;
        this._changed();
        return;
      }
      const id = e.target.dataset?.route;
      if (!id) return;
      this._sel.routes = this._sel.routes.filter((r) => r.id !== id);
      this._changed();
    });
    this._apply();
  }

  _changed() { this._save(); this._apply(); }

  async _apply() {
    this._syncControls();
    try {
      const L = await loadLeaflet();
      this._ensureMap(L);
    } catch (err) {
      this._status(err.message);
      return;
    }
    this._setBasemap();
    this._drawZones();
    await this._drawRoutes();
    this._drawStops();
    this._subscribe();
    this._subscribeAlerts();
  }

  _syncControls() {
    this._el.popup.value = this._sel.popup === "dark" ? "dark" : "light";
    this._applyPopupTheme();
    this._el.basemap.value = BASEMAPS[this._sel.basemap] ? this._sel.basemap : "street";
    this._el.dim.value = this._sel.dim || 0;
    this._el.startZoom.value = this._sel.zoom;
    this._el.stopColor.value = cssColor(this._sel.stopColor, "#ffb300");
    this._el.stopSize.value = this._sel.stopSize;
    this._el.stops.checked = !!this._sel.stops;
    this._syncZones();
    this._el.zoneSizeValue.textContent = `${this._sel.zoneSize}%`;
    this._el.modes.querySelectorAll("button").forEach((b) => b.classList.toggle("on", this._sel.modes.includes(b.dataset.mode)));
    this._el.picked.innerHTML = [...this._sel.routes].sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true })).map((r) => {
      const c = cssColor(r.color, "#546e7a");
      const enabled = r.enabled !== false;
      const bg = enabled ? c : "var(--secondary-background-color)";
      const fg = enabled ? textOn(c) : "var(--secondary-text-color)";
      const action = enabled ? "Disable" : "Enable";
      return `<span class="pr" data-chip="${esc(r.id)}" style="background:${bg};color:${fg};border-color:${c}"><button type="button" class="pr-toggle" data-toggle="${esc(r.id)}" aria-label="${action} route ${esc(r.name)}" aria-pressed="${enabled}" title="${action} route">${esc(r.name)}</button><label class="pr-color" title="Change route colour"><span aria-hidden="true">🎨</span><input type="color" data-color="${esc(r.id)}" value="${esc(c)}" aria-label="Change colour for route ${esc(r.name)}"></label><button type="button" data-route="${esc(r.id)}" aria-label="Remove route ${esc(r.name)}" title="Remove">✕</button></span>`;
    }).join("");
  }

  // Fill the viewport below the map's top edge. Measured on load and on orientation change only, so scrolling never resizes the map.
  _fitHeight() {
    if (this._config.height || !this._el) return;
    const top = this._el.mapDiv.getBoundingClientRect().top;
    this._setHeight(Math.max(320, Math.round(window.innerHeight - top - 40)));
  }

  _setHeight(h) {
    this._height = h;
    this._el.mapDiv.style.height = h + "px";
    this._el.alerts.parentElement.style.setProperty("--mm-h", h + "px");
    if (this._map) this._map.invalidateSize();
  }

  _ensureMap(L) {
    if (this._map) { setTimeout(() => this._map.invalidateSize(), 0); return; }
    this._fitHeight();
    if (!this._orient) {
      this._orient = window.matchMedia("(orientation: portrait)");
      this._onOrient = () => setTimeout(() => this._fitHeight(), 200);
      this._orient.addEventListener("change", this._onOrient);
    }
    const home = this._homePoint();
    this._homeStart = !!home;
    const map = (this._map = L.map(this._el.mapDiv, { center: home ? [home.lat, home.lon] : CENTRE, zoom: this._sel.zoom, preferCanvas: true }));
    this._layers = { routes: L.layerGroup().addTo(map), stops: L.layerGroup().addTo(map), home: L.layerGroup().addTo(map), vehicles: L.layerGroup().addTo(map) };
    this._drawZones();
    map.attributionControl.addAttribution('Metlink data © <a href="https://www.gw.govt.nz/" target="_blank" rel="noopener noreferrer">Greater Wellington Regional Council</a> (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>) · Live AIS via <a href="https://aisstream.io/" target="_blank" rel="noopener noreferrer">aisstream.io</a>, provided without warranty');
    this._vehicleMarkers = new Map();
    map.on("moveend", () => { clearTimeout(this._moveTimer); this._moveTimer = setTimeout(() => this._drawStops(), 400); });
    this._observer = new ResizeObserver(() => { map.invalidateSize(); this._limitView(); });
    this._observer.observe(this._el.mapDiv);
    this._limitView();
  }

  // Keep the view inside the Wellington region: Kapiti to the Wairarapa.
  _limitView() {
    const map = this._map;
    if (!map || !map.getSize().x) return;
    const bounds = window.L.latLngBounds(REGION[0], REGION[1]);
    map.setMaxBounds(bounds.pad(0.02));
    map.setMinZoom(map.getBoundsZoom(bounds, false));
  }

  _setBasemap() {
    const L = window.L;
    if (!this._map || this._basemapName === this._sel.basemap) return;
    if (this._base) this._map.removeLayer(this._base);
    const [, url, attribution, nativeZoom] = BASEMAPS[this._sel.basemap] || BASEMAPS.street;
    this._base = L.tileLayer(url, { attribution, maxZoom: 19, maxNativeZoom: nativeZoom }).addTo(this._map);
    this._base.bringToBack();
    this._basemapName = this._sel.basemap;
    this._applyDim();
  }

  _applyPopupTheme() { this._el.mapDiv.classList.toggle("mm-dark", this._sel.popup === "dark"); }

  _stopStyle() {
    const size = Math.min(20, Math.max(3, Number(this._sel.stopSize) || 10));
    return { radius: size, weight: 2, color: "#37474f", fillColor: cssColor(this._sel.stopColor, "#ffb300"), fillOpacity: 1 };
  }

  _styleStops() {
    if (this._layers) this._layers.stops.eachLayer((m) => m.setStyle && m.setRadius && (m.setStyle(this._stopStyle()), m.setRadius(this._stopStyle().radius)));
  }

  // Filtering only the tile pane darkens the map without touching routes, stops or vehicles.
  _applyDim() {
    if (!this._map) return;
    const dim = Math.min(80, Math.max(0, Number(this._sel.dim) || 0));
    this._map.getPane("tilePane").style.filter = dim ? `brightness(${(100 - dim) / 100})` : "";
  }

  _status(text) { if (this._el) this._el.status.textContent = text || ""; }

  async _search() {
    const text = this._el.search.value.trim().toLowerCase();
    if (!text) { this._el.hits.innerHTML = ""; return; }
    try {
      const routes = await loadRoutes(this._hass);
      const hits = routes
        .filter((r) => r.mode === "bus")
        .filter((r) => r.short_name.toLowerCase().startsWith(text) || r.long_name.toLowerCase().includes(text))
        .slice(0, 20);
      this._el.hits.innerHTML = hits.map((r) => `<button data-id="${esc(r.route_id)}" data-name="${esc(r.short_name)}">${esc(r.short_name)} <span class="muted">${esc(r.long_name)}</span></button>`).join("") || `<div class="muted">No routes found</div>`;
      this._el.hits.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
        if (this._sel.routes.length >= MAX_ROUTES) { this._status(`Up to ${MAX_ROUTES} routes at a time.`); return; }
        if (!this._sel.routes.some((r) => r.id === b.dataset.id)) this._sel.routes.push({ id: b.dataset.id, name: b.dataset.name, color: this._nextColor() });
        this._el.search.value = "";
        this._el.hits.innerHTML = "";
        this._changed();
      }));
    } catch (_) {
      this._el.hits.innerHTML = `<div class="muted">Routes are not available yet. The timetable is still downloading.</div>`;
    }
  }

  async _drawRoutes() {
    const L = window.L;
    const token = (this._routeToken = {});
    const lines = [];
    const targets = this._scope().picked.map((id) => ({ id }));
    const wideModes = this._scope().wide.filter((m) => m !== "bus");
    if (wideModes.length) {
      try {
        const all = await loadRoutes(this._hass);
        for (const r of all) if (wideModes.includes(r.mode) && !targets.some((t) => t.id === r.route_id)) targets.push({ id: r.route_id });
      } catch (_) { /* timetable not ready */ }
    }
    for (const sel of targets) {
      try {
        const route = await this._hass.callWS({ type: WS + "route", route_id: sel.id });
        const shapeIds = route.directions.flatMap((d) => d.shape_ids.slice(0, 1));
        const shapes = await Promise.all(shapeIds.map((id) => this._hass.callWS({ type: WS + "shape", shape_id: id }).catch(() => null)));
        for (const s of shapes) if (s) lines.push({ points: s.points, color: this._colorFor(sel.id, route.mode, route.short_name), dashed: !!route.mode && route.mode !== "bus", routeId: sel.id, short: route.short_name });
      } catch (_) { /* a missing route must not stop the others */ }
      if (this._routeToken !== token) return;
    }
    this._layers.routes.clearLayers();
    this._routeLines = new Map();
    lines.forEach((l) => {
      const dash = l.dashed ? "10 8" : null;
      const casing = L.polyline(l.points, { color: casingColor(l.color), weight: 7, opacity: 0.5, dashArray: dash, lineCap: "butt" }).addTo(this._layers.routes);
      const line = L.polyline(l.points, { color: l.color, weight: 4, opacity: 0.95, dashArray: dash, lineCap: "butt" }).addTo(this._layers.routes);
      casing._casing = true;
      casing._baseDash = line._baseDash = dash;
      if (!this._routeLines.has(l.routeId)) this._routeLines.set(l.routeId, []);
      this._routeLines.get(l.routeId).push(casing, line);
    });
    // The Melling line is short, so lift it above every other route to keep it visible.
    lines.filter((l) => l.short === "MEL").forEach((l) => this._routeLines.get(l.routeId).forEach((p) => p.bringToFront()));
    this._markRoutes();
    if (lines.length && !this._fitted && !this._homeStart) {
      this._map.fitBounds(L.latLngBounds(lines.flatMap((l) => l.points)), { padding: [20, 20] });
      this._fitted = true;
    }
    if (!lines.length) this._fitted = false;
  }

  async _drawStops() {
    if (!this._map || !this._layers) return;
    const L = window.L;
    const sel = this._sel;
    const { picked, wide } = this._scope();
    if (!sel.stops || (!picked.length && !wide.length)) { this._layers.stops.clearLayers(); return; }
    const msgs = [];
    if (picked.length) msgs.push({ type: WS + "stops", route_ids: picked });
    // Train, ferry and cable car stops are few, so they show at every zoom. Bus stops need zooming in.
    for (const mode of wide.filter((m) => m !== "bus")) msgs.push({ type: WS + "stops", mode });
    if (wide.includes("bus")) {
      if (this._map.getZoom() < STOP_ZOOM) {
        if (msgs.length === 0) { this._layers.stops.clearLayers(); this._status("Zoom in to see stops."); return; }
      } else {
        const b = this._map.getBounds();
        msgs.push({ type: WS + "stops", bbox: [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()] });
      }
    }
    const token = (this._stopToken = {});
    try {
      const results = await Promise.all(msgs.map(async (m) => {
        const list = await this._hass.callWS(m);
        return m.bbox ? list.filter((s) => s.modes.includes("bus")) : list;
      }));
      if (this._stopToken !== token) return;
      const stops = [...new Map(results.flat().map((s) => [s.id, s])).values()];
      this._layers.stops.clearLayers();
      for (const s of stops) {
        const marker = L.circleMarker([s.lat, s.lon], this._stopStyle());
        marker.bindPopup("Loading…", { minWidth: 200 });
        marker.on("popupopen", () => this._stopPopup(marker, s));
        marker.addTo(this._layers.stops);
      }
      this._status("");
    } catch (_) {
      this._status("Stops are not available yet. The timetable is still downloading.");
    }
  }

  async _subscribeAlerts() {
    this._unsubscribeAlerts();
    this._alerts = [];
    this._renderAlerts();
    const handle = (this._alertSub = { stale: false, unsubs: [] });
    const msgs = this._scopeMsgs("subscribe_alerts");
    if (!this._hass || !msgs.length) return;
    const parts = msgs.map(() => []);
    try {
      for (const [i, msg] of msgs.entries()) {
        const unsub = await this._hass.connection.subscribeMessage((alerts) => {
          parts[i] = alerts;
          this._alerts = [...new Map(parts.flat().map((a) => [a.id, a])).values()];
          this._renderAlerts();
          this._markRoutes();
        }, msg);
        if (handle.stale) { unsub(); return; }
        handle.unsubs.push(unsub);
      }
    } catch (_) { /* alerts are optional; the map still works */ }
  }

  _unsubscribeAlerts() {
    const handle = this._alertSub;
    this._alertSub = null;
    if (!handle) return;
    handle.stale = true;
    for (const u of handle.unsubs) { try { u(); } catch (_) { /* socket closed */ } }
  }

  _severity(a) {
    const s = String(a.severity || "").toUpperCase();
    if (s === "SEVERE") return "severe";
    if (s === "WARNING") return "warning";
    if (s === "INFO") return "info";
    const e = String(a.effect || "").toUpperCase();
    if (["NO_SERVICE", "SIGNIFICANT_DELAYS"].includes(e)) return "severe";
    if (["REDUCED_SERVICE", "DETOUR", "MODIFIED_SERVICE", "STOP_MOVED"].includes(e)) return "warning";
    return "other";
  }

  _renderAlerts() {
    const box = this._el && this._el.alerts;
    if (!box) return;
    const alerts = this._alerts || [];
    if (!alerts.length) { box.innerHTML = ""; this._alertsOpen = false; return; }
    if (!this._routeIndex && this._hass) {
      loadRoutes(this._hass).then((list) => { this._routeIndex = new Map(list.map((r) => [r.route_id, r])); this._renderAlerts(); }).catch(() => {});
    }
    const chip = (id) => {
      const r = this._routeIndex?.get(id);
      const name = this._sel.routes.find((p) => p.id === id)?.name || r?.short_name;
      if (!name) return "";
      const c = this._colorFor(id, r?.mode, r?.short_name);
      return `<span class="achip" style="background:${c};color:${textOn(c)}">${esc(name)}</span>`;
    };
    const LABEL = { severe: "Severe", warning: "Warning", info: "Info", other: "" };
    const rank = { severe: 3, warning: 2, info: 1, other: 0 };
    const sorted = alerts.map((a) => ({ a, sev: this._severity(a) })).sort((x, y) => rank[y.sev] - rank[x.sev]);
    const item = ({ a, sev }) => {
      const chips = (a.routes || []).map(chip).join("");
      const tag = LABEL[sev] ? `<span class="asev">${LABEL[sev]}</span> ` : "";
      return `<div class="item sev-${sev}">${tag}<b>${esc(a.header || "Service notice")}</b>${chips ? ` ${chips}` : ""}${a.description ? `<p>${esc(a.description)}</p>` : ""}</div>`;
    };
    const n = alerts.length;
    const worst = sorted[0].sev;
    box.innerHTML =
      `<button class="ahead sev-${worst}" aria-expanded="${!!this._alertsOpen}">⚠ ${n} alert${n === 1 ? "" : "s"} may affect your travel</button>` +
      (this._alertsOpen ? `<div class="abody"><button class="aclose" aria-label="Close alerts">×</button>${sorted.map(item).join("")}</div>` : "");
  }

  _setAlertsOpen(open) {
    if (this._alertsOpen === open) return;
    this._alertsOpen = open;
    this._renderAlerts();
  }

  _markRoutes() {
    if (!this._routeLines) return;
    const byRoute = new Map();
    for (const a of this._alerts || []) for (const r of a.routes || []) {
      if (!byRoute.has(r)) byRoute.set(r, []);
      byRoute.get(r).push(a.header || "Service notice");
    }
    for (const [routeId, lines] of this._routeLines) {
      const notes = byRoute.get(routeId);
      for (const line of lines) {
        line.setStyle({ dashArray: notes ? "4 6" : line._baseDash });
        line.unbindTooltip();
        if (notes) line.bindTooltip(`⚠ ${notes.map(esc).join("<br>⚠ ")}`, { sticky: true });
      }
    }
  }

  async _stopPopup(marker, stop) {
    try {
      const [rows, alerts] = await Promise.all([
        this._hass.callWS({ type: WS + "departures", stop_id: stop.id, limit: 5 }),
        this._hass.callWS({ type: WS + "alerts", stop_ids: [stop.id] }).catch(() => []),
      ]);
      const now = Date.now() / 1000;
      const body = rows.length
        ? `<table>${rows.map((r) => {
            const mins = Math.round((r.timestamp_expected - now) / 60);
            const when = r.status === "canceled" ? "Cancelled" : mins < 1 ? "Due" : mins < 60 ? `${mins} min` : clock(r.timestamp_expected);
            const c = this._colorFor(r.route_id, r.mode, r.route);
            const late = r.status === "delayed" ? `<span class="mm-late">late</span>` : "";
            return `<tr style="background:${c};color:${textOn(c)}"><td><b>${esc(r.route)}</b></td><td>${esc(r.headsign || r.destination)}</td><td class="t">${esc(when)}</td><td class="l">${late}</td></tr>`;
          }).join("")}</table>`
        : "No departures soon.";
      const warn = alerts.map((a) => `<div class="warn">⚠ ${esc(a.header || "Service notice")}</div>`).join("");
      marker.setPopupContent(`<div class="mm-pop"><div class="head"><b>${esc(stop.name)}</b> <span class="muted">${esc(stop.id)}</span></div>${body}${warn}</div>`);
    } catch (_) {
      marker.setPopupContent(`<div class="mm-pop"><b>${esc(stop.name)}</b><br>Departures unavailable.</div>`);
    }
  }

  // Active modes provide live vehicles (and non-bus route lines); picked routes provide their own route lines as well.
  _scope() {
    const { routes, modes } = this._sel;
    return {
      picked: routes.filter((r) => r.enabled !== false).map((r) => r.id),
      wide: [...modes],
    };
  }

  _scopeMsgs(type) {
    const { picked, wide } = this._scope();
    const out = [];
    if (picked.length) out.push({ type: WS + type, route_ids: picked });
    if (wide.length) out.push({ type: WS + type, modes: wide });
    return out;
  }

  async _subscribe() {
    this._unsubscribe();
    this._clearVehicles();
    const handle = (this._vehicleSub = { stale: false, unsubs: [] });
    const unsubs = handle.unsubs;
    const msgs = this._scopeMsgs("subscribe_vehicles");
    if (!this._hass || !msgs.length) return;
    const parts = msgs.map(() => []);
    try {
      for (const [i, msg] of msgs.entries()) {
        const unsub = await this._hass.connection.subscribeMessage((vehicles) => {
          parts[i] = vehicles;
          this._drawVehicles([...new Map(parts.flat().map((v) => [v.id, v])).values()]);
        }, msg);
        if (handle.stale) { unsub(); return; }
        unsubs.push(unsub);
      }
    } catch (err) {
      this._status(`Live vehicles unavailable (${err.message || err.code}).`);
    }
  }

  _unsubscribe() {
    const handle = this._vehicleSub;
    this._vehicleSub = null;
    if (!handle) return;
    handle.stale = true;
    for (const u of handle.unsubs) { try { u(); } catch (_) { /* socket closed */ } }
  }

  _clearVehicles() {
    if (this._layers) this._layers.vehicles.clearLayers();
    if (this._vehicleMarkers) this._vehicleMarkers.clear();
    this._lastVehicles = [];
  }

  _drawVehicles(vehicles) {
    if (!this._map) return;
    const L = window.L;
    this._lastVehicles = vehicles;
    const seen = new Set();
    for (const v of vehicles) {
      seen.add(v.id);
      const color = this._colorFor(v.route_id, v.mode, v.route);
      const fg = textOn(color);
      const label = esc(v.route || (v.mode === "ferry" ? "⛴" : "?"));
      const rotate = typeof v.bearing === "number" ? `<div style="position:absolute;inset:-9px;transform:rotate(${Math.round(v.bearing)}deg);pointer-events:none"><div style="margin:0 auto;width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-bottom:8px solid ${color};filter:drop-shadow(0 0 1px #000)"></div></div>` : "";
      const icon = L.divIcon({ className: "", iconSize: [28, 22], iconAnchor: [14, 11], html: `<div style="position:relative">${rotate}<div class="mm-badge" style="background:${color};color:${fg}">${label}</div></div>` });
      const title = (v.name || (v.route ? `Route ${v.route}` : "Vehicle")) + (v.canceled ? " (cancelled trip)" : "");
      let marker = this._vehicleMarkers.get(v.id);
      if (marker) { marker.setLatLng([v.lat, v.lon]); marker.setIcon(icon); marker.setOpacity(v.canceled ? 0.45 : 1); marker.setTooltipContent(esc(title)); }
      else {
        marker = L.marker([v.lat, v.lon], { icon, keyboard: false, opacity: v.canceled ? 0.45 : 1 }).bindTooltip(esc(title)).addTo(this._layers.vehicles);
        this._vehicleMarkers.set(v.id, marker);
      }
    }
    for (const [id, marker] of this._vehicleMarkers) {
      if (!seen.has(id)) { this._layers.vehicles.removeLayer(marker); this._vehicleMarkers.delete(id); }
    }
    this._status(vehicles.length ? "" : "No live vehicles right now.");
  }
}

const TAG = "metlink-map-card";
const define = (cls) => {
  try { customElements.define(TAG, cls); } catch (err) { console.warn("Metlink map card: define failed", err); }
  return !!customElements.get(TAG);
};
if (!customElements.get(TAG)) {
  const ok = define(MetlinkMapCard);
  console.info("Metlink map card: loaded, registered =", ok);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: TAG, name: "Metlink Map", description: "Live buses, trains and ferries, routes and stops on a street map." });
  // Home Assistant has been seen discarding the definition shortly after load; keep re-registering until it holds.
  let tries = 0;
  const watch = setInterval(() => {
    if (++tries > 240) { clearInterval(watch); return; }
    if (customElements.get(TAG)) return;
    console.warn(`Metlink map card: element missing after ${tries * 250} ms, registering again`);
    define(class extends MetlinkMapCard {});
  }, 250);
}
})();
