/**
 * Host half of `dsh-worker-profiles`.
 *
 * A global library of worker profiles: every profile holds named roles, each
 * with its own description, instructions, tool policy, context and model. A workspace
 * (project) selects one profile as its default; a single session may override
 * it. The active profile exposes its roles through one delegation tool,
 * `role_run`, so the model delegates by role instead of by model name.
 *
 * Global state lives in one JSON file under the DSH home; the Settings page
 * reads and edits it over a loopback HTTP API.
 */

import { randomUUID } from 'node:crypto'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, normalize, resolve, sep } from 'node:path'

export const name = 'worker-profiles'
// Only the services this plugin needs the moment it is activated are injected.
// Everything used later is read through `svc()`, so a reload that briefly leaves
// `agents`, `subagents` or `llm` inactive cannot fail the activation itself
// ("cannot get required service ... in inactive context").
export const inject = ['tools', 'systemPrompt', 'webServer']

/**
 * Route prefix served to the Settings page. It is versioned so a route left
 * behind by an earlier, failed activation of this plugin cannot block a later one.
 */
const API_PREFIX = '/dsh-worker-profiles'
/** File name inside the DSH home. */
const STATE_FILE = 'worker-profiles.json'
/** Tools that delegate without naming a worker role. */
const GENERIC_DELEGATION = new Set(['subagent', 'subagent_fork', 'delegate_with_policy', 'workflow'])
/** Prompt section order for the orchestrator guidance of the active profile. */
const ORCHESTRATOR_SECTION_ORDER = 10
/** Prompt section order for the team description. */
const TEAM_SECTION_ORDER = 11
/** Prompt section order for a pinned role inside a worker. */
const ROLE_SECTION_ORDER = 12
/** Largest serialized role output schema kept in the store (8 KB). */
const SCHEMA_LIMIT = 8 * 1024
/** Upper bounds that keep one profile readable by a model. */
const LIMITS = { profiles: 40, roles: 16, name: 80, roleName: 60, description: 1200, instructions: 6000, task: 40000, sample: 8000 }

/**
 * Disposers of the effects a pinned worker receives, keyed by Agent id. The map
 * is module-local because an Agent can outlive the activation that registered
 * on it: that activation must release its own registrations when it unloads.
 */
const pinnedComposers = new Map()

// ── state ───────────────────────────────────────────────────────────────────

/** Resolve the DSH home directory the same way the host does. */
function dshHome() {
  const fromEnv = process.env.DSH_HOME
  return fromEnv && fromEnv.trim() ? fromEnv : join(homedir(), '.dsh')
}

function statePath() {
  return join(dshHome(), STATE_FILE)
}

/**
 * Append the origin of a lifecycle failure so a stack that the UI only shows
 * as one line can be read back from `worker-profiles-error.log`.
 */
function logFailure(origin, error) {
  try {
    const line = `${new Date().toISOString()} [${origin}] ${error?.stack || error}\n\n`
    appendFileSync(join(dshHome(), 'worker-profiles-error.log'), line, 'utf8')
  } catch { /* logging must never change behaviour */ }
}

function emptyState() {
  return { version: 2, revision: 0, profiles: [], assignments: { workspaces: {}, sessions: {} } }
}

function text(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

/**
 * Keep an output schema only while it stays a small JSON object: a store the
 * model reads must not grow with an accidental oversized schema.
 */
function normalizeSchema(value, roleName) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  let serialized = ''
  try {
    serialized = JSON.stringify(value) || ''
  } catch {
    return null
  }
  if (!serialized || serialized.length > SCHEMA_LIMIT) {
    logFailure('schema', `Lo schema di output del ruolo "${roleName || '?'}" supera gli 8 KB: è stato ignorato.`)
    return null
  }
  return value
}

function normalizeRole(input, index) {
  const role = input && typeof input === 'object' ? input : {}
  const model = role.model && typeof role.model === 'object' ? role.model : {}
  const tools = role.tools && typeof role.tools === 'object' ? role.tools : {}
  const list = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim()).slice(0, 64) : [])
  return {
    id: typeof role.id === 'string' && role.id ? role.id : `role-${randomUUID()}`,
    order: Number.isFinite(role.order) ? role.order : index,
    name: text(role.name, LIMITS.roleName),
    description: text(role.description, LIMITS.description),
    instructions: typeof role.instructions === 'string' ? role.instructions.slice(0, LIMITS.instructions) : '',
    // A fork role inherits this conversation; a fresh role starts empty.
    context: role.context === 'fork' ? 'fork' : 'fresh',
    preset: text(role.preset, 160),
    outputSchema: normalizeSchema(role.outputSchema, typeof role.name === 'string' ? role.name : ''),
    model: {
      provider: text(model.provider, 120),
      model: text(model.model, 160),
      effort: text(model.effort, 40),
    },
    tools: { allow: list(tools.allow), deny: list(tools.deny) },
  }
}

function normalizeProfile(input) {
  const profile = input && typeof input === 'object' ? input : {}
  const roles = Array.isArray(profile.roles) ? profile.roles.slice(0, LIMITS.roles) : []
  const orchestrator = profile.orchestrator && typeof profile.orchestrator === 'object' ? profile.orchestrator : null
  return {
    id: typeof profile.id === 'string' && profile.id ? profile.id : `profile-${randomUUID()}`,
    revision: Number.isFinite(profile.revision) ? profile.revision : 1,
    name: text(profile.name, LIMITS.name),
    description: text(profile.description, LIMITS.description),
    orchestrator: orchestrator
      ? {
        provider: text(orchestrator.provider, 120),
        model: text(orchestrator.model, 160),
        effort: text(orchestrator.effort, 40),
        instructions: typeof orchestrator.instructions === 'string' ? orchestrator.instructions.slice(0, LIMITS.instructions) : '',
      }
      : null,
    roles: roles.map(normalizeRole).filter((role) => role.name),
  }
}

