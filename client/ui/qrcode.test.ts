import { describe, expect, it } from 'vitest';
import { computeFormatBitsLevelM, generateQrMatrix, renderQrToCanvas } from './qrcode';

function assertFinderPattern(matrix: boolean[][], topRow: number, leftCol: number): void {
  const size = matrix.length;
  for (let dr = -1; dr <= 7; dr++) {
    const r = topRow + dr;
    if (r < 0 || r >= size) continue;
    for (let dc = -1; dc <= 7; dc++) {
      const c = leftCol + dc;
      if (c < 0 || c >= size) continue;
      if (dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6) {
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        const expected = dist === 3 || dist <= 1;
        expect(matrix[r][c], `finder(${topRow},${leftCol}) at (${r},${c})`).toBe(expected);
      } else {
        expect(matrix[r][c], `separator(${topRow},${leftCol}) at (${r},${c})`).toBe(false);
      }
    }
  }
}

function assertTimingPatterns(matrix: boolean[][]): void {
  const size = matrix.length;
  for (let i = 8; i <= size - 9; i++) {
    const expected = i % 2 === 0;
    expect(matrix[6][i], `row timing at col ${i}`).toBe(expected);
    expect(matrix[i][6], `col timing at row ${i}`).toBe(expected);
  }
}

function readFormatCopies(matrix: boolean[][]): { copy1: number; copy2: number } {
  const size = matrix.length;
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
  let copy1 = 0;
  for (let i = 0; i < 15; i++) {
    const [r, c] = tlCoords[i];
    copy1 = (copy1 << 1) | (matrix[r][c] ? 1 : 0);
  }
  let copy2 = 0;
  for (let i = 0; i < 7; i++) {
    copy2 = (copy2 << 1) | (matrix[size - 1 - i][8] ? 1 : 0);
  }
  for (let i = 0; i < 8; i++) {
    copy2 = (copy2 << 1) | (matrix[8][size - 8 + i] ? 1 : 0);
  }
  return { copy1, copy2 };
}

function verifyFormatBchLevelM(formatBits: number): void {
  const unmasked = formatBits ^ 0x5412;
  // Top 2 bits must be Level M = 00
  expect((unmasked >>> 13) & 0b11).toBe(0b00);
  // BCH(15,5) remainder modulo 0x537 must be 0
  let rem = unmasked;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) {
      rem ^= 0x537 << (i - 10);
    }
  }
  expect(rem).toBe(0);
}

