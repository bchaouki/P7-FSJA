# Conteneurisation de MicroCRM

Ce document justifie les choix techniques du `Dockerfile`, du `docker-compose.yml`
et du scan de sécurité des images.

## Démarrage

```shell
# Local : construit les images et lance l'application sur https://localhost
docker compose up --build

# Déploiement : images publiées, version figée par le SHA du commit
IMAGE_PREFIX=ghcr.io/<compte>/microcrm IMAGE_TAG=<sha> docker compose pull
IMAGE_PREFIX=ghcr.io/<compte>/microcrm IMAGE_TAG=<sha> docker compose up -d --no-build
```

Les variables sont décrites dans `.env.example`.

## Architecture

```
navigateur ──HTTPS──> front (Caddy : fichiers Angular + /api) ──HTTP──> back (Spring Boot :8080)
              réseau "frontend"                              réseau "backend" (interne)
```

- **Deux conteneurs, un processus chacun** : ils redémarrent, se mettent à jour et
  sont limités en ressources séparément. Les logs sont distincts.
- **Le back n'est pas exposé** : aucun port publié, et il est relié seulement au
  réseau `backend`, déclaré `internal` (sans accès Internet). Seul Caddy le joint.
- **Même origine pour le front et l'API** : le front appelle `/api`, que Caddy relaie
  vers le back. Il n'y a donc ni CORS à ouvrir ni URL d'API à recompiler selon
  l'environnement.
- Une cible `standalone` (front et back dans un conteneur, sous supervisord) est
  conservée pour une démonstration rapide. Elle n'est pas publiée.

## Choix des images de base

Exigences : distributions **officielles**, maintenues par des communautés reconnues,
**minimales**, et versions **figées**.

| Usage | Image retenue | Statut | Pourquoi |
|---|---|---|---|
| Build Angular | `node:20.20.2-alpine3.23` | Docker Official Image (équipe Node.js) | Variante Alpine ; présente uniquement dans l'étape de build, jamais livrée |
| Build Java | `eclipse-temurin:17.0.21.1_2-jdk-alpine-3.23` | Docker Official Image (Eclipse Adoptium, fondation Eclipse) | JDK complet nécessaire à Gradle, uniquement dans l'étape de build |
| Exécution back | `eclipse-temurin:17.0.21.1_2-jre-alpine-3.23` | Docker Official Image (Eclipse Adoptium) | **JRE** (pas de compilateur), Alpine, Java 17 comme le projet |
| Build Caddy | `caddy:2.11.9-builder-alpine` | Docker Official Image (équipe Caddy) | `xcaddy`, l'outil officiel pour compiler Caddy, uniquement dans l'étape de build |
| Exécution front | `alpine:3.23.8` + binaire Caddy 2.11.9 | Docker Official Image (Alpine Linux) | Serveur web en un binaire Go, HTTPS automatique, HTTP/3 ; même base Alpine que l'image `caddy` officielle |

**Pourquoi recompiler Caddy plutôt qu'utiliser `caddy:2.11.9-alpine` tel quel ?**
Le scan Trivy a relevé, dans le binaire de Caddy 2.11.9, deux dépendances Go
vulnérables (`klauspost/compress` et `golang.org/x/net`). Le code source de Caddy
utilise déjà les versions corrigées, mais aucune version publiée ne les contient
encore. L'étape `caddy-build` compile donc **la même version 2.11.9, avec les mêmes
modules**, en imposant les versions corrigées (`xcaddy --replace`, argument
`CADDY_REPLACES`). On a ainsi une correction réelle plutôt qu'une exception. Ces
remplacements seront à retirer à la prochaine version de Caddy.

L'image finale part d'`alpine` et non de `caddy:2.11.9-alpine` : copier un second
binaire par-dessus l'image Caddy laisserait l'original dans une couche inférieure
(50 Mo en double, 161 Mo au lieu de 95). Le `Dockerfile` reprend les réglages de
l'image officielle : certificats racines, types MIME (`mailcap`), dossiers
`/config` et `/data`, capacité d'écouter sur 80 et 443 (`setcap`, l'outil étant
désinstallé ensuite) et commande de démarrage.

### Images écartées