function normalizeState(input) {
  const state = input && typeof input === 'object' ? input : {}
  const assignments = state.assignments && typeof state.assignments === 'object' ? state.assignments : {}
  const map = (value) => {
    const out = {}
    if (value && typeof value === 'object') {
      for (const [key, target] of Object.entries(value)) if (typeof target === 'string' && target) out[key] = target
    }
    return out
  }
  const next = {
    // v2 adds the role context, preset and output schema plus the orchestrator
    // instructions. A v1 store passes through this same normalizer, so every new
    // field simply takes its default and the file is rewritten as v2.
    version: 2,
    revision: Number.isFinite(state.revision) ? state.revision : 0,
    profiles: Array.isArray(state.profiles) ? state.profiles.slice(0, LIMITS.profiles).map(normalizeProfile) : [],
    assignments: { workspaces: map(assignments.workspaces), sessions: map(assignments.sessions) },
  }
  return next
}

// ── host half ───────────────────────────────────────────────────────────────

/**
 * Register the worker-profile runtime.
 * @param ctx - the plugin context.
 */
export function apply(ctx) {
  /** In-memory authoritative copy of the store. */
  let state = load()
  /** Live per-Agent registrations, keyed by Agent id. */
  const perAgent = new Map()
  /** Role pinned to a reserved child id, consumed while the child is created. */
  const pinned = new Map()
  /** Serialized writes. */
  let writeChain = Promise.resolve()
  /** Cached model catalog. */
  let catalogCache = { at: 0, routes: [] }
  /** Seeding promise so two early requests do not create profiles twice. */
  let seeding = null
  /** Set while the plugin context is being disposed (HMR reload, unload). */
  let closed = false

  /**
   * Read a Host service without throwing: during a reload the context can be
   * inactive while an HTTP request or a queued listener still references it.
   */
  function svc(serviceName) {
    try {
      const value = ctx.get ? ctx.get(serviceName) : undefined
      if (value !== undefined && value !== null) return value
    } catch (error) {
      if (String(error?.message || '').includes('inactive context')) logFailure(`get:${serviceName}`, error)
    }
    try {
      const value = ctx[serviceName]
      if (value !== undefined && value !== null) return value
    } catch (error) {
      if (String(error?.message || '').includes('inactive context')) logFailure(`property:${serviceName}`, error)
    }
    return undefined
  }

  function load() {
    try {
      return normalizeState(JSON.parse(readFileSync(statePath(), 'utf8')))
    } catch {
      return emptyState()
    }
  }

  function persist(next) {
    const merged = normalizeState({ ...next, revision: (next.revision ?? state.revision) + 1 })
    writeChain = writeChain.then(async () => {
      mkdirSync(dirname(statePath()), { recursive: true })
      // Keep the previous file one step back, so a bad write or a destructive
      // edit in the Settings page can be recovered by hand.
      try {
        if (existsSync(statePath())) copyFileSync(statePath(), `${statePath()}.bak`)
      } catch (error) {
        ctx.logger?.warn?.(`worker-profiles: state backup failed: ${String(error)}`)
      }
      const tmp = `${statePath()}.tmp`
      writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf8')
      renameSync(tmp, statePath())
    }).catch((error) => {
      ctx.logger?.warn?.(`worker-profiles: state write failed: ${String(error)}`)
    })
    state = merged
    syncAll()
    return merged
  }

  // ── catalog ───────────────────────────────────────────────────────────────

  function authorizedRoutes() {
    try {
      const service = ctx.get?.('subagentModelSelection')
      if (!service || typeof service.allowedRoutes !== 'function') return undefined
      const routes = service.allowedRoutes()
      return Array.isArray(routes) ? routes : undefined
    } catch {
      return undefined
    }
  }

  function providerList() {
    try {
      const llm = svc('llm')
      if (!llm || typeof llm.listProviders !== 'function') return []
      return llm.listProviders().map((entry) => ({ id: entry.id, name: entry.name || entry.id }))
    } catch {
      return []
    }
  }

  /**
   * Which delegation backends the host offers right now. The Settings page greys
   * out a role context that cannot run, instead of failing at delegation time.
   */
  function providerAvailability() {
    try {
      const subagents = svc('subagents')
      return {
        spawn: Boolean(subagents?.getProvider?.('spawn')),
        fork: Boolean(subagents?.getProvider?.('fork')),
      }
    } catch {
      return { spawn: false, fork: false }
    }
  }

  async function catalog() {
    const now = Date.now()
    if (now - catalogCache.at < 30000 && catalogCache.routes.length) return catalogCache.routes
    const providers = providerList()
    const registered = new Set(providers.map((entry) => entry.id))
    const routes = authorizedRoutes()
    const found = new Map()
    const failures = []
    const timeout = (promise, ms) => Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
    ])
    const add = (provider, model, name, extra = {}) => {
      const key = `${provider}::${model}`
      const current = found.get(key)
      if (current) found.set(key, { ...current, ...extra, name: name || current.name })
      else found.set(key, { provider, model, name: name || model, authorized: false, available: 'unknown', ...extra })
    }

    if (routes && routes.length) {
      // The host authorized exactly these routes. They stay offered even when the
      // provider catalogue cannot be read: some providers answer the main call but
      // not the model listing, and a failed probe is not proof the model is unusable.
      for (const route of routes) {
        if (registered.has(route.provider)) add(route.provider, route.model, route.model, { authorized: true })
      }
    } else if (typeof svc('llm')?.listModels === 'function') {
      const llm = svc('llm')
      await Promise.all(providers.map(async (provider) => {
        try {
          const models = await timeout(llm.listModels(provider.id), 6000)
          for (const entry of models || []) {
            const id = entry?.id ?? entry?.model ?? entry?.name
            if (typeof id === 'string' && id) add(provider.id, id, entry?.name || id, { available: true })
          }
        } catch (error) {
          failures.push({ provider: provider.id, error: String(error?.message || error) })
        }
      }))
    }

    // Confirm what the catalogue did not list, without dropping it on failure.
    await Promise.all([...found.values()].filter((entry) => entry.available === 'unknown').map(async (entry) => {
      const llm = svc('llm')
      if (!llm || typeof llm.resolveModelInfo !== 'function') return
      try {
        const info = await timeout(llm.resolveModelInfo(entry.provider, entry.model), 2500)
        entry.name = info?.name || entry.name
        entry.available = true
      } catch { /* keep it selectable, flagged as unverified */ }
    }))

    const list = [...found.values()].sort((a, b) => (a.provider === b.provider ? a.model.localeCompare(b.model) : a.provider.localeCompare(b.provider)))
    catalogCache = { at: now, routes: list, failures }
    return list
  }

  // ── workspace and session resolution ──────────────────────────────────────

  function workspaces() {
    try {
      const registry = svc('workspaceRegistry')
      if (!registry || typeof registry.list !== 'function') return []
      return registry.list()
        .filter((workspace) => typeof workspace?.id === 'string' && typeof workspace?.path === 'string' && workspace.path)
        .map((workspace) => ({ id: workspace.id, path: workspace.path, title: String(workspace.title ?? '') }))
    } catch {
      return []
    }
  }

  function sessionOf(agent) {
    try {
      return svc('sessions')?.get?.(agent.id)
    } catch {
      return undefined
    }
  }

  function cwdOf(agent) {
    try {
      const session = sessionOf(agent)
      const cwd = session ? svc('workingDirectory')?.get?.(session) : undefined
      if (typeof cwd === 'string' && cwd) return cwd
    } catch { /* fall through */ }
    const options = agent?.options
    return typeof options?.cwd === 'string' && options.cwd ? options.cwd : process.cwd()
  }

  function samePath(a, b) {
    return normalize(resolve(a)).toLowerCase() === normalize(resolve(b)).toLowerCase()
  }

  function startsWithPath(child, parent) {
    const base = normalize(resolve(parent)).toLowerCase().replace(/[\\/]+$/, '')
    const target = normalize(resolve(child)).toLowerCase()
    return target === base || target.startsWith(base + sep) || target.startsWith(base + '/')
  }

  function workspaceFor(agent) {
    const cwd = cwdOf(agent)
    let best
    for (const workspace of workspaces()) {
      if (!startsWithPath(cwd, workspace.path)) continue
      if (!best || workspace.path.length > best.path.length) best = workspace
    }
    return best
  }

  function profileIdFor(agent, depth = 0) {
    if (!agent || depth > 4) return ''
    const own = state.assignments.sessions[agent.id]
    if (own && state.profiles.some((profile) => profile.id === own)) return own
    const session = sessionOf(agent)
    const header = session?.header
    if (header?.origin === 'subagent' && header.parentSession) {
      const parent = svc('agents')?.get?.(header.parentSession)
      if (parent) return profileIdFor(parent, depth + 1)
    }
    const workspace = workspaceFor(agent)
    const fromWorkspace = workspace ? state.assignments.workspaces[workspace.id] : ''
    if (fromWorkspace && state.profiles.some((profile) => profile.id === fromWorkspace)) return fromWorkspace
    return ''
  }

  function activeProfile(agent) {
    const id = profileIdFor(agent)
    return id ? state.profiles.find((profile) => profile.id === id) || null : null
  }

  // ── role naming ───────────────────────────────────────────────────────────

  function slug(value) {
    const base = String(value || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 28)
    return base || 'role'
  }

  function roleSlugs(profile) {
    const used = new Set()
    const names = new Map()
    for (const role of profile.roles) {
      const base = slug(role.name)
      let candidate = base
      let index = 2
      while (used.has(candidate)) candidate = `${base}_${index++}`
      used.add(candidate)
      names.set(role.id, candidate)
    }
    return names
  }

  /** How a role's model is shown to the model and in the Settings page. */
  function modelLabel(model) {
    return model && model.provider && model.model ? `${model.provider}/${model.model}` : 'non assegnato'
  }

  // ── model routes ──────────────────────────────────────────────────────────

  function routeKey(route) {
    return `${route.provider}::${route.model}`
  }

  function roleRoutes(profile) {
    return profile.roles
      .filter((role) => role.model && role.model.provider && role.model.model)
      .map((role) => ({ role, key: routeKey(role.model) }))
  }

  function requestedRoutes(args) {
    const routes = []
    if (!args || typeof args !== 'object') return routes
    if (typeof args.provider === 'string' && args.provider && typeof args.model === 'string' && args.model) {
      routes.push({ provider: args.provider, model: args.model })
    }
    if (Array.isArray(args.models)) {
      for (const entry of args.models) {
        if (entry && typeof entry.provider === 'string' && typeof entry.model === 'string' && entry.provider && entry.model) {
          routes.push({ provider: entry.provider, model: entry.model })
        }
      }
    }
    return routes
  }

  // ── per-agent composition ─────────────────────────────────────────────────

  function disposeAgent(agentId) {
    const held = perAgent.get(agentId)
    if (!held) return
    perAgent.delete(agentId)
    try {
      held.dispose()
    } catch (error) {
      ctx.logger?.warn?.(`worker-profiles: disposing ${agentId} failed: ${String(error)}`)
    }
  }

  /**
   * Build the one delegation tool of an agent. The role is chosen by slug and
   * carries its own model, context and preset: nothing of that is a tool input.
   */
  function buildRoleRunTool(profile) {
    const slugs = roleSlugs(profile)
    const lines = profile.roles.map((role) => {
      const marks = [
        role.outputSchema ? '[risultato JSON]' : '',
        role.context === 'fork' ? '[contesto: sessione]' : '',
      ].filter(Boolean).join(' ')
      return `- ${slugs.get(role.id)} — ${role.name}: ${role.description || 'nessuna descrizione'} [modello: ${modelLabel(role.model)}]${marks ? ` ${marks}` : ''}`
    })
    return {
      name: 'role_run',
      description: [
        `Ruoli worker del profilo attivo "${profile.name}": scegli il ruolo nel campo "role".`,
        'Ogni ruolo esegue sempre sul proprio modello: il modello non è modificabile da questa chiamata.',
        'Passa un compito autosufficiente e completo: il worker non vede questa conversazione.',
        ...lines,
      ].join('\n'),
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['role', 'task'],
        properties: {
          role: { type: 'string', enum: [...slugs.values()], description: 'Slug del ruolo worker da eseguire.' },
          task: { type: 'string', description: 'Compito autosufficiente per il worker: obiettivo, contesto, vincoli, formato atteso del risultato.' },
          description: { type: 'string', description: 'Etichetta breve del work item.' },
        },
      },
      isConcurrencySafe: () => true,
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(_args, value) {
          const row = value && typeof value === 'object' ? value : {}
          const head = `Worker ${row.role || '?'} (${row.provider || '?'}/${row.model || '?'}) → ${row.worker || '?'}`
          // A structured role answers inside this call, so its value must reach the
          // model in the rendered content: the canonical value alone is not shown.
          if (Object.hasOwn(row, 'result')) {
            const body = row.result === null || row.result === undefined
              ? 'Nessun risultato strutturato: il worker non ha prodotto un valore conforme allo schema.'
              : JSON.stringify(row.result, null, 2)
            return [{ type: 'text', text: `${head}\n${body}` }]
          }
          return [{ type: 'text', text: `${head}.` }]
        },
      },
      async execute(args, exec) {
        const caller = exec.agent
        if (!caller) throw new Error('Questo tool richiede un agente chiamante.')
        // The profile can be edited (or reassigned) while a delegation is being
        // prepared: resolve the slug against the copy that is active now.
        const current = activeProfile(caller)
        const live = roleSlugs(current || profile)
        const role = current ? current.roles.find((entry) => live.get(entry.id) === args?.role) : undefined
        if (!current || current.id !== profile.id || current.revision !== profile.revision || !role) {
          throw new Error('Il profilo attivo è cambiato: rileggi worker_profile e riprova.')
        }
        const task = typeof args?.task === 'string' ? args.task.trim() : ''
        if (!task) throw new Error('Il campo task è vuoto.')
        if (task.length > LIMITS.task) throw new Error('Il campo task è troppo lungo.')
        const model = role.model || {}
        if (!model.provider || !model.model) throw new Error(`Il ruolo "${role.name}" non ha un modello assegnato: scegline uno nella pagina Impostazioni → Profili worker.`)
        // A fork role is a child of this session; a fresh role starts empty.
        const backend = role.context === 'fork' ? 'fork' : 'spawn'
        const subagents = svc('subagents')
        if (!subagents?.getProvider?.(backend)) {
          throw new Error(`Il contesto di delega "${backend}" non è disponibile in questa installazione: scegli il contesto fresh nelle Impostazioni → Profili worker.`)
        }
        if (role.preset && backend === 'fork') throw new Error('Un preset richiede il contesto fresh: cambialo nelle Impostazioni del ruolo.')
        const llm = svc('llm')
        if (!llm || typeof llm.resolveCallConfig !== 'function') throw new Error('Il servizio dei modelli non è disponibile: il plugin si sta ricaricando, riprova.')
        const effort = model.effort ? { reasoningEffort: model.effort } : {}
        const agentOptions = await llm.resolveCallConfig({ provider: model.provider, model: model.model, ...effort }, exec.signal)
        // A role with a schema answers to this call only, so its structured
        // result can be handed back inside this tool result.
        const delivery = role.outputSchema ? 'caller' : 'parent'
        const childId = randomUUID()
        pinned.set(childId, { role, profileId: profile.id })
        try {
          const activation = await subagents.startActivation({
            childId,
            provider: backend,
            label: text(args?.description, 60) || role.name,
            delivery,
            signal: exec.signal,
            parent: caller,
            prompt: [{ type: 'text', text: task }],
            agentOptions,
            ...(role.outputSchema ? { outputSchema: role.outputSchema } : {}),
            ...(role.preset && backend === 'spawn' ? { agentPreset: role.preset } : {}),
          })
          const worker = activation.childId || childId
          const base = { worker, name: activation.name, role: role.name, provider: model.provider, model: model.model }
          if (delivery === 'parent') return base
          const result = await activation.result
          return { ...base, result: result?.structured ?? null }
        } finally {
          pinned.delete(childId)
        }
      },
    }
  }

  function syncAgent(agent) {
    disposeAgent(agent.id)
    const profile = activeProfile(agent)
    if (!profile || !agent.ctx) return
    // A pinned worker gets its role from `agent/created`; it does not receive the
    // team's delegation tool, so a worker cannot recursively fan out.
    if (pinned.has(agent.id)) return
    const dispose = agent.ctx.effect(() => {
      let drop = null
      try {
        drop = agent.ctx.tools.register(buildRoleRunTool(profile))
      } catch (error) {
        // A registration of the same name can survive when its disposer never ran
        // (a reload that replaced this instance mid-flight). Keep the older tool
        // and record the conflict instead of failing the whole sync.
        logFailure('syncAgent', error)
        ctx.logger?.warn?.(`worker-profiles: registering role_run failed: ${String(error)}`)
      }
      return () => {
        try {
          drop?.()
        } catch { /* already disposed with the agent */ }
      }
    })
    perAgent.set(agent.id, { dispose, profileId: profile.id, revision: profile.revision })
  }

  function syncAll() {
    for (const agent of svc('agents')?.list?.() ?? []) {
      const held = perAgent.get(agent.id)
      const profile = activeProfile(agent)
      const signature = profile ? `${profile.id}:${profile.revision}` : 'none'
      const current = held ? `${held.profileId}:${held.revision}` : 'none'
      if (signature !== current) syncAgent(agent)
    }
  }

  /** The role header a pinned worker starts from; also used by the test call. */
  function roleHeader(role) {
    const instructions = text(role.instructions, LIMITS.instructions)
    const header = `Sei il worker "${role.name}" di un profilo worker globale.\nCompiti del ruolo: ${role.description || role.name}.`
    return instructions ? `${header}\n\n${instructions}` : header
  }

  function composePinned(agent, role) {
    if (!agent.ctx) return []
    // A preset owns persona and tool composition: when the role names one, the
    // plugin adds neither a section nor a restriction, or the two would fight.
    if (role.preset) return []
    const disposers = []
    disposers.push(agent.ctx.effect(() => agent.ctx.systemPrompt.section({
      name: `worker-role:${role.id}`,
      order: ROLE_SECTION_ORDER,
      text: roleHeader(role),
    })))
    const allow = role.tools?.allow || []
    const deny = role.tools?.deny || []
    if (allow.length || deny.length) {
      disposers.push(agent.ctx.effect(() => agent.ctx.tools.restrict({ ...(allow.length ? { allow } : {}), ...(deny.length ? { deny } : {}) })))
    }
    return disposers
  }

  // ── prompt sections ───────────────────────────────────────────────────────

  function teamText(profile) {
    const slugs = roleSlugs(profile)
    const lines = profile.roles.map((role) => {
      return `- ${slugs.get(role.id)} — ${role.name}: ${role.description || 'nessuna descrizione'} [modello: ${modelLabel(role.model)}]`
    })
    const orchestrator = profile.orchestrator && profile.orchestrator.provider && profile.orchestrator.model
      ? `\nModello suggerito per l'orchestratore in questo workspace: ${profile.orchestrator.provider}/${profile.orchestrator.model}.`
      : ''
    return [
      `## Profilo worker attivo: ${profile.name}`,
      profile.description ? profile.description : '',
      'I ruoli seguenti sono definiti globalmente dall\'utente e valgono per questo workspace: non ridefinirli per progetto.',
      ...lines,
      orchestrator,
      '',
      'Delega con il tool `role_run` scegliendo il ruolo nel campo "role": ogni ruolo esegue sempre sul modello assegnato.',
      `Le deleghe generiche (${[...GENERIC_DELEGATION].join(', ')}) sono accettate solo quando nominano lo stesso modello di un ruolo; altrimenti vengono rifiutate.`,
    ].filter(Boolean).join('\n')
  }

  ctx.systemPrompt.section({
    name: 'worker-profiles',
    order: TEAM_SECTION_ORDER,
    text: (assembly) => {
      try {
        const session = assembly?.session
        if (!session) return ''
        const header = session.header
        if (header?.origin === 'subagent') return ''
        const agent = svc('agents')?.get?.(session.id)
        if (!agent) return ''
        const profile = activeProfile(agent)
        return profile ? teamText(profile) : ''
      } catch (error) {
        logFailure('prompt', error)
        return ''
      }
    },
  })

  /**
   * Guidance the profile gives to the orchestrating session itself. It is text
   * the user wrote for this profile, so it only appears where that profile is
   * active and never inside a worker (a subagent does not orchestrate).
   */
  ctx.systemPrompt.section({
    name: 'worker-orchestrator',
    order: ORCHESTRATOR_SECTION_ORDER,
    text: (assembly) => {
      try {
        const session = assembly?.session
        if (!session) return ''
        if (session.header?.origin === 'subagent') return ''
        const agent = svc('agents')?.get?.(session.id)
        const profile = agent ? activeProfile(agent) : null
        const orchestrator = profile?.orchestrator
        const instructions = orchestrator ? text(orchestrator.instructions, LIMITS.instructions) : ''
        if (!orchestrator || !instructions) return ''
        const lines = [instructions]
        if (orchestrator.provider && orchestrator.model) {
          lines.push(`Modello orchestratore consigliato per questo profilo: ${orchestrator.provider}/${orchestrator.model}.`)
        }
        const options = agent?.options
        const liveProvider = typeof options?.provider === 'string' ? options.provider : ''
        const liveModel = typeof options?.model === 'string'
          ? options.model
          : typeof options?.model?.model === 'string' ? options.model.model : ''
        if (liveProvider && liveModel && (liveProvider !== orchestrator.provider || liveModel !== orchestrator.model)) {
          lines.push(`Stai girando su ${liveProvider}/${liveModel}: il modello consigliato è solo un suggerimento.`)
        }
        return lines.join('\n')
      } catch (error) {
        logFailure('orchestrator', error)
        return ''
      }
    },
  })

  // ── read tool ─────────────────────────────────────────────────────────────

  ctx.tools.register({
    name: 'worker_profile',
    description: 'Read the worker profile active for this session: its roles (slug, name, tasks, model, context) plus the orchestrator settings, and whether it comes from the workspace default or a session override. Does not change anything.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        const row = value && typeof value === 'object' ? value : {}
        if (!row.profile) return [{ type: 'text', text: row.reason || 'Nessun profilo worker attivo per questa sessione.' }]
        const lines = (row.roles || []).map((role) => `- ${role.slug} — ${role.name}: ${role.description || '-'} [${role.provider}/${role.model}]${role.structured ? ' [JSON]' : ''}`)
        return [{ type: 'text', text: [`Profilo: ${row.profile} (${row.source})`, ...lines].join('\n') }]
      },
    },
    execute(_args, exec) {
      const agent = exec.agent
      const profile = agent ? activeProfile(agent) : null
      const providers = providerAvailability()
      if (!profile) return { profile: null, reason: 'Nessun profilo worker è assegnato a questo workspace o a questa sessione.', roles: [], providers }
      const slugs = roleSlugs(profile)
      const workspace = agent ? workspaceFor(agent) : undefined
      const source = state.assignments.sessions[agent.id] ? 'override di sessione' : `default del workspace${workspace ? ` ${workspace.title || workspace.path}` : ''}`
      return {
        profile: profile.name,
        profileId: profile.id,
        revision: profile.revision,
        source,
        orchestrator: {
          provider: profile.orchestrator?.provider || '',
          model: profile.orchestrator?.model || '',
          instructions: profile.orchestrator?.instructions || '',
        },
        providers,
        roles: profile.roles.map((role) => ({
          slug: slugs.get(role.id),
          name: role.name,
          description: role.description,
          provider: role.model?.provider || '',
          model: role.model?.model || '',
          effort: role.model?.effort || '',
          context: role.context || 'fresh',
          structured: Boolean(role.outputSchema),
          preset: role.preset || '',
        })),
      }
    },
  })

  // ── enforcement ───────────────────────────────────────────────────────────

  ctx.tools.guard((exec) => {
    try {
      if (!GENERIC_DELEGATION.has(exec.name)) return undefined
      const agent = exec.agent
      if (!agent) return undefined
      const profile = activeProfile(agent)
      if (!profile) return undefined
      return guardDelegation(profile, exec)
    } catch (error) {
      logFailure('guard', error)
      return undefined
    }
  })

  function guardDelegation(profile, exec) {
    // A worker is already a delegation result: it must finish its task instead
    // of fanning out further, and it was never given `role_run` to do so.
    if (sessionOf(exec.agent)?.header?.origin === 'subagent') {
      return 'Sei un worker: non puoi delegare ad altri agenti. Esegui il compito ricevuto o riporta al padre ciò che ti manca.'
    }
    const slugs = [...roleSlugs(profile).values()]
    const allowed = new Set(roleRoutes(profile).map((entry) => entry.key))
    const routes = requestedRoutes(exec.arguments)
    const fanOut = exec.name === 'workflow'
      ? ' workflow resta disabilitato con un profilo attivo: per il fan-out invoca più role_run nello stesso passo.'
      : ''
    if (!routes.length) {
      return `Il profilo worker "${profile.name}" è attivo: delega con role_run scegliendo uno di questi ruoli (${slugs.join(', ')}) invece di "${exec.name}". Una delega generica è accettata solo nominando lo stesso modello di un ruolo.${fanOut}`
    }
    const rejected = routes.filter((route) => !allowed.has(routeKey(route)))
    if (rejected.length) {
      const first = rejected[0]
      return `Il modello ${first.provider}/${first.model} non è assegnato a nessun ruolo del profilo "${profile.name}". Usa role_run con uno di questi ruoli (${slugs.join(', ')}) oppure cambia il profilo dalla pagina Impostazioni → Profili worker.${fanOut}`
    }
    return undefined
  }

  // ── agent lifecycle ───────────────────────────────────────────────────────

  ctx.on('agent/created', (payload) => {
    const agent = payload?.agent
    if (!agent) return
    const pin = pinned.get(agent.id)
    if (pin) {
      try {
        pinnedComposers.set(agent.id, composePinned(agent, pin.role) || [])
      } catch (error) {
        ctx.logger?.warn?.(`worker-profiles: role composition failed: ${String(error)}`)
      }
      return
    }
    try {
      syncAgent(agent)
    } catch (error) {
      logFailure('agent/created', error)
      ctx.logger?.warn?.(`worker-profiles: registering role tools failed: ${String(error)}`)
    }
  })

  ctx.on('agent/disposed', (payload) => {
    const agent = payload?.agent
    if (!agent) return
    disposeAgent(agent.id)
    // A finished worker keeps no entry: its own context teardown already ran the
    // disposers, and the map must not grow with dead ids.
    const disposers = pinnedComposers.get(agent.id)
    if (!disposers) return
    pinnedComposers.delete(agent.id)
    for (const dispose of disposers) {
      try {
        dispose()
      } catch { /* the agent context already removed it */ }
    }
  })

  // Existing agents at load time.
  for (const agent of svc('agents')?.list?.() ?? []) {
    try {
      syncAgent(agent)
    } catch { /* ignore */ }
  }

  // A reload can activate this plugin before the agent registry is available
  // again, so the initial sync is retried a few times instead of being lost.
  ctx.effect(() => {
    const timers = [300, 1200, 4000].map((delay) => setTimeout(() => {
      try {
        syncAll()
      } catch { /* ignore */ }
    }, delay))
    for (const timer of timers) {
      if (typeof timer.unref === 'function') timer.unref()
    }
    return () => {
      for (const timer of timers) clearTimeout(timer)
    }
  })

  // ── profiles ──────────────────────────────────────────────────────────────

  function emptyRole(order) {
    return normalizeRole({ name: `Ruolo ${order + 1}`, description: '', instructions: '', model: {}, tools: {} }, order)
  }

  function findProfile(id) {
    return state.profiles.find((profile) => profile.id === id)
  }

  function validateProfile(input) {
    const profile = normalizeProfile(input)
    if (!profile.name) throw new Error('Il nome del profilo è obbligatorio.')
    if (!profile.roles.length) throw new Error('Un profilo deve avere almeno un ruolo.')
    const seen = new Set()
    for (const role of profile.roles) {
      if (!role.name) throw new Error('Ogni ruolo deve avere un nome.')
      const key = role.name.toLowerCase()
      if (seen.has(key)) throw new Error(`Nome di ruolo duplicato: ${role.name}`)
      seen.add(key)
    }
    return profile
  }

  function uniqueProfileName(base) {
    const taken = new Set(state.profiles.map((profile) => profile.name.toLowerCase()))
    if (!taken.has(base.toLowerCase())) return base
    let index = 2
    while (taken.has(`${base} ${index}`.toLowerCase())) index += 1
    return `${base} ${index}`
  }

  async function seedIfEmpty() {
    if (state.profiles.length) return
    if (seeding) return seeding
    seeding = (async () => {
      const routes = await catalog()
      const pick = (index) => routes[index % Math.max(routes.length, 1)] || { provider: '', model: '' }
      const first = pick(0)
      const second = pick(1)
      const role = (roleName, description, instructions, model) => normalizeRole({ name: roleName, description, instructions, model, tools: { allow: [], deny: [] } }, 0)
      const researcher = normalizeProfile({
        name: 'Ricercatore',
        description: 'Ricerca bibliografica e sintesi: pianificazione, raccolta di fonti, script di supporto, revisione.',
        orchestrator: first.provider ? { provider: first.provider, model: first.model, effort: '' } : null,
        roles: [
          role('Planner', 'Scompone la domanda di ricerca in step verificabili con criteri di done.', 'Prima di proporre passi, elenca assunzioni e rischi. Restituisci un piano numerato, conciso, con dipendenze e criteri di accettazione.', first),
          role('Researcher', 'Cerca paper e conoscenza utile, cita fonti verificabili.', 'Distingui sempre evidenza diretta, inferenza e ipotesi. Cita titolo, anno, venue o URL per ogni affermazione importante.', second),
          role('Coder', 'Scrive ed esegue script per dati, parsing, grafici e simulazioni.', 'Consegna script eseguibili, con comandi di esecuzione e output atteso. Segnala dipendenze e limiti dei dati.', second),
          role('Reviewer', 'Verifica coerenza logica, copertura e qualità delle fonti.', 'Elenca difetti concreti con gravità e correzione proposta. Non riscrivere il lavoro: giudicalo.', first),
        ],
      })
      const developer = normalizeProfile({
        name: 'Sviluppatore',
        description: 'Implementazione di funzionalità con piano, codice, test e revisione.',
        orchestrator: second.provider ? { provider: second.provider, model: second.model, effort: '' } : null,
        roles: [
          role('Planner', 'Definisce step, file toccati e criteri di accettazione.', 'Produci un piano eseguibile con ordine delle modifiche e comandi di verifica.', first),
          role('Implementer', 'Scrive il codice richiesto rispettando lo stile del repository.', 'Modifica solo i file necessari, mantieni le convenzioni esistenti e riporta il diff essenziale.', second),
          role('Tester', 'Esegue test e verifica i comportamenti dichiarati.', 'Esegui i test pertinenti, riporta comandi, esito e log degli errori. Non dichiarare successo senza output.', first),
        ],
      })
      const next = normalizeState({
        ...state,
        profiles: [researcher, developer],
        assignments: state.assignments,
      })
      persist(next)
      ctx.logger?.info?.('worker-profiles: seeded sample profiles')
    })().finally(() => {
      seeding = null
    })
    return seeding
  }

  function applyOp(op, payload, revision) {
    if (typeof revision === 'number' && Number.isFinite(revision) && revision !== state.revision) {
      const error = new Error('Lo stato è cambiato nel frattempo: ricarica la pagina e riprova.')
      error.code = 'REVISION'
      throw error
    }
    switch (op) {
      case 'profile.create': {
        const profile = validateProfile({ name: uniqueProfileName(text(payload?.name, LIMITS.name) || 'Nuovo profilo'), roles: [emptyRole(0)] })
        return persist({ ...state, profiles: [...state.profiles, profile] })
      }
      case 'profile.duplicate': {
        const source = findProfile(payload?.id)
        if (!source) throw new Error('Profilo non trovato.')
        const copy = normalizeProfile({
          ...source,
          id: `profile-${randomUUID()}`,
          revision: 1,
          name: uniqueProfileName(`${source.name} copia`),
          roles: source.roles.map((role) => ({ ...role, id: `role-${randomUUID()}` })),
        })
        const index = state.profiles.findIndex((profile) => profile.id === source.id)
        const profiles = [...state.profiles]
        profiles.splice(index + 1, 0, copy)
        return persist({ ...state, profiles })
      }
      case 'profile.update': {
        const incoming = validateProfile(payload?.profile)
        const existing = findProfile(incoming.id)
        if (!existing) throw new Error('Profilo non trovato.')
        const clash = state.profiles.some((profile) => profile.id !== incoming.id && profile.name.toLowerCase() === incoming.name.toLowerCase())
        if (clash) throw new Error(`Esiste già un profilo chiamato "${incoming.name}".`)
        const updated = { ...incoming, revision: existing.revision + 1 }
        return persist({ ...state, profiles: state.profiles.map((profile) => (profile.id === updated.id ? updated : profile)) })
      }
      case 'profile.delete': {
        const id = text(payload?.id, 120)
        if (!findProfile(id)) throw new Error('Profilo non trovato.')
        const clean = (map) => Object.fromEntries(Object.entries(map).filter(([, value]) => value !== id))
        return persist({
          ...state,
          profiles: state.profiles.filter((profile) => profile.id !== id),
          assignments: { workspaces: clean(state.assignments.workspaces), sessions: clean(state.assignments.sessions) },
        })
      }
      case 'assign': {
        const scope = payload?.scope === 'session' ? 'sessions' : 'workspaces'
        const targetId = text(payload?.targetId, 200)
        if (!targetId) throw new Error('Destinazione mancante.')
        const profileId = text(payload?.profileId, 120)
        if (profileId && !findProfile(profileId)) throw new Error('Profilo non trovato.')
        const map = { ...state.assignments[scope] }
        if (profileId) map[targetId] = profileId
        else delete map[targetId]
        return persist({ ...state, assignments: { ...state.assignments, [scope]: map } })
      }
      default:
        throw new Error(`Operazione sconosciuta: ${op}`)
    }
  }

  // ── HTTP API ──────────────────────────────────────────────────────────────

  function isLoopback(req) {
    const address = req.socket?.remoteAddress || ''
    return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1' || address.startsWith('::ffff:127.')
  }

  function sendJson(res, status, payload) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8')
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(body.length),
      'cache-control': 'no-store',
    })
    res.end(body)
  }

  async function readBody(req, limit = 512 * 1024) {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > limit) throw new Error('Corpo della richiesta troppo grande.')
      chunks.push(chunk)
    }
    if (!chunks.length) return {}
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      throw new Error('Corpo della richiesta non è JSON valido.')
    }
  }

  async function stateView(url) {
    await seedIfEmpty()
    const sessionId = url.searchParams.get('sessionId') || ''
    const agents = svc('agents')
    const agent = sessionId ? agents?.get?.(sessionId) : undefined
    const workspace = agent ? workspaceFor(agent) : undefined
    const models = await catalog()
    const liveSessions = (agents?.list?.() ?? []).map((entry) => {
      const session = sessionOf(entry)
      const header = session?.header
      const ws = workspaceFor(entry)
      return {
        id: entry.id,
        origin: header?.origin || 'root',
        workspaceId: ws?.id || '',
        workspaceTitle: ws?.title || ws?.path || '',
      }
    }).filter((entry) => entry.origin !== 'subagent')
    return {
      revision: state.revision,
      profiles: state.profiles,
      assignments: state.assignments,
      workspaces: workspaces(),
      sessions: liveSessions,
      models,
      providers: providerAvailability(),
      catalogFailures: catalogCache.failures || [],
      catalogRestricted: Boolean((authorizedRoutes() || []).length),
      activeProfileId: agent ? profileIdFor(agent) : '',
      sessionId,
      workspaceId: workspace?.id || '',
      statePath: statePath(),
    }
  }

  /**
   * Run one sample prompt on a role's model without creating a worker. It uses a
   * live root session as the call context and streams the answer back to the
   * Settings page so the user can check the role header before delegating.
   */
  async function runRoleTest(body) {
    const profile = findProfile(text(body?.profileId, 120))
    if (!profile) throw new Error('Profilo non trovato.')
    const role = profile.roles.find((entry) => entry.id === text(body?.roleId, 120))
    if (!role) throw new Error('Ruolo non trovato.')
    if (!role.model?.provider || !role.model?.model) throw new Error(`Il ruolo "${role.name}" non ha un modello assegnato: scegline uno nella pagina Impostazioni → Profili worker.`)
    const llm = svc('llm')
    if (!llm || typeof llm.stream !== 'function') throw new Error('Il servizio dei modelli non è disponibile: riprova tra un istante.')
    const sample = (typeof body?.sample === 'string' ? body.sample.trim() : '').slice(0, LIMITS.sample)
      || 'Descrivi in tre righe cosa faresti per questo compito.'
    // The call needs a session to bill and trace against: any live root session.
    const live = (svc('agents')?.list?.() ?? []).find((entry) => sessionOf(entry)?.header?.origin !== 'subagent')
    if (!live) throw new Error('Nessuna sessione attiva: apri una sessione e riprova.')
    const signal = AbortSignal.timeout(45000)
    const startedAt = Date.now()
    let out = ''
    let finish = ''
    try {
      const stream = await llm.stream({
        provider: role.model.provider,
        model: role.model.model,
        sessionId: live.id,
        purpose: 'worker-profile-test',
        signal,
        system: roleHeader(role),
        messages: [{ role: 'user', content: [{ type: 'text', text: sample }] }],
      })
      for await (const chunk of stream) {
        if (!chunk || typeof chunk !== 'object') continue
        if (chunk.type === 'text-delta') {
          const piece = typeof chunk.text === 'string' ? chunk.text : typeof chunk.delta === 'string' ? chunk.delta : ''
          if (piece && out.length < LIMITS.sample) out = (out + piece).slice(0, LIMITS.sample)
          continue
        }
        if (chunk.type === 'finish') {
          finish = typeof chunk.finishReason === 'string' ? chunk.finishReason : 'finish'
          break
        }
      }
    } catch (error) {
      if (signal.aborted || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw new Error('Prova scaduta: il provider non ha risposto in tempo.')
      }
      throw error
    }
    return { text: out, finish, provider: role.model.provider, model: role.model.model, elapsedMs: Date.now() - startedAt }
  }

  /** HTTP handler for the Settings page; the route is registered once per process. */
  const routeHandler = async (req, res) => {
    if (closed) {
      sendJson(res, 503, { error: 'Il plugin si sta ricaricando: riprova tra un istante.' })
      return
    }
    if (!isLoopback(req)) {
      sendJson(res, 403, { error: 'Solo accesso locale.' })
      return
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const route = url.pathname.slice(API_PREFIX.length) || '/'
    try {
      if (route === '/state' && req.method === 'GET') {
        // A manual reload must not replay the cached catalogue.
        if (url.searchParams.get('refresh')) catalogCache = { at: 0, routes: [], failures: [] }
        sendJson(res, 200, await stateView(url))
        return
      }
      if (route === '/action' && req.method === 'POST') {
        const body = await readBody(req)
        const next = await applyOp(body?.op, body?.payload, body?.revision)
        sendJson(res, 200, await stateView(url))
        void next
        return
      }
      if (route === '/test' && req.method === 'POST') {
        const body = await readBody(req)
        sendJson(res, 200, await runRoleTest(body))
        return
      }
      sendJson(res, 404, { error: `Route sconosciuta: ${route}` })
    } catch (error) {
      logFailure('http', error)
      const status = error?.code === 'REVISION' ? 409 : 400
      sendJson(res, status, { error: String(error?.message || error) })
    }
  }

  // A reload activates this plugin while the instance it replaces may still own
  // the route, and registering it twice fails with "duplicate prefix route".
  // The first instance therefore owns the route, and every later instance only
  // publishes its handler: a request always reaches the instance that is alive.
  const routeSymbol = Symbol.for('dsh-worker-profiles.route')
  const routeHolder = globalThis[routeSymbol] ?? (globalThis[routeSymbol] = { handler: null, dispose: null })
  routeHolder.handler = routeHandler
  if (!routeHolder.dispose) {
    try {
      routeHolder.dispose = ctx.webServer.register({
        kind: 'prefix',
        path: API_PREFIX,
        handler: (req, res) => {
          const active = routeHolder.handler
          if (!active) {
            sendJson(res, 503, { error: 'Il plugin si sta ricaricando: riprova tra un istante.' })
            return
          }
          return active(req, res)
        },
      })
    } catch (error) {
      // A route with this prefix already exists (an instance that failed to
      // unload). Never fail the activation for it: the page reports the status.
      logFailure('route', error)
      routeHolder.dispose = null
    }
  }

  ctx.effect(() => () => {
    closed = true
    // Everything this activation registered on an Agent must be released here:
    // a stale instance would otherwise keep role tools and pinned sections alive.
    for (const id of [...perAgent.keys()]) {
      try {
        disposeAgent(id)
      } catch (error) {
        ctx.logger?.warn?.(`worker-profiles: disposing ${id} failed: ${String(error)}`)
      }
    }
    for (const [id, disposers] of [...pinnedComposers.entries()]) {
      pinnedComposers.delete(id)
      for (const dispose of disposers || []) {
        try {
          dispose()
        } catch (error) {
          ctx.logger?.warn?.(`worker-profiles: disposing the pinned role of ${id} failed: ${String(error)}`)
        }
      }
    }
    if (routeHolder.handler !== routeHandler) return
    routeHolder.handler = null
    // Let a replacing instance publish its handler before dropping the route.
    const timer = setTimeout(() => {
      if (routeHolder.handler) return
      try {
        routeHolder.dispose?.()
      } catch { /* already gone */ }
      routeHolder.dispose = null
    }, 2000)
    if (typeof timer.unref === 'function') timer.unref()
  })

  ctx.logger?.info?.(`worker-profiles: state at ${statePath()}`)
}

/** Read the store without starting the plugin. */
export function readStore() {
  try {
    return normalizeState(JSON.parse(readFileSync(join(dshHome(), STATE_FILE), 'utf8')))
  } catch {
    return emptyState()
  }
}

/** Whether a state file already exists. */
export function hasStore() {
  return existsSync(statePath())
}
