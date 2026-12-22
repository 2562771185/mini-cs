/**
 * Offline ISO/IEC 18004 Byte-mode QR Code Generator (Version 1–6, ECC Level M).
 * Zero external dependencies, zero network calls — designed for LAN URLs <= 106 UTF-8 bytes.
 */

interface QrVersionSpec {
  version: number;
  size: number;
  totalCodewords: number;
  dataCodewords: number;
  ecPerBlock: number;
  numBlocks: number;
  dataPerBlock: number;
  maxBytes: number;
  alignmentCenters: readonly number[];
}

// Official ISO/IEC 18004 Table 9 parameters for Versions 1–6 at ECC Level M
const VERSION_SPECS_M: readonly QrVersionSpec[] = [
  {
    version: 1,
    size: 21,
    totalCodewords: 26,
    dataCodewords: 16,
    ecPerBlock: 10,
    numBlocks: 1,
    dataPerBlock: 16,
    maxBytes: 14,
    alignmentCenters: [],
  },
  {
    version: 2,
    size: 25,
    totalCodewords: 44,
    dataCodewords: 28,
    ecPerBlock: 16,
    numBlocks: 1,
    dataPerBlock: 28,
    maxBytes: 26,
    alignmentCenters: [6, 18],
  },
  {
    version: 3,
    size: 29,
    totalCodewords: 70,
    dataCodewords: 44,
    ecPerBlock: 26,
    numBlocks: 1,
    dataPerBlock: 44,
    maxBytes: 42,
    alignmentCenters: [6, 22],
  },
  {
    version: 4,
    size: 33,
    totalCodewords: 100,
    dataCodewords: 64,
    ecPerBlock: 18,
    numBlocks: 2,
    dataPerBlock: 32,
    maxBytes: 62,
    alignmentCenters: [6, 26],
  },
  {
    version: 5,
    size: 37,
    totalCodewords: 134,
    dataCodewords: 86,
    ecPerBlock: 24,
    numBlocks: 2,
    dataPerBlock: 43,
    maxBytes: 84,
    alignmentCenters: [6, 30],
  },
  {
    version: 6,
    size: 41,
    totalCodewords: 172,
    dataCodewords: 108,
    ecPerBlock: 16,
    numBlocks: 4,
    dataPerBlock: 27,
    maxBytes: 106,
    alignmentCenters: [6, 34],
  },
];

// GF(256) exp/log tables with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildRsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function computeRsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = buildRsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecCount - 1; j++) {
      rem[j] = rem[j + 1];
    }
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function encodeDataCodewords(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const totalDataBits = spec.dataCodewords * 8;
  const bits: number[] = [];

  const pushBits = (value: number, bitCount: number): void => {
    for (let i = bitCount - 1; i >= 0; i--) {
      bits.push((value >>> i) & 1);
    }
  };

  // Mode indicator: Byte mode = 0100
  pushBits(0b0100, 4);
  // Character count indicator (8 bits for Versions 1–9 in Byte mode)
  pushBits(bytes.length, 8);
  // Payload bytes
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i], 8);
  }
  // Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, totalDataBits - bits.length);
  for (let i = 0; i < terminatorLen; i++) {
    bits.push(0);
  }
  // Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const out = new Uint8Array(spec.dataCodewords);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b++) {
      val = (val << 1) | bits[i + b];
    }
    out[byteIdx++] = val;
  }

  // Alternating pad codewords 0xEC, 0x11
  let padToggle = 0;
  while (byteIdx < spec.dataCodewords) {
    out[byteIdx++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }
  return out;
}

function buildFinalCodewords(data: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];

  for (let b = 0; b < spec.numBlocks; b++) {
    const start = b * spec.dataPerBlock;
    const block = data.subarray(start, start + spec.dataPerBlock);
    dataBlocks.push(block);
    ecBlocks.push(computeRsRemainder(block, spec.ecPerBlock));
  }

  const result = new Uint8Array(spec.totalCodewords);
  let outIdx = 0;
  for (let i = 0; i < spec.dataPerBlock; i++) {
    for (let b = 0; b < spec.numBlocks; b++) {
      result[outIdx++] = dataBlocks[b][i];
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.numBlocks; b++) {
      result[outIdx++] = ecBlocks[b][i];
    }
  }
  return result;
}

function createBoolGrid(size: number): boolean[][] {
  return Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
}

function cloneBoolGrid(grid: boolean[][]): boolean[][] {
  return grid.map((row) => row.slice());
}

function drawFinderPattern(
  modules: boolean[][],
  isFunction: boolean[][],
  topRow: number,
  leftCol: number,
): void {
  const size = modules.length;
  // Reserve 7x7 finder + 1-module white separator around it
  for (let dr = -1; dr <= 7; dr++) {
    const r = topRow + dr;
    if (r < 0 || r >= size) continue;
    for (let dc = -1; dc <= 7; dc++) {
      const c = leftCol + dc;
      if (c < 0 || c >= size) continue;
      isFunction[r][c] = true;
      if (dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6) {
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        modules[r][c] = dist === 3 || dist <= 1;
      } else {
        modules[r][c] = false;
      }
    }
  }
}

