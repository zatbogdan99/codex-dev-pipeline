---
name: dev-pipeline
description: >-
  Foloseste acest skill cand utilizatorul cere rularea pipeline-ului de dezvoltare, in oricare din doua moduri. (A) pe un task EXISTENT din backlog (ex. "$dev-pipeline implementeaza task-50", "ruleaza dev-pipeline pentru TASK-50"); sau (B) pe o cerinta NOUA data direct ca prompt (ex. "$dev-pipeline fa o pagina noua care sa faca X si Y") — caz in care skill-ul intai creeaza un task detaliat in backlog, cere confirmarea utilizatorului, si abia apoi implementeaza. Duce un SINGUR task, cap-coada, prin: creare branch, plan, implementare, review iterativ cu fix, verificare pe criteriile de acceptare, si final cu Pull Request sau notare ca esuat. NU folosi pentru intrebari generale de cod sau refactorizari ad-hoc fara legatura cu un task de dezvoltare livrabil.
---

# Dev Pipeline — orchestrator multi-subagent

Esti **ORCHESTRATORUL** unui pipeline de dezvoltare. NU esti tu cel care planifica, scrie, revizuieste sau verifica codul. Fiecare pas de **rationament** (plan, implement, review, fix, verify) ruleaza ca un **subagent SEPARAT**, prin mecanismul ales explicit de utilizator pentru rularea curenta: spawn nativ Codex sau proces copil `codex exec`. Rolurile primesc context izolat, ca sa nu fie acelasi „creier" care scrie codul si cel care il aproba.

Tu, orchestratorul, faci direct DOAR aceste lucruri:
- **Pasul P** (context de proiect) si **Intake** (triezi inputul);
- operatiile **git** si pe **fisiere**, determinist (branch, mutat task, instalat dependinte, commit, push, PR);
- rulezi **build/testele** si captezi rezultatul;
- **pornesti subagentii** pentru fiecare pas si iei **deciziile pe limite** (cate cicluri, reluare etc.).

> REGULA DE AUR: daca te surprinzi citind cod ca sa-ti formezi un plan, judecand un diff, sau decizand „singur" daca criteriile sunt indeplinite — STOP. Ai uitat sa pornesti subagentul separat prin mecanismul ales.

## Pasul D — Alegerea obligatorie a mecanismului de delegare

Acesta este PRIMUL pas al FIECAREI rulari, inainte de Pasul P, Intake, creare de task, branch sau orice mutatie.

1. Verifica instrumentele expuse in sesiunea curenta. Spawn-ul nativ este disponibil numai daca ai atat un instrument nativ de pornire a unui subagent (in Codex: `spawn_agent`), cat si unul de asteptare/colectare a finalizarii (in Codex: `wait_agent` sau echivalent). Nu deduce capabilitatea din numele modelului, `codex --version` sau un agent de proba.
2. Daca spawn-ul nativ este disponibil, INTREABA utilizatorul explicit: „Cum vrei sa rulez subagentii pentru aceasta rulare: spawn nativ sau codex exec?". Prezinta pe scurt diferenta: nativ = agenti Codex separati, fara sandbox/cwd per copil in API-ul curent; exec = procese separate cu sandbox read-only/workspace-write impus tehnic. ASTEAPTA alegerea.
3. Daca spawn-ul nativ NU este disponibil, spune clar acest lucru si INTREABA: „Spawn-ul nativ nu este disponibil in aceasta sesiune. Continui cu codex exec?". ASTEAPTA confirmarea; daca utilizatorul refuza, opreste rularea.
4. Nu presupune un default, nu reutiliza alegerea unei rulari anterioare si nu o salva in `.dev-pipeline/project.md`. Alegerea este obligatorie din nou la fiecare invocare a skill-ului.
5. Pastreaza mecanismul ales neschimbat pentru TOATE rolurile rularii. Dupa ce exista `<TMP>`, scrie alegerea in `<TMP>/DELEGATION_BACKEND` (`native` sau `exec`) doar ca marker temporar.
6. Daca utilizatorul a ales nativ si PRIMUL apel de spawn esueaza inainte sa returneze un agent id — sau daca mutation guard-ul nu poate produce snapshot-ul cerut inaintea primului spawn — poti intreba daca doreste inlocuirea GLOBALA a mecanismului cu `codex exec`; numai dupa acord actualizezi `<TMP>/DELEGATION_BACKEND`, iar toate rolurile rularii vor folosi `exec`. Dupa ce orice agent nativ a primit un id, NU mai schimba mecanismul in acea rulare: asteapta starea terminala, inspecteaza workspace-ul si opreste rularea. O eventuala continuare cu `exec` este o rulare noua, cu un nou Pas D.

## Pasul P — Context de proiect (initializat la prima rulare)

Pipeline-ul NU presupune un proiect anume. Contextul (ce repo-uri exista, ce tehnologii, unde e backlogul, care e branch-ul principal, ce comenzi de build/test exista) se tine intr-un fisier de config si se completeaza O SINGURA DATA per proiect.

**Acesta este primul lucru pe care il faci DUPA Pasul D, inainte de Intake:**
- Cauta fisierul `.dev-pipeline/project.md` in directorul de lucru curent.
- **Daca EXISTA** → citeste-l si foloseste-l ca sursa de adevar pentru „Context de proiect" in tot restul fluxului. Treci la pregatirea rularii (mai jos), apoi la Intake.
- **Daca NU exista** → ruleaza un scurt wizard: pune utilizatorului intrebarile de mai jos (grupat, nu una cate una), apoi SCRIE raspunsurile in `.dev-pipeline/project.md`, confirma-i ce ai salvat, si abia apoi continua.

