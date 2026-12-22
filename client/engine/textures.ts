import * as THREE from 'three';
import type { BoxMaterial } from '../../shared/maps';

export type MapMaterial = BoxMaterial;

export interface MaterialSpec {
  tileSize: number;
  roughness: number;
  metalness: number;
  bumpScale: number;
  /** If true, small crate-sized faces snap UV repeats to whole integers so borders align cleanly. */
  snapSmallFaces?: boolean;
}

const MATERIAL_SPECS: Record<BoxMaterial, MaterialSpec> = {
  sand_ground: { tileSize: 4.0, roughness: 0.95, metalness: 0.0, bumpScale: 0.035 },
  sandstone: { tileSize: 3.0, roughness: 0.9, metalness: 0.0, bumpScale: 0.045 },
  crate_wood: { tileSize: 1.5, roughness: 0.82, metalness: 0.05, bumpScale: 0.05, snapSmallFaces: true },
  crate_metal: { tileSize: 2.2, roughness: 0.54, metalness: 0.22, bumpScale: 0.045 },
  concrete: { tileSize: 3.2, roughness: 0.88, metalness: 0.04, bumpScale: 0.03 },
  brick: { tileSize: 2.0, roughness: 0.88, metalness: 0.02, bumpScale: 0.05 },
  wall_dark: { tileSize: 3.0, roughness: 0.58, metalness: 0.18, bumpScale: 0.035 },
  floor_tile: { tileSize: 3.0, roughness: 0.78, metalness: 0.06, bumpScale: 0.025 },
  accent_ct: { tileSize: 2.6, roughness: 0.52, metalness: 0.18, bumpScale: 0.035 },
  accent_t: { tileSize: 2.6, roughness: 0.54, metalness: 0.18, bumpScale: 0.035 },
  terracotta: { tileSize: 2.0, roughness: 0.84, metalness: 0.03, bumpScale: 0.05 },
  plaster: { tileSize: 3.2, roughness: 0.9, metalness: 0.0, bumpScale: 0.032 },
  stone_arch: { tileSize: 2.6, roughness: 0.86, metalness: 0.04, bumpScale: 0.055 },
  site_floor: { tileSize: 2.8, roughness: 0.78, metalness: 0.08, bumpScale: 0.028 },
};

const TEX_SIZE = 512;

interface CachedMaterialEntry {
  diffuse: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
  material: THREE.MeshStandardMaterial;
}

const materialCache = new Map<BoxMaterial, CachedMaterialEntry>();

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function makeCanvas(size = TEX_SIZE): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for procedural texture.');
  }
  return { canvas, ctx };
}

function addTileableSpeckle(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  count: number,
  lightColor: string,
  darkColor: string,
  minR: number,
  maxR: number,
): void {
  const s = TEX_SIZE;
  for (let i = 0; i < count; i++) {
    const x = rng() * s;
    const y = rng() * s;
    const r = minR + rng() * (maxR - minR);
    ctx.fillStyle = rng() > 0.5 ? lightColor : darkColor;
    // Wrap on edges for seamless tiling
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const px = x + ox * s;
        const py = y + oy * s;
        if (px + r < 0 || px - r > s || py + r < 0 || py - r > s) continue;
        ctx.fillRect(px, py, r, r);
      }
    }
  }
}