function drawAlignmentPattern(
  modules: boolean[][],
  isFunction: boolean[][],
  centerRow: number,
  centerCol: number,
): void {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const r = centerRow + dr;
      const c = centerCol + dc;
      isFunction[r][c] = true;
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      modules[r][c] = dist === 2 || dist === 0;
    }
  }
}

function placeFunctionPatterns(
  modules: boolean[][],
  isFunction: boolean[][],
  spec: QrVersionSpec,
): void {
  const size = spec.size;

  // 3 Finder patterns
  drawFinderPattern(modules, isFunction, 0, 0);
  drawFinderPattern(modules, isFunction, 0, size - 7);
  drawFinderPattern(modules, isFunction, size - 7, 0);

  // Alignment patterns (Versions 2–6)
  for (const r of spec.alignmentCenters) {
    for (const c of spec.alignmentCenters) {
      const overlapsTL = r === 6 && c === 6;
      const overlapsTR = r === 6 && c === size - 7;
      const overlapsBL = r === size - 7 && c === 6;
      if (overlapsTL || overlapsTR || overlapsBL) continue;
      drawAlignmentPattern(modules, isFunction, r, c);
    }
  }

  // Timing patterns
  for (let i = 8; i <= size - 9; i++) {
    const dark = i % 2 === 0;
    if (!isFunction[6][i]) {
      isFunction[6][i] = true;
      modules[6][i] = dark;
    }
    if (!isFunction[i][6]) {
      isFunction[i][6] = true;
      modules[i][6] = dark;
    }
  }

  // Always-dark module at (4 * version + 9, 8) = (size - 8, 8)
  isFunction[size - 8][8] = true;
  modules[size - 8][8] = true;

  // Reserve Format Information modules (populated per mask)
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      isFunction[8][i] = true;
      isFunction[i][8] = true;
    }
  }
  for (let i = size - 8; i < size; i++) {
    isFunction[8][i] = true;
  }
  for (let i = size - 7; i < size; i++) {
    isFunction[i][8] = true;
  }
}

function placeCodewords(
  modules: boolean[][],
  isFunction: boolean[][],
  codewords: Uint8Array,
): void {
  const size = modules.length;
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5; // Skip vertical timing column 6
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let offset = 0; offset < 2; offset++) {
        const col = rightCol - offset;
        if (isFunction[row][col]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          const byteVal = codewords[bitIdx >>> 3];
          dark = ((byteVal >>> (7 - (bitIdx & 7))) & 1) === 1;
        }
        modules[row][col] = dark;
        bitIdx++;
      }
    }
    upward = !upward;
  }
}

function maskCondition(maskId: number, r: number, c: number): boolean {
  switch (maskId) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
}

