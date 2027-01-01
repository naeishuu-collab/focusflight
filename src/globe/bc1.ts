// Packs a picture into BC1 blocks, an eighth of the memory on the GPU. Four by
// four pixels share two colours and the two between them.

export function bc1(px: Uint8ClampedArray, side: number) {
  const out = new Uint8Array((side * side) / 2), view = new DataView(out.buffer)
  let at = 0
  for (let y = 0; y < side; y += 4) for (let x = 0; x < side; x += 4, at += 8) {
    let r0 = 255, g0 = 255, b0 = 255, r1 = 0, g1 = 0, b1 = 0, rs = 0, gs = 0, bs = 0
    for (let j = 0; j < 4; j++) for (let i = 0, p = ((y + j) * side + x) * 4; i < 4; i++, p += 4) {
      const r = px[p], g = px[p + 1], b = px[p + 2]
      if (r < r0) r0 = r; if (r > r1) r1 = r
      if (g < g0) g0 = g; if (g > g1) g1 = g
      if (b < b0) b0 = b; if (b > b1) b1 = b
      rs += r; gs += g; bs += b
    }
    // The box's diagonal that follows the colours: red and blue may fall as green rises.
    let rg = 0, bg = 0
    for (let j = 0; j < 4; j++) for (let i = 0, p = ((y + j) * side + x) * 4; i < 4; i++, p += 4) { const g = px[p + 1] * 16 - gs; rg += (px[p] * 16 - rs) * g; bg += (px[p + 2] * 16 - bs) * g }
    if (rg < 0) [r0, r1] = [r1, r0]
    if (bg < 0) [b0, b1] = [b1, b0]
    // Drawn in a little, which halves the error of the four steps.
    const dr = (r1 - r0) / 16, dg = (g1 - g0) / 16, db = (b1 - b0) / 16
    const pack = (r: number, g: number, b: number) => (Math.round((r * 31) / 255) << 11) | (Math.round((g * 63) / 255) << 5) | Math.round((b * 31) / 255)
    let hi = pack(r1 - dr, g1 - dg, b1 - db), lo = pack(r0 + dr, g0 + dg, b0 + db)
    if (hi < lo) { [hi, lo] = [lo, hi]; [r0, r1] = [r1, r0]; [g0, g1] = [g1, g0]; [b0, b1] = [b1, b0] }
    view.setUint16(at, hi, true); view.setUint16(at + 2, lo, true)
    // Equal ends would switch the block to its other mode, whose third index still means one colour.
    const ax = r0 - r1, ay = g0 - g1, az = b0 - b1, len = ax * ax + ay * ay + az * az
    if (hi === lo || !len) continue
    let bits = 0
    for (let j = 3; j >= 0; j--) for (let i = 3; i >= 0; i--) {
      const p = ((y + j) * side + x + i) * 4, t = ((px[p] - r1) * ax + (px[p + 1] - g1) * ay + (px[p + 2] - b1) * az) / len
      const k = t < 1 / 6 ? 0 : t < 0.5 ? 2 : t < 5 / 6 ? 3 : 1
      bits = (bits << 2) | k
    }
    view.setUint32(at + 4, bits >>> 0, true)
  }
  return out
}
