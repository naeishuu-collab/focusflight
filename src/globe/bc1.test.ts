import { expect, it } from 'vitest'
import { bc1 } from './bc1'

const SIDE = 64
function unpack(b: Uint8Array) {
  const v = new DataView(b.buffer), out = new Uint8ClampedArray(SIDE * SIDE * 4)
  const rgb = (c: number) => [((c >> 11) * 255) / 31, (((c >> 5) & 63) * 255) / 63, ((c & 31) * 255) / 31]
  for (let n = 0; n < b.length / 8; n++) {
    const a = v.getUint16(n * 8, true), c = v.getUint16(n * 8 + 2, true), A = rgb(a), C = rgb(c), bits = v.getUint32(n * 8 + 4, true)
    expect(a).toBeGreaterThanOrEqual(c)
    const four = [A, C, A.map((x, i) => (2 * x + C[i]) / 3), A.map((x, i) => (x + 2 * C[i]) / 3)]
    for (let i = 0; i < 16; i++) { const x = (n % (SIDE / 4)) * 4 + (i % 4), y = Math.floor(n / (SIDE / 4)) * 4 + (i >> 2); out.set(four[(bits >>> (i * 2)) & 3], (y * SIDE + x) * 4) }
  }
  return out
}
function error(paint: (x: number, y: number) => number[]) {
  const px = new Uint8ClampedArray(SIDE * SIDE * 4)
  for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) px.set([...paint(x, y), 255], (y * SIDE + x) * 4)
  const back = unpack(bc1(px, SIDE))
  let sum = 0
  for (let i = 0; i < px.length; i++) if (i % 4 < 3) sum += Math.abs(px[i] - back[i])
  return sum / (px.length * 0.75)
}

it('keeps flat ground, slopes of colour, edges and opposing colours', () => {
  expect(error(() => [40, 70, 45])).toBeLessThan(4)
  expect(error((x, y) => [x * 3, y * 3, 90])).toBeLessThan(5)
  expect(error((x) => (x % 7 < 3 ? [200, 190, 180] : [30, 50, 30]))).toBeLessThan(12)
  expect(error((x) => (x % 4 < 2 ? [180, 60, 40] : [40, 120, 160]))).toBeLessThan(14)
})
