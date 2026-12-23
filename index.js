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
/** Contract version served by the host HTTP API, checked by the client. */
const API_VERSION = 3
/** File name inside the DSH home. */
const STATE_FILE = 'worker-profiles.json'
/** Tools that delegate without naming a worker role. */
const GENERIC_DELEGATION = new Set(['subagent', 'subagent_fork', 'delegate_with_policy', 'workflow'])
/** Tools denied when a role enables the read-only toggle. */
const READ_ONLY_DENY_TOOLS = ['write_file', 'edit_file', 'delete_file', 'run_command', 'bash', 'shell', 'write', 'edit', 'apply_patch']
/** Maximum number of recent role_run executions kept in memory. */
const RUN_HISTORY_LIMIT = 50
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

const HOST_DICTS = {
  en: {
    unassigned: 'unassigned',
    noDescription: 'no description',
    jsonResultMark: '[JSON result]',
    forkContextMark: '[context: session]',
    roleRunHeader: 'Worker roles of the active profile "{name}": choose the role in the "role" field.',
    roleRunModelFixed: 'Each role always runs on its own model: the model cannot be changed from this call.',
    roleRunSelfContained: 'Pass a self-contained, complete task: the worker does not see this conversation.',
    roleRunLine: '- {slug} — {name}: {desc} [model: {model}]{marks}',
    roleRunParamRole: 'Slug of the worker role to run.',
    roleRunParamTask: 'Self-contained task for the worker: goal, context, constraints, expected output format.',
    roleRunParamDesc: 'Short label for the work item.',
    roleRunNoSchemaResult: 'No structured result: the worker did not produce a value matching the schema.',
    errCallerRequired: 'This tool requires a calling agent.',
    errProfileChanged: 'The active profile changed: re-read worker_profile and try again.',
    errTaskEmpty: 'The task field is empty.',
    errTaskTooLong: 'The task field is too long.',
    errNoModel: 'Role "{name}" has no assigned model: pick one in Settings → Worker profiles.',
    errContextUnavailable: 'Delegation context "{backend}" is not available on this host: choose fresh context in Settings → Worker profiles.',
    errPresetRequiresFresh: 'A preset requires fresh context: change it in the role settings.',
    errLlmUnavailable: 'The model service is unavailable: the plugin is reloading, try again.',
    roleHeaderTitle: 'You are the worker "{name}" of a global worker profile.\nRole tasks: {desc}.',
    teamHeading: '## Active worker profile: {name}',
    teamGlobalNote: 'The following roles are defined globally by the user and apply to this workspace: do not redefine them per project.',
    teamOrchestratorSuggested: '\nSuggested orchestrator model in this workspace: {provider}/{model}.',
    teamDelegateHint: 'Delegate with the `role_run` tool by choosing the role in the "role" field: each role always runs on its assigned model.',
    teamGuardHint: 'Generic delegations ({tools}) are accepted only when they name the same model as a role; otherwise they are refused.',
    orchRecommended: 'Recommended orchestrator model for this profile: {provider}/{model}.',
    orchRunningOnOther: 'You are running on {provider}/{model}: the recommended model is only a suggestion.',
    wpNoActive: 'No worker profile is active for this session.',
    wpNoAssigned: 'No worker profile is assigned to this workspace or session.',
    wpLine: '- {slug} — {name}: {desc} [{provider}/{model}]{structured}',
    wpSummary: 'Profile: {profile} ({source})',
    wpSourceSession: 'session override',
    wpSourceWorkspace: 'workspace default{ws}',
    guardSubagent: 'You are a worker: you cannot delegate to other agents. Complete the task you received or report what is missing to your parent.',
    guardWorkflowHint: ' workflow remains disabled with an active profile: for fan-out, call role_run several times in the same step.',
    guardNoRoutes: 'Worker profile "{profile}" is active: delegate with role_run choosing one of these roles ({slugs}) instead of "{tool}". A generic delegation is accepted only when naming the same model as a role.{fanOut}',
    guardModelMismatch: 'Model {provider}/{model} is not assigned to any role of profile "{profile}". Use role_run with one of these roles ({slugs}) or change the profile in Settings → Worker profiles.{fanOut}',
    defaultRoleName: 'Role {n}',
    defaultProfileName: 'New profile',
    copySuffix: '{name} copy',
    errProfileNameRequired: 'Profile name is required.',
    errProfileNeedsRole: 'A profile must have at least one role.',
    errRolesLimit: 'A profile can have at most {max} roles.',
    errRoleNameRequired: 'Every role must have a name.',
    errDuplicateRoleName: 'Duplicate role name: {name}',
    errProfilesLimit: 'You can keep at most {max} profiles.',
    errRevision: 'The state changed in the meantime: reload the page and try again.',
    errProfileNotFound: 'Profile not found.',
    errProfileNameClash: 'A profile named "{name}" already exists.',
    errTargetMissing: 'Target is missing.',
    errUnknownOp: 'Unknown operation: {op}',
    errRoleNotFound: 'Role not found.',
    errNoLiveSession: 'No active session: open a session and try again.',
    errTestSampleDefault: 'Describe in three lines what you would do for this task.',
    errTestTimeout: 'Test timed out: the provider did not respond in time.',
    errReloading: 'The plugin is reloading: try again in a moment.',
    errLocalOnly: 'Local access only.',
    errUnknownRoute: 'Unknown route: {route}',
    errBodyTooLarge: 'Request body is too large.',
    errInvalidJson: 'Request body is not valid JSON.',
    errGenerateDescEmpty: 'Describe what you want to do in the project.',
    errGenerateModelRequired: 'Select a model to generate the profile.',
    errGenerateInvalidJson: 'The model did not return valid profile JSON.',
    errGenerateTimeout: 'Profile generation timed out: the provider did not respond in time.',
    templateDeveloperName: 'Developer',
    templateDeveloperDesc: 'Classic software development workflow: planning, implementation, testing and review.',
    wpToolDescription: 'Read the worker profile active for this session: its roles (slug, name, tasks, model, context) plus the orchestrator settings, and whether it comes from the workspace default or a session override. Does not change anything.',
    tplDevPlannerDesc: 'Defines steps, touched files and acceptance criteria.',
    tplDevPlannerInstr: 'Produce an executable plan with change order and verification commands.',
    tplDevImplDesc: 'Writes the requested code following repository conventions.',
    tplDevImplInstr: 'Edit only necessary files, preserve existing conventions, and report the essential diff.',
    tplDevTesterDesc: 'Runs tests and verifies declared behaviors.',
    tplDevTesterInstr: 'Run relevant tests and report commands, outcome, and error logs. Never claim success without output.',
    tplDevReviewerDesc: 'Reviews the diff for bugs, edge cases and regressions.',
    tplDevReviewerInstr: 'List concrete defects with severity and suggested fix without rewriting everything.',
    templateReviewName: 'Code Review',
    templateReviewDesc: 'Multi-angle code review: security, bugs, architecture and test coverage.',
    tplRevBugDesc: 'Finds bugs, edge cases and security vulnerabilities.',
    tplRevBugInstr: 'Inspect the diff for logic bugs, injection/auth flaws, race conditions and unhandled errors. Report severity, location and fix.',
    tplRevArchDesc: 'Checks design quality, coupling and maintainability.',
    tplRevArchInstr: 'Evaluate modularity, API boundaries, naming and unnecessary complexity. Keep recommendations concrete.',
    tplRevTestDesc: 'Audits test coverage and missing assertions.',
    tplRevTestInstr: 'Identify untested paths, brittle tests and missing edge-case coverage.',
    templateResearchName: 'Research',
    templateResearchDesc: 'Structured research workflow: literature review, hypotheses, analysis and peer review.',
    tplResLitDesc: 'Finds and compares relevant sources, baselines and gaps.',
    tplResLitInstr: 'Separate direct evidence from inference. Cite title, year, venue or URL for key claims.',
    tplResPlanDesc: 'Formulates hypotheses, research questions and evaluation plans.',
    tplResPlanInstr: 'List assumptions, risks, metrics and falsifiable experiments before recommending a direction.',
    tplResAnalystDesc: 'Writes scripts to parse data, run statistics and generate plots.',
    tplResAnalystInstr: 'Deliver reproducible scripts with run commands and expected outputs. Note data limits.',
    tplResReviewDesc: 'Critically reviews methodology, claims and evidence.',
    tplResReviewInstr: 'Flag weak assumptions, missing baselines and overclaiming with concrete severity and fixes.',
    templateWritingName: 'Writing',
    templateWritingDesc: 'Editorial workflow: outline, drafting, fact checking and final editing.',
    tplWriOutlineDesc: 'Builds a clear structure, narrative flow and key takeaways.',
    tplWriOutlineInstr: 'Organize sections logically for the target audience and define each section goal.',
    tplWriDraftDesc: 'Writes clear, accurate prose from the outline and notes.',
    tplWriDraftInstr: 'Write concisely with concrete details. Do not invent facts or numbers not present in the task.',
    tplWriFactDesc: 'Verifies factual claims, numbers and references.',
    tplWriFactInstr: 'Check every factual claim and highlight unsupported or ambiguous statements.',
    tplWriEditDesc: 'Polishes clarity, tone, grammar and brevity.',
    tplWriEditInstr: 'Tighten wording, remove redundancy and preserve the author voice.',
    errSchemaNotObject: 'Output must be a valid JSON object matching the role schema.',
    errSchemaMissingReq: 'Missing required field(s): {fields}.',
    testSchemaHint: '\n\nReturn ONLY a valid JSON object matching this JSON Schema:\n{schema}',
  },
  it: {
    unassigned: 'non assegnato',
    noDescription: 'nessuna descrizione',
    jsonResultMark: '[risultato JSON]',
    forkContextMark: '[contesto: sessione]',
    roleRunHeader: 'Ruoli worker del profilo attivo "{name}": scegli il ruolo nel campo "role".',
    roleRunModelFixed: 'Ogni ruolo esegue sempre sul proprio modello: il modello non è modificabile da questa chiamata.',
    roleRunSelfContained: 'Passa un compito autosufficiente e completo: il worker non vede questa conversazione.',
    roleRunLine: '- {slug} — {name}: {desc} [modello: {model}]{marks}',
    roleRunParamRole: 'Slug del ruolo worker da eseguire.',
    roleRunParamTask: 'Compito autosufficiente per il worker: obiettivo, contesto, vincoli, formato atteso del risultato.',
    roleRunParamDesc: 'Etichetta breve del work item.',
    roleRunNoSchemaResult: 'Nessun risultato strutturato: il worker non ha prodotto un valore conforme allo schema.',
    errCallerRequired: 'Questo tool richiede un agente chiamante.',
    errProfileChanged: 'Il profilo attivo è cambiato: rileggi worker_profile e riprova.',
    errTaskEmpty: 'Il campo task è vuoto.',
    errTaskTooLong: 'Il campo task è troppo lungo.',
    errNoModel: 'Il ruolo "{name}" non ha un modello assegnato: scegline uno nella pagina Impostazioni → Profili worker.',
    errContextUnavailable: 'Il contesto di delega "{backend}" non è disponibile in questa installazione: scegli il contesto fresh nelle Impostazioni → Profili worker.',
    errPresetRequiresFresh: 'Un preset richiede il contesto fresh: cambialo nelle Impostazioni del ruolo.',
    errLlmUnavailable: 'Il servizio dei modelli non è disponibile: il plugin si sta ricaricando, riprova.',
    roleHeaderTitle: 'Sei il worker "{name}" di un profilo worker globale.\nCompiti del ruolo: {desc}.',
    teamHeading: '## Profilo worker attivo: {name}',
    teamGlobalNote: 'I ruoli seguenti sono definiti globalmente dall\'utente e valgono per questo workspace: non ridefinirli per progetto.',
    teamOrchestratorSuggested: '\nModello suggerito per l\'orchestratore in questo workspace: {provider}/{model}.',
    teamDelegateHint: 'Delega con il tool `role_run` scegliendo il ruolo nel campo "role": ogni ruolo esegue sempre sul modello assegnato.',
    teamGuardHint: 'Le deleghe generiche ({tools}) sono accettate solo quando nominano lo stesso modello di un ruolo; altrimenti vengono rifiutate.',
    orchRecommended: 'Modello orchestratore consigliato per questo profilo: {provider}/{model}.',
    orchRunningOnOther: 'Stai girando su {provider}/{model}: il modello consigliato è solo un suggerimento.',
    wpNoActive: 'Nessun profilo worker attivo per questa sessione.',
    wpNoAssigned: 'Nessun profilo worker è assegnato a questo workspace o a questa sessione.',
    wpLine: '- {slug} — {name}: {desc} [{provider}/{model}]{structured}',
    wpSummary: 'Profilo: {profile} ({source})',
    wpSourceSession: 'override di sessione',
    wpSourceWorkspace: 'default del workspace{ws}',
    guardSubagent: 'Sei un worker: non puoi delegare ad altri agenti. Esegui il compito ricevuto o riporta al padre ciò che ti manca.',
    guardWorkflowHint: ' workflow resta disabilitato con un profilo attivo: per il fan-out invoca più role_run nello stesso passo.',
    guardNoRoutes: 'Il profilo worker "{profile}" è attivo: delega con role_run scegliendo uno di questi ruoli ({slugs}) invece di "{tool}". Una delega generica è accettata solo nominando lo stesso modello di un ruolo.{fanOut}',
    guardModelMismatch: 'Il modello {provider}/{model} non è assegnato a nessun ruolo del profilo "{profile}". Usa role_run con uno di questi ruoli ({slugs}) oppure cambia il profilo dalla pagina Impostazioni → Profili worker.{fanOut}',
    defaultRoleName: 'Ruolo {n}',
    defaultProfileName: 'Nuovo profilo',
    copySuffix: '{name} copia',
    errProfileNameRequired: 'Il nome del profilo è obbligatorio.',
    errProfileNeedsRole: 'Un profilo deve avere almeno un ruolo.',
    errRolesLimit: 'Un profilo può avere al massimo {max} ruoli.',
    errRoleNameRequired: 'Ogni ruolo deve avere un nome.',
    errDuplicateRoleName: 'Nome di ruolo duplicato: {name}',
    errProfilesLimit: 'Puoi salvare al massimo {max} profili.',
    errRevision: 'Lo stato è cambiato nel frattempo: ricarica la pagina e riprova.',
    errProfileNotFound: 'Profilo non trovato.',
    errProfileNameClash: 'Esiste già un profilo chiamato "{name}".',
    errTargetMissing: 'Destinazione mancante.',
    errUnknownOp: 'Operazione sconosciuta: {op}',
    errRoleNotFound: 'Ruolo non trovato.',
    errNoLiveSession: 'Nessuna sessione attiva: apri una sessione e riprova.',
    errTestSampleDefault: 'Descrivi in tre righe cosa faresti per questo compito.',
    errTestTimeout: 'Prova scaduta: il provider non ha risposto in tempo.',
    errReloading: 'Il plugin si sta ricaricando: riprova tra un istante.',
    errLocalOnly: 'Solo accesso locale.',
    errUnknownRoute: 'Route sconosciuta: {route}',
    errBodyTooLarge: 'Corpo della richiesta troppo grande.',
    errInvalidJson: 'Corpo della richiesta non è JSON valido.',
    errGenerateDescEmpty: 'Descrivi cosa vuoi fare nel progetto.',
    errGenerateModelRequired: 'Seleziona un modello per generare il profilo.',
    errGenerateInvalidJson: 'Il modello non ha restituito un JSON di profilo valido.',
    errGenerateTimeout: 'Generazione scaduta: il provider non ha risposto in tempo.',
    templateDeveloperName: 'Developer',
    templateDeveloperDesc: 'Flusso classico di sviluppo software: pianificazione, implementazione, test e revisione.',
    wpToolDescription: 'Legge il profilo worker attivo per questa sessione: ruoli (slug, nome, compiti, modello, contesto), impostazioni dell\'orchestratore e origine (default del workspace o override di sessione). Non modifica nulla.',
    tplDevPlannerDesc: 'Definisce gli step, i file da toccare e i criteri di accettazione.',
    tplDevPlannerInstr: 'Produci un piano eseguibile con ordine delle modifiche e comandi di verifica.',
    tplDevImplDesc: 'Scrive il codice richiesto rispettando le convenzioni del repository.',
    tplDevImplInstr: 'Modifica solo i file necessari, mantieni le convenzioni esistenti e riporta il diff essenziale.',
    tplDevTesterDesc: 'Esegue i test e verifica i comportamenti dichiarati.',
    tplDevTesterInstr: 'Esegui i test pertinenti e riporta comandi, esito e log degli errori. Non dichiarare successo senza output.',
    tplDevReviewerDesc: 'Revisiona il diff cercando bug, edge case e regressioni.',
    tplDevReviewerInstr: 'Elenca i difetti concreti con gravità e correzione proposta senza riscrivere tutto.',
    templateReviewName: 'Code Review',
    templateReviewDesc: 'Review del codice da più angolazioni: sicurezza, bug, architettura e copertura test.',
    tplRevBugDesc: 'Cerca bug, edge case e vulnerabilità di sicurezza.',
    tplRevBugInstr: 'Ispeziona il diff cercando bug logici, problemi di sicurezza, race condition ed errori non gestiti. Riporta gravità, punto e fix.',
    tplRevArchDesc: 'Verifica qualità del design, accoppiamento e manutenibilità.',
    tplRevArchInstr: 'Valuta modularità, confini API, naming e complessità inutile. Proponi interventi concreti.',
    tplRevTestDesc: 'Audita la copertura dei test e le asserzioni mancanti.',
    tplRevTestInstr: 'Individua percorsi non testati, test fragili e casi limite mancanti.',
    templateResearchName: 'Research',
    templateResearchDesc: 'Flusso di ricerca strutturato: letteratura, ipotesi, analisi e peer review.',
    tplResLitDesc: 'Cerca e confronta fonti rilevanti, baseline e gap.',
    tplResLitInstr: 'Distingui evidenza diretta e inferenze. Cita titolo, anno, venue o URL per ogni affermazione chiave.',
    tplResPlanDesc: 'Formula ipotesi, domande di ricerca e piani di valutazione.',
    tplResPlanInstr: 'Elenca assunzioni, rischi, metriche ed esperimenti falsificabili prima di proporre una direzione.',
    tplResAnalystDesc: 'Scrive script per analisi dati, statistiche e grafici.',
    tplResAnalystInstr: 'Consegna script riproducibili con comandi di esecuzione e output atteso. Segnala limiti dei dati.',
    tplResReviewDesc: 'Revisiona criticamente metodologia, claim ed evidenze.',
    tplResReviewInstr: 'Segnala assunzioni deboli, baseline mancanti e sovrastime con gravità e correzione.',
    templateWritingName: 'Writing',
    templateWritingDesc: 'Flusso editoriale: scaletta, stesura, fact-checking e revisione finale.',
    tplWriOutlineDesc: 'Costruisce struttura chiara, flusso narrativo e punti chiave.',
    tplWriOutlineInstr: 'Organizza le sezioni in modo logico per il pubblico target e definisci lo obiettivo di ciascuna.',
    tplWriDraftDesc: 'Scrive testo chiaro e accurato partendo da scaletta e note.',
    tplWriDraftInstr: 'Scrivi in modo conciso e concreto. Non inventare fatti o numeri assenti nel task.',
    tplWriFactDesc: 'Verifica affermazioni fattuali, numeri e riferimenti.',
    tplWriFactInstr: 'Controlla ogni affermazione fattuale ed evidenzia passaggi ambigui o non supportati.',
    tplWriEditDesc: 'Rifinisce chiarezza, tono, grammatica e sintesi.',
    tplWriEditInstr: 'Asciuga le frasi, rimuovi ridondanze e preserva la voce dell\'autore.',
    errSchemaNotObject: 'L\'output deve essere un oggetto JSON valido conforme allo schema del ruolo.',
    errSchemaMissingReq: 'Campi obbligatori mancanti: {fields}.',
    testSchemaHint: '\n\nRestituisci SOLO un oggetto JSON valido conforme a questo JSON Schema:\n{schema}',
  },
  zh: {
    unassigned: '未分配',
    noDescription: '无描述',
    jsonResultMark: '[JSON 结果]',
    forkContextMark: '[上下文: 会话]',
    roleRunHeader: '当前激活配置 "{name}" 的 Worker 角色：请在 "role" 字段中选择角色。',
    roleRunModelFixed: '每个角色始终使用其绑定的模型：无法在调用中修改模型。',
    roleRunSelfContained: '请传入完整且自包含的任务描述：Worker 看不到当前对话历史。',
    roleRunLine: '- {slug} — {name}: {desc} [模型: {model}]{marks}',
    roleRunParamRole: '要执行的 Worker 角色标识（slug）。',
    roleRunParamTask: '给 Worker 的自包含任务：目标、背景、约束条件与期望输出格式。',
    roleRunParamDesc: '任务项的简短标签。',
    roleRunNoSchemaResult: '无结构化结果：Worker 未生成符合 Schema 的值。',
    errCallerRequired: '此工具需要由调用方 Agent 触发。',
    errProfileChanged: '当前激活的配置已变更：请重新读取 worker_profile 后重试。',
    errTaskEmpty: 'task 字段不能为空。',
    errTaskTooLong: 'task 字段过长。',
    errNoModel: '角色 "{name}" 尚未分配模型：请在 设置 → Worker 团队配置 中选择一个模型。',
    errContextUnavailable: '当前宿主不支持 "{backend}" 委派上下文：请在 设置 → Worker 团队配置 中改为新上下文（fresh）。',
    errPresetRequiresFresh: '使用 Agent 预设时必须选择新上下文（fresh）：请在角色设置中修改。',
    errLlmUnavailable: '模型服务暂不可用：插件正在重载，请稍后重试。',
    roleHeaderTitle: '你是全局 Worker 配置中的角色 "{name}"。\n角色职责：{desc}。',
    teamHeading: '## 当前激活的 Worker 配置：{name}',
    teamGlobalNote: '以下角色由用户全局定义并应用于当前工作区：请勿按项目重新定义。',
    teamOrchestratorSuggested: '\n当前工作区建议的编排器模型：{provider}/{model}。',
    teamDelegateHint: '请使用 `role_run` 工具并在 "role" 字段中选择角色进行委派：每个角色始终在其指定模型上运行。',
    teamGuardHint: '通用委派工具（{tools}）仅在指定了与某个角色相同的模型时才被允许；否则将被拒绝。',
    orchRecommended: '此配置推荐的编排器模型：{provider}/{model}。',
    orchRunningOnOther: '当前运行模型为 {provider}/{model}：推荐模型仅作参考。',
    wpNoActive: '当前会话未激活任何 Worker 配置。',
    wpNoAssigned: '当前工作区或会话未分配任何 Worker 配置。',
    wpLine: '- {slug} — {name}: {desc} [{provider}/{model}]{structured}',
    wpSummary: '配置：{profile}（{source}）',
    wpSourceSession: '会话覆盖',
    wpSourceWorkspace: '工作区默认{ws}',
    guardSubagent: '你是 Worker：不能再向其他 Agent 委派任务。请完成当前任务，或向父级报告缺少的信息。',
    guardWorkflowHint: ' 在激活配置时 workflow 处于禁用状态：如需并行扇出，请在同一步中多次调用 role_run。',
    guardNoRoutes: 'Worker 配置 "{profile}" 已激活：请使用 role_run 选择以下角色之一（{slugs}），不要使用 "{tool}"。仅当指定与角色相同的模型时才允许通用委派。{fanOut}',
    guardModelMismatch: '模型 {provider}/{model} 未分配给配置 "{profile}" 中的任何角色。请使用 role_run 选择以下角色之一（{slugs}），或在 设置 → Worker 团队配置 中修改配置。{fanOut}',
    defaultRoleName: '角色 {n}',
    defaultProfileName: '新配置',
    copySuffix: '{name} 副本',
    errProfileNameRequired: '配置名称不能为空。',
    errProfileNeedsRole: '每个配置至少需要一个角色。',
    errRolesLimit: '每个配置最多只能包含 {max} 个角色。',
    errRoleNameRequired: '每个角色都必须有名称。',
    errDuplicateRoleName: '角色名称重复：{name}',
    errProfilesLimit: '最多只能保存 {max} 个配置。',
    errRevision: '状态已在其他地方被修改：请刷新页面后重试。',
    errProfileNotFound: '未找到指定配置。',
    errProfileNameClash: '已存在名为 "{name}" 的配置。',
    errTargetMissing: '缺少目标对象。',
    errUnknownOp: '未知操作：{op}',
    errRoleNotFound: '未找到指定角色。',
    errNoLiveSession: '没有活动会话：请先打开一个会话再试。',
    errTestSampleDefault: '请用三句话简述你会如何处理这个任务。',
    errTestTimeout: '测试超时：模型提供方未在规定时间内响应。',
    errReloading: '插件正在重载：请稍后重试。',
    errLocalOnly: '仅限本地访问。',
    errUnknownRoute: '未知路由：{route}',
    errBodyTooLarge: '请求体过大。',
    errInvalidJson: '请求体不是有效的 JSON。',
    errGenerateDescEmpty: '请描述你想在项目中完成的目标。',
    errGenerateModelRequired: '请选择一个用于生成配置的模型。',
    errGenerateInvalidJson: '模型未返回有效的配置 JSON。',
    errGenerateTimeout: '生成配置超时：模型提供方未在规定时间内响应。',
    templateDeveloperName: 'Developer',
    templateDeveloperDesc: '经典软件开发工作流：规划、实现、测试与代码审查。',
    wpToolDescription: '读取当前会话激活的 Worker 配置：包括角色（slug、名称、职责、模型、上下文）、编排器设置以及来源（工作区默认或会话覆盖）。不会修改任何内容。',
    tplDevPlannerDesc: '拆解步骤、涉及文件与验收标准。',
    tplDevPlannerInstr: '生成可执行的计划，包含修改顺序和验证命令。',
    tplDevImplDesc: '遵循仓库规范编写所需代码。',
    tplDevImplInstr: '仅修改必要文件，保持现有代码风格，并汇报核心变更。',
    tplDevTesterDesc: '运行测试并验证声明的行为。',
    tplDevTesterInstr: '运行相关测试并汇报命令、结果与错误日志。未见实际输出前切勿声称成功。',
    tplDevReviewerDesc: '审查变更中的 Bug、边界情况与回归风险。',
    tplDevReviewerInstr: '列出具体缺陷、严重程度和修复建议，无需重写全部代码。',
    templateReviewName: 'Code Review',
    templateReviewDesc: '多维度代码审查：安全性、缺陷、架构设计与测试覆盖率。',
    tplRevBugDesc: '排查逻辑缺陷、边界条件与安全漏洞。',
    tplRevBugInstr: '检查变更中的逻辑错误、注入/权限漏洞、竞态条件和未处理异常，汇报严重级别、位置和修复方案。',
    tplRevArchDesc: '评估设计质量、耦合度与可维护性。',
    tplRevArchInstr: '评估模块化、API 边界、命名与不必要复杂度，给出具体改进建议。',
    tplRevTestDesc: '审计测试覆盖率与缺失的断言。',
    tplRevTestInstr: '识别未测试路径、脆弱测试及缺失的边界用例。',
    templateResearchName: 'Research',
    templateResearchDesc: '结构化科研工作流：文献调研、提出假设、数据分析与同行评审。',
    tplResLitDesc: '检索并对比相关文献、基线方法与研究空白。',
    tplResLitInstr: '严格区分直接证据与推断，为关键结论标注标题、年份、发表会议或链接。',
    tplResPlanDesc: '提出研究假设、研究问题与评估方案。',
    tplResPlanInstr: '在给出方向前列出前提假设、风险、指标和可证伪的实验设计。',
    tplResAnalystDesc: '编写脚本进行数据解析、统计分析与绘图。',
    tplResAnalystInstr: '提供可复现的脚本、执行命令及预期输出，并说明数据局限性。',
    tplResReviewDesc: '批判性评审研究方法、论点与证据。',
    tplResReviewInstr: '指出薄弱假设、缺失基线和过度声明，并给出严重程度与改进建议。',
    templateWritingName: 'Writing',
    templateWritingDesc: '写作工作流：大纲、起草、事实核查与润色。',
    tplWriOutlineDesc: '构建清晰的结构、叙事脉络与核心要点。',
    tplWriOutlineInstr: '针对目标读者合理组织章节，明确每部分目标。',
    tplWriDraftDesc: '根据大纲与要点撰写清晰准确的正文。',
    tplWriDraftInstr: '行文简洁具体，切勿编造任务中未提供的事实或数据。',
    tplWriFactDesc: '核查事实陈述、数字与引用来源。',
    tplWriFactInstr: '逐一核对事实性表述，标出缺乏依据或含糊的内容。',
    tplWriEditDesc: '打磨清晰度、语气、语法与精炼度。',
    tplWriEditInstr: '精简冗余表达，保持作者原有风格。',
    errSchemaNotObject: '输出必须是符合角色 Schema 的有效 JSON 对象。',
    errSchemaMissingReq: '缺少必填字段：{fields}。',
    testSchemaHint: '\n\n请仅返回符合以下 JSON Schema 的有效 JSON 对象：\n{schema}',
  },
}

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
    readOnly: Boolean(role.readOnly),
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
  /** In-memory history of recent role_run executions. */
  const runHistory = []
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

  function hostLang() {
    try {
      const localeSvc = svc('locale')
      const snapshot = localeSvc?.getLocale?.() ?? (typeof localeSvc?.get === 'function' ? localeSvc.get() : undefined)
      const id = String(snapshot?.id || snapshot?.locale || snapshot || '').toLowerCase()
      if (id) {
        if (id.startsWith('it')) return 'it'
        if (id.startsWith('zh')) return 'zh'
        return 'en'
      }
    } catch { /* fall through */ }
    const env = String(process.env.LC_ALL || process.env.LANG || '').toLowerCase()
    if (env.startsWith('it')) return 'it'
    if (env.startsWith('zh')) return 'zh'
    return 'en'
  }

  function t(key, vars) {
    const dict = HOST_DICTS[hostLang()] || HOST_DICTS.en
    const raw = dict[key] || HOST_DICTS.en[key] || key
    return vars ? raw.replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? '')) : raw
  }

  function load() {
    try {
      return normalizeState(JSON.parse(readFileSync(statePath(), 'utf8')))
    } catch {
      return emptyState()
    }
  }

  async function persist(next) {
    const merged = normalizeState({ ...next, revision: (next.revision ?? state.revision) + 1 })
    const write = writeChain.then(async () => {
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
    })
    writeChain = write.catch((error) => {
      ctx.logger?.warn?.(`worker-profiles: state write failed: ${String(error)}`)
    })
    await write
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
    return model && model.provider && model.model ? `${model.provider}/${model.model}` : t('unassigned')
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
        role.outputSchema ? t('jsonResultMark') : '',
        role.context === 'fork' ? t('forkContextMark') : '',
      ].filter(Boolean).join(' ')
      return t('roleRunLine', {
        slug: slugs.get(role.id),
        name: role.name,
        desc: role.description || t('noDescription'),
        model: modelLabel(role.model),
        marks: marks ? ` ${marks}` : '',
      })
    })
    return {
      name: 'role_run',
      description: [
        t('roleRunHeader', { name: profile.name }),
        t('roleRunModelFixed'),
        t('roleRunSelfContained'),
        ...lines,
      ].join('\n'),
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['role', 'task'],
        properties: {
          role: { type: 'string', enum: [...slugs.values()], description: t('roleRunParamRole') },
          task: { type: 'string', description: t('roleRunParamTask') },
          description: { type: 'string', description: t('roleRunParamDesc') },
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
              ? t('roleRunNoSchemaResult')
              : JSON.stringify(row.result, null, 2)
            return [{ type: 'text', text: `${head}\n${body}` }]
          }
          return [{ type: 'text', text: `${head}.` }]
        },
      },
      async execute(args, exec) {
        const caller = exec.agent
        if (!caller) throw new Error(t('errCallerRequired'))
        // The profile can be edited (or reassigned) while a delegation is being
        // prepared: resolve the slug against the copy that is active now.
        const current = activeProfile(caller)
        const live = roleSlugs(current || profile)
        const role = current ? current.roles.find((entry) => live.get(entry.id) === args?.role) : undefined
        if (!current || current.id !== profile.id || current.revision !== profile.revision || !role) {
          throw new Error(t('errProfileChanged'))
        }
        const task = typeof args?.task === 'string' ? args.task.trim() : ''
        if (!task) throw new Error(t('errTaskEmpty'))
        if (task.length > LIMITS.task) throw new Error(t('errTaskTooLong'))
        const model = role.model || {}
        if (!model.provider || !model.model) throw new Error(t('errNoModel', { name: role.name }))
        // A fork role is a child of this session; a fresh role starts empty.
        const backend = role.context === 'fork' ? 'fork' : 'spawn'
        const subagents = svc('subagents')
        if (!subagents?.getProvider?.(backend)) {
          throw new Error(t('errContextUnavailable', { backend }))
        }
        if (role.preset && backend === 'fork') throw new Error(t('errPresetRequiresFresh'))
        const llm = svc('llm')
        if (!llm || typeof llm.resolveCallConfig !== 'function') throw new Error(t('errLlmUnavailable'))
        const effort = model.effort ? { reasoningEffort: model.effort } : {}
        const agentOptions = await llm.resolveCallConfig({ provider: model.provider, model: model.model, ...effort }, exec.signal)
        // A role with a schema answers to this call only, so its structured
        // result can be handed back inside this tool result.
        const delivery = role.outputSchema ? 'caller' : 'parent'
        const childId = randomUUID()
        const startedAt = Date.now()
        pinned.set(childId, { role, profileId: profile.id })
        const recordRun = (status, errorText = '') => {
          runHistory.unshift({
            at: new Date().toISOString(),
            profile: current.name,
            role: role.name,
            provider: model.provider,
            model: model.model,
            elapsedMs: Date.now() - startedAt,
            status,
            ...(errorText ? { error: String(errorText).slice(0, 240) } : {}),
          })
          if (runHistory.length > RUN_HISTORY_LIMIT) runHistory.length = RUN_HISTORY_LIMIT
        }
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
          if (delivery === 'parent') {
            recordRun('ok')
            return base
          }
          const result = await activation.result
          const structured = result?.structured ?? null
          if (structured === null || structured === undefined) {
            recordRun('schema_mismatch', t('roleRunNoSchemaResult'))
          } else {
            recordRun('ok')
          }
          return { ...base, result: structured }
        } catch (error) {
          recordRun('error', error?.message || error)
          throw error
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
    const header = t('roleHeaderTitle', { name: role.name, desc: role.description || role.name })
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
    const deny = [...new Set([...(role.tools?.deny || []), ...(role.readOnly ? READ_ONLY_DENY_TOOLS : [])])]
    if (allow.length || deny.length) {
      disposers.push(agent.ctx.effect(() => agent.ctx.tools.restrict({ ...(allow.length ? { allow } : {}), ...(deny.length ? { deny } : {}) })))
    }
    return disposers
  }

  // ── prompt sections ───────────────────────────────────────────────────────

  function teamText(profile) {
    const slugs = roleSlugs(profile)
    const lines = profile.roles.map((role) => {
      return `- ${slugs.get(role.id)} — ${role.name}: ${role.description || t('noDescription')} [${modelLabel(role.model)}]`
    })
    const orchestrator = profile.orchestrator && profile.orchestrator.provider && profile.orchestrator.model
      ? t('teamOrchestratorSuggested', { provider: profile.orchestrator.provider, model: profile.orchestrator.model })
      : ''
    return [
      t('teamHeading', { name: profile.name }),
      profile.description ? profile.description : '',
      t('teamGlobalNote'),
      ...lines,
      orchestrator,
      '',
      t('teamDelegateHint'),
      t('teamGuardHint', { tools: [...GENERIC_DELEGATION].join(', ') }),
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
          lines.push(t('orchRecommended', { provider: orchestrator.provider, model: orchestrator.model }))
        }
        const options = agent?.options
        const liveProvider = typeof options?.provider === 'string' ? options.provider : ''
        const liveModel = typeof options?.model === 'string'
          ? options.model
          : typeof options?.model?.model === 'string' ? options.model.model : ''
        if (liveProvider && liveModel && (liveProvider !== orchestrator.provider || liveModel !== orchestrator.model)) {
          lines.push(t('orchRunningOnOther', { provider: liveProvider, model: liveModel }))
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
    description: t('wpToolDescription'),
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        const row = value && typeof value === 'object' ? value : {}
        if (!row.profile) return [{ type: 'text', text: row.reason || t('wpNoActive') }]
        const lines = (row.roles || []).map((role) => t('wpLine', {
          slug: role.slug,
          name: role.name,
          desc: role.description || '-',
          provider: role.provider,
          model: role.model,
          structured: role.structured ? ' [JSON]' : '',
        }))
        return [{ type: 'text', text: [t('wpSummary', { profile: row.profile, source: row.source }), ...lines].join('\n') }]
      },
    },
    execute(_args, exec) {
      const agent = exec.agent
      const profile = agent ? activeProfile(agent) : null
      const providers = providerAvailability()
      if (!profile) return { profile: null, reason: t('wpNoAssigned'), roles: [], providers }
      const slugs = roleSlugs(profile)
      const workspace = agent ? workspaceFor(agent) : undefined
      const source = state.assignments.sessions[agent.id]
        ? t('wpSourceSession')
        : t('wpSourceWorkspace', { ws: workspace ? ` ${workspace.title || workspace.path}` : '' })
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
      return t('guardSubagent')
    }
    const slugs = [...roleSlugs(profile).values()]
    const allowed = new Set(roleRoutes(profile).map((entry) => entry.key))
    const routes = requestedRoutes(exec.arguments)
    const fanOut = exec.name === 'workflow' ? t('guardWorkflowHint') : ''
    if (!routes.length) {
      return t('guardNoRoutes', { profile: profile.name, slugs: slugs.join(', '), tool: exec.name, fanOut })
    }
    const rejected = routes.filter((route) => !allowed.has(routeKey(route)))
    if (rejected.length) {
      const first = rejected[0]
      return t('guardModelMismatch', {
        provider: first.provider,
        model: first.model,
        profile: profile.name,
        slugs: slugs.join(', '),
        fanOut,
      })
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
    if (Object.hasOwn(state.assignments.sessions, agent.id)) {
      const sessions = { ...state.assignments.sessions }
      delete sessions[agent.id]
      void persist({ ...state, assignments: { ...state.assignments, sessions } }).catch((error) => {
        logFailure('dispose:session', error)
      })
    }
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
    return normalizeRole({ name: t('defaultRoleName', { n: order + 1 }), description: '', instructions: '', model: {}, tools: {} }, order)
  }

  function findProfile(id) {
    return state.profiles.find((profile) => profile.id === id)
  }

  function validateProfile(input) {
    if (Array.isArray(input?.roles) && input.roles.length > LIMITS.roles) {
      throw new Error(t('errRolesLimit', { max: LIMITS.roles }))
    }
    const profile = normalizeProfile(input)
    if (!profile.name) throw new Error(t('errProfileNameRequired'))
    if (!profile.roles.length) throw new Error(t('errProfileNeedsRole'))
    const seen = new Set()
    for (const role of profile.roles) {
      if (!role.name) throw new Error(t('errRoleNameRequired'))
      if (role.preset && role.context === 'fork') {
        throw new Error(t('errPresetRequiresFresh'))
      }
      const key = role.name.toLowerCase()
      if (seen.has(key)) throw new Error(t('errDuplicateRoleName', { name: role.name }))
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
      const profiles = [buildClassicDeveloperTemplate(await catalog())]
      const next = normalizeState({
        ...state,
        profiles,
        assignments: state.assignments,
      })
      await persist(next)
      ctx.logger?.info?.('worker-profiles: seeded default developer profile')
    })().finally(() => {
      seeding = null
    })
    return seeding
  }

  function buildTemplateProfile(template, routes) {
    const pick = (index) => routes[index % Math.max(routes.length, 1)] || { provider: '', model: '' }
    const findModel = (pattern, excludeProvider = '') => routes.find((entry) => {
      if (excludeProvider && entry.provider === excludeProvider) return false
      return pattern.test(`${entry.provider}/${entry.model} ${entry.name || ''}`)
    })
    const fast = findModel(/flash|mini|haiku|fast|lite/i) || pick(0)
    const strong = findModel(/pro|opus|sonnet|reasoner|r1|max|ultra/i) || pick(1)
    const cross = findModel(/pro|opus|sonnet|reasoner|r1|max|ultra/i, strong.provider)
      || routes.find((entry) => entry.provider && entry.provider !== strong.provider)
      || strong
    const modelOf = (route, effort = '') => (route?.provider && route?.model
      ? { provider: route.provider, model: route.model, effort }
      : { provider: '', model: '', effort: '' })
    const makeRole = (roleName, description, instructions, model, extra = {}) => normalizeRole({
      name: roleName,
      description,
      instructions,
      model,
      context: 'fresh',
      readOnly: Boolean(extra.readOnly),
      outputSchema: extra.outputSchema || null,
      tools: { allow: [], deny: [] },
    }, 0)

    const planSchema = {
      type: 'object',
      properties: {
        goal: { type: 'string' },
        steps: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, acceptance: { type: 'string' } }, required: ['title', 'acceptance'] } },
      },
      required: ['goal', 'steps'],
    }
    const reviewSchema = {
      type: 'object',
      properties: {
        verdict: { type: 'string', enum: ['accept', 'minor_revisions', 'major_revisions', 'reject'] },
        flaws: { type: 'array', items: { type: 'object', properties: { severity: { type: 'string', enum: ['critical', 'major', 'minor'] }, issue: { type: 'string' }, fix: { type: 'string' } }, required: ['severity', 'issue', 'fix'] } },
      },
      required: ['verdict', 'flaws'],
    }

    if (template === 'review') {
      return normalizeProfile({
        name: uniqueProfileName(t('templateReviewName')),
        description: t('templateReviewDesc'),
        orchestrator: fast.provider ? { provider: fast.provider, model: fast.model, effort: 'low' } : null,
        roles: [
          makeRole('Bug & Security', t('tplRevBugDesc'), t('tplRevBugInstr'), modelOf(strong, 'high'), { readOnly: true, outputSchema: reviewSchema }),
          makeRole('Architecture', t('tplRevArchDesc'), t('tplRevArchInstr'), modelOf(cross, 'high'), { readOnly: true, outputSchema: reviewSchema }),
          makeRole('Test Auditor', t('tplRevTestDesc'), t('tplRevTestInstr'), modelOf(fast, 'medium'), { readOnly: true }),
        ],
      })
    }
    if (template === 'research') {
      return normalizeProfile({
        name: uniqueProfileName(t('templateResearchName')),
        description: t('templateResearchDesc'),
        orchestrator: fast.provider ? { provider: fast.provider, model: fast.model, effort: 'low' } : null,
        roles: [
          makeRole('Literature Scout', t('tplResLitDesc'), t('tplResLitInstr'), modelOf(fast, 'medium'), { readOnly: true }),
          makeRole('Hypothesis Planner', t('tplResPlanDesc'), t('tplResPlanInstr'), modelOf(strong, 'high'), { readOnly: true, outputSchema: planSchema }),
          makeRole('Analyst', t('tplResAnalystDesc'), t('tplResAnalystInstr'), modelOf(fast, 'medium')),
          makeRole('Peer Reviewer', t('tplResReviewDesc'), t('tplResReviewInstr'), modelOf(cross, 'high'), { readOnly: true, outputSchema: reviewSchema }),
        ],
      })
    }
    if (template === 'writing') {
      return normalizeProfile({
        name: uniqueProfileName(t('templateWritingName')),
        description: t('templateWritingDesc'),
        orchestrator: fast.provider ? { provider: fast.provider, model: fast.model, effort: 'low' } : null,
        roles: [
          makeRole('Outliner', t('tplWriOutlineDesc'), t('tplWriOutlineInstr'), modelOf(fast, 'medium'), { readOnly: true }),
          makeRole('Draft Writer', t('tplWriDraftDesc'), t('tplWriDraftInstr'), modelOf(strong, 'medium')),
          makeRole('Fact Checker', t('tplWriFactDesc'), t('tplWriFactInstr'), modelOf(cross, 'medium'), { readOnly: true, outputSchema: reviewSchema }),
          makeRole('Editor', t('tplWriEditDesc'), t('tplWriEditInstr'), modelOf(strong, 'low')),
        ],
      })
    }
    return normalizeProfile({
      name: uniqueProfileName(t('templateDeveloperName')),
      description: t('templateDeveloperDesc'),
      orchestrator: fast.provider ? { provider: fast.provider, model: fast.model, effort: '' } : null,
      roles: [
        makeRole('Planner', t('tplDevPlannerDesc'), t('tplDevPlannerInstr'), modelOf(strong), { readOnly: true, outputSchema: planSchema }),
        makeRole('Implementer', t('tplDevImplDesc'), t('tplDevImplInstr'), modelOf(strong)),
        makeRole('Tester', t('tplDevTesterDesc'), t('tplDevTesterInstr'), modelOf(fast)),
        makeRole('Reviewer', t('tplDevReviewerDesc'), t('tplDevReviewerInstr'), modelOf(cross), { readOnly: true, outputSchema: reviewSchema }),
      ],
    })
  }

  function buildClassicDeveloperTemplate(routes) {
    return buildTemplateProfile('developer', routes)
  }

  async function applyOp(op, payload, revision) {
    if (typeof revision === 'number' && Number.isFinite(revision) && revision !== state.revision) {
      const error = new Error(t('errRevision'))
      error.code = 'REVISION'
      throw error
    }
    switch (op) {
      case 'profile.create': {
        if (state.profiles.length >= LIMITS.profiles) throw new Error(t('errProfilesLimit', { max: LIMITS.profiles }))
        const profile = validateProfile({ name: uniqueProfileName(text(payload?.name, LIMITS.name) || t('defaultProfileName')), roles: [emptyRole(0)] })
        return persist({ ...state, profiles: [...state.profiles, profile] })
      }
      case 'profile.createTemplate': {
        if (state.profiles.length >= LIMITS.profiles) throw new Error(t('errProfilesLimit', { max: LIMITS.profiles }))
        const tpl = text(payload?.template, 40)
        if (!['developer', 'review', 'research', 'writing'].includes(tpl)) {
          throw new Error(t('errUnknownOp', { op: `profile.createTemplate:${tpl}` }))
        }
        const profile = validateProfile(buildTemplateProfile(tpl, await catalog()))
        return persist({ ...state, profiles: [...state.profiles, profile] })
      }
      case 'profile.duplicate': {
        if (state.profiles.length >= LIMITS.profiles) throw new Error(t('errProfilesLimit', { max: LIMITS.profiles }))
        const source = findProfile(payload?.id)
        if (!source) throw new Error(t('errProfileNotFound'))
        const copy = normalizeProfile({
          ...source,
          id: `profile-${randomUUID()}`,
          revision: 1,
          name: uniqueProfileName(t('copySuffix', { name: source.name })),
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
        if (!existing) throw new Error(t('errProfileNotFound'))
        const clash = state.profiles.some((profile) => profile.id !== incoming.id && profile.name.toLowerCase() === incoming.name.toLowerCase())
        if (clash) throw new Error(t('errProfileNameClash', { name: incoming.name }))
        const updated = { ...incoming, revision: existing.revision + 1 }
        return persist({ ...state, profiles: state.profiles.map((profile) => (profile.id === updated.id ? updated : profile)) })
      }
      case 'profile.delete': {
        const id = text(payload?.id, 120)
        if (!findProfile(id)) throw new Error(t('errProfileNotFound'))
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
        if (!targetId) throw new Error(t('errTargetMissing'))
        const profileId = text(payload?.profileId, 120)
        if (profileId && !findProfile(profileId)) throw new Error(t('errProfileNotFound'))
        const map = { ...state.assignments[scope] }
        if (profileId) map[targetId] = profileId
        else delete map[targetId]
        return persist({ ...state, assignments: { ...state.assignments, [scope]: map } })
      }
      default:
        throw new Error(t('errUnknownOp', { op }))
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
      if (size > limit) throw new Error(t('errBodyTooLarge'))
      chunks.push(chunk)
    }
    if (!chunks.length) return {}
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      throw new Error(t('errInvalidJson'))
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
      apiVersion: API_VERSION,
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
      runHistory,
    }
  }

  /**
   * Run one sample prompt on a role's model without creating a worker. It uses a
   * live root session as the call context and streams the answer back to the
   * Settings page so the user can check the role header before delegating.
   */
  async function runRoleTest(body) {
    let role
    if (body?.role && typeof body.role === 'object') {
      role = normalizeRole(body.role, 0)
    } else {
      const profile = findProfile(text(body?.profileId, 120))
      if (!profile) throw new Error(t('errProfileNotFound'))
      role = profile.roles.find((entry) => entry.id === text(body?.roleId, 120))
      if (!role) throw new Error(t('errRoleNotFound'))
    }
    if (!role.model?.provider || !role.model?.model) throw new Error(t('errNoModel', { name: role.name || '?' }))
    const llm = svc('llm')
    if (!llm || typeof llm.stream !== 'function') throw new Error(t('errLlmUnavailable'))
    const sample = (typeof body?.sample === 'string' ? body.sample.trim() : '').slice(0, LIMITS.sample)
      || t('errTestSampleDefault')
    const schemaPrompt = role.outputSchema
      ? t('testSchemaHint', { schema: JSON.stringify(role.outputSchema) })
      : ''
    // The call needs a session to bill and trace against: any live root session.
    const live = (svc('agents')?.list?.() ?? []).find((entry) => sessionOf(entry)?.header?.origin !== 'subagent')
    if (!live) throw new Error(t('errNoLiveSession'))
    const signal = AbortSignal.timeout(45000)
    const startedAt = Date.now()
    let out = ''
    let finish = ''
    try {
      const effort = role.model.effort ? { reasoningEffort: role.model.effort } : {}
      const stream = await llm.stream({
        provider: role.model.provider,
        model: role.model.model,
        ...effort,
        sessionId: live.id,
        purpose: 'worker-profile-test',
        signal,
        system: roleHeader(role) + schemaPrompt,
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
        throw new Error(t('errTestTimeout'))
      }
      throw error
    }
    let schemaCheck = { checked: false, ok: true }
    if (role.outputSchema) {
      const parsed = extractJsonObject(out)
      if (!parsed) {
        schemaCheck = { checked: true, ok: false, error: t('errSchemaNotObject') }
      } else {
        const required = Array.isArray(role.outputSchema.required) ? role.outputSchema.required : []
        const missing = required.filter((key) => !Object.hasOwn(parsed, key))
        schemaCheck = missing.length
          ? { checked: true, ok: false, error: t('errSchemaMissingReq', { fields: missing.join(', ') }) }
          : { checked: true, ok: true }
      }
    }
    return { text: out, finish, provider: role.model.provider, model: role.model.model, elapsedMs: Date.now() - startedAt, schemaCheck }
  }

  function extractJsonObject(raw) {
    const trimmed = String(raw || '').trim()
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
    const candidate = fenced ? fenced[1].trim() : trimmed
    const start = candidate.indexOf('{')
    const end = candidate.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    try {
      const parsed = JSON.parse(candidate.slice(start, end + 1))
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  /**
   * Generate and persist a tailored worker profile from a user project
   * description using a selected model and the live model catalog.
   */
  async function generateProfile(body) {
    if (state.profiles.length >= LIMITS.profiles) throw new Error(t('errProfilesLimit', { max: LIMITS.profiles }))
    const description = text(body?.description, LIMITS.sample)
    if (!description) throw new Error(t('errGenerateDescEmpty'))
    const provider = text(body?.provider, 120)
    const model = text(body?.model, 160)
    if (!provider || !model) throw new Error(t('errGenerateModelRequired'))
    const llm = svc('llm')
    if (!llm || typeof llm.stream !== 'function') throw new Error(t('errLlmUnavailable'))
    const live = (svc('agents')?.list?.() ?? []).find((entry) => sessionOf(entry)?.header?.origin !== 'subagent')
    if (!live) throw new Error(t('errNoLiveSession'))

    const routes = await catalog()
    const validRoutes = new Set(routes.map((entry) => routeKey(entry)))
    const fallbackRoute = validRoutes.has(routeKey({ provider, model })) ? { provider, model } : (routes[0] || { provider, model })
    const sanitizeModel = (input) => {
      const p = text(input?.provider, 120)
      const m = text(input?.model, 160)
      const e = text(input?.effort, 40)
      if (p && m && (!validRoutes.size || validRoutes.has(routeKey({ provider: p, model: m })))) {
        return { provider: p, model: m, effort: e }
      }
      return { provider: fallbackRoute.provider, model: fallbackRoute.model, effort: e }
    }

    const catalogLines = routes.length
      ? routes.map((entry) => `- ${entry.provider}/${entry.model}${entry.name && entry.name !== entry.model ? ` (${entry.name})` : ''}`)
      : [`- ${provider}/${model}`]
    const systemPrompt = [
      'You design specialized worker-team profiles for DeepSeek Harness (DSH).',
      'Return ONLY a single valid JSON object (no prose outside JSON).',
      'Design principles:',
      '- Lightweight orchestrator: chooses a fast/cheap model when available and includes instructions to delegate immediately via `role_run` (in parallel when independent) instead of doing heavy reasoning or coding itself.',
      '- Specialized roles (3 to 7 roles, max 16): clear single-responsibility roles tailored to the user project.',
      '- Assign fast models to exploration/scripts/orchestration and strong/pro models to deep reasoning, architecture, coding and review (preferring a different provider for review if available).',
      '- Use "context": "fresh" for all roles.',
      '- Add a compact JSON Schema "outputSchema" (root "type": "object", serialized < 8192 chars) on planning, triage, or review roles; use null for free-text/coding roles.',
      '- Write names, descriptions, and instructions in the same language as the user description (fallback: ' + hostLang() + ').',
      '',
      'Available models in this host (use ONLY exact provider and model values from this list):',
      ...catalogLines,
      '',
      'Required JSON shape:',
      JSON.stringify({
        name: 'Short profile name',
        description: 'What this team does',
        orchestrator: { provider, model, effort: 'low', instructions: 'Orchestrator delegation guidance' },
        roles: [
          {
            name: 'Role Name',
            description: 'What this role owns',
            instructions: 'System prompt for the worker',
            model: { provider, model, effort: 'medium' },
            context: 'fresh',
            outputSchema: null,
          },
        ],
      }),
    ].join('\n')

    const signal = AbortSignal.timeout(60000)
    let out = ''
    try {
      const stream = await llm.stream({
        provider,
        model,
        sessionId: live.id,
        purpose: 'worker-profile-generate',
        signal,
        system: systemPrompt,
        messages: [{ role: 'user', content: [{ type: 'text', text: description }] }],
      })
      for await (const chunk of stream) {
        if (!chunk || typeof chunk !== 'object') continue
        if (chunk.type === 'text-delta') {
          const piece = typeof chunk.text === 'string' ? chunk.text : typeof chunk.delta === 'string' ? chunk.delta : ''
          if (piece && out.length < 48 * 1024) out += piece
          continue
        }
        if (chunk.type === 'finish') break
      }
    } catch (error) {
      if (signal.aborted || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw new Error(t('errGenerateTimeout'))
      }
      throw error
    }

    const parsed = extractJsonObject(out)
    if (!parsed || !Array.isArray(parsed.roles) || !parsed.roles.length) {
      throw new Error(t('errGenerateInvalidJson'))
    }
    const orch = parsed.orchestrator && typeof parsed.orchestrator === 'object' ? parsed.orchestrator : {}
    const orchModel = sanitizeModel(orch)
    const usedRoleNames = new Set()
    const uniqueRoleName = (base) => {
      if (!usedRoleNames.has(base.toLowerCase())) {
        usedRoleNames.add(base.toLowerCase())
        return base
      }
      let idx = 2
      while (usedRoleNames.has(`${base} ${idx}`.toLowerCase())) idx += 1
      const candidate = `${base} ${idx}`
      usedRoleNames.add(candidate.toLowerCase())
      return candidate
    }
    const rawRoles = parsed.roles.slice(0, LIMITS.roles).map((entry, idx) => ({
      id: `role-${randomUUID()}`,
      order: idx,
      name: uniqueRoleName(text(entry?.name, LIMITS.roleName) || t('defaultRoleName', { n: idx + 1 })),
      description: text(entry?.description, LIMITS.description),
      instructions: typeof entry?.instructions === 'string' ? entry.instructions.slice(0, LIMITS.instructions) : '',
      context: 'fresh',
      preset: '',
      outputSchema: entry?.outputSchema && typeof entry.outputSchema === 'object' && !Array.isArray(entry.outputSchema) && entry.outputSchema.type === 'object'
        ? entry.outputSchema
        : null,
      model: sanitizeModel(entry?.model),
      tools: { allow: [], deny: [] },
    }))

    const profile = validateProfile({
      id: `profile-${randomUUID()}`,
      revision: 1,
      name: uniqueProfileName(text(parsed.name, LIMITS.name) || t('defaultProfileName')),
      description: text(parsed.description, LIMITS.description),
      orchestrator: {
        provider: orchModel.provider,
        model: orchModel.model,
        effort: orchModel.effort,
        instructions: typeof orch.instructions === 'string' ? orch.instructions.slice(0, LIMITS.instructions) : '',
      },
      roles: rawRoles,
    })

    if (state.profiles.length >= LIMITS.profiles) throw new Error(t('errProfilesLimit', { max: LIMITS.profiles }))
    await persist({ ...state, profiles: [...state.profiles, profile] })
    return { profileId: profile.id }
  }

  /** HTTP handler for the Settings page; the route is registered once per process. */
  const routeHandler = async (req, res) => {
    if (closed) {
      sendJson(res, 503, { error: t('errReloading') })
      return
    }
    if (!isLoopback(req)) {
      sendJson(res, 403, { error: t('errLocalOnly') })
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
      if (route === '/generate' && req.method === 'POST') {
        const body = await readBody(req)
        const generated = await generateProfile(body)
        sendJson(res, 200, { ...(await stateView(url)), profileId: generated.profileId })
        return
      }
      sendJson(res, 404, { error: t('errUnknownRoute', { route }) })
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
