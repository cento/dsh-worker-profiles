/**
 * Thorough regression and edge-case test suite for `dsh-worker-profiles`.
 *
 * Covers security checks, hard limits (40 profiles / 16 roles / 8 KB schema),
 * readOnly tool restriction merging, preset override rules, runHistory statuses
 * and 50-entry cap, generateProfile error/sanitization paths, runRoleTest edge
 * cases, worker_profile tool output, guardDelegation multi-route checks, and
 * en/it host localization.
 *
 * Run: node test/regression.mjs
 */

import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'worker-profiles-reg-'))

const { apply } = await import('../index.js')

const failures = []
function check(label, condition, detail = '') {
  if (condition) {
    console.log(`ok   ${label}`)
    return
  }
  console.log(`FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  failures.push(label)
}

const workspace = { id: 'ws-reg', path: 'D:\\work\\reg', title: 'reg' }
const agents = new Map()
const sessions = new Map()
const restricted = []
const tools = []
const guards = []
const sections = []
let handler = null
let activeLocale = 'en'

function makeAgent(id, cwd = workspace.path) {
  return {
    id,
    options: { cwd, provider: 'alpha', model: 'alpha-small' },
    ctx: {
      effect: (fn) => {
        const dispose = fn()
        return () => {
          if (typeof dispose === 'function') dispose()
        }
      },
      tools: {
        register: (tool) => {
          tools.push({ agent: id, name: tool.name, tool })
          return () => {}
        },
        restrict: (policy) => {
          restricted.push({ agent: id, policy })
          return () => {}
        },
      },
      systemPrompt: {
        section: (section) => {
          sections.push({ agent: id, ...section })
          return () => {}
        },
      },
    },
  }
}

const rootAgent = makeAgent('root-1')
agents.set('root-1', rootAgent)
sessions.set('root-1', { id: 'root-1', header: { origin: 'root', cwd: workspace.path } })

let spawnBehavior = async (spec) => ({
  childId: spec.childId,
  name: spec.label,
  result: Promise.resolve({ structured: spec.outputSchema ? { ok: true } : undefined }),
  dispose: async () => {},
})
let llmStreamBehavior = async function* () {
  yield { type: 'text-delta', text: 'hello' }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

const listeners = new Map()
const ctx = {
  logger: { info: () => {}, warn: () => {} },
  get: (key) => {
    if (key === 'workspaceRegistry') return { list: () => [workspace] }
    if (key === 'subagentModelSelection') return { allowedRoutes: () => undefined }
    if (key === 'locale') return { getLocale: () => ({ id: activeLocale }) }
    return undefined
  },
  effect: (fn) => fn(),
  on: (event, fn) => {
    listeners.set(event, fn)
    return () => listeners.delete(event)
  },
  tools: {
    register: (tool) => {
      tools.push({ agent: 'global', name: tool.name, tool })
      return () => {}
    },
    guard: (fn) => {
      guards.push(fn)
      return () => {}
    },
  },
  agents: { list: () => [...agents.values()], get: (id) => agents.get(id) },
  sessions: { get: (id) => sessions.get(id) },
  workingDirectory: { get: (session) => session?.header?.cwd },
  systemPrompt: { section: (section) => { sections.push({ agent: 'global', ...section }); return () => {} } },
  llm: {
    listProviders: () => [{ id: 'alpha' }, { id: 'beta' }],
    listModels: async (provider) => (provider === 'alpha'
      ? [{ id: 'alpha-flash', name: 'Alpha Flash' }, { id: 'alpha-pro', name: 'Alpha Pro' }]
      : [{ id: 'beta-pro', name: 'Beta Pro' }]),
    resolveModelInfo: async () => ({}),
    resolveCallConfig: async (route) => route,
    stream: (req) => llmStreamBehavior(req),
  },
  subagents: {
    getProvider: (name) => (name === 'spawn' ? { capabilities: {} } : undefined),
    startActivation: (spec) => spawnBehavior(spec),
  },
  webServer: {
    register: (route) => {
      handler = route.handler
      return () => {}
    },
  },
}

apply(ctx)

async function rawRequest(method, path, body, remoteAddress = '127.0.0.1') {
  const payload = body === undefined ? '' : JSON.stringify(body)
  const req = {
    method,
    url: `/dsh-worker-profiles${path}`,
    socket: { remoteAddress },
    async *[Symbol.asyncIterator]() {
      if (payload) yield Buffer.from(payload, 'utf8')
    },
  }
  const state = { status: 0, body: null }
  const res = {
    writeHead(status) {
      state.status = status
    },
    end(chunk) {
      state.body = chunk ? JSON.parse(Buffer.from(chunk).toString('utf8')) : null
    },
  }
  await handler(req, res)
  return state
}

// 1. Security & HTTP error handling.
const nonLoopback = await rawRequest('GET', '/state', undefined, '192.168.1.50')
check('non-loopback request rejected with 403', nonLoopback.status === 403, String(nonLoopback.status))

const notFound = await rawRequest('GET', '/does-not-exist')
check('unknown route returns 404', notFound.status === 404, String(notFound.status))

const badOp = await rawRequest('POST', '/action', { op: 'profile.nope', payload: {} })
check('unknown action op returns 400', badOp.status === 400, String(badOp.status))

const badTpl = await rawRequest('POST', '/action', { op: 'profile.createTemplate', payload: { template: 'invalid' } })
check('unknown template returns 400', badTpl.status === 400, String(badTpl.status))

const badDelete = await rawRequest('POST', '/action', { op: 'profile.delete', payload: { id: 'missing-id' } })
check('delete missing profile returns 400', badDelete.status === 400, String(badDelete.status))

// 2. Host localization for templates (en vs it).
activeLocale = 'en'
const st0 = (await rawRequest('GET', '/state')).body
check('apiVersion is 3', st0.apiVersion === 3, String(st0.apiVersion))
check('default seeded profile is Developer', st0.profiles.length === 1 && st0.profiles[0].name === 'Developer')

activeLocale = 'it'
const stIt = (await rawRequest('POST', '/action', { op: 'profile.createTemplate', payload: { template: 'review' }, revision: st0.revision })).body
const itReview = stIt.profiles.find((p) => p.id !== st0.profiles[0].id)
check('italian locale localizes template description', String(itReview?.description || '').includes('sicurezza'), itReview?.description)

activeLocale = 'en'
const stEn = (await rawRequest('POST', '/action', { op: 'profile.createTemplate', payload: { template: 'review' }, revision: stIt.revision })).body
const enReview = stEn.profiles.find((p) => !stIt.profiles.some((b) => b.id === p.id))
check('english locale localizes template description', String(enReview?.description || '').includes('security'), enReview?.description)

activeLocale = 'zh'
const stZh = (await rawRequest('POST', '/action', { op: 'profile.createTemplate', payload: { template: 'review' }, revision: stEn.revision })).body
const zhReview = stZh.profiles.find((p) => !stEn.profiles.some((b) => b.id === p.id))
check('chinese locale localizes template description', String(zhReview?.description || '').includes('安全性'), zhReview?.description)
activeLocale = 'en'

// 3. Name clash on update rejected.
const clashAttempt = await rawRequest('POST', '/action', {
  op: 'profile.update',
  payload: { profile: { ...itReview, name: st0.profiles[0].name } },
  revision: stZh.revision,
})
check('renaming profile to existing name returns 400', clashAttempt.status === 400, String(clashAttempt.status))

// 4. worker_profile tool output before and after assignment.
const wpTool = tools.find((entry) => entry.name === 'worker_profile').tool
const wpNone = wpTool.execute({}, { agent: rootAgent })
check('worker_profile returns null when unassigned', wpNone.profile === null)

const stAssign = (await rawRequest('POST', '/action', {
  op: 'assign',
  payload: { scope: 'workspace', targetId: workspace.id, profileId: st0.profiles[0].id },
  revision: stZh.revision,
})).body
const wpActive = wpTool.execute({}, { agent: rootAgent })
check('worker_profile reports assigned profile and roles', wpActive.profile === 'Developer' && wpActive.roles.length === 4, JSON.stringify(wpActive))

// 5. readOnly tool restriction merges with custom deny and is ignored with preset.
const devProfile = JSON.parse(JSON.stringify(st0.profiles[0]))
devProfile.roles[0].readOnly = true
devProfile.roles[0].tools = { allow: [], deny: ['custom_dangerous_tool'] }
devProfile.roles[1].readOnly = true
devProfile.roles[1].preset = 'custom-preset'
const stRo = (await rawRequest('POST', '/action', {
  op: 'profile.update',
  payload: { profile: devProfile },
  revision: stAssign.revision,
})).body
listeners.get('agent/created')({ agent: rootAgent })
const roleRunTool = tools.filter((entry) => entry.agent === 'root-1' && entry.name === 'role_run').at(-1).tool

const origSpawn = spawnBehavior
spawnBehavior = async (spec) => {
  const child = makeAgent(spec.childId)
  agents.set(spec.childId, child)
  sessions.set(spec.childId, { id: spec.childId, header: { origin: 'subagent', parentSession: 'root-1' } })
  listeners.get('agent/created')({ agent: child })
  return origSpawn(spec)
}

await roleRunTool.execute({ role: 'planner', task: 'read-only plan' }, { agent: rootAgent, signal: new AbortController().signal })
const roRestrict = restricted.at(-1)?.policy?.deny || []
check('readOnly merges READ_ONLY_DENY_TOOLS with custom deny', roRestrict.includes('custom_dangerous_tool') && roRestrict.includes('write_file') && roRestrict.includes('edit_file') && roRestrict.includes('run_command') && roRestrict.includes('bash'), JSON.stringify(roRestrict))

const restrictCountBeforePreset = restricted.length
await roleRunTool.execute({ role: 'implementer', task: 'preset overrides readOnly' }, { agent: rootAgent, signal: new AbortController().signal })
check('preset role ignores readOnly tool restrictions', restricted.length === restrictCountBeforePreset)

// 6. runHistory statuses (ok, schema_mismatch, error) and 50-entry cap.
spawnBehavior = async (spec) => ({
  childId: spec.childId,
  name: spec.label,
  result: Promise.resolve({ structured: null }),
  dispose: async () => {},
})
await roleRunTool.execute({ role: 'planner', task: 'null schema result' }, { agent: rootAgent, signal: new AbortController().signal })

spawnBehavior = async () => { throw new Error('boom-spawn') }
let spawnThrew = false
try {
  await roleRunTool.execute({ role: 'tester', task: 'fail spawn' }, { agent: rootAgent, signal: new AbortController().signal })
} catch {
  spawnThrew = true
}
check('role_run rethrows activation errors', spawnThrew)

spawnBehavior = origSpawn
for (let i = 0; i < 55; i += 1) {
  await roleRunTool.execute({ role: 'tester', task: `run ${i}` }, { agent: rootAgent, signal: new AbortController().signal })
}
const stHist = (await rawRequest('GET', '/state')).body
check('runHistory is capped at 50 entries', stHist.runHistory.length === 50, String(stHist.runHistory.length))
check('runHistory newest entry is ok', stHist.runHistory[0]?.status === 'ok')

// Verify schema_mismatch and error were recorded before the cap pushed them out.
spawnBehavior = async (spec) => ({
  childId: spec.childId,
  name: spec.label,
  result: Promise.resolve({ structured: null }),
  dispose: async () => {},
})
await roleRunTool.execute({ role: 'planner', task: 'mismatch again' }, { agent: rootAgent, signal: new AbortController().signal })
spawnBehavior = async () => { throw new Error('boom-again') }
try { await roleRunTool.execute({ role: 'tester', task: 'err again' }, { agent: rootAgent, signal: new AbortController().signal }) } catch {}
const stHist2 = (await rawRequest('GET', '/state')).body
check('runHistory records error status', stHist2.runHistory[0]?.status === 'error' && String(stHist2.runHistory[0]?.error).includes('boom-again'), JSON.stringify(stHist2.runHistory[0]))
check('runHistory records schema_mismatch status', stHist2.runHistory[1]?.status === 'schema_mismatch', JSON.stringify(stHist2.runHistory[1]))
spawnBehavior = origSpawn

// 7. guardDelegation multi-route check.
const guardFn = guards[0]
const mixedDelegate = guardFn({
  name: 'delegate_with_policy',
  agent: rootAgent,
  arguments: {
    models: [
      { provider: 'alpha', model: 'alpha-pro' },
      { provider: 'evil', model: 'unauthorized' },
    ],
  },
})
check('guard denies delegate_with_policy if any model is outside profile', typeof mixedDelegate === 'string' && mixedDelegate.includes('unauthorized'), mixedDelegate)

// 8. generateProfile error & sanitization paths.
const genEmpty = await rawRequest('POST', '/generate', { description: '   ', provider: 'alpha', model: 'alpha-pro' })
check('generate rejects empty description', genEmpty.status === 400, String(genEmpty.status))

const genNoModel = await rawRequest('POST', '/generate', { description: 'build a CLI', provider: '', model: '' })
check('generate rejects missing model', genNoModel.status === 400, String(genNoModel.status))

llmStreamBehavior = async function* () {
  yield { type: 'text-delta', text: 'not json at all' }
  yield { type: 'finish', reason: { kind: 'stop' } }
}
const genBadJson = await rawRequest('POST', '/generate', { description: 'build a CLI', provider: 'alpha', model: 'alpha-pro' })
check('generate rejects non-JSON output', genBadJson.status === 400, String(genBadJson.status))

llmStreamBehavior = async function* () {
  yield { type: 'text-delta', text: '{"name":"EmptyRoles","roles":[]}' }
  yield { type: 'finish', reason: { kind: 'stop' } }
}
const genEmptyRoles = await rawRequest('POST', '/generate', { description: 'build a CLI', provider: 'alpha', model: 'alpha-pro' })
check('generate rejects empty roles array', genEmptyRoles.status === 400, String(genEmptyRoles.status))

llmStreamBehavior = async function* () {
  yield {
    type: 'text-delta',
    text: JSON.stringify({
      name: 'Oversized',
      description: 'desc',
      orchestrator: { provider: 'alpha', model: 'alpha-flash', effort: 'low', instructions: 'go' },
      roles: Array.from({ length: 20 }, (_, i) => ({
        name: `R${i}`,
        description: 'd',
        instructions: 'i',
        model: { provider: 'alpha', model: 'alpha-pro', effort: 'high' },
        outputSchema: i === 0 ? { type: 'array', items: { type: 'string' } } : null,
      })),
    }),
  }
  yield { type: 'finish', reason: { kind: 'stop' } }
}
const genOversized = await rawRequest('POST', '/generate', { description: 'big team', provider: 'alpha', model: 'alpha-pro' })
const oversizedProfile = genOversized.body?.profiles?.find((p) => p.id === genOversized.body?.profileId)
check('generate slices >16 roles to 16', oversizedProfile?.roles?.length === 16, String(oversizedProfile?.roles?.length))
check('generate drops non-object outputSchema', oversizedProfile?.roles?.[0]?.outputSchema === null)

// 9. runRoleTest error paths.
const testNoModel = await rawRequest('POST', '/test', { role: { name: 'NoModel', model: {} } })
check('role test rejects missing model', testNoModel.status === 400, String(testNoModel.status))

const testBadIds = await rawRequest('POST', '/test', { profileId: 'nope', roleId: 'nope' })
check('role test rejects unknown profile/role', testBadIds.status === 400, String(testBadIds.status))

llmStreamBehavior = async function* () {
  yield { type: 'text-delta', text: 'plain prose instead of json' }
  yield { type: 'finish', reason: { kind: 'stop' } }
}
const testBadSchema = await rawRequest('POST', '/test', {
  role: { name: 'Strict', model: { provider: 'alpha', model: 'alpha-pro' }, outputSchema: { type: 'object', required: ['answer'], properties: { answer: { type: 'string' } } } },
  sample: 'hi',
})
check('role test flags non-JSON answer when schema is set', testBadSchema.body?.schemaCheck?.checked === true && testBadSchema.body?.schemaCheck?.ok === false)

// 10. Hard limit: 40 profiles max enforced on create, duplicate, createTemplate, generate.
let cur = genOversized.body
while (cur.profiles.length < 40) {
  const res = await rawRequest('POST', '/action', { op: 'profile.create', payload: {}, revision: cur.revision })
  if (res.status !== 200) throw new Error(`unexpected failure while filling to 40: ${res.status} ${JSON.stringify(res.body)}`)
  cur = res.body
}
check('reached exactly 40 profiles', cur.profiles.length === 40, String(cur.profiles.length))

const create41 = await rawRequest('POST', '/action', { op: 'profile.create', payload: {}, revision: cur.revision })
check('41st profile.create rejected with 400', create41.status === 400, String(create41.status))

const dup41 = await rawRequest('POST', '/action', { op: 'profile.duplicate', payload: { id: cur.profiles[0].id }, revision: cur.revision })
check('41st profile.duplicate rejected with 400', dup41.status === 400, String(dup41.status))

const tpl41 = await rawRequest('POST', '/action', { op: 'profile.createTemplate', payload: { template: 'developer' }, revision: cur.revision })
check('41st profile.createTemplate rejected with 400', tpl41.status === 400, String(tpl41.status))

const gen41 = await rawRequest('POST', '/generate', { description: 'one too many', provider: 'alpha', model: 'alpha-pro' })
check('41st generate rejected with 400', gen41.status === 400, String(gen41.status))

// 11. Translation parity & placeholder checks across en, it, and zh.
function extractDict(source, constName) {
  const start = source.indexOf(`const ${constName} = {`)
  if (start < 0) throw new Error(`Missing ${constName}`)
  let depth = 0
  let inString = false
  let quote = ''
  let escaped = false
  let end = -1
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    const ch = source[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === quote) {
        inString = false
      }
      continue
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      inString = true
      quote = ch
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        end = i + 1
        break
      }
    }
  }
  if (end < 0) throw new Error(`Unterminated ${constName}`)
  return runInNewContext(`(${source.slice(source.indexOf('{', start), end)})`)
}

function checkDictParity(name, dicts) {
  const langs = ['en', 'it', 'zh']
  const baseKeys = Object.keys(dicts.en).sort()
  for (const lang of langs) {
    const keys = Object.keys(dicts[lang] || {}).sort()
    const missing = baseKeys.filter((k) => !Object.hasOwn(dicts[lang] || {}, k))
    const extra = keys.filter((k) => !Object.hasOwn(dicts.en, k))
    check(`${name}.${lang} has all keys`, missing.length === 0 && extra.length === 0, `missing=[${missing.join(',')}] extra=[${extra.join(',')}]`)
    const empty = keys.filter((k) => typeof dicts[lang][k] !== 'string' || !dicts[lang][k].trim())
    check(`${name}.${lang} has no empty translations`, empty.length === 0, empty.join(','))
    const badVars = []
    for (const key of baseKeys) {
      if (!Object.hasOwn(dicts[lang] || {}, key)) continue
      const varsOf = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',')
      if (varsOf(dicts.en[key]) !== varsOf(dicts[lang][key])) badVars.push(key)
    }
    check(`${name}.${lang} placeholders match en`, badVars.length === 0, badVars.join(','))
  }
}

const hostSrc = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
const clientSrc = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
checkDictParity('HOST_DICTS', extractDict(hostSrc, 'HOST_DICTS'))
checkDictParity('DICTS', extractDict(clientSrc, 'DICTS'))

for (const lang of ['en', 'it', 'zh']) {
  const meta = JSON.parse(readFileSync(new URL(`../locale/${lang}.json`, import.meta.url), 'utf8'))?.meta
  check(`locale/${lang}.json has title and description`, Boolean(meta?.title?.trim()) && Boolean(meta?.description?.trim()))
}

console.log('')
if (failures.length) {
  console.log(`${failures.length} failing check(s): ${failures.join('; ')}`)
  process.exit(1)
}
console.log('all regression checks passed')
