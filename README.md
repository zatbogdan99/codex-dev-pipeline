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

Un plugin Codex care reproduce conceptual un pipeline de dezvoltare multi-agent, cu bucle de retry:

```text
intake -> branch -> plan -> implement -> [review <-> fix, max 3 cicluri] -> verify
   -> daca verify pica prima data: inapoi la implement, o singura data
      (la reluare, bucla review <-> fix primeste un buget NOU de 3 cicluri)
   -> daca trece: Pull Request
   -> daca pica si a doua oara: scrie esecul in task, fara merge
```

Nu exista infrastructura externa: orchestrarea o face agentul principal (orchestratorul), care porneste cate un subagent izolat `codex exec` pentru fiecare pas de rationament (plan, implement, review, fix, verify) — read-only pentru plan/review/verify, workspace-write pentru implement/fix.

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
|       `-- skills/
|           `-- dev-pipeline/
|               `-- SKILL.md          # orchestratorul fluxului
`-- README.md
```

## Initializare la prima rulare

La prima rulare intr-un proiect nou, pluginul cauta `.dev-pipeline/project.md` in directorul curent. Daca nu exista, intreaba despre proiect (repo-uri, tehnologii, backlog, branch principal, comenzi de build si de test, optional guard-ul prin git hooks) si salveaza configuratia acolo. La rularile urmatoare citeste acel fisier direct.

La fiecare rulare, orchestratorul curata `.dev-pipeline/tmp/` de starea ramasa din rularile anterioare si scrie acolo fisierele de rol ale subagentilor (cu cai absolute), din sabloanele incluse in skill.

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

In modul prompt direct, pluginul redacteaza intai un task complet cu acceptance criteria, il salveaza in backlog si cere confirmarea ta inainte sa porneasca implementarea.

## Activare si dezactivare

Starea pluginurilor se tine in `~/.codex/config.toml`. Dupa schimbari de manifest sau skill, reinstaleaza pluginul si porneste o sesiune noua.

## Guard optional (git hooks)

Optional (intrebarea 10 din wizard / sectiunea Guard din `project.md`), pipeline-ul instaleaza in fiecare repo git hooks locale (`pre-commit`, `pre-merge-commit`, `pre-push`) care fac enforcement HARD in timpul rularii: commit/push blocate pana la pasul Done (poarta `DONE_GATE`), merge blocat mereu. Hook-urile sunt INERTE in afara unei rulari (markerul `.dev-pipeline/tmp/PIPELINE_ACTIVE` lipseste), deci commit-urile tale normale nu sunt atinse. Pipeline-ul NU suprascrie hook-uri existente (ex. husky) — in acel caz te avertizeaza si sare instalarea pentru acel repo.

Limite cunoscute: `gh pr merge` nu poate fi blocat local (se decide pe server), iar `git commit --no-verify` ocoleste hook-urile — e protectie anti-greseala, nu anti-sabotaj.

**Dezinstalare:** sterge din `.git/hooks/` fisierele care contin linia `# dev-pipeline guard`.

**Troubleshooting:** daca o rulare a fost intrerupta (crash, Ctrl+C) si a ramas `.dev-pipeline/tmp/PIPELINE_ACTIVE` pe disc, hook-urile raman active in acel proiect (commit blocat si in afara pipeline-ului). Sterge fisierul (sau tot `.dev-pipeline/tmp/`) — oricum orchestratorul curata `tmp/` la inceputul fiecarei rulari.

## Note

Limitele de tip "maxim 3 cicluri" si "o singura reluare" sunt instructiuni pentru agent, nu contoare hard implementate in cod extern. Exceptie, daca activezi guard-ul prin git hooks: interdictia de commit/push inainte de Done si de merge local devine dura. Separat, granita read-only vs write a subagentilor E dura oricum — o impune sandbox-ul `codex exec`.