- **`openjdk:17-slim`** : l'image `openjdk` est **dépréciée** sur Docker Hub depuis
  2022 et ne reçoit plus de mises à jour de sécurité. La remplaçante recommandée est
  `eclipse-temurin` : builds OpenJDK certifiés TCK, publiés par la fondation Eclipse.
- **`node:18-alpine`** : Node 18 est en fin de vie depuis avril 2025. Le projet
  utilise Node 20, la même version que la CI (`setup-node`).
- **`eclipse-temurin:17-jdk` (Ubuntu) comme image finale** : elle embarque un
  compilateur et des centaines de paquets inutiles à l'exécution. Mesure locale :
  `eclipse-temurin:21-jre` (Ubuntu) fait 462 Mo, l'image `back` complète (JRE
  Alpine + JAR) 380 Mo.
- **Distroless** (`gcr.io/distroless/java17`) : encore plus réduite, mais elle n'est
  pas une image officielle Docker Hub et n'a pas de shell, donc pas de `wget` pour
  le healthcheck. Ce serait une piste d'évolution.

### Alpine plutôt que « slim »

Le sujet demande des images minimales comme les variantes `slim`. Les variantes
`-slim` sont des Debian allégées, mais Temurin et Caddy n'en publient pas : leurs
variantes minimales sont Alpine. Alpine va plus loin que `slim` :

- système de base d'environ 8 Mo, contre environ 75 Mo pour Debian slim ;
- moins de paquets, donc moins de CVE à suivre et une surface d'attaque réduite ;
- toutes les images du projet partagent la même base (Alpine 3.23) : un seul
  système à surveiller.

Contrepartie connue : Alpine utilise musl au lieu de glibc. C'est sans effet ici,
car Temurin publie des builds natifs Alpine/musl et Caddy est un binaire Go statique.

### Versions figées

Les tags sont complets (`17.0.21.1_2-jre-alpine-3.23`, jamais `latest` ni `17`) et
écrits directement dans les `FROM` du `Dockerfile`, pour que Dependabot propose
leurs mises à jour. Un build donne toujours le même résultat, et une montée de
version est un changement volontaire, relu et testé par la CI
([plan-mise-a-jour.md](plan-mise-a-jour.md)).

## Construction multi-étapes

| Étape | Contenu | Livrée ? |
|---|---|---|
| `front-build` | Node, `npm ci`, `ng build --configuration production` | Non |
| `back-build` | JDK, Gradle, `./gradlew build` (**tests compris**) | Non |
| `caddy-build` | Go, `xcaddy build v2.11.9` avec dépendances corrigées | Non |
| `front` | Alpine + binaire Caddy + fichiers statiques compilés | Oui |
| `back` | JRE + `app.jar` | Oui |

- Les outils de build (Node, npm, JDK, Gradle, sources, `node_modules`) ne sont
  **jamais** dans les images livrées.
- Les dépendances sont copiées avant le code source : la couche `npm ci` ou les
  dépendances Gradle restent en cache tant que le lockfile ou `build.gradle` ne
  change pas.
- Les tests du back s'exécutent pendant le build : une image ne peut pas être
  produite à partir d'un code qui échoue.
- **Chaîne d'approvisionnement npm** : `npm ci --ignore-scripts` n'exécute aucun
  script d'installation tiers. Un paquet compromis ne peut donc pas lancer de code
  à l'installation. Le build passe par `npm run build`, qui utilise l'Angular CLI
  figé par le lockfile, et non par `npx`, qui peut télécharger un paquet à la
  volée. Ces deux points sont signalés par SonarQube Cloud (règles S6505 et S8543),
  et la même option est utilisée dans la CI.
- `.dockerignore` exclut `.git`, les secrets (`.env*`), les artefacts locaux et la
  documentation. Le contexte de build reste minimal et ne fuit rien.

## Durcissement des images

- **Utilisateur non root** (`microcrm`, UID 10001) dans les deux images. Caddy
  écoute sur 80 et 443 grâce à la seule capacité `NET_BIND_SERVICE`.
- **`apk upgrade`** dans les images finales : les correctifs de sécurité Alpine
  publiés après l'image de base sont appliqués à chaque build (voir le scan
  ci-dessous).
- **Healthcheck** du back sur `/actuator/health`. Actuator n'expose que cet endpoint,
  sans détails (`show-details=never`). Le front démarre seulement quand le back est
  sain.