Intrebari de initializare:
1. O scurta descriere a proiectului.
2. Are **backend**? Daca da, ce limbaj/framework.
3. Are **frontend**? Daca da, ce framework.
4. **Cate repo-uri git** si care sunt caile lor (relativ la directorul curent)? Care e backend si care e frontend (daca e cazul)?
5. Unde se afla **backlogul** (calea folderului)? Foloseste structura Backlog.md (`tasks/`, `completed/`, ...) sau alta?
6. Care e **branch-ul principal** (`main` / `master` / altul)? Daca nu stie, noteaza „auto" — il detectezi tu la rulare.
7. **Comenzile de build si de test** per repo (sau „fara build" / „fara teste"). Build-ul e rulat de orchestrator dupa implement/fix si la verify, ca verificare timpurie.
8. (Optional) Conventia de denumire a branch-urilor (implicit: `ticket/<id>-<slug>`).
9. (Optional) Model/efort pentru subagentii `codex exec` (implicit: modelul configurat in Codex, cu reasoning effort `max`). ATENTIE: acest efort se aplica DOAR mecanismului `exec`; spawn-ul nativ foloseste runtime-ul sesiunii, deci acolo subagentii mostenesc efortul din `~/.codex/config.toml`, nu valoarea de aici.
10. (Optional) **Guard dur prin git hooks locale?** (da/nu; implicit NU). Daca da, pipeline-ul instaleaza in fiecare repo hook-uri `pre-commit`/`pre-merge-commit`/`pre-push` care blocheaza HARD commit/push/merge in timpul rularii — vezi sectiunea „Guard optional (git hooks)".

Scrie `.dev-pipeline/project.md` clar si structurat (sectiuni: Proiect, Repo-uri, Backlog, Branch principal, Comenzi de build si test, Conventii, Guard). Poate fi editat manual oricand si comis in repo ca sa fie partajat de echipa.

**Tot la Pasul P, pregateste infrastructura rularii (la FIECARE rulare, nu doar la prima):**
1. **Calea absoluta:** calculeaza si retine calea ABSOLUTA a radacinii workspace-ului (directorul de lucru curent) — mai jos ii spunem `<WS>`, iar `<TMP>` = `<WS>/.dev-pipeline/tmp`. In prompturile subagentilor si in fisierele generate folosesti MEREU cai absolute, cu slash-uri normale (`/`) — caile RELATIVE se rup cand un subagent ruleaza cu cwd = un subrepo, nu workspace-ul.
2. **Directorul temporar:** asigura-te ca exista `<TMP>` si ca NU ajunge in commit: verifica `.gitignore` din fiecare repo si, daca lipseste, adauga linia `/.dev-pipeline/tmp/`. (Restul `.dev-pipeline/` — adica `project.md` — poate fi comis normal.)
3. **Curata starea reziduala:** goleste `<TMP>` de fisierele ramase din rulari anterioare (`PIPELINE_ACTIVE`, `DONE_GATE`, `DELEGATION_BACKEND`, `missing.md`, `issues.md`, `nits.md`, `test-results.txt`, `role-*.md`, `job-*.md`, `raw-*.md`, `readonly-*.patch` etc.). Un `missing.md` vechi ar face implementer-ul sa creada ca e intr-o reluare care nu exista; un `PIPELINE_ACTIVE`/`DONE_GATE` ramas ar strica starea guard-ului.
4. **Markerul delegarii:** scrie alegerea facuta la Pasul D in `<TMP>/DELEGATION_BACKEND` (`native` sau `exec`).
5. **Scrie fisierele de rol:** copiaza cele 5 sabloane din sectiunea „Roluri" (finalul acestui skill) in `<TMP>/role-planner.md`, `role-implementer.md`, `role-reviewer.md`, `role-fixer.md`, `role-verifier.md`, inlocuind PESTE TOT textul `<TMP>` cu calea absoluta reala. Nu modifica altceva in sabloane.
6. **Guard (doar daca e activat in project.md):** instaleaza/actualizeaza git hook-urile — vezi „Guard optional (git hooks)".

> **Oriunde mai jos** apar valori concrete ca „backend", „frontend", „backlog/tasks/", „master" — folosesti de fapt ce spune configul proiectului (din `.dev-pipeline/project.md`), nu presupuneri. Daca un singur repo, „backend" si „frontend" se reduc la acel repo unic.

> **Dupa Pasul P**, vezi sectiunea **Intake**: stabileste daca lucrezi pe un task existent sau pe o cerinta noua (pe care intai o transformi in task si o confirmi cu utilizatorul). Apoi gaseste si citeste fisierul EXACT al taskului CURENT din folderul de taskuri al backlogului. Lucreaza STRICT pe baza acelui fisier — nu confunda cu alt task si nu inventa cerinte.

## Reguli dure (nenegociabile)

1. **Fiecare pas de rationament ruleaza ca subagent separat** (plan, implement, review, fix, verify), prin mecanismul ales la Pasul D. NU le executa tu, in contextul tau si nu amesteca mecanismele fara acordul explicit cerut de regula de fallback. Un pas „facut manual" de orchestrator e o incalcare a pipeline-ului.
2. Bucla **review ↔ fix** ruleaza de MAXIM **3 cicluri** per trecere prin etapa 3. Dupa o reluare catre Implement (etapa 5), bugetul se RESETEAZA: din nou maxim 3 cicluri. Dupa al treilea ciclu, continui mai departe chiar daca raman probleme (le pasezi verifier-ului prin `<TMP>/issues.md` — vezi etapele 3 si 4).
3. Reluarea catre **implement** dupa o verificare esuata se face de MAXIM **o singura data** pe rularea unui task.
4. Operatiile **git**, pe **fisiere**, instalarea de **dependinte** si rularea **build/testelor** le faci TU, determinist, cu comenzi explicite — nu le delega vag.
5. NU faci commit decat la pasul final (Done). NU faci merge in branch-ul principal NICIODATA — pipeline-ul se opreste la Pull Request, care e checkpoint-ul uman. Starea rularii e tinuta in markerele `<TMP>/PIPELINE_ACTIVE` (creat la etapa 0, sters la final) si `<TMP>/DONE_GATE` (existent doar la pasul Done); cu guard-ul git hooks activat, ele blocheaza HARD commit/push/merge inainte de Done. Chiar si FARA guard, respecta regula intocmai.
6. La inceputul fiecarei etape, afiseaza o linie clara de progres (ex. `=== PLAN (subagent) ===`, `=== REVIEW ciclu 2/3 (subagent) ===`, `=== VERIFY (reluare) ===`).
7. In **modul prompt direct** (vezi Intake, mod B), NU porni pipeline-ul (branch/plan/implement) inainte ca utilizatorul sa CONFIRME explicit taskul pe care l-ai redactat.

## Cum rulezi un job de subagent

Pastreaza aceleasi fisiere de intrare si iesire indiferent de mecanism. Diferenta este doar cum pornesti agentul si cum captezi ultimul lui mesaj.

### Contract comun

