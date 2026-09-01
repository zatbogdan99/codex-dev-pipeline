#!/usr/bin/env node
// dev-pipeline — baseline si diff, fara sa atinga indexul real.
//
// Vechea reteta era `git add -N .` urmat de `git diff`. Doua probleme:
//
//   1. Scria in indexul REAL al utilizatorului. Un index pregatit manual era
//      poluat, fisierele ramaneau `intent-to-add` la o intrerupere, iar
//      `git stash` se comporta altfel dupa.
//   2. Nu exista niciun BASELINE. `git diff` arata "index vs working tree", deci
//      WIP-ul necomis al omului aparea ca si cum l-ar fi scris pipeline-ul.
//
// Aici: pentru fiecare repo construim un arbore pe un index ARUNCABIL
// (GIT_INDEX_FILE), o data la inceputul rularii (baseline) si o data ori de cate
// ori vrem diff-ul (snapshot), apoi comparam cei doi arbori cu `diff-tree`.
// WIP-ul dinainte e in baseline, deci apare doar ca CONTEXT, niciodata ca
// adaugire a pipeline-ului.
//
// Tot ce e fragil (variabile de mediu, pathspec-uri cu ghilimele, coduri de
// iesire) traieste AICI, in Node, nu intr-o reteta de shell din SKILL. Nu exista
// doua motoare de intretinut si nu exista `set -e` care sa omoare pasul critic.
//
// Coduri de iesire: 0 ok · 1 eroare · 6 repo-ul nu e git (esec zgomotos, nu
// degradare tacuta).

import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import { readRun, writeRun, resolveRunId, tmpDir, normPath, isUnder } from './lib/runs.mjs';

function fail(msg, code = 1) {
  console.error('[pipeline-diff] ' + msg);
  process.exit(code);
}
function out(obj) { console.log(JSON.stringify(obj, null, 2)); }

function parseArgs(argv) {
  const positional = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const n = argv[i + 1];
      if (n === undefined || n.startsWith('--')) flags[a.slice(2)] = true;
      else { flags[a.slice(2)] = n; i++; }
    } else positional.push(a);
  }
  return { positional, flags };
}

// ---------------------------------------------------------------- git

function git(cwd, args, extraEnv) {
  return spawnSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd, encoding: 'utf8', windowsHide: true, timeout: 120000,
    maxBuffer: 64 * 1024 * 1024,
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
  });
}

function gitOut(cwd, args, extraEnv) {
  const r = git(cwd, args, extraEnv);
  if (r.status !== 0) {
    throw new Error(`git ${args.join(' ')} (in ${cwd}) a esuat cu ${r.status}: ${String(r.stderr || '').trim()}`);
  }
  return String(r.stdout || '');
}

function isGitRepo(dir) {
  const r = git(dir, ['rev-parse', '--git-dir']);
  return r.status === 0;
}

function hasHead(dir) {
  return git(dir, ['rev-parse', '--verify', '--quiet', 'HEAD']).status === 0;
}

/** Validare REALA a unui oid de arbore. Testul "40 de caractere hex" respingea
 *  repo-urile SHA-256 si accepta un arbore ramas de la `read-tree` cand `add`
 *  chiar esuase. `cat-file -e` intreaba git-ul. */
function treeExists(dir, oid) {
  if (!oid || !/^[0-9a-f]{7,64}$/i.test(oid)) return false;
  return git(dir, ['cat-file', '-e', `${oid}^{tree}`]).status === 0;
}

// ---------------------------------------------------------------- pathspec

/** Fisiere care nu au ce cauta intr-un patch citit de agenti si lipit in PR. */
const SECRET_RE = /(^|\/)(\.env(\..*)?|.*\.pem|id_rsa.*|id_ed25519.*|.*\.p12|.*\.pfx|.*\.keystore|.*credentials.*|.*\.der)$/i;

