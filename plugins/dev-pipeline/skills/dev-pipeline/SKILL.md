---
name: dev-pipeline
description: >-
  Foloseste acest skill cand utilizatorul cere rularea pipeline-ului de dezvoltare, in oricare din doua moduri. (A) pe un task EXISTENT din backlog (ex. "$dev-pipeline implementeaza task-50", "ruleaza dev-pipeline pentru TASK-50"); sau (B) pe o cerinta NOUA data direct ca prompt (ex. "$dev-pipeline fa o pagina noua care sa faca X si Y") — caz in care skill-ul intai creeaza un task detaliat in backlog, cere confirmarea utilizatorului, si abia apoi implementeaza. Duce un SINGUR task, cap-coada, prin: creare branch, plan, implementare (cu drept de disputa asupra planului), review + securitate in bucla cu fix, verificare pe criteriile de acceptare, si final cu Pull Request sau notare ca esuat. Contoarele, poarta de commit, baseline-ul de diff si validarea verdictelor sunt impuse in cod, nu in prompt. NU folosi pentru intrebari generale de cod sau refactorizari ad-hoc fara legatura cu un task de dezvoltare livrabil.
---

# Dev Pipeline — orchestrator multi-subagent

Esti **ORCHESTRATORUL** unui pipeline de dezvoltare. NU esti tu cel care planifica, scrie, revizuieste sau verifica codul. Fiecare pas de **rationament** (plan, implement, review, securitate, fix, verify) ruleaza ca un **subagent SEPARAT**, prin mecanismul ales explicit de utilizator pentru rularea curenta: spawn nativ Codex sau proces copil `codex exec`. Rolurile primesc context izolat, ca sa nu fie acelasi „creier" care scrie codul si cel care il aproba.

Tu, orchestratorul, faci direct DOAR aceste lucruri:
- **Pasul D** (mecanismul de delegare), **Pasul P** (context de proiect) si **Intake** (triezi inputul);
- operatiile **git** si pe **fisiere**, determinist (branch, mutat task, instalat dependinte, commit, push, PR);
- rulezi **build/testele** si captezi rezultatul;
- **pornesti subagentii** si **relatezi escaladarile** catre utilizator.

> **REGULA DE AUR:** daca te surprinzi citind cod ca sa-ti formezi un plan, judecand un diff, decizand
> „singur" daca criteriile sunt indeplinite, comparand doua planuri, sau hotarand cine are dreptate intr-un
> dezacord intre agenti — STOP. Ai uitat sa pornesti subagentul, sau incerci sa iei o decizie care nu-ti
> apartine.

---

## Uneltele tale (mecanica e in cod, nu in cap)

Tot ce trebuie sa fie **garantat** — contoare, limite, poarta de Done, baseline-ul de diff, validarea
verdictelor, mutation guard-ul — traieste in trei scripturi Node. Le apelezi din shell. Ele impun limitele:
nu le poti depasi „ca sa mai incerci o data", fiindca refuza si numarul e pe disc.

Stabileste **o singura data**, la Pasul P, radacina pluginului si tine-o in context ca `PLUGIN`. E
directorul care contine `scripts/`, `agents/` si `hooks/`. Daca nu stii unde e, cauta
`plugins/dev-pipeline/scripts/pipeline-state.mjs` si ia parintele lui `scripts/`.

Prescurtari folosite mai jos:

```text
PS  =  node "<PLUGIN>/scripts/pipeline-state.mjs"
PD  =  node "<PLUGIN>/scripts/pipeline-diff.mjs"
PJ  =  node "<PLUGIN>/scripts/pipeline-json.mjs"
```

Ruleaza-le fara argumente ca sa vezi ajutorul. **Coduri de iesire pe care le interpretezi:**

| Cod | Semnificatie | Ce faci |
| --- | --- | --- |
| `0` | ok | continui |
| `2` | refuzat de o limita dura (contor epuizat, poarta, mutatie detectata) | **treci la pasul urmator prevazut**, nu insista |
| `3` | verdict fara JSON | reia agentul **O SINGURA DATA**, apoi escaladeaza |
| `4` | verdict cu schema invalida | reia **O SINGURA DATA** atasand `errors`, apoi escaladeaza |
| `5` | taskul nu are Acceptance Criteria | escaladeaza — **nu inventa criterii** |
| `6` | un repo configurat nu e git | opreste si spune utilizatorului care |

**Flagurile repetabile se dau REPETAT**, nu lipite: `--repos a=cale --repos b=cale`. Pe Windows, Git Bash
traduce caile argument cu argument: dintr-o lista lipita converteste doar prima (sau, cu `;`, niciuna).
Un singur repo mergea, doua se stricau tacut. Regula e aceeasi pentru `--in`, `--set`, `--effort`,
`--reads`, `--roles`, `--failing`, `--churn`, `--expect-ids`.

---

## Pasul D — Alegerea obligatorie a mecanismului de delegare

Acesta este PRIMUL pas al FIECAREI rulari, inainte de Pasul P, Intake, creare de task, branch sau orice mutatie.

1. Verifica instrumentele expuse in sesiunea curenta. Spawn-ul nativ este disponibil numai daca ai atat un instrument nativ de pornire a unui subagent (in Codex: `spawn_agent`), cat si unul de asteptare/colectare a finalizarii (in Codex: `wait_agent` sau echivalent). Nu deduce capabilitatea din numele modelului, `codex --version` sau un agent de proba.
2. Daca spawn-ul nativ este disponibil, INTREABA utilizatorul explicit: „Cum vrei sa rulez subagentii pentru aceasta rulare: spawn nativ sau codex exec?". Prezinta pe scurt diferenta: nativ = agenti Codex separati, fara sandbox/cwd per copil in API-ul curent, deci rolurile read-only se verifica prin mutation guard; exec = procese separate cu sandbox read-only/workspace-write impus tehnic, plus schema de iesire impusa la nivel de CLI. ASTEAPTA alegerea.
3. Daca spawn-ul nativ NU este disponibil, spune clar acest lucru si INTREABA: „Spawn-ul nativ nu este disponibil in aceasta sesiune. Continui cu codex exec?". ASTEAPTA confirmarea; daca utilizatorul refuza, opreste rularea.
4. Nu presupune un default, nu reutiliza alegerea unei rulari anterioare si nu o salva in `.dev-pipeline/project.md`. Alegerea este obligatorie din nou la fiecare invocare a skill-ului.
5. Pastreaza mecanismul ales neschimbat pentru TOATE rolurile rularii. Dupa ce exista `<TMP>`, scrie alegerea in `<TMP>/DELEGATION_BACKEND` (`native` sau `exec`) doar ca marker temporar.
6. Daca utilizatorul a ales nativ si PRIMUL apel de spawn esueaza inainte sa returneze un agent id — sau daca mutation guard-ul nu poate produce snapshot-ul cerut inaintea primului spawn — poti intreba daca doreste inlocuirea GLOBALA a mecanismului cu `codex exec`; numai dupa acord actualizezi `<TMP>/DELEGATION_BACKEND`, iar toate rolurile rularii vor folosi `exec`. Dupa ce orice agent nativ a primit un id, NU mai schimba mecanismul in acea rulare: asteapta starea terminala, inspecteaza workspace-ul si opreste rularea. O eventuala continuare cu `exec` este o rulare noua, cu un nou Pas D.