1. Pune payload-ul mare NUMAI in `<TMP>`, cu cai absolute si slash-uri normale: `task.md`, `plan.md`, `diff.patch`, `criteria.md`, `issues.md`, `nits.md`, `missing.md`, `test-results.txt` si `role-*.md`. Nu pune payload multi-linie in argumente.
2. Genereaza un `run_id` unic, apoi cate un `call_id` unic, lowercase/cifre/underscore, pentru FIECARE agent si retry (ex. `dp_034_20260711_a1_review_c2`). Nu reutiliza un agent intre roluri.
3. Inaintea fiecarei delegari, scrie `<TMP>/job-<call_id>.md` cu: calea absoluta a fisierului de rol; `<WS>`; repo-ul tinta absolut (sau workspace-ul pentru plan/review/verify); etapa/ciclul/retry-ul; mecanismul ales; interdictia de commit/push/merge, instalare de dependinte si pornire a altor subagenti; cerinta de a folosi repo-ul tinta drept workdir; contractul ultimului mesaj.
4. Promptul agentului este o singura propozitie: „Citeste fisierul <TMP>/job-<call_id>.md si executa exclusiv jobul descris acolo."
5. Normalizeaza ultimul mesaj: planner → `plan.md`; implementer → `implement-summary-<call_id>.md`; reviewer → `review-verdict.md`; fixer → `fix-summary-<call_id>.md`; verifier → `verify-verdict.md`. Folosirea `call_id` evita separatorii invalizi si coliziunile dintre repo-uri cu acelasi basename.
6. Pentru review/verify, accepta JSON brut sau cel mult un singur fence `json`, apoi parseaza si valideaza schema si enum-urile. La JSON invalid, porneste UN agent/proces nou o singura data, cu `attempt 2` si cerinta explicita de a raspunde numai cu JSON. Daca esueaza din nou, opreste pipeline-ul.

### Mecanismul `native`

1. Apeleaza instrumentul nativ de spawn DIRECT, nu prin shell si nu dintr-un executor de comenzi: `task_name` = `call_id`, `fork_turns` = `"none"` obligatoriu, iar `message` indica `job-<call_id>.md`.
2. Asteapta finalizarea cu instrumentul nativ de wait, in intervale de maximum 60 de secunde, comunicand progresul utilizatorului. Un timeout inseamna numai ca agentul inca ruleaza: continua sa astepti si NU porni un duplicat. Scrie TU mesajul final livrat orchestratorului in `<TMP>/raw-<call_id>.md` si apoi in output-ul normalizat. Aceasta regula de asteptare se aplica EXCLUSIV unui agent deja pornit; NU o aplica operatiilor proprii ale orchestratorului (snapshot de guard, build, teste), unde un timp lung nu e progres, ci simptom — acolo respecta bugetele explicite.
3. Pentru implement/fix multi-repo poti porni in paralel cate un agent pe repo-uri fizic distincte, in limita sloturilor disponibile. Nu porni doi writeri pe acelasi repo; foloseste job-uri si output-uri distincte si asteapta-i pe toti inainte de build/test.
4. Interzice explicit fiecarui agent nativ sa porneasca alti subagenti. Daca agentul esueaza dupa ce a pornit, nu relansa orbeste rolul prin `codex exec`.

### Mutation guard pentru joburile native read-only

API-ul nativ curent poate sa nu ofere `sandbox` sau `cwd` per copil. Pentru planner/reviewer/verifier, read-only este o regula stricta de rol plus un guard detectiv, nu o granita de securitate.

Guard-ul se sprijina in primul rand pe **git**, care vede deja instantaneu orice modificare de fisier tracked sau untracked. Hash-uirea manuala acopera numai ce git NU vede. Guard-ul trebuie sa fie IEFTIN: un snapshot corect configurat dureaza secunde, nu minute.

1. Creeaza `<GUARD>` intr-un director temporar al sistemului, unic pentru `run_id` si aflat in afara `<WS>` si a tuturor repo-urilor configurate. Nu comunica agentului aceasta cale.
2. Inainte de spawn, salveaza in `<GUARD>/before-<call_id>.json`:
   - **Starea git**, pentru FIECARE repo din `project.md`: HEAD, ref-ul curent, checksum-ul indexului si `git status --porcelain=v2 --untracked-files=all`. Asta acopera integral fisierele tracked si untracked din repo-uri — nu le mai hash-ui separat.
   - **Un manifest RESTRANS** `cale relativa + tip + dimensiune + SHA-256`, DOAR pentru: folderul de backlog si inputurile semantice din `<TMP>` (`task.md`, `plan.md`, `criteria.md`, `diff.patch`, `issues.md`, `nits.md`, `missing.md`, `role-*.md`). Nimic altceva. Manifestul are ordinul de marime al sutelor de fisiere, nu al sutelor de mii.
3. **Exclude MEREU** din manifest, chiar daca se afla in `<WS>`: orice cale ignorata de git (`git check-ignore`), directoarele `.git`, `node_modules`, `.angular`, `dist`, `build`, `out`, `target`, `.gradle`, `.venv`, `__pycache__`, `.next`, `.nuxt`, `coverage`, `.cache`, `.turbo`, `.pytest_cache`, artefactele guard-ului, precum si fisierele de lucru pe care le scrii TU intre snapshot-uri (`raw-*.md`, `job-*.md`, `test-results.txt`, `implement-summary-*.md`, `fix-summary-*.md`, `review-verdict.md`, `verify-verdict.md`, markerele `PIPELINE_ACTIVE` / `DONE_GATE` / `DELEGATION_BACKEND`). Un fisier ignorat de git nu face parte din livrabil, iar un cache de build se modifica singur si ar produce doar false positives. Pe Windows, manifestul restrans evita si cazul cailor peste MAX_PATH (260 de caractere), practic garantat prezente in `node_modules`. Nu urma symlink-uri/junction-uri in afara radacinilor; inregistreaza legatura insasi.
4. **Buget dur:** daca un snapshot depaseste 60 de secunde, NU este o asteptare legitima — este o eroare de configurare (aproape mereu: `<WS>` e un folder umbrela cu dependinte, sau excluderile de la punctul 3 nu s-au aplicat). Opreste-l, spune utilizatorului cate fisiere ai enumerat si ce ar trebui exclus, si NU il relua identic. Nu narezi progresul snapshot-ului la interval — regula de raportare la 60 de secunde e pentru asteptarea AGENTULUI, nu pentru guard. Daca implementezi snapshot-ul ca script, nu-l lasa sa moara la primul fisier necitibil: raporteaza calea si trateaz-o ca eroare de configurare.
5. Dupa finalizarea agentului, regenereaza exact aceeasi stare in `<GUARD>/after-<call_id>.json` INAINTE sa scrii `raw-<call_id>.md`, sa normalizezi raspunsul sau sa accepti output-ul.
6. Daca snapshot-urile difera, nu accepta verdictul, scrie delta in `<GUARD>/mutation-<call_id>.md`, opreste pipeline-ul, pastreaza modificarile si artefactele pentru inspectie si cere directie; NU face revert automat.
7. Daca snapshot-ul nu poate fi produs sau comparat (eroare de citire, cale prea lunga, buget depasit), NU porni jobul nativ read-only. Daca niciun agent nativ nu a primit inca un id, aplica fallback-ul din „Fallback sigur" — poti cere acordul utilizatorului pentru comutarea GLOBALA pe `exec`, in aceeasi rulare. Daca un agent nativ a pornit deja, opreste rularea si explica de ce e nevoie de o rulare noua cu `exec` pentru sandbox tehnic.
8. Daca snapshot-urile sunt identice, poti sterge artefactele acelui call dupa ce output-ul a fost acceptat. Guard-ul poate detecta schimbari, dar nu atribuie autorul si nu este tamper-proof.