- **JVM adaptée au conteneur** : `MaxRAMPercentage=75` dimensionne le tas d'après la
  limite mémoire, `ExitOnOutOfMemoryError` laisse Docker redémarrer un processus
  en état instable.
- **Vérifié sur les conteneurs lancés** : processus sous l'UID 10001, écriture
  refusée dans `/app` (« Read-only file system »), HTTP redirigé vers HTTPS (308),
  liens HAL de l'API construits en `https://localhost/api/...`.
- **En-têtes de sécurité HTTP** dans Caddy (`nosniff`, `X-Frame-Options DENY`,
  `Referrer-Policy`), et l'en-tête `Server` est retiré.

## Durcissement à l'exécution (`docker-compose.yml`)

| Réglage | Effet |
|---|---|
| `read_only: true` + `tmpfs: /tmp` | Système de fichiers en lecture seule : un attaquant ne peut ni modifier l'application ni déposer d'outils |
| `cap_drop: ALL` | Aucune capacité Linux, sauf `NET_BIND_SERVICE` pour Caddy |
| `no-new-privileges` | Interdit l'élévation de privilèges (setuid) |
| Limites `memory` / `cpus` | Un service emballé ne peut pas saturer l'hôte |
| Réseau `backend` interne | Le back n'a pas d'accès Internet et n'est joignable que par Caddy |
| Rotation des logs (`10m` × 3) | Les logs ne remplissent pas le disque |
| `restart: unless-stopped` | Redémarrage automatique après un crash |
| Volumes `caddy_data` / `caddy_config` | Certificats TLS conservés entre les redémarrages |

## Scan de vulnérabilités

Le sujet cite Twistlock (Prisma Cloud), un produit commercial. Le projet utilise
**Trivy** (Aqua Security), un scanner open source de référence qui joue le même
rôle : CVE du système (paquets Alpine) et des dépendances applicatives (binaire Go
de Caddy, bibliothèques Java du JAR Spring Boot).

### En local

```shell
docker compose build
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$PWD/.trivyignore:/work/.trivyignore:ro" aquasec/trivy:0.77.0 image \
  --ignorefile /work/.trivyignore --scanners vuln --severity HIGH,CRITICAL microcrm/back:local
```

### Dans la CI

Le job `images` de `.github/workflows/ci.yml` construit les deux images et les
scanne. Il **échoue** dès qu'une vulnérabilité HIGH ou CRITICAL **corrigeable** est
trouvée (`--ignore-unfixed --exit-code 1`). Le job tourne aussi chaque lundi :
une CVE publiée dans la semaine fait échouer la CI et ouvre un ticket, même sans
modification du code.

### Résultats et actions

Premier scan de l'image `front` (avant correction) :

| Composant | CVE | Gravité | Correctif | Action |
|---|---|---|---|---|
| busybox (Alpine) | CVE-2026-140044 | HIGH | 1.37.0-r32 | Corrigée par `apk upgrade` |
| libcrypto3 / libssl3 (Alpine) | CVE-2026-107494, CVE-2026-124709 | HIGH | 3.5.10-r0 | Corrigées par `apk upgrade` |
| Caddy : `golang.org/x/net` 0.60.0 | CVE-2026-78661 | HIGH | 0.62.0, pas encore dans une version de Caddy | Corrigée en recompilant Caddy (`caddy-build`) |
| Caddy : `klauspost/compress` 1.20.1 | CVE-2026-116591 (publiée fin octobre 2026, détectée par la CI le 14/12) | HIGH | 1.20.2, pas encore dans une version de Caddy | Corrigée en recompilant Caddy (1.20.3) |
| Caddy : `go-jose/v3` | CVE-2026-116587 | HIGH | Aucun | Suivie ; ignorée par `--ignore-unfixed` tant qu'aucun correctif n'existe |

La faille `klauspost/compress` montre l'intérêt du scan en CI : elle est apparue
dans la base de Trivy après le premier scan local et a bloqué le pipeline. Sa
correction n'est pas une exception mais une vraie mise à jour.

Premier scan de l'image `back` : le système Alpine est sain, mais le JAR contenait
**43 vulnérabilités HIGH/CRITICAL** (dont 9 CRITICAL). Toutes venaient de Spring
Boot 3.2.5 (2024), qui embarque Tomcat 10.1.20, Spring Framework 6.1.6 et
Jackson 2.15.4.

