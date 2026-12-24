# Bilan DevOps et plan d'amélioration continue de MicroCRM

Ce document rassemble, à la date du **24/12/2026**, les résultats mesurés de la
chaîne DevOps de MicroCRM : métriques DORA, KPI du pipeline, résultats SonarQube
Cloud, tableaux de bord ELK, et les recommandations qui en découlent. Il
s'appuie sur les documents de référence, qui détaillent chaque sujet :

| Sujet | Document de référence |
|---|---|
| Définition des métriques, cibles | [kpi-dora.md](kpi-dora.md) (mesures initiales du 14/12) |
| Analyse SonarQube détaillée, plan de sécurité | [plan-securite.md](plan-securite.md) |
| Stack ELK, tableau de bord | [elk.md](elk.md) |
| Images, scan Trivy | [conteneurisation.md](conteneurisation.md) |
| Déploiement, sauvegarde, mise à jour | [plan-deploiement.md](plan-deploiement.md), [plan-sauvegarde.md](plan-sauvegarde.md), [plan-mise-a-jour.md](plan-mise-a-jour.md) |

**Période mesurée :** du 07/12/2026 (mise en place de la CI) au 24/12/2026, soit
15 exécutions du pipeline et 11 pushs sur `main`.

**Toutes les valeurs sont reproductibles** :

```shell
node misc/metrics/dora-kpi.js                                  # DORA, pipeline, SonarQube
node --experimental-websocket misc/metrics/capture-ecrans.js   # captures de ce document
```

Les KPI d'exécution viennent d'agrégations Elasticsearch sur l'index
`microcrm-logs-*`, les mêmes que celles du tableau de bord Kibana.

## 1. Synthèse

| Domaine | Indicateur | 14/12 | **24/12** | Cible | Tendance | Statut |
|---|---|---|---|---|---|---|
| DORA | Fréquence de déploiement | 3 / semaine | **2,5 / semaine** | Plusieurs par jour | ➡️ | 🟠 |
| DORA | Délai de mise en production (médiane) | 19,9 min | **12,8 min** | < 1 jour | ⬆️ | 🟢 |
| DORA | Taux d'échec des changements | 57 % | **45 %** | ≤ 15 % | ⬆️ | 🔴 |
| DORA | Délai de rétablissement (médiane) | 8,2 min | **28,8 h** | < 1 heure | ⬇️ | 🔴 |
| Pipeline | Durée totale (chemin critique) | 247 s | **253 s** | < 10 min | ➡️ | 🟢 |
| Pipeline | Réussite à la 1re tentative | 30 % | **44 %** | ≥ 80 % | ⬆️ | 🔴 |
| Qualité | Quality Gate (nouveau code) | Verte | **Verte** | Verte | ➡️ | 🟢 |
| Qualité | Couverture globale | 35,8 % | **35,8 %** | ≥ 60 % | ➡️ | 🔴 |
| Qualité | Notes sécurité / fiabilité / maintenabilité | C / C / A | **C / C / A** | A / A / A | ➡️ | 🔴 |
| Qualité | Duplication | 1,5 % | **1,3 %** | < 3 % | ⬆️ | 🟢 |
| Sécurité | CVE HIGH/CRITICAL corrigeables (Trivy) | 0 | **0** (3 exceptions datées) | 0 | ➡️ | 🟢 |
| Exécution | Taux de réponses 5xx | 2,9 % | **3,5 %** (2,6 % hors test volontaire) | < 1 % | ➡️ | 🔴 |
| Exécution | Temps de réponse API p95 | 71 ms | **33 ms** | < 300 ms | ⬆️ | 🟢 |

**En résumé :**
- **La livraison est rapide et le reste.** Un commit est livrable en
  13 minutes environ, et le pipeline complet dure environ 4 minutes.
- **Le socle s'est stabilisé.** Les trois derniers pushs (24/12) sont passés du
  premier coup, et le taux d'échec baisse (57 % → 45 %).
- **Deux faiblesses ressortent :**
  - le **délai de rétablissement** : un échec détecté un lundi par l'exécution
    planifiée n'a été traité que 2,4 jours plus tard ;
  - la **qualité du code applicatif d'origine** : couverture de 35,8 %, notes C,
    et une erreur 500 réelle.

  Ce sont les priorités du plan d'amélioration (section 6).

## 2. Métriques DORA

Rappel de l'adaptation (détails dans [kpi-dora.md](kpi-dora.md)) : faute de
production, un **déploiement** est un pipeline vert sur `main`. Un **échec** est
un push sur `main` dont le pipeline échoue.