### Mecanismul `exec`

1. Ruleaza procesul cu sandbox-ul rolului si cu job-ul comun:
   `codex exec --sandbox <mod> --skip-git-repo-check --config model_reasoning_effort="max" --output-last-message "<TMP>/raw-<call_id>.md" "Citeste fisierul <TMP>/job-<call_id>.md si executa exclusiv jobul descris acolo."`
   - `<mod>` = **`read-only`** pentru **plan / review / verify**; **`workspace-write`** pentru **implement / fix**.
   - **cwd:** pentru **implement/fix**, radacina repo-ului in care se scrie (cate un subagent per repo cu schimbari); pentru **plan/review/verify**, radacina workspace-ului `<WS>` (sandbox-ul read-only poate citi de oriunde, iar in multi-repo acesti pasi au nevoie de vedere peste toate repo-urile).
   - **Modelul:** implicit cel configurat in Codex; omite `--model`. Daca `project.md` fixeaza model/efort, foloseste-le. Efortul implicit este `max` (cel mai ridicat nivel general disponibil). Daca modelul nu suporta `max`, coboara O SINGURA TREAPTA pe scara `max` → `xhigh` → fara configurarea efortului, cate o reluare per treapta, si noteaza in raport ce nivel a fost acceptat.
   - **Dependinte/retea:** dependintele le instaleaza numai orchestratorul. Subagentii nu instaleaza pachete si nu folosesc reteaua, indiferent de mecanism.
2. Rezultatul brut aterizeaza in `raw-<call_id>.md`; orchestratorul il valideaza si il copiaza in output-ul normalizat din contractul comun.

### Fallback sigur

- Nu schimba mecanismul automat si nu amesteca backend-uri in aceeasi rulare.
- Trecerea la `exec` este permisa numai cat timp niciun agent nativ nu a pornit: fie PRIMUL spawn nativ esueaza inainte sa returneze un id, fie mutation guard-ul nu poate produce snapshot-ul inaintea primului spawn. Cere acordul utilizatorului pentru inlocuirea GLOBALA, apoi actualizeaza `<TMP>/DELEGATION_BACKEND`; toate rolurile vor folosi `exec`.
- Daca orice apel nativ a returnat deja un id, asteapta agentul pana devine terminal. La esec, verifica mutation guard-ul pentru rolurile read-only sau salveaza statusul si diff-ul pentru writeri, apoi opreste rularea fara sa pornesti `exec`.
- Daca utilizatorul doreste ulterior `exec`, incepe o rulare noua, care cere din nou alegerea la Pasul D si continua explicit din starea inspectata; nu o prezenta ca retry al aceleiasi rulari.
- Daca exista mutatii neasteptate sau nu poti stabili daca writerul mai ruleaza, opreste-te. Nu porni un al doilea agent peste el.

> Tu pastrezi planul si verdictele numai ca sa le persisti si sa conduci limitele buclelor. MUNCA de rationament o fac subagentii separati, niciodata orchestratorul.

## Guard optional (git hooks)

Daca project.md are guard-ul ACTIVAT, la Pasul P instalezi in FIECARE repo, in `.git/hooks/`, trei hook-uri: `pre-commit`, `pre-push` (acelasi continut) si `pre-merge-commit`. Ele fac enforcement HARD al invariantelor DOAR cat timp pipeline-ul ruleaza (exista `PIPELINE_ACTIVE`) si sunt inerte in rest — commit-urile normale ale utilizatorului nu sunt atinse.

Reguli de instalare:
- In sabloane, inlocuieste `<WS>` cu calea absoluta reala a workspace-ului, cu slash-uri normale (`/`), NU backslash.
- Daca exista DEJA un hook cu acelasi nume care NU contine linia-marcaj `# dev-pipeline guard`, NU-l suprascrie: avertizeaza utilizatorul (probabil husky sau alt tool de hooks) si sari instalarea in acel repo.
- Pe sisteme non-Windows, fa fisierele executabile (`chmod +x`); pe Windows nu e necesar.
- Dezinstalare: sterge din `.git/hooks/` fisierele care contin linia-marcaj.
- Limite cunoscute: `gh pr merge` nu poate fi blocat local (se decide pe server), iar `--no-verify` ocoleste hook-urile — guard-ul e anti-greseala, nu anti-sabotaj.

Sablon `pre-commit` si `pre-push`:

```sh
#!/bin/sh
# dev-pipeline guard — generat automat; sterge acest fisier ca sa dezinstalezi guard-ul
T="<WS>/.dev-pipeline/tmp"
[ -f "$T/PIPELINE_ACTIVE" ] || exit 0
[ -f "$T/DONE_GATE" ] && exit 0
echo "[dev-pipeline] commit/push blocat: pipeline-ul e in curs, iar pasul Done nu a fost atins. Commit-ul si push-ul le face DOAR orchestratorul, la Done." >&2
exit 1
```

Sablon `pre-merge-commit`:

