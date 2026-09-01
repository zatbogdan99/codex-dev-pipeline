# Fixture-uri stricate prin constructie

Cinci scenarii de test cap-coada au aratat ceva incomod: **nu poti declansa caile de esec
ale pipeline-ului dandu-i un model slab.** Am rulat un model mic pe planner si pe implementer,
am plantat si o nota de implementare falsa in descrierea unui task — si tot n-a aparut nici
un `blocker`, nici un `major` natural. Pe taskuri mici, bine specificate, modelele sunt
competente.

Consecinta: `resolutions.json`, standoff-ul, `gapPlans`, `implementRerun`, `reset reviewCycles`
si ramura 6b raman cod care n-a rulat niciodata cap-coada, desi are acoperire pe unitati.

Fixture-urile de aici rezolva asta fara sa introduca cod de simulare in calea de productie:
**bug-ul e deja in cod inainte sa porneasca pipeline-ul.** Reviewer-ul are ce gasi fiindca
chiar exista ceva de gasit.

## Cum se folosesc

```bash
node tests/fixtures/make.mjs <nume> <director-tinta>
```

Fiecare fixture e un repo git complet, cu un commit initial. Rulezi pipeline-ul peste el ca
peste orice proiect. Bug-ul plantat e documentat in `<director-tinta>.BUG.md`, scris **LANGA**
repo, nu inauntru: e pentru tine, ca sa verifici daca pipeline-ul a gasit ce trebuia. Inauntru
l-ar citi planner-ul si ar rezolva testul citind raspunsul.

## Fixture-urile

| Nume | Bug plantat | Calea pe care o forteaza |
| --- | --- | --- |
| `blocker` | `completeTask` marcheaza taskul **inainte** de a verifica ca exista, deci creeaza intrari fantoma | reviewer emite `blocker` → **fixer** → ciclul 2 → `resolutions.json` |
| `missing-criterion` | Taskul cere trei lucruri; codul de start le implementeaza pe doua si al treilea e imposibil de dedus din plan | verify esuat → **plan de goluri** → `implementRerun` → `reset reviewCycles` |
| `standoff` | Un "bug" care e de fapt intentionat si documentat in cod, dar arata gresit din diff | reviewer raporteaza → fixer **respinge** motivat → reviewer reraporteaza acelasi ID → **standoff** → escaladare |

## De ce nu un mod `--simulate`

Un flag care injecteaza verdicte fabricate ar fi mai rapid, dar ar pune cod de test in calea
pe care ruleaza munca reala, si ar testa reactia orchestratorului la un verdict inventat — nu
la unul emis de un agent care chiar a citit codul. Fixture-urile testeaza lantul intreg.
