import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const clientDir = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const projectDir = resolve(clientDir, '..')
const pkg = JSON.parse(readFileSync(join(clientDir, 'package.json'), 'utf8'))
const version = String(pkg.version || '').trim()
const name = `VideoAuto2-${version}-x64-setup.exe`
const source = join(clientDir, 'dist', name)

if (!version || !existsSync(source)) {
  console.log(`[archive-release] skip: ${name} not found`)
  process.exit(0)
}

const target = join(projectDir, 'release', version)
mkdirSync(target, { recursive: true })
copyFileSync(source, join(target, name))

const blockmap = `${source}.blockmap`
if (existsSync(blockmap)) copyFileSync(blockmap, join(target, `${name}.blockmap`))

const latestYml = join(clientDir, 'dist', 'latest.yml')
if (existsSync(latestYml)) copyFileSync(latestYml, join(target, 'latest.yml'))

const data = readFileSync(source)
const sha512 = createHash('sha512').update(data).digest('base64')
const releaseDate = statSync(source).mtime.toISOString()
writeFileSync(
  join(target, 'latest.yml'),
  [
    `version: ${version}`,
    'files:',
    `  - url: ${name}`,
    `    sha512: ${sha512}`,
    `    size: ${data.length}`,
    `path: ${name}`,
    `sha512: ${sha512}`,
    `releaseDate: '${releaseDate}'`,
    '',
  ].join('\n'),
  'utf8',
)

console.log(`[archive-release] ${version} -> ${target}`)