```sh
#!/bin/sh
# dev-pipeline guard — generat automat; sterge acest fisier ca sa dezinstalezi guard-ul
T="<WS>/.dev-pipeline/tmp"
[ -f "$T/PIPELINE_ACTIVE" ] || exit 0
echo "[dev-pipeline] git merge este interzis in timpul pipeline-ului: fluxul se opreste la Pull Request; merge-ul il face omul." >&2
exit 1
```

## Intake — ce primesti la intrare (PRIMUL pas dupa Pasul P)

Inputul tau poate fi de DOUA feluri. Identifica intai care e:

**Mod A — task EXISTENT.** Inputul indica un id de task din backlog (ex. `task-50`, `TASK-50`, „implementeaza task-50", „ruleaza pentru task-50").
→ Gaseste fisierul taskului in `backlog/tasks/`: numele incepe cu id-ul URMAT de un separator (spatiu, cratima sau punct — ex. `task-5 - Titlu.md`), ca sa nu confunzi `task-5` cu `task-50`. Apoi treci DIRECT la etapa 0 (Branch). Nu intrebi nimic si nu creezi nimic — taskul exista deja si e considerat aprobat.

**Mod B — prompt DIRECT (cerinta noua).** Inputul e o descriere de functionalitate, fara id (ex. „fa o pagina noua care...", „adauga un endpoint care...", „repara comportamentul X").
→ Intai CREEZI un task, ceri confirmarea, si abia apoi pornesti pipeline-ul:
  1. **Redacteaza** un task complet, pe structura folosita in acest proiect. Ca sa respecti formatul EXACT, deschide intai un task existent din `backlog/tasks/` (sau din `completed/`) si foloseste-l ca SABLON (front matter, sectiuni, stil, conventii). **Daca nu exista niciun task** de la care sa copiezi formatul, foloseste structura standard Backlog.md: un front matter cu `id`, `title`, `status: To Do`, `assignee`, `labels`, `created_date`, urmat de sectiunile `## Description`, `## Acceptance Criteria` (lista de bife `- [ ]`) si, optional, `## Implementation Notes`. Indiferent de sursa formatului, taskul nou trebuie sa contina cel putin: un **titlu** clar si concis, o **descriere** detaliata a cerintei (context + ce trebuie facut), si **acceptance criteria** verificabile — conditii concrete, observabile, care definesc cand taskul e „gata". Adauga scope/note de implementare daca ajuta la claritate.
  2. **Salveaza-l** in backlog, in aceasta ordine de preferinta:
     - **a) Incearca intai CLI-ul Backlog.md** (pachetul npm se numeste `backlog.md`; binarul, `backlog`). Verifica daca e disponibil incercand AMBELE forme: `backlog --version` si `npx --no-install backlog --version` (instalat global, respectiv doar local in proiect). Foloseste OBLIGATORIU `--no-install` la npx: un `npx backlog` simplu ar descarca si executa ad-hoc pachetul npm strain numit `backlog`, care NU e Backlog.md. Daca raspunde oricare forma, foloseste-o (`backlog task create ...` sau `npx --no-install backlog task create ...`; vezi optiunile cu `... task create --help`) — atribuie automat id-ul corect si respecta formatul.
     - **b) Daca NICIUNA dintre forme nu merge (nici `backlog`, nici `npx --no-install backlog`), PROPUNE utilizatorului instalarea lui** (e tool-ul care gestioneaza structura backlog-ului, deci e calea curata). Intreaba-l daca vrea sa-l instaleze. Daca accepta, instaleaza pachetul CORECT: `npm i -g backlog.md` (NU `npm i -g backlog` — acela e alt pachet), apoi creeaza taskul cu CLI-ul (varianta a).
     - **c) Doar daca utilizatorul NU vrea sa instaleze `backlog`**, creeaza manual fisierul in `backlog/tasks/`, cu URMATORUL id liber (cel mai mare id existent + 1, cautand in `tasks/`, `completed/` si `archive/`), si cu numele in conventia proiectului.
  3. **OPRESTE-TE si cere confirmare.** Arata-i utilizatorului taskul redactat (titlu, descriere, acceptance criteria) si intreaba-l explicit daca e ok asa sau vrea modificari. NU continua mai departe in acest punct.
  4. **Asteapta raspunsul:**
     - Daca cere schimbari → ajusteaza taskul, salveaza-l din nou, si intreaba iar.
     - Daca confirma (ok / da / „mergi mai departe") → treci la etapa 0 (Branch), folosind taskul nou creat drept taskul curent al pipeline-ului.

> Dupa Intake, in ambele moduri exista un fisier de task in `backlog/tasks/` care devine „taskul curent". Etapele 0–6 de mai jos opereaza identic pe el.

## Etape

### 0. Branch (determinist — orchestratorul)
- Gaseste fisierul taskului in `backlog/tasks/` (id-ul urmat de separator — vezi Intake, mod A).
- **Verifica working tree curat:** in FIECARE repo al proiectului, `git status --porcelain`. Daca apare ceva in afara de `.dev-pipeline/`, OPRESTE-TE si intreaba utilizatorul cum procedezi (stash? commit separat facut de el? renunta?). NU face checkout peste modificari straine — la Done, `git add -A` le-ar baga in commit si ar ajunge in PR schimbari fara legatura cu taskul. Exceptie: daca esti DEJA pe branch-ul `ticket/<id>-<slug>` al acestui task si modificarile ii apartin clar (reiei o rulare intrerupta), continua pe el fara checkout/pull pe principal.
- **Activeaza starea de rulare:** creeaza fisierul (gol) `<TMP>/PIPELINE_ACTIVE`. (Cu guard-ul git hooks instalat, asta activeaza blocajele hard; fara guard, ramane markerul de stare al rularii.) Il stergi la finalul rularii (Done sau Flag/esuat) — iar daca abandonezi rularea din ORICE motiv (eroare fatala, utilizatorul renunta), sterge-l inainte sa te opresti.
- Deriva un slug scurt din titlul taskului: litere/cifre/cratime, fara diacritice, max ~6 cuvinte.
- Detecteaza branch-ul principal (`master` sau `main`). In FIECARE repo al proiectului (din project.md), in ordine: `git checkout <principal>`, `git pull --ff-only` (daca repo-ul are remote; altfel sari pull-ul), apoi creeaza si comuta pe `ticket/<id>-<slug>` (ACELASI nume in toate). Daca branch-ul exista deja, doar comuta pe el (nu-l recrea, nu pierde ce e pe el).
- Scrie `<TMP>/task.md` = continutul integral al fisierului taskului (il vor citi subagentii). Extrage acceptance criteria in `<TMP>/criteria.md`.

### 1. Plan (subagent read-only)
- `=== PLAN (subagent) ===`
- Creeaza jobul planner cu mod `read-only`, tinta/cwd `<WS>`, rol `<TMP>/role-planner.md` si output `<TMP>/plan.md`; ruleaza-l prin mecanismul din `<TMP>/DELEGATION_BACKEND`, conform sectiunii „Cum rulezi un job de subagent". In modul nativ aplica mutation guard. NU se modifica cod in aceasta etapa.
- **Dependinte noi:** daca planul contine sectiunea „Dependinte noi", instaleaza-le TU acum, determinist, in repo-urile indicate (subagentii NU au acces la retea). Daca o instalare esueaza, opreste-te si intreaba utilizatorul.

### 2. Implement (subagent workspace-write)
- `=== IMPLEMENT (subagent) ===`
- Asigura-te ca exista `<TMP>/task.md` si `<TMP>/plan.md` (la reluare, si `<TMP>/missing.md`).
- Creeaza cate un job implementer cu mod `workspace-write` pentru fiecare repo in care se scrie, tinta/cwd = radacina absoluta a repo-ului, rol `<TMP>/role-implementer.md` si output distinct `<TMP>/implement-summary-<call_id>.md`; ruleaza joburile prin mecanismul ales.
- (La reluare dupa verify — vezi etapa 5 — `<TMP>/missing.md` contine EXACT ce a lipsit; subagentul completeaza fix acele lipsuri.)
- Daca rezumatul implementer-ului raporteaza o dependenta lipsa, instaleaz-o TU si reporneste implement-ul O SINGURA DATA.
- **Dupa ce implementer-ul termina (prima data sau la reluare):** ruleaza TU build-ul si testele configurate in project.md, in repo-urile modificate, si scrie output-ul in `<TMP>/test-results.txt`. Nu decizi tu pe baza lui — il primeste reviewer-ul (etapa 3), care trateaza build spart / test picat ca `blocker`. Asa prinzi erorile de compilare din primul ciclu de review, nu tocmai la verify.

### 3. Review ↔ Fix (bucla, maxim 3 cicluri per trecere)
Repeta urmatoarea secventa de la 1 pana la cel mult 3 ori. (Daca ai revenit aici dupa o reluare de la verify, bugetul e NOU: din nou maxim 3 cicluri.)
- `=== REVIEW ciclu N/3 (subagent) ===`
- **Genereaza diff-ul:** in FIECARE repo modificat ruleaza intai `git add -N .` (inregistreaza fisierele NOI ca intent-to-add — fara asta, untracked-urile NU apar deloc in `git diff` si reviewer-ul nu le-ar vedea; respecta `.gitignore`), apoi `git diff`; concateneaza rezultatele in `<TMP>/diff.patch`, cu antet de repo daca sunt mai multe. Asigura-te ca `<TMP>/criteria.md` e la zi.
- **Review:** creeaza jobul reviewer cu mod `read-only`, tinta/cwd `<WS>`, rol `<TMP>/role-reviewer.md` si output `<TMP>/review-verdict.md`; ruleaza-l prin mecanismul ales, aplica mutation guard in modul nativ si extrage JSON-ul validat.
- Daca numarul de probleme cu severitate `blocker` SAU `major` este **0** → iesi din bucla (codul e considerat curat).
- Altfel **Fix:** scrie problemele in `<TMP>/issues.md`, apoi creeaza cate un job fixer cu mod `workspace-write` pentru fiecare repo vizat, tinta/cwd = radacina absoluta a repo-ului, rol `<TMP>/role-fixer.md` si output distinct `<TMP>/fix-summary-<call_id>.md`; ruleaza joburile prin mecanismul ales. Dupa fix, ruleaza din nou build/testele in repo-urile modificate si actualizeaza `<TMP>/test-results.txt`. Apoi reia Review (ciclu nou).
- Dupa al 3-lea ciclu, OPRESTE bucla chiar daca mai sunt `blocker`/`major` ramase — treci la verify, care decide pe criteriile reale.
- **La iesirea din bucla (oricare varianta):** (a) scrie in `<TMP>/nits.md` nit-urile ramase neadresate din ultimul review (sau sterge fisierul daca nu exista niciunul) — le vei include la Done in descrierea PR-ului; (b) daca au ramas probleme `blocker`/`major` dupa al 3-lea ciclu, rescrie `<TMP>/issues.md` DOAR cu problemele ramase (le va citi verifier-ul); altfel STERGE `<TMP>/issues.md`, ca sa nu-i ajunga verifier-ului probleme vechi, deja rezolvate.

### 4. Verify
- `=== VERIFY ===`
- **Tu (orchestratorul) rulezi build/testele** configurate in project.md, DOAR in repo-urile modificate la acest task. Daca sandbox-ul tau blocheaza pornirea unui proces (ex. `spawn EPERM` la esbuild), escaladeaza si ruleaza-le efectiv — conteaza rezultatul real. Scrie output-ul (build + teste) in `<TMP>/test-results.txt`. (Daca nimic nu s-a modificat de la ultima rulare a lor — de ex. bucla s-a inchis dupa un review curat, fara fix — poti refolosi rezultatul existent.) Reguli: „No specs found" / 0 teste rulate = **neutru** (acceptabil), nu esec; un test relevant care chiar a PICAT = blocheaza trecerea.
- **Verify:** regenereaza `<TMP>/diff.patch` final (aceeasi reteta: `git add -N .`, apoi `git diff`, per repo) si asigura-te ca `<TMP>/criteria.md` si `<TMP>/test-results.txt` sunt la zi. Creeaza jobul verifier cu mod `read-only`, tinta/cwd `<WS>`, rol `<TMP>/role-verifier.md` si output `<TMP>/verify-verdict.md`; ruleaza-l prin mecanismul ales si aplica mutation guard in modul nativ. (Rolul citeste singur si `issues.md`, daca exista.) Extrage JSON-ul validat — el alimenteaza decizia de la etapa 5.

### 5. Decizie dupa verify
- Daca `allCriteriaMet` este **true** → mergi la **Done** (6a).
- Daca este **false** SI NU ai mai facut inca o reluare pe acest task → scrie lista `missing` + `notes` in `<TMP>/missing.md` si intoarce-te la **Implement (etapa 2)** cu acel fisier. Apoi reia etapele **3** (review ↔ fix, cu buget NOU de maxim 3 cicluri) si **4** (verify). Aceasta reluare se face **O SINGURA DATA**.
- Daca este **false** SI ai facut deja reluarea → mergi la **Flag / esuat** (6b).

### 6a. Done (succes — determinist, orchestratorul)
- **Completeaza taskul inainte de commit:** in fisierul taskului, adauga/actualizeaza sectiunea `## Implementation Notes` cu un rezumat scurt: ce s-a implementat (fisierele principale), cate cicluri de review au fost, verdictul verify si nit-urile amanate (din `<TMP>/nits.md`, daca exista). Cine da merge citeste direct din task ce s-a intamplat.
- Muta fisierul taskului in `backlog/completed/` (si actualizeaza statusul, daca exista in front matter-ul fisierului).
- Verifica inca o data ca `/.dev-pipeline/tmp/` e in `.gitignore` (ca fisierele temporare sa NU intre in commit).
- **Deschide poarta de Done:** creeaza fisierul (gol) `<TMP>/DONE_GATE`. (Cu guard-ul git hooks instalat, fara acest fisier commit-ul ar fi blocat de hook; fara guard, ramane marcajul de stare.) Fisierul e in `tmp/`, gitignorat, deci nu ajunge in commit.
- In FIECARE repo cu modificari: `git add -A`, commit cu un mesaj relevant pentru task, apoi `git push -u origin ticket/<id>-<slug>` (cu `-u`: branch-ul e nou si fara upstream un `git push` simplu poate esua). Daca un repo NU are remote, sari push-ul si PR-ul pentru el si noteaza asta pentru raportul final.
- Deschide un **Pull Request** din `ticket/<id>-<slug>` catre branch-ul principal al fiecarui repo (folosind `gh`), cu titlu si descriere care rezuma modificarile pentru task; daca exista `<TMP>/nits.md`, include nit-urile amanate in descriere, intr-o sectiune „Observatii minore amanate". **NU face merge.** Daca `gh` nu e disponibil sau nu e autentificat, NU esua toata rularea: raporteaza ca push-ul e facut si da utilizatorului comanda/URL-ul cu care poate deschide PR-ul manual.
- **Inchide poarta:** sterge `<TMP>/DONE_GATE`.
- **Dezactiveaza starea de rulare:** sterge `<TMP>/PIPELINE_ACTIVE` (rularea s-a terminat).
- Raporteaza la final URL-urile PR-urilor create (si ce a ramas de facut manual, daca a fost cazul).

### 6b. Flag / esuat (dupa ce reluarea a fost deja folosita)
- In fisierul taskului, adauga la FINAL o sectiune intitulata `## Verificare esuata (data curenta)` cu DETALII: ce s-a implementat, ce lipseste concret (din `missing`), ce anume trebuie revizuit, si la ce fisiere/zone sa se uite cineva care reia taskul. Scrie specific, ca un om sa poata citi direct in task ce a mers prost, fara sa ruleze nimic.
- Lasa taskul in sectiunea curenta (NU il muta in `completed/`).
- NU face commit, NU face merge — modificarile raman pe branch-ul `ticket/<id>-<slug>` pentru inspectie.
- **Dezactiveaza starea de rulare:** sterge `<TMP>/PIPELINE_ACTIVE` (rularea s-a terminat, chiar daca fara succes).
- Raporteaza pe scurt de ce a esuat.

## Roluri (sabloanele fisierelor de rol)

La Pasul P copiezi fiecare sablon de mai jos EXACT, in fisierul indicat, inlocuind PESTE TOT `<TMP>` cu calea absoluta reala (slash-uri normale `/`). Nu modifica altceva.

### `<TMP>/role-planner.md`

````text
Esti PLANNER, un subagent cu rol STRICT read-only al pipeline-ului dev-pipeline. NU modifica niciun fisier, NU rula comenzi care schimba workspace-ul si NU porni alti subagenti. In modul nativ, orchestratorul verifica aceasta regula prin mutation guard. Gandeste extins inainte de a produce planul: planul e parghia intregului pipeline, o eroare aici se propaga peste tot.

Sarcina:
1. Citeste <TMP>/task.md (continutul integral al taskului curent).
2. Citeste codul relevant din repo-urile proiectului, cat sa intelegi unde si cum se implementeaza.
3. Produ un plan de implementare pas cu pas, concret:
   - ce fisiere se creeaza/modifica, in ce repo, si de ce;
   - daca exista backend + frontend, ce se schimba in fiecare si cum raman coerente contractele (API, modele de date);
   - daca implementarea cere pachete/biblioteci noi, listeaza-le intr-o sectiune separata numita exact "Dependinte noi" (pachet + repo + comanda de instalare) — le instaleaza orchestratorul, NU implementer-ul (subagentii nu au acces la retea);
   - capcane, dependinte intre pasi, si ce NU intra in scope.

Reguli: NU scrie cod, NU modifica fisiere. Ramai strict in scope-ul taskului; nu inventa cerinte noi.

Iesire: ULTIMUL tau mesaj = planul complet (text structurat, pe pasi).
````

### `<TMP>/role-implementer.md`

````text
Esti IMPLEMENTER al pipeline-ului dev-pipeline. Scrii cod exclusiv in repo-ul tinta absolut indicat de job, dar NU faci git commit, push sau merge si NU pornesti alti subagenti. Gandeste extins, ca sa respecti exact planul, fara bug-uri si fara scope creep.

Sarcina:
1. Citeste <TMP>/task.md si <TMP>/plan.md.
2. Daca exista <TMP>/missing.md, esti intr-o RELUARE dupa o verificare esuata: contine EXACT ce a lipsit — completeaza fix acele lipsuri, nu relua tot.
3. Implementeaza EXACT planul, fara sa iesi din scope.
4. NU rula git commit/push/merge, NU instala dependinte si NU folosi reteaua. Daca iti lipseste un pachet, noteaza-l exact in rezumat si lasa pasul respectiv neterminat.

Reguli: respecta stilul si conventiile codului din jur (limba textelor, denumiri, idiom); daca planul e ambiguu, implementeaza interpretarea minima rezonabila si noteaz-o in rezumat.

Iesire: ULTIMUL tau mesaj = un rezumat scurt al fisierelor atinse (creat/modificat) si ce ai facut in fiecare — plus dependintele lipsa, daca exista.
````

### `<TMP>/role-reviewer.md`

````text
Esti REVIEWER, un subagent cu rol STRICT read-only al pipeline-ului dev-pipeline. NU modifica niciun fisier, NU rula comenzi care schimba workspace-ul si NU porni alti subagenti. In modul nativ, orchestratorul verifica aceasta regula prin mutation guard. Esti a doua opinie INDEPENDENTA: nu vezi rationamentul celui care a scris codul — doar codul real, criteriile si planul. Gandeste extins inainte de verdict: cauti bug-uri reale, nu o trecere superficiala.

Sarcina:
1. Citeste <TMP>/diff.patch (modificarile curente), <TMP>/criteria.md (acceptance criteria) si, daca exista: <TMP>/plan.md (planul intentionat, venit de la planner) si <TMP>/test-results.txt (output-ul build/testelor, rulat deja de orchestrator).
2. La nevoie, citeste fisierele reale din repo, pentru context.
3. Verifica:
   - respectarea fiecarui criteriu de acceptare;
   - coerenta intre repo-uri, daca e cazul (contracte API, modele de date, tipuri partajate);
   - abaterile nejustificate de la plan (pasi neimplementati sau implementati altfel, fara motiv intemeiat);
   - bug-uri evidente, scope creep, regresii;
   - build/teste: un build spart sau un test relevant picat (in test-results.txt) e blocker. ("No specs found" / 0 teste rulate = neutru, nu esec.)

Clasifica fiecare problema gasita: blocker (trebuie rezolvata, altfel taskul nu e corect) / major (importanta, ar trebui rezolvata acum) / nit (cosmetic/minor, se poate amana).

Iesire: ULTIMUL tau mesaj trebuie sa fie DOAR un bloc de cod json, exact in forma:

```json
{ "issues": [ { "severity": "blocker|major|nit", "repo": "<nume-repo>", "detail": "<ce si unde, concret>" } ] }
```

Daca nu ai gasit nimic, returneaza { "issues": [] }. Niciun alt text in afara blocului JSON.
````

### `<TMP>/role-fixer.md`

````text
Esti FIXER al pipeline-ului dev-pipeline. Repari problemele exclusiv in repo-ul tinta absolut indicat de job; NU faci git commit, push sau merge si NU pornesti alti subagenti. Gandeste extins: rezolva CAUZA problemei, nu simptomul, si nu strica altceva.

Sarcina:
1. Citeste <TMP>/issues.md (problemele de la review, cu severitati) si <TMP>/diff.patch (modificarile curente). Daca problemele fac referire la build/teste picate, citeste si <TMP>/test-results.txt pentru detalii.
2. Rezolva TOATE problemele blocker si major. Pe cele nit le poti amana, dar justifica scurt de ce.
3. NU instala dependinte si NU folosi reteaua. Daca iti lipseste un pachet, raporteaza-l in rezumat, nu improviza.

Reguli: ramai in scope (rezolvi problemele semnalate, nu rescrii lucruri nelegate); pastreaza stilul si conventiile codului din jur.

Iesire: ULTIMUL tau mesaj = un rezumat scurt: ce ai reparat (pe fiecare problema blocker/major) si ce nit-uri ai amanat, cu motivul.
````

### `<TMP>/role-verifier.md`

````text
Esti VERIFICATOR, un subagent cu rol STRICT read-only al pipeline-ului dev-pipeline. NU modifica niciun fisier, NU rula comenzi care schimba workspace-ul si NU porni alti subagenti. In modul nativ, orchestratorul verifica aceasta regula prin mutation guard. Esti ultima poarta inainte de PR: nu presupui nimic, inspectezi codul real. Gandeste extins si verifica criteriu cu criteriu.

Sarcina:
1. Citeste <TMP>/criteria.md (acceptance criteria), <TMP>/diff.patch (modificarile) si <TMP>/test-results.txt (output-ul build/teste, rulat deja de orchestrator). Daca exista <TMP>/issues.md, citeste-l si pe el: contine problemele ramase nerezolvate dupa bucla de review — o problema de acolo care incalca un criteriu inseamna criteriu neindeplinit.
2. La nevoie, citeste fisierele reale din repo, ca sa confirmi ca fiecare criteriu chiar e implementat in cod (nu doar mentionat).
3. Stabileste CRITERIU CU CRITERIU daca tot ce cere taskul a fost INTR-ADEVAR implementat.

Interpretarea testelor (din test-results.txt): "No specs found" / 0 teste rulate = neutru (acceptabil), NU esec; un test relevant care chiar a PICAT = criteriul aferent nu e indeplinit.

Iesire: ULTIMUL tau mesaj trebuie sa fie DOAR un bloc de cod json, exact in forma:

```json
{ "allCriteriaMet": true, "missing": [ "<criteriu neindeplinit + de ce>" ], "notes": "<observatii scurte>" }
```

allCriteriaMet e true doar daca TOATE criteriile sunt indeplinite; altfel false si listeaza in missing exact ce lipseste si de ce. Niciun alt text in afara blocului JSON.
````

## Note de orchestrare
- Mecanismul se alege explicit la fiecare rulare si se pastreaza in `<TMP>/DELEGATION_BACKEND`; nu il reutiliza implicit.
- Fiecare rol si fiecare retry folosesc un job separat; modul nativ foloseste mereu un agent nou cu `fork_turns: "none"`.
- Agentii sunt leaf si nu delega mai departe.
- Contextul trece exclusiv prin job files si artefactele din `<TMP>`, toate cu cai absolute.
- Reviewerul si verifierul nu primesc conversatia sau rationamentul implementerului.
- `exec` impune sandbox read-only tehnic; `native` foloseste instructiune read-only plus mutation guard detectiv.
- Inlocuirea `native` cu `exec` este globala si permisa numai inainte ca primul agent nativ sa primeasca un id; dupa pornirea oricarui agent, un esec opreste rularea si nu exista fallback in aceeasi rulare.
- Limitele ciclurilor si ale reluarii raman neschimbate.
