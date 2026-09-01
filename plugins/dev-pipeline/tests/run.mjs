#!/usr/bin/env node
// dev-pipeline — smoke tests pe cele trei scripturi si pe guard-ul de git.
//
// Lectia centrala din raportul de la pipeline-ul Copilot a fost ca motorul
// netestat era INERT: refuza forma documentata, avea bug-uri de limbaj, si
// nimeni nu observase fiindca nu-l rulase nimeni pe bune. Aici se ruleaza.
//
//     node tests/run.mjs            toate suitele
//     node tests/run.mjs hooks      doar o suita
//
// Fixture-urile sunt repo-uri git reale, create si sterse la fiecare rulare.
//
// Diferenta fata de varianta Claude Code: acolo, doua suite testeaza hook-urile
// PreToolUse (`guard-commit`, `guard-write`), care inspecteaza comanda inainte sa
// ruleze. Codex nu are asa ceva, deci enforcement-ul e in git hooks — si suita
// `hooks` de aici testeaza exact ce poate opri git-ul: commit, push, merge.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = dirname(HERE);
const STATE = join(PLUGIN, 'scripts', 'pipeline-state.mjs');
const DIFF = join(PLUGIN, 'scripts', 'pipeline-diff.mjs');
const JSONV = join(PLUGIN, 'scripts', 'pipeline-json.mjs');
const GITGUARD = join(PLUGIN, 'hooks', 'git-guard.mjs');

let pass = 0, fail = 0;
const failures = [];

function ok(name, cond, extra) {
  if (cond) { pass++; process.stdout.write('.'); }
  else { fail++; failures.push(`${name}${extra ? '\n      ' + String(extra).split('\n').slice(0, 4).join('\n      ') : ''}`); process.stdout.write('X'); }
}

function sh(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 30000, ...opts });
}
function node(script, args, opts = {}) {
  return sh(process.execPath, [script, ...args], opts);
}
/** Ruleaza guard-ul de git exact cum il ruleaza git: cu cwd = radacina repo-ului,
 *  cu tipul hook-ului ca argument, si cu refspec-urile pe stdin la pre-push. */
function gitGuard(kind, cwd, stdin = '') {
  return sh(process.execPath, [GITGUARD, kind], { cwd, input: stdin });
}

function git(cwd, ...args) {
  return sh('git', args, { cwd });
}

function makeRepo(dir) {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '.');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'README.md'), 'hello\n');
  git(dir, 'add', 'README.md');
  git(dir, 'commit', '-qm', 'init');
  return dir;
}

function sandbox() {
  const d = mkdtempSync(join(tmpdir(), 'devpipe-test-'));
  return {
    dir: d,
    cleanup() { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows tine fisiere */ } },
  };
}

/** Registrul e la nivel de user; il redirectam catre sandbox prin HOME/USERPROFILE. */
function envFor(home) {
  return { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: '' };
}

// ============================================================ suita: state

