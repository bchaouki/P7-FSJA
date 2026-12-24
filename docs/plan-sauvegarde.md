# Plan de sauvegarde de MicroCRM

Ce plan décrit ce qui est sauvegardé, à quelle fréquence et avec quels outils. Il
fait partie des plans de continuité, avec le [plan de déploiement](plan-deploiement.md)
et le [plan de mise à jour](plan-mise-a-jour.md).

## 1. Ce qu'il faut sauvegarder

L'application tourne entièrement dans Docker. Il faut donc distinguer ce qui se
**reconstruit** à partir du dépôt Git de ce qui ne peut que se **restaurer**.

| Élément | Où il se trouve | Critique ? | Méthode |
|---|---|---|---|
| Code, `Dockerfile`, fichiers Compose, configuration Caddy, Logstash et Kibana, scripts | Dépôt Git (GitHub) | Oui | **Git** : historique complet, copie locale sur chaque poste. Rien de plus à faire |
| Images Docker | Serveur | Non | **Reconstruites** à partir de Git (`IMAGE_TAG=<SHA>`). Les trois dernières versions restent sur le serveur pour un retour arrière |
| Secrets (`.env` : mots de passe ELK, nom du site) | Serveur, jamais dans Git | Oui | **Gestionnaire de mots de passe**, à chaque changement. Jamais dans les archives de sauvegarde |
| Certificats TLS et compte ACME de Caddy | Volume `caddy_data` (+ `caddy_config`) | Moyen | **Archive du volume**. Sans elle, Caddy redemande les certificats, mais Let's Encrypt limite le nombre de demandes |
| Logs centralisés et objets Kibana (tableau de bord, vues de données) | Volume `es_data` (Elasticsearch) | Moyen | **Instantanés Elasticsearch** (SLM), puis archive du volume `es_snapshots` |
| Comptes ELK (utilisateurs, rôles) | Elasticsearch, index `.security` | Faible | Inclus dans les instantanés, et recréés par `elk-setup` à partir de `.env` |
| Données métier (personnes, organisations) | Base HSQLDB **en mémoire** | — | **Rien à sauvegarder aujourd'hui** : voir la section 5 |

On n'archive **pas** directement le volume `es_data` : copier les fichiers d'un
Elasticsearch en marche donne une copie incohérente. La seule méthode fiable est
l'API d'instantanés, qui écrit une copie cohérente dans un dépôt dédié.

## 2. Fréquence et rétention

| Sauvegarde | Fréquence | Conservation | Déclenchement |
|---|---|---|---|
| Instantané Elasticsearch (logs, Kibana, comptes) | Tous les jours à 1 h 30 | 7 jours (14 au maximum, 1 au minimum) | **Automatique** : politique SLM `microcrm-daily` |
| Archive des volumes + manifeste | Tous les jours à 2 h 00, et **avant chaque déploiement** | 7 dernières archives sur le serveur | `misc/backup/backup.sh` (tâche `cron`) |
| Copie hors du serveur | Tous les jours, après l'archive | 30 jours | Synchronisation du dossier `backups/` (voir section 3.3) |
| Secrets (`.env`) | À chaque modification | Historique du gestionnaire | Manuel |
| Test de restauration | Une fois par mois, et après toute modification des scripts | — | Manuel (section 4.3) |

**Objectifs de reprise :**
- **RPO** (perte de données maximale) : 24 heures pour les logs. C'est suffisant
  pour des logs d'exploitation, qui sont de toute façon gardés 7 jours seulement
  (ILM).
- **RTO** (durée de reprise) : moins d'1 heure pour reconstruire un serveur à
  partir de Git, du gestionnaire de mots de passe et de la dernière archive.

## 3. Méthode

### 3.1 Instantanés Elasticsearch (automatiques)

Ils sont configurés par `elk-setup` au premier démarrage
([`misc/elk/setup/setup.sh`](../misc/elk/setup/setup.sh)) :
- un **dépôt** `microcrm-backup` de type `fs`, sur un volume dédié `es_snapshots`
  (déclaré par `path.repo` dans `docker-compose.elk.yml`) ;
- une **politique SLM** `microcrm-daily`
  ([`slm-policy.json`](../misc/elk/setup/slm-policy.json)), qui sauvegarde les index
  `microcrm-logs-*`, l'état global et les « feature states » `kibana` et
  `security` (tableau de bord, vues de données, comptes).

Les instantanés sont **incrémentaux** : seuls les segments nouveaux sont écrits,
donc une sauvegarde quotidienne coûte peu de place. Pour vérifier :

```bash
# Dans le conteneur, le mot de passe vient de l'environnement (jamais affiché)
docker exec microcrm-elasticsearch-1 sh -c \
  'curl -s -u "elastic:$ELASTIC_PASSWORD" localhost:9200/_slm/policy/microcrm-daily?human' \
  | grep -oE '"(last_success|next_execution)":[^}]*'
```

### 3.2 Archive des volumes ([`misc/backup/backup.sh`](../misc/backup/backup.sh))

Le script :
1. déclenche un **instantané Elasticsearch immédiat** si la stack ELK tourne ;
2. archive les volumes `caddy_data`, `caddy_config` et `es_snapshots`. Chaque
   volume est lu en **lecture seule** par un conteneur Alpine jetable : il n'y a
   pas d'accès direct aux fichiers de Docker, et l'application n'est pas arrêtée ;
3. écrit un **manifeste** : date, commit déployé, images en service. C'est ce qui
   permet de reconstruire exactement la même version ;
4. calcule les **empreintes SHA-256** de chaque fichier, vérifiées avant toute
   restauration ;
