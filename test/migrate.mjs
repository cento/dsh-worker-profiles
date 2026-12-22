/**
 * Migration check: a version 1 store must load into version 2 without losing
 * profiles, roles or assignments, and the first write must leave a `.bak`.
 *
 * Run: node test/migrate.mjs
 */

import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'worker-profiles-migrate-'))
process.env.DSH_HOME = home
const statePath = join(home, 'worker-profiles.json')

const v1 = {
  version: 1,
  revision: 7,
  profiles: [
    {
      id: 'profile-legacy',
      revision: 3,
      name: 'Ricercatore',
      description: 'profilo storico',
      orchestrator: { provider: 'alpha', model: 'alpha-big', effort: 'high' },
      roles: [
        {
          id: 'role-planner',
          order: 0,
          name: 'Planner',
          description: 'pianifica',
          instructions: 'sii conciso',
          model: { provider: 'alpha', model: 'alpha-big', effort: '' },
          tools: { allow: [], deny: [] },
        },
        {
          id: 'role-coder',
          order: 1,
          name: 'Coder',
          description: 'scrive codice',
          instructions: '',
          model: { provider: 'beta', model: 'beta-one', effort: '' },
          tools: { allow: ['bash'], deny: [] },
        },
      ],
    },
  ],
  assignments: { workspaces: { 'ws-legacy': 'profile-legacy' }, sessions: {} },
}
writeFileSync(statePath, JSON.stringify(v1, null, 2), 'utf8')

const { apply } = await import('../index.js?migrate')

let handler = null
const ctx = {
  logger: { info: () => {}, warn: () => {} },
  get: (key) => (key === 'workspaceRegistry' ? { list: () => [] } : undefined),
  effect: (fn) => fn(),
  on: () => () => {},
  tools: { register: () => () => {}, guard: () => () => {} },
  agents: { list: () => [], get: () => undefined },
  sessions: { get: () => undefined },
  workingDirectory: { get: () => undefined },
  systemPrompt: { section: () => () => {} },
  llm: {
    listProviders: () => [{ id: 'alpha' }, { id: 'beta' }],
    listModels: async (provider) => [{ id: `${provider}-one`, name: `${provider} one` }],
    resolveModelInfo: async () => ({}),
    resolveCallConfig: async (route) => route,
  },
  subagents: { getProvider: () => ({ capabilities: {} }) },
  webServer: {
    register: (route) => {
      handler = route.handler
      return () => {}
    },
  },
}
apply(ctx)

function makeRes() {
  const state = { status: 0, body: null }
  return {
    state,
    writeHead(status) {
      state.status = status
    },
    end(buffer) {
      state.body = JSON.parse(Buffer.from(buffer).toString('utf8'))
    },
  }
}

async function request(method, url, body) {
  const res = makeRes()
  await handler({
    method,
    url: `/dsh-worker-profiles${url}`,
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body))
    },
  }, res)
  if (res.state.status >= 400) throw new Error(`${method} ${url} -> ${res.state.status}: ${res.state.body?.error}`)
  return res.state.body
}

const failures = []
function check(label, condition, detail) {
  if (condition) console.log(`ok   ${label}`)
  else {
    failures.push(label)
    console.log(`FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

const state = await request('GET', '/state')
const profile = state.profiles?.[0]
check('the legacy profile is preserved', state.profiles?.length === 1 && profile?.id === 'profile-legacy' && profile?.name === 'Ricercatore', JSON.stringify(state.profiles?.map((entry) => entry.name)))
check('no sample profiles were seeded over it', state.profiles?.length === 1)
check('roles keep their ids and models', profile?.roles?.length === 2 && profile.roles[0].id === 'role-planner' && profile.roles[0].model.model === 'alpha-big')
check('roles gain the new defaults', profile?.roles?.every((role) => role.context === 'fresh' && role.preset === '' && role.outputSchema === null), JSON.stringify(profile?.roles?.[0]))
check('role tool policy survives', JSON.stringify(profile?.roles?.[1]?.tools?.allow) === JSON.stringify(['bash']), JSON.stringify(profile?.roles?.[1]?.tools))
check('the orchestrator gains instructions', profile?.orchestrator?.instructions === '' && profile.orchestrator.model === 'alpha-big', JSON.stringify(profile?.orchestrator))
check('assignments survive', state.assignments?.workspaces?.['ws-legacy'] === 'profile-legacy', JSON.stringify(state.assignments))

// A write promotes the file to version 2 and keeps the previous bytes around.
await request('POST', '/action', { op: 'assign', payload: { scope: 'workspace', targetId: 'ws-legacy', profileId: 'profile-legacy' }, revision: state.revision })
const written = JSON.parse(readFileSync(statePath, 'utf8'))
check('the file is rewritten as version 2', written.version === 2, String(written.version))
check('the rewrite keeps the profile', written.profiles?.[0]?.id === 'profile-legacy')
check('a backup of the previous state exists', existsSync(`${statePath}.bak`), statePath)

console.log('')
if (failures.length) {
  console.log(`${failures.length} failing check(s): ${failures.join('; ')}`)
  process.exit(1)
}
console.log('all migration checks passed')
