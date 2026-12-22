/**
 * Catalogue checks. The model picker must offer every route the host authorizes,
 * even when a provider refuses to list its models — that is what hid
 * `dsh-opendesign-go` while the session could still run on it.
 *
 * Run: node test/catalog.mjs
 */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'worker-profiles-catalog-'))

const failures = []
function check(label, condition, detail) {
  if (condition) console.log(`ok   ${label}`)
  else {
    failures.push(label)
    console.log(`FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

/** Boot one fresh plugin instance with the given host behaviour. */
async function boot(tag, options) {
  const { apply } = await import(`../index.js?${tag}`)
  let handler = null
  let tools = 0
  const ctx = {
    logger: { info: () => {}, warn: () => {} },
    get: (key) => (key === 'workspaceRegistry'
      ? { list: () => [] }
      : key === 'subagentModelSelection'
        ? { allowedRoutes: options.allowedRoutes }
        : undefined),
    effect: (fn) => fn(),
    on: () => () => {},
    tools: {
      register: () => {
        tools += 1
        return () => {}
      },
      guard: () => () => {},
    },
    agents: { list: () => [], get: () => undefined },
    sessions: { get: () => undefined },
    workingDirectory: { get: () => undefined },
    systemPrompt: { section: () => () => {} },
    llm: {
      listProviders: () => [{ id: 'alpha' }, { id: 'gamma' }],
      listModels: options.listModels,
      resolveModelInfo: options.resolveModelInfo,
      resolveCallConfig: async (route) => route,
    },
    subagents: { getProvider: (name) => (name === 'spawn' ? { capabilities: {} } : undefined) },
    webServer: {
      register: (route) => {
        handler = route.handler
        globalThis.__wpRoute = route.handler
        return () => {}
      },
    },
  }
  apply(ctx)
  // The plugin keeps one route per process, so a later boot reuses the wrapper
  // registered by the first one and only replaces its handler.
  const dispatch = handler ?? globalThis.__wpRoute
  const get = async (url = '/dsh-worker-profiles/state') => {
    const res = {
      status: 0,
      body: null,
      writeHead(status) {
        this.status = status
      },
      end(buffer) {
        this.body = JSON.parse(Buffer.from(buffer).toString('utf8'))
      },
    }
    await dispatch({
      method: 'GET',
      url,
      socket: { remoteAddress: '127.0.0.1' },
      async *[Symbol.asyncIterator]() {},
    }, res)
    return res.body
  }
  return { get, state: await get(), tools }
}

// ── case 1: the host authorizes routes, the provider catalogue fails ────────

const routes = await boot('routes', {
  allowedRoutes: () => [
    { provider: 'alpha', model: 'alpha-big' },
    { provider: 'gamma', model: 'gamma-one' },
    { provider: 'ghost', model: 'ghost-one' },
  ],
  listModels: async () => {
    throw new Error('catalogue endpoint unavailable')
  },
  resolveModelInfo: async (provider) => {
    if (provider === 'alpha') return { name: 'Alpha Big' }
    throw new Error('probe failed')
  },
})

const keys = (routes.state?.models || []).map((entry) => `${entry.provider}/${entry.model}`)
const byKey = new Map((routes.state?.models || []).map((entry) => [`${entry.provider}/${entry.model}`, entry]))
check('authorized route with a failing probe stays listed', byKey.has('gamma/gamma-one'), keys.join(', '))
check('that route is flagged as unverified', byKey.get('gamma/gamma-one')?.available === 'unknown', JSON.stringify(byKey.get('gamma/gamma-one')))
check('a route confirmed by the probe is available', byKey.get('alpha/alpha-big')?.available === true, JSON.stringify(byKey.get('alpha/alpha-big')))
check('a route of an unregistered provider is dropped', !byKey.has('ghost/ghost-one'), keys.join(', '))
check('no catalogue attempt means no failure note', (routes.state?.catalogFailures || []).length === 0, JSON.stringify(routes.state?.catalogFailures))
check('provider availability is reported', routes.state?.providers?.spawn === true && routes.state?.providers?.fork === false, JSON.stringify(routes.state?.providers))

// ── case 2: no route list, so the full provider catalogues are read ────────

const open = await boot('open', {
  allowedRoutes: () => undefined,
  listModels: async (provider) => {
    if (provider === 'alpha') return [{ id: 'alpha-big', name: 'Alpha Big' }, { id: 'alpha-small', name: 'Alpha Small' }]
    throw new Error('catalogue endpoint unavailable')
  },
  resolveModelInfo: async () => ({}),
})

const openKeys = (open.state?.models || []).map((entry) => `${entry.provider}/${entry.model}`)
check('every model of a readable provider is listed', openKeys.includes('alpha/alpha-big') && openKeys.includes('alpha/alpha-small'), openKeys.join(', '))
check('listed models count as available', (open.state?.models || []).every((entry) => entry.available === true), JSON.stringify(open.state?.models))
check('an unreadable provider is reported', (open.state?.catalogFailures || []).some((entry) => entry.provider === 'gamma'), JSON.stringify(open.state?.catalogFailures))

// ── case 3: a manual reload must bypass the catalogue cache ────────────────

let liveModels = [{ id: 'alpha-big', name: 'Alpha Big' }]
const cached = await boot('cache', {
  allowedRoutes: () => undefined,
  listModels: async () => liveModels,
  resolveModelInfo: async () => ({}),
})
check('first read lists the current models', (cached.state?.models || []).some((entry) => entry.model === 'alpha-big'))
liveModels = [{ id: 'alpha-big', name: 'Alpha Big' }, { id: 'alpha-new', name: 'Alpha New' }]
const reused = await cached.get('/dsh-worker-profiles/state')
check('the cache is reused inside its window', !(reused.models || []).some((entry) => entry.model === 'alpha-new'), JSON.stringify(reused.models?.map((entry) => entry.model)))
const refreshed = await cached.get('/dsh-worker-profiles/state?refresh=1')
check('refresh bypasses the cache', (refreshed.models || []).some((entry) => entry.model === 'alpha-new'), JSON.stringify(refreshed.models?.map((entry) => entry.model)))

console.log('')
if (failures.length) {
  console.log(`${failures.length} failing check(s): ${failures.join('; ')}`)
  process.exit(1)
}
console.log('all catalogue checks passed')