const SECRET_PATHSPECS = [
  '**/.env', '**/.env.*', '.env', '.env.*',
  '**/*.pem', '**/id_rsa*', '**/id_ed25519*', '**/*.p12', '**/*.pfx',
  '**/*.keystore', '**/*credentials*', '**/*.der',
];

/** Excluderile, per repo.
 *
 *  `,top` face pathspec-ul relativ la RADACINA repo-ului, nu la cwd — fara el,
 *  o excludere data dintr-un subdirector prinde doar acel subdirector (exact
 *  bug-ul `:(exclude,top).copilot-pipeline` semnalat in raportul Copilot).
 *  Iar calea lui `.dev-pipeline` se CALCULEAZA fata de radacina git, nu se
 *  presupune ca e chiar acolo: cu multi-repo, ea sta la radacina proiectului,
 *  care poate fi deasupra sau langa repo. */
function buildExcludes(repoDir, run) {
  const specs = [];
  let top;
  try { top = normPath(gitOut(repoDir, ['rev-parse', '--show-toplevel']).trim()); }
  catch { top = normPath(repoDir); }

  const dp = normPath(join(run.root, '.dev-pipeline'));
  if (isUnder(dp, top)) {
    const rel = relative(top, dp).replace(/\\/g, '/');
    specs.push(`:(exclude,top)${rel}`, `:(exclude,top)${rel}/**`);
  }

  // Artefacte de build MASURATE la preflight, nu ghicite.
  for (const p of run.buildChurn || []) {
    specs.push(`:(exclude,top)${p}`);
  }
  for (const p of SECRET_PATHSPECS) {
    specs.push(`:(exclude,top,icase)${p}`);
  }
  return specs;
}

/** Ce fisiere sensibile chiar s-au miscat — ca sa NU tacem despre omisiune. */
function touchedSecrets(repoDir) {
  const r = git(repoDir, ['status', '--porcelain', '--untracked-files=all']);
  if (r.status !== 0) return [];
  return String(r.stdout || '')
    .split(/\r?\n/)
    .map(l => l.slice(3).trim())
    .filter(Boolean)
    .map(p => (p.includes(' -> ') ? p.split(' -> ').pop() : p))
    .filter(p => SECRET_RE.test(p));
}

// ---------------------------------------------------------------- arbori

/** Construieste un arbore din HEAD + working tree, pe un index ARUNCABIL.
 *  Indexul repo-ului nu e atins niciodata. */
function buildTree(repoDir, run, label) {
  const tmp = tmpDir(run);
  mkdirSync(tmp, { recursive: true });
  const idx = join(tmp, `.gitindex-${label}`);
  try { if (existsSync(idx)) rmSync(idx, { force: true }); } catch { /* ignora */ }

  const env = { GIT_INDEX_FILE: idx };

  if (hasHead(repoDir)) gitOut(repoDir, ['read-tree', 'HEAD'], env);
  else gitOut(repoDir, ['read-tree', '--empty'], env);

  const excludes = buildExcludes(repoDir, run);
  // `-A` prinde si stergerile; `.gitignore` e respectat de git, nu de noi.
  const add = git(repoDir, ['add', '-A', '--', '.', ...excludes], env);
  if (add.status !== 0) {
    throw new Error(`git add pe indexul aruncabil a esuat: ${String(add.stderr || '').trim()}`);
  }

  const oid = gitOut(repoDir, ['write-tree'], env).trim();
  if (!treeExists(repoDir, oid)) {
    throw new Error(`write-tree a intors un oid pe care git nu-l recunoaste ca arbore: "${oid}"`);
  }
  try { rmSync(idx, { force: true }); } catch { /* ignora */ }
  return oid;
}

function repoList(run, only) {
  const repos = run.repos || [];
  if (!only) return repos;
  const names = String(only).split(',').map(s => s.trim()).filter(Boolean);
  const picked = repos.filter(r => names.includes(r.name));
  if (picked.length !== names.length) {
    const missing = names.filter(n => !repos.some(r => r.name === n));
    fail(`repo necunoscut: ${missing.join(', ')} (definite: ${repos.map(r => r.name).join(', ')})`, 1);
  }
  return picked;
}

