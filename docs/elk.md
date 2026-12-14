# Centralisation des logs avec la stack ELK

Les logs du back (Spring Boot) et du front (Caddy, qui sert l'application Angular
et relaie l'API) sont centralisés dans Elasticsearch, via Logstash. Ils sont
visualisés dans un tableau de bord Kibana : erreurs, volume de logs, fréquence des
événements et temps de réponse.

![Tableau de bord Kibana « MicroCRM - Logs applicatifs »](images/elk-dashboard.png)

## Démarrage

1. Renseigner les trois mots de passe de la stack dans `.env` (modèle :
   `.env.example`) :

   ```shell
   cp .env.example .env
   # puis compléter ELASTIC_PASSWORD, KIBANA_SYSTEM_PASSWORD, LOGSTASH_WRITER_PASSWORD
   ```

2. Lancer l'application **et** la stack ELK :

   ```shell
   docker compose -f docker-compose.yml -f docker-compose.elk.yml up -d --build
   ```

   Premier démarrage : environ 1 min 30 s. Elasticsearch, puis l'initialisation,
   Logstash et Kibana, puis l'application, et enfin l'import du tableau de bord.

3. Générer du trafic de démonstration (navigation, créations, erreurs 404, 400 et 500) :

   ```shell
   bash misc/elk/generate-traffic.sh 20
   ```

4. Ouvrir Kibana sur <http://localhost:5601>, se connecter avec l'utilisateur
   `elastic` et le mot de passe `ELASTIC_PASSWORD`, puis ouvrir **Tableaux de bord →
   MicroCRM - Logs applicatifs**.

   Le mot de passe est la valeur de `ELASTIC_PASSWORD` dans **`.env`** (et non
   `.env.example`). Attention : Elasticsearch ne lit cette valeur qu'au **premier
   démarrage**, puis la conserve dans son volume de données. Si elle est modifiée
   ensuite dans `.env`, la connexion échoue (« mot de passe ou utilisateur
   incorrect »). Il faut alors repartir de zéro avec
   `docker compose -f docker-compose.yml -f docker-compose.elk.yml down -v`, ce qui
   efface aussi les logs collectés, puis relancer.

L'application seule (`docker compose up`) fonctionne toujours sans ELK. La stack
est un fichier séparé qui se superpose au premier.

Arrêt : `docker compose -f docker-compose.yml -f docker-compose.elk.yml down`
(ajouter `-v` pour supprimer aussi les logs stockés).

## Architecture

```
 back (Spring Boot)  ─┐ stdout JSON ECS                       ┌─> Elasticsearch ──> Kibana
                      ├─> démon Docker ──GELF/UDP──> Logstash ─┤   microcrm-logs-*    :5601 (localhost)
 front (Caddy)       ─┘ stdout JSON                 :12201     └ normalisation ECS
```

| Composant | Image | Rôle |
|---|---|---|
| Elasticsearch | `elasticsearch:9.5.7` | Stockage et recherche, nœud unique |
| Logstash | `logstash:9.5.7` | Réception des logs, normalisation, indexation |
| Kibana | `kibana:9.5.7` | Exploration et tableau de bord |
| `elk-setup`, `kibana-setup` | `elasticsearch:9.5.7` | Initialisation automatique (une fois, puis arrêt) |

Ce sont les images officielles Docker Hub, en versions figées et identiques pour
les trois composants : Elastic exige la même version entre eux.

### Collecte : pilote de logs GELF de Docker

Les applications écrivent leurs logs sur la sortie standard, comme tout conteneur.
Dans `docker-compose.elk.yml`, le **pilote de logs `gelf` de Docker** envoie chaque
ligne à Logstash, avec le nom du service (`tag`), du conteneur et de l'image.

- **Aucune dépendance applicative** : ni bibliothèque Logstash dans le back, ni
  agent dans les images. L'application ne sait pas que l'ELK existe, et sans
  le fichier ELK elle fonctionne comme avant.
- **Pas d'agent supplémentaire** (Filebeat) : la stack reste strictement ELK.
- **Non bloquant** : GELF passe en UDP. Si Logstash est arrêté, les logs sont
  perdus pour ELK, mais l'application continue de fonctionner.
- `docker compose logs` reste disponible, grâce au cache local du démon Docker.
- Logstash démarre **avant** l'application (`depends_on: service_healthy`) : les
  logs de démarrage du back sont bien collectés.

### Format des logs

| Source | Format produit | Réglage |
|---|---|---|
| Back | JSON au format **ECS** (Elastic Common Schema), natif dans Spring Boot 3.4 et plus | `LOGGING_STRUCTURED_FORMAT_CONSOLE=ecs` (seulement avec ELK) |
| Front | JSON, une ligne par requête : méthode, URI, statut, taille, **durée** | Directive `log` du `Caddyfile` |

Un log JSON se traite sans expression régulière fragile. Les stack traces Java
restent dans un seul événement (`error.stack_trace`) au lieu d'être découpées
ligne par ligne.

### Normalisation dans Logstash (`misc/elk/logstash/pipeline/microcrm.conf`)

Les deux sources sont ramenées au même schéma ECS, ce qui permet de les comparer
dans un même graphique :

| Champ | Contenu |
|---|---|
| `service.name` | `back` ou `front` |
| `event.dataset` | `microcrm.back`, `microcrm.front` (logs internes de Caddy), `microcrm.front.access` (requêtes HTTP) |
| `log.level` | `debug`, `info`, `warn`, `error` (Spring et Caddy unifiés en minuscules) |
| `message`, `log.logger`, `error.type`, `error.message`, `error.stack_trace` | Message et détail des erreurs |
| `http.request.method`, `url.path`, `http.response.status_code` | Requête HTTP |
| `event.duration` / `http.response.duration_ms` | Durée en nanosecondes (norme ECS) et en millisecondes (graphiques) |

- Pour une requête HTTP, le **niveau est déduit du statut** : 5xx donne `error`,
  4xx donne `warn`, le reste `info`. Ainsi, « erreurs » regroupe les exceptions du
  back et les réponses 5xx vues par l'utilisateur.
- **Données minimisées** : les en-têtes HTTP complets sont écartés, seul le
  User-Agent est conservé. Caddy masque déjà cookies et en-têtes d'authentification.

## Tableau de bord

Le tableau de bord **MicroCRM - Logs applicatifs** est importé automatiquement au
démarrage. Il est rafraîchi toutes les 30 secondes et affiche la dernière heure.

| Visualisation | Répond à |
|---|---|
| Logs reçus, Erreurs, Requêtes HTTP, Temps de réponse p95 | Indicateurs clés de la période |
| Volume de logs par service | Volume et fréquence des événements dans le temps |
| Erreurs et avertissements dans le temps | Quand les erreurs se produisent, et en quelle quantité |
| Répartition des logs par niveau | Part des erreurs et avertissements |
| Codes de statut HTTP | Santé des réponses (2xx, 4xx, 5xx) |
| Temps de réponse (moyenne et p95) | Performances dans le temps |
| URL les plus lentes | Points lents de l'API |
| Dernières erreurs | Détail : message, type d'exception, statut |

Le p95 (95ᵉ centile) indique le temps sous lequel passent 95 % des requêtes : il
révèle les lenteurs que la moyenne masque.

Les objets Kibana sont versionnés dans `misc/elk/kibana/microcrm-dashboard.ndjson`.
Ce fichier est produit par `misc/elk/kibana/generate-dashboard.js` : modifier le
générateur, le relancer, puis `docker compose ... up kibana-setup` pour réimporter.

### Ce que le tableau de bord a révélé

Lors des essais, le tableau de bord a fait apparaître une **anomalie réelle du
back** : supprimer une organisation liée à des personnes
(`DELETE /api/organizations/1`) renvoie une **erreur 500**
(`java.util.ConcurrentModificationException`), visible à la fois dans les logs du
back (exception) et dans ceux du front (statut 500). Le script de trafic s'en sert
comme exemple d'erreur serveur. L'organisation n'est pas supprimée.

## Sécurité

| Mesure | Détail |
|---|---|
| Authentification Elasticsearch activée | Aucun accès anonyme aux logs. Kibana exige une connexion (401 sinon) |
| Moindre privilège pour Logstash | Utilisateur `logstash_writer` : écriture dans `microcrm-logs-*` uniquement, ni lecture ni suppression (vérifié : 403) |
| Compte de service dédié pour Kibana | `kibana_system`, et non le superutilisateur |
| Exposition minimale | Elasticsearch n'a aucun port publié (réseau Docker `elk`). Kibana (5601) et l'entrée GELF (12201/udp) écoutent sur `127.0.0.1` seulement |
| Secrets hors du dépôt | Mots de passe dans `.env` (ignoré par Git), obligatoires : Compose refuse de démarrer s'ils manquent |
| Rétention limitée | Un index par jour, supprimé après **7 jours** (politique ILM `microcrm-logs`) |

**Limites assumées (environnement local)** : pas de TLS entre les composants (trafic
interne au réseau Docker), un seul nœud Elasticsearch, sans réplica. En production,
il faudrait chiffrer le trafic (TLS), ajouter des nœuds et préférer le transport
GELF en TCP, ou un agent, pour ne perdre aucun log.

## Ressources

Limites mémoire : Elasticsearch 2 Go (tas de 1 Go), Kibana 1,5 Go, Logstash 1 Go
(tas de 256 Mo), soit environ 4,5 Go au maximum. Images : environ 3 Go sur le disque.

## Fichiers

| Fichier | Rôle |
|---|---|
| `docker-compose.elk.yml` | Services ELK et pilote de logs des services `back` et `front` |
| `misc/elk/setup/setup.sh` | Initialisation idempotente (mots de passe, rôle, utilisateur, rétention, modèle d'index, import Kibana) |
| `misc/elk/setup/*.json` | Politique de rétention, modèle d'index (types des champs), rôle de Logstash |
| `misc/elk/logstash/` | Configuration et pipeline de Logstash |
| `misc/elk/kibana/` | Tableau de bord (et son générateur) |
| `misc/elk/generate-traffic.sh` | Trafic de démonstration |
| `misc/docker/Caddyfile` | Journal d'accès JSON du front |
