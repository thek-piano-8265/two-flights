import { execFileSync, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'

// One psql, inside the local stack's own container, for the few things no phone is allowed to do,
// such as making a building less patient than three minutes. It opens once per file.
const port = JSON.parse(readFileSync('amplify.local.json', 'utf8')).local.db_port
const box = execFileSync('docker', ['ps', '--filter', `publish=${port}`, '--format', '{{.Names}}'], { encoding: 'utf8' }).trim()
if (!box) throw new Error('The local stack is not running: aws amplifygen3 local run')
const psql = spawn('docker', ['exec', '-i', box, 'psql', '-w', '-U', 'amplify_admin', '-d', 'amplify', '-AtqX', '-v', 'ON_ERROR_STOP=0'], { stdio: ['pipe', 'pipe', 'pipe'] })
let seen = '', wrong = ''
psql.stderr.setEncoding('utf8').on('data', d => { wrong += d })
psql.stdout.setEncoding('utf8').on('data', d => { seen += d })

let turn = Promise.resolve('')
export const sql = (text: string): Promise<string> => turn = turn.then(async () => {
  const mark = `done-${crypto.randomUUID()}`
  seen = wrong = ''
  psql.stdin.write(`${text};\n\\echo ${mark}\n`)
  while (!seen.includes(mark)) await new Promise(f => setTimeout(f, 10))
  if (wrong) throw new Error(wrong)
  return seen.slice(0, seen.indexOf(mark)).trim()
})
export const done = () => { psql.stdin.end('\\q\n') }
