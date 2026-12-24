# Plan de sécurité de MicroCRM

Ce document réunit l'**analyse SonarQube Cloud** du code (vulnérabilités,
duplications, complexité, règles critiques, couverture), les **mesures de sécurité
en place** sur toute la chaîne (code, CI, images, exécution, supervision) et le
**plan d'action** priorisé.

Analyse au **14/12/2026**, commit `0208482`, Quality Gate **verte**. Les données
viennent de l'API publique de SonarQube Cloud (projet `bchaouki_P7-FSJA`) :
1 429 lignes de code, 39 problèmes ouverts, 0 point sensible (hotspot) à revoir.

## 1. Analyse SonarQube Cloud

### 1.1 Synthèse

| Axe | Résultat | Note | Appréciation |
|---|---|---|---|
| Vulnérabilités | 5 (3 CORS, 1 SRI, 1 verrouillage de dépendances) | Sécurité **C** | 🔴 À traiter |
| Points sensibles (hotspots) | 0 ouvert | Revue **A** (100 %) | 🟢 |
| Bugs | 21 | Fiabilité **C** | 🔴 À traiter |
| Duplications | 1,5 % (1 bloc de 14 lignes) | Seuil < 3 % | 🟢 |
| Complexité | Cyclomatique 111, cognitive 23 (projet entier) | Maintenabilité **A** | 🟢 Faible |
| Règles critiques violées | 1 `CRITICAL`, 0 `BLOCKER` | | 🟠 |
| Couverture | 35,8 % (lignes 39 %, branches 13,8 %) | Seuil ≥ 80 % sur le nouveau code | 🔴 Globale insuffisante |

Les notes C portent sur le **code applicatif d'origine**. Le code ajouté pour la
CI/CD respecte la Quality Gate, qui ne contrôle que le nouveau code.

### 1.2 Vulnérabilités

| # | Règle | Fichier | Gravité | Analyse | Risque réel |
|---|---|---|---|---|---|
| V1 | `java:S5122` CORS non restreint | `SpringDataRestCustomization.java:15` | Moyenne | `allowedOrigins("*")` pour `GET`, `POST`, `PATCH`, `DELETE` : **n'importe quel site** peut appeler l'API depuis le navigateur d'un visiteur | 🔴 Élevé : l'API n'a pas d'authentification (voir 2.2) |
| V2 | `java:S5122` | `PersonRepository.java:12` | Moyenne | `@CrossOrigin` sans restriction | Idem V1 |
| V3 | `java:S5122` | `OrganizationRepository.java:8` | Moyenne | Idem | Idem V1 |
| V4 | `Web:S5725` ressource externe sans contrôle d'intégrité | `front/src/index.html:9` | Faible | Bulma est chargé depuis `cdn.jsdelivr.net` sans attribut `integrity` : un CDN compromis pourrait injecter du contenu | 🟠 Chaîne d'approvisionnement |
| V5 | `text:S8569` pas de fichier de verrouillage | `back/build.gradle` | Moyenne | Sans `gradle.lockfile`, les dépendances transitives peuvent changer d'un build à l'autre | 🟠 Reproductibilité, chaîne d'approvisionnement |

**V1 à V3 n'ont plus de raison d'être.** Depuis la conteneurisation, le front appelle
l'API sur la **même origine** (`https://localhost/api`, relayé par Caddy). Le CORS
peut être supprimé entièrement, sans effet sur l'application, ce qui ferme la faille
au lieu de la restreindre.

Vulnérabilités déjà **détectées et corrigées** pendant la mise en place de la CI
(la Quality Gate a bloqué le pipeline) :

| Règle | Problème | Correction |
|---|---|---|
| `docker:S6505` | `npm ci` exécutait les scripts d'installation des paquets | `npm ci --ignore-scripts` (Dockerfile et CI) |
| `docker:S6505`, `docker:S8543` | `npx ng build` pouvait télécharger un paquet non figé | `npm run build` (Angular CLI du lockfile) |
| `jssecurity:S8707` | Écriture dans un chemin reçu en argument (générateur Kibana) | Chemin de sortie fixe |

### 1.3 Duplications de code

Densité **1,5 %**, soit **28 lignes** en **2 blocs miroirs** (un seul doublon) :

