/**
 * Component-level render test for the Settings page.
 *
 * Runs the real `client.js` module against the real host half (with stubbed DSH
 * services) using a small synchronous React substitute. It proves that the page
 * renders the profile list, the role editor and the assignment tables from live
 * data, and that its actions reach the host API.
 *
 * Run: node test/render.mjs
 */

import { readFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'worker-profiles-render-'))

const { apply } = await import('../index.js')

// ── stubbed DSH host ────────────────────────────────────────────────────────

const workspace = { id: 'ws-1', path: 'D:\\work\\demo', title: 'demo' }
const agents = new Map()
const sessions = new Map()
let handler = null

const ctx = {
  logger: { info: () => {}, warn: () => {} },
  get: (key) => (key === 'workspaceRegistry'
    ? { list: () => [workspace] }
    : key === 'subagentModelSelection' ? { allowedRoutes: () => undefined } : undefined),
  effect: (fn) => fn(),
  on: () => () => {},
  tools: { register: () => () => {}, guard: () => () => {} },
  agents: { list: () => [...agents.values()], get: (id) => agents.get(id) },
  sessions: { get: (id) => sessions.get(id) },
  workingDirectory: { get: (session) => session?.header?.cwd },
  systemPrompt: { section: () => () => {} },
  locale: { getLocale: () => ({ id: 'it' }) },
  llm: {
    listProviders: () => [{ id: 'alpha' }, { id: 'beta' }],
    listModels: async (provider) => (provider === 'alpha'
      ? [{ id: 'alpha-big', name: 'Alpha Big' }, { id: 'alpha-small', name: 'Alpha Small' }]
      : [{ id: 'beta-one', name: 'Beta One' }]),
    resolveModelInfo: async () => ({}),
    resolveCallConfig: async (route) => route,
    async *stream(req) {
      if (req?.purpose === 'worker-profile-generate') {
        yield {
          type: 'text-delta',
          text: JSON.stringify({
            name: 'CPU ISCA Team',
            description: 'Team generato per ISCA',
            orchestrator: { provider: 'alpha', model: 'alpha-small', effort: 'low', instructions: 'Delega' },
            roles: [
              { name: 'CPU Architect', description: 'Ideazione', instructions: 'Analizza', model: { provider: 'alpha', model: 'alpha-big', effort: 'high' }, context: 'fresh', outputSchema: null },
            ],
          }),
        }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      yield { type: 'text-delta', text: 'risposta di prova' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  },
  subagents: {
    getProvider: () => ({ capabilities: {} }),
    startActivation: async () => ({ childId: 'c', name: 'c', result: Promise.resolve({}), dispose: async () => {} }),
  },
  webServer: {
    register: (route) => {
      handler = route.handler
      return () => {}
    },
  },
}

apply(ctx)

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

async function hostRequest(method, path, body) {
  const res = makeRes()
  await handler(makeReq(method, `/dsh-worker-profiles${path}`, body), res)
  if (res.state.status >= 400) throw new Error(`${res.state.status}: ${res.state.body?.error}`)
  return res.state.body
}

// ── tiny React substitute ───────────────────────────────────────────────────

const HOOKS = {
  states: new Map(),
  effects: new Map(),
  dirty: false,
  path: '',
  index: 0,
  pending: [],
}

function element(type, props, children) {
  const flat = []
  const push = (child) => {
    if (child === null || child === undefined || child === false || child === true) return
    if (Array.isArray(child)) {
      for (const item of child) push(item)
      return
    }
    flat.push(child)
  }
  for (const child of children) push(child)
  return { type, props: props || {}, children: flat }
}

const React = {
  createElement: (type, props, ...children) => element(type, props, children),
  useState(initial) {
    const key = `${HOOKS.path}#${HOOKS.index++}`
    if (!HOOKS.states.has(key)) HOOKS.states.set(key, { value: typeof initial === 'function' ? initial() : initial })
    const slot = HOOKS.states.get(key)
    const set = (next) => {
      const value = typeof next === 'function' ? next(slot.value) : next
      if (!Object.is(value, slot.value)) {
        slot.value = value
        HOOKS.dirty = true
      }
    }
    return [slot.value, set]
  },
  useMemo(factory) {
    return factory()
  },
  useEffect(fn) {
    const key = `${HOOKS.path}#${HOOKS.index++}`
    if (!HOOKS.effects.has(key)) {
      HOOKS.effects.set(key, true)
      HOOKS.pending.push(fn)
    }
  },
}

function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children || []).map(textOf).join('')
}

function render(node, path, output) {
  if (node === null || node === undefined || node === false) return
  if (Array.isArray(node)) {
    node.forEach((child, index) => render(child, `${path}/${index}`, output))
    return
  }
  if (typeof node !== 'object') return
  if (typeof node.type === 'function') {
    // Instances of the same component are distinct. A React key identifies a list
    // item stably across renders; without one, the position in the tree is used.
    const keyed = node.props?.key
    const componentPath = keyed !== undefined && keyed !== null
      ? `${node.type.name || 'anon'}:${keyed}`
      : `${path}/${node.type.name || 'anon'}`
    const previous = HOOKS.path
    const previousIndex = HOOKS.index
    HOOKS.path = componentPath
    HOOKS.index = 0
    const rendered = node.type({ ...node.props, children: node.children })
    HOOKS.path = previous
    HOOKS.index = previousIndex
    render(rendered, componentPath, output)
    return
  }
  output.push({ type: node.type, props: node.props || {}, children: node.children || [] })
  node.children.forEach((child, index) => render(child, `${path}/${node.type}[${index}]`, output))
}

function findButton(nodes, label) {
  return nodes.find((node) => node.type === 'button' && textOf(node).trim() === label)
}

function findSelect(nodes) {
  return nodes.find((node) => node.type === 'select')
}

// ── run the real client module ──────────────────────────────────────────────

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
let registration = null
const requestUrls = []
const sandbox = {
  window: {
    __ModuleLoader__: {
      load: (definition) => {
        registration = definition
      },
    },
    confirm: () => true,
  },
  document: { baseURI: 'http://127.0.0.1:4742/' },
  fetch: async (url, options) => {
    requestUrls.push(String(url))
    const parsed = new URL(String(url))
    const route = parsed.pathname.replace(/^\/dsh-worker-profiles/, '') || '/state'
    const method = options?.method || 'GET'
    const body = options?.body ? JSON.parse(options.body) : undefined
    if (method === 'GET') {
      const data = await hostRequest('GET', `${route}${parsed.search}`)
      return { ok: true, status: 200, json: async () => data }
    }
    try {
      const data = await hostRequest('POST', route, body)
      return { ok: true, status: 200, json: async () => data }
    } catch (error) {
      return { ok: false, status: 400, json: async () => ({ error: error.message }) }
    }
  },
  console,
  setTimeout,
  URL,
  JSON,
  Math,
  Object,
  Array,
  String,
  Number,
  Promise,
}

runInNewContext(source, sandbox)

const failures = []
function check(label, condition, detail) {
  if (condition) console.log(`ok   ${label}`)
  else {
    failures.push(label)
    console.log(`FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

check('client module registers an id', registration?.id === 'dsh-worker-profiles', registration?.id)

const registrations = []
const clientCtx = {
  locale: {
    getLocale: () => ({ id: 'it' }),
    register: () => () => {},
  },
  slots: {
    inject: (_key, callback) => {
      callback()
      return () => {}
    },
    register: (options, component) => {
      registrations.push({ name: options.name, id: options.id, component })
      return () => {}
    },
  },
}

const clientApi = registration.factory((specifier) => {
  if (specifier === 'react') return React
  throw new Error(`unexpected module: ${specifier}`)
})
clientApi.apply(clientCtx)
const pageComponent = registrations.find((entry) => entry.name === 'settings.section')?.component
const heroComponent = registrations.find((entry) => entry.name === 'conversation.hero.options')?.component
const headerComponent = registrations.find((entry) => entry.name === 'conversation.session.header.utilities')?.component
const overlayComponent = registrations.find((entry) => entry.name === 'shell.overlay')?.component
check('page registered into settings.section', typeof pageComponent === 'function')
check('selector registered into conversation.hero.options', typeof heroComponent === 'function')
check('header icon registered into conversation.session.header.utilities', typeof headerComponent === 'function')
check('menu registered into shell.overlay', typeof overlayComponent === 'function')
check('composer model menu left untouched', !registrations.some((entry) => entry.name === 'conversation.input.model.options'))

// ── render until stable ─────────────────────────────────────────────────────

async function renderStable(component, props) {
  for (let pass = 0; pass < 12; pass += 1) {
    HOOKS.dirty = false
    HOOKS.pending = []
    const nodes = []
    render(React.createElement(component, props), 'root', nodes)
    for (const effect of HOOKS.pending) effect()
    await new Promise((resolve) => setTimeout(resolve, 25))
    if (!HOOKS.dirty) return nodes
  }
  throw new Error('render did not settle')
}

const renderPage = () => renderStable(pageComponent, { ctx: clientCtx })

const nodes = await renderPage()
const text = nodes.map(textOf).join('\n')

check('page title rendered', text.includes('Profili worker'))
check('intro and global note rendered', text.includes('Libreria globale') && text.includes('sono globali'))
check('default developer profile listed', text.includes('Developer'))
check('selected profile shows its roles', text.includes('Planner') && text.includes('Implementer'))
check('role editor fields rendered', text.includes('Istruzioni del ruolo') && text.includes('Tool consentiti'))
const fieldSelects = () => nodes.filter((node) => String(node.props?.className || '').includes('dsh-wp-select-field'))
check('host-styled model field rendered', fieldSelects().length >= 2, String(fieldSelects().length))
check('no native select on the page', !nodes.some((node) => node.type === 'select'))
check('assignment section rendered', text.includes('Assegnazione per progetto') && text.includes('Override di sessione'))
check('workspace row rendered', text.includes('demo'))
check('no error box', !text.includes('Errore:'))
const reloadButton = findButton(nodes, 'Ricarica')
check('reload button present', Boolean(reloadButton))
requestUrls.length = 0
reloadButton.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 250))
check('reload asks the host for a fresh catalogue', requestUrls.some((url) => url.includes('refresh=1')), requestUrls.join(', '))
const reloadedNodes = await renderPage()
check('reload confirms on screen', reloadedNodes.map(textOf).join(' ').includes('aggiornato'))
check('copy button present', Boolean(findButton(nodes, 'Copia')))
check('save button present', Boolean(findButton(nodes, 'Salva modifiche')))
check('model field opens the shared menu surface', nodes.some((node) => String(node.props?.className || '').includes('dsh-wp-select-field')))

// Open the first field and verify the catalog reaches the menu.
fieldSelects()[0].props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 320, bottom: 420, width: 240 }) } })
const opened = await renderPage()
const openedRows = opened.filter((node) => node.type === 'button' && node.props.role === 'menuitemradio')
check('opened menu lists catalogue models', openedRows.some((row) => textOf(row).includes('alpha-big')), openedRows.map(textOf).join(' | ').slice(0, 160))
check('opened menu groups by provider', opened.some((node) => node.props?.className === 'dsh-wp-label' && textOf(node).includes('alpha')))
check('opened menu uses the host item classes', openedRows.every((row) => String(row.props?.className || '').includes('dsh-wp-item')))
const openedMenuNode = opened.find((node) => String(node.props?.className || '').includes('dsh-wp-select-menu'))
check('opened menu is scrollable', openedMenuNode?.props?.style?.overflowY === 'auto' && Boolean(openedMenuNode?.props?.style?.maxHeight))
openedRows[0].props.onClick()
await new Promise((resolve) => setTimeout(resolve, 120))

// ── act: copy the selected profile through the real component ───────────────

const before = (await hostRequest('GET', '/state')).profiles.length
findButton(nodes, 'Copia').props.onClick()
await new Promise((resolve) => setTimeout(resolve, 120))
const after = await hostRequest('GET', '/state')
check('copy reaches the host', after.profiles.length === before + 1, `${before} -> ${after.profiles.length}`)
check('copy is named after the source', after.profiles.some((profile) => profile.name.includes('copia')), after.profiles.map((profile) => profile.name).join(', '))

const reRendered = await renderPage()
const reText = reRendered.map(textOf).join('\n')
check('page shows the copied profile', reText.includes('copia'))

// ── act: assign a workspace profile through the component ───────────────────

const fields = reRendered.filter((node) => String(node.props?.className || '').includes('dsh-wp-select-field'))
check('assignment field rendered', fields.length >= 1, String(fields.length))
const assignment = fields[fields.length - 1]
assignment.props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 640, bottom: 500, width: 220 }) } })
const assignmentMenu = await renderPage()
const assignmentRows = assignmentMenu.filter((node) => node.type === 'button' && node.props.role === 'menuitemradio')
const option = assignmentRows.find((row) => textOf(row).includes('Developer')) || assignmentRows[1]
check('assignment menu has a profile option', Boolean(option), assignmentRows.map(textOf).join(' | '))
option.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 120))
const assigned = await hostRequest('GET', '/state')
const chosen = assigned.profiles.find((profile) => textOf(option).includes(profile.name))
check('assignment reaches the host', Boolean(chosen) && Object.values(assigned.assignments.workspaces).includes(chosen.id), JSON.stringify(assigned.assignments))

// ── in-session selectors ────────────────────────────────────────────────────

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
sessions.set('session-1', { id: 'session-1', header: { origin: 'root', cwd: workspace.path } })
agents.set('session-1', {
  id: 'session-1',
  options: { cwd: workspace.path },
  ctx: {
    effect: (fn) => fn(),
    tools: { register: () => () => {}, restrict: () => () => {} },
    systemPrompt: { section: () => () => {} },
  },
})

const liveState = await hostRequest('GET', '/state?sessionId=session-1')
check('session resolved to its workspace', liveState.workspaceId === 'ws-1', liveState.workspaceId)

const heroNodes = await renderStable(heroComponent, { sessionId: 'session-1' })
const heroText = heroNodes.map(textOf).join(' ')
const heroSelect = heroNodes.find((node) => node.type === 'select')
check('hero picker renders a select', Boolean(heroSelect))
const heroWrapper = heroNodes.find((node) => node.props?.className === 'dsh-wp-pill')
check('hero picker uses the chip wrapper', Boolean(heroWrapper))
check('hero picker injects its scoped styles', heroNodes.some((node) => node.type === 'style' && textOf(node).includes('.dsh-wp-pill select')))
check('hero picker draws a chevron instead of the native arrow', heroNodes.some((node) => node.type === 'svg'))
check('hero picker lists every profile', liveState.profiles.every((profile) => heroText.includes(profile.name)), heroText.slice(0, 160))
check('hero picker offers the inherited default', heroText.includes('default del workspace') || heroText.includes('workspace default'), heroText.slice(0, 160))

const heroOption = heroSelect.children.find((child) => child?.props?.value)
check('hero picker has a profile option', Boolean(heroOption))
heroSelect.props.onChange({ target: { value: heroOption.props.value } })
await wait(200)
const afterHero = await hostRequest('GET', '/state?sessionId=session-1')
check('hero picker writes the session override', afterHero.assignments.sessions['session-1'] === heroOption.props.value, JSON.stringify(afterHero.assignments.sessions))
check('active profile follows the override', afterHero.activeProfileId === heroOption.props.value, afterHero.activeProfileId)

// ── header icon and its overlay menu ────────────────────────────────────────

const headerNodes = await renderStable(headerComponent, { sessionId: 'session-1' })
const headerButton = headerNodes.find((node) => node.type === 'button')
check('header icon renders a button', Boolean(headerButton))
check('header icon is a labelled menu trigger', headerButton?.props?.['aria-haspopup'] === 'menu' && Boolean(headerButton?.props?.['aria-label']))
check('header icon draws the profile glyph', headerNodes.some((node) => node.type === 'svg'))

headerButton.props.onClick({
  currentTarget: { getBoundingClientRect: () => ({ left: 640, top: 80, bottom: 106, right: 666 }) },
})

const overlayNodes = await renderStable(overlayComponent, {})
const radioRows = overlayNodes.filter((node) => node.type === 'button' && node.props.role === 'menuitemradio')
check('overlay lists the inherited default and every profile', radioRows.length === afterHero.profiles.length + 1, String(radioRows.length))
check('overlay marks the current profile', radioRows.some((row) => row.props['aria-checked'] === true))
check('overlay is positioned under the icon', overlayNodes.some((node) => String(node.props?.className || '').includes('dsh-wp-overlay') && String(node.props.style?.top) === '110px'))
check('overlay uses the host menu classes', overlayNodes.some((node) => String(node.props?.className || '').includes('dsh-wp-menu')) && overlayNodes.some((node) => node.props?.className === 'dsh-wp-item') && overlayNodes.some((node) => node.props?.className === 'dsh-wp-label'))
check('overlay injects the host menu styles', overlayNodes.some((node) => node.type === 'style' && textOf(node).includes('min-height:34px') && textOf(node).includes('font-size:13px')))

const otherProfile = afterHero.profiles.find((profile) => profile.id !== heroOption.props.value)
const rowFor = radioRows.find((row) => textOf(row).includes(otherProfile.name))
check('overlay row for another profile exists', Boolean(rowFor))
rowFor.props.onClick()
await wait(200)
const afterOverlay = await hostRequest('GET', '/state?sessionId=session-1')
check('overlay row writes the override', afterOverlay.assignments.sessions['session-1'] === otherProfile.id, JSON.stringify(afterOverlay.assignments.sessions))

const closedNodes = await renderStable(overlayComponent, {})
check('overlay closes after choosing', !closedNodes.some((node) => String(node.props?.className || '').includes('dsh-wp-overlay')))

// ── role editor fields introduced in 0.2 ────────────────────────────────────

const editorNodes = await renderPage()
const editorText = editorNodes.map(textOf).join('\n')
check('context field rendered', editorText.includes('Contesto'))
const contextField = editorNodes.find((node) => String(node.props?.className || '').includes('dsh-wp-select-field') && textOf(node).includes('Nuovo'))
check('context field is a host-style select', Boolean(contextField), editorText.slice(0, 80))
if (contextField) {
  contextField.props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 400, bottom: 300, width: 200 }) } })
  const contextMenu = await renderPage()
  check('fork context offered when the backend exists', contextMenu.map(textOf).join(' ').includes('Fork'))
  const forkRow = contextMenu.find((node) => node.type === 'button' && node.props.role === 'menuitemradio' && textOf(node).includes('Fork'))
  forkRow?.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 60))
}
check('preset field rendered', editorText.includes('Preset'))
check('output schema field rendered', editorText.includes('Risultato atteso'))
check('orchestrator instructions rendered', editorText.includes("Istruzioni dell'orchestratore"))
check('role test button rendered', editorNodes.some((node) => node.type === 'button' && textOf(node).trim() === 'Prova'))

const afterContext = await renderPage()
// The schema field is the textarea that carries the sample placeholder; the
// orchestrator instructions textarea is empty too on a seeded profile.
const schemaArea = afterContext.find((node) => node.type === 'textarea' && String(node.props.placeholder || '').includes('"type"'))
check('empty schema textarea available', Boolean(schemaArea))
if (schemaArea) {
  schemaArea.props.onChange({ target: { value: '{oops' } })
  const invalidNodes = await renderPage()
  const invalidText = invalidNodes.map(textOf).join('\n')
  check('invalid schema reports inline', invalidText.includes('JSON non valido'))
  const blockedSave = invalidNodes.filter((node) => node.type === 'button' && textOf(node).trim() === 'Salva modifiche').at(-1)
  check('save is blocked by an invalid schema', Boolean(blockedSave?.props?.disabled), JSON.stringify(blockedSave?.props?.disabled))

  schemaArea.props.onChange({ target: { value: '' } })
  await renderPage()
}

// ── role test round trip ────────────────────────────────────────────────────

requestUrls.length = 0
const testButton = editorNodes.find((node) => node.type === 'button' && textOf(node).trim() === 'Prova')
testButton.props.onClick()
await wait(400)
check('role test reaches the host', requestUrls.some((url) => url.includes('/test')), requestUrls.join(', '))
const testedNodes = await renderPage()
const testedText = testedNodes.map(textOf).join('\n')
check('role test shows the answer', testedText.includes('risposta di prova'), testedText.slice(-200))
check('role test notes it does not exercise tools', testedText.includes('solo il modello'))

// Setting a preset disables role instructions and tool policy in the editor.
const presetInput = testedNodes.find((node) => node.type === 'input' && String(node.props?.placeholder || '').includes('id del preset'))
presetInput.props.onChange({ target: { value: 'custom-preset' } })
const presetNodes = await renderPage()
const disabledAllow = presetNodes.find((node) => node.type === 'input' && node.props?.disabled === true)
check('preset disables role tool inputs', Boolean(disabledAllow))

// Generate profile from description through the UI panel.
const genToggle = findButton(presetNodes, 'Genera da descrizione')
check('generate button present', Boolean(genToggle))
genToggle.props.onClick()
const genOpenNodes = await renderPage()
const genTextarea = genOpenNodes.find((node) => node.type === 'textarea' && String(node.props?.placeholder || '').includes('ISCA'))
check('generate description textarea rendered', Boolean(genTextarea))
genTextarea.props.onChange({ target: { value: 'progetto cpu ISCA' } })
const genReadyNodes = await renderPage()
requestUrls.length = 0
findButton(genReadyNodes, 'Genera profilo').props.onClick()
await wait(400)
check('generate reaches the host', requestUrls.some((url) => url.includes('/generate')), requestUrls.join(', '))
const genDoneNodes = await renderPage()
check('generated profile appears on page', genDoneNodes.map(textOf).join('\n').includes('CPU ISCA Team'))

// New profile button offers scratch vs classic developer template.
findButton(genDoneNodes, 'Nuovo profilo').props.onClick()
const newChoiceNodes = await renderPage()
const tplBtn = findButton(newChoiceNodes, 'Template: Developer classico')
check('new profile offers classic developer template', Boolean(tplBtn))
check('new profile offers review, research, and writing templates', Boolean(findButton(newChoiceNodes, 'Template: Code Review')) && Boolean(findButton(newChoiceNodes, 'Template: Research')) && Boolean(findButton(newChoiceNodes, 'Template: Writing')))
tplBtn.props.onClick()
await wait(200)
const afterTplNodes = await renderPage()
const afterTplText = afterTplNodes.map(textOf).join('\n')
check('developer template added alongside existing profiles', afterTplText.includes('Developer') && afterTplText.includes('CPU ISCA Team'))
check('developer template editor shows all 4 classic roles', ['Planner', 'Implementer', 'Tester', 'Reviewer'].every((roleName) => afterTplText.includes(roleName)), afterTplText.slice(-300))

// Editor conveniences: schema presets, read-only toggle, collapsible history.
check('schema preset buttons rendered', Boolean(findButton(afterTplNodes, 'Piano')) && Boolean(findButton(afterTplNodes, 'Review')) && Boolean(findButton(afterTplNodes, 'Esplorazione')))
check('read-only checkbox rendered', afterTplNodes.some((node) => node.type === 'input' && node.props?.type === 'checkbox'))
const historyToggle = afterTplNodes.find((node) => node.type === 'button' && textOf(node).includes('Esecuzioni recenti'))
check('history toggle button rendered', Boolean(historyToggle))
historyToggle.props.onClick()
const historyNodes = await renderPage()
check('history panel expands cleanly', historyNodes.map(textOf).join('\n').includes('Nessuna esecuzione role_run'))

// Clicking a different schema preset (Esplorazione on Planner) fills the textarea and makes Save enabled.
findButton(historyNodes, 'Esplorazione').props.onClick()
const presetAppliedNodes = await renderPage()
const filledSchema = presetAppliedNodes.find((node) => node.type === 'textarea' && String(node.props?.value || '').includes('"symbols"'))
check('schema preset fills JSON Schema textarea', Boolean(filledSchema))
const saveAfterPreset = findButton(presetAppliedNodes, 'Salva modifiche')
check('schema preset marks profile dirty', Boolean(saveAfterPreset) && !saveAfterPreset.props?.disabled)

// Dirty guard cancels creating/duplicating when user declines confirmDiscard.
sandbox.window.confirm = () => false
const profilesBeforeCancel = (await hostRequest('GET', '/state')).profiles.length
findButton(presetAppliedNodes, 'Copia').props.onClick()
await wait(120)
const profilesAfterCancel = (await hostRequest('GET', '/state')).profiles.length
check('dirty guard cancels duplicate when confirm is false', profilesAfterCancel === profilesBeforeCancel, `${profilesBeforeCancel} -> ${profilesAfterCancel}`)
sandbox.window.confirm = () => true

// Clearing the schema preset restores an empty schema textarea.
findButton(presetAppliedNodes, 'Svuota').props.onClick()
const clearedNodes = await renderPage()
check('schema Clear button empties textarea', clearedNodes.some((node) => node.type === 'textarea' && String(node.props?.placeholder || '').includes('"type": "object"') && node.props?.value === ''))

console.log('')
if (failures.length) {
  console.log(`${failures.length} failing check(s): ${failures.join('; ')}`)
  process.exit(1)
}
console.log('all render checks passed')