function createBumpCanvasFromDiffuse(source: HTMLCanvasElement, contrast = 1.5): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(source.width);
  ctx.drawImage(source, 0, 0);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = img.data;
  for (let i = 0; i < data.length; i += 4) {
    const lum = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
    const boosted = Math.max(0, Math.min(255, 128 + (lum - 128) * contrast));
    data[i] = boosted;
    data[i + 1] = boosted;
    data[i + 2] = boosted;
    data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function drawSandGround(ctx: CanvasRenderingContext2D, rng: () => number): void {
  const s = TEX_SIZE;
  ctx.fillStyle = '#cfaf7e';
  ctx.fillRect(0, 0, s, s);

  // Wind-swept sand waves (tileable horizontally & vertically via periodic sine)
  for (let y = 0; y < s; y += 2) {
    const wave = Math.sin((y / s) * Math.PI * 12) * 0.5 + Math.sin((y / s) * Math.PI * 6 + 1.1) * 0.5;
    const alpha = 0.045 + wave * 0.03;
    ctx.fillStyle = wave > 0 ? `rgba(246, 226, 184, ${alpha})` : `rgba(145, 110, 68, ${Math.abs(alpha)})`;
    ctx.fillRect(0, y, s, 2);
  }

  // Subtle paved desert stone seams underneath dust so player movement is super legible
  ctx.strokeStyle = 'rgba(138, 108, 70, 0.22)';
  ctx.lineWidth = 3;
  const step = s / 2;
  for (let i = 0; i <= 2; i++) {
    ctx.beginPath();
    ctx.moveTo(i * step, 0);
    ctx.lineTo(i * step, s);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, i * step);
    ctx.lineTo(s, i * step);
    ctx.stroke();
  }

  // Subtle pebble & grit grain
  addTileableSpeckle(ctx, rng, 2800, 'rgba(247, 231, 198, 0.22)', 'rgba(128, 96, 58, 0.2)', 1, 3.2);
  addTileableSpeckle(ctx, rng, 260, 'rgba(176, 148, 110, 0.35)', 'rgba(110, 86, 56, 0.3)', 2, 5.5);

  // Subtle boot print indentations
  ctx.save();
  for (let i = 0; i < 6; i++) {
    const fx = 55 + rng() * (s - 110);
    const fy = 55 + rng() * (s - 110);
    const angle = (rng() - 0.5) * Math.PI;
    ctx.save();
    ctx.translate(fx, fy);
    ctx.rotate(angle);
    ctx.fillStyle = 'rgba(124, 96, 62, 0.14)';
    ctx.beginPath();
    ctx.ellipse(0, -6, 6, 10, 0, 0, Math.PI * 2);
    ctx.ellipse(0, 10, 5, 6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function drawSandstone(ctx: CanvasRenderingContext2D, rng: () => number): void {
  const s = TEX_SIZE;
  // Mortar base
  ctx.fillStyle = '#9c8360';
  ctx.fillRect(0, 0, s, s);

  const rows = 4;
  const cols = 4;
  const rowH = s / rows;
  const colW = s / cols;
  const mortar = 5;

  for (let r = 0; r < rows; r++) {
    const stagger = (r % 2) * (colW * 0.5);
    for (let c = -1; c <= cols; c++) {
      const bx = c * colW + stagger;
      const by = r * rowH;
      const tone = (rng() - 0.5) * 20;
      const red = Math.round(209 + tone);
      const green = Math.round(182 + tone * 0.9);
      const blue = Math.round(138 + tone * 0.75);

      ctx.fillStyle = `rgb(${red}, ${green}, ${blue})`;
      ctx.fillRect(bx + mortar * 0.5, by + mortar * 0.5, colW - mortar, rowH - mortar);

      // Sunlit top bevel & shaded bottom edge
      ctx.fillStyle = 'rgba(255, 244, 218, 0.24)';
      ctx.fillRect(bx + mortar * 0.5, by + mortar * 0.5, colW - mortar, 4);
      ctx.fillStyle = 'rgba(98, 76, 48, 0.24)';
      ctx.fillRect(bx + mortar * 0.5, by + rowH - mortar * 0.5 - 4, colW - mortar, 4);
    }
  }

  // Sun-baked plaster weathering & grit
  addTileableSpeckle(ctx, rng, 2200, 'rgba(246, 232, 200, 0.16)', 'rgba(116, 92, 62, 0.18)', 1, 3.5);

  // Subtle weathered streaks
  for (let i = 0; i < 16; i++) {
    const x = rng() * s;
    const w = 8 + rng() * 24;
    ctx.fillStyle = 'rgba(130, 102, 68, 0.08)';
    ctx.fillRect(x, 0, w, s);
  }
}

function drawCrateWood(ctx: CanvasRenderingContext2D, rng: () => number): void {
  const s = TEX_SIZE;
  ctx.fillStyle = '#9b7040';
  ctx.fillRect(0, 0, s, s);

  // Horizontal wooden slats
  const slats = 8;
  const slatH = s / slats;
  for (let i = 0; i < slats; i++) {
    const tone = (rng() - 0.5) * 22;
    ctx.fillStyle = `rgb(${Math.round(154 + tone)}, ${Math.round(112 + tone * 0.8)}, ${Math.round(64 + tone * 0.6)})`;
    ctx.fillRect(0, i * slatH, s, slatH - 3);

    // Wood grain streaks
    for (let g = 0; g < 18; g++) {
      const gy = i * slatH + rng() * (slatH - 4);
      ctx.fillStyle = rng() > 0.5 ? 'rgba(72, 46, 22, 0.16)' : 'rgba(218, 178, 120, 0.12)';
      ctx.fillRect(0, gy, s, 1 + rng() * 1.5);
    }

    // Dark gap between slats
    ctx.fillStyle = '#472f17';
    ctx.fillRect(0, (i + 1) * slatH - 3, s, 3);
  }

  const border = 44;

  // Diagonal cross-bracing beam (iconic CS cargo crate)
  ctx.save();
  ctx.beginPath();
  ctx.rect(border, border, s - border * 2, s - border * 2);
  ctx.clip();

  ctx.strokeStyle = '#7e562d';
  ctx.lineWidth = 46;
  ctx.beginPath();
  ctx.moveTo(border - 12, s - border + 12);
  ctx.lineTo(s - border + 12, border - 12);
  ctx.stroke();

  ctx.strokeStyle = '#5a3b1c';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(border - 12, s - border - 11);
  ctx.lineTo(s - border - 11, border - 12);
  ctx.moveTo(border + 11, s - border + 12);
  ctx.lineTo(s - border + 12, border + 11);
  ctx.stroke();
  ctx.restore();

  // Outer perimeter framing timbers
  const drawFrameBeam = (x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = '#875d32';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#462c14';
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
    ctx.fillStyle = 'rgba(235, 198, 140, 0.18)';
    ctx.fillRect(x + 3, y + 3, w - 6, 4);
  };

  drawFrameBeam(0, 0, s, border);
  drawFrameBeam(0, s - border, s, border);
  drawFrameBeam(0, border, border, s - border * 2);
  drawFrameBeam(s - border, border, border, s - border * 2);

  // Metallic nails at corners and midpoints
  const nailCoords: Array<[number, number]> = [
    [22, 22],
    [s - 22, 22],
    [22, s - 22],
    [s - 22, s - 22],
    [s * 0.5, 22],
    [s * 0.5, s - 22],
    [22, s * 0.5],
    [s - 22, s * 0.5],
    [66, s - 66],
    [s - 66, 66],
  ];
  for (const [nx, ny] of nailCoords) {
    ctx.fillStyle = '#2d2520';
    ctx.beginPath();
    ctx.arc(nx, ny, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#8a8d91';
    ctx.beginPath();
    ctx.arc(nx - 1.2, ny - 1.2, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  addTileableSpeckle(ctx, rng, 900, 'rgba(230, 195, 145, 0.1)', 'rgba(42, 26, 12, 0.14)', 1, 2.5);
}

function drawCrateMetal(ctx: CanvasRenderingContext2D, rng: () => number): void {
  const s = TEX_SIZE;
  ctx.fillStyle = '#627382';
  ctx.fillRect(0, 0, s, s);

  // Vertical corrugated container ribs
  const ribs = 12;
  const ribW = s / ribs;
  for (let i = 0; i < ribs; i++) {
    const x = i * ribW;
    const grad = ctx.createLinearGradient(x, 0, x + ribW, 0);
    grad.addColorStop(0.0, '#465460');
    grad.addColorStop(0.22, '#8295a6');
    grad.addColorStop(0.55, '#6c7e8e');
    grad.addColorStop(0.82, '#4d5d6b');
    grad.addColorStop(1.0, '#3e4c58');
    ctx.fillStyle = grad;
    ctx.fillRect(x, 0, ribW, s);
  }

  // Top & bottom welded steel frame rails
  ctx.fillStyle = '#4e5d6a';
  ctx.fillRect(0, 0, s, 34);
  ctx.fillRect(0, s - 34, s, 34);
  ctx.fillStyle = '#303b45';
  ctx.fillRect(0, 34, s, 4);
  ctx.fillRect(0, s - 38, s, 4);

  // Industrial stencil stripe band near bottom
  const bandY = s - 88;
  ctx.fillStyle = 'rgba(222, 178, 56, 0.72)';
  ctx.fillRect(0, bandY, s, 22);
  ctx.fillStyle = 'rgba(30, 36, 42, 0.78)';
  for (let x = -32; x < s + 32; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, bandY);
    ctx.lineTo(x + 18, bandY);
    ctx.lineTo(x + 4, bandY + 22);
    ctx.lineTo(x - 14, bandY + 22);
    ctx.closePath();
    ctx.fill();
  }

  // Subtle brushed scratches & rust wear specks
  addTileableSpeckle(ctx, rng, 1100, 'rgba(185, 200, 212, 0.14)', 'rgba(32, 38, 44, 0.2)', 1, 2.5);
  addTileableSpeckle(ctx, rng, 180, 'rgba(148, 86, 46, 0.22)', 'rgba(110, 62, 34, 0.18)', 2, 5);
}

function drawConcrete(ctx: CanvasRenderingContext2D, rng: () => number): void {
  const s = TEX_SIZE;
  ctx.fillStyle = '#8b9094';
  ctx.fillRect(0, 0, s, s);

  // Subtle vertical grime variation
  const grime = ctx.createLinearGradient(0, 0, 0, s);
  grime.addColorStop(0, 'rgba(235, 240, 245, 0.08)');
  grime.addColorStop(0.75, 'rgba(60, 65, 70, 0.04)');
  grime.addColorStop(1, 'rgba(42, 46, 50, 0.2)');
  ctx.fillStyle = grime;
  ctx.fillRect(0, 0, s, s);

  // Poured concrete panel seams
  ctx.strokeStyle = 'rgba(58, 62, 66, 0.45)';
  ctx.lineWidth = 3;
  ctx.strokeRect(1.5, 1.5, s - 3, s - 3);
  ctx.beginPath();
  ctx.moveTo(s * 0.5, 0);
  ctx.lineTo(s * 0.5, s);
  ctx.moveTo(0, s * 0.5);
  ctx.lineTo(s, s * 0.5);
  ctx.stroke();

  // Form-tie holes
  const ties = [
    [64, 64],
    [192, 64],
    [320, 64],
    [448, 64],
    [64, 320],
    [192, 320],
    [320, 320],
    [448, 320],
  ];
  for (const [tx, ty] of ties) {
    ctx.fillStyle = 'rgba(45, 48, 52, 0.55)';
    ctx.beginPath();
    ctx.arc(tx, ty, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(215, 220, 224, 0.28)';
    ctx.beginPath();
    ctx.arc(tx + 1.5, ty + 1.5, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  addTileableSpeckle(ctx, rng, 2600, 'rgba(230, 234, 238, 0.14)', 'rgba(55, 58, 62, 0.16)', 1, 3);
}

function drawBrick(ctx: CanvasRenderingContext2D, rng: () => number): void {
  const s = TEX_SIZE;
  // Mortar
  ctx.fillStyle = '#a89f92';
  ctx.fillRect(0, 0, s, s);

  const rows = 10;
  const cols = 4;
  const rowH = s / rows;
  const colW = s / cols;
  const mortar = 4;

  for (let r = 0; r < rows; r++) {
    const stagger = (r % 2) * (colW * 0.5);
    for (let c = -1; c <= cols; c++) {
      const bx = c * colW + stagger;
      const by = r * rowH;
      const v = (rng() - 0.5) * 28;
      const red = Math.round(156 + v);
      const green = Math.round(77 + v * 0.55);
      const blue = Math.round(58 + v * 0.45);
      ctx.fillStyle = `rgb(${red}, ${green}, ${blue})`;
      ctx.fillRect(bx + mortar * 0.5, by + mortar * 0.5, colW - mortar, rowH - mortar);

      // Subtle brick edge highlight & shadow
      ctx.fillStyle = 'rgba(245, 196, 170, 0.16)';
      ctx.fillRect(bx + mortar * 0.5, by + mortar * 0.5, colW - mortar, 3);
      ctx.fillStyle = 'rgba(58, 24, 16, 0.26)';
      ctx.fillRect(bx + mortar * 0.5, by + rowH - mortar * 0.5 - 3, colW - mortar, 3);
    }
  }

  addTileableSpeckle(ctx, rng, 1800, 'rgba(235, 180, 155, 0.12)', 'rgba(48, 22, 16, 0.18)', 1, 2.5);
}

function drawWallDark(ctx: CanvasRenderingContext2D, rng: () => number): void {
  const s = TEX_SIZE;
  ctx.fillStyle = '#4a5766';
  ctx.fillRect(0, 0, s, s);

  // Large industrial slate-steel wall panels (lifted mid-tones so shadowed faces stay legible)
  const panelGrad = ctx.createLinearGradient(0, 0, 0, s);
  panelGrad.addColorStop(0, '#5a697a');
  panelGrad.addColorStop(0.5, '#4b5968');
  panelGrad.addColorStop(1, '#3b4754');
  ctx.fillStyle = panelGrad;
  ctx.fillRect(0, 0, s, s);

  // Horizontal steel ribs
  for (let y = 0; y < s; y += 64) {
    ctx.fillStyle = 'rgba(24, 31, 40, 0.45)';
    ctx.fillRect(0, y, s, 4);
    ctx.fillStyle = 'rgba(176, 198, 222, 0.22)';
    ctx.fillRect(0, y + 4, s, 2);
  }

  // Vertical panel joints
  for (let x = 0; x < s; x += 256) {
    ctx.fillStyle = 'rgba(22, 28, 36, 0.55)';
    ctx.fillRect(x, 0, 5, s);
    ctx.fillStyle = 'rgba(175, 196, 220, 0.2)';
    ctx.fillRect(x + 5, 0, 2, s);
  }

  // Subtle rivets
  for (let x = 18; x < s; x += 256) {
    for (let y = 20; y < s; y += 64) {
      for (const rx of [x, x + 220]) {
        ctx.fillStyle = 'rgba(15, 18, 22, 0.65)';
        ctx.beginPath();
        ctx.arc(rx, y, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(165, 182, 200, 0.28)';
        ctx.beginPath();
        ctx.arc(rx - 1, y - 1, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  addTileableSpeckle(ctx, rng, 1400, 'rgba(160, 178, 198, 0.08)', 'rgba(14, 18, 22, 0.16)', 1, 2.5);
}

function drawFloorTile(ctx: CanvasRenderingContext2D, rng: () => number): void {
  const s = TEX_SIZE;
  ctx.fillStyle = '#6c747e';
  ctx.fillRect(0, 0, s, s);

  const cells = 2;
  const cell = s / cells;
  for (let r = 0; r < cells; r++) {
    for (let c = 0; c < cells; c++) {
      const shade = (rng() - 0.5) * 12;
      ctx.fillStyle = `rgb(${Math.round(108 + shade)}, ${Math.round(115 + shade)}, ${Math.round(124 + shade)})`;
      ctx.fillRect(c * cell + 3, r * cell + 3, cell - 6, cell - 6);

      // Subtle bevel edge
      ctx.strokeStyle = 'rgba(215, 224, 232, 0.14)';
      ctx.lineWidth = 2;
      ctx.strokeRect(c * cell + 5, r * cell + 5, cell - 10, cell - 10);
    }
  }

  // Expansion joint grid lines
  ctx.fillStyle = '#474e56';
  for (let i = 0; i <= cells; i++) {
    ctx.fillRect(i * cell - 2, 0, 4, s);
    ctx.fillRect(0, i * cell - 2, s, 4);
  }

  // Subtle corner industrial diamond marks
  ctx.fillStyle = 'rgba(212, 176, 72, 0.28)';
  ctx.fillRect(10, 10, 18, 4);
  ctx.fillRect(10, 10, 4, 18);

  addTileableSpeckle(ctx, rng, 2000, 'rgba(210, 220, 230, 0.11)', 'rgba(42, 48, 54, 0.15)', 1, 2.8);
}

function drawAccentBanner(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  baseHex: string,
  darkHex: string,
  stripeHex: string,
  label: string,
): void {
  const s = TEX_SIZE;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, s, s);

  // Corrugated steel shading
  const ribs = 10;
  const ribW = s / ribs;
  for (let i = 0; i < ribs; i++) {
    const x = i * ribW;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(x + 4, 0, ribW * 0.42, s);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
    ctx.fillRect(x + ribW * 0.65, 0, ribW * 0.35, s);
  }

  // Top & bottom dark trim bars
  ctx.fillStyle = darkHex;
  ctx.fillRect(0, 0, s, 32);
  ctx.fillRect(0, s - 32, s, 32);

  // Crisp tactical stripe
  ctx.fillStyle = stripeHex;
  ctx.fillRect(0, s * 0.46, s, 36);
  ctx.fillStyle = darkHex;
  ctx.fillRect(0, s * 0.46 - 4, s, 4);
  ctx.fillRect(0, s * 0.46 + 36, s, 4);

  // Bold geometric stencil emblem
  ctx.save();
  ctx.fillStyle = 'rgba(248, 250, 252, 0.85)';
  ctx.font = 'bold 74px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, s * 0.5, s * 0.27);
  ctx.restore();

  addTileableSpeckle(ctx, rng, 1200, 'rgba(255, 255, 255, 0.09)', 'rgba(10, 12, 16, 0.16)', 1, 2.6);
}

function drawTerracotta(ctx: CanvasRenderingContext2D, rng: () => number): void {
  const s = TEX_SIZE;
  ctx.fillStyle = '#9a462c';
  ctx.fillRect(0, 0, s, s);

  // Overlapping Mediterranean curved clay barrel roof tiles
  const rows = 8;
  const cols = 8;
  const rowH = s / rows;
  const colW = s / cols;

  for (let r = 0; r < rows; r++) {
    const y = r * rowH;
    for (let c = 0; c < cols; c++) {
      const x = c * colW;
      const v = (rng() - 0.5) * 26;
      const red = Math.round(186 + v);
      const green = Math.round(92 + v * 0.55);
      const blue = Math.round(60 + v * 0.42);

      // Barrel ridge shading across each curved tile
      const grad = ctx.createLinearGradient(x, y, x + colW, y);
      grad.addColorStop(0.0, `rgb(${Math.max(40, red - 34)}, ${Math.max(20, green - 22)}, ${Math.max(15, blue - 16)})`);
      grad.addColorStop(0.35, `rgb(${Math.min(245, red + 22)}, ${Math.min(200, green + 14)}, ${Math.min(165, blue + 10)})`);
      grad.addColorStop(0.75, `rgb(${red}, ${green}, ${blue})`);
      grad.addColorStop(1.0, `rgb(${Math.max(40, red - 40)}, ${Math.max(20, green - 24)}, ${Math.max(15, blue - 18)})`);

      ctx.fillStyle = grad;
      ctx.fillRect(x + 1, y + 2, colW - 2, rowH - 5);

      // Sunlit upper lip & deep overlapping under-shadow
      ctx.fillStyle = 'rgba(252, 212, 180, 0.2)';
      ctx.fillRect(x + 2, y + 2, colW - 4, 4);
      ctx.fillStyle = 'rgba(52, 18, 10, 0.48)';
      ctx.fillRect(x, y + rowH - 6, colW, 6);
    }
  }

  addTileableSpeckle(ctx, rng, 1900, 'rgba(248, 206, 174, 0.15)', 'rgba(66, 26, 16, 0.2)', 1, 2.8);
}

function drawPlaster(ctx: CanvasRenderingContext2D, rng: () => number): void {
  const s = TEX_SIZE;
  // Warm Mediterranean cream-ochre stucco gradient
  const baseGrad = ctx.createLinearGradient(0, 0, 0, s);
  baseGrad.addColorStop(0.0, '#ead8bc');
  baseGrad.addColorStop(0.65, '#dfc8a6');
  baseGrad.addColorStop(1.0, '#cfb28b');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, s, s);

  // Soft mottled sun-baked trowel plaster patches
  for (let i = 0; i < 48; i++) {
    const px = rng() * s;
    const py = rng() * s;
    const rx = 26 + rng() * 68;
    const ry = 18 + rng() * 48;
    const warm = rng() > 0.5;
    ctx.fillStyle = warm ? 'rgba(255, 245, 224, 0.14)' : 'rgba(166, 128, 86, 0.11)';
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        ctx.beginPath();
        ctx.ellipse(px + ox * s, py + oy * s, rx, ry, rng() * Math.PI, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Subtle Mediterranean plaster trim band & delicate hairline weathering cracks
  ctx.fillStyle = 'rgba(154, 122, 86, 0.22)';
  ctx.fillRect(0, s - 56, s, 4);
  ctx.fillStyle = 'rgba(255, 248, 232, 0.24)';
  ctx.fillRect(0, s - 52, s, 3);

  ctx.strokeStyle = 'rgba(122, 94, 64, 0.22)';
  ctx.lineWidth = 1.5;
  for (let c = 0; c < 6; c++) {
    let cx = 40 + rng() * (s - 80);
    let cy = 40 + rng() * (s - 120);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    for (let step = 0; step < 5; step++) {
      cx += (rng() - 0.5) * 28;
      cy += 10 + rng() * 18;
      ctx.lineTo(cx, cy);
    }
    ctx.stroke();
  }

  addTileableSpeckle(ctx, rng, 2400, 'rgba(255, 248, 234, 0.16)', 'rgba(136, 106, 74, 0.15)', 1, 2.6);
}

function drawStoneArch(ctx: CanvasRenderingContext2D, rng: () => number): void {
  const s = TEX_SIZE;
  // Deep recessed mortar joints
  ctx.fillStyle = '#6f675b';
  ctx.fillRect(0, 0, s, s);

  const rows = 6;
  const cols = 3;
  const rowH = s / rows;
  const colW = s / cols;
  const mortar = 6;

  for (let r = 0; r < rows; r++) {
    const stagger = (r % 2) * (colW * 0.5);
    for (let c = -1; c <= cols; c++) {
      const bx = c * colW + stagger;
      const by = r * rowH;
      const tone = (rng() - 0.5) * 24;
      const red = Math.round(184 + tone);
      const green = Math.round(173 + tone * 0.92);
      const blue = Math.round(156 + tone * 0.84);

      ctx.fillStyle = `rgb(${red}, ${green}, ${blue})`;
      ctx.fillRect(bx + mortar * 0.5, by + mortar * 0.5, colW - mortar, rowH - mortar);

      // Chiseled dressed-stone bevel highlights & lower shadow
      ctx.fillStyle = 'rgba(250, 244, 232, 0.28)';
      ctx.fillRect(bx + mortar * 0.5, by + mortar * 0.5, colW - mortar, 5);
      ctx.fillRect(bx + mortar * 0.5, by + mortar * 0.5, 4, rowH - mortar);

      ctx.fillStyle = 'rgba(72, 65, 54, 0.32)';
      ctx.fillRect(bx + mortar * 0.5, by + rowH - mortar * 0.5 - 5, colW - mortar, 5);
      ctx.fillRect(bx + colW - mortar * 0.5 - 4, by + mortar * 0.5, 4, rowH - mortar);
    }
  }

  // Subtle limestone pitting & weathered patina
  addTileableSpeckle(ctx, rng, 2400, 'rgba(244, 238, 224, 0.16)', 'rgba(84, 78, 66, 0.2)', 1, 3.4);
  addTileableSpeckle(ctx, rng, 140, 'rgba(118, 126, 98, 0.16)', 'rgba(92, 86, 72, 0.18)', 3, 6);
}

function drawSiteFloor(ctx: CanvasRenderingContext2D, rng: () => number): void {
  const s = TEX_SIZE;
  ctx.fillStyle = '#7b828b';
  ctx.fillRect(0, 0, s, s);

  // Clean poured tactical concrete tiles with recessed expansion grid
  const cells = 2;
  const cell = s / cells;
  for (let r = 0; r < cells; r++) {
    for (let c = 0; c < cells; c++) {
      const shade = (rng() - 0.5) * 10;
      ctx.fillStyle = `rgb(${Math.round(124 + shade)}, ${Math.round(130 + shade)}, ${Math.round(139 + shade)})`;
      ctx.fillRect(c * cell + 4, r * cell + 4, cell - 8, cell - 8);
    }
  }

  // Crisp concrete expansion joints
  ctx.fillStyle = '#4e545e';
  for (let i = 0; i <= cells; i++) {
    ctx.fillRect(i * cell - 2.5, 0, 5, s);
    ctx.fillRect(0, i * cell - 2.5, s, 5);
  }

  // Subtle tactical bombsite corner accent ticks (warm amber/red industrial stencil)
  ctx.fillStyle = 'rgba(224, 152, 58, 0.42)';
  for (let r = 0; r < cells; r++) {
    for (let c = 0; c < cells; c++) {
      const x = c * cell + 14;
      const y = r * cell + 14;
      ctx.fillRect(x, y, 22, 4);
      ctx.fillRect(x, y, 4, 22);
    }
  }

  // Faint center tactical cross alignment mark
  ctx.fillStyle = 'rgba(232, 92, 68, 0.24)';
  ctx.fillRect(s * 0.5 - 24, s * 0.5 - 3, 48, 6);
  ctx.fillRect(s * 0.5 - 3, s * 0.5 - 24, 6, 48);

  addTileableSpeckle(ctx, rng, 2100, 'rgba(226, 232, 240, 0.13)', 'rgba(46, 52, 60, 0.16)', 1, 2.8);
}

function generateDiffuseCanvas(mat: BoxMaterial): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(TEX_SIZE);
  const rng = createRng(hashSeed(`mini-cs-tex-${mat}`));

  switch (mat) {
    case 'sand_ground':
      drawSandGround(ctx, rng);
      break;
    case 'sandstone':
      drawSandstone(ctx, rng);
      break;
    case 'crate_wood':
      drawCrateWood(ctx, rng);
      break;
    case 'crate_metal':
      drawCrateMetal(ctx, rng);
      break;
    case 'concrete':
      drawConcrete(ctx, rng);
      break;
    case 'brick':
      drawBrick(ctx, rng);
      break;
    case 'wall_dark':
      drawWallDark(ctx, rng);
      break;
    case 'floor_tile':
      drawFloorTile(ctx, rng);
      break;
    case 'accent_ct':
      drawAccentBanner(ctx, rng, '#234a78', '#152c49', '#5aa2e6', 'CT');
      break;
    case 'accent_t':
      drawAccentBanner(ctx, rng, '#b85f24', '#6d3510', '#f0a64b', 'T');
      break;
    case 'terracotta':
      drawTerracotta(ctx, rng);
      break;
    case 'plaster':
      drawPlaster(ctx, rng);
      break;
    case 'stone_arch':
      drawStoneArch(ctx, rng);
      break;
    case 'site_floor':
      drawSiteFloor(ctx, rng);
      break;
  }

  return canvas;
}

function configureTexture(tex: THREE.CanvasTexture, anisotropy: number, isColor: boolean): THREE.CanvasTexture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.max(1, Math.min(8, anisotropy));
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function getMaterialSpec(material: BoxMaterial): MaterialSpec {
  return MATERIAL_SPECS[material];
}

export function getProceduralMaterial(
  material: BoxMaterial,
  anisotropy = 4,
): THREE.MeshStandardMaterial {
  const cached = materialCache.get(material);
  if (cached) {
    if (cached.diffuse.anisotropy < anisotropy) {
      const clamped = Math.max(1, Math.min(8, anisotropy));
      cached.diffuse.anisotropy = clamped;
      cached.bump.anisotropy = clamped;
    }
    return cached.material;
  }

  const spec = MATERIAL_SPECS[material];
  const diffuseCanvas = generateDiffuseCanvas(material);
  const bumpCanvas = createBumpCanvasFromDiffuse(diffuseCanvas, 1.45);

  const diffuse = configureTexture(new THREE.CanvasTexture(diffuseCanvas), anisotropy, true);
  const bump = configureTexture(new THREE.CanvasTexture(bumpCanvas), anisotropy, false);

  const stdMat = new THREE.MeshStandardMaterial({
    map: diffuse,
    bumpMap: bump,
    bumpScale: spec.bumpScale,
    roughness: spec.roughness,
    metalness: spec.metalness,
  });

  materialCache.set(material, { diffuse, bump, material: stdMat });
  return stdMat;
}

/**
 * Scales BoxGeometry face UVs by world dimensions so large walls/floors never stretch textures.
 * BoxGeometry face order: +X (Z,Y), -X (Z,Y), +Y (X,Z), -Y (X,Z), +Z (X,Y), -Z (X,Y).
 */
export function applyWorldBoxUVs(
  geometry: THREE.BoxGeometry,
  width: number,
  height: number,
  depth: number,
  material: BoxMaterial,
): void {
  const uv = geometry.attributes.uv as THREE.BufferAttribute;
  const spec = MATERIAL_SPECS[material];
  const tile = spec.tileSize;

  const scaleRepeat = (dim: number): number => {
    const raw = dim / tile;
    if (spec.snapSmallFaces && dim <= 2.75) {
      return Math.max(1, Math.round(raw));
    }
    return Math.max(0.25, raw);
  };

  const faceSizes: Array<[number, number]> = [
    [scaleRepeat(depth), scaleRepeat(height)], // +X
    [scaleRepeat(depth), scaleRepeat(height)], // -X
    [scaleRepeat(width), scaleRepeat(depth)],  // +Y
    [scaleRepeat(width), scaleRepeat(depth)],  // -Y
    [scaleRepeat(width), scaleRepeat(height)], // +Z
    [scaleRepeat(width), scaleRepeat(height)], // -Z
  ];

  for (let face = 0; face < 6; face++) {
    const [uScale, vScale] = faceSizes[face];
    const baseVertex = face * 4;
    for (let v = 0; v < 4; v++) {
      const idx = baseVertex + v;
      uv.setXY(idx, uv.getX(idx) * uScale, uv.getY(idx) * vScale);
    }
  }
  uv.needsUpdate = true;
}

export function disposeTextureCache(): void {
  for (const entry of materialCache.values()) {
    entry.diffuse.dispose();
    entry.bump.dispose();
    entry.material.dispose();
  }
  materialCache.clear();
}
