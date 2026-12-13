(() => {
  'use strict';

  // ---------- Utilities ----------
  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const rand = (n) => (Math.random() * n) | 0;
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  function hexToRgb(hex) {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
    if (!m) return { r: 120, g: 255, b: 120 };
    return { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) };
  }
  function rgba(hex, a = 255) { const c = hexToRgb(hex); return [c.r, c.g, c.b, a]; }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  }
  function maskToArr(mask) { const a = []; for (let i=0;i<=8;i++) if (mask & (1<<i)) a.push(i); return a; }
  function arrToMask(arr) { let m=0; for (const n of arr) { const k=+n; if(k>=0&&k<=8) m |= 1<<k; } return m; }
  function maskLabel(mask) { const a = maskToArr(mask); return a.length ? a.join(',') : 'никогда'; }

  // ---------- State ----------
  const COLS = 180;
  const ROWS = 180;
  const SIZE = COLS * ROWS;

  const state = {
    cols: COLS, rows: ROWS,
    grid: new Uint8Array(SIZE),
    next: new Uint8Array(SIZE),
    meta: new Uint8Array(SIZE),      // hunger / misc
    nextMeta: new Uint8Array(SIZE),
    acted: new Uint8Array(SIZE),      // movement guard
    types: [],
    selectedTypeId: 1,
    tool: 'brush', // brush | eraser | pan
    brushSize: 2,
    running: false,
    speed: 12, // generations per second
    generation: 0,
    boundary: 'torus', // torus | wall
    density: 25,
    // camera
    camX: 0, camY: 0, zoom: 4,
    minZoom: 0.5, maxZoom: 40,
    // rendering
    dpr: 1,
    canvasW: 0, canvasH: 0,
    needsRender: true,
    needsPop: true,
    lastTick: 0,
    acc: 0,
    // pointers
    pointers: new Map(),
    pinch: null,
    isDrawing: false,
    lastPaintCell: null,
    panPointerId: null,
    panLast: null,
    // ui
    panelOpen: false,
  };

  // Offscreen buffer (1 pixel per cell)
  const worldCanvas = document.createElement('canvas');
  worldCanvas.width = COLS;
  worldCanvas.height = ROWS;
  const worldCtx = worldCanvas.getContext('2d', { alpha: false });
  const worldImage = worldCtx.createImageData(COLS, ROWS);
  const worldPixels = worldImage.data; // RGBA Uint8ClampedArray

  // DOM
  const canvas = $('world');
  const ctx = canvas.getContext('2d', { alpha: false });
  const wrap = $('canvasWrap');

  // ---------- Types / Presets ----------
  function makeType(partial) {
    return Object.assign({
      id: 1,
      name: 'Тип',
      color: '#7CFC7C',
      behavior: 'classic', // classic | predator | wall | wanderer
      survive: (1<<2) | (1<<3), // 2-3
      birth: (1<<3),            // 3
      prey: [],                 // type ids
      starve: 6,
      offspring: 0,
    }, partial);
  }

  function defaultLifePreset() {
    return {
      name: 'life',
      boundary: 'torus',
      speed: 12,
      types: [
        makeType({ id: 1, name: 'Жизнь', color: '#7CFC7C', behavior: 'classic', survive: (1<<2)|(1<<3), birth: (1<<3) })
      ],
      selectedTypeId: 1,
      seed: 'life'
    };
  }

  function ecosystemPreset() {
    return {
      name: 'ecosystem',
      boundary: 'torus',
      speed: 10,
      types: [
        makeType({ id: 1, name: 'Трава', color: '#66E07A', behavior: 'classic', survive: (1<<2)|(1<<3)|(1<<4), birth: (1<<3) }),
        makeType({ id: 2, name: 'Травоядное', color: '#4ECDC4', behavior: 'wanderer', survive: 0, birth: 0 }),
        makeType({ id: 3, name: 'Хищник', color: '#FF6B6B', behavior: 'predator', survive: 0, birth: 0, prey: [2], starve: 8, offspring: 1 })
      ],
      selectedTypeId: 1,
      seed: 'ecosystem'
    };
  }

  function warPreset() {
    return {
      name: 'war',
      boundary: 'wall',
      speed: 14,
      types: [
        makeType({ id: 1, name: 'Красные', color: '#FF6B6B', behavior: 'classic', survive: (1<<2)|(1<<3), birth: (1<<3) }),
        makeType({ id: 2, name: 'Синие', color: '#5DA9FF', behavior: 'classic', survive: (1<<2)|(1<<3), birth: (1<<3) }),
        makeType({ id: 3, name: 'Жёлтые', color: '#FFD166', behavior: 'classic', survive: (1<<2)|(1<<3)|(1<<4), birth: (1<<3) }),
        makeType({ id: 4, name: 'Стена', color: '#9AA9C2', behavior: 'wall', survive: 0, birth: 0 })
      ],
      selectedTypeId: 1,
      seed: 'war'
    };
  }

  function cloneTypes(types) { return types.map(t => ({...t, prey: [...(t.prey||[])]})); }
  function getType(id) { return state.types.find(t => t.id === id) || null; }
  function getSelectedType() { return getType(state.selectedTypeId) || state.types[0] || null; }
  function nextTypeId() {
    let m = 0; for (const t of state.types) m = Math.max(m, t.id);
    return Math.max(1, m + 1);
  }
  function ensureSelectedType() {
    if (!getType(state.selectedTypeId) && state.types.length) state.selectedTypeId = state.types[0].id;
  }
  function colorForType(id) {
    const t = getType(id);
    return t ? t.color : '#000000';
  }
  function behaviorLabel(b) {
    return ({ classic: 'Колония', predator: 'Хищник/вирус', wall: 'Стена', wanderer: 'Блуждающая' })[b] || b;
  }

  // ---------- Grid helpers ----------
  function idx(x,y){ return y*COLS + x; }
  function inBounds(x,y){ return x>=0 && y>=0 && x<COLS && y<ROWS; }

  function wrapCoord(x,y) {
    if (state.boundary === 'torus') {
      x = (x % COLS + COLS) % COLS;
      y = (y % ROWS + ROWS) % ROWS;
      return [x,y];
    }
    if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return null;
    return [x,y];
  }

  function forEachNeighbor(x,y,fn) {
    for (let dy=-1; dy<=1; dy++) {
      for (let dx=-1; dx<=1; dx++) {
        if (dx===0 && dy===0) continue;
        const p = wrapCoord(x+dx, y+dy);
        if (p) fn(p[0], p[1], idx(p[0], p[1]));
      }
    }
  }

  function countSameNeighbors(grid, x, y, typeId) {
    let n = 0;
    forEachNeighbor(x,y,(nx,ny,i)=>{ if (grid[i] === typeId) n++; });
    return n;
  }

  function countTotalNeighbors(grid, x, y) {
    let n = 0;
    forEachNeighbor(x,y,(nx,ny,i)=>{ if (grid[i] !== 0) n++; });
    return n;
  }

  function getNeighborsShuffled(x,y) {
    const arr = [];
    forEachNeighbor(x,y,(nx,ny,i)=> arr.push(i));
    // small shuffle
    for (let k=arr.length-1;k>0;k--) {
      const j = rand(k+1); const tmp=arr[k]; arr[k]=arr[j]; arr[j]=tmp;
    }
    return arr;
  }

  function clearWorld() {
    state.grid.fill(0);
    state.meta.fill(0);
    state.next.fill(0);
    state.nextMeta.fill(0);
    state.acted.fill(0);
    state.generation = 0;
    state.needsRender = true;
    state.needsPop = true;
    syncStats();
  }

  // ---------- Simulation ----------
  function stepSimulation() {
    const { grid, next, meta, nextMeta, acted, types } = state;
    next.fill(0);
    nextMeta.fill(0);
    acted.fill(0);

    const typeById = new Map();
    for (const t of types) typeById.set(t.id, t);
    const classicTypes = types.filter(t => t.behavior === 'classic');

    // 1) Walls and classic survivors
    for (let y=0; y<ROWS; y++) {
      for (let x=0; x<COLS; x++) {
        const i = y*COLS + x;
        const id = grid[i];
        if (!id) continue;
        const t = typeById.get(id);
        if (!t) continue;
        if (t.behavior === 'wall') {
          next[i] = id;
        } else if (t.behavior === 'classic') {
          const n = countSameNeighbors(grid, x, y, id);
          if (t.survive & (1<<n)) {
            next[i] = id; // survives
          }
        }
        // predators/wanderers handled later
      }
    }

    // 2) Births for classic types on empty cells
    // For each empty cell, evaluate each classic type.
    for (let y=0; y<ROWS; y++) {
      for (let x=0; x<COLS; x++) {
        const i = y*COLS + x;
        if (grid[i] !== 0) continue; // birth only in empty source cell
        let bestId = 0;
        let bestCount = -1;
        for (let k=0; k<classicTypes.length; k++) {
          const ct = classicTypes[k];
          const n = countSameNeighbors(grid, x, y, ct.id);
          if (ct.birth & (1<<n)) {
            // tie-break: higher neighbor count, then lower type id
            if (n > bestCount || (n === bestCount && (bestId === 0 || ct.id < bestId))) {
              bestId = ct.id;
              bestCount = n;
            }
          }
        }
        if (bestId) next[i] = bestId;
      }
    }

    // 3) Movers: predators and wanderers
    // Collect indices
    const movers = [];
    for (let i=0; i<SIZE; i++) {
      const id = grid[i];
      if (!id) continue;
      const t = typeById.get(id);
      if (!t) continue;
      if (t.behavior === 'predator' || t.behavior === 'wanderer') movers.push(i);
    }
    // Shuffle movers for fairness
    for (let k=movers.length-1;k>0;k--) {
      const j = rand(k+1); const tmp=movers[k]; movers[k]=movers[j]; movers[j]=tmp;
    }

    for (let m=0; m<movers.length; m++) {
      const i = movers[m];
      if (acted[i]) continue; // eaten/consumed
      const id = grid[i];
      const t = typeById.get(id);
      if (!t) continue;
      const x = i % COLS;
      const y = (i / COLS) | 0;

      if (t.behavior === 'wanderer') {
        // try move to empty in next and was empty in grid (avoid stomping survivors/births)
        const nbs = getNeighborsShuffled(x,y);
        let moved = false;
        for (let n=0;n<nbs.length;n++) {
          const ni = nbs[n];
          if (next[ni] === 0 && grid[ni] === 0 && !acted[ni]) {
            next[ni] = id;
            moved = true;
            break;
          }
        }
        if (!moved) {
          // stay if possible
          if (next[i] === 0) next[i] = id;
          // else crushed/displaced
        }
        continue;
      }

      if (t.behavior === 'predator') {
        let hunger = (meta[i] || 0) + 1;
        if (hunger > (t.starve || 6)) {
          // dies of hunger
          continue;
        }
        const preySet = new Set(t.prey || []);
        const nbs = getNeighborsShuffled(x,y);
        let ate = false;

        // find prey
        for (let n=0;n<nbs.length;n++) {
          const ni = nbs[n];
          const targetId = grid[ni];
          if (targetId && preySet.has(targetId) && !acted[ni]) {
            // eat: move into prey cell, override whatever is in next
            next[ni] = id;
            nextMeta[ni] = 0;
            acted[ni] = 1; // mark prey as consumed so it doesn't act
            acted[i] = 1;   // predator moved from source

            // offspring: place extra predators in nearby free cells
            const offspring = clamp(Number(t.offspring) || 0, 0, 7);
            if (offspring > 0) {
              let placed = 0;
              // try neighbors around the eaten cell first, then around source
              const nbs2 = getNeighborsShuffled(ni % COLS, (ni / COLS) | 0);
              for (let k = 0; k < nbs2.length && placed < offspring; k++) {
                const oi = nbs2[k];
                if (oi === i) continue;
                if (next[oi] === 0 && grid[oi] === 0) {
                  next[oi] = id;
                  nextMeta[oi] = 0;
                  placed++;
                }
              }
              // also allow spawning on the source cell if still free
              if (placed < offspring && next[i] === 0) {
                next[i] = id;
                nextMeta[i] = 0;
                placed++;
              }
            }

            ate = true;
            break;
          }
        }
        if (ate) continue;

        // no food: try to move to empty cell
        let moved = false;
        for (let n=0;n<nbs.length;n++) {
          const ni = nbs[n];
          if (next[ni] === 0 && grid[ni] === 0) {
            next[ni] = id;
            nextMeta[ni] = hunger;
            moved = true;
            break;
          }
        }
        if (moved) continue;

        // stay in place if free
        if (next[i] === 0) {
          next[i] = id;
          nextMeta[i] = hunger;
        } else {
          // try any free next cell (including one that was born?) as fallback
          let fallback = false;
          for (let n=0;n<nbs.length;n++) {
            const ni = nbs[n];
            if (next[ni] === 0) { next[ni] = id; nextMeta[ni] = hunger; fallback = true; break; }
          }
          if (!fallback) {
            // dies if no space
          }
        }
      }
    }

    // Swap
    state.grid = next;
    state.next = grid;
    state.meta = nextMeta;
    state.nextMeta = meta;
    state.generation++;
    state.needsRender = true;
    state.needsPop = true;
  }


  // ---------- Rendering ----------
  function rebuildWorldImage() {
    // Write grid to ImageData
    const grid = state.grid;
    const data = worldPixels;
    // cache colors
    const colorCache = new Map();
    colorCache.set(0, [11,16,26,255]);
    for (const t of state.types) colorCache.set(t.id, rgba(t.color, 255));

    for (let i=0; i<SIZE; i++) {
      const id = grid[i];
      let c = colorCache.get(id);
      if (!c) c = [255,0,255,255];
      const p = i * 4;
      data[p] = c[0]; data[p+1] = c[1]; data[p+2] = c[2]; data[p+3] = 255;
    }
    worldCtx.putImageData(worldImage, 0, 0);
  }

  function resizeCanvas() {
    const rect = wrap.getBoundingClientRect();
    const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    const w = Math.max(50, Math.floor(rect.width * dpr));
    const h = Math.max(50, Math.floor(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      state.dpr = dpr;
      state.canvasW = w;
      state.canvasH = h;
      state.needsRender = true;
    }
  }

  function fitView() {
    resizeCanvas();
    const w = canvas.width;
    const h = canvas.height;
    const zoom = Math.min(w / COLS, h / ROWS) * 0.96;
    state.zoom = clamp(zoom, state.minZoom, state.maxZoom);
    state.camX = (w - COLS * state.zoom) / 2;
    state.camY = (h - ROWS * state.zoom) / 2;
    state.needsRender = true;
  }

  function resetView() { fitView(); }

  function render() {
    if (!state.needsRender) return;
    state.needsRender = false;
    resizeCanvas();
    rebuildWorldImage();

    const w = canvas.width;
    const h = canvas.height;
    ctx.save();
    ctx.setTransform(1,0,0,1,0,0);
    ctx.fillStyle = '#0b101a';
    ctx.fillRect(0,0,w,h);

    // draw world
    ctx.imageSmoothingEnabled = false;
    ctx.translate(state.camX, state.camY);
    ctx.scale(state.zoom, state.zoom);
    ctx.drawImage(worldCanvas, 0, 0);

    // grid lines when zoomed in enough
    if (state.zoom >= 8) {
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.lineWidth = 1 / state.zoom;
      ctx.beginPath();
      const minX = Math.max(0, Math.floor(-state.camX / state.zoom));
      const maxX = Math.min(COLS, Math.ceil((w - state.camX) / state.zoom));
      const minY = Math.max(0, Math.floor(-state.camY / state.zoom));
      const maxY = Math.min(ROWS, Math.ceil((h - state.camY) / state.zoom));
      for (let x = minX; x <= maxX; x++) { ctx.moveTo(x, minY); ctx.lineTo(x, maxY); }
      for (let y = minY; y <= maxY; y++) { ctx.moveTo(minX, y); ctx.lineTo(maxX, y); }
      ctx.stroke();
    }

    // border
    ctx.strokeStyle = 'rgba(120,160,220,0.35)';
    ctx.lineWidth = 1 / state.zoom;
    ctx.strokeRect(0,0,COLS,ROWS);
    ctx.restore();
  }

  // ---------- Coordinates ----------
  function screenToCell(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const sx = (clientX - rect.left) * (canvas.width / rect.width);
    const sy = (clientY - rect.top) * (canvas.height / rect.height);
    const wx = (sx - state.camX) / state.zoom;
    const wy = (sy - state.camY) / state.zoom;
    return { x: Math.floor(wx), y: Math.floor(wy), sx, sy };
  }

  function zoomAt(screenX, screenY, newZoom) {
    // screenX/Y in canvas pixels
    const oldZoom = state.zoom;
    newZoom = clamp(newZoom, state.minZoom, state.maxZoom);
    const worldX = (screenX - state.camX) / oldZoom;
    const worldY = (screenY - state.camY) / oldZoom;
    state.zoom = newZoom;
    state.camX = screenX - worldX * newZoom;
    state.camY = screenY - worldY * newZoom;
    state.needsRender = true;
  }

  // ---------- Painting ----------
  function paintAtCell(cx, cy) {
    const t = getSelectedType();
    if (!t && state.tool !== 'eraser') return;
    const r = Math.max(1, state.brushSize|0);
    const radius = r - 1;
    const value = state.tool === 'eraser' ? 0 : t.id;
    let changed = false;

    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (dx*dx + dy*dy > radius*radius + 0.25) continue;
        let x = cx + dx;
        let y = cy + dy;
        if (state.boundary === 'torus') {
          x = (x % COLS + COLS) % COLS;
          y = (y % ROWS + ROWS) % ROWS;
        } else {
          if (x < 0 || y < 0 || x >= COLS || y >= ROWS) continue;
        }
        const i = idx(x,y);
        if (state.grid[i] !== value) {
          state.grid[i] = value;
          state.meta[i] = 0;
          changed = true;
        }
      }
    }
    if (changed) {
      state.needsRender = true;
      state.needsPop = true;
    }
  }

  function paintLine(x0,y0,x1,y1) {
    // Bresenham in cell space
    let dx = Math.abs(x1-x0), sx = x0<x1 ? 1 : -1;
    let dy = -Math.abs(y1-y0), sy = y0<y1 ? 1 : -1;
    let err = dx + dy;
    while (true) {
      paintAtCell(x0,y0);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2*err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }

  // ---------- Pointer / Gesture Input ----------
  function updateCursor() {
    canvas.classList.toggle('pan-mode', state.tool === 'pan');
    canvas.classList.toggle('panning', !!state.panPointerId);
  }

  function getCanvasPoint(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (clientX - rect.left) * (canvas.width / rect.width),
      y: (clientY - rect.top) * (canvas.height / rect.height)
    };
  }

  function beginStroke(pointerId, clientX, clientY) {
    const cell = screenToCell(clientX, clientY);
    state.isDrawing = true;
    state.lastPaintCell = {x: cell.x, y: cell.y};
    paintAtCell(cell.x, cell.y);
  }

  function continueStroke(clientX, clientY) {
    const cell = screenToCell(clientX, clientY);
    const last = state.lastPaintCell;
    if (!last) { paintAtCell(cell.x, cell.y); state.lastPaintCell = {x:cell.x,y:cell.y}; return; }
    if (last.x === cell.x && last.y === cell.y) return;
    paintLine(last.x, last.y, cell.x, cell.y);
    state.lastPaintCell = {x: cell.x, y: cell.y};
  }

  function endStroke() {
    state.isDrawing = false;
    state.lastPaintCell = null;
  }

  function pointerDistance() {
    const pts = [...state.pointers.values()];
    if (pts.length < 2) return 0;
    const dx = pts[0].x - pts[1].x;
    const dy = pts[0].y - pts[1].y;
    return Math.hypot(dx, dy);
  }
  function pointerCenter() {
    const pts = [...state.pointers.values()];
    if (pts.length < 2) return {x:0,y:0};
    return { x:(pts[0].x+pts[1].x)/2, y:(pts[0].y+pts[1].y)/2 };
  }

  function startPinch() {
    if (state.pointers.size < 2) return;
    const center = pointerCenter();
    const c = getCanvasPoint(center.x, center.y);
    state.pinch = {
      dist: pointerDistance(),
      centerClient: center,
      centerCanvas: c,
      startZoom: state.zoom,
      startCamX: state.camX,
      startCamY: state.camY,
      worldX: (c.x - state.camX) / state.zoom,
      worldY: (c.y - state.camY) / state.zoom
    };
    // cancel drawing when pinch starts
    endStroke();
    state.panPointerId = null;
    state.panLast = null;
    updateCursor();
  }

  function updatePinch() {
    if (!state.pinch || state.pointers.size < 2) return;
    const center = pointerCenter();
    const c = getCanvasPoint(center.x, center.y);
    const dist = pointerDistance();
    if (state.pinch.dist <= 0) return;
    const ratio = dist / state.pinch.dist;
    const newZoom = clamp(state.pinch.startZoom * ratio, state.minZoom, state.maxZoom);
    state.zoom = newZoom;
    // zoom around pinch world point and also pan by center movement
    state.camX = c.x - state.pinch.worldX * newZoom;
    state.camY = c.y - state.pinch.worldY * newZoom;
    state.needsRender = true;
  }

  function onPointerDown(e) {
    // Only primary interactions for drawing; allow mouse right/middle for pan
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1 && e.button !== 2) return;
    e.preventDefault();
    canvas.setPointerCapture?.(e.pointerId);
    state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType, button: e.button });

    // Two pointers -> pinch
    if (state.pointers.size === 2) {
      startPinch();
      return;
    }

    if (state.pointers.size > 2) return;

    const isMousePan = e.pointerType === 'mouse' && (e.button === 1 || e.button === 2);
    const isPanTool = state.tool === 'pan';
    if (isMousePan || isPanTool) {
      state.panPointerId = e.pointerId;
      state.panLast = { x: e.clientX, y: e.clientY };
      updateCursor();
      return;
    }

    // draw/erase
    beginStroke(e.pointerId, e.clientX, e.clientY);
  }

  function onPointerMove(e) {
    if (!state.pointers.has(e.pointerId)) return;
    e.preventDefault();
    state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType, button: e.button });

    if (state.pinch && state.pointers.size >= 2) {
      updatePinch();
      return;
    }

    if (state.panPointerId === e.pointerId && state.panLast) {
      const dx = (e.clientX - state.panLast.x) * (canvas.width / canvas.getBoundingClientRect().width);
      const dy = (e.clientY - state.panLast.y) * (canvas.height / canvas.getBoundingClientRect().height);
      state.camX += dx;
      state.camY += dy;
      state.panLast = { x: e.clientX, y: e.clientY };
      state.needsRender = true;
      return;
    }

    if (state.isDrawing) {
      continueStroke(e.clientX, e.clientY);
    }
  }

  function onPointerUp(e) {
    e.preventDefault();
    state.pointers.delete(e.pointerId);
    if (state.panPointerId === e.pointerId) {
      state.panPointerId = null;
      state.panLast = null;
    }
    if (state.pinch && state.pointers.size < 2) {
      state.pinch = null;
      // if one pointer remains in pan mode, continue panning
      if (state.pointers.size === 1) {
        const remaining = [...state.pointers.entries()][0];
        const p = remaining[1];
        if (state.tool === 'pan') {
          state.panPointerId = remaining[0];
          state.panLast = { x: p.x, y: p.y };
        }
      }
    }
    if (state.pointers.size === 0) {
      endStroke();
      state.panPointerId = null;
      state.panLast = null;
      state.pinch = null;
    }
    updateCursor();
  }

  function onWheel(e) {
    e.preventDefault();
    const p = getCanvasPoint(e.clientX, e.clientY);
    // Support trackpad pinch (ctrlKey) and normal wheel zoom
    const delta = e.deltaY;
    let factor;
    if (e.ctrlKey) {
      factor = Math.pow(0.98, delta);
    } else {
      factor = Math.pow(0.9, delta / 40);
    }
    zoomAt(p.x, p.y, state.zoom * factor);
  }

  // ---------- UI ----------
  function syncStats() {
    $('genStat').textContent = String(state.generation);
    $('speedVal').textContent = state.speed + ' пок./с';
    $('densityVal').textContent = state.density + '%';
    $('brushSizeVal').textContent = String(state.brushSize);
    $('gridInfo').textContent = COLS + '×' + ROWS;
    $('playPauseText').textContent = state.running ? 'Пауза' : 'Старт';
    $('playPauseIcon').textContent = state.running ? '⏸' : '▶';
    const pill = $('runPill');
    pill.textContent = state.running ? 'Работает' : 'Пауза';
    pill.classList.toggle('running', state.running);
  }

  function updatePopulationUI() {
    if (!state.needsPop) return;
    state.needsPop = false;
    const counts = new Map();
    for (const t of state.types) counts.set(t.id, 0);
    const grid = state.grid;
    for (let i=0;i<SIZE;i++) {
      const id = grid[i];
      if (id) counts.set(id, (counts.get(id) || 0) + 1);
    }
    let total = 0;
    for (const t of state.types) total += (counts.get(t.id) || 0);

    const bar = $('popBar');
    const legend = $('popLegend');
    bar.innerHTML = '';
    legend.innerHTML = '';
    for (const t of state.types) {
      const c = counts.get(t.id) || 0;
      const pct = total > 0 ? (c / total * 100) : 0;
      const seg = document.createElement('div');
      seg.className = 'popbar-seg';
      seg.style.width = pct + '%';
      seg.style.background = t.color;
      seg.title = t.name + ': ' + c;
      bar.appendChild(seg);

      const item = document.createElement('span');
      item.className = 'legend-item';
      item.innerHTML = `<span class="legend-dot" style="background:${escapeHtml(t.color)}"></span>${escapeHtml(t.name)} ${c}`;
      legend.appendChild(item);
    }
    if (state.types.length === 0) {
      bar.innerHTML = '<div class="popbar-seg" style="width:100%;background:#24324a"></div>';
    }
  }

  function renderTypeList() {
    const list = $('typeList');
    list.innerHTML = '';
    for (const t of state.types) {
      const el = document.createElement('div');
      el.className = 'type-item' + (t.id === state.selectedTypeId ? ' selected' : '');
      el.dataset.id = String(t.id);
      el.innerHTML = `
        <span class="type-dot" style="background:${escapeHtml(t.color)}"></span>
        <div class="type-meta">
          <div class="type-name">${escapeHtml(t.name)}</div>
          <div class="type-sub">${escapeHtml(behaviorLabel(t.behavior))}</div>
        </div>
        <button class="type-pick" data-pick="${t.id}" title="Использовать для рисования">Рисовать</button>
      `;
      el.addEventListener('click', (e) => {
        const pick = e.target.closest('[data-pick]');
        if (pick) {
          state.selectedTypeId = Number(pick.dataset.pick);
          syncTypeSelect();
          renderTypeList();
          renderEditor();
          return;
        }
        state.selectedTypeId = t.id;
        syncTypeSelect();
        renderTypeList();
        renderEditor();
      });
      list.appendChild(el);
    }
  }

  function syncTypeSelect() {
    const sel = $('activeType');
    sel.innerHTML = '';
    for (const t of state.types) {
      const opt = document.createElement('option');
      opt.value = String(t.id);
      opt.textContent = t.name;
      if (t.id === state.selectedTypeId) opt.selected = true;
      sel.appendChild(opt);
    }
    if (!state.types.length) {
      const opt = document.createElement('option');
      opt.value = '0'; opt.textContent = 'Нет типов';
      sel.appendChild(opt);
    }
  }

  function buildRuleChecks(containerId, mask, onChange) {
    const container = $(containerId);
    container.innerHTML = '';
    for (let n=0;n<=8;n++) {
      const label = document.createElement('label');
      label.className = 'check-pill';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!(mask & (1<<n));
      cb.addEventListener('change', () => {
        const boxes = container.querySelectorAll('input[type="checkbox"]');
        const arr = [];
        boxes.forEach((b, i) => { if (b.checked) arr.push(i); });
        onChange(arrToMask(arr));
      });
      label.appendChild(cb);
      label.appendChild(document.createTextNode(String(n)));
      container.appendChild(label);
    }
  }

  function renderPreyChecks(t) {
    const container = $('preyChecks');
    container.innerHTML = '';
    for (const other of state.types) {
      if (other.id === t.id) continue;
      const label = document.createElement('label');
      label.className = 'check-pill';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = (t.prey || []).includes(other.id);
      cb.addEventListener('change', () => {
        const prey = new Set(t.prey || []);
        if (cb.checked) prey.add(other.id); else prey.delete(other.id);
        t.prey = [...prey];
        saveToLocalStorageQuiet();
      });
      const dot = document.createElement('span');
      dot.style.cssText = `width:10px;height:10px;border-radius:3px;background:${other.color};display:inline-block;flex-shrink:0;`;
      label.appendChild(cb);
      label.appendChild(dot);
      label.appendChild(document.createTextNode(other.name));
      container.appendChild(label);
    }
    if (container.children.length === 0) {
      container.innerHTML = '<span class="muted small">Нет других типов. Добавьте ещё тип, чтобы выбрать жертву.</span>';
    }
  }

  function renderEditor() {
    const t = getSelectedType();
    const card = $('editorCard');
    if (!t) {
      card.style.opacity = '0.6';
      return;
    }
    card.style.opacity = '1';
    $('editorIdLabel').textContent = 'ID ' + t.id;
    $('typeName').value = t.name;
    $('typeColor').value = normalizeHex(t.color);
    $('typeBehavior').value = t.behavior;
    $('typeStarve').value = String(t.starve || 6);
    $('starveVal').textContent = String(t.starve || 6);
    $('typeOffspring').value = String(t.offspring || 0);
    $('offspringVal').textContent = String(t.offspring || 0);

    buildRuleChecks('surviveChecks', t.survive || 0, (mask) => {
      t.survive = mask;
      $('surviveVal').textContent = maskLabel(mask);
      saveToLocalStorageQuiet();
      renderTypeList();
    });
    buildRuleChecks('birthChecks', t.birth || 0, (mask) => {
      t.birth = mask;
      $('birthVal').textContent = maskLabel(mask);
      saveToLocalStorageQuiet();
      renderTypeList();
    });
    $('surviveVal').textContent = maskLabel(t.survive || 0);
    $('birthVal').textContent = maskLabel(t.birth || 0);

    renderPreyChecks(t);
    updateEditorVisibility(t);
  }

  function normalizeHex(color) {
    if (/^#[0-9a-fA-F]{6}$/.test(color)) return color;
    const c = hexToRgb(color);
    return '#' + [c.r,c.g,c.b].map(v=>v.toString(16).padStart(2,'0')).join('');
  }

  function updateEditorVisibility(t) {
    const isClassic = t.behavior === 'classic';
    const isPred = t.behavior === 'predator';
    $('surviveField').style.display = isClassic ? '' : 'none';
    $('birthField').style.display = isClassic ? '' : 'none';
    $('preyField').style.display = isPred ? '' : 'none';
    $('starveField').style.display = isPred ? '' : 'none';
    $('offspringField').style.display = isPred ? '' : 'none';
    const hints = {
      classic: 'Классика: клетка выживает при указанном числе соседей своего типа и рождается в пустой клетке при указанном числе соседей.',
      predator: 'Хищник: ищет жертву в соседних 8 клетках и поглощает её. При поедании может оставить потомство. Без еды голод растёт, и после лимита хищник умирает.',
      wall: 'Стена: статичная клетка. Не размножается, не двигается и не исчезает сама.',
      wanderer: 'Блуждающая: на каждом шаге пытается перейти в случайную свободную соседнюю клетку.'
    };
    $('behaviorHint').textContent = hints[t.behavior] || '';
  }

  function refreshUI() {
    ensureSelectedType();
    syncTypeSelect();
    renderTypeList();
    renderEditor();
    syncStats();
    state.needsPop = true;
    updatePopulationUI();
  }

  // ---------- Presets / Seeding ----------
  function applyPreset(preset) {
    state.types = cloneTypes(preset.types);
    state.selectedTypeId = preset.selectedTypeId || (state.types[0] && state.types[0].id) || 1;
    state.boundary = preset.boundary || 'torus';
    state.speed = preset.speed || 12;
    $('boundaryMode').value = state.boundary;
    $('speedRange').value = String(state.speed);
    clearWorld();
    seedPreset(preset.seed || preset.name);
    refreshUI();
    fitView();
    saveToLocalStorageQuiet();
    showNote('Сценарий загружен.');
  }

  function seedPreset(name) {
    clearWorld();
    const grid = state.grid;
    const randType = (ids) => ids[rand(ids.length)];

    if (name === 'life') {
      // RLE-like random soup in center
      const t = state.types.find(x => x.behavior === 'classic') || state.types[0];
      if (!t) return;
      paintRandomArea(30, 30, COLS-30, ROWS-30, 0.28, [t.id]);
      // add some gliders
      placePattern(10, 10, [[1,0],[2,1],[0,2],[1,2],[2,2]], t.id);
      placePattern(60, 20, [[0,0],[1,0],[2,0],[2,1],[1,2]], t.id);
      placePattern(120, 40, [[1,0],[2,1],[0,2],[1,2],[2,2]], t.id);
    } else if (name === 'ecosystem') {
      const grass = state.types.find(x => x.name.toLowerCase().includes('трав')) || state.types[0];
      const herb = state.types.find(x => x.behavior === 'wanderer') || state.types[1];
      const pred = state.types.find(x => x.behavior === 'predator') || state.types[2];
      if (grass) paintRandomArea(0,0,COLS,ROWS,0.22,[grass.id]);
      if (herb) scatterType(herb.id, 650);
      if (pred) scatterType(pred.id, 120);
      // some empty clearings
      carveEmptyPatches(18);
    } else if (name === 'war') {
      const classic = state.types.filter(x => x.behavior === 'classic');
      const walls = state.types.filter(x => x.behavior === 'wall');
      // border walls
      if (walls[0]) {
        for (let x=0;x<COLS;x++){ grid[idx(x,0)]=walls[0].id; grid[idx(x,ROWS-1)]=walls[0].id; }
        for (let y=0;y<ROWS;y++){ grid[idx(0,y)]=walls[0].id; grid[idx(COLS-1,y)]=walls[0].id; }
        // some obstacles
        for (let i=0;i<8;i++) {
          const x = 20 + rand(COLS-40);
          const y = 20 + rand(ROWS-40);
          const len = 10 + rand(25);
          const horiz = Math.random() < 0.5;
          for (let k=0;k<len;k++) {
            const xx = x + (horiz?k:0);
            const yy = y + (horiz?0:k);
            if (xx>1&&yy>1&&xx<COLS-2&&yy<ROWS-2) grid[idx(xx,yy)] = walls[0].id;
          }
        }
      }
      // colonies in corners/areas
      const zones = [
        {x0:5,y0:5,x1:70,y1:70},
        {x0:COLS-75,y0:5,x1:COLS-5,y1:70},
        {x0:5,y0:ROWS-75,x1:70,y1:ROWS-5},
        {x0:COLS-75,y0:ROWS-75,x1:COLS-5,y1:ROWS-5},
        {x0:Math.floor(COLS/2)-35,y0:Math.floor(ROWS/2)-35,x1:Math.floor(COLS/2)+35,y1:Math.floor(ROWS/2)+35}
      ];
      zones.forEach((z, i) => {
        const t = classic[i % Math.max(1, classic.length)];
        if (!t) return;
        paintRandomArea(z.x0,z.y0,z.x1,z.y1,0.35,[t.id]);
      });
    } else {
      // generic
      const ids = state.types.filter(t=>t.behavior!=='wall').map(t=>t.id);
      if (ids.length) paintRandomArea(0,0,COLS,ROWS,0.2,ids);
    }
    state.meta.fill(0);
    state.generation = 0;
    state.needsRender = true;
    state.needsPop = true;
    syncStats();
  }

  function paintRandomArea(x0,y0,x1,y1,density,ids) {
    if (!ids.length) return;
    for (let y=Math.max(0,y0); y<Math.min(ROWS,y1); y++) {
      for (let x=Math.max(0,x0); x<Math.min(COLS,x1); x++) {
        if (Math.random() < density) {
          state.grid[idx(x,y)] = ids[rand(ids.length)];
        }
      }
    }
  }

  function scatterType(typeId, count) {
    for (let i=0;i<count;i++) {
      const x = rand(COLS), y = rand(ROWS);
      const k = idx(x,y);
      if (state.grid[k] === 0) state.grid[k] = typeId;
    }
  }

  function carveEmptyPatches(n) {
    for (let i=0;i<n;i++) {
      const cx = rand(COLS), cy = rand(ROWS), r = 3 + rand(8);
      for (let dy=-r; dy<=r; dy++) for (let dx=-r; dx<=r; dx++) {
        if (dx*dx+dy*dy <= r*r) {
          const x=cx+dx, y=cy+dy;
          if (x>=0&&y>=0&&x<COLS&&y<ROWS) state.grid[idx(x,y)] = 0;
        }
      }
    }
  }

  function placePattern(x0,y0,cells,typeId) {
    for (const [dx,dy] of cells) {
      const x=x0+dx, y=y0+dy;
      if (x>=0&&y>=0&&x<COLS&&y<ROWS) state.grid[idx(x,y)] = typeId;
    }
  }

  function randomFill() {
    const ids = state.types.filter(t => t.behavior !== 'wall').map(t=>t.id);
    if (!ids.length) { showNote('Нет типов для заливки.', true); return; }
    const density = state.density / 100;
    const wallIds = new Set(state.types.filter(t => t.behavior === 'wall').map(t=>t.id));
    for (let i=0;i<SIZE;i++) {
      if (wallIds.has(state.grid[i])) continue;
      if (Math.random() < density) {
        state.grid[i] = ids[rand(ids.length)];
        state.meta[i] = 0;
      } else {
        state.grid[i] = 0;
        state.meta[i] = 0;
      }
    }
    state.generation = 0;
    state.needsRender = true;
    state.needsPop = true;
    syncStats();
    updatePopulationUI();
    showNote('Случайная заливка выполнена.');
  }


  // ---------- Save / Load / Export ----------
  const STORAGE_KEY = 'cellular_world_v1';

  function serializeConfig() {
    return {
      version: 1,
      app: 'cellular-world',
      cols: COLS,
      rows: ROWS,
      boundary: state.boundary,
      speed: state.speed,
      density: state.density,
      brushSize: state.brushSize,
      selectedTypeId: state.selectedTypeId,
      types: state.types.map(t => ({
        id: t.id,
        name: t.name,
        color: t.color,
        behavior: t.behavior,
        survive: maskToArr(t.survive || 0),
        birth: maskToArr(t.birth || 0),
        prey: [...(t.prey || [])],
        starve: t.starve || 6,
        offspring: clamp(Number(t.offspring)||0, 0, 7)
      }))
    };
  }

  function normalizeConfig(data) {
    if (!data || typeof data !== 'object') throw new Error('Некорректный JSON');
    const typesIn = Array.isArray(data.types) ? data.types : null;
    if (!typesIn || !typesIn.length) throw new Error('В JSON нет типов клеток');
    const types = [];
    const usedIds = new Set();
    for (let i=0;i<typesIn.length;i++) {
      const src = typesIn[i] || {};
      let id = Number(src.id);
      if (!Number.isFinite(id) || id <= 0 || id > 255 || usedIds.has(id)) id = i + 1;
      while (usedIds.has(id)) id++;
      usedIds.add(id);
      const behavior = ['classic','predator','wall','wanderer'].includes(src.behavior) ? src.behavior : 'classic';
      types.push(makeType({
        id,
        name: String(src.name || ('Тип ' + id)).slice(0,24),
        color: normalizeHexSafe(src.color),
        behavior,
        survive: Array.isArray(src.survive) ? arrToMask(src.survive) : (1<<2)|(1<<3),
        birth: Array.isArray(src.birth) ? arrToMask(src.birth) : (1<<3),
        prey: Array.isArray(src.prey) ? src.prey.map(Number).filter(n=>Number.isFinite(n)&&n>0) : [],
        starve: clamp(Number(src.starve)||6, 1, 30),
        offspring: clamp(Number(src.offspring)||0, 0, 7)
      }));
    }
    // remap prey to existing ids where possible (keep as-is if valid)
    const validIds = new Set(types.map(t=>t.id));
    for (const t of types) t.prey = t.prey.filter(id => validIds.has(id) && id !== t.id);

    return {
      boundary: data.boundary === 'wall' ? 'wall' : 'torus',
      speed: clamp(Number(data.speed)||12, 1, 60),
      density: clamp(Number(data.density)||25, 1, 100),
      brushSize: clamp(Number(data.brushSize)||2, 1, 12),
      selectedTypeId: validIds.has(Number(data.selectedTypeId)) ? Number(data.selectedTypeId) : types[0].id,
      types
    };
  }

  function normalizeHexSafe(color) {
    if (typeof color !== 'string') return '#7CFC7C';
    const s = color.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(s)) return s;
    if (/^#[0-9a-fA-F]{3}$/.test(s)) {
      return '#' + s.slice(1).split('').map(ch=>ch+ch).join('');
    }
    return '#7CFC7C';
  }

  function applyConfig(data, keepWorld) {
    const cfg = normalizeConfig(data);
    state.types = cfg.types;
    state.boundary = cfg.boundary;
    state.speed = cfg.speed;
    state.density = cfg.density;
    state.brushSize = cfg.brushSize;
    state.selectedTypeId = cfg.selectedTypeId;
    $('boundaryMode').value = state.boundary;
    $('speedRange').value = String(state.speed);
    $('randomDensity').value = String(state.density);
    $('brushSize').value = String(state.brushSize);
    // sanitize grid: remove unknown ids
    const valid = new Set(state.types.map(t=>t.id));
    for (let i=0;i<SIZE;i++) { if (state.grid[i] && !valid.has(state.grid[i])) { state.grid[i]=0; state.meta[i]=0; } }
    if (!keepWorld) clearWorld();
    refreshUI();
    state.needsRender = true;
    state.needsPop = true;
    saveToLocalStorageQuiet();
  }

  function exportJSON() {
    const data = serializeConfig();
    const json = JSON.stringify(data, null, 2);
    $('jsonArea').value = json;
    const blob = new Blob([json], {type:'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'cellular-world-config.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(()=>URL.revokeObjectURL(url), 500);
    showNote('JSON экспортирован (файл скачан).');
  }

  async function copyJSON() {
    const json = JSON.stringify(serializeConfig(), null, 2);
    $('jsonArea').value = json;
    try {
      await navigator.clipboard.writeText(json);
    showNote('JSON скопирован в буфер обмена.');
    } catch (e) {
      $('jsonArea').focus();
      $('jsonArea').select();
      document.execCommand('copy');
    showNote('JSON выделен и скопирован (резервный режим).');
    }
  }

  function importFromText() {
    const raw = $('jsonArea').value.trim();
    if (!raw) { showNote('Вставьте JSON в поле ниже.', true); return; }
    try {
      const data = JSON.parse(raw);
      applyConfig(data, true);
    showNote('Конфигурация импортирована.');
    } catch (e) {
    showNote('Ошибка импорта: ' + e.message, true);
    }
  }

  function importFromFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result));
        $('jsonArea').value = JSON.stringify(data, null, 2);
        applyConfig(data, true);
    showNote('Файл импортирован.');
      } catch (e) {
    showNote('Ошибка импорта файла: ' + e.message, true);
      }
    };
    reader.readAsText(file);
  }

  function saveToLocalStorageQuiet() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(serializeConfig())); } catch (e) { /* ignore */ }
  }
  function loadFromLocalStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      const data = JSON.parse(raw);
      applyConfig(data, false);
      return true;
    } catch (e) { return false; }
  }

  function showNote(msg, isError) {
    const el = $('saveNote');
    el.textContent = msg;
    el.classList.toggle('error', !!isError);
    clearTimeout(showNote._t);
    showNote._t = setTimeout(() => { if (el.textContent === msg) { el.textContent=''; el.classList.remove('error'); } }, 3500);
  }

  // ---------- Event Wiring ----------
  function bindEvents() {
    // Tool buttons
    document.querySelectorAll('[data-tool]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.tool = btn.dataset.tool;
        document.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === state.tool));
        updateCursor();
      });
    });

    $('brushSize').addEventListener('input', (e) => {
      state.brushSize = clamp(Number(e.target.value)||1, 1, 12);
      $('brushSizeVal').textContent = String(state.brushSize);
      saveToLocalStorageQuiet();
    });

    $('activeType').addEventListener('change', (e) => {
      state.selectedTypeId = Number(e.target.value);
      renderTypeList();
      renderEditor();
      saveToLocalStorageQuiet();
    });

    // Playback
    $('playPauseBtn').addEventListener('click', () => {
      state.running = !state.running;
      syncStats();
    });
    $('stepBtn').addEventListener('click', () => {
      if (!state.running) { stepSimulation(); syncStats(); updatePopulationUI(); }
      else { stepSimulation(); } // allow manual step too
    });
    $('clearBtn').addEventListener('click', () => {
      clearWorld();
      state.running = false;
      syncStats();
      updatePopulationUI();
      showNote('Поле очищено.');
    });
    $('resetViewBtn').addEventListener('click', resetView);
    $('fitBtn').addEventListener('click', fitView);

    $('speedRange').addEventListener('input', (e) => {
      state.speed = clamp(Number(e.target.value)||1, 1, 60);
      syncStats();
      saveToLocalStorageQuiet();
    });

    $('boundaryMode').addEventListener('change', (e) => {
      state.boundary = e.target.value === 'wall' ? 'wall' : 'torus';
      saveToLocalStorageQuiet();
      showNote(state.boundary === 'torus' ? 'Границы: замкнутый тор.' : 'Границы: непроходимые стены.');
    });

    $('randomDensity').addEventListener('input', (e) => {
      state.density = clamp(Number(e.target.value)||25, 1, 100);
      $('densityVal').textContent = state.density + '%';
      saveToLocalStorageQuiet();
    });
    $('randomBtn').addEventListener('click', randomFill);

    // Presets
    document.querySelectorAll('[data-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.preset;
        if (name === 'life') applyPreset(defaultLifePreset());
        else if (name === 'ecosystem') applyPreset(ecosystemPreset());
        else if (name === 'war') applyPreset(warPreset());
      });
    });

    // Type editor
    $('addTypeBtn').addEventListener('click', () => {
      const id = nextTypeId();
      const palette = ['#7CFC7C','#4ECDC4','#FF6B6B','#FFD166','#A78BFA','#F9FAFB','#5DA9FF','#FF9F68'];
      const color = palette[state.types.length % palette.length];
      const t = makeType({ id, name: 'Тип ' + id, color, behavior: 'classic', survive: (1<<2)|(1<<3), birth: (1<<3) });
      state.types.push(t);
      state.selectedTypeId = id;
      refreshUI();
      saveToLocalStorageQuiet();
      showNote('Тип добавлен.');
    });

    $('typeName').addEventListener('input', (e) => {
      const t = getSelectedType(); if (!t) return;
      t.name = e.target.value.slice(0,24) || ('Тип ' + t.id);
      syncTypeSelect();
      renderTypeList();
      saveToLocalStorageQuiet();
    });
    $('typeColor').addEventListener('input', (e) => {
      const t = getSelectedType(); if (!t) return;
      t.color = normalizeHexSafe(e.target.value);
      renderTypeList();
      state.needsRender = true;
      state.needsPop = true;
      saveToLocalStorageQuiet();
    });
    document.querySelectorAll('.swatch').forEach(sw => {
      sw.addEventListener('click', (e) => {
        e.preventDefault();
        const t = getSelectedType(); if (!t) return;
        t.color = sw.dataset.color;
        $('typeColor').value = t.color;
        renderTypeList();
        state.needsRender = true;
        state.needsPop = true;
        saveToLocalStorageQuiet();
      });
    });
    $('typeBehavior').addEventListener('change', (e) => {
      const t = getSelectedType(); if (!t) return;
      t.behavior = e.target.value;
      // sensible defaults
      if (t.behavior === 'predator') {
        if (!t.prey || !t.prey.length) {
          const other = state.types.find(x => x.id !== t.id);
          t.prey = other ? [other.id] : [];
        }
        if (!t.starve) t.starve = 6;
      }
      renderTypeList();
      renderEditor();
      saveToLocalStorageQuiet();
    });
    $('typeStarve').addEventListener('input', (e) => {
      const t = getSelectedType(); if (!t) return;
      t.starve = clamp(Number(e.target.value)||6, 1, 30);
      $('starveVal').textContent = String(t.starve);
      saveToLocalStorageQuiet();
    });
    $('typeOffspring').addEventListener('input', (e) => {
      const t = getSelectedType(); if (!t) return;
      t.offspring = clamp(Number(e.target.value)||0, 0, 7);
      $('offspringVal').textContent = String(t.offspring);
      saveToLocalStorageQuiet();
    });
    $('deleteTypeBtn').addEventListener('click', () => {
      const t = getSelectedType(); if (!t) return;
      if (state.types.length <= 1) { showNote('Нужен хотя бы один тип.', true); return; }
      const id = t.id;
      state.types = state.types.filter(x => x.id !== id);
      for (const other of state.types) {
        other.prey = (other.prey || []).filter(pid => pid !== id);
      }
      // remove from grid
      for (let i=0;i<SIZE;i++) { if (state.grid[i] === id) { state.grid[i]=0; state.meta[i]=0; } }
      ensureSelectedType();
      refreshUI();
      state.needsRender = true;
      state.needsPop = true;
      saveToLocalStorageQuiet();
      showNote('Тип удалён.');
    });

    // Save/load
    $('exportBtn').addEventListener('click', exportJSON);
    $('copyBtn').addEventListener('click', copyJSON);
    $('importBtn').addEventListener('click', () => $('importFile').click());
    $('importFile').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      importFromFile(file);
      e.target.value = '';
    });
    $('importTextBtn').addEventListener('click', importFromText);

    // Panel toggle (mobile bottom sheet)
    $('closePanel').addEventListener('click', () => {
      state.panelOpen = false;
      $('sidePanel').classList.remove('open');
    });
    $('sheetHandle').addEventListener('click', () => {
      state.panelOpen = !state.panelOpen;
      $('sidePanel').classList.toggle('open', state.panelOpen);
    });

    // Canvas pointer events
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('pointerleave', (e) => { if (state.isDrawing && e.pointerType === 'mouse') onPointerUp(e); });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('wheel', onWheel, { passive: false });

    // Prevent page scroll gestures on touch devices in general area
    document.addEventListener('touchmove', (e) => {
      if (e.target.closest('#world') || e.target.closest('.canvas-wrap')) e.preventDefault();
    }, { passive: false });

    window.addEventListener('resize', () => {
      resizeCanvas();
      state.needsRender = true;
    });
  }

  // ---------- Main Loop ----------
  function frame(ts) {
    requestAnimationFrame(frame);
    if (!state.lastTick) state.lastTick = ts;
    const dt = Math.min(100, ts - state.lastTick);
    state.lastTick = ts;

    if (state.running) {
      state.acc += dt;
      const interval = 1000 / clamp(state.speed, 1, 60);
      let steps = 0;
      const maxSteps = 12; // avoid spiral of death
      while (state.acc >= interval && steps < maxSteps) {
        stepSimulation();
        state.acc -= interval;
        steps++;
      }
      if (steps === maxSteps) state.acc = 0;
      if (steps > 0) {
        syncStats();
        updatePopulationUI();
      }
    } else {
      state.acc = 0;
    }

    render();
    // update pop occasionally when paused but changed
    if (state.needsPop) updatePopulationUI();
  }

  // ---------- Init ----------
  function init() {
    bindEvents();
    resizeCanvas();

    const loaded = loadFromLocalStorage();
    if (!loaded) {
      applyPreset(defaultLifePreset());
    } else {
      // ensure UI reflects loaded config
      $('boundaryMode').value = state.boundary;
      $('speedRange').value = String(state.speed);
      $('randomDensity').value = String(state.density);
      $('brushSize').value = String(state.brushSize);
      $('densityVal').textContent = state.density + '%';
      refreshUI();
      fitView();
      // if empty world after load, seed a bit
      let hasAny = false;
      for (let i=0;i<SIZE;i++) { if (state.grid[i]) { hasAny = true; break; } }
      if (!hasAny) seedPreset('life');
    }

    // default panel state on desktop
    if (window.innerWidth > 768) {
      state.panelOpen = true;
    }

    updateCursor();
    syncStats();
    state.needsRender = true;
    state.needsPop = true;
    render();
    updatePopulationUI();
    requestAnimationFrame(frame);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

})();
