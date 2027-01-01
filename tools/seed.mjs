// Fills a TEST database with plausible flights: node tools/seed.mjs <data dir>
import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync(process.argv[2] + '/focusflight.db')
const to = ['CTS', 'ICN', 'TPE', 'HNL', 'SIN', 'CDG', 'FUK', 'SFO', 'HEL', 'OKA', 'BKK', 'SYD', 'LHR', 'KIX']
const tasks = [['Rustの所有権を復習', 'code'], ['線形代数 第3章', 'study'], ['卒論の序章', 'create'], ['単語帳', 'study'], ['設計レビュー', 'work'], ['', 'read']]
const put = db.prepare(`INSERT OR IGNORE INTO flights SELECT ?, ?, '12A', 'HND', ?, 3000, ?, ?, ?, 'kamome', ?, ?, ?, ?, ?, ?`)
const now = Math.floor(Date.now() / 1000)
let n = 0
for (let day = 0; day < 40; day++) for (let k = 0; k < (day % 7 === 6 ? 0 : 1 + (day * 7) % 3); k++, n++) {
  const min = [25, 50, 90, 25, 45, 120][n % 6], done = n % 9 !== 4 ? 1 : 0, ms = (done ? min : 12) * 60000
  const at = now - day * 86400 - k * 7000 - 9000
  const [task, cat] = tasks[n % tasks.length]
  put.run('seed' + n, 'KJ' + (100 + n), to[n % to.length], 3000 * (done || 0.3), task, cat, min * 60000, ms, done, at, at + ms / 1000, (ms / 60000) * (done ? 12 : 10))
}
console.log(n, 'flights')