describe('QR Code Generator (ISO/IEC 18004 Byte-mode, Version 1–6, ECC M)', () => {
  it('computes exact ISO/IEC 18004 Table C.1 Format Info bitstrings for Level M', () => {
    expect(computeFormatBitsLevelM(0)).toBe(0x5412);
    expect(computeFormatBitsLevelM(1)).toBe(0x5125);
    expect(computeFormatBitsLevelM(2)).toBe(0x5e7c);
    expect(computeFormatBitsLevelM(3)).toBe(0x5b4b);
  });

  it('generates valid QR matrices with exact finder, timing, dark module & format patterns for LAN URLs', () => {
    const cases = [
      { text: 'http://1.2.3:8', expectedVersion: 1 }, // 14 bytes -> V1 (21x21)
      { text: 'http://192.168.34.16:3000', expectedVersion: 2 }, // 25 bytes -> V2 (25x25)
      { text: 'http://10.0.0.5:8080/?touch=1', expectedVersion: 3 }, // 29 bytes -> V3 (29x29)
      { text: 'http://192.168.100.254:3000/?room=dust2_tdm&mode=defuse', expectedVersion: 4 }, // 55 bytes -> V4 (33x33)
      { text: 'http://192.168.100.254:3000/?room=mini_inferno_lan_match&touch=1&preset=all', expectedVersion: 5 }, // 75 bytes -> V5 (37x37)
      {
        text: 'http://192.168.100.254:3000/?room=mini_awp_arena_custom_lan_lobby_server_invite&touch=1&preset=awp_only',
        expectedVersion: 6, // 103 bytes -> V6 (41x41)
      },
    ];

    for (const tc of cases) {
      const matrix = generateQrMatrix(tc.text);
      const expectedSize = 21 + 4 * (tc.expectedVersion - 1);
      expect(matrix.length).toBe(expectedSize);
      for (const row of matrix) {
        expect(row.length).toBe(expectedSize);
      }

      // 3 Finder patterns + separators
      assertFinderPattern(matrix, 0, 0);
      assertFinderPattern(matrix, 0, expectedSize - 7);
      assertFinderPattern(matrix, expectedSize - 7, 0);

      // Timing patterns
      assertTimingPatterns(matrix);

      // Always-dark module
      expect(matrix[expectedSize - 8][8]).toBe(true);

      // Alignment pattern for V2..V6 centered at (size-7, size-7)
      if (tc.expectedVersion >= 2) {
        const ac = expectedSize - 7;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            expect(matrix[ac + dr][ac + dc]).toBe(dist === 2 || dist === 0);
          }
        }
      }

      // Both Format Info copies must match and pass BCH(15,5) Level M check
      const { copy1, copy2 } = readFormatCopies(matrix);
      expect(copy1).toBe(copy2);
      verifyFormatBchLevelM(copy1);
    }
  });

  it('produces deterministic output for identical URLs and distinct matrices for different URLs', () => {
    const urlA = 'http://192.168.34.16:3000';
    const urlB = 'http://192.168.34.17:3000';

    const mA1 = generateQrMatrix(urlA);
    const mA2 = generateQrMatrix(urlA);
    const mB = generateQrMatrix(urlB);

    expect(mA1).toEqual(mA2);
    expect(mA1.length).toBe(mB.length);

    let diffs = 0;
    for (let r = 0; r < mA1.length; r++) {
      for (let c = 0; c < mA1.length; c++) {
        if (mA1[r][c] !== mB[r][c]) diffs++;
      }
    }
    expect(diffs).toBeGreaterThan(20);
  });

  it('rejects empty or over-capacity input cleanly', () => {
    expect(() => generateQrMatrix('')).toThrow();
    expect(() => generateQrMatrix('a'.repeat(107))).toThrow();
  });

  it('renders crisp modules onto a 2D canvas and returns false for invalid inputs', () => {
    const rects: Array<{ fill: string; x: number; y: number; w: number; h: number }> = [];
    let currentFill = '';
    const mockCtx = {
      imageSmoothingEnabled: true,
      get fillStyle() {
        return currentFill;
      },
      set fillStyle(val: string) {
        currentFill = val;
      },
      fillRect(x: number, y: number, w: number, h: number) {
        rects.push({ fill: currentFill, x, y, w, h });
      },
    };
    const mockCanvas = {
      width: 0,
      height: 0,
      getContext: (kind: string) => (kind === '2d' ? mockCtx : null),
    } as unknown as HTMLCanvasElement;

    const ok = renderQrToCanvas(mockCanvas, 'http://192.168.34.16:3000', {
      size: 165,
      margin: 4,
      darkColor: '#111111',
      lightColor: '#ffffff',
    });

    expect(ok).toBe(true);
    expect(mockCanvas.width).toBe(165);
    expect(mockCanvas.height).toBe(165);
    expect(mockCtx.imageSmoothingEnabled).toBe(false);
    // First rect fills full light background
    expect(rects[0]).toEqual({ fill: '#ffffff', x: 0, y: 0, w: 165, h: 165 });
    // Subsequent rects draw dark modules
    const darkRects = rects.slice(1);
    expect(darkRects.length).toBeGreaterThan(150);
    expect(darkRects.every((r) => r.fill === '#111111' && r.w === r.h && r.w >= 1)).toBe(true);

    // Invalid inputs return false instead of throwing
    expect(renderQrToCanvas(mockCanvas, '')).toBe(false);
    expect(renderQrToCanvas(mockCanvas, 'x'.repeat(120))).toBe(false);
  });
});
