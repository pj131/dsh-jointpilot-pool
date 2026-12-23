#!/usr/bin/env node
/**
 * Release a new version to GitHub, Gitee and npm.
 *
 * Usage:
 *   node scripts/release.mjs [patch|minor|major|x.y.z] [--dry-run] [--skip-push]
 *
 * Environment (optional, avoids interactive browser login on headless Linux):
 *   NPM_TOKEN  npm access token (classic or granular with publish permission)
 *   NPM_OTP    6-digit 2FA code, if the account requires OTP for publishing
 *
 * Nothing secret is ever printed. Requires a clean git working tree.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const REGISTRY = 'https://registry.npmjs.org/'
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const skipPush = args.includes('--skip-push')
const bump = args.find(arg => !arg.startsWith('--')) ?? 'patch'

if (!/^(patch|minor|major|\d+\.\d+\.\d+(?:-[\w.-]+)?)$/.test(bump)) {
  console.error(`Invalid version argument: ${bump}`)
  process.exit(1)
}

const run = (cmd, cmdArgs, { silent = false } = {}) => {
  if (dryRun) {
    console.log(`[dry-run] ${cmd} ${cmdArgs.join(' ').replace(/:_authToken=\S+/g, ':_authToken=***')}`)
    return ''
  }
  const output = execFileSync(cmd, cmdArgs, {
    cwd: root,
    encoding: 'utf8',
    stdio: silent ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  })
  return output
}

const npmAuth = () => {
  const extra = []
  if (process.env.NPM_TOKEN) extra.push(`--//registry.npmjs.org/:_authToken=${process.env.NPM_TOKEN}`)
  if (process.env.NPM_OTP) extra.push(`--otp=${process.env.NPM_OTP}`)
  return extra
}

const npm = (cmdArgs, opts) => run('npm', [...cmdArgs, '--registry=' + REGISTRY, ...npmAuth()], opts)

const main = () => {
  const status = run('git', ['status', '--porcelain'], { silent: true }).trim()
  if (status !== '') {
    console.error('Working tree is not clean. Commit or stash changes before releasing:\n' + status)
    process.exit(1)
  }

  const who = npm(['whoami'], { silent: true }).trim()
  if (!who) {
    if (dryRun) console.log('npm identity: (unauthenticated in dry-run)')
    else {
      console.error('Not authenticated to npm. Set NPM_TOKEN (and NPM_OTP if required), or run npm login.')
      process.exit(1)
    }
  } else {
    console.log(`npm identity: ${who}`)
  }

  console.log(`Bumping version: ${bump}`)
  run('npm', ['version', bump, '--no-git-tag-version'])
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const version = pkg.version
  const tag = `v${version}`
  console.log(`Release version: ${version} (${tag})`)

  run('node', ['--check', 'index.js'])
  run('node', ['--check', 'client.js'])

  run('git', ['add', 'package.json'])
  run('git', ['commit', '-m', `chore: release ${tag}`])
  run('git', ['tag', tag])
  if (!skipPush) {
    run('git', ['push', 'origin', 'main', '--tags'])
    run('git', ['push', 'gitee', 'main', '--tags'])
  } else {
    console.log('Skipping git push (--skip-push).')
  }

  npm(['publish'])
  if (dryRun) {
    console.log('[dry-run] Would wait for registry metadata to reflect the new version.')
    console.log('Done (dry run).')
    return
  }
  console.log(`Published ${pkg.name}@${version}. Waiting for registry metadata...`)
  {
    const deadline = Date.now() + 120_000
    let live = ''
    while (Date.now() < deadline) {
      try {
        live = npm(['view', pkg.name, 'version'], { silent: true }).trim()
        if (live === version) break
      } catch {
        // Newly published packages may briefly 404 while staged.
      }
      execFileSync('node', ['-e', 'setTimeout(() => {}, 5000)'])
    }
    if (live !== version) {
      console.warn(`Registry still reports "${live}" instead of "${version}". npm may still be processing; verify manually.`)
    } else {
      console.log(`Verified on npm: ${pkg.name}@${live}`)
    }
  }
  console.log('Done. Next: submit/update the listing in the community plugin index if needed.')
}

try {
  main()
} catch (error) {
  console.error(error.stderr ? String(error.stderr) : error.message)
  process.exit(1)
}
