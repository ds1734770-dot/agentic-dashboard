// Turns one turn's raw events into a simple picture of what happened (status, steps, answer, changes…).
// The live "internals" (terminals, diffs, files) are drawn by pane.js in the right-hand panel.
(function () {
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };

  /** ctx: { brokerId, workerIds, labelOf(id) } */
  function deriveTurn(events, ctx) {
    const d = {
      status: 'running', plan: null, approach: '', direct: false, answer: null, changes: null, diffFile: null,
      human: null, approval: null, stopped: null, error: null, broker: { state: 'planning', note: 'Planning the work' },
      workers: {}, steps: [], seconds: 0, files: [], ran: [],
    };
    const subs = {};
    const touch = (agent, patch) => { d.workers[agent] = { state: 'idle', note: 'Waiting for a task', ...(d.workers[agent] || {}), ...patch }; };

    for (const ev of events) {
      switch (ev.type) {
        case 'status':
          if (ev.status === 'planning') d.broker = { state: 'planning', note: 'Planning the work' };
          if (ev.status === 'working') d.broker = { state: 'watching', note: 'Leading the team' };
          if (ev.status === 'merging') d.broker = { state: 'merging', note: 'Writing the answer' };
          if (ev.status === 'waiting_for_human') d.broker = { state: 'asking', note: 'Needs your answer' };
          if (ev.status === 'waiting_for_approval') d.broker = { state: 'asking', note: 'Waiting for your OK on the plan' };
          if (ev.status === 'completed') { d.status = 'completed'; d.broker = { state: 'done', note: 'Done' }; }
          break;
        case 'plan':
          d.plan = ev.plan;
          d.approach = ev.plan.approach || '';
          d.direct = !ev.plan.subtasks.length;
          if (ev.file) d.files.push(ev.file);
          for (const s of ev.plan.subtasks) {
            subs[s.id] = {
              id: s.id, title: s.title, agent: s.agent, kind: s.kind, model: s.model, effort: s.effort,
              reviewer: s.reviewer, state: 'waiting', checked: '',
            };
            touch(s.agent, {});
          }
          break;
        case 'subtask_start':
          if (subs[ev.id]) { subs[ev.id].state = 'running'; subs[ev.id].checked = ''; }
          touch(ev.agent, { state: 'working', note: subs[ev.id]?.title || 'Working' });
          break;
        case 'agent_call':
          if (ev.role === 'work') touch(ev.agent, { state: 'working', note: subs[ev.subtask]?.title || 'Working' });
          else if (ev.role === 'review') d.broker = { state: 'reviewing', note: `Checking “${subs[ev.subtask]?.title || 'the work'}”` };
          else if (ev.role === 'answer') d.broker = { state: 'relaying', note: 'Finding an answer for a worker' };
          break;
        case 'agent_done':
          if (ev.role === 'review' || ev.role === 'answer') d.broker = { state: 'watching', note: 'Leading the team' };
          break;
        case 'info_request':
          touch(ev.agent, { state: 'asking', note: 'Asking the broker for information' });
          break;
        case 'term_end':
          // Only agents whose call really finished count as having worked (a CLI that could not start does not).
          if (ev.ok && ev.agent && !d.ran.includes(ev.agent)) d.ran.push(ev.agent);
          break;
        case 'review':
          if (subs[ev.id]) subs[ev.id].checked = ev.skipped ? 'review skipped' : ev.approved ? 'approved' : 'sent back';
          if (!ev.approved && subs[ev.id]) subs[ev.id].state = 'running';
          break;
        case 'subtask_done':
          if (subs[ev.id]) subs[ev.id].state = 'done';
          if (ev.file) d.files.push(ev.file);
          for (const f of ev.files || []) d.files.push(f);
          break;
        case 'subtask_failed':
          if (subs[ev.id]) subs[ev.id].state = 'failed';
          break;
        case 'handoff': d.files.push(ev.file); break;
        case 'project_changes': d.changes = ev.changes; d.diffFile = ev.diffFile || null; break;
        case 'needs_human': d.human = ev.question; break;
        case 'human_reply': d.human = null; break;
        case 'plan_approval': d.approval = ev.plan; break;
        case 'plan_decision': d.approval = null; break;
        case 'stopped': d.stopped = ev.message; d.status = 'stopped'; d.approval = null; d.human = null; break;
        case 'final': d.answer = ev.text; if (ev.file) d.files.push(ev.file); break;
        case 'error': d.error = ev.message; d.status = 'failed'; break;
        case 'run_done': d.status = ev.status === 'completed' ? 'completed' : ev.status === 'stopped' ? 'stopped' : 'failed'; break;
        default:
      }
    }

    d.steps = Object.values(subs);
    const timed = events.filter((e) => !/^(shell_|reverted|title)/.test(e.type));
    if (timed.length > 1) d.seconds = Math.max(0, Math.round((timed[timed.length - 1].ts - timed[0].ts) / 1000));
    if (d.human || d.approval) d.status = 'waiting';
    const order = d.plan ? [...new Set(d.plan.subtasks.map((s) => s.agent))] : ctx.workerIds;
    d.workerOrder = d.direct ? [] : order;
    return d;
  }

  const STEP_TEXT = { waiting: 'Waiting', running: 'Working', done: 'Done', failed: 'Failed' };

  /** The plan as a plain list: who does what, with which model, and who checks it. */
  function buildSteps(d, ctx) {
    const list = el('ul', 'steps');
    for (const s of d.steps) {
      const li = el('li', `step is-${s.state}`);
      li.append(el('span', 'dot'));
      const main = el('span', 'step-main');
      main.append(el('span', 'step-title', s.title));
      const bits = [ctx.labelOf(s.agent), s.model || '', s.effort ? `${s.effort} effort` : '', s.kind === 'research' ? 'research' : ''].filter(Boolean);
      const sub = [bits.join(' · ')];
      if (s.reviewer) sub.push(s.checked === 'review skipped' ? `${ctx.labelOf(s.reviewer)} could not review it` : s.checked ? `${s.checked} by ${ctx.labelOf(s.reviewer)}` : `checked by ${ctx.labelOf(s.reviewer)}`);
      main.append(el('span', 'step-sub', sub.join(' — ')));
      li.append(main);
      li.append(el('span', 'step-state', STEP_TEXT[s.state]));
      list.append(li);
    }
    return list;
  }

  window.TeamStage = { deriveTurn, buildSteps };
})();
