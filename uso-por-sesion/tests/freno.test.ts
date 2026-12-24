import { expect, test } from 'claude-code/testing'

const reset = () => new Date(Date.now() + 3600e3).toISOString()

// Motor simulado: uso del bloque, id de sesión y un almacén compartido en memoria.
const engine = (on: Parameters<Parameters<typeof test>[1]>[1], pct: number) => {
  const store = new Map<string, unknown>([['config', { lang: 'es', sleepStart: 0, sleepEnd: 0 }]])
  const resetsAt = reset()
  on('session.usage', () => ({
    value: { startedAt: 0, context: {}, rateLimits: [{ kind: 'five_hour', percentUsed: pct, resetsAt }] },
  }))
  on('session.id', () => ({ value: 'yo' }))
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => (store.set(e.key, e.value), { value: undefined }))
  on('store.delete', (_, e) => (store.delete(e.key), { value: undefined }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: 'sin registros en la prueba', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('tool.call', () => ({ result: {} }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('command.run', () => ({ text: '' }))
  on('ui.toast', () => ({ value: undefined }))
  on('clock.after', () => ({ value: {} }))
  return { store, resetsAt } as const

}

test('bajo el 83 % las herramientas pasan', async ($, on) => {
  engine(on, 50)
  const r = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect('deny' in r).toBe(false)
})

test('desde el 83 % se frena y /uso-continuar lo libera', async ($, on) => {
  engine(on, 84)
  const r = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect('deny' in r && String(r.deny)).toContain('Freno de uso')
  const p = await $.prompt.submit({ text: 'hola' })
  expect('drop' in p).toBe(true)
  await $.command.run({ command: 'uso-continuar', args: '' })
  const r2 = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect('deny' in r2).toBe(false)
})

test('/uso-continuar sin nada libera solo esta sesión', async ($, on) => {
  const { store } = engine(on, 84)
  await $.command.run({ command: 'uso-continuar', args: '' })
  expect(store.has('freno-aprobado')).toBe(false)
  expect(typeof store.get('freno-ok:yo')).toBe('string')
})

test('una sesión pausada se detiene y /uso-reanudar la libera', async ($, on) => {
  engine(on, 10)
  await $.command.run({ command: 'uso-pausar', args: '' })
  const r = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect('deny' in r && String(r.deny)).toContain('pausada')
  await $.command.run({ command: 'uso-reanudar', args: '' })
  const r2 = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect('deny' in r2).toBe(false)
})

test('/uso-limite guarda y quita el tope', async ($, on) => {
  const { store } = engine(on, 10)
  await $.command.run({ command: 'uso-limite', args: '40' })
  expect(store.get('tope:yo')).toBe(40)
  await $.command.run({ command: 'uso-limite', args: 'quitar' })
  expect(store.get('tope:yo')).toBe(0)
})

test('sin tope guardado, la sesión parte con 35 %', async ($, on) => {
  engine(on, 10)
  const r = await $.command.run({ command: 'uso-limite', args: '' })
  expect(String((r as { text: string }).text)).toContain('35')
})

test('el historial abre un panel aparte, vacío al comienzo', async ($, on) => {
  engine(on, 10)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.command.run({ command: 'uso-historial', args: '' })
  const ui = await $.ui.mount({
    plugin: 'uso-por-sesion', component: 'Pane', requestId: 'uso-config', surface: 'desktop',
    props: { title: 'Historial de uso', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
  })
  expect((await ui.find({ type: 'Text', text: /Aún no hay bloques/ }))?.text).toContain("historial")
  await ui.unmount()
})

test('con datos, el historial dibuja gráficos', async ($, on) => {
  const { store } = engine(on, 10)
  const t = Date.now()
  store.set('historial', [0, 1, 2].map(i => ({
    resetsAt: new Date(t - i * 5 * 3600e3).toISOString(), pct: 40 + i * 20, weekly: 10 + i,
    top: [{ title: 'Sesión A', pct: 20 }, { title: 'Sesión B', pct: 10 }],
  })))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.command.run({ command: 'uso-historial', args: '' })
  const ui = await $.ui.mount({
    plugin: 'uso-por-sesion', component: 'Pane', requestId: 'uso-config', surface: 'desktop',
    props: { title: 'Historial de uso', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
  })
  const chart = await ui.find({ type: 'Svg' })
  expect(chart).toBeTruthy()
  await ui.unmount()
})

test('el freno respeta el % configurado', async ($, on) => {
  const { store } = engine(on, 84)
  store.set('config', { lang: 'es', brakeAt: 90, sleepStart: 0, sleepEnd: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: {} }))
  on('clock.every', () => ({ value: {} }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const r = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect('deny' in r).toBe(false)
})

test('la configuración muestra los ajustes por defecto', async ($, on) => {
  engine(on, 10)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.command.run({ command: 'uso-config', args: '' })
  const ui = await $.ui.mount({
    plugin: 'uso-por-sesion', component: 'Pane', requestId: 'uso-config', surface: 'desktop',
    props: { title: 'Uso por sesión', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
  })
  expect((await ui.find({ type: 'Text', text: /^83 %$/ }))?.text).toBe('83 %')
  await ui.unmount()
})

test('una sesión ∞ ignora el freno global', async ($, on) => {
  const { store, resetsAt } = engine(on, 90)
  store.set('sinfreno:yo', resetsAt)
  const r = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect('deny' in r).toBe(false)
})

test('una sesión ∞ cerca del 100 % no se detiene: avisa una sola vez', async ($, on) => {
  const { store, resetsAt } = engine(on, 98.5)
  store.set('sinfreno:yo', resetsAt)
  const r = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect('deny' in r).toBe(false)
  expect(String((r as { context?: string[] }).context)).toContain('Anthropic cortará')
  const r2 = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect('deny' in r2).toBe(false)
  expect((r2 as { context?: string[] }).context).toBeUndefined()
  const p = await $.prompt.submit({ text: 'hola' })
  expect('drop' in p).toBe(false)
  // Queda programada la reanudación para el próximo bloque, una sola vez.
  const q = store.get('programados') as { type: string; text: string }[]
  expect(q.filter(it => it.type === 'next' && it.text.includes('Continúa')).length).toBe(1)
})

test('/uso-sin-freno activa el ∞ de esta sesión', async ($, on) => {
  const { store, resetsAt } = engine(on, 10)
  await $.command.run({ command: 'uso-sin-freno', args: '' })
  expect(store.get('sinfreno:yo')).toBe(resetsAt)
})

test('en horario de sueño nada se detiene: cerca del 100 % solo avisa', async ($, on) => {
  const reset = new Date(); reset.setHours(3, 0, 0, 0); if (reset.getTime() < Date.now()) reset.setDate(reset.getDate() + 1)
  const resetsAt = reset.toISOString()
  let pct = 90
  const store = new Map<string, unknown>([['config', { lang: 'es', sleepStart: 23, sleepEnd: 7 }], ['tope:yo', 0]])
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [{ kind: 'five_hour', percentUsed: pct, resetsAt }] } }))
  on('session.id', () => ({ value: 'yo' }))
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => (store.set(e.key, e.value), { value: undefined }))
  on('store.delete', (_, e) => (store.delete(e.key), { value: undefined }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify({ sessions: [{ id: 'yo', title: 'Mía', w: 1 }] }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('ui.toast', () => ({ value: undefined }))
  on('clock.now', () => ({ value: Date.now() }))
  on('tool.call', () => ({ result: {} }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  const ok = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(JSON.stringify(ok)).not.toContain('Freno de uso')
  pct = 99
  const r = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect('deny' in r).toBe(false)
  expect(JSON.stringify(r)).toContain('Anthropic cortará')
  const p = await $.prompt.submit({ text: 'hola' })
  expect('drop' in p).toBe(false)
})

test('con el freno global desactivado nada se detiene y se retoma en el próximo bloque', async ($, on) => {
  const { store } = engine(on, 98.5)
  store.set('config', { lang: 'es', brakeOn: 0, sleepStart: 0, sleepEnd: 0 })
  const r = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect('deny' in r).toBe(false)
  expect(String((r as { context?: string[] }).context)).toContain('Anthropic cortará')
  expect('drop' in (await $.prompt.submit({ text: 'hola' }))).toBe(false)
  expect((store.get('programados') as unknown[]).length).toBe(1)
})

test('sin "retomar en el siguiente bloque" avisa, pero no programa nada', async ($, on) => {
  const { store } = engine(on, 98.5)
  store.set('config', { lang: 'es', brakeOn: 0, resumeNext: 0, sleepStart: 0, sleepEnd: 0 })
  const r = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(String((r as { context?: string[] }).context)).toContain('Anthropic cortará')
  expect(store.get('programados')).toBeUndefined()
})

test('con el freno global desactivado una sesión pausada sigue detenida', async ($, on) => {
  const { store } = engine(on, 90)
  store.set('config', { lang: 'es', brakeOn: 0, sleepStart: 0, sleepEnd: 0 })
  store.set('pausa:yo', true)
  expect('deny' in (await $.tool.call({ tool: 'Bash', command: 'ls' }))).toBe(true)
})

test('los interruptores de configuración apagan el freno y cancelan la reanudación en cola', async ($, on) => {
  const { store } = engine(on, 98.5)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  store.set('config', { lang: 'es', brakeOn: 0, sleepStart: 0, sleepEnd: 0 })
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  store.set('config', { lang: 'es', sleepStart: 0, sleepEnd: 0 })
  await $.command.run({ command: 'uso-config', args: '' })
  const ui = await $.ui.mount({
    plugin: 'uso-por-sesion', component: 'Pane', requestId: 'uso-config', surface: 'desktop',
    props: { title: 'Uso por sesión', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
  })
  expect(await ui.find({ type: 'Text', text: /^83 %$/ })).toBeTruthy()
  await ui.press({ key: 'brakeOn-sw' })
  expect((store.get('config') as { brakeOn: number }).brakeOn).toBe(0)
  expect(await ui.find({ type: 'Text', text: /^83 %$/ })).toBeFalsy()
  expect((store.get('programados') as unknown[]).length).toBe(1)
  await ui.press({ key: 'resumeNext-sw' })
  expect((store.get('config') as { resumeNext: number }).resumeNext).toBe(0)
  expect((store.get('programados') as unknown[]).length).toBe(0)
  await ui.unmount()
})
