/**
 * Client half of `dsh-worker-profiles`: the Settings page that edits the global
 * profile library and assigns a profile to a workspace or to one session.
 *
 * Data comes from the host half over its loopback HTTP API; the page never
 * writes files itself.
 */

window.__ModuleLoader__.load({
  id: 'dsh-worker-profiles',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useMemo } = React

    const API_PREFIX = 'dsh-worker-profiles'
    const EXPECTED_API_VERSION = 3

    const DICTS = {
      en: {
        title: 'Worker profiles',
        intro: 'Global library of worker teams. Every role has a name, its tasks, instructions, tool policy and the model that runs it. A workspace picks the profile it works with; a single session may override that choice.',
        globalNote: 'Roles, models and instructions are global: editing here changes every project that uses this profile.',
        profiles: 'Profiles',
        newProfile: 'New profile',
        duplicate: 'Copy',
        remove: 'Delete',
        name: 'Profile name',
        description: 'Profile description',
        orchestrator: 'Orchestrator model (suggested for new sessions)',
        roles: 'Roles',
        addRole: 'Add role',
        roleName: 'Role name',
        roleDesc: 'What this role does',
        roleInstructions: 'Role instructions (system prompt of the worker)',
        roleModel: 'Model',
        roleEffort: 'Reasoning effort',
        toolsAllow: 'Allowed tools (comma separated, empty = all)',
        toolsDeny: 'Denied tools (comma separated)',
        save: 'Save changes',
        saving: 'Saving…',
        reloading: 'Reloading…',
        reloaded: 'Catalogue reloaded',
        revert: 'Discard changes',
        reload: 'Reload',
        assignment: 'Assignment per project',
        workspaceCol: 'Workspace',
        profileCol: 'Profile',
        defaultOption: '— no profile —',
        sessions: 'Session overrides',
        sessionCol: 'Session',
        noSessions: 'No live sessions.',
        noWorkspaces: 'No workspace registered.',
        emptyProfiles: 'No profile yet: create one, or reload to get the sample profiles.',
        emptyRoles: 'This profile has no role yet.',
        unavailable: 'model not available',
        error: 'Error',
        saved: 'Saved',
        assigned: 'Assignment saved',
        dirty: 'Unsaved changes',
        confirmDelete: 'Delete the profile "{name}"? Workspaces and sessions using it lose the assignment.',
        confirmDiscard: 'Discard unsaved changes?',
        moveUp: 'Move up',
        moveDown: 'Move down',
        rolesCount: '{n} roles',
        modelRequired: 'Choose a model',
        pickerNone: 'Worker profile',
        pickerInherit: 'workspace default',
        menuTitle: 'Worker profile',
        menuInherit: 'Use the workspace default',
        unverified: 'availability unverified',
        catalogNote: 'These providers did not return a model list ({list}): their models are still selectable, flagged as unverified.',
        catalogRestricted: 'The selectable models are the routes the host authorizes for workers. To widen the list, change the subagent model selection in the host settings.',
        context: 'Context',
        contextFresh: 'Fresh',
        contextFork: 'Fork',
        contextUnavailable: 'Fork is not available on this host: the worker starts with a fresh context.',
        preset: 'Preset',
        presetPlaceholder: 'preset id (empty = session preset)',
        presetHint: 'Agent preset for this worker: it owns persona and tools, so the role adds no instructions or restrictions. Empty = the session preset.',
        outputSchema: 'Expected result (JSON Schema)',
        outputSchemaHint: 'JSON Schema of the object the worker must return. Empty = free text.',
        schemaInvalidJson: 'Invalid JSON.',
        schemaInvalidRoot: 'The root must be a JSON object with "type": "object".',
        schemaTooLarge: 'Schema too large: the serialised form must stay under 8192 characters.',
        testRole: 'Test',
        testing: 'Testing…',
        testNoTools: 'The test runs the model alone: no tools, no writes on the task board.',
        testSample: 'In one short sentence, say what you would do first on this task.',
        orchestratorInstructions: 'Orchestrator instructions',
        orchestratorSuggestion: 'Used by the sessions that start from this profile: the orchestrator picks the roles and hands out their tasks.',
        tapToRetry: 'tap to retry',
        presetOverridesRole: 'Managed by preset: role instructions and tool policy are ignored.',
        presetRequiresFresh: 'Presets always start with a fresh context.',
        generateProfile: 'Generate from description',
        generateTitle: 'Generate a worker profile',
        generateDescLabel: 'Project goal or domain description',
        generateDescPlaceholder: 'e.g. I need to invent a new CPU microarchitecture idea and publish at ISCA, modifying a cycle-accurate simulator and plotting results.',
        generateModel: 'Generator model',
        generateRun: 'Generate profile',
        generating: 'Generating…',
        generateCancel: 'Cancel',
        generated: 'Profile generated',
        newChoiceTitle: 'How do you want to create the new profile?',
        newFromScratch: 'Start from scratch (empty)',
        newFromDeveloperTemplate: 'Template: Classic Developer',
        newFromReviewTemplate: 'Template: Code Review',
        newFromResearchTemplate: 'Template: Research',
        newFromWritingTemplate: 'Template: Writing',
        apiMismatch: 'The plugin backend is running an older version. Restart DSH Desktop to finish updating.',
        searchModels: 'Filter…',
        noMatches: 'No matching option.',
        effortDefault: 'Default',
        effortLow: 'Low',
        effortMedium: 'Medium',
        effortHigh: 'High',
        readOnly: 'Read-only role (deny write & shell tools)',
        readOnlyHint: 'Automatically blocks write/edit/delete/shell tools for this worker without listing tool names manually.',
        schemaPresetPlan: 'Plan',
        schemaPresetReview: 'Review',
        schemaPresetExplore: 'Explore',
        schemaPresetClear: 'Clear',
        schemaCheckOk: 'JSON Schema check passed',
        schemaCheckFail: 'JSON Schema check failed: {error}',
        historyTitle: 'Recent role_run executions ({n})',
        historyEmpty: 'No role_run executions recorded in this session yet.',
        historyTime: 'Time',
        historyRole: 'Role',
        historyModel: 'Model',
        historyDuration: 'Duration',
        historyStatus: 'Status',
      },
      it: {
        title: 'Profili worker',
        intro: 'Libreria globale di team di worker. Ogni ruolo ha un nome, i suoi compiti, le istruzioni, la politica dei tool e il modello che lo esegue. Un workspace sceglie il profilo con cui lavora; una singola sessione può sovrascrivere la scelta.',
        globalNote: 'Ruoli, modelli e istruzioni sono globali: modifiche qui cambiano ogni progetto che usa questo profilo.',
        profiles: 'Profili',
        newProfile: 'Nuovo profilo',
        duplicate: 'Copia',
        remove: 'Elimina',
        name: 'Nome del profilo',
        description: 'Descrizione del profilo',
        orchestrator: 'Modello orchestratore (suggerito per le nuove sessioni)',
        roles: 'Ruoli',
        addRole: 'Aggiungi ruolo',
        roleName: 'Nome del ruolo',
        roleDesc: 'Compiti del ruolo',
        roleInstructions: 'Istruzioni del ruolo (system prompt del worker)',
        roleModel: 'Modello',
        roleEffort: 'Reasoning effort',
        toolsAllow: 'Tool consentiti (separati da virgola, vuoto = tutti)',
        toolsDeny: 'Tool negati (separati da virgola)',
        save: 'Salva modifiche',
        saving: 'Salvataggio…',
        reloading: 'Ricarica…',
        reloaded: 'Elenco modelli aggiornato',
        revert: 'Annulla modifiche',
        reload: 'Ricarica',
        assignment: 'Assegnazione per progetto',
        workspaceCol: 'Workspace',
        profileCol: 'Profilo',
        defaultOption: '— nessun profilo —',
        sessions: 'Override di sessione',
        sessionCol: 'Sessione',
        noSessions: 'Nessuna sessione attiva.',
        noWorkspaces: 'Nessun workspace registrato.',
        emptyProfiles: 'Nessun profilo: creane uno, oppure ricarica per ottenere i profili di esempio.',
        emptyRoles: 'Questo profilo non ha ancora ruoli.',
        unavailable: 'modello non disponibile',
        error: 'Errore',
        saved: 'Salvato',
        assigned: 'Assegnazione salvata',
        dirty: 'Modifiche non salvate',
        confirmDelete: 'Eliminare il profilo "{name}"? I workspace e le sessioni che lo usano perdono l\'assegnazione.',
        confirmDiscard: 'Scartare le modifiche non salvate?',
        moveUp: 'Sposta su',
        moveDown: 'Sposta giù',
        rolesCount: '{n} ruoli',
        modelRequired: 'Scegli un modello',
        pickerNone: 'Profilo worker',
        pickerInherit: 'default del workspace',
        menuTitle: 'Profilo worker',
        menuInherit: 'Usa il default del workspace',
        unverified: 'disponibilità da verificare',
        catalogNote: 'Questi provider non hanno restituito l\'elenco dei modelli ({list}): i loro modelli restano selezionabili, marcati come «da verificare».',
        catalogRestricted: 'I modelli selezionabili sono le rotte che l\'host autorizza per i worker. Per ampliare l\'elenco cambia la selezione modelli dei subagent nelle impostazioni dell\'host.',
        context: 'Contesto',
        contextFresh: 'Nuovo',
        contextFork: 'Fork',
        contextUnavailable: 'Il contesto fork non è disponibile su questo host: il worker parte con un contesto nuovo.',
        preset: 'Preset',
        presetPlaceholder: 'id del preset (vuoto = preset della sessione)',
        presetHint: 'Preset agente del worker: persona e tool vengono dal preset, quindi il ruolo non aggiunge istruzioni né restrizioni. Vuoto = preset della sessione.',
        outputSchema: 'Risultato atteso (JSON Schema)',
        outputSchemaHint: 'JSON Schema dell\'oggetto che il worker deve restituire. Vuoto = testo libero.',
        schemaInvalidJson: 'JSON non valido.',
        schemaInvalidRoot: 'La radice deve essere un oggetto JSON con "type": "object".',
        schemaTooLarge: 'Schema troppo grande: la forma serializzata deve restare sotto 8192 caratteri.',
        testRole: 'Prova',
        testing: 'Prova in corso…',
        testNoTools: 'La prova esegue solo il modello: nessun tool, nessuna scrittura sulla board dei task.',
        testSample: 'In una frase breve, indica da cosa inizieresti su questo compito.',
        orchestratorInstructions: 'Istruzioni dell\'orchestratore',
        orchestratorSuggestion: 'Usate dalle sessioni che partono da questo profilo: l\'orchestratore sceglie i ruoli e assegna i loro compiti.',
        tapToRetry: 'tocca per riprovare',
        presetOverridesRole: 'Gestito dal preset: istruzioni e politica dei tool sono ignorate.',
        presetRequiresFresh: 'I preset partono sempre con un contesto nuovo.',
        generateProfile: 'Genera da descrizione',
        generateTitle: 'Genera un profilo worker',
        generateDescLabel: 'Descrizione del progetto o obiettivo',
        generateDescPlaceholder: 'es. Devo inventare qualcosa in ambito CPU per pubblicare su ISCA, modificando il simulatore cycle-accurate e generando plot.',
        generateModel: 'Modello generatore',
        generateRun: 'Genera profilo',
        generating: 'Generazione…',
        generateCancel: 'Annulla',
        generated: 'Profilo generato',
        newChoiceTitle: 'Come vuoi creare il nuovo profilo?',
        newFromScratch: 'Parti da zero (vuoto)',
        newFromDeveloperTemplate: 'Template: Developer classico',
        newFromReviewTemplate: 'Template: Code Review',
        newFromResearchTemplate: 'Template: Research',
        newFromWritingTemplate: 'Template: Writing',
        apiMismatch: 'Il backend del plugin sta eseguendo una versione precedente. Riavvia DSH Desktop per completare l\'aggiornamento.',
        searchModels: 'Filtra…',
        noMatches: 'Nessun risultato.',
        effortDefault: 'Default',
        effortLow: 'Basso',
        effortMedium: 'Medio',
        effortHigh: 'Alto',
        readOnly: 'Ruolo solo lettura (nega tool di scrittura e shell)',
        readOnlyHint: 'Blocca automaticamente i tool di scrittura/modifica/eliminazione/shell per questo worker senza indicarli a mano.',
        schemaPresetPlan: 'Piano',
        schemaPresetReview: 'Review',
        schemaPresetExplore: 'Esplorazione',
        schemaPresetClear: 'Svuota',
        schemaCheckOk: 'Validazione JSON Schema superata',
        schemaCheckFail: 'JSON Schema non valido: {error}',
        historyTitle: 'Esecuzioni recenti role_run ({n})',
        historyEmpty: 'Nessuna esecuzione role_run registrata finora.',
        historyTime: 'Ora',
        historyRole: 'Ruolo',
        historyModel: 'Modello',
        historyDuration: 'Durata',
        historyStatus: 'Esito',
      },
      zh: {
        title: 'Worker 团队配置',
        intro: '全局 Worker 团队配置库。每个角色都有名称、职责、系统指令、工具策略以及指定运行的模型。工作区可选择默认使用的配置，单个会话也可临时覆盖。',
        globalNote: '角色、模型和指令均为全局配置：在此修改会影响所有使用该配置的项目。',
        profiles: '配置列表',
        newProfile: '新建配置',
        duplicate: '复制',
        remove: '删除',
        name: '配置名称',
        description: '配置描述',
        orchestrator: '编排器模型（新会话推荐）',
        roles: '角色列表',
        addRole: '添加角色',
        roleName: '角色名称',
        roleDesc: '角色职责',
        roleInstructions: '角色指令（Worker 的系统提示词）',
        roleModel: '模型',
        roleEffort: '推理强度',
        toolsAllow: '允许的工具（逗号分隔，留空 = 全部）',
        toolsDeny: '禁用的工具（逗号分隔）',
        save: '保存修改',
        saving: '保存中…',
        reloading: '重载中…',
        reloaded: '模型列表已刷新',
        revert: '放弃修改',
        reload: '刷新',
        assignment: '按项目分配',
        workspaceCol: '工作区',
        profileCol: '配置',
        defaultOption: '— 不使用配置 —',
        sessions: '会话覆盖',
        sessionCol: '会话',
        noSessions: '暂无活动会话。',
        noWorkspaces: '暂无已注册工作区。',
        emptyProfiles: '暂无配置：请新建一个，或点击刷新加载示例配置。',
        emptyRoles: '该配置尚未添加角色。',
        unavailable: '模型不可用',
        error: '错误',
        saved: '已保存',
        assigned: '分配已保存',
        dirty: '有未保存的修改',
        confirmDelete: '确定删除配置 "{name}"？使用该配置的工作区和会话将取消关联。',
        confirmDiscard: '确定放弃未保存的修改？',
        moveUp: '上移',
        moveDown: '下移',
        rolesCount: '{n} 个角色',
        modelRequired: '选择模型',
        pickerNone: 'Worker 配置',
        pickerInherit: '工作区默认',
        menuTitle: 'Worker 配置',
        menuInherit: '使用工作区默认',
        unverified: '可用性未验证',
        catalogNote: '以下提供方未返回模型列表（{list}）：其模型仍可选择，但已标记为「未验证」。',
        catalogRestricted: '可选模型来自宿主为 Worker 授权的路由。如需扩展列表，请在宿主设置中调整 Subagent 模型选择。',
        context: '上下文',
        contextFresh: '新建 (Fresh)',
        contextFork: '分叉 (Fork)',
        contextUnavailable: '当前宿主不支持分叉上下文：Worker 将以全新上下文启动。',
        preset: '预设',
        presetPlaceholder: '预设 ID（留空 = 使用会话预设）',
        presetHint: 'Worker 的 Agent 预设：人设和工具由预设接管，角色不再附加指令或工具限制。留空 = 使用会话预设。',
        outputSchema: '期望输出 (JSON Schema)',
        outputSchemaHint: 'Worker 必须返回的 JSON 对象 Schema。留空 = 纯文本输出。',
        schemaInvalidJson: '无效的 JSON。',
        schemaInvalidRoot: '根节点必须是包含 "type": "object" 的 JSON 对象。',
        schemaTooLarge: 'Schema 过大：序列化后必须小于 8192 个字符。',
        testRole: '测试',
        testing: '测试中…',
        testNoTools: '测试仅直接调用模型：不启用工具，也不会向任务板写入内容。',
        testSample: '请用简短的一句话说明你会如何开始处理这个任务。',
        orchestratorInstructions: '编排器指令',
        orchestratorSuggestion: '供使用此配置的会话参考：编排器负责挑选角色并分配任务。',
        tapToRetry: '点击重试',
        presetOverridesRole: '已由预设接管：角色指令与工具策略将被忽略。',
        presetRequiresFresh: '使用预设时始终以全新上下文启动。',
        generateProfile: '根据描述生成',
        generateTitle: '生成 Worker 配置',
        generateDescLabel: '项目目标或领域描述',
        generateDescPlaceholder: '例如：我需要在 CPU 微架构方向提出创新并发表到 ISCA，需要修改周期精确模拟器并绘制实验图表。',
        generateModel: '生成模型',
        generateRun: '生成配置',
        generating: '生成中…',
        generateCancel: '取消',
        generated: '配置已生成',
        newChoiceTitle: '如何创建新配置？',
        newFromScratch: '从零开始（空白）',
        newFromDeveloperTemplate: '模板：经典 Developer',
        newFromReviewTemplate: '模板：Code Review',
        newFromResearchTemplate: '模板：Research',
        newFromWritingTemplate: '模板：Writing',
        apiMismatch: '插件后端仍在运行旧版本，请重启 DSH Desktop 以完成更新。',
        searchModels: '筛选…',
        noMatches: '无匹配项。',
        effortDefault: '默认',
        effortLow: '低',
        effortMedium: '中',
        effortHigh: '高',
        readOnly: '只读角色（禁用写入与 Shell 工具）',
        readOnlyHint: '自动禁用此 Worker 的写入/编辑/删除/Shell 工具，无需手动填写工具名。',
        schemaPresetPlan: '计划',
        schemaPresetReview: '审查',
        schemaPresetExplore: '探索',
        schemaPresetClear: '清空',
        schemaCheckOk: 'JSON Schema 校验通过',
        schemaCheckFail: 'JSON Schema 校验失败：{error}',
        historyTitle: '近期 role_run 执行记录 ({n})',
        historyEmpty: '当前会话尚未记录任何 role_run 执行。',
        historyTime: '时间',
        historyRole: '角色',
        historyModel: '模型',
        historyDuration: '耗时',
        historyStatus: '状态',
      },
    }

    function localeId(ctx) {
      try {
        const snapshot = ctx.locale.getLocale()
        return String(snapshot?.id || snapshot?.locale || 'en').toLowerCase()
      } catch {
        return 'en'
      }
    }

    function makeT(ctx) {
      const id = localeId(ctx)
      const lang = id.startsWith('it') ? 'it' : id.startsWith('zh') ? 'zh' : 'en'
      const dict = DICTS[lang] || DICTS.en
      return (key, vars) => {
        const raw = dict[key] || DICTS.en[key] || key
        return vars ? raw.replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? '')) : raw
      }
    }

    const C = {
      text: 'var(--dsw-alias-label-primary)',
      muted: 'var(--dsw-alias-label-secondary)',
      tertiary: 'var(--dsw-alias-label-tertiary)',
      line: 'var(--dsw-alias-border-l1)',
      line2: 'var(--dsw-alias-border-l2)',
      layer1: 'var(--dsw-alias-bg-layer-1)',
      layer2: 'var(--dsw-alias-bg-layer-2)',
      layer3: 'var(--dsw-alias-bg-layer-3)',
      base: 'var(--dsw-alias-bg-base)',
      accent: 'var(--dsw-alias-brand-primary)',
      error: 'var(--dsw-alias-state-error-primary)',
      success: 'var(--dsw-alias-state-success-primary)',
    }

    // Sizes follow the host settings surface and its primitives: 16/24 titles,
    // 14/22 body, 13px field labels, 28px small buttons, 32px inputs, 0.5px
    // hairlines and the radius/elevation tokens.
    const S = {
      page: { color: C.text, maxWidth: '720px', margin: '0', padding: '0 0 24px', fontFamily: 'inherit' },
      h1: { fontSize: '16px', lineHeight: '24px', fontWeight: 500, margin: '0 0 4px' },
      intro: { fontSize: '14px', lineHeight: '22px', color: C.tertiary, margin: '0 0 12px', maxWidth: '68ch' },
      note: {
        fontSize: '12px',
        lineHeight: '18px',
        color: C.tertiary,
        margin: '0 0 12px',
        padding: '8px 10px',
        border: '0.5px solid var(--dsw-alias-border-l1)',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-layer-1)',
      },
      bar: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', margin: '0 0 16px' },
      button: {
        appearance: 'none',
        height: '28px',
        padding: '0 10px',
        fontSize: '12px',
        lineHeight: '18px',
        fontFamily: 'inherit',
        borderRadius: 'var(--dsw-radius-sm)',
        border: 'none',
        background: 'transparent',
        color: C.text,
        cursor: 'pointer',
        boxShadow: 'inset 0 0 0 0.5px var(--dsw-alias-border-l3)',
      },
      buttonPrimary: {
        appearance: 'none',
        height: '28px',
        padding: '0 10px',
        fontSize: '12px',
        lineHeight: '18px',
        fontFamily: 'inherit',
        borderRadius: 'var(--dsw-radius-sm)',
        border: 'none',
        background: 'var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary))',
        color: 'var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base))',
        cursor: 'pointer',
        fontWeight: 600,
      },
      buttonGhost: {
        appearance: 'none',
        height: '24px',
        padding: '0 6px',
        fontSize: '12px',
        lineHeight: '18px',
        fontFamily: 'inherit',
        borderRadius: 'var(--dsw-radius-sm)',
        border: 'none',
        background: 'transparent',
        color: C.muted,
        cursor: 'pointer',
      },
      layout: { display: 'flex', flexDirection: 'column', gap: '16px' },
      list: { display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: '6px' },
      listItem: (active) => ({
        textAlign: 'left',
        border: `0.5px solid ${active ? 'var(--dsw-alias-border-l4)' : C.line}`,
        background: active ? C.layer2 : 'transparent',
        color: C.text,
        borderRadius: 'var(--dsw-radius-md)',
        padding: '6px 10px',
        cursor: 'pointer',
        display: 'block',
        minWidth: '160px',
        flex: '0 1 auto',
        fontFamily: 'inherit',
      }),
      listName: { fontSize: '13px', lineHeight: '20px', fontWeight: 500, display: 'block' },
      listMeta: { fontSize: '12px', lineHeight: '18px', color: C.tertiary, display: 'block' },
      panel: {
        border: '0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l1))',
        background: 'var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-1))',
        borderRadius: 'var(--dsw-radius-xl)',
        padding: '12px 14px',
      },
      field: { display: 'block', margin: '0 0 12px' },
      label: { display: 'block', fontSize: '13px', lineHeight: '20px', fontWeight: 500, color: C.text, margin: '0 0 6px' },
      hint: { display: 'block', fontSize: '12px', lineHeight: '18px', color: C.tertiary, margin: '4px 0 0' },
      input: {
        width: '100%',
        boxSizing: 'border-box',
        minHeight: '32px',
        border: '0.5px solid var(--dsw-alias-border-l4)',
        background: C.layer3,
        color: C.text,
        borderRadius: 'var(--dsw-radius-md)',
        padding: '6px 12px',
        fontSize: '14px',
        lineHeight: '22px',
        fontFamily: 'inherit',
      },
      textarea: {
        width: '100%',
        boxSizing: 'border-box',
        border: '0.5px solid var(--dsw-alias-border-l4)',
        background: C.layer3,
        color: C.text,
        borderRadius: 'var(--dsw-radius-md)',
        padding: '6px 12px',
        fontSize: '14px',
        lineHeight: '22px',
        fontFamily: 'inherit',
        minHeight: '64px',
        resize: 'vertical',
      },
      row: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: '10px' },
      role: {
        border: '0.5px solid var(--dsw-alias-border-l1)',
        borderRadius: 'var(--dsw-radius-lg)',
        padding: '12px',
        margin: '0 0 10px',
        background: 'transparent',
      },
      roleHead: { display: 'flex', gap: '8px', alignItems: 'center', margin: '0 0 10px' },
      roleTitle: { fontSize: '13px', lineHeight: '20px', fontWeight: 500, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      section: {
        margin: '20px 0 0',
        padding: '12px 14px',
        border: '0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l1))',
        borderRadius: 'var(--dsw-radius-xl)',
        background: 'var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-1))',
      },
      sectionTitle: { fontSize: '13px', lineHeight: '20px', fontWeight: 500, margin: '0 0 8px' },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: '13px', lineHeight: '20px' },
      th: { textAlign: 'left', color: C.tertiary, fontWeight: 400, padding: '6px 8px', borderBottom: '0.5px solid var(--dsw-alias-border-l2)', fontSize: '12px', lineHeight: '18px' },
      td: { padding: '6px 8px', borderBottom: '0.5px solid var(--dsw-alias-border-l1)', color: C.text, verticalAlign: 'middle' },
      status: { fontSize: '12px', lineHeight: '18px', color: C.tertiary },
      errorBox: { border: '0.5px solid var(--dsw-alias-state-error-primary)', color: C.error, borderRadius: 'var(--dsw-radius-md)', padding: '8px 10px', fontSize: '12px', lineHeight: '18px', margin: '0 0 12px', whiteSpace: 'pre-wrap' },
      okText: { fontSize: '12px', lineHeight: '18px', color: C.success },
      pillWrap: { position: 'relative', display: 'inline-flex', alignItems: 'center' },
    }

    // The selector must read like a host control, not like a native form field:
    // 13px text, no visible border until hover, a small chevron instead of the
    // browser arrow.
    const PILL_CSS = [
      '.dsh-wp-pill{position:relative;display:inline-flex;align-items:center}',
      '.dsh-wp-pill select{appearance:none;-webkit-appearance:none;height:26px;max-width:220px;padding:0 20px 0 6px;',
      // A transparent select makes Chromium paint the native list white while the
      // inherited text stays light. The base surface keeps the list dark and is
      // visually identical to the surrounding row.
      'border:1px solid transparent;border-radius:6px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);',
      'font:inherit;font-size:13px;line-height:26px;cursor:pointer;text-overflow:ellipsis}',
      '.dsh-wp-pill select option{background-color:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}',
      '.dsh-wp-pill select option:checked{background-color:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.dsh-wp-pill select option:disabled{color:var(--dsw-alias-label-secondary)}',
      '.dsh-wp-pill select:hover{border-color:var(--dsw-alias-border-l1);color:var(--dsw-alias-label-primary)}',
      '.dsh-wp-pill select:focus-visible{outline:1px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.dsh-wp-pill .dsh-wp-caret{position:absolute;right:4px;display:flex;align-items:center;pointer-events:none;',
      'color:var(--dsw-alias-label-secondary)}',
    ].join('')

    // Native option lists on the Settings page follow the same rule, so a dark
    // theme never paints white rows with light text.
    const PAGE_CSS = [
      '.dsh-wp-page select option{background-color:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}',
      '.dsh-wp-page select option:checked{background-color:var(--dsw-alias-bg-layer-2)}',
    ].join('')

    // Copied from the host menu primitive (Menu.module.css): 13px/20px rows,
    // 34px min height, 6x8 padding, radius md, and the elevated surface.
    const OVERLAY_CSS = [
      '.dsh-wp-menu{box-sizing:border-box;padding:4px;display:flex;flex-direction:column;gap:0;border:0;',
      'border-radius:var(--dsw-radius-lg,10px);background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-overlay));',
      'backdrop-filter:var(--dsw-menu-backdrop-filter,none);box-shadow:var(--dsw-elevation-prominent,0 12px 32px rgba(0,0,0,.45));',
      'min-width:min(180px,calc(100vw - 24px));max-width:min(360px,calc(100vw - 24px))}',
      '.dsh-wp-menu .dsh-wp-label{padding:6px 8px;font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary)}',
      '.dsh-wp-menu .dsh-wp-item{display:flex;align-items:center;gap:6px;width:100%;min-height:34px;padding:6px 8px;',
      'border:none;border-radius:var(--dsw-radius-md,8px);background:transparent;cursor:pointer;font:inherit;font-size:13px;',
      'line-height:20px;color:var(--dsw-alias-label-primary);text-align:left}',
      '@media (hover:hover){.dsh-wp-menu .dsh-wp-item:hover{background:var(--dsw-alias-interactive-bg-hover)}}',
      '.dsh-wp-menu .dsh-wp-item:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:none}',
      '.dsh-wp-menu .dsh-wp-check{flex:none;width:14px;height:14px;display:inline-flex;align-items:center;justify-content:center;',
      'font-size:13px;line-height:14px;color:var(--dsw-alias-label-primary)}',
      '.dsh-wp-menu .dsh-wp-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    ].join('')

    async function call(route, body) {
      const url = new URL(`${API_PREFIX}/${route}`.replace(/^\//, ''), document.baseURI).href
      const options = body === undefined
        ? { method: 'GET' }
        : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      let response = await fetch(url, options)
      // The host answers 503 while its plugin context is being replaced; one
      // short retry covers a reload that lands between two clicks.
      if (response.status === 503) {
        await new Promise((resolve) => setTimeout(resolve, 400))
        response = await fetch(url, options)
      }
      let payload = {}
      try {
        payload = await response.json()
      } catch {
        payload = {}
      }
      if (!response.ok) {
        const error = new Error(payload?.error || `HTTP ${response.status}`)
        error.status = response.status
        throw error
      }
      return payload
    }

    function clone(value) {
      return JSON.parse(JSON.stringify(value))
    }

    function newId(prefix) {
      return `${prefix}-${Math.random().toString(36).slice(2, 10)}`
    }

    function splitList(value) {
      return String(value || '').split(',').map((item) => item.trim()).filter(Boolean)
    }

    function modelKey(model) {
      return model && model.provider && model.model ? `${model.provider}::${model.model}` : ''
    }

    // ── role result schema (JSON Schema of what the worker returns) ──────────

    /** Canonical textarea text for a stored schema object. */
    function schemaText(value) {
      return value && typeof value === 'object' ? JSON.stringify(value, null, 2) : ''
    }

    /** Parse one schema text into `{ ok, value, key }`, `key` being a dict key. */
    function parseSchemaText(text) {
      const raw = String(text ?? '').trim()
      if (!raw) return { ok: true, value: null, key: null }
      let parsed
      try {
        parsed = JSON.parse(raw)
      } catch {
        return { ok: false, value: null, key: 'schemaInvalidJson' }
      }
      // A schema must be a plain object whose root is an object.
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.type !== 'object') {
        return { ok: false, value: null, key: 'schemaInvalidRoot' }
      }
      if (JSON.stringify(parsed).length > 8192) return { ok: false, value: null, key: 'schemaTooLarge' }
      return { ok: true, value: parsed, key: null }
    }

    /**
     * Dictionary key of the problem in a schema text, or `null` when the text is
     * acceptable. Shared by the role editor (inline message) and the page (save
     * gating), so both always agree on what is valid.
     */
    function schemaError(text) {
      return parseSchemaText(text).key
    }

    // ── shared profile state for the in-session selectors ────────────────────

    const profileListeners = new Set()

    /** Tell every mounted selector that the assignment changed. */
    function notifyProfiles() {
      for (const listener of profileListeners) {
        try {
          listener()
        } catch { /* a broken listener must not stop the others */ }
      }
    }

    /** Write a session override and wake the other selectors. */
    async function assignProfile(sessionId, profileId) {
      const write = (revision) => call('action', {
        op: 'assign',
        payload: { scope: 'session', targetId: sessionId, profileId },
        revision,
      })
      const state = await call('state')
      let next
      try {
        next = await write(state.revision)
      } catch (error) {
        // The store moved on between the read and the write: re-read once and
        // retry, so a concurrent edit elsewhere does not lose this assignment.
        if (error?.status !== 409) throw error
        const fresh = await call('state')
        next = await write(fresh.revision)
      }
      notifyProfiles()
      return next
    }

    /** Load the profile library and the active profile of one session. */
    function useProfiles(sessionId) {
      const [data, setData] = useState(null)
      const [tick, setTick] = useState(0)
      useEffect(() => {
        const listener = () => setTick((value) => value + 1)
        profileListeners.add(listener)
        return () => profileListeners.delete(listener)
      }, [])
      useEffect(() => {
        let alive = true
        const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
        call(`state${query}`)
          .then((next) => {
            if (alive) setData(next)
          })
          .catch(() => {
            if (alive) setData(null)
          })
        return () => {
          alive = false
        }
      }, [sessionId, tick])
      return data
    }

    function inheritLabel(t, data, sessionId) {
      const inherited = data?.assignments?.workspaces?.[data?.workspaceId || ''] || ''
      const name = (data?.profiles || []).find((profile) => profile.id === inherited)?.name
      return name ? `${t('menuInherit')} · ${name}` : t('menuInherit')
    }

    /**
     * Compact selector in the New Session row: it writes the session override
     * before the first message, so the role tools exist from the first step.
     */
    function WorkerProfilePill(props) {
      const t = makeT(props?.ctx || { locale: { getLocale: () => ({ id: 'en' }) } })
      const sessionId = props?.sessionId || ''
      const data = useProfiles(sessionId)
      // Bumped when a write fails, so the row is rebuilt from the last loaded
      // data instead of keeping a selection the host never accepted.
      const [restore, setRestore] = useState(0)
      if (!data || !(data.profiles || []).length) return null
      const override = data.assignments?.sessions?.[sessionId] || ''
      const options = [h('option', { key: '__inherit', value: '' }, `${t('pickerNone')} · ${t('pickerInherit')}`)]
        .concat((data.profiles || []).map((profile) => h('option', { key: profile.id, value: profile.id }, profile.name)))
      return h('span', { className: 'dsh-wp-pill', style: S.pillWrap },
        h('style', { key: 'css' }, PILL_CSS),
        h('select', {
          key: `select:${restore}`,
          style: { appearance: 'none', maxWidth: '220px' },
          title: inheritLabel(t, data, sessionId),
          'aria-label': t('pickerNone'),
          value: override,
          onChange: (event) => {
            const target = event?.target
            void assignProfile(sessionId, target?.value || '').catch(() => {
              // The write failed: put the previous value back on screen.
              if (target) target.value = override
              setRestore((value) => value + 1)
            })
          },
        }, options),
        h('svg', {
          key: 'caret',
          className: 'dsh-wp-caret',
          width: 12,
          height: 12,
          viewBox: '0 0 12 12',
          'aria-hidden': 'true',
          style: { position: 'absolute', right: '4px', pointerEvents: 'none', color: C.muted },
        }, h('path', { d: 'M3 4.5 6 7.5 9 4.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' })))
    }

    // ── header icon and its overlay menu ─────────────────────────────────────

    // The header clips its actions, so the menu lives in `shell.overlay` and the
    // icon only publishes where it should be drawn.
    const overlayState = { open: false, sessionId: '', rect: null, listeners: new Set() }

    function notifyOverlay() {
      for (const listener of overlayState.listeners) {
        try {
          listener()
        } catch { /* one broken listener must not stop the overlay */ }
      }
    }

    function openOverlay(sessionId, rect) {
      overlayState.open = true
      overlayState.sessionId = sessionId
      overlayState.rect = rect
      notifyOverlay()
    }

    function closeOverlay() {
      if (!overlayState.open) return
      overlayState.open = false
      notifyOverlay()
    }

    const iconButtonStyle = {
      appearance: 'none',
      WebkitAppearance: 'none',
      border: 'none',
      background: 'transparent',
      color: C.muted,
      width: '26px',
      height: '26px',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: '6px',
      cursor: 'pointer',
      padding: '0',
      flex: 'none',
    }

    /** Worker-profile glyph: two roles of one team. */
    function profileGlyph() {
      return h('svg', {
        width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': 'true',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round',
      },
      h('circle', { key: 'a', cx: 6, cy: 5.5, r: 2.1 }),
      h('path', { key: 'b', d: 'M2.3 12.3c.4-2 1.9-3.1 3.7-3.1s3.3 1.1 3.7 3.1' }),
      h('circle', { key: 'c', cx: 11.3, cy: 6.2, r: 1.6 }),
      h('path', { key: 'd', d: 'M9.7 12.3c.3-1.5 1.4-2.3 2.7-2.3.8 0 1.5.3 2 1' }))
    }

    /** Small header control beside the Session title. */
    function WorkerProfileHeaderButton(props) {
      const t = makeT(props?.ctx || { locale: { getLocale: () => ({ id: 'en' }) } })
      const sessionId = props?.sessionId || ''
      const label = t('menuTitle')
      const [expanded, setExpanded] = useState(overlayState.open)
      useEffect(() => {
        const listener = () => setExpanded(overlayState.open)
        overlayState.listeners.add(listener)
        return () => overlayState.listeners.delete(listener)
      }, [])
      return h('button', {
        type: 'button',
        style: iconButtonStyle,
        title: label,
        'aria-label': label,
        'aria-haspopup': 'menu',
        'aria-expanded': expanded,
        onMouseEnter: (event) => {
          event.currentTarget.style.background = 'var(--dsw-alias-bg-layer-2)'
          event.currentTarget.style.color = 'var(--dsw-alias-label-primary)'
        },
        onMouseLeave: (event) => {
          event.currentTarget.style.background = 'transparent'
          event.currentTarget.style.color = C.muted
        },
        onClick: (event) => {
          if (overlayState.open) {
            closeOverlay()
            return
          }
          const rect = event.currentTarget.getBoundingClientRect()
          openOverlay(sessionId, { left: rect.left, top: rect.top, bottom: rect.bottom, right: rect.right })
        },
      }, profileGlyph())
    }

    /** The menu itself, drawn in the frame-wide overlay layer. */
    function WorkerProfileOverlay(props) {
      const t = makeT(props?.ctx || { locale: { getLocale: () => ({ id: 'en' }) } })
      const [state, setState] = useState({ open: overlayState.open, sessionId: overlayState.sessionId, data: null, error: false, assignError: '' })

      const load = (sessionId) => {
        call(`state?sessionId=${encodeURIComponent(sessionId || '')}`)
          .then((next) => setState((current) => ({ ...current, data: next, error: false, assignError: '' })))
          .catch(() => setState((current) => ({ ...current, data: null, error: true })))
      }

      useEffect(() => {
        const listener = () => {
          const open = overlayState.open
          const sessionId = overlayState.sessionId
          setState((current) => ({ ...current, open, sessionId, assignError: '', ...(open ? {} : { data: null, error: false }) }))
          if (open) load(sessionId)
        }
        overlayState.listeners.add(listener)
        if (overlayState.open) {
          setState((current) => ({ ...current, open: true, sessionId: overlayState.sessionId }))
          load(overlayState.sessionId)
        }
        return () => overlayState.listeners.delete(listener)
      }, [])

      useEffect(() => {
        if (!state.open) return
        const onPointer = (event) => {
          const host = typeof document !== 'undefined' && document.querySelector ? document.querySelector('.dsh-wp-overlay') : null
          if (host && !host.contains(event.target)) closeOverlay()
        }
        const onKey = (event) => {
          if (event.key === 'Escape') closeOverlay()
        }
        if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('mousedown', onPointer, true)
        if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('keydown', onKey)
        return () => {
          if (typeof document !== 'undefined' && document.removeEventListener) document.removeEventListener('mousedown', onPointer, true)
          if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('keydown', onKey)
        }
      }, [state.open])

      if (!state.open) return null
      const data = state.data
      const rect = overlayState.rect || { left: 12, bottom: 60 }
      const override = data?.assignments?.sessions?.[state.sessionId] || ''
      const choose = (profileId) => {
        setState((current) => ({ ...current, assignError: '' }))
        assignProfile(state.sessionId, profileId)
          .then(() => closeOverlay())
          // Keep the menu open on failure so the message is readable, and leave
          // the assignment untouched.
          .catch((error) => setState((current) => ({ ...current, assignError: String(error?.message || error) })))
      }
      const row = (id, selected, label) => h('button', {
        key: id,
        type: 'button',
        role: 'menuitemradio',
        'aria-checked': selected,
        className: 'dsh-wp-item',
        onClick: () => choose(id === '__inherit' ? '' : id),
      }, h('span', { className: 'dsh-wp-check' }, selected ? '✓' : ''), h('span', { className: 'dsh-wp-text' }, label))

      const viewportWidth = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 0
      const rightInset = viewportWidth ? Math.max(12, viewportWidth - rect.right) : 12

      return h('div', {
        className: 'dsh-wp-overlay dsh-wp-menu',
        role: 'menu',
        style: {
          position: 'fixed',
          right: `${rightInset}px`,
          top: `${rect.bottom + 4}px`,
          maxHeight: 'min(360px, calc(100vh - 24px))',
          overflowY: 'auto',
          zIndex: 1100,
        },
      },
      h('style', { key: 'css' }, OVERLAY_CSS),
      h('div', { className: 'dsh-wp-label' }, t('menuTitle')),
      state.assignError
        ? h('div', { className: 'dsh-wp-label', style: { ...S.status, color: C.error, padding: '4px 8px 6px' } }, `${t('error')}: ${state.assignError}`)
        : null,
      data
        ? [row('__inherit', !override, inheritLabel(t, data, state.sessionId))]
          .concat((data.profiles || []).map((profile) => row(profile.id, override === profile.id, profile.name)))
        : h('div', {
            className: 'dsh-wp-label',
            style: { cursor: state.error ? 'pointer' : 'default' },
            onClick: state.error ? () => load(state.sessionId) : undefined,
          }, state.error ? `${t('error')}: ${t('tapToRetry')}` : '…'))
    }

    /** Model choices grouped by provider, plus the value a role already holds. */
    function modelOptions(t, models, current) {
      const key = modelKey(current)
      const list = (models || []).map((entry) => ({
        value: modelKey(entry),
        label: `${entry.name || entry.model} — ${entry.model}${entry.available === 'unknown' ? ` · ${t('unverified')}` : ''}`,
        group: entry.provider,
      }))
      if (key && !list.some((option) => option.value === key)) {
        list.unshift({ value: key, label: `${key} (${t('unavailable')})` })
      }
      return [{ value: '', label: t('modelRequired') }].concat(list)
    }

    /**
     * Host-styled select: a 32px field that opens the same menu surface the app
     * uses, instead of a native `<select>` whose size and popup cannot follow
     * the theme.
     */
    function FieldSelect({ value, options, placeholder, disabled, searchable, onChange }) {
      const [open, setOpen] = useState(false)
      const [rect, setRect] = useState(null)
      const [query, setQuery] = useState('')
      const showSearch = searchable === true || (searchable !== false && (options || []).length > 8)
      const current = (options || []).find((option) => option.value === value)
      const label = current ? current.label : (placeholder || '')
      const needle = query.trim().toLowerCase()
      const filtered = needle
        ? (options || []).filter((option) => `${option.label || ''} ${option.group || ''} ${option.value || ''}`.toLowerCase().includes(needle))
        : (options || [])

      useEffect(() => {
        if (!open && query) setQuery('')
      }, [open])

      useEffect(() => {
        if (!open) return
        const getMenu = () => (typeof document !== 'undefined' && document.querySelector ? document.querySelector('.dsh-wp-select-menu') : null)
        const onPointer = (event) => {
          const menu = getMenu()
          const field = event.target?.closest?.('.dsh-wp-select-field')
          if (menu && !menu.contains(event.target) && !field) setOpen(false)
        }
        const onKey = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        const onScroll = (event) => {
          const menu = getMenu()
          if (menu && menu.contains(event.target)) return
          setOpen(false)
        }
        if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('mousedown', onPointer, true)
        if (typeof window !== 'undefined' && window.addEventListener) {
          window.addEventListener('keydown', onKey)
          window.addEventListener('scroll', onScroll, true)
        }
        return () => {
          if (typeof document !== 'undefined' && document.removeEventListener) document.removeEventListener('mousedown', onPointer, true)
          if (typeof window !== 'undefined' && window.removeEventListener) {
            window.removeEventListener('keydown', onKey)
            window.removeEventListener('scroll', onScroll, true)
          }
        }
      }, [open])

      const rows = []
      if (showSearch) {
        rows.push(h('div', { key: '__search', style: { position: 'sticky', top: 0, padding: '4px', background: 'var(--dsw-menu-surface-fill, var(--dsw-alias-bg-overlay))', zIndex: 1 } },
          h('input', {
            type: 'search',
            className: 'dsh-wp-select-search',
            placeholder: 'Filter…',
            value: query,
            style: { ...S.input, minHeight: '28px', padding: '4px 8px', fontSize: '12px' },
            onMouseDown: (event) => event.stopPropagation?.(),
            onClick: (event) => event.stopPropagation?.(),
            onChange: (event) => setQuery(event.target.value),
          })))
      }
      let group = null
      for (const option of filtered) {
        if (option.group && option.group !== group) {
          group = option.group
          rows.push(h('div', { key: `group:${group}`, className: 'dsh-wp-label' }, group))
        }
        rows.push(h('button', {
          key: option.value || '__empty',
          type: 'button',
          role: 'menuitemradio',
          'aria-checked': option.value === value,
          className: 'dsh-wp-item',
          onClick: () => {
            onChange(option.value)
            setOpen(false)
          },
        },
        h('span', { className: 'dsh-wp-check' }, option.value === value ? '✓' : ''),
        h('span', { className: 'dsh-wp-text' }, option.label)))
      }
      if (!filtered.length) {
        rows.push(h('div', { key: '__empty_filter', className: 'dsh-wp-label' }, '—'))
      }

      const field = h('button', {
        type: 'button',
        className: 'dsh-wp-select-field',
        disabled: Boolean(disabled),
        'aria-haspopup': 'listbox',
        'aria-expanded': open,
        style: {
          ...S.input,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          textAlign: 'left',
          cursor: disabled ? 'default' : 'pointer',
          opacity: disabled ? 0.55 : 1,
        },
        onClick: (event) => {
          if (disabled) return
          if (open) {
            setOpen(false)
            return
          }
          const box = event.currentTarget.getBoundingClientRect()
          const vh = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 800
          const flipUp = box.bottom + 280 > vh && box.top > 280
          setRect({ left: box.left, top: box.top, bottom: box.bottom, width: box.width, flipUp, vh })
          setOpen(true)
        },
      },
      h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: current ? C.text : C.tertiary } }, label || placeholder || ''),
      h('svg', {
        width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': 'true',
        style: { flex: 'none', color: C.tertiary },
      }, h('path', { d: 'M3 4.5 6 7.5 9 4.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' })))

      const menu = open && rect
        ? h('div', {
            className: 'dsh-wp-menu dsh-wp-select-menu',
            role: 'listbox',
            style: {
              position: 'fixed',
              left: `${rect.left}px`,
              ...(rect.flipUp
                ? { bottom: `${Math.max(12, rect.vh - rect.top + 4)}px`, maxHeight: `${Math.min(320, Math.max(120, rect.top - 16))}px` }
                : { top: `${rect.bottom + 4}px`, maxHeight: `${Math.min(320, Math.max(120, rect.vh - rect.bottom - 16))}px` }),
              overflowY: 'auto',
              minWidth: `${Math.max(rect.width, 200)}px`,
              zIndex: 1100,
            },
          },
          h('style', { key: 'css' }, OVERLAY_CSS),
          rows)
        : null

      return h('span', { style: { display: 'block', position: 'relative' } }, field, menu)
    }

    function RoleEditor({ t, profileId, providers, role, index, total, models, onChange, onRemove, onMove, onSchemaText }) {
      const set = (patch) => onChange({ ...role, ...patch })
      const setModel = (model) => set({ model })

      // The schema text lives here, not on the draft: a half-typed JSON document
      // must never reach the profile. Only a valid parse is propagated.
      const [schemaDraft, setSchemaDraft] = useState(() => schemaText(role.outputSchema))
      const storedSchema = schemaText(role.outputSchema)
      // Adopt a schema replaced from outside (discard, reload); text that still
      // describes the stored value is left exactly as the user typed it.
      useEffect(() => {
        const parsed = parseSchemaText(schemaDraft)
        if (parsed.ok && schemaText(parsed.value) === storedSchema) return
        setSchemaDraft(storedSchema)
      }, [storedSchema])

      const changeSchema = (text) => {
        setSchemaDraft(text)
        if (onSchemaText) onSchemaText(role.id, text)
        const parsed = parseSchemaText(text)
        if (!parsed.ok) return
        set({ outputSchema: parsed.value })
      }
      const schemaIssue = schemaError(schemaDraft)

      const idleTest = { pending: false, done: false, text: '', finish: '', model: '', elapsedMs: null, error: '', schemaCheck: null }
      const [test, setTest] = useState(idleTest)

      const runTest = () => {
        if (test.pending) return
        setTest({ ...idleTest, pending: true })
        void call('test', { profileId, roleId: role.id, role, sample: t('testSample') })
          .then((result) => setTest({
            ...idleTest,
            pending: false,
            done: true,
            text: String(result?.text || ''),
            finish: String(result?.finish || ''),
            model: String(result?.model || ''),
            elapsedMs: Number.isFinite(result?.elapsedMs) ? result.elapsedMs : null,
            schemaCheck: result?.schemaCheck || null,
          }))
          .catch((caught) => setTest({
            ...idleTest,
            done: true,
            error: String(caught?.message || caught),
          }))
      }

      const header = h('div', { style: S.roleHead },
        h('span', { style: S.roleTitle }, `${index + 1}. ${role.name || t('roleName')}`),
        h('button', {
          type: 'button',
          style: S.buttonGhost,
          title: t('testRole'),
          disabled: test.pending,
          onClick: runTest,
        }, test.pending ? t('testing') : t('testRole')),
        h('button', { type: 'button', style: S.buttonGhost, title: t('moveUp'), disabled: index === 0, onClick: () => onMove(-1) }, '↑'),
        h('button', { type: 'button', style: S.buttonGhost, title: t('moveDown'), disabled: index === total - 1, onClick: () => onMove(1) }, '↓'),
        h('button', { type: 'button', style: S.buttonGhost, onClick: onRemove }, t('remove')))

      const hasPreset = Boolean(String(role.preset || '').trim())

      const nameAndModel = h('div', { style: S.row },
        h('label', { style: S.field },
          h('span', { style: S.label }, t('roleName')),
          h('input', { style: S.input, maxLength: 60, value: role.name || '', onChange: (event) => set({ name: event.target.value }) })),
        h('label', { style: S.field },
          h('span', { style: S.label }, t('roleModel')),
          h(FieldSelect, {
            value: modelKey(role.model),
            options: modelOptions(t, models, role.model),
            placeholder: t('modelRequired'),
            onChange: (next) => {
              if (!next) {
                setModel({ provider: '', model: '', effort: role.model?.effort || '' })
                return
              }
              const [provider, ...rest] = next.split('::')
              setModel({ provider, model: rest.join('::'), effort: role.model?.effort || '' })
            },
          })))

      const description = h('label', { style: S.field },
        h('span', { style: S.label }, t('roleDesc')),
        h('textarea', { style: { ...S.textarea, minHeight: '48px' }, maxLength: 1200, value: role.description || '', onChange: (event) => set({ description: event.target.value }) }))

      const instructions = h('label', { style: S.field },
        h('span', { style: S.label }, t('roleInstructions')),
        h('textarea', {
          style: { ...S.textarea, opacity: hasPreset ? 0.55 : 1 },
          maxLength: 6000,
          disabled: hasPreset,
          value: role.instructions || '',
          onChange: (event) => set({ instructions: event.target.value }),
        }),
        hasPreset ? h('span', { style: S.hint }, t('presetOverridesRole')) : null)

      const effortOptions = [
        { value: '', label: t('effortDefault') },
        { value: 'low', label: t('effortLow') },
        { value: 'medium', label: t('effortMedium') },
        { value: 'high', label: t('effortHigh') },
      ]
      const effort = h('label', { style: S.field },
        h('span', { style: S.label }, t('roleEffort')),
        h(FieldSelect, {
          searchable: false,
          value: role.model?.effort || '',
          options: effortOptions,
          placeholder: t('effortDefault'),
          onChange: (next) => set({ model: { ...(role.model || {}), effort: next } }),
        }))

      const readOnlyToggle = h('label', { style: { ...S.field, display: 'flex', flexDirection: 'column', gap: '2px', opacity: hasPreset ? 0.55 : 1 } },
        h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 500, cursor: hasPreset ? 'default' : 'pointer' } },
          h('input', {
            type: 'checkbox',
            disabled: hasPreset,
            checked: Boolean(role.readOnly),
            onChange: (event) => set({ readOnly: Boolean(event?.target?.checked) }),
          }),
          t('readOnly')),
        h('span', { style: S.hint }, t('readOnlyHint')))

      const tools = h('div', { style: S.row },
        h('label', { style: S.field },
          h('span', { style: S.label }, t('toolsAllow')),
          h('input', {
            style: { ...S.input, opacity: hasPreset ? 0.55 : 1 },
            disabled: hasPreset,
            value: (role.tools?.allow || []).join(', '),
            onChange: (event) => set({ tools: { ...(role.tools || {}), allow: splitList(event.target.value) } }),
          })),
        h('label', { style: S.field },
          h('span', { style: S.label }, t('toolsDeny')),
          h('input', {
            style: { ...S.input, opacity: hasPreset ? 0.55 : 1 },
            disabled: hasPreset,
            value: (role.tools?.deny || []).join(', '),
            onChange: (event) => set({ tools: { ...(role.tools || {}), deny: splitList(event.target.value) } }),
          })))

      // `fork` only exists when the host can hand a worker the parent context,
      // so the option is dropped (and explained) instead of silently failing.
      const contextOptions = [{ value: 'fresh', label: t('contextFresh') }]
      if (providers?.fork) contextOptions.push({ value: 'fork', label: t('contextFork') })
      const contextField = h('label', { style: S.field },
        h('span', { style: S.label }, t('context')),
        h(FieldSelect, {
          disabled: hasPreset,
          value: hasPreset ? 'fresh' : (providers?.fork ? (role.context === 'fork' ? 'fork' : 'fresh') : 'fresh'),
          options: contextOptions,
          placeholder: t('contextFresh'),
          onChange: (next) => set({ context: next === 'fork' ? 'fork' : 'fresh' }),
        }),
        hasPreset
          ? h('span', { style: S.hint }, t('presetRequiresFresh'))
          : (providers?.fork ? null : h('span', { style: S.hint }, t('contextUnavailable'))))

      const presetField = h('label', { style: S.field },
        h('span', { style: S.label }, t('preset')),
        h('input', {
          style: S.input,
          maxLength: 160,
          value: role.preset || '',
          placeholder: t('presetPlaceholder'),
          onChange: (event) => {
            const preset = event.target.value
            set(preset.trim() ? { preset, context: 'fresh' } : { preset })
          },
        }),
        h('span', { style: S.hint }, t('presetHint')))

      const contextAndPreset = h('div', { style: S.row }, contextField, presetField)

      // Invalid text stays local, so the inline error is the only feedback the
      // role needs; the page disables Save until it parses again.
      const SCHEMA_PRESETS = {
        plan: {
          type: 'object',
          properties: {
            goal: { type: 'string' },
            steps: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, acceptance: { type: 'string' } }, required: ['title', 'acceptance'] } },
          },
          required: ['goal', 'steps'],
        },
        review: {
          type: 'object',
          properties: {
            verdict: { type: 'string', enum: ['accept', 'minor_revisions', 'major_revisions', 'reject'] },
            flaws: { type: 'array', items: { type: 'object', properties: { severity: { type: 'string', enum: ['critical', 'major', 'minor'] }, issue: { type: 'string' }, fix: { type: 'string' } }, required: ['severity', 'issue', 'fix'] } },
          },
          required: ['verdict', 'flaws'],
        },
        explore: {
          type: 'object',
          properties: {
            files: { type: 'array', items: { type: 'string' } },
            symbols: { type: 'array', items: { type: 'string' } },
            notes: { type: 'string' },
          },
          required: ['files', 'notes'],
        },
      }
      const schemaPresetBar = h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', margin: '0 0 6px' } },
        h('button', { type: 'button', style: S.buttonGhost, onClick: () => changeSchema(JSON.stringify(SCHEMA_PRESETS.plan, null, 2)) }, t('schemaPresetPlan')),
        h('button', { type: 'button', style: S.buttonGhost, onClick: () => changeSchema(JSON.stringify(SCHEMA_PRESETS.review, null, 2)) }, t('schemaPresetReview')),
        h('button', { type: 'button', style: S.buttonGhost, onClick: () => changeSchema(JSON.stringify(SCHEMA_PRESETS.explore, null, 2)) }, t('schemaPresetExplore')),
        schemaDraft.trim() ? h('button', { type: 'button', style: S.buttonGhost, onClick: () => changeSchema('') }, t('schemaPresetClear')) : null)
      const schemaField = h('label', { style: S.field },
        h('span', { style: S.label }, t('outputSchema')),
        schemaPresetBar,
        h('textarea', {
          style: { ...S.textarea, minHeight: '96px' },
          value: schemaDraft,
          placeholder: '{\n  "type": "object"\n}',
          spellCheck: false,
          onChange: (event) => changeSchema(event.target.value),
        }),
        h('span', { style: S.hint }, t('outputSchemaHint')),
        schemaIssue ? h('span', { style: { ...S.hint, color: C.error }, role: 'alert' }, t(schemaIssue)) : null)

      const schemaCheckNote = test.schemaCheck?.checked
        ? h('div', {
            style: { ...S.hint, color: test.schemaCheck.ok ? C.success : C.error, margin: '0 0 4px' },
            role: test.schemaCheck.ok ? 'status' : 'alert',
          }, test.schemaCheck.ok ? t('schemaCheckOk') : t('schemaCheckFail', { error: test.schemaCheck.error || '' }))
        : null

      const testResult = !test.done ? null : h('div', { style: { margin: '10px 0 0' } },
        test.error
          ? h('div', { style: { ...S.errorBox, margin: '0 0 6px' } }, `${t('error')}: ${test.error}`)
          : h('div', { style: { whiteSpace: 'pre-wrap', fontSize: '13px', lineHeight: '20px', color: C.text, margin: '0 0 6px' } }, test.text),
        schemaCheckNote,
        test.error
          ? null
          : h('div', { style: { ...S.hint, margin: '0 0 2px' } }, `${test.model || '—'} · ${test.elapsedMs ?? 0} ms`),
        h('div', { style: S.hint }, t('testNoTools')))

      return h('div', { style: S.role }, header, nameAndModel, description, instructions, effort, contextAndPreset, readOnlyToggle, schemaField, tools, testResult)
    }

    function WorkerProfilesPage({ ctx }) {
      const t = makeT(ctx)
      const [data, setData] = useState(null)
      const [status, setStatus] = useState('loading')
      const [error, setError] = useState('')
      const [selectedId, setSelectedId] = useState('')
      const [draft, setDraft] = useState(null)
      const [busy, setBusy] = useState(false)
      const [flash, setFlash] = useState('')
      // Schema text as it is being typed inside each role editor: the editor
      // owns the textarea, the page only needs it to gate Save.
      const [schemaTexts, setSchemaTexts] = useState({})
      const [genOpen, setGenOpen] = useState(false)
      const [newOpen, setNewOpen] = useState(false)
      const [historyOpen, setHistoryOpen] = useState(false)
      const [genDesc, setGenDesc] = useState('')
      const [genModel, setGenModel] = useState('')
      const [generating, setGenerating] = useState(false)

      /** Show a short confirmation in the toolbar. */
      const announce = (message) => {
        setFlash(message)
        const timer = setTimeout(() => setFlash((current) => (current === message ? '' : current)), 3000)
        if (timer && typeof timer.unref === 'function') timer.unref()
      }

      const dirty = useMemo(() => {
        if (!draft || !data) return false
        const original = data.profiles.find((profile) => profile.id === draft.id)
        return original ? JSON.stringify(original) !== JSON.stringify(draft) : false
      }, [draft, data])
      const schemaBlocked = (draft?.roles || []).some((role) => schemaError(schemaTexts[role.id] || '') !== null)
      const refreshing = status === 'loading' && Boolean(data)

      const load = async (preferId, refresh = false) => {
        setStatus('loading')
        setError('')
        if (refresh) setFlash(t('reloading'))
        try {
          const query = []
          const sessionId = data?.sessionId
          if (sessionId) query.push(`sessionId=${encodeURIComponent(sessionId)}`)
          if (refresh) query.push('refresh=1')
          const next = await call(`state${query.length ? `?${query.join('&')}` : ''}`)
          setData(next)
          const wanted = preferId || selectedId || next.activeProfileId || next.profiles[0]?.id || ''
          const profile = next.profiles.find((entry) => entry.id === wanted) || null
          setSelectedId(profile ? profile.id : '')
          setDraft(profile ? clone(profile) : null)
          setSchemaTexts({})
          setStatus('ready')
          if (refresh) announce(t('reloaded'))
        } catch (caught) {
          setError(String(caught?.message || caught))
          setStatus('error')
        }
      }

      useEffect(() => {
        void load()
      }, [])

      const run = async (op, payload, picker) => {
        setBusy(true)
        setError('')
        try {
          const next = await call('action', { op, payload, revision: data?.revision })
          setData(next)
          const target = picker ? picker(next) : next.profiles.find((entry) => entry.id === draft?.id)
          if (target) {
            setSelectedId(target.id)
            setDraft(clone(target))
          } else if (!next.profiles.length) {
            setSelectedId('')
            setDraft(null)
          }
          setSchemaTexts({})
          notifyProfiles()
          announce(t(op === 'assign' ? 'assigned' : 'saved'))
          return next
        } catch (caught) {
          setError(String(caught?.message || caught))
          if (caught?.status === 409) await load()
          return null
        } finally {
          setBusy(false)
        }
      }

      const pick = (profile) => {
        if (dirty && !window.confirm(t('confirmDiscard'))) return
        setSelectedId(profile.id)
        setDraft(clone(profile))
        setSchemaTexts({})
      }

      const create = async (template = '') => {
        if (dirty && !window.confirm(t('confirmDiscard'))) return
        const before = new Set((data?.profiles || []).map((profile) => profile.id))
        setNewOpen(false)
        if (template) {
          await run('profile.createTemplate', { template }, (next) => next.profiles.find((profile) => !before.has(profile.id)))
          return
        }
        await run('profile.create', {}, (next) => next.profiles.find((profile) => !before.has(profile.id)))
      }

      const duplicate = async () => {
        if (!selectedId) return
        if (dirty && !window.confirm(t('confirmDiscard'))) return
        const before = new Set((data?.profiles || []).map((profile) => profile.id))
        await run('profile.duplicate', { id: selectedId }, (next) => next.profiles.find((profile) => !before.has(profile.id)))
      }

      const remove = async () => {
        if (!draft) return
        if (!window.confirm(t('confirmDelete', { name: draft.name }))) return
        await run('profile.delete', { id: draft.id }, (next) => next.profiles[0])
      }

      const save = async () => {
        if (!draft) return
        await run('profile.update', { profile: draft }, () => draft)
      }

      const assign = async (scope, targetId, profileId) => {
        await run('assign', { scope, targetId, profileId }, null)
      }

      const profileName = (id) => (data?.profiles || []).find((profile) => profile.id === id)?.name || ''

      const renderList = () => {
        const profiles = data?.profiles || []
        if (!profiles.length) return h('div', { style: S.status }, t('emptyProfiles'))
        return h('div', { style: S.list }, profiles.map((profile) => h('button', {
          key: profile.id,
          type: 'button',
          style: S.listItem(profile.id === selectedId),
          onClick: () => pick(profile),
        },
        h('span', { style: S.listName }, profile.name),
        h('span', { style: S.listMeta }, `${t('rolesCount', { n: profile.roles.length })}${data?.activeProfileId === profile.id ? ' · ●' : ''}`))))
      }

      const renderRoles = () => {
        if (!draft) return null
        if (!draft.roles.length) return h('div', { style: S.status }, t('emptyRoles'))
        return draft.roles.map((role, index) => h(RoleEditor, {
          key: role.id,
          t,
          profileId: draft.id,
          providers: data?.providers,
          role,
          index,
          total: draft.roles.length,
          models: data?.models || [],
          onChange: (next) => setDraft({ ...draft, roles: draft.roles.map((entry) => (entry.id === role.id ? next : entry)) }),
          onSchemaText: (roleId, text) => setSchemaTexts((current) => (
            current[roleId] === text ? current : { ...current, [roleId]: text }
          )),
          onRemove: () => setDraft({ ...draft, roles: draft.roles.filter((entry) => entry.id !== role.id) }),
          onMove: (delta) => {
            const roles = [...draft.roles]
            const target = index + delta
            if (target < 0 || target >= roles.length) return
            const moved = roles.splice(index, 1)[0]
            roles.splice(target, 0, moved)
            setDraft({ ...draft, roles })
          },
        }))
      }

      const renderEditor = () => {
        if (!draft) return null
        const nameField = h('label', { style: S.field },
          h('span', { style: S.label }, t('name')),
          h('input', { style: S.input, maxLength: 80, value: draft.name || '', onChange: (event) => setDraft({ ...draft, name: event.target.value }) }))
        const descriptionField = h('label', { style: S.field },
          h('span', { style: S.label }, t('description')),
          h('textarea', { style: { ...S.textarea, minHeight: '52px' }, maxLength: 1200, value: draft.description || '', onChange: (event) => setDraft({ ...draft, description: event.target.value }) }))
        // Instructions may be written before a model is picked: the object then
        // keeps empty provider/model, and only goes back to `null` when both are
        // empty, so typing here never silently drops the text.
        const patchOrchestrator = (patch) => {
          const next = { ...(draft.orchestrator || { provider: '', model: '', effort: '', instructions: '' }), ...patch }
          const wanted = Boolean(next.provider && next.model) || Boolean(String(next.instructions || '').trim())
          setDraft({ ...draft, orchestrator: wanted ? next : null })
        }
        const orchestratorField = h('label', { style: S.field },
          h('span', { style: S.label }, t('orchestrator')),
          h(FieldSelect, {
            value: modelKey(draft.orchestrator),
            options: modelOptions(t, data?.models || [], draft.orchestrator),
            placeholder: t('modelRequired'),
            onChange: (next) => {
              if (!next) {
                patchOrchestrator({ provider: '', model: '' })
                return
              }
              const [provider, ...rest] = next.split('::')
              patchOrchestrator({ provider, model: rest.join('::'), effort: draft.orchestrator?.effort || '' })
            },
          }))
        const orchestratorInstructionsField = h('label', { style: S.field },
          h('span', { style: S.label }, t('orchestratorInstructions')),
          h('textarea', {
            style: { ...S.textarea, minHeight: '64px' },
            maxLength: 6000,
            value: draft.orchestrator?.instructions || '',
            onChange: (event) => patchOrchestrator({ instructions: event.target.value }),
          }))
        const orchestratorNote = h('div', { style: { ...S.hint, margin: '-4px 0 12px' } }, t('orchestratorSuggestion'))
        const rolesTitle = h('h3', { style: { ...S.sectionTitle, marginTop: '18px' } }, t('roles'))
        const addRole = h('button', {
          type: 'button',
          style: S.button,
          onClick: () => setDraft({
            ...draft,
            roles: [...draft.roles, {
              id: newId('role'),
              order: draft.roles.length,
              name: '',
              description: '',
              instructions: '',
              model: { provider: '', model: '', effort: '' },
              context: 'fresh',
              preset: '',
              outputSchema: null,
              tools: { allow: [], deny: [] },
            }],
          }),
        }, t('addRole'))
        const revert = h('button', {
          type: 'button',
          style: S.button,
          disabled: !dirty || busy,
          onClick: () => {
            const original = data?.profiles.find((profile) => profile.id === draft.id)
            if (original) setDraft(clone(original))
            setSchemaTexts({})
          },
        }, t('revert'))
        const saveButton = h('button', {
          type: 'button',
          style: S.buttonPrimary,
          disabled: !dirty || busy || schemaBlocked,
          onClick: save,
        }, busy ? t('saving') : t('save'))
        const actions = h('div', { style: S.bar }, addRole, h('span', { style: { flex: 1 } }), revert, saveButton)
        return h('div', { style: S.panel }, nameField, descriptionField, orchestratorField, orchestratorInstructionsField, orchestratorNote, rolesTitle, renderRoles(), actions)
      }

      const renderWorkspaceRows = () => {
        const workspaces = data?.workspaces || []
        const profiles = data?.profiles || []
        if (!workspaces.length) return h('tr', null, h('td', { style: S.td, colSpan: 2 }, h('span', { style: S.status }, t('noWorkspaces'))))
        return workspaces.map((workspace) => h('tr', { key: workspace.id },
          h('td', { style: S.td },
            h('span', { style: { display: 'block' } }, workspace.title || workspace.path),
            h('span', { style: { ...S.listMeta, margin: 0 } }, workspace.path)),
          h('td', { style: S.td }, h(FieldSelect, {
            value: data.assignments.workspaces[workspace.id] || '',
            placeholder: t('defaultOption'),
            options: [{ value: '', label: t('defaultOption') }].concat(
              profiles.map((profile) => ({ value: profile.id, label: profile.name }))),
            onChange: (next) => assign('workspace', workspace.id, next),
          }))))
      }

      const renderSessionRows = () => {
        const sessions = data?.sessions || []
        const profiles = data?.profiles || []
        if (!sessions.length) return h('tr', null, h('td', { style: S.td, colSpan: 2 }, h('span', { style: S.status }, t('noSessions'))))
        return sessions.map((session) => {
          const inherited = data.assignments.workspaces[session.workspaceId] || ''
          const inheritedLabel = inherited ? ` (${profileName(inherited)})` : ''
          return h('tr', { key: session.id },
            h('td', { style: S.td },
              h('span', { style: { display: 'block' } }, `${session.id.slice(0, 18)}…`),
              h('span', { style: { ...S.listMeta, margin: 0 } }, session.workspaceTitle || '—')),
            h('td', { style: S.td }, h(FieldSelect, {
              value: data.assignments.sessions[session.id] || '',
              placeholder: t('defaultOption'),
              options: [{ value: '', label: `${t('defaultOption')}${inheritedLabel}` }].concat(
                profiles.map((profile) => ({ value: profile.id, label: profile.name }))),
              onChange: (next) => assign('session', session.id, next),
            })))
        })
      }

      const renderAssignments = () => {
        const head = h('thead', null, h('tr', null,
          h('th', { style: S.th }, t('workspaceCol')),
          h('th', { style: S.th }, t('profileCol'))))
        const sessionHead = h('thead', null, h('tr', null,
          h('th', { style: S.th }, t('sessionCol')),
          h('th', { style: S.th }, t('profileCol'))))
        return h('div', { style: S.section },
          h('h3', { style: S.sectionTitle }, t('assignment')),
          h('table', { style: S.table }, head, h('tbody', null, renderWorkspaceRows())),
          h('h3', { style: { ...S.sectionTitle, marginTop: '18px' } }, t('sessions')),
          h('table', { style: S.table }, sessionHead, h('tbody', null, renderSessionRows())))
      }

      if (status === 'loading' && !data) {
        return h('div', { style: S.page }, h('h1', { style: S.h1 }, t('title')), h('div', { style: S.status }, '…'))
      }

      const header = h('div', null,
        h('h1', { style: S.h1 }, t('title')),
        h('p', { style: S.intro }, t('intro')),
        h('div', { style: S.note }, t('globalNote')),
        data?.catalogRestricted ? h('div', { style: S.note }, t('catalogRestricted')) : null,
        (data?.catalogFailures || []).length
          ? h('div', { style: S.note }, t('catalogNote', { list: data.catalogFailures.map((entry) => entry.provider).join(', ') }))
          : null,
        data && data.apiVersion !== EXPECTED_API_VERSION
          ? h('div', { style: S.errorBox }, t('apiMismatch'))
          : null,
        error ? h('div', { style: S.errorBox }, `${t('error')}: ${error}`) : null)

      const toolbar = h('div', { style: S.bar },
        h('button', {
          type: 'button',
          style: S.buttonPrimary,
          disabled: busy || generating,
          onClick: () => {
            setGenOpen(false)
            setNewOpen((open) => !open)
          },
        }, t('newProfile')),
        h('button', {
          type: 'button',
          style: S.button,
          disabled: busy || generating,
          onClick: () => {
            setNewOpen(false)
            if (!genModel && data?.models?.length) setGenModel(modelKey(data.models[0]))
            setGenOpen((open) => !open)
          },
        }, t('generateProfile')),
        h('button', { type: 'button', style: S.button, disabled: busy || generating || !selectedId, onClick: duplicate }, t('duplicate')),
        h('button', { type: 'button', style: S.button, disabled: busy || generating || !draft, onClick: remove }, t('remove')),
        h('button', {
          type: 'button',
          style: S.button,
          disabled: busy || generating || refreshing,
          onClick: () => load(undefined, true),
        }, refreshing ? t('reloading') : t('reload')),
        h('span', { style: { flex: 1 } }),
        dirty ? h('span', { style: S.status }, t('dirty')) : (flash ? h('span', { style: S.okText }, flash) : null))

      const runGenerate = async () => {
        const selectedModel = genModel || (data?.models?.[0] ? modelKey(data.models[0]) : '')
        if (!genDesc.trim() || !selectedModel || generating) return
        if (dirty && !window.confirm(t('confirmDiscard'))) return
        const [provider, ...rest] = selectedModel.split('::')
        setGenerating(true)
        setError('')
        try {
          const next = await call('generate', { description: genDesc, provider, model: rest.join('::') })
          setData(next)
          const createdProfile = next.profiles.find((entry) => entry.id === next.profileId) || next.profiles[next.profiles.length - 1]
          if (createdProfile) {
            setSelectedId(createdProfile.id)
            setDraft(clone(createdProfile))
          }
          setSchemaTexts({})
          setGenDesc('')
          setGenOpen(false)
          notifyProfiles()
          announce(t('generated'))
        } catch (caught) {
          setError(String(caught?.message || caught))
        } finally {
          setGenerating(false)
        }
      }

      const generatePanel = !genOpen ? null : h('div', { style: { ...S.panel, marginBottom: '16px' } },
        h('h3', { style: S.sectionTitle }, t('generateTitle')),
        h('label', { style: S.field },
          h('span', { style: S.label }, t('generateDescLabel')),
          h('textarea', {
            style: { ...S.textarea, minHeight: '72px' },
            maxLength: 8000,
            placeholder: t('generateDescPlaceholder'),
            value: genDesc,
            onChange: (event) => setGenDesc(event.target.value),
          })),
        h('label', { style: S.field },
          h('span', { style: S.label }, t('generateModel')),
          h(FieldSelect, {
            value: genModel || (data?.models?.[0] ? modelKey(data.models[0]) : ''),
            options: modelOptions(t, data?.models || [], null),
            placeholder: t('modelRequired'),
            onChange: (next) => setGenModel(next),
          })),
        h('div', { style: { ...S.bar, margin: 0 } },
          h('button', {
            type: 'button',
            style: S.buttonPrimary,
            disabled: generating || !genDesc.trim() || !(genModel || data?.models?.length),
            onClick: runGenerate,
          }, generating ? t('generating') : t('generateRun')),
          h('button', {
            type: 'button',
            style: S.button,
            disabled: generating,
            onClick: () => setGenOpen(false),
          }, t('generateCancel'))))

      const newProfilePanel = !newOpen ? null : h('div', { style: { ...S.panel, marginBottom: '16px' } },
        h('h3', { style: S.sectionTitle }, t('newChoiceTitle')),
        h('div', { style: { ...S.bar, margin: 0 } },
          h('button', { type: 'button', style: S.buttonPrimary, disabled: busy, onClick: () => create('') }, t('newFromScratch')),
          h('button', { type: 'button', style: S.button, disabled: busy, onClick: () => create('developer') }, t('newFromDeveloperTemplate')),
          h('button', { type: 'button', style: S.button, disabled: busy, onClick: () => create('review') }, t('newFromReviewTemplate')),
          h('button', { type: 'button', style: S.button, disabled: busy, onClick: () => create('research') }, t('newFromResearchTemplate')),
          h('button', { type: 'button', style: S.button, disabled: busy, onClick: () => create('writing') }, t('newFromWritingTemplate')),
          h('button', { type: 'button', style: S.buttonGhost, disabled: busy, onClick: () => setNewOpen(false) }, t('generateCancel'))))

      const renderHistory = () => {
        const items = data?.runHistory || []
        const toggle = h('button', {
          type: 'button',
          style: { ...S.buttonGhost, fontSize: '13px', fontWeight: 500, color: C.text, padding: 0, height: 'auto' },
          onClick: () => setHistoryOpen((open) => !open),
        }, `${historyOpen ? '▾' : '▸'} ${t('historyTitle', { n: items.length })}`)
        if (!historyOpen) return h('div', { style: S.section }, toggle)
        if (!items.length) return h('div', { style: S.section }, toggle, h('div', { style: { ...S.status, marginTop: '8px' } }, t('historyEmpty')))
        const head = h('thead', null, h('tr', null,
          h('th', { style: S.th }, t('historyTime')),
          h('th', { style: S.th }, t('historyRole')),
          h('th', { style: S.th }, t('historyModel')),
          h('th', { style: S.th }, t('historyDuration')),
          h('th', { style: S.th }, t('historyStatus'))))
        const body = items.map((entry, idx) => h('tr', { key: `${entry.at || idx}:${idx}` },
          h('td', { style: S.td }, String(entry.at || '').slice(11, 19) || '—'),
          h('td', { style: S.td }, entry.role || '—'),
          h('td', { style: S.td }, `${entry.provider || '?'}/${entry.model || '?'}`),
          h('td', { style: S.td }, `${entry.elapsedMs ?? 0} ms`),
          h('td', { style: { ...S.td, color: entry.status === 'ok' ? C.success : C.error } }, entry.status || '?')))
        return h('div', { style: S.section }, toggle, h('table', { style: { ...S.table, marginTop: '8px' } }, head, h('tbody', null, body)))
      }

      return h('div', { className: 'dsh-wp-page', style: S.page }, h('style', null, PAGE_CSS), header, toolbar, newProfilePanel, generatePanel,
        h('div', { style: S.layout }, renderList(), h('div', null, renderEditor(), renderAssignments(), renderHistory())))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        try {
          ctx.locale.register('worker-profiles', DICTS)
        } catch { /* the page falls back to its own dictionary */ }
        const t = makeT(ctx)
        const Page = () => h(WorkerProfilesPage, { ctx })
        const HeroPicker = (props) => h(WorkerProfilePill, { ...props, ctx })
        const HeaderButton = (props) => h(WorkerProfileHeaderButton, { ...props, ctx })
        const Overlay = () => h(WorkerProfileOverlay, { ctx })
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'worker-profiles',
          label: () => t('title'),
        }, Page))
        ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
          name: 'conversation.hero.options',
          id: 'worker-profiles',
          order: 20,
        }, HeroPicker))
        // Title-adjacent actions are clipped before the utilities when the header
        // runs out of room, so the one icon lives in the utilities cluster.
        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'worker-profiles',
          order: 5,
          label: () => t('menuTitle'),
        }, HeaderButton))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'worker-profiles',
          order: 30,
        }, Overlay))
      },
    }
  },
})
