// "Subscription" workers: run the Claude Code and Codex command-line tools that YOU are
// already logged into on this machine (Claude Pro/Max, ChatGPT Plus/Pro), instead of the paid APIs.
// They stream what they are doing (tool calls, commands) so the dashboard can show live terminals,
// and the broker can choose a model and effort level for each job.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Find a command-line tool: explicit path from .env, else PATH plus a few usual install folders. */
export function findBinary(name, override) {
  const home = os.homedir();
  // `npm i -g` puts tools next to the node binary. That folder is not always on PATH
  // (e.g. when ~/.local/bin only holds symlinks to node/npm), so search it explicitly.
  const nodeDirs = [path.dirname(process.execPath)];
  try { nodeDirs.push(path.dirname(fs.realpathSync(process.execPath))); } catch { /* ignore */ }
  const candidates = override
    ? [override]
    : [
        ...(process.env.PATH || '').split(path.delimiter),
        ...nodeDirs,
        path.join(home, '.local', 'bin'),
        path.join(home, '.claude', 'local'),
        path.join(home, '.npm-global', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
      ].filter(Boolean).map((dir) => path.join(dir, name));
  return (
    candidates.find((p) => {
      try {
        fs.accessSync(p, fs.constants.X_OK);
        return fs.statSync(p).isFile();
      } catch {
        return false;
      }
    }) || null
  );
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const stripAnsi = (s) => s.replace(ANSI, '');
const shorten = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Split a stream into lines and call `onLine` for each complete line (and the last partial one at the end). */
function lineSplitter(onLine) {
  let rest = '';
  return {
    push(chunk) {
      rest += chunk;
      let i;
      while ((i = rest.indexOf('\n')) >= 0) {
        onLine(rest.slice(0, i));
        rest = rest.slice(i + 1);
      }
    },
    end() { if (rest) onLine(rest); rest = ''; },
  };
}

/** Run a CLI to completion. Streams lines to the callbacks and returns { stdout, stderr }. */
function runCli({ bin, args, cwd, label, dropEnv, timeoutMs = 10 * 60_000, signal, onStdoutLine, onStderrLine }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Stopped by you'));
    fs.mkdirSync(cwd, { recursive: true });
    // Remove API keys from the child's environment so the CLI uses your subscription login,
    // not pay-per-token API billing.
    const env = { ...process.env };
    for (const key of dropEnv) delete env[key];

    const child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const cap = 4_000_000;
    let out = '';
    let err = '';
    const so = lineSplitter((l) => onStdoutLine?.(l));
    const se = lineSplitter((l) => onStderrLine?.(l));
    child.stdout.on('data', (d) => { if (out.length < cap) out += d; so.push(String(d)); });
    child.stderr.on('data', (d) => { if (err.length < cap) err += d; se.push(String(d)); });

    let stopped = false;
    const onAbort = () => { stopped = true; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 3000).unref(); };
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 60_000)} minutes`));
    }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(new Error(`${label} could not start: ${e.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (stopped) return reject(new Error('Stopped by you'));
      so.end();
      se.end();
      if (code === 0) return resolve({ stdout: out.trim(), stderr: err });
      const detail = (err || out).trim().slice(-500);
      reject(new Error(`${label} exited with code ${code}${/log ?in|auth/i.test(detail) ? ' (are you logged in? run it once in a terminal)' : ''}: ${detail}`));
    });
  });
}