| Action | HIGH/CRITICAL restantes |
|---|---|
| État initial (Spring Boot 3.2.5) | 43 |
| Spring Boot 3.5.16, dernière version 3.x, plugin dependency-management 1.1.7 | 13 |
| Tomcat 10.1.62 et Jackson 2.21.9 imposés dans `build.gradle` (correctifs de la même branche) | 2 |

Après chaque étape : build et tests Gradle réussis, back `healthy`, lecture et
création de personnes vérifiées à travers Caddy (`GET` 200, `POST` 201).

Les 2 restantes concernent `spring-webmvc`. Elles ne sont corrigées que dans
Spring Framework 7, ce qui impose une migration vers Spring Boot 4 :

| CVE | Gravité | Code concerné | Utilisé par MicroCRM ? |
|---|---|---|---|
| CVE-2026-47884 | CRITICAL | Vues `XsltView` | Non |
| CVE-2026-47890 | CRITICAL | Server-Sent Events avec fragments de vues | Non |
| CVE-2026-47889 (`spring-web`, détectée le 21/12/2026) | HIGH | Cookies WebFlux sur Jetty 12 (attribut `SameSite`) | Non : Spring MVC sur Tomcat, ni WebFlux ni Jetty dans le JAR, aucun cookie |
| CVE-2026-59313 (`spring-webmvc`, détectée le 24/12/2026) | CRITICAL | Server-Sent Events du framework web fonctionnel | Non : aucune route fonctionnelle, aucun flux SSE |
| CVE-2026-59282 (`spring-beans`, détectée le 24/12/2026) | HIGH | Liaison de données (`DataBinder`) avec un chemin fourni par le client : déni de service | Non atteint : aucun contrôleur ni formulaire. Chemins indexés testés sur l'API lancée (paramètres, tri, formulaire, JSON, JSON Patch), sans effet sur la mémoire |

L'API est une API JSON générée par Spring Data REST : le code ne contient ni vue
XSLT ni flux SSE (vérifié par recherche dans les sources), et le JAR ne contient
ni WebFlux ni Jetty. Ces cinq CVE sont acceptées dans `.trivyignore` jusqu'au
31/01/2027. La correction définitive est la
**migration vers Spring Boot 4**, à planifier comme un chantier à part : changement
de version majeure (Jackson 3, Spring Framework 7), et compatibilité à vérifier
pour la bibliothèque `spring-boot-data-fixtures`.

Bilan : les deux images passent le contrôle de la CI (aucune faille HIGH/CRITICAL
corrigeable non justifiée), vérifié avec Trivy 0.77.0. Seules exceptions restantes :
les cinq CVE Spring ci-dessus.

### Exécution hebdomadaire du 21/12/2026 : nouvelles CVE détectées

Sans aucune modification du code, l'exécution planifiée du lundi a échoué sur le
scan Trivy et a ouvert automatiquement le **ticket n° 2**. Les CVE publiées dans
la semaine et leur traitement :

| Composant | CVE | Correctif | Action |
|---|---|---|---|
| Caddy : `golang.org/x/net` 0.62.0 | CVE-2026-97044 | 0.64.0 | Corrigée : `CADDY_REPLACES` passé à **0.65.0** |
| `spring-web` 6.2.19 | CVE-2026-47889 | 7.0.9 (Spring Boot 4) | Acceptée, non applicable (voir le tableau ci-dessus) |
| busybox, sqlite-libs (Alpine) | CVE-2026-124747, CVE-2026-38754, CVE-2026-119373/74/79/586 | Publiés dans Alpine 3.23 | Corrigées **automatiquement** par `apk upgrade`, à la reconstruction |

À noter pour les scans **en local** : `docker build` réutilise la couche
`apk upgrade` en cache, et l'image locale peut donc garder des paquets anciens.
Il faut reconstruire avec `docker build --no-cache` avant de scanner. En CI, chaque
build part de zéro.

### Tailles des images (mesures locales)

| Image | Taille |
|---|---|
| `microcrm/front` | 95 Mo |
| `microcrm/back` | 380 Mo |
| Pour comparaison : `node:20.19-bookworm` | 1,59 Go |
| Pour comparaison : `eclipse-temurin:21-jre` (Ubuntu) | 462 Mo |