| Bloc | Emplacements | Contenu |
|---|---|---|
| 14 lignes | `Organization.java:67-80` et `Person.java:90-103` | Champs d'audit `createdAt` / `updatedAt` (`@CreationTimestamp`, `@UpdateTimestamp`) et leurs accesseurs |

Recommandation : déplacer ces champs dans une classe mère `@MappedSuperclass`
(par exemple `AuditableEntity`) dont héritent les deux entités. C'est une
amélioration de maintenabilité, sans enjeu de sécurité ; elle est sous le seuil
de 3 %.

### 1.4 Zones à forte complexité

Le projet est **peu complexe** : complexité cognitive totale de 23, et **aucune
fonction** ne dépasse le seuil de Sonar (15 par fonction). Les zones à surveiller
sont celles qui cumulent la complexité la plus élevée et une **faible couverture** :

| Fichier | Cyclomatique | Cognitive | Couverture | Lecture |
|---|---|---|---|---|
| `front/.../person-details.component.ts` | **21** | **7** | 26,7 % | Fichier le plus complexe et peu testé, avec 7 promesses non gérées et la seule règle critique (1.5). **Zone de risque n° 1** |
| `front/.../organization-details.component.ts` | 11 | 4 | 36 % | Même structure que le précédent, 3 promesses non gérées |
| `back/.../Person.java` | 17 | 1 | 45,2 % | Complexité due aux accesseurs (16 méthodes), et un `@PreRemove` **lié à l'erreur 500** relevée dans les logs (`ConcurrentModificationException` à la suppression d'une organisation) |
| `back/.../Organization.java` | 11 | 2 | 36,4 % | Accesseurs et relation `@ManyToMany` |
| `front/.../organization.service.ts` | 9 | 2 | **12,5 %** | Appels HTTP de l'API presque pas testés |
| `front/.../person.service.ts` | 7 | 2 | **14,8 %** | Idem |

### 1.5 Règles critiques violées

| Règle | Gravité | Impact | Nombre | Où | Pourquoi c'est important |
|---|---|---|---|---|---|
| `typescript:S7059` opération asynchrone dans un constructeur | **CRITICAL** | Fiabilité et maintenabilité **HIGH** | 1 | `person-details.component.ts:33` | Le constructeur lance `fetchAll()` sans attendre ni gérer d'erreur : comportement imprévisible, échec silencieux. À déplacer dans `ngOnInit` |
| `typescript:S9383` promesses non gérées | Majeure | Fiabilité | **12** | Composants Angular | Une erreur de l'API (500, réseau) est **avalée sans message** : l'utilisateur n'est pas prévenu et l'erreur n'apparaît dans aucun log. Ajouter un `.catch` qui affiche et journalise l'erreur |
| `java:S5122` CORS | Majeure | Sécurité | 3 | Back | Voir V1 à V3 |
| `text:S8569` verrouillage des dépendances | Majeure | Sécurité | 1 | `build.gradle` | Voir V5 |
| `Web:InputWithoutLabelCheck`, `Web:S6853`, `Web:S5256` | Majeure | Fiabilité (accessibilité) | 7 + 6 + 1 | Templates Angular | Champs et tableaux inaccessibles aux lecteurs d'écran |
| `java:S6813` injection par champ | Majeure | Maintenabilité | 4 | Fixture et test back | Préférer l'injection par constructeur |
| `java:S5960` assertion en code de production | Majeure | Fiabilité | 1 | `PersonRepositoryIntegrationTest.java:33` | **Faux positif** : c'est un fichier de test, analysé à tort comme du code de production (voir 1.6) |

Aucune règle `BLOCKER` n'est violée.

### 1.6 Couverture de tests

| Mesure | Valeur |
|---|---|
| Couverture globale | **35,8 %** |
| Lignes | 39 % (122 lignes non couvertes sur 200) |
| Branches (conditions) | **13,8 %** (25 non couvertes sur 29) |
| Tests | Back : 2 (contexte Spring, dépôt JPA). Front : 8 (Karma) |
| Nouveau code | ≥ 80 %, condition respectée de la Quality Gate |

| Bien couvert | Peu ou pas couvert |
|---|---|
| `SpringDataRestCustomization.java` 100 %, `main-dashboard.component.ts` 100 %, `InitialDataFixture.java` 92 % | `organization.service.ts` 12,5 %, `person.service.ts` 14,8 %, `person-details.component.ts` 26,7 %, `Organization.java` 36,4 % |

