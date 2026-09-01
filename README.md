# codex-dev-pipeline

## Instalare rapidă

Instalarea pluginului se face cu aceste 2 comenzi:

```powershell
codex plugin marketplace add zatbogdan99/codex-dev-pipeline --ref main
codex plugin add dev-pipeline@bogdan-plugins
```

Dacă marketplace-ul fusese deja adăugat și vrei doar să-l reîmprospătezi după push:

```powershell
codex plugin marketplace upgrade bogdan-plugins
codex plugin add dev-pipeline@bogdan-plugins
```

Un plugin Codex care duce un task de dezvoltare cap-coada, cu fiecare pas de rationament rulat ca subagent izolat:

```text
intake -> branch -> preflight -> plan -> implement (cu drept de disputa asupra planului)
   -> [review + securitate <-> fix, max 3 cicluri]
   -> verify (criteriu cu criteriu, pe ID-uri AC)
   -> daca verify pica prima data: plan de goluri, apoi inapoi la implement, O SINGURA DATA
      (la reluare, bucla review <-> fix primeste un buget NOU de 3 cicluri)
   -> daca trece: Pull Request
   -> daca pica si a doua oara: scrie esecul in task, fara merge
```

Sase roluri, fiecare cu context propriu: **planner**, **implementer**, **reviewer**, **securitate**, **fixer**, **verifier**. Reviewer-ul si agentul de securitate ruleaza in acelasi ciclu, dar independent — nu vad constatarile celuilalt.

## Ce e garantat in cod, si ce e doar instructiune

Asta e distinctia care conteaza cand te intrebi cat de mult te poti baza pe pipeline.

**Impus in cod** (trei scripturi Node pe care orchestratorul le apeleaza; refuza cand bugetul e consumat, si numarul e pe disc, deci supravietuieste compactarii de context si restartului de sesiune):

| Garantie | Cum |
| --- | --- |
| Maxim 3 cicluri review↔fix, o singura reluare de implement, 1 plan de goluri, 2 adjudecari, 1 repornire de writer, 2 escaladari | contoare in registrul de rulari (`~/.codex/dev-pipeline/runs/`) |
| Poarta de commit legata de branch si repo-uri, cu expirare in 10 minute | `PS gate` + git hooks |
| Diff-ul rularii, fara sa se atinga indexul real al utilizatorului | index aruncabil (`GIT_INDEX_FILE`) |
| Artefactele de build excluse din diff | masurate la preflight, nu ghicite |
| Testele care picau DINAINTE tratate ca context, nu ca blocker-e | baseline masurat inainte de prima modificare |
| Verdictele JSON valide, cu ID-uri stabile si coerenta verificata | `PJ parse` + `--output-schema` la nivel de CLI |
| Criteriile de acceptare extrase mecanic din task, numerotate `AC1..ACn` | `PS criteria` (exit 5 daca taskul n-are criterii) |
| Dezacordul reviewer↔fixer detectat mecanic si escaladat la om | intersectie de multimi de ID-uri, fara comparatie semantica |
| Rolurile read-only chiar read-only | sandbox (`exec`) sau mutation guard (`native`) |

**Doar instructiune** (respectate de agent, neimpuse tehnic): interdictia de `git add` / `git mv` / `git rm` in timpul rularii, ramanerea in scope, si orice comanda care nu trece prin git. Vezi „Guard-ul de git" mai jos pentru ce se poate si ce nu se poate bloca pe Codex.

## Alegerea mecanismului de delegare

Alegerea este obligatorie la FIECARE invocare si se aplica tuturor rolurilor acelei rulari:

- **Spawn nativ:** disponibil numai daca sesiunea expune atat `spawn_agent`, cat si `wait_agent`. Fiecare rol primeste un agent nou cu `fork_turns: "none"`. API-ul nativ curent nu garanteaza sandbox/cwd per copil; rolurile read-only sunt protejate prin instructiuni stricte si un **mutation guard** care compara starea git a repo-urilor, folderul de backlog si inputurile semantice din `tmp/`, inainte si dupa fiecare agent.
- **`codex exec`:** procese izolate cu sandbox `read-only` pentru plan/review/securitate/verify si `workspace-write` pentru implement/fix. In plus fata de nativ: verdictele JSON sunt impuse structural prin `--output-schema`, iar reviewer-ul si agentul de securitate pot rula **in paralel**, fiindca fiecare isi scrie propriul fisier de iesire.