function mustRun(flags) {
  const r = resolveRunId(flags.run, flags.cwd || process.cwd());
  if (r.error) fail(r.error, 1);
  const s = readRun(r.runId);
  if (!s) fail(`rularea ${r.runId} nu exista in registru`, 1);
  for (const repo of s.repos || []) {
    if (!existsSync(repo.path)) fail(`repo inexistent: ${repo.name} -> ${repo.path}`, 1);
    if (!isGitRepo(repo.path)) {
      // Esec ZGOMOTOS. Vechea varianta ar fi degradat tacut si i-ar fi cerut
      // reviewer-ului sa se bazeze pe lista de fisiere raportata de writer —
      // exact anti-pattern-ul interzis in alta parte.
      fail(`repo-ul "${repo.name}" (${repo.path}) NU e un repo git. Pipeline-ul are nevoie de git pentru ` +
           `baseline si diff. Cere utilizatorului sa initializeze repo-ul sau sa corecteze .dev-pipeline/project.md.`, 6);
    }
  }
  return s;
}

// ---------------------------------------------------------------- comenzi

const commands = {};

commands.baseline = (pos, flags) => {
  const run = mustRun(flags);
  const repos = repoList(run, flags.repo);
  run.baselines = run.baselines || {};
  const result = [];
  for (const repo of repos) {
    let oid;
    try { oid = buildTree(repo.path, run, `base-${repo.name}`); }
    catch (e) { fail(`baseline pentru ${repo.name}: ${e.message}`, 1); }
    run.baselines[repo.name] = oid;
    const head = hasHead(repo.path) ? gitOut(repo.path, ['rev-parse', 'HEAD']).trim() : null;
    result.push({ repo: repo.name, baseline: oid, head });
  }
  run.baselineAt = new Date().toISOString();
  writeRun(run);
  out({
    ok: true, runId: run.runId, repos: result,
    note: 'Baseline capturat pe un index aruncabil. Indexul real nu a fost atins. ' +
          'Orice WIP necomis existent acum va aparea doar ca CONTEXT in diff-urile urmatoare, niciodata ca adaugire.',
  });
};

