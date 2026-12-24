# Plan de mise à jour de MicroCRM

Ce plan explique comment l'application et ses dépendances sont tenues à jour,
avec quels outils et selon quelles règles. Il s'appuie sur la CI (le filet de
sécurité de chaque mise à jour), sur le [plan de déploiement](plan-deploiement.md)
(mise en service et retour arrière) et sur le [plan de sécurité](plan-securite.md)
(vulnérabilités suivies).

## 1. Inventaire des composants (24/12/2026)

| Composant | Version | Fin de support | État |
|---|---|---|---|
| Java (Temurin, JRE) | 17.0.21.1 | 31/01/2029 | 🟢 Supporté |
| Spring Boot | 3.5.16 | Support gratuit terminé le **30/06/2026** | 🔴 À migrer vers 4.x |
| Gradle (wrapper) | 8.7 | — | 🟠 Ancienne version 8.x |
| Angular | 17.3 | **15/05/2025** | 🔴 À migrer (versions actuelles : 21, 22) |
| Node.js (build du front) | 20.20.2 | **30/04/2026** | 🔴 À migrer vers 22 ou 24 LTS |
| Alpine (images finales) | 3.23.8 | 01/11/2027 | 🟢 Supporté |
| Caddy | 2.11.9 (dépendances Go corrigées) | — | 🟢 Dernière version |
| Elasticsearch, Logstash, Kibana | 9.5.7 | — | 🟢 Branche actuelle |
| Actions GitHub | Figées par SHA | — | 🟢 Suivies par Dependabot |