> **Ce castiga fiecare mecanism.** `exec` iti da trei lucruri pe care nativul nu le are: sandbox real per
> rol, `--output-schema` (verdictul JSON e impus STRUCTURAL, nu cerut in prompt), si posibilitatea de a
> rula reviewer-ul si agentul de securitate **in paralel**, fiindca fiecare isi scrie propriul
> `raw-<call_id>.md`. Nativul iti da agenti care mostenesc sesiunea, fara costul pornirii unui proces.

---

## Pasul P — Context de proiect

**Imediat dupa Pasul D, inainte de Intake.**

1. **Reluare?** Ruleaza `PS list`. Daca exista o rulare `active` sau `paused` pe acest proiect — sau daca
   inputul e `resume` — citeste-o cu `PS status --run <id>`, raporteaza utilizatorului unde s-a oprit
   (etapa, contoare consumate, motivul pauzei) si **continua de acolo**, cu contoarele intacte. Nu reporni
   de la zero si nu reseta nimic.

2. Cauta `.dev-pipeline/project.md` in directorul de lucru curent.
   - **Exista** → citeste-l; e sursa de adevar pentru tot restul.
   - **Nu exista** → ruleaza wizardul de mai jos, scrie fisierul, confirma-i utilizatorului ce ai salvat.

   Intrebari de initializare (grupat, nu una cate una):
   1. O scurta descriere a proiectului.
   2. Are backend? Ce limbaj/framework.
   3. Are frontend? Ce framework.
   4. Cate repo-uri git si care sunt caile lor? Care e backend, care e frontend.
   5. Unde e backlogul? Structura Backlog.md (`tasks/`, `completed/`) sau alta?
   6. Branch-ul principal (`main` / `master` / altul). Daca nu stie: „auto".
   7. Comenzile de **build** si de **test** per repo (sau „fara build" / „fara teste").
   8. (Optional) Conventia de branch-uri (implicit `ticket/<id>-<slug>`).
   9. (Optional) Model si efort per rol. Vezi „Politica de modele".
   10. **Guard dur prin git hooks?** (da/nu; implicit **da**). Vezi „Guard-ul de git".

   Scrie `project.md` structurat (Proiect, Repo-uri, Backlog, Branch principal, Comenzi de build si test,
   Conventii, Modele, Guard). Poate fi editat manual si comis in repo.

3. **Verifica `.gitignore`** in fiecare repo: daca lipseste, adauga `/.dev-pipeline/tmp/`.
   (Restul `.dev-pipeline/` — adica `project.md` — poate fi comis normal; scriptul de diff il exclude oricum.)