commands.snapshot = (pos, flags) => {
  const run = mustRun(flags);
  const repos = repoList(run, flags.repo);
  if (!run.baselines) fail('nu exista baseline pentru aceasta rulare — ruleaza intai `pipeline-diff.mjs baseline`', 1);

  const dest = flags.out || join(tmpDir(run), 'diff.patch');
  const chunks = [];
  const meta = [];
  const multi = repos.length > 1;

  for (const repo of repos) {
    const base = run.baselines[repo.name];
    if (!base) fail(`repo-ul ${repo.name} nu are baseline`, 1);
    if (!treeExists(repo.path, base)) {
      fail(`baseline-ul repo-ului ${repo.name} (${base}) nu mai exista in obiectele git — ` +
           `probabil a rulat un gc. Reia rularea de la capat.`, 1);
    }

    let cur;
    try { cur = buildTree(repo.path, run, `cur-${repo.name}`); }
    catch (e) { fail(`snapshot pentru ${repo.name}: ${e.message}`, 1); }

    const excludes = buildExcludes(repo.path, run);
    const r = git(repo.path, ['diff-tree', '-p', '--find-renames', '--no-color', base, cur, '--', '.', ...excludes]);
    // `diff-tree` intoarce 0 si cand nu sunt diferente; un status != 0 e o eroare reala.
    if (r.status !== 0) {
      fail(`diff-tree pentru ${repo.name} a esuat: ${String(r.stderr || '').trim()}`, 1);
    }
    const body = String(r.stdout || '');
    const secrets = touchedSecrets(repo.path);

    const head = [
      `# ---------------------------------------------------------------------`,
      `# repo: ${repo.name}  (${repo.path})`,
      `# baseline: ${base}`,
      `# curent:   ${cur}`,
      `# excluse: .dev-pipeline/**${(run.buildChurn || []).length ? ', ' + run.buildChurn.join(', ') : ''}` +
        `${' (plus tot ce e in .gitignore)'}`,
    ];
    if (secrets.length) {
      head.push(`# OMIS INTENTIONAT (potential secrete, modificate dar neincluse in patch): ${secrets.join(', ')}`);
    }
    head.push(`# ---------------------------------------------------------------------`, ``);

    chunks.push((multi ? head.join('\n') : head.join('\n')) + body);
    meta.push({ repo: repo.name, baseline: base, current: cur, changed: body.trim().length > 0, omittedSecrets: secrets });
  }

  const header = [
    `# dev-pipeline diff — run ${run.runId}${run.taskId ? ` · task ${run.taskId}` : ''}`,
    `# Comparatie: starea de la INCEPUTUL rularii -> starea curenta.`,
    `# Modificarile necomise care existau deja la pornire sunt in baseline, deci`,
    `# NU apar aici ca adaugiri ale pipeline-ului.`,
    ``,
  ].join('\n');

  const doc = header + chunks.join('\n');
  writeFileSync(dest, doc, 'utf8');

  // Un patch enorm mananca tot contextul agentului care il citeste. Nu-l taiem
  // — un diff trunchiat ar face reviewul o minciuna — dar il SEMNALAM, ca
  // orchestratorul sa spuna agentului de unde sa inceapa.
  const lineCount = doc.split('\n').length;
  const big = lineCount > Number(flags['warn-lines'] || 4000);
  const perRepo = meta.map(m => ({ repo: m.repo, changed: m.changed }));

  out({
    ok: true, out: normPath(dest), repos: meta,
    anyChange: meta.some(m => m.changed),
    lines: lineCount,
    oversized: big,
    ...(big ? {
      note: `Patch-ul are ${lineCount} linii si va ocupa mult din contextul agentului. NU il trunchia — ` +
            `un diff trunchiat face reviewul o minciuna. In schimb, spune-i agentului in prompt sa citeasca ` +
            `intai antetele de fisier si zonele legate de criterii, si sa deschida fisierele intregi doar la nevoie. ` +
            `La multi-repo, ia in calcul cate un subagent per repo: ` +
            perRepo.filter(p => p.changed).map(p => p.repo).join(', ') + '.',
    } : {}),
  });
};

/** Masuram ce misca build-ul, nu ghicim. Rulezi `churn --phase before`, apoi
 *  build-ul, apoi `churn --phase after`: ce s-a schimbat intre cei doi arbori
 *  putea fi schimbat DOAR de build, deci sunt artefacte si se exclud din diff
 *  pe tot restul rularii. Masuratoare, nu judecata. */
