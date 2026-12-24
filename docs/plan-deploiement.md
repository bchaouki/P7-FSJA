# Plan de déploiement de MicroCRM

Ce plan complète le [plan de conteneurisation](conteneurisation.md). Il décrit
comment l'application est mise en service, dans quel ordre, et avec quels
prérequis. Il s'appuie sur les analyses précédentes :
- la CI (build, tests, SonarQube, Trivy) décide si une version est déployable ;
- le [monitoring ELK](elk.md) surveille l'application après le déploiement ;
- les [KPI DORA](kpi-dora.md) mesurent la fréquence de déploiement et les délais.

## 1. Vue d'ensemble

```
 Développeur ── push / pull request ──► GitHub Actions (CI)
                                          back : build + tests + couverture
                                          front : build + tests
                                          images : build + scan Trivy
                                          sonar : Quality Gate
                                              │ tout est vert sur main
                                              ▼
 Serveur Docker ◄── git checkout <SHA> ── version déployable
   1. sauvegarde (misc/backup/backup.sh)
   2. build des images étiquetées <SHA>
   3. démarrage : back (healthcheck) puis front
   4. contrôle (misc/deploy/smoke-test.sh)
   5. surveillance (Kibana) ou retour arrière vers le SHA précédent
```

**Règle principale : on ne déploie qu'un commit de `main` dont le pipeline CI est
vert**, Quality Gate SonarQube et scan Trivy compris. Chaque version est
identifiée par le SHA de son commit, jamais par `latest`. Les images de la version
précédente restent sur le serveur, ce qui permet un retour arrière en moins d'une
minute.

## 2. Prérequis techniques

### Serveur

| Élément | Minimum | Remarque |
|---|---|---|
| Système | Linux x86_64 (ou Windows/macOS avec Docker Desktop) | Images Alpine `linux/amd64` |
| Docker Engine | 24 ou plus | Testé avec 29.10.1 |
| Docker Compose | v2 ou plus (plugin `docker compose`) | Testé avec v5.8.1 |
| Mémoire | 1 Go pour l'application | Limites : back 768 Mo, front 128 Mo |
| Mémoire avec ELK | + 4 Go | Elasticsearch 2 Go, Logstash et Kibana |
| Disque | 5 Go | Images, volumes, sauvegardes, logs (7 jours) |
| Outils | `git`, `bash`, `curl` | Récupération du code, scripts de sauvegarde et de contrôle |

### Réseau

| Port | Usage | Exposition |
|---|---|---|
| 80/tcp | Redirection vers HTTPS, validation Let's Encrypt | Public |
| 443/tcp et 443/udp | Application en HTTPS (HTTP/2 et HTTP/3) | Public |
| 5601/tcp | Kibana | `127.0.0.1` seulement (tunnel SSH pour y accéder) |
| 12201/udp | Réception des logs (GELF) | `127.0.0.1` seulement |
| 8080 (back) | API Spring Boot | **Jamais publié** : réseau Docker interne |

En production, `SITE_ADDRESS` reçoit un nom de domaine dont l'enregistrement DNS
pointe vers le serveur. Caddy obtient et renouvelle alors seul un certificat
Let's Encrypt. En local, `localhost` utilise l'autorité de certification
interne de Caddy.

### Configuration (`.env`)

Le fichier `.env` est copié depuis [`.env.example`](../.env.example). Il n'est
jamais commité et ses secrets sont aussi conservés dans un gestionnaire de mots de
passe ([plan de sauvegarde](plan-sauvegarde.md)).

| Variable | Rôle | Exemple en production |
|---|---|---|
| `IMAGE_TAG` | Version déployée | SHA court du commit, par exemple `2726413` |
| `SITE_ADDRESS` | Nom du site | `crm.example.com` |
| `HTTP_PORT` / `HTTPS_PORT` | Ports publiés | `80` / `443` |
| `ELASTIC_PASSWORD`, `KIBANA_SYSTEM_PASSWORD`, `LOGSTASH_WRITER_PASSWORD` | Comptes ELK | Générés avec `openssl rand -hex 16` |

## 3. Premier déploiement

Les étapes, dans l'ordre :

| # | Étape | Commande | Vérification |
|---|---|---|---|
| 1 | Installer Docker et Compose, ouvrir les ports 80 et 443 | selon le système | `docker version`, `docker compose version` |
| 2 | Récupérer le code à une version validée | `git clone … && git checkout <SHA>` | CI verte pour ce SHA sur GitHub |
| 3 | Créer la configuration | `cp .env.example .env`, puis la remplir | Aucun mot de passe vide |
| 4 | Démarrer la stack ELK en premier | `docker compose -f docker-compose.yml -f docker-compose.elk.yml up -d elasticsearch elk-setup logstash kibana kibana-setup` | `elk-setup` et `kibana-setup` terminés avec le code 0 |
| 5 | Construire et démarrer l'application | `IMAGE_TAG=$(git rev-parse --short HEAD) docker compose -f docker-compose.yml -f docker-compose.elk.yml up -d --build` | back `healthy` |
| 6 | Contrôler | `misc/deploy/smoke-test.sh https://<site>` | « Déploiement validé. » |
| 7 | Planifier la sauvegarde | tâche `cron` ([plan de sauvegarde](plan-sauvegarde.md)) | Une première sauvegarde manuelle |

**Pourquoi cet ordre :**
- **ELK avant l'application** : les conteneurs `back` et `front` envoient leurs
  logs à Logstash dès leur démarrage. Compose attend que Logstash soit sain
  (`depends_on`), et aucun log de démarrage n'est perdu.