5. supprime les sauvegardes au-delà des 7 dernières.

Le fichier `.env` n'est volontairement **pas** inclus : une archive peut circuler
(copie hors du serveur), alors que des secrets n'ont rien à y faire.

Planification sur le serveur (`crontab -e`) :

```cron
# Sauvegarde quotidienne de MicroCRM, journalisée
0 2 * * * cd /opt/microcrm && misc/backup/backup.sh /var/backups/microcrm >> /var/log/microcrm-backup.log 2>&1
```

### 3.3 Copie hors du serveur

Une sauvegarde rangée sur le même disque que les données ne protège pas d'une
panne du serveur. Le dossier de destination est donc recopié chaque jour vers un
autre support, avec une rétention de 30 jours. Par exemple :
- `rsync -a --delete-after` vers un second serveur ;
- `rclone sync` vers un stockage objet (S3, Backblaze B2…) avec le versionnage
  activé, pour qu'une suppression accidentelle ou un rançongiciel ne puisse pas
  effacer les copies.

Le dossier `backups/` est exclu de Git (`.gitignore`) et des images Docker
(`.dockerignore`).

## 4. Restauration

### 4.1 Volumes ([`misc/backup/restore.sh`](../misc/backup/restore.sh))

```bash
F="-f docker-compose.yml -f docker-compose.elk.yml"
docker compose $F down                       # les volumes ne doivent plus être utilisés
misc/backup/restore.sh backups/<horodatage>  # vérifie les empreintes, puis restaure
docker compose $F up -d
```

Le script **refuse** de restaurer :
- si une empreinte ne correspond pas (archive altérée) ;
- si un conteneur utilise encore un volume.

Il peut aussi restaurer un seul volume (`restore.sh <dossier> caddy_data`), ou
restaurer dans d'autres volumes (`VOLUME_PREFIX=test`) pour un test sans toucher
à la production.

### 4.2 Logs et objets Kibana (instantané)

Une fois la stack redémarrée, l'instantané choisi est restauré par l'API. On
ferme d'abord les index qu'il remplace :

```bash
docker exec microcrm-elasticsearch-1 sh -c '
  A="elastic:$ELASTIC_PASSWORD"; U=localhost:9200
  curl -s -u "$A" "$U/_snapshot/microcrm-backup/_all?verbose=false"     # liste
  curl -s -u "$A" -X POST "$U/<index restauré, par ex. microcrm-logs-2026.12.24>/_close"
  curl -s -u "$A" -X POST "$U/_snapshot/microcrm-backup/<instantané>/_restore?wait_for_completion=true" \
       -H "Content-Type: application/json" -d "{\"indices\":\"microcrm-logs-*\"}"'
```

Le tableau de bord Kibana peut aussi être réimporté à tout moment depuis Git
(service `kibana-setup`). L'instantané n'est donc pas le seul moyen de le
récupérer.

### 4.3 Test de restauration (réalisé le 24/12/2026)

Une sauvegarde qui n'a jamais été restaurée n'est pas une sauvegarde. Le test
suivant a été fait, et il est à refaire chaque mois :

| Étape | Résultat |
|---|---|
| Instantané SLM déclenché à la main (`_slm/policy/microcrm-daily/_execute`) | Créé : index `microcrm-logs-*`, `.security`, index Kibana |
| `backup.sh` (stack en marche) | 3 volumes archivés (2,4 Mo), manifeste avec commit et images, empreintes |
| `restore.sh` vers des volumes de test (`VOLUME_PREFIX=restoretest`) | Empreintes vérifiées, 3 volumes restaurés |
| Comparaison du contenu, fichier par fichier, entre originaux et copies restaurées | **Identique** pour les 3 volumes |
| Elasticsearch jetable démarré sur le dépôt restauré, puis restauration de l'instantané | **48 documents sur 48** retrouvés, comme en production |
| Nettoyage (conteneur et volumes de test supprimés) | Fait |

### 4.4 Reconstruction complète d'un serveur

1. Installer les prérequis ([plan de déploiement](plan-deploiement.md), section 2).
2. Cloner le dépôt et se placer sur le commit indiqué dans `manifest.txt`.
3. Recréer `.env` depuis le gestionnaire de mots de passe.
4. Restaurer les volumes avec `restore.sh`, à partir de la dernière copie hors du
   serveur.
5. Démarrer comme pour un premier déploiement (ELK, puis l'application), restaurer
   l'instantané Elasticsearch si besoin, puis lancer le contrôle après déploiement.

## 5. Données métier : situation actuelle et cible

Aujourd'hui, le back utilise **HSQLDB en mémoire** : la base est recréée vide à
chaque démarrage, puis remplie avec le jeu de données de démonstration. Il n'y a
donc **aucune donnée métier à sauvegarder**, mais aussi **aucune persistance** :
ce qui est saisi est perdu au redémarrage. C'est acceptable pour une démonstration,
pas pour un usage réel.

Avant toute mise en production réelle, le plan prévoit :

| Élément | Cible |
|---|---|
| Base | PostgreSQL (image officielle `postgres:<version>-alpine`) dans Compose, sur le réseau `backend` interne, avec un volume `pg_data` |
| Sauvegarde | `pg_dump --format=custom` tous les jours, ajouté à `backup.sh` (cohérent sans arrêt de la base) |
| Fréquence | Quotidienne, plus une sauvegarde avant chaque déploiement. Si une perte d'1 jour est trop, archivage continu des WAL (restauration à un instant précis) |
| Test | Restauration mensuelle avec `pg_restore` dans une base jetable, puis comptage des lignes |
