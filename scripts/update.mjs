#!/usr/bin/env node
/**
 * Update the locally installed plugin to the latest npm version.
 *
 * Usage:
 *   node scripts/update.mjs [--profile web] [--dry-run]
 *
 * The profile must install the plugin by npm package name (dsh-jointpilot-pool),
 * not by a Git URL. Uses the official npm registry so updates do not depend on
 * third-party mirrors catching up.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const REGISTRY = 'https://registry.npmjs.org/'
const PACKAGE = 'dsh-jointpilot-pool'
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const profileArg = args.indexOf('--profile')
const profile = profileArg >= 0 ? args[profileArg + 1] : 'web'
if (!profile || profile.startsWith('--')) {
  console.error('Usage: node scripts/update.mjs [--profile <name>] [--dry-run]')
  process.exit(1)
}

const profileDir = join(homedir(), '.dsh', 'profiles', profile)
const installedPkg = join(profileDir, 'node_modules', PACKAGE, 'package.json')
const installedVersion = () => existsSync(installedPkg)
  ? JSON.parse(readFileSync(installedPkg, 'utf8')).version
  : null

const latestVersion = execFileSync('npm',
  ['view', PACKAGE, 'version', '--registry=' + REGISTRY],
  { encoding: 'utf8' }).trim()
const currentVersion = installedVersion()

console.log(`npm latest:     ${latestVersion}`)
console.log(`profile (${profile}): ${currentVersion ?? 'not installed'}`)

if (!currentVersion) {
  console.error(`Plugin is not installed by npm package name in ${profileDir}.`)
  console.error(`Install it first: dsh plugin --profile ${profile} add ${PACKAGE} --registry=${REGISTRY}`)
  process.exit(1)
}
if (currentVersion === latestVersion) {
  console.log('Already up to date.')
  process.exit(0)
}

// `pnpm update` may trust a stale packument cache and report "Already up to
// date" right after a publish. Pinning the caret range explicitly forces a
// fresh resolution while keeping automatic minor/patch updates enabled.
const cmd = 'dsh'
const cmdArgs = ['plugin', '--profile', profile, 'add', `${PACKAGE}@^${latestVersion}`, '--registry=' + REGISTRY]
if (dryRun) {
  console.log(`[dry-run] ${cmd} ${cmdArgs.join(' ')}`)
  process.exit(0)
}

console.log(`Updating ${profile} to ${latestVersion}...`)
const result = spawnSync(cmd, cmdArgs, { stdio: 'inherit' })
if (result.error || result.status !== 0) {
  console.error(`Update failed. Try manually:\n  ${cmd} ${cmdArgs.join(' ')}`)
  process.exit(1)
}

const after = installedVersion()
console.log(`Installed version: ${after ?? '(unknown)'}`)
if (after === latestVersion) {
  console.log('Done. Refresh the Web GUI (Ctrl+Shift+R) to load the new client UI.')
} else {
  console.warn('Update finished but the installed version differs from npm latest; check the profile lockfile.')
}
