/**
 * In-process harness for the host half: drives the real plugin with stubbed
 * DSH services, so the store, the HTTP API, the single role tool and the
 * delegation guard are exercised without a running GUI.
 *
 * Run: node test/harness.mjs
 */

import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'worker-profiles-'))

const { apply } = await import('../index.js')

const calls = { tools: [], spawns: [], sections: [], restricts: [], requests: [], disposedSections: [] }
let guardFn = null
let handler = null
/** Providers the stubbed subagent registry exposes; the fork test flips `fork`. */
const available = { spawn: true, fork: false }

const wsRoot = join(tmpdir(), 'dsh-demo-ws')
const workspace = { id: 'ws-1', path: wsRoot, title: 'demo' }
const session = { id: 'session-1', header: { origin: 'root', cwd: wsRoot } }
const structuredValue = { plan: 'piano strutturato' }

function makeAgent(id, extra = {}) {
  return {
    id,
    options: { cwd: wsRoot },
    ctx: {
      effect: (fn) => fn(),
      tools: {
        register: (tool) => {
          calls.tools.push({ agent: id, name: tool.name, description: tool.description, tool })
          return () => {}
        },
        restrict: (filter) => {
          calls.restricts.push({ agent: id, filter })
          return () => {}
        },
      },
      systemPrompt: {
        section: (section) => {
          calls.sections.push({ agent: id, name: section.name, text: section.text })
          return () => {
            calls.disposedSections.push({ agent: id, name: section.name })
          }
        },
      },
    },
    ...extra,
  }
}

const agents = new Map()
const sessions = new Map()

const ctx = {
  logger: { info: () => {}, warn: (m) => console.warn('WARN', m) },
  get: (key) => {
    if (key === 'workspaceRegistry') return { list: () => [workspace] }
    if (key === 'subagentModelSelection') return { allowedRoutes: () => undefined }
    return undefined
  },
  effect: (fn) => fn(),
  on: (event, fn) => {
    calls[`on:${event}`] = fn
    return () => {}
  },
  tools: {
    register: (tool) => {
      calls.tools.push({ agent: 'root', name: tool.name, description: tool.description, tool })
      return () => {}
    },
    guard: (fn) => {
      guardFn = fn
      return () => {}
    },
  },
  agents: {
    list: () => [...agents.values()],
    get: (id) => agents.get(id),
  },
  sessions: { get: (id) => sessions.get(id) },
  workingDirectory: { get: (s) => s?.header?.cwd },
  systemPrompt: {
    section: (section) => {
      calls.sections.push({ agent: 'root', name: section.name, text: section.text })
      return () => {}
    },
  },
  llm: {
    listProviders: () => [{ id: 'alpha' }, { id: 'beta' }],
    listModels: async (provider) => (provider === 'alpha'
      ? [{ id: 'alpha-big', name: 'Alpha Big' }, { id: 'alpha-small', name: 'Alpha Small' }]
      : [{ id: 'beta-one', name: 'Beta One' }]),
    resolveModelInfo: async (provider, model) => ({ name: `${provider}/${model}` }),
    resolveCallConfig: async (route) => ({ provider: route.provider, model: route.model, outputTokens: 8000 }),
    async *stream() {
      yield { type: 'text-delta', text: 'risposta di prova' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  },
  subagents: {
    getProvider: (name) => (available[name]
      ? { name, capabilities: { agentOptions: true, agentPreset: name === 'spawn', outputSchema: true, depthLimit: true }, continuable: true }
      : undefined),
    startActivation: async (spec) => {
      calls.spawns.push(spec)
      return { childId: spec.childId, name: 'worker-1', result: Promise.resolve({ structured: structuredValue }), dispose: async () => {} }
    },
  },
  webServer: {
    register: (route) => {
      handler = route.handler
      calls.requests.push({ path: route.path, kind: route.kind })
      return () => {}
    },
  },
}

apply(ctx)

/** Fake Node request/response pair. */
function makeReq(method, url, body) {
  return {
    method,
    url,
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body))
    },
  }
}