/** Compute 15-bit ISO/IEC 18004 Format Information for ECC Level M (0b00) and maskId (0..7). */
export function computeFormatBitsLevelM(maskId: number): number {
  const data = (0b00 << 3) | (maskId & 0b111);
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) {
      rem ^= 0x537 << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function writeFormatBits(modules: boolean[][], formatBits: number): void {
  const size = modules.length;
  const bit = (index: number): boolean => ((formatBits >>> index) & 1) === 1;

  // Copy 1 (around top-left finder, MSB bit 14 -> LSB bit 0)
  const tlCoords: ReadonlyArray<readonly [number, number]> = [
    [8, 0],
    [8, 1],
    [8, 2],
    [8, 3],
    [8, 4],
    [8, 5],
    [8, 7],
    [8, 8],
    [7, 8],
    [5, 8],
    [4, 8],
    [3, 8],
    [2, 8],
    [1, 8],
    [0, 8],
  ];
  for (let i = 0; i < 15; i++) {
    const [r, c] = tlCoords[i];
    modules[r][c] = bit(14 - i);
  }

  // Copy 2 (bottom-left col 8 & top-right row 8, MSB bit 14 -> LSB bit 0)
  for (let i = 0; i < 7; i++) {
    modules[size - 1 - i][8] = bit(14 - i);
  }
  for (let i = 0; i < 8; i++) {
    modules[8][size - 8 + i] = bit(7 - i);
  }
}

function evaluatePenalty(modules: boolean[][]): number {
  const size = modules.length;
  let penalty = 0;

  // Rule 1: Runs of >= 5 same-color modules in rows and columns
  for (let r = 0; r < size; r++) {
    let runColor = modules[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      if (modules[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  for (let c = 0; c < size; c++) {
    let runColor = modules[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      if (modules[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 same-color blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r][c];
      if (
        v === modules[r][c + 1] &&
        v === modules[r + 1][c] &&
        v === modules[r + 1][c + 1]
      ) {
        penalty += 3;
      }
    }
  }

  // Rule 3: Finder-like 1:1:3:1:1 ratio preceded or followed by 4 light modules
  const isPatternA = (line: boolean[], i: number): boolean =>
    line[i] &&
    !line[i + 1] &&
    line[i + 2] &&
    line[i + 3] &&
    line[i + 4] &&
    !line[i + 5] &&
    line[i + 6] &&
    !line[i + 7] &&
    !line[i + 8] &&
    !line[i + 9] &&
    !line[i + 10];
  const isPatternB = (line: boolean[], i: number): boolean =>
    !line[i] &&
    !line[i + 1] &&
    !line[i + 2] &&
    !line[i + 3] &&
    line[i + 4] &&
    !line[i + 5] &&
    line[i + 6] &&
    line[i + 7] &&
    line[i + 8] &&
    !line[i + 9] &&
    line[i + 10];

  for (let r = 0; r < size; r++) {
    const row = modules[r];
    for (let c = 0; c <= size - 11; c++) {
      if (isPatternA(row, c) || isPatternB(row, c)) penalty += 40;
    }
  }
  const colBuf = new Array<boolean>(size);
  for (let c = 0; c < size; c++) {
    for (let r = 0; r < size; r++) colBuf[r] = modules[r][c];
    for (let r = 0; r <= size - 11; r++) {
      if (isPatternA(colBuf, r) || isPatternB(colBuf, r)) penalty += 40;
    }
  }

  // Rule 4: Balance of dark vs light modules
  let darkCount = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) darkCount++;
    }
  }
  const total = size * size;
  const pct = (darkCount * 100) / total;
  const k = Math.floor(Math.abs(pct - 50) / 5);
  penalty += k * 10;

  return penalty;
}

/**
 * Generates an ISO/IEC 18004 Byte-mode QR Code matrix (ECC Level M, Versions 1–6).
 * Returns a square `boolean[][]` where `true` = dark module, `false` = light module.
 */
export function generateQrMatrix(text: string): boolean[][] {
  if (!text) {
    throw new Error('QR code input text must be non-empty');
  }
  const bytes = new TextEncoder().encode(text);
  const spec = VERSION_SPECS_M.find((s) => bytes.length <= s.maxBytes);
  if (!spec) {
    throw new Error(
      `QR code input exceeds Version 6 Level M capacity (${bytes.length} > 106 bytes)`,
    );
  }

  const dataCodewords = encodeDataCodewords(bytes, spec);
  const finalCodewords = buildFinalCodewords(dataCodewords, spec);

  const baseModules = createBoolGrid(spec.size);
  const isFunction = createBoolGrid(spec.size);

  placeFunctionPatterns(baseModules, isFunction, spec);
  placeCodewords(baseModules, isFunction, finalCodewords);

  let bestMatrix: boolean[][] | null = null;
  let bestPenalty = Infinity;

  for (let maskId = 0; maskId < 8; maskId++) {
    const candidate = cloneBoolGrid(baseModules);
    for (let r = 0; r < spec.size; r++) {
      for (let c = 0; c < spec.size; c++) {
        if (!isFunction[r][c] && maskCondition(maskId, r, c)) {
          candidate[r][c] = !candidate[r][c];
        }
      }
    }
    writeFormatBits(candidate, computeFormatBitsLevelM(maskId));
    const penalty = evaluatePenalty(candidate);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMatrix = candidate;
    }
  }

  return bestMatrix!;
}

export interface QrRenderOptions {
  /** Target square canvas pixel size (default 168). */
  size?: number;
  /** Quiet zone width in modules on each side (default 4 per ISO/IEC 18004). */
  margin?: number;
  /** Dark module fill color (default '#0e131a'). */
  darkColor?: string;
  /** Quiet zone / light module fill color (default '#ffffff'). */
  lightColor?: string;
}

/**
 * Renders a crisp pixel-aligned QR Code for `text` onto `canvas`.
 * Returns `true` on success, `false` if encoding fails or canvas 2D context is unavailable.
 */
export function renderQrToCanvas(
  canvas: HTMLCanvasElement,
  text: string,
  options: QrRenderOptions = {},
): boolean {
  let matrix: boolean[][];
  try {
    matrix = generateQrMatrix(text);
  } catch {
    return false;
  }

  const size = Math.max(64, Math.round(options.size ?? 168));
  const margin = Math.max(0, Math.round(options.margin ?? 4));
  const darkColor = options.darkColor ?? '#0e131a';
  const lightColor = options.lightColor ?? '#ffffff';

  const moduleCount = matrix.length;
  const totalModules = moduleCount + margin * 2;
  const cellSize = Math.max(1, Math.floor(size / totalModules));
  const renderedSize = cellSize * totalModules;
  const offset = Math.floor((size - renderedSize) / 2);

  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = lightColor;
  ctx.fillRect(0, 0, size, size);

  ctx.fillStyle = darkColor;
  for (let r = 0; r < moduleCount; r++) {
    const row = matrix[r];
    for (let c = 0; c < moduleCount; c++) {
      if (row[c]) {
        ctx.fillRect(
          offset + (c + margin) * cellSize,
          offset + (r + margin) * cellSize,
          cellSize,
          cellSize,
        );
      }
    }
  }
  return true;
}