- **Back avant front** : Caddy (`front`) ne démarre que lorsque le back répond
  sur `/actuator/health` (`depends_on: condition: service_healthy`). Le site
  n'est jamais servi sans son API.
- **Initialisation avant usage** : `elk-setup` crée les comptes, la rétention des
  logs et les sauvegardes automatiques. `kibana-setup` importe ensuite le tableau
  de bord. Les deux sont idempotents : les relancer ne casse rien.

Sans ELK (environnement minimal), l'étape 4 est sautée et la commande de
l'étape 5 se lance sans `-f docker-compose.elk.yml`. Les logs restent alors
lisibles avec `docker compose logs`.

## 4. Déploiement d'une nouvelle version

Avec `F="-f docker-compose.yml -f docker-compose.elk.yml"` :

```bash
# 0. La CI de ce commit est verte (GitHub Actions, Quality Gate, Trivy)
# 1. Sauvegarde avant changement
misc/backup/backup.sh

# 2. Noter la version en cours (pour un éventuel retour arrière)
docker ps --filter name=microcrm-back --format '{{.Image}}'   # microcrm/back:<ancien SHA>

# 3. Récupérer et construire la nouvelle version
git fetch && git checkout <nouveau SHA>
IMAGE_TAG=$(git rev-parse --short HEAD) docker compose $F up -d --build

# 4. Contrôler
misc/deploy/smoke-test.sh https://<site>
```

Compose ne recrée que les conteneurs dont l'image ou la configuration a changé.
Le back redémarre, et le front attend que le nouveau back soit sain avant de
redémarrer. L'interruption de service mesurée est de **30 secondes environ**
(démarrage de Spring Boot). Pour une application interne, c'est acceptable en
dehors des heures d'utilisation. Une mise à jour sans interruption demanderait
deux instances du back derrière Caddy : c'est une évolution possible, pas un
besoin actuel.

### Contrôle après déploiement

[`misc/deploy/smoke-test.sh`](../misc/deploy/smoke-test.sh) fait 12 vérifications
en lecture seule, sans créer de données :

| Catégorie | Vérifications |
|---|---|
| Conteneurs | back `healthy`, front démarré |
| Application | page d'accueil, route Angular (`/persons/1`) |
| API à travers Caddy | `/api/persons` et `/api/organizations` en 200, ressource absente en 404 |
| Sécurité | HTTP redirigé vers HTTPS (308), en-têtes `X-Content-Type-Options` et `X-Frame-Options`, en-tête `Server` masqué, port 8080 non publié |

Le script renvoie un code de sortie non nul dès qu'une vérification échoue. Il a
été testé dans les deux cas : 12/12 sur une version saine, et 4 échecs détectés
avec le back arrêté.

### Surveillance après déploiement

Pendant les 15 minutes qui suivent, le tableau de bord Kibana « MicroCRM »
([elk.md](elk.md)) est observé. Le **retour arrière est déclenché** si l'un de
ces signaux apparaît :
- le contrôle après déploiement échoue ;
- le nombre d'erreurs (logs `ERROR`, réponses HTTP 5xx) dépasse nettement celui
  de la version précédente ;
- une fonctionnalité principale (liste, détail, création) ne marche plus.

## 5. Retour arrière

Les images de la version précédente sont conservées sur le serveur, étiquetées
avec leur SHA. Revenir en arrière ne demande donc aucun build :

```bash
IMAGE_TAG=<ancien SHA> docker compose $F up -d --no-build
misc/deploy/smoke-test.sh https://<site>
git checkout <ancien SHA>   # garder le code aligné sur la version en service
```

Mesuré en local : **25 secondes environ**, contrôle après déploiement validé.
Après le retour arrière :
1. le commit fautif est corrigé (ou annulé avec `git revert`) sur `main` ;
2. la correction suit le circuit normal (CI verte, puis déploiement) ;
3. l'incident compte dans les métriques DORA (taux d'échec des changements et
   délai de rétablissement, [kpi-dora.md](kpi-dora.md)).

Pour garder de la place disque, seules les images des **trois dernières
versions** sont conservées :

```bash
docker image ls microcrm/back --format '{{.Tag}}'   # repérer les anciennes versions
docker image rm microcrm/back:<SHA> microcrm/front:<SHA>
docker image prune -f                               # couches orphelines
```

Si une version a modifié des données persistantes, le retour arrière se combine
avec une restauration ([plan de sauvegarde](plan-sauvegarde.md)). Ce n'est pas le
cas aujourd'hui : la base est en mémoire (section 6).

## 6. Limites connues et évolutions

| Limite | Conséquence | Évolution prévue |
|---|---|---|
| Base HSQLDB **en mémoire** | Les données saisies sont perdues à chaque redémarrage du back (rechargées depuis le jeu de données initial) | Base persistante (PostgreSQL dans Compose, volume dédié et sauvegarde `pg_dump`) avant toute utilisation réelle |
| Images construites sur le serveur | Le serveur a besoin du code source et des outils de build | Publier les images dans GitHub Container Registry depuis la CI, puis déployer avec `docker compose pull && up -d --no-build` (déjà prévu par `IMAGE_PREFIX`) |
| Déploiement manuel | Dépend d'une personne | Job de déploiement dans GitHub Actions après validation, avec un environnement protégé et une approbation |
| Un seul serveur | Pas de haute disponibilité | Suffisant pour un CRM interne. Au-delà : plusieurs instances, ou un orchestrateur |