function makeRes() {
  const state = { status: 0, body: null, headers: null }
  return {
    state,
    writeHead(status, headers) {
      state.status = status
      state.headers = headers
    },
    end(buffer) {
      state.body = JSON.parse(Buffer.from(buffer).toString('utf8'))
    },
  }
}

async function request(method, path, body) {
  const res = makeRes()
  await handler(makeReq(method, `/dsh-worker-profiles${path}`, body), res)
  if (res.state.status >= 400) throw new Error(`${method} ${path} -> ${res.state.status}: ${res.state.body?.error}`)
  return res.state.body
}

const failures = []
function check(label, condition, detail) {
  if (condition) {
    console.log(`ok   ${label}`)
  } else {
    failures.push(label)
    console.log(`FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

// 1. Seeding, catalog and provider availability.
const initial = await request('GET', '/state')
check('default developer profile seeded', initial.profiles.length === 1 && initial.profiles[0].name === 'Developer', `got ${initial.profiles.length}`)
check('role models use available models', initial.profiles[0].roles.every((role) => role.model.provider && role.model.model))
check('workspace listed', initial.workspaces.length === 1 && initial.workspaces[0].id === 'ws-1')
check('route registered as prefix', calls.requests[0]?.path === '/dsh-worker-profiles' && calls.requests[0]?.kind === 'prefix')
check('worker_profile tool registered', calls.tools.some((tool) => tool.name === 'worker_profile'))
check('providers reported in state', initial.providers?.spawn === true && initial.providers?.fork === false, JSON.stringify(initial.providers))
check('apiVersion reported in state', initial.apiVersion === 3, String(initial.apiVersion))
check('migrated roles carry the new defaults', initial.profiles[0].roles.every((role) => role.context === 'fresh' && role.preset === ''), JSON.stringify(initial.profiles[0].roles[0]))

// 2. Create, duplicate, update (including the new role fields).
const created = await request('POST', '/action', { op: 'profile.create', payload: {}, revision: initial.revision })
const fresh = created.profiles.find((profile) => !initial.profiles.some((before) => before.id === profile.id))
check('create adds one empty profile with a role', Boolean(fresh) && fresh.roles.length === 1)

const duplicated = await request('POST', '/action', { op: 'profile.duplicate', payload: { id: initial.profiles[0].id }, revision: created.revision })
const copy = duplicated.profiles.find((profile) => !created.profiles.some((before) => before.id === profile.id))
check('duplicate copies name and roles', Boolean(copy) && copy.roles.length === initial.profiles[0].roles.length, copy?.name)
check('duplicate gets distinct role ids', copy && copy.roles.every((role, index) => role.id !== initial.profiles[0].roles[index].id))

const edited = JSON.parse(JSON.stringify(copy))
edited.name = 'Ricercatore2'
edited.orchestrator = { provider: 'alpha', model: 'alpha-big', effort: '', instructions: 'Pianifica prima di delegare.' }
edited.roles[0].model = { provider: 'beta', model: 'beta-one', effort: 'high' }
edited.roles[0].outputSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['plan'],
  properties: { plan: { type: 'string' } },
}
edited.roles.push({
  id: 'role-extra',
  order: 9,
  name: 'Extra',
  description: 'ruolo aggiuntivo',
  instructions: 'fai X',
  model: { provider: 'alpha', model: 'alpha-small', effort: '' },
  context: 'fork',
  preset: '',
  outputSchema: null,
  tools: { allow: [], deny: ['subagent'] },
})
const updated = await request('POST', '/action', { op: 'profile.update', payload: { profile: edited }, revision: duplicated.revision })
const saved = updated.profiles.find((profile) => profile.id === copy.id)
check('update renames and adds a role', saved.name === 'Ricercatore2' && saved.roles.length === copy.roles.length + 1)
check('update keeps the chosen model', saved.roles[0].model.provider === 'beta' && saved.roles[0].model.model === 'beta-one')
check('structured role keeps its schema', saved.roles[0].outputSchema?.type === 'object')
check('fork role keeps its context', saved.roles.at(-1).context === 'fork')
check('orchestrator keeps its instructions', saved.orchestrator?.instructions === 'Pianifica prima di delegare.')
check('revision increases', updated.revision > duplicated.revision)
check('previous state is backed up', existsSync(join(process.env.DSH_HOME, 'worker-profiles.json.bak')))

// 3. Stale revision is refused.
const stale = makeRes()
await handler(makeReq('POST', '/dsh-worker-profiles/action', { op: 'profile.create', payload: {}, revision: 0 }), stale)
check('stale revision returns 409', stale.state.status === 409, String(stale.state.status))

// 4. A profile assignment exposes exactly one role tool with a role enum.
const agent = makeAgent('session-1')
agents.set('session-1', agent)
sessions.set('session-1', session)
const assigned = await request('POST', '/action', { op: 'assign', payload: { scope: 'workspace', targetId: 'ws-1', profileId: saved.id }, revision: updated.revision })
check('workspace assignment stored', assigned.assignments.workspaces['ws-1'] === saved.id)

calls.tools.length = 0
const reloadedAgent = makeAgent('session-2')
agents.set('session-2', reloadedAgent)
sessions.set('session-2', { id: 'session-2', header: { origin: 'root', cwd: join(wsRoot, 'sub') } })
calls['on:agent/created']({ agent: reloadedAgent })
const registered = calls.tools.filter((tool) => tool.agent === 'session-2')
check('one delegation tool registered', registered.length === 1 && registered[0].name === 'role_run', registered.map((tool) => tool.name).join(','))
const toolDefinition = registered[0]?.tool
const roleEnum = toolDefinition?.parameters?.properties?.role?.enum || []
check('role enum lists every role', roleEnum.length === saved.roles.length, roleEnum.join(','))
check('tool description names the roles', saved.roles.every((role) => String(toolDefinition?.description || '').includes(role.name)))

// 5. Prompt sections: team and orchestrator.
const team = calls.sections.find((entry) => entry.name === 'worker-profiles')
const teamText = typeof team?.text === 'function' ? team.text({ session: sessions.get('session-2') }) : ''
check('team section names the profile and role_run', teamText.includes(saved.name) && teamText.includes('role_run'), teamText.slice(0, 140))
const childTeam = typeof team?.text === 'function' ? team.text({ session: { id: 'child', header: { origin: 'subagent' } } }) : 'x'
check('subagent sessions get no team section', childTeam === '')

const orchestrator = calls.sections.find((entry) => entry.name === 'worker-orchestrator')
check('orchestrator section registered', Boolean(orchestrator))
const orchestratorText = typeof orchestrator?.text === 'function' ? orchestrator.text({ session: sessions.get('session-2') }) : ''
check('orchestrator section carries its instructions', orchestratorText.includes('Pianifica prima di delegare.'), orchestratorText.slice(0, 140))
const orchestratorChild = typeof orchestrator?.text === 'function' ? orchestrator.text({ session: { id: 'child', header: { origin: 'subagent' } } }) : 'x'
check('subagent sessions get no orchestrator section', orchestratorChild === '')

// 6. Guard: generic delegation and worker scope.
const guardMismatch = guardFn({ name: 'subagent', agent: reloadedAgent, arguments: { provider: 'gamma', model: 'gamma-one' } })
check('guard denies a model outside the profile', typeof guardMismatch === 'string' && guardMismatch.includes('role_run'), guardMismatch)
const guardMatch = guardFn({ name: 'subagent', agent: reloadedAgent, arguments: { provider: 'beta', model: 'beta-one' } })
check('guard allows a role model', guardMatch === undefined, String(guardMatch))
const guardSilent = guardFn({ name: 'subagent', agent: reloadedAgent, arguments: {} })
check('guard denies a route-less generic delegation', typeof guardSilent === 'string')
const guardWorkflow = guardFn({ name: 'workflow', agent: reloadedAgent, arguments: { script: 'agent("x")' } })
check('workflow refusal explains the fan-out alternative', typeof guardWorkflow === 'string' && guardWorkflow.includes('role_run'), guardWorkflow)
const guardOther = guardFn({ name: 'bash', agent: reloadedAgent, arguments: {} })
check('guard ignores non-delegation tools', guardOther === undefined)

const workerAgent = makeAgent('worker-1')
agents.set('worker-1', workerAgent)
sessions.set('worker-1', { id: 'worker-1', header: { origin: 'subagent', parentSession: 'session-2' } })
const guardWorker = guardFn({ name: 'subagent', agent: workerAgent, arguments: {} })
check('worker refusal does not advertise role tools', typeof guardWorker === 'string' && !guardWorker.includes('role_run'), guardWorker)

// 7. Text role: asynchronous parent delivery.
const structuredRole = saved.roles[0]
const textRoleIndex = saved.roles.findIndex((entry, idx) => idx > 0 && !entry.outputSchema)
const textRole = saved.roles[textRoleIndex]
const structuredSlug = roleEnum[0]
const textSlug = roleEnum[textRoleIndex]
const textValue = await toolDefinition.execute({ role: textSlug, task: 'scrivi lo stato dell arte' }, { agent: reloadedAgent, signal: new AbortController().signal })
let spawn = calls.spawns.at(-1)
check('text role uses its own model', spawn?.agentOptions?.provider === textRole.model.provider && spawn?.agentOptions?.model === textRole.model.model, JSON.stringify(spawn?.agentOptions))
check('text role reserves the child id upfront', typeof spawn?.childId === 'string' && spawn.childId.length > 0)
check('text role returns immediately with its identity', Boolean(textValue?.worker) && textValue.role === textRole.name, JSON.stringify(textValue))
check('text role reports back to the parent', spawn?.delivery === 'parent', spawn?.delivery)
check('text role passes no output schema', spawn?.outputSchema === undefined, JSON.stringify(spawn?.outputSchema))

// 8. Structured role: the caller waits for the validated value.
const structuredValueBack = await toolDefinition.execute({ role: structuredSlug, task: 'produci un piano' }, { agent: reloadedAgent, signal: new AbortController().signal })
spawn = calls.spawns.at(-1)
check('structured role uses caller delivery', spawn?.delivery === 'caller', spawn?.delivery)
check('structured role passes its schema', spawn?.outputSchema?.type === 'object', JSON.stringify(spawn?.outputSchema))
check('structured value reaches the caller', JSON.stringify(structuredValueBack?.result) === JSON.stringify(structuredValue), JSON.stringify(structuredValueBack?.result))

// 9. Fork context: refused while the backend is absent, honoured when present.
const forkSlug = roleEnum[roleEnum.length - 1]
let forkError = ''
try {
  await toolDefinition.execute({ role: forkSlug, task: 'riprendi il lavoro' }, { agent: reloadedAgent, signal: new AbortController().signal })
} catch (error) {
  forkError = String(error?.message || error)
}
check('fork role fails clearly without the backend', forkError.includes('fork'), forkError)
available.fork = true
await toolDefinition.execute({ role: forkSlug, task: 'riprendi il lavoro' }, { agent: reloadedAgent, signal: new AbortController().signal })
spawn = calls.spawns.at(-1)
check('fork role uses the fork backend', spawn?.provider === 'fork', spawn?.provider)

// 9b. A role that names a preset delegates persona and tools to that preset.
const withPreset = JSON.parse(JSON.stringify(saved))
withPreset.roles[textRoleIndex].preset = 'standard'
const presetState = await request('POST', '/action', { op: 'profile.update', payload: { profile: withPreset }, revision: assigned.revision })
// A profile edit re-registers the tool on the live agent, which is how the model
// always sees the current revision.
calls['on:agent/created']({ agent: reloadedAgent })
const presetTool = calls.tools.filter((entry) => entry.agent === 'session-2' && entry.name === 'role_run').at(-1).tool
let presetChildId = ''
const startForPreset = ctx.subagents.startActivation
ctx.subagents.startActivation = async (spec) => {
  presetChildId = spec.childId
  const child = makeAgent(spec.childId)
  agents.set(spec.childId, child)
  sessions.set(spec.childId, { id: spec.childId, header: { origin: 'subagent', parentSession: 'session-2' } })
  calls['on:agent/created']({ agent: child })
  return startForPreset(spec)
}
await presetTool.execute({ role: textSlug, task: 'task' }, { agent: reloadedAgent, signal: new AbortController().signal })
ctx.subagents.startActivation = startForPreset
spawn = calls.spawns.at(-1)
check('preset role passes the preset to the backend', spawn?.agentPreset === 'standard', JSON.stringify(spawn?.agentPreset))
check(
  'preset role adds no plugin persona',
  !calls.sections.some((entry) => entry.agent === presetChildId && String(entry.name).startsWith('worker-role:')),
  JSON.stringify(calls.sections.filter((entry) => entry.agent === presetChildId).map((entry) => entry.name)),
)

// 10. Pinned child composition and disposal.
calls.disposedSections.length = 0
let pinnedChildId = ''
const originalStart = ctx.subagents.startActivation
ctx.subagents.startActivation = async (spec) => {
  pinnedChildId = spec.childId
  const child = makeAgent(spec.childId)
  agents.set(spec.childId, child)
  sessions.set(spec.childId, { id: spec.childId, header: { origin: 'subagent', parentSession: 'session-2' } })
  calls['on:agent/created']({ agent: child })
  return originalStart(spec)
}
await presetTool.execute({ role: structuredSlug, task: 'task' }, { agent: reloadedAgent, signal: new AbortController().signal })
ctx.subagents.startActivation = originalStart
const childRole = calls.sections.find((entry) => entry.agent === pinnedChildId)
check('pinned child receives its role instructions', Boolean(childRole) && String(typeof childRole.text === 'function' ? childRole.text({}) : childRole.text).includes(structuredRole.name))
check('pinned child gets no delegation tool', !calls.tools.some((tool) => tool.agent === pinnedChildId && tool.name === 'role_run'))
calls['on:agent/disposed']({ agent: agents.get(pinnedChildId) })
check('disposing the worker releases its role section', calls.disposedSections.some((entry) => entry.agent === pinnedChildId), JSON.stringify(calls.disposedSections))

// 11. Role test route: one direct model call, no worker.
const tested = await request('POST', '/test', { profileId: saved.id, roleId: saved.roles[0].id, sample: 'ciao' })
check('role test returns the model answer', String(tested?.text || '').includes('risposta di prova'), JSON.stringify(tested))
check('role test reports the model', tested?.provider === saved.roles[0].model.provider && tested?.model === saved.roles[0].model.model, JSON.stringify(tested))

// 12. Session override wins over the workspace default, then delete cleans up.
const second = await request('POST', '/action', { op: 'profile.duplicate', payload: { id: saved.id }, revision: presetState.revision })
const secondCopy = second.profiles.find((profile) => !assigned.profiles.some((before) => before.id === profile.id))
await request('POST', '/action', { op: 'assign', payload: { scope: 'session', targetId: 'session-2', profileId: secondCopy.id }, revision: second.revision })
const overridden = await request('GET', '/state?sessionId=session-2')
check('session override reported as active', overridden.activeProfileId === secondCopy.id, overridden.activeProfileId)

const deleted = await request('POST', '/action', { op: 'profile.delete', payload: { id: saved.id }, revision: overridden.revision })
check('delete removes the profile', !deleted.profiles.some((profile) => profile.id === saved.id))
check('delete clears its workspace assignment', deleted.assignments.workspaces['ws-1'] === undefined)

// 13. Validation guards: preset + fork rejected, >16 roles rejected.
const badPreset = {
  ...secondCopy,
  roles: [{ ...secondCopy.roles[0], preset: 'coder-preset', context: 'fork' }],
}
let presetForkErr = ''
try {
  await request('POST', '/action', { op: 'profile.update', payload: { profile: badPreset }, revision: deleted.revision })
} catch (error) {
  presetForkErr = String(error?.message || error)
}
check('preset with fork context is rejected on save', presetForkErr.includes('400'), presetForkErr)

const tooManyRoles = {
  ...secondCopy,
  roles: Array.from({ length: 17 }, (_, i) => ({ ...secondCopy.roles[0], id: `r-${i}`, name: `Role ${i}` })),
}
let limitErr = ''
try {
  await request('POST', '/action', { op: 'profile.update', payload: { profile: tooManyRoles }, revision: deleted.revision })
} catch (error) {
  limitErr = String(error?.message || error)
}
check('more than 16 roles is rejected on save', limitErr.includes('400'), limitErr)

// 14. Role test supports draft role and forwards reasoningEffort.
let seenEffort = ''
const origStream = ctx.llm.stream
ctx.llm.stream = async function* (req) {
  seenEffort = req.reasoningEffort || ''
  yield* origStream(req)
}
const draftTested = await request('POST', '/test', {
  role: { name: 'Draft', model: { provider: 'alpha', model: 'alpha-big', effort: 'high' }, instructions: 'draft instr' },
  sample: 'test draft',
})
ctx.llm.stream = origStream
check('role test supports unsaved draft role', String(draftTested?.text || '').includes('risposta di prova'), JSON.stringify(draftTested))
check('role test forwards reasoningEffort', seenEffort === 'high', seenEffort)

// 15. Disposing a session clears its session assignment.
const tempAgent = makeAgent('session-temp')
agents.set('session-temp', tempAgent)
sessions.set('session-temp', { id: 'session-temp', header: { origin: 'root', cwd: workspace.path } })
await request('POST', '/action', { op: 'assign', payload: { scope: 'session', targetId: 'session-temp', profileId: secondCopy.id }, revision: deleted.revision })
calls['on:agent/disposed']({ agent: tempAgent })
await new Promise((resolve) => setTimeout(resolve, 60))
const afterDispose = await request('GET', '/state')
check('disposing session clears its session override', afterDispose.assignments.sessions['session-temp'] === undefined, JSON.stringify(afterDispose.assignments.sessions))

// 16. Generate profile from description via LLM (handles markdown fences and invalid model fallback).
ctx.llm.stream = async function* () {
  yield {
    type: 'text-delta',
    text: '```json\n' + JSON.stringify({
      name: 'ISCA CPU Research',
      description: 'Ricerca CPU per ISCA',
      orchestrator: { provider: 'alpha', model: 'alpha-small', effort: 'low', instructions: 'Delega subito' },
      roles: [
        { name: 'Architect', description: 'Progetta microarchitettura', instructions: 'Ragiona su IPC', model: { provider: 'fake', model: 'non-existent', effort: 'high' }, context: 'fresh', outputSchema: { type: 'object', properties: { idea: { type: 'string' } } } },
        { name: 'SimCoder', description: 'Modifica simulatore', instructions: 'Scrivi C++', model: { provider: 'beta', model: 'beta-one', effort: 'medium' }, context: 'fresh', outputSchema: null },
        { name: 'SimCoder', description: 'Secondo ruolo duplicato', instructions: 'Testa', model: { provider: 'alpha', model: 'alpha-small', effort: 'low' }, context: 'fresh', outputSchema: null },
      ],
    }) + '\n```',
  }
  yield { type: 'finish', reason: { kind: 'stop' } }
}
const generated = await request('POST', '/generate', {
  description: 'devo inventare qualcosa in ambito cpu per pubblicare su ISCA',
  provider: 'alpha',
  model: 'alpha-big',
})
ctx.llm.stream = origStream
const genProfile = generated.profiles.find((entry) => entry.id === generated.profileId)
check('generate creates and selects a new profile', Boolean(genProfile) && genProfile.name === 'ISCA CPU Research', JSON.stringify(genProfile?.name))
check('generate falls back invalid model to generator model', genProfile?.roles?.[0]?.model?.provider === 'alpha' && genProfile?.roles?.[0]?.model?.model === 'alpha-big', JSON.stringify(genProfile?.roles?.[0]?.model))
check('generate keeps valid catalog model', genProfile?.roles?.[1]?.model?.provider === 'beta' && genProfile?.roles?.[1]?.model?.model === 'beta-one', JSON.stringify(genProfile?.roles?.[1]?.model))
check('generate deduplicates duplicate role names', genProfile?.roles?.[2]?.name === 'SimCoder 2', JSON.stringify(genProfile?.roles?.map((r) => r.name)))

