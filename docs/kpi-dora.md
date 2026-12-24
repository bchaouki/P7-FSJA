# Métriques DORA et KPI opérationnels

Ce document définit les indicateurs de MicroCRM, leurs cibles, et leur valeur
mesurée au **14/12/2026**, sur la période du 07/12/2026 (mise en place de la CI) au
14/12/2026.

> Mesures à jour et évolution depuis le 14/12 : [bilan du 24/12/2026](bilan-amelioration-continue.md).

Les métriques du pipeline et de la qualité sont **calculées, pas estimées**, par
`misc/metrics/dora-kpi.js` à partir des API publiques de GitHub Actions et de
SonarQube Cloud :

```shell
node misc/metrics/dora-kpi.js   # rapport Markdown à jour sur la sortie standard
```

Les KPI d'exécution (erreurs, temps de réponse) viennent des logs centralisés dans
la stack ELK ([docs/elk.md](elk.md)).

## 1. Métriques DORA

Les quatre métriques DORA (DevOps Research and Assessment) mesurent la
**vitesse** (fréquence, délai) et la **stabilité** (taux d'échec, rétablissement)
de la livraison logicielle.

**Adaptation au projet.** MicroCRM n'a pas encore d'environnement de production :
le pipeline s'arrête à des images Docker construites, testées et scannées. Un
**déploiement** est donc ici un **pipeline CI vert sur `main`**, c'est-à-dire une
version livrable. Un **échec de changement** est un push sur `main` dont le
pipeline échoue. Quand un déploiement continu sera en place, les mêmes calculs
s'appliqueront au job de déploiement.

| Métrique | Définition retenue | Mesure | Cible (niveau « Elite » DORA) | Statut |
|---|---|---|---|---|
| Fréquence de déploiement | Pipelines verts sur `main` par semaine | **3 par semaine** | À la demande, plusieurs par jour | 🟠 |
| Délai de mise en production | Médiane : commit → fin du 1er pipeline vert qui le contient | **19,9 min** | < 1 jour | 🟢 |
| Taux d'échec des changements | Pushs sur `main` dont le pipeline échoue / pushs | **57 %** (4 sur 7) | ≤ 15 % | 🔴 |
| Délai de rétablissement | Médiane : 1er échec sur `main` → pipeline vert suivant | **8,2 min** | < 1 heure | 🟢 |

Détail des délais de mise en production (7 commits) : 4,8 min, 8,5 min, 12,8 min,
19,9 min, 39,1 min, et deux fois 6,9 jours. Les deux valeurs de 6,9 jours sont les
commits du 07/12, restés en échec (Quality Gate) jusqu'à la reprise du travail le
14/12. C'est pourquoi la **médiane**, et non la moyenne, est la mesure de référence :
une semaine sans activité ne doit pas masquer la vitesse réelle du pipeline.

Les trois incidents ont été rétablis en 5,6 min, 8,2 min et 6,9 jours (même raison).

### Lecture

- **La vitesse est bonne.** Un changement est livrable environ 20 minutes après
  le commit, et le pipeline complet dure environ 4 minutes.
- **Le taux d'échec est élevé, mais il s'explique.** Les échecs ne sont pas des
  régressions de l'application : les tests back et front n'ont **jamais** échoué.
  Ce sont les nouveaux contrôles de sécurité qui ont fait leur travail pendant la
  mise en place de la CI :

  | Cause | Échecs | Exemple |
  |---|---|---|
  | Quality Gate SonarQube Cloud | 5 | Note de sécurité C sur du nouveau code (`npm ci` sans `--ignore-scripts`, chemin non maîtrisé dans un script) |
  | Scan Trivy des images | 2 | CVE HIGH publiées dans Caddy, détectées puis corrigées |
  | Instabilité (probablement réseau) | 1 | Échec de `./gradlew dependencies` pendant la construction de l'image, réussi à la relance sans changement de code |

  Chaque échec a bloqué une faille **avant** qu'elle ne soit livrée : c'est le rôle
  des contrôles. Le taux devrait baisser maintenant que le socle est stabilisé.
  Si ce n'est pas le cas, il faudra exécuter ces contrôles plus tôt (voir le plan
  d'action).

## 2. KPI du pipeline CI

Médianes des jobs réussis (10 tentatives d'exécution, 8 exécutions) :

| KPI | Mesure | Cible | Statut |
|---|---|---|---|
| Durée totale du pipeline (chemin critique) | **247 s (≈ 4 min)** | < 10 min | 🟢 |
| Temps de build back (`gradlew build`, tests compris) | **24 s** (job : 43 s) | < 2 min | 🟢 |
| Temps des tests back (exécution JUnit, mesure locale) | **0,6 s** pour 2 tests ; `gradlew test` complet : 60 s en local, contexte Spring compris | < 1 min | 🟢 |
| Temps des tests front (Karma, ChromeHeadless) | **19 s** pour 8 tests | < 1 min | 🟢 |
| Temps de build front (production) | **5 s** | < 1 min | 🟢 |
| Construction des images Docker | **156 s** | < 5 min | 🟢 |
| Scan Trivy des images | **37 s** | < 2 min | 🟢 |
| Analyse SonarQube Cloud | **68 s** | < 3 min | 🟢 |
| Taux de réussite à la 1re tentative | **30 %** | ≥ 80 % | 🔴 |
| Instabilité (relance réussie sans changement de code) | **2 sur 8** exécutions | < 5 % | 🔴 |

- L'**étape la plus longue** est la construction des images (156 s, dont la
  compilation de Caddy). C'est le premier levier si le pipeline doit accélérer :
  cache de build Docker entre exécutions.
- Le **nombre de tests** est faible (2 back, 8 front). Les durées sont bonnes,
  mais la couverture l'est moins (section suivante).

## 3. KPI de qualité (SonarQube Cloud)

| KPI | Mesure | Cible | Statut |
|---|---|---|---|
| Quality Gate « Sonar way » (nouveau code) | **Verte** (rouge → verte en 8 min au dernier incident) | Verte à chaque push | 🟢 |
| Couverture du nouveau code | Conforme (≥ 80 %, condition de la gate) | ≥ 80 % | 🟢 |
| Couverture globale | **35,8 %** | ≥ 60 % | 🔴 |
| Duplication | **1,5 %** | < 3 % | 🟢 |
| Maintenabilité / revue des points sensibles | **A / A** (100 % revus) | A / A | 🟢 |
| Fiabilité | **C** : 21 bugs | A | 🔴 |
| Sécurité | **C** : 5 vulnérabilités | A | 🔴 |
| Vulnérabilités HIGH/CRITICAL corrigeables dans les images (Trivy) | **0** (3 exceptions justifiées, échéance 31/01/2027) | 0 | 🟢 |

La Quality Gate ne porte que sur le **nouveau code**. Les notes C viennent toutes
du **code applicatif d'origine**, aucune du travail CI/CD :

| Problème | Nombre | Où |
|---|---|---|
| Promesses non gérées (`typescript:S9383`) | 12 | Composants Angular |
| Champs de formulaire sans label (accessibilité) | 7 | Templates Angular |
| Tableau sans en-têtes, assertion hors test | 2 | Front, test back |
| CORS activé (`@CrossOrigin`) | 3 | Dépôts Spring Data REST |
| Pas de verrouillage des dépendances Gradle | 1 | `build.gradle` |
| Script sans contrôle d'intégrité (SRI) | 1 | `index.html` |

Les 3 alertes CORS sont désormais **sans objet** : depuis la conteneurisation, le
front appelle l'API sur la même origine (`/api` via Caddy). Le CORS peut être
retiré sans effet sur l'application.

## 4. KPI d'exécution (logs centralisés ELK)

Calculés sur les logs indexés dans Elasticsearch, et visibles en continu dans le
tableau de bord Kibana « MicroCRM - Logs applicatifs ».

| KPI | Définition | Mesure | Seuil d'alerte | Statut |
|---|---|---|---|---|
| Fréquence des erreurs | Logs de niveau `error` par heure (back et front) | **5** sur la période | > 0 exception back par heure | 🔴 |
| Taux d'erreurs serveur | Réponses 5xx / requêtes HTTP | **2,9 %** (2 sur 70) | > 1 % | 🔴 |
| Taux d'erreurs client | Réponses 4xx / requêtes HTTP | **11,4 %** (8 sur 70) | > 10 % | 🟠 |
| Temps de réponse de l'API | Médiane / p95 / p99 sur `/api/*` | **12 / 71 / 343 ms** | p95 > 300 ms | 🟢 |
| Exceptions du back par type | `error.type` des logs Spring | `ConcurrentModificationException` : 2 | Tout nouveau type | 🔴 |

**Mise en garde** : ces valeurs viennent du trafic de démonstration
(`misc/elk/generate-traffic.sh`), qui provoque volontairement des erreurs 404, 400
et 500. Elles valident la chaîne de mesure, pas le comportement d'utilisateurs
réels. Le p99 (343 ms) correspond aux premières requêtes après le démarrage de la
JVM.

Elles révèlent néanmoins une **anomalie réelle** : la suppression d'une organisation
liée à des personnes renvoie toujours une 500 (`ConcurrentModificationException`).

## 5. Plan d'action

Par ordre de priorité, avec l'indicateur qu'il doit améliorer :

| Action | KPI visé |
|---|---|
| Corriger la 500 sur `DELETE /api/organizations/{id}`, avec un test d'intégration | Taux 5xx, fréquence des erreurs, couverture |
| Exécuter les contrôles avant le push : analyse SonarLint dans l'IDE, `docker build` et Trivy en local, travail sur branche avec pull request | Taux d'échec des changements, réussite à la 1re tentative |
| Retirer le CORS devenu inutile, gérer les promesses Angular, ajouter les labels de formulaire | Notes de sécurité et de fiabilité (C → A) |
| Écrire des tests sur les services et composants Angular, et les contrôleurs REST | Couverture globale (35,8 % → 60 %) |
| Réessayer automatiquement les téléchargements Gradle et npm ; cache de build Docker en CI | Instabilité, durée du pipeline |
| Mettre en place le déploiement continu (publication des images, déploiement) | Fréquence de déploiement « réelle » |
| Alertes Kibana sur le taux de 5xx et les exceptions du back | Délai de détection et de rétablissement en exécution |

## 6. Suivi

| Indicateur | Source | Fréquence de revue |
|---|---|---|
| DORA, pipeline, qualité | `node misc/metrics/dora-kpi.js` | Chaque semaine, après l'exécution planifiée du lundi |
| Quality Gate, failles des images | Pipeline CI (bloquant) | À chaque push |
| Erreurs, temps de réponse | Tableau de bord Kibana | En continu (rafraîchi toutes les 30 s) |