| Métrique | Mesure au 24/12 | Détail |
|---|---|---|
| Fréquence de déploiement | **2,5 par semaine** | 6 pipelines verts sur `main` en 17 jours |
| Délai de mise en production | **12,8 min** (médiane) | 11 commits : de 4,6 min à 39,1 min, sauf deux commits du 07/12 restés en échec 6,9 jours |
| Taux d'échec des changements | **45 %** | 5 pushs en échec sur 11 |
| Délai de rétablissement | **28,8 h** (médiane) | 4 incidents : 5,6 min, 8,2 min, 2,4 jours, 6,9 jours |

### Lecture

- **Délai de mise en production : amélioré (19,9 → 12,8 min).** Les corrections
  de cette semaine ont été poussées et validées en une seule exécution.
- **Taux d'échec : en baisse, toujours élevé.** Comme au 14/12, **aucun échec
  n'est une régression fonctionnelle** : les tests back et front n'ont jamais
  échoué. Tous les échecs viennent des contrôles de sécurité :
  - Quality Gate SonarQube, sur du code de CI/CD nouveau ;
  - nouvelles CVE détectées par Trivy.

  Les contrôles ont donc joué leur rôle. Le coût est que ces échecs tombent sur
  `main` au lieu d'être arrêtés avant, dans une pull request.
- **Délai de rétablissement : dégradé (8,2 min → 28,8 h).** C'est l'indicateur
  le plus utile de ce bilan.
  - L'exécution planifiée du lundi 21/12 a détecté cinq nouvelles CVE, sans
    aucun changement de code, et a ouvert le ticket n° 2 automatiquement.
  - La détection a fonctionné, **mais personne n'a réagi avant le 24/12**.
  - Les incidents que le développeur provoque lui-même sont corrigés en
    quelques minutes. Ceux que l'extérieur provoque (nouvelles CVE) attendent la
    prochaine session de travail.
  - Recommandation R2, section 6.

## 3. Résultats du pipeline CI

### 3.1 Historique des exécutions

![Historique des exécutions dans GitHub Actions](images/bilan/github-pipelines.png)

| N° | Date (Paris) | Déclencheur | Commit | Résultat | Tentatives | Durée | Étape en échec (1re tentative) |
|---|---|---|---|---|---|---|---|
| #1 | 07/12 02:14 | push | `fc6b462` | ✅ | 2 | 1 min 40 s | SonarQube › analyse (configuration du projet) |
| #2 | 07/12 03:31 | push | `b661f8d` | ❌ | 1 | 2 min 56 s | Images › scan Trivy ; SonarQube › analyse |
| #3 | 07/12 03:40 | push | `cc4ae57` | ❌ | 1 | 3 min 23 s | SonarQube › analyse (Quality Gate) |
| #4 | 07/12 19:30 | planifiée | `cc4ae57` | ❌ | 1 | 3 min 5 s | SonarQube › analyse (Quality Gate) |
| #5 | 14/12 01:36 | push | `432f164` | ❌ | 1 | 2 min 49 s | Images › scan Trivy (CVE de Caddy) |
| #6 | 14/12 01:57 | push | `8c999ff` | ✅ | 2 | 3 min 22 s | Images › construction (`gradlew dependencies`, réseau) |
| #7 | 14/12 02:52 | push | `1382f28` | ❌ | 1 | 4 min 26 s | SonarQube › analyse (Quality Gate) |
| #8 | 14/12 03:00 | push | `0208482` | ✅ | 1 | 4 min 38 s | — |
| #9 | 14/12 03:15 | push | `15e0678` | ✅ | 1 | 4 min 26 s | — |
| #10 | 15/12 01:37 | planifiée | `15e0678` | ✅ | 1 | 4 min 57 s | — |
| #11 | 21/12 15:17 | planifiée | `15e0678` | ❌ | 1 | 4 min 53 s | Images › scan Trivy (5 nouvelles CVE, ticket n° 2) |
| #12 | 24/12 00:19 | push | `06700b6` | ❌ | 1 | 4 min 42 s | Images › scan Trivy ; SonarQube › analyse (injection de log) |
| #13 | 24/12 00:51 | push | `2726413` | ✅ | 1 | 4 min 24 s | — |
| #14 | 24/12 01:11 | push | `ed34fc9` | ✅ | 1 | 5 min 44 s | — |
| #15 | 24/12 01:18 | push | `b1bda92` | ✅ | 1 | 4 min 21 s | — |