- **Les branches sont presque pas testées** (13,8 %) : les cas d'erreur (ressource
  absente, réponse 500, saisie invalide) ne sont pas vérifiés. C'est cohérent avec
  les 12 promesses sans gestion d'erreur.
- **Défaut de mesure** : les 2 fichiers de test du back
  (`MicroCRMApplicationTests.java`, `PersonRepositoryIntegrationTest.java`)
  apparaissent comme du code de production à couvrir. Cela fausse la couverture à
  la baisse et crée le faux positif `java:S5960`. Correction : ajouter
  `back/src/test/**` à `sonar.exclusions` (ces fichiers restent analysés comme tests
  par `sonar.tests`).

## 2. Mesures de sécurité en place

### 2.1 Par couche

| Couche | Mesure | Où |
|---|---|---|
| **Code** | Analyse SonarQube Cloud à chaque push et chaque semaine ; Quality Gate « Sonar way » **bloquante** (note A en sécurité, fiabilité et maintenabilité, 100 % des points sensibles revus, couverture ≥ 80 % et duplication < 3 % sur le nouveau code) | `ci.yml`, `sonar-project.properties` |
| **Chaîne d'approvisionnement** | Actions GitHub figées par **SHA** ; wrapper Gradle validé ; `npm ci` reproductible **sans scripts d'installation** ; pas de `npx` ; images de base officielles en **versions figées** ; Caddy recompilé avec dépendances corrigées | `ci.yml`, `Dockerfile` |
| **CI** | Droits minimaux (`contents: read`) ; secrets GitHub (jamais dans le code) ; analyses de forks et de Dependabot sans accès aux secrets ; exécution hebdomadaire et **ticket automatique** en cas d'échec | `ci.yml` |
| **Images** | Multi-étapes (aucun outil de build livré) ; Alpine minimale ; `apk upgrade` ; **utilisateur non root** (UID 10001) ; scan **Trivy bloquant** (HIGH/CRITICAL corrigeables) ; exceptions justifiées **avec date d'expiration** | `Dockerfile`, `.trivyignore`, [conteneurisation.md](conteneurisation.md) |
| **Exécution** | Système de fichiers **en lecture seule** ; `cap_drop: ALL` ; `no-new-privileges` ; limites mémoire et CPU ; back sur un **réseau interne** sans port publié ; HTTPS automatique, HTTP redirigé ; en-têtes `nosniff`, `X-Frame-Options DENY`, `Referrer-Policy` ; en-tête `Server` retiré ; Actuator limité à `health` sans détails | `docker-compose.yml`, `Caddyfile`, `application.properties` |
| **Supervision** | Logs centralisés (ELK) ; authentification Elasticsearch ; Logstash limité à l'écriture ; Kibana et GELF sur `127.0.0.1` ; en-têtes HTTP sensibles non journalisés ; **rétention de 7 jours** | [elk.md](elk.md) |
| **Secrets** | `.env` ignoré par Git (modèle `.env.example`) ; mots de passe ELK **obligatoires** au lancement ; contexte de build Docker sans `.git` ni `.env` | `.gitignore`, `.dockerignore` |

### 2.2 Risques hors du champ de SonarQube

L'analyse statique ne voit pas tout. Ces risques viennent de la revue de
l'architecture :

| Risque | Gravité | Commentaire |
|---|---|---|
| **API sans authentification** | 🔴 Élevée | Toute personne qui atteint le site peut lire, créer, modifier et supprimer des personnes et organisations. Acceptable pour une démonstration locale, **bloquant pour une mise en production** |
| Pas d'en-tête **Content-Security-Policy** ni **HSTS** | 🟠 Moyenne | Réduirait l'impact d'une injection de script et forcerait le HTTPS durablement |
| Pas de limitation de débit | 🟠 Moyenne | L'API et la création de données peuvent être saturées |
| Erreurs du front invisibles | 🟠 Moyenne | Les erreurs JavaScript du navigateur ne sont pas collectées (seules les requêtes HTTP le sont, via Caddy) |
| 5 CVE Spring acceptées (`spring-webmvc`, `spring-web`, `spring-beans`) | 🟢 Faible | Code vulnérable non utilisé (XSLT, SSE, WebFlux sur Jetty, liaison de données), exception expirant le **31/01/2027** : migration vers Spring Boot 4 à planifier |
| Stack ELK sans TLS | 🟢 Faible (local) | Trafic interne au réseau Docker ; TLS requis hors poste de développement |