Alegerea nu se salveaza in `project.md`, nu se preia din rularea precedenta si nu are default. Daca spawn-ul nativ nu este disponibil, orchestratorul explica acest lucru si cere confirmarea continuarii cu `codex exec`. Pipeline-ul nu creeaza taskuri, branch-uri si nu modifica workspace-ul pana nu primeste raspunsul. Nu exista fallback silentios si nu se amesteca backend-uri: numai esecul primului spawn, inainte de aparitia unui agent id, permite o inlocuire globala aprobata cu `exec`; dupa pornirea oricarui agent nativ, un esec opreste rularea.

## Structura

```text
codex-dev-pipeline/
|-- .agents/
|   `-- plugins/
|       `-- marketplace.json          # catalogul Codex marketplace
|-- plugins/
|   `-- dev-pipeline/                 # pluginul propriu-zis
|       |-- .codex-plugin/
|       |   `-- plugin.json           # manifestul pluginului
|       |-- agents/                   # cele 6 fisiere de rol (statice, referite prin cale absoluta)
|       |-- hooks/
|       |   `-- git-guard.mjs         # logica hook-urilor pre-commit / pre-push / pre-merge-commit
|       |-- scripts/
|       |   |-- lib/runs.mjs          # registrul de rulari: contoare, poarta, TTL
|       |   |-- pipeline-state.mjs    # CLI-ul de stare: start, bump, gate, job, guard, hooks, report
|       |   |-- pipeline-diff.mjs     # baseline si diff pe index aruncabil, churn de build
|       |   |-- pipeline-json.mjs     # parsarea si validarea verdictelor
|       |   `-- schemas/              # schemele JSON pasate lui `codex exec --output-schema`
|       |-- skills/
|       |   `-- dev-pipeline/
|       |       `-- SKILL.md          # orchestratorul fluxului
|       `-- tests/                    # 248 de teste pe scripturi, guard, scheme si fluxul complet
|-- package.json
`-- README.md
```

Testele se ruleaza cu `npm test` (sau `node plugins/dev-pipeline/tests/run.mjs`), din radacina repo-ului. Nu au dependinte: creeaza repo-uri git reale intr-un director temporar si le sterg la final.

## Initializare la prima rulare

La prima rulare intr-un proiect nou, dupa alegerea mecanismului de delegare, pluginul cauta `.dev-pipeline/project.md` in directorul curent. Daca nu exista, intreaba despre proiect (repo-uri, tehnologii, backlog, branch principal, comenzi de build si de test, modele per rol, guard-ul prin git hooks) si salveaza configuratia acolo. La rularile urmatoare citeste acel fisier direct, dar cere din nou alegerea mecanismului.

Curatarea `tmp/`-ului de starea ramasa din rularea anterioara o face `PS start`, in cod — nu depinde de memoria orchestratorului. Fisierele de rol nu se mai copiaza in `tmp/` cu substitutii: traiesc in `plugins/dev-pipeline/agents/` si sunt referite prin cale absoluta din fisa de job.

## Inregistrare

Din GitHub:

```powershell
codex plugin marketplace add zatbogdan99/codex-dev-pipeline --ref main
codex plugin add dev-pipeline@bogdan-plugins
```

Local, din radacina acestui repo:

```powershell
codex plugin marketplace add .
codex plugin add dev-pipeline@bogdan-plugins
```

Porneste o sesiune Codex noua dupa instalare, ca pluginul si skill-urile lui sa fie incarcate.

## Folosire

Task existent:

```text
$dev-pipeline implementeaza task-50
```

Prompt direct:

```text
$dev-pipeline fa o pagina noua de contact cu formular si validare
```

Ambele forme declanseaza mai intai alegerea mecanismului de delegare. In modul prompt direct, dupa aceasta alegere, pluginul redacteaza un task complet cu acceptance criteria, il salveaza in backlog si cere separat confirmarea ta inainte sa porneasca implementarea. Daca renunti in acel punct, taskul creat e sters sau arhivat — nu ramane in backlog ca lucru real.

O rulare intrerupta se reia cu `$dev-pipeline resume`: contoarele si etapa sunt in registru, nu in contextul sesiunii.

## Activare si dezactivare

Starea pluginurilor se tine in `~/.codex/config.toml`. Dupa schimbari de manifest sau skill, reinstaleaza pluginul si porneste o sesiune noua.

## Guard-ul de git

Codex nu are hook-uri de tip PreToolUse: nu exista un punct in care sa inspectezi comanda pe care agentul e pe cale sa o ruleze. Singurul loc real de enforcement e git-ul insusi, deci guard-ul traieste in `.git/hooks/` (`pre-commit`, `pre-push`, `pre-merge-commit`) si il instaleaza orchestratorul la etapa 0.

Hook-urile consulta **registrul de rulari**, nu un fisier-marker din proiect:

- fara o rulare activa pe acel repo, hook-ul e **complet inert** — commit-urile tale normale nu sunt atinse;
- cu o rulare activa si poarta inchisa, commit-ul si push-ul sunt blocate;
- poarta e legata de **branch-ul si repo-urile rularii** si **expira in 10 minute**: deschisa pentru `ticket/50-x`, nu autorizeaza un commit pe `main`;
- push-ul e permis doar catre branch-ul rularii — nu catre `main`, nu tag-uri;
- **merge-ul e blocat mereu**, inclusiv incercarea de a-l finaliza prin `git commit` dupa ce `pre-merge-commit` l-a refuzat.

Pipeline-ul NU suprascrie hook-uri existente (husky, lefthook): te avertizeaza si sare instalarea pentru acel repo — iar acolo guard-ul chiar nu e activ.

**Limite cunoscute:** `--no-verify` ocoleste orice hook; `gh pr merge` se decide pe server; iar comenzile care nu trec prin git (`gh repo delete`, editarea unui config, `git add`) nu sunt vazute deloc. E protectie anti-greseala, nu anti-sabotaj.

**Dezinstalare:** `PS hooks uninstall --run <id>`, sau sterge manual din `.git/hooks/` fisierele care contin linia `# dev-pipeline guard`. Pot ramane si instalate: fara o rulare activa sunt inerte.

O rulare intrerupta (crash, Ctrl+C) nu mai blocheaza commit-urile la nesfarsit: inregistrarea din registru are TTL pe heartbeat si expira singura.

## Diferente fata de varianta Claude Code

Acelasi pipeline exista si ca plugin Claude Code ([claude-dev-pipeline](https://github.com/zatbogdan99/claude-dev-pipeline)). Fluxul, rolurile, contoarele si scripturile sunt aceleasi. Difera ce poate impune fiecare platforma:

| | Codex | Claude Code |
| --- | --- | --- |
| Delegare | aleasa la fiecare rulare: nativ sau `codex exec` | tool-ul `Task`, mereu |
| Granita read-only | sandbox real (`exec`) / mutation guard (`native`) | absenta tool-urilor de scriere din definitia agentului |
| Forma verdictelor JSON | impusa structural, prin `--output-schema` | ceruta in prompt, validata dupa |
| Reviewer + securitate | in paralel (in `exec`) | secvential (hook-ul de captura scrie intr-un alias comun) |
| Acoperirea guard-ului | doar ce trece prin git: commit, push, merge | orice comanda, inainte sa ruleze: si `git checkout main`, si `gh pr close`, si scrierile in fisierele pluginului |

Pe scurt: Codex impune mai bine izolarea si forma raspunsurilor; Claude Code impune mai bine ce comenzi au voie sa ruleze.