// 17. Creating from classic developer template appends alongside existing ones without deleting them.
const beforeTplCount = generated.profiles.length
const withTemplate = await request('POST', '/action', { op: 'profile.createTemplate', payload: { template: 'developer' }, revision: generated.revision })
const tplProfile = withTemplate.profiles.find((p) => !generated.profiles.some((before) => before.id === p.id))
check('template developer appends without deleting existing ones', withTemplate.profiles.length === beforeTplCount + 1 && withTemplate.profiles.some((p) => p.id === genProfile.id), `${beforeTplCount} -> ${withTemplate.profiles.length}`)
check('template developer has classic roles', Boolean(tplProfile) && tplProfile.roles.length === 4 && tplProfile.roles.some((r) => r.name === 'Implementer'), JSON.stringify(tplProfile?.roles?.map((r) => r.name)))

// 18. Additional templates: review, research, writing.
const withReview = await request('POST', '/action', { op: 'profile.createTemplate', payload: { template: 'review' }, revision: withTemplate.revision })
const reviewTpl = withReview.profiles.find((p) => !withTemplate.profiles.some((before) => before.id === p.id))
check('template review created with read-only roles', Boolean(reviewTpl) && reviewTpl.roles.length === 3 && reviewTpl.roles.every((r) => r.readOnly === true))