commands.churn = (pos, flags) => {
  const run = mustRun(flags);
  const phase = flags.phase || pos[0];
  const repos = repoList(run, flags.repo);

  if (phase === 'before') {
    run.churnProbe = {};
    for (const repo of repos) {
      try { run.churnProbe[repo.name] = buildTree(repo.path, run, `churn-${repo.name}`); }
      catch (e) { fail(`churn/before pentru ${repo.name}: ${e.message}`, 1); }
    }
    writeRun(run);
    return out({ ok: true, phase: 'before', probe: run.churnProbe,
      note: 'Ruleaza acum build-ul, apoi `churn --phase after`.' });
  }

  if (phase === 'after') {
    if (!run.churnProbe) fail('nu exista o sonda `churn --phase before`', 1);
    const churn = new Set(run.buildChurn || []);
    const found = {};
    for (const repo of repos) {
      const before = run.churnProbe[repo.name];
      if (!before) continue;
      let after;
      try { after = buildTree(repo.path, run, `churn2-${repo.name}`); }
      catch (e) { fail(`churn/after pentru ${repo.name}: ${e.message}`, 1); }
      const r = git(repo.path, ['diff-tree', '-r', '--name-only', '--no-color', before, after]);
      const files = String(r.stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      found[repo.name] = files;
      for (const f of files) {
        // Generalizam la directorul CEL MAI ADANC, nu la cel de top.
        //
        // Varianta veche lua `parts[0]`, deci un artefact de codegen precum
        // `src/generated/api.ts` excludea tot `src/**` din diff pe restul rularii.
        // Codegen-ul in `src/` e frecvent (protobuf, GraphQL, manifeste), iar
        // efectul era catastrofal si tacut: reviewer-ul, security si verifier-ul
        // primeau un diff aproape gol si dadeau "curat" pe nevazute.
        const i = f.lastIndexOf('/');
        churn.add(i === -1 ? f : `${f.slice(0, i)}/**`);
      }
    }
    run.buildChurn = [...churn];
    delete run.churnProbe;
    writeRun(run);
    return out({ ok: true, phase: 'after', movedByBuild: found, buildChurn: run.buildChurn,
      note: run.buildChurn.length
        ? 'Aceste cai se misca la build, deci sunt artefacte urmarite in git. Excluse din diff pe tot restul rularii.'
        : 'Build-ul nu a miscat niciun fisier urmarit de git. Nimic de exclus.' });
  }

  fail('--phase trebuie sa fie before | after', 1);
};

commands.status = (pos, flags) => {
  const run = mustRun(flags);
  const rows = [];
  for (const repo of run.repos || []) {
    const r = git(repo.path, ['status', '--porcelain', '--untracked-files=all']);
    const lines = String(r.stdout || '').split(/\r?\n/).filter(Boolean);
    const dp = normPath(join(run.root, '.dev-pipeline'));
    const foreign = lines.filter(l => {
      const p = l.slice(3).trim();
      return !isUnder(join(repo.path, p), dp);
    });
    let branch = null, detached = false;
    const b = git(repo.path, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (b.status === 0) { branch = String(b.stdout).trim(); detached = branch === 'HEAD'; }
    const sub = git(repo.path, ['submodule', 'status']);
    const dirtySubs = String(sub.stdout || '').split(/\r?\n/).filter(l => /^[+U]/.test(l)).map(l => l.trim());
    rows.push({ repo: repo.name, branch, detached, dirty: foreign.length > 0, entries: foreign, dirtySubmodules: dirtySubs });
  }
  const problems = rows.filter(r => r.dirty || r.detached || r.dirtySubmodules.length);
  out({
    ok: true, repos: rows, clean: problems.length === 0,
    note: problems.length
      ? 'Exista modificari straine, HEAD detasat sau submodule murdare. NU face checkout peste ele: la Done, ' +
        '`git add -A` le-ar baga in commit si ar ajunge in PR schimbari fara legatura cu taskul. Intreaba utilizatorul.'
      : 'Working tree curat in toate repo-urile.',
  });
};

// ---------------------------------------------------------------- dispatch

const argv = process.argv.slice(2);
const cmd = argv[0];
if (!cmd || cmd === '--help' || cmd === '-h') {
  console.log(`pipeline-diff — baseline si diff fara sa atinga indexul real

  baseline  --run <id> [--repo nume]                 captureaza arborele de start
  snapshot  --run <id> [--repo nume] [--out cale]    diff baseline -> acum
  churn     --phase before|after --run <id>          masoara ce misca build-ul
  status    --run <id>                               working tree, detached HEAD, submodule
`);
  process.exit(0);
}
const fn = commands[cmd];
if (!fn) fail(`subcomanda necunoscuta: ${cmd}`, 1);
const { positional, flags } = parseArgs(argv.slice(1));
try {
  fn(positional, flags);
} catch (e) {
  fail(e && e.stack ? e.stack : String(e), 1);
}