Répartition des échecs par job (premières tentatives comprises) : SonarQube
Cloud **6**, images Docker (build et Trivy) **5**, back **0**, front **0**.

### 3.2 Durées (médianes des exécutions réussies)

![Détail d'une exécution : jobs, durées, artefacts](images/bilan/github-pipeline-detail.png)

| Job | Durée | Dont | Cible | Statut |
|---|---|---|---|---|
| Pipeline complet (chemin critique) | **253 s** | — | < 10 min | 🟢 |
| Back-end (build et tests) | 41 s | `gradlew build` 22 s | < 2 min | 🟢 |
| Front-end (tests et build) | 54 s | tests Karma 18 s, build de production 6 s | < 1 min | 🟢 |
| Images Docker (build et scan Trivy) | **199 s** | construction 157 s, scan 37 s | < 5 min | 🟢 |
| SonarQube Cloud | 76 s | analyse 68 s | < 3 min | 🟢 |

| Fiabilité du pipeline | Mesure | Cible | Statut |
|---|---|---|---|
| Réussite à la 1re tentative | **44 %** (16 tentatives) | ≥ 80 % | 🔴 |
| Instabilité : relance réussie sans changement de code | **2 sur 14** exécutions (#1 et #6) | < 5 % | 🔴 |

Le **job images est le chemin critique** : 157 s de construction sans cache,
dont la compilation de Caddy. C'est le premier levier pour accélérer (R7).

### 3.3 Artefacts et journaux

Chaque exécution publie trois artefacts : rapports de tests du back, données
d'entrée de l'analyse Sonar (classes compilées et couverture JaCoCo), rapport de
couverture du front. Les journaux complets sont consultables (ou téléchargeables
avec *Download log archive*) sur la page de chaque exécution, une fois connecté à
GitHub :
- succès de référence : [#15](https://github.com/bchaouki/P7-FSJA/actions/runs/51470600596) ;
- échec dû à de nouvelles CVE : #11 (21/12) ;
- échec Trivy et Sonar : #12 (24/12).

Extraits des contrôles reproduits en local le 24/12 (mêmes commandes que la CI) :

```text
# Scan Trivy 0.77.0 (--severity HIGH,CRITICAL --ignore-unfixed --exit-code 1), images sans cache
== microcrm/back:ci gate exit=0
== microcrm/front:ci gate exit=0

# Contrôle après déploiement (misc/deploy/smoke-test.sh)
OK    back en bonne santé            OK    API ressource absente
OK    front démarré                  OK    HTTP redirigé vers HTTPS
OK    page d'accueil                 OK    en-tête X-Content-Type-Options
OK    route Angular (/persons/1)     OK    en-tête X-Frame-Options
OK    API personnes                  OK    en-tête Server masqué
OK    API organisations              OK    port 8080 du back non publié
Déploiement validé.

# Test de restauration (misc/backup/restore.sh, puis Elasticsearch jetable)
caddy_data : contenu identique
caddy_config : contenu identique
es_snapshots : contenu identique
documents restaurés : 48 sur 48
```

## 4. Résultats SonarQube Cloud

![Synthèse SonarQube Cloud (code complet)](images/bilan/sonar-synthese.png)

| Mesure | Valeur au 24/12 |
|---|---|
| Quality Gate « Sonar way » (nouveau code) | **Passed** |
| Lignes de code | 1,7 k |
| Sécurité | **C** : 5 problèmes |
| Fiabilité | **C** : 41 problèmes |
| Maintenabilité | **A** : 7 problèmes |
| Couverture | **35,8 %** (200 lignes à couvrir) |
| Duplication | **1,3 %** |
| Points sensibles de sécurité à revoir | 0 |

**Note sur les 41 problèmes de fiabilité.** Au 14/12, SonarQube affichait
« 21 bugs ». Il compte désormais les **problèmes ayant un impact sur la
fiabilité**, ce qui inclut des règles d'accessibilité et de maintenabilité.
L'écart vient surtout de ce changement de calcul. Seuls 7 problèmes sont
réellement nouveaux (règle `shell:S7688`, `[[` au lieu de `[` dans les scripts
bash de sauvegarde, de contrôle et d'initialisation ELK). Ils sont **corrigés
dans ce commit**, et les scripts ont été retestés.

![Problèmes ouverts, triés par priorité](images/bilan/sonar-problemes.png)

Répartition des 46 problèmes ouverts (39 après la correction des scripts) :

| Catégorie | Règles | Nombre | Origine | Recommandation |
|---|---|---|---|---|
| Promesses non gérées | `typescript:S9383`, `S7059` | 13 | Composants Angular d'origine | R5 |
| Accessibilité des formulaires et tableaux | `Web:InputWithoutLabelCheck`, `Web:S6853`, `Web:S5256` | 14 | Templates Angular d'origine | R5 |
| CORS activé | `java:S5122` | 3 | Dépôts Spring Data REST, devenus inutiles (même origine via Caddy) | R5 |
| Injection de champs (`@Autowired`) | `java:S6813` | 4 | Jeu de données initial, test | R5 |
| Divers | `S7773`, `S5960`, `S5725` (SRI), `S8569` (verrouillage Gradle) | 5 | Code d'origine, `build.gradle` | R5, R6 |
| Scripts bash | `shell:S7688` | 7 | Scripts DevOps | **Corrigé** |

Aucun problème de sécurité ne vient du travail CI/CD. Les 5 problèmes de
sécurité restants (CORS ×3, SRI, verrouillage Gradle) sont analysés dans le
[plan de sécurité](plan-securite.md), section 1.2.

## 5. Tableaux de bord ELK

### 5.1 Tableau de bord « MicroCRM - Logs applicatifs »

![Tableau de bord Kibana : logs, erreurs, codes HTTP, temps de réponse](images/bilan/kibana-dashboard.png)

Contenu du tableau de bord (Grafana n'est pas utilisé : Kibana couvre le
besoin, et éviter un outil de plus évite aussi une surface d'attaque de plus) :
- **indicateurs** : logs reçus, erreurs, requêtes HTTP, p95 ;
- **volume de logs** par service ;
- **erreurs et avertissements** dans le temps ;
- **répartition** par niveau et par code HTTP ;
- **temps de réponse** moyen et p95 ;
- **URL les plus lentes** ;
- **dernières erreurs**.

### 5.2 Exploration des erreurs (Discover)

![Recherche « Dernières erreurs » : 500 du front et exception du back corrélées](images/bilan/kibana-erreurs.png)

La recherche enregistrée `log.level : "error"` met côte à côte, à la même
milliseconde, la réponse **500 servie par Caddy** (`DELETE /api/organizations/1`)
et l'**exception du back** qui l'a causée (`ConcurrentModificationException`).
C'est l'intérêt de centraliser les logs du front et du back au même endroit.

### 5.3 KPI d'exécution (24/12, 465 logs)

| KPI | Mesure | Seuil d'alerte | Statut |
|---|---|---|---|
| Logs reçus | 465 : front 360, back 105 | — | — |
| Répartition par niveau | info 401, warn 42, **error 22** | — | — |
| Taux de réponses 5xx | **3,5 %** (11 sur 313). Hors 3 réponses 502 provoquées en arrêtant le back pour tester le contrôle : **2,6 %** | > 1 % | 🔴 |
| Taux de réponses 4xx | **10,9 %** (34 sur 313), provoquées par le script de trafic | > 10 % | 🟠 |
| Temps de réponse de l'API (213 requêtes) | médiane **9,8 ms**, p95 **33 ms**, p99 **2 695 ms** | p95 > 300 ms | 🟢 |
| Exceptions du back | `ConcurrentModificationException` : **8** | Tout nouveau type | 🔴 |

**Ce que montrent ces valeurs** (trafic de démonstration,
`misc/elk/generate-traffic.sh`) :
1. **Bug confirmé** : chaque suppression d'une organisation liée à des
   personnes renvoie une 500. C'est la seule exception du back, et la seule
   cause réelle de 5xx (R1).
2. **Démarrage à froid** : le p99 de 2,7 s et la ligne `/api/persons/0`
   (moyenne 625 ms) correspondent aux premières requêtes après un redémarrage
   du back. Le contrôle après déploiement les envoie justement à ce moment-là.
   Le régime établi est bon (p95 de 33 ms) : la JVM se « réchauffe » (R10).
3. **La chaîne de mesure fonctionne de bout en bout** : l'arrêt volontaire du
   back est apparu immédiatement dans Kibana (502 côté front).

## 6. Recommandations d'amélioration continue

Chaque recommandation vise un indicateur mesuré dans ce bilan, avec une cible
vérifiable au prochain bilan.

| # | Priorité | Recommandation | Indicateur visé | Valeur actuelle → cible | Échéance |
|---|---|---|---|---|---|
| R1 | **P1** | Corriger la 500 sur `DELETE /api/organizations/{id}` (détacher les personnes avant suppression, ou renvoyer 409), avec un test d'intégration | Taux 5xx, exceptions du back | 2,6 % → **0 %** | Janvier 2027 |
| R2 | **P1** | Traiter tout échec de l'exécution planifiée **sous 24 h** : ticket assigné, notification par e-mail, et ce bilan relu chaque lundi. Fermer les tickets n° 1 et n° 2, dont les causes sont corrigées | Délai de rétablissement | 28,8 h → **< 24 h**, puis < 1 h | Immédiat |
| R3 | **P1** | Travailler sur des branches avec pull request, et protéger `main` : CI verte obligatoire avant fusion. Contrôles en amont : SonarLint dans l'IDE, `docker build` et Trivy en local | Taux d'échec, réussite à la 1re tentative | 45 % → **≤ 15 %** ; 44 % → **≥ 80 %** | Janvier 2027 |
| R4 | P2 | Écrire des tests : services et composants Angular, contrôleurs REST, cas d'erreur (404, 409) | Couverture globale | 35,8 % → **60 %** | T1 2027 |
| R5 | P2 | Corriger le code d'origine signalé par SonarQube : gérer les promesses, ajouter les labels et en-têtes de tableau, retirer le CORS, injection par constructeur | Notes sécurité et fiabilité | C / C → **A / A** | T1 2027 |
| R6 | P2 | Mener les migrations planifiées : Node 24, Angular 21+, Spring Boot 4 ([plan de mise à jour](plan-mise-a-jour.md)). Activer le verrouillage des dépendances Gradle | Exceptions Trivy, composants hors support | 3 exceptions, 3 composants → **0** | Avant le 31/01/2027 (Spring Boot 4) |
| R7 | P2 | Cache de build Docker en CI (`docker buildx` avec `cache-from: type=gha`) et réessai automatique des téléchargements Gradle et npm | Durée du job images, instabilité | 199 s → **< 90 s** ; 2/14 → **< 5 %** | T1 2027 |
| R8 | P3 | Règles d'alerte Kibana : taux de 5xx > 1 % sur 5 min, nouveau type d'exception dans le back | Délai de détection en exécution | Manuel → **< 5 min** | T1 2027 |
| R9 | P3 | Déploiement continu : publication des images dans GitHub Container Registry, puis job de déploiement avec approbation ([plan de déploiement](plan-deploiement.md), section 6) | Fréquence de déploiement « réelle » | 0 (pas de production) → **à chaque fusion** | T2 2027 |
| R10 | P3 | Réduire le démarrage à froid : CDS (Class Data Sharing) de la JVM, et requêtes de « réchauffage » avant d'ouvrir le trafic | Temps de réponse p99 | 2 695 ms → **< 500 ms** | T2 2027 |
| R11 | P3 | Base persistante PostgreSQL avec sauvegarde `pg_dump` ([plan de sauvegarde](plan-sauvegarde.md), section 5) | Perte de données au redémarrage | Totale → **≤ 24 h (RPO)** | Avant tout usage réel |
| R12 | P3 | Publier ce rapport automatiquement : `dora-kpi.js` exécuté par l'exécution planifiée, résultat dans le résumé du job (`$GITHUB_STEP_SUMMARY`) | Effort de suivi | Manuel → **automatique chaque lundi** | T1 2027 |

### Boucle d'amélioration

L'amélioration continue repose sur un cycle court et des mesures automatiques :

| Rythme | Mesurer | Analyser | Agir |
|---|---|---|---|
| **À chaque push** | CI : tests, Quality Gate, Trivy | Échec = blocage, cause dans le journal | Corriger avant toute autre tâche |
| **Chaque lundi** | Exécution planifiée, `dora-kpi.js`, tableau de bord Kibana | Nouvelles CVE ? KPI en dérive ? | Ticket sous 24 h (R2), PR Dependabot |
| **Chaque mois** | Test de restauration, bilan complet (ce document) | Comparaison avec le bilan précédent (colonne « Tendance ») | Repriorisation des recommandations |
| **Chaque trimestre** | Inventaire des versions et fins de support | Exceptions Trivy, migrations | Mise à jour de la feuille de route |

**Prochain bilan :** fin janvier 2027. Il vérifiera en priorité R1 à R3 (5xx à 0,
rétablissement sous 24 h, taux d'échec en baisse grâce aux pull requests) et
l'avancement de la migration vers Spring Boot 4, imposée par l'expiration des
exceptions Trivy le 31/01/2027.
