<p align="center">
   <img src="./front/src/favicon.png" width="192px" />
</p>

# MicroCRM (P7 - Développeur Full-Stack - Java et Angular - Mettez en œuvre l'intégration et le déploiement continu d'une application Full-Stack)

MicroCRM est une application de démonstration basique ayant pour être objectif de servir de socle pour le module "P7 - Développeur Full-Stack".

L'application MicroCRM est une implémentation simplifiée d'un ["CRM" (Customer Relationship Management)](https://fr.wikipedia.org/wiki/Gestion_de_la_relation_client). Les fonctionnalités sont limitées à la création, édition et la visualisations des individus liés à des organisations.

![Page d'accueil](./misc/screenshots/screenshot_1.png)
![Édition de la fiche d'un individu](./misc/screenshots/screenshot_2.png)

## Code source

### Organisation

Ce [monorepo](https://en.wikipedia.org/wiki/Monorepo) contient les 2 composantes du projet "MicroCRM":

- La partie serveur (ou "backend"), en Java SpringBoot 3;
- La partie cliente (ou "frontend"), en Angular 17.

### Démarrer avec les sources

#### Serveur

##### Dépendances

- [OpenJDK >= 17](https://openjdk.org/)

##### Procédure

1. Se positionner dans le répertoire `back` avec une invite de commande:

   ```shell
   cd back
   ```

2. Construire le JAR:

   ```shell
   # Sur Linux
   ./gradlew build

   # Sur Windows
   gradlew.bat build
   ```

3. Démarrer le service:

   ```shell
   java -jar build/libs/microcrm-0.0.1-SNAPSHOT.jar
   ```

Puis ouvrir l'URL http://localhost:8080 dans votre navigateur.

#### Client

##### Dépendances

- [NPM >= 10.2.4](https://www.npmjs.com/)

##### Procédure

1. Se positionner dans le répertoire `front` avec une invite de commande:

   ```shell
   cd front
   ```

2. (La première fois seulement) Installer les dépendances NodeJS:

   ```shell
   npm install
   ```

3. Démarrer le service de développement:

   ```shell
   npx @angular/cli serve
   ```

Puis ouvrir l'URL http://localhost:4200 dans votre navigateur.

### Exécution des tests

#### Client

**Dépendances**

- Google Chrome ou Chromium

Dans votre terminal:

```shell
cd front
CHROME_BIN=</path/to/google/chrome> npm test
```

#### Serveur

Dans votre terminal:

```shell
cd back
./gradlew test
```

### Images Docker

#### Client

##### Construire l'image

```shell
docker build --target front -t orion-microcrm-front:latest .
```

##### Exécuter l'image

```shell
docker run -it --rm -p 80:80 -p 443:443 orion-microcrm-front:latest
```

L'application sera disponible sur https://localhost.

#### Serveur

##### Construire l'image

```shell
docker build --target back -t orion-microcrm-back:latest .
```

##### Exécuter l'image

```shell
docker run -it --rm -p 8080:8080 orion-microcrm-back:latest
```

L'API sera disponible sur http://localhost:8080.

#### Tout en un

```shell
docker build --target standalone -t orion-microcrm-standalone:latest .
```

##### Exécuter l'image

```shell
docker run -it --rm -p 8080:8080 -p 80:80 -p 443:443 orion-microcrm-standalone:latest
```

L'application sera disponible sur https://localhost et l'API sur http://localhost:8080.

### Docker Compose (recommandé)

```shell
docker compose up --build
```

L'application est disponible sur https://localhost. Les choix de conteneurisation et
de sécurité des images sont détaillés dans [docs/conteneurisation.md](docs/conteneurisation.md).

### Centralisation des logs (ELK)

Après avoir renseigné les mots de passe de la stack dans `.env` (voir `.env.example`) :

```shell
docker compose -f docker-compose.yml -f docker-compose.elk.yml up -d --build
bash misc/elk/generate-traffic.sh 20   # trafic de démonstration
```

Tableau de bord Kibana sur http://localhost:5601 (utilisateur `elastic`). Voir
[docs/elk.md](docs/elk.md).

### Métriques DORA et KPI

Fréquence de déploiement, délai de mise en production, taux d'échec, délai de
rétablissement, durées du pipeline et qualité SonarQube, recalculés à la demande :

```shell
node misc/metrics/dora-kpi.js
```

Définitions, cibles, mesures et plan d'action : [docs/kpi-dora.md](docs/kpi-dora.md).

### Sécurité

Analyse SonarQube (vulnérabilités, duplications, complexité, règles critiques,
couverture), mesures en place et plan d'action : [docs/plan-securite.md](docs/plan-securite.md).

### Bilan et amélioration continue

Métriques DORA, KPI, résultats du pipeline et de SonarQube, tableaux de bord ELK
et recommandations, avec captures d'écran : [docs/bilan-amelioration-continue.md](docs/bilan-amelioration-continue.md).

### Déploiement, sauvegarde et mise à jour

- [docs/plan-deploiement.md](docs/plan-deploiement.md) : prérequis, ordre de
  déploiement, contrôle après déploiement (`misc/deploy/smoke-test.sh`), retour
  arrière.
- [docs/plan-sauvegarde.md](docs/plan-sauvegarde.md) : données sauvegardées,
  fréquence, instantanés Elasticsearch quotidiens, scripts
  `misc/backup/backup.sh` et `restore.sh`, test de restauration.
- [docs/plan-mise-a-jour.md](docs/plan-mise-a-jour.md) : Dependabot, règles de
  mise à jour, feuille de route des migrations majeures.
