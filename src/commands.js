import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { t } from './i18n.js';

const MODEL_ALIASES = ['sonnet', 'opus', 'haiku', 'fable'];

// 从 ~/.claude/settings.json 的 env 读取别名对应的真实模型名
export function loadModelChoices() {
  const choices = [{ value: null, label: t('ui.none') }];
  let env = {};
  try {
    const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
    const settings = JSON.parse(fs.readFileSync(path.join(configDir, 'settings.json'), 'utf8'));
    env = settings.env ?? {};
  } catch {
    // 没有配置就用内置别名
  }
  const read = (key) => process.env[key] ?? env[key];
  for (const alias of MODEL_ALIASES) {
    const key = `ANTHROPIC_DEFAULT_${alias.toUpperCase()}_MODEL`;
    const model = read(key);
    if (!model) continue;
    const label = read(`${key}_NAME`) || model;
    choices.push({ value: model, label });
  }
  if (choices.length === 1) {
    for (const alias of ['sonnet', 'opus', 'haiku']) choices.push({ value: alias, label: alias });
  }
  return choices;
}

export function modelLabel(choices, value) {
  const hit = choices.find((c) => c.value === (value ?? null));
  return hit ? hit.label : String(value ?? t('ui.none'));
}

export function buildCommand(cfg, session, cwd, template = cfg.command) {
  const model = cfg.model ? String(cfg.model) : '';
  const values = {
    sessionId: session.id,
    cwd,
    projectDir: path.dirname(session.file),
    projectName: session.projectName ?? '',
    model,
  };
  let tpl = String(template);
  if (!model) tpl = tpl.replace(/--model\s+\{model\}/g, '').replace(/\{model\}/g, '');
  const cmd = tpl.replace(/\{(\w+)\}/g, (m, key) => {
    if (!(key in values)) return m;
    const v = String(values[key]);
    if (key === 'sessionId' || key === 'projectName') return v;
    return v ? `"${v}"` : '';
  });
  return model && !String(template).includes('{model}') ? `${cmd} --model "${model}"` : cmd;
}

export function launch(cfg, session) {
  const cwd = session.cwd && fs.existsSync(session.cwd) ? session.cwd : null;
  if (!cwd) {
    console.warn(t('warn.cwdMissing', { cwd: session.cwd ?? t('warn.cwdUnrecorded'), dir: process.cwd() }));
  }
  const workDir = cwd ?? process.cwd();
  const cmd = buildCommand(cfg, session, workDir);
  console.log(`\x1b[2m> ${cmd}  (cwd: ${workDir})\x1b[0m`);
  return new Promise((resolve) => {
    const child = spawn(cmd, { cwd: workDir, stdio: 'inherit', shell: true, env: process.env });
    child.on('error', (err) => {
      console.error(t('error.launchFail', { err: err.message }));
      resolve(1);
    });
    child.on('exit', (code, signal) => {
      if (signal) console.log(`\x1b[2m${t('ui.signal', { signal })}\x1b[0m`);
      resolve(code ?? 1);
    });
  });
}

// 在新窗口打开会话，当前进程随即退出；非 Windows 退化为同终端等待
export function launchAndExit(cfg, session) {
  const cwd = session.cwd && fs.existsSync(session.cwd) ? session.cwd : null;
  if (!cwd) {
    console.warn(t('warn.cwdMissing', { cwd: session.cwd ?? t('warn.cwdUnrecorded'), dir: process.cwd() }));
  }
  const workDir = cwd ?? process.cwd();
  const cmd = buildCommand(cfg, session, workDir);
  console.log(`\x1b[2m> ${cmd}  (cwd: ${workDir})\x1b[0m`);

  if (process.platform !== 'win32') {
    const child = spawn(cmd, { cwd: workDir, stdio: 'inherit', shell: true, env: process.env });
    child.on('error', (err) => {
      console.error(t('error.launchFail', { err: err.message }));
      process.exit(1);
    });
    child.on('exit', (code) => process.exit(code ?? 0));
    return;
  }

  const child = spawn(cmd, { cwd: workDir, detached: true, stdio: 'ignore', shell: true, env: process.env });
  child.on('error', (err) => {
    console.error(t('error.launchFail', { err: err.message }));
    process.exit(1);
  });
  child.on('exit', (code) => process.exit(code ?? 0));
}

// 批量打开：每个会话单独起一个进程/窗口，不占用当前终端
export function launchMulti(cfg, list) {
  for (const session of list) {
    const cwd = session.cwd && fs.existsSync(session.cwd) ? session.cwd : process.cwd();
    const cmd = buildCommand(cfg, session, cwd, cfg.multiCommand);
    try {
      spawn(cmd, { cwd, detached: true, stdio: 'ignore', shell: true }).unref();
    } catch (err) {
      console.error(t('error.multiFail', { id: session.id, err: err.message }));
    }
  }
}
