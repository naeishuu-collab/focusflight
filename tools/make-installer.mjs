// Makes the installer for other people's computers: node tools/make-installer.mjs [extra config.json]
// The exe differs from the everyday build only in that no path of this computer is left in it.
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

const run = (cmd, args, env = {}) => { const r = spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' && cmd !== process.execPath, env: { ...process.env, ...env } }); if (r.status) process.exit(r.status ?? 1) }
run(process.execPath, ['tools/notices.mjs', 'src-tauri/installer/THIRD-PARTY-NOTICES.txt'])
const flags = [`--remap-path-prefix=${join(homedir(), '.cargo')}=cargo`, `--remap-path-prefix=${process.cwd()}=focusflight`, `--remap-path-prefix=${join(homedir(), '.rustup')}=rustup`]
const extra = process.argv[2] ? ['--config', process.argv[2]] : []
run('npm.cmd', ['run', 'tauri', 'build', '--', '--bundles', 'nsis', '--config', 'src-tauri/tauri.installer.json', ...extra], { CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f') })
