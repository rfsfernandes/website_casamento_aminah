/**
 * QR codes for the "Partilhar" page: an encoder (byte mode, versions 1–40, ECC levels L/M/Q/H, automatic
 * mask) and a canvas renderer with styles and colours. Runs in the browser, so links never leave the page;
 * also loads in Node for tests (apps/rsvp/test/qr.test.ts decodes what it makes).
 *
 * The encoder follows ISO/IEC 18004 the same way Project Nayuki's reference "QR Code generator" does
 * (MIT licence, https://www.nayuki.io/page/qr-code-generator-library).
 *
 *   rsvpQr.encode(text, "M")  → { size, version, ecl, modules: boolean[][] }   (modules[y][x], true = dark)
 *   rsvpQr.draw(ctx, qr, { px, dots, corners, color, cornerColor, background })
 */
(function (root) {
  "use strict";

  // ---- Encoder -----------------------------------------------------------------------------------------

  /** Order L, M, Q, H: [index in the tables, format bits]. */
  const ECL = { L: [0, 1], M: [1, 0], Q: [2, 3], H: [3, 2] };
  const ECC_PER_BLOCK = [
    [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
    [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  ];
  const BLOCKS = [
    [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
    [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
    [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
    [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
  ];

  const bit = (x, i) => ((x >>> i) & 1) !== 0;

  function rawModules(ver) {
    let n = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      const align = Math.floor(ver / 7) + 2;
      n -= (25 * align - 10) * align - 55;
      if (ver >= 7) n -= 36;
    }
    return n;
  }
  const dataCodewords = (ver, e) => Math.floor(rawModules(ver) / 8) - ECC_PER_BLOCK[e][ver] * BLOCKS[e][ver];
  const countBits = (ver) => (ver <= 9 ? 8 : 16); // byte mode

  // Reed–Solomon over GF(2^8) with the polynomial 0x11D.
  function gfMul(x, y) {
    let z = 0;
    for (let i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }
  function rsDivisor(degree) {
    const r = new Array(degree).fill(0);
    r[degree - 1] = 1;
    let rootVal = 1;
    for (let i = 0; i < degree; i++) {
      for (let j = 0; j < r.length; j++) {
        r[j] = gfMul(r[j], rootVal);
        if (j + 1 < r.length) r[j] ^= r[j + 1];
      }
      rootVal = gfMul(rootVal, 0x02);
    }
    return r;
  }
  function rsRemainder(data, divisor) {
    const r = divisor.map(() => 0);
    for (const b of data) {
      const factor = b ^ r.shift();
      r.push(0);
      divisor.forEach((coef, i) => { r[i] ^= gfMul(coef, factor); });
    }
    return r;
  }

  /**
   * @param {string} text
   * @param {"L"|"M"|"Q"|"H"} [minEcl] the lowest error correction to use; raised when it fits in the same size.
   */
  function encode(text, minEcl) {
    const bytes = Array.from(new TextEncoder().encode(String(text)));
    let eclName = minEcl && ECL[minEcl] ? minEcl : "M";
    let ver = 1;
    for (; ; ver++) {
      if (ver > 40) throw new RangeError("Texto demasiado longo para um código QR.");
      if (4 + countBits(ver) + bytes.length * 8 <= dataCodewords(ver, ECL[eclName][0]) * 8) break;
    }
    for (const name of ["M", "Q", "H"]) {
      if (ECL[name][0] > ECL[eclName][0] && 4 + countBits(ver) + bytes.length * 8 <= dataCodewords(ver, ECL[name][0]) * 8) eclName = name;
    }
    const [e, formatBits] = ECL[eclName];

    // Data bits: mode, length, bytes, terminator, padding.
    const bits = [];
    const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    put(0x4, 4);
    put(bytes.length, countBits(ver));
    bytes.forEach((b) => put(b, 8));
    const capacity = dataCodewords(ver, e) * 8;
    put(0, Math.min(4, capacity - bits.length));
    put(0, (8 - (bits.length % 8)) % 8);
    for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) put(pad, 8);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));

    // Split into blocks, add error correction, interleave.
    const numBlocks = BLOCKS[e][ver], eccLen = ECC_PER_BLOCK[e][ver];
    const raw = Math.floor(rawModules(ver) / 8);
    const numShort = numBlocks - (raw % numBlocks);
    const shortLen = Math.floor(raw / numBlocks);
    const div = rsDivisor(eccLen);
    const blocks = [];
    for (let i = 0, k = 0; i < numBlocks; i++) {
      const dat = data.slice(k, k + shortLen - eccLen + (i < numShort ? 0 : 1));
      k += dat.length;
      const ecc = rsRemainder(dat, div);
      if (i < numShort) dat.push(0);
      blocks.push(dat.concat(ecc));
    }
    const codewords = [];
    for (let i = 0; i < blocks[0].length; i++) {
      blocks.forEach((b, j) => { if (i !== shortLen - eccLen || j >= numShort) codewords.push(b[i]); });
    }

    // The grid.
    const size = ver * 4 + 17;
    const modules = Array.from({ length: size }, () => new Array(size).fill(false));
    const isFn = Array.from({ length: size }, () => new Array(size).fill(false));
    const setFn = (x, y, dark) => { modules[y][x] = dark; isFn[y][x] = true; };

    for (let i = 0; i < size; i++) { setFn(6, i, i % 2 === 0); setFn(i, 6, i % 2 === 0); }
    const finder = (cx, cy) => {
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy)), x = cx + dx, y = cy + dy;
        if (x >= 0 && x < size && y >= 0 && y < size) setFn(x, y, d !== 2 && d !== 4);
      }
    };
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
    const align = [];
    if (ver > 1) {
      const n = Math.floor(ver / 7) + 2;
      const step = Math.floor((ver * 8 + n * 3 + 5) / (n * 4 - 4)) * 2;
      align.push(6);
      for (let pos = size - 7; align.length < n; pos -= step) align.splice(1, 0, pos);
    }
    align.forEach((ay, i) => align.forEach((ax, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) setFn(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }));

    const drawFormat = (mask) => {
      const d = (formatBits << 3) | mask;
      let rem = d;
      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const b = ((d << 10) | rem) ^ 0x5412;
      for (let i = 0; i <= 5; i++) setFn(8, i, bit(b, i));
      setFn(8, 7, bit(b, 6)); setFn(8, 8, bit(b, 7)); setFn(7, 8, bit(b, 8));
      for (let i = 9; i < 15; i++) setFn(14 - i, 8, bit(b, i));
      for (let i = 0; i < 8; i++) setFn(size - 1 - i, 8, bit(b, i));
      for (let i = 8; i < 15; i++) setFn(8, size - 15 + i, bit(b, i));
      setFn(8, size - 8, true);
    };
    drawFormat(0);
    if (ver >= 7) {
      let rem = ver;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const b = (ver << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const a = size - 11 + (i % 3), c = Math.floor(i / 3);
        setFn(a, c, bit(b, i)); setFn(c, a, bit(b, i));
      }
    }

    // Codewords in the zigzag order.
    let k = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
        const x = right - j, up = ((right + 1) & 2) === 0, y = up ? size - 1 - v : v;
        if (!isFn[y][x] && k < codewords.length * 8) { modules[y][x] = bit(codewords[k >>> 3], 7 - (k & 7)); k++; }
      }
    }

    // Masks: try all eight, keep the one with the lowest penalty.
    const maskFns = [
      (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
      (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
      (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
    ];
    const applyMask = (m) => {
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!isFn[y][x] && maskFns[m](x, y)) modules[y][x] = !modules[y][x];
    };
    const penalty = () => {
      let score = 0;
      const addHistory = (len, h) => { if (h[0] === 0) len += size; h.pop(); h.unshift(len); };
      const countPatterns = (h) => {
        const n = h[1], core = n > 0 && h[2] === n && h[3] === n * 3 && h[4] === n && h[5] === n;
        return (core && h[0] >= n * 4 && h[6] >= n ? 1 : 0) + (core && h[6] >= n * 4 && h[0] >= n ? 1 : 0);
      };
      const line = (get) => {
        let color = false, run = 0;
        const h = [0, 0, 0, 0, 0, 0, 0];
        for (let i = 0; i < size; i++) {
          if (get(i) === color) { run++; if (run === 5) score += 3; else if (run > 5) score++; }
          else { addHistory(run, h); if (!color) score += countPatterns(h) * 40; color = get(i); run = 1; }
        }
        if (color) { addHistory(run, h); run = 0; }
        addHistory(run + size, h);
        score += countPatterns(h) * 40;
      };
      for (let y = 0; y < size; y++) line((x) => modules[y][x]);
      for (let x = 0; x < size; x++) line((y) => modules[y][x]);
      let dark = 0;
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        if (modules[y][x]) dark++;
        if (x < size - 1 && y < size - 1) {
          const c = modules[y][x];
          if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) score += 3;
        }
      }
      const total = size * size;
      score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
      return score;
    };
    let best = 0, bestScore = Infinity;
    for (let m = 0; m < 8; m++) {
      applyMask(m); drawFormat(m);
      const s = penalty();
      if (s < bestScore) { best = m; bestScore = s; }
      applyMask(m);
    }
    applyMask(best); drawFormat(best);
    return { size, version: ver, ecl: eclName, modules };
  }

  // ---- Renderer ----------------------------------------------------------------------------------------

  const DOTS = ["square", "soft", "dots", "bars"];
  const CORNERS = ["square", "rounded", "circle", "leaf"];
  /** Quiet zone around the code, in modules (the standard asks for 4). */
  const MARGIN = 4;

  /** Inside one of the three 7×7 corner squares ("finder patterns")? They're drawn separately. */
  const inFinder = (x, y, n) => (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);

  /** A rectangle with its own radius per corner: [top-left, top-right, bottom-right, bottom-left]. */
  function rrect(p, x, y, w, h, r) {
    const [tl, tr, br, bl] = r;
    p.moveTo(x + tl, y);
    p.lineTo(x + w - tr, y);
    if (tr) p.arcTo(x + w, y, x + w, y + tr, tr); else p.lineTo(x + w, y);
    p.lineTo(x + w, y + h - br);
    if (br) p.arcTo(x + w, y + h, x + w - br, y + h, br); else p.lineTo(x + w, y + h);
    p.lineTo(x + bl, y + h);
    if (bl) p.arcTo(x, y + h, x, y + h - bl, bl); else p.lineTo(x, y + h);
    p.lineTo(x, y + tl);
    if (tl) p.arcTo(x, y, x + tl, y, tl); else p.lineTo(x, y);
    p.closePath();
  }
  const circle = (p, cx, cy, r) => { p.moveTo(cx + r, cy); p.arc(cx, cy, r, 0, Math.PI * 2); p.closePath(); };

  /**
   * Draws the code filling a px × px canvas context.
   * @param {CanvasRenderingContext2D} ctx
   * @param {{ size: number, modules: boolean[][] }} qr
   * @param {{ px: number, dots?: string, corners?: string, color?: string, cornerColor?: string, background?: string }} o
   *   background: a colour, or "transparent".
   */
  function draw(ctx, qr, o) {
    const n = qr.size, m = qr.modules;
    const u = o.px / (n + MARGIN * 2), off = MARGIN * u;
    const dots = DOTS.includes(o.dots) ? o.dots : "square";
    const corners = CORNERS.includes(o.corners) ? o.corners : "square";
    const dark = (x, y) => x >= 0 && y >= 0 && x < n && y < n && m[y][x] && !inFinder(x, y, n);
    ctx.clearRect(0, 0, o.px, o.px);
    if (o.background && o.background !== "transparent") { ctx.fillStyle = o.background; ctx.fillRect(0, 0, o.px, o.px); }

    // Data modules: one path, filled once, so neighbours join without hairline seams.
    const p = new Path2D();
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if (!dark(x, y)) continue;
      const X = off + x * u, Y = off + y * u;
      if (dots === "dots") circle(p, X + u / 2, Y + u / 2, u * 0.46);
      else if (dots === "soft") {
        // Round a corner only where both neighbours on that side are empty: shapes flow together.
        const t = dark(x, y - 1), b = dark(x, y + 1), l = dark(x - 1, y), r = dark(x + 1, y), k = u / 2;
        rrect(p, X, Y, u, u, [!t && !l ? k : 0, !t && !r ? k : 0, !b && !r ? k : 0, !b && !l ? k : 0]);
      } else if (dots === "bars") {
        if (dark(x, y - 1)) continue; // drawn with the run that starts above
        let len = 1;
        while (dark(x, y + len)) len++;
        const w = u * 0.82, r = w / 2;
        rrect(p, X + (u - w) / 2, Y + u * 0.04, w, len * u - u * 0.08, [r, r, r, r]);
      } else p.rect(X, Y, u, u);
    }
    ctx.fillStyle = o.color || "#000";
    ctx.fill(p);

    // The three corner squares: a ring and a centre.
    const c = new Path2D();
    for (const [fx, fy] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
      const X = off + fx * u, Y = off + fy * u;
      if (corners === "circle") {
        circle(c, X + 3.5 * u, Y + 3.5 * u, 3.5 * u);
        circle(c, X + 3.5 * u, Y + 3.5 * u, 2.5 * u);
        circle(c, X + 3.5 * u, Y + 3.5 * u, 1.5 * u);
      } else {
        const shape = (s, inset, big) => {
          const r = corners === "rounded" ? [big, big, big, big] : corners === "leaf" ? [big, 0, big, 0] : [0, 0, 0, 0];
          rrect(c, X + inset * u, Y + inset * u, s * u, s * u, r);
        };
        shape(7, 0, 2.4 * u);
        shape(5, 1, 1.5 * u);
        shape(3, 2, 1 * u);
      }
    }
    ctx.fillStyle = o.cornerColor || o.color || "#000";
    ctx.fill(c, "evenodd");
  }

  /** WCAG relative luminance of "#rrggbb". */
  function luminance(hex) {
    const v = /^#?([0-9a-f]{6})$/i.exec(String(hex));
    if (!v) return 1;
    const [r, g, b] = [0, 2, 4].map((i) => {
      const c = parseInt(v[1].slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  /** Contrast ratio between two colours (1 to 21). */
  function contrast(a, b) {
    const x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }

  root.rsvpQr = { encode, draw, contrast, luminance, DOTS, CORNERS, MARGIN };
})(typeof window !== "undefined" ? window : globalThis);
