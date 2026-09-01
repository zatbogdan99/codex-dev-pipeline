#!/usr/bin/env node
// dev-pipeline — guard-ul de git al variantei Codex.
//
// Codex nu are hook-uri de tip PreToolUse: nu exista un punct in care sa inspectezi
// comanda pe care agentul e pe cale sa o ruleze. Singurul loc real de enforcement e
// git insusi. Deci guard-ul traieste in `.git/hooks/` si acopera exact ce trece prin
// git: commit, push, merge.
//
// Fata de varianta 0.8, care se uita dupa doua fisiere-marker (`PIPELINE_ACTIVE` si
// `DONE_GATE`), asta consulta REGISTRUL de rulari. Diferenta nu e cosmetica:
//
//   - markerul era cautat la o cale calculata din `<WS>`, batuta in cuie in hook la
//     instalare. Daca rularea pornea din alt director, hook-ul cauta in alta parte si
//     devenea inert fara sa spuna nimic;
//   - un marker ramas dupa o rulare abandonata bloca la nesfarsit commit-urile normale
//     ale utilizatorului. Registrul are TTL pe heartbeat;
//   - `DONE_GATE` era un fisier gol: prezent = orice commit e permis. Poarta din registru
//     e legata de BRANCH-ul si de REPO-urile rularii, si expira in 10 minute.
//
// Ce NU poate face: `--no-verify` ocoleste orice hook, iar `gh pr merge` se decide pe
// server. E anti-greseala, nu anti-sabotaj — la fel ca inainte.
//
// Coduri de iesire: 0 = lasa git sa continue, 1 = blocheaza.

import { readFileSync, existsSync } from 'node:fs';
import { runsCovering, gateUsable } from '../scripts/lib/runs.mjs';

const kind = process.argv[2] || 'pre-commit';

function say(...lines) {
  for (const l of lines) console.error('[dev-pipeline] ' + l);
}

// Hook-urile git ruleaza cu cwd = radacina repo-ului (top-level al working tree-ului).
const here = process.cwd();

let runs;
try {
  runs = runsCovering([here]);
} catch (e) {
  // Un guard care crapa NU trebuie sa blocheze munca normala a utilizatorului.
  // Fail-open e alegerea corecta aici: alternativa e un repo in care nimeni nu mai
  // poate face commit fiindca registrul are un JSON stricat.
  say(`guard-ul nu a putut citi registrul de rulari (${e && e.message}). Las commit-ul sa treaca.`);
  process.exit(0);
}

// Niciun pipeline pe acest repo: hook-ul e complet inert. Commit-urile obisnuite
// ale utilizatorului nu sunt atinse.
if (!runs.length) process.exit(0);

// Suprapunerea de rulari e refuzata la `PS start`, deci in practica e una singura.
const run = runs[0];

if (kind === 'pre-merge-commit') {
  say(
    'git merge e interzis cat timp ruleaza pipeline-ul.',
    'Fluxul se opreste la Pull Request; merge-ul il face omul, dupa review.',
    `Rulare: ${run.runId} (etapa ${run.stage}).`,
  );
  process.exit(1);
}

// Un merge blocat de `pre-merge-commit` NU e mort: git lasa merge-ul in curs si spune
// "use 'git commit' to complete the merge". Acel commit intra pe `pre-commit`, iar la
// Done poarta e deschisa — deci merge-ul ar trece pe usa din dos, exact in singurul
// moment in care poarta e deschisa. `MERGE_HEAD` exista doar cat timp un merge e in
// curs, deci verificarea e exacta si nu atinge commit-urile obisnuite.
if (kind === 'pre-commit' && existsSync('.git/MERGE_HEAD')) {
  say(
    'commit blocat: ai un merge in curs (.git/MERGE_HEAD exista).',
    'Merge-ul e interzis in timpul pipeline-ului, inclusiv finalizat manual prin `git commit`.',
    'Anuleaza-l cu `git merge --abort`.',
  );
  process.exit(1);
}

const gate = gateUsable(run);
if (!gate.open) {
  say(
    `commit/push blocat: ${gate.reason}.`,
    'Commit-ul si push-ul le face DOAR orchestratorul, la pasul Done, dupa ce deschide',
    'poarta cu `pipeline-state.mjs gate open`.',
    `Rulare: ${run.runId} (etapa ${run.stage}).`,
  );
  process.exit(1);
}

// Poarta e deschisa. Mai ramane sa fie deschisa pentru BRANCH-ul asta: o poarta
// deschisa pentru `ticket/1-x` nu autorizeaza un commit pe `main`.
let head = null;
try {
  head = readFileSync('.git/HEAD', 'utf8').trim().replace(/^ref:\s*refs\/heads\//, '');
} catch { /* HEAD detasat sau .git in alta parte: nu blocam pe necunoscut */ }

if (head && gate.gate.branch && head !== gate.gate.branch) {
  say(
    `poarta de Done e deschisa pentru "${gate.gate.branch}", dar esti pe "${head}".`,
    'Pipeline-ul nu comite pe alt branch decat cel al taskului.',
  );
  process.exit(1);
}

if (kind === 'pre-push') {
  // git da pe stdin cate o linie: <ref local> <oid local> <ref remote> <oid remote>.
  // Singurul push legitim al pipeline-ului e cel al branch-ului rularii.
  let stdin = '';
  try { stdin = readFileSync(0, 'utf8'); } catch { /* fara stdin: lasam sa treaca */ }
  const allowed = `refs/heads/${gate.gate.branch}`;
  for (const line of stdin.split('\n').map(l => l.trim()).filter(Boolean)) {
    const remoteRef = line.split(/\s+/)[2];
    if (remoteRef && remoteRef !== allowed) {
      say(
        `push blocat catre ${remoteRef}.`,
        `Pipeline-ul impinge doar ${allowed} — branch-ul taskului. Restul e treaba omului.`,
      );
      process.exit(1);
    }
  }
}

process.exit(0);
