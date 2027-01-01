import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three'
import { expect, it } from 'vitest'
import { Craft } from './craft'

it('bends the whole wing with its tip, though the flaps share its paint and come first', () => {
  const paint = new MeshStandardMaterial({ name: 'wing' }), navy = new MeshStandardMaterial({ name: 'navy' })
  const model = new Group(), body = new Group(), box = () => new BoxGeometry(64, 1, 4)
  const aileron = new Mesh(box(), paint), wing = new Mesh(box(), paint), tip = new Mesh(box(), navy)
  aileron.name = 'aileron_R'; body.name = 'body'
  body.add(wing, tip); model.add(aileron, body)
  new Craft(model)
  const shader = (m: Mesh) => { const s = { uniforms: {}, vertexShader: '#include <begin_vertex>' }; (m.material as MeshStandardMaterial).onBeforeCompile(s as never, undefined as never); return s.vertexShader }
  expect(shader(wing)).toContain('flex')
  expect(shader(wing)).toBe(shader(tip))
  expect(shader(aileron)).not.toContain('flex')
  // Half a span of 32 m: its tip reaches 15 m back, which 9 m would leave behind.
  expect(+/step\(transformed\.z, ([\d.]+)\)/.exec(shader(tip))![1]).toBeGreaterThan(15.3)
})
