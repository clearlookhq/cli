#!/usr/bin/env node
// clearlook: Clearlook from your terminal and CI. No dependencies; Node 18 or later.
//
//   clearlook release     record this deploy as a release (reads your CI's commit variables)
//   clearlook prompt      print the one-line setup prompt for your AI coding tool
//   clearlook symbols upload   send a mobile build's symbol file so its crashes read as your code
//
// release needs CLEARLOOK_API_KEY (a key with only "Record releases", from Settings › API keys)
// and CLEARLOOK_PROJECT (the project id). symbols upload needs CLEARLOOK_UPLOAD_TOKEN (the App page,
// under Setup). Keys are read from the environment and never printed.
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
const env = (...names) => names.map((n) => (process.env[n] ?? '').trim()).find(Boolean) ?? ''
const args = process.argv.slice(2)
const flag = (name) => {
  const i = args.indexOf('--' + name)
  if (i >= 0 && args[i + 1] && !args[i + 1].startsWith('--')) return args[i + 1]
  const eq = args.find((a) => a.startsWith('--' + name + '='))
  return eq ? eq.slice(name.length + 3) : ''
}
const fail = (msg) => {
  process.stderr.write(`clearlook: ${msg}\n`)
  process.exit(1)
}
const host = () => {
  let h = (flag('host') || env('CLEARLOOK_HOST') || 'app.clearlook.dev').replace(/\/+$/, '')
  if (!/^https?:\/\//.test(h)) h = 'https://' + h
  return h
}

// what CI is this, and what does it say about the deploy?
export function fromCI(e = process.env) {
  const g = (...n) => n.map((k) => (e[k] ?? '').trim()).find(Boolean) ?? ''
  let provider = 'cli', url = ''
  if (e.GITHUB_ACTIONS === 'true') {
    provider = 'github'
    if (e.GITHUB_SERVER_URL && e.GITHUB_REPOSITORY && e.GITHUB_RUN_ID) url = `${e.GITHUB_SERVER_URL}/${e.GITHUB_REPOSITORY}/actions/runs/${e.GITHUB_RUN_ID}`
  } else if (e.VERCEL === '1') {
    provider = 'vercel'
    if (e.VERCEL_URL) url = 'https://' + e.VERCEL_URL
  } else if (e.NETLIFY === 'true') {
    provider = 'netlify'
    url = g('DEPLOY_URL')
  }
  const vercelEnv = g('VERCEL_ENV')
  return {
    commit_sha: g('GITHUB_SHA', 'VERCEL_GIT_COMMIT_SHA', 'COMMIT_REF', 'RENDER_GIT_COMMIT', 'RAILWAY_GIT_COMMIT_SHA', 'CI_COMMIT_SHA'),
    commit_message: g('VERCEL_GIT_COMMIT_MESSAGE', 'CI_COMMIT_MESSAGE'),
    branch: g('GITHUB_REF_NAME', 'VERCEL_GIT_COMMIT_REF', 'BRANCH', 'RENDER_GIT_BRANCH', 'RAILWAY_GIT_BRANCH', 'CI_COMMIT_REF_NAME'),
    author: g('GITHUB_ACTOR', 'VERCEL_GIT_COMMIT_AUTHOR_NAME', 'RAILWAY_GIT_AUTHOR'),
    environment: vercelEnv && vercelEnv !== 'production' ? vercelEnv : 'production',
    provider,
    url,
  }
}

async function release() {
  const key = env('CLEARLOOK_API_KEY')
  if (!key) fail('set CLEARLOOK_API_KEY to a key with "Record releases" (Settings › API keys). It is read from the environment so it never lands in a log.')
  const project = flag('project') || env('CLEARLOOK_PROJECT')
  if (!project) fail('set CLEARLOOK_PROJECT (or --project) to the project id.')
  const body = { ...fromCI(), version: flag('version') }
  if (flag('environment') || env('CLEARLOOK_ENVIRONMENT')) body.environment = flag('environment') || env('CLEARLOOK_ENVIRONMENT')
  if (!body.version && body.commit_sha.length < 7) fail('no version: pass --version, or run in a CI that sets the commit SHA.')
  const h = host()
  let res
  try {
    res = await fetch(`${h}/api/projects/${encodeURIComponent(project)}/releases`, {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'User-Agent': `clearlook-cli/${VERSION}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    })
  } catch (e) {
    fail(`could not reach ${h}: ${e.message}`)
  }
  const text = await res.text()
  let out = {}
  try { out = JSON.parse(text) } catch {}
  if (!res.ok) fail(`${h} said ${res.status}: ${out.message ?? text.slice(0, 200)}`)
  process.stdout.write(`Recorded release ${out.version} (${out.environment}) on project ${project}.\n`)
}

// a mobile build's symbol file: Android mapping.txt, an iOS dSYM (zipped), Flutter's
// app.<platform>.symbols, or a React Native bundle's source map
export const SYMBOL_KINDS = ['proguard', 'dsym', 'flutter', 'sourcemap']

async function symbols() {
  if (args[1] !== 'upload') fail('usage: clearlook symbols upload --kind <proguard|dsym|flutter|sourcemap> --app <id> --version <v> [--build <n>] [--bundle <name>] <file>')
  const token = env('CLEARLOOK_UPLOAD_TOKEN')
  if (!token) {
    // never break a build over a missing token
    process.stderr.write('clearlook: set CLEARLOOK_UPLOAD_TOKEN (the App page in Clearlook, under Setup) to send symbol files. Skipping.\n')
    return
  }
  const kind = flag('kind'), app = flag('app'), version = flag('version')
  const takes = new Set(['--kind', '--app', '--version', '--build', '--bundle', '--host'])
  const file = args.slice(2).find((a, i, all) => !a.startsWith('--') && !takes.has(all[i - 1]))
  if (!SYMBOL_KINDS.includes(kind) || !app || !version || !file) fail('usage: clearlook symbols upload --kind <proguard|dsym|flutter|sourcemap> --app <id> --version <v> [--build <n>] [--bundle <name>] <file>')
  const body = new FormData()
  for (const [k, v] of Object.entries({ kind, app, version, build: flag('build'), bundle: flag('bundle') })) if (v) body.set(k, v)
  let data
  try {
    data = readFileSync(file)
  } catch (e) {
    fail(`could not read ${file}: ${e.message}`)
  }
  body.set('file', new Blob([data]), basename(file))
  const h = host()
  let res
  try {
    res = await fetch(`${h}/api/mobile/v1/symbols`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'User-Agent': `clearlook-cli/${VERSION}` }, body, signal: AbortSignal.timeout(300_000) })
  } catch (e) {
    fail(`could not reach ${h}: ${e.message}`)
  }
  const text = await res.text()
  let out = {}
  try { out = JSON.parse(text) } catch {}
  if (!res.ok) fail(`${h} said ${res.status}: ${out.message ?? text.slice(0, 200)}`)
  process.stdout.write(`Sent ${basename(file)} for ${app} ${version}${flag('build') ? ` (${flag('build')})` : ''}.\n`)
}

function prompt() {
  const h = host()
  process.stdout.write(`Paste this into Claude Code, Cursor, VS Code or any coding agent:

  Set up Clearlook in this app by following ${h}/setup.md

Or connect Clearlook to Claude Code yourself:

  claude mcp add --transport http clearlook ${h}/mcp
`)
}

function help() {
  process.stdout.write(`clearlook ${VERSION}

  clearlook release   record this deploy as a release
                      needs CLEARLOOK_API_KEY and CLEARLOOK_PROJECT; reads the commit from
                      GitHub Actions, Vercel, Netlify, Render, Railway and GitLab
                      --version v, --environment production|preview|development, --host h
  clearlook prompt    print the setup prompt for your AI coding tool
  clearlook symbols upload --kind <proguard|dsym|flutter|sourcemap> --app <id> --version <v> [--build <n>] [--bundle <name>] <file>
                      send a mobile build's symbol file so its crashes read as your code;
                      needs CLEARLOOK_UPLOAD_TOKEN (the App page, under Setup)

Docs: https://docs.clearlook.dev
`)
}

const cmd = args[0]
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('/clearlook') || process.argv[1]?.endsWith('clearlook.mjs')) {
  if (cmd === 'release') await release()
  else if (cmd === 'prompt') prompt()
  else if (cmd === 'symbols') await symbols()
  else if (cmd === '--version' || cmd === '-v') process.stdout.write(VERSION + '\n')
  else if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') help()
  else fail(`unknown command "${cmd}". Run clearlook help.`)
}