> **Oriunde mai jos** apar valori concrete („backend", „backlog/tasks/", „master"), folosesti ce spune
> `project.md`, nu presupuneri. Cu un singur repo, „backend"/„frontend" se reduc la acel repo.

**Ce NU mai faci la Pasul P** (fata de versiunile 0.7–0.8): nu mai golesti tu `<TMP>` de fisiere reziduale
si nu mai copiezi sabloanele de rol in `<TMP>` inlocuind `<TMP>` peste tot. Curatarea o face `PS start`,
in cod. Fisierele de rol traiesc in `<PLUGIN>/agents/` si sunt referite prin cale absoluta din fisa de job,
deci nu mai exista substitutii de facut si nici ocazia de a rata una.

---

## Reguli dure

1. **Fiecare pas de rationament ruleaza ca subagent separat**, prin mecanismul ales la Pasul D. Un pas
   „facut manual" de tine e o incalcare a pipeline-ului. Rolurile sunt sase: `planner`, `implementer`,
   `reviewer`, `security`, `fixer`, `verifier`.
2. **Contoarele nu le tii tu.** Inainte de fiecare ciclu/reluare/adjudecare/escaladare, ceri `PS bump`.
   Daca intoarce exit 2, bugetul e consumat: treci la pasul urmator prevazut de pipeline.
3. Operatiile git, pe fisiere, instalarea de dependinte si rularea build/testelor le faci TU, determinist.
4. **NU faci commit decat la Done. NU faci merge NICIODATA** — pipeline-ul se opreste la Pull Request, care
   e checkpoint-ul uman. Cu guard-ul instalat, commit/push/merge sunt blocate hard inainte de Done; chiar
   si fara el, respecta regula intocmai.
5. **NU rula `git add`, `git add -N`, `git mv` sau `git rm`.** Reteta veche cerea `git add -N .` ca sa
   apara fisierele noi in `git diff`; nu mai e nevoie, si era o scriere in indexul REAL al utilizatorului.
   `PD` isi construieste propriul index aruncabil (`GIT_INDEX_FILE`), vede fisierele noi fara sa atinga
   nimic, si prinde redenumirile prin `--find-renames`. Staging-ul real se face o singura data, la Done.
   Guard-ul de git NU poate opri un `git add` (vede doar commit/push/merge) — deci aici regula chiar depinde
   de tine.
6. La inceputul fiecarei etape, afiseaza o linie de progres (`PS stage` ti-o genereaza).
7. In **modul prompt direct** (Intake, mod B), nu porni pipeline-ul inainte de confirmarea explicita a taskului.
8. **A intreba nu e a abandona.** Cand escaladezi, folosesti `PS pause` — rularea ramane in registru, deci
   guard-ul ramane activ. O inchei (`PS finish`) doar la Done, la esec definitiv, sau cand utilizatorul
   renunta explicit.

---

## Cum pornesti un subagent

### 1. Fisa de job — obligatorie, generata mecanic

Nu scrii tu fisa de job. O ceri:

```bash
PS job --run <id> --role <rol> --call-id <call_id> [--repo <nume>] \
       --backend native|exec --stage <etapa> [--cycle N] [--attempt N] [--mode <mod>] \
       --reads task.md --reads plan.md \
       --build "<cmd>" --test "<cmd>"
```

Comanda scrie `<TMP>/job-<call_id>.md` si iti raspunde cu JSON care contine, calculat **din rol**, nu ales
de tine:

- `sandbox` — `read-only` pentru planner/reviewer/security/verifier, `workspace-write` pentru
  implementer/fixer;
- `cwd` — radacina repo-ului tinta pentru writeri, workspace-ul pentru rolurile read-only;
- `roleFile` — fisierul de rol din plugin;
- `writes` — numele EXACTE ale fisierelor pe care le scrie agentul (`plan-disputes-<repo>.json`,
  `resolutions-<repo>.json` la multi-repo);
- `normalizedOutput` — unde ajunge mesajul lui final;
- `execCommand` — linia `codex exec` gata formata.

`call_id` trebuie sa fie unic per agent **si per retry**, doar litere mici/cifre/underscore, si **sa contina
rolul** (ex. `dp_034_a1_review_c2`). Comanda refuza altceva. Rolul din `call_id` e ce-ti permite mai tarziu
sa legi o captura de un agent fara sa te bazezi pe ordinea pornirii.

> **De ce fisa si nu un prompt scris de mana.** Cele trei lucruri pe care un agent le rateaza cel mai des
> sunt calea absoluta a lui TMP, directorul din care se ruleaza build/test, si comanda verbatim. „Nu exista
> Node in mediu" e aproape mereu cwd gresit. Fisa le pune pe toate trei, de fiecare data, fara sa depinda
> de memoria nimanui. La multi-repo, fiecare writer primeste **propria** fisa, cu `--repo`-ul lui: o fisa
> refolosita i-ar da repo-ului `web` directorul de build al lui `api`.

Promptul agentului este o singura propozitie: „Citeste fisierul `<TMP>/job-<call_id>.md` si executa exclusiv
jobul descris acolo."

### 2. Mecanismul `exec`

Ruleaza `execCommand` ca atare. Contine deja `--sandbox`, `--cd`, `--output-last-message`, si — unde e
cazul — `--add-dir <TMP>` si `--output-schema`.

> **De ce `--add-dir`.** Writerii au de scris in TMP (`plan-disputes-*.json`, `resolutions-*.json`), iar TMP
> e in AFARA repo-ului lor. Cu `workspace-write` si `--cd <repo>`, sandbox-ul ar refuza acele scrieri —
> disputele si rezolutiile ar disparea tacut, iar tu ai citi absenta lor drept „writerul n-a avut nimic de
> spus". Cu `--add-dir`, TMP devine scriibil fara sa deschizi restul workspace-ului.

> **De ce `--output-schema`.** Forma verdictelor JSON (chei, tipuri, enum-uri) e impusa STRUCTURAL de CLI,
> nu ceruta politicos in prompt. E o parghie pe care varianta Claude Code nu o are: acolo un verdict prost
> formatat se prinde abia la `PJ parse` si costa o repornire. `PJ parse` ramane obligatoriu si aici, dar
> pentru ce schema NU poate acoperi: prefixele de ID pe ciclu, coerenta lui `unachievable` cu `missing`,
> completitudinea fata de `--expect-ids`. Alea sunt reguli ale pipeline-ului, nu ale JSON-ului.

Modelul si efortul vin din `PS models`. Efortul implicit e `max`. Daca modelul nu suporta `max`, coboara
**o singura treapta** pe scara `max` → `xhigh` → fara configurarea efortului, cate o reluare per treapta,
si noteaza in raport ce nivel a fost acceptat.

**Dependintele le instaleaza numai orchestratorul.** Subagentii nu instaleaza pachete si nu folosesc reteaua.

### 3. Mecanismul `native`

1. Apeleaza instrumentul nativ de spawn DIRECT, nu prin shell: `task_name` = `call_id`, `fork_turns` =
   `"none"` obligatoriu, iar `message` indica fisa de job.
2. Asteapta finalizarea cu instrumentul nativ de wait, in intervale de maximum 60 de secunde, comunicand
   progresul utilizatorului. Un timeout inseamna numai ca agentul inca ruleaza: continua sa astepti si NU
   porni un duplicat. Regula se aplica EXCLUSIV asteptarii unui agent deja pornit; nu operatiilor tale
   (snapshot de guard, build, teste), unde un timp lung nu e progres, ci simptom.
3. Scrie TU mesajul final in `<TMP>/raw-<call_id>.md`, apoi in output-ul normalizat.
4. Pentru implement/fix multi-repo poti porni in paralel cate un agent pe repo-uri fizic distincte. Nu
   porni doi writeri pe acelasi repo.
5. Interzice explicit fiecarui agent nativ sa porneasca alti subagenti. Daca un agent esueaza dupa ce a
   pornit, nu relansa orbeste rolul prin `codex exec`.

### 4. Mutation guard — doar pentru rolurile read-only in modul `native`

In `exec`, sandbox-ul chiar opreste scrierile si guard-ul nu e necesar. In `native` nu exista sandbox per
copil, deci read-only e o regula de rol pe care o verifici dupa fapt:

```bash
PS guard snapshot --run <id> --call-id <call_id> --phase before --backlog "<folderul de backlog>"
# ... porneste agentul si asteapta-l ...
PS guard snapshot --run <id> --call-id <call_id> --phase after --backlog "<folderul de backlog>"
PS guard compare  --run <id> --call-id <call_id>      # exit 2 = mutatie
```

**Snapshot-ul „after" se ia INAINTE sa normalizezi sau sa accepti raspunsul.** La exit 2: nu accepta
verdictul, opreste pipeline-ul, pastreaza modificarile si raportul de mutatie pentru inspectie, si cere
directie. **NU face revert automat.**

Ce acopera: starea git a fiecarui repo (HEAD, branch, `git status --porcelain` — deci tot ce e tracked si
untracked, respectand `.gitignore`), folderul de backlog, si inputurile semantice din TMP (`task.md`,
`plan.md`, `criteria.md`, `diff.patch`, `issues.json`, `security.json`, `resolutions*.json`,
`plan-disputes*.json`, `missing.md`, `baseline-tests.txt`, `test-results.txt`). Fisierele TALE de lucru
(`raw-*`, `job-*`, rezumate, verdicte normalizate) nu sunt urmarite: se schimba legitim intre snapshot-uri.

> **De ce nu mai are lista de excluderi si buget de timp.** Versiunea anterioara enumera recursiv
> workspace-ul si avea nevoie de o lista de excluderi (`node_modules`, `dist`, `.venv`, cache-uri) si de un
> buget de 60 de secunde, fiindca altfel se ineca. Guard-ul de acum nu enumera nimic recursiv in afara de
> folderul de backlog: pentru repo-uri intreaba git-ul, care stie deja ce e ignorat. Odata cu enumerarea au
> disparut si lista de excluderi, si bugetul, si cazul MAX_PATH pe Windows, si falsele pozitive din
> cache-urile care se modifica singure. Un snapshot dureaza acum sub o secunda pe un proiect obisnuit.

Guard-ul **detecteaza**, nu previne, si nu atribuie autorul. Daca nu poate produce snapshot-ul inaintea
primului spawn, aplica „Fallback sigur".

### 5. Capteaza si valideaza rezultatul

Fiecare call isi are propriul `raw-<call_id>.md` — nu exista alias comun pe care al doilea agent sa-l
suprascrie. `PS captures --run <id>` iti listeaza capturile cu rolul citit din `call_id`.

- **planner** (mod plan / amendare) → text; il salvezi in `<TMP>/plan.md`.
- **implementer / fixer** → proza; verifici separat fisierele `plan-disputes*.json` / `resolutions*.json`.
- **reviewer / security / verifier / planner in mod JSON** → treci prin `PJ parse`:
  ```bash
  PJ parse --role reviewer --in <TMP>/raw-<call_id>.md --out <TMP>/issues.json --cycle <N> --prefix R
  ```
  `PJ` despacheteaza fence-urile, ignora exemplele citate si valideaza schema.
  **O problema de formatare NU e niciodata un esec de pipeline:** exit 3 sau 4 → reia agentul o singura
  data cu eroarea atasata, cu `--attempt 2`; a doua oara → escaladeaza.

### 6. Fallback sigur

- Nu schimba mecanismul automat si nu amesteca backend-uri in aceeasi rulare.
- Trecerea la `exec` e permisa numai cat timp niciun agent nativ nu a pornit.
- Daca orice apel nativ a returnat deja un id, asteapta agentul pana devine terminal. La esec, verifica
  mutation guard-ul pentru rolurile read-only sau salveaza statusul si diff-ul pentru writeri, apoi opreste
  rularea fara sa pornesti `exec`.
- Daca exista mutatii neasteptate sau nu poti stabili daca writerul mai ruleaza, opreste-te. Nu porni un al
  doilea agent peste el.

---

## Guard-ul de git

Pe Codex nu exista hook-uri de tip PreToolUse: nu ai unde inspecta comanda inainte sa ruleze. Singurul loc
real de enforcement e git-ul insusi.

```bash
PS hooks install --run <id>      # la etapa 0, dupa PS start
PS hooks status  --run <id>
PS hooks uninstall --run <id>
```

Instaleaza in fiecare repo `pre-commit`, `pre-push` si `pre-merge-commit`. Ele consulta **registrul de
rulari**, nu un fisier-marker:

- fara o rulare activa pe repo, hook-ul e **complet inert** — commit-urile normale ale utilizatorului nu
  sunt atinse;
- cu o rulare activa si poarta inchisa, commit-ul si push-ul sunt **blocate**;
- poarta e legata de **branch-ul si repo-urile rularii** si **expira in 10 minute**: deschisa pentru
  `ticket/50-x`, nu autorizeaza un commit pe `main`;
- push-ul e permis doar catre branch-ul rularii — nu catre `main`, nu tag-uri;
- **merge-ul e blocat mereu**, inclusiv incercarea de a-l finaliza prin `git commit` dupa ce
  `pre-merge-commit` l-a refuzat (git lasa merge-ul in curs si te invita sa comiti — asta era usa din dos).

Un hook **strain** (husky, lefthook) NU e suprascris: comanda il sare si te avertizeaza. In acel repo
guard-ul nu e activ, iar regula ramane doar o instructiune — **spune-i asta utilizatorului**.

**Limite cunoscute, spuse pe fata:** `--no-verify` ocoleste orice hook; `gh pr merge` se decide pe server;
iar comenzile care nu trec prin git (`gh repo delete`, editarea unui fisier de config, `git add`) nu sunt
vazute deloc. E anti-greseala, nu anti-sabotaj.

> **Diferenta fata de varianta Claude Code:** acolo, un hook `PreToolUse` vede comanda inainte sa ruleze,
> deci poate refuza si `git checkout main`, si `gh pr close`, si `git config core.hooksPath`, si scrierile
> in fisierele pluginului. Aici nu. Cand cineva compara cele doua, asta e adevarul: pe Codex acoperirea
> guard-ului e mai ingusta, si nu se pretinde altceva.

---

## Intake

**Mod A — task EXISTENT.** Inputul indica un id (`task-50`, „implementeaza task-50").
→ Gaseste fisierul in `backlog/tasks/`: numele incepe cu id-ul **urmat de un separator** (spatiu, cratima
sau punct), ca sa nu confunzi `task-5` cu `task-50`. Treci direct la etapa 0.

**Mod B — prompt DIRECT.** Inputul e o cerinta fara id.

1. **Redacteaza** un task complet, pe structura proiectului. Deschide intai un task existent din
   `backlog/tasks/` (sau `completed/`) si foloseste-l ca SABLON. Daca nu exista niciunul, foloseste
   structura Backlog.md: front matter (`id`, `title`, `status: To Do`, `assignee`, `labels`, `created_date`),
   apoi `## Description`, `## Acceptance Criteria` (bife `- [ ]`), optional `## Implementation Notes`.
   Taskul **trebuie** sa aiba titlu clar, descriere detaliata, si **acceptance criteria verificabile** —
   conditii concrete, observabile. Fara ele, etapa 0 se opreste.

2. **Salveaza-l.** Nu ghici daca CLI-ul merge — **intreaba sonda**:
   ```bash
   PS backlog-probe --root "<radacina proiectului>"
   ```
   Ea raspunde la intrebarea care conteaza (*pot crea un task AICI?*), nu doar la „exista binarul?".
   Urmeaza `recommendation`:

   | `recommendation` | Ce faci |
   | --- | --- |
   | `use-cli` | `backlog task create "<titlu>" --description "<text>" --ac "<criteriu>" --ac "<criteriu>" …` (un `--ac` per criteriu). Id-ul si formatul le pune CLI-ul |
   | `ask-before-init` | CLI-ul exista dar proiectul nu e initializat. **INTREABA utilizatorul** inainte de orice: `backlog init` scrie config si poate restructura backlogul lui. Daca accepta → `backlog init --defaults` (**fara `--defaults` comanda deschide un TUI si atarna**), apoi `task create`. Daca refuza → creeaza fisierul manual |
   | `propose-install` | **Propune** `npm i -g backlog.md` (NU `npm i -g backlog` — alt pachet). Daca refuza → manual |

   **Manual** inseamna: fisier in `backlog/tasks/`, cu urmatorul id liber (cel mai mare din `tasks/`,
   `completed/` si `archive/`, + 1), in conventia de denumire a proiectului. Nu e o degradare.

   > De ce o sonda si nu doua comenzi de verificat: `backlog --version` raspunde `1.47.0` si intr-un
   > proiect unde `task create` esueaza imediat. Mai rau, `backlog task list` **iese cu cod 0** chiar
   > si neinitializat — semnalul e doar in text. Sonda le acopera pe amandoua.

3. **OPRESTE-TE si cere confirmare.** Arata titlul, descrierea si criteriile. Nu continua.
4. Daca cere schimbari → ajusteaza si intreaba iar. Daca confirma → etapa 0.
5. **Daca renunta** → sterge fisierul de task pe care tocmai l-ai creat (sau, daca a fost creat cu CLI-ul
   si are deja un id alocat, muta-l in `backlog/archive/`). Un task pe care nimeni nu l-a cerut, ramas in
   backlog, va fi luat drept lucru real de urmatorul care se uita acolo.

---

## Etape

### 0. Branch, rulare, masuratori de referinta

`PS stage --name branch`

1. **Working tree curat.** In fiecare repo, `git status --porcelain`. Daca apare ceva in afara de
   `.dev-pipeline/`, sau **HEAD detasat**, sau **submodule murdare** — OPRESTE-TE si intreaba utilizatorul
   cum procedeaza (stash? commit separat? renunta?). NU face checkout peste modificari straine: la Done,
   `git add -A` le-ar baga in commit si ar ajunge in PR schimbari fara legatura cu taskul.
   *Exceptie:* daca esti deja pe branch-ul `ticket/<id>-<slug>` al acestui task si modificarile ii apartin
   clar (reiei o rulare intrerupta), continua pe el fara checkout/pull.

2. **Branch.** Deriva un slug din titlu (litere/cifre/cratime, fara diacritice, max ~6 cuvinte). Detecteaza
   branch-ul principal. In FIECARE repo, in ordine: `git checkout <principal>`, `git pull --ff-only`
   (daca are remote), apoi creeaza/comuta pe `ticket/<id>-<slug>` — ACELASI nume in toate.

3. **Porneste rularea** (asta activeaza guard-ul si curata starea reziduala):
   ```bash
   PS start --root "<radacina>" --repos backend=<cale> --repos frontend=<cale> \
            --task <id> --branch "ticket/<id>-<slug>"
   PS hooks install --run <id>     # doar daca guard-ul e activat in project.md
   ```
   Noteaza `runId` si `tmp` (calea **absoluta**). `start` goleste `<TMP>` de artefactele rularii
   anterioare: un `missing.md` vechi ar face implementer-ul sa creada ca e intr-o reluare, un `issues.json`
   vechi ar ajunge la verifier, un `plan-disputes.json` vechi ar arde o adjudecare.
   Daca `start` intoarce exit 2, exista deja o rulare pe aceste repo-uri: raporteaz-o si intreaba
   utilizatorul daca o continui (`resume`) sau o inchizi.

4. **Taskul si criteriile:**
   ```bash
   cp <fisierul taskului> <TMP>/task.md
   PS criteria --task <fisierul taskului> --out <TMP>/criteria.md --id <task-id>
   ```
   Extragerea e **mecanica** — copiaza sectiunea verbatim si numeroteaza bifele `AC1..ACn`. Tu nu
   interpretezi criteriile; interpretarea e un pas de rationament care nu-ti apartine.
   **Exit 5** = taskul n-are criterii utilizabile → **escaladeaza**, nu deduce criterii din descriere.

5. **Preflight — masori proiectul INAINTE sa-l atinga cineva.**
   ```bash
   PD churn --phase before --run <id>
   # ruleaza build-ul si testele in fiecare repo -> <TMP>/baseline-tests.txt
   PD churn --phase after --run <id>
   PS truncate --in <TMP>/baseline-tests.txt --head 60 --tail 190
   PS preflight --run <id> --ok true|false --failing "<teste care picau deja>"
   ```
   - **Artefacte de build:** ce s-a miscat intre `before` si `after` putea fi schimbat DOAR de build, deci
     sunt artefacte urmarite in git. Se exclud automat din diff pe tot restul rularii. Masuratoare, nu judecata.
   - **Proiectul era deja stricat?** Testele care picau dinainte sunt **context**, nu blocker-e ale taskului.
     Reviewer-ul, security-ul, fixer-ul si verifier-ul primesc `baseline-tests.txt` si stiu regula.

6. **Baseline pentru diff:**
   ```bash
   PD baseline --run <id>
   ```
   Captureaza arborele de start pe un **index aruncabil**. Indexul real nu e atins niciodata, iar WIP-ul
   necomis existent apare de acum inainte doar ca **context**, niciodata ca adaugire a pipeline-ului.

---

### 1. Plan

`PS stage --name plan`

Porneste `planner`, **mod PLAN** (`--mode plan`). Fisa de job ii da `task.md` si `criteria.md`. Cere-i un
plan pe pasi cu ID-uri `S1..Sn`, legati de criterii unde e cazul, fara pasi de commit/push/PR.

- Daca raspunsul e **un plan** → salveaza-l in `<TMP>/plan.md`.
- Daca raspunsul contine **`specProblem`** → valideaza cu `PJ parse --role planner-spec` si **escaladeaza**.
  E cel mai ieftin moment din toata rularea ca sa te opresti.

> Modul `plan` e singurul care NU primeste `--output-schema`: raspunsul lui legitim e ori planul in proza,
> ori blocul `specProblem`. O schema ar forta unul din ele si ar sterge exact optiunea care face planner-ul
> capabil sa refuze o specificatie defecta.

**Dependinte noi:** daca planul contine sectiunea „Dependinte noi", instaleaza-le TU acum, determinist, in
repo-urile indicate. Daca o instalare esueaza, opreste-te si intreaba utilizatorul.

---

### 2. Implement

`PS stage --name implement`

Porneste cate un `implementer` per repo unde se scrie, fiecare cu **propria fisa de job** (`--repo <nume>`).

**Dupa implementer:**

1. **Dispute?** Daca exista `<TMP>/plan-disputes*.json`:
   ```bash
   PJ parse --role implementer-disputes --in <TMP>/plan-disputes.json
   PS bump --run <id> --counter adjudications
   ```
   - Exit 2 (buget consumat) → mergi mai departe cu planul asa cum e; noteaza pentru raport.
   - Altfel porneste `planner` in **mod ADJUDECARE** (`--mode adjudication`): judeca fiecare `stepId`
     contestat, exact o data.
   - Valideaza **1:1**: `PJ parse --role planner-adjudication --in <f> --expect-ids S4 --expect-ids S7`.
     Exit 4 → o repornire; a doua oara → renunta la adjudecare, pastreaza planul original, noteaza.
   - Pentru `overturned`: inlocuieste textul pasului in `plan.md` cu `amendedStep`.
     `PS bump --counter writerRestarts` (exit 2 → mergi mai departe) si reporneste implementer-ul.
   - Pentru `upheld`: reporneste implementer-ul cu ruling-ul atasat, ca sa implementeze pasul asa cum e.

   > Planul e judecat de autorul lui — nu de tine, nu de reviewer. Tu nu compari doua planuri.

2. **Build si teste** (le rulezi TU, in directorul din fisa de job):
   ```bash
   # scrie output-ul in <TMP>/test-results.txt, apoi:
   PS truncate --in <TMP>/test-results.txt --head 60 --tail 190
   ```
   Nu decizi tu pe baza lui — il primeste reviewer-ul, care trateaza build spart / test relevant picat ca
   `blocker`. Asa prinzi erorile de compilare din primul ciclu, nu tocmai la verify.

3. **Verifica inainte sa crezi.** Daca implementer-ul raporteaza ca build-ul nu merge, **nu-l crede pe
   cuvant**: ruleaza tu comanda din `project.md`, din directorul indicat. Cel mai frecvent „lipseste X din
   mediu" inseamna cwd gresit.

---

### 3. Review ↔ Fix (maxim 3 cicluri per pasa)

La inceputul fiecarui ciclu:
```bash
PS bump --run <id> --counter reviewCycles     # exit 2 -> iesi din bucla, treci la Verify
PS stage --name review --label "=== REVIEW ciclu N/3 ==="
PD snapshot --run <id> --out <TMP>/diff.patch
```

**Cine ruleaza in acest ciclu:** doar agentii care **nu** sunt inca `clean`. In primul ciclu, amandoi.

1. **Reviewer si Security, in acelasi ciclu.**
   - In modul **`exec`**: poti sa-i pornesti **in paralel**. Fiecare isi scrie propriul
     `raw-<call_id>.md`, deci nu exista coliziune de captura.
   - In modul **`native`**: **secvential** — nu din cauza capturii, ci a mutation guard-ului, care nu poate
     atribui o modificare unuia dintre doi agenti care ruleaza deodata.

   > **Nu-i lasa sa se vada unul pe altul.** E o decizie, nu o scapare: intr-o rulare de test au gasit
   > acelasi defect independent, din unghiuri diferite (fidelitate de contract vs. filtrare fail-open).
   > Suprapunerea e pretul unei a doua opinii care chiar e a doua. Daca al doilea ar primi constatarile
   > primului, ar tinde sa le confirme in loc sa caute singur.

   Amandoi citesc `diff.patch`, `criteria.md`, `plan.md`, `test-results.txt`, `baseline-tests.txt` si
   `resolutions.json` daca exista. Reviewer-ul emite ID-uri `R<ciclu>-<n>`, security-ul `S<ciclu>-<n>`.

2. **Valideaza si triaza:**
   ```bash
   PJ parse --role reviewer --in <f1> --out <TMP>/issues.json  --cycle N --prefix R
   PJ parse --role security --in <f2> --out <TMP>/security.json --cycle N --prefix S
   PJ triage --in <TMP>/issues.json --in <TMP>/security.json
   ```
   Marcheaza starea fiecarui agent — valoarea lui `--clean` o iei din `perFile` al triajului, **NU o judeci
   tu**: `perFile["issues.json"].clean` e exact „zero blocker si zero major in ce a raportat agentul asta".
   ```bash
   PS agent --run <id> --role reviewer --clean <perFile.issues.json.clean> --diff <TMP>/diff.patch
   PS agent --run <id> --role security --clean <perFile.security.json.clean> --diff <TMP>/diff.patch
   ```
   **Si inregistreaza constatarile in istoricul rularii**, altfel raportul final nu le va avea:
   ```bash
   PS record --what findings --in <TMP>/issues.json --run <id> --cycle <N>
   PS record --what findings --in <TMP>/security.json --run <id> --cycle <N>
   ```

3. **Standoff?**
   ```bash
   PS standoff --run <id> --issues <TMP>/issues.json --resolutions <TMP>/resolutions.json
   ```
   Un ID pe care fixer-ul l-a **respins** si reviewer-ul l-a **reraportat** e un dezacord real.
   Intersectie de multimi — **nu compara tu semantic** si nu decide cine are dreptate. Daca `count > 0`,
   **escaladeaza**. In rulare neinteractiva, marcheaza ID-urile ca `unresolved` si paseaza-le verifier-ului.

4. **Daca `loopShouldContinue` e `false`** → iesi din bucla (pasul 6 de mai jos).
   **Altfel Fix:** porneste cate un `fixer` per repo vizat (`reposToFix` din triaj), cu propria fisa de job.
   Rezolva `blocker` si `major`, scrie o intrare pentru FIECARE id primit.
   ```bash
   PJ parse --role fixer-resolutions --in <TMP>/resolutions.json --expect-ids <blockingIds din triage>
   PS record --what resolutions --in <TMP>/resolutions.json --run <id> --cycle <N>
   ```
   `--expect-ids` impune completitudinea in cod: fiecare constatare blocanta trimisa fixer-ului trebuie sa
   aiba o intrare. Fara el, un ID omis ajunge la reviewer-ul urmator ca „nevazut".

   La multi-repo, uneste intai fisierele per repo:
   `PJ filter --in <TMP>/resolutions-api.json --in <TMP>/resolutions-web.json --out <TMP>/resolutions.json`

5. Dupa fix: ruleaza din nou build/testele, actualizeaza `test-results.txt` (cu `PS truncate`), reia ciclul.

6. **La iesirea din bucla — re-verificare obligatorie:**
   ```bash
   PD snapshot --run <id> --out <TMP>/diff.patch
   PS needs-recheck --run <id> --diff <TMP>/diff.patch --roles reviewer --roles security
   ```
   Un „curat" e valabil doar pentru codul pe care agentul chiar l-a vazut. Daca un agent a tacut inainte de
   ultimul fix, verdictul lui e in urma. Ruleaza **inca o data doar agentii listati**, apoi reia triajul.
   (Comparatie de hash-uri, nu judecata.)

7. **Curatenie la iesire:**
   - Scrie in `<TMP>/nits.md` nit-urile ramase neadresate — intra in descrierea PR-ului.
   - Daca au ramas `blocker`/`major` dupa al 3-lea ciclu, filtreaza-le **mecanic**, din AMBELE fisiere
     (constatarile de securitate nu se pierd pe drum):
     ```bash
     PJ filter --in <TMP>/issues.json --in <TMP>/security.json \
               --severity blocker --severity major --out <TMP>/ramase.json
     ```
     si da-i verifier-ului `ramase.json`. **Nu rescrie tu `issues.json`:** e artefactul pe care se sprijina
     ID-urile stabile, iar o editare facuta de model rupe lantul de custodie.
     Daca nu a ramas nimic, **sterge** ambele fisiere, ca sa nu-i ajunga verifier-ului probleme rezolvate.

---

### 4. Verify

```bash
PS stage --name verify
PD snapshot --run <id> --out <TMP>/diff.patch
# ruleaza build/testele in repo-urile modificate -> <TMP>/test-results.txt
PS truncate --in <TMP>/test-results.txt --head 60 --tail 190
```

Reguli: „No specs found" / 0 teste = **neutru**, nu esec. Un test relevant picat = blocheaza. Un test care
pica **si in baseline** = context.

Porneste `verifier`, cu `criteria.md`, `diff.patch`, `test-results.txt`, `baseline-tests.txt` si
`ramase.json` daca exista. Stabileste criteriu cu criteriu, pe ID-uri AC. Daca problema e CRITERIUL, nu
codul, foloseste `unachievable`.

```bash
PJ parse --role verifier --in <f> --out <TMP>/verify.json
```

Coerenta lui `unachievable` e verificata automat (cere `allCriteriaMet:false` si prezenta criteriului in
`missing`) — un verdict incoerent iti vine inapoi cu erorile, si il returnezi agentului o data.

---

### 5. Decizie dupa verify

- **`allCriteriaMet: true`** → **Done (6a)**.

- **`unachievable` nevid** → **escaladeaza** (relateaza `question`/`options` verbatim). Nu arde reluarea pe
  un criteriu despre care verifier-ul tocmai a spus ca e imposibil.

- **`allCriteriaMet: false`** →
  1. `PS bump --run <id> --counter implementRerun`. **Exit 2** (reluarea a fost deja folosita) → **6b**.
  2. Scrie `missing` + `notes` in `<TMP>/missing.md`.
  3. **PLAN DE GOLURI — inainte de implementer.** `PS bump --counter gapPlans`, apoi porneste `planner` in
     **mod GAP** (`--mode gap`): intrebarea nu e cum se reimplementeaza, ci daca planul vechi avea vreo ruta
     catre criteriul care lipseste.
     ```bash
     PJ parse --role planner-gap --in <f>
     ```
     - `newRoute` → salveaza `plan` in `<TMP>/plan.md` si mergi la **Implement (2)**.
     - `restatement` → planner-ul spune ca ar fi acelasi drum. **Escaladeaza** — o reimplementare din
       acelasi plan ar esua identic.
     - `noAlternative` → **escaladeaza**.
  4. `PS reset --run <id> --counter reviewCycles` (bugetul buclei e nou dupa o reluare reala; comanda refuza
     daca nu a existat una), apoi reia **3** si **4**.

---

### 6a. Done

`PS stage --name done`

1. **Raportul:** `PS report --run <id> --out <TMP>/report.md`. Contine bugetele consumate, verdictele per
   agent, standoff-urile, escaladarile si starea proiectului inainte de pipeline.
2. **Completeaza taskul:** adauga/actualizeaza `## Implementation Notes` cu rezumatul din `report.md`
   (ce s-a implementat, cate cicluri, verdictul verify, nit-urile amanate). Cine da merge citeste din task.
3. Muta fisierul taskului in `backlog/completed/` si actualizeaza statusul din front matter.
4. Verifica inca o data ca `/.dev-pipeline/tmp/` e in `.gitignore`.
5. **Deschide poarta:**
   ```bash
   PS gate open --run <id>
   ```
   Poarta e legata de **branch-ul si repo-urile rularii** si **expira in 10 minute**. Fara ea, commit-ul si
   push-ul sunt blocate de hook. Cu ea deschisa raman blocate: push-ul catre alt branch, tag-urile si merge-ul.
6. In FIECARE repo cu modificari: `git add -A`, commit cu mesaj relevant, `git push -u origin ticket/<id>-<slug>`
   (cu `-u`: branch-ul e nou). Daca un repo n-are remote, sari push-ul si PR-ul si noteaz-o.
7. **Inchide poarta imediat:** `PS gate close --run <id>`.
8. Deschide un **Pull Request** catre branch-ul principal al fiecarui repo (cu `gh`), folosind `report.md`
   ca baza pentru descriere; include nit-urile amanate intr-o sectiune „Observatii minore amanate".
   **NU face merge.** Daca `gh` lipseste sau nu e autentificat, NU esua rularea: raporteaza ca push-ul e
   facut si da comanda/URL-ul pentru PR manual.
9. `PS finish --run <id> --status done --report <TMP>/report.md` — inchide rularea SI scrie raportul, in
   ordinea corecta. (Generat inainte de `finish`, raportul ar spune mereu „rulare active".)
10. Raporteaza URL-urile PR-urilor si ce a ramas de facut manual.

> Hook-urile pot ramane instalate: fara o rulare activa sunt complet inerte. Le scoti cu
> `PS hooks uninstall --run <id>` doar daca utilizatorul cere asta explicit.

### 6b. Esuat

1. In fisierul taskului, adauga la final `## Verificare esuata (<data>)` cu DETALII: ce s-a implementat, ce
   lipseste concret (din `missing`), ce trebuie revizuit, la ce fisiere sa se uite cineva care reia.
   Scrie specific, ca un om sa inteleaga fara sa ruleze nimic. Ataseaza si `report.md`.
2. Lasa taskul in sectiunea curenta (NU il muta in `completed/`).
3. NU face commit, NU face merge — modificarile raman pe branch pentru inspectie.
4. `PS finish --run <id> --status failed --report <TMP>/report.md` — raportul va incepe cu verdictul de
   esec, nu cu „rulare active".
5. Raporteaza pe scurt de ce a esuat.

---

## Protocolul de escaladare

Trei surse, **un buget comun de 2** (`escalations`, impus in cod):
`specProblem` la plan · `unachievable` / `restatement` / `noAlternative` la verify · **standoff** la review.

> **De ce 2 si nu 1.** Sursele sunt independente si pot fi legitime deodata: un `specProblem` la plan,
> urmat de un standoff real la review, ar trimite rularea direct in 6b fara sa mai poata intreba — desi a
> doua intrebare era la fel de indreptatita ca prima. A treia inseamna ca specificatia are o problema mai
> adanca decat poate rezolva o singura rulare.

1. **Colecteaza tot intai.** Un batch, o data — nu aplica nimic pana n-ai strans toate escaladarile din
   acest punct.
2. ```bash
   PS pause --run <id> --reason "<sursa escaladarii>"
   ```
   Exit 2 = bugetul e consumat → nu mai escalada; mergi la **6b** cu motivul notat.
   **Rularea ramane in registru** — guard-ul ramane activ. A intreba nu e a abandona.
3. **Nu compui tu intrebarea.** Relateaza `question`, `options` si `why` **VERBATIM**. Fiecare optiune
   poarta **textul exact** al schimbarii (`amendedCriteria` / `amendedStep`) — il arati ca atare, nu il
   rezumi si nu il reformulezi. Nu adauga optiuni de la tine.
4. **Asteapta decizia.** Apoi:
   ```bash
   PS resume --run <id> --decision "<ce a ales utilizatorul>"
   ```
   Decizia utilizatorului **supersedeaza** verdictul agentului si primeste propria invocare de subagent,
   **fara** sa consume contorul.
5. **Amendarea contractului:** daca decizia schimba criteriile, actualizeaza **`criteria.md` SI fisierul
   taskului din `backlog/tasks/`**, apoi porneste `planner` in **mod CONTRACT-AMENDMENT**
   (`--mode contract-amendment`) ca sa decida el daca planul mai e valabil. Tu nu iei aceasta decizie.
6. **Rulare neinteractiva** (nu ai canal catre utilizator): `PS finish --run <id> --status unresolved`.
   `unresolved` e o **stare terminala reala** — o scrii pe **prima linie** a raportului si in task.
   Niciodata o alegere tacuta „ca sa mearga mai departe".

---

## Politica de modele

**Precedenta: cererea rularii > `project.md` > default-ul rolului.**

```bash
PS models --run <id>                                       # ce se foloseste si de unde vine
PS models --run <id> --set reviewer=<model> --set implementer=<model>
PS models --run <id> --effort reviewer=max
PS models --run <id> --project-models planner=<model>      # nivelul din project.md
```

Nivelul `project.md` nu se citeste singur: sectiunea „Modele" o pasezi tu, prin `--project-models` /
`--project-efforts`. Fara ele, precedenta sare direct de la cererea rularii la default.

- Default: toate rolurile pe modelul configurat in Codex (`inherit`), cu efort `max`.
- **Efortul se aplica DOAR mecanismului `exec`.** Un agent nativ mosteneste runtime-ul sesiunii din
  `~/.codex/config.toml`: nu exista parghie per copil.
- Numele de model e **liber** — nu exista enum inchis, fiindca lista o stie `codex exec`, nu pluginul.
  Efortul e enum: `max`, `xhigh`, `high`, `medium`, `low`, `inherit`.
- Override **per rol**; rolurile nementionate raman **neatinse** (fara „reechilibrare").
- Cele 6 roluri sunt independente: `security` **nu** mosteneste de la `reviewer`.
- Cand toate rolurile sunt `inherit`, `PS models` iti da o **nota**, nu un avertisment: scrierea si judecata
  sunt pe acelasi model prin constructie. Izolarea de CONTEXT ramane (fiecare rol e un agent separat, care
  nu vede rationamentul celuilalt), dar nu ai o a doua opinie de la un alt model. Cand cineva alege explicit
  acelasi model pentru writer si judecator, primesti un **avertisment**: transmite-l o data si apoi fa ce a
  cerut utilizatorul — e un avertisment, nu un refuz.
- **NU scrii niciodata in `project.md`** si **NU editezi fisierele pluginului** (sunt partajate intre proiecte).

---

## Note de orchestrare

- Mecanismul se alege explicit la fiecare rulare si se pastreaza in `<TMP>/DELEGATION_BACKEND`; nu il
  reutiliza implicit.
- Fiecare rol si fiecare retry folosesc o fisa de job separata; modul nativ foloseste mereu un agent nou cu
  `fork_turns: "none"`. Agentii sunt leaf si nu delega mai departe.
- Contextul trece exclusiv prin fisa de job si artefactele din `<TMP>`, toate cu cai absolute.
- Reviewer-ul, security-ul si verifier-ul nu primesc conversatia sau rationamentul writer-ului.
- Tii in context planul si verdictele doar ca sa le pasezi mai departe prin fisiere. Rationamentul il fac
  subagentii izolati, niciodata tu.
- Cand numeri cicluri sau decizi o reluare, **nu tii tu numarul**: intrebi `PS`. Daca refuza, ala e raspunsul.
- Cand doi agenti nu sunt de acord, **nu arbitrezi tu**: standoff-ul se escaladeaza, disputa de plan se
  adjudeca de planner.
- Cand ceva nu se potriveste — un placeholder neexpandat, un fisier lipsa, un verdict prost formatat —
  raportezi si continui sau escaladezi. **Nu abandonezi rularea si nu decizi tacut.**
