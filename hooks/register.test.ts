import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const OPTS = { options: { token: 'lx_test', url: 'https://laxy.example/mcp' } }
const change = (title: string) => ({ task: { id: 'tsk_1', title, status: 'pending' }, what: ['added by Ann'] })

/** laxy under the plugin: answers queued responses at once, else holds the long-poll like the server. */
function laxy(on: On, clock: ReturnType<typeof mock.clock>) {
  const queue: object[] = [{ changes: [], answered: [], cursor: '10' }]
  const seen: { url: string; body?: string }[] = []
  let status = 200
  on('http.fetch', async (_, e) => {
    seen.push({ url: e.url, body: e.init?.body as string | undefined })
    if (e.init?.body) return { value: { status: 200, ok: true, headers: {}, text: '{}' } }
    while (!queue.length && status === 200) await clock.sleep(1000)
    return { value: { status, ok: status === 200, headers: {}, text: JSON.stringify(queue.shift() ?? {}) } }
  })
  return { queue, seen, revoke: () => { status = 401 }, answer: (s: number) => { status = s } }
}

function engine(on: On) {
  const prompts: string[] = []
  const status: (string | undefined)[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'sess-1' }))
  on('prompt.submit', (_, e) => { prompts.push(e.text); return { text: e.text } })
  on('ui.status', (_, e) => { status.push(e.text); return { value: undefined } })
  return { prompts, status }
}

test('news wakes an idle session with one prompt; the first answer only marks where the session began', OPTS, async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  const l = laxy(on, clock)
  const ui = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()
  expect(ui.prompts).toEqual([])
  expect(l.seen[0]!.url).toBe('https://laxy.example/mcp/changes?wait=0')
  l.queue.push({ changes: [change('Write the launch post')], answered: [], cursor: '12' })
  await clock.advance(1000)
  expect(ui.prompts.length).toBe(1)
  expect(ui.prompts[0]).toContain('Write the launch post (tsk_1, pending): added by Ann')
  expect(l.seen.at(-1)!.url).toBe('https://laxy.example/mcp/changes?cursor=12&wait=50')
  expect(ui.status).toContain('laxy: 1 new')
})

test('while a turn runs, news waits and starts one turn when it ends', OPTS, async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  const l = laxy(on, clock)
  const ui = engine(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()
  await $.turn.start({ text: 'work', turnId: 't1' })
  l.queue.push({ changes: [change('One')], answered: [], cursor: '11' })
  await clock.advance(1000)
  l.queue.push({ changes: [change('Two')], answered: [], cursor: '12' })
  await clock.advance(1000)
  expect(ui.prompts).toEqual([])
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: '', durationMs: 1, isAborted: false } as never)
  expect(ui.prompts.length).toBe(1)
  expect(ui.prompts[0]).toContain('One')
  expect(ui.prompts[0]).toContain('Two')
})

test('a revoked key stops the polling; plan limits go to laxy_report_usage', OPTS, async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  const l = laxy(on, clock)
  const ui = engine(on)
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()
  await $.session.measure({ context: { window: 200000 }, rateLimits: [{ kind: 'five_hour', percentUsed: 62, resetsAt: '2026-12-01T10:00:00Z' }, { kind: 'spend_limit', percentUsed: 3 }], changed: ['rateLimits'] } as never)
  await clock.settle()
  const report = l.seen.find(s => s.body)!
  expect(report.url).toBe('https://laxy.example/mcp')
  expect(JSON.parse(report.body!).params).toEqual({ name: 'laxy_report_usage', arguments: { limits: [{ window: '5h', used_pct: 62, resets_at: '2026-12-01T10:00:00Z' }] } })
  l.revoke()
  await clock.advance(1000)
  const polls = l.seen.filter(s => !s.body).length
  await clock.advance(10_000)
  expect(l.seen.filter(s => !s.body).length).toBe(polls)
  expect(ui.status.at(-1)).toContain('revoked')
})

test('"unreachable" shows after three failures and clears itself when laxy answers again', OPTS, async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  const l = laxy(on, clock)
  const ui = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()
  l.answer(502)
  await clock.advance(60_000)
  expect(ui.status).toContain('laxy: unreachable, retrying')
  l.answer(200)
  l.queue.push({ changes: [], answered: [], cursor: '20' })
  await clock.advance(60_000)
  expect(ui.status.lastIndexOf(undefined)).toBeGreaterThan(ui.status.lastIndexOf('laxy: unreachable, retrying'))
})
