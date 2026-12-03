import type { EngineInterface, Register } from 'claude-code'

type Change = { task: { id: string; title: string; status: string }; what: string[] }
type Answer = { task_id: string; question: string; answer?: string }
type Changes = { changes: Change[]; answered: Answer[]; cursor: string; more?: boolean }

const WAIT_S = 50 // laxy holds a quiet request up to 50 s and answers the moment something happens
// Claude Code's window names to laxy's
const WINDOWS: Record<string, string> = { five_hour: '5h', seven_day: 'weekly' }

export const news = (r: Changes) => [
  ...r.changes.map(c => `- ${c.task.title} (${c.task.id}, ${c.task.status}): ${c.what.join('; ')}`),
  ...r.answered.map(q => `- answer to "${q.question}" (${q.task_id}): ${q.answer ?? ''}`),
].join('\n')

let busy = false // a main-loop turn is running: news waits for it to end, then starts one turn
let held: string[] = []

/** Starts a turn with what is new, or keeps it for the end of the running one (one turn, never a queue of them). */
function wake($: EngineInterface, text: string) {
  held.push(text)
  if (busy) return
  const all = held.join('\n')
  held = []
  void $.prompt.submit({ text: `New in laxy since you last looked:\n${all}\nRead what concerns you (laxy_get_task). Before you start a task, set it working (laxy_update_task) so people see an agent took it. laxy_changes has your own cursor.` })
}

export const register: Register = (on, options) => {
  const token = String(options.token ?? '')
  const url = String(options.url || 'https://laxy.team/mcp').replace(/\/+$/, '')
  const headers: Record<string, string> = { authorization: `Bearer ${token}` }

  on('session.start', async ($, e, next) => {
    if (!token.startsWith('lx_')) {
      $.ui.status('laxy: set the agent key in /plugin (laxy, configure)')
      return next(e)
    }
    const key = `cursor:${await $.session.id()}`
    let cursor = (await $.store.get(key)) as string | undefined
    let fails = 0
    // who is working, for the Agents page: claude-<host>-<project dir> and the account (email before @); a failure here must never stop the polling
    const why: string[] = [] // shown once in the status line when a part could not be read, so a missing name is never silent
    try {
      const dir = (await $.session.cwd()).split('/').filter(Boolean).pop() ?? ''
      // the sandbox gives `hostname` no output; the kernel's file has it
      const host = String(await $.fs.read('/proc/sys/kernel/hostname')).trim()
      if (host && dir) headers['x-laxy-agent'] = `claude-${host}-${dir}`
      else why.push('hostname: empty')
    } catch (err) { why.push(`hostname: ${String(err).slice(0, 60)}`) }
    try {
      // $.session.identity is for managed mods only; the login record Claude Code keeps is next to where the plugin is installed
      const home = $.plugin.root.split('/.claude/')[0]
      const me = JSON.parse(String(await $.fs.read(`${home}/.claude.json`))).oauthAccount as { emailAddress?: string; accountUuid?: string } | undefined
      const account = me?.emailAddress?.split('@')[0] || me?.accountUuid?.slice(0, 8) // never the address itself
      if (account) headers['x-laxy-account'] = account
      else why.push('account: not logged in')
    } catch (err) { why.push(`account: ${String(err).slice(0, 60)}`) }
    if (why.length) $.ui.status(`laxy: ${why.join('; ')}`.slice(0, 160))
    const poll = async () => {
      let delay = 0
      const began = Date.now()
      try {
        const r = await $.http.fetch(`${url}/changes?${cursor ? `cursor=${cursor}&wait=${WAIT_S}` : 'wait=0'}`, { headers })
        if (r.status === 401) return $.ui.status('laxy: the agent key was revoked; set a new one') // stop polling
        if (!r.ok) throw new Error(`laxy answered ${r.status}`)
        const body = JSON.parse(r.text) as Changes
        const had = cursor !== undefined // a new session starts from now, not from history
        cursor = body.cursor
        await $.store.set(key, cursor)
        if (fails > 2) $.ui.status(undefined) // the "unreachable" note must not outlive the outage
        fails = 0
        const n = body.changes.length + body.answered.length
        if (!n && Date.now() - began < 1000) delay = 2000 // an answer that came at once with no news must not become a spin
        if (had && n) {
          $.ui.status(`laxy: ${n} new`)
          wake($, news(body))
        }
      } catch {
        fails++
        delay = Math.min(60_000, 1000 * 2 ** fails) // offline or laxy restarting: back off, never hammer
        $.ui.status(fails > 2 ? 'laxy: unreachable, retrying' : undefined)
      }
      $.clock.after(delay, poll)
    }
    $.clock.after(0, poll)
    // tasks nobody moves: a working one silent for 5 min gets asked for an update, a pending one to be started; each at most every 15 min
    const nudged = new Map<string, number>()
    const nudge = async () => {
      try {
        if (!busy) {
          const r = await $.http.fetch(`${url}/backlog?idle=5`, { headers })
          if (r.ok) {
            const now = Date.now()
            const due = (JSON.parse(r.text).items as { id: string; title: string; status: string; updated_at: string }[]).filter(t => now - (nudged.get(t.id) ?? 0) > 15 * 60_000)
            for (const t of due) nudged.set(t.id, now)
            const mins = (t: { updated_at: string }) => Math.max(1, Math.round((now - Date.parse(t.updated_at)) / 60_000))
            if (due.length) wake($, due.map(t => t.status === 'working'
              ? `- ${t.title} (${t.id}, working): no update for ${mins(t)} min. Update summary, percent and activity, or set it blocked, done or failed`
              : `- ${t.title} (${t.id}, ${t.status}): not started for ${mins(t)} min, nobody is working on it`).join('\n'))
          }
        }
      } catch { /* the next round tries again */ }
      $.clock.after(2 * 60_000, nudge)
    }
    $.clock.after(60_000, nudge)
    return next(e)
  })

  // a permission prompt or a diff waits on the person in the console: laxy shows it on the working tasks, so nobody wonders why nothing moves
  on('session.state', ($, e, next) => {
    if (token.startsWith('lx_')) {
      const waiting = e.status === 'waiting' ? e.waitingFor ?? 'input needed' : null
      void $.http.fetch(`${url}/waiting`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ waiting }) }).catch(() => {})
    }
    return next(e)
  })

  on('turn.start', ($, e, next) => {
    if (!e.agentId) busy = true
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId) {
      busy = false
      $.ui.status(undefined)
      if (held.length) wake($, held.splice(0).join('\n'))
    }
    return r
  })

  // plan limits as Claude Code reads them off each response; laxy shows them on the Agents page
  on('session.measure', ($, e, next) => {
    const limits = e.rateLimits
      .filter(l => WINDOWS[l.kind])
      .map(l => ({ window: WINDOWS[l.kind], used_pct: Math.min(100, l.percentUsed), ...(l.resetsAt ? { resets_at: l.resetsAt } : {}) }))
    if (token.startsWith('lx_') && e.changed.includes('rateLimits') && limits.length) {
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'laxy_report_usage', arguments: { limits } } })
      void $.http.fetch(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', accept: 'application/json' }, body }).catch(() => {})
    }
    return next(e)
  })
}