const withResearch = await request('POST', '/action', { op: 'profile.createTemplate', payload: { template: 'research' }, revision: withReview.revision })
const researchTpl = withResearch.profiles.find((p) => !withReview.profiles.some((before) => before.id === p.id))
check('template research created', Boolean(researchTpl) && researchTpl.roles.length === 4)

const withWriting = await request('POST', '/action', { op: 'profile.createTemplate', payload: { template: 'writing' }, revision: withResearch.revision })
const writingTpl = withWriting.profiles.find((p) => !withResearch.profiles.some((before) => before.id === p.id))
check('template writing created', Boolean(writingTpl) && writingTpl.roles.length === 4)

// 19. role test validates outputSchema (pass and fail).
ctx.llm.stream = async function* () {
  yield { type: 'text-delta', text: '{"plan":"ok"}' }
  yield { type: 'finish', reason: { kind: 'stop' } }
}
const schemaPass = await request('POST', '/test', {
  role: { name: 'PlanCheck', model: { provider: 'alpha', model: 'alpha-big' }, outputSchema: { type: 'object', required: ['plan'], properties: { plan: { type: 'string' } } } },
  sample: 'plan',
})
check('role test reports schemaCheck ok for valid JSON', schemaPass?.schemaCheck?.checked === true && schemaPass?.schemaCheck?.ok === true, JSON.stringify(schemaPass?.schemaCheck))

ctx.llm.stream = async function* () {
  yield { type: 'text-delta', text: '{"wrong":1}' }
  yield { type: 'finish', reason: { kind: 'stop' } }
}
const schemaFail = await request('POST', '/test', {
  role: { name: 'PlanCheck', model: { provider: 'alpha', model: 'alpha-big' }, outputSchema: { type: 'object', required: ['plan'], properties: { plan: { type: 'string' } } } },
  sample: 'plan',
})
ctx.llm.stream = origStream
check('role test reports schemaCheck failure when required field missing', schemaFail?.schemaCheck?.checked === true && schemaFail?.schemaCheck?.ok === false, JSON.stringify(schemaFail?.schemaCheck))

// 20. runHistory is populated from role_run executions.
check('runHistory records role_run executions', Array.isArray(withWriting.runHistory) && withWriting.runHistory.length >= 2, JSON.stringify(withWriting.runHistory))

console.log('')
if (failures.length) {
  console.log(`${failures.length} failing check(s): ${failures.join('; ')}`)
  process.exit(1)
}
console.log('all harness checks passed')
