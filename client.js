/**
 * Browser half of the JointPilot token pool bundle: a Settings section
 * (token pool management) and a sidebar-foot action (live balance popover).
 * All Host communication goes through the owner-only /api/jointpilot-pool/*
 * fetch routes served by the Host half.
 */

window.__ModuleLoader__.load({
  id: 'dsh-jointpilot-pool',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback } = React

    const NS = 'jointpilot-pool'
    /** LLM provider id this bundle registers on the Host; model selection reports it. */
    const PROVIDER_ID = 'jointpilot'

    const en = {
      nav: 'JointPilot token pool',
      title: 'JointPilot token pool',
      description: 'Pool New API access tokens and call models with automatic token switching when one runs out of quota or hits a rate limit.',
      summaryTitle: 'Balance',
      tokensOk: 'healthy tokens',
      lastUpdated: 'Updated',
      neverUpdated: 'Not checked yet',
      refresh: 'Refresh',
      connectionTitle: 'Connection',
      baseUrlLabel: 'Base URL',
      autoSwitchLabel: 'Auto-switch tokens',
      autoSwitchHint: 'On failure (auth, quota, rate limit), retry the request with the next pool token.',
      save: 'Save',
      saving: 'Saving…',
      tokensTitle: 'Tokens',
      tokenPlaceholder: 'Paste an access token (sk-…)',
      labelPlaceholder: 'Label (optional)',
      addToken: 'Add',
      noTokens: 'No tokens yet. Add the first token to start calling models.',
      remove: 'Remove',
      batchTitle: 'Batch import',
      batchPlaceholder: 'Label A: sk-…\n\nLabel B: sk-…\n\nOne entry per line, or a label line followed by the token line.',
      batchImport: 'Import',
      batchOk: 'added',
      batchFail: 'failed',
      batchSummary: 'Batch import finished',
      statusOk: 'OK',
      statusError: 'Error',
      unchecked: 'Unchecked',
      usedQuota: 'Used',
      group: 'Group',
      hint: 'Agent tools: jointpilot_balance, jointpilot_models, jointpilot_chat.',
      footerBalance: 'Pool balance',
      footerHealthy: 'healthy',
      footerOpenSettings: 'Manage tokens in Settings → JointPilot token pool',
      footerEmpty: 'No tokens configured',
      footerAuto: 'Auto (round-robin)',
      footerCurrent: 'Current',
      footerServedBy: 'Last used',
      dockTitle: 'JointPilot pool balance',
      dockLoading: 'Balance…',
      dockError: 'balance unavailable',
      close: 'Close',
      loading: 'Loading…',
      loadFailed: 'Could not load the token pool state.',
      retry: 'Retry',
      activeToken: 'Last used',
      unnamedToken: 'Unnamed token',
      unnamedTokenTitle: 'Click to name this token',
      balancePending: 'fetching…',
      balanceUnavailable: 'n/a',
      modelsTitle: 'Models',
      modelsHint: 'Models reported by the deployment, plus any you add by hand. Mark “Vision” for models that accept images; unmarked models refuse image input.',
      modelsRefresh: 'Refresh list',
      modelsRefreshing: 'Refreshing…',
      modelsEmpty: 'No models yet. Refresh the list, or add one by hand.',
      modelsManual: 'manual',
      modelsUpstream: 'upstream',
      modelsVision: 'Vision',
      modelsAddPlaceholder: 'Model id, e.g. gpt-4o',
      modelsAdd: 'Add',
      modelsRemove: 'Remove',
      modelsCount: 'models',
      modelsUnavailable: 'upstream list unavailable — showing known models',
      modelsImageOk: 'Images will be sent to this model.',
      modelsImageBlocked: 'Images are rejected for this model.',
      modelsSettings: 'Settings',
      modelsSettingsClose: 'Close',
      modelsSettingsSave: 'Save',
      modelsSettingsSaved: 'Model settings saved.',
      modelsCtxLabel: 'Context window (tokens)',
      modelsCustom: 'Custom…',
      modelsCtxSelectPrompt: 'Select a size…',
      modelsCtxHint: 'Choose from the presets. Defaults to the top tier (1m).',
      modelsOutputSelectPrompt: 'Select a size…',
      modelsMaxTokensLabel: 'Default max output (tokens)',
      modelsMaxTokensHint: 'Choose from the presets. Defaults to 128k (official Kimi K3 default).',
      modelsTemperatureLabel: 'Default temperature',
      modelsTemperatureHint: '0–2. A request-level temperature always wins. Empty = none.',
      modelsEffortsLabel: 'Reasoning efforts',
      modelsEffortsHint: 'All tiers are selectable by default; picking one enables it here. Checked tiers are declared to the harness and sent upstream as reasoning_effort. Uncheck all when the model has no thinking intensity.',
      modelsDefaultEffortLabel: 'Default effort',
      modelsDefaultEffortNone: 'None',
      modelsConfigured: 'configured',
      modelsSettingsInvalid: 'Some values are invalid; check the numeric fields.',
    }

    const zh = {
      nav: 'JointPilot 令牌池',
      title: 'JointPilot 令牌池',
      description: '聚合 New API 访问令牌调用模型；某个令牌额度不足、鉴权失败或被限流时自动切换到下一个令牌。',
      summaryTitle: '余额',
      tokensOk: '个令牌可用',
      lastUpdated: '更新于',
      neverUpdated: '尚未查询',
      refresh: '刷新余额',
      connectionTitle: '连接',
      baseUrlLabel: 'Base URL',
      autoSwitchLabel: '自动切换令牌',
      autoSwitchHint: '请求遇到鉴权失败、额度不足或限流时，自动使用池中的下一个令牌重试。',
      save: '保存',
      saving: '保存中…',
      tokensTitle: '令牌',
      tokenPlaceholder: '粘贴访问令牌（sk-…）',
      labelPlaceholder: '备注（可选）',
      addToken: '添加',
      noTokens: '还没有令牌。添加第一个令牌后即可调用模型。',
      remove: '移除',
      batchTitle: '批量导入',
      batchPlaceholder: '备注A: sk-…\n\n备注B: sk-…\n\n每行一条，或备注一行、令牌一行，支持中英文冒号。',
      batchImport: '导入',
      batchOk: '成功',
      batchFail: '失败',
      batchSummary: '批量导入完成',
      statusOk: '正常',
      statusError: '异常',
      unchecked: '未查询',
      usedQuota: '已用',
      group: '分组',
      hint: '智能体工具：jointpilot_balance、jointpilot_models、jointpilot_chat。',
      footerBalance: '池余额',
      footerHealthy: '可用',
      footerOpenSettings: '在 设置 → JointPilot 令牌池 中管理令牌',
      footerEmpty: '尚未配置令牌',
      footerAuto: '自动（轮询）',
      footerCurrent: '当前',
      footerServedBy: '最近使用',
      dockTitle: 'JointPilot 池余额',
      dockLoading: '余额读取中…',
      dockError: '余额不可用',
      close: '关闭',
      loading: '加载中…',
      loadFailed: '无法加载令牌池状态。',
      retry: '重试',
      activeToken: '最近使用',
      unnamedToken: '未命名令牌',
      unnamedTokenTitle: '点击为该令牌命名',
      balancePending: '获取中…',
      balanceUnavailable: '不可用',
      modelsTitle: '模型',
      modelsHint: '这里列出服务端上报的模型，也可以手工添加。勾选“图片”的模型才会接收图片；未勾选的模型会拒绝图片输入。',
      modelsRefresh: '刷新列表',
      modelsRefreshing: '刷新中…',
      modelsEmpty: '还没有模型。刷新列表，或手工添加一个。',
      modelsManual: '手工',
      modelsUpstream: '服务端',
      modelsVision: '图片',
      modelsAddPlaceholder: '模型 ID，例如 gpt-4o',
      modelsAdd: '添加',
      modelsRemove: '移除',
      modelsCount: '个模型',
      modelsUnavailable: '服务端列表不可用，显示已记录的模型',
      modelsImageOk: '图片会发送给该模型。',
      modelsImageBlocked: '该模型会拒绝图片。',
      modelsSettings: '设置',
      modelsSettingsClose: '收起',
      modelsSettingsSave: '保存',
      modelsSettingsSaved: '模型设置已保存。',
      modelsCtxLabel: '上下文窗口（token 数）',
      modelsCustom: '自定义…',
      modelsCtxSelectPrompt: '请选择…',
      modelsCtxHint: '从预设中选择，默认为最高档 1m。',
      modelsOutputSelectPrompt: '请选择…',
      modelsMaxTokensLabel: '默认最大输出（token 数）',
      modelsMaxTokensHint: '从预设中选择，默认为 128k（Kimi 官方默认值）。',
      modelsTemperatureLabel: '默认 temperature',
      modelsTemperatureHint: '0–2。请求级 temperature 优先。留空表示不设置。',
      modelsEffortsLabel: '思考强度选项',
      modelsEffortsHint: '默认可选全部档位，选中后会自动勾选；勾选的档位会声明给 Harness 并以 reasoning_effort 发送给上游。模型不支持思考强度时请全部取消勾选。',
      modelsDefaultEffortLabel: '默认思考强度',
      modelsDefaultEffortNone: '无',
      modelsConfigured: '已配置',
      modelsSettingsInvalid: '部分数值无效，请检查数字输入框。',
    }

    const api = {
      async state() {
        const response = await fetch('/api/jointpilot-pool/state')
        const body = await response.json().catch(() => null)
        if (!response.ok || body === null || typeof body !== 'object') throw new Error(`HTTP ${response.status}`)
        return body
      },
      async get(path) {
        const response = await fetch(`/api/jointpilot-pool/${path}`)
        const body = await response.json().catch(() => null)
        if (!response.ok || body === null || typeof body !== 'object') {
          const message = typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`
          throw new Error(message)
        }
        return body
      },
      async post(path, payload) {
        const response = await fetch(`/api/jointpilot-pool/${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload ?? {}),
        })
        const body = await response.json().catch(() => null)
        if (!response.ok || body === null || typeof body !== 'object') {
          const message = typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`
          throw new Error(message)
        }
        return body
      },
    }

    const formatUsd = value => (typeof value === 'number' ? `$${value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '.0')}` : '—')
    /**
     * Balance text for one token row. A missing number is never rendered as a
     * bare dash: an errored token says the value is unavailable, and a token
     * that simply has no reading yet says it is still fetching.
     * @param token - pool token entry.
     * @param t - translator.
     */
    const balanceTextOf = (token, t) => {
      if (typeof token.balanceUsd === 'number') return formatUsd(token.balanceUsd)
      return token.status === 'error' ? t('balanceUnavailable') : t('balancePending')
    }
    /**
     * Operator-facing name of one token. The stored id (`tmx5kury2zncj`) is an
     * internal credential key, never useful in the UI: show the label, and fall
     * back to a neutral placeholder instead of leaking the id.
     * @param token - pool token entry carrying `label`.
     * @param t - translator for the placeholder text.
     */
    const tokenNameOf = (token, t) => {
      const label = typeof token?.label === 'string' ? token.label.trim() : ''
      return label.length > 0 ? label : t('unnamedToken')
    }
    const formatTime = ts => (typeof ts === 'number' && ts > 0 ? new Date(ts).toLocaleTimeString() : '')

    /**
     * Track the session's effective model selection.
     *
     * The composer slot does not receive the current model as a prop, so this
     * reads the same per-session directory the built-in model selector renders
     * from and subscribes to its snapshot store.
     * @param directory - the session's ModelDirectory store, when available.
     * @returns `{ provider, model }` for the current selection, or null while
     *   unknown (no directory, or the catalog has not resolved a selection).
     */
    function useCurrentModel(directory) {
      const read = () => {
        if (directory === null || directory === undefined) return null
        const snapshot = directory.getSnapshot()
        const current = snapshot?.current
        if (current === null || current === undefined) return null
        return { provider: current.provider, model: current.model }
      }
      const [selection, setSelection] = useState(read)
      useEffect(() => {
        if (directory === null || directory === undefined) {
          setSelection(null)
          return undefined
        }
        setSelection(read())
        // SnapshotStore subscribes without arguments and notifies on updates.
        const unsubscribe = directory.subscribe(() => { setSelection(read()) })
        return () => { unsubscribe() }
      }, [directory])
      return selection
    }

    function PoolIcon({ size }) {
      return h('svg', { viewBox: '0 0 36 36', width: size ?? 16, height: size ?? 16, 'aria-hidden': true, fill: 'none' },
        h('circle', { cx: 13, cy: 22, r: 8, stroke: 'currentColor', strokeWidth: 2.4 }),
        h('circle', { cx: 24, cy: 14, r: 7, stroke: 'currentColor', strokeWidth: 2.4, opacity: 0.55 }),
        h('path', { d: 'M27.5 6.5l3.5 3-3.5 3', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    function Toggle({ checked, onChange, label }) {
      return h('button', {
        type: 'button', role: 'switch', 'aria-checked': checked ? 'true' : 'false', className: 'jpp-toggle',
        onClick: () => { onChange(!checked) },
      }, h('span', { className: 'jpp-toggle-knob' }), label !== undefined ? h('span', { className: 'jpp-toggle-label' }, label) : null)
    }

    function usePoolState(t) {
      const [state, setState] = useState(null)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      const load = useCallback(async showSpinner => {
        if (showSpinner) setBusy(true)
        try {
          setState(await api.state())
          setError(null)
        } catch (loadError) {
          setError(loadError instanceof Error ? loadError.message : String(loadError))
        } finally {
          if (showSpinner) setBusy(false)
        }
      }, [])
      useEffect(() => { void load(true) }, [load])
      useEffect(() => {
        const timer = setInterval(() => { void load(false) }, 90000)
        return () => { clearInterval(timer) }
      }, [load])
      return { state, error, busy, reload: load, setState }
    }

    function StatusDot({ status }) {
      const className = status === 'ok' ? 'jpp-dot jpp-dot-ok' : status === 'error' ? 'jpp-dot jpp-dot-error' : 'jpp-dot'
      return h('span', { className, 'aria-hidden': true })
    }

    /** Inline editable label for one token row; saves on blur or Enter. */
    function TokenLabel({ token, onSave, t }) {
      const [value, setValue] = useState(token.label || '')
      const [saving, setSaving] = useState(false)
      const commit = async () => {
        const next = value.trim()
        if (next === (token.label || '').trim()) return
        setSaving(true)
        try {
          await onSave(token.id, next)
        } catch {
          setValue(token.label || '')
        } finally {
          setSaving(false)
        }
      }
      return h('input', {
        className: 'jpp-input jpp-label-input',
        value,
        disabled: saving,
        placeholder: t('labelPlaceholder'),
        'aria-label': t('labelPlaceholder'),
        onChange: event => { setValue(event.target.value) },
        onBlur: () => { void commit() },
        onKeyDown: event => { if (event.key === 'Enter') event.currentTarget.blur() },
      })
    }

    /** Batch import textarea + result report. */
    function BatchImport({ t, onDone, onState }) {
      const [text, setText] = useState('')
      const [busy, setBusy] = useState(false)
      const [report, setReport] = useState(null)
      const run = async () => {
        setBusy(true)
        setReport(null)
        try {
          const outcome = await api.post('tokens/import', { text })
          setReport(outcome)
          if (outcome.state !== undefined && outcome.state !== null) onState(outcome.state)
          setText('')
        } catch (error) {
          setReport({ error: error instanceof Error ? error.message : String(error) })
        } finally {
          setBusy(false)
        }
      }
      const canRun = !busy && text.trim().length > 0
      return h('div', { className: 'jpp-batch' },
        h('textarea', {
          className: 'jpp-input jpp-batch-text',
          rows: 5,
          value: text,
          placeholder: t('batchPlaceholder'),
          spellCheck: false,
          onChange: event => { setText(event.target.value) },
        }),
        h('button', { type: 'button', className: 'jpp-btn', disabled: !canRun, onClick: () => { void run() } }, busy ? t('loading') : t('batchImport')),
        report !== null ? h('div', { className: 'jpp-batch-report' },
          report.error !== undefined
            ? h('span', { className: 'jpp-error-text' }, report.error)
            : h('div', null,
                h('div', { className: 'jpp-muted' }, `${t('batchSummary')}: ${report.added} ${t('batchOk')} · ${report.failed} ${t('batchFail')}`),
                (report.results ?? []).filter(item => !item.ok).map((item, index) => h('div', { key: index, className: 'jpp-error-text' },
                  `${item.label === '' ? '—' : item.label}: ${item.message}`)))) : null)
    }

    /**
     * Settings card: the model catalog with per-model image capability.
     *
     * Lists upstream-reported models merged with hand-added ones, lets the
     * operator refresh the list, add a model the deployment hides, and toggle
     * the `vision` flag that decides whether images may be sent to it.
     */
    /** Preset thinking-intensity ids; the checked ones are sent upstream verbatim as reasoning_effort. */
    const EFFORT_PRESETS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

    /** Context-window presets: the top tier is the official K3 1 MiB window (1,048,576). */
    const CTX_PRESETS = [
      { label: '200k', value: '200000' },
      { label: '500k', value: '500000' },
      { label: '1m', value: '1048576' },
    ]
    /** Max-output presets: 128k (131072) is the official Kimi K3 default. */
    const OUTPUT_PRESETS = [
      { label: '32k', value: '32768' },
      { label: '64k', value: '65536' },
      { label: '128k', value: '131072' },
    ]

    /** True when a model carries any parameter override beyond the vision flag. */
    const hasModelSettings = model => typeof model?.settings === 'object' && model.settings !== null && Object.keys(model.settings).length > 0

    /**
     * Parse a token count like a plain integer or with a k/m suffix
     * (`100k`, `1.5M`); '' → null (inherit), anything else invalid → NaN.
     * The multiplied result must stay a positive safe integer.
     */
    const parseCount = raw => {
      const text = raw.trim().toLowerCase()
      if (text === '') return null
      const match = /^(\d+(?:\.\d+)?)\s*([km])?$/.exec(text)
      if (match === null) return Number.NaN
      const value = Number(match[1]) * (match[2] === 'k' ? 1000 : match[2] === 'm' ? 1000000 : 1)
      return Number.isSafeInteger(value) && value > 0 ? value : Number.NaN
    }

    /**
     * A native select of presets beside a free-text input: picking a preset
     * fills the text field, which stays editable for custom/shorthand values.
     */
    function PresetInput({ presets, value, onChange, customLabel, disabled, selectOnly }) {
      const options = presets.map(preset => typeof preset === 'string' ? { label: preset, value: preset } : preset)
      const current = parseCount(value)
      const text = value.trim().toLowerCase()
      const matched = options.find(option => option.value.toLowerCase() === text
        || option.label.toLowerCase() === text
        || (current !== null && !Number.isNaN(current) && parseCount(option.value) === current))
      return h('div', { className: 'jpp-preset-input' },
        h('select', {
          className: selectOnly ? 'jpp-input jpp-preset-select-only' : 'jpp-input jpp-preset-select',
          value: matched ? matched.value : '', disabled,
          onChange: event => { if (event.target.value !== '') onChange(event.target.value) },
        },
          h('option', { value: '' }, customLabel),
          options.map(option => h('option', { key: option.value, value: option.value }, option.label))),
        selectOnly ? null : h('input', {
          className: 'jpp-input', type: 'text', inputMode: 'numeric', spellCheck: false, value, disabled,
          onChange: event => { onChange(event.target.value) },
        }))
    }

    /**
     * Inline per-model parameter editor: context window, default output cap,
     * default temperature, and the reasoning efforts the model accepts. Blank
     * fields inherit (no override); saving posts a settings patch where blank
     * means `null` (clear the override).
     */
    function ModelParamsEditor({ model, t, busy, onSave, onClose }) {
      const settings = model.settings ?? {}
      const [ctxWindow, setCtxWindow] = useState(settings.contextWindow !== undefined ? String(settings.contextWindow) : CTX_PRESETS[CTX_PRESETS.length - 1].value)
      const [maxTokens, setMaxTokens] = useState(settings.maxTokens !== undefined ? String(settings.maxTokens) : OUTPUT_PRESETS[OUTPUT_PRESETS.length - 1].value)
      const [temperature, setTemperature] = useState(settings.temperature !== undefined ? String(settings.temperature) : '')
      // All tiers are enabled and selectable by default; the checkboxes still
      // declare which tiers this model accepts upstream.
      const storedEfforts = Array.isArray(settings.reasoningEfforts) ? settings.reasoningEfforts : []
      const effortOptions = [...new Set([...EFFORT_PRESETS, ...storedEfforts])]
      const [efforts, setEfforts] = useState(Array.isArray(settings.reasoningEfforts) ? settings.reasoningEfforts : effortOptions)
      const [defaultEffort, setDefaultEffort] = useState(typeof settings.defaultEffort === 'string' ? settings.defaultEffort : '')
      const [error, setError] = useState(null)
      const [saving, setSaving] = useState(false)

      /** Parse one numeric field: '' → null (inherit), otherwise a finite number or NaN. */
      const numOf = raw => {
        const text = raw.trim()
        if (text === '') return null
        return Number(text)
      }
      const toggleEffort = id => {
        const next = efforts.includes(id) ? efforts.filter(effort => effort !== id) : [...efforts, id]
        setEfforts(next)
        if (!next.includes(defaultEffort)) setDefaultEffort('')
      }
      const save = async () => {
        const contextWindow = parseCount(ctxWindow)
        const maxTok = parseCount(maxTokens)
        const temp = numOf(temperature)
        const invalid = (value, integer) => {
          if (value === null) return false
          if (Number.isNaN(value)) return true
          return integer ? !Number.isSafeInteger(value) || value <= 0 : value < 0 || value > 2
        }
        if (invalid(contextWindow, true) || invalid(maxTok, true) || invalid(temp, false)) {
          setError(t('modelsSettingsInvalid'))
          return
        }
        setError(null)
        setSaving(true)
        try {
          await onSave({
            contextWindow: contextWindow === null ? null : contextWindow,
            maxTokens: maxTok === null ? null : maxTok,
            temperature: temp === null ? null : temp,
            reasoningEfforts: efforts.length > 0 ? efforts : null,
            defaultEffort: defaultEffort === '' ? null : defaultEffort,
          })
        } finally {
          setSaving(false)
        }
      }

      return h('div', { className: 'jpp-model-editor' },
        h('div', { className: 'jpp-model-editor-grid' },
          h('label', { className: 'jpp-field' },
            h('span', { className: 'jpp-label' }, t('modelsCtxLabel')),
            h(PresetInput, {
              presets: CTX_PRESETS, value: ctxWindow, disabled: busy || saving, selectOnly: true,
              customLabel: t('modelsCtxSelectPrompt'), onChange: setCtxWindow,
            }),
            h('span', { className: 'jpp-hint' }, t('modelsCtxHint'))),
          h('label', { className: 'jpp-field' },
            h('span', { className: 'jpp-label' }, t('modelsMaxTokensLabel')),
            h(PresetInput, {
              presets: OUTPUT_PRESETS, value: maxTokens, disabled: busy || saving, selectOnly: true,
              customLabel: t('modelsOutputSelectPrompt'), onChange: setMaxTokens,
            }),
            h('span', { className: 'jpp-hint' }, t('modelsMaxTokensHint'))),
          h('label', { className: 'jpp-field' },
            h('span', { className: 'jpp-label' }, t('modelsTemperatureLabel')),
            h('input', {
              className: 'jpp-input', type: 'number', min: 0, max: 2, step: 0.1, value: temperature,
              onChange: event => { setTemperature(event.target.value) },
            }),
            h('span', { className: 'jpp-hint' }, t('modelsTemperatureHint')))),
        h('div', { className: 'jpp-field' },
          h('span', { className: 'jpp-label' }, t('modelsEffortsLabel')),
          h('div', { className: 'jpp-efforts' },
            effortOptions.map(id => h('label', { key: id, className: 'jpp-effort' },
              h('input', {
                type: 'checkbox', checked: efforts.includes(id), disabled: busy || saving,
                onChange: () => { toggleEffort(id) },
              }),
              h('span', null, id)))),
          h('span', { className: 'jpp-hint' }, t('modelsEffortsHint'))),
        h('label', { className: 'jpp-field' },
          h('span', { className: 'jpp-label' }, t('modelsDefaultEffortLabel')),
          h('select', {
            className: 'jpp-input', value: defaultEffort, disabled: busy || saving,
            onChange: event => {
              const next = event.target.value
              setDefaultEffort(next)
              // Selecting a tier automatically enables it for DSH's declared efforts.
              if (next !== '' && !efforts.includes(next)) setEfforts([...efforts, next])
            },
          },
            h('option', { value: '' }, t('modelsDefaultEffortNone')),
            effortOptions.map(id => h('option', { key: id, value: id }, id)))),
        error !== null ? h('div', { className: 'jpp-error-text' }, error) : null,
        h('div', { className: 'jpp-model-editor-actions' },
          h('button', { type: 'button', className: 'jpp-btn jpp-btn-primary', disabled: busy || saving, onClick: () => { void save() } },
            saving ? t('saving') : t('modelsSettingsSave')),
          h('button', { type: 'button', className: 'jpp-btn', disabled: busy || saving, onClick: onClose }, t('modelsSettingsClose'))))
    }

    function ModelSettings({ t }) {
      const [models, setModels] = useState(null)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      const [draft, setDraft] = useState('')
      const [pending, setPending] = useState(null)
      const [openId, setOpenId] = useState(null)
      const messageOf = value => (value instanceof Error ? value.message : String(value))

      const load = useCallback(async () => {
        try {
          const body = await api.get('models')
          setModels(Array.isArray(body.models) ? body.models : [])
          setError(null)
        } catch (loadError) {
          setError(messageOf(loadError))
        }
      }, [])
      useEffect(() => { void load() }, [load])

      const run = async (path, payload) => {
        setPending(payload?.id ?? '*')
        setError(null)
        try {
          const body = await api.post(path, payload)
          if (Array.isArray(body.models)) setModels(body.models)
          return true
        } catch (operationError) {
          setError(messageOf(operationError))
          return false
        } finally {
          setPending(null)
        }
      }

      const refresh = async () => {
        setBusy(true)
        setError(null)
        try {
          const body = await api.post('models/refresh', {})
          if (Array.isArray(body.models)) setModels(body.models)
        } catch (refreshError) {
          setError(messageOf(refreshError))
        } finally {
          setBusy(false)
        }
      }
      const add = async event => {
        event?.preventDefault?.()
        const id = draft.trim()
        if (id === '') return
        if (await run('models/add', { id })) setDraft('')
      }

      return h('div', { className: 'jpp-card jpp-card-wide' },
        h('div', { className: 'jpp-models-head' },
          h('div', { className: 'jpp-card-title' }, t('modelsTitle')),
          h('button', { type: 'button', className: 'jpp-btn', disabled: busy, onClick: () => { void refresh() } },
            busy ? t('modelsRefreshing') : t('modelsRefresh'))),
        h('p', { className: 'jpp-hint' }, t('modelsHint')),
        h('form', { className: 'jpp-add', onSubmit: add },
          h('input', {
            className: 'jpp-input', value: draft, placeholder: t('modelsAddPlaceholder'), spellCheck: false,
            onChange: event => { setDraft(event.target.value) },
          }),
          h('button', { type: 'submit', className: 'jpp-btn jpp-btn-primary', disabled: pending !== null || draft.trim().length === 0 }, t('modelsAdd'))),
        error !== null ? h('div', { className: 'jpp-error-text jpp-models-error' }, error) : null,
        models === null
          ? h('p', { className: 'jpp-muted' }, t('loading'))
          : models.length === 0
            ? h('p', { className: 'jpp-muted' }, t('modelsEmpty'))
            : h('ul', { className: 'jpp-model-list' }, models.map(model => h('li', { key: model.id, className: 'jpp-model' },
                h('div', { className: 'jpp-model-row' },
                  h('div', { className: 'jpp-model-main' },
                    h('span', { className: 'jpp-model-id' }, model.id),
                    model.manual ? h('span', { className: 'jpp-badge' }, t('modelsManual')) : null,
                    !model.upstream && !model.manual ? h('span', { className: 'jpp-badge jpp-badge-warn' }, t('modelsUnavailable')) : null,
                    hasModelSettings(model) ? h('span', { className: 'jpp-badge jpp-badge-info' }, t('modelsConfigured')) : null),
                  h('div', { className: 'jpp-model-actions' },
                    h(Toggle, {
                      checked: model.vision === true,
                      label: t('modelsVision'),
                      onChange: next => { void run('models/update', { id: model.id, vision: next }) },
                    }),
                    h('button', {
                      type: 'button',
                      className: 'jpp-btn',
                      'aria-expanded': openId === model.id ? 'true' : 'false',
                      disabled: pending !== null,
                      onClick: () => { setOpenId(openId === model.id ? null : model.id) },
                    }, openId === model.id ? t('modelsSettingsClose') : t('modelsSettings')),
                    model.manual
                      ? h('button', {
                          type: 'button', className: 'jpp-btn jpp-btn-danger', disabled: pending !== null,
                          onClick: () => { void run('models/remove', { id: model.id }) },
                        }, t('modelsRemove'))
                      : null)),
                openId === model.id
                  ? h(ModelParamsEditor, {
                      model, t, busy: pending !== null,
                      onClose: () => { setOpenId(null) },
                      onSave: async settings => {
                        const ok = await run('models/update', { id: model.id, settings })
                        if (ok) setOpenId(null)
                      },
                    })
                  : null))))
    }

    /** Settings → JointPilot token pool section. */    function JointPilotSection({ t, close }) {
      const { state, error, busy, reload, setState } = usePoolState(t)
      const [baseUrl, setBaseUrl] = useState('')
      const [autoSwitch, setAutoSwitch] = useState(true)
      const [draftToken, setDraftToken] = useState('')
      const [draftLabel, setDraftLabel] = useState('')
      const [actionError, setActionError] = useState(null)
      const [saving, setSaving] = useState(false)
      const [adding, setAdding] = useState(false)
      const [refreshing, setRefreshing] = useState(false)
      const initialized = useRef(false)

      useEffect(() => {
        if (state !== null && !initialized.current) {
          initialized.current = true
          setBaseUrl(state.config.baseUrl)
          setAutoSwitch(state.config.autoSwitch)
        }
      }, [state])

      const messageOf = value => (value instanceof Error ? value.message : String(value))
      const withPending = (setPending, operation) => async event => {
        event?.preventDefault?.()
        setActionError(null)
        setPending(true)
        try {
          setState(await operation())
        } catch (operationError) {
          setActionError(messageOf(operationError))
        } finally {
          setPending(false)
        }
      }

      const save = withPending(setSaving, () => api.post('config', { baseUrl, autoSwitch }))
      const refresh = withPending(setRefreshing, () => api.post('tokens/refresh'))
      const addToken = withPending(setAdding, () => api.post('tokens', { token: draftToken, label: draftLabel }).then(next => {
        setDraftToken('')
        setDraftLabel('')
        return next
      }))
      const removeToken = id => { void withPending(() => {}, () => api.post('tokens/remove', { id }))() }
      const saveLabel = (id, label) => {
        setActionError(null)
        return api.post('tokens/label', { id, label })
          .then(next => { setState(next) })
          .catch(error => { setActionError(messageOf(error)); throw error })
      }

      // Resolve the token that served the last call so the summary can show
      // its operator-facing name rather than the internal credential id.
      const activeToken = state !== null && state.activeTokenId !== null
        ? state.tokens.find(token => token.id === state.activeTokenId)
        : undefined

      return h('div', { className: 'jpp-section' },
        h('div', { className: 'jpp-head' },
          h('h2', { className: 'jpp-title' }, t('title')),
          h('p', { className: 'jpp-desc' }, t('description'))),
        error !== null && state === null
          ? h('div', { className: 'jpp-card jpp-error-card' },
              h('p', null, `${t('loadFailed')} ${error}`),
              h('button', { type: 'button', className: 'jpp-btn', onClick: () => { void reload(true) } }, t('retry')))
          : null,
        state !== null ? h('div', { className: 'jpp-grid' },
          h('div', { className: 'jpp-card' },
            h('div', { className: 'jpp-card-title' }, t('summaryTitle')),
            h('div', { className: 'jpp-balance' }, formatUsd(state.aggregate.balanceUsd)),
            h('div', { className: 'jpp-muted' },
              `${state.aggregate.ok}/${state.aggregate.count} ${t('tokensOk')}`,
              state.aggregate.updatedAt !== null ? ` · ${t('lastUpdated')} ${formatTime(state.aggregate.updatedAt)}` : ` · ${t('neverUpdated')}`,
              activeToken !== undefined ? ` · ${t('activeToken')} ${tokenNameOf(activeToken, t)}` : ''),
            h('button', { type: 'button', className: 'jpp-btn', disabled: refreshing, onClick: refresh }, refreshing ? t('loading') : t('refresh'))),
          h('div', { className: 'jpp-card' },
            h('div', { className: 'jpp-card-title' }, t('connectionTitle')),
            h('label', { className: 'jpp-field' },
              h('span', { className: 'jpp-label' }, t('baseUrlLabel')),
              h('input', { className: 'jpp-input', value: baseUrl, onChange: event => { setBaseUrl(event.target.value) }, spellCheck: false })),
            h('div', { className: 'jpp-field' },
              h(Toggle, { checked: autoSwitch, onChange: setAutoSwitch, label: t('autoSwitchLabel') }),
              h('div', { className: 'jpp-hint' }, t('autoSwitchHint'))),
            h('button', { type: 'button', className: 'jpp-btn jpp-btn-primary', disabled: saving, onClick: save }, saving ? t('saving') : t('save'))),
          h('div', { className: 'jpp-card jpp-card-wide' },
            h('div', { className: 'jpp-card-title' }, t('tokensTitle')),
            h('form', { className: 'jpp-add', onSubmit: addToken },
              h('input', { className: 'jpp-input', value: draftToken, onChange: event => { setDraftToken(event.target.value) }, placeholder: t('tokenPlaceholder'), spellCheck: false }),
              h('input', { className: 'jpp-input jpp-input-label', value: draftLabel, onChange: event => { setDraftLabel(event.target.value) }, placeholder: t('labelPlaceholder') }),
              h('button', { type: 'submit', className: 'jpp-btn jpp-btn-primary', disabled: adding || draftToken.trim().length === 0 }, t('addToken'))),
            h('details', { className: 'jpp-batch-details' },
              h('summary', { className: 'jpp-muted' }, t('batchTitle')),
              h(BatchImport, { t, onState: setState })),
            state.tokens.length === 0
              ? h('p', { className: 'jpp-muted' }, t('noTokens'))
              : h('ul', { className: 'jpp-token-list' }, state.tokens.map(token => h('li', { key: token.id, className: 'jpp-token' },
                  h('div', { className: 'jpp-token-main' },
                    h(StatusDot, { status: token.status }),
                    h(TokenLabel, { token, onSave: saveLabel, t })),
                  h('div', { className: 'jpp-token-meta' },
                    h('span', null, formatUsd(token.balanceUsd)),
                    token.used !== null && token.used !== undefined ? h('span', { className: 'jpp-muted' }, `${t('usedQuota')} ${formatUsd(typeof token.used === 'number' ? token.used / 500000 : null)}`) : null,
                    token.group !== null && token.group !== undefined ? h('span', { className: 'jpp-muted' }, `${t('group')} ${token.group}`) : null,
                    h('span', { className: token.status === 'error' ? 'jpp-error-text' : 'jpp-muted' },
                      token.status === 'error' ? (token.error ?? t('statusError')) : (token.checkedAt ? formatTime(token.checkedAt) : t('unchecked')))),
                  h('button', { type: 'button', className: 'jpp-btn jpp-btn-danger', onClick: () => { removeToken(token.id) } }, t('remove'))))),
            h('p', { className: 'jpp-hint' }, t('hint'))),
          h(ModelSettings, { t })) : null,
        actionError !== null ? h('div', { className: 'jpp-error-card jpp-card' }, actionError) : null,
        busy ? h('span', { className: 'jpp-busy' }, t('loading')) : null)
    }

    /** Pool popover panel: aggregate balance, per-token rows, click-to-select current token. */
    function PoolPopover({ t, state, error, anchor, onRefresh, onSelect, onClose, popRef }) {
      const selectedToken = state !== null && state.selectedTokenId !== null ? state.tokens.find(token => token.id === state.selectedTokenId) : undefined
      const currentName = selectedToken !== undefined ? tokenNameOf(selectedToken, t) : t('footerAuto')
      const servedToken = state !== null && state.activeTokenId !== null ? state.tokens.find(token => token.id === state.activeTokenId) : undefined
      return h('div', { className: 'jpp-pop', role: 'dialog', ref: popRef, style: { left: anchor.left, bottom: anchor.bottom } },
        h('div', { className: 'jpp-pop-head' },
          h(PoolIcon, { size: 16 }),
          h('span', { className: 'jpp-pop-title' }, t('footerBalance')),
          h('button', { type: 'button', className: 'jpp-btn', onClick: onClose }, t('close'))),
        error !== null && state === null ? h('p', { className: 'jpp-error-text' }, error) : null,
        state !== null ? h('div', null,
          h('div', { className: 'jpp-pop-balance' }, formatUsd(state.aggregate.balanceUsd)),
          h('div', { className: 'jpp-muted' },
            `${t('footerCurrent')}: ${currentName}`,
            servedToken !== undefined && servedToken.id !== selectedToken?.id ? ` · ${t('footerServedBy')} ${tokenNameOf(servedToken, t)}` : '',
            ` · ${state.aggregate.ok}/${state.aggregate.count} ${t('footerHealthy')}`,
            state.aggregate.updatedAt !== null ? ` · ${formatTime(state.aggregate.updatedAt)}` : ''),
          state.tokens.length > 0 ? h('ul', { className: 'jpp-pop-list' },
            h('li', null, h('button', {
              type: 'button', className: `jpp-pop-row-btn${selectedToken === undefined ? ' jpp-pop-row-active' : ''}`,
              onClick: () => { onSelect('') },
            }, h('span', { className: 'jpp-token-id' }, t('footerAuto')), selectedToken === undefined ? h('span', { className: 'jpp-pop-check' }, '✓') : null)),
            state.tokens.map(token => h('li', { key: token.id },
              h('button', {
                type: 'button', className: `jpp-pop-row-btn${selectedToken?.id === token.id ? ' jpp-pop-row-active' : ''}`,
                onClick: () => { onSelect(token.id) },
              },
                h(StatusDot, { status: token.status }),
                h('span', { className: 'jpp-token-id' }, tokenNameOf(token, t)),
                token.label ? null : h('span', { className: 'jpp-muted' }, t('unnamedTokenTitle')),
                h('span', { className: token.status === 'error' ? 'jpp-error-text' : 'jpp-muted' }, balanceTextOf(token, t)),
                selectedToken?.id === token.id ? h('span', { className: 'jpp-pop-check' }, '✓') : null)))) : null,
          h('div', { className: 'jpp-pop-actions' },
            h('button', { type: 'button', className: 'jpp-btn', onClick: onRefresh }, t('refresh')),
            h('span', { className: 'jpp-hint' }, t('footerOpenSettings')))) : null)
    }

    /**
     * Composer tool-row control: a compact balance chip that opens the pool
     * popover (view balances, switch the current token). Lives in the same row
     * as the permission / plan / model controls.
     */
    function JointPilotComposer({ t, directory }) {
      // Only meaningful on the JointPilot route: on any other provider the pool
      // is not what serves the request, so the chip would be a false signal.
      const currentModel = useCurrentModel(directory)
      const onJointPilot = currentModel !== null && currentModel.provider === PROVIDER_ID
      const [open, setOpen] = useState(false)
      const [state, setState] = useState(null)
      const [error, setError] = useState(null)
      const rootRef = useRef(null)
      const popRef = useRef(null)
      const buttonRef = useRef(null)
      const [anchor, setAnchor] = useState(null)

      const messageOf = value => (value instanceof Error ? value.message : String(value))
      const load = useCallback(async () => {
        try {
          setState(await api.state())
          setError(null)
        } catch (loadError) {
          setError(messageOf(loadError))
        }
      }, [])

      useEffect(() => {
        void load()
        const timer = setInterval(() => { void load() }, 90000)
        return () => { clearInterval(timer) }
      }, [load])

      const select = id => {
        api.post('tokens/select', { id })
          .then(next => { setState(next); setError(null) })
          .catch(selectError => { setError(messageOf(selectError)) })
      }

      const place = useCallback(() => {
        const rect = buttonRef.current?.getBoundingClientRect()
        if (rect === undefined || rect === null) return
        setAnchor({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 348)), bottom: window.innerHeight - rect.top + 8 })
      }, [])

      useEffect(() => {
        if (!open) return undefined
        place()
        const onPointerDown = event => {
          const target = event.target
          if (rootRef.current !== null && rootRef.current.contains(target)) return
          if (popRef.current !== null && popRef.current.contains(target)) return
          setOpen(false)
        }
        const onKeyDown = event => { if (event.key === 'Escape') setOpen(false) }
        window.addEventListener('pointerdown', onPointerDown, true)
        window.addEventListener('keydown', onKeyDown)
        window.addEventListener('resize', place)
        return () => {
          window.removeEventListener('pointerdown', onPointerDown, true)
          window.removeEventListener('keydown', onKeyDown)
          window.removeEventListener('resize', place)
        }
      }, [open, place])

      // Close the popover if the route changes out from under it.
      useEffect(() => {
        if (!onJointPilot && open) setOpen(false)
      }, [onJointPilot, open])

      if (!onJointPilot) return null

      const selectedToken = state !== null && state.selectedTokenId !== null ? state.tokens.find(token => token.id === state.selectedTokenId) : undefined
      const chipText = state === null || state.aggregate.count === 0
        ? null
        : selectedToken !== undefined ? formatUsd(selectedToken.balanceUsd) : formatUsd(state.aggregate.balanceUsd)
      const currentName = selectedToken !== undefined ? tokenNameOf(selectedToken, t) : t('footerAuto')

      return h('div', { className: 'jpp-composer', ref: rootRef },
        h('button', {
          type: 'button', ref: buttonRef, className: 'jpp-composer-btn', 'aria-expanded': open ? 'true' : 'false',
          title: `${t('footerCurrent')}: ${currentName}`,
          onClick: () => {
            const next = !open
            setOpen(next)
            if (next) void load()
          },
        },
          h(PoolIcon, { size: 14 }),
          chipText !== null ? h('span', { className: 'jpp-composer-text' }, chipText) : null),
        open && anchor !== null ? createPortal(
          h(PoolPopover, { t, state, error, anchor, popRef, onRefresh: () => { void load() }, onSelect: select, onClose: () => { setOpen(false) } }),
          document.body) : null)
    }

    /**
     * Ambient balance readout. Registered both below the composer card
     * (active sessions) and in the New Session hero options row (blank
     * sessions, where composer.dock does not render).
     */
    function JointPilotDock({ t, directory }) {
      const currentModel = useCurrentModel(directory)
      const onJointPilot = currentModel !== null && currentModel.provider === PROVIDER_ID
      const [state, setState] = useState(null)
      const [failed, setFailed] = useState(false)
      useEffect(() => {
        if (!onJointPilot) return undefined
        let alive = true
        const load = () => {
          api.state()
            .then(next => { if (alive) { setState(next); setFailed(false) } })
            .catch(() => { if (alive) setFailed(true) })
        }
        load()
        const timer = setInterval(load, 90000)
        return () => { alive = false; clearInterval(timer) }
      }, [onJointPilot])
      // Same rule as the composer chip: off-route, the pool is irrelevant.
      if (!onJointPilot) return null
      if (state === null) {
        return h('div', { className: 'jpp-dock', title: t('dockTitle') },
          h(PoolIcon, { size: 12 }),
          h('span', { className: failed ? 'jpp-error-text' : 'jpp-muted' }, failed ? t('dockError') : t('dockLoading')))
      }
      if (state.aggregate.count === 0) return null
      const selected = state.selectedTokenId !== null ? state.tokens.find(token => token.id === state.selectedTokenId) : undefined
      const text = selected !== undefined
        ? `${formatUsd(selected.balanceUsd)} · ${tokenNameOf(selected, t)}`
        : `${formatUsd(state.aggregate.balanceUsd)} · ${state.aggregate.ok}/${state.aggregate.count}`
      return h('div', { className: 'jpp-dock', title: t('dockTitle') },
        h(PoolIcon, { size: 12 }),
        h('span', null, text))
    }

    /** Settings nav icon (id matches the section id). */
    function JointPilotSectionIcon({ size }) {
      return h(PoolIcon, { size })
    }

    const CSS = `
.jpp-section { display: flex; flex-direction: column; gap: 12px; max-width: 640px; color: var(--dsw-alias-label-primary, #1f2329); }
.jpp-head { display: flex; flex-direction: column; gap: 4px; }
.jpp-title { margin: 0; font-size: 16px; font-weight: 600; }
.jpp-desc { margin: 0; font-size: 13px; color: var(--dsw-alias-label-secondary, #646a73); }
.jpp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
.jpp-card { display: flex; flex-direction: column; gap: 10px; padding: 14px; border: 1px solid var(--dsw-alias-border-l1, #dee0e3); border-radius: 10px; background: var(--dsw-alias-bg-layer-1, #fff); }
.jpp-card-wide { grid-column: 1 / -1; }
.jpp-card-title { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-secondary, #646a73); }
.jpp-balance { font-size: 28px; font-weight: 700; }
.jpp-muted { font-size: 12px; color: var(--dsw-alias-label-secondary, #646a73); }
.jpp-hint { font-size: 12px; color: var(--dsw-alias-label-secondary, #646a73); line-height: 1.5; }
.jpp-field { display: flex; flex-direction: column; gap: 6px; }
.jpp-label { font-size: 12px; color: var(--dsw-alias-label-secondary, #646a73); }
.jpp-input { padding: 7px 10px; border: 1px solid var(--dsw-alias-border-l2, #bbbfc4); border-radius: 8px; background: var(--dsw-alias-bg-base, #f5f6f7); color: var(--dsw-alias-label-primary, #1f2329); font-size: 13px; outline: none; }
.jpp-input:focus { border-color: var(--dsw-alias-brand-primary, #3370ff); }
.jpp-input-label { max-width: 180px; }
.jpp-label-input { width: 150px; padding: 3px 8px; font-size: 12px; }
.jpp-batch-details { border: 1px dashed var(--dsw-alias-border-l2, #bbbfc4); border-radius: 8px; padding: 8px 10px; }
.jpp-batch-details summary { cursor: pointer; font-size: 12px; }
.jpp-batch { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
.jpp-batch-text { width: 100%; resize: vertical; font-family: inherit; }
.jpp-batch-report { display: flex; flex-direction: column; gap: 2px; font-size: 12px; }
.jpp-add { display: flex; gap: 8px; flex-wrap: wrap; }
.jpp-btn { align-self: flex-start; padding: 6px 12px; border: 1px solid var(--dsw-alias-border-l2, #bbbfc4); border-radius: 8px; background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary, #1f2329); font-size: 13px; cursor: pointer; }
.jpp-btn:hover { border-color: var(--dsw-alias-brand-primary, #3370ff); }
.jpp-btn:disabled { opacity: 0.5; cursor: default; }
.jpp-btn-primary { background: var(--dsw-alias-brand-primary, #3370ff); border-color: var(--dsw-alias-brand-primary, #3370ff); color: var(--dsw-alias-bg-base, #fff); }
.jpp-btn-danger { border-color: var(--dsw-alias-state-error-primary, #d83931); color: var(--dsw-alias-state-error-primary, #d83931); background: transparent; }
.jpp-token-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.jpp-token { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l1, #dee0e3); border-radius: 8px; }
.jpp-token-main { display: flex; align-items: center; gap: 8px; min-width: 0; }
.jpp-token-id { font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.jpp-token-meta { display: flex; align-items: center; gap: 10px; flex: 1; flex-wrap: wrap; font-size: 12px; }
.jpp-models-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 4px; }
.jpp-models-head .jpp-card-title { margin: 0; }
.jpp-models-error { margin: 4px 0; }
.jpp-model-list { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.jpp-model { display: flex; flex-direction: column; gap: 8px; padding: 7px 10px; border: 1px solid var(--dsw-alias-border-l1, #dee0e3); border-radius: 8px; }
.jpp-model-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.jpp-badge-info { border-color: var(--dsw-alias-brand-primary, #3370ff); color: var(--dsw-alias-brand-primary, #3370ff); }
.jpp-model-editor { display: flex; flex-direction: column; gap: 10px; padding: 10px; border: 1px dashed var(--dsw-alias-border-l2, #bbbfc4); border-radius: 8px; background: var(--dsw-alias-bg-base, #f5f6f7); }
.jpp-model-editor-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; }
.jpp-preset-input { display: flex; gap: 6px; align-items: center; }
.jpp-preset-select { flex: 0 0 92px; width: 92px; padding: 7px 4px; cursor: pointer; }
.jpp-preset-select-only { flex: 1; width: 100%; cursor: pointer; }
.jpp-preset-input .jpp-input:last-child { flex: 1; min-width: 0; }
.jpp-model-editor .jpp-input { background: var(--dsw-alias-bg-layer-1, #fff); }
.jpp-efforts { display: flex; flex-wrap: wrap; gap: 10px; }
.jpp-effort { display: flex; align-items: center; gap: 5px; font-size: 13px; color: var(--dsw-alias-label-primary, #1f2329); }
.jpp-model-editor-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.jpp-model-main { display: flex; align-items: center; gap: 8px; min-width: 0; }
.jpp-model-id { font-size: 13px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.jpp-model-actions { display: flex; align-items: center; gap: 10px; flex: none; }
.jpp-badge { font-size: 11px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2, #bbbfc4); color: var(--dsw-alias-label-secondary, #646a73); white-space: nowrap; }
.jpp-badge-warn { border-color: var(--dsw-alias-state-warning-primary, #ff8800); color: var(--dsw-alias-state-warning-primary, #ff8800); }
.jpp-error-card { border-color: var(--dsw-alias-state-error-primary, #d83931); }.jpp-error-text { color: var(--dsw-alias-state-error-primary, #d83931); font-size: 12px; }
.jpp-busy { font-size: 12px; color: var(--dsw-alias-label-secondary, #646a73); }
.jpp-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary, #8f959e); flex: none; }
.jpp-dot-ok { background: var(--dsw-alias-state-success-primary, #2ea121); }
.jpp-dot-error { background: var(--dsw-alias-state-error-primary, #d83931); }
.jpp-toggle { display: inline-flex; align-items: center; gap: 8px; background: none; border: none; padding: 0; cursor: pointer; }
.jpp-toggle-label { font-size: 13px; color: var(--dsw-alias-label-primary, #1f2329); }
.jpp-toggle .jpp-toggle-knob { width: 32px; height: 18px; border-radius: 9px; background: var(--dsw-alias-border-l2, #bbbfc4); position: relative; flex: none; transition: background-color 120ms ease; }
.jpp-toggle .jpp-toggle-knob::after { content: ''; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: var(--dsw-alias-bg-layer-1, #fff); transition: transform 120ms ease; }
.jpp-toggle[aria-checked="true"] .jpp-toggle-knob { background: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #3370ff)); }
.jpp-toggle[aria-checked="true"] .jpp-toggle-knob::after { transform: translateX(14px); }
.jpp-composer { position: relative; display: flex; align-items: center; }
.jpp-composer-btn { display: flex; align-items: center; gap: 5px; height: 28px; padding: 0 8px; border: none; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary, #646a73); font-size: 12px; cursor: pointer; white-space: nowrap; }
.jpp-composer-btn:hover { background: var(--dsw-alias-bg-layer-2, #eff0f1); color: var(--dsw-alias-label-primary, #1f2329); }
.jpp-composer-btn[aria-expanded="true"] { background: var(--dsw-alias-bg-layer-2, #eff0f1); color: var(--dsw-alias-label-primary, #1f2329); }
.jpp-composer-text { font-variant-numeric: tabular-nums; }
.jpp-footer { position: relative; }
.jpp-foot-btn { display: flex; align-items: center; justify-content: center; width: 32px; height: 32px; border: none; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary, #646a73); cursor: pointer; }
.jpp-foot-btn:hover { background: var(--dsw-alias-bg-layer-2, #eff0f1); color: var(--dsw-alias-label-primary, #1f2329); }
.jpp-pop { position: fixed; z-index: 90; width: 340px; max-height: 70vh; overflow: auto; display: flex; flex-direction: column; gap: 10px; padding: 14px; border: 1px solid var(--dsw-alias-border-l1, #dee0e3); border-radius: 12px; background: var(--dsw-alias-bg-overlay, #fff); box-shadow: 0 8px 30px rgba(0, 0, 0, 0.16); color: var(--dsw-alias-label-primary, #1f2329); }
.jpp-pop-head { display: flex; align-items: center; gap: 8px; }
.jpp-pop-title { font-size: 13px; font-weight: 600; flex: 1; }
.jpp-pop-balance { font-size: 24px; font-weight: 700; }
.jpp-pop-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.jpp-pop-row { display: flex; align-items: center; gap: 8px; font-size: 13px; }
.jpp-pop-row .jpp-token-id { flex: 1; }
.jpp-pop-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.jpp-pop-row-btn { display: flex; align-items: center; gap: 8px; width: 100%; padding: 5px 8px; border: none; border-radius: 7px; background: none; color: inherit; font-size: 13px; text-align: left; cursor: pointer; }
.jpp-pop-row-btn:hover { background: var(--dsw-alias-bg-layer-2, #eff0f1); }
.jpp-pop-row-active { background: var(--dsw-alias-bg-layer-2, #eff0f1); }
.jpp-pop-row-btn .jpp-token-id { flex: 1; }
.jpp-pop-check { color: var(--dsw-alias-brand-primary, #3370ff); font-weight: 700; flex: none; }
.jpp-dock { display: flex; align-items: center; gap: 6px; padding: 2px 6px; font-size: 12px; color: var(--dsw-alias-label-secondary, #646a73); }
`

    return {
      /**
       * `modelDirectories` is provided by the built-in model selector; it is
       * read through an optional lookups so this bundle still loads in a
       * profile where that package is absent.
       */
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'jointpilot-pool: dictionaries')
        const t = ctx.locale.bind(NS)

        const styleTag = document.createElement('style')
        styleTag.dataset.jpp = 'styles'
        styleTag.textContent = CSS
        ctx.effect(() => {
          document.head.append(styleTag)
          return () => { styleTag.remove() }
        }, 'jointpilot-pool: styles')

        const apiFace = () => ({ api })
        const tFace = () => ({ t })

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'jointpilot-pool',
          order: 40,
          label: () => t('nav'),
          locale: NS,
          inject: () => ({ ...apiFace(), ...tFace() }),
        }, JointPilotSection))

        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'jointpilot-pool',
        }, JointPilotSectionIcon))

        /**
         * Resolve the session's model-selection snapshot store.
         *
         * Returns undefined when the model-selection package is not installed,
         * so the slot still renders (the Host routes keep working) instead of
         * failing on a missing service.
         * @param sessionId - session the slot renders for.
         */
        const directoryFor = sessionId => {
          const directories = ctx.get('modelDirectories')
          if (directories === undefined || directories === null || sessionId === undefined) return undefined
          try {
            return directories.directoryFor(sessionId).store
          } catch {
            return undefined
          }
        }

        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'jointpilot-pool',
          order: 5,
          locale: NS,
          inject: sessionId => ({ ...apiFace(), ...tFace(), directory: directoryFor(sessionId) }),
        }, JointPilotComposer))

        ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
          name: 'conversation.hero.options',
          id: 'jointpilot-pool',
          order: 5,
          locale: NS,
          inject: sessionId => ({ ...apiFace(), ...tFace(), directory: directoryFor(sessionId) }),
        }, JointPilotDock))
      },
    }
  },
})
