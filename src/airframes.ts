/** Lengths are in fuselage units; the nose points along -Z, up is +Y. */
export interface Airframe { length: number; radius: number; span: number; sweep: number; engines: 2 | 4; nacelle: number }

export const AIRFRAMES: Record<string, Airframe> = {
  tsubame: { length: 7.4, radius: 0.4, span: 3.3, sweep: 1.25, engines: 2, nacelle: 0.24 },
  kamome: { length: 9.6, radius: 0.49, span: 4.5, sweep: 2.0, engines: 2, nacelle: 0.33 },
  ahodori: { length: 11.6, radius: 0.6, span: 6.0, sweep: 2.9, engines: 4, nacelle: 0.33 },
}