## 3. Plan d'action

Priorités : **P1** avant toute mise en production, **P2** dans le mois, **P3** amélioration continue.

| Prio. | Action | Traite | Vérification |
|---|---|---|---|
| P1 | **Supprimer le CORS** (`@CrossOrigin` et `cors.addMapping`), devenu inutile depuis que front et API partagent la même origine | V1, V2, V3 | Sonar : 0 `java:S5122`, application fonctionnelle |
| P1 | **Ajouter une authentification** à l'API (Spring Security, par exemple OAuth2 / OIDC) et restreindre les suppressions | Risque 2.2 | Test : `401` sans jeton |
| P1 | **Corriger la 500** sur `DELETE /api/organizations/{id}` (`@PreRemove` de `Person`) avec un test d'intégration | Fiabilité, zone de complexité | Kibana : 0 `ConcurrentModificationException` |
| P1 | Gérer les **promesses** du front (`.catch` avec message utilisateur) et sortir l'appel asynchrone du constructeur | 12 × `S9383`, `S7059` (critique) | Sonar : règles levées |
| P2 | **Embarquer Bulma** via npm (servi par Caddy) ou ajouter `integrity` + `crossorigin` | V4 | Sonar : 0 `Web:S5725` |
| P2 | Activer le **verrouillage des dépendances** Gradle (`dependencyLocking`, `gradle.lockfile` commité) | V5 | Sonar : 0 `text:S8569` |
| P2 | En-têtes **Content-Security-Policy** et **Strict-Transport-Security** dans Caddy | Risque 2.2 | Inspection des en-têtes HTTP |
| P2 | Corriger la **mesure** : `back/src/test/**` dans `sonar.exclusions` | Faux positif `S5960`, couverture | Tests absents des fichiers à couvrir |
| P2 | **Tests** des services et composants Angular (cas d'erreur compris) et des API REST | Couverture 35,8 % → 60 %, branches 13,8 % | Rapport Sonar |
| P3 | Labels et en-têtes de tableau (accessibilité) | 14 règles `Web:*` | Note de fiabilité A |
| P3 | Classe mère `@MappedSuperclass` pour les champs d'audit | Duplication 1,5 % → 0 % | Sonar |
| P3 | Injection par constructeur dans la fixture et les tests | 4 × `S6813` | Sonar |
| P3 | Migration vers **Spring Boot 4** | 5 CVE acceptées (échéance **31/01/2027**) | Trivy sans exception |
| P3 | Collecte des erreurs JavaScript du navigateur et **alertes Kibana** (taux de 5xx, exceptions du back) | Détection en exécution | Alerte déclenchée en test |

**Objectif à l'issue de P1 et P2** : notes de sécurité et de fiabilité SonarQube
**A**, 0 vulnérabilité ouverte, couverture globale ≥ 60 %, API authentifiée.

## 4. Gouvernance

| Contrôle | Fréquence | Effet |
|---|---|---|
| Quality Gate SonarQube Cloud | Chaque push et chaque lundi | **Bloque** le pipeline |
| Scan Trivy des images | Chaque push et chaque lundi | **Bloque** le pipeline ; les nouvelles CVE sont détectées sans modification du code |
| Exceptions de sécurité (`.trivyignore`) | À leur date d'expiration | Expirées, elles font de nouveau échouer la CI : correction ou nouvelle justification obligatoire |
| Échec de l'exécution hebdomadaire | Chaque lundi | Ticket GitHub ouvert automatiquement, à traiter dans la semaine |
| Revue de ce plan et des KPI | Chaque semaine (`node misc/metrics/dora-kpi.js`) | Suivi de l'avancement du plan d'action ([kpi-dora.md](kpi-dora.md)) |
| Logs et erreurs en exécution | En continu (Kibana) | Détection des erreurs 5xx et des exceptions |

Règle : **aucune vulnérabilité n'est acceptée sans justification écrite et date
d'expiration**, et toute exception est documentée ici ou dans `.trivyignore`.