const looksLikeModelProblem = (msg) => /model|effort|reasoning|invalid|unknown|not found|unavailable|unsupported|not supported|search/i.test(msg);
const quote = (a) => (/[\s"'$`]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

// ------------------------------------------------------------------ Claude Code

/** The `claude -p` command for one call. Pure: also used to describe the call in the terminal header. */
function buildClaudeArgs({ system, prompt, meta, tools, useChoice }) {
  const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--no-session-persistence'];
  // Workers do not need the machine's MCP servers or slash-command skills. Loading them added ~130k tokens
  // of tool definitions to every single call (measured), so leave them out.
  args.push('--strict-mcp-config', '--disable-slash-commands');
  if (useChoice && meta.model) args.push('--model', meta.model);
  if (useChoice && meta.effort) args.push('--effort', meta.effort);
  if (system) args.push('--append-system-prompt', system);
  let mode;
  for (const d of meta.extraDirs || []) args.push('--add-dir', d);
  if (meta.role === 'work' && meta.mode === 'readonly') {
    args.push('--allowedTools', 'Read,Glob,Grep');
    if (meta.sharedDir) args.push('--add-dir', meta.sharedDir);
    mode = 'read-only (you chose read-only access)';
  } else if (meta.role === 'work' && meta.mode === 'full') {
    args.push('--permission-mode', 'bypassPermissions');
    if (meta.sharedDir) args.push('--add-dir', meta.sharedDir);
    mode = 'full access (can edit files and run commands)';
  } else if (meta.role === 'work') {
    const web = meta.kind === 'research' ? ',WebSearch,WebFetch' : '';
    args.push('--permission-mode', 'acceptEdits', '--allowedTools', tools + web);
    if (meta.sharedDir) args.push('--add-dir', meta.sharedDir);
    mode = meta.kind === 'research' ? 'edits files + web research' : 'edits files';
  } else if (meta.role === 'review') {
    args.push('--allowedTools', 'Read,Glob,Grep');
    if (meta.sharedDir) args.push('--add-dir', meta.sharedDir);
    mode = 'read-only (reviewing)';
  } else if (meta.role === 'refresh') {
    args.push('--allowedTools', 'WebSearch,WebFetch');
    mode = 'web research';
  } else {
    args.push('--tools', '');
    mode = 'no tools (thinking only)';
  }
  return { args, mode };
}

function summarizeToolInput(input = {}) {
  const v = input.file_path ?? input.path ?? input.command ?? input.pattern ?? input.url ?? input.query ?? input.description;
  return shorten(String(v ?? JSON.stringify(input)).replace(/\s+/g, ' '), 110);
}

export function claudeCliAgent({ bin, tools }) {
  async function attempt({ system, prompt, meta, useChoice }) {
    const { args } = buildClaudeArgs({ system, prompt, meta, tools, useChoice });
    const term = (t) => meta.onTerm?.(t);
    let finalText = null;
    let finalError = null;
    let assistantText = '';

    const onLine = (raw) => {
      const line = stripAnsi(raw).trim();
      if (!line) return;
      let e;
      try { e = JSON.parse(line); } catch { term(`${line}\n`); return; }
      if (e.type === 'system' && e.subtype === 'init') {
        meta.onInfo?.({ model: e.model });
        term(`model: ${e.model}\n`);
      } else if (e.type === 'assistant') {
        for (const b of e.message?.content || []) {
          if (b.type === 'text' && b.text?.trim()) { assistantText += `${b.text}\n`; term(`${b.text.trim()}\n`); }
          else if (b.type === 'tool_use') term(`⏺ ${b.name}(${summarizeToolInput(b.input)})\n`);
        }
      } else if (e.type === 'user') {
        for (const b of e.message?.content || []) {
          if (b.type !== 'tool_result') continue;
          const text = typeof b.content === 'string' ? b.content : (b.content || []).map((c) => c.text || '').join(' ');
          term(`  ⎿ ${b.is_error ? '✗ ' : ''}${shorten(text.replace(/\s+/g, ' ').trim(), 140) || 'ok'}\n`);
        }
      } else if (e.type === 'result') {
        finalText = e.result ?? '';
        if (e.usage || e.total_cost_usd != null) meta.onInfo?.({ tokensIn: (e.usage?.input_tokens || 0) + (e.usage?.cache_read_input_tokens || 0) + (e.usage?.cache_creation_input_tokens || 0), tokensOut: e.usage?.output_tokens || 0, cost: e.total_cost_usd });
        if (e.is_error) finalError = e.result || 'Claude Code reported an error';
        term(e.is_error ? `✗ failed\n` : `✓ done in ${((e.duration_ms || 0) / 1000).toFixed(1)}s\n`);
      }
    };

    await runCli({
      bin, args, cwd: meta.cwd, label: 'Claude Code', dropEnv: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
      signal: meta.signal, onStdoutLine: onLine, onStderrLine: (l) => { const t = stripAnsi(l).trim(); if (t) term(`${t}\n`); },
    });
    if (finalError) throw new Error(finalError);
    return (finalText ?? assistantText).trim();
  }

  async function run({ system, prompt, meta = {} }) {
    const chosen = Boolean(meta.model || meta.effort);
    try {
      return await attempt({ system, prompt, meta, useChoice: true });
    } catch (err) {
      if (!chosen || !looksLikeModelProblem(err.message)) throw err;
      meta.onTerm?.(`⚠ ${shorten(err.message, 200)}\n↻ retrying with Claude Code's default model\n`);
      return attempt({ system, prompt, meta, useChoice: false });
    }
  }
  run.streams = true;
  run.describe = (meta = {}) => {
    const { args, mode } = buildClaudeArgs({ system: 'x', prompt: '<prompt>', meta, tools, useChoice: true });
    const shown = args.map((a, i) => (args[i - 1] === '--append-system-prompt' ? '<system>' : a));
    return { cmd: `claude ${shown.map(quote).join(' ')}`, model: meta.model || 'default', effort: meta.effort || 'default', mode };
  };
  return run;
}

// ------------------------------------------------------------------ Codex

function buildCodexArgs({ system, prompt, meta, useChoice }) {
  const writes = meta.role === 'work' && meta.mode !== 'readonly';
  const args = [];
  if (writes && meta.kind === 'research' && useChoice) args.push('--search');
  args.push('exec', '--sandbox', writes ? (meta.mode === 'full' ? 'danger-full-access' : 'workspace-write') : 'read-only', '--skip-git-repo-check');
  if (useChoice && meta.model) args.push('--model', meta.model);
  if (useChoice && meta.effort) args.push('-c', `model_reasoning_effort="${meta.effort}"`);
  args.push(system ? `${system}\n\n${prompt}` : prompt); // Codex has no separate system-prompt flag
  const mode = writes
    ? (meta.mode === 'full' ? 'full access (no sandbox)' : meta.kind === 'research' ? 'edits files + web search' : 'edits files (workspace-write sandbox)')
    : meta.role === 'review' ? 'read-only (reviewing)' : 'read-only sandbox';
  return { args, mode };
}

export function codexCliAgent({ bin }) {
  async function attempt({ system, prompt, meta, useChoice }) {
    const { args } = buildCodexArgs({ system, prompt, meta, useChoice });
    const term = (t) => meta.onTerm?.(t);
    let skippingPrompt = false;
    let awaitTokens = false;
    const NOISE = /^(Reading additional input|--------$|provider:|approval:|session id:|reasoning summaries:|workdir:)/;

    const onStderr = (raw) => {
      const line = stripAnsi(raw).replace(/\s+$/, '');
      const modelLine = line.match(/^model:\s*(\S+)/);
      if (modelLine) meta.onInfo?.({ model: modelLine[1] });
      const tok = line.match(/^tokens used:?\s*([\d,]+)?/i);
      if (tok) { if (tok[1]) meta.onInfo?.({ tokensOut: Number(tok[1].replace(/,/g, '')) }); else awaitTokens = true; return; }
      if (awaitTokens && /^[\d,]+$/.test(line.trim())) { awaitTokens = false; meta.onInfo?.({ tokensOut: Number(line.replace(/,/g, '')) }); return; }
      // Codex echoes the whole prompt after a line saying "user"; don't print that wall of text.
      if (line === 'user') { skippingPrompt = true; return; }
      if (skippingPrompt) {
        if (/^(codex|exec|thinking|tool|mcp|apply_patch|web_search|tokens used|file update)/.test(line)) skippingPrompt = false;
        else return;
      }
      if (!line || NOISE.test(line)) return;
      term(`${line}\n`);
    };

    const { stdout } = await runCli({ bin, args, cwd: meta.cwd, label: 'Codex', dropEnv: ['OPENAI_API_KEY', 'CODEX_API_KEY'], signal: meta.signal, onStderrLine: onStderr });
    term('✓ done\n');
    return stdout;
  }

  async function run({ system, prompt, meta = {} }) {
    const chosen = Boolean(meta.model || meta.effort || meta.kind === 'research');
    try {
      return await attempt({ system, prompt, meta, useChoice: true });
    } catch (err) {
      if (!chosen || !looksLikeModelProblem(err.message)) throw err;
      meta.onTerm?.(`⚠ ${shorten(err.message, 200)}\n↻ retrying with Codex's default model\n`);
      return attempt({ system, prompt, meta, useChoice: false });
    }
  }
  run.streams = true;
  run.describe = (meta = {}) => {
    const { args, mode } = buildCodexArgs({ system: '', prompt: '<prompt>', meta, useChoice: true });
    return { cmd: `codex ${args.map(quote).join(' ')}`, model: meta.model || 'default', effort: meta.effort || 'default', mode };
  };
  return run;
}

// ------------------------------------------------------------------ Antigravity
// Verified against agy 1.5.14: `agy -p <prompt> --output-format stream-json` streams NDJSON events.
// Headless mode cannot ask for permission, so tools that need it are auto-denied unless we pick a mode:
//   read-only -> default mode (reads work, writes are denied)   edits -> --mode accept-edits
//   full      -> --dangerously-skip-permissions
function buildAntigravityArgs({ system, prompt, meta, useChoice = true }) {
  const args = ['-p', system ? `${system}\n\n${prompt}` : prompt, '--output-format', 'stream-json'];
  if (useChoice && meta.model) args.push('--model', meta.model);
  if (useChoice && meta.effort) args.push('--effort', meta.effort);
  for (const d of [...(meta.extraDirs || []), ...(meta.sharedDir ? [meta.sharedDir] : [])]) args.push('--add-dir', d);
  let mode;
  if (meta.role === 'work' && meta.mode === 'full') { args.push('--dangerously-skip-permissions'); mode = 'full access (can edit files and run commands)'; }
  else if (meta.role === 'work' && meta.mode === 'readonly') mode = 'read-only (you chose read-only access)';
  else if (meta.role === 'work') { args.push('--mode', 'accept-edits'); mode = 'edits files'; }
  else if (meta.role === 'review') mode = 'read-only (reviewing)';
  else mode = 'read-only';
  return { args, mode };
}

export function antigravityCliAgent({ bin }) {
  async function attempt({ system, prompt, meta, useChoice }) {
    const { args } = buildAntigravityArgs({ system, prompt, meta, useChoice });
    const term = (t) => meta.onTerm?.(t);
    let finalText = null;
    let finalError = null;
    let textBuf = '';
    const tools = new Map(); // step_index -> tool name, so we print each tool call once

    const flushText = () => { if (textBuf.trim()) term(`${textBuf.trim()}\n`); textBuf = ''; };
    const onLine = (raw) => {
      const line = stripAnsi(raw).trim();
      if (!line) return;
      let e;
      try { e = JSON.parse(line); } catch { term(`${line}\n`); return; }
      if (e.event === 'step_update') {
        const u = e.step_update || {};
        if (u.step_type === 'agent_response') {
          if (u.text_delta) textBuf += u.text_delta;
          if (u.state === 'DONE') {
            flushText();
            if (u.usage) meta.onInfo?.({ tokensIn: u.usage.input_tokens + (u.usage.cache_read_tokens || 0), tokensOut: u.usage.output_tokens });
          }
        } else if (u.step_type === 'tool') {
          if (u.state === 'ACTIVE' && !tools.has(u.step_index)) {
            flushText();
            tools.set(u.step_index, u.tool_name);
            term(`⏺ ${u.tool_name}(${summarizeToolInput(u.tool_info?.parameters)})\n`);
          } else if (u.state === 'DONE' && u.tool_info?.output) {
            term(`  ⎿ ${shorten(String(u.tool_info.output).replace(/\s+/g, ' ').trim(), 140)}\n`);
          }
        }
      } else if (e.event === 'result') {
        flushText();
        const r = e.result || {};
        finalText = r.response ?? '';
        if (r.usage) meta.onInfo?.({ tokensIn: r.usage.input_tokens + (r.usage.cache_read_tokens || 0), tokensOut: r.usage.output_tokens });
        if (r.status && r.status !== 'SUCCESS') finalError = `Antigravity finished with status ${r.status}${finalText ? `: ${finalText}` : ''}`;
        term(finalError ? '✗ failed\n' : `✓ done in ${(r.duration_seconds || 0).toFixed(1)}s\n`);
      }
    };

    await runCli({
      bin, args, cwd: meta.cwd, label: 'Antigravity', dropEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
      signal: meta.signal, onStdoutLine: onLine, onStderrLine: (l) => { const t = stripAnsi(l).trim(); if (t) term(`${t}\n`); },
    });
    if (finalError) throw new Error(finalError);
    return (finalText ?? '').trim();
  }

  async function run({ system, prompt, meta = {} }) {
    const chosen = Boolean(meta.model || meta.effort);
    try {
      return await attempt({ system, prompt, meta, useChoice: true });
    } catch (err) {
      if (!chosen || !looksLikeModelProblem(err.message)) throw err;
      meta.onTerm?.(`⚠ ${shorten(err.message, 200)}\n↻ retrying with Antigravity's default model\n`);
      return attempt({ system, prompt, meta, useChoice: false });
    }
  }
  run.streams = true;
  run.describe = (meta = {}) => {
    const { args, mode } = buildAntigravityArgs({ system: '', prompt: '<prompt>', meta });
    return { cmd: `agy ${args.map(quote).join(' ')}`, model: meta.model || 'default', effort: meta.effort || 'default', mode };
  };
  return run;
}

/** Models available to your Antigravity account, from `agy models` (lines: "<id>\t<label>"). */
export function listAntigravityModels(bin) {
  return new Promise((resolve) => {
    const child = spawn(bin, ['models'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    const t = setTimeout(() => child.kill('SIGKILL'), 20_000);
    child.on('error', () => { clearTimeout(t); resolve([]); });
    child.on('close', () => {
      clearTimeout(t);
      resolve(stripAnsi(out).split('\n').map((l) => l.split('\t')).filter((p) => p.length >= 2 && /^[\w.-]+$/.test(p[0].trim())).map(([id, label]) => ({ id: id.trim(), label: label.trim() })));
    });
  });
}

// ------------------------------------------------------------------ Generic text-in / text-out CLI agents
// Gemini CLI, Cursor Agent, OpenCode ... : agents found by discovery that can be run once with a prompt
// (see `headless` in agents/catalog.js). They return plain text; no live tool stream. They may only change files
// when the user chose "Full access" for the task; otherwise they are asked to advise, and the CLIs' own approval
// rules (no TTY = nothing is auto-approved) apply.
export function genericCliAgent({ bin, label, headless, dropEnv = [] }) {
  const build = ({ system, prompt, meta = {} }) => {
    const full = system ? `${system}\n\n---\n\n${prompt}` : prompt;
    return headless.args(full, { write: meta.role === 'work' && meta.mode === 'full' });
  };
  async function run({ system, prompt, meta = {} }) {
    const term = (t) => meta.onTerm?.(t);
    const cwd = meta.cwd || process.cwd();
    const args = build({ system, prompt, meta });
    let text = '';
    await runCli({
      bin, args, cwd, label, dropEnv, signal: meta.signal,
      onStdoutLine: (l) => { text += `${l}\n`; const t = stripAnsi(l).trim(); if (t) term(`${t}\n`); },
      onStderrLine: (l) => { const t = stripAnsi(l).trim(); if (t) term(`${t}\n`); },
    });
    return stripAnsi(text).trim();
  }
  run.streams = true;
  run.describe = (meta = {}) => {
    const args = build({ system: '', prompt: '<prompt>', meta });
    return { cmd: `${path.basename(bin)} ${args.map(quote).join(' ')}`, model: 'default', effort: '', mode: meta.role === 'work' && meta.mode === 'full' ? 'full access' : 'advice only unless approved' };
  };
  return run;
}