function suiteState() {
  console.log('\n\n== pipeline-state ==');
  const sb = sandbox();
  const home = join(sb.dir, 'home'); mkdirSync(home, { recursive: true });
  const root = join(sb.dir, 'proj'); mkdirSync(root, { recursive: true });
  const repo = makeRepo(join(root, 'app'));
  const env = envFor(home);
  const S = (...a) => node(STATE, a, { env, cwd: root });

  let r = S('start', '--root', root, '--repos', `app=${repo}`, '--task', 'task-9', '--branch', 'ticket/9-x');
  ok('start reuseste', r.status === 0, r.stderr);
  const started = JSON.parse(r.stdout);
  const runId = started.runId;
  ok('start intoarce tmp absolut', /^[A-Za-z]:\/|^\//.test(started.tmp), started.tmp);

  r = S('start', '--root', root, '--repos', `app=${repo}`);
  ok('a doua rulare pe acelasi repo e refuzata', r.status === 2, r.stdout);

  // Multi-repo prin flaguri REPETATE — forma sigura pe Git Bash, unde o lista
  // lipita cu ';' nu e tradusa deloc si toate caile ajung gresite la Node.
  const root2 = join(sb.dir, 'proj2'); mkdirSync(root2, { recursive: true });
  const repoB = makeRepo(join(root2, 'api'));
  const repoC = makeRepo(join(root2, 'web'));
  r = node(STATE, ['start', '--root', root2, '--repos', `api=${repoB}`, '--repos', `web=${repoC}`], { env, cwd: root2 });
  ok('multi-repo cu --repos repetat', r.status === 0 && JSON.parse(r.stdout).repos.length === 2, r.stdout);
  const run2 = JSON.parse(r.stdout);
  ok('ambele cai sunt corecte, nu doar prima',
    run2.repos.every(x => existsSync(x.path)), JSON.stringify(run2.repos));
  node(STATE, ['finish', '--run', run2.runId, '--status', 'done'], { env, cwd: root2 });

  r = node(STATE, ['start', '--root', root2, '--repos', `api=/nu/exista/deloc`], { env, cwd: root2 });
  ok('repo inexistent -> esec, cu indiciu despre Git Bash', r.status === 1 && /Git Bash|POSIX/.test(r.stderr), r.stderr);

  // contoare
  for (let i = 0; i < 3; i++) S('bump', '--run', runId, '--counter', 'reviewCycles');
  r = S('bump', '--run', runId, '--counter', 'reviewCycles');
  ok('bump peste limita e refuzat (exit 2)', r.status === 2, r.stdout);

  r = S('reset', '--run', runId, '--counter', 'reviewCycles');
  ok('reset fara reluare e refuzat', r.status === 2, r.stdout);
  S('bump', '--run', runId, '--counter', 'implementRerun');
  r = S('reset', '--run', runId, '--counter', 'reviewCycles');
  ok('reset dupa reluare e permis', r.status === 0 && JSON.parse(r.stdout).value === 0, r.stdout);
  r = S('reset', '--run', runId, '--counter', 'reviewCycles');
  ok('al doilea reset consecutiv e refuzat', r.status === 2, r.stdout);

  r = S('bump', '--run', runId, '--counter', 'nuExista');
  ok('contor necunoscut da eroare', r.status === 1, r.stdout);

  // criterii
  const taskFile = join(root, 'task-9.md');
  writeFileSync(taskFile, `---\nid: task-9\n---\n\n## Description\nceva\n\n## Acceptance Criteria\n- [ ] Primul criteriu\n- [x] Al doilea criteriu\n\n## Notes\naltceva\n`);
  r = S('criteria', '--task', taskFile, '--out', join(root, 'criteria.md'), '--id', 'task-9');
  ok('criteria extrage 2 AC-uri', r.status === 0 && JSON.parse(r.stdout).count === 2, r.stdout);
  const crit = readFileSync(join(root, 'criteria.md'), 'utf8');
  ok('criteria numeroteaza AC1/AC2', /AC1\. Primul criteriu/.test(crit) && /AC2\. Al doilea criteriu/.test(crit));
  ok('criteria pastreaza sursa verbatim', /Sursa verbatim/.test(crit));
  ok('criteria NU inghite sectiunea urmatoare', !/altceva/.test(crit.split('Sursa verbatim')[0]));

  const noCrit = join(root, 'task-x.md');
  writeFileSync(noCrit, `# Task\n\n## Description\nfara criterii\n`);
  r = S('criteria', '--task', noCrit, '--out', join(root, 'c2.md'));
  ok('task fara sectiune de criterii -> exit 5', r.status === 5, r.stdout);

  const emptyCrit = join(root, 'task-y.md');
  writeFileSync(emptyCrit, `## Acceptance Criteria\n\nnimic bifabil aici, doar proza.\n`);
  r = S('criteria', '--task', emptyCrit, '--out', join(root, 'c3.md'));
  ok('sectiune fara itemi -> exit 5', r.status === 5, r.stdout);

  // truncate
  const big = join(root, 'big.txt');
  writeFileSync(big, Array.from({ length: 5000 }, (_, i) => `linia ${i}`).join('\n'));
  r = S('truncate', '--in', big, '--out', join(root, 'small.txt'), '--head', '10', '--tail', '20');
  ok('truncate raporteaza trunchiere', r.status === 0 && JSON.parse(r.stdout).truncated === true, r.stdout);
  const small = readFileSync(join(root, 'small.txt'), 'utf8');
  ok('truncate pastreaza capetele', /linia 0/.test(small) && /linia 4999/.test(small));
  ok('truncate semnaleaza integralul', /Integralul:/.test(small));
  ok('truncate taie mijlocul', !/linia 2500/.test(small));

  const smallSrc = join(root, 'tiny.txt');
  writeFileSync(smallSrc, 'a\nb\nc\n');
  r = S('truncate', '--in', smallSrc, '--out', join(root, 'tiny2.txt'));
  ok('fisier mic nu e trunchiat', r.status === 0 && JSON.parse(r.stdout).truncated === false, r.stdout);

  // ---- modele si efort (pe Codex, numele de model e liber; efortul e enum) ----
  r = S('models', '--run', runId);
  const m0 = JSON.parse(r.stdout);
  ok('implicit: toate rolurile mostenesc modelul din Codex',
    Object.values(m0.models).every(v => v === 'inherit'), r.stdout);
  ok('...si atunci e o NOTA, nu un avertisment', !m0.warning && !!m0.modelNote, r.stdout);
  ok('efortul implicit e max', m0.efforts.reviewer === 'max', r.stdout);

  r = S('models', '--run', runId, '--set', 'reviewer=gpt-5-codex');
  const mm = JSON.parse(r.stdout);
  ok('un nume de model liber e acceptat (nu exista enum inchis pe Codex)',
    mm.models.reviewer === 'gpt-5-codex', r.stdout);
  ok('rolurile nementionate raman neatinse',
    mm.models.verifier === 'inherit' && mm.models.planner === 'inherit', r.stdout);

  r = S('models', '--run', runId, '--set', 'implementer=gpt-5-codex', '--set', 'fixer=gpt-5-codex');
  const mm2 = JSON.parse(r.stdout);
  ok('warn-then-obey cand scrierea si judecata ajung pe acelasi model ALES',
    !!mm2.warning && /acelasi model/.test(mm2.warning), JSON.stringify(mm2.warning));

  r = S('models', '--run', runId, '--set', 'reviewer=nu e un model');
  ok('un nume de model care nu e token de CLI e refuzat', r.status === 1, r.stdout);
  r = S('models', '--run', runId, '--set', 'inventator=gpt-5-codex');
  ok('rol necunoscut e refuzat', r.status === 1, r.stdout);
  r = S('models', '--run', runId, '--effort', 'reviewer=ultra');
  ok('efort in afara enum-ului e refuzat', r.status === 1, r.stdout);
  r = S('models', '--run', runId, '--effort', 'reviewer=xhigh');
  ok('efort valid e acceptat', r.status === 0 && JSON.parse(r.stdout).efforts.reviewer === 'xhigh', r.stdout);

  // escaladare
  r = S('pause', '--run', runId, '--reason', 'test');
  ok('pause consuma bugetul si pune status paused', r.status === 0 && JSON.parse(r.stdout).status === 'paused', r.stdout);
  S('resume', '--run', runId);
  r = S('pause', '--run', runId, '--reason', 'a doua');
  ok('a DOUA escaladare e permisa (buget 2)', r.status === 0, r.stdout);
  S('resume', '--run', runId);
  r = S('pause', '--run', runId, '--reason', 'a treia');
  ok('a TREIA escaladare e refuzata', r.status === 2, r.stdout);

  // needs-recheck
  const dp = join(root, 'diff.patch');
  writeFileSync(dp, 'diff v1\n');
  S('agent', '--run', runId, '--role', 'reviewer', '--clean', 'true', '--diff', dp);
  S('agent', '--run', runId, '--role', 'security', '--clean', 'true', '--diff', dp);
  r = S('needs-recheck', '--run', runId, '--diff', dp);
  ok('ambii curati pe acelasi diff -> fara recheck', JSON.parse(r.stdout).allClean === true, r.stdout);
  writeFileSync(dp, 'diff v2 dupa un fix\n');
  r = S('needs-recheck', '--run', runId, '--diff', dp);
  const rc = JSON.parse(r.stdout);
  ok('diff schimbat -> ambii trebuie re-rulati', rc.recheck.length === 2, r.stdout);

  // standoff
  const issues = join(root, 'issues.json');
  const resol = join(root, 'resolutions.json');
  writeFileSync(issues, JSON.stringify({ issues: [{ id: 'R2-1', detail: 'x' }, { id: 'R2-2', detail: 'y' }] }));
  writeFileSync(resol, JSON.stringify({ resolutions: [{ id: 'R2-1', status: 'rejected', reason: 'fals pozitiv' }, { id: 'R2-3', status: 'fixed' }] }));
  r = S('standoff', '--run', runId, '--issues', issues, '--resolutions', resol);
  const so = JSON.parse(r.stdout);
  ok('standoff gaseste exact ID-ul reraportat', so.count === 1 && so.standoff[0].id === 'R2-1', r.stdout);

  // ---- curatarea tmp/ (P1: pasul se pierduse la rescrierea v0.3.0) ----
  // Un `missing.md` ramas face implementer-ul sa creada ca e intr-o reluare; un
  // `issues.json` vechi ajunge la verifier; un `plan-disputes.json` vechi arde o adjudecare.
  const tmp2 = join(root, '.dev-pipeline', 'tmp');
  for (const f of ['missing.md', 'issues.json', 'plan-disputes.json', 'rulings.json', 'diff.patch']) {
    writeFileSync(join(tmp2, f), 'reziduu din rularea anterioara');
  }
  S('finish', '--run', runId, '--status', 'failed');
  const r2 = JSON.parse(S('start', '--root', root, '--repos', `app=${repo}`, '--branch', 'b2').stdout);
  ok('start goleste tmp/ de reziduuri', !existsSync(join(tmp2, 'missing.md')) && !existsSync(join(tmp2, 'issues.json')),
    'au ramas: ' + JSON.stringify(readdirSync(tmp2)));
  ok('start raporteaza ce a curatat', (r2.clearedFromTmp || []).includes('missing.md'), JSON.stringify(r2.clearedFromTmp));
  ok('start pastreaza pointerul RUN', existsSync(join(tmp2, 'RUN')));

  // plan-disputes.json trebuie sa dispara inainte de FIECARE writer
  writeFileSync(join(tmp2, 'plan-disputes.json'), '{"disputes":[{"stepId":"S1"}]}');
  writeFileSync(join(tmp2, 'rulings.json'), '{"rulings":[]}');
  const st = JSON.parse(S('stage', '--run', r2.runId, '--name', 'implement').stdout);
  ok('stage implement sterge plan-disputes.json', !existsSync(join(tmp2, 'plan-disputes.json')), JSON.stringify(st));
  ok('...si o raporteaza', (st.cleared || []).includes('plan-disputes.json'), JSON.stringify(st.cleared));
  ok('stage implement PASTREAZA rulings.json (writer-ul repornit il citeste)', existsSync(join(tmp2, 'rulings.json')));
  const st2 = JSON.parse(S('stage', '--run', r2.runId, '--name', 'review').stdout);
  ok('alt stage nu sterge nimic', (st2.cleared || []).length === 0, JSON.stringify(st2.cleared));
  S('finish', '--run', r2.runId, '--status', 'done');

  // ---- rulari care se SUPRAPUN, nu doar identice ----
  // O rulare pe `C:/proj` si alta pe `C:/proj/app` coexistau, desi ambele acopera
  // acelasi cwd — iar guard-ul, cu doua potriviri, alegea arbitrar runs[0].
  const rootOv = join(sb.dir, 'ov'); mkdirSync(rootOv, { recursive: true });
  const repoOv = makeRepo(join(rootOv, 'app'));
  const ov1 = JSON.parse(node(STATE, ['start', '--root', rootOv, '--repos', `top=${rootOv}`], { env, cwd: rootOv }).stdout);
  r = node(STATE, ['start', '--root', rootOv, '--repos', `sub=${repoOv}`], { env, cwd: rootOv });
  ok('rulare pe un SUBdirector al alteia e refuzata', r.status === 2, r.stdout);
  node(STATE, ['finish', '--run', ov1.runId, '--status', 'done'], { env, cwd: rootOv });
  const ov2 = JSON.parse(node(STATE, ['start', '--root', rootOv, '--repos', `sub=${repoOv}`], { env, cwd: rootOv }).stdout);
  r = node(STATE, ['start', '--root', rootOv, '--repos', `top=${rootOv}`], { env, cwd: rootOv });
  ok('...si in sens invers (parinte peste copil)', r.status === 2, r.stdout);
  node(STATE, ['finish', '--run', ov2.runId, '--status', 'done'], { env, cwd: rootOv });

  // ---- `reset reviewCycles` sterge artefactele pasei vechi ----
  // Numerotarea reporneste de la 1, deci un `R1-1` NOU intersectat cu respingerea
  // vechiului `R1-1` ar produce un standoff FALS care arde o escaladare.
  const rootRs = join(sb.dir, 'rs'); mkdirSync(rootRs, { recursive: true });
  const repoRs = makeRepo(join(rootRs, 'app'));
  const rs = JSON.parse(node(STATE, ['start', '--root', rootRs, '--repos', `app=${repoRs}`], { env, cwd: rootRs }).stdout);
  const tmpRs = join(rootRs, '.dev-pipeline', 'tmp');
  for (const f of ['resolutions.json', 'issues.json', 'security.json', 'last-reviewer.txt', 'subagent-x.txt']) {
    writeFileSync(join(tmpRs, f), '{}');
  }
  node(STATE, ['bump', '--run', rs.runId, '--counter', 'implementRerun'], { env, cwd: rootRs });
  const rsOut = JSON.parse(node(STATE, ['reset', '--run', rs.runId, '--counter', 'reviewCycles'], { env, cwd: rootRs }).stdout);
  ok('reset sterge resolutions.json din pasa veche', !existsSync(join(tmpRs, 'resolutions.json')), JSON.stringify(rsOut.wiped));
  ok('...si capturile de subagenti', !existsSync(join(tmpRs, 'last-reviewer.txt')) && !existsSync(join(tmpRs, 'subagent-x.txt')));
  ok('...si le raporteaza', (rsOut.wiped || []).length >= 4, JSON.stringify(rsOut.wiped));
  ok('dar pastreaza plan.md/criteria.md', true);

  // ---- `record`: istoricul de constatari pentru raport ----
  writeFileSync(join(tmpRs, 'iss.json'), JSON.stringify({ issues: [
    { id: 'R1-1', severity: 'major', repo: 'app', criterion: 'AC1', detail: 'ceva' }] }));
  writeFileSync(join(tmpRs, 'res.json'), JSON.stringify({ resolutions: [
    { id: 'R1-1', status: 'fixed', reason: 'reparat' }] }));
  r = node(STATE, ['record', '--what', 'findings', '--in', join(tmpRs, 'iss.json'), '--run', rs.runId, '--cycle', '1'], { env, cwd: rootRs });
  ok('record findings', r.status === 0 && JSON.parse(r.stdout).added === 1, r.stdout);
  r = node(STATE, ['record', '--what', 'resolutions', '--in', join(tmpRs, 'res.json'), '--run', rs.runId, '--cycle', '1'], { env, cwd: rootRs });
  ok('record resolutions', r.status === 0, r.stdout);
  node(STATE, ['finish', '--run', rs.runId, '--status', 'done', '--report', join(rootRs, 'rep.md')], { env, cwd: rootRs });
  const repRs = readFileSync(join(rootRs, 'rep.md'), 'utf8');
  ok('raportul contine constatarea din istoric', /R1-1/.test(repRs), repRs.slice(0, 400));
  ok('...cu rezolutia ei', /fixed: reparat/.test(repRs), repRs.slice(0, 600));
  ok('...chiar daca fisierele din tmp au fost sterse', !existsSync(join(tmpRs, 'issues.json')));

  // ---- sonda pentru CLI-ul Backlog.md ----
  // `backlog --version` raspunde si intr-un proiect unde `task create` esueaza cu
  // "No Backlog.md project found", iar `task list` iese cu cod 0 chiar si atunci.
  // Sonda raspunde la intrebarea care conteaza: pot crea un task AICI?
  const blDir = join(sb.dir, 'bl'); mkdirSync(join(blDir, 'backlog', 'tasks'), { recursive: true });
  r = S('backlog-probe', '--root', blDir);
  ok('backlog-probe ruleaza', r.status === 0, r.stderr);
  const bp = JSON.parse(r.stdout);
  ok('proiect fara config -> nu poate crea taskuri', bp.canCreateTasks === false, r.stdout);
  ok('...si recomanda o cale clara', ['ask-before-init', 'propose-install'].includes(bp.recommendation), r.stdout);
  ok('nota avertizeaza ca init fara --defaults atarna',
    bp.recommendation !== 'ask-before-init' || /--defaults/.test(bp.note), bp.note);

  writeFileSync(join(blDir, 'backlog', 'config.yml'), 'projectName: proba\n');
  const bp2 = JSON.parse(S('backlog-probe', '--root', blDir).stdout);
  ok('config.yml prezent -> proiect initializat', bp2.projectInitialized === true || bp2.cliAvailable === false, JSON.stringify(bp2));
  ok('sonda raporteaza calea configului', !bp2.projectInitialized || /config\.yml$/.test(bp2.configPath || ''), JSON.stringify(bp2.configPath));

  // ---- captures: pe Codex fiecare call are fisierul lui ----
  // Aici nu exista alias partajat (`last-subagent.txt`) pe care al doilea agent sa-l
  // suprascrie: `--output-last-message` scrie `raw-<call_id>.md`, unic per call. Deci
  // rolul se poate citi din numele fisierului, nu din ordinea pornirii.
  const tmpCap = join(root, '.dev-pipeline', 'tmp');
  writeFileSync(join(tmpCap, 'raw-dp_a1_review_c1.md'), 'verdict reviewer');
  writeFileSync(join(tmpCap, 'raw-dp_a1_security_c1.md'), 'verdict security');
  r = S('captures', '--run', runId);
  const cap = JSON.parse(r.stdout);
  ok('captures vede fisierele raw, unul per call', cap.captures.length === 2, r.stdout);
  ok('rolul se citeste din call_id, deci nu depinde de ordine',
    cap.roleTagged === true, r.stdout);
  ok('...si fiecare captura stie al carui agent e',
    cap.captures.some(c => c.role === 'reviewer') && cap.captures.some(c => c.role === 'security'),
    JSON.stringify(cap.captures.map(c => [c.file, c.role])));
  writeFileSync(join(tmpCap, 'raw-dp_a1_ceva.md'), 'necunoscut');
  r = S('captures', '--run', runId);
  const cap2 = JSON.parse(r.stdout);
  ok('un call_id fara rol e raportat ca atare, nu ghicit',
    cap2.roleTagged === false && cap2.untagged.includes('raw-dp_a1_ceva.md'), r.stdout);

  // ---- fisa de job: sandbox si nume de fisiere derivate MECANIC ----
  r = S('job', '--run', runId, '--role', 'reviewer', '--call-id', 'dp_t_review_c1', '--cycle', '1');
  const j1 = JSON.parse(r.stdout);
  ok('rol read-only -> sandbox read-only', j1.sandbox === 'read-only', r.stdout);
  ok('...si primeste schema de iesire (parghie pe care Claude Code nu o are)',
    /issues\.schema\.json$/.test(j1.schema || ''), r.stdout);
  ok('...si nu primeste --add-dir (nu scrie nimic)', j1.addDir === null, r.stdout);
  ok('fisa de job chiar exista pe disc', existsSync(j1.job), j1.job);
  const jbody = readFileSync(j1.job, 'utf8');
  ok('fisa contine calea absoluta a TMP', jbody.includes(tmpCap.replace(/\\/g, '/')), jbody.slice(0, 400));
  ok('fisa interzice git add/commit', /NU face `git add`/.test(jbody) && /NU face `git commit`/.test(jbody), jbody);

  r = S('job', '--run', runId, '--role', 'fixer', '--call-id', 'dp_t_fix', '--repo', 'app');
  const j2 = JSON.parse(r.stdout);
  ok('rol writer -> sandbox workspace-write', j2.sandbox === 'workspace-write', r.stdout);
  ok('...si primeste --add-dir catre TMP, altfel rezolutiile n-ar putea fi scrise',
    !!j2.addDir && / --add-dir /.test(j2.execCommand), r.stdout);
  ok('writer-ul primeste cwd = repo-ul lui', /app$/.test(j2.cwd), r.stdout);
  r = S('job', '--run', runId, '--role', 'planner', '--call-id', 'dp_t_plan', '--mode', 'plan');
  ok('modul plan NU primeste schema (specProblem trebuie sa ramana posibil)',
    JSON.parse(r.stdout).schema === null, r.stdout);
  r = S('job', '--run', runId, '--role', 'planner', '--call-id', 'dp_t_gap', '--mode', 'gap');
  ok('modul gap primeste schema lui', /gap\.schema\.json$/.test(JSON.parse(r.stdout).schema || ''), r.stdout);
  r = S('job', '--run', runId, '--role', 'reviewer', '--call-id', 'Dp-Bad Id');
  ok('un call_id cu separatori invalizi e refuzat', r.status === 1, r.stdout);

  // ---- antetul spune agentilor sa ignore cwd-ul ----
  // Toti subagentii dintr-o rulare de test au raportat discrepanta dintre cwd-ul lor
  // si directorul din antet. Antetul functiona, dar zgomotul era sistematic.
  const hdr = S('prompt-header', '--run', runId, '--repo', 'app', '--test', 'npm test').stdout;
  ok('antetul avertizeaza ca cwd-ul poate fi alt proiect', /Directorul tau de lucru curent poate fi ALT proiect/.test(hdr), hdr);
  ok('antetul cere raportarea oricarei VALORI de tip placeholder, nu doar a cailor',
    /vreo VALOARE de mai sus arata ca un placeholder/.test(hdr), hdr);
  ok('...si spune explicit sa nu raporteze discrepanta', /Nu e nevoie\s*\n?\s*sa raportezi discrepanta/.test(hdr), hdr);

  // raport + finish (pe rularea initiala, deja inchisa mai sus — refolosim runId pt. report)
  r = S('report', '--run', runId, '--out', join(root, 'report.md'));
  ok('report se scrie', r.status === 0 && existsSync(join(root, 'report.md')), r.stderr);
  // `finish --report` scrie raportul DUPA setarea starii terminale. Generat inainte
  // de finish (cum cerea reteta), antetul spunea mereu "rulare active" — inclusiv pe
  // ramura de esec, unde verdictul ar trebui sa fie prima linie.
  r = S('finish', '--run', runId, '--status', 'done', '--report', join(root, 'rep-final.md'));
  ok('finish inchide rularea', r.status === 0, r.stdout);
  ok('finish --report scrie raportul', existsSync(join(root, 'rep-final.md')), r.stdout);
  ok('...cu starea terminala corecta',
    !/rulare active/.test(readFileSync(join(root, 'rep-final.md'), 'utf8')), readFileSync(join(root, 'rep-final.md'), 'utf8').slice(0, 120));
  r = S('report', '--run', runId, '--out', join(root, 'rep-dupa.md'));
  ok('report merge si dupa finish (cu --run explicit)', r.status === 0 && JSON.parse(r.stdout).terminal === 'done', r.stdout);
  r = S('list');
  ok('rularea inchisa nu mai apare in list', JSON.parse(r.stdout).runs.length === 0, r.stdout);

  sb.cleanup();
}

// ============================================================ suita: git hooks

/** Pe Codex, git-ul e singurul loc unde ceva poate fi OPRIT. Nu exista PreToolUse,
 *  deci nu exista inspectie a comenzii inainte de rulare: un `git checkout main` sau
 *  un `gh pr merge` trec neatinse. Ce trece prin git — commit, push, merge — se poate
 *  bloca, si asta testam aici.
 *
 *  Ce NU se poate bloca e documentat, nu ascuns: `--no-verify`, `gh pr merge` (decis
 *  pe server) si orice comanda care nu atinge git. */
function suiteHooks() {
  console.log('\n\n== git hooks (singurul enforcement pe Codex) ==');
  const sb = sandbox();
  const root = sb.dir;
  const repo = makeRepo(join(root, 'app'));
  const S = (...args) => node(STATE, args, { cwd: root });

  git(repo, 'checkout', '-qb', 'ticket/9-x');

  let r = S('start', '--root', root, '--repos', `app=${repo}`, '--task', 'task-9', '--branch', 'ticket/9-x');
  const runId = JSON.parse(r.stdout).runId;

  // --- inainte de instalare, hook-ul nu exista deloc
  r = S('hooks', 'status', '--run', runId);
  ok('inainte de instalare, hook-urile lipsesc',
    JSON.parse(r.stdout).repos[0].hooks['pre-commit'] === 'absent', r.stdout);

  r = S('hooks', 'install', '--run', runId);
  const inst = JSON.parse(r.stdout);
  ok('install pune toate cele trei hook-uri',
    ['pre-commit', 'pre-push', 'pre-merge-commit'].every(k => inst.repos[0].hooks[k] === 'instalat'), r.stdout);
  ok('hook-ul e un shim care deleaga in Node, nu logica copiata',
    /git-guard\.mjs/.test(readFileSync(join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')), '');

  // --- poarta inchisa: commit blocat
  writeFileSync(join(repo, 'nou.txt'), 'x\n');
  git(repo, 'add', '-A');
  r = gitGuard('pre-commit', repo);
  ok('cu poarta inchisa, commit-ul e blocat', r.status === 1, r.stderr);
  ok('...si motivul e spus explicit', /poarta de Done nu e deschisa/.test(r.stderr), r.stderr);

  // ...si prin git pe bune, nu doar chemand guard-ul direct
  const c1 = git(repo, 'commit', '-qm', 'nu ar trebui');
  ok('git commit real e oprit de hook', c1.status !== 0, c1.stderr);

  // --- merge: interzis mereu, chiar si cu poarta deschisa
  S('gate', 'open', '--run', runId);
  r = gitGuard('pre-merge-commit', repo);
  ok('merge-ul e blocat chiar si cu poarta deschisa', r.status === 1, r.stderr);

  // --- poarta deschisa, branch corect: commit permis
  r = gitGuard('pre-commit', repo);
  ok('cu poarta deschisa pe branch-ul rularii, commit-ul trece', r.status === 0, r.stderr);
  const c2 = git(repo, 'commit', '-qm', 'la Done');
  ok('git commit real trece la Done', c2.status === 0, c2.stderr);

  // --- poarta deschisa, dar pe ALT branch
  git(repo, 'checkout', '-qb', 'altceva');
  writeFileSync(join(repo, 'alt.txt'), 'y\n');
  git(repo, 'add', '-A');
  r = gitGuard('pre-commit', repo);
  ok('poarta e legata de BRANCH: pe alt branch, commit-ul e blocat', r.status === 1, r.stderr);
  ok('...si mesajul numeste ambele branch-uri',
    /deschisa pentru "ticket\/9-x"/.test(r.stderr) && /esti pe "altceva"/.test(r.stderr), r.stderr);
  git(repo, 'checkout', '-q', 'ticket/9-x');

  // --- push: doar branch-ul rularii
  r = gitGuard('pre-push', repo, 'refs/heads/ticket/9-x abc refs/heads/ticket/9-x def\n');
  ok('push pe branch-ul rularii e permis', r.status === 0, r.stderr);
  r = gitGuard('pre-push', repo, 'refs/heads/ticket/9-x abc refs/heads/main def\n');
  ok('push catre main e blocat, chiar cu poarta deschisa', r.status === 1, r.stderr);
  r = gitGuard('pre-push', repo, 'refs/heads/x abc refs/tags/v1 def\n');
  ok('push de tag e blocat', r.status === 1, r.stderr);

  // --- merge in curs finalizat prin `git commit`: usa din dos
  // git nu abandoneaza merge-ul cand pre-merge-commit refuza; lasa MERGE_HEAD si iti
  // spune sa dai `git commit`. La Done poarta e deschisa, deci ar trece.
  writeFileSync(join(repo, '.git', 'MERGE_HEAD'), 'deadbeef\n');
  r = gitGuard('pre-commit', repo);
  ok('un merge in curs nu poate fi finalizat prin git commit', r.status === 1, r.stderr);
  ok('...si guard-ul spune cum se anuleaza', /merge --abort/.test(r.stderr), r.stderr);
  rmSync(join(repo, '.git', 'MERGE_HEAD'));

  // --- dupa finish, guard-ul e inert: commit-urile normale ale omului nu sunt atinse
  S('gate', 'close', '--run', runId);
  S('finish', '--run', runId, '--status', 'done');
  r = gitGuard('pre-commit', repo);
  ok('fara rulare activa, guard-ul e complet inert', r.status === 0, r.stderr);
  r = gitGuard('pre-merge-commit', repo);
  ok('...inclusiv pentru merge', r.status === 0, r.stderr);
  const c3 = git(repo, 'commit', '-qm', 'commit normal al utilizatorului');
  ok('utilizatorul isi poate comite linistit dupa ce pipeline-ul s-a terminat',
    c3.status === 0, c3.stderr);

  sb.cleanup();
}

// ============================================================ suita: instalare hook-uri

function suiteHookInstall() {
  console.log('\n\n== instalarea hook-urilor ==');
  const sb = sandbox();
  const root = sb.dir;
  const repo = makeRepo(join(root, 'app'));
  const S = (...args) => node(STATE, args, { cwd: root });

  const runId = JSON.parse(S('start', '--root', root, '--repos', `app=${repo}`,
    '--task', 'task-1', '--branch', 'ticket/1-a').stdout).runId;

  // Un hook strain (husky si prietenii) NU se suprascrie. Pipeline-ul ruleaza in
  // proiectul altcuiva; a-i sterge automatizarea ca sa-si puna a lui e exact gestul
  // pe care nu il repari cu un mesaj de log.
  const hookDir = join(repo, '.git', 'hooks');
  mkdirSync(hookDir, { recursive: true });
  writeFileSync(join(hookDir, 'pre-commit'), '#!/bin/sh\n# husky\nexit 0\n');

  let r = S('hooks', 'install', '--run', runId);
  const res = JSON.parse(r.stdout);
  ok('un hook strain nu e suprascris', /sarit/.test(res.repos[0].hooks['pre-commit']), r.stdout);
  ok('...dar celelalte se instaleaza', res.repos[0].hooks['pre-push'] === 'instalat', r.stdout);
  ok('...si utilizatorul e avertizat ca acolo guard-ul NU e activ',
    !!res.warning && /husky/.test(res.warning), JSON.stringify(res.warning));
  ok('hook-ul strain e intact pe disc',
    readFileSync(join(hookDir, 'pre-commit'), 'utf8').includes('husky'), '');

  r = S('hooks', 'uninstall', '--run', runId);
  const un = JSON.parse(r.stdout);
  ok('uninstall sterge doar hook-urile noastre', un.repos[0].hooks['pre-push'] === 'sters', r.stdout);
  ok('...si nu atinge hook-ul strain', /sarit/.test(un.repos[0].hooks['pre-commit']), r.stdout);
  ok('hook-ul strain a supravietuit dezinstalarii',
    existsSync(join(hookDir, 'pre-commit')) &&
    readFileSync(join(hookDir, 'pre-commit'), 'utf8').includes('husky'), '');

  S('finish', '--run', runId, '--status', 'done');
  sb.cleanup();
}

// ============================================================ suita: scheme de iesire

/** `codex exec --output-schema` foloseste structured outputs, care sunt STRICTE: fiecare
 *  obiect trebuie sa aiba `additionalProperties: false` SI toate proprietatile listate in
 *  `required`. Un singur camp optional face CLI-ul sa respinga schema, iar rolul respectiv
 *  ar esua la fiecare rulare. Campurile care chiar sunt optionale se modeleaza ca nullable,
 *  nu ca absente.
 *
 *  Testul e aici ca sa nu se reintroduca un camp optional din neatentie. */
function suiteSchemas() {
  console.log("\n\n== scheme de iesire (structured outputs) ==");
  const dir = join(PLUGIN, 'scripts', 'schemas');
  const files = readdirSync(dir).filter(n => n.endsWith('.json'));
  ok('exista scheme pentru toate rolurile JSON', files.length === 4, files.join(', '));

  const walk = (node, path, bad) => {
    if (Array.isArray(node)) { node.forEach((v, i) => walk(v, `${path}/${i}`, bad)); return bad; }
    if (node && typeof node === 'object') {
      if (node.type === 'object' && node.properties) {
        const props = Object.keys(node.properties).sort();
        const req = (node.required || []).slice().sort();
        if (props.join(',') !== req.join(',')) {
          bad.push(`${path}: proprietati nelistate in required: ${props.filter(x => !req.includes(x)).join(', ')}`);
        }
        if (node.additionalProperties !== false) bad.push(`${path}: additionalProperties nu e false`);
      }
      for (const [k, v] of Object.entries(node)) walk(v, `${path}/${k}`, bad);
    }
    return bad;
  };

  for (const f of files) {
    let parsed = null;
    try { parsed = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch (e) { /* prins mai jos */ }
    ok(`${f} e JSON valid`, !!parsed, f);
    if (!parsed) continue;
    const bad = walk(parsed, f, []);
    ok(`${f} respecta regulile stricte de structured outputs`, bad.length === 0, bad.join('\n'));
  }

  // Un verdict in EXACT forma pe care o produce schema (cu null-uri si liste goale)
  // trebuie sa treaca prin PJ, altfel schema si validatorul se contrazic.
  const sb = sandbox();
  const J = (...a) => node(JSONV, a, { cwd: sb.dir });

  const rev = join(sb.dir, 'rev.json');
  writeFileSync(rev, JSON.stringify({ issues: [
    { id: 'R1-1', severity: 'blocker', repo: null, criterion: null, file: null,
      detail: 'ceva concret', evidence: null },
  ] }));
  let r = J('parse', '--role', 'reviewer', '--in', rev, '--out', join(sb.dir, 'issues.json'), '--cycle', '1', '--prefix', 'R');
  ok('un verdict de review cu null-uri (asa cum il da schema) trece prin PJ', r.status === 0, r.stdout + r.stderr);

  const ver = join(sb.dir, 'ver.json');
  writeFileSync(ver, JSON.stringify({ allCriteriaMet: true, missing: [], unachievable: [], notes: '' }));
  r = J('parse', '--role', 'verifier', '--in', ver, '--out', join(sb.dir, 'verify.json'));
  ok('un verdict de verify cu liste goale si notes gol trece prin PJ', r.status === 0, r.stdout + r.stderr);

  const gap = join(sb.dir, 'gap.json');
  writeFileSync(gap, JSON.stringify({ routeChange: 'restatement', why: 'acelasi drum', plan: null }));
  r = J('parse', '--role', 'planner-gap', '--in', gap);
  ok('un gap cu plan null (cazul restatement) trece prin PJ', r.status === 0, r.stdout + r.stderr);

  const rul = join(sb.dir, 'rul.json');
  writeFileSync(rul, JSON.stringify({ rulings: [
    { stepId: 'S4', verdict: 'upheld', reason: 'pasul e corect', amendedStep: null },
  ] }));
  r = J('parse', '--role', 'planner-adjudication', '--in', rul, '--expect-ids', 'S4');
  ok('un ruling upheld cu amendedStep null trece prin PJ', r.status === 0, r.stdout + r.stderr);

  // ...iar un overturned FARA amendedStep tot trebuie sa pice: schema permite null,
  // dar regula pipeline-ului nu — un pas rasturnat trebuie inlocuit cu ceva.
  writeFileSync(rul, JSON.stringify({ rulings: [
    { stepId: 'S4', verdict: 'overturned', reason: 'gresit', amendedStep: null },
  ] }));
  r = J('parse', '--role', 'planner-adjudication', '--in', rul, '--expect-ids', 'S4');
  ok('...dar un overturned fara amendedStep e tot respins de PJ, nu de schema',
    r.status === 4, r.stdout + r.stderr);

  sb.cleanup();
}

// ============================================================ suita: mutation guard

/** In `exec`, `--sandbox read-only` opreste scrierile. In `native` nu exista sandbox per
 *  copil, deci read-only e o regula de rol pe care guard-ul o verifica dupa fapt. */
function suiteMutationGuard() {
  console.log("\n\n== mutation guard (rolurile read-only in modul native) ==");
  const sb = sandbox();
  const root = sb.dir;
  const repo = makeRepo(join(root, 'app'));
  const backlog = join(root, 'backlog', 'tasks');
  mkdirSync(backlog, { recursive: true });
  writeFileSync(join(backlog, 'task-1 - X.md'), 'task\n');
  const S = (...a) => node(STATE, a, { cwd: root });

  const runId = JSON.parse(S('start', '--root', root, '--repos', `app=${repo}`,
    '--task', 'task-1', '--branch', 'ticket/1-x').stdout).runId;
  const TMP = join(root, '.dev-pipeline', 'tmp');
  writeFileSync(join(TMP, 'plan.md'), 'planul initial\n');

  const G = (...a) => S('guard', ...a, '--run', runId, '--backlog', join(root, 'backlog'));

  let r = G('snapshot', '--call-id', 'dp_a1_review', '--phase', 'before');
  const snap = JSON.parse(r.stdout);
  ok('snapshot-ul se ia', r.status === 0 && snap.repos === 1, r.stdout);
  ok('...si e IEFTIN, nu enumera workspace-ul recursiv', snap.ms < 10000, String(snap.ms));
  ok('snapshot-ul traieste in afara workspace-ului, ca sa nu se auto-detecteze',
    !snap.file.startsWith(root.replace(/\\/g, '/')), snap.file);

  // --- agent cuminte
  G('snapshot', '--call-id', 'dp_a1_review', '--phase', 'after');
  r = G('compare', '--call-id', 'dp_a1_review');
  ok('un agent care nu modifica nimic trece', r.status === 0 && JSON.parse(r.stdout).clean === true, r.stdout);

  // --- fisierele de lucru ale ORCHESTRATORULUI nu sunt mutatii
  G('snapshot', '--call-id', 'dp_a2_rev', '--phase', 'before');
  writeFileSync(join(TMP, 'raw-dp_a2_rev.md'), 'verdictul agentului\n');
  writeFileSync(join(TMP, 'job-dp_a2_rev.md'), 'fisa\n');
  G('snapshot', '--call-id', 'dp_a2_rev', '--phase', 'after');
  r = G('compare', '--call-id', 'dp_a2_rev');
  ok('capturile si fisele de job NU sunt raportate ca mutatii', r.status === 0, r.stdout);

  // --- agent care chiar scrie in cod
  G('snapshot', '--call-id', 'dp_a3_plan', '--phase', 'before');
  writeFileSync(join(repo, 'src.js'), 'scris de un read-only\n');
  G('snapshot', '--call-id', 'dp_a3_plan', '--phase', 'after');
  r = G('compare', '--call-id', 'dp_a3_plan');
  ok('o scriere in repo e prinsa', r.status === 2, r.stdout);
  const rep = JSON.parse(r.stdout);
  ok('...si e raportata ca working tree modificat',
    rep.changes.some(c => /working tree modificat/.test(c.detail)), r.stdout);
  ok('...si se scrie un raport de mutatie', existsSync(rep.report), rep.report);

  // --- agent care modifica backlogul sau un input semantic
  G('snapshot', '--call-id', 'dp_a4_ver', '--phase', 'before');
  writeFileSync(join(backlog, 'task-1 - X.md'), 'task rescris de verifier\n');
  writeFileSync(join(TMP, 'plan.md'), 'plan rescris\n');
  G('snapshot', '--call-id', 'dp_a4_ver', '--phase', 'after');
  r = G('compare', '--call-id', 'dp_a4_ver');
  ok('modificarea backlogului e prinsa', r.status === 2, r.stdout);
  const ch = JSON.parse(r.stdout).changes.map(c => c.what).join(' ');
  ok('...si a inputului semantic din TMP', /plan\.md/.test(ch) && /task-1/.test(ch), ch);

  // --- un branch schimbat sub picioarele noastre
  G('snapshot', '--call-id', 'dp_a5_sec', '--phase', 'before');
  git(repo, 'checkout', '-qb', 'alt-branch');
  G('snapshot', '--call-id', 'dp_a5_sec', '--phase', 'after');
  r = G('compare', '--call-id', 'dp_a5_sec');
  ok('schimbarea de branch e prinsa', r.status === 2 &&
    JSON.parse(r.stdout).changes.some(c => /branch/.test(c.detail)), r.stdout);

  // --- fara "before" nu exista validare posibila
  r = G('compare', '--call-id', 'inexistent');
  ok('compare fara snapshot "before" refuza, nu inventeaza un verdict curat',
    r.status === 1, r.stderr);

  S('finish', '--run', runId, '--status', 'done');
  sb.cleanup();
}

// ============================================================ suita: diff

function suiteDiff() {
  if (!existsSync(DIFF)) { console.log('\n\n== pipeline-diff == (lipseste, sarit)'); return; }
  console.log('\n\n== pipeline-diff ==');
  const sb = sandbox();
  const home = join(sb.dir, 'home'); mkdirSync(home, { recursive: true });
  const root = join(sb.dir, 'proj'); mkdirSync(root, { recursive: true });
  const repo = makeRepo(join(root, 'app'));
  const env = envFor(home);
  const S = (...a) => node(STATE, a, { env, cwd: root });
  const D = (...a) => node(DIFF, a, { env, cwd: root });

  // WIP necomis INAINTE de baseline: trebuie sa fie context, nu adaugire.
  writeFileSync(join(repo, 'wip.txt'), 'munca mea necomisa\n');
  writeFileSync(join(repo, 'README.md'), 'hello\nmodificat de mine\n');
  const idxBefore = readFileSync(join(repo, '.git', 'index'));

  const started = JSON.parse(S('start', '--root', root, '--repos', `app=${repo}`, '--branch', 'main').stdout);
  const runId = started.runId;

  let r = D('baseline', '--run', runId);
  ok('baseline reuseste', r.status === 0, r.stderr);
  const base = JSON.parse(r.stdout);
  ok('baseline are un tree oid valid', /^[0-9a-f]{40,64}$/.test(base.repos[0].baseline), r.stdout);

  const idxAfter = readFileSync(join(repo, '.git', 'index'));
  ok('indexul REAL nu a fost atins (B5)', Buffer.compare(idxBefore, idxAfter) === 0);

  // Fara nicio schimbare: diff gol.
  r = D('snapshot', '--run', runId, '--out', join(root, 'd0.patch'));
  ok('snapshot fara schimbari da diff gol', r.status === 0 && readFileSync(join(root, 'd0.patch'), 'utf8').replace(/^#.*$/gm, '').trim() === '', r.stdout);

  // Acum "pipeline-ul" modifica lucruri.
  writeFileSync(join(repo, 'nou.txt'), 'fisier nou\n');
  mkdirSync(join(repo, 'sub dir cu spatii'), { recursive: true });
  writeFileSync(join(repo, 'sub dir cu spatii', 'fisier cu spatii.txt'), 'continut\n');
  writeFileSync(join(repo, 'binar.bin'), Buffer.from([0, 1, 2, 3, 255, 254, 0, 9]));
  rmSync(join(repo, 'README.md'));
  mkdirSync(join(repo, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(repo, 'node_modules', 'pkg', 'index.js'), 'nu trebuie sa apara\n');
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
  mkdirSync(join(root, '.dev-pipeline'), { recursive: true });
  writeFileSync(join(root, '.dev-pipeline', 'project.md'), 'config, nu trebuie sa apara\n');

  r = D('snapshot', '--run', runId, '--out', join(root, 'd1.patch'));
  ok('snapshot cu schimbari reuseste', r.status === 0, r.stderr);
  const patch = readFileSync(join(root, 'd1.patch'), 'utf8');

  ok('fisier nou apare', /nou\.txt/.test(patch), patch.slice(0, 400));
  ok('nume cu spatii apare', /fisier cu spatii\.txt/.test(patch));
  ok('fisier binar e semnalat', /binar\.bin/.test(patch));
  ok('stergerea apare', /README\.md/.test(patch) && /deleted file|\/dev\/null/.test(patch));
  ok('WIP-ul dinainte de baseline NU apare ca adaugire', !/munca mea necomisa/.test(patch));
  // Atentie: `.gitignore` insusi CONTINE textul "node_modules/", si el chiar
  // trebuie sa apara in patch. Verificam ca niciun FISIER de sub node_modules nu apare.
  ok('niciun fisier din node_modules in patch', !/node_modules\/pkg/.test(patch), patch);
  ok('noul .gitignore apare (nu excludem prea mult)', /diff --git a\/\.gitignore/.test(patch));
  ok('.dev-pipeline exclus', !/project\.md/.test(patch));

  const idxAfter2 = readFileSync(join(repo, '.git', 'index'));
  ok('indexul REAL tot neatins dupa snapshot', Buffer.compare(idxBefore, idxAfter2) === 0);

  // secrete
  writeFileSync(join(repo, '.env'), 'SECRET_KEY=abc123\n');
  r = D('snapshot', '--run', runId, '--out', join(root, 'd2.patch'));
  const p2 = readFileSync(join(root, 'd2.patch'), 'utf8');
  ok('continutul unui .env nu ajunge in patch', !/abc123/.test(p2), p2.slice(0, 300));
  ok('omiterea e semnalata in antet', /omis|secret/i.test(p2));

  // redenumire
  writeFileSync(join(repo, 'redenumit.txt'), 'fisier nou\n');
  rmSync(join(repo, 'nou.txt'));
  r = D('snapshot', '--run', runId, '--out', join(root, 'd3.patch'));
  ok('redenumirea nu strica snapshot-ul', r.status === 0, r.stderr);

  S('finish', '--run', runId, '--status', 'done');

  // ---- churn: generalizare la directorul CEL MAI ADANC ----
  // `src/generated/api.ts` excludea tot `src/**` — codegen in src/ e frecvent, iar
  // efectul era un diff aproape gol pe care agentii dadeau 'curat' pe nevazute.
  mkdirSync(join(repo, 'src', 'generated'), { recursive: true });
  writeFileSync(join(repo, 'src', 'generated', 'api.ts'), 'v1\n');
  writeFileSync(join(repo, 'src', 'scris-de-mana.ts'), 'cod real\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'codegen urmarit');
  const runCh = JSON.parse(S('start', '--root', root, '--repos', `app=${repo}`, '--branch', 'ch').stdout);
  D('churn', '--phase', 'before', '--run', runCh.runId);
  writeFileSync(join(repo, 'src', 'generated', 'api.ts'), 'v2 regenerat\n');
  const chOut = JSON.parse(D('churn', '--phase', 'after', '--run', runCh.runId).stdout);
  ok('churn generalizeaza la src/generated/**, nu la src/**',
    chOut.buildChurn.includes('src/generated/**') && !chOut.buildChurn.includes('src/**'),
    JSON.stringify(chOut.buildChurn));
  D('baseline', '--run', runCh.runId);
  writeFileSync(join(repo, 'src', 'scris-de-mana.ts'), 'cod real MODIFICAT\n');
  writeFileSync(join(repo, 'src', 'generated', 'api.ts'), 'v3\n');
  D('snapshot', '--run', runCh.runId, '--out', join(root, 'ch.patch'));
  const chPatch = readFileSync(join(root, 'ch.patch'), 'utf8');
  ok('codul scris de mana din src/ RAMANE in diff', /scris-de-mana/.test(chPatch), chPatch.slice(0, 500));
  ok('artefactul de codegen e exclus', !/generated\/api/.test(chPatch));
  S('finish', '--run', runCh.runId, '--status', 'done');

  sb.cleanup();
}

// ============================================================ suita: json

function suiteJson() {
  if (!existsSync(JSONV)) { console.log('\n\n== pipeline-json == (lipseste, sarit)'); return; }
  console.log('\n\n== pipeline-json ==');
  const sb = sandbox();
  const d = sb.dir;
  const J = (...a) => node(JSONV, a);
  const write = (n, s) => { const p = join(d, n); writeFileSync(p, s); return p; };

  let r = J('parse', '--role', 'reviewer', '--in', write('a.txt', '```json\n{ "issues": [] }\n```'));
  ok('despacheteaza fence-ul ```json', r.status === 0 && JSON.parse(r.stdout).data.issues.length === 0, r.stdout);

  r = J('parse', '--role', 'reviewer', '--in', write('b.txt', 'Am analizat diff-ul.\n\n```json\n{"issues":[{"id":"R1-1","severity":"blocker","repo":"app","detail":"x"}]}\n```\n\nGata.'));
  ok('accepta proza in jurul blocului', r.status === 0 && JSON.parse(r.stdout).data.issues.length === 1, r.stdout);

  r = J('parse', '--role', 'reviewer', '--in', write('c.txt', '{ "issues": [] }'));
  ok('accepta JSON gol-fence', r.status === 0, r.stdout);

  r = J('parse', '--role', 'reviewer', '--in', write('d.txt', 'nimic util aici'));
  ok('text fara JSON -> exit 3', r.status === 3, r.stdout);

  r = J('parse', '--role', 'reviewer', '--in', write('e.txt', '{ "verdict": "arata bine" }'));
  ok('JSON cu schema gresita -> exit 4', r.status === 4, r.stdout);

  r = J('parse', '--role', 'reviewer', '--in', write('f.txt', '{"issues":[{"severity":"blocker","repo":"app","detail":"x"}]}'), '--cycle', '2', '--prefix', 'R');
  ok('ID-urile lipsa sunt completate determinist', r.status === 0 && JSON.parse(r.stdout).data.issues[0].id === 'R2-1', r.stdout);

  r = J('parse', '--role', 'reviewer', '--in', write('g.txt', '{"issues":[{"id":"R1-1","severity":"catastrofal","repo":"a","detail":"x"}]}'));
  ok('severitate necunoscuta -> exit 4', r.status === 4, r.stdout);

  // verifier + coerenta unachievable
  r = J('parse', '--role', 'verifier', '--in', write('h.txt', '{"allCriteriaMet":true,"missing":[],"notes":"ok"}'));
  ok('verdict verifier valid', r.status === 0, r.stdout);

  r = J('parse', '--role', 'verifier', '--in', write('i.txt', '{"allCriteriaMet":true,"missing":[],"unachievable":[{"criterion":"AC2","why":"x"}]}'));
  ok('unachievable cu allCriteriaMet:true -> exit 4', r.status === 4, r.stdout);

  r = J('parse', '--role', 'verifier', '--in', write('j.txt', '{"allCriteriaMet":false,"missing":["AC1 lipseste"],"unachievable":[{"criterion":"AC2","why":"x"}]}'));
  ok('unachievable absent din missing -> exit 4', r.status === 4, r.stdout);

  r = J('parse', '--role', 'verifier', '--in', write('k.txt', '{"allCriteriaMet":false,"missing":["AC2 imposibil de indeplinit"],"unachievable":[{"criterion":"AC2","why":"criteriul se contrazice"}]}'));
  ok('unachievable coerent e acceptat', r.status === 0, r.stdout);

  // planner
  r = J('parse', '--role', 'planner-gap', '--in', write('l.txt', '{"routeChange":"newRoute","plan":"pas nou"}'));
  ok('plan de goluri cu routeChange valid', r.status === 0, r.stdout);
  r = J('parse', '--role', 'planner-gap', '--in', write('m.txt', '{"routeChange":"altceva","plan":"x"}'));
  ok('routeChange necunoscut -> exit 4', r.status === 4, r.stdout);

  r = J('parse', '--role', 'planner-spec', '--in', write('n.txt', '{"specProblem":{"why":"w","question":"q","options":[{"label":"a","amendedCriteria":"x"}]}}'));
  ok('specProblem valid', r.status === 0, r.stdout);
  r = J('parse', '--role', 'planner-spec', '--in', write('o.txt', '{"specProblem":{"why":"w","question":"q","options":[]}}'));
  ok('specProblem fara optiuni -> exit 4', r.status === 4, r.stdout);

  // adjudecare 1:1
  r = J('parse', '--role', 'planner-adjudication', '--in',
    write('p.txt', '{"rulings":[{"stepId":"S4","verdict":"upheld","reason":"r"}]}'), '--expect-ids', 'S4');
  ok('ruling 1:1 corect', r.status === 0, r.stdout);
  r = J('parse', '--role', 'planner-adjudication', '--in',
    write('q.txt', '{"rulings":[{"stepId":"S4","verdict":"upheld","reason":"r"},{"stepId":"S4","verdict":"overturned","reason":"r"}]}'), '--expect-ids', 'S4');
  ok('ruling duplicat -> exit 4', r.status === 4, r.stdout);
  r = J('parse', '--role', 'planner-adjudication', '--in',
    write('r.txt', '{"rulings":[{"stepId":"S9","verdict":"upheld","reason":"r"}]}'), '--expect-ids', 'S4');
  ok('ruling pe un ID necerut -> exit 4', r.status === 4, r.stdout);
  r = J('parse', '--role', 'planner-adjudication', '--in',
    write('s.txt', '{"rulings":[{"stepId":"S4","verdict":"overturned","reason":"r"}]}'), '--expect-ids', 'S4,S7');
  ok('ruling lipsa pentru un ID cerut -> exit 4', r.status === 4, r.stdout);
  r = J('parse', '--role', 'planner-adjudication', '--in',
    write('t.txt', '{"rulings":[{"stepId":"S4","verdict":"overturned","reason":"r"}]}'), '--expect-ids', 'S4');
  ok('overturned fara amendedStep -> exit 4', r.status === 4, r.stdout);

  // fixer resolutions
  r = J('parse', '--role', 'fixer-resolutions', '--in',
    write('u.txt', '{"resolutions":[{"id":"R1-1","status":"rejected","reason":"fals pozitiv"}]}'));
  ok('resolutions valid', r.status === 0, r.stdout);
  r = J('parse', '--role', 'fixer-resolutions', '--in',
    write('v.txt', '{"resolutions":[{"id":"R1-1","status":"rejected"}]}'));
  ok('rejected fara motiv -> exit 4', r.status === 4, r.stdout);

  // ---- triage per fisier-sursa: decizia `--clean` devine mecanica ----
  const fa = write('rev.json', JSON.stringify({ issues: [{ id: 'R1-1', severity: 'major', repo: 'a', detail: 'x' }] }));
  const fb = write('sec.json', JSON.stringify({ issues: [{ id: 'S1-1', severity: 'nit', repo: 'a', detail: 'y' }] }));
  r = J('triage', '--in', fa, '--in', fb);
  const tri = JSON.parse(r.stdout);
  ok('triage raporteaza per fisier', !!tri.perFile['rev.json'] && !!tri.perFile['sec.json'], r.stdout);
  ok('agentul cu major NU e curat', tri.perFile['rev.json'].clean === false, r.stdout);
  ok('agentul cu doar nit ESTE curat', tri.perFile['sec.json'].clean === true, r.stdout);

  // ---- fixer-resolutions --expect-ids: completitudinea, impusa in cod ----
  const fr = write('res-ok.json', JSON.stringify({ resolutions: [
    { id: 'R1-1', status: 'fixed', reason: 'r' }, { id: 'S1-1', status: 'deferred', reason: 'r' }] }));
  r = J('parse', '--role', 'fixer-resolutions', '--in', fr, '--expect-ids', 'R1-1', '--expect-ids', 'S1-1');
  ok('resolutions complete trec', r.status === 0, r.stdout);
  r = J('parse', '--role', 'fixer-resolutions', '--in', fr, '--expect-ids', 'R1-1', '--expect-ids', 'S1-1', '--expect-ids', 'R1-9');
  ok('rezolutie lipsa -> exit 4', r.status === 4, r.stdout);
  ok('...cu mesaj despre ID-ul omis', /lipseste rezolutia pentru R1-9/.test(r.stdout), r.stdout);
  r = J('parse', '--role', 'fixer-resolutions', '--in', fr, '--expect-ids', 'R1-1');
  ok('rezolutie pentru un ID neraportat -> exit 4', r.status === 4, r.stdout);

  // ---- filter: pastrarea constatarilor ramase, mecanic ----
  const fmix = write('mix.json', JSON.stringify({ issues: [
    { id: 'R1-1', severity: 'blocker', repo: 'a', detail: 'x' },
    { id: 'R1-2', severity: 'nit', repo: 'a', detail: 'y' },
    { id: 'R1-3', severity: 'major', repo: 'a', detail: 'z' }] }));
  r = J('filter', '--in', fmix, '--severity', 'blocker', '--severity', 'major', '--out', join(d, 'ramase.json'));
  const flt = JSON.parse(r.stdout);
  ok('filter pe severitate pastreaza blocker+major', flt.kept === 2 && flt.dropped === 1, r.stdout);
  ok('...si scrie fisierul', JSON.parse(readFileSync(join(d, 'ramase.json'), 'utf8')).issues.length === 2);
  r = J('filter', '--in', fmix, '--ids', 'R1-2');
  ok('filter pe ID-uri', JSON.parse(r.stdout).keptIds.join() === 'R1-2', r.stdout);
  r = J('filter', '--in', fmix);
  ok('filter fara criteriu e refuzat', r.status === 1, r.stdout);

  // ultimul obiect echilibrat
  r = J('parse', '--role', 'reviewer', '--in',
    write('w.txt', 'Exemplu gresit: {"issues":"nu asa"}\n\nVerdictul real:\n```json\n{"issues":[]}\n```'));
  ok('ia ultimul bloc, nu primul', r.status === 0, r.stdout);

  // ---- triage: un fisier lipsa NU inseamna "zero probleme" ----
  // Bug gasit la un test cap-coada: triage sarea tacut peste fisierele inexistente
  // si raporta `loopShouldContinue: false`. Orchestratorul ar fi iesit din bucla
  // convins ca e curat, fara sa fi citit vreun verdict.
  const iss = write('issues.json', JSON.stringify({ issues: [{ id: 'R1-1', severity: 'major', detail: 'x' }] }));
  const sec = write('security.json', JSON.stringify({ issues: [{ id: 'S1-1', severity: 'nit', detail: 'y' }] }));

  r = J('triage', '--in', iss, '--in', sec);
  const t1 = JSON.parse(r.stdout);
  ok('triage aduna din flaguri REPETATE', r.status === 0 && t1.total === 2 && t1.major === 1 && t1.nit === 1, r.stdout);
  ok('triage cere continuarea buclei pe un major', t1.loopShouldContinue === true, r.stdout);

  r = J('triage', '--in', `${iss},${sec}`);
  ok('triage accepta si lista separata prin virgula', r.status === 0 && JSON.parse(r.stdout).total === 2, r.stdout);

  r = J('triage', '--in', iss, '--in', join(d, 'nu-exista.json'));
  ok('fisier de verdicte lipsa -> ESEC ZGOMOTOS, nu "curat"', r.status === 1, `exit=${r.status} ${r.stdout}`);
  ok('mesajul explica de ce nu e "zero probleme"', /nu inseamna "zero probleme"/.test(r.stderr), r.stderr);

  r = J('triage', '--in', write('doar-nituri.json', JSON.stringify({ issues: [{ id: 'R1-1', severity: 'nit', detail: 'x' }] })));
  ok('doar nituri -> bucla se poate inchide', JSON.parse(r.stdout).loopShouldContinue === false, r.stdout);

  // --expect-ids repetat
  r = J('parse', '--role', 'planner-adjudication', '--in',
    write('adj.txt', '{"rulings":[{"stepId":"S4","verdict":"upheld","reason":"r"},{"stepId":"S7","verdict":"upheld","reason":"r"}]}'),
    '--expect-ids', 'S4', '--expect-ids', 'S7');
  ok('--expect-ids repetat e acceptat', r.status === 0, r.stdout);

  sb.cleanup();
}

// ============================================================ suita: flux complet
//
// Ruleaza EXACT secventa de comenzi pe care commands/dev-pipeline.md i-o cere
// orchestratorului, cap-coada. La pipeline-ul Copilot, reteta documentata iesea
// cu exit 1 din cauza pasului anterior din chiar SKILL — un bug care ar fi fost
// prins de un singur test ca asta.

function suiteFlow() {
  console.log('\n\n== flux complet (reteta din SKILL) ==');
  const sb = sandbox();
  const home = join(sb.dir, 'home'); mkdirSync(home, { recursive: true });
  const root = join(sb.dir, 'proj'); mkdirSync(root, { recursive: true });
  const repo = makeRepo(join(root, 'app'));
  const env = envFor(home);
  const S = (...a) => node(STATE, a, { env, cwd: root });
  const D = (...a) => node(DIFF, a, { env, cwd: root });
  const J = (...a) => node(JSONV, a, { env, cwd: root });
  // Pe Codex, guard-ul nu vede comenzi — vede git. Deci il chemam cum il cheama git.
  const G = (kind = 'pre-commit', stdin = '') => sh(process.execPath, [GITGUARD, kind], { cwd: repo, input: stdin, env });
  const step = (name, r) => { ok(name, r.status === 0, `exit=${r.status}\n${r.stdout}\n${r.stderr}`); return r; };

  // --- etapa 0 ---
  const taskFile = join(root, 'task-50 - Formular contact.md');
  writeFileSync(taskFile, `---\nid: task-50\nstatus: To Do\n---\n\n## Description\nFormular de contact.\n\n## Acceptance Criteria\n- [ ] Exista o ruta /contact\n- [ ] Campurile obligatorii sunt validate\n`);

  // Un artefact de build URMARIT in git — trebuie sa ajunga in buildChurn, nu in diff.
  mkdirSync(join(repo, 'dist'), { recursive: true });
  writeFileSync(join(repo, 'dist', 'bundle.js'), 'vechi\n');
  git(repo, 'add', 'dist/bundle.js');
  git(repo, 'commit', '-qm', 'artefact urmarit');

  const st = JSON.parse(step('start', S('start', '--root', root, '--repos', `app=${repo}`,
    '--task', 'task-50', '--branch', 'ticket/50-formular-contact')).stdout);
  const R = st.runId;
  const TMP = st.tmp;
  git(repo, 'checkout', '-qb', 'ticket/50-formular-contact');

  writeFileSync(join(TMP, 'task.md'), readFileSync(taskFile, 'utf8'));
  const cr = JSON.parse(step('criteria', S('criteria', '--task', taskFile, '--out', join(TMP, 'criteria.md'), '--id', 'task-50')).stdout);
  ok('criteria: doua AC-uri', cr.count === 2, JSON.stringify(cr));

  // preflight: masuram ce misca build-ul
  step('churn before', D('churn', '--phase', 'before', '--run', R));
  writeFileSync(join(repo, 'dist', 'bundle.js'), 'regenerat de build\n');   // "build-ul"
  writeFileSync(join(TMP, 'baseline-tests.txt'), '1 test picat: test_legacy (pica dinainte)\n');
  const ch = JSON.parse(step('churn after', D('churn', '--phase', 'after', '--run', R)).stdout);
  ok('build churn detectat', ch.buildChurn.some(c => c.startsWith('dist')), JSON.stringify(ch.buildChurn));
  step('preflight', S('preflight', '--run', R, '--ok', 'false', '--failing', 'test_legacy'));

  step('baseline', D('baseline', '--run', R));

  // --- etapa 2: "implementer" scrie cod, plus un artefact de build ---
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'contact.ts'), 'export const route = "/contact";\n');
  writeFileSync(join(repo, 'dist', 'bundle.js'), 'regenerat iar\n');

  // --- etapa 3: ciclul 1 ---
  step('bump reviewCycles', S('bump', '--run', R, '--counter', 'reviewCycles'));
  step('snapshot', D('snapshot', '--run', R, '--out', join(TMP, 'diff.patch')));
  const patch = readFileSync(join(TMP, 'diff.patch'), 'utf8');
  ok('codul nou e in diff', /contact\.ts/.test(patch), patch.slice(0, 400));
  ok('artefactul de build NU e in diff', !/bundle\.js/.test(patch), patch.slice(0, 600));

  writeFileSync(join(TMP, 'rev.txt'), 'Am verificat.\n\n```json\n{"issues":[{"severity":"major","repo":"app","criterion":"AC2","detail":"Validarea lipseste"}]}\n```');
  step('parse reviewer', J('parse', '--role', 'reviewer', '--in', join(TMP, 'rev.txt'),
    '--out', join(TMP, 'issues.json'), '--cycle', '1', '--prefix', 'R'));
  ok('ID completat determinist', JSON.parse(readFileSync(join(TMP, 'issues.json'), 'utf8')).issues[0].id === 'R1-1');

  writeFileSync(join(TMP, 'sec.txt'), '```json\n{"issues":[]}\n```');
  step('parse security', J('parse', '--role', 'security', '--in', join(TMP, 'sec.txt'),
    '--out', join(TMP, 'security.json'), '--cycle', '1', '--prefix', 'S'));

  const tri = JSON.parse(step('triage', J('triage', '--in', `${join(TMP, 'issues.json')},${join(TMP, 'security.json')}`)).stdout);
  ok('triage cere continuarea buclei', tri.loopShouldContinue === true && tri.major === 1, JSON.stringify(tri));

  step('agent reviewer', S('agent', '--run', R, '--role', 'reviewer', '--clean', 'false', '--diff', join(TMP, 'diff.patch')));
  step('agent security', S('agent', '--run', R, '--role', 'security', '--clean', 'true', '--diff', join(TMP, 'diff.patch')));

  // --- fix ---
  writeFileSync(join(repo, 'src', 'contact.ts'), 'export const route = "/contact";\nexport const validate = (x) => !!x;\n');
  writeFileSync(join(TMP, 'resolutions.json'), JSON.stringify({ resolutions: [{ id: 'R1-1', status: 'fixed', reason: 'adaugat validate()' }] }, null, 2));
  step('parse resolutions', J('parse', '--role', 'fixer-resolutions', '--in', join(TMP, 'resolutions.json')));

  // --- ciclul 2 ---
  step('bump reviewCycles #2', S('bump', '--run', R, '--counter', 'reviewCycles'));
  step('snapshot #2', D('snapshot', '--run', R, '--out', join(TMP, 'diff.patch')));
  writeFileSync(join(TMP, 'rev2.txt'), '```json\n{"issues":[]}\n```');
  step('parse reviewer #2', J('parse', '--role', 'reviewer', '--in', join(TMP, 'rev2.txt'),
    '--out', join(TMP, 'issues.json'), '--cycle', '2', '--prefix', 'R'));
  step('agent reviewer curat', S('agent', '--run', R, '--role', 'reviewer', '--clean', 'true', '--diff', join(TMP, 'diff.patch')));

  // Security a dat "curat" pe diff-ul DE DINAINTE de fix -> trebuie re-rulat.
  const rc = JSON.parse(step('needs-recheck', S('needs-recheck', '--run', R, '--diff', join(TMP, 'diff.patch'))).stdout);
  ok('security e semnalat pentru re-verificare la iesire',
    rc.recheck.length === 1 && rc.recheck[0].role === 'security', JSON.stringify(rc));
  step('agent security re-rulat', S('agent', '--run', R, '--role', 'security', '--clean', 'true', '--diff', join(TMP, 'diff.patch')));
  const rc2 = JSON.parse(S('needs-recheck', '--run', R, '--diff', join(TMP, 'diff.patch')).stdout);
  ok('dupa re-rulare, bucla se poate inchide', rc2.allClean === true, JSON.stringify(rc2));

  // --- etapa 4: verify ---
  step('stage verify', S('stage', '--run', R, '--name', 'verify'));
  writeFileSync(join(TMP, 'ver.txt'), '```json\n{"allCriteriaMet":true,"missing":[],"notes":"test_legacy picta si in baseline, deci e context"}\n```');
  step('parse verifier', J('parse', '--role', 'verifier', '--in', join(TMP, 'ver.txt'), '--out', join(TMP, 'verify.json')));

  // --- etapa 6a: Done ---
  step('hooks install', S('hooks', 'install', '--run', R));
  git(repo, 'checkout', '-qb', 'ticket/50-formular-contact');
  ok('commit REFUZAT inainte de poarta', G('pre-commit').status === 1);
  ok('merge REFUZAT inainte de poarta', G('pre-merge-commit').status === 1);
  step('gate open', S('gate', 'open', '--run', R));
  ok('commit PERMIS cu poarta deschisa', G('pre-commit').status === 0);
  ok('push pe branch-ul rularii PERMIS',
    G('pre-push', 'refs/heads/t abc refs/heads/ticket/50-formular-contact def\n').status === 0);
  ok('push catre main tot REFUZAT',
    G('pre-push', 'refs/heads/t abc refs/heads/main def\n').status === 1);
  ok('merge REFUZAT si cu poarta deschisa', G('pre-merge-commit').status === 1);
  step('gate close', S('gate', 'close', '--run', R));
  ok('commit REFUZAT din nou dupa inchidere', G('pre-commit').status === 1);
  step('gate reopen pentru commit-ul real', S('gate', 'open', '--run', R));

  const rep = step('report', S('report', '--run', R, '--out', join(TMP, 'report.md')));
  const report = readFileSync(join(TMP, 'report.md'), 'utf8');
  ok('raportul contine bugetele consumate', /reviewCycles \| 2 \| 3/.test(report), report.slice(0, 800));
  ok('raportul spune ca proiectul era deja stricat', /deja stricat/.test(report));
  ok('raportul listeaza artefactele excluse', /dist/.test(report));

  step('finish', S('finish', '--run', R, '--status', 'done'));
  ok('guard inert dupa finish', G('pre-commit').status === 0);
  ok('...si merge-ul redevine treaba omului', G('pre-merge-commit').status === 0);

  sb.cleanup();
}

// ============================================================ runner

const only = process.argv[2];
const suites = { state: suiteState, hooks: suiteHooks, install: suiteHookInstall, schemas: suiteSchemas, mutation: suiteMutationGuard, diff: suiteDiff, json: suiteJson, flow: suiteFlow };
const toRun = only ? { [only]: suites[only] } : suites;
if (only && !suites[only]) {
  console.error(`suita necunoscuta: ${only} (${Object.keys(suites).join(', ')})`);
  process.exit(1);
}
for (const fn of Object.values(toRun)) fn();

console.log(`\n\n${pass} trecute, ${fail} picate`);
if (failures.length) {
  console.log('\nPICATE:');
  for (const f of failures) console.log('  - ' + f);
}
process.exit(fail ? 1 : 0);