Source : [endoflife.date](https://endoflife.date). Cet inventaire est revu chaque
trimestre (section 5).

**Constat :** trois composants ne sont plus maintenus. Ils ne reçoivent plus de
correctifs de sécurité publics, même si Trivy et SonarQube ne signalent rien
aujourd'hui. Leur migration est planifiée en section 4. C'est la priorité de ce
plan.

## 2. Types de mises à jour

| Type | Exemples | Risque | Outil | Circuit |
|---|---|---|---|---|
| **Correctif de sécurité urgent** | CVE CRITICAL exploitable, alerte Trivy ou Dependabot | Élevé si on attend | Trivy (CI et exécution hebdomadaire), alertes GitHub | Correction **sous 7 jours** (sous 48 h si exploitée activement) : branche, CI, déploiement hors cycle |
| **Paquets système des images** | busybox, sqlite, openssl Alpine | Faible | `apk upgrade` dans le `Dockerfile` | **Automatique** à chaque build : il suffit de reconstruire et redéployer |
| **Correctif ou version mineure** | Spring Boot 3.5.x, Angular 17.3.x, Jackson, image `alpine:3.23.x` | Faible | **Dependabot** (pull requests hebdomadaires groupées) | CI verte, relecture, fusion, déploiement normal |
| **Version majeure** | Spring Boot 4, Angular 18 et suivantes, Node 22, Java 21 | Élevé : changements incompatibles | Manuel, guidé (`ng update`, guides de migration) | **Chantier planifié** sur une branche dédiée (section 4) |
| **Outils de la CI** | actions GitHub, Trivy, scanner Sonar | Faible | Dependabot (`github-actions`), version de Trivy à la main | Pull request, vérifiée par la CI elle-même |

## 3. Gestion des dépendances

### 3.1 Versions figées partout

Une mise à jour doit être un **changement volontaire, visible dans Git et testé**,
jamais un effet de bord d'un build :

| Où | Comment c'est figé |
|---|---|
| Back (Gradle) | Versions gérées par le BOM Spring Boot. Les exceptions (Tomcat, Jackson) sont imposées dans `build.gradle` avec un commentaire qui les justifie |
| Front (npm) | `package-lock.json` commité, installation avec `npm ci` (jamais `npm install` en CI) |
| Images de base | Tag complet dans les `FROM` du `Dockerfile` (`alpine:3.23.8`, jamais `latest`) |
| Stack ELK | Même version exacte pour les trois produits (`9.5.7`) |
| Actions GitHub | SHA du commit, avec la version en commentaire (`@3d3c42e… # v7.0.1`) |
| Caddy | Version et dépendances Go corrigées en `ARG` (`CADDY_VERSION`, `CADDY_REPLACES`) |

### 3.2 Dependabot ([`.github/dependabot.yml`](../.github/dependabot.yml))

Chaque lundi matin, Dependabot vérifie cinq écosystèmes et ouvre des pull requests :

| Écosystème | Fichiers suivis | Regroupement |
|---|---|---|
| `gradle` | `back/build.gradle` | Mineures et correctifs du back en une seule PR |
| `npm` | `front/package.json` et lock | Paquets Angular ensemble (versions alignées), le reste dans une autre PR |
| `docker` | `Dockerfile` (`FROM`) | Une PR par image |
| `docker-compose` | `docker-compose.elk.yml` | Elasticsearch, Logstash et Kibana ensemble (même version obligatoire) |
| `github-actions` | `.github/workflows/ci.yml` | Toutes les actions dans une seule PR |

Les montées **majeures** de Spring Boot, Angular, TypeScript, Node et Java sont
ignorées par Dependabot. Elles imposent une migration de code et se traitent comme
des chantiers (section 4), pas comme une PR automatique. Les images de base ont
été déplacées des `ARG` vers les `FROM` pour que Dependabot puisse les lire.

Les **alertes de sécurité Dependabot** et les **mises à jour de sécurité** sont à
activer dans GitHub (*Settings → Code security*). Elles ouvrent une PR dès qu'une
CVE touche une dépendance, sans attendre le lundi.

### 3.3 Rien n'est fusionné sans la CI

Chaque PR, de Dependabot ou non, passe le pipeline complet :

| Contrôle | Ce qu'il garantit |
|---|---|
| Build et tests du back (JUnit, couverture JaCoCo) | Pas de régression côté API |
| Build de production et tests du front (Karma) | Compilation Angular et composants intacts |
| Build des images et scan Trivy (HIGH/CRITICAL corrigeables) | La mise à jour n'introduit pas de vulnérabilité |
| Quality Gate SonarQube | Pas de dégradation de la qualité ni de la sécurité |

Après fusion, la version suit le [plan de déploiement](plan-deploiement.md) :
sauvegarde, build étiqueté par SHA, contrôle après déploiement, puis retour
arrière en moins d'une minute en cas de problème.

### 3.4 Exceptions de sécurité datées

Quand une vulnérabilité n'a pas de correctif compatible, elle est acceptée dans
`.trivyignore` avec **trois éléments obligatoires** : la justification (pourquoi
le code vulnérable n'est pas atteint), la vérification faite, et une **date
d'expiration**. Passée cette date, la CI échoue de nouveau et oblige à décider.
Aujourd'hui, les trois CVE Spring acceptées expirent le **31/01/2027**. Cette date
cadre la migration vers Spring Boot 4.

### 3.5 Surveillance continue

- **Exécution hebdomadaire de la CI** (lundi, 6 h UTC) : elle détecte les CVE
  publiées depuis le dernier build, même sans changement de code. En cas d'échec,
  un ticket est ouvert automatiquement. Exemple réel : le 21/12/2026, cinq
  nouvelles CVE ont été détectées et corrigées sous 3 jours (ticket n° 2).
- **Images reconstruites au moins une fois par semaine** et redéployées si un
  paquet système a été corrigé. Une image construite il y a un mois contient les
  paquets d'il y a un mois.

## 4. Feuille de route des migrations majeures

Une migration majeure à la fois, chacune sur sa branche, avec la même
définition de « terminé » : CI verte, couverture et Quality Gate maintenues,
contrôle après déploiement validé, documentation à jour.

| Ordre | Migration | Échéance | Pourquoi dans cet ordre | Méthode |
|---|---|---|---|---|
| 1 | **Node 20 → 24 LTS** (image de build du front) | Janvier 2027 | Hors support. Ne touche que le build, et Angular récent l'exige | Changer le `FROM` du `Dockerfile` et `node-version` dans la CI. Le build et les tests disent si Angular 17 suit (sinon, le faire avec l'étape 2) |
| 2 | **Angular 17 → 21 ou 22** | T1 2027 | Hors support depuis mai 2025 | `ng update @angular/core@18 @angular/cli@18`, puis 19, 20… **une version majeure à la fois**, avec les migrations automatiques, et la CI à chaque étape |
| 3 | **Spring Boot 3.5 → 4.x** (Spring Framework 7, Jackson 3) | **Avant le 31/01/2027** | Hors support gratuit. Supprime les 3 exceptions `.trivyignore` | Passer d'abord par la dernière 3.5 sans aucun avertissement de dépréciation, puis suivre le guide de migration. Point d'attention : compatibilité de `spring-boot-data-fixtures` |
| 4 | Gradle 8.7 → dernière 8.x, puis 9 | Avec l'étape 3 | Spring Boot 4 demande un Gradle récent | `./gradlew wrapper --gradle-version <version>` |
| 5 | Java 17 → 21 LTS | 2027 | 17 est supporté jusqu'en 2029 : pas d'urgence, mais gains de performance (threads virtuels) | Changer l'image Temurin et `sourceCompatibility` |

## 5. Bonnes pratiques et rythme

| Rythme | Action | Responsable |
|---|---|---|
| Chaque semaine (lundi) | Relire et fusionner les PR Dependabot vertes. Vérifier l'exécution planifiée de la CI et traiter un éventuel ticket automatique | Équipe de développement |
| Chaque semaine | Reconstruire et redéployer les images (paquets Alpine à jour) | Exploitation |
| Chaque mois | Test de restauration ([plan de sauvegarde](plan-sauvegarde.md)). Relecture des KPI ([kpi-dora.md](kpi-dora.md)) | Exploitation |
| Chaque trimestre | Revoir l'inventaire (section 1) et les fins de support. Revoir les exceptions `.trivyignore`. Mettre à jour la feuille de route | Responsable technique |
| À chaque version majeure de Caddy | Retirer de `CADDY_REPLACES` les dépendances corrigées par Caddy lui-même | Équipe de développement |

Règles à retenir :
1. **Petit et souvent** : une PR de mise à jour par semaine se relit en
   5 minutes. Un an de retard demande une migration de plusieurs jours.
2. **Une seule chose à la fois** : ne jamais mélanger une mise à jour de
   dépendance et une évolution fonctionnelle dans le même commit, pour qu'un
   retour arrière soit simple.
3. **Lire les notes de version** avant de fusionner une version mineure d'un
   composant central (Spring Boot, Angular) : les dépréciations annoncent la
   prochaine migration majeure.
4. **Toujours passer par la CI**, même pour un « petit » correctif urgent.
5. **Pas d'exception sans date d'expiration** : une vulnérabilité acceptée doit
   finir par être corrigée.
6. **Sauvegarde avant déploiement, retour arrière prêt** : une mise à jour qui
   casse la production se défait en moins d'une minute
   ([plan de déploiement](plan-deploiement.md), section 5).
